#!/usr/bin/env node
/**
 * Sync the upstream-derived part of `skills/` from an obra/superpowers checkout,
 * re-applying this package's DSH layer.
 *
 * Usage:
 *   node scripts/sync-from-upstream.ts [upstream-dir] [--out <dir>]
 *   node scripts/sync-from-upstream.ts --check [--out <dir>] [--manifest <file>]
 *   node scripts/sync-from-upstream.ts --dry-run [--json] [--out <dir>]
 *   node scripts/sync-from-upstream.ts --check-upstream [--json]
 *
 * `upstream-dir` defaults to `refers/superpowers`. `--out` points every mode at
 * another skill tree, which is how a sync can be inspected without touching
 * `skills/`. `--check` writes nothing: it re-validates the tree on disk against
 * the DSH invariants and, for the packaged tree or an explicit manifest, the
 * complete generated-file hash manifest. `--dry-run` builds the tree in memory
 * and reports added/changed/removed files without writing anything.
 * `--check-upstream` reports recorded provenance against the checkout's
 * release, HEAD, and dirty state, plus the anchor and transform summary.
 *
 * `--overrides <dir>` and `--package <file>` override the override layer and
 * package manifest for fixture runs. `--strict-upstream` turns a provenance
 * mismatch into a sync failure instead of a warning. `--json` emits one report
 * object on stdout.
 *
 * A successful sync to the packaged tree updates `scripts/generated-skills.manifest.json`
 * after the atomic swap. An explicit `--manifest <file>` is also updated by a
 * sync; `--out` without `--manifest` never touches the committed manifest.
 *
 * @module scripts/sync-from-upstream
 */
import { existsSync } from 'node:fs'
import { lstat, readFile, rm, rmdir } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  buildGeneratedManifest,
  compareManifest,
  parseManifest,
  serializeManifest,
  type GeneratedManifest
} from './lib/generated-manifest.ts'
import { packageRoot, readTreeSnapshot } from './lib/skill-tree.ts'
import {
  acquireSyncLock,
  buildGeneratedTree,
  createStaging,
  firstPartySkillDirs,
  readDestinationSnapshot,
  swapDestination,
  SyncError,
  UPSTREAM_SKILLS,
  writeFileAtomic,
  writeSnapshot,
  type GeneratedTree,
  type SyncLock
} from './lib/sync-engine.ts'
import { collectTreeProblems } from './lib/tree-check.ts'
import {
  compareProvenance,
  inspectUpstream,
  readRecordedProvenance,
  type ProvenanceComparison,
  type RecordedProvenance,
  type UpstreamCheckout
} from './lib/upstream-provenance.ts'
import { TRANSFORMS } from './lib/upstream-transforms.ts'
import { diffSnapshots } from './lib/skill-tree.ts'

const destSkills = join(packageRoot, 'skills')
const defaultOverrides = join(packageRoot, 'port', 'overrides')
const defaultUpstream = join(packageRoot, 'refers', 'superpowers')
const defaultManifest = join(packageRoot, 'scripts', 'generated-skills.manifest.json')
const defaultPackage = join(packageRoot, 'package.json')

// ---- command line ------------------------------------------------------------

interface CliOptions {
  upstreamArg?: string
  outArg?: string
  overridesArg?: string
  packageArg?: string
  manifestArg?: string
  check: boolean
  checkUpstream: boolean
  dryRun: boolean
  json: boolean
  strictUpstream: boolean
}

function usage(problem?: string, code = 2): never {
  if (problem) console.error(`sync-from-upstream: ${problem}\n`)
  console.error('usage: node scripts/sync-from-upstream.ts [upstream-dir] [options]')
  console.error('')
  console.error('  upstream-dir        obra/superpowers checkout (default: refers/superpowers)')
  console.error('  --out <dir>         read or write this skill tree instead of skills/')
  console.error('  --check             validate a tree and its manifest; writes nothing')
  console.error('  --dry-run           report changes and transforms without writing')
  console.error('  --check-upstream    report provenance, anchors, and transform summary')
  console.error('  --json              print one machine-readable report object')
  console.error('  --report json       alias for --json')
  console.error('  --manifest <file>   generated manifest to compare or update')
  console.error('  --overrides <dir>   override layer to replay (default: port/overrides)')
  console.error('  --package <file>    package.json carrying recorded provenance')
  console.error('  --strict-upstream   fail sync/dry-run on a provenance mismatch')
  process.exit(code)
}

