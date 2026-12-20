/**
 * Reusable checks for `scripts/verify-skills.ts`.
 *
 * The CLI drives the real provider; these functions can also be called with a
 * temporary root, a synthetic candidate list, or a parsed manifest. No function
 * here prints or exits.
 *
 * @module scripts/lib/verify-skills-core
 */
import { lstat, readFile, realpath } from 'node:fs/promises'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'

import { compareManifest, type GeneratedManifest } from './generated-manifest.ts'
import {
  blankFencedText,
  decodeLinkTarget,
  extractInlineLinks
} from './markdown-fences.ts'
import {
  ILLUSTRATIVE_PATHS,
  decodeTextBuffer,
  isTextBuffer,
  readTreeSnapshot
} from './skill-tree.ts'

export { decodeLinkTarget } from './markdown-fences.ts'
export type { LinkTarget } from './markdown-fences.ts'

/** The SDK name rule; mirrors `SKILL_NAME` in `@deepseek-ai/dsh-skill`. */
export const SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

/** A skill body is always `skills/<name>/SKILL.md`, never nested deeper. */
export const SKILL_FILE = /^[^/]+\/SKILL\.md$/

/** Upstream's `tests/skill-size` ceiling, measured in bytes. */
export const SKILL_SIZE_LIMIT = 20000

/** Upstream's `tests/skill-layout` dev material, which must not ship in a skill. */
export const DEV_FILES = /^(?:CREATION-LOG\.md|test-.*\.md)$/

function normalize(value: string): string {
  return process.platform === 'win32' ? value.toLowerCase() : value
}

