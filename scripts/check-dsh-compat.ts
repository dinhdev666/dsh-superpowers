#!/usr/bin/env node
/**
 * Check this plugin against the DeepSeek Harness (DSH) installed on this machine.
 *
 *   node scripts/check-dsh-compat.ts [node_modules-dir]
 *
 * The SDK is resolved from an explicit `[node_modules-dir]` argument first, then
 * `$DSH_NODE_MODULES`, then `$DSH_INSTALL_DIR` (the installed `@deepseek-ai/dsh`
 * package), then `$DSH_HOME/profiles/node_modules`. The argument is
 * authoritative: naming a directory that holds no SDK is an error, not a
 * fallback.
 *
 * A DSH installed from the desktop build lives inside `app.asar`, which a plain
 * `node` cannot read. When the SDK is only visible there, this script
 * re-executes itself through `$DSH_NODE_EXECUTABLE` with `ELECTRON_RUN_AS_NODE=1`,
 * which is the one runtime that can read an asar archive.
 *
 * What it checks:
 *   1. `@deepseek-ai/dsh-skill` and `@deepseek-ai/cordis` are present, and which
 *      versions they are.
 *   2. Static contract: the installed SDK still declares the provider interface
 *      this plugin implements (`registerProvider`, `SkillProvider.list/get`
 *      returning candidates or a `SkillProviderObservation`,
 *      `SkillProviderObservation.candidates/complete`,
 *      `SkillCandidate.locator/rank`, `SkillResourceBase` `'directory'`, the
 *      `'custom'` source bucket) and still ranks bundled roots at 600. When the
 *      SDK ships sources instead of `lib/types/index.d.ts`, the check reads
 *      `src/index.ts`. The prompt contract also checks the optional
 *      `PromptSection` fields, `AssembleContext`, and `SystemPrompt.assemble`.
 *   3. Dynamic contract: mount `lib/index.js` into the real `SkillRegistry` and
 *      read every skill back through it (`list()` and `get()`). The mount is
 *      exported as `runDynamicContract` with an injectable module loader, so
 *      the no-DSH tests exercise the same mount and bootstrap checks against a
 *      fake SDK.
 *   4. Rank: `PACKAGED_SKILL_RANK` in `lib/index.js` must stay below
 *      `BUNDLED_SKILL_RANK`, since that pair decides duplicate-name resolution.
 *   5. Display languages: the matrix is derived from `locale/*.json` and each
 *      file's `meta.detail`, plus explicit region probes for `zh-CN` and
 *      `pt-BR`; the installed detail reader must resolve every entry to that
 *      document rather than the English fallback.
 *   6. Bootstrap: only `skills` is required in `lib/index.js` `inject`;
 *      `systemPrompt` is optional and resolved through a nested `ctx.inject`.
 *      The plugin must register exactly one `superpowers:bootstrap` section
 *      (order 100, `interpolate` disabled) whose provider yields the bootstrap
 *      for a top-level session and withdraws it for a dispatched one, and its
 *      `Config` export must be a version-1 Standard Schema. The static half
 *      reads `@deepseek-ai/dsh-system-prompt`, a sibling package whose absence
 *      is only a note.
 *   7. Requirement: when the installation carries `@deepseek-ai/dsh`, the
 *      manifest's `engines.dsh` range must accept that exact version, including
 *      prerelease tags. A stale range is the same incompatibility the runtime
 *      compatibility gate refuses, even when every SDK contract still matches.
 *
 * The structural expectations below were verified against
 * `@deepseek-ai/dsh-skill` 0.4.0-alpha.1 and
 * `@deepseek-ai/dsh-system-prompt` 0.4.0-alpha.1, the SDK releases installed
 * with the desktop harness this package targets. A newer SDK is still checked
 * against the declared contracts rather than rejected by version number alone.
 *
 * Exits non-zero when any check fails, so a DSH upgrade can be re-verified with
 * one command.
 *
 * @module scripts/check-dsh-compat
 */
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { readFile, readdir } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { engineRequirementProblems } from './lib/semver-range.ts'
import { packageRoot } from './lib/skill-tree.ts'

/** The rank the installed SDK must keep giving packaged providers. */
const EXPECTED_BUNDLED_SKILL_RANK = 600

/** The system-prompt section this plugin's session bootstrap registers. */
const BOOTSTRAP_SECTION_NAME = 'superpowers:bootstrap'

/** Placement the bootstrap section must keep, between persona (0) and policy (500). */
const BOOTSTRAP_ORDER = 100

/** Wording the bootstrap provider must carry; shared with src/bootstrap.ts. */
const BOOTSTRAP_MARKER = 'You have superpowers'

/** The SDK releases the structural expectations in this module were verified against. */
export const VERIFIED_SDK_VERSIONS = {
  skill: '0.4.0-alpha.1',
  systemPrompt: '0.4.0-alpha.1',
} as const

/** A region-tagged display language and the shipped locale that serves it. */
export interface RegionProbe {
  readonly language: string
  readonly baseLanguage: string
}

