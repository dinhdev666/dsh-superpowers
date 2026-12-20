# Discover the session history

Resolve the session your human partner named using the tools and information
available in this environment. Your knowledge can suggest where to look; verify
the result against the actual history.

Use the harness's exposed session tools, configured storage, local help,
documentation, or bounded filesystem inspection. Measure files before reading
their content and follow context-safety.md. Inspect archives or indexes when the
environment points to them. A supplied usable path does not need another search.

Confirm identity using the available session id, working directory, timestamps,
and matching conversation content. Recency alone is not confirmation. Distinguish
the requested session from its children and unrelated candidates. Ask for a
missing identifying fact when the available evidence cannot distinguish them.

For each filesystem source, obtain its full absolute path from the environment,
with home-directory shorthand and variables expanded. Use that same path in the
case record and in the discovery answer you give your human partner.

Establish the record meanings needed for the requested investigation from
observed records or documentation. Distinguish human messages from injected
messages, tool results, and a parent agent's dispatch. Match tool calls to their
results. Establish usage-counter semantics before calculating totals. Do not
infer a format from another harness or turn a missing field into a zero.

Record the exact sources, relevant field meanings, supporting record locations,
associated sessions, rejected plausible candidates, and unresolved information
in the case file. Subsequent readers use that record rather than repeating
discovery. If history is missing, inaccessible, or ambiguous, state the specific
limitation and ask for the missing path, export, or identifying detail.

## DeepSeek Harness

Verified in this environment; confirm it against the records you actually read.

- Transcripts: `$DSH_HOME/sessions/<project-key>/<session-id>/session*.jsonl.zstd`
  (`$DSH_HOME` defaults to `~/.dsh`). The project key is the working
  directory with separators replaced by `-`, unsafe code units escaped as
  `~XXXX`, and the whole key wrapped in `--`; `_no-cwd` is used when the
  session recorded no working directory.
- `<session-id>` is the exact directory name. A top-level session normally
  uses `session-<uuid>`; a delegated child uses a bare `<uuid>`. Enumerate
  **every** child directory and classify by the first record, never by the
  `session-` prefix.
- The first record is `type: "session"`. Unlike later records, its fields are
  at top level. Required fields include `version`, `id`, `createdAt`,
  `isSeeded`, and `delegationDepth`; optional fields are `cwd`,
  `parentSession`, `origin`, and `agentPreset`. A dispatched child has
  `origin: "subagent"` and `delegationDepth: 1`; `parentSession` alone does
  not identify dispatched work because side conversations and rewind
  children also carry it.
- The schema version is in the filename (`session.v4.jsonl.zstd`; older files
  are `session.v3.jsonl.zstd` or `session.jsonl.zstd`). Read the header
  record's `version` instead of guessing from the name.
- Each file is a concatenation of independent zstd frames, one per header or
  durable event batch (not one per record), and the `zstd` CLI is usually
  absent. DSH's Node 24+ runtime decodes the whole file with
  `zlib.zstdDecompressSync`; see `../../using-superpowers/references/dsh-tools.md`
  for the command and the per-frame fallback.
- Records are JSON lines carrying `type`, `seq`, `time`, and `data`, and may
  also carry fields such as `surfaceOp` or `sourceEventSeqs`. Establish what
  each type means from the records themselves — never import a meaning from
  another harness.
