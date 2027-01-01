import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'

import {
  apply,
  Config,
  createSkillProvider,
  packagedSkillsDir,
  PACKAGED_SKILL_RANK,
  PROMPT_READINESS_TIMEOUT_MS,
} from '../src/index.ts'
import type { PluginRuntime } from '../src/index.ts'
import { BOOTSTRAP_ORDER, BOOTSTRAP_SECTION_NAME } from '../src/bootstrap.ts'
import type {
  PluginContext,
  PromptSection,
  SkillProvider,
  SkillProviderControl,
  SkillProviderRegistry,
  SystemPromptRegistry,
} from '../src/types.ts'

import { listCandidates } from './helpers.ts'

/**
 * The skill directories upstream ships. This package also ships skills of its
 * own, so the assertion below is "every upstream skill is present and the list
 * matches the tree on disk", never "exactly these names".
 */
const UPSTREAM_SKILL_NAMES = [
  'brainstorming',
  'diagnosing-superpowers',
  'dispatching-parallel-agents',
  'executing-plans',
  'finishing-a-development-branch',
  'receiving-code-review',
  'requesting-code-review',
  'subagent-driven-development',
  'systematic-debugging',
  'test-driven-development',
  'using-git-worktrees',
  'using-superpowers',
  'verification-before-completion',
  'writing-plans',
  'writing-skills',
]

/** The skill directory names the packaged tree actually holds, sorted. */
async function packagedSkillNames(): Promise<string[]> {
  const root = packagedSkillsDir(new URL('../src/index.ts', import.meta.url).href)
  const entries = await readdir(root, { withFileTypes: true })
  return entries.filter(entry => entry.isDirectory()).map(entry => entry.name).sort()
}

interface FakeRegistry extends SkillProviderRegistry {
  provider: SkillProvider | undefined
  control: SkillProviderControl | undefined
  invalidations: number
  disposed: boolean
  dispose: () => void
}

function fakeRegistry(): FakeRegistry {
  const lifecycle = new AbortController()
  const registry: FakeRegistry = {
    provider: undefined,
    control: undefined,
    invalidations: 0,
    disposed: false,
    dispose() {
      lifecycle.abort()
    },
    registerProvider(create: (control: SkillProviderControl) => SkillProvider) {
      const control: SkillProviderControl = {
        signal: lifecycle.signal,
        invalidate: () => {
          registry.invalidations += 1
        },
      }
      registry.control = control
      registry.provider = create(control)
      return () => {
        registry.disposed = true
        lifecycle.abort()
      }
    },
  }
  return registry
}

interface FakeSystemPrompt extends SystemPromptRegistry {
  sections: PromptSection[]
}

function fakeSystemPrompt(): FakeSystemPrompt {
  const sections: PromptSection[] = []
  return {
    sections,
    section(definition: PromptSection) {
      sections.push(definition)
      return () => {}
    },
  }
}

/** Write one skill directory fixture under a temporary root. */
async function writeFixtureSkill(
  root: string,
  name: string,
  body: string,
  description = `${name} fixture`,
): Promise<void> {
  const directory = join(root, name)
  await mkdir(directory, { recursive: true })
  await writeFile(
    join(directory, 'SKILL.md'),
    `---\nname: ${name}\ndescription: ${description}\n---\n\n${body}\n`,
    'utf8',
  )
}

async function waitFor(predicate: () => boolean, label: string, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() >= deadline) throw new Error(`timed out waiting for ${label}`)
    await new Promise(resolve => setTimeout(resolve, 5))
  }
}

interface ManualReadiness {
  readonly runtime: PluginRuntime
  readonly pending: () => number
  fire(): void
}

/** Capture the readiness timer so tests decide exactly when its window closes. */
function manualReadiness(): ManualReadiness {
  const callbacks = new Map<number, () => void>()
  let nextId = 1
  return {
    runtime: {
      readinessTimeoutMs: PROMPT_READINESS_TIMEOUT_MS,
      setTimeout: (callback) => {
        const id = nextId
        nextId += 1
        callbacks.set(id, callback)
        return { id, unref() {} }
      },
      clearTimeout: (handle) => {
        const id = (handle as { id?: number }).id
        if (id !== undefined) callbacks.delete(id)
      },
    },
    pending: () => callbacks.size,
    fire() {
      const scheduled = [...callbacks.values()]
      callbacks.clear()
      for (const callback of scheduled) callback()
    },
  }
}

