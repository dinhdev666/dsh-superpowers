import assert from 'node:assert/strict'
import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, it } from 'node:test'

import { packageRoot } from './helpers.ts'

const iconPath = join(packageRoot, 'icon.svg')
const previewPath = join(packageRoot, 'docs', 'preview.svg')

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

describe('plugin preview', () => {
  it('is a self-contained 640x300 SVG without text or remote resources', async () => {
    const text = await readFile(previewPath, 'utf8')
    assert.match(text, /width="640" height="300" viewBox="0 0 640 300"/)
    for (const forbidden of ['<script', '<style', '<text', '<image', '<foreignObject', ' onload=', 'href="http']) {
      assert.doesNotMatch(text, new RegExp(forbidden), `preview must not contain ${forbidden}`)
    }
  })

  it('keeps the canvas transparent for both detail page themes', async () => {
    const text = await readFile(previewPath, 'utf8')
    assert.doesNotMatch(text, /<rect[^>]*width="640"[^>]*height="300"/)
    assert.doesNotMatch(text, /<svg[^>]*(?:style|background)/)
    assert.match(text, /fill-opacity="0\.08"/)
  })

  it('stays below the detail image size limit', async () => {
    const info = await stat(previewPath)
    assert.ok(info.size < 5 * 1024 * 1024, `preview is ${info.size} bytes`)
  })
})
