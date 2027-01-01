/**
 * SKILL.md frontmatter parsing and validation.
 *
 * The harness consumes three scalar fields (`name`, `description`,
 * `whenToUse`) plus the two invocation switches. This parser validates that
 * surface and keeps every remaining value as metadata, so richer frontmatter
 * survives. It implements the YAML subset the skill format needs with no
 * dependency: block and flow mappings, block and flow sequences, plain,
 * single-quoted and double-quoted scalars, and literal/folded block scalars.
 *
 * Explicit `metadata` is merged over the unconsumed top-level values, so an
 * explicit key wins a collision while nested metadata keeps its mapping,
 * sequence, string, number, boolean and null types.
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
  'metadata',
])

/** A parsed YAML value supported in frontmatter. */
type YamlValue = string | number | boolean | null | readonly YamlValue[] | YamlMapping

/** A YAML mapping, including nested metadata objects. */
interface YamlMapping {
  readonly [key: string]: YamlValue
}

/** A line of frontmatter with its 1-based line number. */
interface FrontmatterLine {
  readonly text: string
  readonly number: number
}

/** One parsed top-level frontmatter value. */
type FieldMap = Map<string, YamlValue>

/** A parsed document, or the reason it was rejected. */
export type SkillDocument =
  | { readonly ok: true; readonly frontmatter: SkillFrontmatter; readonly body: string }
  | { readonly ok: false; readonly reason: string }

interface ParseFailure {
  readonly ok: false
  readonly reason: string
}

interface ParseSuccess<T> {
  readonly ok: true
  readonly value: T
  readonly next: number
}

type ParseResult<T> = ParseSuccess<T> | ParseFailure

interface FieldsResult {
  readonly ok: true
  readonly fields: FieldMap
}

type ParsedFields = FieldsResult | ParseFailure

interface FrontmatterSplit {
  readonly block: string
  readonly bodyStart: number
}

interface KeyValue {
  readonly key: string
  readonly raw: string
}

interface BlockHeader {
  readonly folded: boolean
  readonly chomp: '' | '-' | '+'
  readonly indent: number | undefined
}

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
  const normalized = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n')
  const split = splitFrontmatter(normalized)
  if (split === undefined) return { ok: false, reason: 'missing YAML frontmatter' }
  const parsedFields = parseFields(split.block)
  if (!parsedFields.ok) return parsedFields
  const fields = parsedFields.fields

  const nameField = readStringField(fields, 'name')
  if (!nameField.ok) return nameField
  if (nameField.value === undefined) {
    return { ok: false, reason: 'frontmatter requires a name' }
  }
  const descriptionField = readStringField(fields, 'description')
  if (!descriptionField.ok) return descriptionField
  if (descriptionField.value === undefined) {
    return { ok: false, reason: 'frontmatter requires a description' }
  }
  const whenToUseField = readStringField(fields, 'whenToUse')
  if (!whenToUseField.ok) return whenToUseField

  const name = nameField.value
  const description = descriptionField.value
  if (!isSkillName(name)) return { ok: false, reason: `invalid skill name "${name}"` }

  const invocation = parseInvocation(fields)
  if (!invocation.ok) return invocation

  const metadata = collectMetadata(fields)
  if (!metadata.ok) return metadata

  const body = normalized.slice(split.bodyStart).trim()
  if (body.length === 0) return { ok: false, reason: 'empty skill body' }

  return {
    ok: true,
    frontmatter: {
      name,
      description,
      ...(whenToUseField.value === undefined ? {} : { whenToUse: whenToUseField.value }),
      invocation: invocation.value,
      ...(metadata.value === undefined ? {} : { metadata: metadata.value }),
    },
    body,
  }
}

/** Locate the `---` fenced block in normalized LF text. */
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

/** Parse the frontmatter block into a map of top-level values. */
function parseFields(block: string): ParsedFields {
  const lines: FrontmatterLine[] = block
    .split('\n')
    .map((text, index) => ({ text, number: index + 1 }))
  const parsed = parseMapping(lines, 0, 0)
  if (!parsed.ok) return parsed
  return {
    ok: true,
    fields: new Map(Object.entries(parsed.value)),
  }
}

function failureAt(line: number, message: string): ParseFailure {
  return { ok: false, reason: `frontmatter line ${line}: ${message}` }
}

/** Count leading spaces; a tab is never part of a YAML indentation prefix. */
function indentOf(text: string): number {
  let index = 0
  while (text[index] === ' ') index += 1
  return index
}

