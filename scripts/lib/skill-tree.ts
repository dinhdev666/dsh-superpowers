/**
 * Side-effect-free helpers shared by the skill-tree tooling.
 *
 * Importing this module must never trigger a command-line run, so the three
 * scripts can share it while each keeps its own entry point. The skill-name
 * grammar is deliberately not shared: `verify-skills.ts` keeps its own copy so
 * it stays an independent oracle for the tree it validates.
 *
 * @module scripts/lib/skill-tree
 */
import { lstat, readdir, readFile } from 'node:fs/promises'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

/** The repository root, resolved from this module's URL. */
export const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')

/** Paths that appear only as illustrative examples in prose, never as files. */
export const ILLUSTRATIVE_PATHS = new Set([
  'scripts/tool.sh',
  'scripts/tool.js',
  'scripts/helper.py',
  'scripts/helper.sh'
])

/** A tree entry the tooling refuses to follow or copy. */
export class UnsafeTreeEntryError extends Error {
  readonly path: string
  readonly kind: 'symlink' | 'special'

  constructor(path: string, kind: 'symlink' | 'special') {
    super(
      kind === 'symlink'
        ? `refusing to follow symbolic link: ${path}`
        : `refusing special file that is not a regular file: ${path}`
    )
    this.name = 'UnsafeTreeEntryError'
    this.path = path
    this.kind = kind
  }
}

/** Rewrite a path to `/` separators, so comparisons match on every platform. */
export function toPosix(value: string): string {
  return value.split(sep).join('/')
}

function byName(left: { name: string }, right: { name: string }): number {
  return left.name < right.name ? -1 : left.name > right.name ? 1 : 0
}

/**
 * Every regular file under `directory`, as absolute paths, sorted by name.
 *
 * Entries are classified with `lstat`, never by following a link. Symbolic
 * links and special files (sockets, FIFOs, devices) throw `UnsafeTreeEntryError`
 * so a caller cannot copy data from outside the tree or ship a link that
 * points outside the package.
 *
 * @returns the regular files in deterministic order.
 */
export async function walkFiles(directory: string): Promise<string[]> {
  const rootInfo = await lstat(directory)
  if (rootInfo.isSymbolicLink()) throw new UnsafeTreeEntryError(directory, 'symlink')
  if (!rootInfo.isDirectory()) throw new Error(`not a directory: ${directory}`)
  const out: string[] = []
  const entries = await readdir(directory, { withFileTypes: true })
  for (const entry of [...entries].sort(byName)) {
    const full = join(directory, entry.name)
    const info = await lstat(full)
    if (info.isSymbolicLink()) throw new UnsafeTreeEntryError(full, 'symlink')
    if (info.isDirectory()) {
      out.push(...(await walkFiles(full)))
    } else if (info.isFile()) {
      out.push(full)
    } else {
      throw new UnsafeTreeEntryError(full, 'special')
    }
  }
  return out
}

/**
 * Read every regular file under `directory` into a relative-path snapshot.
 * Paths use `/` separators and raw bytes are preserved.
 */
export async function readTreeSnapshot(directory: string): Promise<Map<string, Buffer>> {
  const snapshot = new Map<string, Buffer>()
  for (const file of await walkFiles(directory)) {
    snapshot.set(toPosix(relative(directory, file)), await readFile(file))
  }
  return snapshot
}

/**
 * Immediate subdirectory names of `directory`, sorted. Symbolic links and
 * special entries throw instead of being silently skipped or followed.
 */
export async function listSubdirectoriesStrict(directory: string): Promise<string[]> {
  const rootInfo = await lstat(directory)
  if (rootInfo.isSymbolicLink()) throw new UnsafeTreeEntryError(directory, 'symlink')
  if (!rootInfo.isDirectory()) throw new Error(`not a directory: ${directory}`)
  const entries = await readdir(directory, { withFileTypes: true })
  const names: string[] = []
  for (const entry of [...entries].sort(byName)) {
    const full = join(directory, entry.name)
    const info = await lstat(full)
    if (info.isSymbolicLink()) throw new UnsafeTreeEntryError(full, 'symlink')
    if (info.isDirectory()) names.push(entry.name)
    else if (!info.isFile()) throw new UnsafeTreeEntryError(full, 'special')
  }
  return names
}

/**
 * Decide from content whether a file is UTF-8 text.
 *
 * The extension is deliberately ignored: a `.json`, `.yaml`, `.py`, uppercase
 * `.MD`, or extensionless file is text when its bytes decode as strict UTF-8
 * and contain no NUL or non-whitespace C0/DEL control bytes. Everything else
 * is treated as binary and copied byte for byte.
 */
export function isTextBuffer(buffer: Buffer): boolean {
  if (buffer.length === 0) return true
  for (const byte of buffer) {
    if (byte === 0x00 || byte === 0x7f) return false
    if (byte < 0x20 && byte !== 0x09 && byte !== 0x0a && byte !== 0x0b && byte !== 0x0c && byte !== 0x0d) {
      return false
    }
  }
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(buffer)
    return true
  } catch {
    return false
  }
}

/** Decode a text buffer and normalize CRLF checkout line endings to LF. */
export function decodeTextBuffer(buffer: Buffer): string {
  return buffer.toString('utf8').replace(/\r\n/g, '\n')
}

/** Compare two relative-path snapshots for added, removed, and changed files. */
export interface SnapshotDiff {
  added: string[]
  removed: string[]
  changed: string[]
  unchanged: number
}

export function diffSnapshots(
  previous: ReadonlyMap<string, Buffer>,
  next: ReadonlyMap<string, Buffer>
): SnapshotDiff {
  const added: string[] = []
  const removed: string[] = []
  const changed: string[] = []
  let unchanged = 0
  for (const rel of [...next.keys()].sort()) {
    const before = previous.get(rel)
    const after = next.get(rel)
    if (before === undefined) added.push(rel)
    else if (after !== undefined && Buffer.compare(before, after) !== 0) changed.push(rel)
    else unchanged += 1
  }
  for (const rel of [...previous.keys()].sort()) {
    if (!next.has(rel)) removed.push(rel)
  }
  return { added, removed, changed, unchanged }
}
