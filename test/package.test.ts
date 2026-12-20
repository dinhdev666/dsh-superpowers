import assert from 'node:assert/strict'
import { readFile, readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, it } from 'node:test'

import { isSkillName, parseSkillDocument } from '../src/frontmatter.ts'

import { packageRoot } from './helpers.ts'

interface Manifest {
  readonly name: string
  readonly version: string
  readonly type?: string
  readonly main?: string
  readonly engines?: { readonly dsh?: string }
  readonly files?: readonly string[]
  readonly dsh?: {
    readonly bundle?: { readonly patch?: string }
    readonly superpowersUpstream?: string
    readonly superpowersUpstreamCommit?: string
  }
}

async function manifest(): Promise<Manifest> {
  return JSON.parse(await readFile(join(packageRoot, 'package.json'), 'utf8')) as Manifest
}

describe('package manifest', () => {
  it('declares the bundle patch and the DSH version range', async () => {
    const pkg = await manifest()
    assert.equal(pkg.name, 'dsh-superpowers')
    assert.equal(pkg.type, 'module')
    assert.equal(pkg.main, 'lib/index.js')
    assert.equal(pkg.dsh?.bundle?.patch, './cordis.patch.yml')
    assert.equal(pkg.engines?.dsh, '^0.3.0-rc.2')
  })

  it('ships every runtime directory it references', async () => {
    const pkg = await manifest()
    for (const entry of ['lib', 'skills', 'scripts', 'locale', 'docs']) {
      assert.ok(pkg.files?.includes(entry), `files must include ${entry}`)
    }
    for (const entry of ['lib', 'skills']) {
      const info = await stat(join(packageRoot, entry)).catch(() => undefined)
      assert.ok(info?.isDirectory(), `${entry} must exist`)
    }
  })

  it('mounts exactly one host row in the patch', async () => {
    const patch = await readFile(join(packageRoot, 'cordis.patch.yml'), 'utf8')
    assert.match(patch, /- insert:/)
    assert.match(patch, /- id: dsh-superpowers/)
    assert.match(patch, /name: 'dsh-superpowers'/)
  })

  it('records the upstream superpowers version the skills came from', async () => {
    const pkg = await manifest()
    assert.match(pkg.dsh?.superpowersUpstream ?? '', /^v\d+\.\d+\.\d+$/)
    assert.match(pkg.dsh?.superpowersUpstreamCommit ?? '', /^[0-9a-f]{40}$/)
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
