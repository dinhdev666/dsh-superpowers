# DeepSeek Harness Tool Reference

This is the DeepSeek Harness platform reference for these skills. Read this file
when a skill mentions a tool, hook, or mechanism that does not exist on this
harness - the equivalent lives here.

## How skills are invoked here

The DeepSeek Harness exposes a `skill` tool. When a skill applies, call it
BEFORE acting:

- `skill(name: "brainstorming")` loads the skill body into context with the
  same `<skill_content>` framing the catalog advertises.
- The catalog shows each skill's `name` and `description` (capped at 500
  characters by default). `whenToUse` is carried by the registry but is not
  rendered in the model catalog. The catalog's skills use bare names
  (`brainstorming`, `writing-plans`, `grilling`, `tdd`, ...).
- A user can invoke any user-invocable skill by putting `/name` in a direct
  message, for example `/brainstorming`. The harness injects the same
  `<skill_content>` block; do not load that skill again.
- A skill with `disable-model-invocation: true` is **user-invoked**: it is
  reachable only when the human types `/name`, and the model must not call the
  `skill` tool for it. A user-invoked skill may load model-invoked skills, but
  it must never try to invoke another user-invoked skill; tell the human to
  type that skill's `/name` instead.
- Model-invoked skills can be called by bare name: `skill(name: "grilling")`,
  `skill(name: "tdd")`, one skill per call. When a step needs two skills, make
  two calls.

## The session bootstrap (you are in it)

Upstream superpowers injects `using-superpowers` at session start with a
`SessionStart` hook. This bundle does not use a shell hook: it registers a
system-prompt section named `superpowers:bootstrap`. Every top-level session
therefore starts with the full `using-superpowers` body already loaded:

- Do not call the `skill` tool for `using-superpowers`; it is already in
  context and is marked that way.
- A session dispatched through `subagent` / `subagent_fork` does **not** carry
  the bootstrap, deliberately: a worker must not restart the design or approval
  cycle its parent already authorized. Workers still see every skill in the
  catalog, and the retained `<SUBAGENT-STOP>` block tells a worker that loads
  `using-superpowers` explicitly to ignore it.
- DSH classifies a dispatched child by `origin: "subagent"`, with
  `delegationDepth > 0` as a fallback. Do **not** use `parentSession` alone:
  side conversations and rewind children also carry it and remain top-level.
- The bundle row's config accepts `bootstrap: false` to turn the injection off
  for a profile; the skills stay in the catalog either way.

DSH loads project instruction files `AGENTS.md` and `CLAUDE.md` by default
(plus `AGENTS.local.md` and `CLAUDE.local.md`). Use `AGENTS.md` for new project
instructions; an existing `CLAUDE.md` is still read. User-global instructions
are `$DSH_HOME/AGENTS.md` and `~/.agents/AGENTS.md`. DSH does not auto-load
`GEMINI.md`.

## Core tool mapping (Claude Code -> DSH)

