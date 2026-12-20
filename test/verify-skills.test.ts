import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
import { after, describe, it } from 'node:test'

import { collectCandidateProblems } from '../scripts/lib/verify-skills-core.ts'

import {
  cleanupTemporaryRoots,
  makeTempDir,
  parseJsonReport,
  runTool,
  skillDocument,
  verifyScript,
  writeTree
} from './tooling-helpers.ts'

after(cleanupTemporaryRoots)

async function makeSkillFixture(files: Record<string, string>): Promise<string> {
  const root = await makeTempDir('verify')
  await writeTree(root, files)
  return root
}

describe('verifier link resolution', () => {
  it('accepts fragments, queries, percent-encoding, and optional link titles', async () => {
    const root = await makeSkillFixture({
      'alpha/SKILL.md': skillDocument('alpha', [
        '[guide](references/guide.md#section)',
        '[query](references/guide.md?plain=1#section)',
        '[encoded](references/guide%20name.md "Guide")',
        "[single title](references/guide.md 'Guide')",
        '[paren title](references/guide.md (Guide))',
        '[angle](<references/guide name.md>)',
        '[anchor](#local-heading)',
        '',
        '## Local heading'
      ].join('\n')),
      'alpha/references/guide.md': '# Guide\n',
      'alpha/references/guide name.md': '# Guide name\n'
    })

    const result = runTool(verifyScript, ['--root', root])
    assert.equal(result.status, 0, result.stderr)
    assert.match(result.stdout, /verify-skills: OK/)
  })

  it('fails a fragment on a missing relative file and rejects a malformed escape', async () => {
    const root = await makeSkillFixture({
      'alpha/SKILL.md': skillDocument('alpha', [
        '[missing](references/missing.md#section)',
        '[bad escape](references/%ZZ.md)'
      ].join('\n'))
    })
    const result = runTool(verifyScript, ['--root', root])
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /references\/missing\.md#section/)
    assert.match(result.stderr, /malformed percent-escape: references\/%ZZ\.md/)
  })

  it('reports missing titled and angle-bracket links', async () => {
    const root = await makeSkillFixture({
      'alpha/SKILL.md': skillDocument('alpha', [
        '[titled](references/missing.md "Title")',
        '[angle](<references/missing space.md>)'
      ].join('\n'))
    })
    const result = runTool(verifyScript, ['--root', root])
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /references\/missing\.md/)
    assert.match(result.stderr, /references\/missing space\.md/)
  })

  it('reports a missing linked-image target inside a linked label', async () => {
    const root = await makeSkillFixture({
      'alpha/SKILL.md': skillDocument(
        'alpha',
        '[![badge](references/missing.png)](references/guide.md)'
      ),
      'alpha/references/guide.md': '# Guide\n'
    })
    const result = runTool(verifyScript, ['--root', root])
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /references\/missing\.png/)
  })

  it('accepts a linked image when both the image and outer target exist', async () => {
    const root = await makeSkillFixture({
      'alpha/SKILL.md': skillDocument(
        'alpha',
        '[![badge](references/badge.png)](references/guide.md)'
      ),
      'alpha/references/badge.png': 'image bytes\n',
      'alpha/references/guide.md': '# Guide\n'
    })
    const result = runTool(verifyScript, ['--root', root])
    assert.equal(result.status, 0, result.stderr)
  })

  it('rejects links that escape the skills root and root-absolute links', async () => {
    const root = await makeTempDir('verify-outside')
    const outsideDir = await makeTempDir('outside-link')
    const outsideFile = join(outsideDir, 'outside.md')
    await writeFile(outsideFile, '# Outside\n')
    const target = relative(join(root, 'alpha'), outsideFile).split('\\').join('/')
    await writeTree(root, { 'alpha/SKILL.md': skillDocument('alpha', [
      `[outside](${target})`,
      '[absolute](/outside.md)'
    ].join('\n')) })

    const result = runTool(verifyScript, ['--root', root])
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /escapes the skills root/)
    assert.match(result.stderr, /absolute link target is not supported/)
  })

  it('ignores broken links inside a nested fenced block', async () => {
    const root = await makeSkillFixture({
      'alpha/SKILL.md': skillDocument('alpha', [
        '````markdown',
        '```',
        '[broken](references/missing.md)',
        '```',
        'still inside the outer fence',
        '````',
        '',
        '[guide](references/guide.md)'
      ].join('\n')),
      'alpha/references/guide.md': '# Guide\n'
    })
    const result = runTool(verifyScript, ['--root', root])
    assert.equal(result.status, 0, result.stderr)
  })
})