/** A tab before the first non-space character is an indentation tab. */
function hasTabIndent(text: string): boolean {
  return /^ *\t/.test(text)
}

function isBlank(text: string): boolean {
  return text.trim().length === 0
}

function isComment(text: string): boolean {
  return text.trimStart().startsWith('#')
}

function isTrivia(text: string): boolean {
  return isBlank(text) || isComment(text)
}

function skipTrivia(lines: readonly FrontmatterLine[], start: number): number {
  let index = start
  while (index < lines.length) {
    const line = lines[index]
    if (line === undefined || !isTrivia(line.text)) break
    index += 1
  }
  return index
}

function isSequenceEntry(text: string, indent: number): boolean {
  const rest = text.slice(indent)
  return rest === '-' || rest.startsWith('- ') || rest.startsWith('-\t')
}

function splitKey(text: string): KeyValue | undefined {
  // A block mapping colon is a key terminator only when whitespace or the end
  // of the line follows it; otherwise the line is a plain scalar such as a URL,
  // a time, or a Windows path.
  const match = /^([A-Za-z0-9_][A-Za-z0-9_.-]*)[ \t]*:(?=[ \t]|$)(?:[ \t]*(.*))?$/.exec(
    text,
  )
  if (match === null) return undefined
  return { key: match[1] as string, raw: match[2] ?? '' }
}

/** Assign an own enumerable property without invoking the `__proto__` setter. */
function setEntry(target: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(target, key, {
    value,
    enumerable: true,
    configurable: true,
    writable: true,
  })
}

function parseNode(
  lines: readonly FrontmatterLine[],
  index: number,
  indent: number,
): ParseResult<YamlValue> {
  const line = lines[index]
  if (line === undefined) return { ok: true, value: null, next: index }
  if (isSequenceEntry(line.text, indent)) return parseSequence(lines, index, indent)
  return parseMapping(lines, index, indent)
}

function parseMapping(
  lines: readonly FrontmatterLine[],
  start: number,
  indent: number,
): ParseResult<YamlMapping> {
  return parseMappingFrom(lines, start, indent, {}, undefined)
}

interface FirstEntry {
  readonly key: string
  readonly raw: string
  readonly lineNumber: number
}

function parseMappingFrom(
  lines: readonly FrontmatterLine[],
  start: number,
  indent: number,
  entries: Record<string, YamlValue>,
  first: FirstEntry | undefined,
): ParseResult<YamlMapping> {
  let index = start
  if (first !== undefined) {
    if (Object.hasOwn(entries, first.key)) {
      return failureAt(first.lineNumber, `duplicate key "${first.key}"`)
    }
    const parsed = parseEntryValue(lines, index, first.raw, indent, first.lineNumber)
    if (!parsed.ok) return parsed
    setEntry(entries, first.key, parsed.value)
    index = parsed.next
  }

  while (true) {
    index = skipTrivia(lines, index)
    const line = lines[index]
    if (line === undefined) return { ok: true, value: entries, next: index }
    if (hasTabIndent(line.text)) {
      return failureAt(line.number, 'tabs are not allowed for indentation')
    }
    const lineIndent = indentOf(line.text)
    if (lineIndent < indent) return { ok: true, value: entries, next: index }
    if (lineIndent > indent) {
      return failureAt(line.number, 'unexpected indentation')
    }
    if (isSequenceEntry(line.text, indent)) {
      return failureAt(line.number, 'unexpected sequence entry in a mapping')
    }
    const pair = splitKey(line.text.slice(indent))
    if (pair === undefined) {
      return failureAt(line.number, 'expected a "key: value" mapping entry')
    }
    const parsed = parseEntryValue(lines, index + 1, pair.raw, indent, line.number)
    if (!parsed.ok) return parsed
    if (Object.hasOwn(entries, pair.key)) {
      return failureAt(line.number, `duplicate key "${pair.key}"`)
    }
    setEntry(entries, pair.key, parsed.value)
    index = parsed.next
  }
}

