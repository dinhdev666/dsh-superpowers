/**
 * Discovery and on-demand loading of the packaged `skills/` tree.
 *
 * A skill entry is either a directory holding `SKILL.md`, a flat Markdown file,
 * or a symlink to one of those forms. Listings read only enough of a document
 * to validate its frontmatter, while `get()` reads the complete body. Validated
 * records are cached by file identity so an unchanged file is not read twice.
 *
 * @module dsh-superpowers/discovery
 */

import { open, readdir, readFile, realpath, stat } from 'node:fs/promises'
import type { BigIntStats } from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'

import { LOG_PREFIX, SKILL_FILE_NAME } from './constants.ts'
import { parseSkillDocument, type SkillFrontmatter } from './frontmatter.ts'
import {
  PACKAGED_SKILL_RANK,
  SKILL_SOURCE,
  type HostLogger,
  type SkillCandidate,
  type SkillProviderObservation,
  type SkillSummary,
} from './types.ts'

/** How many skill documents discovery reads at once. */
export const DISCOVERY_CONCURRENCY = 8

/** How long a repeated diagnostic stays suppressed. */
export const WARNING_COOLDOWN_MS = 60_000

/** Maximum number of distinct diagnostic keys retained for cooldown tracking. */
export const WARNING_ENTRY_LIMIT = 256

/** Bytes requested per frontmatter read; most listings stop after the first. */
const FRONTMATTER_CHUNK_BYTES = 4096

/** The entry form a record was discovered from. */
export type SkillLayout = 'directory' | 'file'

/** A validated skill's frontmatter and its on-disk coordinates. */
export interface SkillMetadataRecord {
  readonly frontmatter: SkillFrontmatter
  /** The directory relative resources resolve from. */
  readonly directory: string
  /** The Markdown document that carries the skill. */
  readonly path: string
  readonly layout: SkillLayout
}

/** A fully loaded skill directory or flat file. */
export interface SkillRecord extends SkillMetadataRecord {
  readonly content: string
}

/** One skill read, with whether a missing file was confirmed absent or unreadable. */
export interface SkillReadObservation {
  readonly record?: SkillRecord
  readonly complete: boolean
}

/** Locator this provider hands to `get()`. */
export interface SkillLocator {
  readonly directory: string
  readonly path: string
  readonly layout?: SkillLayout
}

/** The stat fields that make up a cache identity. */
export interface SkillFileIdentityStats {
  readonly dev: bigint
  readonly ino: bigint
  readonly size: bigint
  readonly mtimeNs: bigint
  readonly ctimeNs: bigint
  readonly birthtimeNs: bigint
}

/** One cached validated skill record and the identity it was read under. */
export interface SkillCacheEntry {
  readonly identity: string
  readonly metadata: SkillMetadataRecord
  readonly content?: string
}

/**
 * Build a cache identity from nanosecond-resolution timestamps plus the file's
 * device, inode, and size. Nanoseconds catch same-size rewrites within one
 * millisecond; ctime catches metadata or content changes even if mtime is
 * deliberately restored.
 */
export function skillFileIdentity(stats: SkillFileIdentityStats): string {
  return [
    stats.dev,
    stats.ino,
    stats.size,
    stats.mtimeNs,
    stats.ctimeNs,
    stats.birthtimeNs,
  ].join(':')
}

/**
 * Cache of validated skill records keyed by document path and file identity.
 * Invalid, missing, and unreadable files are never stored. A metadata-only
 * refresh of an unchanged file keeps the cached body for later `get()` calls.
 */
export class SkillCache {
  private readonly entries = new Map<string, SkillCacheEntry>()

  get(path: string, identity: string): SkillCacheEntry | undefined {
    const entry = this.entries.get(path)
    return entry?.identity === identity ? entry : undefined
  }

  set(metadata: SkillMetadataRecord, identity: string, content?: string): void {
    const previous = this.entries.get(metadata.path)
    const keptContent = content ?? (
      previous?.identity === identity ? previous.content : undefined
    )
    this.entries.set(metadata.path, {
      identity,
      metadata,
      ...(keptContent === undefined ? {} : { content: keptContent }),
    })
  }

  clear(): void {
    this.entries.clear()
  }
}

/**
 * Suppress repeating diagnostics for the same path and reason, then allow the
 * message again after the cooldown. Distinct failures keep separate keys, and
 * the retained key count is capped so long-running providers stay bounded.
 */
