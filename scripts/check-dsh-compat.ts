#!/usr/bin/env node
/**
 * Check this plugin against the DeepSeek Harness (DSH) installed on this machine.
 *
 *   node scripts/check-dsh-compat.ts [node_modules-dir]
 *
 * The SDK is resolved from `$DSH_INSTALL_DIR` (the installed `@deepseek-ai/dsh`
 * package), then `$DSH_NODE_MODULES`, then `$DSH_HOME/profiles/node_modules`. An
 * explicit `[node_modules-dir]` argument is authoritative and replaces that
 * search: naming a directory that holds no SDK is an error, not a fallback.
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
 *      this plugin implements (`registerProvider`, `SkillProvider.list/get`,
 *      `SkillCandidate.locator/rank`, `SkillResourceBase` `'directory'`, the
 *      `'custom'` source bucket) and still ranks bundled roots at 600. When the
 *      SDK ships sources instead of `lib/types/index.d.ts`, the check reads
 *      `src/index.ts`.
 *   3. Dynamic contract: mount `lib/index.js` into the real `SkillRegistry` and
 *      read every skill back through it (`list()` and `get()`).
 *   4. Rank: `PACKAGED_SKILL_RANK` in `lib/index.js` must stay below
 *      `BUNDLED_SKILL_RANK`, since that pair decides duplicate-name resolution.
 *   5. Display languages: the installed detail reader must resolve each locale
 *      this bundle ships, including the region-tagged chains `zh-CN` and
 *      `pt-BR`, to that locale's document rather than the English fallback.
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

const pkgRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')

/** The rank the installed SDK must keep giving packaged providers. */
const EXPECTED_BUNDLED_SKILL_RANK = 600

/**
 * The display languages this bundle ships, each with the document its locale
 * must resolve to. `zh-CN` and `pt-BR` exercise the region chain: the reader
 * tries `zh-cn`, `zh-CN`, then `zh`.
 */
const DISPLAY_DOCUMENTS: readonly (readonly [string, string])[] = [
  ['en', 'docs/DETAIL.md'],
  ['de', 'docs/DETAIL.de.md'],
  ['es', 'docs/DETAIL.es.md'],
  ['fr', 'docs/DETAIL.fr.md'],
  ['ja', 'docs/DETAIL.ja.md'],
  ['pt', 'docs/DETAIL.pt.md'],
  ['pt-BR', 'docs/DETAIL.pt.md'],
  ['ru', 'docs/DETAIL.ru.md'],
  ['vi', 'docs/DETAIL.vi.md'],
  ['zh-CN', 'docs/DETAIL.zh.md']
]