function parseSequence(
  lines: readonly FrontmatterLine[],
  start: number,
  indent: number,
): ParseResult<YamlValue[]> {
  const items: YamlValue[] = []
  let index = start
  while (true) {
    index = skipTrivia(lines, index)
    const line = lines[index]
    if (line === undefined) return { ok: true, value: items, next: index }
    if (hasTabIndent(line.text)) {
      return failureAt(line.number, 'tabs are not allowed for indentation')
    }
    const lineIndent = indentOf(line.text)
    if (lineIndent < indent) return { ok: true, value: items, next: index }
    if (lineIndent > indent) {
      return failureAt(line.number, 'unexpected indentation')
    }
    if (!isSequenceEntry(line.text, indent)) {
      return { ok: true, value: items, next: index }
    }

    const raw = line.text.slice(indent + 1).trimStart()
    if (raw.length === 0 || raw.startsWith('#')) {
      const nestedIndex = skipTrivia(lines, index + 1)
      const nested = lines[nestedIndex]
      if (nested === undefined) {
        items.push(null)
        index += 1
        continue
      }
      const nestedIndent = indentOf(nested.text)
      if (nestedIndent > indent) {
        const parsed = parseNode(lines, nestedIndex, nestedIndent)
        if (!parsed.ok) return parsed
        items.push(parsed.value)
        index = parsed.next
        continue
      }
      items.push(null)
      index += 1
      continue
    }

    if (raw.startsWith('- ') || raw === '-') {
      return failureAt(line.number, 'nested compact sequences are unsupported')
    }

    const pair = splitKey(raw)
    if (pair !== undefined) {
      const keyIndex = line.text.indexOf(raw, indent + 1)
      const keyIndent = keyIndex < 0 ? indent + 2 : keyIndex
      const parsed = parseMappingFrom(lines, index + 1, keyIndent, {}, {
        key: pair.key,
        raw: pair.raw,
        lineNumber: line.number,
      })
      if (!parsed.ok) return parsed
      items.push(parsed.value)
      index = parsed.next
      continue
    }

    const parsed = parseInlineValue(lines, index + 1, raw, indent, line.number)
    if (!parsed.ok) return parsed
    items.push(parsed.value)
    index = parsed.next
  }
}

/** Parse the value after a mapping key, including a nested block value. */
function parseEntryValue(
  lines: readonly FrontmatterLine[],
  start: number,
  raw: string,
  keyIndent: number,
  lineNumber: number,
): ParseResult<YamlValue> {
  const trimmedStart = raw.trimStart()
  if (trimmedStart.length === 0 || trimmedStart.startsWith('#')) {
    const nestedIndex = skipTrivia(lines, start)
    const nested = lines[nestedIndex]
    if (nested === undefined) return { ok: true, value: null, next: start }
    if (hasTabIndent(nested.text)) {
      return failureAt(nested.number, 'tabs are not allowed for indentation')
    }
    const nestedIndent = indentOf(nested.text)
    if (nestedIndent > keyIndent) return parseNode(lines, nestedIndex, nestedIndent)
    if (nestedIndent === keyIndent && isSequenceEntry(nested.text, keyIndent)) {
      return parseSequence(lines, nestedIndex, nestedIndent)
    }
    return { ok: true, value: null, next: start }
  }
  return parseInlineValue(lines, start, raw, keyIndent, lineNumber)
}

function parseInlineValue(
  lines: readonly FrontmatterLine[],
  start: number,
  raw: string,
  parentIndent: number,
  lineNumber: number,
): ParseResult<YamlValue> {
  const value = raw.trim()
  if (value.startsWith('|') || value.startsWith('>')) {
    return parseBlockScalar(lines, start, value, parentIndent, lineNumber)
  }
  if (value.startsWith('"') || value.startsWith("'")) {
    return parseQuotedScalar(lines, start, value, lineNumber)
  }
  if (value.startsWith('[') || value.startsWith('{')) {
    return parseFlowValue(lines, start, value, lineNumber)
  }
  return parsePlainScalar(lines, start, value, parentIndent)
}

function parsePlainScalar(
  lines: readonly FrontmatterLine[],
  start: number,
  raw: string,
  parentIndent: number,
): ParseResult<YamlValue> {
  let out = stripPlainComment(raw).trim()
  let index = start
  let pendingBlank = 0
  while (index < lines.length) {
    const line = lines[index]
    if (line === undefined) break
    if (isBlank(line.text)) {
      pendingBlank += 1
      index += 1
      continue
    }
    if (hasTabIndent(line.text)) break
    if (indentOf(line.text) <= parentIndent) break
    if (isComment(line.text)) break
    const content = stripPlainComment(line.text.trim())
    if (content.length === 0) {
      pendingBlank += 1
      index += 1
      continue
    }
    if (pendingBlank > 0) out += '\n'.repeat(pendingBlank)
    else if (out.length > 0) out += ' '
    out += content
    pendingBlank = 0
    index += 1
  }
  if (out.length === 0) return { ok: true, value: null, next: index }
  return { ok: true, value: parsePlainValue(out), next: index }
}