export class WarningLimiter {
  private readonly cooldownMs: number
  private readonly now: () => number
  private readonly lastWarned = new Map<string, number>()

  constructor(cooldownMs = WARNING_COOLDOWN_MS, now: () => number = Date.now) {
    this.cooldownMs = cooldownMs
    this.now = now
  }

  /** Number of diagnostic keys currently tracked. */
  get size(): number {
    return this.lastWarned.size
  }

  private prune(current: number): void {
    for (const [entryKey, warnedAt] of this.lastWarned) {
      if (current - warnedAt >= this.cooldownMs) this.lastWarned.delete(entryKey)
    }
  }

  warn(logger: HostLogger | undefined, key: string, message: string): void {
    if (logger === undefined) return
    const current = this.now()
    const previous = this.lastWarned.get(key)
    if (previous !== undefined && current - previous < this.cooldownMs) return
    if (this.lastWarned.size >= WARNING_ENTRY_LIMIT) {
      this.prune(current)
      if (!this.lastWarned.has(key) && this.lastWarned.size >= WARNING_ENTRY_LIMIT) {
        const oldest = this.lastWarned.keys().next().value
        if (oldest !== undefined) this.lastWarned.delete(oldest)
      }
    }
    this.lastWarned.delete(key)
    this.lastWarned.set(key, current)
    logger.warn(message)
  }
}

/** Include a filesystem error's code and message in a diagnostic. */
export function describeFsError(error: unknown): string {
  if (error instanceof Error) {
    const code = (error as NodeJS.ErrnoException).code
    return code === undefined ? error.message : `${code}: ${error.message}`
  }
  return String(error)
}

/** The OS code carried by a filesystem error, when there is one. */
function errorCode(error: unknown): string | undefined {
  if (typeof error !== 'object' || error === null || !('code' in error)) return undefined
  const code = (error as { code?: unknown }).code
  return typeof code === 'string' ? code : undefined
}

function isAbortError(error: unknown, signal: AbortSignal | undefined): boolean {
  if (isSignalAborted(signal)) return true
  if (!(error instanceof Error)) return false
  return error.name === 'AbortError' || (error as NodeJS.ErrnoException).code === 'ABORT_ERR'
}

function isSignalAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true
}

function abortReason(signal: AbortSignal): Error {
  const reason = signal.reason
  if (reason instanceof Error) return reason
  const error = new Error('The operation was aborted')
  error.name = 'AbortError'
  return error
}

function compareCodePoints(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0
}

function isMarkdownEntry(name: string): boolean {
  return name.toLowerCase().endsWith('.md')
}

export interface SkillDocumentReadOptions {
  readonly path: string
  readonly directory: string
  readonly layout: SkillLayout
  readonly full: boolean
  readonly logger?: HostLogger | undefined
  readonly signal?: AbortSignal | undefined
  readonly cache?: SkillCache | undefined
  readonly warnings?: WarningLimiter | undefined
}

export interface SkillDocumentObservation {
  readonly metadata?: SkillMetadataRecord
  readonly record?: SkillRecord
  readonly complete: boolean
  readonly aborted: boolean
}

/**
 * Read and validate one skill directory in full.
 * @param directory - absolute path to the skill folder.
 * @param logger - optional sink for rejection diagnostics.
 * @returns the parsed record, or `undefined` when it is absent or invalid.
 */
export async function readSkillDirectory(
  directory: string,
  logger?: HostLogger,
): Promise<SkillRecord | undefined> {
  return (await readSkillDirectoryObservation(directory, logger)).record
}

/**
 * Read one skill directory while distinguishing absence from a failed read.
 * A missing `SKILL.md` is a normal non-skill folder; an existing file that
 * cannot be read makes discovery incomplete so DSH retries instead of caching
 * the skill as absent.
 */
export async function readSkillDirectoryObservation(
  directory: string,
  logger?: HostLogger,
): Promise<SkillReadObservation> {
  const observation = await readSkillDocumentObservation({
    path: join(directory, SKILL_FILE_NAME),
    directory,
    layout: 'directory',
    full: true,
    logger,
  })
  return {
    ...(observation.record === undefined ? {} : { record: observation.record }),
    complete: observation.complete,
  }
}

/**
 * Read one skill document, either its frontmatter only or its full body.
 * Exported for the provider's on-demand `get()` path, which validates the
 * locator before reading.
 */
