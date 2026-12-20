/**
 * Discovery and on-demand loading of the packaged `skills/` tree.
 *
 * One directory per skill, each holding a `SKILL.md`. `list()` reads only the
 * frontmatter so a catalog listing stays cheap; `get()` reads the winning
 * candidate again and returns its body.
 *
 * @module dsh-superpowers/discovery
 */
import { type SkillFrontmatter } from './frontmatter.ts';
import { type HostLogger, type SkillCandidate, type SkillProviderObservation, type SkillSummary } from './types.ts';
/** A skill directory whose document has been read and validated. */
export interface SkillRecord {
    readonly frontmatter: SkillFrontmatter;
    readonly directory: string;
    readonly path: string;
    readonly content: string;
}
/** One skill read, with whether a missing file was confirmed absent or unreadable. */
export interface SkillReadObservation {
    readonly record?: SkillRecord;
    readonly complete: boolean;
}
/** Locator this provider hands to `get()`. */
interface SkillLocator {
    readonly directory: string;
    readonly path: string;
}
export interface DiscoverOptions {
    /** Directory that holds the skill folders. */
    readonly root: string;
    /** Provider name recorded on every candidate. */
    readonly provider: string;
    readonly rank?: number | undefined;
    readonly logger?: HostLogger | undefined;
    readonly signal?: AbortSignal | undefined;
}
/**
 * Read and validate one skill directory.
 * @param directory - absolute path to the skill folder.
 * @param logger - optional sink for rejection diagnostics.
 * @returns the parsed record, or `undefined` when it is absent or invalid.
 */
export declare function readSkillDirectory(directory: string, logger?: HostLogger): Promise<SkillRecord | undefined>;
/**
 * Read one skill directory while distinguishing absence from a failed read.
 * A missing `SKILL.md` is a normal non-skill folder; an existing file that
 * cannot be read makes discovery incomplete so DSH retries instead of caching
 * the skill as absent.
 */
export declare function readSkillDirectoryObservation(directory: string, logger?: HostLogger): Promise<SkillReadObservation>;
/**
 * Discover every skill folder under `root`.
 * @returns candidates sorted by name, empty when the root is unreadable.
 */
export declare function discoverSkills(options: DiscoverOptions): Promise<readonly SkillCandidate[]>;
/**
 * Discover skills and report whether the root was readable. DSH retries and
 * skips negative caching when `complete` is false, so an unreadable configured
 * root must not masquerade as a confirmed empty catalog.
 */
export declare function discoverSkillsObservation(options: DiscoverOptions): Promise<SkillProviderObservation>;
/**
 * Build the catalog fields a candidate and a loaded definition share, so both
 * paths describe the same skill identically.
 * @param record - the validated skill directory.
 * @param provider - provider name recorded on the summary.
 */
export declare function toSummary(record: SkillRecord, provider: string): SkillSummary & {
    readonly metadata?: Readonly<Record<string, unknown>>;
};
/** Read the locator this provider attached to a candidate. */
export declare function locatorOf(candidate: SkillCandidate): SkillLocator | undefined;
export {};
