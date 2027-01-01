#!/usr/bin/env node
/**
 * Fail when the committed `lib/` does not match a fresh build of `src/`.
 *
 *   node scripts/check-lib-freshness.ts [--root <repository-root>] [--json]
 *
 * The package entry point is the committed `lib/`, but `pnpm run build` writes
 * it in place. A check that runs after the build can never notice a source-only
 * commit, so this script compiles `src/` into a temporary directory and compares
 * the result with the committed tree without touching `lib/`.
 *
 * Exits 0 when every generated file matches, 1 when a file is missing, changed,
 * or unexpectedly present in `lib/`, and 2 when the build itself fails.
 * With `--json`, the same result is printed as one JSON object containing
 * `ok`, `root`, `missing`, `changed`, `extra`, and `compilerOutput` (or `error`
 * when the build cannot run).
 *
 * @module scripts/check-lib-freshness
 */
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

import { packageRoot, toPosix } from './lib/skill-tree.ts'

/** Every difference between a fresh build and the committed tree. */
export interface TreeComparison {
  /** True when the two trees carry the same file paths and bytes. */
  readonly ok: boolean
  /** Files the build produced that `lib/` does not carry. */
  readonly missing: readonly string[]
  /** Files present in both trees with different bytes. */
  readonly changed: readonly string[]
  /** Files `lib/` carries that the build did not produce. */
  readonly extra: readonly string[]
}

/** A file tree keyed by a `/`-separated path relative to its root. */
async function readTree(root: string): Promise<Map<string, Buffer>> {
  const files = new Map<string, Buffer>()
  const visit = async (directory: string): Promise<void> => {
    let entries
    try {
      entries = await readdir(directory, { withFileTypes: true })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
      throw error
    }
    for (const entry of entries) {
      // Finder and Windows shell metadata are not build output.
      if (entry.name === '.DS_Store' || entry.name === 'Thumbs.db') continue
      const full = join(directory, entry.name)
      if (entry.isDirectory()) {
        await visit(full)
      } else if (entry.isFile()) {
        files.set(toPosix(relative(root, full)), await readFile(full))
      }
    }
  }
  await visit(root)
  return files
}

/**
 * Compare a fresh build tree with the committed tree.
 * @param expectedDir - the freshly built output.
 * @param actualDir - the committed `lib/` tree.
 * @returns the sorted path differences.
 */
export async function compareTrees(expectedDir: string, actualDir: string): Promise<TreeComparison> {
  const expected = await readTree(expectedDir)
  const actual = await readTree(actualDir)
  const missing: string[] = []
  const changed: string[] = []
  const extra: string[] = []
  for (const [path, bytes] of expected) {
    const committed = actual.get(path)
    if (committed === undefined) missing.push(path)
    else if (!committed.equals(bytes)) changed.push(path)
  }
  for (const path of actual.keys()) {
    if (!expected.has(path)) extra.push(path)
  }
  missing.sort()
  changed.sort()
  extra.sort()
  return {
    ok: missing.length === 0 && changed.length === 0 && extra.length === 0,
    missing,
    changed,
    extra,
  }
}

/** The report a run produces for one repository root. */
export interface FreshnessReport {
  readonly comparison: TreeComparison
  /** Compiler text, useful when a build warning explains a difference. */
  readonly compilerOutput: string
}


/**
 * Locate the installed TypeScript compiler binary through its package manifest.
 * TypeScript 5 exposes `lib/tsc.js`; TypeScript 7 exports only the bin entry.
 */
export function resolveTypeScriptCompiler(): string {
  const require = createRequire(import.meta.url)
  const manifestPath = require.resolve('typescript/package.json')
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
    readonly bin?: string | Readonly<Record<string, string>>
  }
  const bin = typeof manifest.bin === 'string' ? manifest.bin : manifest.bin?.tsc
  if (typeof bin !== 'string' || bin.length === 0) {
    throw new Error('cannot locate the TypeScript compiler binary')
  }
  return resolve(dirname(manifestPath), bin)
}
/**
 * Compile `src/` into a temporary directory and compare it with `lib/`.
 * @param root - repository root that holds `tsconfig.json` and `lib/`.
 * @returns the comparison and any compiler output.
 * @throws when the TypeScript build fails.
 */
export async function checkLibFreshness(root: string): Promise<FreshnessReport> {
  const compiler = resolveTypeScriptCompiler()
  const outputDir = await mkdtemp(join(tmpdir(), 'dsh-lib-freshness-'))
  try {
    const result = spawnSync(
      process.execPath,
      [compiler, '-p', join(root, 'tsconfig.json'), '--outDir', outputDir],
      { cwd: root, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 },
    )
    if (result.error) throw new Error(`cannot start TypeScript: ${result.error.message}`)
    const compilerOutput = `${result.stdout ?? ''}${result.stderr ?? ''}`.trim()
    if (result.status !== 0) {
      throw new Error(`TypeScript build failed:\n${compilerOutput}`)
    }
    return {
      comparison: await compareTrees(outputDir, join(root, 'lib')),
      compilerOutput,
    }
  } finally {
    await rm(outputDir, { recursive: true, force: true })
  }
}

/** Render a comparison as the lines the CLI prints on failure. */
export function describeComparison(comparison: TreeComparison): string[] {
  const lines: string[] = []
  for (const path of comparison.missing) lines.push(`missing from lib/: ${path}`)
  for (const path of comparison.changed) lines.push(`stale in lib/: ${path}`)
  for (const path of comparison.extra) lines.push(`not produced by the build: lib/${path}`)
  return lines
}

interface CliOptions {
  readonly root: string
  readonly json: boolean
}

/** Parse the optional `--root` path and `--json` output flag. */
function optionsFromArguments(args: readonly string[]): CliOptions | undefined {
  let root = packageRoot
  let json = false
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index] ?? ''
    if (argument === '--root') {
      const value = args[index + 1]
      if (value === undefined) return undefined
      root = resolve(value)
      index += 1
    } else if (argument === '--json') {
      json = true
    } else if (!argument.startsWith('-')) {
      root = resolve(argument)
    } else {
      return undefined
    }
  }
  return { root, json }
}

function printJsonReport(report: Record<string, unknown>): void {
  console.log(JSON.stringify(report, null, 2))
}

async function main(): Promise<void> {
  const options = optionsFromArguments(process.argv.slice(2))
  if (options === undefined) {
    console.error('usage: node scripts/check-lib-freshness.ts [--root <repository-root>] [--json]')
    process.exitCode = 2
    return
  }
  const { root, json } = options
  try {
    const report = await checkLibFreshness(root)
    if (json) {
      printJsonReport({
        ok: report.comparison.ok,
        root,
        missing: report.comparison.missing,
        changed: report.comparison.changed,
        extra: report.comparison.extra,
        compilerOutput: report.compilerOutput,
      })
      process.exitCode = report.comparison.ok ? 0 : 1
      return
    }
    if (report.comparison.ok) {
      console.log('check-lib-freshness: OK - lib/ matches a fresh build of src/')
      return
    }
    console.error(`check-lib-freshness: lib/ is stale or incomplete (${root})`)
    for (const line of describeComparison(report.comparison)) console.error(`  ${line}`)
    console.error('  run `pnpm run build` and commit lib/ together with the src/ change')
    process.exitCode = 1
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (json) {
      printJsonReport({ ok: false, root, missing: [], changed: [], extra: [], error: message })
    } else {
      console.error(`check-lib-freshness: ${message}`)
    }
    process.exitCode = 2
  }
}

// Importing this module for its pure helpers must not run the CLI.
if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void main()
}
