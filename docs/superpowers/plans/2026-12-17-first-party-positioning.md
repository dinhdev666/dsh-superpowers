# First-party Positioning Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use subagent-driven-development or executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Reposition every document in this repository so the bundle reads as an
independent DSH project whose capabilities come first, whose skills come from two
documented sources, and whose upstream dependency is an input rather than its
identity.

**Architecture:** Documentation only. `README.md` is restructured around a new
`## Capabilities` section and an upstream section renamed to `## Upstream input`;
the other English documents are re-pointed; the nine locale descriptions and nine
detail-document alternative texts carry the same positioning in their own
language. Two small tests pin the new structure and the locale rules so a later
edit cannot silently undo them. No source, no generated skill tree, and no
package version changes.

**Tech Stack:** Markdown, JSON, Node 24+ with `node --test`, pnpm scripts
(`pnpm run test`, `pnpm run verify`, `pnpm run invariants`).

**Spec:** `docs/superpowers/specs/2026-12-17-first-party-positioning-design.md`

**Branch:** `first-party-docs` (worktree `.agents/worktrees/first-party-docs`).

## Global Constraints

- English only in `README.md`, `AGENTS.md`, `CONTRIBUTING.md`, `port/README.md`,
  and `docs/superpowers/**`; `locale/*.json` and `docs/DETAIL.<language>.md` carry
  the language they declare; the copyright holder's name stays in `LICENSE`,
  `README.md`, and `package.json`.
- Do not change `version`, `dsh.superpowersUpstream`, `src/`, `lib/`, or
  `skills/`.
- Keep every technical fact verbatim: rank 550 (`PACKAGED_SKILL_RANK`),
  `engines.dsh` `^0.3.0-rc.2`, the `Install`/`Development` command lines, and the
  existing `files` entries.
- `locale/*.json`: `meta.title` stays `DSH Superpowers`; `meta.description` stays
  longer than 80 characters, names the entry point `using-superpowers`, and
  carries the capability, the entry point, and the limitations; `meta.detail`
  keeps its current value.
- Each `docs/DETAIL.<language>.md` stays exactly one Markdown image line pointing
  at `preview.svg`, with a trailing newline.
- `pnpm run test`, `pnpm run verify`, and `pnpm run invariants` stay green.
- No new runtime dependencies.

## Review Focus

- **Non-English copy in eight locales.** A locale description or alternative text
  left as English, or a language that does not match its file name, is the most
  likely defect here. Pinned by the locale tests added in Task 4 and by the
  language check in Task 4's steps.
- **README in-page anchors after the section renames.** The table of contents and
  every cross-reference must resolve against the new headings. Pinned by the
  anchor test added in Task 1.
- **Claims that outrun reality.** The documents must describe capability and
  first-party routes without promising features that do not exist. Checked by the
  stale-claim grep in Task 6 and by the diff read in every task.
- **Shipped package contents.** `docs/DETAIL*.md` must still ship, each still one
  image line, and `docs/superpowers/**` must not ship. Pinned by `test/locale.test.ts`
  and by the tarball check in Task 6.
- **Internal wording leaking into the wrong register.** The English documents must
  not regain port framing, and no design-note vocabulary belongs in user-facing
  copy. Checked by the stale-framing grep in Task 6.

---

### Task 1: README as an independent-project document

**Files:**
- Modify: `README.md`
- Create: `test/docs.test.ts`

**Interfaces:**
- Consumes: `packageRoot` from `test/helpers.ts` (absolute repository root).
- Produces: the README heading contract other tasks link to - `## Capabilities`,
  `## How it works`, `## Compatibility`, `## First-party work`,
  `## Upstream input`, `## Development`, `## Adding your own skill`,
  `## License and attribution` - and the anchor test that guards it.

- [ ] **Step 1: Write the failing test**

Create `test/docs.test.ts`:

```ts
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, it } from 'node:test'

import { packageRoot } from './helpers.ts'

async function readme(): Promise<string> {
  return readFile(join(packageRoot, 'README.md'), 'utf8')
}

/** GitHub's heading slug: lower case, punctuation dropped, spaces to hyphens. */
function slug(heading: string): string {
  return heading.trim().toLowerCase().replace(/[^\w\- ]+/g, '').replace(/ /g, '-')
}

function headings(text: string): string[] {
  return [...text.matchAll(/^#{2,4} (.+)$/gm)].map(match => slug(match[1] ?? ''))
}

function inPageAnchors(text: string): string[] {
  return [...text.matchAll(/\]\(#([^)]+)\)/g)].map(match => match[1] ?? '')
}

describe('README', () => {
  it('presents the bundle capabilities before its upstream input', async () => {
    const text = await readme()
    const capabilities = text.indexOf('## Capabilities')
    const firstParty = text.indexOf('## First-party work')
    const upstream = text.indexOf('## Upstream input')
    assert.ok(capabilities > -1, 'README needs a Capabilities section')
    assert.ok(firstParty > -1, 'README needs a First-party work section')
    assert.ok(upstream > -1, 'README needs an Upstream input section')
    assert.ok(capabilities < upstream, 'Capabilities comes before the upstream input')
    assert.ok(firstParty < upstream, 'First-party work comes before the upstream input')
    assert.doesNotMatch(text, /^## Upstream sync$/m)
  })

  it('resolves every in-page link', async () => {
    const text = await readme()
    const known = new Set(headings(text))
    for (const anchor of inPageAnchors(text)) {
      assert.ok(known.has(anchor), `README links to a missing heading #${anchor}`)
    }
  })
})
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `node --test test/docs.test.ts`
Expected: FAIL - `README needs a Capabilities section`.

- [ ] **Step 3: Restructure `README.md`**

Keep the badge block and the title. Replace the intro and lead bullets, replace
the `## Contents` list with the new outline, and rewrite the section order below.
The intro paragraph, verbatim:

```markdown
A **DeepSeek Harness** (DSH) plugin bundle for disciplined software work. It
gives every session in a profile a curated engineering skill catalog and opens
the session with the `using-superpowers` bootstrap. The bundle owns its own DSH
skills and capabilities; the shared skill text it derives from
[obra/superpowers](https://github.com/obra/superpowers) is one input into it.
```

The lead bullets become, in this order: **Skills from two sources.** (the
upstream-derived v7.1.0 set *and* this project's own first-party skills, in the
same host-level catalog), then the existing **Your skills still win.**,
**Auto-triggering.**, **Lazy loading.**, and **Zero runtime dependencies.**
bullets, whose text does not change.

Section order and content:

1. `## Requirements`, `## Install`, `## Verify` - unchanged text.
2. `## Capabilities` - what the bundle gives a session:
   - `### Skills in the catalog` - the existing 15-row upstream table under a
     one-line lead-in, then a `First-party` paragraph: no first-party skill ships
     yet; a skill of this package ships from `port/overrides/<kebab-name>/` and is
     listed there as it lands, linking to `#first-party-work`.
   - `### Session bootstrap` - what a session gets: the `using-superpowers`
     bootstrap is in every top-level session's system prompt, a dispatched
     subagent session gets empty text, and `bootstrap: false` on the row disables
     it. One sentence, pointing at `#how-it-works` for the mechanism.
   - `### Row configuration` - the existing "Optional row config" bullet, expanded
     to one line each for `skillsDir` and `bootstrap` (defaults: packaged
     `skills/`, `true`).
   - `### Display metadata` - the existing `### Display resources` content
     (locale files, detail documents, `preview.svg`, `icon.svg`, the `compat`
     reader check), plus one closing sentence: `docs/superpowers/` holds this
     project's internal design notes and implementation plans, and the `files`
     negation keeps it out of the package.
3. `## How it works` - the existing `Bundle layer`, `Host plugin`, `Session
   bootstrap`, `Lazy loading`, and `Zero runtime dependencies` bullets, minus the
   row-config bullet that moved into Capabilities, and without the display
   resources subsection.
4. `### Rank precedence` - unchanged content, still under `## How it works`.
5. `## Compatibility` - unchanged.
6. `## First-party work` - the existing section, moved above the upstream
   section, with one added sentence saying the sync overwrites only the
   upstream-derived part of the tree.
7. `## Upstream input` - the existing `## Upstream sync` section, retitled, with
   one added opening sentence: upstream supplies the shared skill text, not this
   project's scope.
8. `## Development` - unchanged, plus one sentence: design notes and plans live
   under `docs/superpowers/`, which the `files` negation keeps out of the package.
