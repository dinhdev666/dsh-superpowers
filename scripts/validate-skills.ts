#!/usr/bin/env node
/**
 * Validate a custom skill root before DSH loads it.
 *
 *   node scripts/validate-skills.ts <dir> [--json]
 *
 * The check is standalone: it reads the directory, parses each skill with the
 * same frontmatter parser the provider uses, and never starts DSH. It accepts
 * both layouts DSH supports in a custom root: a directory holding `SKILL.md`
 * and a flat `*.md` skill file. Entry classification uses `lstat`/`stat`, so a
 * symbolic link to a directory or Markdown file is validated like a real entry;
 * broken links and special files are reported.
 *
 * Checks:
 *   1. Every skill entry has readable, valid frontmatter.
 *   2. Skill names are unique across the root.
 *   3. A directory name or flat file name agrees with the frontmatter name.
 *   4. A `SKILL.md` stays under the 20000-byte ceiling.
 *   5. Every relative Markdown link target resolves inside the real skill root
 *      or the real skill directory. Links in referenced Markdown files under a
 *      skill directory are checked too.
 *   6. A valid `using-superpowers` bootstrap skill is present.
 *
 * `--json` writes one deterministic report to stdout:
 *
 *   {
 *     "version": 1,
 *     "ok": boolean,
 *     "root": string,
 *     "checked": number,
 *     "skills": string[],
 *     "problems": [{ "code", "file", "line", "message" }]
 *   }
 *
 * Problems are sorted by file, line, code and message. `file` is relative to
 * the root using forward slashes; `line` is null for file-level problems.
 * Exit status is 0 when every check passes, 1 when a skill has a problem, and
 * 2 for a usage error.
 *
 * @module scripts/validate-skills
 */
import { lstat, readdir, readFile, realpath, stat } from 'node:fs/promises'
import { dirname, join, resolve, sep } from 'node:path'

import { parseSkillDocument } from '../src/frontmatter.ts'

import { decodeLinkTarget, extractInlineLinks, scanMarkdownFences } from './lib/markdown-fences.ts'

const SKILL_SIZE_LIMIT = 20000
const BOOTSTRAP_SKILL = 'using-superpowers'
const SKILL_FILE = 'SKILL.md'
const USAGE = 'Usage: node scripts/validate-skills.ts <dir> [--json]'

interface ValidationProblem {
  readonly code: string
  readonly file: string
  readonly line: number | null
  readonly message: string
}

interface ValidationReport {
  readonly version: 1
  readonly ok: boolean
  readonly root: string
  readonly checked: number
  readonly skills: readonly string[]
  readonly problems: readonly ValidationProblem[]
}

interface SkillFileValidation {
  readonly path: string
  readonly displayFile: string
  readonly displayRoot: string
  readonly skillDirectory: string
  readonly allowedRoots: readonly string[]
  readonly expectedName: string
  readonly directoryLayout: boolean
}

interface ResolvedLink {
  readonly path?: string
  readonly escaped?: boolean
}

const args = process.argv.slice(2)
let json = false
const positional: string[] = []
for (const arg of args) {
  if (arg === '--json') {
    json = true
  } else if (arg === '--help' || arg === '-h') {
    console.log(USAGE)
    process.exit(0)
  } else if (arg.startsWith('-')) {
    console.error(USAGE)
    process.exit(2)
  } else {
    positional.push(arg)
  }
}
if (positional.length !== 1) {
  console.error(USAGE)
  process.exit(2)
}

const root = resolve(positional[0] as string)
const problems: ValidationProblem[] = []
const validNames = new Set<string>()
const seenNames = new Map<string, string>()
let checked = 0
let bootstrapValid = false

function problem(
  code: string,
  file: string,
  line: number | null,
  message: string,
): ValidationProblem {
  return { code, file, line, message }
}

