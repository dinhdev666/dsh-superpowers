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
 *   2. The transforms below rewrite upstream text that names another harness,
 *      another harness's home directory, or a bare script path.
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

/** Per-harness reference files upstream ships that this package replaces with dsh-tools.md. */
const SKIP = [
  'using-superpowers/references/antigravity-tools.md',
  'using-superpowers/references/claude-code-tools.md',
  'using-superpowers/references/codex-tools.md',
  'using-superpowers/references/gemini-tools.md',
  'using-superpowers/references/hermes-tools.md',
  'using-superpowers/references/muse-tools.md',
  'using-superpowers/references/pi-tools.md'
]

const DSH_HOME = '$DSH_HOME'

/** Home directories other harnesses document, which must not survive the sync. */
const LEGACY_PATHS = ['~/.claude/skills/', '~/.superpowers/']

/** Helpers the skills invoke; they need an interpreter because Windows has no Unix exec bit. */
const HELPER_COMMANDS = new Set([
  'sdd-workspace',
  'sdd-repo',
  'task-brief',
  'review-package',
  'task-start',
  'task-done',
  'render-graphs.js'
])

interface Transform {
  name: string
  file: string
  find: string
  replace: string
  /** True when the phrase legitimately repeats, so every occurrence is rewritten. */
  sweep?: boolean
}

/**
 * Explicit rewrites applied before the namespace strip. Each entry must match
 * exactly once (or, with `sweep`, at least once), or the sync aborts.
 */
