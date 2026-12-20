/**
 * Reusable problem collector for a generated skill-tree snapshot.
 *
 * The same checks serve `sync --check`, the pre-swap validation of staged
 * output, and inspection runs against another tree. This module never calls
 * `process.exit` and never writes files.
 *
 * @module scripts/lib/tree-check
 */
import { compareManifest, type GeneratedManifest } from './generated-manifest.ts'
import { ILLUSTRATIVE_PATHS, decodeTextBuffer, isTextBuffer } from './skill-tree.ts'
import {
  HELPER_COMMANDS,
  LEGACY_PATHS,
  SKIPPED_UPSTREAM_FILES,
  TRANSFORMS,
  type Transform
} from './upstream-transforms.ts'

export interface TreeCheckOptions {
  readonly files: ReadonlyMap<string, Buffer>
  readonly overrides: ReadonlyMap<string, Buffer>
  readonly upstreamSkills: readonly string[]
  readonly firstPartySkills: readonly string[]
  readonly transforms?: readonly Transform[]
  readonly skippedUpstreamFiles?: readonly string[]
  readonly manifest?: GeneratedManifest | null
}

export interface TreeCheckResult {
  readonly problems: string[]
  readonly expectedDirs: string[]
  readonly firstPartySkills: string[]
  readonly fileCount: number
}

function clip(line: string): string {
  const trimmed = line.trim()
  return trimmed.length > 100 ? `${trimmed.slice(0, 100)}...` : trimmed
}

/** Locate the expected block line by line so a mismatch reports where it diverged. */
export function describeMismatch(text: string, expected: string): string {
  const lines = text.split('\n')
  const wanted = expected.split('\n')
  for (let start = 0; start + wanted.length <= lines.length; start += 1) {
    if (lines[start] !== wanted[0]) continue
    for (let offset = 1; offset < wanted.length; offset += 1) {
      if (lines[start + offset] !== wanted[offset]) {
        return (
          `the block starts at line ${start + 1} and diverges at line ${start + offset + 1}:\n` +
          `        expected: ${JSON.stringify(wanted[offset])}\n` +
          `        actual:   ${JSON.stringify(lines[start + offset])}`
        )
      }
    }
    return `the block starts at line ${start + 1} but does not match completely`
  }
  return `the block's first line was not found: ${JSON.stringify(wanted[0])}`
}

/**
 * Validate a complete in-memory snapshot of a generated tree.
 * @returns every distinct problem found, in deterministic order.
 */
