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
`dsh.superpowersUpstreamCommit`, currently **42a6c37ec9ed9cc05fb68186188886d5de3a0421**.
The generated manifest records the same release and commit for the tree it
pins.

The shared skill text is kept as upstream wrote it, except where a DSH-only
override replaces a file (see [Overrides](#overrides)) or the sync script
applies a rewrite from `scripts/lib/upstream-transforms.ts`. Everything else in
this package is this project's own work.


The 27 promoted engineering and productivity skills from
[mattpocock/skills](https://github.com/mattpocock/skills) (MIT, copyright Matt
Pocock) are adapted for DSH and replayed from `port/overrides/<skill>/`. Their
source is recorded in `package.json` as `dsh.mattPocockSkillsUpstream`
(`1.3.2`) and `dsh.mattPocockSkillsUpstreamCommit`
(`558baad362af1352fb24c7998d758ba15ed8d581`). The port keeps the upstream
promoted set and drops Codex-only `agents/openai.yaml` picker metadata; DSH
reads invocation policy and metadata from frontmatter.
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
Overrides must be regular files; symbolic links and special files are rejected
rather than followed or copied.

- An override directory whose name upstream does not ship is a **first-party
  skill** of this package. It is copied in whole, and `--check` expects it in
  the tree. That is how a skill this project owns reaches the catalog without
  being hand-edited into generated output. Today that includes the 27 adapted
  Matt Pocock skills and any skill this project adds later.
- The other kind of override adapts upstream text to DSH:
  `port/overrides/using-superpowers/references/dsh-tools.md`, which:
  - maps upstream's tool names to DSH's (`pwsh`, `subagent`, `subagent_fork`,
    `goal`, and so on);
  - records how this bundle delivers the upstream session bootstrap (the
    `superpowers:bootstrap` system-prompt section);
  - warns that a `bash` on `PATH` on Windows may be the WSL stub rather than
    Git Bash.
  - documents DSH's user-invoked skill policy, fresh `subagent` dispatch for
    ported skills, plain-text grilling questions, and the ported helper
    scripts.

  It is the editable source of that mapping: change it here, then re-run the
  sync.

An override that erases a DSH adaptation required by a transform is rejected
when the generated tree is validated, so a DSH-only file cannot silently undo a
catalogue rewrite of the same file.

## Generated output

`skills/` is **generated output**. Do not hand-edit anything under it, because
the next sync overwrites those files. Regeneration is owned by
`scripts/sync-from-upstream.ts` (`pnpm run sync`, which defaults to the
`refers/superpowers` checkout):

1. read the upstream skill tree, refusing symbolic links and special files;
2. copy its regular files, apply the DSH adaptations from
   `scripts/lib/upstream-transforms.ts`, and strip the upstream namespace
   prefix. Each transform is asserted against the upstream text, so an anchor
   that no longer matches aborts the sync instead of silently dropping the
   adaptation;
3. replay every file under `port/overrides/` over the result - the DSH-only
   files and any first-party skill;
4. validate the complete in-memory tree against the DSH invariants;
5. acquire a run lock, write the tree to staging, validate the staged bytes,
   and swap the destination atomically, restoring the previous tree if the
   install is interrupted;
6. for the packaged tree (or an explicit `--manifest <file>`), write
   `scripts/generated-skills.manifest.json` after the successful swap.

The manifest is schema version 1. It records the upstream release and commit
and a lower-case SHA-256 digest of every generated file plus the override
copies; the current snapshot pins 126 generated files and 52 override files
(27 first-party skills plus `dsh-tools.md`). `--out <dir>` without an explicit `--manifest` leaves
the committed tree and manifest untouched. `--dry-run` reports the projected
added, changed, and removed files without writing either the destination or the
manifest.

## Verification

Run the checks after a sync:

| Command | Checks |
| --- | --- |
| `pnpm run verify` | the real provider against the tree: frontmatter, names, descriptions, `SKILL.md` in every skill directory, relative links, helper paths, the size ceiling, shipped dev files, candidate `resourceBase` paths on disk, and manifest drift |
| `pnpm run invariants` | `sync-from-upstream.ts --check`: the expected skill directories - upstream plus first-party - every override byte-identical to its source, no skipped harness reference files, no surviving namespace prefix or other harness's home path, every helper invoked through the interpreter it needs, every adaptation visible, and manifest drift |
| `pnpm run validate-skills <dir> [--json]` | a custom root without DSH: directory, flat, and symlinked entries; broken links and special files; frontmatter, unique names, entry/frontmatter name agreement, the size ceiling; links in `SKILL.md` and other skill Markdown files with root-absolute and escaping targets rejected; and a valid `using-superpowers` bootstrap |
| `pnpm run upstream:status` | `sync-from-upstream.ts --check-upstream`: recorded provenance against the checkout's release, Git `HEAD`, and dirty state, plus missing anchors and the transform summary |

The sync, `verify`, and `invariants` reject symbolic links and special files in
the generated, staged, override, and upstream trees. Runtime discovery in a
user-controlled custom `skillsDir` is separate: it accepts symlinked entries
and skips broken or looping links with a warning. The catalog doctor accepts
symlinked skill directories and Markdown files too, but reports broken links
and special files as problems.

## Snapshot

The tree at the time of writing:

| Metric | Value |
| --- | --- |
| Skill directories | 15 upstream, 27 first-party |
| Files | 126 |
| Total bytes | 699,298 |
| Synced upstream | v7.1.0 + `dev` 42a6c37 |
| Adaptations | 68 of 68 (62 rewritten from upstream text, 6 upstream had already adopted) |

The first-party count grows as this project's own skills land: the 27 adapted
Matt Pocock skills account for the current first-party entries, and each future
skill adds a directory, its files, and its bytes to this table. Every number
here is re-measured rather than assumed.

The adaptations cover the upstream text that names another harness, another
harness's home directory or skills directory, or a bare helper path, plus
platform notes for the visual companion launcher, `CLAUDE.md` testing,
worktree tools, diagnosing paths and transcripts, and inline execution.
The worktree rewrites name DSH's `enter_worktree` and `exit_worktree`
consistently and remove foreign worktree APIs from the generated guidance.

The largest `SKILL.md` is `executing-plans` at 19,964 bytes, below the
20,000-byte ceiling upstream's own skill-size check enforces.
