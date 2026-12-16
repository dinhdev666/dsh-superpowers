/**
 * Side-effect-free helpers shared by the skill-tree tooling.
 *
 * Importing this module must never trigger a command-line run, so the three
 * scripts can share it while each keeps its own entry point. The skill-name
 * grammar is deliberately not shared: `verify-skills.ts` keeps its own copy so
 * it stays an independent oracle for the tree it validates.
 *
 * @module scripts/lib/skill-tree
 */
import { readdir } from 'node:fs/promises'
import { dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

/** The repository root, resolved from this module's URL. */
export const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')

/** Paths that appear only as illustrative examples in prose, never as files. */
export const ILLUSTRATIVE_PATHS = new Set([
  'scripts/tool.sh',
  'scripts/tool.js',
  'scripts/helper.py',
  'scripts/helper.sh',
])

/** Rewrite a path to `/` separators, so comparisons match on every platform. */
export function toPosix(value: string): string {
  return value.split(sep).join('/')
}

/**
 * Every file under `directory`, as absolute paths.
 * @returns the files in the order `readdir` reports them, recursing into
 * subdirectories as they are reached.
 */
export async function walkFiles(directory: string): Promise<string[]> {
  const out: string[] = []
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const full = join(directory, entry.name)
    if (entry.isDirectory()) out.push(...(await walkFiles(full)))
    else out.push(full)
  }
  return out
}
