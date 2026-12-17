import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, it } from 'node:test'

import { packageRoot } from './helpers.ts'

async function readme(): Promise<string> {
  return readFile(join(packageRoot, 'README.md'), 'utf8')
}

/** GitHub's heading slug: lower case, punctuation dropped, spaces to hyphens. */
function slug(heading: string): string {
  return heading.trim().toLowerCase().replace(/[^\w\- ]+/g, '').replace(/ /g, '-')
}

function headings(text: string): string[] {
  return [...text.matchAll(/^#{2,4} (.+)$/gm)].map(match => slug(match[1] ?? ''))
}

function inPageAnchors(text: string): string[] {
  return [...text.matchAll(/\]\(#([^)]+)\)/g)].map(match => match[1] ?? '')
}

describe('README', () => {
  it('presents the bundle capabilities before its upstream input', async () => {
    const text = await readme()
    const capabilities = text.indexOf('## Capabilities')
    const firstParty = text.indexOf('## First-party work')
    const upstream = text.indexOf('## Upstream input')
    assert.ok(capabilities > -1, 'README needs a Capabilities section')
    assert.ok(firstParty > -1, 'README needs a First-party work section')
    assert.ok(upstream > -1, 'README needs an Upstream input section')
    assert.ok(capabilities < upstream, 'Capabilities comes before the upstream input')
    assert.ok(firstParty < upstream, 'First-party work comes before the upstream input')
    assert.doesNotMatch(text, /^## Upstream sync$/m)
  })

  it('resolves every in-page link', async () => {
    const text = await readme()
    const known = new Set(headings(text))
    for (const anchor of inPageAnchors(text)) {
      assert.ok(known.has(anchor), `README links to a missing heading #${anchor}`)
    }
  })

  it('lists every section in the contents', async () => {
    const text = await readme()
    const anchors = new Set(inPageAnchors(text))
    const sections = [...text.matchAll(/^## (.+)$/gm)]
      .map(match => slug(match[1] ?? ''))
      .filter(section => section !== 'contents')
    for (const section of sections) {
      assert.ok(anchors.has(section), `the contents list is missing #${section}`)
    }
  })

  it('keeps heading slugs unique', async () => {
    const all = headings(await readme())
    assert.equal(new Set(all).size, all.length, 'two headings share a slug')
  })
})
