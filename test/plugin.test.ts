import assert from 'node:assert/strict'
import { readdir } from 'node:fs/promises'
import { describe, it } from 'node:test'

import { apply, Config, packagedSkillsDir, PACKAGED_SKILL_RANK } from '../src/index.ts'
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
  disposed: boolean
}

function fakeRegistry(): FakeRegistry {
  const registry: FakeRegistry = {
    provider: undefined,
    disposed: false,
    registerProvider(create: (control: SkillProviderControl) => SkillProvider) {
      registry.provider = create({ signal: new AbortController().signal, invalidate: () => {} })
      return () => {
        registry.disposed = true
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
  })

  it('rejects a relative skillsDir because its resolution would depend on cwd', () => {
    const result = Config['~standard'].validate({ skillsDir: './skills' })
    assert.ok(result.issues?.some(issue => String(issue.path?.[0]) === 'skillsDir'))
  })

  it('registers one provider named after the plugin row', () => {
    const skills = fakeRegistry()
    const ctx: PluginContext = { skills }
    apply(ctx)
    assert.equal(skills.provider?.name, 'dsh-superpowers')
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

  it('accepts a skillsDir override', async () => {
    const skills = fakeRegistry()
    apply({ skills }, { skillsDir: packagedSkillsDir(import.meta.url) })
    const provider = skills.provider
    assert.ok(provider)
    assert.deepEqual(
      (await listCandidates(provider)).map(candidate => candidate.name).sort(),
      await packagedSkillNames(),
    )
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
    let register: (() => void) | undefined
    apply({
      skills,
      inject: (services, callback) => {
        assert.deepEqual(services, ['systemPrompt'])
        register = () => callback({ skills, systemPrompt })
      },
    })
    assert.equal(systemPrompt.sections.length, 0)
    register?.()
    assert.equal(systemPrompt.sections.length, 1)
    assert.equal(systemPrompt.sections[0]?.name, BOOTSTRAP_SECTION_NAME)
  })

  it('warns instead of failing when the harness has no systemPrompt', () => {
    const skills = fakeRegistry()
    const warnings: string[] = []
    apply({ skills, logger: { warn: (message: string) => warnings.push(message) } })
    assert.equal(warnings.length, 1)
    assert.match(warnings[0] ?? '', /systemPrompt is unavailable/)
  })
})