function parseArgs(argv: readonly string[]): CliOptions {
  const options: CliOptions = {
    check: false,
    checkUpstream: false,
    dryRun: false,
    json: false,
    strictUpstream: false
  }
  const valueFor = (flag: string, index: number): { value: string; next: number } => {
    const value = argv[index + 1]
    if (!value || value.startsWith('--')) usage(`${flag} needs a value`)
    return { value, next: index + 1 }
  }
  const inlineValue = (flag: string, value: string): string => {
    if (value.length === 0) usage(`${flag} needs a value`)
    return value
  }
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === undefined) break
    if (arg === '--check') options.check = true
    else if (arg === '--check-upstream') options.checkUpstream = true
    else if (arg === '--dry-run') options.dryRun = true
    else if (arg === '--json') options.json = true
    else if (arg === '--strict-upstream') options.strictUpstream = true
    else if (arg === '--out') {
      const { value, next } = valueFor('--out', index)
      options.outArg = value
      index = next
    } else if (arg.startsWith('--out=')) options.outArg = inlineValue('--out', arg.slice('--out='.length))
    else if (arg === '--overrides') {
      const { value, next } = valueFor('--overrides', index)
      options.overridesArg = value
      index = next
    } else if (arg.startsWith('--overrides=')) options.overridesArg = inlineValue('--overrides', arg.slice('--overrides='.length))
    else if (arg === '--package') {
      const { value, next } = valueFor('--package', index)
      options.packageArg = value
      index = next
    } else if (arg.startsWith('--package=')) options.packageArg = inlineValue('--package', arg.slice('--package='.length))
    else if (arg === '--manifest') {
      const { value, next } = valueFor('--manifest', index)
      options.manifestArg = value
      index = next
    } else if (arg.startsWith('--manifest=')) options.manifestArg = inlineValue('--manifest', arg.slice('--manifest='.length))
    else if (arg === '--report') {
      const { value, next } = valueFor('--report', index)
      if (value !== 'json') usage('--report currently supports only "json"')
      options.json = true
      index = next
    } else if (arg.startsWith('--report=')) {
      const value = arg.slice('--report='.length)
      if (value !== 'json') usage('--report currently supports only "json"')
      options.json = true
    } else if (arg === '--help' || arg === '-h') usage(undefined, 0)
    else if (arg.startsWith('--')) usage(`unknown option ${arg}`)
    else if (options.upstreamArg === undefined) options.upstreamArg = arg
    else usage(`unexpected extra argument ${arg}`)
  }
  const modes = [options.check, options.checkUpstream, options.dryRun].filter(Boolean).length
  if (modes > 1) usage('choose only one of --check, --dry-run, and --check-upstream')
  return options
}

// ---- shared reporting helpers ------------------------------------------------

interface TransformReport {
  total: number
  rewritten: number
  adoptedUpstream: number
  satisfied: number
  rewrittenNames: string[]
  adoptedNames: string[]
  anchorsMissing: number
}

function transformReport(tree: GeneratedTree | null): TransformReport {
  if (tree === null) {
    return {
      total: TRANSFORMS.length,
      rewritten: 0,
      adoptedUpstream: 0,
      satisfied: 0,
      rewrittenNames: [],
      adoptedNames: [],
      anchorsMissing: 0
    }
  }
  return {
    total: tree.transforms.total,
    rewritten: tree.transforms.rewritten.length,
    adoptedUpstream: tree.transforms.adoptedUpstream.length,
    satisfied: tree.transforms.satisfied.length,
    rewrittenNames: tree.transforms.rewritten,
    adoptedNames: tree.transforms.adoptedUpstream,
    anchorsMissing: tree.transforms.anchorProblems.length
  }
}

function upstreamReport(checkout: UpstreamCheckout): Record<string, unknown> {
  return {
    root: checkout.root,
    version: checkout.version,
    isGit: checkout.isGit,
    head: checkout.head,
    dirty: checkout.dirty,
    dirtyFiles: checkout.dirtyFiles
  }
}

