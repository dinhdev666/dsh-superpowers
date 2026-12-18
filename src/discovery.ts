/**
 * Discovery and on-demand loading of the packaged `skills/` tree.
 *
 * One directory per skill, each holding a `SKILL.md`. `list()` reads only the
 * frontmatter so a catalog listing stays cheap; `get()` reads the winning
 * candidate again and returns its body.
 *
 * @module dsh-superpowers/discovery
 */

import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'

import { parseSkillDocument, type SkillFrontmatter } from './frontmatter.ts'
import {
  PACKAGED_SKILL_RANK,
  SKILL_SOURCE,
  type HostLogger,
  type SkillCandidate,
  type SkillProviderObservation,
  type SkillResourceBase,
  type SkillSummary,
} from './types.ts'

/** The file every skill directory must carry. */
const SKILL_FILE_NAME = 'SKILL.md'

/** A skill directory whose document has been read and validated. */
export interface SkillRecord {
  readonly frontmatter: SkillFrontmatter
  readonly directory: string
  readonly path: string
  readonly content: string
}

/** Locator this provider hands to `get()`. */
interface SkillLocator {
  readonly directory: string
  readonly path: string
}

export interface DiscoverOptions {
  /** Directory that holds the skill folders. */
  readonly root: string
  /** Provider name recorded on every candidate. */
  readonly provider: string
  readonly rank?: number | undefined
  readonly logger?: HostLogger | undefined
  readonly signal?: AbortSignal | undefined
}

/**
 * Read and validate one skill directory.
 * @param directory - absolute path to the skill folder.
 * @param logger - optional sink for rejection diagnostics.
 * @returns the parsed record, or `undefined` when it is absent or invalid.
 */
export async function readSkillDirectory(
  directory: string,
  logger?: HostLogger,
): Promise<SkillRecord | undefined> {
  const path = join(directory, SKILL_FILE_NAME)
  let text: string
  try {
    text = await readFile(path, 'utf8')
  } catch {
    return undefined
  }
  const parsed = parseSkillDocument(text)
  if (!parsed.ok) {
    logger?.warn(`dsh-superpowers: skill file ${path} ignored: ${parsed.reason}`)
    return undefined
  }
  return { frontmatter: parsed.frontmatter, directory, path, content: parsed.body }
}

/**
 * Discover every skill folder under `root`.
 * @returns candidates sorted by name, empty when the root is unreadable.
 */
export async function discoverSkills(options: DiscoverOptions): Promise<readonly SkillCandidate[]> {
  return (await discoverSkillsObservation(options)).candidates
}

/**
 * Discover skills and report whether the root was readable. DSH retries and
 * skips negative caching when `complete` is false, so an unreadable configured
 * root must not masquerade as a confirmed empty catalog.
 */
export async function discoverSkillsObservation(
  options: DiscoverOptions,
): Promise<SkillProviderObservation> {
  const { root, provider, logger, signal } = options
  const rank = options.rank ?? PACKAGED_SKILL_RANK
  let entries
  try {
    entries = await readdir(root, { withFileTypes: true })
  } catch {
    logger?.warn(`dsh-superpowers: skill root ${root} is unreadable; no skills discovered`)
    return { candidates: [], complete: false }
  }
  const candidates: SkillCandidate[] = []
  for (const entry of entries) {
    if (signal?.aborted === true) return { candidates, complete: false }
    if (!entry.isDirectory()) continue
    const directory = join(root, entry.name)
    const record = await readSkillDirectory(directory, logger)
    if (record === undefined) continue
    candidates.push(toCandidate(record, provider, rank))
  }
  return {
    candidates: candidates.sort((left, right) => left.name.localeCompare(right.name)),
    complete: true,
  }
}

/** Build the catalog entry for one record. */
function toCandidate(
  record: SkillRecord,
  provider: string,
  rank: number,
): SkillCandidate {
  return {
    ...toSummary(record, provider),
    rank,
    locator: { directory: record.directory, path: record.path } satisfies SkillLocator,
  }
}

/**
 * Build the catalog fields a candidate and a loaded definition share, so both
 * paths describe the same skill identically.
 * @param record - the validated skill directory.
 * @param provider - provider name recorded on the summary.
 */
export function toSummary(
  record: SkillRecord,
  provider: string,
): SkillSummary & { readonly metadata?: Readonly<Record<string, unknown>> } {
  const { frontmatter } = record
  return {
    name: frontmatter.name,
    description: frontmatter.description,
    ...(frontmatter.whenToUse === undefined ? {} : { whenToUse: frontmatter.whenToUse }),
    invocation: frontmatter.invocation,
    source: SKILL_SOURCE,
    provider,
    resourceBase: directoryBase(record.directory),
    path: record.path,
    ...(frontmatter.metadata === undefined ? {} : { metadata: frontmatter.metadata }),
  }
}

/** A skill directory as its relative-reference base. */
function directoryBase(directory: string): SkillResourceBase {
  return { kind: 'directory', path: directory }
}

/** Read the locator this provider attached to a candidate. */
export function locatorOf(candidate: SkillCandidate): SkillLocator | undefined {
  const locator: unknown = candidate.locator
  if (typeof locator !== 'object' || locator === null) return undefined
  const { directory, path } = locator as Partial<SkillLocator>
  if (typeof directory !== 'string' || typeof path !== 'string') return undefined
  return { directory, path }
}
