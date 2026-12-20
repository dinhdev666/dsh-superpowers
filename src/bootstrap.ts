/**
 * The session bootstrap: the DeepSeek Harness counterpart of upstream's
 * `SessionStart` hook.
 *
 * Upstream superpowers injects the full `using-superpowers` skill into the
 * model context at the start of every session (`hooks/session-start`), because
 * the rule that skill carries - invoke a relevant skill before acting - only
 * shapes behaviour while it is always present. The upstream porting guide calls
 * that injection the whole integration and "the one non-negotiable capability".
 *
 * This bundle does not rely on a shell hook, so the supported equivalent is a
 * system-prompt section: the text is admitted into the session log as a system message and
 * re-rendered from it on resume, which is what makes the bootstrap durable
 * rather than a per-turn reminder. Sections whose provider returns empty text
 * are withdrawn, which is how a subagent session skips the bootstrap: upstream
 * skips it too, so a worker does not restart the controller workflow its parent
 * already authorized.
 *
 * @module dsh-superpowers/bootstrap
 */

import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { LOG_PREFIX, SKILL_FILE_NAME } from './constants.ts'
import { parseSkillDocument } from './frontmatter.ts'
import type { AssembleContext, HostLogger, PromptSessionHeader } from './types.ts'

/** The skill whose body becomes the bootstrap, as in upstream's hook. */
export const BOOTSTRAP_SKILL = 'using-superpowers'

/** Section name; the nearest scope wins a duplicate name. */
export const BOOTSTRAP_SECTION_NAME = 'superpowers:bootstrap'

/**
 * Placement: after the deployment persona prefix (0) and before the harness's
 * plan and team policy sections (500 and 600), so the "invoke a skill first"
 * rule is read before any workflow guidance that follows it.
 */
export const BOOTSTRAP_ORDER = 100

/** Opening line, shared with the test suite so the injection is recognizable. */
export const BOOTSTRAP_MARKER = '<EXTREMELY_IMPORTANT>\nYou have superpowers.'

/** Closing tag, mirroring upstream's hook. */
const BOOTSTRAP_CLOSE = '</EXTREMELY_IMPORTANT>'

/** Intro paragraph: upstream's hook wording, retargeted at DSH's `skill` tool. */
const BOOTSTRAP_INTRO = [
  '**Below is the full content of your `using-superpowers` skill - your',
  'introduction to using skills. It is ALREADY LOADED - you are currently',
  'following it. Do NOT call the `skill` tool to load `using-superpowers`',
  "again - that would be redundant. For every other skill, call the `skill`",
  "tool with the skill's bare name.**"
].join('\n')

/**
 * The action vocabulary the skills use, mapped to the tools DSH actually
 * exposes. Upstream appends the same kind of block to its bootstrap; the full
 * table lives in the skill's own `references/dsh-tools.md`, whose absolute path
 * is included because the catalog does not expose the skill's base directory.
 * @param skillDir - absolute directory holding the using-superpowers skill.
 */
function toolMapping(skillDir: string): string {
  const reference = `${skillDir.replace(/[\\/]+$/, '')}/references/dsh-tools.md`
  return [
    '**DeepSeek Harness tool mapping.** Substitute these for the tool names the',
    `skills use; the full reference is at \`${reference}\`.`,
    '',
    '- Run a command -> `pwsh` on Windows, `bash` on POSIX. Long-running work:',
    '  `run_in_background: true`, then `job_output` / `job_list` / `job_kill`.',
    '  Shell calls are stateless: pass `workdir` or use `git -C`; `cd` and',
    '  exported variables do not survive into the next call.',
    '- Read, create, or edit a file -> `read`, `write`, `edit`; find files ->',
    '  `glob`; search contents -> `grep`; multi-file patch or delete ->',
    '  `apply_patch`.',
    '- Track work -> `todo_write` when mounted (each call replaces the whole',
    '  list); otherwise use the plan ledger or checklist.',
    '- Dispatch a subagent -> `subagent` (fresh context) or `subagent_fork`',
    '  (inherits this conversation). It returns an agent name; continue with',
    '  `send_message({ agent: "<name>", ... })`, and use `list_agents` /',
    '  `wait_agent` to inspect or wait. A fresh child starts in the caller\'s',
    '  workspace directory but not this skill directory. There is no generic',
    '  agent type; optional route fields are `provider` + `model` (and',
    '  `reasoning_effort` with both) from `list_subagent_models`.',
    '- Ask your human partner -> `ask_user_question` for concrete choices or',
    '  confirmation; ask open-ended questions in plain text. Web -> `web_search`',
    '  when mounted / `web_fetch`; images -> `read_image`.',
    '- Worktrees -> `enter_worktree` / `exit_worktree` when mounted. Exit only',
    '  returns to the source checkout; cleanup is explicit.',
    '- Load any other skill -> the `skill` tool, by bare name (`brainstorming`,',
    '  `writing-plans`, ...).',
    '- This bundle uses no shell hook: automatic bootstrap is the',
    '  `superpowers:bootstrap` section. DSH loads project `AGENTS.md` and',
    '  `CLAUDE.md`; prefer `AGENTS.md`. User skills live in `$DSH_HOME/skills/`.'
  ].join('\n')
}

