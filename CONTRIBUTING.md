# Contributing to DSH Superpowers

Thanks for taking the time to contribute. This guide covers the setup, the rules
a change must not break, and the commit, branch, and pull request conventions
this project uses.

## Setting up

| Requirement | Version |
| --- | --- |
| Node | 24 or newer (the toolchain is verified on 24.22.3 and 26.5.0) |
| pnpm | 12, the version pinned in `package.json` as `packageManager` |

```sh
pnpm install         # install devDependencies (TypeScript and Node types)
pnpm run build       # tsc -p tsconfig.json -> lib/
pnpm run typecheck   # tsc -p tsconfig.check.json: src, scripts, and test, no emit
pnpm run test        # node --test "test/**/*.test.ts"
pnpm run verify      # skill tree: frontmatter, names, and shipping references
pnpm run invariants  # validate the generated skills/ tree against the DSH rules
pnpm run compat      # check the plugin against the installed DSH SDK
pnpm run sync        # rebuild skills/ from the upstream checkout (writes files)
pnpm run check       # typecheck + build + test + verify + invariants + compat
```

Use the `pnpm run <script>` form. `pnpm <script>` also works for a script whose
name is not a pnpm built-in, so `pnpm test` is fine, but `pnpm pack` is pnpm's
own command rather than a script.

`lib/` is compiled output, but it is committed and shipped: it is the entry point
a profile loads. A change to `src/` is therefore incomplete until you run
`pnpm run build` and commit the rebuilt `lib/` alongside it.

`pnpm-lock.yaml` is the lockfile. Commit its changes together with the dependency
change that caused them.

## Repository rules

These are not style preferences; the checks in `pnpm run check` depend on them.

| Rule | Detail |
| --- | --- |
| English only | Source, comments, documentation, commit messages, branch names, and pull request text are written in English. `locale/*.json` and `docs/DETAIL.<language>.md` hold the localized copy they declare, and the copyright holder's legal name appears in `LICENSE`, `README.md`, and `package.json`. Nothing else may carry non-English text. |
| `skills/` is generated | Never hand-edit the tree. A durable change goes in `scripts/lib/upstream-transforms.ts` (the rewrites, applied by `scripts/sync-from-upstream.ts`) or in `port/overrides/` (files copied over the synced tree). The next sync deletes anything else you add. |
| First-party work is the default | This package is its own project; upstream supplies the shared skill text as one input, not the project's scope. A skill of this package ships from `port/overrides/<kebab-name>/` under a name upstream does not use. Provider, prompt, config, tooling, locale, and documentation changes are added where they belong, and only the upstream-derived part of the tree is regenerated. |
| `refers/` is never committed | It holds third-party reference material and is listed in `.gitignore`. |
| `lib/` must match `src/` | Run `pnpm run build` after touching `src/`, and commit both. `pnpm run typecheck` covers `src/`, `scripts/`, and `test/`. |
| No runtime dependencies | The plugin uses Node built-ins only, so a change in the harness dependency tree cannot break it. |
| No generated directories | `node_modules/` and similar directories are ignored; keep it that way. |

## Commit messages

