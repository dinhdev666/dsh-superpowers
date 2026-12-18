import assert from 'node:assert/strict'
import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, it } from 'node:test'

import { packageRoot } from './helpers.ts'

const iconPath = join(packageRoot, 'icon.svg')

describe('plugin icon', () => {
  it('is a self-contained 36x36 SVG', async () => {
    const text = await readFile(iconPath, 'utf8')
    assert.match(text, /width="36" height="36" viewBox="0 0 36 36"/)
    assert.match(text, /aria-label="DSH Superpowers"/)
    for (const forbidden of ['<script', '<style', '<image', '<foreignObject', ' onload=']) {
      assert.doesNotMatch(text, new RegExp(forbidden), `icon must not contain ${forbidden}`)
    }
  })

  it('stays below the Plugin Manager icon size limit', async () => {
    const info = await stat(iconPath)
    assert.ok(info.size < 256 * 1024, `icon is ${info.size} bytes`)
  })
})