| Claude Code | DSH equivalent | Notes |
| --- | --- | --- |
| `Bash` | `pwsh` (Windows) / `bash` (POSIX) | Each call starts a fresh shell: `cd` and exported variables do not persist. Pass `workdir`, use `git -C`, or repeat `cd` inside each command. |
| `Read` / `Write` / `Edit` | `read` / `write` / `edit` | DSH adds `sandbox_permissions` when a write needs wider access. |
| Delete or multi-file patch | `apply_patch` (when mounted) or `bash` | `apply_patch` deletes with a file hunk and edits several files in one call. |
| `Glob` / `Grep` | `glob` / `grep` | `glob` returns files only; `grep` uses ripgrep syntax. |
| `TodoWrite` | `todo_write` | Whole-list replacement each call. `todo_write` is optional: if it is not mounted, track tasks in the plan ledger or checklist instead. |
| `Task` (subagents) | `subagent` / `subagent_fork` | `subagent` starts fresh; `subagent_fork` inherits this conversation. Both return an agent **name**. Continue with `send_message({ agent: "<name>", ... })`; use `list_agents` and `wait_agent` to inspect and wait. There is no generic agent-type field; a deployment may expose an optional `agent_preset` enum, and only ids shown in the tool schema are valid. |
| `AskUserQuestion` | `ask_user_question` | Use it for concrete choices with options, missing-information prompts, or confirmations. Ask open-ended questions in plain assistant text, not as multiple-choice. |
| `WebSearch` / `WebFetch` | `web_search` / `web_fetch` | `web_search` exists only when the profile mounts it; `web_fetch` fetches one URL. |
| `LS` | `glob` + `read` | There is no dedicated `ls` tool. |
| Hooks (PreToolUse etc.) | No hook required by this bundle | DSH profiles can mount optional Claude/Codex hook bridges, but this bundle's automatic bootstrap is the `superpowers:bootstrap` system-prompt section. Other workflows are enforced by the skills themselves. |
| `/commands` slash commands | `/name` skill invocation | Typing `/brainstorming` injects that user-invocable skill; the command registry is separate. |
| Plan mode | `exit_plan_mode` (when mounted) | Present the plan; on approval leave plan mode and execute. |
| `ReadImage` | `read_image` | PNG/JPEG/WebP/GIF only. |
| Background jobs | `run_in_background: true` on tools | `job_output` / `job_kill` / `job_list` manage them. |
| `EnterWorktree` / workspace exit | `enter_worktree` / `exit_worktree` (when mounted) | `enter_worktree({ name, from })` changes the session cwd. Verify `git rev-parse HEAD` against `from`. `exit_worktree()` only returns to the source checkout; the worktree and branch remain, so cleanup is explicit. |

### Subagent dispatch on DSH

Upstream templates print `Subagent (general-purpose):` and may ask for a
`model:` tier. Translate them to DSH's schema; never send `general-purpose` as
an agent type or a bare `model` field:

```text
subagent({
  name: "implementer-task-3",              // optional stable name
  description: "Implement Task 3",
  prompt: "<the complete filled prompt template>",
  provider: "<route provider>",            // optional pair from list_subagent_models
  model: "<route model>",                  // requires provider
  // reasoning_effort: "<effort>",         // requires provider + model
  // agent_preset: "<preset>"              // optional; only when schema lists this enum
})
```

- Use `subagent` for fresh implementers and reviewers, not `subagent_fork`.
- Call `list_subagent_models` to discover authorized routes. If route selection
  is unavailable in the session, omit `provider`, `model`, and
  `reasoning_effort` and inherit the parent/configured default. DSH has no
  universal cheap/standard/most-capable tier names. A fresh child starts in the
  caller's workspace directory, but it does not inherit this skill's base
  directory; pass absolute paths to any skill resources it must read.
- The call returns `started subagent <name>` and completion arrives
  asynchronously. Record the name. When only waiting for children remains, end
  your turn instead of sleeping or polling: a completion notice starts a new
  turn. If you must wait within the current turn, call
  `wait_agent({ timeout_ms })` with a bounded stretch from 10000 through
  3600000 (five to ten minutes is 300000 through 600000). It returns
  immediately when new input is pending, otherwise `{ "timedOut": true }`.
  `list_agents({})` reports live children as `running` or `inactive`;
  `inactive` does not prove completion, so chase a child that finished without
  reporting. Send fix rounds or follow-ups with
  `send_message({ agent: "<name>", message: "..." })`; do not invent a
  continuation id. Use `interrupt_agent({ agent: "<name>" })` to ask a child
  to stop.
- `subagent_fork` has no model-selection fields.