/**
 * Region chains that need an explicit probe beyond the shipped locale files.
 * The installed reader tries `zh-cn`, `zh-CN`, then `zh`, and `pt-br`, `pt-BR`,
 * then `pt`.
 */
export const REGION_PROBES: readonly RegionProbe[] = [
  { language: 'zh-CN', baseLanguage: 'zh' },
  { language: 'pt-BR', baseLanguage: 'pt' },
]

/** One display language and the detail document it must resolve to. */
export interface DisplayDocument {
  readonly language: string
  readonly document: string
}

/**
 * Derive the display-language compatibility matrix from `locale/*.json` and
 * each file's `meta.detail`, then append the explicit region probes.
 * @param localeDir - directory that holds the shipped locale JSON files.
 * @param probes - regional chains to resolve through their base locale.
 * @returns one expected document per shipped locale and region probe.
 */
export async function deriveDisplayDocuments(
  localeDir: string,
  probes: readonly RegionProbe[] = REGION_PROBES,
): Promise<DisplayDocument[]> {
  const names = (await readdir(localeDir)).filter((name) => name.endsWith('.json')).sort()
  if (names.length === 0) throw new Error(`no locale/*.json files in ${localeDir}`)
  const documents: DisplayDocument[] = []
  const details = new Map<string, string>()
  for (const name of names) {
    const language = name.slice(0, -'.json'.length)
    let parsed: { meta?: { detail?: unknown } }
    try {
      parsed = JSON.parse(await readFile(join(localeDir, name), 'utf8')) as { meta?: { detail?: unknown } }
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      throw new Error(`locale/${name} is not valid JSON: ${reason}`)
    }
    const detail = parsed.meta?.detail
    if (
      typeof detail !== 'string'
      || detail.trim() === ''
      || detail.startsWith('/')
      || detail.includes('\\')
      || detail.split('/').includes('..')
      || !detail.endsWith('.md')
    ) {
      throw new Error(`locale/${name}: meta.detail must be a relative Markdown path`)
    }
    details.set(language, detail)
    documents.push({ language, document: detail })
  }
  for (const probe of probes) {
    const document = details.get(probe.baseLanguage)
    if (document === undefined) {
      throw new Error(`region probe ${probe.language} needs locale/${probe.baseLanguage}.json`)
    }
    documents.push({ language: probe.language, document })
  }
  return documents
}

/** One structural declaration the installed SDK must keep. */
interface DeclarationExpectation {
  readonly label: string
  /** Interface whose body the pattern is matched against, when scoped. */
  readonly block?: string
  readonly pattern: RegExp
}

/** Extract an interface body by name, balancing braces inside comments too. */
function interfaceBody(text: string, name: string): string | undefined {
  const match = new RegExp(`(?:export\\s+)?interface\\s+${name}\\b[^{]*\\{`).exec(text)
  if (match === null) return undefined
  let depth = 0
  for (let index = match.index + match[0].length - 1; index < text.length; index += 1) {
    const character = text[index]
    if (character === '{') depth += 1
    else if (character === '}') {
      depth -= 1
      if (depth === 0) return text.slice(match.index + match[0].length, index)
    }
  }
  return undefined
}

/** The skill-registry declarations this plugin's structural copy relies on. */
const SKILL_DECLARATIONS: readonly DeclarationExpectation[] = [
  {
    label: 'registerProvider(create: (control: SkillProviderControl) => SkillProvider)',
    pattern: /registerProvider\(create:\s*\(control:\s*SkillProviderControl\)\s*=>\s*SkillProvider\)/,
  },
  {
    label: 'SkillProvider.list returns readonly SkillCandidate[] | SkillProviderObservation',
    block: 'SkillProvider',
    pattern: /readonly list:\s*\(options:\s*SkillLookupOptions\)\s*=>\s*Promise<readonly SkillCandidate\[\]\s*\|\s*SkillProviderObservation>/,
  },
  {
    label: 'SkillProvider.get(candidate, options) returns a definition',
    block: 'SkillProvider',
    pattern: /readonly get:\s*\(candidate:\s*SkillCandidate,\s*options:\s*SkillLookupOptions\)\s*=>\s*Promise<SkillDefinition\s*\|\s*undefined>/,
  },
  {
    label: 'SkillProviderObservation.candidates: readonly SkillCandidate[]',
    block: 'SkillProviderObservation',
    pattern: /readonly candidates:\s*readonly SkillCandidate\[\]/,
  },
  {
    label: 'SkillProviderObservation.complete: boolean',
    block: 'SkillProviderObservation',
    pattern: /readonly complete:\s*boolean/,
  },
  {
    label: 'SkillCandidate.locator: unknown',
    block: 'SkillCandidate',
    pattern: /readonly locator:\s*unknown/,
  },
  {
    label: 'SkillCandidate.rank: number',
    block: 'SkillCandidate',
    pattern: /readonly rank:\s*number/,
  },
  { label: "SkillResourceBase kind 'directory'", pattern: /kind:\s*'directory'/ },
  { label: "SkillSource includes 'custom'", pattern: /'custom'/ },
]

