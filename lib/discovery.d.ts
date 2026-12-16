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
import { type HostLogger, type SkillCandidate, type SkillResourceBase } from './types.ts';
/** The file every skill directory must carry. */
export declare const SKILL_FILE_NAME = "SKILL.md";
/** A skill directory whose document has been read and validated. */
export interface SkillRecord {
    readonly frontmatter: SkillFrontmatter;
    readonly directory: string;
    readonly path: string;
    readonly content: string;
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
    readonly rank?: number;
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
 * Discover every skill folder under `root`.
 * @returns candidates sorted by name, empty when the root is unreadable.
 */
export declare function discoverSkills(options: DiscoverOptions): Promise<readonly SkillCandidate[]>;
/** A skill directory as its relative-reference base. */
export declare function directoryBase(directory: string): SkillResourceBase;
/** Read the locator this provider attached to a candidate. */
export declare function locatorOf(candidate: SkillCandidate): SkillLocator | undefined;
export {};