function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function compareCodePoints(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

function compareProblems(left: ValidationProblem, right: ValidationProblem): number {
  if (left.file !== right.file) return left.file < right.file ? -1 : 1
  const leftLine = left.line ?? 0
  const rightLine = right.line ?? 0
  if (leftLine !== rightLine) return leftLine - rightLine
  if (left.code !== right.code) return left.code < right.code ? -1 : 1
  return left.message < right.message ? -1 : left.message > right.message ? 1 : 0
}

function normalizePath(value: string): string {
  return process.platform === 'win32' ? value.toLowerCase() : value
}

function isInside(directory: string, target: string): boolean {
  const base = normalizePath(resolve(directory))
  const candidate = normalizePath(resolve(target))
  return candidate === base || candidate.startsWith(base + sep)
}

function isInsideAny(directories: readonly string[], target: string): boolean {
  return directories.some((directory) => isInside(directory, target))
}

async function lstatOrNull(path: string): Promise<Awaited<ReturnType<typeof lstat>> | null> {
  try {
    return await lstat(path)
  } catch {
    return null
  }
}

async function realpathOrNull(path: string): Promise<string | null> {
  try {
    return await realpath(path)
  } catch {
    return null
  }
}

function isMarkdownEntry(name: string): boolean {
  return name.toLowerCase().endsWith('.md')
}

function expectedFlatName(name: string): string {
  return name.slice(0, -'.md'.length)
}

/** The frontmatter reason carries a 1-based block line; map it to the file. */
function fileLine(reason: string): number | null {
  const match = /frontmatter line (\d+):/.exec(reason)
  return match === null ? null : Number(match[1]) + 1
}

/** The 0-based line index just after the closing frontmatter fence. */
function bodyStart(text: string): number {
  const lines = text.replace(/^\uFEFF/, '').split('\n')
  if (lines[0]?.replace(/\r$/, '') !== '---') return 0
  for (let index = 1; index < lines.length; index += 1) {
    if (lines[index]?.replace(/\r$/, '') === '---') return index + 1
  }
  return 0
}

async function resolveContainedLink(
  fileDirectory: string,
  skillDirectory: string,
  target: string,
  allowedRoots: readonly string[],
): Promise<ResolvedLink> {
  const candidates = new Set([
    resolve(fileDirectory, target),
    resolve(skillDirectory, target),
  ])
  let escaped = false
  for (const candidate of candidates) {
    const real = await realpathOrNull(candidate)
    if (real === null) continue
    const info = await lstatOrNull(real)
    if (info === null) continue
    if (!isInsideAny(allowedRoots, real)) {
      escaped = true
      continue
    }
    return { path: real }
  }
  return escaped ? { escaped: true } : {}
}

async function checkLinksForFile(
  text: string,
  filePath: string,
  displayFile: string,
  skillDirectory: string,
  allowedRoots: readonly string[],
  bodyOnly: boolean,
): Promise<void> {
  const normalized = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n')
  const lines = normalized.split('\n')
  const fenced = scanMarkdownFences(lines)
  const start = bodyOnly ? bodyStart(normalized) : 0
  for (let index = start; index < lines.length; index += 1) {
    if (fenced[index] === true) continue
    const line = lines[index] ?? ''
    for (const link of extractInlineLinks(line)) {
      const raw = link.target
      const decoded = decodeLinkTarget(raw)
      if (decoded.error !== undefined) {
        problems.push(problem('invalid-link', displayFile, index + 1, decoded.error))
        continue
      }
      if (decoded.path === undefined) continue
      const resolved = await resolveContainedLink(
        dirname(filePath),
        skillDirectory,
        decoded.path,
        allowedRoots,
      )
      if (resolved.escaped === true) {
        problems.push(
          problem(
            'outside-link',
            displayFile,
            index + 1,
            `relative link target escapes the skill root: ${raw}`,
          ),
        )
      } else if (resolved.path === undefined) {
        problems.push(
          problem(
            'missing-link',
            displayFile,
            index + 1,
            `relative link target does not exist: ${raw}`,
          ),
        )
      }
    }
  }
}

interface MarkdownChild {
  readonly path: string
  readonly displayRel: string
}

/**
 * Find other Markdown files under a skill directory. Regular directories are
 * walked recursively; symbolic links below the skill root are skipped so a
 * cycle or an outside tree cannot make the doctor recurse forever.
 */
async function collectMarkdownChildren(
  directory: string,
  prefix: string,
  skillFilePath: string,
): Promise<MarkdownChild[]> {
  const found: MarkdownChild[] = []
  let names: string[]
  try {
    names = await readdir(directory)
  } catch {
    return found
  }
  names.sort(compareCodePoints)
  for (const name of names) {
    if (name.startsWith('.')) continue
    const full = join(directory, name)
    const info = await lstatOrNull(full)
    if (info === null || info.isSymbolicLink()) continue
    const displayRel = prefix.length === 0 ? name : `${prefix}/${name}`
    if (info.isDirectory()) {
      found.push(...(await collectMarkdownChildren(full, displayRel, skillFilePath)))
    } else if (info.isFile() && isMarkdownEntry(name) && normalizePath(full) !== normalizePath(skillFilePath)) {
      found.push({ path: full, displayRel })
    }
  }
  return found
}

async function validateSkillFile(entry: SkillFileValidation): Promise<void> {
  const file = entry.displayFile
  let info
  try {
    info = await stat(entry.path)
  } catch (error) {
    const code = typeof error === 'object' && error !== null && 'code' in error
      ? String((error as { code?: unknown }).code)
      : undefined
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      problems.push(problem('missing-skill-file', file, null, `missing ${SKILL_FILE}`))
    } else {
      problems.push(problem('unreadable-skill-file', file, null, reasonOf(error)))
    }
    return
  }
  if (!info.isFile()) {
    problems.push(problem('skill-file-not-regular', file, null, `${SKILL_FILE} is not a regular file`))
    return
  }
  if (info.size >= SKILL_SIZE_LIMIT) {
    problems.push(
      problem(
        'skill-too-large',
        file,
        null,
        `is ${info.size} bytes, at or over the ${SKILL_SIZE_LIMIT}-byte limit`,
      ),
    )
  }

  let text: string
  try {
    text = await readFile(entry.path, 'utf8')
  } catch (error) {
    problems.push(problem('unreadable-skill-file', file, null, reasonOf(error)))
    return
  }

  const parsed = parseSkillDocument(text)
  if (!parsed.ok) {
    problems.push(problem('invalid-frontmatter', file, fileLine(parsed.reason), parsed.reason))
    return
  }

  const name = parsed.frontmatter.name
  validNames.add(name)
  if (name !== entry.expectedName) {
    problems.push(
      problem(
        'name-mismatch',
        file,
        null,
        `frontmatter name "${name}" does not match the entry name "${entry.expectedName}"`,
      ),
    )
  }
  const firstFile = seenNames.get(name)
  if (firstFile !== undefined) {
    problems.push(
      problem(
        'duplicate-name',
        file,
        null,
        `duplicate skill name "${name}"; it is already defined by ${firstFile}`,
      ),
    )
  } else {
    seenNames.set(name, file)
  }
  if (name === BOOTSTRAP_SKILL) bootstrapValid = true

  await checkLinksForFile(
    text,
    entry.path,
    file,
    entry.skillDirectory,
    entry.allowedRoots,
    true,
  )

  if (!entry.directoryLayout) return
  const children = await collectMarkdownChildren(entry.skillDirectory, '', entry.path)
  for (const child of children) {
    let childText: string
    try {
      childText = await readFile(child.path, 'utf8')
    } catch (error) {
      problems.push(
        problem(
          'unreadable-markdown-file',
          `${entry.displayRoot}/${child.displayRel}`,
          null,
          reasonOf(error),
        ),
      )
      continue
    }
    await checkLinksForFile(
      childText,
      child.path,
      `${entry.displayRoot}/${child.displayRel}`,
      entry.skillDirectory,
      entry.allowedRoots,
      false,
    )
  }
}