Follow the skills' own dispatch form instead of named agent types (`Task
(superpowers:code-reviewer)`): use `subagent` with the filled prompt template
the skill names (`code-reviewer.md`, `implementer-prompt.md`, ...).

## DSH-specific tools these skills should know about

- `goal` tools (`create_goal`, `get_goal`, `update_goal`): persisted
  same-session completion objectives with automatic continuation rounds.
- `subagent` / `subagent_fork`: fan independent work out across many agents,
  following `dispatching-parallel-agents`. DSH has no separate orchestration
  tool; dispatch each unit with the subagent tools.
- `schedule_*`: durable reminders that re-deliver a prompt into this session.
- `skill`: loads a skill's full instructions (see above).
- `timeline_*` and `team_task_*`: optional session/tree planning and shared
  task-board tools when the profile mounts them; use them for durable task
  tracking alongside the skill's own plan ledger.
- `enter_worktree` / `exit_worktree`: host-managed worktree entry and exit when
  the profile exposes them. Exit does not delete the worktree.

## Portable skill conventions on DSH

The catalog also ships DSH adaptations of Matt Pocock's engineering and
productivity skills. They use the same vocabulary and the same DSH tools:

- **Fresh context means `subagent`.** When a skill says "fresh context window"
  or "sub-agent", call `subagent`, not `subagent_fork`. Put the complete brief
  and any skill/resource paths in the child's prompt: a fresh child starts in
  the caller's workspace but inherits none of this conversation or this skill's
  base directory. Subagent calls return a name immediately and run
  asynchronously; collect completion notices or use `wait_agent` only when
  blocked.
- **Research workers do not recurse.** When dispatching a `research` ticket or
  running `research`, give the worker the research brief directly instead of
  telling it to load `research` and spawn another agent.
- **Grilling stays plain text.** `grilling`, `grill-me`, `grill-with-docs` and
  the grilling rounds inside other skills ask open questions in ordinary chat
  messages, one frontier at a time, with a recommended answer. Do not route
  them through `ask_user_question`; that tool is for concrete choices or
  confirmations where the options are already known.
- **User-invoked workflow skills stay human-triggered.** Skills such as
  `ask-matt`, `implement`, `to-spec`, `to-tickets`, `triage`, `wayfinder` and
  `setup-matt-pocock-skills` declare `disable-model-invocation: true`. The model
  can load the model-invoked skills they name (for example `tdd`,
  `code-review`, `grilling`, `domain-modeling`), but the flow itself starts when
  the human types `/name`.

## Bundled scripts: invoke them through their interpreter

The skills ship bash and Node helpers. Always resolve them from the loaded
skill's base directory (the `resourceBase` reported by the `skill` tool, shown
as "Base directory for this skill") and invoke them through an interpreter:

- `brainstorming/scripts/start-server.sh` and `stop-server.sh`
- `brainstorming/scripts/server.cjs` (reads `BRAINSTORM_*` env vars; it does
  not parse command-line flags)
- `subagent-driven-development/scripts/sdd-workspace`, `sdd-repo`, `task-brief`,
  `review-package`
- `executing-plans/scripts/task-start`, `task-done`
- `writing-skills/render-graphs.js`
- `systematic-debugging/find-polluter.sh`
- `diagnosing-bugs/scripts/hitl-loop.template.sh` (copy and edit before running)
- `wizard/template.sh` (copy and edit before running)

Never invoke a helper as a bare path. Package extractors and Windows do not
preserve Unix executable bits, so `scripts/task-brief` can fail with
`Permission denied`. Use an absolute path from the skill's base directory, for
example:

```sh
bash "<skill-dir>/scripts/task-brief" PLAN N
node "<writing-skills-skill-dir>/render-graphs.js" "<target-skill-dir>"
```

`<target-skill-dir>` is the skill whose DOT diagrams you want rendered, not the
writing-skills directory itself.

Run helpers with the project as `workdir` (or pass `-C DIR` where supported).
The execution helpers resolve the repository from the current directory via
`git rev-parse --show-toplevel`; `cd`-ing into the plugin directory first would
act on the plugin's own files. A brand-new project with no commits needs
`git init` plus a first commit before `task-start`/`task-brief` can work.

Because DSH shell calls are stateless, do not rely on a `cd` or exported
variable from an earlier call. Record absolute paths and SHAs in the plan
ledger or conversation, and pass `workdir` or `git -C <path>` on every call.

### Visual companion on DSH

Run the real launcher as a background job (`run_in_background: true` on `bash`
or `pwsh`). On POSIX:

```sh
bash "<brainstorming-skill-dir>/scripts/start-server.sh" \
  --project-dir "$PWD" --open --foreground
