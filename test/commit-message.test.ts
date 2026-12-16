import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { rangeEndpoints, resolveRange, validateMessage } from '../scripts/check-commit-messages.ts'

/** The subjects CONTRIBUTING.md lists as correct. */
const CORRECT_SUBJECTS = [
  'feat(skills): sync the tree to superpowers v7.1.0',
  'fix(provider): keep a loaded skill body when the file is re-read',
  'docs: document the pnpm workflow',
  'refactor(scripts): share the frontmatter parser with the provider',
  'build: switch the lockfile to pnpm',
  'test(provider): cover an aborted discovery signal',
  'chore(release): 7.1.0',
]

describe('validateMessage', () => {
  it('accepts every subject CONTRIBUTING.md lists as correct', () => {
    for (const subject of CORRECT_SUBJECTS) {
      assert.deepEqual(validateMessage(subject), [], subject)
    }
  })

  it('accepts a body, trailers and a breaking-change footer', () => {
    const message = [
      'feat(skills)!: address packaged skills by bare name',
      '',
      'Drop the temporary namespaced alias so every skill is addressed by its',
      'bare kebab-case name, matching how the harness resolves skills.',
      '',
      'BREAKING CHANGE: a preset that referenced a namespaced skill name has',
      'to be updated to the bare name.',
      'Refs: #12',
    ].join('\n')
    assert.deepEqual(validateMessage(message), [])
  })

  it('accepts a trailer line, a URL and a fenced example in the body', () => {
    const message = [
      'docs: document the checker contract',
      '',
      'The explanation lives here: https://www.conventionalcommits.org/en/v1.0.0/',
      'Co-authored-by: A Person With A Very Long Display Name <a.person@example.com>',
      '',
      '```sh',
      'node scripts/check-commit-messages.ts HEAD~3..HEAD --a-very-long-flag-name-here',
      '```',
    ].join('\n')
    assert.deepEqual(validateMessage(message), [])
  })

  it('rejects a subject without a type', () => {
    assert.match(validateMessage('updated stuff').join('\n'), /not a Conventional Commits header/)
  })

  it('rejects a trailing period even when the rest of the subject is correct', () => {
    assert.match(validateMessage('feat: add a skill.').join('\n'), /ends with a period/)
  })

  it('rejects a subject over 72 characters and accepts one of exactly 72', () => {
    const fitting = `feat: ${'a'.repeat(66)}`
    const overflowing = `feat: ${'a'.repeat(67)}`
    assert.equal(fitting.length, 72)
    assert.equal(overflowing.length, 73)
    assert.deepEqual(validateMessage(fitting), [])
    assert.match(validateMessage(overflowing).join('\n'), /73 characters, over the 72 limit/)
  })

  it('rejects a description that starts with an upper-case letter', () => {
    assert.match(validateMessage('feat: Added new skill.').join('\n'), /starts with an upper-case letter/)
  })

  it('rejects a "!" marker without a breaking-change footer', () => {
    const message = ['feat(skills)!: address packaged skills by bare name', '', 'Drop the alias.'].join('\n')
    assert.match(validateMessage(message).join('\n'), /needs a "BREAKING CHANGE:" footer/)
  })

  it('rejects a BREAKING CHANGE footer without the "!" marker', () => {
    const message = [
      'feat(skills): address packaged skills by bare name',
      '',
      'Drop the alias so every skill is addressed by its bare name.',
      '',
      'BREAKING CHANGE: a preset must use the bare name.',
      'Refs: #12',
    ].join('\n')
    assert.match(validateMessage(message).join('\n'), /needs the "!" marker/)
  })

  it('rejects uppercase "Fix" as a valid type', () => {
    assert.match(validateMessage('Fix: thing.').join('\n'), /not a Conventional Commits header/)
  })

  it('rejects a body that is not separated by one blank line', () => {
    const message = ['docs: document the pnpm workflow', '', '', 'Explain why pnpm is pinned.'].join('\n')
    assert.match(validateMessage(message).join('\n'), /more than one blank line/)
  })

  it('rejects a body glued to the subject with no blank line', () => {
    const message = ['docs: document the pnpm workflow', 'Explain why pnpm is pinned.'].join('\n')
    assert.match(validateMessage(message).join('\n'), /not separated from the subject by a blank line/)
  })

  it('rejects a body line over 72 columns', () => {
    const message = ['docs: document the pnpm workflow', '', 'x'.repeat(73)].join('\n')
    assert.match(validateMessage(message).join('\n'), /73 columns, over the 72 limit/)
  })

  it('rejects subject whitespace and an empty subject', () => {
    assert.match(validateMessage(' feat: add a skill').join('\n'), /leading or trailing whitespace/)
    assert.match(validateMessage('feat: add a skill ').join('\n'), /leading or trailing whitespace/)
    assert.match(validateMessage('').join('\n'), /subject line is empty/)
    assert.match(validateMessage('   ').join('\n'), /subject line is empty/)
  })

  it('checks a merge commit like any other commit', () => {
    assert.match(
      validateMessage('Merge branch "main" into feature').join('\n'),
      /not a Conventional Commits header/,
    )
    assert.deepEqual(validateMessage('chore: merge the release branch'), [])
  })

  it('rejects an unknown type, a bad scope and an empty description', () => {
    assert.match(validateMessage('feature: add a skill').join('\n'), /not a valid type/)
    assert.match(validateMessage('fix(Skills): add a skill').join('\n'), /is not a kebab-case scope/)
    assert.match(validateMessage('fix(skills): ').join('\n'), /leading or trailing whitespace/)
    assert.match(validateMessage('fix(skills):add a skill').join('\n'), /not a Conventional Commits header/)
  })

  it('tolerates CRLF line endings', () => {
    const message = ['docs: document the pnpm workflow', '', 'Explain why pnpm is pinned.'].join('\r\n')
    assert.deepEqual(validateMessage(message), [])
  })
})

describe('resolveRange', () => {
  it('splits a range into its endpoints and a bare revision into a tip', () => {
    assert.deepEqual(rangeEndpoints('base1..head1'), { base: 'base1', tip: 'head1' })
    assert.deepEqual(rangeEndpoints('base1...head1'), { base: 'base1', tip: 'head1' })
    assert.deepEqual(rangeEndpoints('HEAD'), { tip: 'HEAD' })
  })

  it('uses the base and head of a pull request', () => {
    assert.equal(
      resolveRange({ eventName: 'pull_request', baseSha: 'base1', headSha: 'head1' }),
      'base1..head1',
    )
  })

  it('uses the previous tip of a push', () => {
    assert.equal(resolveRange({ eventName: 'push', beforeSha: 'before1', headSha: 'head1' }), 'before1..head1')
  })

  it('checks head alone when a push starts a new branch', () => {
    assert.equal(resolveRange({ eventName: 'push', beforeSha: '0000000', headSha: 'head1' }), 'head1')
    assert.equal(resolveRange({ eventName: 'push', beforeSha: '', headSha: 'head1' }), 'head1')
    assert.equal(resolveRange({ eventName: 'push', headSha: 'head1' }), 'head1')
  })

  it('checks head alone for an unknown event', () => {
    assert.equal(resolveRange({ eventName: 'workflow_dispatch', headSha: 'head1' }), 'head1')
    assert.equal(resolveRange({}), 'HEAD')
  })

  it('falls back to HEAD for the end of a range the environment leaves empty', () => {
    assert.equal(resolveRange({ eventName: 'pull_request', headSha: 'head1' }), 'HEAD..head1')
    assert.equal(resolveRange({ eventName: 'push', beforeSha: 'before1' }), 'before1..HEAD')
  })
})