This project follows [Conventional Commits 1.0.0](https://www.conventionalcommits.org/en/v1.0.0/):

```
<type>[(scope)][!]: <description>

[optional body]

[optional footer(s)]
```

- The subject line is in English, imperative mood, lower case, with no trailing
  period, and at most 72 characters.
- Leave one blank line between the subject and the body.
- The subject line is what reviewers and `git log --oneline` see, so it must
  stand alone: a reader who sees only that line should know what changed.
- The body explains what changed and why, wrapped at 72 columns, in English. It
  may be omitted for a trivial change.

### Types

| Type | Use it when the change |
| --- | --- |
| `feat` | adds a user-visible capability, such as a new skill or a new row config |
| `fix` | corrects a bug in the plugin, the scripts, or the generated tree |
| `docs` | changes documentation only (`README.md`, `AGENTS.md`, `CONTRIBUTING.md`, `docs/`) |
| `style` | changes formatting only, with no effect on behaviour |
| `refactor` | restructures code without changing behaviour |
| `perf` | improves performance |
| `test` | adds or changes tests only |
| `build` | changes build tooling, dependencies, or the lockfile |
| `ci` | changes continuous integration or release automation |
| `chore` | does something else with no source or test change |
| `revert` | reverts an earlier commit |

### Scope

The scope is optional and names the touched area. Common values here are
`skills`, `provider`, `scripts`, `docs`, and `release`; a change that spans the
repository can omit the scope.

### Breaking changes

Mark a breaking change twice: with `!` after the type or scope, and with a
`BREAKING CHANGE:` footer that explains the impact.

```
feat(skills)!: address packaged skills by bare name

Drop the temporary namespaced alias so every skill is addressed by its bare
kebab-case name, matching how the harness resolves skills.

BREAKING CHANGE: a preset that referenced a namespaced skill name must be
updated to the bare name.
```

### Footers

Reference issues and co-authors in footers after the body:

```
Refs: #12
Co-authored-by: Nguyen Van A <a@example.com>
```

### Examples

Correct subjects:

- `feat(skills): sync the tree to superpowers v7.1.0`
- `fix(provider): keep a loaded skill body when the file is re-read`
- `docs: document the pnpm workflow`
- `refactor(scripts): share the frontmatter parser with the provider`
- `build: switch the lockfile to pnpm`
- `test(provider): cover an aborted discovery signal`
- `chore(release): 7.1.0`

Incorrect subjects, and why:

- `updated stuff` - there is no type, the description is vague, and it is not
  imperative, so the log line says nothing about what changed.
- `Fix: thing.` - `Fix` is not a valid type (types are lower case), `thing` does
  not identify the change, and the subject ends with a period.
- `feat: Added new skill.` - past tense, a capitalised description, and a
  trailing period all violate the format.

## Branch naming

Use a short kebab-case name, optionally prefixed with the commit type:

```
feat/skill-invariants
fix/compat-asar-reexec
docs/pnpm-migration
```

Keep one logical change per branch and per pull request.

## Continuous integration

`.github/workflows/ci.yml` runs two jobs on every push and pull request:

- **Commit messages** checks every commit the push or pull request adds against
  the rules above, so a commit that predates a rule is not re-litigated. Run the
  same check locally with an explicit range, or audit the whole history (older
  commits may predate the body-wrapping rule):

  ```sh
  node scripts/check-commit-messages.ts HEAD~3..HEAD
  node scripts/check-commit-messages.ts --all
  ```

- **Project check** runs `pnpm run check`. The runner has no DSH installation,
  so `pnpm run compat` reports the plugin as unchecked (`SKIPPED`) and exits 0;
  treat that job as covering everything except the SDK contract, which only a
  machine with DSH installed can verify.

## Repository metadata

`package.json` is the source of truth for the metadata GitHub shows. Its
`description` is the repository description, and its `keywords` are the
repository topics; GitHub keeps the topics as a set and chooses their display
order, so compare them as sets. After changing either field, push both with:

```sh
slug=$(gh repo view --json nameWithOwner --jq .nameWithOwner)
gh repo edit "$slug" --description "$(node -p "require('./package.json').description")"
node -e "const p=require('./package.json');process.stdout.write(JSON.stringify({names:p.keywords}))" \
  | gh api --method PUT "repos/$slug/topics" --input -
```

## Pull requests

`main` is protected. A direct push is rejected with `GH006`, so every change
lands through a pull request, and both checks above must be green (and the branch
up to date enough for them to run) before it can merge.

The merge commit is a commit too, so its message must satisfy the same rules:
give `gh pr merge` a conventional `--subject`, and wrap the `--body` yourself,
because the command passes the text through unchanged and a long line fails the
Commit messages check on the merge itself.

Before you open one:

1. Run `pnpm run check`. It type checks `src/`, `scripts/`, and `test/`, rebuilds
   `lib/`, runs the test suite, verifies the skill tree, validates the tree
   invariants, and checks the plugin against the installed DSH SDK.
2. Commit the rebuilt `lib/` if `src/` changed, so the branch is complete.
3. In the pull request description, report anything `pnpm run check` could not
   verify on your machine. `pnpm run compat` prints `SKIPPED` and exits 0 when no
   DSH installation is present, which means unchecked rather than verified.
4. Confirm no `refers/` content, no `node_modules/`, and no secrets - `.env`
   files, keys, tokens, or credentials - are included in the diff.
