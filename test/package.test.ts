import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFile, readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, it } from 'node:test'

import { isSkillName, parseSkillDocument } from '../src/frontmatter.ts'

import { packageRoot } from './helpers.ts'

interface Manifest {
  readonly name: string
  readonly version: string
  readonly description?: string
  readonly type?: string
  readonly main?: string
  readonly types?: string
  readonly exports?: Readonly<Record<string, unknown>>
  readonly engines?: { readonly dsh?: string }
  readonly files?: readonly string[]
  readonly scripts?: Readonly<Record<string, string>>
  readonly repository?: { readonly type?: string; readonly url?: string }
  readonly homepage?: string
  readonly bugs?: { readonly url?: string }
  readonly dependencies?: Readonly<Record<string, string>>
  readonly peerDependencies?: Readonly<Record<string, string>>
  readonly optionalDependencies?: Readonly<Record<string, string>>
  readonly bundledDependencies?: readonly string[]
  readonly bundleDependencies?: readonly string[]
  readonly dsh?: {
    readonly bundle?: { readonly patch?: string }
    readonly superpowersUpstream?: string
    readonly superpowersUpstreamCommit?: string
  }
}

async function manifest(): Promise<Manifest> {
  return JSON.parse(await readFile(join(packageRoot, 'package.json'), 'utf8')) as Manifest
}

/** Strip a YAML comment while keeping `#` inside quoted scalars. */
function stripYamlComment(line: string): string {
  let quote: "'" | '"' | undefined
  for (let index = 0; index < line.length; index += 1) {
    const character = line[index]
    if (quote === "'") {
      if (character === "'") {
        if (line[index + 1] === "'") index += 1
        else quote = undefined
      }
      continue
    }
    if (quote === '"') {
      if (character === '\\') index += 1
      else if (character === '"') quote = undefined
      continue
    }
    if (character === "'" || character === '"') {
      quote = character
    } else if (character === '#' && (index === 0 || /\s/.test(line[index - 1] ?? ''))) {
      return line.slice(0, index)
    }
  }
  return line
}

interface YamlLine {
  readonly indent: number
  readonly content: string
}

/** Split a `key: value` mapping line at the first unquoted colon. */
function splitMapping(content: string): { key: string; rest: string } | undefined {
  let quote: "'" | '"' | undefined
  for (let index = 0; index < content.length; index += 1) {
    const character = content[index]
    if (quote === "'") {
      if (character === "'") {
        if (content[index + 1] === "'") index += 1
        else quote = undefined
      }
      continue
    }
    if (quote === '"') {
      if (character === '\\') index += 1
      else if (character === '"') quote = undefined
      continue
    }
    if (character === "'" || character === '"') {
      quote = character
    } else if (character === ':' && (index + 1 === content.length || /\s/.test(content[index + 1] ?? ''))) {
      return { key: unquoteYaml(content.slice(0, index).trim()), rest: content.slice(index + 1).trim() }
    }
  }
  return undefined
}

function unquoteYaml(value: string): string {
  if (value.length >= 2 && value.startsWith("'") && value.endsWith("'")) {
    return value.slice(1, -1).replace(/''/g, "'")
  }
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
    return JSON.parse(value) as string
  }
  return value
}

/**
 * Parse the small YAML block subset a Cordis bundle patch uses: block
 * sequences, block mappings, and plain or quoted scalars. The package has no
 * runtime dependencies, so the test cannot pull in a full YAML parser.
 */
