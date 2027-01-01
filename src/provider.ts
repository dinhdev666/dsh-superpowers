/**
 * The skill provider registered on `ctx.skills`.
 *
 * @module dsh-superpowers/provider
 */

import { watch, type FSWatcher } from 'node:fs'
import { basename, dirname } from 'node:path'

import { LOG_PREFIX, PLUGIN_NAME, SKILL_FILE_NAME } from './constants.ts'
import {
  describeFsError,
  discoverSkillsObservation,
  locatorOf,
  readSkillDocumentObservation,
  SkillCache,
  toSummary,
  WarningLimiter,
  type DiscoverOptions,
  type SkillLayout,
} from './discovery.ts'
import type {
  HostLogger,
  SkillCandidate,
  SkillDefinition,
  SkillLookupOptions,
  SkillProvider,
  SkillProviderControl,
  SkillProviderObservation,
} from './types.ts'

/** How long a burst of filesystem events waits before one invalidation. */
export const WATCH_DEBOUNCE_MS = 100

/** Skill names a provider includes or excludes before registration. */
export interface SkillFilter {
  /** When present, only these names are included. */
  readonly enabledSkills?: readonly string[] | undefined
  /** Names removed after the allowlist; a name on both lists is disabled. */
  readonly disabledSkills?: readonly string[] | undefined
}

/**
 * Whether a discovered skill passes the configured name filters.
 * @param name - the frontmatter skill name.
 * @param filter - allowlist and denylist from the row config.
 * @returns true when the skill may be registered.
 */
export function isSkillEnabled(name: string, filter: SkillFilter): boolean {
  if (filter.enabledSkills !== undefined && !filter.enabledSkills.includes(name)) return false
  if (filter.disabledSkills !== undefined && filter.disabledSkills.includes(name)) return false
  return true
}

/**
 * Options for the packaged-skill provider: the discovery options a listing
 * needs, plus the provider name the catalog shows.
 */
export interface SkillProviderOptions extends SkillFilter {
  /** Directory that holds the skill entries. */
  readonly root: string
  /** Provider name shown in the catalog. Defaults to `dsh-superpowers`. */
  readonly name?: string
  readonly rank?: number | undefined
  readonly logger?: HostLogger | undefined
  /** Watch the root recursively and invalidate the catalog after changes. */
  readonly watch?: boolean | undefined
  /** Debounce window for watcher events. Defaults to `WATCH_DEBOUNCE_MS`. */
  readonly watchDebounceMs?: number | undefined
  /** Lifecycle handed to the provider factory by the registry. */
  readonly control?: SkillProviderControl | undefined
  /** Extra cache invalidation, used to clear the bootstrap after an edit. */
  readonly onInvalidate?: (() => void) | undefined
  /** Override the diagnostic cooldown, primarily for tests. */
  readonly warningCooldownMs?: number | undefined
}

/**
 * Create the packaged-skill provider.
 * @param options - root directory, provider name, rank, filters, and logger.
 * @returns a provider that lists the tree and loads bodies on demand.
 */
export function createSkillProvider(options: SkillProviderOptions): SkillProvider {
  const providerName = options.name ?? PLUGIN_NAME
  const cache = new SkillCache()
  const warnings = new WarningLimiter(options.warningCooldownMs)
  const filter: SkillFilter = {
    ...(options.enabledSkills === undefined ? {} : { enabledSkills: options.enabledSkills }),
    ...(options.disabledSkills === undefined ? {} : { disabledSkills: options.disabledSkills }),
  }
  const discoverOptions: DiscoverOptions = {
    root: options.root,
    provider: providerName,
    rank: options.rank,
    logger: options.logger,
    cache,
    warnings,
  }

  if (options.watch === true && options.control !== undefined) {
    const requestedDebounce = options.watchDebounceMs ?? WATCH_DEBOUNCE_MS
    const debounceMs = Number.isFinite(requestedDebounce)
      ? Math.max(0, requestedDebounce)
      : WATCH_DEBOUNCE_MS
    startSkillWatcher({
      root: options.root,
      logger: options.logger,
      warnings,
      control: options.control,
      debounceMs,
      onInvalidate: () => {
        cache.clear()
        options.onInvalidate?.()
      },
    })
  }

  return {
    name: providerName,
    async list(lookup: SkillLookupOptions): Promise<readonly SkillCandidate[] | SkillProviderObservation> {
      const observation = await discoverSkillsObservation({ ...discoverOptions, signal: lookup.signal })
      const candidates = observation.candidates.filter(candidate => isSkillEnabled(candidate.name, filter))
      if (observation.complete && lookup.signal?.aborted !== true) {
        reportUnknownFilterNames(observation.candidates, filter, options.logger, warnings)
      }
      return { candidates, complete: observation.complete }
    },
    async get(
      candidate: SkillCandidate,
      lookup: SkillLookupOptions,
    ): Promise<SkillDefinition | undefined> {
      if (!isSkillEnabled(candidate.name, filter)) return undefined
      if (candidate.provider !== providerName) return undefined
      const locator = locatorOf(candidate)
      if (locator === undefined) return undefined
      if (candidate.path !== locator.path) return undefined
      if (locator.directory !== dirname(locator.path)) return undefined
      if (lookup.signal?.aborted === true) return undefined
      const layout: SkillLayout =
        locator.layout ?? (basename(locator.path) === SKILL_FILE_NAME ? 'directory' : 'file')
      const observation = await readSkillDocumentObservation({
        path: locator.path,
        directory: locator.directory,
        layout,
        full: true,
        ...(options.logger === undefined ? {} : { logger: options.logger }),
        ...(lookup.signal === undefined ? {} : { signal: lookup.signal }),
        cache,
        warnings,
      })
      if (observation.aborted || observation.record === undefined) return undefined
      return { ...toSummary(observation.record, providerName), content: observation.record.content }
    },
  }
}

