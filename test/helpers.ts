/**
 * Fixtures shared by the test suite.
 *
 * @module test/helpers
 */

import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import type { SkillCandidate, SkillProvider } from '../src/types.ts'

/** The repository root, resolved from this file. */
export const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')

/** The provider always returns the array form; narrow the registry's union. */
export async function listCandidates(provider: SkillProvider): Promise<readonly SkillCandidate[]> {
  const listed = await provider.list({})
  if ('candidates' in listed) return listed.candidates
  return listed
}
