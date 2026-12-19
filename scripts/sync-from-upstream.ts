#!/usr/bin/env node
/**
 * Sync the upstream-derived part of `skills/` from an obra/superpowers checkout,
 * re-applying this package's DSH layer.
 *
 * Usage:
 *   node scripts/sync-from-upstream.ts [upstream-dir] [--out <dir>]
 *   node scripts/sync-from-upstream.ts --check [--out <dir>]
 *
 * `upstream-dir` defaults to `refers/superpowers`. `--out` points either mode at
 * another skill tree, which is how a sync can be inspected without touching
 * `skills/`. `--check` writes nothing: it re-validates the tree on disk against
 * the DSH invariants below.
 *
 * Upstream is the source of truth for the skills it ships, not for this project.
 * The package owns the catalog it publishes, the DSH wording those skills carry,
 * and any skill of its own; this script only decides how the upstream-derived
 * part of the tree is rebuilt:
 *
 *   1. Every upstream skill body is copied, then `port/overrides/**` is replayed
 *      over the result. That layer carries this package's DSH-only files
 *      (currently `using-superpowers/references/dsh-tools.md`, which replaces
 *      the per-harness reference files upstream ships for Claude Code, Codex,
 *      Gemini, Pi, Antigravity, Hermes and Muse) and any first-party skill, a
 *      directory whose name upstream does not use.
 *   2. The transforms in `./lib/upstream-transforms.ts` rewrite upstream text
 *      that names another harness, another harness's home directory, or a bare
 *      script path.
 *   3. Every remaining `superpowers:` namespace prefix is stripped: the DSH
 *      skill registry addresses skills by bare name.
 *
 * A missing anchor fails the run loudly: upstream rewrote text this package
 * depends on, so a human must decide what the DSH wording becomes. Upstream is
 * free to adopt an adaptation itself, so a transform whose anchor is gone while
 * its replacement is already in place counts as satisfied rather than as a
 * dropped adaptation.
 *
 * @module scripts/sync-from-upstream
 */
import { existsSync, rmdirSync, rmSync } from 'node:fs'
import { cp, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, join, relative, resolve } from 'node:path'

import { ILLUSTRATIVE_PATHS, packageRoot, toPosix, walkFiles } from './lib/skill-tree.ts'
import {
  HELPER_COMMANDS,
  LEGACY_PATHS,
  SKIPPED_UPSTREAM_FILES,
  TRANSFORMS
} from './lib/upstream-transforms.ts'

const destSkills = join(packageRoot, 'skills')
const overridesRoot = join(packageRoot, 'port', 'overrides')
const defaultUpstream = join(packageRoot, 'refers', 'superpowers')

/**
 * The skill directories upstream ships. A directory in the generated tree that
 * is not on this list comes from the override layer, so it belongs to this
 * package rather than to upstream.
 */
const UPSTREAM_SKILLS = [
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
]

const TEXT_EXTENSIONS = new Set(['.md', '.markdown', '.txt', '.js', '.cjs', '.mjs', '.ts', '.sh', '.dot', '.html'])

/**
 * File paths under `root`, relative to it and always `/`-separated.
 * @returns the files in the order the shared walker reports them.
 */
async function walk(root: string): Promise<string[]> {
  return (await walkFiles(root)).map((file) => toPosix(relative(root, file)))
}

function isTextFile(rel: string): boolean {
  const dot = rel.lastIndexOf('.')
  const slash = rel.lastIndexOf('/')
  if (dot <= slash) return true
  return TEXT_EXTENSIONS.has(rel.slice(dot))
}

/**
 * Read a text file with LF line endings. Line endings depend on how a checkout
 * was configured (`core.autocrlf`), never on the skill content, so both the
 * comparisons and the synced output normalize them.
 */
async function readText(path: string): Promise<string> {
  return (await readFile(path, 'utf8')).replace(/\r\n/g, '\n')
}

function clip(line: string): string {
  const trimmed = line.trim()
  return trimmed.length > 100 ? `${trimmed.slice(0, 100)}...` : trimmed
}

/**
 * Locate the expected block in `text` line by line, so a check failure says
 * which line diverged instead of only that the whole block is absent.
 */
