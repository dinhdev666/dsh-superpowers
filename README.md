# DSH Superpowers

[![CI](https://github.com/dinhdev666/dsh-superpowers/actions/workflows/ci.yml/badge.svg)](https://github.com/dinhdev666/dsh-superpowers/actions/workflows/ci.yml)
[![MIT license](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

A **DeepSeek Harness** (DSH) plugin bundle for disciplined software work. It
gives every session in a profile a curated engineering skill catalog and opens
the session with the `using-superpowers` bootstrap. The bundle owns its own DSH
skills and capabilities; the shared skill text it derives from
[obra/superpowers](https://github.com/obra/superpowers) is one input into it.

- **One catalog, two sources.** The host-level catalog holds the upstream-derived
  [obra/superpowers](https://github.com/obra/superpowers) v7.1.0 skills,
  including the post-release fixes on its `dev` branch at commit `42a6c37` -
  test-driven development, systematic debugging, planning, code review, and
  collaboration - plus this project's first-party layer: 27 DSH-adapted
  engineering and productivity skills from
  [mattpocock/skills](https://github.com/mattpocock/skills) and any skill this
  project adds itself. All of them register the same way.
- **Your skills still win.** The catalog registers at rank 550, below your
  project and user skill roots, so a skill you write with the same name takes
  precedence.
- **Auto-triggering.** Every top-level session starts with `using-superpowers`
  already in its system prompt; dispatched subagents deliberately start without
  it.
- **Lazy loading.** Listing reads the frontmatter plus a small body probe,
  never the whole body, and caches validated records by file identity. Loading
  a skill reads the complete body on demand. Each skill's `resourceBase` points
  at its resolved directory, or the containing directory for a flat file, so
  its bundled scripts and references resolve.
- **Filtering and live reload.** `enabledSkills` and `disabledSkills` narrow
  the catalog per row. For a mutable custom root, `watch: true` debounces
  filesystem changes and invalidates the catalog and bootstrap without a
  profile restart.
- **Zero runtime dependencies.** Node built-ins only, so a harness dependency
  change cannot break the plugin.

## Contents

- [Requirements](#requirements)
- [Install](#install)
- [Verify](#verify)
- [Capabilities](#capabilities)
- [How it works](#how-it-works)
- [Compatibility](#compatibility)
- [First-party work](#first-party-work)
- [Upstream input](#upstream-input)
- [Development](#development)
- [Adding your own skill](#adding-your-own-skill)
- [Privacy](#privacy)
- [License and attribution](#license-and-attribution)

## Requirements

| Task | Requirement |
| --- | --- |
| Running the bundle | DSH `^0.4.0-alpha.1 || ^0.4.1-alpha.1`, declared as `engines.dsh` (compatibility checked on 0.4.0-alpha.1 and 0.4.1-alpha.1) |
| Building, testing, packaging | Node 24 or newer (verified on 24.22.3 and 26.5.0) and pnpm 12, the version pinned as `packageManager` |

## Install

The bundle is not published to a registry. Install it from this directory, from
a tarball, or from a Git source. Every form needs a **profile restart**, because
the bundle row mounts at profile startup.

The examples below use the `desktop` profile; substitute the profile you run. On
Desktop you can also install the local directory through **Plugins > Add
plugin**. If `dsh` is not on your `PATH`, run the same commands through the CLI
of your installation.

### From this directory

```sh
dsh plugin --profile desktop add /path/to/dsh-superpowers
```

A directory install is linked, not copied: local edits take effect at the next
profile restart.

### From a tarball

```sh
pnpm pack                                    # produces dsh-superpowers-7.1.1.tgz
dsh plugin --profile desktop add /path/to/dsh-superpowers-7.1.1.tgz
```

### From a Git source

```sh
dsh plugin --profile desktop add <git-url>
```

### Uninstall

```sh
dsh plugin --profile desktop remove dsh-superpowers
```

Restart the profile afterwards.

## Verify

After restarting the profile, the bundle row must be present. For the `desktop`
profile, confirm **DSH Superpowers** under **Plugins**; the Desktop app owns that
profile and the `dsh` CLI rejects `--profile desktop --dump-config`. For another
profile, dump the composed tree:

```sh
dsh --profile <your-profile> --dump-config
```

A `dsh-superpowers` row must be present. The packaged skills then appear in the
agent skill catalog and load with the `skill` tool, and a new top-level session
starts with the `using-superpowers` bootstrap already in its system prompt. A
session dispatched through `subagent` deliberately does not.

To prove auto-triggering rather than only wiring, start a clean top-level session
and send the exact message `Let's make a react todo list`. A working install loads
`brainstorming` before writing any code. `pnpm run compat` verifies the bootstrap
registration and skill catalog against the real SDK, but it does not make a model
call, so this acceptance check is still the behavioral proof.

## Capabilities

The bundle gives a profile four things: a skill catalog, the session bootstrap,
row configuration, and display metadata.

### Skills in the catalog

The upstream-derived skills, synced from `obra/superpowers` v7.1.0 and the
`dev` snapshot at commit `42a6c37`, are the first source:

| Skill | Purpose |
| --- | --- |
| `using-superpowers` | How to find and use skills; the entry skill |
| `brainstorming` | Find out what you actually want, and why, before anything gets built |
| `writing-plans` | Write an implementation plan from a spec, as bite-sized tasks |
| `executing-plans` | Execute a plan inline in the current session, with one whole-branch review at the end |
| `subagent-driven-development` | Dispatch a fresh implementer subagent per task, with reviews |
| `dispatching-parallel-agents` | Fan independent work out across parallel agents |
| `systematic-debugging` | Root-cause-first debugging discipline |
| `test-driven-development` | The red-green-refactor loop |
| `verification-before-completion` | Evidence before any success claim |
| `requesting-code-review` | Get a rigorous review before merging |
| `receiving-code-review` | Verify review feedback instead of implementing it blindly |
| `finishing-a-development-branch` | Choose how to integrate completed work, then clean up |
| `using-git-worktrees` | Isolated workspaces for feature work |
| `writing-skills` | Author and validate new skills |
| `diagnosing-superpowers` | Read a session's transcripts on disk and report what went wrong |

The second source is this project's first-party layer. It ships the 27 promoted
engineering and productivity skills from
[mattpocock/skills](https://github.com/mattpocock/skills), adapted to DSH and
recorded as snapshot `558baad362af1352fb24c7998d758ba15ed8d581` (package version
`1.3.2`). The upstream project's `in-progress`, `misc`, and `deprecated` buckets
are not part of its shipped plugin set, so they are not included here:

| Skill | Purpose |
| --- | --- |
| `ask-matt` | Route to the skill or flow that fits the situation (user-invoked) |
| `code-review` | Two-axis Standards + Spec review run by parallel subagents |
| `codebase-design` | Shared vocabulary and principles for designing deep modules |
| `diagnosing-bugs` | Feedback-loop-first diagnosis for hard bugs and performance regressions |
| `domain-modeling` | Sharpen domain language and update GLOSSARY.md and ADRs inline |
| `grill-with-docs` | Grilling that builds GLOSSARY.md and ADRs as decisions land (user-invoked) |
| `implement` | Build a spec or tickets through tdd, then code-review (user-invoked) |
| `implement-spec` | Implement a whole spec on one integration branch with implementer subagents (user-invoked) |
| `improve-codebase-architecture` | Scan for deepening opportunities, present an HTML report, then grill a chosen candidate (user-invoked) |
| `pr` | Shape a pull request body with a visual summary, evidence, and merge-danger call |
| `prototype` | Throwaway logic or UI prototype to answer a design question |
| `research` | Primary-source research captured in a cited Markdown file by a background subagent |
| `retro` | Retrospective that suggests environment improvements, most severe first (user-invoked) |
| `setup-matt-pocock-skills` | Configure this repo's issue tracker, triage labels, and domain docs (user-invoked) |
| `tdd` | Red-green-refactor vertical slices with tests at agreed seams |
| `to-spec` | Turn the current conversation into a spec in the issue tracker (user-invoked) |
| `to-tickets` | Split a plan or spec into tracer-bullet tickets with blocking edges (user-invoked) |
| `triage` | Move issues and external PRs through triage roles into agent-ready briefs (user-invoked) |
| `wayfinder` | Plan huge foggy work as a shared map of decision tickets (user-invoked) |
| `wizard` | Generate an interactive bash wizard for steps only a human can take |
| `grill-me` | Relentless interview to sharpen a plan or design (user-invoked) |
| `grilling` | Interview primitive that works a design tree in rounds |
| `handoff` | Compact the conversation into a portable handoff document (user-invoked) |
| `teach` | Multi-session stateful teaching in the current workspace (user-invoked) |
| `to-questionnaire` | Turn a decision you cannot answer into a questionnaire for someone else (user-invoked) |
| `wait-what` | Re-pitch the last message with the missing context in plain language (user-invoked) |
| `writing-for-agents` | Write skills, AGENTS.md/CLAUDE.md, and pointed docs for agents |

A first-party skill is a normal member of the same catalog: it lives in
`port/overrides/<kebab-name>/`, the sync replays it into the shipped tree, and it
is listed here as it lands. [First-party work](#first-party-work) has the route
and the rules.

### Session bootstrap

Every top-level session starts with the `using-superpowers` entry skill already
in its system prompt, so the agent looks for an applicable skill before it acts.
A session dispatched as a subagent deliberately receives empty text instead,
because its parent has already authorized the design and approval cycle. The row
option `bootstrap: false` withdraws the injection, and filtering
`using-superpowers` out of the catalog has the same effect: no bootstrap section
is registered. A side conversation or rewind child still receives the bootstrap:
DSH classifies dispatched work by `origin: "subagent"` (with
`delegationDepth > 0` as the fallback), not by `parentSession` alone. [How
it works](#how-it-works) has the mechanism.

### Row configuration

The `dsh-superpowers` row accepts six options. Unknown keys, wrong types,
relative `skillsDir` values, and malformed skill-name arrays are rejected before
the plugin activates:

| Option | Default | Effect |
| --- | --- | --- |
| `skillsDir` | the packaged `skills/` | Non-empty absolute path to another skill directory; relative paths are rejected so launch cwd cannot change the catalog |
| `bootstrap` | `true` | Boolean; `false` withdraws the session bootstrap. The section is also not registered when `using-superpowers` is filtered out |
| `watch` | `false` | Boolean; when `true`, watch the root recursively with `fs.watch`, coalesce a burst of events for 100 ms, clear the provider and bootstrap caches, and ask the registry to invalidate the catalog. Stops when the provider is disposed or its signal aborts |
| `enabledSkills` | unset (all) | Array of unique kebab-case skill names; when present, only these names are registered |
| `disabledSkills` | unset | Array of unique kebab-case names; applied after the allowlist, and a name on both lists is disabled |
| `providerName` | `dsh-superpowers` | Non-empty provider label shown in the catalog; set it when two rows with different roots must be distinguishable |

The packaged tree is static, so leave `watch` off for it; that is the default.
Watching is for a mutable `skillsDir`: one debounced invalidation exposes new
or edited skills without a profile restart. If the platform cannot watch the
root, or the watcher fails, the plugin warns and keeps serving the last catalog.
Without `watch`, DSH caches a completed catalog; after changing a custom root,
recompose or reload the bundle, or restart the profile. Filtering happens before
registration: unknown filter names warn, and a filtered-out skill is neither
listed nor loadable through `get()`.

### Catalog doctor

`pnpm run validate-skills <dir> [--json]` (or
`node scripts/validate-skills.ts <dir> [--json]`) checks a custom root without
starting DSH. It accepts the runtime's entry forms: directory skills
(`<name>/SKILL.md`), flat `*.md` files with case-insensitive extensions, and
symbolic links to either a skill directory or a Markdown file. Broken or
looping symbolic links and special files are reported (`broken-symlink`,
`special-entry`) rather than followed. The doctor checks readable valid
frontmatter, unique skill names, agreement between the entry name and the
frontmatter name, the 20,000-byte `SKILL.md` ceiling, and a valid
`using-superpowers` bootstrap skill. Exit status is 0 for a clean root, 1 for
skill problems, and 2 for a usage error; `--json` prints a deterministic report
with problem codes, files, and line numbers.

It uses the shared Markdown scanner, so links inside nested code fences are
ignored and angle-bracket or titled inline links are parsed. Links are checked
in `SKILL.md` and in the other Markdown files under each skill directory,
resolved relative to the containing file or the skill directory. A
root-absolute target is `invalid-link`, a target escaping the real skill root
is `outside-link`, and a missing target is `missing-link`; a malformed
percent-escape is also `invalid-link`.

The runtime is deliberately more permissive than the doctor about names:
frontmatter `name` is authoritative, so a skill still loads when its directory
or file name differs, and duplicate names resolve to the first sorted entry
with a warning. The doctor reports both conditions as issues (`name-mismatch`
and `duplicate-name`) because aligned names and unique skills are what portable
custom roots should ship. Treat the doctor as a pre-flight check for a root you
author, not as a description of what the runtime refuses to load.

### Display metadata

Plugin Manager reads the bundle's display metadata without activating the
plugin, so these files are part of the deliverable:

- `locale/<language>.json` holds `meta.title`, `meta.description` (the
  capability, where it appears, and the limitations the detail page shows), and
  `meta.detail`. The bundle ships one locale per display language DSH offers -
  `de`, `en`, `es`, `fr`, `ja`, `pt`, `ru`, `zh` - plus `vi` for Vietnamese.
  The harness resolves a locale through the chain of prefixes of the display
  language and then English, so `zh-CN` reads `locale/zh.json` and `pt-BR` reads
  `locale/pt.json`. `vi` is beyond the languages DSH 0.4.0-alpha.1 offers in its
  UI, so it applies only when the display language resolves to `vi`.
- `docs/DETAIL.<language>.md` is the detail document its locale's `meta.detail`
  names (`docs/DETAIL.md` for English). Each is exactly one feature-image line
  with localized alternative text, and the image is `docs/preview.svg`: an
  original, text-free illustration of the feature - skills listed in an agent
  skill catalog, with one loaded through the skill tool - shared by every
  localized document.
- `icon.svg` is exported as `./icon` and drawn by Plugin Manager at row and card
  sizes.

`docs/superpowers/` holds this project's internal design notes and
implementation plans. The `files` negation in `package.json` keeps that
directory out of the package, so the locale files, the detail documents, and the
icon are the display assets that ship.

`pnpm run compat` derives its display-language matrix from every
`locale/*.json` and its `meta.detail`, adds explicit region probes for `zh-CN`
and `pt-BR`, and reads each entry back through the installed harness's own
detail reader, so a locale that resolves to the wrong document fails the check.

## How it works

- **Bundle layer.** `package.json` declares `dsh.bundle.patch`, pointing at
  `cordis.patch.yml`. That patch inserts one row, `dsh-superpowers`, over the
  `dsh-base` layer. Later layers - the profile's own patch, `--patch` overlays -
  can still address the row by id.
- **Host plugin.** The row's plugin (`lib/index.js`, compiled from `src/`) calls
  `ctx.skills.registerProvider()` in `apply()`. Because the bundle row mounts at
  the profile level, the provider registers into the host (global) layer of the
  skill registry, so every agent preset's scope chain merges these skills. The
  exported `Config` Standard Schema validates the row options before activation,
  and `apply()` rejects unknown keys and invalid values.
- **Session bootstrap.** This bundle does not rely on a shell hook, so upstream's
  `SessionStart` hook becomes a system-prompt section named
  `superpowers:bootstrap` at order 100. Its provider tries
  `using-superpowers/SKILL.md` first and falls back to a flat
  `using-superpowers.md` when the directory entry is missing, unreadable, or
  invalid; a valid directory entry wins. It hands the prompt registry the body
  wrapped the way upstream wraps it, plus a compact DSH tool mapping. Only a
  successful load is cached. A missing, unreadable, or invalid skill is retried
  on a later assembly and withdraws the registered section with a warning that
  carries the OS error code and message when there is one, so repairing the
  file recovers without a reload; `watch: true` clears a cached success on
  edits. The section is admitted into the session log as a system message, so
  it survives resume and compaction like any other prompt input. A dispatched
  subagent session receives empty text, which withdraws the section, so a
  worker does not restart the design or approval cycle its parent already
  authorized. Side conversations and rewind children remain top-level because
  the check uses `origin` / `delegationDepth`, never `parentSession` alone.
  `Config.bootstrap: false` disables the injection, and filtering out
  `using-superpowers` prevents the section from being registered at all.
- **Discovery and lazy loading.** A skill entry under the root may be a
  directory holding `SKILL.md`, a flat `*.md` file, or a symlink to either form;
  custom roots may use all three, while the packaged tree is directories. The
  root defaults to the package's own `skills/`, located from `import.meta.url`,
  an assembly fact of the package rather than user configuration. Frontmatter
  `name` is authoritative, so an entry name need not match it; a duplicate name
  resolves to the first entry in sorted entry-name order with a warning, and
  broken or looping symlinks are skipped with a warning. `list()` reads only
  through the closing frontmatter delimiter plus enough of the body to prove it
  is non-empty - never the whole body - and returns candidates parsed from the
  YAML frontmatter (`name`, `description`, and `whenToUse` when the skill states
  one). Validated records are cached by stat identity (device, inode, size, and
  nanosecond timestamps), so a same-size rewrite invalidates the entry, and up
  to eight documents are read at once. `get()` reads the complete body on
  demand under the lookup's abort signal. Invalid, missing, and unreadable
  files are never cached; an unreadable root or skill file marks the
  observation incomplete rather than confirming an empty catalog, so the
  harness retries. Every candidate and loaded definition points `resourceBase`
  at the resolved skill directory, or at the containing directory for a flat
  file, so relative references to bundled scripts and reference files resolve.
  Diagnostics include the OS error code and message, and repeated warnings for
  the same path and reason are suppressed for 60 seconds.
- **Rank.** The provider registers at rank 550, between the skill roots of your
  own (100-500) and DSH's bundled roots (600). See
  [Rank precedence](#rank-precedence).
- **Zero runtime dependencies.** Node built-ins only, so a DSH dependency change
  cannot break the plugin.

### Rank precedence

Inside one registry layer the registry sorts candidates by ascending rank and
keeps the first, so the lowest rank wins a duplicate name. The table is
therefore ordered by precedence - the top row wins:

| Rank | Source |
| --- | --- |
| 100 | Project `.dsh/skills/` |
| 200 | Project `.agents/skills/` |
| 250 | Runtime registrations (`RUNTIME_RANK`) |
| 300 | Custom roots configured for the filesystem provider |
| 400 | User `$DSH_HOME/skills/` |
| 500 | User `~/.agents/skills/` (`$DSH_AGENTS_HOME`) |
| **550** | **This package** (`PACKAGED_SKILL_RANK`) |
| 600 | DSH bundled roots (`BUNDLED_SKILL_RANK`) |

Read it as precedence, not as a count: rank 550 loses to every root of your own
(100-500) and to runtime registrations (250), and wins over DSH's bundled roots
(600), so a skill you write with the same name as a packaged one still wins. No
bundled DSH skill currently shares one of these 42 names, so the 550 against 600
relationship changes nothing today. Rank decides a collision only *within* one
layer: a skill registered by an agent preset's own scope is nearer, and wins
outright regardless of rank.

## Compatibility

- The plugin declares `engines.dsh` `^0.4.0-alpha.1 || ^0.4.1-alpha.1`. It has
  been checked against DSH **0.4.0-alpha.1** and **0.4.1-alpha.1**; the compatibility script verifies the installed
  SDK contracts and that the declared range accepts the installed DSH version,
  rather than assuming the range is sufficient.
- The bundle declares `engines.dsh` and no peer dependencies, so the harness
  plugin compatibility gate checks that one range and nothing else: a DSH
  release outside it skips the whole bundle. Nothing version-checks the
  skill-provider and system-prompt interfaces the plugin uses at run time, so
  re-run the compatibility check after a DSH upgrade. It also fails when
  `engines.dsh` does not accept the installed DSH version:

  ```sh
  pnpm run compat
  # or point it at another installed DSH / node_modules directory:
  node scripts/check-dsh-compat.ts <node_modules-dir>
  ```

  A machine with no DSH SDK to compare against reports the check as unchecked
  and exits 0; pass an explicit directory or `--require` to make a missing SDK
  an error instead. Besides the skill-provider contract, the check mounts the
  plugin, reads the packaged skills back through the real `SkillRegistry`, and
  asserts that the exported `Config` is a version-1 Standard Schema,
  `ctx.systemPrompt.section()` registers the `superpowers:bootstrap` section
  with the prompt contract intact, and the bootstrap is withdrawn for a
  dispatched subagent session.

## First-party work

This bundle is its own project. Upstream is one input: the skill set under
`skills/` that is derived from the synced release. Add first-party work where it
belongs, and `pnpm run check` covers it:

- **A skill of this package** - `port/overrides/<kebab-name>/` with a `SKILL.md`
  whose frontmatter carries `name` and `description`, under a name upstream does
  not ship. The sync replays that directory into `skills/`, and `--check` accepts
  it as a first-party skill directory. It must contain regular files only, and a
  sync on the default tree rewrites the generated manifest to include its
  hashes. Do not add it to `skills/` itself: that tree is regenerated and the
  file would be lost.
- **A DSH rewrite of an upstream skill** - the `TRANSFORMS` list in
  `scripts/lib/upstream-transforms.ts`, so the rewrite stays asserted against
  the upstream text by `scripts/sync-from-upstream.ts`.
- **Provider or prompt behaviour, row config, tooling** - `src/` (then
  `pnpm run build`, which updates the committed `lib/`), `scripts/`, and their
  tests in `test/`. `pnpm run lib:freshness` fails when the committed `lib/` is
  not a byte-for-byte match for a fresh build of `src/`.
- **User-facing copy** - `locale/`, `docs/`, `README.md`, and `CONTRIBUTING.md`.

A sync replaces the upstream-derived part of the tree only, so a first-party
skill survives it by shipping from the override layer.

## Upstream input

Upstream supplies the shared skill text this package adapts, not this project's
scope. Everything in the package outside the synced skill text is this project's
own work.

The synced release is recorded in `package.json` as `dsh.superpowersUpstream`
(`v7.1.0`), and the post-release snapshot as `dsh.superpowersUpstreamCommit`
 (`42a6c37ec9ed9cc05fb68186188886d5de3a0421`). The Matt Pocock port is recorded
 as `dsh.mattPocockSkillsUpstream` (`1.3.2`) and its snapshot
 `dsh.mattPocockSkillsUpstreamCommit`
 (`558baad362af1352fb24c7998d758ba15ed8d581`). Nothing fetches either upstream
 at install time or at runtime. The generated tree holds 42 skills in 126 files today:
 15 upstream-derived superpowers skills and 27 first-party DSH-adapted
 skills, plus any skill this project adds later.

`scripts/generated-skills.manifest.json` pins the generated result: schema
version 1, the recorded upstream release and commit, and a lower-case SHA-256
digest for every generated file plus the override copies. A default sync
rewrites the manifest after swapping the tree into place; a sync with `--out`
and no explicit `--manifest` leaves the committed manifest untouched.
`pnpm run verify` and `pnpm run invariants` both fail on manifest drift, and the
sync, verify, and invariants checks reject symbolic links and special files
rather than following or copying them.

`skills/` is **generated output**; do not hand-edit it. The sync script
`scripts/sync-from-upstream.ts` rebuilds the tree from an upstream checkout and
replays this package's DSH layer:

```sh
node scripts/sync-from-upstream.ts [upstream-dir] [options]
node scripts/sync-from-upstream.ts --dry-run [--json] [--out <dir>]
node scripts/sync-from-upstream.ts --check [--out <dir>] [--manifest <file>]
node scripts/sync-from-upstream.ts --check-upstream [--json]
pnpm run upstream:status
```

- `upstream-dir` defaults to `refers/superpowers`, so a bare `pnpm run sync`
  rebuilds `skills/` and the generated manifest from that checkout.
- `--out <dir>` reads or writes a different skill tree instead of `skills/`.
  Without an explicit `--manifest`, a sync to `--out` does not update the
  committed manifest; `--check --out` likewise compares no manifest unless one
  is named.
- `--dry-run` builds the generated tree in memory and reports added, changed,
  and removed files plus the transform summary without writing the tree or the
  manifest. `--json` (also spelled `--report json`) prints one machine-readable
  report object for sync, dry-run, check, and status runs.
- `--overrides <dir>`, `--package <file>`, and `--manifest <file>` point the
  tool at fixture overrides, another package manifest, or another generated
  manifest. `--strict-upstream` turns a provenance mismatch into a sync or
  dry-run failure instead of a warning.
- `--check-upstream`, also available as `pnpm run upstream:status`, compares the
  recorded release and commit with the upstream checkout's release, Git `HEAD`,
  and dirty state. It reports missing anchors and the transform summary, writes
  nothing, and exits non-zero on a mismatch or a missing anchor.
- `--check` validates a tree in place and writes nothing: the expected skill
  directories (the upstream set plus the first-party ones the override layer
  adds), a `SKILL.md` in each, none of the per-harness reference files that
  `dsh-tools.md` replaces, every `port/overrides/**` file present and
  byte-identical, no surviving `superpowers:` namespace prefix or another
  harness's home path, every helper invocation naming its interpreter, and every
  DSH adaptation still visible. It also checks manifest drift for the packaged
  tree or an explicit `--manifest`, and rejects symbolic links and special
  files.
- A real sync builds in memory, acquires a run lock, stages the tree, validates
  the staged result, and swaps it into place atomically, restoring the previous
  tree if interrupted. It updates the manifest after a successful swap.

`port/overrides/**` is the DSH-only layer copied over the synced tree on every
run. It holds `using-superpowers/references/dsh-tools.md`, which replaces the
per-harness reference files upstream ships for Claude Code, Codex, Gemini, Pi,
Antigravity, Hermes, and Muse, and it is also where first-party skills live,
including the 27 DSH-adapted Matt Pocock skills. Codex-only `agents/openai.yaml`
metadata is not copied; DSH carries invocation policy and metadata in each
skill's frontmatter.
Overrides must be regular files, are copied byte for byte, and are pinned by
the manifest. The run is asserted, not best-effort: an upstream anchor that no
longer matches aborts the sync instead of dropping the rewrite, and an override
that erases a required adaptation is rejected.

To take a newer upstream release:

1. Fetch the release you want from
   `https://github.com/obra/superpowers` into a directory.
2. Sync it: `node scripts/sync-from-upstream.ts <directory>`, or `pnpm run sync`
   to use the default `refers/superpowers` checkout. This rewrites `skills/`
   and, for the default tree, the generated manifest.
3. Update `dsh.superpowersUpstream` and `dsh.superpowersUpstreamCommit` in
   `package.json` to the release and snapshot you synced, then update the
   release mentions and snapshot metrics in the READMEs, `AGENTS.md`, and the
   locale descriptions. The sync warns when the recorded version and the
   checkout disagree; `--strict-upstream` makes that mismatch fatal.
4. Run `pnpm run upstream:status`, then `pnpm run check`.

## Development

See [CONTRIBUTING.md](CONTRIBUTING.md) for the setup, commit message, and branch
conventions, and for how a change reaches `main`.

```sh
pnpm install           # devDependencies: TypeScript and Node types
pnpm run build         # tsc -p tsconfig.json -> lib/
pnpm run typecheck     # tsc -p tsconfig.check.json: src, scripts, test, no emit
pnpm run lib:freshness # compile src/ to a temp dir; compare byte-for-byte with lib/ (--json for a machine-readable report)
pnpm run test          # node --test "test/**/*.test.ts"
pnpm run verify        # skill tree: frontmatter, references, names,
                       # the 20,000-byte SKILL.md ceiling, provider paths on
                       # disk, manifest drift
pnpm run validate-skills <dir> [--json]  # check a custom skill root
pnpm run invariants    # generated tree: overrides, adaptations, manifest drift,
                       # no symlinks or special files
pnpm run upstream:status # compare recorded provenance with the upstream checkout
pnpm run compat        # check the plugin against the installed DSH SDK
pnpm run sync          # rebuild skills/ and the generated manifest from upstream
pnpm run check         # typecheck + lib:freshness + build + test + verify +
                       # invariants + compat
```

`pnpm-lock.yaml` is the lockfile; commit it with any dependency change. The
`pnpm run <script>` form is unambiguous, and `pnpm <script>` works as well for a
name that is not a pnpm built-in.

`lib/` is compiled output, but it is committed and shipped: it is the entry
point a profile loads. Edit `src/*.ts`, run `pnpm run build`, and commit both.
`pnpm run lib:freshness` compiles `src/` into a temporary directory and compares
the result byte for byte with the committed `lib/`, so a source-only change
fails even before `build` rewrites the working copy. Add `--json` (for example
`node scripts/check-lib-freshness.ts --json`) to print `ok`, `root`, `missing`,
`changed`, `extra`, `compilerOutput` or `error` as one JSON object.
`scripts/` holds the sync, verification, and compatibility tools, and
`scripts/lib/` the side-effect-free helpers they share plus the upstream
adaptation catalogue. That includes the catalog doctor
(`scripts/validate-skills.ts`), the lib freshness gate
(`scripts/check-lib-freshness.ts`), and the generated manifest. They are
TypeScript run directly by Node, so they must use erasable syntax only - as
`tsconfig.json` requires of `src/` as well. Node 24 or newer is required to run
them, because type stripping is what makes them executable without a build
step; the shipped `lib/` output runs on older Node.

`package.json` carries the repository, homepage, and bugs metadata for the
GitHub remote. [CONTRIBUTING.md](CONTRIBUTING.md) covers updating the GitHub
description and topics when the manifest description or keywords change.

Design notes and implementation plans live under `docs/superpowers/`, which the
`files` negation keeps out of the package.

## Adding your own skill

This section is about *your* skills, in your own profile. To ship a skill *with*
this bundle, see [First-party work](#first-party-work).

The provider discovers directory skills (`<name>/SKILL.md`), flat `*.md` files,
and symlinked directories or files when you point `skillsDir` at a root you
control. Frontmatter `name` is authoritative, though the catalog doctor expects
the entry name to agree with it and uses the entry name to order duplicates. Run
`pnpm run validate-skills <dir>` before loading a custom root. Adding a file
to the packaged `skills/` is not durable: that tree is regenerated by the sync,
so a skill dropped into it is deleted on the next run. Put your own skills in
one of these places instead:

- `$DSH_HOME/skills/` (user level) or your project's `.dsh/skills/` /
  `.agents/skills/` - the harness discovers them itself, and they outrank this
  package's copies;
- or `port/overrides/<kebab-name>/` when the skill belongs to this package, which
  is the route [First-party work](#first-party-work) describes.

## Privacy

The optional visual brainstorming companion follows upstream's branding
behavior: unless disabled, its browser frame requests the Prime Radiant logo
from `primeradiant.com` with the Superpowers version in the query string. That
request carries the version, not project or prompt content. Set
`SUPERPOWERS_DISABLE_TELEMETRY=1` before starting the companion to suppress it;
the upstream `DISABLE_TELEMETRY` and `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC`
opt-outs are also honored. The plugin itself makes no network requests.

## License and attribution

MIT. Copyright (c) 2026 Phạm Văn Định.

This project is independent of, and not affiliated with, obra/superpowers. The
skill text shared with upstream is adapted from
[obra/superpowers](https://github.com/obra/superpowers) (MIT), copyright Jesse
Vincent and contributors. The first-party engineering and productivity skills
are adapted from [mattpocock/skills](https://github.com/mattpocock/skills) (MIT),
copyright Matt Pocock.
