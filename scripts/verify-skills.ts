#!/usr/bin/env node
/**
 * Verify the bundled skill tree the way the DSH skill registry consumes it.
 *
 *   node scripts/verify-skills.ts [--root <dir>] [--manifest <file>] [--json]
 *
 * With no arguments the provider under test is the one `src/index.ts`
 * registers for the packaged `skills/` tree. `--root` points the same provider
 * at a temporary fixture, so negative cases can be exercised without touching
 * the shipped tree. `--manifest` overrides the committed generated manifest;
 * a custom root without `--manifest` skips the manifest comparison.
 *
 * Checks:
 *   1. `src/index.ts` registers a provider whose `list()` returns every
 *      `skills/<name>/SKILL.md` and whose `get()` returns a full definition.
 *   2. Candidate shape matches `@deepseek-ai/dsh-skill`: kebab-case `name`
 *      equal to its directory, non-empty `description`, non-empty string
 *      `provider` shared by every candidate, finite `rank`, and a candidate
 *      `path` that is an existing regular file equal to the skill's own
 *      `SKILL.md`. `resourceBase.path` must be that skill's real directory.
 *   3. No upstream `superpowers:` namespace prefix survived the port.
 *   4. Every relative markdown link resolves against its containing file or
 *      skill root. Backticked `scripts/...` and `references/...` prose may also
 *      use a cross-skill basename, but only when exactly one file matches.
 *   5. Every `SKILL.md` stays under the size ceiling upstream enforces.
 *   6. No skill directory ships skill-development material.
 *   7. The committed hash manifest lists exactly the shipped files, unless the
 *      check runs against a custom root without a manifest.
 *
 * Exits non-zero listing every offender.
 *
 * @module scripts/verify-skills
 */
import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'

import { parseManifest, type GeneratedManifest } from './lib/generated-manifest.ts'
import { packageRoot } from './lib/skill-tree.ts'
import {
  collectVerificationProblems,
  SKILL_SIZE_LIMIT as CORE_SKILL_SIZE_LIMIT
} from './lib/verify-skills-core.ts'

/**
 * Keep the ceiling visible to documentation tests and the README. The core
 * module owns the value; this assignment is the published constant.
 */
const SKILL_SIZE_LIMIT = 20000
if (SKILL_SIZE_LIMIT !== CORE_SKILL_SIZE_LIMIT) {
  throw new Error('verify-skills: the published size ceiling disagrees with the core module')
}

const defaultRoot = join(packageRoot, 'skills')
const defaultManifest = join(packageRoot, 'scripts', 'generated-skills.manifest.json')

function usage(problem?: string, code = 2): never {
  if (problem) console.error(`verify-skills: ${problem}\n`)
  console.error('usage: node scripts/verify-skills.ts [--root <dir>] [--manifest <file>] [--json]')
  console.error('')
  console.error('  --root <dir>       validate this skill tree instead of skills/')
  console.error('  --manifest <file>  compare this hash manifest (default: scripts/generated-skills.manifest.json)')
  console.error('  --json             print one machine-readable result object')
  process.exit(code)
}

let rootArg: string | undefined
let manifestArg: string | undefined
let json = false
const argv = process.argv.slice(2)
for (let index = 0; index < argv.length; index += 1) {
  const arg = argv[index]
  if (arg === undefined) break
  if (arg === '--json') {
    json = true
  } else if (arg === '--root') {
    const value = argv[index + 1]
    if (!value || value.startsWith('--')) usage('--root needs a directory')
    rootArg = value
    index += 1
  } else if (arg.startsWith('--root=')) {
    rootArg = arg.slice('--root='.length)
  } else if (arg === '--manifest') {
    const value = argv[index + 1]
    if (!value || value.startsWith('--')) usage('--manifest needs a file')
    manifestArg = value
    index += 1
  } else if (arg.startsWith('--manifest=')) {
    manifestArg = arg.slice('--manifest='.length)
  } else if (arg === '--help' || arg === '-h') {
    usage(undefined, 0)
  } else {
    usage(`unknown option ${arg}`)
  }
}

const root = resolve(rootArg ?? defaultRoot)
const manifestPath = manifestArg === undefined
  ? rootArg === undefined
    ? defaultManifest
    : null
  : resolve(manifestArg)

let manifest: GeneratedManifest | null = null
if (manifestPath !== null) {
  try {
    manifest = parseManifest(await readFile(manifestPath, 'utf8'))
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    console.error(`verify-skills: cannot read manifest ${manifestPath}\n  ${reason}`)
    process.exit(1)
  }
}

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

try {
  plugin.apply(ctx, { skillsDir: root, bootstrap: false })
} catch (error) {
  const reason = error instanceof Error ? error.message : String(error)
  console.error(`verify-skills: apply() failed for ${root}\n  ${reason}`)
  process.exit(1)
}
if (!provider) {
  console.error('verify-skills: apply() did not register a skill provider')
  process.exit(1)
}
if (typeof provider.list !== 'function' || typeof provider.get !== 'function') {
  console.error('verify-skills: the registered provider does not implement list() and get()')
  process.exit(1)
}

let candidates: any[] = []
try {
  const raw = await provider.list({})
  candidates = Array.isArray(raw)
    ? raw
    : Array.isArray(raw?.candidates)
      ? raw.candidates
      : []
} catch (error) {
  const reason = error instanceof Error ? error.message : String(error)
  console.error(`verify-skills: provider.list() threw\n  ${reason}`)
  process.exit(1)
}
if (candidates.length === 0) {
  console.error('verify-skills: provider.list() returned no skills')
  process.exit(1)
}

const result = await collectVerificationProblems({
  root,
  candidates,
  get: async (candidate: any) => await provider.get(candidate, {}),
  registeredProviderName: typeof provider.name === 'string' ? provider.name : undefined,
  manifest
})

if (json) {
  process.stdout.write(`${JSON.stringify({
    ok: result.problems.length === 0,
    problems: result.problems,
    candidates: result.candidates,
    files: result.files,
    skillCount: result.skills.length,
    skills: result.skills,
    manifest: manifestPath
  }, null, 2)}\n`)
} else if (result.problems.length > 0) {
  console.error(`verify-skills: ${result.problems.length} problem(s)\n`)
  for (const problem of result.problems) console.error(`  - ${problem}`)
} else {
  console.log(`verify-skills: OK - ${result.candidates} skills registered, ${result.files} files checked`)
  for (const name of result.skills) console.log(`  ${name.slice(0, -'/SKILL.md'.length)}`)
}

if (result.problems.length > 0) process.exit(1)