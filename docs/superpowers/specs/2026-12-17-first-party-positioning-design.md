# First-party positioning: documentation design

**Status:** approved by the maintainer on 2026-12-17 (approach B, "moderate
restructure").

## Intent

This package is not a DSH port of [obra/superpowers](https://github.com/obra/superpowers).
It is an independent DeepSeek Harness (DSH) bundle for disciplined software work
whose skill text is one input, not its scope. The documentation must read that
way, and it must leave a first-class place for the features and skills this
project will add next.

## Goals

- The README leads with the bundle's own capabilities, not with the upstream
  skill set.
- The catalog is documented as two sources of skills: upstream-derived and
  first-party, with first-party named as a normal, expected route.
- Upstream is documented as an input and a sync procedure, not as the project's
  identity.
- The non-English locale copy and the detail documents carry the same
  positioning, in their own language.
- Non-skill capabilities (provider, session bootstrap, row configuration,
  display metadata) are documented in one place, so a future feature has a
  heading to land under instead of a promise to invent.

## Non-goals

- No package rename.
- No change to `version` or to `dsh.superpowersUpstream`, and no change to how
  the package is versioned (that was approach C, not taken).
- No change to `src/`, `lib/`, or the generated `skills/` tree.
- No redraw of `docs/preview.svg`; the feature image is revisited when a
  first-party feature actually changes what the detail page should show.
- No new runtime dependencies.

## Constraints

- Every committed artifact is English, except `locale/*.json` and
  `docs/DETAIL.<language>.md`, which carry the language they declare, and the
  copyright holder's legal name in `LICENSE`, `README.md`, and `package.json`.
- Every technical fact stays exact: the rank 550 registration, `engines.dsh`
  `^0.3.0-rc.2`, the command lines, and the `files` list.
- `test/locale.test.ts` fixes `meta.title` as `DSH Superpowers`, requires a
  description longer than 80 characters, and requires every detail document to
  be exactly one Markdown image line pointing at `preview.svg`.
- Internal design notes and plans stay out of the shipped package: they live
  under `docs/superpowers/`, which the `files` list excludes.
- `pnpm run test`, `pnpm run verify`, and `pnpm run invariants` stay green.

## Approaches considered

| Approach | What it changes | Trade-off |
| --- | --- | --- |
| A. Reword only | Intro and section order in `README.md`, one sentence in `AGENTS.md` / `CONTRIBUTING.md` / `port/README.md`, locale descriptions | Cheapest; leaves the version coupled to upstream and gives a future feature no documented home |
| **B. Moderate restructure (chosen)** | A above, plus a `Capabilities` section that separates upstream-derived from first-party skills and names the non-skill capabilities, plus pointer fixes in every document that still frames the project as a port | More files touched; keeps every technical fact and needs an anchor check after the section renames |
| C. B plus decoupled versioning | B, plus the package version stops tracking the upstream release | A release decision, not a documentation one; deferred |

B was chosen because the missing piece is structure, not wording: the project
already states in three places that it is its own project, while the README
still opens with upstream and the catalog still has one undivided table.

## What the maintainer decided

- Approach B, with `package.json` left alone: its `description` already names
  this project's own skills, and changing it would drag the GitHub repository
  metadata sync into a documentation change.
- No roadmap section naming upcoming features. The documents describe the
  capability model and the first-party routes; the feature list arrives with the
  features, so nothing in the docs promises work that does not exist.

## Decided structure

`README.md` headings, in order, with the intent of each:

1. `## Requirements`, `## Install`, `## Verify` - unchanged content.
2. `## Capabilities` - what the bundle gives a session: `### Skills in the
   catalog` (the upstream-derived table plus a first-party paragraph that names
   the route), `### Session
   bootstrap`, `### Row configuration`, `### Display metadata`.
3. `## How it works` - the existing mechanics, with `### Rank precedence`
   underneath and the display-resource subsection moved up into Capabilities.
4. `## Compatibility` - unchanged.
5. `## First-party work` - before the upstream section, with the four routes.
6. `## Upstream input` - the upstream text as one input, plus the sync
   procedure and `dsh.superpowersUpstream`.
7. `## Development`, `## Adding your own skill`, `## License and attribution`.

The remaining documents are re-pointed, not restructured: `AGENTS.md` (layout
and the upstream section), `CONTRIBUTING.md` (the project rule becomes
first-party-first), `port/README.md` (first-party skills are the override
layer's main purpose), the nine `locale/*.json` descriptions, and the nine
`docs/DETAIL.<language>.md` alternative texts.

## Left to the builder

- The wording of every new paragraph, inside the structure above.
- The translation of the English canonical copy into the eight other locales.
- The byte metrics in `port/README.md`, re-measured rather than assumed.