/** The system-prompt declarations the bootstrap section relies on. */
const PROMPT_DECLARATIONS: readonly DeclarationExpectation[] = [
  {
    label: 'section(section: PromptSection): () => void',
    pattern: /section\(section:\s*PromptSection\)\s*:\s*\(\)\s*=>\s*void/,
  },
  {
    label: 'PromptSection.name: string',
    block: 'PromptSection',
    pattern: /readonly name:\s*string/,
  },
  {
    label: 'PromptSection.order: number',
    block: 'PromptSection',
    pattern: /readonly order:\s*number/,
  },
  {
    label: 'PromptSection.text as string | ((context: AssembleContext) => string)',
    block: 'PromptSection',
    pattern: /readonly text:\s*string\s*\|\s*\(\(context:\s*AssembleContext\)\s*=>\s*string\)/,
  },
  {
    label: 'PromptSection.interpolate?: boolean',
    block: 'PromptSection',
    pattern: /readonly interpolate\?:\s*boolean/,
  },
  {
    label: 'PromptSection.complete?: boolean',
    block: 'PromptSection',
    pattern: /readonly complete\?:\s*boolean/,
  },
  {
    label: 'PromptSection.replacement?: string',
    block: 'PromptSection',
    pattern: /readonly replacement\?:\s*string/,
  },
  {
    label: 'PromptSection.retirement?: string',
    block: 'PromptSection',
    pattern: /readonly retirement\?:\s*string/,
  },
  {
    label: 'AssembleContext.session?: Session',
    block: 'AssembleContext',
    pattern: /session\?:\s*Session/,
  },
  {
    label: 'AssembleContext.scope?: ScopeKey',
    block: 'AssembleContext',
    pattern: /scope\?:\s*ScopeKey/,
  },
  {
    label: 'AssembleContext.signal?: AbortSignal',
    block: 'AssembleContext',
    pattern: /signal\?:\s*AbortSignal/,
  },
  {
    label: 'assemble(context: AssembleContext = {}): Promise<PromptAssembly>',
    pattern: /assemble\(context:\s*AssembleContext\s*=\s*\{\}\)\s*:\s*Promise<PromptAssembly>/,
  },
]

/** The declaration labels that are absent from one installed SDK text. */
function missingDeclarations(
  text: string,
  expectations: readonly DeclarationExpectation[],
): string[] {
  const missing: string[] = []
  for (const expectation of expectations) {
    let subject = text
    if (expectation.block !== undefined) {
      const body = interfaceBody(text, expectation.block)
      if (body === undefined) {
        missing.push(`interface ${expectation.block}`)
        continue
      }
      subject = body
    }
    if (!expectation.pattern.test(subject)) missing.push(expectation.label)
  }
  return missing
}

/** Skill-registry declarations missing from an installed SDK's source or types. */
export function missingSkillDeclarations(text: string): string[] {
  return missingDeclarations(text, SKILL_DECLARATIONS)
}

/** System-prompt declarations missing from an installed SDK's source or types. */
export function missingPromptDeclarations(text: string): string[] {
  return missingDeclarations(text, PROMPT_DECLARATIONS)
}

/**
 * Check the Standard Schema surface Cordis expects from a row `Config` export.
 * @param schema - the exported `Config` value.
 * @returns every shape problem; empty when the schema is usable.
 */
export function standardSchemaProblems(schema: unknown): string[] {
  if (schema === null || typeof schema !== 'object') {
    return ['Config must be an object carrying "~standard"']
  }
  const standard = (schema as Record<string, unknown>)['~standard']
  if (standard === null || typeof standard !== 'object') {
    return ['Config must carry a "~standard" property']
  }
  const record = standard as Record<string, unknown>
  const problems: string[] = []
  if (record.version !== 1) problems.push('"~standard".version must be 1')
  if (typeof record.vendor !== 'string' || record.vendor.trim() === '') {
    problems.push('"~standard".vendor must be a non-empty string')
  }
  if (typeof record.validate !== 'function') {
    problems.push('"~standard".validate must be a function')
    return problems
  }
  let result: unknown
  try {
    result = (record.validate as (value: unknown) => unknown)(undefined)
  } catch (error) {
    problems.push(`"~standard".validate(undefined) threw: ${error instanceof Error ? error.message : String(error)}`)
    return problems
  }
  if (result !== null && typeof result === 'object' && 'then' in result) {
    problems.push('"~standard".validate must be synchronous')
    return problems
  }
  if (result === null || typeof result !== 'object') {
    problems.push('"~standard".validate must return an object')
    return problems
  }
  const output = result as { value?: unknown; issues?: unknown }
  if (output.issues !== undefined) {
    if (!Array.isArray(output.issues)) {
      problems.push('"~standard".validate().issues must be an array')
    } else {
      for (const issue of output.issues) {
        if (
          issue === null
          || typeof issue !== 'object'
          || typeof (issue as { message?: unknown }).message !== 'string'
        ) {
          problems.push('each "~standard".validate() issue must carry a string message')
          break
        }
      }
    }
  } else if (!('value' in output)) {
    problems.push('"~standard".validate() must return a value or issues result')
  }
  return problems
}