export async function readSkillDocumentObservation(
  options: SkillDocumentReadOptions,
): Promise<SkillDocumentObservation> {
  const { path, directory, layout, full, logger, signal, cache } = options
  const warnings = options.warnings ?? new WarningLimiter()
  if (isSignalAborted(signal)) return { complete: false, aborted: true }

  let stats: BigIntStats
  try {
    stats = await stat(path, { bigint: true })
  } catch (error) {
    if (isAbortError(error, signal)) return { complete: false, aborted: true }
    const code = errorCode(error)
    if (code === 'ENOENT' || code === 'ENOTDIR') return { complete: true, aborted: false }
    const detail = describeFsError(error)
    warnings?.warn(
      logger,
      `unreadable:${path}:${detail}`,
      `${LOG_PREFIX} skill file ${path} is unreadable (${detail}); discovery is incomplete`,
    )
    return { complete: false, aborted: false }
  }
  if (isSignalAborted(signal)) return { complete: false, aborted: true }

  const identity = skillFileIdentity(stats)
  const cached = cache?.get(path, identity)
  if (cached !== undefined) {
    if (!full || cached.content !== undefined) {
      const metadata = cached.metadata
      return {
        metadata,
        ...(cached.content === undefined
          ? {}
          : { record: { ...metadata, content: cached.content } }),
        complete: true,
        aborted: false,
      }
    }
  }

  let metadata: SkillMetadataRecord
  let content: string | undefined
  try {
    if (full) {
      const text = await readFile(path, { encoding: 'utf8', signal })
      const parsed = parseSkillDocument(text)
      if (!parsed.ok) return invalidDocument(path, parsed.reason, logger, warnings)
      metadata = {
        frontmatter: parsed.frontmatter,
        directory,
        path,
        layout,
      }
      content = parsed.body
    } else {
      const prefix = await readFrontmatterPrefix(path, signal)
      if ('reason' in prefix) return invalidDocument(path, prefix.reason, logger, warnings)
      if (!prefix.hasBody) return invalidDocument(path, 'empty skill body', logger, warnings)
      const head = prefix.text.endsWith('\n') ? prefix.text : `${prefix.text}\n`
      const parsed = parseSkillDocument(`${head}__dsh_frontmatter__\n`)
      if (!parsed.ok) return invalidDocument(path, parsed.reason, logger, warnings)
      metadata = {
        frontmatter: parsed.frontmatter,
        directory,
        path,
        layout,
      }
    }
  } catch (error) {
    if (isAbortError(error, signal)) return { complete: false, aborted: true }
    const code = errorCode(error)
    if (code === 'ENOENT' || code === 'ENOTDIR') return { complete: true, aborted: false }
    const detail = describeFsError(error)
    warnings?.warn(
      logger,
      `unreadable:${path}:${detail}`,
      `${LOG_PREFIX} skill file ${path} is unreadable (${detail}); discovery is incomplete`,
    )
    return { complete: false, aborted: false }
  }

  if (isSignalAborted(signal)) return { complete: false, aborted: true }

  // Only cache a snapshot that still matches the file now on disk.
  try {
    const after = skillFileIdentity(await stat(path, { bigint: true }))
    if (after === identity) cache?.set(metadata, identity, content)
  } catch {
    // A file that changed or disappeared between the read and the stat is not
    // cached; the next lookup reports its actual state.
  }

  return {
    metadata,
    ...(content === undefined ? {} : { record: { ...metadata, content } }),
    complete: true,
    aborted: false,
  }
}

function invalidDocument(
  path: string,
  reason: string,
  logger: HostLogger | undefined,
  warnings: WarningLimiter | undefined,
): SkillDocumentObservation {
  warnings?.warn(
    logger,
    `invalid:${path}:${reason}`,
    `${LOG_PREFIX} skill file ${path} ignored: ${reason}`,
  )
  return { complete: true, aborted: false }
}

interface FrontmatterPrefix {
  readonly text: string
  readonly hasBody: boolean
}

interface FrontmatterPrefixFailure {
  readonly reason: string
}

/**
 * Read only through the closing frontmatter delimiter, then far enough into the
 * body to prove it is not empty. A large body is never loaded for a listing.
 */
