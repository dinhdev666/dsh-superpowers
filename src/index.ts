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

import { dirname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  BOOTSTRAP_ORDER,
  BOOTSTRAP_SECTION_NAME,
  createBootstrapText,
} from './bootstrap.ts'
import { LOG_PREFIX, PLUGIN_NAME } from './constants.ts'
import { createSkillProvider } from './provider.ts'
import { PACKAGED_SKILL_RANK, type HostLogger, type PluginContext } from './types.ts'

/** The plugin row id and the provider name it registers. */
export const name = PLUGIN_NAME

/** The registry services this plugin consumes. */
export const inject = ['skills'] as const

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

/** A compile-time-free Standard Schema result, the shape DSH validates rows with. */
interface ConfigIssue {
  readonly message: string
  readonly path?: readonly (string | number)[]
}

interface ConfigValidation {
  readonly value?: Config
  readonly issues?: readonly ConfigIssue[]
}

interface ConfigSchema {
  readonly '~standard': {
    readonly version: 1
    readonly vendor: string
    readonly validate: (value: unknown) => ConfigValidation
  }
}

/**
 * Runtime schema for the row options. DSH reads this export before activating
 * the plugin; without it, a mistyped `bootstrap` would be silently ignored.
 */
export const Config: ConfigSchema = {
  '~standard': {
    version: 1,
    vendor: 'dsh-superpowers',
    validate: validateConfig,
  },
}

/**
 * Validate the row options without a schema dependency.
 * @param value - the raw row config.
 * @returns normalized options or the issues DSH should report.
 */
function validateConfig(value: unknown): ConfigValidation {
  if (value === undefined || value === null) return { value: {} }
  if (typeof value !== 'object' || Array.isArray(value)) {
    return { issues: [{ message: 'config must be an object', path: [] }] }
  }
  const record = value as Record<string, unknown>
  const issues: ConfigIssue[] = []
  let skillsDir: string | undefined
  if (record.skillsDir !== undefined) {
    if (typeof record.skillsDir !== 'string' || record.skillsDir.trim().length === 0) {
      issues.push({ message: 'skillsDir must be a non-empty string', path: ['skillsDir'] })
    } else if (!isAbsolute(record.skillsDir)) {
      issues.push({
        message: 'skillsDir must be an absolute path so the profile cannot change it by launch directory',
        path: ['skillsDir'],
      })
    } else {
      skillsDir = resolve(record.skillsDir)
    }
  }
  let bootstrap: boolean | undefined
  if (record.bootstrap !== undefined) {
    if (typeof record.bootstrap !== 'boolean') {
      issues.push({ message: 'bootstrap must be a boolean', path: ['bootstrap'] })
    } else {
      bootstrap = record.bootstrap
    }
  }
  if (issues.length > 0) return { issues }
  return {
    value: {
      ...(skillsDir === undefined ? {} : { skillsDir }),
      ...(bootstrap === undefined ? {} : { bootstrap }),
    },
  }
}

/** Warn that the optional system-prompt service could not carry the bootstrap. */
function warnBootstrapUnavailable(logger: HostLogger | undefined): void {
  logger?.warn(
    `${LOG_PREFIX} ctx.systemPrompt is unavailable; the session bootstrap was not registered`,
  )
}

/**
 * Register the packaged superpowers provider on `ctx.skills`, then the session
 * bootstrap section on `ctx.systemPrompt`.
 *
 * @param ctx - harness context that carries the skill registry.
 * @param config - optional row config with a skill-directory override.
 */
export function apply(ctx: PluginContext, config: Config = {}): void {
  const validated = validateConfig(config)
  if (validated.issues !== undefined) {
    throw new TypeError(
      `dsh-superpowers: ${validated.issues.map(issue => issue.message).join('; ')}`,
    )
  }
  const options = validated.value ?? {}
  const root = options.skillsDir ?? packagedSkillsDir(import.meta.url)
  ctx.skills.registerProvider(() => createSkillProvider({
    root,
    name,
    rank: PACKAGED_SKILL_RANK,
    ...(ctx.logger === undefined ? {} : { logger: ctx.logger }),
  }))
  if (options.bootstrap === false) return

  const registerBootstrap = (scoped: PluginContext): void => {
    const systemPrompt = scoped.systemPrompt
    if (systemPrompt === undefined) {
      warnBootstrapUnavailable(scoped.logger)
      return
    }
    systemPrompt.section({
      name: BOOTSTRAP_SECTION_NAME,
      order: BOOTSTRAP_ORDER,
      text: createBootstrapText({
        root,
        ...(scoped.logger === undefined ? {} : { logger: scoped.logger }),
      }),
      // The bootstrap body is literal text; `{{...}}` in a skill must never be
      // treated as a prompt-variable reference.
      interpolate: false,
    })
  }

  // `systemPrompt` is optional at the plugin level so a skill-only host still
  // gets the catalog. Cordis resolves the nested injection when the service is
  // available and owns its disposal with this plugin's scope.
  if (ctx.inject !== undefined) {
    ctx.inject(['systemPrompt'], registerBootstrap)
  } else if (ctx.systemPrompt !== undefined) {
    registerBootstrap(ctx)
  } else {
    warnBootstrapUnavailable(ctx.logger)
  }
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

export default { name, inject, Config, apply }
