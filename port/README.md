# Port overrides and skill-tree provenance

Provenance and rules for the generated skill tree in `skills/`.

## Upstream

The skill bodies under `skills/` are adapted from
[obra/superpowers](https://github.com/obra/superpowers) (MIT, copyright (c)
Jesse Vincent and contributors). The synced release is recorded in
`package.json` as `dsh.superpowersUpstream`, currently **v7.1.0**.

This repository is the DeepSeek Harness (DSH) adaptation of that upstream: the
upstream skill text is kept as-is except where a DSH-only override replaces a
file (see below) or a DSH adaptation rewrite applies to it.

## Layout

```
port/
  README.md                       # this file
  overrides/
    <skill-name>/<relative path>  # copied over the synced tree
```

- `port/overrides/<skill-name>/<relative path>` is copied over the synced tree,
  overwriting whatever upstream ships at
  `skills/<skill-name>/<relative path>`.
- The only DSH-only override is
  `port/overrides/using-superpowers/references/dsh-tools.md`, which maps
  upstream's tool names to DSH's (`pwsh`, `subagent`, `subagent_fork`,
  `workflow`, `goal`, and so on). It is the editable source of that mapping:
  change it here, then re-run the sync.

## Generated output

`skills/` is **generated output**. Do not hand-edit anything under it, because
the next sync overwrites those files.

Regeneration is owned by `scripts/sync-from-upstream.ts` (`pnpm run sync`, which
defaults to the `refers/superpowers` checkout):

1. read the upstream skill tree,
2. copy it into `skills/`,
3. replay every file under `port/overrides/` over the result,
4. apply the DSH adaptations, each asserted against the upstream text, so an
   upstream rewrite that no longer matches aborts the sync instead of silently
   dropping the adaptation.

Verify a tree with `pnpm run verify` (frontmatter, names, shipped links,
surviving namespace prefixes) and `pnpm run invariants`
(`sync-from-upstream.ts --check`: the 15 expected skill directories, every
override byte-identical to its source, no other harness's home path, and every
helper invoked through the interpreter it needs).

## Current copy

| Metric | Value |
| --- | --- |
| Skill directories | 15 |
| Files | 75 |
| Total bytes | 458,216 |
| Synced upstream | v7.1.0 |
| Adaptations | 16 of 16 (10 rewritten from upstream text, 6 upstream had already adopted) |

The largest `SKILL.md` is `subagent-driven-development` at 19,944 bytes, below
the 20,000-byte ceiling upstream's own skill-size check enforces.
