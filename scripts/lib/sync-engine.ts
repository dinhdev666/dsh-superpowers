/**
 * Filesystem and transform engine for the upstream sync.
 *
 * The CLI owns argument parsing and reporting; this module owns the build,
 * validation, staging, locking, and atomic swap steps. Everything is ordinary
 * Node built-ins and erasable TypeScript so `node scripts/...` can run it.
 *
 * @module scripts/lib/sync-engine
 */
import { randomUUID } from 'node:crypto'
import { lstat, mkdir, mkdtemp, open, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join, relative, resolve } from 'node:path'

import {
  decodeTextBuffer,
  isTextBuffer,
  listSubdirectoriesStrict,
  readTreeSnapshot,
  toPosix,
  UnsafeTreeEntryError,
  walkFiles
} from './skill-tree.ts'
import {
  SKIPPED_UPSTREAM_FILES,
  TRANSFORMS,
  type Transform
} from './upstream-transforms.ts'

/** The skill directories upstream ships. */
export const UPSTREAM_SKILLS = [
  'brainstorming',
  'diagnosing-superpowers',
  'dispatching-parallel-agents',
  'executing-plans',
  'finishing-a-development-branch',
  'receiving-code-review',
  'requesting-code-review',
  'subagent-driven-development',
  'systematic-debugging',
  'test-driven-development',
  'using-git-worktrees',
  'using-superpowers',
  'verification-before-completion',
  'writing-plans',
  'writing-skills'
] as const

export class SyncError extends Error {
  readonly problems: readonly string[]

  constructor(message: string, problems: readonly string[] = []) {
    super(message)
    this.name = 'SyncError'
    this.problems = problems
  }
}

export interface TransformSummary {
  readonly total: number
  readonly rewritten: string[]
  readonly adoptedUpstream: string[]
  readonly satisfied: string[]
  readonly anchorProblems: string[]
}

