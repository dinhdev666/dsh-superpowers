#!/usr/bin/env node
/**
 * Verify the bundled skill tree the way the DSH skill registry consumes it.
 *
 *   node scripts/verify-skills.ts
 *
 * The provider under test is the one `src/index.ts` registers, so this check
 * exercises the source a maintainer edits, not the built copy in `lib/`.
 *
 * Checks:
 *   1. `src/index.ts` registers a provider whose `list()` returns every
 *      `skills/<name>/SKILL.md` and whose `get()` returns a full definition.
 *   2. Candidate shape matches `@deepseek-ai/dsh-skill`: kebab-case `name`
 *      equal to its directory, non-empty `description`, non-empty string
 *      `provider` shared by every candidate, finite `rank`, and a candidate
 *      `path` that is the skill's own `SKILL.md`.
 *   3. No upstream `superpowers:` namespace prefix survived the port.
 *   4. Every relative markdown link and every referenced `scripts/...` or
 *      `references/...` path points at a file that ships in this package.
 *   5. Every `SKILL.md` stays under the size ceiling upstream enforces, so a
 *      harness that truncates a re-attached skill body cannot cut it in half.
 *   6. No skill directory ships skill-development material (`CREATION-LOG.md`,
 *      `test-*.md`), which an agent reading the directory could mistake for
 *      live instructions.
 *
 * Exits non-zero listing every offender.
 *
 * @module scripts/verify-skills
 */
import { readFile, stat } from 'node:fs/promises'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'

import { ILLUSTRATIVE_PATHS, packageRoot, toPosix, walkFiles } from './lib/skill-tree.ts'

const skillsRoot = join(packageRoot, 'skills')

/** The SDK name rule; mirrors `SKILL_NAME` in `@deepseek-ai/dsh-skill`. */
const SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

/** A skill body is always `skills/<name>/SKILL.md`, never nested deeper. */
const SKILL_FILE = /^[^/]+\/SKILL\.md$/

/**
 * Upstream's `tests/skill-size` ceiling, measured in bytes. DSH keeps a skill
 * body in the session log rather than re-attaching it after a compaction, but
 * the same reason applies: content a skill needs only sometimes belongs in
 * `references/`, which the agent reads fresh at the step that needs it.
 */
const SKILL_SIZE_LIMIT = 20000

/** Upstream's `tests/skill-layout` dev material, which must not ship in a skill. */
const DEV_FILES = /^(?:CREATION-LOG\.md|test-.*\.md)$/

const problems: string[] = []
const fail = (message: string): void => {
  problems.push(message)
}

// ---- 1 & 2: drive the real provider -----------------------------------------

let mod: any
try {
  mod = await import('../src/index.ts')
} catch (error) {
  const reason = error instanceof Error ? error.message : String(error)
  console.error(`verify-skills: cannot load src/index.ts\n  ${reason}`)
  process.exit(1)
}

const plugin = mod.default ?? mod
if (typeof plugin.apply !== 'function') {
  console.error('verify-skills: src/index.ts does not export an apply() function')
  process.exit(1)
}

let provider: any
const fakeControl = { signal: new AbortController().signal, invalidate: (): void => {} }
const ctx = {
  skills: {
    registerProvider(create: (control: unknown) => unknown): void {
      provider = create(fakeControl)
    }
  }
}

plugin.apply(ctx)
if (!provider) {
  console.error('verify-skills: apply() did not register a skill provider')
  process.exit(1)
}
if (typeof provider.list !== 'function' || typeof provider.get !== 'function') {
  console.error('verify-skills: the registered provider does not implement list() and get()')
  process.exit(1)
}

const raw = await provider.list({})
const candidates: any[] = Array.isArray(raw)
  ? raw
  : Array.isArray(raw?.candidates)
    ? raw.candidates
    : []
if (candidates.length === 0) fail('provider.list() returned no skills')

/** Absolute-path comparison that respects Windows case-insensitivity. */
const normalize = (value: string): string => (process.platform === 'win32' ? value.toLowerCase() : value)

function relativeToSkills(absolute: string): string | null {
  const root = resolve(skillsRoot)
  const target = resolve(absolute)
  if (normalize(target) !== normalize(root) && !normalize(target).startsWith(normalize(root) + sep)) return null
  return toPosix(relative(root, target))
}

const seen = new Set<string>()
const providerLabels = new Set<string>()
for (const candidate of candidates) {
  const name = typeof candidate?.name === 'string' ? candidate.name : '(unnamed)'

  if (typeof candidate?.name !== 'string' || !SKILL_NAME.test(candidate.name)) {
    fail(`list() returned an invalid skill name: ${JSON.stringify(candidate?.name)}`)
  } else if (seen.has(candidate.name)) {
    fail(`duplicate skill name: ${candidate.name}`)
  }

  if (typeof candidate?.description !== 'string' || candidate.description.length === 0) {
    fail(`${name}: empty description`)
  }

  if (typeof candidate?.provider !== 'string' || candidate.provider.length === 0) {
    fail(`${name}: candidate.provider is not a non-empty string`)
  } else {
    providerLabels.add(candidate.provider)
  }

  if (typeof candidate?.rank !== 'number' || !Number.isFinite(candidate.rank)) {
    fail(`${name}: candidate.rank is not a finite number`)
  }

  if (typeof candidate?.path !== 'string') {
    fail(`${name}: candidate.path is not a string`)
  } else {
    const rel = relativeToSkills(candidate.path)
    if (rel === null || !SKILL_FILE.test(rel)) {
      fail(`${name}: candidate.path is not skills/<name>/SKILL.md: ${candidate.path}`)
    } else {
      const dirName = rel.slice(0, -'/SKILL.md'.length)
      if (candidate.name !== dirName) fail(`${dirName}: frontmatter name "${candidate.name}" != directory name`)
      seen.add(rel)
    }
  }

  const definition = await provider.get(candidate, {})
  if (!definition) {
    fail(`${name}: provider.get() returned nothing`)
  } else {
    if (typeof definition.content !== 'string' || definition.content.trim().length === 0) {
      fail(`${name}: empty body`)
    }
    if (definition.resourceBase?.kind !== 'directory') fail(`${name}: no directory resourceBase`)
  }
}