async function readFrontmatterPrefix(
  path: string,
  signal: AbortSignal | undefined,
): Promise<FrontmatterPrefix | FrontmatterPrefixFailure> {
  const handle = await open(path, 'r')
  try {
    const chunk = Buffer.alloc(FRONTMATTER_CHUNK_BYTES)
    let buffer = Buffer.alloc(0)
    let bodyStart: number | undefined
    for (;;) {
      if (signal !== undefined && isSignalAborted(signal)) throw abortReason(signal)
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, null)
      if (bytesRead > 0) buffer = Buffer.concat([buffer, Buffer.from(chunk.subarray(0, bytesRead))])
      const text = buffer.toString('utf8')
      if (bodyStart === undefined) bodyStart = findFrontmatterEnd(text, bytesRead === 0)
      if (bodyStart !== undefined && /\S/.test(text.slice(bodyStart))) {
        return { text: text.slice(0, bodyStart), hasBody: true }
      }
      if (bytesRead === 0) {
        if (bodyStart === undefined) return { reason: 'missing YAML frontmatter' }
        return { text: text.slice(0, bodyStart), hasBody: /\S/.test(text.slice(bodyStart)) }
      }
    }
  } finally {
    await handle.close()
  }
}

/**
 * Locate the byte offset just past the closing frontmatter delimiter.
 * @returns the body start offset, or `undefined` when the block is malformed.
 */
function findFrontmatterEnd(text: string, atEof: boolean): number | undefined {
  const start = text.startsWith('\uFEFF') ? 1 : 0
  const firstLineEnd = text.indexOf('\n', start)
  if (firstLineEnd < 0) return undefined
  if (text.slice(start, firstLineEnd).replace(/\r$/, '') !== '---') return undefined
  let lineStart = firstLineEnd + 1
  while (lineStart <= text.length) {
    const nextNewline = text.indexOf('\n', lineStart)
    const lineEnd = nextNewline < 0 ? text.length : nextNewline
    if ((nextNewline >= 0 || atEof) && text.slice(lineStart, lineEnd).replace(/\r$/, '') === '---') {
      return nextNewline < 0 ? text.length : nextNewline + 1
    }
    if (nextNewline < 0) return undefined
    lineStart = nextNewline + 1
  }
  return undefined
}

interface EntryTarget {
  /** The directory entry name, which orders duplicate frontmatter names. */
  readonly entryName: string
  readonly directory: string
  readonly path: string
  readonly layout: SkillLayout
}

function directoryTarget(entryName: string, directory: string): EntryTarget {
  return {
    entryName,
    directory,
    path: join(directory, SKILL_FILE_NAME),
    layout: 'directory',
  }
}

function flatTarget(entryName: string, path: string): EntryTarget {
  return {
    entryName,
    directory: dirname(path),
    path,
    layout: 'file',
  }
}

async function resolveEntryTarget(
  root: string,
  entry: { readonly name: string; isDirectory(): boolean; isFile(): boolean; isSymbolicLink(): boolean },
  logger: HostLogger | undefined,
  warnings: WarningLimiter | undefined,
): Promise<EntryTarget | undefined> {
  const entryPath = join(root, entry.name)
  if (entry.isDirectory()) return directoryTarget(entry.name, entryPath)
  if (entry.isFile()) return isMarkdownEntry(entry.name) ? flatTarget(entry.name, entryPath) : undefined
  if (!entry.isSymbolicLink()) return undefined

  let resolved: string
  try {
    resolved = await realpath(entryPath)
  } catch (error) {
    const detail = describeFsError(error)
    warnings?.warn(
      logger,
      `symlink:${entryPath}:${detail}`,
      `${LOG_PREFIX} skill entry ${entryPath} is an unresolved symlink (${detail}); skipped`,
    )
    return undefined
  }

  try {
    const target = await stat(resolved)
    if (target.isDirectory()) return directoryTarget(entry.name, resolved)
    if (target.isFile() && isMarkdownEntry(entry.name)) return flatTarget(entry.name, resolved)
  } catch (error) {
    const detail = describeFsError(error)
    warnings?.warn(
      logger,
      `symlink:${entryPath}:${detail}`,
      `${LOG_PREFIX} skill entry ${entryPath} is an unresolved symlink (${detail}); skipped`,
    )
  }
  return undefined
}

export interface DiscoverOptions {
  /** Directory that holds the skill entries. */
  readonly root: string
  /** Provider name recorded on every candidate. */
  readonly provider: string
  readonly rank?: number | undefined
  readonly logger?: HostLogger | undefined
  readonly signal?: AbortSignal | undefined
  readonly cache?: SkillCache | undefined
  readonly warnings?: WarningLimiter | undefined
  /** Maximum number of concurrent document reads. */
  readonly concurrency?: number | undefined
}

