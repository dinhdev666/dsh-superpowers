/**
 * Minimal SemVer range matching for the plugin compatibility check.
 *
 * DSH rejects a plugin whose `engines.dsh` range does not accept the running
 * version. This module implements the comparator forms a manifest is likely to
 * use without adding a runtime dependency: caret, tilde, exact versions,
 * comparison operators, whitespace intersection, and `||` union. Prerelease
 * matching follows node-semver: a prerelease version satisfies a comparator
 * set only when one of its comparators names the same major.minor.patch tuple
 * with a prerelease tag.
 *
 * @module scripts/lib/semver-range
 */

/** One parsed SemVer version; build metadata is ignored for precedence. */
export interface SemverVersion {
  readonly major: number
  readonly minor: number
  readonly patch: number
  readonly prerelease: readonly (string | number)[]
}

interface Comparator {
  readonly operator: '=' | '<' | '<=' | '>' | '>='
  readonly version: SemverVersion
}

const NUMERIC = '(?:0|[1-9]\\d*)'
const PRERELEASE_ID = '(?:0|[1-9]\\d*|\\d*[A-Za-z-][0-9A-Za-z-]*)'
const SEMVER_PATTERN = new RegExp(
  `^v?(${NUMERIC})\\.(${NUMERIC})\\.(${NUMERIC})` +
    `(?:-(${PRERELEASE_ID}(?:\\.${PRERELEASE_ID})*))?` +
    '(?:\\+[0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*)?$',
)

/**
 * Parse a full SemVer version.
 * @param text - version text, with an optional leading `v`.
 * @returns the parsed version, or undefined when the text is not SemVer.
 */
export function parseSemver(text: string): SemverVersion | undefined {
  const match = SEMVER_PATTERN.exec(text.trim())
  if (match === null) return undefined
  const prerelease = (match[4] ?? '').split('.').filter(part => part.length > 0).map(part =>
    /^\d+$/.test(part) ? Number(part) : part,
  )
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease,
  }
}

/** Compare prerelease identifiers by SemVer precedence. */
function comparePrerelease(
  left: readonly (string | number)[],
  right: readonly (string | number)[],
): number {
  if (left.length === 0 && right.length === 0) return 0
  if (left.length === 0) return 1
  if (right.length === 0) return -1
  const length = Math.max(left.length, right.length)
  for (let index = 0; index < length; index += 1) {
    const a = left[index]
    const b = right[index]
    if (a === undefined) return -1
    if (b === undefined) return 1
    if (a === b) continue
    if (typeof a === 'number' && typeof b === 'number') return a < b ? -1 : 1
    if (typeof a === 'number') return -1
    if (typeof b === 'number') return 1
    return a < b ? -1 : 1
  }
  return 0
}

/**
 * Compare two parsed versions by SemVer precedence.
 * @returns negative when left is lower, zero when equal, positive when higher.
 */
export function compareSemver(left: SemverVersion, right: SemverVersion): number {
  for (const key of ['major', 'minor', 'patch'] as const) {
    if (left[key] !== right[key]) return left[key] < right[key] ? -1 : 1
  }
  return comparePrerelease(left.prerelease, right.prerelease)
}

/** Build a version with an explicit prerelease tag, such as the `-0` upper bound. */
function version(major: number, minor: number, patch: number, prerelease: readonly (string | number)[] = []): SemverVersion {
  return { major, minor, patch, prerelease }
}

