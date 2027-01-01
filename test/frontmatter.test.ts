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

describe('block scalars', () => {
  it('keeps internal blank lines in a literal scalar', () => {
    const parsed = parseSkillDocument(
      document('name: a\ndescription: |\n  Line one.\n\n  Line two.'),
    )
    assert.equal(parsed.ok, true)
    if (!parsed.ok) return
    assert.equal(parsed.frontmatter.description, 'Line one.\n\nLine two.\n')
  })

  it('folds paragraphs and keeps the blank line between them', () => {
    const parsed = parseSkillDocument(
      document(
        'name: a\ndescription: >\n  First paragraph line one\n  line two.\n\n  Second paragraph.',
      ),
    )
    assert.equal(parsed.ok, true)
    if (!parsed.ok) return
    assert.equal(
      parsed.frontmatter.description,
      'First paragraph line one line two.\nSecond paragraph.\n',
    )
  })

  it('preserves line breaks around more-indented folded lines', () => {
    const parsed = parseSkillDocument(
      document(
        'name: a\ndescription: >\n  Paragraph.\n\n    code block\n\n  Next paragraph.',
      ),
    )
    assert.equal(parsed.ok, true)
    if (!parsed.ok) return
    assert.equal(
      parsed.frontmatter.description,
      'Paragraph.\n\n  code block\n\nNext paragraph.\n',
    )
  })

  it('applies clip, strip and keep chomping', () => {
    const cases = [
      ['|', 'a\n'],
      ['|-', 'a'],
      ['|+', 'a\n\n'],
      ['>', 'a\n'],
      ['>-', 'a'],
      ['>+', 'a\n\n'],
    ] as const
    for (const [header, expected] of cases) {
      const parsed = parseSkillDocument(
        document(`name: a\ndescription: ${header}\n  a\n`),
      )
      assert.equal(parsed.ok, true, header)
      if (!parsed.ok) continue
      assert.equal(parsed.frontmatter.description, expected, header)
    }
  })

  it('honours explicit indentation indicators', () => {
    const literal = parseSkillDocument(
      document(
        'name: a\ndescription: |2-\n  Line one.\n    Indented.\n  Line three.',
      ),
    )
    assert.equal(literal.ok, true)
    if (!literal.ok) return
    assert.equal(literal.frontmatter.description, 'Line one.\n  Indented.\nLine three.')

    const folded = parseSkillDocument(
      document('name: a\ndescription: >2\n  Line one.\n  Line two.'),
    )
    assert.equal(folded.ok, true)
    if (!folded.ok) return
    assert.equal(folded.frontmatter.description, 'Line one. Line two.\n')
  })

  it('rejects unsupported block headers instead of reading them as plain text', () => {
    for (const header of ['|0', '|10', '|x', '|2+1', '|-+']) {
      const parsed = parseSkillDocument(
        document(`name: a\ndescription: ${header}\n  text`),
      )
      assert.equal(parsed.ok, false, header)
      assert.match(parsed.ok ? '' : parsed.reason, /block scalar/)
    }
  })

  it('rejects content that is less indented than the indicator', () => {
    const parsed = parseSkillDocument(
      document('name: a\ndescription: |2\n line'),
    )
    assert.equal(parsed.ok, false)
    assert.match(parsed.ok ? '' : parsed.reason, /indented/)
  })

  it('keeps a tab that appears after the content indentation', () => {
    const parsed = parseSkillDocument(
      document('name: a\ndescription: |\n  hello\n  \tworld'),
    )
    assert.equal(parsed.ok, true)
    if (!parsed.ok) return
    assert.equal(parsed.frontmatter.description, 'hello\n\tworld\n')
  })
})

