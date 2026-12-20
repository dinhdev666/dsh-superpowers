import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'

import {
  BOOTSTRAP_MARKER,
  BOOTSTRAP_ORDER,
  BOOTSTRAP_SECTION_NAME,
  composeBootstrap,
  createBootstrapText,
  isSubagentSession,
} from '../src/bootstrap.ts'
import { packagedSkillsDir } from '../src/index.ts'
import type { AssembleContext, HostLogger } from '../src/types.ts'

const skillsRoot = packagedSkillsDir(import.meta.url)

/** Collect the warnings a bootstrap failure reports. */
function warningSink(): { logger: HostLogger; warnings: string[] } {
  const warnings: string[] = []
  return { warnings, logger: { warn: (message: string) => warnings.push(message) } }
}

describe('composeBootstrap', () => {
  it('wraps the skill body in the recognizable marker', () => {
    const text = composeBootstrap('BODY')
    assert.ok(text.startsWith(BOOTSTRAP_MARKER))
    assert.match(text, /BODY/)
    assert.ok(text.trimEnd().endsWith('</EXTREMELY_IMPORTANT>'))
  })

  it('carries the DSH tool mapping the skills depend on', () => {
    const text = composeBootstrap('BODY', '/opt/dsh-superpowers/skills/using-superpowers')
    for (const tool of ['pwsh', 'read', 'write', 'edit', 'apply_patch', 'glob', 'grep', 'todo_write', 'subagent', 'ask_user_question', 'enter_worktree']) {
      assert.match(text, new RegExp(`\`${tool}\``), `the mapping omits ${tool}`)
    }
    assert.match(text, /\/opt\/dsh-superpowers\/skills\/using-superpowers\/references\/dsh-tools\.md/)
  })
})

describe('isSubagentSession', () => {
  it('treats an unknown header as a top-level session', () => {
    assert.equal(isSubagentSession(undefined), false)
  })

  it('treats a session with neither marker as top-level', () => {
    assert.equal(isSubagentSession({}), false)
  })

  it('detects a dispatched subagent session by origin or delegation depth', () => {
    assert.equal(isSubagentSession({ origin: 'subagent' }), true)
    assert.equal(isSubagentSession({ delegationDepth: 1 }), true)
    assert.equal(isSubagentSession({ delegationDepth: 0 }), false)
  })

  it('keeps ordinary side, rewind, and historical fork sessions top-level', () => {
    // DSH uses parentSession for side conversations and rewind children too;
    // presence alone does not classify a session as a dispatched subagent.
    assert.equal(isSubagentSession({ origin: 'side', parentSession: 'session-1' }), false)
    assert.equal(isSubagentSession({ origin: 'rewind', parentSession: 'session-1' }), false)
    assert.equal(isSubagentSession({ parentSession: 'session-1' }), false)
  })
})