/** Parse one range token into one or more comparators. */
function parseToken(token: string): Comparator[] | undefined {
  if (token === '*' || token.toLowerCase() === 'x') return []
  const match = /^(>=|<=|>|<|=|\^|~)?(.+)$/.exec(token)
  if (match === null) return undefined
  const operator = match[1] ?? ''
  const parsed = parseSemver(match[2] ?? '')
  if (parsed === undefined) return undefined
  switch (operator) {
    case '^': {
      let upper: SemverVersion
      if (parsed.major > 0) upper = version(parsed.major + 1, 0, 0, [0])
      else if (parsed.minor > 0) upper = version(0, parsed.minor + 1, 0, [0])
      else upper = version(0, 0, parsed.patch + 1, [0])
      return [{ operator: '>=', version: parsed }, { operator: '<', version: upper }]
    }
    case '~':
      return [
        { operator: '>=', version: parsed },
        { operator: '<', version: version(parsed.major, parsed.minor + 1, 0, [0]) },
      ]
    case '': return [{ operator: '=', version: parsed }]
    case '=': return [{ operator: '=', version: parsed }]
    case '>': return [{ operator: '>', version: parsed }]
    case '>=': return [{ operator: '>=', version: parsed }]
    case '<': return [{ operator: '<', version: parsed }]
    case '<=': return [{ operator: '<=', version: parsed }]
    default: return undefined
  }
}

/** Parse a range into comparator sets joined by `||`. */
function parseRange(range: string): Comparator[][] | undefined {
  const alternatives = range.split('||')
  const sets: Comparator[][] = []
  for (const alternative of alternatives) {
    const trimmed = alternative.trim()
    if (trimmed === '') return undefined
    const comparators: Comparator[] = []
    for (const token of trimmed.split(/\s+/)) {
      const parsed = parseToken(token)
      if (parsed === undefined) return undefined
      comparators.push(...parsed)
    }
    sets.push(comparators)
  }
  return sets
}

/** Whether one version passes one comparator's operator test. */
function satisfiesComparator(candidate: SemverVersion, comparator: Comparator): boolean {
  const order = compareSemver(candidate, comparator.version)
  switch (comparator.operator) {
    case '=': return order === 0
    case '<': return order < 0
    case '<=': return order <= 0
    case '>': return order > 0
    case '>=': return order >= 0
  }
}

/** Whether one version passes every comparator in a set, including prerelease gating. */
function satisfiesSet(candidate: SemverVersion, comparators: readonly Comparator[]): boolean {
  if (!comparators.every(comparator => satisfiesComparator(candidate, comparator))) return false
  if (candidate.prerelease.length === 0) return true
  return comparators.some(comparator =>
    comparator.version.prerelease.length > 0
    && comparator.version.major === candidate.major
    && comparator.version.minor === candidate.minor
    && comparator.version.patch === candidate.patch,
  )
}

/**
 * Test whether a version satisfies a SemVer range.
 * @param candidate - full SemVer version, such as the installed DSH version.
 * @param range - SemVer range, such as `^0.4.0-alpha.1` or `>=0.4.0 <0.5.0`.
 * @returns true only for a valid range the version satisfies.
 */
export function semverSatisfies(candidate: string, range: string): boolean {
  const parsed = parseSemver(candidate)
  const sets = parseRange(range.trim())
  if (parsed === undefined || sets === undefined) return false
  return sets.some(comparators => satisfiesSet(parsed, comparators))
}

/**
 * Check a plugin's declared DSH requirement against the installed version.
 * @param requirement - the manifest's `engines.dsh` value.
 * @param installedVersion - the installed `@deepseek-ai/dsh` version.
 * @returns every problem; empty when the declaration accepts the installation.
 */
export function engineRequirementProblems(requirement: unknown, installedVersion: string): string[] {
  if (typeof requirement !== 'string' || requirement.trim() === '') {
    return ['package.json engines.dsh must be a non-empty SemVer range']
  }
  if (parseSemver(installedVersion) === undefined) {
    return [`installed DSH version ${JSON.stringify(installedVersion)} is not a SemVer version`]
  }
  if (parseRange(requirement.trim()) === undefined) {
    return [`package.json engines.dsh ${JSON.stringify(requirement)} is not a supported SemVer range`]
  }
  if (!semverSatisfies(installedVersion, requirement)) {
    return [
      `installed DSH ${installedVersion} does not satisfy engines.dsh ${requirement}; ` +
        'update package.json engines.dsh to a range that accepts this release',
    ]
  }
  return []
}