/** Warn once per configured name that discovery did not recognize. */
function reportUnknownFilterNames(
  candidates: readonly SkillCandidate[],
  filter: SkillFilter,
  logger: HostLogger | undefined,
  warnings: WarningLimiter,
): void {
  const known = new Set(candidates.map(candidate => candidate.name))
  for (const [key, names] of [
    ['enabledSkills', filter.enabledSkills],
    ['disabledSkills', filter.disabledSkills],
  ] as const) {
    for (const name of names ?? []) {
      if (known.has(name)) continue
      warnings.warn(
        logger,
        `filter:${key}:${name}`,
        `${LOG_PREFIX} ${key} names unknown skill "${name}"`,
      )
    }
  }
}

interface WatchOptions {
  readonly root: string
  readonly logger: HostLogger | undefined
  readonly warnings: WarningLimiter
  readonly control: SkillProviderControl
  readonly debounceMs: number
  readonly onInvalidate: () => void
}

/**
 * Watch a mutable skill root recursively, coalesce a burst of events into one
 * invalidation, and close both the watcher and its pending timer when the
 * provider registration is aborted.
 */
function startSkillWatcher(options: WatchOptions): void {
  const { root, logger, warnings, control, debounceMs, onInvalidate } = options
  if (control.signal.aborted) return
  let watcher: FSWatcher
  try {
    watcher = watch(root, { recursive: true, persistent: false }, () => {
      schedule()
    })
  } catch (error) {
    const detail = describeFsError(error)
    warnings.warn(
      logger,
      `watch:${root}:${detail}`,
      `${LOG_PREFIX} cannot watch skill root ${root} (${detail}); changes will not be picked up automatically`,
    )
    return
  }

  let timer: ReturnType<typeof setTimeout> | undefined
  let closed = false
  const close = (): void => {
    if (closed) return
    closed = true
    if (timer !== undefined) {
      clearTimeout(timer)
      timer = undefined
    }
    control.signal.removeEventListener('abort', close)
    try {
      watcher.close()
    } catch {
      // The watcher already stopped; there is nothing left to close.
    }
  }
  const schedule = (): void => {
    if (closed || control.signal.aborted) return
    if (timer !== undefined) clearTimeout(timer)
    timer = setTimeout(() => {
      timer = undefined
      if (closed || control.signal.aborted) return
      cacheOrReport(onInvalidate, logger, warnings, root)
      try {
        control.invalidate()
      } catch (error) {
        const detail = describeFsError(error)
        warnings.warn(
          logger,
          `watch-invalidate:${root}:${detail}`,
          `${LOG_PREFIX} skill root watcher could not invalidate the catalog (${detail})`,
        )
      }
    }, debounceMs)
    timer.unref?.()
  }
  watcher.on('error', error => {
    const detail = describeFsError(error)
    warnings.warn(
      logger,
      `watch:${root}:${detail}`,
      `${LOG_PREFIX} skill root watcher for ${root} failed (${detail}); changes will not be picked up automatically`,
    )
    close()
  })
  control.signal.addEventListener('abort', close, { once: true })
}

function cacheOrReport(
  onInvalidate: () => void,
  logger: HostLogger | undefined,
  warnings: WarningLimiter,
  root: string,
): void {
  try {
    onInvalidate()
  } catch (error) {
    const detail = describeFsError(error)
    warnings.warn(
      logger,
      `watch-cache:${root}:${detail}`,
      `${LOG_PREFIX} skill root watcher could not clear the bootstrap cache (${detail})`,
    )
  }
}