function provenanceReport(
  recorded: RecordedProvenance,
  comparison: ProvenanceComparison
): Record<string, unknown> {
  return {
    recordedVersion: recorded.version,
    recordedCommit: recorded.commit,
    matches: comparison.ok,
    issues: comparison.issues,
    notes: comparison.notes
  }
}

function printJson(report: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`)
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function printFailure(message: string): void {
  console.error(`\n[FAIL] ${message}\n`)
}

function emitProvenanceWarnings(comparison: ProvenanceComparison): void {
  for (const issue of comparison.issues) console.warn(`[warn] ${issue}`)
  for (const note of comparison.notes) console.warn(`[warn] ${note}`)
}

// ---- check mode --------------------------------------------------------------

async function runCheckMode(options: {
  dest: string
  overridesRoot: string
  manifestPath: string | null
  json: boolean
}): Promise<number> {
  const { dest, overridesRoot, manifestPath, json } = options
  const info = await lstat(dest).catch(() => null)
  if (info === null || !info.isDirectory()) {
    console.error(`sync-from-upstream --check: no skill tree at ${dest}`)
    return 1
  }
  const problems: string[] = []
  let files = new Map<string, Buffer>()
  let overrides = new Map<string, Buffer>()
  let firstParty: string[] = []
  try {
    files = await readTreeSnapshot(dest)
  } catch (error) {
    problems.push(errorText(error))
  }
  try {
    overrides = await readTreeSnapshot(overridesRoot)
    firstParty = await firstPartySkillDirs(overridesRoot)
  } catch (error) {
    problems.push(errorText(error))
  }
  let manifest: GeneratedManifest | null = null
  if (manifestPath !== null) {
    try {
      manifest = parseManifest(await readFile(manifestPath, 'utf8'))
    } catch (error) {
      problems.push(`cannot read generated manifest ${manifestPath}: ${errorText(error)}`)
    }
  }
  const result = collectTreeProblems({
    files,
    overrides,
    upstreamSkills: UPSTREAM_SKILLS,
    firstPartySkills: firstParty,
    manifest
  })
  const allProblems = [...new Set([...problems, ...result.problems])]
  const ok = allProblems.length === 0

  if (json) {
    const drift = manifest === null ? null : compareManifest(manifest, files)
    printJson({
      command: 'check',
      ok,
      wrote: false,
      destination: dest,
      manifest: {
        path: manifestPath,
        updated: false,
        ...(drift === null
          ? {}
          : {
              drift: {
                missing: drift.missing,
                extra: drift.extra,
                changed: drift.changed
              }
            })
      },
      files: { total: files.size },
      transforms: { total: TRANSFORMS.length },
      problems: allProblems
    })
    return ok ? 0 : 1
  }

  if (!ok) {
    console.error(`sync-from-upstream --check: ${allProblems.length} problem(s) in ${dest}\n`)
    for (const problem of allProblems) console.error(`  - ${problem}`)
    return 1
  }
  console.log(`sync-from-upstream --check: OK - ${dest} satisfies the DSH invariants`)
  const firstPartyNote = firstParty.length === 0 ? '' : ` (${firstParty.length} first-party)`
  console.log(`  ${result.expectedDirs.length} skills${firstPartyNote}, ${result.fileCount} files, ${TRANSFORMS.length} adaptations`)
  return 0
}

// ---- upstream status mode ----------------------------------------------------

async function runStatusMode(options: {
  upstreamRoot: string
  overridesRoot: string
  packagePath: string
  json: boolean
}): Promise<number> {
  const { upstreamRoot, overridesRoot, packagePath, json } = options
  const checkout = await inspectUpstream(upstreamRoot)
  const recorded = await readRecordedProvenance(packagePath)
  const comparison = compareProvenance(recorded, checkout)
  let tree: GeneratedTree | null = null
  const buildProblems: string[] = []
  try {
    tree = await buildGeneratedTree({ upstreamRoot, overridesRoot })
  } catch (error) {
    buildProblems.push(errorText(error))
  }
  const anchorProblems = tree?.transforms.anchorProblems ?? []
  const problems = [
    ...comparison.issues,
    ...buildProblems,
    ...anchorProblems.map((problem) => `anchor: ${problem}`)
  ]
  const ok = problems.length === 0
  const transforms = transformReport(tree)

  if (json) {
    printJson({
      command: 'check-upstream',
      ok,
      wrote: false,
      upstream: upstreamReport(checkout),
      provenance: provenanceReport(recorded, comparison),
      transforms,
      anchors: { missing: anchorProblems },
      problems
    })
    return ok ? 0 : 1
  }

  console.log(`upstream status: ${checkout.root}`)
  console.log(`  recorded release: ${recorded.version ?? '(not recorded)'}`)
  console.log(`  recorded commit: ${recorded.commit ?? '(not recorded)'}`)
  console.log(`  checkout release: ${checkout.version}`)
  console.log(`  checkout HEAD: ${checkout.head ?? '(not a Git checkout)'}`)
  console.log(
    `  checkout dirty: ${checkout.dirty === null ? 'unknown' : checkout.dirty ? `yes (${checkout.dirtyFiles.length} path(s))` : 'no'}`
  )
  console.log(`  provenance: ${comparison.ok ? 'matches' : 'MISMATCH'}`)
  for (const issue of comparison.issues) console.log(`    - ${issue}`)
  for (const note of comparison.notes) console.log(`    note: ${note}`)
  console.log(
    `  transforms: ${transforms.total} total, ${transforms.rewritten} rewritten from upstream, ` +
      `${transforms.adoptedUpstream} upstream had already adopted, ${transforms.satisfied} satisfied`
  )
  console.log(`  anchors missing: ${anchorProblems.length}`)
  for (const problem of [...buildProblems, ...anchorProblems]) console.log(`    - ${problem}`)
  console.log(`  status: ${ok ? 'OK' : 'PROBLEMS FOUND'}`)
  return ok ? 0 : 1
}

// ---- sync and dry-run --------------------------------------------------------

interface SyncModeOptions {
  upstreamRoot: string
  overridesRoot: string
  packagePath: string
  dest: string
  manifestPath: string | null
  dryRun: boolean
  json: boolean
  strictUpstream: boolean
}

function printSyncHumanReport(options: {
  dest: string
  checkout: UpstreamCheckout
  recorded: RecordedProvenance
  tree: GeneratedTree
  diff: ReturnType<typeof diffSnapshots>
  manifestPath: string | null
  manifestUpdated: boolean
  dryRun: boolean
  warning: string | null
}): void {
  const { dest, checkout, recorded, tree, diff, manifestPath, manifestUpdated, dryRun, warning } = options
  if (dryRun) {
    console.log(`dry-run: ${dest} would be rebuilt from obra/superpowers ${checkout.version}`)
    console.log(`  files added: ${diff.added.length}, changed: ${diff.changed.length}, removed: ${diff.removed.length}, unchanged: ${diff.unchanged}`)
    for (const rel of diff.added) console.log(`    + ${rel}`)
    for (const rel of diff.changed) console.log(`    ~ ${rel}`)
    for (const rel of diff.removed) console.log(`    - ${rel}`)
    console.log(`  namespace prefixes to strip: ${tree.strippedNamespaces}`)
    console.log(`  adaptations rewritten from upstream: ${tree.transforms.rewritten.length}`)
    console.log(`  adaptations upstream had already adopted: ${tree.transforms.adoptedUpstream.length}`)
    console.log(`  adaptations satisfied in total: ${tree.transforms.satisfied.length} of ${tree.transforms.total}`)
    console.log(`  manifest: ${manifestPath ?? '(not updated for --out without --manifest)'} (not written in dry-run)`)
    return
  }
  console.log(`synced ${tree.files.size} files from obra/superpowers ${checkout.version} into ${dest}`)
  console.log(`  namespace prefixes stripped: ${tree.strippedNamespaces}`)
  console.log(`  adaptations rewritten from upstream: ${tree.transforms.rewritten.length}`)
  console.log(`  adaptations upstream had already adopted: ${tree.transforms.adoptedUpstream.length}`)
  for (const name of tree.transforms.adoptedUpstream) console.log(`    - ${name}`)
  console.log(`  adaptations satisfied in total: ${tree.transforms.satisfied.length} of ${tree.transforms.total}`)
  console.log(`  files added: ${diff.added.length}, changed: ${diff.changed.length}, removed: ${diff.removed.length}, unchanged: ${diff.unchanged}`)
  console.log('  dsh-only overrides copied from port/overrides/')
  console.log(`  upstream basis recorded in package.json: ${recorded.version ?? '(not recorded yet)'}`)
  if (manifestPath !== null) console.log(`  generated manifest ${manifestUpdated ? 'updated' : 'not updated'}: ${manifestPath}`)
  if (warning !== null) console.warn(`[warn] ${warning}`)
}

async function runSyncMode(options: SyncModeOptions): Promise<number> {
  const { upstreamRoot, overridesRoot, packagePath, dest, manifestPath, dryRun, json, strictUpstream } = options
  const checkout = await inspectUpstream(upstreamRoot)
  const recorded = await readRecordedProvenance(packagePath)
  const comparison = compareProvenance(recorded, checkout)

  let tree: GeneratedTree
  try {
    tree = await buildGeneratedTree({ upstreamRoot, overridesRoot })
  } catch (error) {
    printFailure(errorText(error))
    return 1
  }
  const anchorProblems = tree.transforms.anchorProblems
  const anchorMessage =
    `${anchorProblems.length} DSH adaptation anchor(s) no longer match:\n    - ${anchorProblems.join('\n    - ')}\n` +
    '  Upstream changed this text. Decide the DSH wording, update TRANSFORMS, and rerun.'

  if (anchorProblems.length > 0 && !dryRun) {
    printFailure(anchorMessage)
    return 1
  }

  const virtualCheck = collectTreeProblems({
    files: tree.files,
    overrides: tree.overrides,
    upstreamSkills: UPSTREAM_SKILLS,
    firstPartySkills: tree.firstPartySkills,
    manifest: null
  })
  const problems = [
    ...anchorProblems.map((problem) => `anchor: ${problem}`),
    ...virtualCheck.problems
  ]
  if (strictUpstream && !comparison.ok) {
    for (const issue of comparison.issues) problems.push(`provenance: ${issue}`)
  }

  let previous = new Map<string, Buffer>()
  try {
    previous = await readDestinationSnapshot(dest)
  } catch (error) {
    printFailure(errorText(error))
    return 1
  }
  const diff = diffSnapshots(previous, tree.files)
  const transforms = transformReport(tree)

  const baseReport = {
    destination: dest,
    upstream: upstreamReport(checkout),
    provenance: provenanceReport(recorded, comparison),
    files: {
      added: diff.added,
      changed: diff.changed,
      removed: diff.removed,
      unchanged: diff.unchanged,
      total: tree.files.size
    },
    transforms,
    anchors: { missing: anchorProblems },
    manifest: { path: manifestPath, updated: false }
  }

  if (dryRun) {
    const ok = problems.length === 0
    if (json) {
      printJson({ command: 'dry-run', ok, wrote: false, ...baseReport, problems })
    } else if (!ok) {
      printFailure(
        `${problems.length} problem(s) would block the sync:\n    - ${problems.join('\n    - ')}`
      )
    } else {
      if (!comparison.ok) emitProvenanceWarnings(comparison)
      for (const note of comparison.notes) {
        if (comparison.ok) console.warn(`[warn] ${note}`)
      }
      printSyncHumanReport({
        dest,
        checkout,
        recorded,
        tree,
        diff,
        manifestPath,
        manifestUpdated: false,
        dryRun: true,
        warning: null
      })
    }
    return ok ? 0 : 1
  }

  if (problems.length > 0) {
    printFailure(
      `${problems.length} problem(s) in the generated tree; nothing was written:\n    - ${problems.join('\n    - ')}`
    )
    return 1
  }

  if (!json) emitProvenanceWarnings(comparison)

  let lock: SyncLock | null = null
  let staging: string | null = null
  let receivedSignal: NodeJS.Signals | null = null
  const parentDir = dirname(dest)
  const parentExisted = existsSync(parentDir)
  const onSignal = (signal: NodeJS.Signals): void => {
    if (receivedSignal === null) receivedSignal = signal
  }
  process.on('SIGINT', onSignal)
  process.on('SIGTERM', onSignal)
  const checkAbort = (): void => {
    if (receivedSignal !== null) throw new SyncError(`interrupted by ${receivedSignal}`)
  }
  try {
    checkAbort()
    lock = await acquireSyncLock(dest)
    staging = await createStaging(dest)
    await writeSnapshot(staging, tree.files)
    checkAbort()

    const staged = await readTreeSnapshot(staging)
    const stagedCheck = collectTreeProblems({
      files: staged,
      overrides: tree.overrides,
      upstreamSkills: UPSTREAM_SKILLS,
      firstPartySkills: tree.firstPartySkills,
      manifest: null
    })
    if (stagedCheck.problems.length > 0) {
      throw new SyncError(
        `the staged tree violates the DSH invariants:\n    - ${stagedCheck.problems.join('\n    - ')}`
      )
    }

    let newManifest: GeneratedManifest | null = null
    if (manifestPath !== null) {
      newManifest = buildGeneratedManifest({
        upstream: { version: checkout.version, commit: checkout.head },
        files: staged,
        overrides: tree.overrides
      })
    }
    let manifestUpdated = false
    const swap = await swapDestination({
      staging,
      dest,
      checkAbort,
      ...(manifestPath === null || newManifest === null
        ? {}
        : {
            afterInstall: async (): Promise<void> => {
              await writeFileAtomic(manifestPath, serializeManifest(newManifest as GeneratedManifest))
              manifestUpdated = true
            }
          })
    })
    staging = null
    if (swap.warning !== null) console.warn(`[warn] ${swap.warning}`)

    if (json) {
      printJson({
        command: 'sync',
        ok: true,
        wrote: true,
        ...baseReport,
        manifest: {
          path: manifestPath,
          updated: manifestUpdated,
          ...(newManifest === null ? {} : { schemaVersion: newManifest.schemaVersion })
        },
        problems: []
      })
    } else {
      printSyncHumanReport({
        dest,
        checkout,
        recorded,
        tree,
        diff,
        manifestPath,
        manifestUpdated,
        dryRun: false,
        warning: swap.warning
      })
    }
    if (receivedSignal !== null) return receivedSignal === 'SIGINT' ? 130 : 143
    return 0
  } catch (error) {
    printFailure(errorText(error))
    if (receivedSignal !== null) return receivedSignal === 'SIGINT' ? 130 : 143
    return 1
  } finally {
    process.off('SIGINT', onSignal)
    process.off('SIGTERM', onSignal)
    if (staging !== null) await rm(staging, { recursive: true, force: true }).catch(() => {})
    if (lock !== null) await lock.release().catch(() => {})
    if (!parentExisted) {
      // Remove only a container this run created and only while it is empty.
      await rmdir(parentDir).catch(() => {})
    }
  }
}

// ---- entry point -------------------------------------------------------------

async function main(): Promise<number> {
  const options = parseArgs(process.argv.slice(2))
  const upstreamRoot = resolve(options.upstreamArg ?? defaultUpstream)
  const dest = options.outArg === undefined ? destSkills : resolve(options.outArg)
  const overridesRoot = options.overridesArg === undefined ? defaultOverrides : resolve(options.overridesArg)
  const packagePath = options.packageArg === undefined ? defaultPackage : resolve(options.packageArg)
  const explicitManifest = options.manifestArg === undefined ? null : resolve(options.manifestArg)

  if (options.check) {
    const manifestPath = explicitManifest ?? (options.outArg === undefined ? defaultManifest : null)
    return await runCheckMode({ dest, overridesRoot, manifestPath, json: options.json })
  }
  if (options.checkUpstream) {
    return await runStatusMode({ upstreamRoot, overridesRoot, packagePath, json: options.json })
  }

  // A sync replaces the destination wholesale, so refuse anything that is not
  // obviously a skill tree. A missing destination is fine: it is being created.
  if (dest === resolve(packageRoot)) usage(`refusing to sync into the package root: ${dest}`)
  if (dirname(dest) === dest) usage(`refusing to sync into a filesystem root: ${dest}`)
  if (existsSync(dest) && !existsSync(join(dest, 'using-superpowers', 'SKILL.md'))) {
    usage(`refusing to replace ${dest}: it does not look like a synced skill tree`)
  }

  const manifestPath = explicitManifest ?? (options.outArg === undefined ? defaultManifest : null)
  return await runSyncMode({
    upstreamRoot,
    overridesRoot,
    packagePath,
    dest,
    manifestPath,
    dryRun: options.dryRun,
    json: options.json,
    strictUpstream: options.strictUpstream
  })
}

const invokedDirectly = process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (invokedDirectly) {
  const code = await main()
  process.exitCode = code
}

export { main }