describe('verifier basename fallback', () => {
  it('does not use a cross-skill basename for an ordinary Markdown link', async () => {
    const root = await makeSkillFixture({
      'alpha/SKILL.md': skillDocument('alpha', '[discovery](references/discovery.md)'),
      'beta/SKILL.md': skillDocument('beta', '# Beta'),
      'beta/references/discovery.md': '# Discovery\n'
    })
    const result = runTool(verifyScript, ['--root', root])
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /link target does not ship: references\/discovery\.md/)
  })

  it('uses a cross-skill basename for backticked prose only when exactly one match exists', async () => {
    const unique = await makeSkillFixture({
      'alpha/SKILL.md': skillDocument('alpha', 'Read `references/discovery.md` first.'),
      'beta/SKILL.md': skillDocument('beta', '# Beta'),
      'beta/references/discovery.md': '# Discovery\n'
    })
    const accepted = runTool(verifyScript, ['--root', unique])
    assert.equal(accepted.status, 0, accepted.stderr)

    const ambiguous = await makeSkillFixture({
      'alpha/SKILL.md': skillDocument('alpha', 'Read `references/discovery.md` first.'),
      'beta/SKILL.md': skillDocument('beta', '# Beta'),
      'beta/references/discovery.md': '# Beta discovery\n',
      'gamma/SKILL.md': skillDocument('gamma', '# Gamma'),
      'gamma/references/discovery.md': '# Gamma discovery\n'
    })
    const rejected = runTool(verifyScript, ['--root', ambiguous])
    assert.notEqual(rejected.status, 0)
    assert.match(rejected.stderr, /ambiguous|does not ship: references\/discovery\.md/)
  })
})

describe('verifier size and namespace checks', () => {
  it('enforces the SKILL.md size boundary', async () => {
    const makeSized = async (size: number): Promise<string> => {
      const root = await makeTempDir('size')
      const prefix = skillDocument('alpha', '')
      const file = join(root, 'alpha', 'SKILL.md')
      await writeTree(root, { 'alpha/SKILL.md': prefix })
      await writeFile(file, prefix + 'a'.repeat(size - Buffer.byteLength(prefix)))
      return root
    }

    const justUnder = await makeSized(19999)
    const under = runTool(verifyScript, ['--root', justUnder])
    assert.equal(under.status, 0, under.stderr)

    const atLimit = await makeSized(20000)
    const failing = runTool(verifyScript, ['--root', atLimit])
    assert.notEqual(failing.status, 0)
    assert.match(failing.stderr, /20000-byte limit/)
  })

  it('rejects a surviving namespace prefix in a generated body', async () => {
    const root = await makeSkillFixture({
      'alpha/SKILL.md': skillDocument('alpha', 'Call superpowers:beta for this.'),
      'alpha/references/plain.md': '# Plain\n'
    })
    const result = runTool(verifyScript, ['--root', root])
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /namespace prefix survived/)
  })

  it('emits a JSON result when requested', async () => {
    const root = await makeSkillFixture({
      'alpha/SKILL.md': skillDocument('alpha', '# Alpha')
    })
    const result = runTool(verifyScript, ['--root', root, '--json'])
    assert.equal(result.status, 0, result.stderr)
    const report = parseJsonReport(result)
    assert.equal(report.ok, true)
    assert.equal(report.skillCount, 1)
  })
})

describe('verifier candidate and resourceBase paths', () => {
  it('accepts a real candidate and rejects phantom paths or a resourceBase outside the skill directory', async () => {
    const root = await makeSkillFixture({
      'alpha/SKILL.md': skillDocument('alpha', '# Alpha'),
      'alpha/references/guide.md': '# Guide\n',
      'beta/SKILL.md': skillDocument('beta', '# Beta')
    })
    const candidate = {
      name: 'alpha',
      description: 'alpha fixture skill.',
      provider: 'fixture',
      rank: 600,
      path: join(root, 'alpha', 'SKILL.md')
    }
    const definition = async () => ({
      content: '# Alpha',
      resourceBase: { kind: 'directory', path: join(root, 'alpha') }
    })
    const accepted = await collectCandidateProblems({
      root,
      candidates: [candidate],
      get: definition,
      registeredProviderName: 'fixture'
    })
    assert.deepEqual(accepted.problems, [])

    const phantom = await collectCandidateProblems({
      root,
      candidates: [{ ...candidate, name: 'ghost', path: join(root, 'ghost', 'SKILL.md') }],
      get: definition,
      registeredProviderName: 'fixture'
    })
    assert.match(phantom.problems.join('\n'), /ghost|does not exist|regular file/)

    const outside = await makeTempDir('resource-outside')
    const outsideProblems = await collectCandidateProblems({
      root,
      candidates: [candidate],
      get: async () => ({
        content: '# Alpha',
        resourceBase: { kind: 'directory', path: join(outside, 'alpha') }
      }),
      registeredProviderName: 'fixture'
    })
    assert.match(outsideProblems.problems.join('\n'), /resourceBase/)

    const wrongSkill = await collectCandidateProblems({
      root,
      candidates: [candidate],
      get: async () => ({
        content: '# Alpha',
        resourceBase: { kind: 'directory', path: join(root, 'beta') }
      }),
      registeredProviderName: 'fixture'
    })
    assert.match(wrongSkill.problems.join('\n'), /resourceBase/)
  })
})

describe('verifier negative fixtures', () => {
  it('reports a shipped dev file', async () => {
    const root = await makeSkillFixture({
      'alpha/SKILL.md': skillDocument('alpha', '# Alpha'),
      'alpha/CREATION-LOG.md': '# Development notes\n'
    })
    const result = runTool(verifyScript, ['--root', root])
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /CREATION-LOG/)
  })

  it('reports an invalid skill name independently of dev files', async () => {
    const root = await makeSkillFixture({
      'Alpha/SKILL.md': skillDocument('alpha', '# Alpha')
    })
    const result = runTool(verifyScript, ['--root', root])
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /frontmatter name "alpha" != directory name/)
  })
})
