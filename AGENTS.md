# AGENTS.md

Instructions for AI agents and contributors working in this repository.

## Language policy

**All project artifacts must be written in English.** This covers:

| Artifact | Examples |
| --- | --- |
| Code | source code, identifiers, inline comments |
| Documents | documentation, READMEs, this file |
| History | commit messages, branch names, pull request titles and descriptions |
| Collaboration | issue and task descriptions, code review comments |
| Configuration | config files and their comments, including `.gitignore` |
| Agent output | agent responses, plans, and notes recorded in the repository |

Two deliberate exceptions exist, and no other tracked file may carry
non-English text:

- `locale/*.json` and `docs/DETAIL.<language>.md` are user-facing copy and must
  be written in the language they declare.
- The copyright holder's legal name appears in `LICENSE`, `README.md`, and
  `package.json`.

Conversation with the user may happen in another language, but every other
committed artifact stays in English.

## Repository layout

```
.
|-- src/              # TypeScript source of the plugin (the code you edit)
|-- lib/              # compiled JavaScript - shipped entry point, committed
|-- skills/           # GENERATED skill tree; do not hand-edit
|-- port/             # the DSH layer the sync script replays over that tree
|   `-- overrides/    # files copied over it (dsh-tools.md, first-party skills)
|-- scripts/          # sync, verification, and compatibility tooling
|   `-- lib/          # side-effect-free helpers and shared rewrite data
|-- test/             # test suite (node --test "test/**/*.test.ts")
|-- docs/             # localized detail documents (one feature image each) + preview.svg
|   `-- superpowers/  # this project's design notes and implementation plans
|-- locale/           # one file per display language; meta.title, meta.description, meta.detail
|-- icon.svg          # plugin icon exported as ./icon
|-- cordis.patch.yml  # bundle patch: inserts the dsh-superpowers row
|-- package.json      # manifest, scripts, dsh.bundle.patch, engines.dsh
|-- pnpm-lock.yaml    # pnpm lockfile; commit dependency changes with it
|-- CONTRIBUTING.md   # setup, commit message, and branch conventions
`-- refers/           # reference projects - never committed
```

- `refers/` holds third-party or sample projects used as reference material. It
  is listed in `.gitignore` and must not be committed, vendored, or copied into
  the main source tree.
- `docs/superpowers/` holds this project's own design notes and implementation
  plans. The `!docs/superpowers` entry in `files` keeps them out of the package,
  so only the display assets under `docs/` ship.
- `package.json` declares `files`, so anything shipped to a profile must be
  listed there: `lib`, `skills`, `port`, `scripts`, `locale`, `docs`,
  `icon.svg`, `cordis.patch.yml`, `README.md`, `LICENSE`.

## Build and test

| Command | Does |
| --- | --- |
| `pnpm install` | install devDependencies (TypeScript and Node types) |
| `pnpm run build` | `tsc -p tsconfig.json` -> `lib/` |
| `pnpm run typecheck` | `tsc -p tsconfig.check.json`: `src`, `scripts`, and `test`, no emit |
| `pnpm run test` | `node --test "test/**/*.test.ts"` |
| `pnpm run verify` | skill tree: frontmatter, references, names, size ceiling |
| `pnpm run invariants` | validate the generated `skills/` tree against the DSH rules |
| `pnpm run compat` | check the plugin against the installed DSH SDK |
| `pnpm run sync` | replay the upstream sync (rewrites `skills/`) |
| `pnpm run check` | typecheck + build + test + verify + invariants + compat |

Run `pnpm run check` before proposing a change. Nothing here needs a network
connection at runtime, and the plugin has no runtime dependencies.

## TypeScript first

- **Edit `src/*.ts`, never `lib/*.js`.** `lib/` is compiled output, but it is
  committed and shipped, because `lib/` is the package entry point a profile
  loads. Rebuild with `pnpm run build` whenever `src/` changes, and commit both.