function stripPlainComment(value: string): string {
  return value.replace(/[ \t]+#.*$/, '').trim()
}

/** Type a plain YAML scalar using the core schema values metadata needs. */
function parsePlainValue(value: string): YamlValue {
  const trimmed = value.trim()
  switch (trimmed) {
    case '':
      return null
    case '~':
    case 'null':
    case 'Null':
    case 'NULL':
      return null
    case 'true':
    case 'True':
    case 'TRUE':
      return true
    case 'false':
    case 'False':
    case 'FALSE':
      return false
    default:
      break
  }
  if (/^[-+]?(?:0|[1-9][0-9]*)$/.test(trimmed)) {
    const number = Number(trimmed)
    if (Number.isFinite(number)) return number
  }
  if (/^[-+]?0x[0-9A-Fa-f]+$/.test(trimmed)) {
    const sign = trimmed.startsWith('-') ? -1 : 1
    const number = sign * Number.parseInt(trimmed.replace(/^[-+]?0x/, ''), 16)
    if (Number.isFinite(number)) return number
  }
  if (/^[-+]?0o[0-7]+$/.test(trimmed)) {
    const sign = trimmed.startsWith('-') ? -1 : 1
    const number = sign * Number.parseInt(trimmed.replace(/^[-+]?0o/, ''), 8)
    if (Number.isFinite(number)) return number
  }
  if (
    /^[-+]?(?:(?:0|[1-9][0-9]*)\.[0-9]*|\.[0-9]+)(?:[eE][-+]?[0-9]+)?$/.test(
      trimmed,
    ) ||
    /^[-+]?(?:0|[1-9][0-9]*)(?:[eE][-+]?[0-9]+)$/.test(trimmed)
  ) {
    const number = Number(trimmed)
    if (Number.isFinite(number)) return number
  }
  return trimmed
}

function parseQuotedScalar(
  lines: readonly FrontmatterLine[],
  start: number,
  raw: string,
  lineNumber: number,
): ParseResult<string> {
  const quote = raw[0] as '"' | "'"
  let text = raw
  let index = start
  while (findClosingQuote(text, quote) < 0 && index < lines.length) {
    const line = lines[index]
    if (line === undefined) break
    text += `\n${line.text}`
    index += 1
  }
  const close = findClosingQuote(text, quote)
  const kind = quote === '"' ? 'double-quoted' : 'single-quoted'
  if (close < 0) return failureAt(lineNumber, `unterminated ${kind} scalar`)
  const trailing = text.slice(close + 1)
  if (!/^[ \t]*(?:#.*)?$/.test(trailing)) {
    return failureAt(lineNumber, 'unexpected content after the quoted scalar')
  }
  const inner = text.slice(1, close)
  const decoded =
    quote === '"' ? decodeDoubleQuoted(inner, lineNumber) : decodeSingleQuoted(inner)
  if (!decoded.ok) return decoded
  return { ok: true, value: decoded.value, next: index }
}

/**
 * Index of the closing quote, or -1 when the scalar continues on a later line.
 * Doubled single quotes are content, and a double-quoted backslash escapes the
 * next character, including a line break.
 */
function findClosingQuote(value: string, quote: '"' | "'", start = 1): number {
  for (let index = start; index < value.length; index += 1) {
    const char = value[index]
    if (quote === '"' && char === '\\') {
      index += 1
      continue
    }
    if (char !== quote) continue
    if (quote === "'" && value[index + 1] === "'") {
      index += 1
      continue
    }
    return index
  }
  return -1
}

const DOUBLE_QUOTE_ESCAPES: Readonly<Record<string, string>> = {
  '0': '\0',
  a: '\u0007',
  b: '\b',
  t: '\t',
  n: '\n',
  v: '\v',
  f: '\f',
  r: '\r',
  e: '\u001b',
  ' ': ' ',
  '"': '"',
  '/': '/',
  '\\': '\\',
  N: '\u0085',
  _: '\u00a0',
  L: '\u2028',
  P: '\u2029',
}

function lineAt(text: string, offset: number): number {
  let line = 0
  for (let index = 0; index < offset && index < text.length; index += 1) {
    if (text[index] === '\n') line += 1
  }
  return line
}

function decodeDoubleQuoted(inner: string, lineNumber: number): ParseResult<string> {
  let out = ''
  let index = 0
  while (index < inner.length) {
    const char = inner[index] as string
    if (char === '\\') {
      const next = inner[index + 1]
      if (next === undefined) {
        return failureAt(lineNumber + lineAt(inner, index), 'unterminated escape sequence')
      }
      if (next === '\n') {
        let cursor = index + 2
        while (inner[cursor] === ' ' || inner[cursor] === '\t') cursor += 1
        index = cursor
        continue
      }
      const simple = DOUBLE_QUOTE_ESCAPES[next]
      if (simple !== undefined) {
        out += simple
        index += 2
        continue
      }
      if (next === 'x' || next === 'u' || next === 'U') {
        const length = next === 'x' ? 2 : next === 'u' ? 4 : 8
        const digits = inner.slice(index + 2, index + 2 + length)
        if (digits.length !== length || !/^[0-9A-Fa-f]+$/.test(digits)) {
          return failureAt(
            lineNumber + lineAt(inner, index),
            `invalid \\${next} escape sequence`,
          )
        }
        const codePoint = Number.parseInt(digits, 16)
        if (
          !Number.isFinite(codePoint) ||
          codePoint > 0x10ffff ||
          (codePoint >= 0xd800 && codePoint <= 0xdfff)
        ) {
          return failureAt(
            lineNumber + lineAt(inner, index),
            `invalid Unicode code point in \\${next} escape sequence`,
          )
        }
        out += String.fromCodePoint(codePoint)
        index += 2 + length
        continue
      }
      return failureAt(
        lineNumber + lineAt(inner, index),
        `unsupported escape sequence "\\${next}"`,
      )
    }
    if (char === '\n') {
      const folded = foldQuotedLineBreak(inner, index, out)
      out = folded.out
      index = folded.next
      continue
    }
    out += char
    index += 1
  }
  return { ok: true, value: out, next: index }
}

function decodeSingleQuoted(inner: string): ParseResult<string> {
  let out = ''
  let index = 0
  while (index < inner.length) {
    const char = inner[index] as string
    if (char === "'" && inner[index + 1] === "'") {
      out += "'"
      index += 2
      continue
    }
    if (char === '\n') {
      const folded = foldQuotedLineBreak(inner, index, out)
      out = folded.out
      index = folded.next
      continue
    }
    out += char
    index += 1
  }
  return { ok: true, value: out, next: index }
}

/** Fold one unescaped quoted line break, preserving blank lines as newlines. */
function foldQuotedLineBreak(
  text: string,
  index: number,
  value: string,
): { readonly out: string; readonly next: number } {
  let out = value.replace(/[ \t]+$/, '')
  let cursor = index + 1
  let blankLines = 0
  while (cursor < text.length) {
    let probe = cursor
    while (text[probe] === ' ' || text[probe] === '\t') probe += 1
    if (text[probe] === '\n') {
      blankLines += 1
      cursor = probe + 1
      continue
    }
    cursor = probe
    break
  }
  out += blankLines === 0 ? ' ' : '\n'.repeat(blankLines)
  return { out, next: cursor }
}

function parseBlockHeader(
  raw: string,
): { readonly ok: true; readonly value: BlockHeader } | ParseFailure {
  let header = raw.trim()
  const comment = /[ \t]#/.exec(header)
  if (comment !== null) header = header.slice(0, comment.index).trim()
  const symbol = header[0]
  if (symbol !== '|' && symbol !== '>') {
    return { ok: false, reason: `unsupported block scalar header "${raw}"` }
  }
  let chomp: '' | '-' | '+' = ''
  let indent: number | undefined
  let sawChomp = false
  let sawIndent = false
  for (let index = 1; index < header.length; index += 1) {
    const char = header[index] as string
    if (char === '+' || char === '-') {
      if (sawChomp) {
        return { ok: false, reason: `unsupported block scalar header "${raw}"` }
      }
      chomp = char
      sawChomp = true
      continue
    }
    if (char >= '1' && char <= '9') {
      if (sawIndent) {
        return { ok: false, reason: `unsupported block scalar header "${raw}"` }
      }
      indent = Number(char)
      sawIndent = true
      continue
    }
    return { ok: false, reason: `unsupported block scalar header "${raw}"` }
  }
  return {
    ok: true,
    value: { folded: symbol === '>', chomp, indent },
  }
}

function parseBlockScalar(
  lines: readonly FrontmatterLine[],
  start: number,
  raw: string,
  parentIndent: number,
  lineNumber: number,
): ParseResult<string> {
  const header = parseBlockHeader(raw)
  if (!header.ok) return failureAt(lineNumber, header.reason)
  const { folded, chomp, indent } = header.value
  let contentIndent = indent === undefined ? undefined : parentIndent + indent
  let index = start
  const collected: FrontmatterLine[] = []
  while (index < lines.length) {
    const line = lines[index]
    if (line === undefined) break
    if (isBlank(line.text)) {
      collected.push(line)
      index += 1
      continue
    }
    const lineIndent = indentOf(line.text)
    const tabInIndent = line.text[lineIndent] === '\t'
    if (lineIndent <= parentIndent) {
      if (tabInIndent) {
        return failureAt(line.number, 'tabs are not allowed for indentation')
      }
      break
    }
    if (contentIndent === undefined) {
      contentIndent = lineIndent
    } else if (lineIndent < contentIndent) {
      if (tabInIndent) {
        return failureAt(line.number, 'tabs are not allowed for indentation')
      }
      const reason =
        indent === undefined
          ? 'block scalar line is less indented than the first line'
          : 'block scalar line is less indented than the indentation indicator'
      return failureAt(line.number, reason)
    }
    collected.push(line)
    index += 1
  }

  // The block string before the closing fence ends in a newline, so split()
  // leaves one trailing empty element that is not a blank scalar line.
  if (
    index === lines.length &&
    collected.length > 0 &&
    collected[collected.length - 1]?.text === ''
  ) {
    collected.pop()
  }

  const stripIndent = contentIndent ?? parentIndent + 1
  const content = collected.map((line) =>
    isBlank(line.text) ? '' : line.text.slice(stripIndent),
  )
  const rawValue = folded ? foldBlockContent(content) : literalBlockContent(content)
  return { ok: true, value: applyChomping(rawValue, chomp), next: index }
}

function literalBlockContent(lines: readonly string[]): string {
  if (lines.length === 0) return ''
  return `${lines.join('\n')}\n`
}

function foldBlockContent(lines: readonly string[]): string {
  if (lines.length === 0) return ''
  let index = 0
  let out = ''
  while (index < lines.length && (lines[index] ?? '').length === 0) {
    out += '\n'
    index += 1
  }
  if (index >= lines.length) return out

  let previousMoreIndented = (lines[index] ?? '').startsWith(' ')
  out += lines[index] ?? ''
  index += 1
  let pendingBlank = 0
  while (index < lines.length) {
    const line = lines[index] ?? ''
    if (line.length === 0) {
      pendingBlank += 1
      index += 1
      continue
    }
    const moreIndented = line.startsWith(' ')
    if (pendingBlank > 0) {
      // A line break next to a more-indented line is preserved in addition to
      // the blank lines, while ordinary paragraphs fold their extra break.
      const extra = previousMoreIndented || moreIndented ? 1 : 0
      out += '\n'.repeat(pendingBlank + extra)
    } else {
      out += previousMoreIndented || moreIndented ? '\n' : ' '
    }
    out += line
    previousMoreIndented = moreIndented
    pendingBlank = 0
    index += 1
  }
  out += '\n'
  if (pendingBlank > 0) out += '\n'.repeat(pendingBlank)
  return out
}

function applyChomping(value: string, chomp: '' | '-' | '+'): string {
  const stripped = value.replace(/\n+$/, '')
  if (chomp === '-') return stripped
  if (chomp === '+') return value
  return stripped.length === 0 ? '' : `${stripped}\n`
}

function parseFlowValue(
  lines: readonly FrontmatterLine[],
  start: number,
  raw: string,
  lineNumber: number,
): ParseResult<YamlValue> {
  let text = raw
  let index = start
  while (!flowBalanced(text)) {
    const line = lines[index]
    if (line === undefined) return failureAt(lineNumber, 'unterminated flow collection')
    text += `\n${line.text}`
    index += 1
  }
  const parsed = parseFlowNode(text, 0, lineNumber)
  if (!parsed.ok) return parsed
  const after = skipFlowTrivia(text, parsed.next)
  const trailing = text.slice(after)
  if (!/^[ \t]*(?:#.*)?$/.test(trailing)) {
    return failureAt(lineNumber, 'unexpected content after the flow collection')
  }
  return { ok: true, value: parsed.value, next: index }
}

function flowBalanced(text: string): boolean {
  let depth = 0
  let quote: '"' | "'" | undefined
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]
    if (quote !== undefined) {
      if (quote === '"' && char === '\\') {
        index += 1
        continue
      }
      if (quote === "'" && char === "'" && text[index + 1] === "'") {
        index += 1
        continue
      }
      if (char === quote) quote = undefined
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      continue
    }
    if (char === '#' && (index === 0 || /[ \t\n]/.test(text[index - 1] ?? ''))) {
      while (index < text.length && text[index] !== '\n') index += 1
      continue
    }
    if (char === '[' || char === '{') depth += 1
    else if (char === ']' || char === '}') {
      depth -= 1
      if (depth === 0) return true
    }
  }
  return false
}

function skipFlowTrivia(text: string, start: number): number {
  let index = start
  while (index < text.length) {
    const char = text[index]
    if (char === ' ' || char === '\t' || char === '\n') {
      index += 1
      continue
    }
    if (char === '#' && (index === 0 || /[ \t\n]/.test(text[index - 1] ?? ''))) {
      while (index < text.length && text[index] !== '\n') index += 1
      continue
    }
    break
  }
  return index
}

function parseFlowNode(
  text: string,
  start: number,
  lineNumber: number,
): ParseResult<YamlValue> {
  const index = skipFlowTrivia(text, start)
  const char = text[index]
  if (char === undefined) return failureAt(lineNumber, 'unterminated flow collection')
  if (char === '[') return parseFlowSequence(text, index, lineNumber)
  if (char === '{') return parseFlowMapping(text, index, lineNumber)
  if (char === '"' || char === "'") return parseFlowQuoted(text, index, lineNumber)
  return parseFlowPlain(text, index, new Set([',', ']', '}']))
}

function parseFlowSequence(
  text: string,
  start: number,
  lineNumber: number,
): ParseResult<YamlValue[]> {
  const items: YamlValue[] = []
  let index = skipFlowTrivia(text, start + 1)
  if (text[index] === ']') return { ok: true, value: items, next: index + 1 }
  while (true) {
    const parsed = parseFlowNode(text, index, lineNumber)
    if (!parsed.ok) return parsed
    items.push(parsed.value)
    index = skipFlowTrivia(text, parsed.next)
    const char = text[index]
    if (char === ',') {
      index = skipFlowTrivia(text, index + 1)
      if (text[index] === ']') return { ok: true, value: items, next: index + 1 }
      continue
    }
    if (char === ']') return { ok: true, value: items, next: index + 1 }
    return failureAt(
      lineNumber + lineAt(text, index),
      'expected "," or "]" in a flow sequence',
    )
  }
}

function parseFlowMapping(
  text: string,
  start: number,
  lineNumber: number,
): ParseResult<YamlMapping> {
  const entries: Record<string, YamlValue> = {}
  let index = skipFlowTrivia(text, start + 1)
  if (text[index] === '}') return { ok: true, value: entries, next: index + 1 }
  while (true) {
    const keyStart = index
    let key: string
    let keyNext: number
    if (text[index] === '"' || text[index] === "'") {
      const quoted = parseFlowQuoted(text, index, lineNumber)
      if (!quoted.ok) return quoted
      key = quoted.value
      keyNext = quoted.next
    } else {
      const keyValue = parseFlowPlain(text, index, new Set([':']))
      if (!keyValue.ok) return keyValue
      key =
        typeof keyValue.value === 'string'
          ? keyValue.value
          : keyValue.value === null
            ? ''
            : String(keyValue.value)
      keyNext = keyValue.next
    }
    index = skipFlowTrivia(text, keyNext)
    if (text[index] !== ':') {
      return failureAt(
        lineNumber + lineAt(text, index),
        'expected ":" in a flow mapping',
      )
    }
    index = skipFlowTrivia(text, index + 1)
    const parsed = parseFlowNode(text, index, lineNumber)
    if (!parsed.ok) return parsed
    if (Object.hasOwn(entries, key)) {
      return failureAt(lineNumber + lineAt(text, keyStart), `duplicate key "${key}"`)
    }
    setEntry(entries, key, parsed.value)
    index = skipFlowTrivia(text, parsed.next)
    const char = text[index]
    if (char === ',') {
      index = skipFlowTrivia(text, index + 1)
      if (text[index] === '}') return { ok: true, value: entries, next: index + 1 }
      continue
    }
    if (char === '}') return { ok: true, value: entries, next: index + 1 }
    return failureAt(
      lineNumber + lineAt(text, index),
      'expected "," or "}" in a flow mapping',
    )
  }
}

function parseFlowQuoted(
  text: string,
  start: number,
  lineNumber: number,
): ParseResult<string> {
  const quote = text[start] as '"' | "'"
  const close = findClosingQuote(text, quote, start + 1)
  const kind = quote === '"' ? 'double-quoted' : 'single-quoted'
  if (close < 0) return failureAt(lineNumber, `unterminated ${kind} scalar`)
  const inner = text.slice(start + 1, close)
  const decoded =
    quote === '"'
      ? decodeDoubleQuoted(inner, lineNumber + lineAt(text, start))
      : decodeSingleQuoted(inner)
  if (!decoded.ok) return decoded
  return { ok: true, value: decoded.value, next: close + 1 }
}

function parseFlowPlain(
  text: string,
  start: number,
  stops: ReadonlySet<string>,
): ParseResult<YamlValue> {
  let index = start
  while (index < text.length) {
    const char = text[index]
    if (char === undefined || stops.has(char)) break
    if (char === '#' && (index === 0 || /[ \t\n]/.test(text[index - 1] ?? ''))) break
    index += 1
  }
  return {
    ok: true,
    value: parsePlainValue(text.slice(start, index).trim()),
    next: index,
  }
}

/** Read one string field without coercing a structured value to text. */
function readStringField(
  fields: FieldMap,
  key: string,
): { readonly ok: true; readonly value: string | undefined } | ParseFailure {
  if (!fields.has(key)) return { ok: true, value: undefined }
  const value = fields.get(key)
  if (value === null) return { ok: true, value: undefined }
  if (typeof value === 'string') {
    return { ok: true, value: value.length === 0 ? undefined : value }
  }
  return { ok: false, reason: `frontmatter field "${key}" must be a string` }
}

/**
 * Read the invocation switches.
 * @returns the policy, or an error message naming the offending field.
 */
function parseInvocation(
  fields: FieldMap,
): { readonly ok: true; readonly value: SkillInvocationPolicy } | ParseFailure {
  for (const [legacy, canonical] of [
    ['disableModelInvocation', 'disable-model-invocation'],
    ['modelInvocable', 'disable-model-invocation'],
    ['userInvocable', 'user-invocable'],
  ] as const) {
    if (fields.has(legacy)) {
      return {
        ok: false,
        reason: `frontmatter field "${legacy}" is unsupported; use "${canonical}"`,
      }
    }
  }
  const disableModel = booleanField(fields, 'disable-model-invocation')
  if (!disableModel.ok) return disableModel
  const userInvocable = booleanField(fields, 'user-invocable')
  if (!userInvocable.ok) return userInvocable
  return {
    ok: true,
    value: {
      modelInvocable: disableModel.value !== true,
      userInvocable: userInvocable.value !== false,
    },
  }
}

function booleanField(
  fields: FieldMap,
  key: string,
): { readonly ok: true; readonly value: boolean | undefined } | ParseFailure {
  if (!fields.has(key)) return { ok: true, value: undefined }
  const value = fields.get(key)
  if (typeof value === 'boolean') return { ok: true, value }
  if (typeof value === 'number' && (value === 1 || value === 0)) {
    return { ok: true, value: value === 1 }
  }
  if (typeof value === 'string') {
    switch (value.toLowerCase()) {
      case 'true':
      case 'yes':
      case 'on':
      case '1':
        return { ok: true, value: true }
      case 'false':
      case 'no':
      case 'off':
      case '0':
        return { ok: true, value: false }
      default:
        break
    }
  }
  return { ok: false, reason: `frontmatter field "${key}" must be a boolean` }
}

/** Every unconsumed top-level value, with explicit metadata merged over it. */
function collectMetadata(
  fields: FieldMap,
): { readonly ok: true; readonly value: Record<string, unknown> | undefined } | ParseFailure {
  const metadata: Record<string, unknown> = {}
  for (const [key, value] of fields) {
    if (CONSUMED_FIELDS.has(key)) continue
    setEntry(metadata, key, value)
  }
  if (fields.has('metadata')) {
    const explicit = fields.get('metadata')
    if (explicit !== null && explicit !== undefined) {
      if (!isMapping(explicit)) {
        return { ok: false, reason: 'frontmatter field "metadata" must be a mapping' }
      }
      for (const [key, value] of Object.entries(explicit)) {
        setEntry(metadata, key, value)
      }
    }
  }
  return {
    ok: true,
    value: Object.keys(metadata).length === 0 ? undefined : metadata,
  }
}

function isMapping(value: YamlValue): value is YamlMapping {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
