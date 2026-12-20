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

  it('withdraws the section for a dispatched subagent session', () => {
    const text = createBootstrapText({ root: skillsRoot })
    const child: AssembleContext = { session: { header: { delegationDepth: 1 } } }
    assert.equal(text(child), '')
  })

  it('withdraws the section and warns once when the skill is missing', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-superpowers-'))
    try {
      const { logger, warnings } = warningSink()
      const text = createBootstrapText({ root, logger })
      assert.equal(text({}), '')
      assert.equal(text({}), '')
      assert.equal(warnings.length, 1)
      assert.match(warnings[0] ?? '', /session bootstrap was not registered/)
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