/**
 * Discover every skill entry under `root`.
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
  const cache = options.cache
  const warnings = options.warnings ?? new WarningLimiter()
  if (isSignalAborted(signal)) return { candidates: [], complete: false }

  let entries
  try {
    entries = await readdir(root, { withFileTypes: true })
  } catch (error) {
    if (isAbortError(error, signal)) return { candidates: [], complete: false }
    const detail = describeFsError(error)
    const missing = errorCode(error) === 'ENOENT'
    warnings?.warn(
      logger,
      `root:${missing ? 'missing' : 'unreadable'}:${root}:${detail}`,
      `${LOG_PREFIX} skill root ${root} is ${missing ? 'missing' : 'unreadable'} (${detail}); no skills discovered`,
    )
    return { candidates: [], complete: false }
  }

  entries.sort((left, right) => compareCodePoints(left.name, right.name))
  const targets: EntryTarget[] = []
  for (const entry of entries) {
    if (isSignalAborted(signal)) return { candidates: [], complete: false }
    const target = await resolveEntryTarget(root, entry, logger, warnings)
    if (target !== undefined) targets.push(target)
  }

  const results = new Array<SkillDocumentObservation | undefined>(targets.length)
  let next = 0
  const requestedConcurrency = options.concurrency ?? DISCOVERY_CONCURRENCY
  const concurrency = Number.isFinite(requestedConcurrency)
    ? Math.max(1, Math.min(64, Math.floor(requestedConcurrency)))
    : DISCOVERY_CONCURRENCY
  const worker = async (): Promise<void> => {
    for (;;) {
      if (isSignalAborted(signal)) return
      const index = next
      next += 1
      if (index >= targets.length) return
      const target = targets[index] as EntryTarget
      results[index] = await readSkillDocumentObservation({
        path: target.path,
        directory: target.directory,
        layout: target.layout,
        full: false,
        logger,
        signal,
        cache,
        warnings,
      })
      if (results[index]?.aborted === true) return
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(concurrency, Math.max(1, targets.length)) }, () => worker()),
  )

  // Frontmatter `name` is authoritative, so a folder name does not need to
  // match it. When two entries claim one name, the first entry in sorted
  // directory-name order wins, independent of read completion order.
  const winners = new Map<string, SkillMetadataRecord>()
  let complete = !isSignalAborted(signal)
  for (let index = 0; index < targets.length; index += 1) {
    const observation = results[index]
    if (observation === undefined) {
      complete = false
      continue
    }
    if (!observation.complete || observation.aborted) complete = false
    const metadata = observation.metadata
    if (metadata === undefined) continue
    const name = metadata.frontmatter.name
    const existing = winners.get(name)
    if (existing !== undefined) {
      warnings?.warn(
        logger,
        `duplicate:${name}`,
        `${LOG_PREFIX} duplicate skill name "${name}" from ${metadata.path} ignored; using ${existing.path}`,
      )
      continue
    }
    winners.set(name, metadata)
  }

  return {
    candidates: [...winners.values()]
      .sort((left, right) => compareCodePoints(left.frontmatter.name, right.frontmatter.name))
      .map(record => toCandidate(record, provider, rank)),
    complete,
  }
}

/** Build the catalog entry for one record. */
function toCandidate(
  record: SkillMetadataRecord,
  provider: string,
  rank: number,
): SkillCandidate {
  return {
    ...toSummary(record, provider),
    rank,
    locator: {
      directory: record.directory,
      path: record.path,
      layout: record.layout,
    } satisfies SkillLocator,
  }
}

/**
 * Build the catalog fields a candidate and a loaded definition share, so both
 * paths describe the same skill identically.
 * @param record - the validated skill entry.
 * @param provider - provider name recorded on the summary.
 */
export function toSummary(
  record: SkillMetadataRecord,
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
    resourceBase: { kind: 'directory', path: record.directory },
    path: record.path,
    ...(frontmatter.metadata === undefined ? {} : { metadata: frontmatter.metadata }),
  }
}

/** Read the locator this provider attached to a candidate. */
export function locatorOf(candidate: SkillCandidate): SkillLocator | undefined {
  const locator: unknown = candidate.locator
  if (typeof locator !== 'object' || locator === null) return undefined
  const { directory, path, layout } = locator as Partial<SkillLocator>
  if (typeof directory !== 'string' || directory.length === 0) return undefined
  if (typeof path !== 'string' || path.length === 0 || !isAbsolute(path)) return undefined
  if (layout !== undefined && layout !== 'directory' && layout !== 'file') return undefined
  return { directory, path, ...(layout === undefined ? {} : { layout }) }
}