/** Stops the asar re-exec from recursing. */
const REEXEC_MARKER = 'DSH_COMPAT_REEXEC'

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
  const candidates = [...new Set([declaredTypes, 'lib/types/index.d.ts', 'src/index.ts'])]
  let declarationsPath: string | undefined
  let declarationsRel: string | undefined
  for (const rel of candidates) {
    const full = resolve(located.skillDir, rel)
    if (existsSync(full)) {
      declarationsPath = full
      declarationsRel = rel
      break
    }
  }

  if (!declarationsPath) {
    fail(
      `the installed SDK ships none of the declaration files this check reads: ${candidates.join(', ')}`
    )
  } else {
    const declared = await readFile(declarationsPath, 'utf8')
    console.log(`declarations : ${declarationsRel}${declarationsRel === declaredTypes ? '' : ` (declared ${declaredTypes} is absent)`}`)

    const expectations: [string, RegExp][] = [
      [
        'registerProvider(create: (control: SkillProviderControl) => SkillProvider)',
        /registerProvider\(create:\s*\(control:\s*SkillProviderControl\)\s*=>\s*SkillProvider\)/
      ],
      ['SkillProvider.list(options) returns candidates', /readonly list:\s*\(options:\s*SkillLookupOptions\)\s*=>\s*Promise</],
      [
        'SkillProvider.get(candidate, options) returns a definition',
        /readonly get:\s*\(candidate:\s*SkillCandidate,\s*options:\s*SkillLookupOptions\)/
      ],
      ['SkillCandidate.locator', /readonly locator:\s*unknown/],
      ['SkillCandidate.rank', /readonly rank:\s*number/],
      ["SkillResourceBase kind 'directory'", /kind:\s*'directory'/],
      ["SkillSource includes 'custom'", /'custom'/]
    ]
    for (const [label, pattern] of expectations) {
      if (!pattern.test(declared)) fail(`installed SDK no longer declares: ${label}`)
    }

    const rank = /BUNDLED_SKILL_RANK\s*=\s*(\d+)/.exec(declared)
    if (!rank) {
      fail('installed SDK no longer declares BUNDLED_SKILL_RANK')
    } else if (Number(rank[1]) !== EXPECTED_BUNDLED_SKILL_RANK) {
      bundleRankMismatch(Number(rank[1]))
    } else {
      bundledRank = Number(rank[1])
    }
  }

  // ---- 3. dynamic contract: mount into the real registry ---------------------
  const libEntry = join(pkgRoot, 'lib', 'index.js')
  let built: any
  if (!existsSync(libEntry)) {
    fail('lib/index.js is missing, so the plugin cannot be mounted; run npm run build first')
  } else {
    const cordisUrl = packageEntry(located.cordisDir, cordisManifest)
    const skillUrl = packageEntry(located.skillDir, skillManifest)
    if (!cordisUrl || !skillUrl) {
      fail('the installed SDK packages declare no importable entry point')
    } else {
      try {
        const { Context } = await import(cordisUrl)
        const sdk = await import(skillUrl)
        const ctx: any = new Context()
        new sdk.SkillRegistry(ctx) // registers itself as ctx.skills

        built = await import(pathToFileURL(libEntry).href)
        built.apply(ctx)

        const summaries = await ctx.skills.list({})
        if (summaries.length === 0) fail('the real registry listed 0 skills from this plugin')

        const broken: string[] = []
        for (const summary of summaries) {
          const loaded = await ctx.skills.get(summary.name, {})
          if (!loaded?.content?.trim()) broken.push(summary.name)
          else if (loaded.resourceBase?.kind !== 'directory') broken.push(`${summary.name} (resourceBase)`)
        }
        if (broken.length > 0) fail(`the real registry could not load: ${broken.join(', ')}`)
        console.log(`mounted      : ${summaries.length} skills listed and read through the real SkillRegistry`)
      } catch (error) {
        const reason = error instanceof Error ? error.message.split('\n')[0] : String(error)
        fail(`mounting into the real SkillRegistry failed: ${reason}`)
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
        const files = detail.localFiles(pkgRoot, 'linked')
        const signal = new AbortController().signal
        const wrong: string[] = []
        for (const [language, expected] of DISPLAY_DOCUMENTS) {
          const document = await detail.readPackageDocument(files, '', detail.languageChain(language), 1024 * 1024, signal)
          const resolved = document === undefined ? 'none' : `${document.origin} ${document.path}`
          if (document?.origin !== 'locale' || document.path !== expected || !document.markdown.includes('preview.svg')) {
            wrong.push(`${language} -> ${resolved}`)
          }
        }
        if (wrong.length > 0) {
          fail(`the display language chain resolved the wrong document: ${wrong.join('; ')}`)
        } else {
          console.log(`locales      : ${DISPLAY_DOCUMENTS.length} display languages resolved through the real reader`)
        }
      } catch (error) {
        const reason = error instanceof Error ? error.message.split('\n')[0] : String(error)
        fail(`locale resolution through the real reader failed: ${reason}`)
      }
    }
  }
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
function bundleRankMismatch(found: number): void {
  fail(
    `BUNDLED_SKILL_RANK is ${found}, but this check expects ${EXPECTED_BUNDLED_SKILL_RANK}; ` +
      'confirm the new rank against this plugin and update the expectation deliberately'
  )
}

// ---- report ------------------------------------------------------------------
for (const line of notes) console.log(`note         : ${line}`)
if (problems.length > 0) {
  console.error(`\ncheck-dsh-compat: ${problems.length} problem(s)\n`)
  for (const problem of problems) console.error(`  - ${problem}`)
  process.exit(1)
}
console.log('\ncheck-dsh-compat: OK - this plugin matches the installed DSH SDK')
