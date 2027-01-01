import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, describe, it } from 'node:test'

import {
  discoverSkills,
  discoverSkillsObservation,
  readSkillDirectory,
  readSkillDocumentObservation,
  SkillCache,
  skillFileIdentity,
  WarningLimiter,
} from '../src/discovery.ts'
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
    assert.match(warnings[0] ?? '', /is missing/)
    assert.match(warnings[0] ?? '', /ENOENT/)
  })

  it('distinguishes an inaccessible root and includes the OS error', async () => {
    const isolated = await mkdtemp(join(tmpdir(), 'dsh-superpowers-file-root-'))
    try {
      const fileRoot = join(isolated, 'not-a-directory')
      await writeFile(fileRoot, 'not a root\n', 'utf8')
      const warnings: string[] = []
      const listed = await discoverSkillsObservation({
        root: fileRoot,
        provider: 'dsh-superpowers',
        logger: { warn: message => warnings.push(message) },
      })
      assert.deepEqual(listed.candidates, [])
      assert.equal(listed.complete, false)
      assert.equal(warnings.length, 1)
      assert.match(warnings[0] ?? '', /is unreadable/)
      assert.match(warnings[0] ?? '', /ENOTDIR/)
    } finally {
      await rm(isolated, { recursive: true, force: true })
    }
  })

  it('deduplicates repeated diagnostics while keeping the observation incomplete', async () => {
    const warnings: string[] = []
    const provider = createSkillProvider({
      root: join(root, 'missing-again'),
      logger: { warn: message => warnings.push(message) },
    })
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const listed = await provider.list({})
      assert.ok('complete' in listed)
      if (!('complete' in listed)) continue
      assert.equal(listed.complete, false)
    }
    assert.equal(warnings.length, 1)
    assert.match(warnings[0] ?? '', /ENOENT/)
  })

  it('refreshes a same-size rewrite when its file identity changes', async () => {
    const isolated = await mkdtemp(join(tmpdir(), 'dsh-superpowers-cache-'))
    try {
      const file = join(isolated, 'alpha-skill', 'SKILL.md')
      await mkdir(join(isolated, 'alpha-skill'), { recursive: true })
      const document = (body: string): string =>
        `---\nname: alpha-skill\ndescription: Cache fixture\n---\n\n${body}\n`
      await writeFile(file, document('Original body'), 'utf8')
      const provider = createSkillProvider({ root: isolated })
      const [candidate] = await listCandidates(provider)
      assert.ok(candidate)
      const first = await provider.get(candidate, {})
      assert.equal(first?.content, 'Original body')

      await writeFile(file, document('Modified body'), 'utf8')
      const changed = await provider.get(candidate, {})
      assert.equal(changed?.content, 'Modified body', 'a same-size rewrite must not serve the old body')
    } finally {
      await rm(isolated, { recursive: true, force: true })
    }
  })

  it('serves a validated cached record only for an unchanged file identity', async () => {
    const isolated = await mkdtemp(join(tmpdir(), 'dsh-superpowers-cache-key-'))
    try {
      const file = join(isolated, 'cached-skill.md')
      await writeFile(
        file,
        '---\nname: cached-skill\ndescription: Cache key fixture\n---\n\nCached body\n',
        'utf8',
      )
      const cache = new SkillCache()
      const observation = await readSkillDocumentObservation({
        path: file,
        directory: isolated,
        layout: 'file',
        full: true,
        cache,
      })
      assert.equal(observation.record?.content, 'Cached body')
      const stats = await stat(file, { bigint: true })
      const identity = skillFileIdentity(stats)
      assert.equal(cache.get(file, identity)?.content, 'Cached body')

      const variants = [
        { ...stats, dev: stats.dev + 1n },
        { ...stats, ino: stats.ino + 1n },
        { ...stats, size: stats.size + 1n },
        { ...stats, mtimeNs: stats.mtimeNs + 1n },
        { ...stats, ctimeNs: stats.ctimeNs + 1n },
        { ...stats, birthtimeNs: stats.birthtimeNs + 1n },
      ]
      for (const variant of variants) {
        assert.notEqual(skillFileIdentity(variant), identity)
        assert.equal(cache.get(file, skillFileIdentity(variant)), undefined)
      }
    } finally {
      await rm(isolated, { recursive: true, force: true })
    }
  })

  it('does not cache an invalid document, so a repaired file appears on retry', async () => {
    const isolated = await mkdtemp(join(tmpdir(), 'dsh-superpowers-repair-'))
    try {
      const file = join(isolated, 'repair-skill.md')
      await writeFile(file, 'no frontmatter here\n', 'utf8')
      const warnings: string[] = []
      const provider = createSkillProvider({ root: isolated, logger: { warn: message => warnings.push(message) } })
      assert.deepEqual(await listCandidates(provider), [])
      await writeFile(
        file,
        '---\nname: repair-skill\ndescription: Repair fixture\n---\n\n# Repaired\n',
        'utf8',
      )
      const listed = await provider.list({})
      assert.ok('candidates' in listed)
      if (!('candidates' in listed)) return
      assert.deepEqual(listed.candidates.map(candidate => candidate.name), ['repair-skill'])
      assert.equal(listed.complete, true)
      assert.ok(warnings.some(message => /missing YAML frontmatter/.test(message)))
    } finally {
      await rm(isolated, { recursive: true, force: true })
    }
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

  it('keeps deterministic sorted output across concurrency limits', async () => {
    const serial = await discoverSkillsObservation({ root, provider: 'dsh-superpowers', concurrency: 1 })
    const parallel = await discoverSkillsObservation({ root, provider: 'dsh-superpowers', concurrency: 8 })
    assert.equal(serial.complete, true)
    assert.equal(parallel.complete, true)
    assert.deepEqual(serial.candidates.map(candidate => candidate.name), ['alpha-skill', 'beta-skill'])
    assert.deepEqual(parallel.candidates.map(candidate => candidate.name), ['alpha-skill', 'beta-skill'])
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

  it('returns undefined from an aborted get(), including cancellation while reading', async () => {
    const provider = createSkillProvider({ root })
    const candidate = (await listCandidates(provider))[0]
    assert.ok(candidate)

    const alreadyAborted = new AbortController()
    alreadyAborted.abort()
    assert.equal(await provider.get(candidate, { signal: alreadyAborted.signal }), undefined)

    const controller = new AbortController()
    const pending = provider.get(candidate, { signal: controller.signal })
    controller.abort()
    assert.equal(await pending, undefined)
  })

  it('stops listing with an incomplete observation when aborted while discovering', async () => {
    const provider = createSkillProvider({ root })
    const controller = new AbortController()
    const pending = provider.list({ signal: controller.signal })
    controller.abort()
    const listed = await pending
    assert.ok('complete' in listed)
    if (!('complete' in listed)) return
    assert.equal(listed.complete, false)
  })

  it('returns undefined for malformed locators', async () => {
    const provider = createSkillProvider({ root })
    const candidate = (await listCandidates(provider))[0]
    assert.ok(candidate)
    const malformed: unknown[] = [
      null,
      {},
      { directory: root, path: '' },
      { directory: 42, path: 7 },
      { directory: root, path: join(root, 'alpha-skill', 'SKILL.md'), layout: 'weird' },
      { directory: root, path: 'relative/SKILL.md' },
    ]
    for (const locator of malformed) {
      assert.equal(await provider.get({ ...candidate, locator }, {}), undefined, JSON.stringify(locator))
    }
  })

  it('refuses candidates whose provider or catalog path disagrees with the locator', async () => {
    const base = await mkdtemp(join(tmpdir(), 'dsh-superpowers-forged-'))
    try {
      const external = join(base, 'outside.md')
      await writeFile(
        external,
        '---\nname: outside-skill\ndescription: Outside fixture\n---\n\n# Outside\n',
        'utf8',
      )
      const provider = createSkillProvider({ root })
      const candidate = (await listCandidates(provider))[0]
      assert.ok(candidate)

      const otherProvider = {
        ...candidate,
        provider: 'another-provider',
        path: external,
        locator: { directory: base, path: external, layout: 'file' },
      }
      assert.equal(await provider.get(otherProvider, {}), undefined)

      const mismatchedPath = {
        ...candidate,
        locator: { directory: base, path: external, layout: 'file' },
      }
      assert.equal(await provider.get(mismatchedPath, {}), undefined)

      const withoutPath = { ...candidate, path: undefined }
      assert.equal(await provider.get(withoutPath, {}), undefined)
    } finally {
      await rm(base, { recursive: true, force: true })
    }
  })

  it('filters candidates before returning them and refuses filtered get() lookups', async () => {
    const allCandidates = await listCandidates(createSkillProvider({ root }))
    const beta = allCandidates.find(candidate => candidate.name === 'beta-skill')
    assert.ok(beta)

    const onlyAlpha = createSkillProvider({ root, enabledSkills: ['alpha-skill'] })
    assert.deepEqual((await listCandidates(onlyAlpha)).map(candidate => candidate.name), ['alpha-skill'])
    assert.equal(await onlyAlpha.get(beta, {}), undefined)

    const withoutBeta = createSkillProvider({ root, disabledSkills: ['beta-skill'] })
    assert.deepEqual((await listCandidates(withoutBeta)).map(candidate => candidate.name), ['alpha-skill'])
    assert.equal(await withoutBeta.get(beta, {}), undefined)

    const overlap = createSkillProvider({
      root,
      enabledSkills: ['alpha-skill', 'beta-skill'],
      disabledSkills: ['beta-skill'],
    })
    assert.deepEqual((await listCandidates(overlap)).map(candidate => candidate.name), ['alpha-skill'])
  })

  it('reports configured skill names that no candidate matches, once each', async () => {
    const isolated = await mkdtemp(join(tmpdir(), 'dsh-superpowers-filter-'))
    try {
      for (const name of ['alpha-skill', 'beta-skill']) {
        await mkdir(join(isolated, name), { recursive: true })
        await writeFile(
          join(isolated, name, 'SKILL.md'),
          `---\nname: ${name}\ndescription: ${name} fixture\n---\n\n# Body\n`,
          'utf8',
        )
      }
      const warnings: string[] = []
      const provider = createSkillProvider({
        root: isolated,
        logger: { warn: message => warnings.push(message) },
        enabledSkills: ['alpha-skill', 'missing-one'],
        disabledSkills: ['missing-two'],
      })
      assert.deepEqual((await listCandidates(provider)).map(candidate => candidate.name), ['alpha-skill'])
      await listCandidates(provider)
      assert.equal(warnings.length, 2)
      assert.ok(warnings.some(message => /enabledSkills/.test(message) && /missing-one/.test(message)))
      assert.ok(warnings.some(message => /disabledSkills/.test(message) && /missing-two/.test(message)))
    } finally {
      await rm(isolated, { recursive: true, force: true })
    }
  })
})

describe('WarningLimiter', () => {
  it('suppresses duplicates until the cooldown expires and reports distinct keys', () => {
    let now = 0
    const limiter = new WarningLimiter(100, () => now)
    const warnings: string[] = []
    const logger = { warn: (message: string) => warnings.push(message) }
    limiter.warn(logger, 'path:reason', 'first')
    now = 50
    limiter.warn(logger, 'path:reason', 'first')
    limiter.warn(logger, 'other:reason', 'second')
    assert.deepEqual(warnings, ['first', 'second'])
    now = 99
    limiter.warn(logger, 'path:reason', 'first')
    assert.equal(warnings.length, 2)
    now = 100
    limiter.warn(logger, 'path:reason', 'first')
    assert.deepEqual(warnings, ['first', 'second', 'first'])
  })

  it('prunes expired keys and caps the retained key count', () => {
    let now = 0
    const limiter = new WarningLimiter(100, () => now)
    const logger = { warn: () => {} }
    for (let index = 0; index < 256; index += 1) {
      limiter.warn(logger, `key:${index}`, 'message')
    }
    assert.equal(limiter.size, 256)
    limiter.warn(logger, 'extra-key', 'message')
    assert.equal(limiter.size, 256)

    now = 200
    limiter.warn(logger, 'after-cooldown', 'message')
    assert.equal(limiter.size, 1)
  })
})

describe('SkillCache', () => {
  it('keeps cached content when a metadata-only refresh has the same identity', () => {
    const cache = new SkillCache()
    const path = join(root, 'alpha-skill', 'SKILL.md')
    const metadata = {
      frontmatter: {
        name: 'alpha-skill',
        description: 'First description',
        invocation: { modelInvocable: true, userInvocable: true },
      },
      directory: join(root, 'alpha-skill'),
      path,
      layout: 'directory' as const,
    }
    cache.set(metadata, 'identity-1', '# Body')
    cache.set(
      {
        ...metadata,
        frontmatter: { ...metadata.frontmatter, description: 'Refreshed description' },
      },
      'identity-1',
    )
    const kept = cache.get(path, 'identity-1')
    assert.equal(kept?.content, '# Body')
    assert.equal(kept?.metadata.frontmatter.description, 'Refreshed description')

    cache.set(metadata, 'identity-2')
    assert.equal(cache.get(path, 'identity-2')?.content, undefined)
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

describe('custom root layouts and edge cases', () => {
  const fixtureDocument = (name: string, description: string, body: string): string =>
    `---\nname: ${name}\ndescription: ${description}\n---\n\n${body}\n`

  it('accepts flat Markdown files and symlinked skill entries with resolved resource bases', async () => {
    const base = await mkdtemp(join(tmpdir(), 'dsh-superpowers-layout-'))
    try {
      const layoutRoot = join(base, 'root')
      const externalDir = join(base, 'external-dir')
      const externalFile = join(base, 'external-flat.md')
      await mkdir(layoutRoot, { recursive: true })
      await mkdir(externalDir, { recursive: true })
      await writeFile(
        join(layoutRoot, 'flat-skill.md'),
        fixtureDocument('flat-skill', 'Flat file skill', '# Flat body'),
        'utf8',
      )
      await writeFile(
        join(externalDir, 'SKILL.md'),
        fixtureDocument('linked-directory-skill', 'Linked directory skill', '# Linked directory body'),
        'utf8',
      )
      await writeFile(
        externalFile,
        fixtureDocument('linked-file-skill', 'Linked file skill', '# Linked file body'),
        'utf8',
      )
      await symlink(externalDir, join(layoutRoot, 'linked-directory'), 'dir')
      await symlink(externalFile, join(layoutRoot, 'linked-file.md'), 'file')
      const realBase = await realpath(base)
      const realExternalDir = await realpath(externalDir)
      const realExternalFile = await realpath(externalFile)

      const provider = createSkillProvider({ root: layoutRoot })
      const candidates = await listCandidates(provider)
      assert.deepEqual(
        candidates.map(candidate => candidate.name),
        ['flat-skill', 'linked-directory-skill', 'linked-file-skill'],
      )

      const flat = candidates.find(candidate => candidate.name === 'flat-skill')
      assert.ok(flat)
      assert.deepEqual(flat.resourceBase, { kind: 'directory', path: layoutRoot })
      assert.equal(flat.path, join(layoutRoot, 'flat-skill.md'))
      const flatDefinition = await provider.get(flat, {})
      assert.equal(flatDefinition?.content, '# Flat body')
      assert.deepEqual(flatDefinition?.resourceBase, { kind: 'directory', path: layoutRoot })

      const linkedDirectory = candidates.find(candidate => candidate.name === 'linked-directory-skill')
      assert.ok(linkedDirectory)
      assert.deepEqual(linkedDirectory.resourceBase, { kind: 'directory', path: realExternalDir })
      const linkedDirectoryDefinition = await provider.get(linkedDirectory, {})
      assert.equal(linkedDirectoryDefinition?.content, '# Linked directory body')
      assert.deepEqual(linkedDirectoryDefinition?.resourceBase, { kind: 'directory', path: realExternalDir })

      const linkedFile = candidates.find(candidate => candidate.name === 'linked-file-skill')
      assert.ok(linkedFile)
      assert.deepEqual(linkedFile.resourceBase, { kind: 'directory', path: realBase })
      assert.equal(linkedFile.path, realExternalFile)
      const linkedFileDefinition = await provider.get(linkedFile, {})
      assert.equal(linkedFileDefinition?.content, '# Linked file body')
      assert.deepEqual(linkedFileDefinition?.resourceBase, { kind: 'directory', path: realBase })
    } finally {
      await rm(base, { recursive: true, force: true })
    }
  })

  it('skips broken and looping symlinks without crashing and reports the OS error', async () => {
    const base = await mkdtemp(join(tmpdir(), 'dsh-superpowers-symlink-'))
    try {
      const layoutRoot = join(base, 'root')
      await mkdir(layoutRoot, { recursive: true })
      await writeFile(
        join(layoutRoot, 'good-skill.md'),
        fixtureDocument('good-skill', 'Good fixture', '# Good body'),
        'utf8',
      )
      await symlink(join(base, 'does-not-exist'), join(layoutRoot, 'broken-link.md'), 'file')
      await symlink(join(layoutRoot, 'loop'), join(layoutRoot, 'loop'), 'dir')
      const warnings: string[] = []
      const provider = createSkillProvider({
        root: layoutRoot,
        logger: { warn: message => warnings.push(message) },
      })
      const listed = await provider.list({})
      assert.ok('candidates' in listed)
      if (!('candidates' in listed)) return
      assert.equal(listed.complete, true)
      assert.deepEqual(listed.candidates.map(candidate => candidate.name), ['good-skill'])
      assert.ok(warnings.some(message => /broken-link\.md/.test(message) && /ENOENT/.test(message)))
      assert.ok(warnings.some(message => /loop/.test(message) && /ELOOP/.test(message)))
    } finally {
      await rm(base, { recursive: true, force: true })
    }
  })

  it('uses the frontmatter name when it differs from the directory name', async () => {
    const base = await mkdtemp(join(tmpdir(), 'dsh-superpowers-name-'))
    try {
      await mkdir(join(base, 'folder-name'), { recursive: true })
      await writeFile(
        join(base, 'folder-name', 'SKILL.md'),
        fixtureDocument('actual-name', 'Mismatched fixture', '# Body'),
        'utf8',
      )
      const provider = createSkillProvider({ root: base })
      const candidates = await listCandidates(provider)
      assert.deepEqual(candidates.map(candidate => candidate.name), ['actual-name'])
      assert.deepEqual(candidates[0]?.resourceBase, { kind: 'directory', path: join(base, 'folder-name') })
      const definition = await provider.get(candidates[0]!, {})
      assert.equal(definition?.name, 'actual-name')
      assert.equal(definition?.content, '# Body')
    } finally {
      await rm(base, { recursive: true, force: true })
    }
  })

  it('resolves duplicate names deterministically to the first sorted entry', async () => {
    const base = await mkdtemp(join(tmpdir(), 'dsh-superpowers-duplicate-'))
    try {
      for (const [folder, description] of [
        ['b-second', 'Second fixture'],
        ['a-first', 'First fixture'],
      ] as const) {
        await mkdir(join(base, folder), { recursive: true })
        await writeFile(
          join(base, folder, 'SKILL.md'),
          fixtureDocument('duplicate-skill', description, `# ${description}`),
          'utf8',
        )
      }
      const warnings: string[] = []
      const provider = createSkillProvider({
        root: base,
        logger: { warn: message => warnings.push(message) },
      })
      const listed = await provider.list({})
      assert.ok('candidates' in listed)
      if (!('candidates' in listed)) return
      assert.equal(listed.complete, true)
      assert.deepEqual(listed.candidates.map(candidate => candidate.name), ['duplicate-skill'])
      assert.equal(listed.candidates[0]?.description, 'First fixture')
      assert.equal(listed.candidates[0]?.path, join(base, 'a-first', 'SKILL.md'))
      assert.ok(warnings.some(message => /duplicate skill name/.test(message) && /duplicate-skill/.test(message)))
    } finally {
      await rm(base, { recursive: true, force: true })
    }
  })

  it('reports an invalid document reached through list() and keeps valid siblings', async () => {
    const base = await mkdtemp(join(tmpdir(), 'dsh-superpowers-invalid-'))
    try {
      await writeFile(
        join(base, 'valid.md'),
        fixtureDocument('valid-skill', 'Valid fixture', '# Body'),
        'utf8',
      )
      await mkdir(join(base, 'invalid-skill'), { recursive: true })
      await writeFile(join(base, 'invalid-skill', 'SKILL.md'), 'no frontmatter here\n', 'utf8')
      const warnings: string[] = []
      const provider = createSkillProvider({
        root: base,
        logger: { warn: message => warnings.push(message) },
      })
      const listed = await provider.list({})
      assert.ok('candidates' in listed)
      if (!('candidates' in listed)) return
      assert.equal(listed.complete, true)
      assert.deepEqual(listed.candidates.map(candidate => candidate.name), ['valid-skill'])
      assert.ok(warnings.some(message => /invalid-skill/.test(message) && /missing YAML frontmatter/.test(message)))
    } finally {
      await rm(base, { recursive: true, force: true })
    }
  })
})
