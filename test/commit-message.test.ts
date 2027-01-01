import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'

import {
  emptyNewBranchPolicy,
  isNewBranchPush,
  parseFenceMarker,
  rangeEndpoints,
  resolveRange,
  scanMarkdownFences,
  validateMessage,
} from '../scripts/check-commit-messages.ts'

import { packageRoot } from './helpers.ts'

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
      '',
      '```sh',
      'node scripts/check-commit-messages.ts HEAD~3..HEAD --a-very-long-flag-name-here',
      '```',
      '',
      'Co-authored-by: A Person With A Very Long Display Name <a.person@example.com>',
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

  it('ignores a fenced BREAKING CHANGE example when deciding the marker contract', () => {
    const missingFooter = [
      'feat!: change the API',
      '',
      '```text',
      'BREAKING CHANGE: this line is only an example',
      '```',
    ].join('\n')
    assert.match(validateMessage(missingFooter).join('\n'), /needs a "BREAKING CHANGE:" footer/)

    const missingMarker = [
      'feat: change the API',
      '',
      'The migration guide shows the footer spelling:',
      '',
      '```text',
      'BREAKING CHANGE: this line is only an example',
      '```',
    ].join('\n')
    assert.deepEqual(validateMessage(missingMarker), [])
  })

  it('accepts a real breaking-change footer after a nested fenced example', () => {
    const message = [
      'feat!: change the API',
      '',
      '````markdown',
      '```text',
      'BREAKING CHANGE: not this fenced example',
      '```',
      '````',
      '',
      'BREAKING CHANGE: a preset must use the bare name.',
    ].join('\n')
    assert.deepEqual(validateMessage(message), [])
  })

  it('accepts long lines inside valid nested and mixed fences', () => {
    const nested = [
      'docs: document nested fences',
      '',
      '````markdown',
      '```sh',
      'x'.repeat(90),
      '```',
      'y'.repeat(90),
      '````',
    ].join('\n')
    assert.deepEqual(validateMessage(nested), [])

    const mixed = [
      'docs: document mixed fences',
      '',
      '~~~text',
      '```',
      'z'.repeat(90),
      '~~~',
    ].join('\n')
    assert.deepEqual(validateMessage(mixed), [])
  })

  it('checks wrapped footer prose for the body column limit', () => {
    const message = [
      'feat!: change the API',
      '',
      'BREAKING CHANGE: a preset that referenced a namespaced skill name has',
      'x'.repeat(73),
    ].join('\n')
    assert.match(validateMessage(message).join('\n'), /73 columns, over the 72 limit/)
  })

  it('does not let a Note line exempt the prose that follows it', () => {
    const message = [
      'docs: explain the change',
      '',
      'Note: this paragraph introduces the detailed rationale below.',
      'x'.repeat(73),
    ].join('\n')
    assert.match(validateMessage(message).join('\n'), /73 columns, over the 72 limit/)
  })

  it('still checks prose after a real trailer', () => {
    const message = [
      'docs: explain the change',
      '',
      'Refs: #12',
      'x'.repeat(73),
    ].join('\n')
    assert.match(validateMessage(message).join('\n'), /73 columns, over the 72 limit/)
  })

  it('checks body prose that appears before a real footer', () => {
    const message = [
      'docs: explain the change',
      '',
      'x'.repeat(73),
      '',
      'Refs: #12',
    ].join('\n')
    assert.match(validateMessage(message).join('\n'), /73 columns, over the 72 limit/)
  })

  it('does not exempt a trailer-shaped line in an earlier paragraph', () => {
    const message = [
      'docs: explain the change',
      '',
      `Note: ${'x'.repeat(73)}`,
      '',
      'Short body paragraph.',
    ].join('\n')
    assert.match(validateMessage(message).join('\n'), /79 columns, over the 72 limit/)
  })
})

