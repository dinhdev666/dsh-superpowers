import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, it } from 'node:test'

import {
  checkLibFreshness,
  compareTrees,
  describeComparison,
  resolveTypeScriptCompiler,
} from '../scripts/check-lib-freshness.ts'

import { packageRoot } from './helpers.ts'

async function writeFiles(root: string, files: Record<string, string>): Promise<void> {
  for (const [path, content] of Object.entries(files)) {
    const full = join(root, path)
    await mkdir(dirname(full), { recursive: true })
    await writeFile(full, content)
  }
}

function compile(root: string) {
  const compiler = resolveTypeScriptCompiler()
  return spawnSync(process.execPath, [compiler, '-p', join(root, 'tsconfig.json')], {
    cwd: root,
    encoding: 'utf8',
  })
}

async function fixture(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-lib-freshness-fixture-'))
  await writeFiles(root, {
    'tsconfig.json': JSON.stringify({
      compilerOptions: {
        target: 'ES2022',
        module: 'NodeNext',
        moduleResolution: 'NodeNext',
        rootDir: 'src',
        outDir: 'lib',
        strict: true,
        declaration: true,
        noEmitOnError: true,
        skipLibCheck: true,
      },
      include: ['src'],
    }),
    'src/index.ts': 'export const answer = 42\n',
    'src/nested/message.ts': 'export const message = "hello"\n',
  })
  return root
}

describe('compareTrees', () => {
  it('reports missing, changed and extra files with sorted paths', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-lib-compare-'))
    try {
      await writeFiles(join(root, 'expected'), {
        'index.js': 'export const answer = 42\n',
        'index.d.ts': 'export declare const answer = 42\n',
        'nested/message.js': 'old\n',
      })
      await writeFiles(join(root, 'actual'), {
        'index.js': 'export const answer = 43\n',
        'nested/message.js': 'older\n',
        'extra.js': 'stray\n',
      })
      const comparison = await compareTrees(join(root, 'expected'), join(root, 'actual'))
      assert.equal(comparison.ok, false)
      assert.deepEqual(comparison.missing, ['index.d.ts'])
      assert.deepEqual(comparison.changed, ['index.js', 'nested/message.js'])
      assert.deepEqual(comparison.extra, ['extra.js'])
      assert.deepEqual(describeComparison(comparison), [
        'missing from lib/: index.d.ts',
        'stale in lib/: index.js',
        'stale in lib/: nested/message.js',
        'not produced by the build: lib/extra.js',
      ])

      await writeFiles(join(root, 'actual'), {
        'index.js': 'export const answer = 42\n',
        'index.d.ts': 'export declare const answer = 43\n',
        'nested/message.js': 'old\n',
      })
      await rm(join(root, 'actual', 'extra.js'))
      const changed = await compareTrees(join(root, 'expected'), join(root, 'actual'))
      assert.deepEqual(changed.changed, ['index.d.ts'])
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})

describe('check-lib-freshness', () => {
  it('fails for a source-only change and passes after lib/ is rebuilt', async () => {
    const root = await fixture()
    try {
      const missing = await checkLibFreshness(root)
      assert.equal(missing.comparison.ok, false)
      assert.ok(missing.comparison.missing.includes('index.js'))
      assert.ok(missing.comparison.missing.includes('index.d.ts'))

      const initial = compile(root)
      assert.equal(initial.status, 0, initial.stderr)
      assert.deepEqual((await checkLibFreshness(root)).comparison, {
        ok: true,
        missing: [],
        changed: [],
        extra: [],
      })

      await writeFiles(root, { 'src/index.ts': 'export const answer = 43\n' })
      const stale = await checkLibFreshness(root)
      assert.equal(stale.comparison.ok, false)
      assert.ok(stale.comparison.changed.includes('index.js'))
      assert.ok(stale.comparison.changed.includes('index.d.ts'))

      const script = join(packageRoot, 'scripts', 'check-lib-freshness.ts')
      const failing = spawnSync(process.execPath, [script, '--root', root], {
        cwd: packageRoot,
        encoding: 'utf8',
      })
      assert.equal(failing.status, 1, failing.stderr)
      assert.match(failing.stderr, /stale in lib\/: index\.js/)
      assert.match(failing.stderr, /pnpm run build/)

      const failingJson = spawnSync(process.execPath, [script, '--root', root, '--json'], {
        cwd: packageRoot,
        encoding: 'utf8',
      })
      assert.equal(failingJson.status, 1, failingJson.stderr)
      const staleReport = JSON.parse(failingJson.stdout)
      assert.equal(staleReport.ok, false)
      assert.equal(staleReport.root, root)
      assert.deepEqual(staleReport.missing, [])
      assert.ok(staleReport.changed.includes('index.js'))
      assert.ok(staleReport.changed.includes('index.d.ts'))
      assert.deepEqual(staleReport.extra, [])
      assert.equal(typeof staleReport.compilerOutput, 'string')

      const rebuilt = compile(root)
      assert.equal(rebuilt.status, 0, rebuilt.stderr)
      const passing = spawnSync(process.execPath, [script, '--root', root], {
        cwd: packageRoot,
        encoding: 'utf8',
      })
      assert.equal(passing.status, 0, passing.stderr)
      assert.match(passing.stdout, /OK - lib\/ matches a fresh build of src\//)

      const passingJson = spawnSync(process.execPath, [script, '--root', root, '--json'], {
        cwd: packageRoot,
        encoding: 'utf8',
      })
      assert.equal(passingJson.status, 0, passingJson.stderr)
      const freshReport = JSON.parse(passingJson.stdout)
      assert.equal(freshReport.ok, true)
      assert.equal(freshReport.root, root)
      assert.deepEqual(freshReport.missing, [])
      assert.deepEqual(freshReport.changed, [])
      assert.deepEqual(freshReport.extra, [])
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('reports JSON build errors with exit code 2', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-lib-freshness-error-'))
    try {
      const script = join(packageRoot, 'scripts', 'check-lib-freshness.ts')
      const result = spawnSync(process.execPath, [script, '--root', root, '--json'], {
        cwd: packageRoot,
        encoding: 'utf8',
      })
      assert.equal(result.status, 2, result.stderr)
      const report = JSON.parse(result.stdout)
      assert.equal(report.ok, false)
      assert.equal(report.root, root)
      assert.deepEqual(report.missing, [])
      assert.deepEqual(report.changed, [])
      assert.deepEqual(report.extra, [])
      assert.equal(typeof report.error, 'string')
      assert.ok(report.error.length > 0)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
