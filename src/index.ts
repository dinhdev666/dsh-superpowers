/**
 * DSH Superpowers: a DeepSeek Harness bundle that registers the packaged
 * superpowers skills into the host layer of the `ctx.skills` registry.
 *
 * The row is mounted by `cordis.patch.yml`. Skill bodies live in
 * `../skills/<name>/SKILL.md` inside this package and are located from
 * `import.meta.url`, an assembly fact of the package rather than user config.
 *
 * @module dsh-superpowers
 */

import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { createSkillProvider } from './provider.ts'
import { PACKAGED_SKILL_RANK, type PluginContext } from './types.ts'

/** The plugin row id and the provider name it registers. */
export const name = 'dsh-superpowers'

/** The registry service this plugin consumes. */
export const inject = ['skills'] as const

/** Options the bundle row may carry. */
export interface Config {
  /** Override the packaged skill directory. Defaults to `<package>/skills`. */
  skillsDir?: string
}

/**
 * Register the packaged superpowers provider on `ctx.skills`.
 * @param ctx - harness context that carries the skill registry.
 * @param config - optional row config with a skill-directory override.
 */
export function apply(ctx: PluginContext, config: Config = {}): void {
  const root = config.skillsDir === undefined
    ? packagedSkillsDir(import.meta.url)
    : resolve(config.skillsDir)
  ctx.skills.registerProvider(() => createSkillProvider({
    root,
    name,
    rank: PACKAGED_SKILL_RANK,
    ...(ctx.logger === undefined ? {} : { logger: ctx.logger }),
  }))
}

/**
 * Resolve the packaged `skills/` directory from the module URL.
 * @param moduleUrl - `import.meta.url` of this module.
 * @returns absolute path to the sibling `skills` directory.
 */
export function packagedSkillsDir(moduleUrl: string): string {
  return join(dirname(fileURLToPath(moduleUrl)), '..', 'skills')
}

export { PACKAGED_SKILL_RANK }
export { createSkillProvider }
export type { SkillProvider, SkillCandidate, SkillDefinition } from './types.ts'

export default { name, inject, apply }
