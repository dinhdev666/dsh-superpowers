import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import { after, describe, it } from 'node:test'

import { packageRoot } from './helpers.ts'

const cliPath = join(packageRoot, 'scripts', 'validate-skills.ts')

const roots: string[] = []

async function makeRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-validate-skills-'))
  roots.push(root)
  return root
}

after(async () => {
  await Promise.all(roots.map((root) => rm(root, { recursive: true, force: true })))
})

function frontmatter(name: string, description = 'Use when testing.'): string {
  return `name: ${name}\ndescription: ${description}`
}

function document(fields: string, body: string): string {
  return `---\n${fields}\n---\n\n${body}`
}

async function writeSkill(
  root: string,
  directory: string,
  fields: string,
  body = '# Skill\n\nBody.\n',
): Promise<void> {
  const target = join(root, directory)
  await mkdir(target, { recursive: true })
  await writeFile(join(target, 'SKILL.md'), document(fields, body), 'utf8')
}

async function writeFlat(
  root: string,
  fileName: string,
  fields: string,
  body = '# Skill\n\nBody.\n',
): Promise<void> {
  await writeFile(join(root, fileName), document(fields, body), 'utf8')
}

async function writeBootstrap(root: string): Promise<void> {
  await writeSkill(
    root,
    'using-superpowers',
    frontmatter('using-superpowers', 'Bootstrap the session.'),
    '# Using Superpowers\n\nBootstrap body.\n',
  )
}

function runCli(args: readonly string[]): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync(process.execPath, [cliPath, ...args], { encoding: 'utf8' })
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' }
}

