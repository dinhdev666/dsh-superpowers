# The DSH layer and the provenance of the synced tree

This directory holds the DSH-only layer that `scripts/sync-from-upstream.ts`
replays over the generated tree in `skills/`, and the rules that keep that tree
honest.

`port/` is where this package's own skills and its DSH-only adaptations enter
the generated tree. Upstream supplies the shared skill text the layer replays
over; everything in the package outside that text is this project's own work.

## Upstream

The skill bodies under `skills/` are adapted from
[obra/superpowers](https://github.com/obra/superpowers) (MIT, copyright (c)
Jesse Vincent and contributors).

The synced release is recorded in `package.json` as `dsh.superpowersUpstream`,
currently **v7.1.0**. Its post-release `dev` snapshot is recorded as
`dsh.superpowersUpstreamCommit`, currently **2c6a1a3fc30fcd459eb1f860a579b0fce46f2889**.

The shared skill text is kept as upstream wrote it, except where a DSH-only
override replaces a file (see [Overrides](#overrides)) or the sync script
applies a rewrite from `scripts/lib/upstream-transforms.ts`. Everything else in
this package is this project's own work.

## Layout

```
port/
  README.md                       # this file
  overrides/
    <skill-name>/<relative path>  # copied over the synced tree
```

## Overrides

`port/overrides/<skill-name>/<relative path>` is copied over the synced tree,
overwriting whatever upstream ships at `skills/<skill-name>/<relative path>`.

- An override directory whose name upstream does not ship is a **first-party
  skill** of this package. It is copied in whole, and `--check` expects it in
  the tree. That is how a skill this project owns reaches the catalog without
  being hand-edited into generated output.
- The other kind of override adapts upstream text to DSH:
  `port/overrides/using-superpowers/references/dsh-tools.md`, which:
  - maps upstream's tool names to DSH's (`pwsh`, `subagent`, `subagent_fork`,
    `workflow`, `goal`, and so on);
  - records how this bundle delivers the upstream session bootstrap (the
    `superpowers:bootstrap` system-prompt section);
  - warns that a `bash` on `PATH` on Windows may be the WSL stub rather than
    Git Bash.

  It is the editable source of that mapping: change it here, then re-run the
  sync.

## Generated output

`skills/` is **generated output**. Do not hand-edit anything under it, because
the next sync overwrites those files. Regeneration is owned by
`scripts/sync-from-upstream.ts` (`pnpm run sync`, which defaults to the
`refers/superpowers` checkout):

1. read the upstream skill tree;
2. copy it into `skills/`;
3. replay every file under `port/overrides/` over the result - the DSH-only
   files and any first-party skill;
4. apply the DSH adaptations from `scripts/lib/upstream-transforms.ts`, each
   asserted against the upstream text, so an upstream rewrite that no longer
   matches aborts the sync instead of silently dropping the adaptation.

## Verification

Run both commands after a sync:

| Command | Checks |
| --- | --- |
| `pnpm run verify` | frontmatter, names, shipped links, surviving namespace prefixes |
| `pnpm run invariants` | `sync-from-upstream.ts --check`: the expected skill directories - upstream plus first-party - every override byte-identical to its source, no other harness's home path, and every helper invoked through the interpreter it needs |

## Snapshot

The tree at the time of writing:

| Metric | Value |
| --- | --- |
| Skill directories | 15 upstream, 0 first-party |
| Files | 75 |
| Total bytes | 475,778 |
| Synced upstream | v7.1.0 + `dev` 2c6a1a3 |
| Adaptations | 66 of 66 (60 rewritten from upstream text, 6 upstream had already adopted) |

The first-party count grows as this project's own skills land: each one adds a
directory, its files, and its bytes to this table. Every number here is
re-measured rather than assumed.

The adaptations cover the upstream text that names another harness, another
harness's home directory or skills directory, or a bare helper path, plus
platform notes for the visual companion launcher, `CLAUDE.md` testing,
worktree tools, diagnosing paths and transcripts, and inline execution.

The largest `SKILL.md` is `executing-plans` at 19,964 bytes, below the
20,000-byte ceiling upstream's own skill-size check enforces.