function isInside(root: string, target: string): boolean {
  const realRoot = normalize(resolve(root))
  const realTarget = normalize(resolve(target))
  return realTarget === realRoot || realTarget.startsWith(realRoot + sep)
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

export interface CandidateProblemOptions {
  readonly root: string
  readonly candidates: readonly any[]
  readonly get: (candidate: any) => Promise<any>
  readonly registeredProviderName?: string
}

export interface CandidateProblemResult {
  readonly problems: string[]
  readonly seen: Set<string>
  readonly skills: string[]
}

function relativeToSkills(root: string, absolute: string): string | null {
  const target = resolve(absolute)
  if (!isInside(root, target)) return null
  return relative(resolve(root), target).split(sep).join('/')
}

/**
 * Validate candidate shape and the real files a candidate and its definition
 * point at. A lexical `skills/<name>/SKILL.md` is not enough: the file must
 * exist as a regular file, and `resourceBase.path` must be that skill's actual
 * directory under the root.
 */
export async function collectCandidateProblems(
  options: CandidateProblemOptions
): Promise<CandidateProblemResult> {
  const problems: string[] = []
  const fail = (message: string): void => {
    problems.push(message)
  }
  const root = resolve(options.root)
  const realRoot = (await realpathOrNull(root)) ?? root
  const seen = new Set<string>()
  const providerLabels = new Set<string>()

  for (const candidate of options.candidates) {
    const name = typeof candidate?.name === 'string' ? candidate.name : '(unnamed)'
    let directoryName: string | null = null

    if (typeof candidate?.name !== 'string' || !SKILL_NAME.test(candidate.name)) {
      fail(`list() returned an invalid skill name: ${JSON.stringify(candidate?.name)}`)
    } else if (seen.has(`${candidate.name}/SKILL.md`)) {
      fail(`duplicate skill name: ${candidate.name}`)
    }

    if (typeof candidate?.description !== 'string' || candidate.description.length === 0) {
      fail(`${name}: empty description`)
    }
    if (typeof candidate?.provider !== 'string' || candidate.provider.length === 0) {
      fail(`${name}: candidate.provider is not a non-empty string`)
    } else {
      providerLabels.add(candidate.provider)
    }
    if (typeof candidate?.rank !== 'number' || !Number.isFinite(candidate.rank)) {
      fail(`${name}: candidate.rank is not a finite number`)
    }

    if (typeof candidate?.path !== 'string') {
      fail(`${name}: candidate.path is not a string`)
    } else {
      const rel = relativeToSkills(root, candidate.path)
      if (rel === null || !SKILL_FILE.test(rel)) {
        fail(`${name}: candidate.path is not skills/<name>/SKILL.md: ${candidate.path}`)
      } else {
        const dirName = rel.slice(0, -'/SKILL.md'.length)
        directoryName = dirName
        if (candidate.name !== dirName) fail(`${dirName}: frontmatter name "${candidate.name}" != directory name`)
        seen.add(rel)

        const expectedPath = join(realRoot, dirName, 'SKILL.md')
        const candidateInfo = await lstatOrNull(resolve(candidate.path))
        const expectedInfo = await lstatOrNull(expectedPath)
        if (candidateInfo === null || !candidateInfo.isFile() || candidateInfo.isSymbolicLink()) {
          fail(`${name}: candidate.path is not an existing regular file: ${candidate.path}`)
        } else if (expectedInfo === null || !expectedInfo.isFile() || expectedInfo.isSymbolicLink()) {
          fail(`${name}: expected skill file does not exist as a regular file: ${expectedPath}`)
        } else {
          const [actualReal, expectedReal] = await Promise.all([
            realpathOrNull(resolve(candidate.path)),
            realpathOrNull(expectedPath)
          ])
          if (actualReal === null || expectedReal === null || normalize(actualReal) !== normalize(expectedReal)) {
            fail(`${name}: candidate.path does not resolve to skills/${dirName}/SKILL.md`)
          }
        }
      }
    }

    let definition: any
    try {
      definition = await options.get(candidate)
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      fail(`${name}: provider.get() threw: ${reason}`)
      continue
    }
    if (!definition) {
      fail(`${name}: provider.get() returned nothing`)
      continue
    }
    if (typeof definition.content !== 'string' || definition.content.trim().length === 0) {
      fail(`${name}: empty body`)
    }
    if (definition.resourceBase?.kind !== 'directory') {
      fail(`${name}: no directory resourceBase`)
    } else if (typeof definition.resourceBase.path !== 'string') {
      fail(`${name}: resourceBase.path is not a string`)
    } else if (directoryName !== null) {
      const expectedDirectory = join(realRoot, directoryName)
      const resourcePath = resolve(definition.resourceBase.path)
      const resourceInfo = await lstatOrNull(resourcePath)
      const [actualReal, expectedReal] = await Promise.all([
        realpathOrNull(resourcePath),
        realpathOrNull(expectedDirectory)
      ])
      if (!isInside(realRoot, actualReal ?? resourcePath)) {
        fail(`${name}: resourceBase.path is not under the skills root: ${definition.resourceBase.path}`)
      } else if (resourceInfo === null || !resourceInfo.isDirectory() || resourceInfo.isSymbolicLink()) {
        fail(`${name}: resourceBase.path is not an existing directory: ${definition.resourceBase.path}`)
      } else if (
        actualReal === null ||
        expectedReal === null ||
        normalize(actualReal) !== normalize(expectedReal)
      ) {
        fail(`${name}: resourceBase.path is not skills/${directoryName}: ${definition.resourceBase.path}`)
      }
    }
  }

  if (providerLabels.size > 1) {
    fail(`candidates disagree about their provider label: ${[...providerLabels].join(', ')}`)
  } else if (options.registeredProviderName !== undefined) {
    for (const label of providerLabels) {
      if (label !== options.registeredProviderName) {
        fail(`candidate provider label "${label}" != registered provider name "${options.registeredProviderName}"`)
      }
    }
  }

  return { problems, seen, skills: [...seen].sort() }
}

/**
 * Map every line inside a fence to an empty line so examples are not linted.
 * Kept as a named export for callers that used the verifier helper directly.
 */
export function blankFences(text: string): string {
  return blankFencedText(text)
}

interface ResolvedReference {
  readonly path?: string
  readonly escaped?: boolean
}

async function resolveRelative(
  root: string,
  realRoot: string,
  fileRel: string,
  target: string
): Promise<ResolvedReference> {
  const file = join(root, ...fileRel.split('/'))
  const skillDir = fileRel.split('/')[0] ?? ''
  const skillRoot = join(root, skillDir)
  let escaped = false
  for (const candidate of new Set([resolve(dirname(file), target), resolve(skillRoot, target)])) {
    const info = await lstatOrNull(candidate)
    if (info === null) continue
    const real = await realpathOrNull(candidate)
    if (real === null) continue
    const realInfo = await lstatOrNull(real)
    if (realInfo === null || !realInfo.isFile()) continue
    if (!isInside(realRoot, real)) {
      escaped = true
      continue
    }
    return { path: real }
  }
  return escaped ? { escaped: true } : {}
}

function uniqueBasename(allPaths: readonly string[], rel: string, target: string): { path?: string; ambiguous?: string[] } {
  const matches = allPaths.filter((path) => path !== rel && basename(path) === basename(target))
  if (matches.length === 1) return { path: matches[0] }
  if (matches.length > 1) return { ambiguous: matches }
  return {}
}

export interface DiskProblemOptions {
  readonly root: string
  readonly manifest?: GeneratedManifest | null
}

export interface DiskProblemResult {
  readonly problems: string[]
  readonly files: Map<string, Buffer>
}

/**
 * Validate the tree on disk: names, dev files, size ceiling, namespaces, links,
 * helper paths, and optional manifest drift.
 */
export async function collectDiskProblems(options: DiskProblemOptions): Promise<DiskProblemResult> {
  const problems: string[] = []
  const fail = (message: string): void => {
    problems.push(message)
  }
  const root = resolve(options.root)
  let files: Map<string, Buffer>
  try {
    files = await readTreeSnapshot(root)
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error))
    return { problems, files: new Map() }
  }
  const realRoot = (await realpathOrNull(root)) ?? root
  const allPaths = [...files.keys()].sort()

  for (const rel of allPaths) {
    const name = basename(rel)
    if (DEV_FILES.test(name)) {
      fail(`${rel}: skill-development material ships in the installed tree (upstream keeps it under tests/)`)
    }
    if (!SKILL_FILE.test(rel)) continue
    const buffer = files.get(rel)
    if (buffer !== undefined && buffer.length >= SKILL_SIZE_LIMIT) {
      fail(
        `${rel} is ${buffer.length} bytes, at or over the ${SKILL_SIZE_LIMIT}-byte limit; ` +
          'move content the skill only needs sometimes into its references/ directory'
      )
    }
  }

  for (const rel of allPaths) {
    if (!/\.(md|markdown)$/i.test(rel)) continue
    const buffer = files.get(rel)
    if (buffer === undefined || !isTextBuffer(buffer)) continue
    const text = blankFencedText(decodeTextBuffer(buffer))
    const checkNamespace = !rel.startsWith('using-superpowers/references/')

    for (const [index, line] of text.split('\n').entries()) {
      if (checkNamespace && line.includes('superpowers:')) {
        fail(`${rel}:${index + 1}: upstream namespace prefix survived: ${line.trim().slice(0, 80)}`)
      }

      for (const link of extractInlineLinks(line)) {
        const raw = link.target
        const decoded = decodeLinkTarget(raw)
        if (decoded.error !== undefined) {
          fail(`${rel}:${index + 1}: ${decoded.error}`)
          continue
        }
        if (decoded.path === undefined) continue
        const resolved = await resolveRelative(root, realRoot, rel, decoded.path)
        if (resolved.escaped === true) {
          fail(`${rel}:${index + 1}: link target escapes the skills root: ${raw}`)
        } else if (resolved.path === undefined) {
          fail(`${rel}:${index + 1}: link target does not ship: ${raw}`)
        }
      }

      for (const match of line.matchAll(/`((?:\.\.\/)*(?:scripts|references)\/[A-Za-z0-9._%#?/-]+)/g)) {
        const raw = match[1]
        if (raw === undefined) continue
        const decoded = decodeLinkTarget(raw)
        if (decoded.error !== undefined) {
          fail(`${rel}:${index + 1}: ${decoded.error}`)
          continue
        }
        if (decoded.path === undefined) continue
        if (ILLUSTRATIVE_PATHS.has(decoded.path)) continue
        const resolved = await resolveRelative(root, realRoot, rel, decoded.path)
        if (resolved.escaped === true) {
          fail(`${rel}:${index + 1}: referenced path escapes the skills root: ${raw}`)
          continue
        }
        if (resolved.path !== undefined) continue
        const fallback = uniqueBasename(allPaths, rel, decoded.path)
        if (fallback.path !== undefined) continue
        if (fallback.ambiguous !== undefined) {
          fail(`${rel}:${index + 1}: referenced path is ambiguous (${fallback.ambiguous.length} matches): ${raw}`)
        } else {
          fail(`${rel}:${index + 1}: referenced path does not ship: ${raw}`)
        }
      }
    }
  }

  if (options.manifest !== undefined && options.manifest !== null) {
    for (const problem of compareManifest(options.manifest, files).problems) fail(problem)
  }

  return { problems, files }
}

export interface VerificationOptions extends CandidateProblemOptions {
  readonly manifest?: GeneratedManifest | null
}

export interface VerificationResult {
  readonly problems: string[]
  readonly candidates: number
  readonly files: number
  readonly skills: string[]
}

/** Run candidate and disk checks, including the provider/list coverage rule. */
export async function collectVerificationProblems(options: VerificationOptions): Promise<VerificationResult> {
  const candidateResult = await collectCandidateProblems(options)
  const disk = await collectDiskProblems({ root: options.root, manifest: options.manifest })
  const problems = [...candidateResult.problems, ...disk.problems]
  for (const rel of [...disk.files.keys()].sort()) {
    if (SKILL_FILE.test(rel) && !candidateResult.seen.has(rel)) {
      problems.push(`provider.list() did not return ${rel}`)
    }
  }
  for (const rel of candidateResult.seen) {
    if (!SKILL_FILE.test(rel)) {
      problems.push(`provider.list() returned a path outside skills/<name>/SKILL.md: ${rel}`)
    }
  }
  return {
    problems: [...new Set(problems)],
    candidates: options.candidates.length,
    files: disk.files.size,
    skills: candidateResult.skills
  }
}

/** Read a skill body through the provider-independent disk helpers. */
export async function readSkillText(root: string, rel: string): Promise<string> {
  return readFile(join(root, ...rel.split('/')), 'utf8')
}