/**
 * Whether a session is one this bootstrap must not reach.
 * @param header - the session header an assembly context carries, when any.
 * @returns true for a dispatched subagent session, false for a top-level one.
 */
export function isSubagentSession(header: PromptSessionHeader | undefined): boolean {
  if (header === undefined) return false
  if (header.origin === 'subagent') return true
  // `parentSession` also marks side conversations and rewind children, so it is
  // not evidence of dispatched work. Depth remains a fallback for a session
  // created before `origin` was recorded.
  return typeof header.delegationDepth === 'number' && header.delegationDepth > 0
}

/**
 * Wrap a skill body the way DSH's bootstrap section carries it.
 * @param body - the `using-superpowers` body, frontmatter already stripped.
 * @returns the complete system-prompt section text.
 */
export function composeBootstrap(
  body: string,
  skillDir = '<using-superpowers-skill-dir>',
): string {
  return [
    BOOTSTRAP_MARKER,
    '',
    BOOTSTRAP_INTRO,
    '',
    body.trim(),
    '',
    toolMapping(skillDir),
    '',
    BOOTSTRAP_CLOSE,
    ''
  ].join('\n')
}

/** Where the bootstrap skill lives and where diagnostics go. */
export interface BootstrapOptions {
  /** Directory that holds the skill folders. */
  readonly root: string
  /** Optional sink for the read failure diagnostic. */
  readonly logger?: HostLogger | undefined
}

/** The bootstrap text provider plus a cache invalidation hook for live roots. */
export interface BootstrapTextProvider {
  /** Return the bootstrap for top-level sessions and empty text for subagents. */
  (context: AssembleContext): string
  /** Drop a cached successful load so the next assembly re-reads the file. */
  invalidate(): void
}

/** Include the OS error code when a read failure carries one. */
function describeReadError(error: unknown): string {
  if (error instanceof Error) {
    const code = (error as NodeJS.ErrnoException).code
    return code === undefined ? error.message : `${code}: ${error.message}`
  }
  return String(error)
}

interface BootstrapCandidate {
  readonly path: string
  readonly directory: string
}

/** Resolve only a symlink to its target, leaving an ordinary path unchanged. */
function resolvedEntryPath(path: string): string {
  try {
    return lstatSync(path).isSymbolicLink() ? realpathSync(path) : path
  } catch {
    return path
  }
}

/** The bootstrap entry forms discovery accepts, in precedence order. */
function bootstrapCandidates(root: string): readonly BootstrapCandidate[] {
  const directory = join(root, BOOTSTRAP_SKILL)
  const flatPath = join(root, `${BOOTSTRAP_SKILL}.md`)
  return [
    { path: join(directory, SKILL_FILE_NAME), directory: resolvedEntryPath(directory) },
    { path: flatPath, directory: dirname(resolvedEntryPath(flatPath)) },
  ]
}

/**
 * Build the section's text provider.
 *
 * A successful body is cached because the provider runs for every assembly.
 * Failures are never cached: a missing, unreadable, or invalid skill file
 * withdraws the registered section (empty text) and is reported once per
 * distinct failure instead of failing the plugin, so repairing the file
 * recovers without a reload. A watcher can call {@link BootstrapTextProvider.invalidate}
 * to drop a successful cache after the skill is edited.
 *
 * @param options - skill root and optional logger.
 * @returns a provider that yields the bootstrap for top-level sessions only.
 */
export function createBootstrapText(
  options: BootstrapOptions,
): BootstrapTextProvider {
  let cached: string | undefined
  let lastFailure: string | undefined

  const load = (): string => {
    if (cached !== undefined) return cached
    const failures: string[] = []
    for (const candidate of bootstrapCandidates(options.root)) {
      let text: string
      try {
        text = readFileSync(candidate.path, 'utf8')
      } catch (error) {
        failures.push(`cannot read ${candidate.path} (${describeReadError(error)})`)
        continue
      }
      const parsed = parseSkillDocument(text)
      if (!parsed.ok) {
        failures.push(`${candidate.path} is invalid (${parsed.reason})`)
        continue
      }
      cached = composeBootstrap(parsed.body, candidate.directory)
      lastFailure = undefined
      return cached
    }
    const failure = failures.join('; ')
    if (lastFailure !== failure) {
      lastFailure = failure
      options.logger?.warn(
        `${LOG_PREFIX} ${failure}; the registered session bootstrap section is withdrawn`,
      )
    }
    return ''
  }

  const provider = ((context: AssembleContext): string =>
    isSubagentSession(context.session?.header) ? '' : load()) as BootstrapTextProvider
  provider.invalidate = (): void => {
    cached = undefined
  }
  return provider
}