export interface GeneratedTree {
  readonly files: Map<string, Buffer>
  readonly overrides: Map<string, Buffer>
  readonly firstPartySkills: string[]
  readonly upstreamFiles: string[]
  readonly strippedNamespaces: number
  readonly transforms: TransformSummary
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function lstatOrNull(path: string): Promise<Awaited<ReturnType<typeof lstat>> | null> {
  try {
    return await lstat(path)
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT') return null
    throw error
  }
}

/** Skill directories the override layer adds as first-party skills. */
export async function firstPartySkillDirs(
  overridesRoot: string,
  upstreamSkills: readonly string[] = UPSTREAM_SKILLS
): Promise<string[]> {
  const directories = await listSubdirectoriesStrict(overridesRoot)
  return directories.filter((name) => !upstreamSkills.includes(name)).sort()
}

/**
 * Apply transforms to one upstream file. The anchor must match exactly once
 * unless the transform is a sweep; a missing anchor counts as satisfied only
 * when the upstream text already contains the DSH replacement.
 */
function applyTransforms(
  rel: string,
  text: string,
  state: {
    visited: Set<string>
    rewritten: Set<string>
    adoptedUpstream: Set<string>
    applied: Set<string>
    anchorProblems: string[]
  },
  transforms: readonly Transform[]
): string {
  for (const transform of transforms) {
    if (transform.file !== rel) continue
    if (transform.find === transform.replace) continue
    state.visited.add(transform.name)
    const count = text.split(transform.find).length - 1
    if (count === 0) {
      if (transform.replace.length === 0 || text.includes(transform.replace)) {
        state.applied.add(transform.name)
        if (transform.replace.length > 0) state.adoptedUpstream.add(transform.name)
        continue
      }
      state.anchorProblems.push(
        `anchor missing in ${rel} for "${transform.name}"\n      find: ${JSON.stringify(transform.find.slice(0, 120))}`
      )
      continue
    }
    if (count > 1 && !transform.sweep) {
      state.anchorProblems.push(`anchor matched ${count} times in ${rel} for "${transform.name}"`)
      continue
    }
    text = transform.sweep ? text.replaceAll(transform.find, transform.replace) : text.replace(transform.find, transform.replace)
    state.applied.add(transform.name)
    state.rewritten.add(transform.name)
  }
  return text
}

/**
 * Build the complete generated tree in memory.
 *
 * No destination directory is touched. Symbolic links and special files in
 * either input tree throw before any content is copied.
 */
export async function buildGeneratedTree(options: {
  readonly upstreamRoot: string
  readonly overridesRoot: string
  readonly transforms?: readonly Transform[]
  readonly skippedUpstreamFiles?: readonly string[]
  readonly upstreamSkills?: readonly string[]
}): Promise<GeneratedTree> {
  const transforms = options.transforms ?? TRANSFORMS
  const skipped = options.skippedUpstreamFiles ?? SKIPPED_UPSTREAM_FILES
  const upstreamSkills = options.upstreamSkills ?? UPSTREAM_SKILLS
  const upstreamSkillsRoot = join(options.upstreamRoot, 'skills')
  const rootInfo = await lstatOrNull(upstreamSkillsRoot)
  if (rootInfo === null) {
    throw new SyncError(`no skills/ directory in ${options.upstreamRoot}`)
  }
  if (rootInfo.isSymbolicLink()) {
    throw new SyncError(`refusing to sync from a symbolic-link skills directory: ${upstreamSkillsRoot}`)
  }
  if (!rootInfo.isDirectory()) {
    throw new SyncError(`no skills/ directory in ${options.upstreamRoot}`)
  }

  const upstreamSkillDirs = await listSubdirectoriesStrict(upstreamSkillsRoot)
  const expectedSkillDirs = [...upstreamSkills].sort()
  if (upstreamSkillDirs.join('\n') !== expectedSkillDirs.join('\n')) {
    const added = upstreamSkillDirs.filter((name) => !upstreamSkills.includes(name))
    const removed = upstreamSkills.filter((name) => !upstreamSkillDirs.includes(name))
    throw new SyncError(
      'the upstream skill set changed - decide before syncing:\n' +
        (added.length > 0 ? `  added upstream:   ${added.join(', ')}\n` : '') +
        (removed.length > 0 ? `  removed upstream: ${removed.join(', ')}\n` : '') +
        '  Update UPSTREAM_SKILLS in the sync engine and the README skill tables.'
    )
  }

  const overrides = await readTreeSnapshot(options.overridesRoot)
  const firstParty = await firstPartySkillDirs(options.overridesRoot, upstreamSkills)
  const upstreamFiles = (await walkFiles(upstreamSkillsRoot)).map((file) =>
    toPosix(relative(upstreamSkillsRoot, file))
  )
  const files = new Map<string, Buffer>()
  let strippedNamespaces = 0
  const state = {
    visited: new Set<string>(),
    rewritten: new Set<string>(),
    adoptedUpstream: new Set<string>(),
    applied: new Set<string>(),
    anchorProblems: [] as string[]
  }

  for (const rel of upstreamFiles) {
    if (skipped.includes(rel)) continue
    const buffer = await readFile(join(upstreamSkillsRoot, ...rel.split('/')))
    if (!isTextBuffer(buffer)) {
      files.set(rel, buffer)
      continue
    }
    let text = applyTransforms(rel, decodeTextBuffer(buffer), state, transforms)
    const namespaced = text.split('superpowers:').length - 1
    if (namespaced > 0) {
      text = text.replaceAll('superpowers:', '')
      strippedNamespaces += namespaced
    }
    files.set(rel, Buffer.from(text, 'utf8'))
  }

  for (const [rel, buffer] of overrides) files.set(rel, buffer)

  for (const transform of transforms) {
    if (transform.find === transform.replace) continue
    if (!upstreamFiles.includes(transform.file) && !skipped.includes(transform.file)) {
      state.anchorProblems.push(`transform target ${transform.file} is not in the upstream tree ("${transform.name}")`)
    } else if (!state.visited.has(transform.name)) {
      state.anchorProblems.push(`transform never ran on ${transform.file} ("${transform.name}")`)
    }
  }

  return {
    files,
    overrides,
    firstPartySkills: firstParty,
    upstreamFiles,
    strippedNamespaces,
    transforms: {
      total: transforms.length,
      rewritten: [...state.rewritten].sort(),
      adoptedUpstream: [...state.adoptedUpstream].sort(),
      satisfied: [...state.applied].sort(),
      anchorProblems: [...state.anchorProblems]
    }
  }
}

/** Write a relative-path snapshot into an existing directory. */
export async function writeSnapshot(root: string, files: ReadonlyMap<string, Buffer>): Promise<void> {
  for (const rel of [...files.keys()].sort()) {
    const buffer = files.get(rel)
    if (buffer === undefined) continue
    const target = join(root, ...rel.split('/'))
    await mkdir(dirname(target), { recursive: true })
    await writeFile(target, buffer)
  }
}

/** Create a unique staging directory beside the destination. */
export async function createStaging(dest: string): Promise<string> {
  const parent = dirname(dest)
  await mkdir(parent, { recursive: true })
  return await mkdtemp(join(parent, `.${basename(dest)}.sync-tmp-`))
}

export interface SyncLock {
  readonly path: string
  release(): Promise<void>
}

/**
 * Acquire an exclusive lock beside the destination. The lock is a file with a
 * private token; release removes it only while that token is still present.
 */
export async function acquireSyncLock(dest: string): Promise<SyncLock> {
  const parent = dirname(dest)
  await mkdir(parent, { recursive: true })
  const path = join(parent, `.${basename(dest)}.sync.lock`)
  const token = randomUUID()
  let handle: Awaited<ReturnType<typeof open>>
  try {
    handle = await open(path, 'wx')
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'EEXIST') {
      throw new SyncError(
        `another sync appears to be running for ${dest}: lock file ${path} exists. ` +
          'Wait for that run to finish, or remove the stale lock if its process is gone.'
      )
    }
    throw error
  }
  try {
    await handle.writeFile(
      `${JSON.stringify({ pid: process.pid, token, startedAt: new Date().toISOString() })}\n`
    )
  } finally {
    await handle.close()
  }
  return {
    path,
    async release(): Promise<void> {
      try {
        const text = await readFile(path, 'utf8')
        if (!text.includes(token)) return
      } catch {
        return
      }
      await rm(path, { force: true })
    }
  }
}