describe('quoted scalars', () => {
  const escapes: ReadonlyArray<readonly [string, string]> = [
    ['\\0', '\0'],
    ['\\a', '\u0007'],
    ['\\b', '\b'],
    ['\\t', '\t'],
    ['\\n', '\n'],
    ['\\v', '\v'],
    ['\\f', '\f'],
    ['\\r', '\r'],
    ['\\e', '\u001b'],
    ['\\ ', ' '],
    ['\\"', '"'],
    ['\\/', '/'],
    ['\\\\', '\\'],
    ['\\N', '\u0085'],
    ['\\_', '\u00a0'],
    ['\\L', '\u2028'],
    ['\\P', '\u2029'],
    ['\\x41', 'A'],
    ['\\u0041', 'A'],
    ['\\U00000041', 'A'],
  ]

  it('decodes the documented double-quoted escape set', () => {
    for (const [escaped, decoded] of escapes) {
      const parsed = parseSkillDocument(
        document(`name: a\ndescription: "prefix${escaped}suffix"`),
      )
      assert.equal(parsed.ok, true, escaped)
      if (!parsed.ok) continue
      assert.equal(parsed.frontmatter.description, `prefix${decoded}suffix`, escaped)
    }
  })

  it('joins an escaped line break without adding a space', () => {
    const parsed = parseSkillDocument(
      document('name: a\ndescription: "Line one \\\n  line two"'),
    )
    assert.equal(parsed.ok, true)
    if (!parsed.ok) return
    assert.equal(parsed.frontmatter.description, 'Line one line two')
  })

  it('folds unescaped line breaks and preserves a blank-line break', () => {
    const parsed = parseSkillDocument(
      document('name: a\ndescription: "Line one.\n\n  Line two."'),
    )
    assert.equal(parsed.ok, true)
    if (!parsed.ok) return
    assert.equal(parsed.frontmatter.description, 'Line one.\nLine two.')
  })

  it('rejects unsupported or malformed escapes explicitly', () => {
    for (const escaped of ['\\q', '\\x4', '\\xZZ', '\\u12', '\\U0011', '\\U00110000']) {
      const parsed = parseSkillDocument(
        document(`name: a\ndescription: "bad ${escaped} value"`),
      )
      assert.equal(parsed.ok, false, escaped)
      assert.match(parsed.ok ? '' : parsed.reason, /escape|code point/, escaped)
    }
  })

  it('rejects unterminated quoted scalars', () => {
    for (const quote of ['"', "'"]) {
      const parsed = parseSkillDocument(
        document(`name: a\ndescription: ${quote}never closes`),
      )
      assert.equal(parsed.ok, false, quote)
      assert.match(parsed.ok ? '' : parsed.reason, /unterminated/, quote)
    }
  })

  it('rejects content after a closing quote', () => {
    const parsed = parseSkillDocument(
      document('name: a\ndescription: "value" trailing'),
    )
    assert.equal(parsed.ok, false)
    assert.match(parsed.ok ? '' : parsed.reason, /after the quoted scalar/)
  })

  it('keeps doubled single quotes', () => {
    const parsed = parseSkillDocument(
      document("name: a\ndescription: 'It''s ''quoted'''"),
    )
    assert.equal(parsed.ok && parsed.frontmatter.description, "It's 'quoted'")
  })

  it('continues with the next frontmatter field after a quoted scalar', () => {
    const parsed = parseSkillDocument(
      document(
        'name: a\ndescription: "Quoted text"\nlicense: MIT\nmetadata:\n  owner: team',
      ),
    )
    assert.equal(parsed.ok, true)
    if (!parsed.ok) return
    assert.deepEqual(parsed.frontmatter.metadata, { license: 'MIT', owner: 'team' })
  })
})

