/**
 * The skill provider registered on `ctx.skills`.
 *
 * @module dsh-superpowers/provider
 */
import type { HostLogger, SkillProvider, SkillProviderControl } from './types.ts';
/** How long a burst of filesystem events waits before one invalidation. */
export declare const WATCH_DEBOUNCE_MS = 100;
/** Skill names a provider includes or excludes before registration. */
export interface SkillFilter {
    /** When present, only these names are included. */
    readonly enabledSkills?: readonly string[] | undefined;
    /** Names removed after the allowlist; a name on both lists is disabled. */
    readonly disabledSkills?: readonly string[] | undefined;
}
/**
 * Whether a discovered skill passes the configured name filters.
 * @param name - the frontmatter skill name.
 * @param filter - allowlist and denylist from the row config.
 * @returns true when the skill may be registered.
 */
export declare function isSkillEnabled(name: string, filter: SkillFilter): boolean;
/**
 * Options for the packaged-skill provider: the discovery options a listing
 * needs, plus the provider name the catalog shows.
 */
export interface SkillProviderOptions extends SkillFilter {
    /** Directory that holds the skill entries. */
    readonly root: string;
    /** Provider name shown in the catalog. Defaults to `dsh-superpowers`. */
    readonly name?: string;
    readonly rank?: number | undefined;
    readonly logger?: HostLogger | undefined;
    /** Watch the root recursively and invalidate the catalog after changes. */
    readonly watch?: boolean | undefined;
    /** Debounce window for watcher events. Defaults to `WATCH_DEBOUNCE_MS`. */
    readonly watchDebounceMs?: number | undefined;
    /** Lifecycle handed to the provider factory by the registry. */
    readonly control?: SkillProviderControl | undefined;
    /** Extra cache invalidation, used to clear the bootstrap after an edit. */
    readonly onInvalidate?: (() => void) | undefined;
    /** Override the diagnostic cooldown, primarily for tests. */
    readonly warningCooldownMs?: number | undefined;
}
/**
 * Create the packaged-skill provider.
 * @param options - root directory, provider name, rank, filters, and logger.
 * @returns a provider that lists the tree and loads bodies on demand.
 */
export declare function createSkillProvider(options: SkillProviderOptions): SkillProvider;