/** Bounds for {@link waitForCondition}. */
export interface WaitOptions {
  readonly timeoutMs?: number
  readonly intervalMs?: number
}

/**
 * Poll a readiness predicate with a bounded deadline instead of relying on a
 * fixed scheduler delay.
 * @param predicate - checked immediately and after each interval.
 * @param options - deadline and poll interval.
 * @returns true when the predicate became true before the deadline.
 */
export async function waitForCondition(
  predicate: () => boolean,
  options: WaitOptions = {},
): Promise<boolean> {
  const timeoutMs = options.timeoutMs ?? 2000
  const intervalMs = options.intervalMs ?? 5
  if (!Number.isFinite(timeoutMs) || timeoutMs < 0) throw new RangeError('timeoutMs must be a non-negative finite number')
  if (!Number.isFinite(intervalMs) || intervalMs <= 0) throw new RangeError('intervalMs must be a positive finite number')
  const deadline = Date.now() + timeoutMs
  for (;;) {
    if (predicate()) return true
    const remaining = deadline - Date.now()
    if (remaining <= 0) return false
    await new Promise<void>((resolve) => setTimeout(resolve, Math.min(intervalMs, remaining)))
  }
}

/** Module URLs and loader needed for the dynamic compatibility mount. */
export interface DynamicContractOptions {
  readonly cordisUrl: string
  readonly skillUrl: string
  readonly pluginUrl: string
  readonly loadModule: (url: string) => Promise<any>
}

/** What one dynamic mount observed. */
export interface DynamicContractReport {
  readonly problems: readonly string[]
  /** Number of skills listed, or undefined when the mount failed before listing. */
  readonly mountedSkills?: number
  /** True when exactly one bootstrap section was registered. */
  readonly bootstrapRegistered: boolean
  /** The loaded plugin module, retained for the separate rank check. */
  readonly plugin?: any
}

/**
 * Mount the built plugin into a Cordis Context and SkillRegistry and run the
 * dynamic and bootstrap contracts. The module loader is injectable so the
 * no-DSH tests can exercise this exact path with a fake SDK; the CLI passes
 * dynamic import and the real installed SDK URLs.
 * @param options - SDK and plugin URLs plus the module loader.
 * @returns every dynamic contract problem and the observed mount facts.
 */
