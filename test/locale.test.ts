import assert from 'node:assert/strict'
import { readFile, readdir, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'

import { REGION_PROBES, deriveDisplayDocuments } from '../scripts/check-dsh-compat.ts'

import { packageRoot } from './helpers.ts'

/**
 * The display languages DSH 0.4.0-alpha.1 offers (`dsh-timeline/src/policy.ts`
 * `outputLanguages`), plus Vietnamese, which this bundle ships on request. This
 * is the expected language policy; the shipped set and every detail-document
 * mapping are derived from `locale/*.json` and shared with the compatibility
 * check.
 */
const DSH_LANGUAGES = ['de', 'en', 'es', 'fr', 'ja', 'pt', 'ru', 'zh'] as const
const EXTRA_LANGUAGES = ['vi'] as const
type Language = (typeof DSH_LANGUAGES)[number] | (typeof EXTRA_LANGUAGES)[number]
const EXPECTED_LANGUAGE_POLICY: readonly string[] = [...DSH_LANGUAGES, ...EXTRA_LANGUAGES].sort()

/**
 * Native-language markers for each non-English locale. They are stems and
 * function words rather than whole translations, so copy edits stay free while
 * placeholder text or a copied English string is rejected. English shares none
 * of these markers; the test below asserts that, so the guard cannot go soft.
 */
const LANGUAGE_MARKERS: Record<Exclude<Language, 'en'>, { description: readonly RegExp[]; detail: readonly RegExp[] }> = {
  de: {
    description: [/\bfür\b/i, /\bund\b/i, /\bsitzung\b/i, /\bprojekt\b/i, /\bfähigkeiten\b/i, /\bwerkzeug\b/i, /\bdeinen\b/i, /\bneustart\b/i],
    detail: [/\bein(?:em|er|en)\b/i, /\bwobei\b/i, /\büber\b/i, /\bwerkzeug\b/i, /\bgeladen\b/i, /\bkatalog\b/i, /\bwird\b/i],
  },
  es: {
    description: [/\bcatálogo\b/i, /\bproyecto\b/i, /\bpropias?\b/i, /\bsesión\b/i, /\bmediante\b/i, /\bherramienta\b/i, /\bademás\b/i, /\binstalación\b/i, /\busuario\b/i],
    detail: [/\bdel\b/i, /\blistadas\b/i, /\bcatálogo\b/i, /\bagente\b/i, /\bcargada\b/i, /\bmediante\b/i, /\bherramienta\b/i],
  },
  fr: {
    description: [/\bcatalogue\b/i, /\bprojet\b/i, /\bchaque\b/i, /\bdémarre\b/i, /\bsystème\b/i, /\bnécessite\b/i, /\bpropres?\b/i, /\boutil\b/i, /\bhôte\b/i, /\bpartagé\b/i, /\bredémarrage\b/i],
    detail: [/\blistés\b/i, /\bcatalogue\b/i, /\bd'agent\b/i, /\bchargée\b/i, /\bl'outil\b/i],
  },
  ja: {
    description: [/バンドル/, /カタログ/, /プロジェクト/, /セッション/, /ブートストラップ/, /再起動/, /読み取り専用/, /優先/, /同梱/, /規律/],
    detail: [/エージェント/, /カタログ/, /並んだ/, /バンドル/, /読み込み済み/, /経由/, /ツール/],
  },
  pt: {
    description: [/\bcatálogo\b/i, /\bprojeto\b/i, /\bpróprias?\b/i, /\bsessão\b/i, /\bferramenta\b/i, /\binstalação\b/i, /\busuário\b/i, /\bvocê\b/i, /\bentão\b/i, /\breiniciar\b/i],
    detail: [/\bcatálogo\b/i, /\blistadas\b/i, /\bagente\b/i, /\bcarga(?:da|das)\b/i, /\bferramenta\b/i, /\bpela\b/i],
  },
  ru: {
    description: [/навык/i, /каталог/i, /проект/i, /сесси/i, /установк/i, /бутстрап/i, /системн/i, /ваш/i, /побежда/i, /одноимённ/i],
    detail: [/навык/i, /бандл/i, /каталог/i, /агент/i, /загруж/i, /инструмент/i],
  },
  vi: {
    description: [/danh mục/i, /dự án/i, /công cụ/i, /được/i, /phiên/i, /người dùng/i, /khởi động/i, /riêng/i, /của/i, /với/i],
    detail: [/của/i, /được/i, /liệt kê/i, /danh mục/i, /công cụ/i, /gói/i, /nạp/i],
  },
  zh: {
    description: [/套件/, /目录/, /项目/, /会话/, /引导/, /重启/, /只读/, /优先/, /安装/, /工具/],
    detail: [/套件/, /目录/, /其中/, /通过/, /工具/, /加载/, /列在/],
  },
}

/** At least two distinct native markers must appear in each localized field. */
const MINIMUM_MARKERS = 2

function markerHits(markers: readonly RegExp[], text: string): number {
  return markers.filter(marker => marker.test(text)).length
}

function markersFor(language: string): { description: readonly RegExp[]; detail: readonly RegExp[] } {
  assert.notEqual(language, 'en', 'English has no native-language marker profile')
  const profile = LANGUAGE_MARKERS[language as Exclude<Language, 'en'>]
  assert.ok(profile, `${language}: add a native-language marker profile for this locale`)
  return profile
}

interface LocaleFile {
  readonly meta?: {
    readonly title?: unknown
    readonly description?: unknown
    readonly detail?: unknown
  }
}

const LOCALE_DIR = join(packageRoot, 'locale')

async function shippedLanguages(): Promise<string[]> {
  return (await readdir(LOCALE_DIR))
    .filter(name => name.endsWith('.json'))
    .map(name => name.slice(0, -'.json'.length))
    .sort()
}

async function locale(language: string): Promise<LocaleFile> {
  return JSON.parse(await readFile(join(LOCALE_DIR, `${language}.json`), 'utf8')) as LocaleFile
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
    assert.deepEqual(await shippedLanguages(), EXPECTED_LANGUAGE_POLICY)
  })

  it('declares a title and a description in every locale', async () => {
    for (const language of await shippedLanguages()) {
      const meta = (await locale(language)).meta
      assert.equal(typeof meta?.title, 'string', `${language}: meta.title`)
      assert.equal(meta?.title, 'DSH Superpowers', `${language}: the title is the product name`)
      assert.equal(typeof meta?.description, 'string', `${language}: meta.description`)
      assert.ok((meta?.description as string).length > 80, `${language}: description is too short`)
    }
  })

  it('points every locale at its own single-image detail document', async () => {
    for (const language of await shippedLanguages()) {
      const { target, alt } = await detailOf(language)
      assert.equal(target, 'preview.svg', `${language}: the preview image is shared`)
      assert.ok(alt.trim().length > 0, `${language}: the image needs alternative text`)
    }
  })

  it('derives every detail document and region probe from the shared compatibility matrix', async () => {
    const languages = await shippedLanguages()
    const documents = await deriveDisplayDocuments(LOCALE_DIR)
    const shipped = new Set(languages)
    const baseDocuments = new Map(
      documents
        .filter(entry => shipped.has(entry.language))
        .map(entry => [entry.language, entry.document]),
    )
    assert.deepEqual([...baseDocuments.keys()].sort(), languages)
    for (const language of languages) {
      assert.equal(
        (await locale(language)).meta?.detail,
        baseDocuments.get(language),
        `${language}: meta.detail must match the shared display matrix`,
      )
    }
    for (const probe of REGION_PROBES) {
      assert.ok(languages.includes(probe.baseLanguage), `${probe.language}: base locale must ship`)
      assert.deepEqual(
        documents.find(entry => entry.language === probe.language),
        { language: probe.language, document: baseDocuments.get(probe.baseLanguage) },
        `${probe.language}: region probe must resolve through ${probe.baseLanguage}`,
      )
    }
    const nonEnglishDocuments = languages
      .filter(language => language !== 'en')
      .map(language => baseDocuments.get(language))
    assert.equal(
      new Set(nonEnglishDocuments).size,
      nonEnglishDocuments.length,
      'each non-English locale should name its own detail document',
    )
    assert.ok(
      !nonEnglishDocuments.includes(baseDocuments.get('en')),
      'no non-English locale should reuse the English detail document',
    )
  })

  it('names the using-superpowers entry point in every description', async () => {
    for (const language of await shippedLanguages()) {
      const description = (await locale(language)).meta?.description as string
      assert.match(description, /using-superpowers/, `${language}: the description must name the entry point`)
    }
  })

  it('chooses native-language markers that reject copied English copy', async () => {
    const english = await locale('en')
    const englishDescription = english.meta?.description as string
    const englishDetail = await detailOf('en')
    for (const language of await shippedLanguages()) {
      if (language === 'en') continue
      const profile = markersFor(language)
      assert.ok(
        markerHits(profile.description, englishDescription) < MINIMUM_MARKERS,
        `${language}: the description markers also match the English description`,
      )
      assert.ok(
        markerHits(profile.detail, englishDetail.alt) < MINIMUM_MARKERS,
        `${language}: the detail markers also match the English alternative text`,
      )
    }
  })

  it('writes every non-English description in its own language', async () => {
    const english = (await locale('en')).meta?.description as string
    for (const language of await shippedLanguages()) {
      if (language === 'en') continue
      const description = (await locale(language)).meta?.description as string
      assert.notEqual(description, english, `${language}: still the English text`)
      const hits = markerHits(markersFor(language).description, description)
      assert.ok(
        hits >= MINIMUM_MARKERS,
        `${language}: description has ${hits} native-language marker(s), expected at least ${MINIMUM_MARKERS}`,
      )
    }
  })

  it('writes every non-English detail alternative text in its own language', async () => {
    const english = (await detailOf('en')).alt
    for (const language of await shippedLanguages()) {
      if (language === 'en') continue
      const { alt } = await detailOf(language)
      assert.notEqual(alt, english, `${language}: still the English alternative text`)
      const hits = markerHits(markersFor(language).detail, alt)
      assert.ok(
        hits >= MINIMUM_MARKERS,
        `${language}: alternative text has ${hits} native-language marker(s), expected at least ${MINIMUM_MARKERS}`,
      )
    }
  })

  it('names the upstream release every description is built from', async () => {
    const manifest = JSON.parse(await readFile(join(packageRoot, 'package.json'), 'utf8')) as {
      dsh?: { superpowersUpstream?: string }
    }
    const release = manifest.dsh?.superpowersUpstream as string
    for (const language of await shippedLanguages()) {
      const description = (await locale(language)).meta?.description as string
      assert.ok(
        description.includes(`obra/superpowers ${release}`),
        `${language}: the description must name obra/superpowers ${release}`,
      )
    }
  })
})
