/**
 * DSH Superpowers: a DeepSeek Harness bundle that registers the packaged
 * superpowers skills into the host layer of the `ctx.skills` registry and
 * admits the `using-superpowers` bootstrap into every top-level session's
 * system prompt.
 *
 * The row is mounted by `cordis.patch.yml`. Skill bodies live in
 * `../skills/<name>/SKILL.md` inside this package and are located from
 * `import.meta.url`, an assembly fact of the package rather than user config.
 *
 * @module dsh-superpowers
 */

import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  BOOTSTRAP_ORDER,
  BOOTSTRAP_SECTION_NAME,
  createBootstrapText,
} from './bootstrap.ts'
import { createSkillProvider } from './provider.ts'
import { PACKAGED_SKILL_RANK, type PluginContext } from './types.ts'

/** The plugin row id and the provider name it registers. */
export const name = 'dsh-superpowers'

/** The registry services this plugin consumes. */
export const inject = ['skills', 'systemPrompt'] as const

/** Options the bundle row may carry. */
export interface Config {
  /** Override the packaged skill directory. Defaults to `<package>/skills`. */
  skillsDir?: string
  /**
   * Register the session bootstrap section. Defaults to `true`, because the
   * bootstrap is what makes the skills auto-trigger; `false` leaves the skills
   * discoverable through the catalog only.
   */
  bootstrap?: boolean
}

/**
 * Register the packaged superpowers provider on `ctx.skills`, then the session
 * bootstrap section on `ctx.systemPrompt`.
 *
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
  if (config.bootstrap === false) return

  const systemPrompt = ctx.systemPrompt
  if (systemPrompt === undefined) {
    ctx.logger?.warn(
      'dsh-superpowers: ctx.systemPrompt is unavailable; the session bootstrap was not registered',
    )
    return
  }
  systemPrompt.section({
    name: BOOTSTRAP_SECTION_NAME,
    order: BOOTSTRAP_ORDER,
    text: createBootstrapText({
      root,
      ...(ctx.logger === undefined ? {} : { logger: ctx.logger }),
    }),
    // The bootstrap body is literal text; `{{...}}` in a skill must never be
    // treated as a prompt-variable reference.
    interpolate: false,
  })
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
export { BOOTSTRAP_ORDER, BOOTSTRAP_SECTION_NAME, composeBootstrap } from './bootstrap.ts'
export type { SkillProvider, SkillCandidate, SkillDefinition } from './types.ts'

export default { name, inject, apply }
