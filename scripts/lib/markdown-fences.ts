/**
 * Markdown scanning shared by the skill verifier and the catalog doctor.
 *
 * Fences follow the same rules as the commit-message checker: a fence closes
 * only on a marker of the same character with at least the opening length, so
 * a nested example stays inside its outer block. Inline links are parsed with
 * enough grammar to accept angle-bracket destinations and optional titles.
 *
 * @module scripts/lib/markdown-fences
 */

/** A Markdown fence marker: the opening character, its length, and its info text. */
export interface FenceMarker {
  readonly character: '`' | '~'
  readonly length: number
  readonly info: string
}

const FENCE = /^[ \t]*(`{3,}|~{3,})(.*)$/

function carriageReturn(line: string): string {
  return line.endsWith('\r') ? line.slice(0, -1) : line
}

/**
 * Parse a line as a Markdown fence marker. An opening backtick fence may not
 * carry a backtick in its info string, which keeps inline triple-backtick code
 * from opening a block.
 */
export function parseFenceMarker(line: string): FenceMarker | undefined {
  const match = FENCE.exec(carriageReturn(line))
  if (!match) return undefined
  const marker = match[1] ?? ''
  const character = marker[0]
  if (character !== '`' && character !== '~') return undefined
  const info = match[2] ?? ''
  if (character === '`' && info.includes('`')) return undefined
  return { character, length: marker.length, info }
}

/**
 * Mark every line that belongs to a fenced code block, including its opening
 * and closing fences. A fence closes only on the same character with at least
 * the opening length.
 */
export function scanMarkdownFences(lines: readonly string[]): boolean[] {
  const fenced: boolean[] = []
  let open: FenceMarker | undefined
  for (const line of lines) {
    if (open === undefined) {
      const marker = parseFenceMarker(line)
      if (marker === undefined) {
        fenced.push(false)
      } else {
        open = marker
        fenced.push(true)
      }
      continue
    }
    fenced.push(true)
    const marker = parseFenceMarker(line)
    if (
      marker !== undefined &&
      marker.character === open.character &&
      marker.length >= open.length &&
      marker.info.trim() === ''
    ) {
      open = undefined
    }
  }
  return fenced
}

/** Replace every fenced line with an empty line, preserving line numbers. */
export function blankFencedText(text: string): string {
  const lines = text.split('\n')
  const fenced = scanMarkdownFences(lines)
  return lines.map((line, index) => (fenced[index] === true ? '' : line)).join('\n')
}

export interface InlineLink {
  /** Destination text with angle brackets removed, title excluded. */
  readonly target: string
}

function isEscaped(line: string, index: number): boolean {
  let backslashes = 0
  for (let cursor = index - 1; cursor >= 0 && line[cursor] === '\\'; cursor -= 1) backslashes += 1
  return backslashes % 2 === 1
}

function findLabelEnd(line: string, open: number): number {
  let depth = 0
  for (let index = open; index < line.length; index += 1) {
    const character = line[index]
    if (character === '\\') {
      index += 1
      continue
    }
    if (character === '[') depth += 1
    else if (character === ']') {
      depth -= 1
      if (depth === 0) return index
    }
  }
  return -1
}

function skipSpaces(line: string, start: number): number {
  let index = start
  while (index < line.length && (line[index] === ' ' || line[index] === '\t')) index += 1
  return index
}

interface ParsedLink {
  readonly link: InlineLink
  readonly end: number
}

function parseInlineLink(line: string, openBracket: number): ParsedLink | undefined {
  const labelEnd = findLabelEnd(line, openBracket)
  if (labelEnd < 0 || line[labelEnd + 1] !== '(') return undefined
  let index = skipSpaces(line, labelEnd + 2)
  if (index >= line.length) return undefined

  let target: string
  if (line[index] === '<') {
    const start = index + 1
    index = start
    while (index < line.length && line[index] !== '>') {
      if (line[index] === '\\') index += 1
      index += 1
    }
    if (index >= line.length || line[index] !== '>') return undefined
    target = line.slice(start, index)
    index += 1
  } else {
    const start = index
    let depth = 0
    while (index < line.length) {
      const character = line[index]
      if (character === '\\') {
        index += 2
        continue
      }
      if (character === '(') {
        depth += 1
        index += 1
        continue
      }
      if (character === ')') {
        if (depth === 0) break
        depth -= 1
        index += 1
        continue
      }
      if ((character === ' ' || character === '\t') && depth === 0) break
      index += 1
    }
    target = line.slice(start, index)
    if (target.length === 0) return undefined
  }

  index = skipSpaces(line, index)
  if (index >= line.length) return undefined
  if (line[index] === ')') {
    return { link: { target }, end: index + 1 }
  }

  const titleOpen = line[index]
  if (titleOpen !== '"' && titleOpen !== "'" && titleOpen !== '(') return undefined
  const titleClose = titleOpen === '(' ? ')' : titleOpen
  index += 1
  let closed = false
  while (index < line.length) {
    if (line[index] === '\\') {
      index += 2
      continue
    }
    if (line[index] === titleClose) {
      index += 1
      closed = true
      break
    }
    index += 1
  }
  if (!closed) return undefined
  index = skipSpaces(line, index)
  if (index >= line.length || line[index] !== ')') return undefined
  return { link: { target }, end: index + 1 }
}

function extractLinksInRange(
  line: string,
  start: number,
  end: number,
  links: InlineLink[]
): void {
  let index = start
  while (index < end) {
    const open = line.indexOf('[', index)
    if (open < 0 || open >= end) break
    if (isEscaped(line, open)) {
      index = open + 1
      continue
    }
    const labelEnd = findLabelEnd(line, open)
    const parsed = parseInlineLink(line, open)
    if (parsed === undefined || labelEnd < 0 || labelEnd >= end) {
      index = open + 1
      continue
    }
    links.push(parsed.link)
    // A link's label can itself contain an inline image or link. Scan only the
    // label interior, not the destination or title, and keep advancing past
    // the full link so nested targets are visited once.
    extractLinksInRange(line, open + 1, labelEnd, links)
    index = parsed.end
  }
}

/**
 * Extract inline Markdown links from one line. Destinations may be bare,
 * wrapped in angle brackets (including spaces), and followed by a single- or
 * double-quoted or parenthesized title. Links and images nested inside a
 * label are extracted as well as the outer link.
 */
export function extractInlineLinks(line: string): InlineLink[] {
  const links: InlineLink[] = []
  extractLinksInRange(line, 0, line.length, links)
  return links
}

export interface LinkTarget {
  readonly path?: string
  readonly error?: string
}

/**
 * Strip fragments, queries, optional angle brackets, and percent-encoding.
 * External schemes and fragment-only links are ignored. Root-absolute targets
 * are rejected explicitly so the verifier and doctor agree that skill links
 * must be relative.
 */
export function decodeLinkTarget(raw: string): LinkTarget {
  let target = raw.trim()
  if (target.startsWith('<') && target.endsWith('>')) target = target.slice(1, -1)
  if (target.length === 0 || target.startsWith('#')) return {}
  if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('//')) return {}
  if (target.startsWith('/')) {
    return { error: `absolute link target is not supported: ${raw}` }
  }
  const hash = target.indexOf('#')
  if (hash >= 0) target = target.slice(0, hash)
  const query = target.indexOf('?')
  if (query >= 0) target = target.slice(0, query)
  if (target.length === 0) return {}
  try {
    return { path: decodeURIComponent(target) }
  } catch {
    return { error: `link target has a malformed percent-escape: ${raw}` }
  }
}
