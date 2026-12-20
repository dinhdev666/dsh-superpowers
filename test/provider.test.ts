import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'

import { discoverSkills, readSkillDirectory } from '../src/discovery.ts'
import { createSkillProvider } from '../src/provider.ts'
import { PACKAGED_SKILL_RANK } from '../src/types.ts'

import { listCandidates } from './helpers.ts'

let root: string

async function writeSkill(name: string, description: string, body = '# Body\n'): Promise<void> {
  const directory = join(root, name)
  await mkdir(directory, { recursive: true })
  await writeFile(
    join(directory, 'SKILL.md'),
    `---\nname: ${name}\ndescription: ${description}\n---\n\n${body}`,
    'utf8',
  )
}

before(async () => {
  root = await mkdtemp(join(tmpdir(), 'dsh-superpowers-test-'))
  await writeSkill('alpha-skill', 'First skill')
  await writeSkill('beta-skill', 'Second skill')
})

after(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('discoverSkills', () => {
  it('lists every skill folder sorted by name with packaged rank', async () => {
    const candidates = await discoverSkills({ root, provider: 'dsh-superpowers' })
    assert.deepEqual(candidates.map(candidate => candidate.name), ['alpha-skill', 'beta-skill'])
    for (const candidate of candidates) {
      assert.equal(candidate.rank, PACKAGED_SKILL_RANK)
      assert.equal(candidate.source, 'custom')
      assert.equal(candidate.provider, 'dsh-superpowers')
      assert.deepEqual(candidate.resourceBase, {
        kind: 'directory',
        path: join(root, candidate.name),
      })
    }
  })

  it('skips folders without a readable SKILL.md', async () => {
    await mkdir(join(root, 'not-a-skill'), { recursive: true })
    await writeFile(join(root, 'stray-file.md'), '# Not a skill\n', 'utf8')
    const candidates = await discoverSkills({ root, provider: 'dsh-superpowers' })
    assert.deepEqual(candidates.map(candidate => candidate.name), ['alpha-skill', 'beta-skill'])
  })

  it('returns an empty list for an unreadable root and reports it', async () => {
    const warnings: string[] = []
    const candidates = await discoverSkills({
      root: join(root, 'missing'),
      provider: 'dsh-superpowers',
      logger: { warn: message => warnings.push(message) },
    })
    assert.deepEqual(candidates, [])
    assert.equal(warnings.length, 1)
    assert.match(warnings[0] ?? '', /unreadable/)
  })

  it('marks an unreadable root as incomplete instead of confirmed empty', async () => {
    const provider = createSkillProvider({ root: join(root, 'missing') })
    const listed = await provider.list({})
    assert.ok('candidates' in listed)
    if (!('candidates' in listed)) return
    assert.deepEqual(listed.candidates, [])
    assert.equal(listed.complete, false)
  })

  it('marks an unreadable skill file as incomplete instead of confirmed absent', async () => {
    const isolated = await mkdtemp(join(tmpdir(), 'dsh-superpowers-unreadable-'))
    try {
      await mkdir(join(isolated, 'blocked-skill', 'SKILL.md'), { recursive: true })
      const provider = createSkillProvider({ root: isolated })
      const listed = await provider.list({})
      assert.ok('candidates' in listed)
      if (!('candidates' in listed)) return
      assert.deepEqual(listed.candidates, [])
      assert.equal(listed.complete, false)
    } finally {
      await rm(isolated, { recursive: true, force: true })
    }
  })

  it('stops on an aborted signal', async () => {
    const controller = new AbortController()
    controller.abort()
    const candidates = await discoverSkills({
      root,
      provider: 'dsh-superpowers',
      signal: controller.signal,
    })
    assert.deepEqual(candidates, [])
  })
})

describe('createSkillProvider', () => {
  it('loads the body of a listed candidate', async () => {
    const provider = createSkillProvider({ root })
    assert.equal(provider.name, 'dsh-superpowers')
    const candidates = await listCandidates(provider)
    assert.equal(candidates.length, 2)
    const first = candidates[0]
    assert.ok(first)
    const definition = await provider.get(first, {})
    assert.equal(definition?.name, 'alpha-skill')
    assert.equal(definition?.description, 'First skill')
    assert.equal(definition?.content, '# Body')
    assert.deepEqual(definition?.resourceBase, {
      kind: 'directory',
      path: join(root, 'alpha-skill'),
    })
  })

  it('returns undefined for a candidate that disappeared', async () => {
    const provider = createSkillProvider({ root })
    const candidates = await listCandidates(provider)
    const gone = candidates[0]
    assert.ok(gone)
    const definition = await provider.get(
      { ...gone, locator: { directory: join(root, 'deleted'), path: join(root, 'deleted', 'SKILL.md') } },
      {},
    )
    assert.equal(definition, undefined)
  })

  it('honours a custom provider name and rank', async () => {
    const provider = createSkillProvider({ root, name: 'custom-name', rank: 42 })
    const candidates = await listCandidates(provider)
    assert.equal(provider.name, 'custom-name')
    assert.equal(candidates[0]?.rank, 42)
    assert.equal(candidates[0]?.provider, 'custom-name')
  })
})

describe('readSkillDirectory', () => {
  it('reports an invalid document through the logger', async () => {
    const directory = join(root, 'broken')
    await mkdir(directory, { recursive: true })
    await writeFile(join(directory, 'SKILL.md'), 'no frontmatter here\n', 'utf8')
    const warnings: string[] = []
    const record = await readSkillDirectory(directory, { warn: message => warnings.push(message) })
    assert.equal(record, undefined)
    assert.match(warnings[0] ?? '', /missing YAML frontmatter/)
  })
})
