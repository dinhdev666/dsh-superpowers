/**
 * The skill provider registered on `ctx.skills`.
 *
 * @module dsh-superpowers/provider
 */

import {
  discoverSkillsObservation,
  locatorOf,
  readSkillDirectory,
  toSummary,
  type DiscoverOptions,
} from './discovery.ts'
import { PLUGIN_NAME } from './constants.ts'
import type {
  SkillCandidate,
  SkillDefinition,
  SkillLookupOptions,
  SkillProvider,
  SkillProviderObservation,
} from './types.ts'

/**
 * Options for the packaged-skill provider: the discovery options a listing
 * needs, plus the provider name the catalog shows.
 */
export interface SkillProviderOptions extends Omit<DiscoverOptions, 'provider' | 'signal'> {
  /** Provider name shown in the catalog. Defaults to `dsh-superpowers`. */
  readonly name?: string
}

/**
 * Create the packaged-skill provider.
 * @param options - root directory, provider name, rank, and logger.
 * @returns a provider that lists the tree and loads bodies on demand.
 */
export function createSkillProvider(options: SkillProviderOptions): SkillProvider {
  const providerName = options.name ?? PLUGIN_NAME
  const discoverOptions: DiscoverOptions = {
    root: options.root,
    provider: providerName,
    rank: options.rank,
    logger: options.logger,
  }
  return {
    name: providerName,
    async list(lookup: SkillLookupOptions): Promise<readonly SkillCandidate[] | SkillProviderObservation> {
      return await discoverSkillsObservation({ ...discoverOptions, signal: lookup.signal })
    },
    async get(
      candidate: SkillCandidate,
      lookup: SkillLookupOptions,
    ): Promise<SkillDefinition | undefined> {
      const locator = locatorOf(candidate)
      if (locator === undefined) return undefined
      if (lookup.signal?.aborted === true) return undefined
      const record = await readSkillDirectory(locator.directory, options.logger)
      if (record === undefined) return undefined
      return { ...toSummary(record, providerName), content: record.content }
    },
  }
}