/** Write a file through a sibling temporary path and an atomic rename. */
export async function writeFileAtomic(path: string, content: string | Buffer): Promise<void> {
  const parent = dirname(path)
  await mkdir(parent, { recursive: true })
  const temporary = join(parent, `.${basename(path)}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`)
  try {
    await writeFile(temporary, content)
    await rename(temporary, path)
  } catch (error) {
    await rm(temporary, { force: true })
    throw error
  }
}

function injectFailure(name: string): void {
  if (process.env.DSH_SYNC_FAILPOINT === name) {
    throw new Error(`injected failure at ${name}`)
  }
}

export interface SwapOptions {
  readonly staging: string
  readonly dest: string
  readonly afterInstall?: () => Promise<void>
  readonly checkAbort?: () => void
}

export interface SwapResult {
  readonly backupPath: string | null
  readonly warning: string | null
}

/**
 * Move the old destination to a backup, install staging, then delete the
 * backup. Any failure after the backup exists restores the old tree and
 * rethrows. A failed rollback preserves the backup path in the error.
 */
export async function swapDestination(options: SwapOptions): Promise<SwapResult> {
  const { staging, dest, afterInstall, checkAbort } = options
  const parent = dirname(dest)
  const base = basename(dest)
  const existing = await lstatOrNull(dest)
  let backup: string | null = null

  if (existing !== null) {
    if (existing.isSymbolicLink()) throw new SyncError(`refusing to replace symbolic link destination: ${dest}`)
    if (!existing.isDirectory()) throw new SyncError(`refusing to replace non-directory destination: ${dest}`)
    backup = join(parent, `.${base}.sync-backup-${process.pid}-${randomUUID().slice(0, 8)}`)
    await rename(dest, backup)
  }

  try {
    injectFailure('after-backup')
    checkAbort?.()
    await rename(staging, dest)
    injectFailure('after-install')
    if (afterInstall !== undefined) await afterInstall()
  } catch (error) {
    let rollbackError: unknown
    try {
      const installed = await lstatOrNull(dest)
      if (installed !== null) await rm(dest, { recursive: true, force: true })
      if (backup !== null) {
        const preserved = await lstatOrNull(backup)
        if (preserved !== null) await rename(backup, dest)
      }
    } catch (rollback) {
      rollbackError = rollback
    }
    const reason = errorMessage(error)
    if (rollbackError !== undefined) {
      throw new SyncError(
        `install failed (${reason}) and the previous tree could not be restored; backup kept at ${backup ?? '(none)'}: ` +
          errorMessage(rollbackError)
      )
    }
    throw new SyncError(`install failed: ${reason}; the previous tree was restored`)
  }

  let warning: string | null = null
  if (backup !== null) {
    try {
      await rm(backup, { recursive: true, force: true })
    } catch (error) {
      warning = `installed the new tree but could not remove backup ${backup}: ${errorMessage(error)}`
    }
  }
  return { backupPath: backup, warning }
}

/** Read a destination snapshot when it exists, or an empty snapshot. */
export async function readDestinationSnapshot(dest: string): Promise<Map<string, Buffer>> {
  const info = await lstatOrNull(dest)
  if (info === null) return new Map()
  if (!info.isDirectory()) throw new SyncError(`destination is not a directory: ${dest}`)
  return await readTreeSnapshot(dest)
}

/** List a directory's entry names, used only for safety diagnostics. */
export async function entryNames(directory: string): Promise<string[]> {
  return (await readdir(directory)).sort()
}

export { UnsafeTreeEntryError, resolve }