describe('validate-skills CLI', () => {
  it('accepts a valid root with directory and flat skills', async () => {
    const root = await makeRoot()
    await writeBootstrap(root)
    await writeSkill(
      root,
      'alpha',
      frontmatter('alpha'),
      '# Alpha\n\nRead the [guide](references/guide.md).\n',
    )
    await mkdir(join(root, 'alpha', 'references'), { recursive: true })
    await writeFile(join(root, 'alpha', 'references', 'guide.md'), '# Guide\n', 'utf8')
    await writeFlat(root, 'beta.md', frontmatter('beta'), '# Beta\n')

    const result = runCli([root])
    assert.equal(result.status, 0, result.stdout + result.stderr)
    assert.match(result.stdout, /validate-skills: OK - 3 skills/)
  })

  it('reports invalid YAML frontmatter', async () => {
    const root = await makeRoot()
    await writeBootstrap(root)
    await writeSkill(root, 'broken', 'name: broken\ndescription: "never closes')

    const result = runCli([root])
    assert.equal(result.status, 1)
    assert.match(result.stderr, /broken[\\/]SKILL\.md/)
    assert.match(result.stderr, /unterminated/)
  })

  it('reports duplicate skill names', async () => {
    const root = await makeRoot()
    await writeBootstrap(root)
    await writeSkill(root, 'same-name', frontmatter('same-name'))
    await writeFlat(root, 'same-name.md', frontmatter('same-name'))

    const result = runCli([root])
    assert.equal(result.status, 1)
    assert.match(result.stderr, /duplicate skill name/)
  })

  it('reports a missing relative link target with its line', async () => {
    const root = await makeRoot()
    await writeBootstrap(root)
    await writeSkill(
      root,
      'alpha',
      frontmatter('alpha'),
      '# Alpha\n\nRead the [missing guide](references/missing.md).\n',
    )

    const result = runCli([root])
    assert.equal(result.status, 1)
    assert.match(result.stderr, /alpha[\\/]SKILL\.md:8:/)
    assert.match(result.stderr, /references\/missing\.md/)
  })

  it('reports missing titled and angle-bracket links', async () => {
    const root = await makeRoot()
    await writeBootstrap(root)
    await writeSkill(
      root,
      'alpha',
      frontmatter('alpha'),
      '# Alpha\n\n[titled](references/missing.md "Title")\n[angle](<references/missing space.md>)\n',
    )

    const result = runCli([root])
    assert.equal(result.status, 1)
    assert.match(result.stderr, /references\/missing\.md/)
    assert.match(result.stderr, /references\/missing space\.md/)
  })

  it('reports a missing linked-image target inside a linked label', async () => {
    const root = await makeRoot()
    await writeBootstrap(root)
    await writeSkill(
      root,
      'alpha',
      frontmatter('alpha'),
      '# Alpha\n\n[![badge](references/missing.png)](references/guide.md)\n',
    )
    await mkdir(join(root, 'alpha', 'references'), { recursive: true })
    await writeFile(join(root, 'alpha', 'references', 'guide.md'), '# Guide\n', 'utf8')

    const result = runCli([root])
    assert.equal(result.status, 1)
    assert.match(result.stderr, /references\/missing\.png/)
  })

  it('accepts a linked image when both the image and outer target exist', async () => {
    const root = await makeRoot()
    await writeBootstrap(root)
    await writeSkill(
      root,
      'alpha',
      frontmatter('alpha'),
      '# Alpha\n\n[![badge](references/badge.png)](references/guide.md)\n',
    )
    await mkdir(join(root, 'alpha', 'references'), { recursive: true })
    await writeFile(join(root, 'alpha', 'references', 'badge.png'), 'image bytes\n', 'utf8')
    await writeFile(join(root, 'alpha', 'references', 'guide.md'), '# Guide\n', 'utf8')

    const result = runCli([root])
    assert.equal(result.status, 0, result.stdout + result.stderr)
  })

  it('reports links that escape the skill root and root-absolute links', async () => {
    const root = await makeRoot()
    await writeBootstrap(root)
    const outside = await makeRoot()
    const outsideFile = join(outside, 'outside.md')
    await writeFile(outsideFile, '# Outside\n', 'utf8')
    const target = relative(join(root, 'alpha'), outsideFile).split('\\').join('/')
    await writeSkill(
      root,
      'alpha',
      frontmatter('alpha'),
      `# Alpha\n\n[outside](${target})\n[absolute](/outside.md)\n`,
    )

    const result = runCli([root])
    assert.equal(result.status, 1)
    assert.match(result.stderr, /escapes the skill root/)
    assert.match(result.stderr, /absolute link target is not supported/)
  })

  it('ignores broken links inside a nested fenced block', async () => {
    const root = await makeRoot()
    await writeBootstrap(root)
    await writeSkill(
      root,
      'alpha',
      frontmatter('alpha'),
      [
        '# Alpha',
        '',
        '````markdown',
        '```',
        '[broken](references/missing.md)',
        '```',
        'still inside the outer fence',
        '````',
        '',
        '[guide](references/guide.md)',
        '',
      ].join('\n'),
    )
    await mkdir(join(root, 'alpha', 'references'), { recursive: true })
    await writeFile(join(root, 'alpha', 'references', 'guide.md'), '# Guide\n', 'utf8')

    const result = runCli([root])
    assert.equal(result.status, 0, result.stdout + result.stderr)
  })

  it('validates links in referenced Markdown files inside a skill directory', async () => {
    const root = await makeRoot()
    await writeBootstrap(root)
    await writeSkill(
      root,
      'alpha',
      frontmatter('alpha'),
      '# Alpha\n\nRead [guide](references/guide.md).\n',
    )
    await mkdir(join(root, 'alpha', 'references'), { recursive: true })
    await writeFile(
      join(root, 'alpha', 'references', 'guide.md'),
      '# Guide\n\n[broken](missing-guide.md)\n',
      'utf8',
    )

    const result = runCli([root])
    assert.equal(result.status, 1)
    assert.match(result.stderr, /alpha\/references\/guide\.md:3:/)
    assert.match(result.stderr, /missing-guide\.md/)
  })

  it('reports a missing or invalid using-superpowers bootstrap skill', async () => {
    const root = await makeRoot()
    await writeSkill(root, 'alpha', frontmatter('alpha'))

    const result = runCli([root])
    assert.equal(result.status, 1)
    assert.match(result.stderr, /using-superpowers/)

    await writeSkill(root, 'using-superpowers', 'name: using-superpowers')
    const invalid = runCli([root])
    assert.equal(invalid.status, 1)
    assert.match(invalid.stderr, /using-superpowers/)
  })

  it('reports directory and file name disagreement', async () => {
    const root = await makeRoot()
    await writeBootstrap(root)
    await writeSkill(root, 'alpha-dir', frontmatter('alpha-name'))
    await writeFlat(root, 'beta-file.md', frontmatter('beta-name'))

    const result = runCli([root])
    assert.equal(result.status, 1)
    assert.match(result.stderr, /alpha-dir/)
    assert.match(result.stderr, /alpha-name/)
    assert.match(result.stderr, /beta-file\.md/)
    assert.match(result.stderr, /beta-name/)
  })

  it('reports SKILL.md files at or over the 20000-byte ceiling', async () => {
    const root = await makeRoot()
    await writeBootstrap(root)
    await writeSkill(root, 'huge', frontmatter('huge'), `# Huge\n\n${'x'.repeat(20000)}\n`)

    const result = runCli([root])
    assert.equal(result.status, 1)
    assert.match(result.stderr, /20000-byte limit/)
  })

  it('emits a stable machine-readable JSON report and exits non-zero on problems', async () => {
    const root = await makeRoot()
    await writeBootstrap(root)
    await writeSkill(
      root,
      'alpha',
      frontmatter('alpha'),
      '# Alpha\n\nBroken [link](references/missing.md).\n',
    )

    const first = runCli([root, '--json'])
    assert.equal(first.status, 1)
    assert.equal(first.stderr, '')
    const report: unknown = JSON.parse(first.stdout)
    assert.equal(typeof report, 'object')
    if (typeof report !== 'object' || report === null) return
    const typed = report as {
      version: number
      ok: boolean
      root: string
      checked: number
      skills: string[]
      problems: Array<{ code: string; file: string; line: number | null; message: string }>
    }
    assert.equal(typed.version, 1)
    assert.equal(typed.ok, false)
    assert.equal(typed.root, resolve(root))
    assert.equal(typed.checked, 2)
    assert.deepEqual(typed.skills, ['alpha', 'using-superpowers'])
    const problem = typed.problems.find((entry) => entry.code === 'missing-link')
    assert.ok(problem)
    assert.equal(problem.file, 'alpha/SKILL.md')
    assert.equal(problem.line, 8)
    assert.match(problem.message, /references\/missing\.md/)

    const second = runCli([root, '--json'])
    assert.equal(second.stdout, first.stdout)
  })

  it('emits a JSON success report with no problems', async () => {
    const root = await makeRoot()
    await writeBootstrap(root)
    await writeFlat(root, 'beta.md', frontmatter('beta'))

    const result = runCli(['--json', root])
    assert.equal(result.status, 0, result.stderr)
    const report = JSON.parse(result.stdout) as {
      ok: boolean
      checked: number
      skills: string[]
      problems: unknown[]
    }
    assert.equal(report.ok, true)
    assert.equal(report.checked, 2)
    assert.deepEqual(report.skills, ['beta', 'using-superpowers'])
    assert.deepEqual(report.problems, [])
  })

  it('accepts symlinked skill directories and Markdown files', async (context) => {
    if (process.platform === 'win32') {
      context.skip('directory symlink fixtures need POSIX permissions')
      return
    }
    const root = await makeRoot()
    await writeBootstrap(root)
    const outsideDirectory = await makeRoot()
    await writeSkill(
      outsideDirectory,
      'linked',
      frontmatter('linked'),
      '# Linked\n\n[guide](references/guide.md)\n',
    )
    await mkdir(join(outsideDirectory, 'linked', 'references'), { recursive: true })
    await writeFile(
      join(outsideDirectory, 'linked', 'references', 'guide.md'),
      '# Linked guide\n',
      'utf8',
    )
    await symlink(join(outsideDirectory, 'linked'), join(root, 'linked'), 'dir')
    const outsideFile = join(outsideDirectory, 'flat.md')
    await writeFile(outsideFile, document(frontmatter('flat'), '# Flat\n'), 'utf8')
    await symlink(outsideFile, join(root, 'flat.md'), 'file')

    const result = runCli([root, '--json'])
    assert.equal(result.status, 0, result.stdout + result.stderr)
    const report = JSON.parse(result.stdout) as { checked: number; skills: string[] }
    assert.equal(report.checked, 3)
    assert.deepEqual(report.skills, ['flat', 'linked', 'using-superpowers'])
  })

  it('reports a broken symlink and a special file entry', async (context) => {
    if (process.platform === 'win32') {
      context.skip('symlink and FIFO fixtures need POSIX permissions')
      return
    }
    const root = await makeRoot()
    await writeBootstrap(root)
    await symlink(join(root, 'missing-target'), join(root, 'broken-link'), 'dir')
    const fifo = join(root, 'special-entry')
    const made = spawnSync('mkfifo', [fifo])
    if (made.status !== 0) {
      context.skip('mkfifo is unavailable')
      return
    }

    const result = runCli([root, '--json'])
    assert.equal(result.status, 1)
    const report = JSON.parse(result.stdout) as {
      problems: Array<{ code: string; file: string; message: string }>
    }
    assert.ok(report.problems.some(entry => entry.file === 'broken-link' && /symlink/i.test(entry.code + entry.message)))
    assert.ok(report.problems.some(entry => entry.file === 'special-entry' && /special|regular/i.test(entry.code + entry.message)))
  })

  it('accepts an uppercase Markdown extension for a flat skill', async () => {
    const root = await makeRoot()
    await writeBootstrap(root)
    await writeFlat(root, 'gamma.MD', frontmatter('gamma'), '# Gamma\n')

    const result = runCli([root, '--json'])
    assert.equal(result.status, 0, result.stdout + result.stderr)
    const report = JSON.parse(result.stdout) as { checked: number; skills: string[] }
    assert.equal(report.checked, 2)
    assert.deepEqual(report.skills, ['gamma', 'using-superpowers'])
  })

  it('exits non-zero on usage errors', () => {
    const result = runCli([])
    assert.equal(result.status, 2)
    assert.match(result.stderr, /usage/i)
  })
})