describe('plugin apply', () => {
  it('exports a DSH-visible Config schema for the row options', () => {
    const schema = Config['~standard']
    assert.equal(schema.version, 1)
    assert.equal(typeof schema.vendor, 'string')

    const valid = schema.validate({ skillsDir: '/opt/skills', bootstrap: false })
    assert.equal(valid.issues, undefined)
    assert.deepEqual(valid.value, { skillsDir: '/opt/skills', bootstrap: false })

    const invalid = schema.validate({ bootstrap: 'false' })
    assert.ok(invalid.issues?.some(issue => String(issue.path?.[0]) === 'bootstrap'))

    const full = schema.validate({
      skillsDir: '/opt/skills',
      bootstrap: true,
      watch: true,
      enabledSkills: ['alpha-skill'],
      disabledSkills: ['beta-skill'],
    })
    assert.equal(full.issues, undefined)
    assert.deepEqual(full.value, {
      skillsDir: '/opt/skills',
      bootstrap: true,
      watch: true,
      enabledSkills: ['alpha-skill'],
      disabledSkills: ['beta-skill'],
    })
  })

  it('rejects unknown config keys with an issue at the offending path', () => {
    const schema = Config['~standard']
    const typo = schema.validate({ bootstrp: false })
    assert.equal(typo.value, undefined)
    assert.ok(typo.issues?.some(issue => issue.path?.[0] === 'bootstrp' && /unknown config key/.test(issue.message)))

    const mixed = schema.validate({ bootstrap: false, skillsDir: '/opt/skills', extra: 1 })
    assert.equal(mixed.value, undefined)
    assert.ok(mixed.issues?.some(issue => issue.path?.[0] === 'extra' && /unknown config key/.test(issue.message)))
  })

  it('rejects array, null, and primitive config values', () => {
    const schema = Config['~standard']
    for (const value of [[], null, 'skills']) {
      const result = schema.validate(value)
      assert.equal(result.value, undefined, `${JSON.stringify(value)} must not be accepted`)
      assert.ok(result.issues?.some(issue => issue.path?.length === 0 && /must be an object/.test(issue.message)))
    }
    assert.deepEqual(schema.validate(undefined).value, {})
  })

  it('rejects a whitespace-only skillsDir', () => {
    const schema = Config['~standard']
    for (const skillsDir of ['', '   ', '\t\n']) {
      const result = schema.validate({ skillsDir })
      assert.equal(result.value, undefined)
      assert.ok(result.issues?.some(issue => issue.path?.[0] === 'skillsDir'))
    }
  })

  it('validates watch and skill filter names as kebab-case arrays', () => {
    const schema = Config['~standard']
    const invalid = [
      [{ watch: 'yes' }, 'watch'],
      [{ disabledSkills: 'alpha-skill' }, 'disabledSkills'],
      [{ enabledSkills: ['Alpha_Skill'] }, 'enabledSkills'],
      [{ disabledSkills: [42] }, 'disabledSkills'],
      [{ enabledSkills: ['alpha-skill', 'alpha-skill'] }, 'enabledSkills'],
      [{ disabledSkills: ['trailing-'] }, 'disabledSkills'],
    ] as const
    for (const [value, key] of invalid) {
      const result = schema.validate(value)
      assert.equal(result.value, undefined, `${JSON.stringify(value)} must be rejected`)
      assert.ok(
        result.issues?.some(issue => issue.path?.[0] === key),
        `${JSON.stringify(value)} must report a path under ${key}`,
      )
    }
    assert.equal(schema.validate({ enabledSkills: [] }).issues, undefined)
    assert.equal(schema.validate({ disabledSkills: [] }).issues, undefined)
  })

  it('rejects a relative skillsDir because its resolution would depend on cwd', () => {
    const result = Config['~standard'].validate({ skillsDir: './skills' })
    assert.ok(result.issues?.some(issue => String(issue.path?.[0]) === 'skillsDir'))
  })

  it('validates providerName as a non-empty string', () => {
    const schema = Config['~standard']
    for (const providerName of ['', '   ', 42, true, null]) {
      const result = schema.validate({ providerName })
      assert.equal(result.value, undefined, `${JSON.stringify(providerName)} must be rejected`)
      assert.ok(result.issues?.some(issue => issue.path?.[0] === 'providerName'))
    }
    const valid = schema.validate({ providerName: ' custom-provider ' })
    assert.equal(valid.issues, undefined)
    assert.deepEqual(valid.value, { providerName: 'custom-provider' })
  })

  it('registers one provider named after the plugin row', () => {
    const skills = fakeRegistry()
    const ctx: PluginContext = { skills }
    apply(ctx)
    assert.equal(skills.provider?.name, 'dsh-superpowers')
  })

  it('registers a provider with the configured providerName', () => {
    const skills = fakeRegistry()
    apply({ skills }, { providerName: 'team-skills' })
    assert.equal(skills.provider?.name, 'team-skills')
  })

  it('throws from direct apply() when the config carries an unknown key', () => {
    const skills = fakeRegistry()
    assert.throws(
      () => apply({ skills }, { bootstrp: false } as unknown as Config),
      /unknown config key "bootstrp"/,
    )
  })

  it('lists every packaged skill directory at the packaged rank', async () => {
    const skills = fakeRegistry()
    apply({ skills })
    const provider = skills.provider
    assert.ok(provider)
    const candidates = await listCandidates(provider)
    for (const candidate of candidates) {
      assert.equal(candidate.rank, PACKAGED_SKILL_RANK)
    }
    const names = candidates.map(candidate => candidate.name).sort()
    for (const upstream of UPSTREAM_SKILL_NAMES) {
      assert.ok(names.includes(upstream), `the upstream skill ${upstream} is missing`)
    }
    assert.deepEqual(names, await packagedSkillNames())
  })

  it('loads every packaged skill body through get()', async () => {
    const skills = fakeRegistry()
    apply({ skills })
    const provider = skills.provider
    assert.ok(provider)
    for (const candidate of await listCandidates(provider)) {
      const definition = await provider.get(candidate, {})
      assert.ok(definition, `${candidate.name} did not load`)
      assert.ok(definition.content.length > 0)
      assert.equal(definition.name, candidate.name)
      assert.equal(definition.resourceBase?.kind, 'directory')
    }
  })

  it('keeps the packaged rank above user roots and below bundled roots', () => {
    // The registry sorts ascending and keeps the first entry, so this rank must
    // lose to the project/user roots (100-500) and to runtime rows (250), and
    // win over DSH's bundled skills (600).
    assert.ok(PACKAGED_SKILL_RANK > 500, 'the user must be able to override a packaged skill')
    assert.ok(PACKAGED_SKILL_RANK < 600, 'a packaged skill must take precedence over a bundled one')
  })

  it('resolves the packaged skills directory from a module URL', () => {
    const resolved = packagedSkillsDir(new URL('../src/index.ts', import.meta.url).href)
    assert.match(resolved.replaceAll('\\', '/'), /\/skills$/)
  })

  it('loads a distinct temp skillsDir through list(), get(), and the bootstrap', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-superpowers-custom-'))
    try {
      await writeFixtureSkill(root, 'custom-skill', '# Custom body', 'A skill that is not packaged')
      await writeFixtureSkill(
        root,
        'using-superpowers',
        'CUSTOM_BOOTSTRAP_BODY',
        'Custom bootstrap fixture',
      )
      const skills = fakeRegistry()
      const systemPrompt = fakeSystemPrompt()
      apply({ skills, systemPrompt }, { skillsDir: root })
      const provider = skills.provider
      assert.ok(provider)
      const candidates = await listCandidates(provider)
      assert.deepEqual(candidates.map(candidate => candidate.name).sort(), ['custom-skill', 'using-superpowers'])
      const custom = candidates.find(candidate => candidate.name === 'custom-skill')
      assert.ok(custom)
      const definition = await provider.get(custom, {})
      assert.equal(definition?.content, '# Custom body')
      assert.deepEqual(definition?.resourceBase, { kind: 'directory', path: join(root, 'custom-skill') })
      const section = systemPrompt.sections[0]
      assert.ok(section)
      const text = (section.text as (context: object) => string)({})
      assert.match(text, /CUSTOM_BOOTSTRAP_BODY/)
      assert.ok(text.includes(`${join(root, 'using-superpowers')}/references/dsh-tools.md`))
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('registers the session bootstrap section by default', () => {
    const skills = fakeRegistry()
    const systemPrompt = fakeSystemPrompt()
    apply({ skills, systemPrompt })
    assert.equal(systemPrompt.sections.length, 1)
    const section = systemPrompt.sections[0]
    assert.equal(section?.name, BOOTSTRAP_SECTION_NAME)
    assert.equal(section?.order, BOOTSTRAP_ORDER)
    assert.equal(section?.interpolate, false, 'the skill body must stay literal text')
    assert.equal(typeof section?.text, 'function')
    assert.match((section?.text as (context: object) => string)({}), /You have superpowers/)
  })

  it('skips the bootstrap section when the row disables it', () => {
    const skills = fakeRegistry()
    const systemPrompt = fakeSystemPrompt()
    const injected: string[][] = []
    apply({ skills, systemPrompt, inject: (services) => { injected.push([...services]) } }, { bootstrap: false })
    assert.equal(systemPrompt.sections.length, 0)
    assert.deepEqual(injected, [])
  })

  it('waits for systemPrompt through Cordis nested injection', () => {
    const skills = fakeRegistry()
    const systemPrompt = fakeSystemPrompt()
    const manual = manualReadiness()
    let register: (() => void) | undefined
    apply({
      skills,
      inject: (services, callback) => {
        assert.deepEqual(services, ['systemPrompt'])
        register = () => callback({ skills, systemPrompt })
      },
    }, {}, manual.runtime)
    assert.equal(manual.pending(), 1)
    assert.equal(systemPrompt.sections.length, 0)
    register?.()
    assert.equal(systemPrompt.sections.length, 1)
    assert.equal(systemPrompt.sections[0]?.name, BOOTSTRAP_SECTION_NAME)
    manual.fire()
    assert.equal(manual.pending(), 0)
  })

  it('warns instead of failing when the harness has no systemPrompt', () => {
    const skills = fakeRegistry()
    const warnings: string[] = []
    apply({ skills, logger: { warn: (message: string) => warnings.push(message) } })
    assert.equal(warnings.length, 1)
    assert.match(warnings[0] ?? '', /systemPrompt is unavailable/)
  })

  it('warns when the readiness window closes without systemPrompt', () => {
    const skills = fakeRegistry()
    const warnings: string[] = []
    const injected: string[][] = []
    const manual = manualReadiness()
    apply({
      skills,
      logger: { warn: (message: string) => warnings.push(message) },
      inject: (services) => {
        injected.push([...services])
      },
    }, {}, manual.runtime)
    assert.deepEqual(injected, [['systemPrompt']])
    assert.equal(manual.pending(), 1)
    assert.equal(warnings.length, 0)
    manual.fire()
    assert.equal(warnings.length, 1)
    assert.match(warnings[0] ?? '', /systemPrompt is unavailable/)
    manual.fire()
    assert.equal(warnings.length, 1, 'a fired readiness check cannot warn twice')
  })

  it('warns from the real timer when systemPrompt never arrives', async () => {
    const skills = fakeRegistry()
    const warnings: string[] = []
    apply({
      skills,
      logger: { warn: (message: string) => warnings.push(message) },
      inject: () => {},
    })
    await waitFor(() => warnings.length > 0, 'the real readiness timer warning')
    assert.equal(warnings.length, 1)
    assert.match(warnings[0] ?? '', /systemPrompt is unavailable/)
  })

  it('does not warn when nested injection registers the prompt section before the deadline', () => {
    const skills = fakeRegistry()
    const systemPrompt = fakeSystemPrompt()
    const warnings: string[] = []
    const manual = manualReadiness()
    let register: (() => void) | undefined
    apply({
      skills,
      logger: { warn: (message: string) => warnings.push(message) },
      inject: (_services, callback) => {
        register = () => callback({ skills, systemPrompt })
      },
    }, {}, manual.runtime)
    assert.equal(manual.pending(), 1)
    register?.()
    assert.equal(systemPrompt.sections.length, 1)
    manual.fire()
    assert.equal(warnings.length, 0)
  })

  it('does not schedule a warning when Cordis already exposes systemPrompt', () => {
    const skills = fakeRegistry()
    const systemPrompt = fakeSystemPrompt()
    const warnings: string[] = []
    const manual = manualReadiness()
    let register: (() => void) | undefined
    apply({
      skills,
      logger: { warn: (message: string) => warnings.push(message) },
      get: (name: string) => (name === 'systemPrompt' ? systemPrompt : undefined),
      inject: (_services, callback) => {
        register = () => callback({ skills, systemPrompt })
      },
    }, {}, manual.runtime)
    assert.equal(manual.pending(), 0, 'an available service must not start a warning timer')
    register?.()
    assert.equal(systemPrompt.sections.length, 1)
    assert.equal(warnings.length, 0)
  })

  it('filters the catalog and bootstrap through disabledSkills and enabledSkills', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-superpowers-filter-'))
    try {
      await writeFixtureSkill(root, 'alpha-skill', '# Alpha')
      await writeFixtureSkill(root, 'beta-skill', '# Beta')
      await writeFixtureSkill(root, 'using-superpowers', 'FILTERED_BOOTSTRAP_BODY')

      const disabledSkills = fakeRegistry()
      const disabledPrompt = fakeSystemPrompt()
      apply(
        { skills: disabledSkills, systemPrompt: disabledPrompt },
        { skillsDir: root, disabledSkills: ['beta-skill'] },
      )
      const disabledProvider = disabledSkills.provider
      assert.ok(disabledProvider)
      assert.deepEqual(
        (await listCandidates(disabledProvider)).map(candidate => candidate.name),
        ['alpha-skill', 'using-superpowers'],
      )
      const allCandidates = await listCandidates(createSkillProvider({ root }))
      const beta = allCandidates.find(candidate => candidate.name === 'beta-skill')
      assert.ok(beta)
      assert.equal(await disabledProvider.get(beta, {}), undefined, 'get() refuses a filtered skill')
      assert.equal(disabledPrompt.sections.length, 1, 'bootstrap stays registered when its skill stays enabled')
      assert.match(
        (disabledPrompt.sections[0]?.text as (context: object) => string)({}),
        /FILTERED_BOOTSTRAP_BODY/,
      )

      const allowlisted = fakeRegistry()
      const allowlistPrompt = fakeSystemPrompt()
      apply(
        { skills: allowlisted, systemPrompt: allowlistPrompt },
        { skillsDir: root, enabledSkills: ['alpha-skill'] },
      )
      const allowlistProvider = allowlisted.provider
      assert.ok(allowlistProvider)
      assert.deepEqual(
        (await listCandidates(allowlistProvider)).map(candidate => candidate.name),
        ['alpha-skill'],
      )
      assert.equal(
        allowlistPrompt.sections.length,
        0,
        'excluding using-superpowers from the allowlist withdraws the bootstrap section',
      )

      const overlap = fakeRegistry()
      apply(
        { skills: overlap, systemPrompt: fakeSystemPrompt() },
        {
          skillsDir: root,
          enabledSkills: ['alpha-skill', 'beta-skill'],
          disabledSkills: ['beta-skill'],
        },
      )
      const overlapProvider = overlap.provider
      assert.ok(overlapProvider)
      assert.deepEqual(
        (await listCandidates(overlapProvider)).map(candidate => candidate.name),
        ['alpha-skill'],
        'a name on both lists is disabled',
      )
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