const TRANSFORMS: Transform[] = [
  {
    name: 'using-superpowers: drop the upstream subagent stop gate',
    file: 'using-superpowers/SKILL.md',
    find: '<SUBAGENT-STOP>\nIf you were dispatched as a subagent to execute a specific task, ignore this skill.\n</SUBAGENT-STOP>\n\n',
    replace: ''
  },
  {
    name: 'using-superpowers: DSH platform reference replaces the harness list',
    file: 'using-superpowers/SKILL.md',
    find: [
      'If your harness appears here, read its reference file for special instructions:',
      '',
      '- Claude Code: `references/claude-code-tools.md`',
      '- Codex: `references/codex-tools.md`',
      '- Pi: `references/pi-tools.md`',
      '- Antigravity: `references/antigravity-tools.md`',
      '- Hermes Agent: `references/hermes-tools.md`',
      '- Muse: `references/muse-tools.md`'
    ].join('\n'),
    replace: [
      'This package is the DeepSeek Harness home of these skills. Its platform',
      'reference is',
      '`references/dsh-tools.md`: the Claude-Code \u2192 DSH tool mapping plus the',
      'DSH-specific mechanisms these skills rely on (`skill`, `subagent` /',
      '`subagent_fork`, `workflow`, `goal`, and the Windows `pwsh` notes).',
      '',
      '## Invoking skills on DSH',
      '',
      'Call the `skill` tool with the exact skill name from the catalog before',
      'acting on a task that names or clearly matches that skill:',
      '',
      '- Load applicable skills FIRST, then follow their full instructions.',
      '- Skills are addressable by bare name: `brainstorming`, `writing-plans`,',
      '  `systematic-debugging`, `test-driven-development`, `using-git-worktrees`,',
      '  `subagent-driven-development`, `dispatching-parallel-agents`, and the rest.',
      '- `using-superpowers` itself is discoverable the same way.'
    ].join('\n')
  },
  // NOTE: upstream rewrote brainstorming and now names its companion as a bare
  // `visual-companion.md` itself, so the old transform that rewrote
  // `skills/brainstorming/visual-companion.md` has been removed. Re-add one if a
  // future release regresses to the `skills/...` form.
  {
    name: 'brainstorming: DSH platform note for the visual companion',
    file: 'brainstorming/visual-companion.md',
    find: 'Browser-based visual brainstorming companion for showing mockups, diagrams, and options.\n',
    replace: [
      'Browser-based visual brainstorming companion for showing mockups, diagrams, and options.',
      '',
      '## Platform notes (DeepSeek Harness)',
      '',
      'The companion server is `scripts/server.cjs` - plain Node.js, so it runs',
      'anywhere Node runs, including Windows. The `start-server.sh` /',
      '`stop-server.sh` helpers are bash-only, and on Windows `bash` may resolve to',
      'the WSL stub rather than Git Bash; prefer the Node server there.',
      '',
      '- Start it through your shell tool (`pwsh` on Windows, `bash` on POSIX) with',
      '  `run_in_background: true`, so it survives across conversation turns:',
      '',
      '  ```sh',
      '  node scripts/server.cjs --project-dir <path> --open',
      '  ```',
      '',
      '  If your environment reaps background processes, run it in the foreground',
      '  (`--foreground`) and let the shell tool\'s background mechanism own it.',
      '- Read the URL from `$STATE_DIR/server-info`, or from the JSON the server',
      '  prints on startup.',
      '- Stop it with `job_kill` on the background job, or by killing the process.',
      '- Restart it with the same `--project-dir`: it reuses the port, so an open',
      '  tab reconnects on its own.',
      '',
      'The per-platform section below documents Claude Code, Codex, Gemini CLI,',
      'Copilot CLI, and Cursor launch recipes. On DSH use the commands above; where',
      'a recipe sets `run_in_background: true` (or an equivalent) on its "Bash" or',
      '"Shell" tool call, that means the `pwsh` tool here, or `bash` on POSIX.',
      ''
    ].join('\n')
  },
  {
    name: 'executing-plans: DSH availability of subagents',
    file: 'executing-plans/SKILL.md',
    find: [
      '- You have a plan from superpowers:writing-plans and your human partner',
      '  chose inline execution at the handoff.',
      '- Your harness has no subagent tool (see the per-platform references in',
      '  `../using-superpowers/references/`). Never fabricate a dispatch; run',
      '  the plan here.'
    ].join('\n'),
    replace: [
      '- You have a plan from writing-plans and your human partner chose inline',
      '  (Native) execution at the handoff.',
      '- No subagent tool is available in this session, or your human partner',
      '  chose Native. On the DeepSeek Harness `subagent` / `subagent_fork`',
      '  normally ARE available (see `../using-superpowers/references/dsh-tools.md`),',
      '  so prefer subagent-driven-development; run the plan here when the work',
      '  must stay in one context. Never fabricate a dispatch.'
    ].join('\n')
  },
  // Helper invocations are anchored on the backticked command only, never the
  // prose around it: upstream rewords that prose every release. DSH needs the
  // `bash` prefix because Windows has no Unix executable bit, and because
  // package extractors strip it even on POSIX. Upstream v7.1.0 adopted the
  // prefix itself, so these anchors are gone there; the sync treats "anchor
  // gone but replacement present" as satisfied.
  {
    name: 'executing-plans: invoke sdd-workspace through bash',
    file: 'executing-plans/SKILL.md',
    find: '`../subagent-driven-development/scripts/sdd-workspace PLAN_FILE`',
    replace: '`bash ../subagent-driven-development/scripts/sdd-workspace PLAN_FILE`'
  },
  {
    name: 'executing-plans: invoke task-start through bash',
    file: 'executing-plans/SKILL.md',
    find: '`scripts/task-start PLAN_FILE N`',
    replace: '`bash scripts/task-start PLAN_FILE N`'
  },
  {
    name: 'executing-plans: invoke task-done through bash',
    file: 'executing-plans/SKILL.md',
    find: '`scripts/task-done PLAN_FILE N BASE -- <test command>`',
    replace: '`bash scripts/task-done PLAN_FILE N BASE -- <test command>`'
  },
  {
    name: 'executing-plans: invoke review-package through bash',
    file: 'executing-plans/SKILL.md',
    find: '`../subagent-driven-development/scripts/review-package PLAN_FILE MERGE_BASE HEAD`',
    replace: '`bash ../subagent-driven-development/scripts/review-package PLAN_FILE MERGE_BASE HEAD`'
  },
  {
    name: 'executing-plans: task-start calls task-brief through bash',
    file: 'executing-plans/scripts/task-start',
    find: 'out=$("$sdd/task-brief" "$plan" "$n")',
    replace: 'out=$("${BASH:-bash}" "$sdd/task-brief" "$plan" "$n")'
  },
  {
    name: 'executing-plans: task-done calls sdd-workspace through bash',
    file: 'executing-plans/scripts/task-done',
    find: 'dir=$("$sdd/sdd-workspace" "$plan")',
    replace: 'dir=$("${BASH:-bash}" "$sdd/sdd-workspace" "$plan")'
  },
  {
    // v7.1.0 dropped the codex-tools.md link from this sentence, so the anchor
    // now names only gemini-tools.md. The replacement is unchanged.
    name: 'writing-skills: DSH skills directory replaces the cross-harness paths',
    file: 'writing-skills/SKILL.md',
    find: "**Personal skills live in your runtime's skills directory** (`~/.claude/skills/` on Claude Code) \u2014 see [gemini-tools.md](../using-superpowers/references/gemini-tools.md) for the path on Gemini CLI. Codex, Copilot CLI, and Gemini CLI all also recognize `~/.agents/skills/` as a cross-runtime alias.",
    replace:
      "**Personal skills live in your runtime's skills directory**: on the DeepSeek Harness, that is `" +
      DSH_HOME +
      '/skills/` (user level, discovered automatically by `skill-filesystem`), the project `.dsh/skills/` / ' +
      '`.agents/skills/` roots, or \u2014 for packaged skills \u2014 the `skills/` directory inside a plugin bundle like this ' +
      'one. See [dsh-tools.md](../using-superpowers/references/dsh-tools.md) for the full mechanism.'
  },
  // NOTE: up to v7.0.0 `subagent-driven-development/SKILL.md` carried a hook
  // dialogue naming `~/.config/superpowers/hooks/`, which this package rewrote to
  // the DSH home. v7.0.1 removed that example when it moved its long sections
  // into `references/`, so the transform is gone rather than retargeted.
  {
    // v7.0.1 moved this doc out of the skill root into `references/`, which made
    // it part of the shipped tree. Its scenario fixtures all tell the agent to
    // look in Claude Code's personal skills directory; on DSH that path is wrong,
    // and the fixture is useless if the agent probes a directory that is not
    // there. Every occurrence is the same phrase, hence `sweep`.
    name: 'writing-skills: test scenarios probe the DSH skills directory',
    file: 'writing-skills/references/CLAUDE_MD_TESTING.md',
    find: '~/.claude/skills/',
    replace: DSH_HOME + '/skills/',
    sweep: true
  },
  {
    // This reference's title and baseline address CLAUDE.md, the file a harness
    // auto-loads as durable instructions. DSH has no such file: it reads
    // `AGENTS.md` (see dsh-tools.md). The scenarios themselves stay upstream
    // text; only the framing gets the DSH convention.
    name: 'writing-skills: CLAUDE.md testing reference names the DSH convention',
    file: 'writing-skills/references/CLAUDE_MD_TESTING.md',
    find: [
      '# Testing CLAUDE.md Skills Documentation',
      '',
      'Testing different documentation variants to find what actually makes agents discover and use skills under pressure.'
    ].join('\n'),
    replace: [
      '# Testing CLAUDE.md Skills Documentation',
      '',
      'Testing different documentation variants to find what actually makes agents discover and use skills under pressure.',
      '',
      '> **DeepSeek Harness note.** DSH does not auto-load `CLAUDE.md`; durable',
      '> project instructions live in `AGENTS.md` (`~/.dsh/AGENTS.md` at user',
      '> level). Read every "CLAUDE.md" reference below as `AGENTS.md`. The',
      '> scenario paths already point at `$DSH_HOME/skills/`, the DSH user skill',
      '> root. The scenarios themselves are unchanged: they test whether',
      '> documentation makes an agent discover a skill under pressure, not which',
      '> path ships it.'
    ].join('\n')
  },
  {
    name: 'diagnosing-superpowers: case workspace lives under the DSH home',
    file: 'diagnosing-superpowers/SKILL.md',
    find: '`~/.superpowers/diagnosing-superpowers/<session-id>/`',
    replace: '`' + DSH_HOME + '/diagnosing-superpowers/<session-id>/`'
  },
  {
    name: 'diagnosing-superpowers: case template uses the DSH home',
    file: 'diagnosing-superpowers/templates/case.md',
    find: 'Workspace: ~/.superpowers/diagnosing-superpowers/<session-id>/',
    replace: 'Workspace: ' + DSH_HOME + '/diagnosing-superpowers/<session-id>/'
  },
  {
    name: 'diagnosing-superpowers: report template uses the DSH home',
    file: 'diagnosing-superpowers/templates/report.md',
    find: 'Report path: ~/.superpowers/diagnosing-superpowers/<session-id>/report.md',
    replace: 'Report path: ' + DSH_HOME + '/diagnosing-superpowers/<session-id>/report.md'
  },
  {
    name: 'diagnosing-superpowers: DSH session discovery facts',
    file: 'diagnosing-superpowers/references/session-discovery.md',
    find: 'limitation and ask for the missing path, export, or identifying detail.',
    replace: [
      'limitation and ask for the missing path, export, or identifying detail.',
      '',
      '## DeepSeek Harness',
      '',
      'Verified in this environment; confirm it against the records you actually read.',
      '',
      '- Transcripts: `' + DSH_HOME + '/sessions/<slugified-cwd>/session-<uuid>/session*.jsonl.zstd`',
      '  (`' + DSH_HOME + '` defaults to `~/.dsh`). The slug is the working directory with',
      '  separators and non-alphanumeric characters folded to `-`, wrapped in `--`.',
      '- Child sessions \u2014 work dispatched through `subagent` / `subagent_fork` \u2014 are',
      '  peer directories under the same slug whose header record carries',
      '  `delegationDepth: 1`.',
      '- The schema version is in the filename (`session.v4.jsonl.zstd`; older files',
      '  are `session.v3.jsonl.zstd` or `session.jsonl.zstd`). Read the header',
      "  record's `version` instead of guessing from the name.",
      '- Each file is a concatenation of independent zstd frames, and the `zstd` CLI',
      '  is usually absent. See `../using-superpowers/references/dsh-tools.md` for the',
      '  frame-by-frame Node decompression command.',
      '- Records are JSON lines carrying `type`, `seq`, `time`, and `data`. Establish',
      '  what each type means from the records themselves \u2014 never import a meaning',
      '  from another harness.'
    ].join('\n')
  }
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
  for (const rel of SKIP) {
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
    if (SKIP.includes(rel)) continue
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

    await writeFile(target, text.replace(/\r\n/g, '\n'), 'utf8')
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
    if (!upstreamFiles.includes(transform.file) && !SKIP.includes(transform.file)) {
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
