/**
 * The skill provider registered on `ctx.skills`.
 *
 * @module dsh-superpowers/provider
 */
import { type DiscoverOptions } from './discovery.ts';
import type { SkillProvider } from './types.ts';
/**
 * Options for the packaged-skill provider: the discovery options a listing
 * needs, plus the provider name the catalog shows.
 */
export interface SkillProviderOptions extends Omit<DiscoverOptions, 'provider' | 'signal'> {
    /** Provider name shown in the catalog. Defaults to `dsh-superpowers`. */
    readonly name?: string;
}
/**
 * Create the packaged-skill provider.
 * @param options - root directory, provider name, rank, and logger.
 * @returns a provider that lists the tree and loads bodies on demand.
 */
export declare function createSkillProvider(options: SkillProviderOptions): SkillProvider;
