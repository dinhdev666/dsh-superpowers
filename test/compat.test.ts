import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'

import {
  REGION_PROBES,
  VERIFIED_SDK_VERSIONS,
  deriveDisplayDocuments,
  missingPromptDeclarations,
  missingSkillDeclarations,
  runDynamicContract,
  standardSchemaProblems,
  waitForCondition,
} from '../scripts/check-dsh-compat.ts'
import { engineRequirementProblems, semverSatisfies } from '../scripts/lib/semver-range.ts'

import { packageRoot } from './helpers.ts'

const SKILL_DECLARATIONS = [
  'export const BUNDLED_SKILL_RANK = 600',
  'export interface SkillProviderObservation {',
  '  readonly candidates: readonly SkillCandidate[]',
  '  readonly complete: boolean',
  '}',
  'export interface SkillProvider {',
  '  readonly name: string',
  '  readonly list: (options: SkillLookupOptions) => Promise<readonly SkillCandidate[] | SkillProviderObservation>',
  '  readonly get: (candidate: SkillCandidate, options: SkillLookupOptions) => Promise<SkillDefinition | undefined>',
  '}',
  'export interface SkillCandidate extends SkillSummary {',
  '  readonly rank: number',
  '  readonly locator: unknown',
  '}',
  'export type SkillResourceBase =',
  "  | { readonly kind: 'directory'; readonly path: string }",
  "  | { readonly kind: 'url'; readonly url: string }",
  "export type SkillSource = 'custom' | 'bundled' | (string & {})",
  'export interface SkillProviderRegistry {',
  '  registerProvider(create: (control: SkillProviderControl) => SkillProvider): () => void',
  '}',
].join('\n')

const PROMPT_DECLARATIONS = [
  'export interface AssembleContext {',
  '  session?: Session',
  '  scope?: ScopeKey',
  '  signal?: AbortSignal',
  '}',
  'export interface PromptSection {',
  '  readonly name: string',
  '  readonly order: number',
  '  readonly text: string | ((context: AssembleContext) => string)',
  '  readonly interpolate?: boolean',
  '  readonly complete?: boolean',
  '  readonly replacement?: string',
  '  readonly retirement?: string',
  '}',
  'export class SystemPrompt {',
  '  section(section: PromptSection): () => void { return () => undefined }',
  '  async assemble(context: AssembleContext = {}): Promise<PromptAssembly> { return [] as unknown as PromptAssembly }',
  '}',
].join('\n')

