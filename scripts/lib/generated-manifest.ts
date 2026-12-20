/**
 * Hash manifest for the complete generated skill tree.
 *
 * The manifest pins every generated file and every override copy by SHA-256,
 * together with the upstream release and commit the tree was built from. It is
 * the oracle that catches deleted helpers and edited upstream prose that the
 * structural checks cannot see.
 *
 * @module scripts/lib/generated-manifest
 */
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'

export const MANIFEST_SCHEMA_VERSION = 1

export interface ManifestUpstream {
  readonly version: string
  readonly commit: string | null
}

export interface GeneratedManifest {
  readonly schemaVersion: number
  readonly upstream: ManifestUpstream
  readonly files: Readonly<Record<string, string>>
  readonly overrides: Readonly<Record<string, string>>
}

export interface ManifestDrift {
  readonly missing: string[]
  readonly extra: string[]
  readonly changed: string[]
  readonly overrideChanged: string[]
  readonly problems: string[]
}

/** SHA-256 of raw file bytes, lower-case hex. */
export function sha256(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex')
}

function sortedRecord(entries: Iterable<readonly [string, string]>): Record<string, string> {
  const record: Record<string, string> = {}
  for (const [key, value] of [...entries].sort((left, right) => (left[0] < right[0] ? -1 : left[0] > right[0] ? 1 : 0))) {
    record[key] = value
  }
  return record
}

/** Build a deterministic manifest from the final tree and override snapshots. */
export function buildGeneratedManifest(options: {
  readonly upstream: ManifestUpstream
  readonly files: ReadonlyMap<string, Buffer>
  readonly overrides: ReadonlyMap<string, Buffer>
}): GeneratedManifest {
  const files = sortedRecord([...options.files.entries()].map(([rel, buffer]) => [rel, sha256(buffer)] as const))
  const overrides = sortedRecord(
    [...options.overrides.entries()].map(([rel, buffer]) => [rel, sha256(buffer)] as const)
  )
  for (const [rel, hash] of Object.entries(overrides)) {
    const shipped = files[rel]
    if (shipped === undefined) throw new Error(`override ${rel} is not present in the generated tree snapshot`)
    if (shipped !== hash) throw new Error(`override ${rel} differs from its generated copy`)
  }
  return {
    schemaVersion: MANIFEST_SCHEMA_VERSION,
    upstream: { version: options.upstream.version, commit: options.upstream.commit },
    files,
    overrides
  }
}

/** Serialize a manifest with stable key order and a final newline. */
export function serializeManifest(manifest: GeneratedManifest): string {
  return `${JSON.stringify({
    schemaVersion: manifest.schemaVersion,
    upstream: {
      version: manifest.upstream.version,
      commit: manifest.upstream.commit
    },
    files: sortedRecord(Object.entries(manifest.files)),
    overrides: sortedRecord(Object.entries(manifest.overrides))
  }, null, 2)}\n`
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseHashMap(value: unknown, field: string): Record<string, string> {
  if (!isRecord(value)) throw new Error(`manifest ${field} must be an object of relative path to sha256`)
  const result: Record<string, string> = {}
  for (const key of Object.keys(value).sort()) {
    const hash = value[key]
    if (typeof hash !== 'string' || !/^[0-9a-f]{64}$/.test(hash)) {
      throw new Error(`manifest ${field} entry ${key} is not a lower-case sha256 hex digest`)
    }
    if (key.startsWith('/') || key.split('/').includes('..') || key.includes('\\')) {
      throw new Error(`manifest ${field} entry ${key} is not a safe relative path`)
    }
    result[key] = hash
  }
  return result
}

/** Parse and validate manifest text. Throws a descriptive error on bad input. */
export function parseManifest(text: string): GeneratedManifest {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    throw new Error(`manifest is not valid JSON: ${reason}`)
  }
  if (!isRecord(raw)) throw new Error('manifest must be a JSON object')
  if (raw.schemaVersion !== MANIFEST_SCHEMA_VERSION) {
    throw new Error(`manifest schemaVersion must be ${MANIFEST_SCHEMA_VERSION}`)
  }
  if (!isRecord(raw.upstream)) throw new Error('manifest upstream must be an object')
  if (typeof raw.upstream.version !== 'string' || raw.upstream.version.length === 0) {
    throw new Error('manifest upstream.version must be a non-empty string')
  }
  const commit = raw.upstream.commit
  if (commit !== null && (typeof commit !== 'string' || !/^[0-9a-f]{40}$/.test(commit))) {
    throw new Error('manifest upstream.commit must be a 40-character lower-case commit or null')
  }
  const files = parseHashMap(raw.files, 'files')
  const overrides = parseHashMap(raw.overrides, 'overrides')
  for (const [rel, hash] of Object.entries(overrides)) {
    if (files[rel] === undefined) throw new Error(`manifest overrides entry ${rel} is not listed in files`)
    if (files[rel] !== hash) throw new Error(`manifest overrides hash for ${rel} disagrees with files`)
  }
  return {
    schemaVersion: MANIFEST_SCHEMA_VERSION,
    upstream: { version: raw.upstream.version, commit },
    files,
    overrides
  }
}

/** Read and parse a manifest file. */
export async function readManifest(path: string): Promise<GeneratedManifest> {
  return parseManifest(await readFile(path, 'utf8'))
}

/** Compare the manifest against the actual generated files. */
export function compareManifest(
  manifest: GeneratedManifest,
  actual: ReadonlyMap<string, Buffer>
): ManifestDrift {
  const missing: string[] = []
  const extra: string[] = []
  const changed: string[] = []
  const overrideChanged: string[] = []
  const actualHashes = new Map<string, string>()
  for (const [rel, buffer] of actual) actualHashes.set(rel, sha256(buffer))

  for (const rel of Object.keys(manifest.files).sort()) {
    const expected = manifest.files[rel]
    const found = actualHashes.get(rel)
    if (found === undefined) missing.push(rel)
    else if (expected !== undefined && found !== expected) changed.push(rel)
  }
  for (const rel of [...actualHashes.keys()].sort()) {
    if (manifest.files[rel] === undefined) extra.push(rel)
  }
  for (const rel of Object.keys(manifest.overrides).sort()) {
    const found = actualHashes.get(rel)
    if (found !== undefined && found !== manifest.overrides[rel]) overrideChanged.push(rel)
  }

  const problems: string[] = []
  for (const rel of missing) problems.push(`missing generated file: ${rel}`)
  for (const rel of extra) problems.push(`unexpected generated file: ${rel}`)
  for (const rel of changed) problems.push(`changed generated file: ${rel}`)
  return { missing, extra, changed, overrideChanged, problems }
}