function describeMismatch(text: string, expected: string): string {
  const lines = text.split('\n')
  const wanted = expected.split('\n')
  for (let start = 0; start + wanted.length <= lines.length; start += 1) {
    if (lines[start] !== wanted[0]) continue
    for (let offset = 1; offset < wanted.length; offset += 1) {
      if (lines[start + offset] !== wanted[offset]) {
        return (
          `the block starts at line ${start + 1} and diverges at line ${start + offset + 1}:\n` +
          `        expected: ${JSON.stringify(wanted[offset])}\n` +
          `        actual:   ${JSON.stringify(lines[start + offset])}`
        )
      }
    }
    return `the block starts at line ${start + 1} but does not match completely`
  }
  return `the block's first line was not found: ${JSON.stringify(wanted[0])}`
}

function usage(problem?: string, code = 2): never {
  if (problem) console.error(`sync-from-upstream: ${problem}\n`)
  console.error('usage: node scripts/sync-from-upstream.ts [upstream-dir] [--out <dir>] [--check]')
  console.error('')
  console.error('  upstream-dir  obra/superpowers checkout (default: refers/superpowers)')
  console.error('  --out <dir>   read or write this skill tree instead of skills/')
  console.error('  --check       validate the tree against the DSH invariants; writes nothing')
  process.exit(code)
}

// ---- command line ------------------------------------------------------------

let upstreamArg: string | undefined
let outArg: string | undefined
let checkOnly = false

const argv = process.argv.slice(2)
for (let index = 0; index < argv.length; index += 1) {
  const arg = argv[index]
  if (arg === undefined) break
  if (arg === '--check') {
    checkOnly = true
  } else if (arg === '--out') {
    const value = argv[index + 1]
    if (!value || value.startsWith('--')) usage('--out needs a directory')
    outArg = value
    index += 1
  } else if (arg.startsWith('--out=')) {
    outArg = arg.slice('--out='.length)
  } else if (arg === '--help' || arg === '-h') {
    usage(undefined, 0)
  } else if (arg.startsWith('--')) {
    usage(`unknown option ${arg}`)
  } else if (upstreamArg === undefined) {
    upstreamArg = arg
  } else {
    usage(`unexpected extra argument ${arg}`)
  }
}

const dest = outArg === undefined ? destSkills : resolve(outArg)

// ---- check mode --------------------------------------------------------------

/**
 * Skill directories the override layer adds: an override directory whose name
 * no upstream skill uses is a first-party skill, and the checker must expect it.
 * @returns the first-party skill directory names, sorted.
 */
async function firstPartySkillDirs(): Promise<string[]> {
  const entries = await readdir(overridesRoot, { withFileTypes: true })
  return entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .filter((name) => !UPSTREAM_SKILLS.includes(name))
    .sort()
}

