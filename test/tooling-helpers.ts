/**
 * Temporary-fixture helpers for the sync and verifier tooling tests.
 *
 * Every helper writes below the OS temporary directory. The shipped skill tree
 * is only ever read, never used as a test destination.
 *
 * @module test/tooling-helpers
 */
import { spawnSync } from 'node:child_process'
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { TRANSFORMS } from '../scripts/lib/upstream-transforms.ts'
import { UPSTREAM_SKILLS } from '../scripts/lib/sync-engine.ts'
import { packageRoot } from './helpers.ts'

export { packageRoot }

export const syncScript = join(packageRoot, 'scripts', 'sync-from-upstream.ts')
export const verifyScript = join(packageRoot, 'scripts', 'verify-skills.ts')

const temporaryRoots: string[] = []

/** Create a temp directory removed by `cleanupTemporaryRoots`. */
export async function makeTempDir(label: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), `dsh-superpowers-${label}-`))
  temporaryRoots.push(root)
  return root
}

/** Remove every directory this test file created. */
export async function cleanupTemporaryRoots(): Promise<void> {
  await Promise.all(temporaryRoots.splice(0).map(async (root) => {
    await rm(root, { recursive: true, force: true })
  }))
}

/** Write a tree of UTF-8 or binary files. */
export async function writeTree(root: string, files: Record<string, string | Buffer>): Promise<void> {
  for (const [rel, content] of Object.entries(files)) {
    const target = join(root, ...rel.split('/'))
    await mkdir(dirname(target), { recursive: true })
    await writeFile(target, content)
  }
}

/** Run a Node script with the current runtime and capture its streams. */
export function runTool(
  script: string,
  args: readonly string[],
  options: { readonly env?: NodeJS.ProcessEnv; readonly cwd?: string } = {},
): { status: number | null; stdout: string; stderr: string } {
  const result = spawnSync(process.execPath, [script, ...args], {
    cwd: options.cwd ?? packageRoot,
    encoding: 'utf8',
    env: { ...process.env, ...options.env }
  })
  return { status: result.status, stdout: result.stdout ?? '', stderr: result.stderr ?? '' }
}

/** Run a git command in a fixture repository. */
export function runGit(root: string, args: readonly string[]): string {
  const result = spawnSync('git', ['-C', root, ...args], {
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Tooling Fixture',
      GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
      GIT_COMMITTER_NAME: 'Tooling Fixture',
      GIT_COMMITTER_EMAIL: 'fixture@example.invalid'
    }
  })
  if (result.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${result.stderr}`)
  }
  return result.stdout
}

/** A copy of the package's override layer that tests may edit safely. */
export async function makeOverridesFixture(): Promise<string> {
  const root = await makeTempDir('overrides')
  await cp(join(packageRoot, 'port', 'overrides'), root, { recursive: true })
  return root
}

/**
 * Build an upstream-shaped fixture from the generated skills tree.
 *
 * The generated tree already carries most DSH replacements. Transforms whose
 * replacement embeds the original anchor would fire a second time when fed
 * back as upstream, so those are reverted to their original anchor text. This
 * reconstructs the effective upstream input without vendoring `refers/`.
 */
export async function makeUpstreamFixture(options: { readonly version?: string } = {}): Promise<string> {
  const root = await makeTempDir('upstream')
  await cp(join(packageRoot, 'skills'), join(root, 'skills'), { recursive: true })
  const skillsRoot = join(root, 'skills')
  const upstreamNames = new Set<string>(UPSTREAM_SKILLS)
  for (const entry of await readdir(skillsRoot, { withFileTypes: true })) {
    if (entry.isDirectory() && !upstreamNames.has(entry.name)) {
      await rm(join(skillsRoot, entry.name), { recursive: true, force: true })
    }
  }
  await rm(join(skillsRoot, 'using-superpowers', 'references', 'dsh-tools.md'), { force: true })

  for (const transform of TRANSFORMS) {
    if (transform.find === transform.replace || !transform.replace.includes(transform.find)) continue
    const file = join(root, 'skills', ...transform.file.split('/'))
    let text: string
    try {
      text = await readFile(file, 'utf8')
    } catch {
      continue
    }
    if (!text.includes(transform.replace)) continue
    await writeFile(file, text.replaceAll(transform.replace, transform.find), 'utf8')
  }

  await writeTree(root, {
    '.claude-plugin/plugin.json': `${JSON.stringify({ version: options.version ?? '7.1.0' }, null, 2)}\n`
  })
  return root
}

/** Initialize and commit a fixture upstream checkout. */
export async function gitCommitAll(root: string): Promise<string> {
  runGit(root, ['init', '-q'])
  runGit(root, ['config', 'user.name', 'Tooling Fixture'])
  runGit(root, ['config', 'user.email', 'fixture@example.invalid'])
  runGit(root, ['add', '-A'])
  runGit(root, ['commit', '-q', '-m', 'fixture snapshot'])
  return runGit(root, ['rev-parse', 'HEAD']).trim()
}

/** Create a destination parent with a copy of the generated skills tree. */
export async function makeDestinationFixture(): Promise<{ parent: string; dest: string }> {
  const parent = await makeTempDir('destination')
  const dest = join(parent, 'skills')
  await cp(join(packageRoot, 'skills'), dest, { recursive: true })
  return { parent, dest }
}

/** Parse a JSON CLI report, failing with both streams when it is not JSON. */
export function parseJsonReport(result: { stdout: string; stderr: string }): Record<string, any> {
  try {
    return JSON.parse(result.stdout) as Record<string, any>
  } catch {
    throw new Error(`stdout was not JSON:\n${result.stdout}\nstderr:\n${result.stderr}`)
  }
}

/** Minimal valid skill document for verifier fixtures. */
export function skillDocument(name: string, body: string): string {
  return `---\nname: ${name}\ndescription: ${name} fixture skill.\n---\n\n${body}\n`
}
