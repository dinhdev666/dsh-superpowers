import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { describe, it } from 'node:test'

const WARNING_TIMEOUT_MS = 3000

interface DirectSdk {
  readonly Context: new () => any
  readonly SkillRegistry: new (ctx: any) => any
}

interface SdkEntries {
  readonly runtime: string
  readonly cordis: string
  readonly skill: string
}

/** Use the SDK from the ordinary module graph when a checkout installs it. */
async function loadDirectSdk(): Promise<DirectSdk | undefined> {
  try {
    const cordisPackage = '@deepseek-ai/cordis'
    const skillPackage = '@deepseek-ai/dsh-skill'
    const cordis = await import(cordisPackage) as any
    const skill = await import(skillPackage) as any
    if (typeof cordis.Context !== 'function' || typeof skill.SkillRegistry !== 'function') return undefined
    return { Context: cordis.Context, SkillRegistry: skill.SkillRegistry }
  } catch {
    return undefined
  }
}

/**
 * The desktop build keeps the SDK inside `app.asar`, which only the bundled
 * Electron runtime can read. Derive its entry files from `$DSH_INSTALL_DIR`.
 */
function findAsarSdkEntries(): SdkEntries | undefined {
  const installDir = process.env.DSH_INSTALL_DIR
  const runtime = process.env.DSH_NODE_EXECUTABLE
  if (installDir === undefined || runtime === undefined) return undefined
  if (!/\.asar[\\/]/.test(installDir) || !existsSync(runtime)) return undefined
  const modulesRoot = dirname(dirname(installDir))
  const cordis = join(modulesRoot, '@deepseek-ai', 'cordis', 'lib', 'index.js')
  const skill = join(modulesRoot, '@deepseek-ai', 'dsh-skill', 'lib', 'index.js')
  return { runtime, cordis, skill }
}

interface IntegrationResult {
  readonly listed: number
  readonly warnings: string[]
}

async function runInProcess(sdk: DirectSdk): Promise<IntegrationResult> {
  const ctx: any = new sdk.Context()
  new sdk.SkillRegistry(ctx)
  const warnings: string[] = []
  ctx.logger = { warn: (message: unknown) => warnings.push(String(message)) }
  const plugin = await import('../src/index.ts')
  await ctx.plugin(plugin)
  const listed = await ctx.skills.list({})
  const deadline = Date.now() + WARNING_TIMEOUT_MS
  while (!warnings.some(message => /systemPrompt is unavailable/.test(message)) && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  return { listed: Array.isArray(listed) ? listed.length : 0, warnings }
}

async function runThroughElectron(entries: SdkEntries): Promise<IntegrationResult> {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-superpowers-cordis-'))
  const scriptPath = join(directory, 'probe.mjs')
  const pluginUrl = pathToFileURL(fileURLToPath(new URL('../src/index.ts', import.meta.url))).href
  const script = [
    "import { pathToFileURL } from 'node:url'",
    `const { Context } = await import(${JSON.stringify(pathToFileURL(entries.cordis).href)})`,
    `const sdk = await import(${JSON.stringify(pathToFileURL(entries.skill).href)})`,
    `const plugin = await import(${JSON.stringify(pluginUrl)})`,
    'const ctx = new Context()',
    'new sdk.SkillRegistry(ctx)',
    'const warnings = []',
    'ctx.logger = { warn: (message) => warnings.push(String(message)) }',
    'await ctx.plugin(plugin)',
    'const listed = await ctx.skills.list({})',
    `const deadline = Date.now() + ${WARNING_TIMEOUT_MS}`,
    "while (!warnings.some((message) => /systemPrompt is unavailable/.test(message)) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10))",
    "process.stdout.write('RESULT:' + JSON.stringify({ listed: Array.isArray(listed) ? listed.length : 0, warnings }) + '\\n')",
  ].join('\n')
  await writeFile(scriptPath, script, 'utf8')
  try {
    const result = spawnSync(entries.runtime, [scriptPath], {
      encoding: 'utf8',
      timeout: 15000,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    })
    if (result.error !== undefined) throw result.error
    assert.equal(result.status, 0, `probe exited with ${String(result.status)}: ${result.stderr}`)
    const line = result.stdout.split('\n').find(entry => entry.startsWith('RESULT:'))
    assert.ok(line, `probe printed no result: ${result.stdout}\n${result.stderr}`)
    return JSON.parse(line.slice('RESULT:'.length)) as IntegrationResult
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

const directSdk = await loadDirectSdk()
const asarEntries = directSdk === undefined ? findAsarSdkEntries() : undefined
const unavailable = directSdk === undefined && asarEntries === undefined

describe('real Cordis integration', () => {
  it(
    'warns when the optional systemPrompt service is absent',
    { skip: unavailable ? 'no @deepseek-ai/cordis installation is resolvable' : false },
    async () => {
      const result = directSdk !== undefined ? await runInProcess(directSdk) : await runThroughElectron(asarEntries!)
      assert.ok(result.listed > 0, 'the packaged catalog must load without a prompt service')
      const missingPromptWarnings = result.warnings.filter(message => /systemPrompt is unavailable/.test(message))
      assert.equal(
        missingPromptWarnings.length,
        1,
        `expected exactly one missing-systemPrompt warning, got: ${JSON.stringify(result.warnings)}`,
      )
    },
  )
})