9. `## Adding your own skill` and `## License and attribution` - unchanged.

- [ ] **Step 4: Run the test to verify it passes**

Run: `node --test test/docs.test.ts`
Expected: PASS, 2 tests.

- [ ] **Step 5: Commit**

```bash
git add README.md test/docs.test.ts
git commit -m "docs: lead the README with the bundle's own capabilities"
```

---

### Task 2: `AGENTS.md` and `CONTRIBUTING.md`

**Files:**
- Modify: `AGENTS.md`
- Modify: `CONTRIBUTING.md`

**Interfaces:**
- Consumes: the README heading contract from Task 1 (`## First-party work`,
  `## Upstream input`).
- Produces: nothing later tasks import; both files are terminal documents.

- [ ] **Step 1: Update the `AGENTS.md` repository layout**

In the layout table, describe `docs/` as the localized detail documents plus
`docs/superpowers/` (internal design notes and plans, excluded from the package by
the `files` negation), and keep every other line as it is.

- [ ] **Step 2: Retitle the generated-content section**

Rename `## Generated content and reference material` to
`## Upstream input and first-party work`. Keep every existing paragraph and
bullet. Lead the section with the two lines the rest of the file already implies:
this package is its own project, first-party work is the expected direction, and
upstream supplies the shared skill text as one input.

- [ ] **Step 3: Correct the locale claim in `Before committing`**

The current text says `pnpm run test` checks that every `meta.description`
carries the capability, the entry point, and the limitations. After Task 4 the
test checks the title, the description length, the entry point, the language, and
the detail documents; the capability/limitations wording is a review rule.
Rewrite the parenthetical so it says which part the test covers and which part a
reviewer confirms.

- [ ] **Step 4: Update the `CONTRIBUTING.md` project rule**

In the `Repository rules` table, the `This package is its own project` row
becomes a first-party-first rule: this package is its own project; upstream
supplies shared skill text as one input; a skill of this package ships from
`port/overrides/<kebab-name>/`; provider, prompt, config, tooling, locale, and
documentation changes belong where they belong; a sync regenerates only the
upstream-derived part of the tree. Keep the table's other rows and every later
section of the file unchanged.

- [ ] **Step 5: Verify the file set still passes**

Run: `pnpm run test`
Expected: PASS, 75 tests (73 baseline plus the two added in Task 1).

- [ ] **Step 6: Commit**

```bash
git add AGENTS.md CONTRIBUTING.md
git commit -m "docs: make first-party work the documented default"
```

---

### Task 3: `port/README.md`

**Files:**
- Modify: `port/README.md`

**Interfaces:**
- Consumes: the README `## First-party work` route names from Task 1.
- Produces: nothing later tasks import.

- [ ] **Step 1: Rewrite the opening**

Replace the "It is one part of the package, not the whole of it" paragraph with
one that states the layer's purpose in this project's terms: `port/overrides/` is
where this package's own skills and its DSH-only adaptations enter the generated
tree, and upstream supplies the shared skill text that the layer replays over.

- [ ] **Step 2: Reorder the `Overrides` bullets**

Put the first-party skill bullet first, with the existing wording that a
directory upstream does not ship is a first-party skill of this package, copied
in whole and expected by `--check`. Put `using-superpowers/references/dsh-tools.md`
second and drop the word "only" from "The only DSH-only override is", so the
adaptation reads as one override among the layer's contents rather than its
definition. Keep the three sub-bullets describing what that file does.

- [ ] **Step 3: Reframe `Current copy`**

Rename the section `Snapshot` and keep the table, with the two additions the
spec calls for: a line saying the first-party count grows as this project's own
skills land, and a line saying the metrics are re-measured rather than assumed.
Re-measure before writing:

```powershell
(Get-ChildItem skills -Recurse -Filter SKILL.md).Count          # skill directories
(Get-ChildItem skills -Recurse -File).Count                     # files
(Get-ChildItem skills -Recurse -File | Measure-Object -Property Length -Sum).Sum
```

Keep `17 of 17` for adaptations unless `pnpm run invariants` reports another
number, and keep the largest-file sentence unless the measurement above says
otherwise.

- [ ] **Step 4: Verify**

Run: `pnpm run invariants`
Expected: PASS, with the same skill, file, and adaptation counts that Step 3
recorded.

- [ ] **Step 5: Commit**