const registeredName = typeof provider.name === 'string' ? provider.name : undefined
if (providerLabels.size > 1) {
  fail(`candidates disagree about their provider label: ${[...providerLabels].join(', ')}`)
} else if (registeredName !== undefined) {
  for (const label of providerLabels) {
    if (label !== registeredName) {
      fail(`candidate provider label "${label}" != registered provider name "${registeredName}"`)
    }
  }
}

// ---- 3 & 4: lint the files on disk -------------------------------------------

const files = await walkFiles(skillsRoot)
const allPaths = files.map((file) => toPosix(relative(skillsRoot, file)))
const exists = async (path: string): Promise<boolean> => Boolean(await stat(path).catch(() => null))

// ---- 5 & 6: size ceiling and shipped dev material ----------------------------

for (const file of files) {
  const rel = toPosix(relative(skillsRoot, file))
  const name = basename(file)
  if (DEV_FILES.test(name)) {
    fail(`${rel}: skill-development material ships in the installed tree (upstream keeps it under tests/)`)
  }
  if (!SKILL_FILE.test(rel)) continue
  const size = (await stat(file)).size
  if (size >= SKILL_SIZE_LIMIT) {
    fail(
      `${rel} is ${size} bytes, at or over the ${SKILL_SIZE_LIMIT}-byte limit; ` +
        'move content the skill only needs sometimes into its references/ directory'
    )
  }
}

/** Map every line inside a fence to an empty line so examples are not linted. */
function blankFences(text: string): string {
  let fenced = false
  return text
    .split('\n')
    .map((line) => {
      if (/^\s*(```|~~~)/.test(line)) {
        fenced = !fenced
        return ''
      }
      return fenced ? '' : line
    })
    .join('\n')
}

/**
 * Resolve a path a skill body mentions. Prose addresses files relative to the
 * file that mentions them, relative to the skill root, or by an unambiguous
 * name elsewhere in the tree (a skill explaining another skill's helper).
 */
async function resolveRef(file: string, target: string): Promise<string | null> {
  const skillRoot = resolve(dirname(file), '..')
  for (const candidate of [resolve(dirname(file), target), resolve(skillRoot, target)]) {
    if (await exists(candidate)) return candidate
  }
  if (/^(scripts|references)\//.test(target)) {
    const found = allPaths.filter((path) => basename(path) === basename(target))
    const first = found[0]
    if (first !== undefined) return first
  }
  return null
}

for (const file of files) {
  const rel = toPosix(relative(skillsRoot, file))
  if (!/\.(md|markdown)$/i.test(rel)) continue
  const text = blankFences(await readFile(file, 'utf8'))

  // The mapping tables in references/ quote the upstream namespace on purpose.
  const checkNamespace = !rel.startsWith('using-superpowers/references/')
  for (const [index, line] of text.split('\n').entries()) {
    if (checkNamespace && line.includes('superpowers:')) {
      fail(`${rel}:${index + 1}: upstream namespace prefix survived: ${line.trim().slice(0, 80)}`)
    }

    for (const match of line.matchAll(/\[[^\]]*\]\(([^)\s]+)\)/g)) {
      const target = match[1]
      if (target === undefined) continue
      if (/^[a-z]+:|^#|^mailto:/.test(target)) continue
      if (!(await resolveRef(file, target))) fail(`${rel}:${index + 1}: link target does not ship: ${target}`)
    }

    for (const match of line.matchAll(/`((?:\.\.\/)*(?:scripts|references)\/[A-Za-z0-9._-]+)/g)) {
      const target = match[1]
      if (target === undefined) continue
      if (ILLUSTRATIVE_PATHS.has(target)) continue
      if (!(await resolveRef(file, target))) fail(`${rel}:${index + 1}: referenced path does not ship: ${target}`)
    }
  }
}

for (const file of files) {
  const rel = toPosix(relative(skillsRoot, file))
  if (!SKILL_FILE.test(rel)) continue
  if (!seen.has(rel)) fail(`provider.list() did not return ${rel}`)
}
for (const rel of seen) {
  if (!SKILL_FILE.test(rel)) fail(`provider.list() returned a path outside skills/<name>/SKILL.md: ${rel}`)
}

// ---- report ------------------------------------------------------------------
if (problems.length > 0) {
  console.error(`verify-skills: ${problems.length} problem(s)\n`)
  for (const problem of problems) console.error(`  - ${problem}`)
  process.exit(1)
}

console.log(`verify-skills: OK - ${candidates.length} skills registered, ${files.length} files checked`)
for (const name of [...seen].sort()) console.log(`  ${name.slice(0, -'/SKILL.md'.length)}`)
