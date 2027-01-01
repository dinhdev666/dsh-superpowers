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
  BOOTSTRAP_SKILL,
  BOOTSTRAP_SECTION_NAME,
  createBootstrapText,
} from './bootstrap.ts'
import { LOG_PREFIX, PLUGIN_NAME } from './constants.ts'
import { isSkillName } from './frontmatter.ts'
import { createSkillProvider, isSkillEnabled } from './provider.ts'
import { PACKAGED_SKILL_RANK, type HostLogger, type PluginContext } from './types.ts'

/** The plugin row id and the provider name it registers. */
export const name = PLUGIN_NAME

/** The registry services this plugin consumes. */
export const inject = ['skills'] as const

/** Grace period before a missing optional prompt service is reported. */
export const PROMPT_READINESS_TIMEOUT_MS = 50

/**
 * Injectable scheduling hooks for the bounded optional-service readiness check.
 * Cordis calls `apply(ctx, config)` with the defaults; tests can supply a manual
 * scheduler to open and close the readiness window deterministically.
 */
export interface PluginRuntime {
  readonly readinessTimeoutMs?: number | undefined
  readonly setTimeout?: (callback: () => void, milliseconds: number) => unknown
  readonly clearTimeout?: (handle: unknown) => void
}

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
  /**
   * Watch a mutable `skillsDir` recursively. Defaults to `false`; when true a
   * debounced change invalidates the catalog and the bootstrap cache so new or
   * edited skills appear without reloading the profile.
   */
  watch?: boolean
  /** When present, only these kebab-case skill names are registered. */
  enabledSkills?: readonly string[]
  /** Kebab-case skill names to exclude; a name on both lists is disabled. */
  disabledSkills?: readonly string[]
  /**
   * Provider label shown in the catalog. Defaults to `dsh-superpowers`; set it
   * when two rows with different roots must be distinguishable.
   */
  providerName?: string
}

/** The config keys the row understands; everything else is a typo. */
const KNOWN_KEYS = new Set([
  'skillsDir',
  'bootstrap',
  'watch',
  'enabledSkills',
  'disabledSkills',
  'providerName',
])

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
  if (value === undefined) return { value: {} }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return { issues: [{ message: 'config must be an object', path: [] }] }
  }
  const record = value as Record<string, unknown>
  const issues: ConfigIssue[] = []
  for (const key of Object.keys(record).sort()) {
    if (!KNOWN_KEYS.has(key)) {
      issues.push({ message: `unknown config key "${key}"`, path: [key] })
    }
  }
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
  let watch: boolean | undefined
  if (record.watch !== undefined) {
    if (typeof record.watch !== 'boolean') {
      issues.push({ message: 'watch must be a boolean', path: ['watch'] })
    } else {
      watch = record.watch
    }
  }
  const enabledSkills = validateSkillNames(record.enabledSkills, 'enabledSkills', issues)
  const disabledSkills = validateSkillNames(record.disabledSkills, 'disabledSkills', issues)
  let providerName: string | undefined
  if (record.providerName !== undefined) {
    if (typeof record.providerName !== 'string' || record.providerName.trim().length === 0) {
      issues.push({ message: 'providerName must be a non-empty string', path: ['providerName'] })
    } else {
      providerName = record.providerName.trim()
    }
  }
  if (issues.length > 0) return { issues }
  return {
    value: {
      ...(skillsDir === undefined ? {} : { skillsDir }),
      ...(bootstrap === undefined ? {} : { bootstrap }),
      ...(watch === undefined ? {} : { watch }),
      ...(enabledSkills === undefined ? {} : { enabledSkills }),
      ...(disabledSkills === undefined ? {} : { disabledSkills }),
      ...(providerName === undefined ? {} : { providerName }),
    },
  }
}