```bash
git add port/README.md
git commit -m "docs(port): describe the override layer as the first-party route"
```

---

### Task 4: Locale descriptions

**Files:**
- Modify: `locale/de.json`, `locale/en.json`, `locale/es.json`, `locale/fr.json`,
  `locale/ja.json`, `locale/pt.json`, `locale/ru.json`, `locale/vi.json`,
  `locale/zh.json`
- Modify: `test/locale.test.ts`

**Interfaces:**
- Consumes: the `README.md` `## Capabilities` wording from Task 1, which the copy
  mirrors.
- Produces: the canonical English description that Task 5's alternative texts
  parallel.

- [ ] **Step 1: Write the failing tests**

In `test/locale.test.ts`, inside `describe('locale files', ...)`, add:

```ts
  it('names the using-superpowers entry point in every description', async () => {
    for (const language of EXPECTED_LOCALES) {
      const description = (await locale(language)).meta?.description as string
      assert.match(description, /using-superpowers/, `${language}: the description must name the entry point`)
    }
  })

  it('writes every non-English description in its own language', async () => {
    const english = (await locale('en')).meta?.description as string
    for (const language of EXPECTED_LOCALES) {
      if (language === 'en') continue
      assert.notEqual((await locale(language)).meta?.description, english, `${language}: still the English text`)
    }
  })
```

- [ ] **Step 2: Run the tests to verify they fail**

Run: `node --test test/locale.test.ts`
Expected: FAIL - `de: the description must name the entry point`.

- [ ] **Step 3: Write the canonical English description**

Set `locale/en.json` `meta.description` to exactly:

```
DeepSeek Harness bundle for disciplined software work: a host-level skill catalog that ships the obra/superpowers v7.1.0 skills plus this project's own skills, loaded through the skill tool with using-superpowers as the entry point, and every top-level session starts with the using-superpowers bootstrap in its system prompt. This project also adds its own DSH capabilities on top of the shared skill text. Installing needs a profile restart, the packaged skills are read-only, and they rank below your own project and user skills, so a same-name skill you write still wins.
```

`meta.title` stays `DSH Superpowers` and `meta.detail` stays `docs/DETAIL.md`.

- [ ] **Step 4: Translate it into the other eight locales**