describe('metadata values', () => {
  it('merges explicit metadata with unconsumed top-level values and keeps types', () => {
    const parsed = parseSkillDocument(
      document(
        [
          'name: a',
          'description: d',
          'license: MIT',
          'labels: [one, two]',
          'metadata:',
          '  owner: team',
          '  tags:',
          '    - alpha',
          '    - beta',
          '  nested:',
          '    enabled: true',
          '    count: 2',
          '  missing: null',
        ].join('\n'),
      ),
    )
    assert.equal(parsed.ok, true)
    if (!parsed.ok) return
    assert.deepEqual(parsed.frontmatter.metadata, {
      license: 'MIT',
      labels: ['one', 'two'],
      owner: 'team',
      tags: ['alpha', 'beta'],
      nested: { enabled: true, count: 2 },
      missing: null,
    })
  })

  it('lets explicit metadata win a key collision with a top-level value', () => {
    const parsed = parseSkillDocument(
      document(
        ['name: a', 'description: d', 'license: MIT', 'metadata:', '  license: Apache-2.0'].join(
          '\n',
        ),
      ),
    )
    assert.equal(parsed.ok, true)
    if (!parsed.ok) return
    assert.deepEqual(parsed.frontmatter.metadata, { license: 'Apache-2.0' })
  })

  it('reads a flow mapping and keeps nested flow values', () => {
    const parsed = parseSkillDocument(
      document(
        'name: a\ndescription: d\nmetadata: { owner: team, tags: [alpha, beta], count: 2, active: true, missing: null }',
      ),
    )
    assert.equal(parsed.ok, true)
    if (!parsed.ok) return
    assert.deepEqual(parsed.frontmatter.metadata, {
      owner: 'team',
      tags: ['alpha', 'beta'],
      count: 2,
      active: true,
      missing: null,
    })
  })

  it('reads quoted flow keys and compact sequence mappings', () => {
    const parsed = parseSkillDocument(
      document(
        [
          'name: a',
          'description: d',
          'metadata: { "owner": team }',
          'entries:',
          '  - name: first',
          '    count: 1',
          '  - name: second',
          '    count: 2',
        ].join('\n'),
      ),
    )
    assert.equal(parsed.ok, true)
    if (!parsed.ok) return
    assert.deepEqual(parsed.frontmatter.metadata, {
      owner: 'team',
      entries: [
        { name: 'first', count: 1 },
        { name: 'second', count: 2 },
      ],
    })
  })

  it('keeps colon-bearing compact sequence items as plain scalars', () => {
    const parsed = parseSkillDocument(
      document(
        [
          'name: a',
          'description: d',
          'metadata:',
          '  links:',
          '    - http://example.com',
          '    - 12:30',
          '    - C:\\temp',
          '    - "quoted: value"',
          "    - 'single: value'",
          '    - [http://example.com, 12:30]',
          '    - { url: http://example.com }',
        ].join('\n'),
      ),
    )
    assert.equal(parsed.ok, true)
    if (!parsed.ok) return
    assert.deepEqual(parsed.frontmatter.metadata, {
      links: [
        'http://example.com',
        '12:30',
        'C:\\temp',
        'quoted: value',
        'single: value',
        ['http://example.com', '12:30'],
        { url: 'http://example.com' },
      ],
    })
  })

  it('reads compact mapping items whose values contain colons', () => {
    const parsed = parseSkillDocument(
      document(
        [
          'name: a',
          'description: d',
          'metadata:',
          '  entries:',
          '    - name: first',
          '      url: http://example.com',
          '      time: 12:30',
          '      path: C:\\temp',
        ].join('\n'),
      ),
    )
    assert.equal(parsed.ok, true)
    if (!parsed.ok) return
    assert.deepEqual(parsed.frontmatter.metadata, {
      entries: [
        {
          name: 'first',
          url: 'http://example.com',
          time: '12:30',
          path: 'C:\\temp',
        },
      ],
    })
  })

  it('reads a block scalar nested in metadata', () => {
    const parsed = parseSkillDocument(
      document(
        'name: a\ndescription: d\nmetadata:\n  note: |2-\n    Line one.\n    Line two.',
      ),
    )
    assert.equal(parsed.ok, true)
    if (!parsed.ok) return
    assert.deepEqual(parsed.frontmatter.metadata, {
      note: 'Line one.\nLine two.',
    })
  })

  it('reads block and quoted sequence items in metadata', () => {
    const parsed = parseSkillDocument(
      document(
        [
          'name: a',
          'description: d',
          'metadata:',
          '  notes:',
          '    - |',
          '      line one',
          '      line two',
          '    - "quoted"',
        ].join('\n'),
      ),
    )
    assert.equal(parsed.ok, true)
    if (!parsed.ok) return
    assert.deepEqual(parsed.frontmatter.metadata, {
      notes: ['line one\nline two\n', 'quoted'],
    })
  })

  it('rejects explicit metadata that is not a mapping', () => {
    for (const value of ['metadata: nope', 'metadata:\n  - one']) {
      const parsed = parseSkillDocument(document(`name: a\ndescription: d\n${value}`))
      assert.equal(parsed.ok, false, value)
      assert.match(parsed.ok ? '' : parsed.reason, /metadata.*mapping/)
    }
  })

  it('rejects an unsupported value nested in metadata', () => {
    const parsed = parseSkillDocument(
      document('name: a\ndescription: d\nmetadata:\n  note: |0\n    text'),
    )
    assert.equal(parsed.ok, false)
    assert.match(parsed.ok ? '' : parsed.reason, /block scalar/)
  })

  it('rejects duplicate keys in block and compact mappings', () => {
    const topLevel = parseSkillDocument(
      document('name: a\ndescription: first\ndescription: second'),
    )
    assert.equal(topLevel.ok, false)
    assert.match(topLevel.ok ? '' : topLevel.reason, /line 3: duplicate key "description"/)

    const nested = parseSkillDocument(
      document([
        'name: a',
        'description: d',
        'metadata:',
        '  entries:',
        '    - name: first',
        '      name: second',
      ].join('\n')),
    )
    assert.equal(nested.ok, false)
    assert.match(nested.ok ? '' : nested.reason, /duplicate key "name"/)
  })

  it('rejects duplicate keys in a flow mapping', () => {
    const parsed = parseSkillDocument(
      document('name: a\ndescription: d\nmetadata: { owner: one, owner: two }'),
    )
    assert.equal(parsed.ok, false)
    assert.match(parsed.ok ? '' : parsed.reason, /duplicate key "owner"/)
  })
})
