/**
 * SKILL.md frontmatter parsing and validation.
 *
 * The harness consumes three scalar fields (`name`, `description`,
 * `whenToUse`) plus the two invocation switches, and it ignores unknown keys
 * apart from a `metadata` object. This parser validates that surface and keeps
 * every remaining scalar verbatim as metadata, so richer frontmatter survives;
 * a full YAML engine would add a dependency for data the skill format does not
 * use.
 *
 * @module dsh-superpowers/frontmatter
 */

import type { SkillInvocationPolicy } from './types.ts'

/** The name grammar `@deepseek-ai/dsh-skill` enforces for every skill. */
const SKILL_NAME_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

/** Validated frontmatter of one skill document. */
export interface SkillFrontmatter {
  readonly name: string
  readonly description: string
  readonly whenToUse?: string
  readonly invocation: SkillInvocationPolicy
  readonly metadata?: Readonly<Record<string, unknown>>
}

/** Frontmatter keys this parser consumes itself; every other key survives. */
const CONSUMED_FIELDS = new Set([
  'name',
  'description',
  'whenToUse',
  'disable-model-invocation',
  'user-invocable',
])

/** A parsed document, or the reason it was rejected. */
export type SkillDocument =
  | { readonly ok: true; readonly frontmatter: SkillFrontmatter; readonly body: string }
  | { readonly ok: false; readonly reason: string }

/** Whether a name is a valid harness skill name. */
export function isSkillName(value: string): boolean {
  return SKILL_NAME_PATTERN.test(value)
}

/**
 * Split a raw SKILL.md into validated frontmatter and its body.
 * @param text - the file's contents.
 * @returns the parsed document, or the reason it cannot be loaded.
 */
export function parseSkillDocument(text: string): SkillDocument {
  const split = splitFrontmatter(text)
  if (split === undefined) return { ok: false, reason: 'missing YAML frontmatter' }
  const fields = parseScalars(split.block)
  const name = field(fields, 'name')
  const description = field(fields, 'description')
  if (name === undefined) return { ok: false, reason: 'frontmatter requires a name' }
  if (description === undefined) {
    return { ok: false, reason: 'frontmatter requires a description' }
  }
  if (!isSkillName(name)) return { ok: false, reason: `invalid skill name "${name}"` }
  const invocation = parseInvocation(fields)
  if (typeof invocation === 'string') return { ok: false, reason: invocation }
  const body = text.slice(split.bodyStart).trim()
  if (body.length === 0) return { ok: false, reason: 'empty skill body' }
  const whenToUse = field(fields, 'whenToUse')
  const metadata = collectMetadata(fields)
  return {
    ok: true,
    frontmatter: {
      name,
      description,
      ...(whenToUse === undefined ? {} : { whenToUse }),
      invocation,
      ...(metadata === undefined ? {} : { metadata }),
    },
    body,
  }
}

interface FrontmatterSplit {
  readonly block: string
  readonly bodyStart: number
}

/** Locate the `---` fenced block, tolerating CRLF and a BOM-less first line. */
function splitFrontmatter(text: string): FrontmatterSplit | undefined {
  const firstLineEnd = text.indexOf('\n')
  if (firstLineEnd < 0) return undefined
  if (text.slice(0, firstLineEnd).replace(/\r$/, '') !== '---') return undefined
  let lineStart = firstLineEnd + 1
  while (lineStart <= text.length) {
    const nextNewline = text.indexOf('\n', lineStart)
    const lineEnd = nextNewline < 0 ? text.length : nextNewline
    if (text.slice(lineStart, lineEnd).replace(/\r$/, '') === '---') {
      return {
        block: text.slice(firstLineEnd + 1, lineStart),
        bodyStart: nextNewline < 0 ? text.length : nextNewline + 1,
      }
    }
    if (nextNewline < 0) return undefined
    lineStart = nextNewline + 1
  }
  return undefined
}

/** Parse `key: value` lines, dropping YAML quotes around scalar values. */
function parseScalars(block: string): Map<string, string> {
  const fields = new Map<string, string>()
  for (const line of block.split('\n')) {
    const match = /^([A-Za-z][\w-]*):[ \t]*(.*)$/.exec(line.trim())
    if (match === null) continue
    const raw = (match[2] ?? '').trim()
    if (raw.length === 0) continue
    fields.set(match[1] as string, unquote(raw))
  }
  return fields
}

function unquote(value: string): string {
  const first = value[0]
  if ((first === '"' || first === "'") && value.endsWith(first) && value.length > 1) {
    return value.slice(1, -1)
  }
  return value
}

function field(fields: Map<string, string>, key: string): string | undefined {
  const value = fields.get(key)
  return value === undefined || value.length === 0 ? undefined : value
}

/**
 * Read the invocation switches.
 * @returns the policy, or an error message naming the offending field.
 */
function parseInvocation(fields: Map<string, string>): SkillInvocationPolicy | string {
  const disableModel = booleanField(fields, 'disable-model-invocation')
  if (typeof disableModel === 'string') return disableModel
  const userInvocable = booleanField(fields, 'user-invocable')
  if (typeof userInvocable === 'string') return userInvocable
  return {
    modelInvocable: disableModel !== true,
    userInvocable: userInvocable !== false,
  }
}

function booleanField(fields: Map<string, string>, key: string): boolean | undefined | string {
  const raw = field(fields, key)
  if (raw === undefined) return undefined
  switch (raw.toLowerCase()) {
    case 'true':
    case 'yes':
    case 'on':
    case '1':
      return true
    case 'false':
    case 'no':
    case 'off':
    case '0':
      return false
    default:
      return `frontmatter field "${key}" must be a boolean`
  }
}

/** Every scalar not consumed by this parser, so richer metadata survives. */
function collectMetadata(fields: Map<string, string>): Record<string, unknown> | undefined {
  const metadata: Record<string, unknown> = {}
  for (const [key, value] of fields) {
    if (CONSUMED_FIELDS.has(key)) continue
    metadata[key] = value
  }
  return Object.keys(metadata).length === 0 ? undefined : metadata
}