describe('Markdown fence scanner', () => {
  it('tracks the opening character and length across nested fences', () => {
    const lines = [
      'before',
      '````markdown',
      '```sh',
      'echo inside the nested fence',
      '```',
      '~~~~',
      'still inside the outer fence',
      '````',
      'after',
    ]
    assert.deepEqual(scanMarkdownFences(lines), [
      false,
      true,
      true,
      true,
      true,
      true,
      true,
      true,
      false,
    ])
  })

  it('closes only on a fence of at least the opening length', () => {
    assert.deepEqual(scanMarkdownFences(['```', 'code', '`````', 'after']), [true, true, true, false])
    assert.deepEqual(scanMarkdownFences(['```', 'code', '````', 'after']), [true, true, true, false])
    assert.deepEqual(scanMarkdownFences(['````', '```', 'still fenced', '````', 'after']), [
      true,
      true,
      true,
      true,
      false,
    ])
  })

  it('does not let a different fence character close the block', () => {
    assert.deepEqual(scanMarkdownFences(['~~~', '```', 'inside', '~~~', 'after']), [
      true,
      true,
      true,
      true,
      false,
    ])
  })

  it('treats a closing fence with trailing text as content, not a close', () => {
    assert.deepEqual(scanMarkdownFences(['```', '```sh', 'still fenced', '```', 'after']), [
      true,
      true,
      true,
      true,
      false,
    ])
  })

  it('does not treat inline triple backticks as a fence', () => {
    assert.equal(parseFenceMarker('Use ```inline``` here'), undefined)
    assert.deepEqual(scanMarkdownFences(['Use ```inline``` here', 'normal prose']), [false, false])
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

  it('checks every commit not on the default branch when a push starts a new branch', () => {
    assert.equal(resolveRange({ eventName: 'push', beforeSha: '0000000', headSha: 'head1' }), 'main..head1')
    assert.equal(resolveRange({ eventName: 'push', beforeSha: '', headSha: 'head1' }), 'main..head1')
    assert.equal(resolveRange({ eventName: 'push', headSha: 'head1' }), 'main..head1')
    assert.equal(
      resolveRange({ eventName: 'push', beforeSha: '0'.repeat(40), headSha: 'head1', defaultBranch: 'trunk' }),
      'trunk..head1',
    )
  })

  it('identifies only a push without a previous tip as a new branch', () => {
    assert.equal(isNewBranchPush({ eventName: 'push', beforeSha: '0'.repeat(40) }), true)
    assert.equal(isNewBranchPush({ eventName: 'push', beforeSha: '' }), true)
    assert.equal(isNewBranchPush({ eventName: 'push', beforeSha: 'before1' }), false)
    assert.equal(isNewBranchPush({ eventName: 'pull_request', beforeSha: '0'.repeat(40) }), false)
  })

  it('distinguishes an empty default-branch push from an idle feature branch', () => {
    assert.equal(emptyNewBranchPolicy('main', 'main'), 'audit-all')
    assert.equal(emptyNewBranchPolicy('refs/heads/main', 'main'), 'audit-all')
    assert.equal(emptyNewBranchPolicy('main', undefined), 'audit-all')
    assert.equal(emptyNewBranchPolicy('feature', 'main'), 'no-commits')
    assert.equal(emptyNewBranchPolicy('feature', undefined), 'no-commits')
    assert.equal(emptyNewBranchPolicy(undefined, 'main'), 'audit-all')
    assert.equal(emptyNewBranchPolicy('', 'main'), 'audit-all')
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

function run(command: string, args: string[], cwd: string, env?: NodeJS.ProcessEnv) {
  return spawnSync(command, args, {
    cwd,
    encoding: 'utf8',
    env: env ?? process.env,
  })
}

describe('check-commit-messages --ci', () => {
  it('checks all commits added by a new branch, not only the tip', async () => {
    const repository = await mkdtemp(join(tmpdir(), 'dsh-commit-messages-'))
    const git = (args: string[]) => {
      const result = run('git', ['-c', 'commit.gpgsign=false', ...args], repository)
      assert.equal(result.status, 0, `git ${args.join(' ')} failed:\n${result.stderr}`)
    }
    try {
      git(['init', '-b', 'main'])
      git(['config', 'user.email', 'commit-check@example.com'])
      git(['config', 'user.name', 'Commit Check'])
      git(['commit', '--allow-empty', '-m', 'not a conventional base commit'])
      git(['checkout', '-b', 'feature'])
      git(['commit', '--allow-empty', '-m', 'not a conventional message'])
      git(['commit', '--allow-empty', '-m', 'fix: correct the feature'])

      // CI often has no local default branch, only the remote-tracking ref.
      git(['update-ref', 'refs/remotes/origin/main', 'main'])
      git(['branch', '-D', 'main'])

      const script = join(packageRoot, 'scripts', 'check-commit-messages.ts')
      const environment = {
        ...process.env,
        EVENT_NAME: 'push',
        BEFORE_SHA: '0'.repeat(40),
        HEAD_SHA: 'HEAD',
        BASE_SHA: '',
        DEFAULT_BRANCH: 'main',
        BRANCH_NAME: 'feature',
      }
      const failing = run(process.execPath, [script, '--ci'], repository, environment)
      assert.equal(failing.status, 1, failing.stderr)
      assert.match(failing.stderr, /not a conventional message/)
      assert.doesNotMatch(failing.stderr, /not a conventional base commit/)
      assert.match(failing.stderr, /1 problem\(s\) in 2 commit\(s\)/)

      git(['checkout', '-b', 'valid', 'origin/main'])
      git(['commit', '--allow-empty', '-m', 'fix: add the first valid change'])
      git(['commit', '--allow-empty', '-m', 'test: cover the second valid change'])
      const passing = run(process.execPath, [script, '--ci'], repository, {
        ...environment,
        BRANCH_NAME: 'valid',
      })
      assert.equal(passing.status, 0, passing.stderr)
      assert.match(passing.stdout, /OK - 2 commit\(s\)/)
    } finally {
      await rm(repository, { recursive: true, force: true })
    }
  })

  it('checks all history when the first push targets the default branch', async () => {
    const repository = await mkdtemp(join(tmpdir(), 'dsh-commit-messages-'))
    const git = (args: string[]) => {
      const result = run('git', ['-c', 'commit.gpgsign=false', ...args], repository)
      assert.equal(result.status, 0, `git ${args.join(' ')} failed:\n${result.stderr}`)
    }
    try {
      git(['init', '-b', 'main'])
      git(['config', 'user.email', 'commit-check@example.com'])
      git(['config', 'user.name', 'Commit Check'])
      git(['commit', '--allow-empty', '-m', 'initial import without convention'])
      git(['commit', '--allow-empty', '-m', 'fix: make the second commit conventional'])

      const script = join(packageRoot, 'scripts', 'check-commit-messages.ts')
      const result = run(process.execPath, [script, '--ci'], repository, {
        ...process.env,
        EVENT_NAME: 'push',
        BEFORE_SHA: '0'.repeat(40),
        HEAD_SHA: 'HEAD',
        BASE_SHA: '',
        DEFAULT_BRANCH: 'main',
        BRANCH_NAME: 'main',
      })
      assert.equal(result.status, 1, result.stderr)
      assert.match(result.stderr, /main\.\.HEAD is empty/)
      assert.match(result.stderr, /initial import without convention/)
      assert.match(result.stderr, /1 problem\(s\) in 2 commit\(s\)/)
    } finally {
      await rm(repository, { recursive: true, force: true })
    }
  })

  it('checks zero commits for a new feature branch at the default tip', async () => {
    const repository = await mkdtemp(join(tmpdir(), 'dsh-commit-messages-'))
    const git = (args: string[]) => {
      const result = run('git', ['-c', 'commit.gpgsign=false', ...args], repository)
      assert.equal(result.status, 0, `git ${args.join(' ')} failed:\n${result.stderr}`)
    }
    try {
      git(['init', '-b', 'main'])
      git(['config', 'user.email', 'commit-check@example.com'])
      git(['config', 'user.name', 'Commit Check'])
      git(['commit', '--allow-empty', '-m', 'historical commit without convention'])
      git(['checkout', '-b', 'feature'])

      const script = join(packageRoot, 'scripts', 'check-commit-messages.ts')
      const result = run(process.execPath, [script, '--ci'], repository, {
        ...process.env,
        EVENT_NAME: 'push',
        BEFORE_SHA: '0'.repeat(40),
        HEAD_SHA: 'HEAD',
        BASE_SHA: '',
        DEFAULT_BRANCH: 'main',
        BRANCH_NAME: 'feature',
      })
      assert.equal(result.status, 0, result.stderr)
      assert.match(result.stdout, /OK - 0 commit\(s\)/)
      assert.doesNotMatch(result.stderr, /historical commit without convention/)
    } finally {
      await rm(repository, { recursive: true, force: true })
    }
  })

  it('keeps the branch identity when resolving the default branch fallback', async () => {
    const repository = await mkdtemp(join(tmpdir(), 'dsh-commit-messages-'))
    const git = (args: string[]) => {
      const result = run('git', ['-c', 'commit.gpgsign=false', ...args], repository)
      assert.equal(result.status, 0, `git ${args.join(' ')} failed:\n${result.stderr}`)
    }
    try {
      git(['init', '-b', 'main'])
      git(['config', 'user.email', 'commit-check@example.com'])
      git(['config', 'user.name', 'Commit Check'])
      git(['commit', '--allow-empty', '-m', 'historical commit without convention'])
      git(['checkout', '-b', 'feature'])
      git(['checkout', '--detach'])
      git(['update-ref', 'refs/remotes/origin/main', 'main'])
      git(['branch', '-D', 'main'])

      const script = join(packageRoot, 'scripts', 'check-commit-messages.ts')
      const result = run(process.execPath, [script, '--ci'], repository, {
        ...process.env,
        EVENT_NAME: 'push',
        BEFORE_SHA: '0'.repeat(40),
        HEAD_SHA: 'HEAD',
        BASE_SHA: '',
        DEFAULT_BRANCH: 'main',
        BRANCH_NAME: 'feature',
      })
      assert.equal(result.status, 0, result.stderr)
      assert.match(result.stdout, /OK - 0 commit\(s\)/)
    } finally {
      await rm(repository, { recursive: true, force: true })
    }
  })

  it('formats repeated failure records without stray whitespace lines', async () => {
    const repository = await mkdtemp(join(tmpdir(), 'dsh-commit-messages-'))
    const git = (args: string[]) => {
      const result = run('git', ['-c', 'commit.gpgsign=false', ...args], repository)
      assert.equal(result.status, 0, `git ${args.join(' ')} failed:\n${result.stderr}`)
    }
    try {
      git(['init', '-b', 'main'])
      git(['config', 'user.email', 'commit-check@example.com'])
      git(['config', 'user.name', 'Commit Check'])
      git(['commit', '--allow-empty', '-m', 'chore: initialize the fixture'])
      git(['commit', '--allow-empty', '-m', 'bad first record'])
      git(['commit', '--allow-empty', '-m', 'bad second record'])

      const script = join(packageRoot, 'scripts', 'check-commit-messages.ts')
      const result = run(process.execPath, [script, 'HEAD~2..HEAD'], repository)
      assert.equal(result.status, 1, result.stderr)
      assert.match(result.stderr, /2 problem\(s\) in 2 commit\(s\)/)
      assert.doesNotMatch(result.stderr, /^[ \t]+$/m)
      const records = result.stderr
        .split('\n')
        .filter((line) => /^  [0-9a-f]{7,}: /.test(line))
      assert.equal(records.length, 2)
      assert.match(result.stderr, /subject: bad first record/)
      assert.match(result.stderr, /subject: bad second record/)
    } finally {
      await rm(repository, { recursive: true, force: true })
    }
  })
})