```

On Windows invoke Git for Windows explicitly from `pwsh` (the WSL `bash` stub
is not enough). The launcher prints JSON containing `url`, `screen_dir`, and
`state_dir`; save those values in the conversation. `$STATE_DIR` is not
exported into later shell calls. If you did not capture stdout, read
`<project>/.superpowers/brainstorm/<session>/state/server-info`. Stop the job
with `bash "<brainstorming-skill-dir>/scripts/stop-server.sh" "<session-dir>"`
so it clears `server-info` and writes `server-stopped`. If you use `job_kill`
instead, run `stop-server.sh` afterward; an abrupt kill alone leaves the state
files claiming the server is alive. Do not launch `server.cjs` directly with
`--project-dir` or `--open`: those flags belong to `start-server.sh`, not
`server.cjs`. In every later step, substitute the literal absolute `state_dir`
and `screen_dir` paths for the upstream guide's `$STATE_DIR` placeholders.

On Windows, `bash` means Git for Windows (Git Bash). Having *a* `bash` on
`PATH` is not enough: the WSL stub at `C:\Windows\System32\bash.exe` fails with
`execvpe(/bin/bash) failed` when no WSL distribution is installed. Confirm the
shell before relying on it - `bash -c 'echo ok'` must print `ok` - otherwise
call Git Bash explicitly (typically
`& 'C:\Program Files\Git\bin\bash.exe' "<skill-dir>/scripts/start-server.sh" ...`).
When neither works, say the helper is unavailable on this host instead of
inventing an equivalent. Helpers print paths PowerShell can open (through
`cygpath -m` where it exists, so you get `C:/Users/...` rather than
`/c/Users/...`).

Set `$DSH_HOME` (default `~/.dsh`) for user-level paths; skills that mention
`~/.claude/...` on Claude Code mean `$DSH_HOME/skills/...` here.

## Session transcripts on disk

`diagnosing-superpowers` reads session transcripts. On DSH they live at:

```text
$DSH_HOME/sessions/<project-key>/<session-id>/session.v4.jsonl.zstd
```

- `<project-key>` is the working directory with separators folded to `-`,
  wrapped in `--` (for example `--Users-me-project--`); `_no-cwd` is used when
  there is no working directory.
- `<session-id>` is the exact session id. A top-level session is normally
  `session-<uuid>`; a delegated child uses a bare `<uuid>`. Enumerate every
  child directory and classify by the header, never by the directory prefix.
- Each file is a concatenation of independent zstd frames, one per header or
  durable event batch (not one per record), so a streaming zstd reader may stop
  at the first frame. There is usually no `zstd` CLI. DSH's Node 24+ runtime
  decodes the whole concatenated file with one call:

```bash
node -e "const fs=require('fs'),z=require('zlib');process.stdout.write(z.zstdDecompressSync(fs.readFileSync(process.argv[1])).toString('utf8'))" <file>
```

If a runtime rejects concatenated frames, decompress frame boundaries one at a
time rather than treating each decoded frame as one record.

The first record has `type: "session"` and is the header. Unlike later records
its fields are at top level. Required fields include `type`, `version`, `id`,
`createdAt`, `isSeeded`, and `delegationDepth`; optional fields are `cwd`,
`parentSession`, `origin` (`"subagent"`, `"side"`, or `"rewind"`), and
`agentPreset`. Later records are JSON lines with `type`, `seq`, `time`, and
`data`, covering types such as `user/message`, `assistant/message`, `tool/call`,
`tool/result`, `step/start`, `step/end`, and `turn/start`; records may also
carry fields such as `surfaceOp` or `sourceEventSeqs`.
**Verify every field meaning against the records you actually read** - never
infer a format from another harness.

## Windows notes

- `pwsh` runs in ConstrainedLanguage under the read-only sandbox; commands
  that need .NET APIs may require `workspace-write` or `danger-full-access`.
- The bash-only helpers need Git Bash; the Node scripts run anywhere Node runs.
- Paths use `C:\...` form; read env vars with `$env:NAME` in pwsh.
