/**
 * Upstream release and Git provenance checks.
 *
 * The package records both the upstream release (`dsh.superpowersUpstream`)
 * and the snapshot commit (`dsh.superpowersUpstreamCommit`). A plain version
 * comparison cannot tell two `dev` snapshots apart, so a Git checkout is also
 * compared by HEAD and dirty state.
 *
 * @module scripts/lib/upstream-provenance
 */
import { execFile } from 'node:child_process'
import { readFile, realpath } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

export interface UpstreamCheckout {
  readonly root: string
  readonly version: string
  readonly isGit: boolean
  readonly head: string | null
  readonly dirty: boolean | null
  readonly dirtyFiles: readonly string[]
  readonly note: string | null
}

export interface RecordedProvenance {
  readonly version: string | null
  readonly commit: string | null
}

export interface ProvenanceComparison {
  readonly ok: boolean
  readonly issues: readonly string[]
  readonly notes: readonly string[]
}

/** Normalize a release version to the `vX.Y.Z` spelling used in package.json. */
export function normalizeReleaseVersion(raw: string): string {
  if (raw.length === 0 || raw === 'unknown') return raw
  return raw.startsWith('v') ? raw : `v${raw}`
}

async function git(root: string, args: readonly string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', ['-C', root, ...args], {
    encoding: 'utf8',
    maxBuffer: 4 * 1024 * 1024
  })
  return stdout
}

/** Read the upstream release version from `.claude-plugin/plugin.json`. */
export async function readUpstreamVersion(upstreamRoot: string): Promise<string> {
  try {
    const manifest = JSON.parse(
      await readFile(join(upstreamRoot, '.claude-plugin', 'plugin.json'), 'utf8')
    ) as { version?: unknown }
    if (typeof manifest.version === 'string' && manifest.version.length > 0) {
      return normalizeReleaseVersion(manifest.version)
    }
  } catch {
    /* the version is reported as unknown */
  }
  return 'unknown'
}

/**
 * Inspect an upstream directory without writing to it.
 *
 * A directory nested inside an unrelated Git repository is not treated as a
 * Git checkout: `git rev-parse --show-toplevel` must resolve to the upstream
 * directory itself.
 */
export async function inspectUpstream(upstreamRoot: string): Promise<UpstreamCheckout> {
  const root = resolve(upstreamRoot)
  const version = await readUpstreamVersion(root)
  let isGit = false
  let head: string | null = null
  let dirty: boolean | null = null
  let dirtyFiles: string[] = []
  let note: string | null = null
  try {
    const toplevel = (await git(root, ['rev-parse', '--show-toplevel'])).trim()
    if (toplevel.length > 0) {
      const [expected, actual] = await Promise.all([realpath(root), realpath(toplevel)])
      if (expected === actual) isGit = true
    }
  } catch {
    isGit = false
  }
  if (isGit) {
    try {
      head = (await git(root, ['rev-parse', 'HEAD'])).trim()
      const status = await git(root, ['status', '--porcelain', '--untracked-files=normal'])
      dirtyFiles = status
        .split('\n')
        .filter((line) => line.length > 0)
        .map((line) => {
          const path = line.slice(3).trimEnd()
          const arrow = path.lastIndexOf(' -> ')
          return arrow >= 0 ? path.slice(arrow + 4) : path
        })
      dirty = dirtyFiles.length > 0
    } catch {
      isGit = false
      head = null
      dirty = null
      dirtyFiles = []
      note = 'the directory looks like a Git checkout but HEAD could not be read'
    }
  }
  if (!isGit && note === null) {
    note = 'upstream directory is not a Git checkout; commit provenance cannot be verified'
  }
  return { root, version, isGit, head, dirty, dirtyFiles, note }
}

/** Read the recorded release and snapshot commit from a package.json file. */
export async function readRecordedProvenance(packageJsonPath: string): Promise<RecordedProvenance> {
  try {
    const pkg = JSON.parse(await readFile(packageJsonPath, 'utf8')) as {
      dsh?: { superpowersUpstream?: unknown; superpowersUpstreamCommit?: unknown }
    }
    const version = typeof pkg.dsh?.superpowersUpstream === 'string' ? pkg.dsh.superpowersUpstream : null
    const commit = typeof pkg.dsh?.superpowersUpstreamCommit === 'string' ? pkg.dsh.superpowersUpstreamCommit : null
    return { version, commit }
  } catch {
    return { version: null, commit: null }
  }
}

/** Compare recorded provenance with the inspected upstream checkout. */
export function compareProvenance(
  recorded: RecordedProvenance,
  checkout: UpstreamCheckout
): ProvenanceComparison {
  const issues: string[] = []
  const notes: string[] = []
  const recordedVersion = recorded.version === null ? null : normalizeReleaseVersion(recorded.version)
  if (recordedVersion === null) {
    issues.push('package.json does not record dsh.superpowersUpstream')
  } else if (checkout.version !== 'unknown' && recordedVersion !== checkout.version) {
    issues.push(
      `release mismatch: package.json records "${recordedVersion}" but the upstream checkout is "${checkout.version}"`
    )
  }
  if (!checkout.isGit) {
    notes.push(checkout.note ?? 'upstream directory is not a Git checkout; commit provenance cannot be verified')
    return { ok: issues.length === 0, issues, notes }
  }
  if (recorded.commit === null) {
    issues.push('package.json does not record dsh.superpowersUpstreamCommit')
  } else if (checkout.head === null) {
    issues.push('upstream checkout HEAD could not be read')
  } else if (recorded.commit !== checkout.head) {
    issues.push(
      `commit mismatch: package.json records "${recorded.commit}" but upstream HEAD is "${checkout.head}"`
    )
  }
  if (checkout.dirty === true) {
    const count = checkout.dirtyFiles.length
    const sample = checkout.dirtyFiles.slice(0, 5).join(', ')
    issues.push(
      `upstream checkout is dirty: ${count} changed path(s) on top of ${checkout.head ?? 'unknown HEAD'}` +
        (sample.length > 0 ? ` (${sample}${count > 5 ? ', ...' : ''})` : '')
    )
  }
  return { ok: issues.length === 0, issues, notes }
}
