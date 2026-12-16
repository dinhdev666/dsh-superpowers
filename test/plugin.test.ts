import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { apply, packagedSkillsDir, PACKAGED_SKILL_RANK } from '../src/index.ts'
import type {
  PluginContext,
  SkillCandidate,
  SkillProvider,
  SkillProviderControl,
  SkillProviderRegistry,
} from '../src/types.ts'

/** The provider always returns the array form; narrow the registry's union. */
async function listCandidates(provider: SkillProvider): Promise<readonly SkillCandidate[]> {
  const listed = await provider.list({})
  if ('candidates' in listed) return listed.candidates
  return listed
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

describe('plugin apply', () => {
  it('registers one provider named after the plugin row', () => {
    const skills = fakeRegistry()
    const ctx: PluginContext = { skills }
    apply(ctx)
    assert.equal(skills.provider?.name, 'dsh-superpowers')
  })

  it('lists the 15 packaged skills at the packaged rank', async () => {
    const skills = fakeRegistry()
    apply({ skills })
    const provider = skills.provider
    assert.ok(provider)
    const candidates = await listCandidates(provider)
    assert.equal(candidates.length, 15)
    for (const candidate of candidates) {
      assert.equal(candidate.rank, PACKAGED_SKILL_RANK)
    }
    const names = candidates.map(candidate => candidate.name).sort()
    assert.deepEqual(names, [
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
    ])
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
    assert.equal((await listCandidates(provider)).length, 15)
  })
})