function parseYaml(text: string): unknown {
  const lines: YamlLine[] = []
  for (const raw of text.split(/\r?\n/)) {
    const cleaned = stripYamlComment(raw).replace(/[ \t]+$/, '')
    if (cleaned.trim() === '') continue
    const indentation = /^ */.exec(cleaned)?.[0] ?? ''
    if (cleaned.slice(0, indentation.length).includes('\t')) {
      throw new Error('tabs are not valid YAML indentation here')
    }
    lines.push({ indent: indentation.length, content: cleaned.slice(indentation.length) })
  }

  const parseNode = (index: number, indent: number): { value: unknown; next: number } => {
    const line = lines[index]
    if (line === undefined) throw new Error('unexpected end of YAML')
    if (line.content === '-' || line.content.startsWith('- ')) return parseSequence(index, indent)
    return parseMapping(index, indent)
  }

  const parseSequence = (start: number, indent: number): { value: unknown[]; next: number } => {
    const items: unknown[] = []
    let index = start
    while (index < lines.length) {
      const line = lines[index] as YamlLine
      if (line.indent !== indent || !(line.content === '-' || line.content.startsWith('- '))) break
      if (line.content === '-') {
        const child = lines[index + 1]
        if (child === undefined || child.indent <= indent) {
          items.push(null)
          index += 1
        } else {
          const parsed = parseNode(index + 1, child.indent)
          items.push(parsed.value)
          index = parsed.next
        }
        continue
      }
      const rest = line.content.slice(2).trim()
      const mapping = splitMapping(rest)
      index += 1
      if (mapping === undefined) {
        items.push(unquoteYaml(rest))
        continue
      }
      const item: Record<string, unknown> = {}
      if (mapping.rest === '') {
        const child = lines[index]
        if (child !== undefined && child.indent > indent) {
          const parsed = parseNode(index, child.indent)
          item[mapping.key] = parsed.value
          index = parsed.next
        } else {
          item[mapping.key] = null
        }
      } else {
        item[mapping.key] = unquoteYaml(mapping.rest)
      }
      while (index < lines.length) {
        const child = lines[index] as YamlLine
        if (child.indent <= indent || child.content === '-' || child.content.startsWith('- ')) break
        const continuation = parseMapping(index, child.indent)
        Object.assign(item, continuation.value)
        index = continuation.next
      }
      items.push(item)
    }
    return { value: items, next: index }
  }

  const parseMapping = (start: number, indent: number): { value: Record<string, unknown>; next: number } => {
    const object: Record<string, unknown> = {}
    let index = start
    while (index < lines.length) {
      const line = lines[index] as YamlLine
      if (line.indent !== indent || line.content === '-' || line.content.startsWith('- ')) break
      const mapping = splitMapping(line.content)
      if (mapping === undefined) throw new Error(`expected a YAML mapping entry near: ${line.content}`)
      index += 1
      if (mapping.rest === '') {
        const child = lines[index]
        if (child !== undefined && child.indent > indent) {
          const parsed = parseNode(index, child.indent)
          object[mapping.key] = parsed.value
          index = parsed.next
        } else {
          object[mapping.key] = null
        }
      } else {
        object[mapping.key] = unquoteYaml(mapping.rest)
      }
    }
    return { value: object, next: index }
  }

  if (lines.length === 0) return null
  const first = lines[0] as YamlLine
  const parsed = parseNode(0, first.indent)
  if (parsed.next !== lines.length) throw new Error('unexpected trailing YAML content')
  return parsed.value
}

describe('package manifest', () => {
  it('declares the bundle patch and the DSH version range', async () => {
    const pkg = await manifest()
    assert.equal(pkg.name, 'dsh-superpowers')
    assert.equal(pkg.type, 'module')
    assert.equal(pkg.main, 'lib/index.js')
    assert.equal(pkg.types, 'lib/index.d.ts')
    assert.equal(pkg.dsh?.bundle?.patch, './cordis.patch.yml')
    assert.equal(pkg.engines?.dsh, '^0.4.0-alpha.1 || ^0.4.1-alpha.1')
  })

  it('ships the complete files list and every positive entry exists', async () => {
    const pkg = await manifest()
    const expected = [
      'lib',
      'skills',
      'port',
      'scripts',
      'locale',
      'docs',
      '!docs/superpowers',
      'icon.svg',
      'cordis.patch.yml',
      'README.md',
      'LICENSE',
    ]
    assert.deepEqual(pkg.files, expected)
    for (const entry of expected.filter((value) => !value.startsWith('!'))) {
      const info = await stat(join(packageRoot, entry)).catch(() => undefined)
      assert.ok(info !== undefined, `${entry} must exist`)
      if (['lib', 'skills', 'port', 'scripts', 'locale', 'docs'].includes(entry)) {
        assert.ok(info?.isDirectory(), `${entry} must be a directory`)
      } else {
        assert.ok(info?.isFile(), `${entry} must be a file`)
      }
    }
  })

  it('declares every package export', async () => {
    const pkg = await manifest()
    assert.deepEqual(pkg.exports, {
      '.': {
        types: './lib/index.d.ts',
        default: './lib/index.js',
      },
      './package.json': './package.json',
      './locale/*.json': './locale/*.json',
      './icon': './icon.svg',
    })
  })

  it('has no runtime, peer, optional or bundled dependencies', async () => {
    const pkg = await manifest()
    assert.deepEqual(pkg.dependencies ?? {}, {})
    assert.deepEqual(pkg.peerDependencies ?? {}, {})
    assert.deepEqual(pkg.optionalDependencies ?? {}, {})
    assert.equal(pkg.bundledDependencies, undefined)
    assert.equal(pkg.bundleDependencies, undefined)
  })

  it('declares repository, homepage and bugs metadata for the GitHub remote', async () => {
    const pkg = await manifest()
    const slug = 'dinhdev666/dsh-superpowers'
    assert.equal(pkg.repository?.type, 'git')
    assert.equal(pkg.repository?.url, `git+https://github.com/${slug}.git`)
    assert.equal(pkg.homepage, `https://github.com/${slug}#readme`)
    assert.equal(pkg.bugs?.url, `https://github.com/${slug}/issues`)
    const remote = /github\.com[:/]([^/]+\/[^/]+?)(?:\.git)?$/
    assert.equal(remote.exec(pkg.repository.url)?.[1], slug)
  })

  it('runs the lib freshness gate before building in check', async () => {
    const pkg = await manifest()
    assert.equal(pkg.scripts?.['lib:freshness'], 'node scripts/check-lib-freshness.ts')
    const check = pkg.scripts?.check ?? ''
    assert.match(check, /pnpm run lib:freshness && pnpm run build/)
  })

  it('mounts exactly one host row in the patch', async () => {
    const patch = await readFile(join(packageRoot, 'cordis.patch.yml'), 'utf8')
    const parsed = parseYaml(patch)
    assert.ok(Array.isArray(parsed), 'the patch must be a YAML sequence')
    assert.equal(parsed.length, 1, 'the patch must carry one top-level entry')
    const insert = (parsed[0] as Record<string, unknown>).insert
    assert.ok(Array.isArray(insert), 'the entry must be an insert list')
    assert.equal(insert.length, 1, 'the insert list must carry exactly one row')
    const rows = insert.filter(
      (row) => typeof row === 'object' && row !== null
        && (row as Record<string, unknown>).id === 'dsh-superpowers'
        && (row as Record<string, unknown>).name === 'dsh-superpowers',
    )
    assert.equal(rows.length, 1)
    assert.deepEqual(rows[0], { id: 'dsh-superpowers', name: 'dsh-superpowers' })
  })

  it('records the upstream superpowers version the skills came from', async () => {
    const pkg = await manifest()
    assert.match(pkg.dsh?.superpowersUpstream ?? '', /^v\d+\.\d+\.\d+$/)
    assert.match(pkg.dsh?.superpowersUpstreamCommit ?? '', /^[0-9a-f]{40}$/)
  })
})