export async function runDynamicContract(options: DynamicContractOptions): Promise<DynamicContractReport> {
  const problems: string[] = []
  let mountedSkills: number | undefined
  let bootstrapRegistered = false
  let plugin: any
  try {
    const { Context } = await options.loadModule(options.cordisUrl)
    const sdk = await options.loadModule(options.skillUrl)
    const ctx: any = new Context()
    new sdk.SkillRegistry(ctx) // registers itself as ctx.skills

    // `systemPrompt` is a service of its own package, which the bare
    // `Context` above does not mount, so hand the plugin a stub that records
    // what it registers. Passing it as a host object is deliberate: a bare
    // service holds its own state with `new`, so no provide() hook can fill
    // the slot for an instance that was never constructed.
    const registeredSections: any[] = []
    const warnings: string[] = []
    const systemPromptStub = {
      section: (section: any): (() => void) => {
        registeredSections.push(section)
        return () => undefined
      }
    }
    const built = await options.loadModule(options.pluginUrl)
    plugin = built
    // Provide the optional prompt service through Cordis so the plugin
    // exercises its real nested `ctx.inject`, not a direct apply() call that
    // bypasses the dependency contract.
    ctx.provide('systemPrompt', systemPromptStub)
    ctx.logger = { warn: (message: string) => { warnings.push(message) } }
    await ctx.plugin(built)
    // The nested `ctx.inject` fiber settles after the outer plugin load, so
    // poll for its section with a bounded deadline instead of a fixed sleep.
    await waitForCondition(() =>
      registeredSections.some((section) => section?.name === BOOTSTRAP_SECTION_NAME),
    )

    const summaries = await ctx.skills.list({})
    mountedSkills = summaries.length
    if (summaries.length === 0) problems.push('the real registry listed 0 skills from this plugin')

    const broken: string[] = []
    for (const summary of summaries) {
      const loaded = await ctx.skills.get(summary.name, {})
      if (!loaded?.content?.trim()) broken.push(summary.name)
      else if (loaded.resourceBase?.kind !== 'directory') broken.push(`${summary.name} (resourceBase)`)
    }
    if (broken.length > 0) problems.push(`the real registry could not load: ${broken.join(', ')}`)

    // ---- 6b. bootstrap: the section the plugin registered ------------------
    if (built.BOOTSTRAP_SECTION_NAME !== BOOTSTRAP_SECTION_NAME) {
      problems.push(`lib/index.js exports BOOTSTRAP_SECTION_NAME=${String(built.BOOTSTRAP_SECTION_NAME)}, expected ${BOOTSTRAP_SECTION_NAME}`)
    }
    if (built.BOOTSTRAP_ORDER !== BOOTSTRAP_ORDER) {
      problems.push(`lib/index.js exports BOOTSTRAP_ORDER=${String(built.BOOTSTRAP_ORDER)}, expected ${BOOTSTRAP_ORDER}`)
    }
    const injected = Array.isArray(built.inject) ? built.inject : []
    const missingInject = ['skills'].filter((service) => !injected.includes(service))
    if (missingInject.length > 0) {
      problems.push(`lib/index.js inject is ${JSON.stringify(built.inject)}; it must name ${missingInject.join(' and ')}`)
    }
    for (const problem of standardSchemaProblems(built.Config)) {
      problems.push(`lib/index.js Config: ${problem}`)
    }

    const found = registeredSections.filter((section) => section?.name === BOOTSTRAP_SECTION_NAME)
    if (found.length !== 1) {
      problems.push(
        `the plugin registered ${found.length} '${BOOTSTRAP_SECTION_NAME}' section(s), expected exactly one; ` +
          `registered: ${registeredSections.map((section) => section?.name).join(', ') || '(none)'}`
      )
    } else {
      bootstrapRegistered = true
      const section = found[0]
      if (section.order !== BOOTSTRAP_ORDER) {
        problems.push(`'${BOOTSTRAP_SECTION_NAME}' must register at order ${BOOTSTRAP_ORDER}, not ${String(section.order)}`)
      }
      if (section.interpolate !== false) {
        problems.push(`'${BOOTSTRAP_SECTION_NAME}' must disable interpolation (interpolate === false), not ${String(section.interpolate)}`)
      }
      const provider = section.text
      if (typeof provider !== 'function') {
        problems.push(`'${BOOTSTRAP_SECTION_NAME}'.text must be a provider function, not ${typeof provider}`)
      } else {
        const topLevel = provider({ session: { header: {} } })
        if (typeof topLevel !== 'string' || !topLevel.includes(BOOTSTRAP_MARKER)) {
          const detail = warnings.length > 0 ? `warnings: ${warnings.join('; ')}` : 'no warning was logged'
          problems.push(`'${BOOTSTRAP_SECTION_NAME}' provider must yield text containing "${BOOTSTRAP_MARKER}" for a top-level session (${detail})`)
        }
        // Dispatch classification uses origin, with depth as the fallback.
        const childContexts: [string, any][] = [
          ["origin: 'subagent'", { session: { header: { origin: 'subagent' } } }],
          ['delegationDepth: 1', { session: { header: { delegationDepth: 1 } } }]
        ]
        for (const [label, childContext] of childContexts) {
          const child = provider(childContext)
          if (child !== '') {
            problems.push(`'${BOOTSTRAP_SECTION_NAME}' provider must yield '' for a subagent session (${label}), not ${JSON.stringify(child).slice(0, 40)}`)
          }
        }
        const topLevelContexts: [string, any][] = [
          ["origin: 'side' with parentSession", { session: { header: { origin: 'side', parentSession: 'session-1' } } }],
          ["origin: 'rewind' with parentSession", { session: { header: { origin: 'rewind', parentSession: 'session-1' } } }],
          ['historical fork with parentSession only', { session: { header: { parentSession: 'session-1' } } }]
        ]
        for (const [label, topLevelContext] of topLevelContexts) {
          const topLevel = provider(topLevelContext)
          if (typeof topLevel !== 'string' || !topLevel.includes(BOOTSTRAP_MARKER)) {
            problems.push(`'${BOOTSTRAP_SECTION_NAME}' provider must keep the bootstrap for a top-level session (${label})`)
          }
        }
      }
    }
  } catch (error) {
    const reason = error instanceof Error ? error.message.split('\n')[0] : String(error)
    problems.push(`mounting into the real SkillRegistry failed: ${reason}`)
  }
  return { problems, mountedSkills, bootstrapRegistered, plugin }
}

/** Stops the asar re-exec from recursing. */
const REEXEC_MARKER = 'DSH_COMPAT_REEXEC'

