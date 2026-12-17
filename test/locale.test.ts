import assert from 'node:assert/strict'
import { readFile, readdir, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'

import { packageRoot } from './helpers.ts'

/**
 * The display languages DSH 0.3.0-rc.2 offers (`dsh-timeline/src/policy.ts`
 * `outputLanguages`), plus Vietnamese, which this bundle ships on request.
 */
const DSH_LANGUAGES = ['de', 'en', 'es', 'fr', 'ja', 'pt', 'ru', 'zh'] as const
const EXTRA_LANGUAGES = ['vi'] as const
const EXPECTED_LOCALES = [...DSH_LANGUAGES, ...EXTRA_LANGUAGES].sort()

interface LocaleFile {
  readonly meta?: {
    readonly title?: unknown
    readonly description?: unknown
    readonly detail?: unknown
  }
}

async function locale(language: string): Promise<LocaleFile> {
  return JSON.parse(await readFile(join(packageRoot, 'locale', `${language}.json`), 'utf8')) as LocaleFile
}

/** The single Markdown image line a detail document must be. */
const IMAGE_LINE = /^!\[([^\]]+)\]\(([^)\s]+)\)$/

async function detailOf(language: string): Promise<{ target: string; alt: string }> {
  const meta = (await locale(language)).meta
  const detail = meta?.detail
  assert.equal(typeof detail, 'string', `${language}: meta.detail must be a string`)
  assert.ok(typeof detail === 'string')
  assert.match(detail, /\.md$/, `${language}: meta.detail must name a Markdown file`)
  assert.ok(!detail.startsWith('/') && !detail.includes('\\') && !detail.split('/').includes('..'))
  const documentPath = join(packageRoot, detail)
  const info = await stat(documentPath).catch(() => undefined)
  assert.ok(info?.isFile(), `${language}: ${detail} does not exist`)
  const text = await readFile(documentPath, 'utf8')
  const lines = text.split('\n')
  assert.equal(lines.at(-1), '', `${language}: ${detail} must end with a newline`)
  const body = lines.slice(0, -1)
  assert.equal(body.length, 1, `${language}: ${detail} must be exactly one image line`)
  const match = IMAGE_LINE.exec(body[0] ?? '')
  assert.ok(match, `${language}: ${detail} is not a single Markdown image line`)
  const target = match?.[2] ?? ''
  const image = await stat(join(dirname(documentPath), target)).catch(() => undefined)
  assert.ok(image?.isFile(), `${language}: ${detail} references a missing image ${target}`)
  return { target, alt: match?.[1] ?? '' }
}

describe('locale files', () => {
  it('ships one locale per DSH display language plus Vietnamese', async () => {
    const files = (await readdir(join(packageRoot, 'locale')))
      .filter(name => name.endsWith('.json'))
      .map(name => name.slice(0, -'.json'.length))
      .sort()
    assert.deepEqual(files, EXPECTED_LOCALES)
  })

  it('declares a title and a description in every locale', async () => {
    for (const language of EXPECTED_LOCALES) {
      const meta = (await locale(language)).meta
      assert.equal(typeof meta?.title, 'string', `${language}: meta.title`)
      assert.equal(meta?.title, 'DSH Superpowers', `${language}: the title is the product name`)
      assert.equal(typeof meta?.description, 'string', `${language}: meta.description`)
      assert.ok((meta?.description as string).length > 80, `${language}: description is too short`)
    }
  })

  it('points every locale at its own single-image detail document', async () => {
    assert.equal((await locale('en')).meta?.detail, 'docs/DETAIL.md')
    for (const language of EXPECTED_LOCALES) {
      const { target, alt } = await detailOf(language)
      assert.equal(target, 'preview.svg', `${language}: the preview image is shared`)
      assert.ok(alt.trim().length > 0, `${language}: the image needs alternative text`)
    }
  })

  it('names the localized document for every non-English locale', async () => {
    for (const language of EXPECTED_LOCALES) {
      if (language === 'en') continue
      assert.equal((await locale(language)).meta?.detail, `docs/DETAIL.${language}.md`)
    }
  })

  it('answers the DSH language chain for zh-CN and pt-BR', async () => {
    // languageChain('zh-CN') = ['zh-cn', 'zh', 'en'], so zh.json serves it; a
    // region-tagged Portuguese user falls through pt-br to pt.json.
    const document = async (language: string): Promise<string | undefined> =>
      (await locale(language)).meta?.detail as string | undefined
    assert.equal(await document('zh'), 'docs/DETAIL.zh.md')
    assert.equal(await document('pt'), 'docs/DETAIL.pt.md')
  })

  it('names the using-superpowers entry point in every description', async () => {
    for (const language of EXPECTED_LOCALES) {
      const description = (await locale(language)).meta?.description as string
      assert.match(description, /using-superpowers/, `${language}: the description must name the entry point`)
    }
  })

  it('writes every non-English description in its own language', async () => {
    const english = (await locale('en')).meta?.description as string
    for (const language of EXPECTED_LOCALES) {
      if (language === 'en') continue
      assert.notEqual((await locale(language)).meta?.description, english, `${language}: still the English text`)
    }
  })

  it('names the upstream release every description is built from', async () => {
    const manifest = JSON.parse(await readFile(join(packageRoot, 'package.json'), 'utf8')) as {
      dsh?: { superpowersUpstream?: string }
    }
    const release = manifest.dsh?.superpowersUpstream as string
    for (const language of EXPECTED_LOCALES) {
      const description = (await locale(language)).meta?.description as string
      assert.ok(
        description.includes(`obra/superpowers ${release}`),
        `${language}: the description must name obra/superpowers ${release}`,
      )
    }
  })
})
