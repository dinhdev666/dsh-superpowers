/**
 * The DSH adaptation catalogue replayed over the upstream-derived skill tree.
 *
 * The sync command owns reading and writing the tree; this module owns only
 * the data it applies. Keeping the rewrites separate makes the catalogue easy
 * to review without scrolling through filesystem and CLI handling, and this
 * module has no side effects at import time.
 *
 * @module scripts/lib/upstream-transforms
 */

/** Per-harness reference files upstream ships that this package replaces with dsh-tools.md. */
export const SKIPPED_UPSTREAM_FILES = [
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
export const LEGACY_PATHS = ['~/.claude/skills/', '~/.superpowers/']

/** Helpers the skills invoke; they need an interpreter because Windows has no Unix exec bit. */
export const HELPER_COMMANDS = new Set([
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
export const TRANSFORMS: Transform[] = [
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
      'Resolve helper paths from the `brainstorming` skill\'s base directory',
      '(the `skill` tool reports it as "Base directory for this skill"). The',
      'flags `--project-dir`, `--open`, and `--foreground` belong to the',
      '`scripts/start-server.sh` launcher; `scripts/server.cjs` reads',
      '`BRAINSTORM_*` environment variables and does not parse command-line flags.',
      '',
      '- Start it as a DSH background job (`run_in_background: true`), so it',
      '  survives across conversation turns. On POSIX:',
      '',
      '  ```sh',
      '  bash "<brainstorming-skill-dir>/scripts/start-server.sh" \\',
      '    --project-dir "$PWD" --open --foreground',
      '  ```',
      '',
      '  On Windows call Git for Windows\' `bash.exe` explicitly from `pwsh`;',
      '  ```powershell',
      '  & \'C:\\Program Files\\Git\\bin\\bash.exe\' "<brainstorming-skill-dir>/scripts/start-server.sh" `',
      '    --project-dir $PWD --open --foreground',
      '  ```',
      '',
      '- The launcher prints startup JSON with `url`, `screen_dir`, and `state_dir`.',
      '  Save those values in the conversation or plan ledger. `$STATE_DIR` is not',
      '  exported into later DSH shell calls.',
      '- If you did not capture stdout, read',
      '  `<project>/.superpowers/brainstorm/<session>/state/server-info`.',
      '- Stop it with `job_kill` on the background job, or with the',
      '  `scripts/stop-server.sh` helper.',
      '- Restart it with the same `--project-dir`: it reuses the port, so an open',
      '  tab reconnects on its own.',
      '',
      'The per-platform section below documents Claude Code, Codex, Gemini CLI,',
      'Copilot CLI, and Cursor launch recipes. On DSH use the commands above; where',
      'a recipe sets `run_in_background: true` on its shell tool, use the `pwsh`',
      'tool on Windows or `bash` on POSIX. Do not pass `--project-dir` or `--open`',
      'directly to `server.cjs`.',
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
      '- No subagent tool is available in this session. On the DeepSeek Harness',
      '  `subagent` / `subagent_fork` are normally available (see',
      '  `../using-superpowers/references/dsh-tools.md`); use this inline path when',
      '  your human partner chose Native or the work must stay in one context.',
      '  Honor that choice; never fabricate a dispatch.'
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
      '> **DeepSeek Harness note.** DSH loads project `AGENTS.md` and `CLAUDE.md`',
      '> by default, plus `AGENTS.local.md` and `CLAUDE.local.md`. Use',
      '> `AGENTS.md` for new instructions; an existing `CLAUDE.md` is still read.',
      '> User-global instructions are `$DSH_HOME/AGENTS.md` then',
      '> `~/.agents/AGENTS.md`. For this bundle, read the scenarios below with',
      '> `AGENTS.md` as the canonical project file. The',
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
      '- Transcripts: `' + DSH_HOME + '/sessions/<project-key>/<session-id>/session*.jsonl.zstd`',
      '  (`' + DSH_HOME + '` defaults to `~/.dsh`). The project key is the working',
      '  directory with separators replaced by `-`, unsafe code units escaped as',
      '  `~XXXX`, and the whole key wrapped in `--`; `_no-cwd` is used when the',
      '  session recorded no working directory.',
      '- `<session-id>` is the exact directory name. A top-level session normally',
      '  uses `session-<uuid>`; a delegated child uses a bare `<uuid>`. Enumerate',
      '  **every** child directory and classify by the first record, never by the',
      '  `session-` prefix.',
      '- The first record is `type: "session"`. Unlike later records, its fields are',
      '  at top level: `version`, `id`, `cwd`, `isSeeded`, `delegationDepth`, and',
      '  optional `origin` / `parentSession`. A dispatched child has',
      '  `origin: "subagent"` and `delegationDepth: 1`; `parentSession` alone does',
      '  not identify dispatched work because side conversations and rewind',
      '  children also carry it.',
      '- The schema version is in the filename (`session.v4.jsonl.zstd`; older files',
      '  are `session.v3.jsonl.zstd` or `session.jsonl.zstd`). Read the header',
      "  record's `version` instead of guessing from the name.",
      '- Each file is a concatenation of independent zstd frames, and the `zstd` CLI',
      '  is usually absent. See `../../using-superpowers/references/dsh-tools.md` for the',
      '  frame-by-frame Node decompression command.',
      '- Records are JSON lines carrying `type`, `seq`, `time`, and `data`. Establish',
      '  what each type means from the records themselves \u2014 never import a meaning',
      '  from another harness.'
    ].join('\n')
  },
  {
    name: 'diagnosing-superpowers: pass absolute skill paths to child analysts',
    file: 'diagnosing-superpowers/SKILL.md',
    find: '# Diagnosing Superpowers\n\n## Overview',
    replace: [
      '# Diagnosing Superpowers',
      '',
      '> **DeepSeek Harness note.** Resolve `<SKILL_DIR>` from the base directory',
      '> the `skill` tool reports. A fresh `subagent` does not inherit this skill',
      '> directory or its shell cwd, so replace every relative prompt or reference',
      '> path (`prompts/<file>`, `references/<file>`) with `<SKILL_DIR>/<file>` before',
      '> dispatching an analyst, scrubber, or matcher. Write',
      '> `CONTEXT_SAFETY_PATH=<SKILL_DIR>/references/context-safety.md` in the',
      '> case file. When enumerating sessions, include every',
      '> `<session-id>/session*.jsonl.zstd`, including bare-UUID child directories,',
      '> and classify each by its header.',
      '',
      '## Overview'
    ].join('\n')
  },
  {
    name: 'using-git-worktrees: DSH native worktree tools and stateless shell',
    file: 'using-git-worktrees/SKILL.md',
    find: '# Using Git Worktrees\n\n## Overview',
    replace: [
      '# Using Git Worktrees',
      '',
      '> **DeepSeek Harness note.** When the profile mounts `enter_worktree`, use',
      '> `enter_worktree({ name: "<branch>", from: "<START_HEAD>" })` instead of',
      '> `git worktree add`. It moves this session\'s cwd to the new worktree;',
      '> verify `git rev-parse HEAD` against `START_HEAD` before setup. Use',
      '> `exit_worktree()` to return to the source checkout; it leaves the worktree',
      '> and branch in place, so cleanup remains explicit. DSH shell calls are',
      '> stateless: record `START_HEAD` and the worktree path in the ledger, then',
      '> pass `workdir` or use `git -C <path>` on every later call instead of',
      '> relying on `cd` or exported variables.',
      '',
      '## Overview'
    ].join('\n')
  },
  {
    name: 'finishing-a-development-branch: name the DSH workspace-exit tool',
    file: 'finishing-a-development-branch/SKILL.md',
    find: '**Otherwise:** The host environment owns this workspace \u2014 leave it in\nplace. If your platform provides a workspace-exit tool, use it.',
    replace: '**Otherwise:** The host environment owns this workspace \u2014 leave it in\nplace. If the profile mounts `exit_worktree`, use it to return the session to\nthe source checkout; it does not delete the worktree or branch.'
  }
]

// A fresh DSH subagent receives only its prompt: it does not inherit the
// parent skill's directory. The diagnosing prompts are copied into the child's
// prompt text, so their relative resource paths must name the controller-side
// skill directory explicitly.
for (const prompt of [
  'cost-and-time.md',
  'plan-adherence.md',
  'quality-evidence.md',
  'repeated-work.md',
  'request-conflicts.md',
  'skill-timeline.md',
  'stumbles.md'
]) {
  TRANSFORMS.push({
    name: `diagnosing-superpowers: absolute analyst path in ${prompt}`,
    file: `diagnosing-superpowers/prompts/${prompt}`,
    find: 'Read `prompts/analyst-common.md` first;',
    replace: 'Read `<SKILL_DIR>/prompts/analyst-common.md` first;'
  })
}

for (const prompt of ['scrub.md', 'scrub-audit.md']) {
  TRANSFORMS.push({
    name: `diagnosing-superpowers: absolute redaction path in ${prompt}`,
    file: `diagnosing-superpowers/prompts/${prompt}`,
    find: 'Read and follow `references/redaction-policy.md`',
    replace: 'Read and follow `<SKILL_DIR>/references/redaction-policy.md`'
  })
}

TRANSFORMS.push(
  {
    name: 'diagnosing-superpowers: case template records the absolute context-safety path',
    file: 'diagnosing-superpowers/templates/case.md',
    find: '- Follow `references/context-safety.md` before reading any file listed here.',
    replace: [
      '- `CONTEXT_SAFETY_PATH: <absolute path to references/context-safety.md>`',
      '- Follow `CONTEXT_SAFETY_PATH` before reading any file listed here.'
    ].join('\n')
  },
  {
    name: 'diagnosing-superpowers: issue guidance routes this bundle separately',
    file: 'diagnosing-superpowers/references/github-issues.md',
    find: '# GitHub issues\n\nUse `gh` when it is installed and authenticated;',
    replace: [
      '# GitHub issues',
      '',
      '> **DeepSeek Harness note.** This bundle is independent of',
      '> obra/superpowers. File DSH bundle or integration defects at',
      '> `dinhdev666/dsh-superpowers`; substitute that repository in the',
      '> commands below. Use `obra/superpowers` only when the evidence points to',
      '> the shared upstream skill text rather than this bundle.',
      '',
      'Use `gh` when it is installed and authenticated;'
    ].join('\n')
  },
  {
    name: 'diagnosing-superpowers: issue template names DeepSeek Harness first',
    file: 'diagnosing-superpowers/templates/issue.md',
    find: '| Harness (Claude Code, Cursor, etc.) |',
    replace: '| Harness (DeepSeek Harness, Claude Code, etc.) |'
  }
)

TRANSFORMS.push(
  {
    name: 'dispatching-parallel-agents: remove the Claude agent type from dispatches',
    file: 'dispatching-parallel-agents/SKILL.md',
    find: 'Subagent (general-purpose):',
    replace: 'subagent (DSH: no agent type; give description and prompt):',
    sweep: true
  },
  {
    name: 'requesting-code-review: ask for a fresh DSH subagent',
    file: 'requesting-code-review/SKILL.md',
    find: 'Dispatch a `general-purpose` subagent, filling the template at [code-reviewer.md](code-reviewer.md)',
    replace: 'Dispatch a fresh-context `subagent`, filling the template at [code-reviewer.md](code-reviewer.md)'
  },
  {
    name: 'requesting-code-review: remove the Claude agent type from the template',
    file: 'requesting-code-review/code-reviewer.md',
    find: 'Subagent (general-purpose):',
    replace: 'subagent (DSH: no agent type; give description and prompt):'
  },
  {
    name: 'brainstorming: ask for a fresh DSH subagent',
    file: 'brainstorming/builder-check-prompt.md',
    find: 'Dispatch a fresh general-purpose subagent with this prompt once the',
    replace: 'Dispatch a fresh `subagent` (no agent type) with this prompt once the'
  }
)

for (const prompt of ['implementer-prompt.md', 'task-reviewer-prompt.md', 're-review-prompt.md']) {
  TRANSFORMS.push(
    {
      name: `subagent-driven-development: remove the Claude agent type from ${prompt}`,
      file: `subagent-driven-development/${prompt}`,
      find: 'Subagent (general-purpose):',
      replace: 'subagent (DSH: no agent type; give description and prompt):'
    },
    {
      name: `subagent-driven-development: use DSH route fields in ${prompt}`,
      file: `subagent-driven-development/${prompt}`,
      find: [
        '  model: [MODEL \u2014 REQUIRED: choose per SKILL.md Model Selection; an omitted',
        "         model silently inherits the session's most expensive one]"
      ].join('\n'),
      replace: [
        '  # provider/model: optional route pair from list_subagent_models. Omit both',
        '  # to inherit the configured or parent default; DSH has no capability tiers.'
      ].join('\n')
    }
  )
}

TRANSFORMS.push(
  {
    name: 'writing-skills: name the package verifier for the size ceiling',
    file: 'writing-skills/references/discovery.md',
    find: '- **On-demand `SKILL.md` files:** Keep under 20,000 bytes (`wc -c path/to/skill/SKILL.md`). In the Superpowers repository, `tests/skill-size/test-skill-size.sh` enforces this ceiling for every skill.',
    replace: '- **On-demand `SKILL.md` files:** Keep under 20,000 bytes (`wc -c path/to/skill/SKILL.md`). In this DSH bundle, `pnpm run verify` enforces this ceiling for every skill.'
  },
  {
    name: 'writing-skills: replace the upstream-only size test command',
    file: 'writing-skills/references/discovery.md',
    find: '# When working inside the Superpowers repository checkout:\nbash tests/skill-size/test-skill-size.sh',
    replace: '# When working inside this DSH bundle checkout:\npnpm run verify'
  },
  {
    name: 'writing-skills: resolve render-graphs from the skill directory',
    file: 'writing-skills/references/flowcharts.md',
    find: 'node ./render-graphs.js ../some-skill           # Each diagram separately\nnode ./render-graphs.js ../some-skill --combine # All diagrams in one SVG',
    replace: 'node "<writing-skills-skill-dir>/render-graphs.js" ../some-skill           # Each diagram separately\nnode "<writing-skills-skill-dir>/render-graphs.js" ../some-skill --combine # All diagrams in one SVG'
  },
  {
    name: 'writing-skills: label Anthropic guidance as upstream-only',
    file: 'writing-skills/references/anthropic-best-practices.md',
    find: '# Skill authoring best practices\n',
    replace: [
      '# Skill authoring best practices',
      '',
      '> **DeepSeek Harness note.** This is upstream Anthropic guidance, not DSH',
      '> runtime documentation. Tool names, installation steps, model tiers, and',
      '> compaction behavior may differ. Use `../../using-superpowers/references/dsh-tools.md`',
      '> and this package\'s `pnpm run verify` for DSH facts.',
      ''
    ].join('\n')
  }
)

TRANSFORMS.push(
  {
    name: 'subagent-driven-development: select a DSH route instead of a bare model',
    file: 'subagent-driven-development/SKILL.md',
    find: "**Always specify the model explicitly when dispatching a subagent.** An\nomitted model inherits your session's model \u2014 often the most capable and\nmost expensive \u2014 which silently defeats this section.",
    replace: "**On DSH, select a returned route when available.** Call\n`list_subagent_models` and pass `provider` + `model`; if route selection\nis unavailable, omit both and inherit the default. A bare `model` is invalid."
  },
  {
    name: 'executing-plans: select a DSH route instead of a bare model',
    file: 'executing-plans/SKILL.md',
    find: "made. Specify the model\nexplicitly; an omitted model inherits the session's, which may not be the\nmost capable. This is the one fresh context",
    replace: "made. On DSH, choose a returned `provider` + `model` route from\n`list_subagent_models` when available, or omit both to inherit the default.\nThis is the one fresh context"
  }
)
