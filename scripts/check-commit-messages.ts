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
 * EVENT_NAME, BASE_SHA, HEAD_SHA, and BEFORE_SHA. A `pull_request` event checks
 * BASE_SHA..HEAD_SHA; a `push` event checks BEFORE_SHA..HEAD_SHA, and a branch
 * whose BEFORE_SHA is empty or all zeros (a new branch) checks HEAD_SHA alone;
 * any other event checks HEAD_SHA alone. A selection with no `..` is one commit,
 * not every ancestor of it, which is what `git log <commit>` would walk.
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

/** `Refs:` and `Co-authored-by:` are trailers, not body prose. */
const TRAILER = /^[A-Za-z-]+: /

/** A body line that carries a URL is not prose the 72-column rule applies to. */
const URL = /https?:\/\/|www\./

/** An opening or closing code fence, which keeps its content out of the rules. */
const FENCE = /^\s*(?:```|~~~)/

/** The maximum subject length and body column, from CONTRIBUTING.md. */
const SUBJECT_LIMIT = 72
const BODY_LIMIT = 72

/** The breaking-change footer, in both spellings Conventional Commits allows. */
const BREAKING_TOKENS = ['BREAKING CHANGE', 'BREAKING-CHANGE']

/** A description in English starts lower case, so an ASCII capital is a mistake. */
const UPPER_CASE_DESCRIPTION = /^[A-Z]/

/** True when a line belongs to the footer rather than the body prose. */
function isTrailer(line: string): boolean {
  return TRAILER.test(carriageReturn(line))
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
 * and any other event falls back to the single commit a run is about.
 */
export function resolveRange(event: CommitEvent): string {
  const eventName = (event.eventName ?? '').trim()
  const head = refOrHead(event.headSha)
  if (eventName === 'pull_request') return `${refOrHead(event.baseSha)}..${head}`
  if (eventName === 'push') {
    return isZeroSha(event.beforeSha) ? head : `${refOrHead(event.beforeSha)}..${head}`
  }
  return head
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

/** The index of the first footer line, or -1 when the body carries no footer. */
function trailerStart(body: string[]): number {
  return body.findIndex((line) => isTrailer(line))
}

/**
 * True when the message carries a `BREAKING CHANGE:` footer. The footer is the
 * last part of the body, but a token found anywhere there is accepted, because
 * a mis-placed footer is still an explicit breaking-change declaration.
 */
function breakingChangeFooter(body: string[]): boolean {
  return body.some((line) => isBreakingChange(line))
}

/** True when a body line is part of the footer rather than prose. */
function inFooter(body: string[], index: number): boolean {
  const start = trailerStart(body)
  return start !== -1 && index >= start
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
  let fenced = false
  for (const [index, line] of body.entries()) {
    const text = carriageReturn(line)
    if (FENCE.test(text)) {
      fenced = !fenced
      continue
    }
    if (fenced || inFooter(body, index) || URL.test(text)) continue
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
  const header = SUBJECT.exec(subject)
  const marker = header?.[3] === '!'
  const footer = breakingChangeFooter(body)
  if (marker && !footer) {
    problems.push('the "!" marker needs a "BREAKING CHANGE:" footer')
  } else if (footer && !marker) {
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
    const range = resolveRange({
      eventName: process.env.EVENT_NAME,
      baseSha: process.env.BASE_SHA,
      headSha: process.env.HEAD_SHA,
      beforeSha: process.env.BEFORE_SHA,
    })
    return { range, single: !range.includes('..') }
  }
  return first.startsWith('-') ? null : { range: first, single: !first.includes('..') }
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
  if (base !== undefined && runGit(['cat-file', '-e', `${base}^{commit}`]).status !== 0) {
    console.warn(`check-commit-messages: ${base} is not in this clone, so only ${tip} is checked`)
    selection = { range: tip, single: !tip.includes('..') }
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
      const [short, ...rest] = record.split(FIELD_SEPARATOR)
      const message = rest.join(FIELD_SEPARATOR)
      return { short: short ?? '', subject: (message.split('\n')[0] ?? '').trim(), message }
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