/** Run the compatibility check against the installed SDK. */
async function main(): Promise<void> {
  const problems: string[] = []
  const notes: string[] = []
  const fail = (message: string): void => {
    problems.push(message)
  }
  const note = (message: string): void => {
    notes.push(message)
  }

  const args = process.argv.slice(2)
  const cliDir = args.find((arg) => !arg.startsWith('--'))
  const dshHome = process.env.DSH_HOME ?? join(process.env.USERPROFILE ?? process.env.HOME ?? '', '.dsh')

  const isAsarPath = (value: string): boolean => /\.asar([\\/]|$)/i.test(value)

  /** The `node_modules` root that owns a package directory. */
  function modulesRootFrom(start: string): string {
    let dir = resolve(start)
    for (let depth = 0; depth < 8; depth += 1) {
      if (basename(dir) === 'node_modules') return dir
      const parent = dirname(dir)
      if (parent === dir) break
      dir = parent
    }
    return join(resolve(start), 'node_modules')
  }

  const roots: { root: string; label: string }[] = []
  const addRoot = (root: string, label: string): void => {
    const normalized = resolve(root)
    const duplicate = roots.some((entry) =>
      process.platform === 'win32'
        ? entry.root.toLowerCase() === normalized.toLowerCase()
        : entry.root === normalized
    )
    if (!duplicate) roots.push({ root: normalized, label })
  }

  // An explicit argument wins: the caller asked for that installation on purpose.
  if (cliDir !== undefined) addRoot(cliDir, 'argument')
  if (process.env.DSH_NODE_MODULES) addRoot(process.env.DSH_NODE_MODULES, '$DSH_NODE_MODULES')
  if (process.env.DSH_INSTALL_DIR) addRoot(modulesRootFrom(process.env.DSH_INSTALL_DIR), '$DSH_INSTALL_DIR')
  addRoot(join(dshHome, 'profiles', 'node_modules'), '$DSH_HOME/profiles/node_modules')

  interface SdkLocation {
    root: string
    label: string
    skillDir: string
    cordisDir: string
    skillManifestPath: string
    cordisManifestPath: string
  }

  /** Declaration files this check reads, in the order a package may ship them. */
  function declarationCandidates(declaredTypes: string): string[] {
    return [...new Set([declaredTypes, 'lib/types/index.d.ts', 'src/index.ts'])]
  }

  /** Reads the first declaration file a package directory actually ships. */
  async function readDeclarations(
    dir: string,
    declaredTypes: string,
  ): Promise<{ rel: string; text: string } | null> {
    for (const rel of declarationCandidates(declaredTypes)) {
      const full = resolve(dir, rel)
      if (!existsSync(full)) continue
      return { rel, text: await readFile(full, 'utf8') }
    }
    return null
  }

  function locateSdk(root: string, label: string): SdkLocation | null {
    const skillDir = join(root, '@deepseek-ai', 'dsh-skill')
    const cordisDir = join(root, '@deepseek-ai', 'cordis')
    const skillManifestPath = join(skillDir, 'package.json')
    const cordisManifestPath = join(cordisDir, 'package.json')
    if (!existsSync(skillManifestPath) || !existsSync(cordisManifestPath)) return null
    return { root, label, skillDir, cordisDir, skillManifestPath, cordisManifestPath }
  }

  function findSdk(): SdkLocation | null {
    for (const entry of roots) {
      const found = locateSdk(entry.root, entry.label)
      if (found) return found
    }
    return null
  }

  const sdkRequired =
    args.includes('--require') || process.env.DSH_COMPAT_REQUIRE === '1' || cliDir !== undefined

  // An explicit directory is authoritative: silently checking a different
  // installation than the one the caller named would be worse than failing.
  const argRoot = cliDir === undefined ? null : resolve(cliDir)
  let located: SdkLocation | null = null
  let resolutionFailure: string | undefined

  if (argRoot === null) {
    located = findSdk()
  } else {
    located = locateSdk(argRoot, 'argument')
    if (!located) {
      resolutionFailure =
        `no DSH SDK in ${argRoot}\n` +
        `       expected ${join(argRoot, '@deepseek-ai', 'dsh-skill')} and ${join(argRoot, '@deepseek-ai', 'cordis')}`
    }
  }

  // A DSH installed from the desktop build keeps the SDK inside app.asar, which a
  // plain node cannot read at all. Re-exec through the Electron runtime, which can.
  if (!located) {
    // Only the installation actually being checked justifies a re-exec: a plain
    // directory argument cannot become readable by changing runtime.
    const asarRoot =
      argRoot !== null
        ? isAsarPath(argRoot)
          ? { root: argRoot, label: 'argument' }
          : undefined
        : roots.find((entry) => isAsarPath(entry.root))
    const runtime = process.env.DSH_NODE_EXECUTABLE
    if (asarRoot && runtime && existsSync(runtime) && process.env[REEXEC_MARKER] !== '1') {
      console.log(`check-dsh-compat: the DSH SDK lives inside an asar archive`)
      console.log(`  ${asarRoot.root} is unreadable to this runtime (node ${process.versions.node})`)
      console.log(`  re-executing through ${runtime} with ELECTRON_RUN_AS_NODE=1`)
      const result = spawnSync(runtime, [fileURLToPath(import.meta.url), ...args], {
        stdio: 'inherit',
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', [REEXEC_MARKER]: '1' }
      })
      if (result.error) {
        console.error(`check-dsh-compat: re-exec through $DSH_NODE_EXECUTABLE failed: ${result.error.message}`)
        process.exit(1)
      }
      process.exit(result.status ?? 1)
    }
  }

  if (!located && sdkRequired) {
    fail(
      resolutionFailure ??
        'no DSH SDK found at any of:\n' +
          roots.map((entry) => `         ${entry.root}  (${entry.label})`).join('\n') +
          '\n       pass the installation node_modules directory, or set $DSH_INSTALL_DIR'
    )
  }

  if (!located && !sdkRequired) {
    console.log('check-dsh-compat: SKIPPED - no DSH installation found on this machine')
    console.log(`  looked in ${roots.map((entry) => entry.root).join(', ')}`)
    console.log('  nothing to compare against, so the plugin is unchecked here (not failed).')
    console.log('  pass a path or --require to make a missing SDK an error.')
    process.exit(0)
  }

  let bundledRank: number | undefined

  if (located) {
    const skillManifest = JSON.parse(await readFile(located.skillManifestPath, 'utf8'))
    const cordisManifest = JSON.parse(await readFile(located.cordisManifestPath, 'utf8'))
    console.log(`dsh SDK      : @deepseek-ai/dsh-skill ${skillManifest.version} + cordis ${cordisManifest.version}`)
    console.log(`               ${located.skillDir}  (from ${located.label})`)

    // ---- 7. requirement: the installed DSH must accept engines.dsh ----------
    const cliManifestPath = join(located.root, '@deepseek-ai', 'dsh', 'package.json')
    let installedDshVersion: string | undefined
    if (existsSync(cliManifestPath)) {
      const cliManifest = JSON.parse(await readFile(cliManifestPath, 'utf8'))
      if (cliManifest.name === '@deepseek-ai/dsh' && typeof cliManifest.version === 'string') {
        installedDshVersion = cliManifest.version
      }
    }
    if (installedDshVersion === undefined) {
      note(`@deepseek-ai/dsh is not installed beside the SDK, so engines.dsh was not checked against a runtime version`)
    } else {
      const pluginManifest = JSON.parse(await readFile(join(packageRoot, 'package.json'), 'utf8'))
      const requirement = engineRequirementProblems(pluginManifest.engines?.dsh, installedDshVersion)
      if (requirement.length > 0) {
        for (const problem of requirement) fail(problem)
      } else {
        console.log(`engines.dsh  : ${pluginManifest.engines.dsh} accepts installed DSH ${installedDshVersion}`)
      }
    }

    /** Resolve a package's ESM entry the way Node does: exports["."] then main. */
    const packageEntry = (dir: string, manifest: any): string | null => {
      const exported = manifest.exports?.['.']
      const target =
        (typeof exported === 'string' ? exported : (exported?.default ?? exported?.import)) ??
        manifest.module ??
        manifest.main
      return typeof target === 'string' ? pathToFileURL(resolve(dir, target)).href : null
    }

    // ---- 2. static contract against the installed declarations -----------------
    const declaredTypes = typeof skillManifest.types === 'string' ? skillManifest.types : 'lib/types/index.d.ts'
    // The SDK ships its sources. Recent installs declare lib/types/index.d.ts and
    // then ship only src/, so fall back to the source that declares the contract.
    const declarations = await readDeclarations(located.skillDir, declaredTypes)
    if (declarations === null) {
      fail(
        `the installed SDK ships none of the declaration files this check reads: ${
          declarationCandidates(declaredTypes).join(', ')
        }`
      )
    } else {
      const declared = declarations.text
      console.log(`declarations : ${declarations.rel}${declarations.rel === declaredTypes ? '' : ` (declared ${declaredTypes} is absent)`}`)

      for (const label of missingSkillDeclarations(declared)) {
        fail(`installed @deepseek-ai/dsh-skill no longer declares: ${label}`)
      }

      const rank = /BUNDLED_SKILL_RANK\s*=\s*(\d+)/.exec(declared)
      if (!rank) {
        fail('installed SDK no longer declares BUNDLED_SKILL_RANK')
      } else if (Number(rank[1]) !== EXPECTED_BUNDLED_SKILL_RANK) {
        bundleRankMismatch(Number(rank[1]), fail)
      } else {
        bundledRank = Number(rank[1])
      }
    }

    // ---- 6a. bootstrap: static contract of the system-prompt service ----------
    // The section registry lives in a sibling package; an installation without it
    // cannot carry the bootstrap, so its absence is a note rather than a failure,
    // exactly as for @deepseek-ai/dsh-plugin-detail below.
    const systemPromptDir = join(located.root, '@deepseek-ai', 'dsh-system-prompt')
    const systemPromptManifestPath = join(systemPromptDir, 'package.json')
    if (!existsSync(systemPromptManifestPath)) {
      note('@deepseek-ai/dsh-system-prompt is not installed, so the bootstrap section contract was not checked')
    } else {
      const systemPromptManifest = JSON.parse(await readFile(systemPromptManifestPath, 'utf8'))
      const declaredTypes = typeof systemPromptManifest.types === 'string'
        ? systemPromptManifest.types
        : 'lib/types/index.d.ts'
      const declarations = await readDeclarations(systemPromptDir, declaredTypes)
      if (declarations === null) {
        fail(
          `@deepseek-ai/dsh-system-prompt ships none of the declaration files this check reads: ${
            declarationCandidates(declaredTypes).join(', ')
          }`
        )
      } else {
        console.log(`prompt decls : ${declarations.rel} (from @deepseek-ai/dsh-system-prompt)`)
        for (const label of missingPromptDeclarations(declarations.text)) {
          fail(`installed @deepseek-ai/dsh-system-prompt no longer declares: ${label}`)
        }
      }
    }

    // ---- 3. dynamic contract: mount into the real registry ---------------------
    const libEntry = join(packageRoot, 'lib', 'index.js')
    let built: any
    if (!existsSync(libEntry)) {
      fail('lib/index.js is missing, so the plugin cannot be mounted; run pnpm run build first')
    } else {
      const cordisUrl = packageEntry(located.cordisDir, cordisManifest)
      const skillUrl = packageEntry(located.skillDir, skillManifest)
      if (!cordisUrl || !skillUrl) {
        fail('the installed SDK packages declare no importable entry point')
      } else {
        const report = await runDynamicContract({
          cordisUrl,
          skillUrl,
          pluginUrl: pathToFileURL(libEntry).href,
          loadModule: (url) => import(url),
        })
        built = report.plugin
        for (const problem of report.problems) fail(problem)
        if (report.mountedSkills !== undefined) {
          console.log(`mounted      : ${report.mountedSkills} skills listed and read through the real SkillRegistry`)
        }
        if (report.bootstrapRegistered) {
          console.log(`bootstrap    : system-prompt section ${BOOTSTRAP_SECTION_NAME} registered (order ${BOOTSTRAP_ORDER}, subagent sessions skipped)`)
        }
      }
    }

    // ---- 4. rank ---------------------------------------------------------------
    const ours = existsSync(libEntry) ? await packagedRank(built, dirname(libEntry)) : undefined
    if (existsSync(libEntry) && ours === undefined) {
      fail('the built plugin declares no PACKAGED_SKILL_RANK, so the rank cannot be compared')
    } else if (ours !== undefined && bundledRank !== undefined) {
      const value = ours
      const relation = value < bundledRank ? 'below' : value > bundledRank ? 'above' : 'equal to'
      console.log(`rank         : PACKAGED_SKILL_RANK=${value} is ${relation} BUNDLED_SKILL_RANK=${bundledRank}`)
      if (value >= bundledRank) {
        fail(`PACKAGED_SKILL_RANK (${value}) must stay below BUNDLED_SKILL_RANK (${bundledRank})`)
      }
    }

    // ---- 5. display languages: the real reader must resolve every locale ----
    const detailDir = join(located.root, '@deepseek-ai', 'dsh-plugin-detail')
    const detailManifestPath = join(detailDir, 'package.json')
    if (!existsSync(detailManifestPath)) {
      note('@deepseek-ai/dsh-plugin-detail is not installed, so locale resolution was not checked')
    } else {
      const detailManifest = JSON.parse(await readFile(detailManifestPath, 'utf8'))
      const detailEntry = packageEntry(detailDir, detailManifest)
      if (detailEntry === null) {
        fail('@deepseek-ai/dsh-plugin-detail declares no importable entry point')
      } else {
        try {
          const detail: any = await import(detailEntry)
          const files = detail.localFiles(packageRoot, 'linked')
          const signal = new AbortController().signal
          const wrong: string[] = []
          const displayDocuments = await deriveDisplayDocuments(join(packageRoot, 'locale'))
          for (const { language, document: expected } of displayDocuments) {
            const document = await detail.readPackageDocument(files, '', detail.languageChain(language), 1024 * 1024, signal)
            const resolved = document === undefined ? 'none' : `${document.origin} ${document.path}`
            if (document?.origin !== 'locale' || document.path !== expected || !document.markdown.includes('preview.svg')) {
              wrong.push(`${language} -> ${resolved}`)
            }
          }
          if (wrong.length > 0) {
            fail(`the display language chain resolved the wrong document: ${wrong.join('; ')}`)
          } else {
            console.log(`locales      : ${displayDocuments.length} display languages resolved through the real reader`)
          }
        } catch (error) {
          const reason = error instanceof Error ? error.message.split('\n')[0] : String(error)
          fail(`locale resolution through the real reader failed: ${reason}`)
        }
      }
    }
  }

  // ---- report ----------------------------------------------------------------
  for (const line of notes) console.log(`note         : ${line}`)
  if (problems.length > 0) {
    console.error(`\ncheck-dsh-compat: ${problems.length} problem(s)\n`)
    for (const problem of problems) console.error(`  - ${problem}`)
    process.exit(1)
  }
  console.log('\ncheck-dsh-compat: OK - this plugin matches the installed DSH SDK')
}

/**
 * Read our own rank from the built plugin: the export first, then any sibling
 * module that inlines the constant, because a bundler may fold it away from the
 * entry point.
 */
async function packagedRank(built: any, dir: string): Promise<number | undefined> {
  if (typeof built?.PACKAGED_SKILL_RANK === 'number') return built.PACKAGED_SKILL_RANK
  let names: string[] = []
  try {
    names = await readdir(dir)
  } catch {
    return undefined
  }
  for (const name of names.sort()) {
    if (!/\.(?:js|mjs|cjs)$/.test(name)) continue
    const source = await readFile(join(dir, name), 'utf8')
    const match = /PACKAGED_SKILL_RANK\s*=\s*(\d+)/.exec(source)
    if (match) return Number(match[1])
  }
  return undefined
}

/** Reported separately so the changed value is visible in the failure text. */
function bundleRankMismatch(found: number, report: (message: string) => void): void {
  report(
    `BUNDLED_SKILL_RANK is ${found}, but this check expects ${EXPECTED_BUNDLED_SKILL_RANK}; ` +
      'confirm the new rank against this plugin and update the expectation deliberately'
  )
}

// Importing this module for its pure helpers must not run the CLI.
if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void main()
}