async function checkTree(root: string): Promise<void> {
  const problems: string[] = []
  const bad = (message: string): void => {
    problems.push(message)
  }

  if (!existsSync(root)) {
    console.error(`sync-from-upstream --check: no skill tree at ${root}`)
    process.exit(1)
  }

  const topDirs = (await readdir(root, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()
  const firstParty = await firstPartySkillDirs()
  const expectedDirs = [...UPSTREAM_SKILLS, ...firstParty].sort()
  if (topDirs.join('\n') !== expectedDirs.join('\n')) {
    const added = topDirs.filter((name) => !expectedDirs.includes(name))
    const removed = expectedDirs.filter((name) => !topDirs.includes(name))
    if (added.length > 0) bad(`unexpected skill directories: ${added.join(', ')}`)
    if (removed.length > 0) bad(`missing skill directories: ${removed.join(', ')}`)
  }
  for (const name of expectedDirs) {
    if (!existsSync(join(root, name, 'SKILL.md'))) bad(`${name}/SKILL.md is missing`)
  }
  for (const rel of SKIPPED_UPSTREAM_FILES) {
    if (existsSync(join(root, rel))) bad(`${rel} ships even though dsh-tools.md replaces it`)
  }

  // DSH-only files must match port/overrides byte for byte, or the next sync
  // would change them without anyone reviewing the difference.
  for (const rel of await walk(overridesRoot)) {
    const target = join(root, rel)
    if (!existsSync(target)) {
      bad(`${rel} is missing from the tree although port/overrides ships it`)
      continue
    }
    const [shipped, override] = await Promise.all([
      readText(target).catch(() => null),
      readText(join(overridesRoot, rel)).catch(() => null)
    ])
    if (shipped === null || override === null) bad(`${rel}: cannot compare text with port/overrides`)
    else if (shipped !== override) bad(`${rel} differs from port/overrides/${rel}`)
  }

  const files = await walk(root)
  for (const rel of files) {
    if (!isTextFile(rel)) continue
    const text = await readText(join(root, rel))
    const mappingReference = rel.startsWith('using-superpowers/references/')

    for (const [index, line] of text.split('\n').entries()) {
      const where = `${rel}:${index + 1}`
      if (!mappingReference && line.includes('superpowers:')) {
        bad(`${where}: upstream namespace prefix survived: ${clip(line)}`)
      }
      for (const legacy of LEGACY_PATHS) {
        if (line.includes(legacy)) bad(`${where}: another harness's home path survived (${legacy}): ${clip(line)}`)
      }
    }

    // A helper named in prose must name the interpreter it runs under.
    if (!mappingReference) {
      for (const span of text.matchAll(/`([^`\n]+)`/g)) {
        const command = span[1]
        if (command === undefined) continue
        const match = /^(?:\.\.\/[a-z0-9-]+\/)?scripts\/([A-Za-z0-9._-]+)/.exec(command)
        if (!match) continue
        const helper = match[1]
        if (helper === undefined) continue
        if (ILLUSTRATIVE_PATHS.has(`scripts/${helper}`)) continue
        if (!HELPER_COMMANDS.has(helper)) continue
        if (!/^(bash|node) /.test(command)) bad(`${rel}: helper invocation does not name its interpreter: ${command}`)
      }
    }

    // A shipped helper must call its sibling helpers through ${BASH:-bash}.
    if (rel.includes('/scripts/')) {
      for (const match of text.matchAll(/(?:^|[=(|&;]\s*)"\$(?:sdd|here)\//gm)) {
        bad(`${rel}: nested helper call is not wrapped in \${BASH:-bash}: ${clip(match[0])}`)
      }
    }
  }

  // Every adaptation must still be visible in the tree.
  for (const transform of TRANSFORMS) {
    if (transform.find === transform.replace) continue
    const target = join(root, transform.file)
    if (!existsSync(target)) {
      bad(`${transform.file}: transform target is missing (${transform.name})`)
      continue
    }
    const text = await readText(target)
    // A replacement may legitimately repeat the anchor text it was built from
    // (a block that keeps its first line), so test the anchor against the text
    // that remains once the DSH replacement is removed.
    const withoutReplacement = transform.replace.length > 0 ? text.replaceAll(transform.replace, '') : text
    if (withoutReplacement.includes(transform.find)) {
      bad(`${transform.file}: upstream anchor still present - ${transform.name}`)
    }
    if (transform.replace.length > 0 && !text.includes(transform.replace)) {
      bad(`${transform.file}: DSH adaptation missing - ${transform.name}\n      ${describeMismatch(text, transform.replace)}`)
    }
  }

  const unique = [...new Set(problems)]
  if (unique.length > 0) {
    console.error(`sync-from-upstream --check: ${unique.length} problem(s) in ${root}\n`)
    for (const problem of unique) console.error(`  - ${problem}`)
    process.exit(1)
  }
  console.log(`sync-from-upstream --check: OK - ${root} satisfies the DSH invariants`)
  const firstPartyNote = firstParty.length === 0 ? '' : ` (${firstParty.length} first-party)`
  console.log(`  ${expectedDirs.length} skills${firstPartyNote}, ${files.length} files, ${TRANSFORMS.length} adaptations`)
}

// ---- sync mode ---------------------------------------------------------------

async function syncFromUpstream(upstreamRoot: string): Promise<void> {
  const staging = join(dirname(dest), `${basename(dest)}.sync-tmp`)
  const parentDir = dirname(dest)
  const parentExisted = existsSync(parentDir)

  const abort = (message: string): never => {
    rmSync(staging, { recursive: true, force: true })
    if (!parentExisted) {
      // Remove the container this run created, but never a directory that was
      // already there or one that holds anything else.
      try {
        rmdirSync(parentDir)
      } catch {
        /* not empty, or not ours to remove */
      }
    }
    console.error(`\n[FAIL] ${message}\n`)
    process.exit(1)
  }

  const upstreamSkills = join(upstreamRoot, 'skills')
  const upstreamStats = await stat(upstreamSkills).catch(() => null)
  if (!upstreamStats?.isDirectory()) abort(`no skills/ directory in ${upstreamRoot}`)

  // A new (or removed) upstream skill must be a deliberate decision: it changes
  // the skill catalog, the README tables, and possibly the DSH adaptations.
  const upstreamSkillDirs = (await readdir(upstreamSkills, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort()
  if (upstreamSkillDirs.join('\n') !== [...UPSTREAM_SKILLS].sort().join('\n')) {
    const added = upstreamSkillDirs.filter((name) => !UPSTREAM_SKILLS.includes(name))
    const removed = UPSTREAM_SKILLS.filter((name) => !upstreamSkillDirs.includes(name))
    abort(
      'the upstream skill set changed - decide before syncing:\n' +
        (added.length > 0 ? `  added upstream:   ${added.join(', ')}\n` : '') +
        (removed.length > 0 ? `  removed upstream: ${removed.join(', ')}\n` : '') +
        '  Update UPSTREAM_SKILLS in this script and the README skill tables.'
    )
  }

  // Report the upstream version so the package can record it.
  let upstreamVersion = 'unknown'
  try {
    const manifest = JSON.parse(await readFile(join(upstreamRoot, '.claude-plugin', 'plugin.json'), 'utf8'))
    upstreamVersion = manifest.version ?? 'unknown'
  } catch {
    /* the version is informational only */
  }

  const anchorProblems: string[] = []
  /** Adaptations that fired or that upstream already satisfies. */
  const appliedNames = new Set<string>()
  /** Adaptations this run rewrote from upstream text. */
  const rewritten = new Set<string>()
  /** Adaptations whose anchor upstream adopted itself between releases. */
  const adoptedUpstream = new Set<string>()
  /** Adaptations whose target file this run actually visited. */
  const visited = new Set<string>()

  /** Apply every transform whose `file` matches, asserting the anchor exists. */
  const applyTransforms = (rel: string, text: string): string => {
    for (const transform of TRANSFORMS) {
      if (transform.file !== rel) continue
      if (transform.find === transform.replace) continue
      visited.add(transform.name)
      const count = text.split(transform.find).length - 1
      if (count === 0) {
        // Upstream may have adopted the adaptation itself. That is success only
        // when the replacement is already in place; otherwise upstream reworded
        // text this package depends on and a human must decide the DSH wording.
        if (transform.replace.length === 0 || text.includes(transform.replace)) {
          appliedNames.add(transform.name)
          if (transform.replace.length > 0) adoptedUpstream.add(transform.name)
          continue
        }
        anchorProblems.push(
          `anchor missing in ${rel} for "${transform.name}"\n      find: ${JSON.stringify(transform.find.slice(0, 120))}`
        )
        continue
      }
      // `sweep` transforms rewrite every occurrence of a phrase that legitimately
      // repeats (prompt fixtures, variant docs); the rest must match exactly once
      // so a moved anchor is caught rather than silently half-rewritten.
      if (count > 1 && !transform.sweep) {
        anchorProblems.push(`anchor matched ${count} times in ${rel} for "${transform.name}"`)
        continue
      }
      text = transform.sweep ? text.replaceAll(transform.find, transform.replace) : text.replace(transform.find, transform.replace)
      appliedNames.add(transform.name)
      rewritten.add(transform.name)
    }
    return text
  }

  await rm(staging, { recursive: true, force: true })
  await mkdir(staging, { recursive: true })

  const upstreamFiles = await walk(upstreamSkills)
  let copied = 0
  let stripped = 0

  for (const rel of upstreamFiles) {
    if (SKIPPED_UPSTREAM_FILES.includes(rel)) continue
    const source = join(upstreamSkills, rel)
    const target = join(staging, rel)
    await mkdir(dirname(target), { recursive: true })

    if (!isTextFile(rel)) {
      await cp(source, target)
      copied += 1
      continue
    }

    let text = await readText(source)
    text = applyTransforms(rel, text)

    const namespaced = text.split('superpowers:').length - 1
    if (namespaced > 0) {
      text = text.replaceAll('superpowers:', '')
      stripped += namespaced
    }

    await writeFile(target, text, 'utf8')
    copied += 1
  }

  // DSH-only files replace upstream text wholesale.
  for (const rel of await walk(overridesRoot)) {
    const target = join(staging, rel)
    await mkdir(dirname(target), { recursive: true })
    await cp(join(overridesRoot, rel), target)
    copied += 1
  }

  // A transform that names a file the upstream tree no longer ships has been
  // silently dropped, which is exactly what this check exists to prevent.
  for (const transform of TRANSFORMS) {
    if (transform.find === transform.replace) continue
    if (!upstreamFiles.includes(transform.file) && !SKIPPED_UPSTREAM_FILES.includes(transform.file)) {
      anchorProblems.push(`transform target ${transform.file} is not in the upstream tree ("${transform.name}")`)
    } else if (!visited.has(transform.name)) {
      anchorProblems.push(`transform never ran on ${transform.file} ("${transform.name}")`)
    }
  }

  if (anchorProblems.length > 0) {
    abort(
      `${anchorProblems.length} DSH adaptation anchor(s) no longer match:\n    - ${anchorProblems.join('\n    - ')}\n` +
        '  Upstream changed this text. Decide the DSH wording, update TRANSFORMS, and rerun.'
    )
  }

  // Everything applied: swap the staging tree in.
  await rm(dest, { recursive: true, force: true })
  await rename(staging, dest)

  // Guard the recorded upstream version.
  let recorded: string | undefined
  try {
    const pkg = JSON.parse(await readFile(join(packageRoot, 'package.json'), 'utf8'))
    recorded = pkg.dsh?.superpowersUpstream
  } catch {
    /* package.json is optional for an inspection run */
  }
  if (recorded !== undefined && recorded !== `v${upstreamVersion}`) {
    console.warn(
      `[warn] package.json records dsh.superpowersUpstream="${recorded}" but the checkout is "v${upstreamVersion}".\n` +
        '       Update package.json and the READMEs after reviewing the diff.'
    )
  }

  console.log(`synced ${copied} files from obra/superpowers v${upstreamVersion} into ${dest}`)
  console.log(`  namespace prefixes stripped: ${stripped}`)
  console.log(`  adaptations rewritten from upstream: ${rewritten.size}`)
  console.log(`  adaptations upstream had already adopted: ${adoptedUpstream.size}`)
  for (const name of [...adoptedUpstream].sort()) console.log(`    - ${name}`)
  console.log(`  adaptations satisfied in total: ${appliedNames.size} of ${TRANSFORMS.length}`)
  console.log('  dsh-only overrides copied from port/overrides/')
  console.log(`  upstream basis recorded in package.json: ${recorded ?? '(not recorded yet)'}`)
}

if (checkOnly) {
  await checkTree(dest)
} else {
  const upstreamRoot = resolve(upstreamArg ?? defaultUpstream)

  // A sync replaces the destination wholesale, so refuse anything that is not
  // obviously a skill tree. A missing destination is fine: it is being created.
  if (dest === resolve(packageRoot)) usage(`refusing to sync into the package root: ${dest}`)
  if (dirname(dest) === dest) usage(`refusing to sync into a filesystem root: ${dest}`)
  if (existsSync(dest) && !existsSync(join(dest, 'using-superpowers', 'SKILL.md'))) {
    usage(`refusing to replace ${dest}: it does not look like a synced skill tree`)
  }

  await syncFromUpstream(upstreamRoot)
}
