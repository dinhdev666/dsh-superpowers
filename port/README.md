# Port overrides

Provenance and rules for the generated skill tree in this repository.

## Upstream

The skill bodies under `skills/` are adapted from
[obra/superpowers](https://github.com/obra/superpowers), synced at **v7.0.2**
(upstream release dated 2026-11-03), and distributed under the MIT license,
(c) Jesse Vincent and contributors. This repository is a DeepSeek Harness
(DSH) port: the upstream skill text is kept as-is except where a DSH-only
override replaces it (see below).

This tree was copied byte-for-byte from the local `superpowers-dsh` port
(reference material, not committed), whose `package.json` records the synced
upstream revision as `dsh.superpowersUpstream: "v7.0.2"`.

## Layout

```
port/
  README.md                       # this file
  overrides/
    <skill-name>/<relative path>  # copied over the synced tree
```

- `port/overrides/<skill-name>/<relative path>` is copied over the synced
  tree, overwriting whatever upstream ships at `skills/<skill-name>/<relative path>`.
- The only DSH-only override is
  `port/overrides/using-superpowers/references/dsh-tools.md`, which maps
  upstream's tool names to DSH's (`pwsh`, `subagent`, `subagent_fork`,
  `workflow`, `goal`, and so on). It is the editable source of that mapping:
  change it here, then re-run the sync.

## Generated output

`skills/` is **generated output**. Do not hand-edit anything under it, because
the next sync overwrites those files.

Regeneration is owned by `scripts/sync-from-upstream.mjs`:

1. fetch the upstream release for the recorded version,
2. copy the upstream skill tree into `skills/`,
3. replay every file under `port/overrides/` over the result,
4. rewrite the DSH-specific details that the port requires.

Run `node scripts/verify-skills.mjs` after a sync to check that every
`<name>/SKILL.md` parses, that each frontmatter `name` matches its directory,
and that no upstream `superpowers:` namespace prefix survived outside
`using-superpowers/references/`.

## Provenance of the current copy

Copied from the reference port tree, byte-for-byte, with no content, line
ending, or permission changes:

| Metric | Value |
| --- | --- |
| Skill directories | 15 |
| Files | 74 |
| Total bytes | 436,883 |
| Files whose SHA256 matches the source | 74 / 74 |

## Known deviation

`skills/subagent-driven-development/SKILL.md` is **20,043 bytes**, at or above
the 20,000-byte ceiling that upstream's skill-size check enforces. The
reference port's README claims 19,704 bytes for that file, which does not match
the reference tree at its current commit.

This repository keeps the file byte-for-byte, so the deviation is inherited and
unresolved here. Fixing it means shortening the upstream-derived skill text or
changing the upstream sync, both of which belong to the sync owner rather than
to a manual edit of `skills/`.