Same structure in every file, in that file's language: capability (host-level
skill catalog, upstream-derived plus this project's own skills, entry point
`using-superpowers`, the session bootstrap), then this project's own capabilities
on top, then the limitations (profile restart, read-only packaged skills, ranking
below the reader's own project and user skills). Keep `using-superpowers`,
`obra/superpowers`, `v7.1.0`, `DSH`, `skill tool`'s product token, and
`meta.title` verbatim. Each file keeps its own `meta.detail` value.

- [ ] **Step 5: Run the tests to verify they pass**

Run: `node --test test/locale.test.ts`
Expected: PASS, 7 tests.

- [ ] **Step 6: Check the languages by hand**

Run:

```powershell
Get-ChildItem locale/*.json | ForEach-Object {
  $d = (Get-Content $_ -Raw | ConvertFrom-Json).meta.description
  "{0} {1} {2}" -f $_.BaseName, $d.Length, ($d -match 'using-superpowers')
}
```

Expected: eight rows, each longer than 250 characters and `True`. Read each
description and confirm it is written in its own language.

- [ ] **Step 7: Commit**

```bash
git add locale test/locale.test.ts
git commit -m "docs(locale): describe the catalog's two skill sources"
```

---

### Task 5: Detail-document alternative texts

**Files:**
- Modify: `docs/DETAIL.md`, `docs/DETAIL.de.md`, `docs/DETAIL.es.md`,
  `docs/DETAIL.fr.md`, `docs/DETAIL.ja.md`, `docs/DETAIL.pt.md`,
  `docs/DETAIL.ru.md`, `docs/DETAIL.vi.md`, `docs/DETAIL.zh.md`

**Interfaces:**
- Consumes: the canonical English description from Task 4, whose two ideas -
  catalog with two skill sources, entry point loaded through the skill tool - the
  alternative text restates in one line.
- Produces: nothing later tasks import.

- [ ] **Step 1: Set the English alternative text**

`docs/DETAIL.md` becomes exactly this line plus a trailing newline:

```markdown
![Skills and capabilities of the bundle listed in an agent skill catalog, with one skill loaded through the skill tool](preview.svg)
```

- [ ] **Step 2: Translate it into the other eight documents**

Each `docs/DETAIL.<language>.md` keeps exactly one image line, keeps the target
`preview.svg`, and carries the same alternative text translated into its own
language. `docs/DETAIL.vi.md` stays Vietnamese.

- [ ] **Step 3: Verify**

Run: `node --test test/locale.test.ts`
Expected: PASS, 7 tests - the detail documents are read as part of them.

Run: `git diff --stat docs/DETAIL*.md`
Expected: nine files, one line changed each.

- [ ] **Step 4: Commit**

```bash
git add docs/DETAIL.md docs/DETAIL.de.md docs/DETAIL.es.md docs/DETAIL.fr.md docs/DETAIL.ja.md docs/DETAIL.pt.md docs/DETAIL.ru.md docs/DETAIL.vi.md docs/DETAIL.zh.md
git commit -m "docs: describe the bundle's capabilities in every detail image"
```

---

### Task 6: Keep the package clean and verify the whole change

**Files:**
- Modify: `package.json` (`files` only)

**Interfaces:**
- Consumes: the `docs/superpowers/**` files created by this plan's spec and plan.
- Produces: the shipped `files` list, which excludes internal notes and keeps
  every display asset.

- [ ] **Step 1: Exclude the internal notes from the package**

In `package.json` `files`, add `"!docs/superpowers"` directly after `"docs"`. Do
not change any other field: `version`, `description`, `keywords`, `dsh`, and the
rest stay as they are.

- [ ] **Step 2: Verify the tarball**

Run:

```powershell
pnpm pack
tar -tzf (Get-ChildItem dsh-superpowers-*.tgz | Select-Object -First 1 -ExpandProperty Name) |
  Select-String -Pattern 'docs/'
Remove-Item dsh-superpowers-*.tgz
```

Expected: ten `package/docs/` lines - nine `DETAIL` documents and `preview.svg` -
and no `docs/superpowers` line.

- [ ] **Step 3: Grep for leftover port framing**

Run:

```powershell
git grep -n -E "port of|Upstream sync|mirror of upstream" -- README.md AGENTS.md CONTRIBUTING.md port/README.md
```

Expected: no match. If a match appears, fix the line rather than deleting the
fact it states.

- [ ] **Step 4: Check the English documents for non-English text**

Run:

```powershell
Select-String -Path README.md,AGENTS.md,CONTRIBUTING.md,port/README.md -Pattern '[^\x00-\x7F]'
```

Expected: only the copyright holder's name in `README.md`. Any other match is a
language-policy violation; fix it.

- [ ] **Step 5: Run the full check**

Run: `pnpm run check`
Expected: typecheck, build, and 75 tests pass; `verify` and `invariants` pass;
`compat` passes or reports `SKIPPED` when this machine has no DSH SDK to compare
against. Report a `SKIPPED` result as unchecked rather than verified.

- [ ] **Step 6: Read the diff**

Run: `git diff main --stat` and `git diff main`

Confirm: no change under `src/`, `lib/`, or `skills/`; no version or upstream
version change; every remaining number in `port/README.md` matches Step 3 of Task
3; no promise of a feature that does not exist.

- [ ] **Step 7: Commit**

```bash
git add package.json
git commit -m "build: keep the internal design notes out of the package"
```

---

## Fix pass after review

The whole-branch review of 2026-12-17 raised two Important findings and several
minors. This section records what the single fix pass changed against the tasks
above.

- **Task 4.** The canonical description no longer says the catalog "ships" this
  project's own skills, because none ship yet; it says they join the same catalog
  as they land. The same correction is translated into the other eight locales,
  and the translated terms the earlier copy used are restored: `prompt de
  sistema`, `prompt système`, `системном промпте`, `Бандл`, `システムプロンプト`,
  and `ブートストラップ`.
- **Task 5.** The alternative text describes only what the image shows - skills
  in an agent skill catalog, one loaded through the skill tool - and no longer
  claims the image shows capabilities.
- **Task 1.** `test/docs.test.ts` additionally guards that the contents list names
  every section and that no two headings share a slug. Both assertions were
  verified by mutation: removing a contents line and duplicating a heading each
  fail the guard for the intended reason.
