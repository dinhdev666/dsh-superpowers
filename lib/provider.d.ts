/**
 * The skill provider registered on `ctx.skills`.
 *
 * @module dsh-superpowers/provider
 */
import type { HostLogger, SkillProvider } from './types.ts';
export interface SkillProviderOptions {
    /** Directory that holds the packaged skill folders. */
    readonly root: string;
    /** Provider name shown in the catalog. Defaults to `dsh-superpowers`. */
    readonly name?: string;
    /** Registry rank; defaults to `PACKAGED_SKILL_RANK`. */
    readonly rank?: number;
    readonly logger?: HostLogger | undefined;
}
/**
 * Create the packaged-skill provider.
 * @param options - root directory, provider name, rank, and logger.
 * @returns a provider that lists the tree and loads bodies on demand.
 */
export declare function createSkillProvider(options: SkillProviderOptions): SkillProvider;
