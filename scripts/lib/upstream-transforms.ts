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
  'start-server.sh',
  'stop-server.sh',
  'find-polluter.sh',
  'render-graphs.js'
])

export interface Transform {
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
      '`subagent_fork`, `goal`, and the Windows `pwsh` notes).',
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
      '- `using-superpowers` itself is already loaded in a top-level session',
      '  through the session bootstrap system-prompt section; do not call',
      '  `skill` for it again. A dispatched subagent does not receive the',
      '  bootstrap and follows the `<SUBAGENT-STOP>` block when it loads the skill',
      '  explicitly.',
      '- A skill with `disable-model-invocation: true` is user-invoked: the human',
      '  reaches it with `/name`, and the model must not call the `skill` tool for',
      '  it. Model-invoked skills can be loaded with `skill(name: "<name>")`, one',
      '  skill per call. A skill never invokes another user-invoked skill.'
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
      '`<brainstorming-skill-dir>/scripts/start-server.sh` launcher;',
      '`scripts/server.cjs` reads',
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
      '- Every later step that writes `$STATE_DIR`, `$SCREEN_DIR`, or `state_dir`',
      '  means the literal absolute `<state_dir>` or `<screen_dir>` path from that',
      '  JSON (or `server-info`). Substitute the saved path; these are not shell',
      '  environment variables on DSH.',
      '- If you did not capture stdout, read',
      '  `<project>/.superpowers/brainstorm/<session>/state/server-info`.',
      '- Prefer `bash <brainstorming-skill-dir>/scripts/stop-server.sh <session-dir>`',
      '  (the session directory is the parent of `state_dir`) so it clears',
      '  `server-info` and writes `server-stopped`. If you use `job_kill` on the',
      '  background job instead, run that helper afterward: an abrupt kill alone',
      '  leaves the state files claiming the server is alive.',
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
      '  at top level. Required fields include `version`, `id`, `createdAt`,',
      '  `isSeeded`, and `delegationDepth`; optional fields are `cwd`,',
      '  `parentSession`, `origin`, and `agentPreset`. A dispatched child has',
      '  `origin: "subagent"` and `delegationDepth: 1`; `parentSession` alone does',
      '  not identify dispatched work because side conversations and rewind',
      '  children also carry it.',
      '- The schema version is in the filename (`session.v4.jsonl.zstd`; older files',
      '  are `session.v3.jsonl.zstd` or `session.jsonl.zstd`). Read the header',
      "  record's `version` instead of guessing from the name.",
      '- Each file is a concatenation of independent zstd frames, one per header or',
      '  durable event batch (not one per record), and the `zstd` CLI is usually',
      '  absent. DSH\'s Node 24+ runtime decodes the whole file with',
      '  `zlib.zstdDecompressSync`; see `../../using-superpowers/references/dsh-tools.md`',
      '  for the command and the per-frame fallback.',
      '- Records are JSON lines carrying `type`, `seq`, `time`, and `data`, and may',
      '  also carry fields such as `surfaceOp` or `sourceEventSeqs`. Establish what',
      '  each type means from the records themselves \u2014 never import a meaning from',
      '  another harness.'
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
      '> the `skill` tool reports. A fresh `subagent` starts in the caller\'s workspace directory',
      '> but does not inherit this skill directory, so replace every relative prompt or reference',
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
      '> `git worktree add`. DSH creates new worktrees under `.agents/worktrees/`',
      '> in the source repository and moves this session\'s cwd to the new worktree;',
      '> omit `from` to enter an existing worktree in that pool. Verify',
      '> `git rev-parse HEAD` against `START_HEAD` before setup. Use',
      '> `exit_worktree()` to return to the source checkout; it leaves the worktree',
      '> and branch in place, so cleanup remains explicit. DSH may reclaim a clean,',
      '> unreferenced checkout when the session that created it is archived. DSH',
      '> shell calls are stateless: record `START_HEAD` and the worktree path in the',
      '> ledger, then pass `workdir` or use `git -C <path>` on every later call',
      '> instead of relying on `cd` or exported variables.',
      '',
      '## Overview'
    ].join('\n')
  },
  {
    name: 'using-git-worktrees: Step 1a names the DSH enter_worktree tool',
    file: 'using-git-worktrees/SKILL.md',
    find: 'The user has asked for an isolated workspace (Step 0 consent). Do you already have a way to create a worktree? It might be a tool with a name like `EnterWorktree` or `create_worktree`, a `/worktree` command, or a `--worktree` flag. If you do, use it (passing `<START_HEAD>` if the tool accepts a base ref or revision), then verify the base commit before Step 2.',
    replace: [
      'The user has asked for an isolated workspace (Step 0 consent). On DSH, check whether the profile mounts `enter_worktree`. If it does, call `enter_worktree({ name: "<branch>", from: "<START_HEAD>" })` instead of `git worktree add`. DSH creates the worktree under `.agents/worktrees/` in the source repository and moves this session\'s cwd into it, so verify the base commit before Step 2. If the profile does not mount `enter_worktree`, continue to Step 1b. Ignore worktree commands or flags from other harnesses: they do not move this DSH session.'
    ].join('\n')
  },
  {
    name: 'using-git-worktrees: new worktree guidance names DSH enter_worktree and exit_worktree',
    file: 'using-git-worktrees/SKILL.md',
    find: '**Work in the new worktree.** Some tools move your session into it (`EnterWorktree` does); others (`create_worktree`) leave you in your current checkout and return the new path. Run the base check below, Step 2, Step 3, and all of the work in that new worktree path, not in the checkout you started from.',
    replace: [
      '**Work in the new worktree.** DSH\'s `enter_worktree` moves this session\'s cwd into the new worktree; `exit_worktree()` returns to the source checkout and leaves the worktree and branch in place. Run the base check below, Step 2, Step 3, and all of the work in that new worktree path, not in the checkout you started from. Because DSH shell calls are stateless, pass `workdir` or use `git -C <path>` on later calls instead of relying on `cd`.'
    ].join('\n')
  },
  {
    name: 'using-git-worktrees: cleanup stays explicit on DSH',
    file: 'using-git-worktrees/SKILL.md',
    find: 'Native tools handle directory placement, branch creation, and cleanup automatically. Using `git worktree add` when you have a native tool creates phantom state your harness can\'t see or manage.',
    replace: 'Native tools handle directory placement and branch creation; DSH\'s `enter_worktree` leaves cleanup explicit, and `exit_worktree` only returns to the source checkout. Using `git worktree add` when you have a native tool creates phantom state your harness can\'t see or manage.'
  },
  {
    name: 'using-git-worktrees: DSH native tool does not own cleanup',
    file: 'using-git-worktrees/SKILL.md',
    find: 'A native tool (e.g. `EnterWorktree`) owns placement, branching, and cleanup. Bypassing it is the #1 mistake — it creates phantom state your harness can\'t see or manage.',
    replace: 'A native tool (e.g. `enter_worktree`) owns placement and branching; DSH leaves cleanup explicit. Bypassing it is the #1 mistake — it creates phantom state your harness can\'t see or manage.'
  },
  {
    name: 'finishing-a-development-branch: name the DSH workspace-exit tool',
    file: 'finishing-a-development-branch/SKILL.md',
    find: '**Otherwise:** The host environment owns this workspace \u2014 leave it in\nplace. If your platform provides a workspace-exit tool, use it.',
    replace: '**Otherwise:** The host environment owns this workspace \u2014 leave it in\nplace. If the profile mounts `exit_worktree`, use it to return the session to\nthe source checkout; it does not delete the worktree or branch.'
  },
  {
    name: 'finishing-a-development-branch: DSH stateless shell and host-owned cleanup',
    file: 'finishing-a-development-branch/SKILL.md',
    find: '# Finishing a Development Branch\n\n## Overview',
    replace: [
      '# Finishing a Development Branch',
      '',
      '> **DeepSeek Harness note.** DSH shell calls are stateless: variables such as',
      '> `GIT_DIR`, `GIT_COMMON`, `WORKTREE_PATH`, or `MAIN_ROOT` assigned in one',
      '> `bash`/`pwsh` call do not survive into the next call. Capture and print the',
      '> absolute paths at Step 2, keep them in the conversation or ledger, and',
      '> substitute those literal paths in later commands, pass `workdir`, or use',
      '> `git -C <path>`. Run any multi-line block that defines and uses its own',
      '> variables in one shell call. Do not rely on `cd` from an earlier call.',
      '> A worktree created by `enter_worktree` is host-owned: `exit_worktree` returns',
      '> to the source checkout but leaves the worktree and branch in place. Git',
      '> refuses `git branch -d` while that linked worktree still checks out the',
      '> branch; do not force it. Report that the worktree and branch remain for the',
      '> host or your human partner to clean up.',
      '',
      '## Overview'
    ].join('\n')
  },
  {
    name: 'finishing-a-development-branch: print captured paths for stateless DSH calls',
    file: 'finishing-a-development-branch/SKILL.md',
    find: [
      'GIT_DIR=$(cd "$(git rev-parse --git-dir)" 2>/dev/null && pwd -P)',
      'GIT_COMMON=$(cd "$(git rev-parse --git-common-dir)" 2>/dev/null && pwd -P)',
      '# Capture now, while still inside the workspace — Step 5 changes directory',
      '# before cleanup (Step 6) needs this value',
      'WORKTREE_PATH=$(git rev-parse --show-toplevel)'
    ].join('\n'),
    replace: [
      'GIT_DIR=$(cd "$(git rev-parse --git-dir)" 2>/dev/null && pwd -P)',
      'GIT_COMMON=$(cd "$(git rev-parse --git-common-dir)" 2>/dev/null && pwd -P)',
      '# Capture now, while still inside the workspace — Step 5 changes directory',
      '# before cleanup (Step 6) needs this value. Print the paths so a later',
      '# stateless DSH shell call can substitute the literal values.',
      'WORKTREE_PATH=$(git rev-parse --show-toplevel)',
      'MAIN_ROOT=$(git -C "$(git rev-parse --git-common-dir)/.." rev-parse --show-toplevel)',
      'printf \'GIT_DIR=%s\\nGIT_COMMON=%s\\nWORKTREE_PATH=%s\\nMAIN_ROOT=%s\\n\' \\',
      '  "$GIT_DIR" "$GIT_COMMON" "$WORKTREE_PATH" "$MAIN_ROOT"'
    ].join('\n')
  },
  {
    name: 'finishing-a-development-branch: run worktree removal from the main checkout by path',
    file: 'finishing-a-development-branch/SKILL.md',
    find: [
      'git worktree remove "$WORKTREE_PATH"',
      'git worktree prune  # Self-healing: clean up any stale registrations'
    ].join('\n'),
    replace: [
      'git -C "<MAIN_ROOT>" worktree remove "<WORKTREE_PATH>"',
      'git -C "<MAIN_ROOT>" worktree prune  # Self-healing: clean up any stale registrations'
    ].join('\n')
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
    name: 'diagnosing-superpowers: analyst context safety uses the recorded path',
    file: 'diagnosing-superpowers/prompts/analyst-common.md',
    find: 'Context safety: follow `references/context-safety.md`, named in CASE, on',
    replace: 'Context safety: follow `CONTEXT_SAFETY_PATH`, recorded in CASE, on'
  },
  {
    name: 'diagnosing-superpowers: matcher context safety uses the skill directory',
    file: 'diagnosing-superpowers/prompts/similar-session.md',
    find: 'Apply `references/context-safety.md` to CANDIDATE.',
    replace: 'Apply `<SKILL_DIR>/references/context-safety.md` to CANDIDATE.'
  },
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
    replace: 'node "<writing-skills-skill-dir>/render-graphs.js" "<target-skill-dir>"           # Each diagram separately\nnode "<writing-skills-skill-dir>/render-graphs.js" "<target-skill-dir>" --combine # All diagrams in one SVG'
  },
  {
    name: 'writing-skills: render-graphs targets an absolute skill path on DSH',
    file: 'writing-skills/references/flowcharts.md',
    find: "**Visualizing for your human partner:** Use `render-graphs.js` in the writing-skills directory to render a skill's flowcharts to SVG, run from there:",
    replace: "**Visualizing for your human partner:** Use `render-graphs.js` in the writing-skills directory to render a skill's flowcharts to SVG. On DSH, run it with the project as `workdir` and pass the target skill directory as an absolute path:"
  },
  {
    name: 'writing-skills: bundled scripts resolve from the skill base directory on DSH',
    file: 'writing-skills/SKILL.md',
    find: 'Invoke bundled scripts through their interpreter in the prose (`bash scripts/tool.sh`, `node scripts/tool.js`), never by bare path: some harness plugin packagers strip executable bits, and a bare `scripts/tool.sh` fails there with `Permission denied`.',
    replace: 'Invoke bundled scripts through their interpreter and an absolute path resolved from the skill\'s base directory (`bash "<skill-dir>/scripts/tool.sh"`, `node "<skill-dir>/scripts/tool.js"`), never by a bare or cwd-relative path: some harness plugin packagers strip executable bits, and DSH shell calls start in the project workspace, so `scripts/tool.sh` fails there with `Permission denied` or a missing file.'
  },
  {
    name: 'systematic-debugging: resolve find-polluter from the skill base directory',
    file: 'systematic-debugging/root-cause-tracing.md',
    find: [
      'Use the bisection script `find-polluter.sh` in this directory:',
      '',
      '```bash',
      "bash ./find-polluter.sh '.git' 'src/**/*.test.ts'",
      '```'
    ].join('\n'),
    replace: [
      'Use the bisection script `find-polluter.sh` from the `systematic-debugging`',
      "skill's base directory, with the project as `workdir`:",
      '',
      '```bash',
      "bash \"<systematic-debugging-skill-dir>/find-polluter.sh\" '.git' 'src/**/*.test.ts'",
      '```'
    ].join('\n')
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
    find: [
      '## Model Selection',
      '',
      'Use the least powerful model that can handle each role to conserve cost and increase speed.',
      '',
      '**Mechanical implementation tasks** (isolated functions, clear specs, 1-2 files): use a fast, cheap model. Most implementation tasks are mechanical when the plan is well-specified.',
      '',
      '**Integration and judgment tasks** (multi-file coordination, pattern matching, debugging): use a standard model.',
      '',
      '**Architecture and design tasks**: use the most capable available model.',
      'The final whole-branch review is one of these — dispatch it on the most',
      'capable available model, not the session default.',
      '',
      '**Review tasks**: choose the model with the same judgment, scaled to the',
      "diff's size, complexity, and risk. A small mechanical diff does not need the",
      'most capable model; a subtle concurrency change does. Scoped re-reviews of',
      'small fix diffs take a cheap-to-mid tier.',
      '',
      '**Fix-loop escalation (rounds 4-5)**: use a model at least one tier above',
      'the implementer that got stuck.',
      '',
      '**Always specify the model explicitly when dispatching a subagent.** An',
      "omitted model inherits your session's model — often the most capable and",
      'most expensive — which silently defeats this section.',
      '',
      '**Turn count beats token price.** Wall-clock and context cost scale with how',
      'many turns a subagent takes, and the cheapest models routinely take 2-3× the',
      'turns on multi-step work — costing more overall. Use a mid-tier model as the',
      'floor for reviewers and for implementers working from prose descriptions.',
      "When the task's plan text contains the complete code to write, the",
      'implementation is transcription plus testing: use the cheapest tier for',
      'that implementer. Single-file mechanical fixes also take the cheapest tier.',
      '',
      '**Task complexity signals (implementation tasks):**',
      '',
      '- Touches 1-2 files with a complete spec → cheap model',
      '- Touches multiple files with integration concerns → standard model',
      '- Requires design judgment or broad codebase understanding → most capable model',
      ''
    ].join('\n'),
    replace: [
      '## Model Selection',
      '',
      'Use the least expensive returned route that can handle each role without',
      'extra turns. DSH exposes authorized `provider`/`model` routes, not universal',
      'capability tiers.',
      '',
      '**Mechanical tasks** (isolated functions, clear specs, 1-2 files): prefer a',
      'lower-cost returned route. Most implementation tasks are mechanical when the',
      'plan is well-specified.',
      '',
      '**Integration and judgment tasks** (multi-file coordination, pattern',
      'matching, debugging): prefer a route whose returned name or description',
      'indicates stronger reasoning.',
      '',
      '**Architecture and design tasks**: use the strongest returned route. The',
      'final whole-branch review is one of these — do not assume the session default',
      'is strongest.',
      '',
      "**Review tasks**: scale to the diff's size, complexity, and risk. Scoped",
      're-reviews of small fix diffs can use a lighter returned route.',
      '',
      '**Fix-loop escalation (rounds 4-5)**: use a stronger returned route than the',
      'stuck implementer; if none is available, a fresh context is still the change.',
      '',
      '**Selecting a route:** call `list_subagent_models` with no arguments for',
      'authorized providers, with `provider` for its models, and with `provider` +',
      '`model` for reasoning efforts. Pass `provider` + `model` together on',
      '`subagent`, and `reasoning_effort` only with both. If route selection is',
      'unavailable or no suitable route is returned, omit them to inherit the',
      'configured or parent default. A bare `model` is invalid.',
      '',
      '**Turn count beats token price.** An under-powered route can take 2-3× the',
      'turns on multi-step work and cost more overall. Prefer a middle-capability',
      'returned route for reviewers and prose-driven implementers. When the plan',
      'contains the complete code, transcription plus testing can use a lighter',
      'returned route, as can single-file mechanical fixes.',
      '',
      '**Task complexity signals:**',
      '- Touches 1-2 files with a complete spec → lighter returned route',
      '- Touches multiple files with integration concerns → middle returned route',
      '- Requires design judgment or broad codebase understanding → strongest route',
      ''
    ].join('\n')
  },
  {
    name: 'subagent-driven-development: wait for children asynchronously on DSH',
    file: 'subagent-driven-development/SKILL.md',
    find: [
      '**Waiting on dispatched subagents:** never poll a wait interface with',
      'short timeouts, and never sit in one silent, open-ended wait either.',
      'While you have local work — ledger updates, packaging the next review,',
      'reading reports — keep working; child results arrive on their own.',
      'When you are genuinely idle, wait in bounded stretches (five to ten',
      'minutes, where your platform allows), and between stretches post one',
      'line of status and reconcile your live children: list them, and chase',
      'any that finished without reporting. A bounded stretch keeps nearly',
      "all of a long wait's efficiency while guaranteeing a stuck or lost",
      'child is noticed within minutes, not at the end of the session.'
    ].join('\n'),
    replace: [
      '**Waiting on dispatched subagents:** never poll with short timeouts.',
      'While you have local work — ledger updates, packaging the next review,',
      'reading reports — keep working; child results arrive on their own.',
      'On DSH, when only waiting remains, end your turn instead of sleeping or',
      'polling: a completion notice starts a new turn. If you must wait in-turn,',
      'call `wait_agent({ timeout_ms: 300000 })` for a bounded stretch (up to',
      '600000), post one status line, then `list_agents({})` to reconcile live',
      'children and chase any that finished without reporting. This notices a',
      'stuck or lost child within minutes, not at the end of the session.'
    ].join('\n')
  },
  {
    name: 'subagent-driven-development: reviewer template uses DSH route selection',
    file: 'subagent-driven-development/task-reviewer-prompt.md',
    find: '- `[MODEL]` — REQUIRED: reviewer model per SKILL.md Model Selection',
    replace: [
      '- Optional route: choose `provider` + `model` from `list_subagent_models`',
      '  per SKILL.md Model Selection; omit both to inherit the default'
    ].join('\n')
  },
  {
    name: 'subagent-driven-development: re-review template uses DSH route selection',
    file: 'subagent-driven-development/re-review-prompt.md',
    find: [
      '- `[MODEL]` — REQUIRED: reviewer model per SKILL.md Model Selection; scoped',
      '  re-reviews of small fix diffs take a cheap-to-mid tier'
    ].join('\n'),
    replace: [
      '- Optional route: choose `provider` + `model` from `list_subagent_models`',
      '  per SKILL.md Model Selection; omit both to inherit the default'
    ].join('\n')
  },
  {
    name: 'subagent-driven-development: final review uses the strongest returned route',
    file: 'subagent-driven-development/references/final-review.md',
    find: "on the most capable available model (see SKILL.md's Model Selection), using",
    replace: "on the strongest returned route (see SKILL.md's Model Selection), using"
  },
  {
    name: 'subagent-driven-development: fix-loop escalation uses a returned route',
    file: 'subagent-driven-development/references/fix-loop.md',
    find: [
      '**Rounds 4-5 — dispatch a fresh implementer on a more capable model** (per',
      "SKILL.md's Model Selection), with the brief path, the report-file path, the open"
    ].join('\n'),
    replace: [
      '**Rounds 4-5 — dispatch a fresh implementer on a stronger returned route** (per',
      "SKILL.md's Model Selection; if none is available, the fresh context is still",
      'the change), with the brief path, the report-file path, the open'
    ].join('\n')
  },
  {
    name: 'subagent-driven-development: handling blocked reports uses DSH routes',
    file: 'subagent-driven-development/references/handling-reports.md',
    find: [
      "1. If it's a context problem, provide more context and re-dispatch with the same model",
      '2. If the task requires more reasoning, re-dispatch with a more capable model'
    ].join('\n'),
    replace: [
      "1. If it's a context problem, provide more context and re-dispatch on the same route (or resume the same child via `send_message`)",
      '2. If the task requires more reasoning, re-dispatch on a stronger returned route, or with a fresh context when none is available'
    ].join('\n')
  },
  {
    name: 'subagent-driven-development: implementer escalation uses a returned route',
    file: 'subagent-driven-development/implementer-prompt.md',
    find: [
      '    The controller can provide more context, re-dispatch with a more capable model,',
      '    or break the task into smaller pieces.'
    ].join('\n'),
    replace: [
      '    The controller can provide more context, re-dispatch on a stronger returned',
      '    route (or a fresh context), or break the task into smaller pieces.'
    ].join('\n')
  },
  {
    name: 'executing-plans: inline review uses a returned DSH route',
    file: 'executing-plans/SKILL.md',
    find: [
      'A fully specified plan makes inline execution transcription plus testing:',
      'it runs well on a mid-tier session model, and the one place the most',
      'capable model earns its cost is the final review, which this skill'
    ].join('\n'),
    replace: [
      'A fully specified plan makes inline execution transcription plus testing:',
      'it runs well on a capable session model, and the one place a stronger',
      'returned route earns its cost is the final review, which this skill'
    ].join('\n')
  },
  {
    name: 'executing-plans: final reviewer uses the strongest returned route',
    file: 'executing-plans/SKILL.md',
    find: [
      '**With a subagent tool:** dispatch the reviewer on the most capable',
      'available model — the whole-branch review is a judgment task — using'
    ].join('\n'),
    replace: [
      '**With a subagent tool:** dispatch the reviewer on the strongest route',
      'returned by `list_subagent_models` — a judgment task — using'
    ].join('\n')
  },
  {
    name: 'executing-plans: select a DSH route instead of a bare model',
    file: 'executing-plans/SKILL.md',
    find: "made. Specify the model\nexplicitly; an omitted model inherits the session's, which may not be the\nmost capable. This is the one fresh context",
    replace: "made. On DSH, choose a returned `provider` + `model` route from\n`list_subagent_models` when available, or omit both to inherit the default.\nThis is the one fresh context"
  }
)