- `tsconfig.json` enables `erasableSyntaxOnly`, so the source must stay valid
  JavaScript once type annotations are stripped. Do not introduce enums,
  namespaces, parameter properties, or any syntax that emits code. It also
  rejects unused locals and parameters, which keeps dead code out of the tree.
- The same rule applies to `scripts/*.ts`: they are run directly by Node
  (`node scripts/verify-skills.ts`), which strips types instead of compiling, so
  they must use erasable syntax only.
- Keep the plugin free of runtime dependencies - Node built-ins only.

## Upstream input and first-party work

This package is its own project, and first-party work is the expected direction.
Its skills, provider behaviour, prompt bootstrap, tooling, locale copy, and
documentation are this project's own work; upstream supplies the shared skill
text as one input.

- `skills/` is generated. `scripts/sync-from-upstream.ts` rewrites the whole
  tree from an upstream release, so a file added there directly is deleted on
  the next sync. Durable changes go in the sync command or its rewrite
  catalogue in `scripts/lib/upstream-transforms.ts`, or in `port/overrides/`.
- A skill of this package lives in
  `port/overrides/<kebab-name>/` under a name upstream does not ship (the sync
  replays it into `skills/`, and `--check` accepts it). A DSH rewrite of
  upstream text is a `TRANSFORMS` entry in
  `scripts/lib/upstream-transforms.ts`. Provider, config, tooling, locale, and
  documentation changes are added where they belong. Only the upstream-derived
  part of the tree is overwritten by a sync.
- The synced release is recorded in `package.json` as
  `dsh.superpowersUpstream`, with the snapshot commit in
  `dsh.superpowersUpstreamCommit`. They are currently `v7.1.0` and
  `2c6a1a3fc30fcd459eb1f860a579b0fce46f2889` (`origin/dev`). Updating either is
  a deliberate act: fetch that upstream revision, re-run the sync, then run
  `pnpm run verify`.
- `refers/` is reference material and is never committed.

## Git conventions

- Commit messages follow the Conventional Commits standard in
  [CONTRIBUTING.md](CONTRIBUTING.md), for example
  `docs: document the contributing guide`.
- Commit messages are in English, imperative mood, short subject line.
- Keep commits focused on a single logical change.
- Never commit secrets: `.env` files, keys, tokens, or credentials.
- `main` is protected. Direct pushes to it are rejected with `GH006`, so every
  change lands through a pull request whose two required checks are green:
  "Commit messages" and "Project check". Both are described in
  [CONTRIBUTING.md](CONTRIBUTING.md).
- When `package.json` `description` or `keywords` changes, update the GitHub
  repository description and topics from them in the same change;
  [CONTRIBUTING.md](CONTRIBUTING.md) has the commands.
- Never force-push shared branches.

## Code conventions

- Prefer clear English naming over abbreviations.
- Comments explain why, not what.
- Keep files ASCII-friendly unless non-ASCII characters are genuinely required
  by the content (for example, user-facing translations).
- Shared skill text keeps upstream wording. DSH rewrites belong in
  `scripts/lib/upstream-transforms.ts` (applied by the sync script), and a
  first-party skill in `port/overrides/<kebab-name>/` - never in a hand-edited
  `skills/` file, which the next sync deletes.

## Before committing

1. Confirm every changed file is in English.
2. Confirm `refers/` and other ignored paths are not staged.
3. Confirm no secrets or local environment files are included.
4. Confirm `lib/` matches `src/` (`pnpm run build`, then re-check the diff).
5. Confirm `skills/` was produced by the sync script and not hand-edited.
6. Confirm every `docs/DETAIL*.md` is still a single feature-image line and each
   locale's `meta.detail` names its own document; `pnpm run test` checks both,
   and `pnpm run compat` resolves each locale through the installed harness
   reader. Read each `meta.description` separately and confirm it still carries
   the capability, the entry point, and the limitations: the test fixes the
   title, the description length, the entry point, and the file's language, not
   the wording.