describe('package contents', () => {
  it('packs shipped assets and excludes internal design notes', async () => {
    const executable = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm'
    const result = spawnSync(executable, ['pack', '--dry-run', '--json'], {
      cwd: packageRoot,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    })
    assert.equal(result.status, 0, result.stderr)
    const report = JSON.parse(result.stdout) as { files?: readonly { path?: string }[] }
    const packed = (report.files ?? [])
      .map((file) => file.path)
      .filter((path): path is string => typeof path === 'string')
    assert.ok(packed.length > 0, 'the dry-run pack reported no files')

    const exact = new Set(['package.json', 'icon.svg', 'cordis.patch.yml', 'README.md', 'LICENSE'])
    const roots = ['lib/', 'skills/', 'port/', 'scripts/', 'locale/', 'docs/']
    for (const path of packed) {
      assert.ok(!path.startsWith('docs/superpowers/'), `internal design notes must not be packed: ${path}`)
      assert.ok(!path.startsWith('src/') && !path.startsWith('test/'), `development files must not be packed: ${path}`)
      assert.ok(
        exact.has(path) || roots.some((root) => path.startsWith(root)),
        `unexpected packed path: ${path}`,
      )
    }

    const internalNotes = (await readdir(join(packageRoot, 'docs', 'superpowers'), { recursive: true }))
      .filter((name) => name.endsWith('.md'))
    assert.ok(internalNotes.length > 0, 'the internal design notes should exist to prove their exclusion')
    for (const note of internalNotes) {
      assert.ok(!packed.includes(`docs/superpowers/${note}`), `internal note must be excluded: ${note}`)
    }

    const required = [
      'package.json',
      'icon.svg',
      'cordis.patch.yml',
      'README.md',
      'LICENSE',
      'docs/DETAIL.md',
      'docs/preview.svg',
      'lib/index.js',
      'lib/index.d.ts',
      'port/README.md',
      'port/overrides/using-superpowers/references/dsh-tools.md',
      'scripts/check-commit-messages.ts',
      'scripts/check-dsh-compat.ts',
      'scripts/check-lib-freshness.ts',
      'skills/using-superpowers/SKILL.md',
    ]
    for (const path of required) assert.ok(packed.includes(path), `pack must include ${path}`)
    for (const name of await readdir(join(packageRoot, 'locale'))) {
      if (name.endsWith('.json')) assert.ok(packed.includes(`locale/${name}`), `pack must include locale/${name}`)
    }
  })
})

describe('packaged skills', () => {
  it('holds one valid SKILL.md per skill directory', async () => {
    const skillsRoot = join(packageRoot, 'skills')
    const entries = await readdir(skillsRoot, { withFileTypes: true })
    const directories = entries.filter(entry => entry.isDirectory()).map(entry => entry.name)
    assert.ok(directories.length >= 15, `expected at least 15 skills, found ${directories.length}`)
    for (const directory of directories) {
      const text = await readFile(join(skillsRoot, directory, 'SKILL.md'), 'utf8')
      const parsed = parseSkillDocument(text)
      assert.equal(parsed.ok, true, `${directory}: ${parsed.ok ? '' : parsed.reason}`)
      if (!parsed.ok) continue
      assert.equal(parsed.frontmatter.name, directory)
      assert.equal(isSkillName(parsed.frontmatter.name), true)
      assert.ok(parsed.frontmatter.description.length > 0)
    }
  })

  it('keeps the upstream namespace prefix out of skill bodies', async () => {
    const skillsRoot = join(packageRoot, 'skills')
    const directories = (await readdir(skillsRoot, { withFileTypes: true }))
      .filter(entry => entry.isDirectory())
      .map(entry => entry.name)
    for (const directory of directories) {
      const text = await readFile(join(skillsRoot, directory, 'SKILL.md'), 'utf8')
      assert.doesNotMatch(text, /superpowers:/, `${directory} still uses the upstream namespace`)
    }
  })
})