async function resolveDirectoryEntry(
  entryName: string,
  resolvedDirectory: string,
  realRoot: string,
): Promise<void> {
  checked += 1
  await validateSkillFile({
    path: join(resolvedDirectory, SKILL_FILE),
    displayFile: `${entryName}/${SKILL_FILE}`,
    displayRoot: entryName,
    skillDirectory: resolvedDirectory,
    allowedRoots: [...new Set([realRoot, resolvedDirectory])],
    expectedName: entryName,
    directoryLayout: true,
  })
}

async function resolveFlatEntry(
  entryName: string,
  resolvedFile: string,
  realRoot: string,
): Promise<void> {
  checked += 1
  const fileDirectory = dirname(resolvedFile)
  await validateSkillFile({
    path: resolvedFile,
    displayFile: entryName,
    displayRoot: entryName,
    skillDirectory: fileDirectory,
    allowedRoots: [...new Set([realRoot, fileDirectory])],
    expectedName: expectedFlatName(entryName),
    directoryLayout: false,
  })
}

let entries: string[] | undefined
try {
  entries = await readdir(root)
} catch (error) {
  entries = undefined
  problems.push(problem('root-unreadable', '.', null, `cannot read skill root: ${reasonOf(error)}`))
}

if (entries !== undefined) {
  const realRoot = (await realpathOrNull(root)) ?? root
  entries.sort(compareCodePoints)
  for (const entryName of entries) {
    if (entryName.startsWith('.')) continue
    const entryPath = join(root, entryName)
    let info
    try {
      info = await lstat(entryPath)
    } catch (error) {
      problems.push(problem('unreadable-entry', entryName, null, reasonOf(error)))
      continue
    }

    if (info.isSymbolicLink()) {
      let resolved: string
      try {
        resolved = await realpath(entryPath)
      } catch (error) {
        problems.push(
          problem('broken-symlink', entryName, null, `unresolved symbolic link: ${reasonOf(error)}`),
        )
        continue
      }
      let targetInfo
      try {
        targetInfo = await stat(resolved)
      } catch (error) {
        problems.push(
          problem('broken-symlink', entryName, null, `unresolved symbolic link: ${reasonOf(error)}`),
        )
        continue
      }
      if (targetInfo.isDirectory()) {
        await resolveDirectoryEntry(entryName, resolved, realRoot)
      } else if (targetInfo.isFile() && isMarkdownEntry(entryName)) {
        await resolveFlatEntry(entryName, resolved, realRoot)
      } else if (!targetInfo.isFile()) {
        problems.push(
          problem(
            'special-entry',
            entryName,
            null,
            'symbolic link target is not a regular file or directory',
          ),
        )
      }
      continue
    }

    if (info.isDirectory()) {
      const resolved = (await realpathOrNull(entryPath)) ?? entryPath
      await resolveDirectoryEntry(entryName, resolved, realRoot)
    } else if (info.isFile() && isMarkdownEntry(entryName)) {
      const resolved = (await realpathOrNull(entryPath)) ?? entryPath
      await resolveFlatEntry(entryName, resolved, realRoot)
    } else if (info.isFile()) {
      // Runtime discovery ignores regular non-Markdown files in a skill root.
    } else {
      problems.push(
        problem('special-entry', entryName, null, 'entry is not a regular file or directory'),
      )
    }
  }
}

if (!bootstrapValid) {
  problems.push(
    problem(
      'missing-bootstrap',
      '.',
      null,
      `missing a valid ${BOOTSTRAP_SKILL} bootstrap skill ` +
        `(expected ${BOOTSTRAP_SKILL}/${SKILL_FILE} or ${BOOTSTRAP_SKILL}.md)`,
    ),
  )
}

problems.sort(compareProblems)
const report: ValidationReport = {
  version: 1,
  ok: problems.length === 0,
  root,
  checked,
  skills: [...validNames].sort(),
  problems,
}

if (json) {
  console.log(JSON.stringify(report, null, 2))
} else if (report.ok) {
  console.log(`validate-skills: OK - ${checked} skills in ${root}`)
  for (const name of report.skills) console.log(`  ${name}`)
} else {
  console.error(`validate-skills: ${problems.length} problem(s) in ${root}\n`)
  for (const entry of problems) {
    const location = entry.line === null ? entry.file : `${entry.file}:${entry.line}`
    console.error(`  - ${location}: ${entry.message}`)
  }
}

process.exitCode = report.ok ? 0 : 1