describe('createBootstrapText', () => {
  it('loads the packaged using-superpowers body once', () => {
    const text = createBootstrapText({ root: skillsRoot })
    const first = text({})
    assert.ok(first.startsWith(BOOTSTRAP_MARKER))
    assert.match(first, /Invoke relevant or requested skills BEFORE any response/)
    assert.match(first, /Invoking skills on DSH/)
    assert.ok(
      first.includes(`${join(skillsRoot, 'using-superpowers')}/references/dsh-tools.md`),
      'the bootstrap must expose the absolute DSH platform reference path',
    )
    assert.equal(text({}), first)
  })

  it('loads a flat using-superpowers.md entry in a custom root', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-superpowers-flat-bootstrap-'))
    try {
      await writeFile(
        join(root, 'using-superpowers.md'),
        '---\nname: using-superpowers\ndescription: Flat bootstrap fixture\n---\n\nFLAT_BOOTSTRAP_BODY\n',
        'utf8',
      )
      const text = createBootstrapText({ root })
      const rendered = text({})
      assert.match(rendered, /FLAT_BOOTSTRAP_BODY/)
      assert.ok(rendered.includes(`${root}/references/dsh-tools.md`))
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('falls back to a valid flat entry when the directory entry is invalid', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-superpowers-flat-fallback-'))
    try {
      await mkdir(join(root, 'using-superpowers'), { recursive: true })
      await writeFile(join(root, 'using-superpowers', 'SKILL.md'), 'invalid directory entry\n', 'utf8')
      await writeFile(
        join(root, 'using-superpowers.md'),
        '---\nname: using-superpowers\ndescription: Flat fallback fixture\n---\n\nFLAT_FALLBACK_BODY\n',
        'utf8',
      )
      const { logger, warnings } = warningSink()
      const text = createBootstrapText({ root, logger })
      assert.match(text({}), /FLAT_FALLBACK_BODY/)
      assert.equal(warnings.length, 0)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('prefers a valid directory entry over a valid flat entry', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-superpowers-directory-precedence-'))
    try {
      await mkdir(join(root, 'using-superpowers'), { recursive: true })
      await writeFile(
        join(root, 'using-superpowers', 'SKILL.md'),
        '---\nname: using-superpowers\ndescription: Directory fixture\n---\n\nDIRECTORY_BOOTSTRAP_BODY\n',
        'utf8',
      )
      await writeFile(
        join(root, 'using-superpowers.md'),
        '---\nname: using-superpowers\ndescription: Flat fixture\n---\n\nFLAT_BOOTSTRAP_BODY\n',
        'utf8',
      )
      const text = createBootstrapText({ root })
      const rendered = text({})
      assert.match(rendered, /DIRECTORY_BOOTSTRAP_BODY/)
      assert.doesNotMatch(rendered, /FLAT_BOOTSTRAP_BODY/)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('reports both invalid bootstrap entry forms', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-superpowers-both-invalid-'))
    try {
      await mkdir(join(root, 'using-superpowers'), { recursive: true })
      await writeFile(join(root, 'using-superpowers', 'SKILL.md'), 'invalid directory entry\n', 'utf8')
      await writeFile(join(root, 'using-superpowers.md'), 'invalid flat entry\n', 'utf8')
      const { logger, warnings } = warningSink()
      const text = createBootstrapText({ root, logger })
      assert.equal(text({}), '')
      assert.equal(warnings.length, 1)
      assert.match(warnings[0] ?? '', /using-superpowers\/SKILL\.md is invalid/)
      assert.match(warnings[0] ?? '', /using-superpowers\.md is invalid/)
      assert.match(warnings[0] ?? '', /registered session bootstrap section is withdrawn/)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('withdraws the section for a dispatched subagent session', () => {
    const text = createBootstrapText({ root: skillsRoot })
    const child: AssembleContext = { session: { header: { delegationDepth: 1 } } }
    assert.equal(text(child), '')
  })

  it('withdraws the registered section and warns once when the skill is missing', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-superpowers-'))
    try {
      const { logger, warnings } = warningSink()
      const text = createBootstrapText({ root, logger })
      assert.equal(text({}), '')
      assert.equal(text({}), '')
      assert.equal(warnings.length, 1)
      assert.match(warnings[0] ?? '', /registered session bootstrap section is withdrawn/)
      assert.match(warnings[0] ?? '', /ENOENT/)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('withdraws the section when the skill body is invalid', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-superpowers-'))
    try {
      await mkdir(join(root, 'using-superpowers'), { recursive: true })
      await writeFile(join(root, 'using-superpowers', 'SKILL.md'), 'no frontmatter here\n', 'utf8')
      const { logger, warnings } = warningSink()
      assert.equal(createBootstrapText({ root, logger })({}), '')
      assert.equal(warnings.length, 1)
      assert.match(warnings[0] ?? '', /is invalid/)
      assert.match(warnings[0] ?? '', /registered session bootstrap section is withdrawn/)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('recovers after a missing skill file is created without a reload', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-superpowers-'))
    try {
      const { logger, warnings } = warningSink()
      const text = createBootstrapText({ root, logger })
      assert.equal(text({}), '')
      assert.equal(warnings.length, 1)
      await mkdir(join(root, 'using-superpowers'), { recursive: true })
      await writeFile(
        join(root, 'using-superpowers', 'SKILL.md'),
        '---\nname: using-superpowers\ndescription: Bootstrap fixture\n---\n\nRECOVERED_BOOTSTRAP_BODY\n',
        'utf8',
      )
      const recovered = text({})
      assert.match(recovered, /RECOVERED_BOOTSTRAP_BODY/)
      assert.equal(text({}), recovered)
      assert.equal(warnings.length, 1, 'recovery must not add a warning')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('recovers after an invalid skill file is repaired without a reload', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-superpowers-'))
    try {
      await mkdir(join(root, 'using-superpowers'), { recursive: true })
      const file = join(root, 'using-superpowers', 'SKILL.md')
      await writeFile(file, 'no frontmatter here\n', 'utf8')
      const { logger, warnings } = warningSink()
      const text = createBootstrapText({ root, logger })
      assert.equal(text({}), '')
      assert.equal(text({}), '')
      assert.equal(warnings.length, 1)
      await writeFile(
        file,
        '---\nname: using-superpowers\ndescription: Repaired fixture\n---\n\nREPAIRED_BOOTSTRAP_BODY\n',
        'utf8',
      )
      assert.match(text({}), /REPAIRED_BOOTSTRAP_BODY/)
      assert.equal(warnings.length, 1)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('warns again only when the failure reason changes', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-superpowers-'))
    try {
      const { logger, warnings } = warningSink()
      const text = createBootstrapText({ root, logger })
      assert.equal(text({}), '')
      assert.equal(text({}), '')
      assert.equal(warnings.length, 1)
      await mkdir(join(root, 'using-superpowers'), { recursive: true })
      await writeFile(join(root, 'using-superpowers', 'SKILL.md'), 'still invalid\n', 'utf8')
      assert.equal(text({}), '')
      assert.equal(warnings.length, 2, 'an invalid file is a distinct failure from a missing one')
      assert.match(warnings[1] ?? '', /is invalid/)
      assert.equal(text({}), '')
      assert.equal(warnings.length, 2)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('invalidates a cached success so an edited body is re-read', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-superpowers-'))
    try {
      await mkdir(join(root, 'using-superpowers'), { recursive: true })
      const file = join(root, 'using-superpowers', 'SKILL.md')
      const document = (body: string): string =>
        `---\nname: using-superpowers\ndescription: Editable fixture\n---\n\n${body}\n`
      await writeFile(file, document('FIRST_BOOTSTRAP_BODY'), 'utf8')
      const text = createBootstrapText({ root })
      assert.match(text({}), /FIRST_BOOTSTRAP_BODY/)
      await writeFile(file, document('SECOND_BOOTSTRAP_BODY'), 'utf8')
      assert.match(text({}), /FIRST_BOOTSTRAP_BODY/, 'a successful load stays cached')
      text.invalidate()
      assert.match(text({}), /SECOND_BOOTSTRAP_BODY/)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})

describe('bootstrap placement', () => {
  it('sits after the persona prefix and before the workflow policy sections', () => {
    assert.equal(BOOTSTRAP_SECTION_NAME, 'superpowers:bootstrap')
    assert.ok(BOOTSTRAP_ORDER > 0, 'after the deployment persona prefix')
    assert.ok(BOOTSTRAP_ORDER < 500, 'before the plan and team policy sections')
  })
})