/** Validate one optional array of kebab-case skill names. */
function validateSkillNames(
  value: unknown,
  key: 'enabledSkills' | 'disabledSkills',
  issues: ConfigIssue[],
): readonly string[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value)) {
    issues.push({ message: `${key} must be an array of kebab-case skill names`, path: [key] })
    return undefined
  }
  const names: string[] = []
  const seen = new Set<string>()
  let failed = false
  for (let index = 0; index < value.length; index += 1) {
    const name: unknown = value[index]
    if (typeof name !== 'string' || !isSkillName(name)) {
      issues.push({
        message: `${key} entries must be kebab-case skill names`,
        path: [key, index],
      })
      failed = true
      continue
    }
    if (seen.has(name)) {
      issues.push({
        message: `${key} contains duplicate skill name "${name}"`,
        path: [key, index],
      })
      failed = true
      continue
    }
    seen.add(name)
    names.push(name)
  }
  return failed ? undefined : names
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
export function apply(ctx: PluginContext, config: Config = {}, runtime: PluginRuntime = {}): void {
  const validated = validateConfig(config)
  if (validated.issues !== undefined) {
    throw new TypeError(
      `dsh-superpowers: ${validated.issues.map(issue => issue.message).join('; ')}`,
    )
  }
  const options = validated.value ?? {}
  const root = options.skillsDir ?? packagedSkillsDir(import.meta.url)
  const providerName = options.providerName ?? name
  const bootstrapText =
    options.bootstrap === false || !isSkillEnabled(BOOTSTRAP_SKILL, options)
      ? undefined
      : createBootstrapText({
          root,
          ...(ctx.logger === undefined ? {} : { logger: ctx.logger }),
        })
  ctx.skills.registerProvider(control => createSkillProvider({
    root,
    name: providerName,
    rank: PACKAGED_SKILL_RANK,
    ...(ctx.logger === undefined ? {} : { logger: ctx.logger }),
    watch: options.watch === true,
    control,
    ...(options.enabledSkills === undefined ? {} : { enabledSkills: options.enabledSkills }),
    ...(options.disabledSkills === undefined ? {} : { disabledSkills: options.disabledSkills }),
    ...(bootstrapText === undefined ? {} : { onInvalidate: () => bootstrapText.invalidate() }),
  }))
  if (bootstrapText === undefined) return

  let registered = false
  const registerBootstrap = (scoped: PluginContext): void => {
    const systemPrompt = scoped.systemPrompt
    if (systemPrompt === undefined) {
      warnBootstrapUnavailable(scoped.logger)
      return
    }
    registered = true
    systemPrompt.section({
      name: BOOTSTRAP_SECTION_NAME,
      order: BOOTSTRAP_ORDER,
      text: bootstrapText,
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
    if (!registered && !hasOptionalService(ctx, 'systemPrompt')) {
      scheduleBootstrapReadinessCheck(ctx, () => registered, runtime)
    }
  } else if (ctx.systemPrompt !== undefined) {
    registerBootstrap(ctx)
  } else {
    warnBootstrapUnavailable(ctx.logger)
  }
}

/** Probe an optional Cordis service without making it a required injection. */
function hasOptionalService(ctx: PluginContext, name: string): boolean {
  if (ctx.get === undefined) return false
  try {
    return ctx.get(name) !== undefined
  } catch {
    return false
  }
}

/**
 * Cordis 4.2.1 nested injection keeps a callback pending forever when an
 * optional service never arrives: `ctx.inject` only accepts required services
 * and exposes no optional or absence hook. The bounded readiness check is
 * therefore a heuristic, not a lifecycle guarantee. A provider that arrives
 * after the window registers normally but may already have produced one
 * warning; an already-provided service is detected through `ctx.get` and never
 * starts a timer. The window is injectable for deterministic tests.
 */
function scheduleBootstrapReadinessCheck(
  ctx: PluginContext,
  isRegistered: () => boolean,
  runtime: PluginRuntime,
): void {
  const timeout = runtime.readinessTimeoutMs ?? PROMPT_READINESS_TIMEOUT_MS
  const check = (): void => {
    if (!isRegistered()) warnBootstrapUnavailable(ctx.logger)
  }
  const timer = runtime.setTimeout === undefined
    ? setTimeout(check, timeout)
    : runtime.setTimeout(check, timeout)
  if (typeof timer === 'object' && timer !== null && 'unref' in timer) {
    const unref = (timer as { unref?: () => void }).unref
    if (typeof unref === 'function') unref.call(timer)
  }
  const cancel = (): void => {
    if (runtime.clearTimeout === undefined) clearTimeout(timer as ReturnType<typeof setTimeout>)
    else runtime.clearTimeout(timer)
  }
  if (ctx.effect === undefined) return
  try {
    ctx.effect(() => cancel)
  } catch {
    cancel()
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
