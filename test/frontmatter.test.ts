import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { isSkillName, parseSkillDocument } from '../src/frontmatter.ts'

const document = (frontmatter: string, body = '# Body\n'): string =>
  `---\n${frontmatter}\n---\n\n${body}`

describe('isSkillName', () => {
  it('accepts kebab-case names', () => {
    assert.equal(isSkillName('test-driven-development'), true)
    assert.equal(isSkillName('brainstorming'), true)
    assert.equal(isSkillName('a1-b2'), true)
  })

  it('rejects names the harness would reject', () => {
    for (const value of ['', 'Brainstorming', 'has_underscore', 'trailing-', '-leading', 'two--dashes', 'has space']) {
      assert.equal(isSkillName(value), false, value)
    }
  })
})

describe('parseSkillDocument', () => {
  it('reads name, description and body', () => {
    const parsed = parseSkillDocument(
      document('name: brainstorming\ndescription: "Use before creative work."', '# Brainstorming\n'),
    )
    assert.equal(parsed.ok, true)
    if (!parsed.ok) return
    assert.equal(parsed.frontmatter.name, 'brainstorming')
    assert.equal(parsed.frontmatter.description, 'Use before creative work.')
    assert.equal(parsed.body, '# Brainstorming')
    assert.deepEqual(parsed.frontmatter.invocation, {
      modelInvocable: true,
      userInvocable: true,
    })
  })

  it('unquotes single-quoted values', () => {
    const parsed = parseSkillDocument(document("name: a\ndescription: 'Quoted text'"))
    assert.equal(parsed.ok && parsed.frontmatter.description, 'Quoted text')
  })

  it('keeps whenToUse and unknown scalar keys as metadata', () => {
    const parsed = parseSkillDocument(
      document('name: a\ndescription: d\nwhenToUse: always\nlicense: MIT'),
    )
    assert.equal(parsed.ok, true)
    if (!parsed.ok) return
    assert.equal(parsed.frontmatter.whenToUse, 'always')
    assert.deepEqual(parsed.frontmatter.metadata, { license: 'MIT' })
  })

  it('reads invocation switches', () => {
    const parsed = parseSkillDocument(
      document('name: a\ndescription: d\ndisable-model-invocation: true\nuser-invocable: false'),
    )
    assert.equal(parsed.ok && parsed.frontmatter.invocation.modelInvocable, false)
    assert.equal(parsed.ok && parsed.frontmatter.invocation.userInvocable, false)
  })

  it('rejects invalid invocation values', () => {
    const parsed = parseSkillDocument(
      document('name: a\ndescription: d\nuser-invocable: sometimes'),
    )
    assert.equal(parsed.ok, false)
    assert.match(parsed.ok ? '' : parsed.reason, /must be a boolean/)
  })

  it('rejects legacy invocation keys the DSH provider rejects', () => {
    for (const [legacy, canonical] of [
      ['disableModelInvocation', 'disable-model-invocation'],
      ['modelInvocable', 'disable-model-invocation'],
      ['userInvocable', 'user-invocable'],
    ]) {
      const parsed = parseSkillDocument(document(`name: a\ndescription: d\n${legacy}: true`))
      assert.equal(parsed.ok, false)
      assert.match(parsed.ok ? '' : parsed.reason, new RegExp(`${legacy}.*${canonical}`))
    }
  })

  it('rejects a document without frontmatter', () => {
    const parsed = parseSkillDocument('# Just a body\n')
    assert.equal(parsed.ok, false)
    assert.match(parsed.ok ? '' : parsed.reason, /missing YAML frontmatter/)
  })

  it('rejects a missing description or name', () => {
    const noDescription = parseSkillDocument(document('name: a'))
    const noName = parseSkillDocument(document('description: d'))
    assert.match(noDescription.ok ? '' : noDescription.reason, /description/)
    assert.match(noName.ok ? '' : noName.reason, /name/)
  })

  it('rejects an invalid skill name', () => {
    const parsed = parseSkillDocument(document('name: Not Valid\ndescription: d'))
    assert.match(parsed.ok ? '' : parsed.reason, /invalid skill name/)
  })

  it('rejects an empty body', () => {
    const parsed = parseSkillDocument(document('name: a\ndescription: d', ''))
    assert.match(parsed.ok ? '' : parsed.reason, /empty skill body/)
  })

  it('tolerates CRLF line endings', () => {
    const crlf = document('name: a\ndescription: d').replace(/\n/g, '\r\n')
    const parsed = parseSkillDocument(crlf)
    assert.equal(parsed.ok, true)
  })

  it('reads folded and literal block scalars', () => {
    const folded = parseSkillDocument(
      document('name: a\ndescription: >\n  Use when the first line\n  continues without a break.'),
    )
    assert.equal(folded.ok, true)
    if (!folded.ok) return
    assert.equal(folded.frontmatter.description.trim(), 'Use when the first line continues without a break.')

    const literal = parseSkillDocument(
      document('name: a\ndescription: |\n  First line.\n  Second line.'),
    )
    assert.equal(literal.ok && literal.frontmatter.description.trim(), 'First line.\nSecond line.')
  })

  it('reads quoted values that continue on indented lines', () => {
    const parsed = parseSkillDocument(
      document('name: a\ndescription: "Use when alpha\n  and beta both apply."'),
    )
    assert.equal(parsed.ok && parsed.frontmatter.description, 'Use when alpha and beta both apply.')

    const single = parseSkillDocument(
      document("name: a\ndescription: 'It''s a skill\n  with a continuation.'"),
    )
    assert.equal(single.ok && single.frontmatter.description, "It's a skill with a continuation.")
  })

  it('ignores a comment after a quoted value', () => {
    const parsed = parseSkillDocument(
      document('name: a\ndescription: "Quoted text" # why this skill exists'),
    )
    assert.equal(parsed.ok && parsed.frontmatter.description, 'Quoted text')
  })

  it('keeps nested metadata from overriding top-level fields', () => {
    const parsed = parseSkillDocument(
      document('name: a\ndescription: d\nmetadata:\n  name: wrong\n  owner: team'),
    )
    assert.equal(parsed.ok, true)
    if (!parsed.ok) return
    assert.equal(parsed.frontmatter.name, 'a')
    assert.equal(parsed.frontmatter.description, 'd')
    assert.deepEqual(parsed.frontmatter.metadata, { name: 'wrong', owner: 'team' })
  })
})