describe('display-language compatibility matrix', () => {
  it('derives every shipped locale and its declared detail document from locale/*.json', async () => {
    const localeDir = join(packageRoot, 'locale')
    const documents = await deriveDisplayDocuments(localeDir)
    const files = (await readdir(localeDir)).filter((name) => name.endsWith('.json')).sort()
    const expected: { language: string; document: string }[] = []
    const details = new Map<string, string>()
    for (const name of files) {
      const parsed = JSON.parse(await readFile(join(localeDir, name), 'utf8')) as {
        meta: { detail: string }
      }
      const language = name.slice(0, -'.json'.length)
      details.set(language, parsed.meta.detail)
      expected.push({ language, document: parsed.meta.detail })
    }
    for (const probe of REGION_PROBES) {
      const document = details.get(probe.baseLanguage)
      assert.ok(document, `region probe ${probe.language} must name a shipped base locale`)
      expected.push({ language: probe.language, document })
    }
    assert.deepEqual(documents, expected)
    assert.equal(documents.length, files.length + REGION_PROBES.length)
    assert.equal(new Set(documents.map((entry) => entry.language)).size, documents.length)
    assert.deepEqual(
      REGION_PROBES.map((probe) => probe.language).sort(),
      ['pt-BR', 'zh-CN'],
    )
    assert.deepEqual(
      documents.find((entry) => entry.language === 'zh-CN'),
      { language: 'zh-CN', document: 'docs/DETAIL.zh.md' },
    )
    assert.deepEqual(
      documents.find((entry) => entry.language === 'pt-BR'),
      { language: 'pt-BR', document: 'docs/DETAIL.pt.md' },
    )
    assert.ok(documents.some((entry) => entry.language === 'zh' && entry.document === 'docs/DETAIL.zh.md'))
  })

  it('picks up a new locale file without editing the script', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-compat-locales-'))
    try {
      await writeFile(
        join(root, 'en.json'),
        JSON.stringify({ meta: { title: 'DSH Superpowers', detail: 'docs/DETAIL.md' } }),
      )
      await writeFile(
        join(root, 'zz.json'),
        JSON.stringify({ meta: { title: 'DSH Superpowers', detail: 'docs/DETAIL.zz.md' } }),
      )
      const documents = await deriveDisplayDocuments(root, [{ language: 'zz-ZZ', baseLanguage: 'zz' }])
      assert.deepEqual(documents, [
        { language: 'en', document: 'docs/DETAIL.md' },
        { language: 'zz', document: 'docs/DETAIL.zz.md' },
        { language: 'zz-ZZ', document: 'docs/DETAIL.zz.md' },
      ])
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('rejects a locale without a safe Markdown detail path and a missing probe base', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-compat-locales-'))
    try {
      await writeFile(join(root, 'en.json'), JSON.stringify({ meta: { detail: 'docs/DETAIL' } }))
      await assert.rejects(() => deriveDisplayDocuments(root, []), /meta\.detail must be a relative Markdown path/)
      await writeFile(join(root, 'en.json'), JSON.stringify({ meta: { detail: 'docs/DETAIL.md' } }))
      await assert.rejects(
        () => deriveDisplayDocuments(root, [{ language: 'pt-BR', baseLanguage: 'pt' }]),
        /region probe pt-BR needs locale\/pt\.json/,
      )
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})

describe('bounded readiness polling', () => {
  // The real registry mount needs the installed DSH SDK and stays covered by
  // `node scripts/check-dsh-compat.ts`; these tests cover the readiness
  // primitive it uses so the no-DSH suite still guards the polling logic.
  it('returns immediately when the condition is already true', async () => {
    let calls = 0
    const ready = await waitForCondition(() => {
      calls += 1
      return true
    }, { timeoutMs: 1000, intervalMs: 100 })
    assert.equal(ready, true)
    assert.equal(calls, 1)
  })

  it('polls until the condition becomes true', async () => {
    let calls = 0
    const ready = await waitForCondition(() => {
      calls += 1
      return calls >= 3
    }, { timeoutMs: 500, intervalMs: 2 })
    assert.equal(ready, true)
    assert.equal(calls, 3)
  })

  it('waits for a delayed prompt-section registration', async () => {
    const sections: { name?: string }[] = []
    setTimeout(() => sections.push({ name: 'superpowers:bootstrap' }), 5)
    const ready = await waitForCondition(
      () => sections.some((section) => section.name === 'superpowers:bootstrap'),
      { timeoutMs: 250, intervalMs: 2 },
    )
    assert.equal(ready, true)
    assert.deepEqual(sections, [{ name: 'superpowers:bootstrap' }])
  })

  it('gives up at the deadline instead of waiting forever', async () => {
    let calls = 0
    const ready = await waitForCondition(() => {
      calls += 1
      return false
    }, { timeoutMs: 25, intervalMs: 5 })
    assert.equal(ready, false)
    assert.ok(calls >= 2, `expected several polls, saw ${calls}`)
  })

  it('rejects invalid bounds', async () => {
    await assert.rejects(() => waitForCondition(() => true, { intervalMs: 0 }), /intervalMs/)
    await assert.rejects(() => waitForCondition(() => true, { timeoutMs: -1 }), /timeoutMs/)
  })
})

describe('DSH engine requirement', () => {
  it('accepts the target prerelease and later 0.4 releases', () => {
    for (const version of ['0.4.0-alpha.1', '0.4.0-alpha.2', '0.4.0-beta.1', '0.4.0', '0.4.7']) {
      assert.equal(semverSatisfies(version, '^0.4.0-alpha.1'), true, version)
    }
  })

  it('rejects older releases, the next minor, and unrelated prerelease tuples', () => {
    for (const version of ['0.3.0-rc.4', '0.3.9', '0.5.0-alpha.1', '0.5.0', '0.4.1-alpha.1']) {
      assert.equal(semverSatisfies(version, '^0.4.0-alpha.1'), false, version)
    }
  })

  it('supports exact, tilde, comparator, and union ranges', () => {
    assert.equal(semverSatisfies('0.4.0-alpha.1', '0.4.0-alpha.1'), true)
    assert.equal(semverSatisfies('0.4.0-beta.2', '~0.4.0-alpha.1'), true)
    assert.equal(semverSatisfies('0.4.9', '>=0.4.0-alpha.1 <0.5.0'), true)
    assert.equal(semverSatisfies('0.3.9', '^0.3.0-rc.2 || ^0.4.0-alpha.1'), true)
    assert.equal(semverSatisfies('0.4.1-alpha.1', '^0.3.0-rc.2 || ^0.4.0-alpha.1'), false)
  })

  it('reports stale, missing, and malformed engines.dsh declarations', () => {
    const stale = engineRequirementProblems('^0.3.0-rc.2', '0.4.0-alpha.1')
    assert.equal(stale.length, 1)
    assert.match(stale[0] ?? '', /installed DSH 0\.4\.0-alpha\.1 does not satisfy engines\.dsh \^0\.3\.0-rc\.2/)
    assert.deepEqual(engineRequirementProblems('^0.4.0-alpha.1', '0.4.0-alpha.1'), [])
    assert.match(engineRequirementProblems(undefined, '0.4.0-alpha.1').join('\n'), /non-empty SemVer range/)
    assert.match(engineRequirementProblems('workspace:*', '0.4.0-alpha.1').join('\n'), /not a supported SemVer range/)
    assert.equal(semverSatisfies('0.4.0-alpha..1', '^0.4.0-alpha.1'), false)
    assert.equal(semverSatisfies('0.4.0', '>=0.4.0 <0.5.0 ||'), false)
  })
})

describe('Standard Schema contract', () => {
  const valid = {
    '~standard': {
      version: 1,
      vendor: 'dsh-superpowers',
      validate: (value: unknown) => ({ value: value ?? {} }),
    },
  }

  it('accepts a synchronous version-1 schema with vendor and validate', () => {
    assert.deepEqual(standardSchemaProblems(valid), [])
    assert.deepEqual(
      standardSchemaProblems({
        '~standard': {
          version: 1,
          vendor: 'dsh-superpowers',
          validate: () => ({ issues: [{ message: 'config must be an object', path: [] }] }),
        },
      }),
      [],
    )
  })

  it('reports missing or malformed schema members', () => {
    assert.match(standardSchemaProblems(null).join('\n'), /Config must be an object/)
    assert.match(standardSchemaProblems({}).join('\n'), /must carry a "~standard" property/)
    assert.match(
      standardSchemaProblems({ '~standard': { ...valid['~standard'], version: 2 } }).join('\n'),
      /version must be 1/,
    )
    assert.match(
      standardSchemaProblems({ '~standard': { ...valid['~standard'], vendor: ' ' } }).join('\n'),
      /vendor must be a non-empty string/,
    )
    assert.match(
      standardSchemaProblems({ '~standard': { version: 1, vendor: 'x' } }).join('\n'),
      /validate must be a function/,
    )
  })

  it('reports asynchronous, throwing and malformed validate results', () => {
    const schema = (validate: (value: unknown) => unknown) => ({
      '~standard': { version: 1, vendor: 'dsh-superpowers', validate },
    })
    assert.match(
      standardSchemaProblems(schema(() => Promise.resolve({ value: {} }))).join('\n'),
      /must be synchronous/,
    )
    assert.match(
      standardSchemaProblems(schema(() => {
        throw new Error('boom')
      })).join('\n'),
      /validate\(undefined\) threw: boom/,
    )
    assert.match(standardSchemaProblems(schema(() => null)).join('\n'), /must return an object/)
    assert.match(standardSchemaProblems(schema(() => ({}))).join('\n'), /must return a value or issues result/)
    assert.match(
      standardSchemaProblems(schema(() => ({ issues: [{}] }))).join('\n'),
      /issue must carry a string message/,
    )
    assert.match(
      standardSchemaProblems(schema(() => ({ issues: 'no' }))).join('\n'),
      /issues must be an array/,
    )
  })
})

describe('static SDK declaration contracts', () => {
  it('accepts the verified skill-registry declarations', () => {
    assert.deepEqual(missingSkillDeclarations(SKILL_DECLARATIONS), [])
  })

  it('reports each missing or changed skill-registry declaration', () => {
    const missingObservation = SKILL_DECLARATIONS.replace('  readonly complete: boolean\n', '')
    assert.ok(missingSkillDeclarations(missingObservation).includes('SkillProviderObservation.complete: boolean'))

    const narrowList = SKILL_DECLARATIONS.replace(
      'Promise<readonly SkillCandidate[] | SkillProviderObservation>',
      'Promise<readonly SkillCandidate[]>',
    )
    assert.ok(
      missingSkillDeclarations(narrowList).includes('SkillProvider.list returns readonly SkillCandidate[] | SkillProviderObservation'),
    )

    const changedLocator = SKILL_DECLARATIONS.replace('readonly locator: unknown', 'readonly locator: string')
    assert.ok(missingSkillDeclarations(changedLocator).includes('SkillCandidate.locator: unknown'))

    const changedProvider = SKILL_DECLARATIONS.replace(
      'registerProvider(create: (control: SkillProviderControl) => SkillProvider): () => void',
      'registerProvider(create: () => unknown): () => void',
    )
    assert.ok(
      missingSkillDeclarations(changedProvider).includes(
        'registerProvider(create: (control: SkillProviderControl) => SkillProvider)',
      ),
    )
  })

  it('accepts the verified prompt declarations and reports changed optional fields', () => {
    assert.deepEqual(missingPromptDeclarations(PROMPT_DECLARATIONS), [])
    const withoutInterpolate = PROMPT_DECLARATIONS.replace('  readonly interpolate?: boolean\n', '')
    assert.ok(missingPromptDeclarations(withoutInterpolate).includes('PromptSection.interpolate?: boolean'))

    const changedContext = PROMPT_DECLARATIONS.replace('  scope?: ScopeKey\n', '  scope: ScopeKey\n')
    assert.ok(missingPromptDeclarations(changedContext).includes('AssembleContext.scope?: ScopeKey'))

    const changedAssemble = PROMPT_DECLARATIONS.replace(
      'async assemble(context: AssembleContext = {}): Promise<PromptAssembly>',
      'async assemble(context: AssembleContext): Promise<PromptAssembly>',
    )
    assert.ok(
      missingPromptDeclarations(changedAssemble).includes(
        'assemble(context: AssembleContext = {}): Promise<PromptAssembly>',
      ),
    )

    const missingInterface = PROMPT_DECLARATIONS.replace('export interface AssembleContext {', 'export interface Other {')
    assert.ok(missingPromptDeclarations(missingInterface).includes('interface AssembleContext'))
  })

  it('records the verified SDK versions and uses pnpm in its guidance', async () => {
    assert.equal(VERIFIED_SDK_VERSIONS.skill, '0.4.0-alpha.1')
    assert.equal(VERIFIED_SDK_VERSIONS.systemPrompt, '0.4.0-alpha.1')
    const source = await readFile(join(packageRoot, 'scripts', 'check-dsh-compat.ts'), 'utf8')
    assert.doesNotMatch(source, /\bnpm run build/)
    assert.match(source, /run pnpm run build first/)
    assert.match(source, /only `skills` is required/)
    assert.match(source, /`systemPrompt` is optional/)
  })
})

class FakeContext {
  skills: any
  logger: { warn: (message: string) => void } = { warn: () => undefined }
  readonly provided = new Map<string, any>()

  provide(name: string, service: any): void {
    this.provided.set(name, service)
    ;(this as any)[name] = service
  }

  inject(_services: readonly string[], callback: (context: any) => void): void {
    // The real Cordis nested-inject fiber settles after the outer apply().
    setTimeout(() => callback(this), 0)
  }

  async plugin(plugin: any): Promise<void> {
    const apply = typeof plugin === 'function' ? plugin : plugin?.apply
    if (typeof apply !== 'function') throw new Error('fake plugin has no apply()')
    await apply.call(plugin, this, {})
  }
}

class FakeSkillRegistry {
  readonly providers: any[] = []

  constructor(ctx: FakeContext) {
    ctx.skills = this
  }

  registerProvider(create: (control: any) => any): () => void {
    this.providers.push(create({ signal: new AbortController().signal, invalidate: () => undefined }))
    return () => undefined
  }

  async list(options: any): Promise<any[]> {
    const all: any[] = []
    for (const provider of this.providers) {
      const output = await provider.list(options)
      all.push(...(Array.isArray(output) ? output : output.candidates))
    }
    return all
  }

  async get(name: string, options: any): Promise<any> {
    for (const provider of this.providers) {
      const output = await provider.list(options)
      const candidates = Array.isArray(output) ? output : output.candidates
      const candidate = candidates.find((entry: any) => entry.name === name)
      if (candidate !== undefined) return provider.get(candidate, options)
    }
    return undefined
  }
}

interface FakePluginOptions {
  readonly candidates?: readonly any[]
  readonly content?: string
  readonly bootstrapText?: string
  readonly configVersion?: number
}

function fakePluginModule(options: FakePluginOptions = {}) {
  const candidates = options.candidates ?? [{
    name: 'fake-skill',
    description: 'A fake skill',
    invocation: { modelInvocable: true, userInvocable: true },
    source: 'custom',
    provider: 'fake',
    rank: 550,
    locator: { kind: 'fake' },
  }]
  const content = options.content ?? 'fake skill body'
  const bootstrapText = options.bootstrapText ?? 'You have superpowers. Fake bootstrap.'
  const sectionName = 'superpowers:bootstrap'
  const sectionOrder = 100
  return {
    BOOTSTRAP_SECTION_NAME: sectionName,
    BOOTSTRAP_ORDER: sectionOrder,
    inject: ['skills'],
    Config: {
      '~standard': {
        version: options.configVersion ?? 1,
        vendor: 'fake-sdk',
        validate: () => ({ value: {} }),
      },
    },
    apply(ctx: any): void {
      ctx.skills.registerProvider(() => ({
        name: 'fake',
        list: async () => candidates,
        get: async (candidate: any) => ({
          ...candidate,
          content,
          resourceBase: { kind: 'directory', path: '/tmp/fake-skill' },
        }),
      }))
      ctx.inject(['systemPrompt'], (scoped: any) => {
        scoped.systemPrompt.section({
          name: sectionName,
          order: sectionOrder,
          interpolate: false,
          text: (context: any) => {
            const header = context?.session?.header ?? {}
            if (header.origin === 'subagent') return ''
            if (typeof header.delegationDepth === 'number' && header.delegationDepth > 0) return ''
            return bootstrapText
          },
        })
      })
    },
  }
}

async function fakeLoader(plugin: any, url: string): Promise<any> {
  if (url === 'fake:cordis') return { Context: FakeContext }
  if (url === 'fake:skill') return { SkillRegistry: FakeSkillRegistry }
  if (url === 'fake:plugin') return plugin
  throw new Error(`unexpected module URL: ${url}`)
}

describe('dynamic compatibility mount with a fake SDK', () => {
  it('mounts a plugin through the same dynamic contract path', async () => {
    const report = await runDynamicContract({
      cordisUrl: 'fake:cordis',
      skillUrl: 'fake:skill',
      pluginUrl: 'fake:plugin',
      loadModule: (url) => fakeLoader(fakePluginModule(), url),
    })
    assert.deepEqual(report.problems, [])
    assert.equal(report.mountedSkills, 1)
    assert.equal(report.bootstrapRegistered, true)
    assert.ok(report.plugin, 'the loaded plugin module should be returned for the rank check')
  })

  it('catches a broken provider that lists no skills or cannot load a body', async () => {
    const empty = await runDynamicContract({
      cordisUrl: 'fake:cordis',
      skillUrl: 'fake:skill',
      pluginUrl: 'fake:plugin',
      loadModule: (url) => fakeLoader(fakePluginModule({ candidates: [] }), url),
    })
    assert.equal(empty.mountedSkills, 0)
    assert.ok(empty.problems.includes('the real registry listed 0 skills from this plugin'))

    const unreadable = await runDynamicContract({
      cordisUrl: 'fake:cordis',
      skillUrl: 'fake:skill',
      pluginUrl: 'fake:plugin',
      loadModule: (url) => fakeLoader(fakePluginModule({ content: '' }), url),
    })
    assert.ok(unreadable.problems.includes('the real registry could not load: fake-skill'))
  })

  it('catches a broken bootstrap provider and a non-standard Config schema', async () => {
    const badBootstrap = await runDynamicContract({
      cordisUrl: 'fake:cordis',
      skillUrl: 'fake:skill',
      pluginUrl: 'fake:plugin',
      loadModule: (url) => fakeLoader(fakePluginModule({ bootstrapText: 'missing marker' }), url),
    })
    assert.ok(
      badBootstrap.problems.some((problem) => problem.includes('provider must yield text containing "You have superpowers"')),
    )

    const badConfig = await runDynamicContract({
      cordisUrl: 'fake:cordis',
      skillUrl: 'fake:skill',
      pluginUrl: 'fake:plugin',
      loadModule: (url) => fakeLoader(fakePluginModule({ configVersion: 2 }), url),
    })
    assert.ok(badConfig.problems.includes('lib/index.js Config: "~standard".version must be 1'))
  })
})
