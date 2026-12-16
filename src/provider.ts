/**
 * The skill provider registered on `ctx.skills`.
 *
 * @module dsh-superpowers/provider
 */

import {
  discoverSkills,
  locatorOf,
  readSkillDirectory,
  type DiscoverOptions,
} from './discovery.ts'
import type {
  HostLogger,
  SkillCandidate,
  SkillDefinition,
  SkillLookupOptions,
  SkillProvider,
} from './types.ts'

export interface SkillProviderOptions {
  /** Directory that holds the packaged skill folders. */
  readonly root: string
  /** Provider name shown in the catalog. Defaults to `dsh-superpowers`. */
  readonly name?: string
  /** Registry rank; defaults to `PACKAGED_SKILL_RANK`. */
  readonly rank?: number
  readonly logger?: HostLogger | undefined
}

/**
 * Create the packaged-skill provider.
 * @param options - root directory, provider name, rank, and logger.
 * @returns a provider that lists the tree and loads bodies on demand.
 */
export function createSkillProvider(options: SkillProviderOptions): SkillProvider {
  const providerName = options.name ?? 'dsh-superpowers'
  const discoverOptions: DiscoverOptions = {
    root: options.root,
    provider: providerName,
    ...(options.rank === undefined ? {} : { rank: options.rank }),
    ...(options.logger === undefined ? {} : { logger: options.logger }),
  }
  return {
    name: providerName,
    async list(lookup: SkillLookupOptions): Promise<readonly SkillCandidate[]> {
      return await discoverSkills({
        ...discoverOptions,
        ...(lookup.signal === undefined ? {} : { signal: lookup.signal }),
      })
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
      const { frontmatter } = record
      return {
        name: frontmatter.name,
        description: frontmatter.description,
        ...(frontmatter.whenToUse === undefined ? {} : { whenToUse: frontmatter.whenToUse }),
        invocation: frontmatter.invocation,
        source: 'custom',
        provider: providerName,
        resourceBase: { kind: 'directory', path: locator.directory },
        path: record.path,
        ...(frontmatter.metadata === undefined ? {} : { metadata: frontmatter.metadata }),
        content: record.content,
      }
    },
  }
}
