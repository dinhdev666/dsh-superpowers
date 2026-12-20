#!/usr/bin/env node
/**
 * Check commit messages against the Conventional Commits rules in
 * CONTRIBUTING.md.
 *
 *   node scripts/check-commit-messages.ts <range>   # for example HEAD~3..HEAD
 *   node scripts/check-commit-messages.ts <commit>  # that one commit only
 *   node scripts/check-commit-messages.ts --all     # every commit reachable from HEAD
 *   node scripts/check-commit-messages.ts --ci      # range from the event environment
 *   node scripts/check-commit-messages.ts           # HEAD~1..HEAD, or HEAD alone
 *
 * `--ci` reads the payload GitHub Actions copies into the environment:
 * EVENT_NAME, BASE_SHA, HEAD_SHA, BEFORE_SHA, DEFAULT_BRANCH, and BRANCH_NAME. A
 * `pull_request` event checks BASE_SHA..HEAD_SHA; a `push` event checks
 * BEFORE_SHA..HEAD_SHA, and a branch whose BEFORE_SHA is empty or all zeros
 * (a new branch) checks DEFAULT_BRANCH..HEAD_SHA so every commit that is not
 * on the default branch is checked, not only the tip. When that range is empty
 * because the pushed ref is the default branch itself, every commit reachable
 * from HEAD_SHA is checked; an empty range on a non-default branch has no added
 * commits and succeeds with zero checked commits. Any other event checks
 * HEAD_SHA alone. A selection with no `..` is one commit, not every ancestor of
 * it, which is what `git log <commit>` would walk.
 *
 * Exits 0 with `check-commit-messages: OK - N commit(s)` or 1 listing every
 * offending commit. The message rules live in `validateMessage`, which is pure
 * so the unit test can cover them without git; all git access stays in the CLI.
 *
 * @module scripts/check-commit-messages
 */
import { spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'

/**
 * Record separator between `git log` entries, field separator between the
 * fields of one entry. A commit body is multi-line, so a line break cannot
 * delimit it, and Git rejects an embedded NUL, so `%x00` separates records
 * without a collision; `%x1f` is a unit separator a message will not carry.
 */
const RECORD_SEPARATOR = '\u0000'
const FIELD_SEPARATOR = '\u001f'

/**
 * The `git log` format string: the short sha, then the raw message, then a NUL
 * between records. `%B` is the whole message including its subject line, so the
 * checker validates it exactly as Git recorded it.
 */
const LOG_FORMAT = `%h${FIELD_SEPARATOR}%B%x00`

/** The Conventional Commits types this project accepts, all lower case. */
const TYPES = ['feat', 'fix', 'docs', 'style', 'refactor', 'perf', 'test', 'build', 'ci', 'chore', 'revert']

/** Conventional Commits 1.0.0 subject, plus the `!` breaking-change marker. */
const SUBJECT = /^([a-z]+)(?:\(([^()]+)\))?(!)?: (.+)$/

/** A scope is a kebab-case identifier, as this project's types are all lower case. */
const SCOPE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

/** A trailer line: a token followed by `: `; `BREAKING CHANGE` is handled below. */
const TRAILER = /^[A-Za-z][A-Za-z0-9-]*: /

/** A body line that carries a URL is not prose the 72-column rule applies to. */
const URL = /https?:\/\/|www\./

/** A Markdown fence marker: three or more backticks or tildes, plus any info text. */
const FENCE = /^[ \t]*(`{3,}|~{3,})(.*)$/

/** The maximum subject length and body column, from CONTRIBUTING.md. */
const SUBJECT_LIMIT = 72
const BODY_LIMIT = 72

/** The breaking-change footer, in both spellings Conventional Commits allows. */
const BREAKING_TOKENS = ['BREAKING CHANGE', 'BREAKING-CHANGE']

/** A description in English starts lower case, so an ASCII capital is a mistake. */
const UPPER_CASE_DESCRIPTION = /^[A-Z]/

/** The default branch used when a push event does not name one. */
const DEFAULT_BRANCH = 'main'

/** True when a line belongs to the footer rather than the body prose. */
function isTrailer(line: string): boolean {
  const text = carriageReturn(line)
  return TRAILER.test(text) || isBreakingChange(text)
}

/** True when a line opens a `BREAKING CHANGE:` footer, whatever its case. */
function isBreakingChange(line: string): boolean {
  const text = carriageReturn(line).toUpperCase()
  return BREAKING_TOKENS.some((token) => text.startsWith(`${token}: `))
}

export interface CommitEvent {
  eventName?: string
  baseSha?: string
  headSha?: string
  beforeSha?: string
  defaultBranch?: string
  branchName?: string
}

/** A ref Git reports for a range end that does not exist in a shallow clone. */
function refOrHead(value: string | undefined): string {
  const trimmed = (value ?? '').trim()
  return trimmed.length > 0 ? trimmed : 'HEAD'
}

/** `push` on a fresh branch reports an all-zero BEFORE_SHA; nothing precedes it. */
function isZeroSha(value: string | undefined): boolean {
  return ((value ?? '').trim()) === '' || /^0+$/.test((value ?? '').trim())
}

/**
 * Choose the range to check from a GitHub Actions event. `pull_request` compares
 * against its base, `push` against the previous tip unless the branch is new,
 * in which case it compares against the default branch, and any other event
 * falls back to the single commit a run is about.
 */
export function resolveRange(event: CommitEvent): string {
  const eventName = (event.eventName ?? '').trim()
  const head = refOrHead(event.headSha)
  if (eventName === 'pull_request') return `${refOrHead(event.baseSha)}..${head}`
  if (eventName === 'push') {
    if (isZeroSha(event.beforeSha)) {
      const branch = (event.defaultBranch ?? '').trim() || DEFAULT_BRANCH
      return `${branch}..${head}`
    }
    return `${refOrHead(event.beforeSha)}..${head}`
  }
  return head
}

/** True when a push event reports no previous tip, which marks a new branch. */
export function isNewBranchPush(event: CommitEvent): boolean {
  return (event.eventName ?? '').trim() === 'push' && isZeroSha(event.beforeSha)
}

/** What to do when a new-branch push resolves to an empty range. */
export type EmptyNewBranchPolicy = 'audit-all' | 'no-commits'

/**
 * An empty new-branch range means two different things. A push of the default
 * branch itself is the first push or a recreation, so its whole history is new
 * and must be audited. A non-default branch with no commits of its own has
 * nothing to check. A missing branch name cannot prove the second case, so it
 * falls back to the safe audit-all behavior.
 */
export function emptyNewBranchPolicy(
  branchName: string | undefined,
  defaultBranch: string | undefined,
): EmptyNewBranchPolicy {
  const normalize = (value: string | undefined): string =>
    (value ?? '').trim().replace(/^refs\/heads\//, '')
  const branch = normalize(branchName)
  if (branch === '') return 'audit-all'
  const base = normalize(defaultBranch) || DEFAULT_BRANCH
  return branch === base ? 'audit-all' : 'no-commits'
}

/** The two ends of a Git range, or the tip alone when the argument is one revision. */
export interface RangeEndpoints {
  /** Absent when the argument names a single revision. */
  readonly base?: string
  /** The revision or range end actually checked. */
  readonly tip: string
}

/**
 * Split a Git range into its endpoints. Both the two-dot and the three-dot form
 * are accepted, because `--ci` builds two-dot ranges while a caller may pass
 * either to the command line.
 * @param range - a Git range or a single revision.
 * @returns the base (when there is one) and the tip.
 */
export function rangeEndpoints(range: string): RangeEndpoints {
  const threeDot = range.indexOf('...')
  if (threeDot >= 0) return { base: range.slice(0, threeDot), tip: range.slice(threeDot + 3) }
  const twoDot = range.indexOf('..')
  if (twoDot >= 0) return { base: range.slice(0, twoDot), tip: range.slice(twoDot + 2) }
  return { tip: range }
}

/** The body lines of a message, or an empty list when there is no body. */
function bodyLines(lines: string[]): string[] {
  const blank = lines.findIndex((line) => line.trim() === '')
  if (blank === -1) return []
  const first = lines.findIndex((line, index) => index > blank && line.trim() !== '')
  return first === -1 ? [] : lines.slice(first)
}

function carriageReturn(line: string): string {
  return line.endsWith('\r') ? line.slice(0, -1) : line
}

/** A Markdown fence marker: the opening character, its length, and its info text. */
export interface FenceMarker {
  readonly character: '`' | '~'
  readonly length: number
  readonly info: string
}

/**
 * Parse a line as a Markdown fence marker. An opening backtick fence may not
 * carry a backtick in its info string, which keeps inline triple-backtick code
 * from opening a block.
 * @param line - one line of a commit body.
 * @returns the marker, or undefined when the line is not a fence.
 */
export function parseFenceMarker(line: string): FenceMarker | undefined {
  const match = FENCE.exec(carriageReturn(line))
  if (!match) return undefined
  const marker = match[1] ?? ''
  const character = marker[0]
  if (character !== '`' && character !== '~') return undefined
  const info = match[2] ?? ''
  if (character === '`' && info.includes('`')) return undefined
  return { character, length: marker.length, info }
}

/**
 * Mark every line that belongs to a fenced code block, including its opening
 * and closing fences. A fence closes only on the same character with at least
 * the opening length, so nested examples and mixed fences stay intact.
 * @param lines - the lines to scan, already free of a line terminator.
 * @returns one boolean per line, true when the line is fenced.
 */
export function scanMarkdownFences(lines: readonly string[]): boolean[] {
  const fenced: boolean[] = []
  let open: FenceMarker | undefined
  for (const line of lines) {
    if (open === undefined) {
      const marker = parseFenceMarker(line)
      if (marker === undefined) {
        fenced.push(false)
      } else {
        open = marker
        fenced.push(true)
      }
      continue
    }
    fenced.push(true)
    const marker = parseFenceMarker(line)
    if (
      marker !== undefined
      && marker.character === open.character
      && marker.length >= open.length
      && marker.info.trim() === ''
    ) {
      open = undefined
    }
  }
  return fenced
}

/** The trailing body paragraph that can carry trailers. */
interface FooterRange {
  readonly start: number
  readonly end: number
}

/**
 * Find the trailing footer paragraph from the end of the body. A footer is the
 * last non-empty paragraph, and it is a footer only when that paragraph names
 * at least one trailer. Prose after the last trailer therefore stays in the
 * checked body instead of being exempted by an earlier `Word:` line.
 */
function footerRange(body: readonly string[], fenced: readonly boolean[]): FooterRange | undefined {
  let end = body.length - 1
  while (end >= 0 && carriageReturn(body[end] ?? '').trim() === '') end -= 1
  if (end < 0) return undefined
  let start = end
  let sawTrailer = false
  while (start >= 0) {
    const text = carriageReturn(body[start] ?? '')
    if (text.trim() === '') break
    if (fenced[start] !== true && isTrailer(text)) sawTrailer = true
    start -= 1
  }
  start += 1
  return sawTrailer ? { start, end } : undefined
}

/** True when the line is a trailer inside the trailing footer, not body prose. */
function isFooterTrailer(
  body: readonly string[],
  fenced: readonly boolean[],
  footer: FooterRange | undefined,
  index: number,
): boolean {
  return footer !== undefined
    && index >= footer.start
    && index <= footer.end
    && fenced[index] !== true
    && isTrailer(body[index] ?? '')
}

/** True when the trailing footer carries a `BREAKING CHANGE:` line. */
function breakingChangeFooter(
  body: readonly string[],
  fenced: readonly boolean[],
  footer: FooterRange | undefined,
): boolean {
  if (footer === undefined) return false
  for (let index = footer.start; index <= footer.end; index += 1) {
    if (fenced[index] !== true && isBreakingChange(body[index] ?? '')) return true
  }
  return false
}

/**
 * Every reason the subject violates the rules; empty when it is acceptable.
 * Each failing rule reports itself, so one subject can name several problems.
 */
function subjectProblems(subject: string): string[] {
  const problems: string[] = []
  if (subject.trim() === '') return ['the subject line is empty']
  if (subject.trim() !== subject) problems.push('the subject line has leading or trailing whitespace')

  const match = SUBJECT.exec(subject)
  if (!match) return [...problems, 'the subject is not a Conventional Commits header: <type>[(scope)][!]: <description>']

  const [, type, scope, , description] = match
  const text = description ?? ''
  if (!TYPES.includes(type ?? '')) problems.push(`"${type ?? ''}" is not a valid type (${TYPES.join(', ')})`)
  if (scope !== undefined && !SCOPE.test(scope)) problems.push(`"${scope}" is not a kebab-case scope`)
  if (text.trim() === '') problems.push('the description after the type is empty')
  if (subject.length > SUBJECT_LIMIT) {
    problems.push(`the subject is ${subject.length} characters, over the ${SUBJECT_LIMIT} limit`)
  }
  if (text.endsWith('.')) problems.push('the subject ends with a period')
  if (UPPER_CASE_DESCRIPTION.test(text)) problems.push('the description starts with an upper-case letter')
  return problems
}

/** Every reason the body violates the rules; empty when the body is acceptable. */
function bodyProblems(lines: string[]): string[] {
  const blank = lines.findIndex((line) => line.trim() === '')
  if (blank === -1) {
    // More than the subject line with no separating blank line: the body (or a
    // footer) is glued to the subject.
    return lines.length > 1 ? ['the body is not separated from the subject by a blank line'] : []
  }

  const problems: string[] = []
  const rest = lines.slice(blank + 1)
  if (rest.length > 0 && (rest[0] ?? '').trim() === '') {
    problems.push('the body is separated from the subject by more than one blank line')
  }

  const body = bodyLines(lines)
  const fenced = scanMarkdownFences(body)
  const footer = footerRange(body, fenced)
  for (const [index, line] of body.entries()) {
    const text = carriageReturn(line)
    if (fenced[index] === true) continue
    if (isFooterTrailer(body, fenced, footer, index)) continue
    if (URL.test(text)) continue
    if ([...text].length > BODY_LIMIT) {
      problems.push(`a body line is ${[...text].length} columns, over the ${BODY_LIMIT} limit`)
      break
    }
  }
  return problems
}

/**
 * Check one commit message. The return value lists every violation in English;
 * an empty array means the message is acceptable. Merge commits are not exempt:
 * their conventional subject is checked like any other.
 */
export function validateMessage(message: string): string[] {
  const lines = message.split('\n').map(carriageReturn)
  const problems: string[] = []

  const subject = lines[0] ?? ''
  problems.push(...subjectProblems(subject), ...bodyProblems(lines))

  const body = bodyLines(lines)
  const fenced = scanMarkdownFences(body)
  const footer = footerRange(body, fenced)
  const header = SUBJECT.exec(subject)
  const marker = header?.[3] === '!'
  const breaking = breakingChangeFooter(body, fenced, footer)
  if (marker && !breaking) {
    problems.push('the "!" marker needs a "BREAKING CHANGE:" footer')
  } else if (breaking && !marker) {
    problems.push('a "BREAKING CHANGE:" footer needs the "!" marker on the subject')
  }
  return problems
}

/** Run git with the repository's quoting rules, and return stdout on success. */
function runGit(args: string[]): { status: number; stdout: string; stderr: string } {
  const result = spawnSync(
    'git',
    ['-c', 'core.quotepath=false', ...args],
    { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
  )
  if (result.error) {
    return { status: 1, stdout: '', stderr: String(result.error.message) }
  }
  return { status: result.status ?? 1, stdout: result.stdout ?? '', stderr: result.stderr ?? '' }
}

/**
 * What a run should check. A bare ref is one commit, because `git log <ref>`
 * would otherwise walk every ancestor of it; `--all` deliberately wants that
 * walk.
 */
interface Selection {
  readonly range: string
  readonly single: boolean
  /** True when `--ci` is resolving a new-branch push against the default branch. */
  readonly newBranch?: boolean
  /** The pushed branch name, when the event environment names it. */
  readonly branchName?: string
  /** The repository default branch, normalized for an empty-range decision. */
  readonly defaultBranch?: string
}

/** Extract a branch name from a full Git ref exposed by CI. */
function branchFromRef(value: string | undefined): string | undefined {
  const trimmed = (value ?? '').trim()
  if (trimmed === '') return undefined
  return trimmed.startsWith('refs/heads/') ? trimmed.slice('refs/heads/'.length) : trimmed
}

/** The event fields `--ci` reads from the GitHub Actions environment. */
function eventFromEnvironment(): CommitEvent {
  const branchName = (process.env.BRANCH_NAME ?? '').trim()
    || (process.env.GITHUB_REF_NAME ?? '').trim()
    || branchFromRef(process.env.GITHUB_REF)
  return {
    eventName: process.env.EVENT_NAME,
    baseSha: process.env.BASE_SHA,
    headSha: process.env.HEAD_SHA,
    beforeSha: process.env.BEFORE_SHA,
    defaultBranch: process.env.DEFAULT_BRANCH,
    branchName,
  }
}

/** The selection a run should check, or null when an argument is unusable. */
function selectionFromArguments(args: string[]): Selection | null {
  const [first, ...rest] = args
  if (first === undefined) {
    return runGit(['rev-parse', '--verify', '--quiet', 'HEAD^']).status === 0
      ? { range: 'HEAD~1..HEAD', single: false }
      : { range: 'HEAD', single: true }
  }
  if (rest.length > 0) return null
  if (first === '--all') return { range: 'HEAD', single: false }
  if (first === '--ci') {
    const event = eventFromEnvironment()
    const range = resolveRange(event)
    return {
      range,
      single: !range.includes('..'),
      newBranch: isNewBranchPush(event),
      branchName: event.branchName?.trim(),
      defaultBranch: (event.defaultBranch ?? '').trim() || DEFAULT_BRANCH,
    }
  }
  return first.startsWith('-') ? null : { range: first, single: !first.includes('..') }
}

/** True when the ref names a commit object this clone can read. */
function commitExists(ref: string): boolean {
  return runGit(['cat-file', '-e', `${ref}^{commit}`]).status === 0
}

/** The number of commits a range carries, or undefined when git cannot count it. */
function rangeCommitCount(range: string): number | undefined {
  const result = runGit(['rev-list', '--count', range])
  if (result.status !== 0) return undefined
  const count = Number(result.stdout.trim())
  return Number.isInteger(count) && count >= 0 ? count : undefined
}

/** The branch HEAD currently names, or undefined for a detached HEAD. */
function currentBranch(): string | undefined {
  const result = runGit(['symbolic-ref', '--short', '--quiet', 'HEAD'])
  return result.status === 0 ? result.stdout.trim() || undefined : undefined
}

/** The default branch ref to try, preferring the remote-tracking form in CI. */
function defaultBranchCandidates(branch: string): string[] {
  return branch.startsWith('origin/')
    ? [branch, branch.slice('origin/'.length)]
    : [branch, `origin/${branch}`]
}

function main(): void {
  let selection = selectionFromArguments(process.argv.slice(2))
  if (selection === null) {
    console.error('usage: node scripts/check-commit-messages.ts [<range> | --all | --ci]')
    process.exit(2)
  }

  // A force-push, or a clone that fetched only the pushed tip, can leave the
  // base of the range out of this repository. `git log` then rejects the whole
  // range, which would fail the job over a commit that is fine; check the tip
  // alone instead and say so.
  const { base, tip } = rangeEndpoints(selection.range)
  // `rev-parse --verify` accepts a well-formed object name it cannot read, so
  // ask for the commit object itself.
  if (base !== undefined && !commitExists(base)) {
    if (selection.newBranch) {
      const resolved = defaultBranchCandidates(base).find(commitExists)
      if (resolved === undefined) {
        console.error(
          `check-commit-messages: cannot resolve default branch ${base} for a new-branch push; ` +
            'fetch that branch so every added commit can be checked',
        )
        process.exit(2)
      }
      selection = { range: `${resolved}..${tip}`, single: false, newBranch: true }
    } else {
      console.warn(`check-commit-messages: ${base} is not in this clone, so only ${tip} is checked`)
      selection = { range: tip, single: !tip.includes('..') }
    }
  }

  // A new-branch push can resolve to an empty range. If the pushed branch is
  // the default branch itself (first push or recreation), audit all history.
  // If it is another branch with no commits of its own, there is nothing to
  // check and auditing the default history would be a false failure.
  if (selection.newBranch && rangeCommitCount(selection.range) === 0) {
    const endpoints = rangeEndpoints(selection.range)
    const branchName = selection.branchName || currentBranch()
    if (emptyNewBranchPolicy(branchName, selection.defaultBranch) === 'no-commits') {
      console.log('check-commit-messages: OK - 0 commit(s)')
      return
    }
    console.warn(
      `check-commit-messages: ${selection.range} is empty, so every commit reachable from ${endpoints.tip} is checked`,
    )
    selection = { range: endpoints.tip, single: false, newBranch: true, branchName, defaultBranch: selection.defaultBranch }
  }

  const logArgs = ['log', `--format=${LOG_FORMAT}`]
  if (selection.single) logArgs.push('-1')
  logArgs.push(selection.range)
  const log = runGit(logArgs)
  if (log.status !== 0) {
    console.error(`check-commit-messages: cannot read ${selection.range}\n  ${log.stderr.trim()}`)
    process.exit(2)
  }

  const commits = log.stdout
    .split(RECORD_SEPARATOR)
    .filter((record) => record.trim().length > 0)
    .map((record) => {
      const [shortField, ...rest] = record.split(FIELD_SEPARATOR)
      const message = rest.join(FIELD_SEPARATOR)
      return { short: (shortField ?? '').trim(), subject: (message.split('\n')[0] ?? '').trim(), message }
    })

  const failures: string[] = []
  let problemCount = 0
  for (const commit of commits) {
    const problems = validateMessage(commit.message)
    problemCount += problems.length
    for (const problem of problems) {
      failures.push(`${commit.short}: ${problem}`, `  subject: ${commit.subject}`)
    }
  }

  if (problemCount > 0) {
    console.error(`check-commit-messages: ${problemCount} problem(s) in ${commits.length} commit(s)\n`)
    for (const failure of failures) console.error(`  ${failure}`)
    process.exit(1)
  }
  console.log(`check-commit-messages: OK - ${commits.length} commit(s)`)
}

// Importing this module for its pure functions must not run the CLI.
if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main()
}