export function collectTreeProblems(options: TreeCheckOptions): TreeCheckResult {
  const problems: string[] = []
  const bad = (message: string): void => {
    problems.push(message)
  }
  const { files, overrides } = options
  const transforms = options.transforms ?? TRANSFORMS
  const skipped = options.skippedUpstreamFiles ?? SKIPPED_UPSTREAM_FILES
  const expectedDirs = [...options.upstreamSkills, ...options.firstPartySkills].sort()

  const topDirs = new Set<string>()
  for (const rel of files.keys()) {
    const slash = rel.indexOf('/')
    if (slash <= 0) bad(`unexpected file at the skill-tree root: ${rel}`)
    else topDirs.add(rel.slice(0, slash))
  }
  const actualDirs = [...topDirs].sort()
  if (actualDirs.join('\n') !== expectedDirs.join('\n')) {
    const added = actualDirs.filter((name) => !expectedDirs.includes(name))
    const removed = expectedDirs.filter((name) => !actualDirs.includes(name))
    if (added.length > 0) bad(`unexpected skill directories: ${added.join(', ')}`)
    if (removed.length > 0) bad(`missing skill directories: ${removed.join(', ')}`)
  }
  for (const name of expectedDirs) {
    if (!files.has(`${name}/SKILL.md`)) bad(`${name}/SKILL.md is missing`)
  }
  for (const rel of skipped) {
    if (files.has(rel)) bad(`${rel} ships even though dsh-tools.md replaces it`)
  }

  // DSH-only files must match port/overrides byte for byte. A CRLF conversion,
  // BOM, or dropped trailing newline is a different file.
  for (const [rel, expected] of [...overrides.entries()].sort((left, right) => (left[0] < right[0] ? -1 : 1))) {
    const actual = files.get(rel)
    if (actual === undefined) {
      bad(`${rel} is missing from the tree although port/overrides ships it`)
    } else if (Buffer.compare(actual, expected) !== 0) {
      bad(`${rel} differs from port/overrides/${rel} (expected ${expected.length} bytes, found ${actual.length})`)
    }
  }

  const sortedFiles = [...files.keys()].sort()
  for (const rel of sortedFiles) {
    const buffer = files.get(rel)
    if (buffer === undefined || !isTextBuffer(buffer)) continue
    const text = decodeTextBuffer(buffer)
    const mappingReference = rel.startsWith('using-superpowers/references/')

    for (const [index, line] of text.split('\n').entries()) {
      const where = `${rel}:${index + 1}`
      if (!mappingReference && line.includes('superpowers:')) {
        bad(`${where}: upstream namespace prefix survived: ${clip(line)}`)
      }
      for (const legacy of LEGACY_PATHS) {
        if (line.includes(legacy)) bad(`${where}: another harness's home path survived (${legacy}): ${clip(line)}`)
      }
    }

    // A helper named in prose must name the interpreter it runs under.
    if (!mappingReference) {
      for (const span of text.matchAll(/`([^`\n]+)`/g)) {
        const command = span[1]
        if (command === undefined) continue
        const match = /^(?:\.\.\/[a-z0-9-]+\/)?scripts\/([A-Za-z0-9._-]+)/.exec(command)
        if (!match) continue
        const helper = match[1]
        if (helper === undefined) continue
        if (ILLUSTRATIVE_PATHS.has(`scripts/${helper}`)) continue
        if (!HELPER_COMMANDS.has(helper)) continue
        if (!/^(bash|node) /.test(command)) bad(`${rel}: helper invocation does not name its interpreter: ${command}`)
      }
    }

    // A shipped helper must call its sibling helpers through ${BASH:-bash}.
    if (rel.includes('/scripts/')) {
      for (const match of text.matchAll(/(?:^|[=(|&;]\s*)"\$(?:sdd|here)\//gm)) {
        bad(`${rel}: nested helper call is not wrapped in \${BASH:-bash}: ${clip(match[0])}`)
      }
    }
  }

  // Every adaptation must still be visible in the final tree, including when an
  // override replaced the upstream file a transform had targeted.
  for (const transform of transforms) {
    if (transform.find === transform.replace) continue
    const buffer = files.get(transform.file)
    if (buffer === undefined) {
      bad(`${transform.file}: transform target is missing (${transform.name})`)
      continue
    }
    if (!isTextBuffer(buffer)) {
      bad(`${transform.file}: transform target is not UTF-8 text (${transform.name})`)
      continue
    }
    const text = decodeTextBuffer(buffer)
    const withoutReplacement = transform.replace.length > 0 ? text.replaceAll(transform.replace, '') : text
    const anchorSurvived = withoutReplacement.includes(transform.find)
    const replacementMissing = transform.replace.length > 0 && !text.includes(transform.replace)
    if (overrides.has(transform.file) && (anchorSurvived || replacementMissing)) {
      bad(
        `override ${transform.file} conflicts with transform "${transform.name}": ` +
          'the override erases the required DSH adaptation'
      )
    }
    if (anchorSurvived) {
      bad(`${transform.file}: upstream anchor still present - ${transform.name}`)
    }
    if (replacementMissing) {
      bad(`${transform.file}: DSH adaptation missing - ${transform.name}\n      ${describeMismatch(text, transform.replace)}`)
    }
  }

  if (options.manifest !== undefined && options.manifest !== null) {
    for (const problem of compareManifest(options.manifest, files).problems) {
      bad(problem)
    }
  }

  return {
    problems: [...new Set(problems)],
    expectedDirs,
    firstPartySkills: [...options.firstPartySkills],
    fileCount: files.size
  }
}
