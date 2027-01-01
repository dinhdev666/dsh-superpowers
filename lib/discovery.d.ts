/**
 * Discovery and on-demand loading of the packaged `skills/` tree.
 *
 * A skill entry is either a directory holding `SKILL.md`, a flat Markdown file,
 * or a symlink to one of those forms. Listings read only enough of a document
 * to validate its frontmatter, while `get()` reads the complete body. Validated
 * records are cached by file identity so an unchanged file is not read twice.
 *
 * @module dsh-superpowers/discovery
 */
import { type SkillFrontmatter } from './frontmatter.ts';
import { type HostLogger, type SkillCandidate, type SkillProviderObservation, type SkillSummary } from './types.ts';
/** How many skill documents discovery reads at once. */
export declare const DISCOVERY_CONCURRENCY = 8;
/** How long a repeated diagnostic stays suppressed. */
export declare const WARNING_COOLDOWN_MS = 60000;
/** Maximum number of distinct diagnostic keys retained for cooldown tracking. */
export declare const WARNING_ENTRY_LIMIT = 256;
/** The entry form a record was discovered from. */
export type SkillLayout = 'directory' | 'file';
/** A validated skill's frontmatter and its on-disk coordinates. */
export interface SkillMetadataRecord {
    readonly frontmatter: SkillFrontmatter;
    /** The directory relative resources resolve from. */
    readonly directory: string;
    /** The Markdown document that carries the skill. */
    readonly path: string;
    readonly layout: SkillLayout;
}
/** A fully loaded skill directory or flat file. */
export interface SkillRecord extends SkillMetadataRecord {
    readonly content: string;
}
/** One skill read, with whether a missing file was confirmed absent or unreadable. */
export interface SkillReadObservation {
    readonly record?: SkillRecord;
    readonly complete: boolean;
}
/** Locator this provider hands to `get()`. */
export interface SkillLocator {
    readonly directory: string;
    readonly path: string;
    readonly layout?: SkillLayout;
}
/** The stat fields that make up a cache identity. */
export interface SkillFileIdentityStats {
    readonly dev: bigint;
    readonly ino: bigint;
    readonly size: bigint;
    readonly mtimeNs: bigint;
    readonly ctimeNs: bigint;
    readonly birthtimeNs: bigint;
}
/** One cached validated skill record and the identity it was read under. */
export interface SkillCacheEntry {
    readonly identity: string;
    readonly metadata: SkillMetadataRecord;
    readonly content?: string;
}
/**
 * Build a cache identity from nanosecond-resolution timestamps plus the file's
 * device, inode, and size. Nanoseconds catch same-size rewrites within one
 * millisecond; ctime catches metadata or content changes even if mtime is
 * deliberately restored.
 */
export declare function skillFileIdentity(stats: SkillFileIdentityStats): string;
/**
 * Cache of validated skill records keyed by document path and file identity.
 * Invalid, missing, and unreadable files are never stored. A metadata-only
 * refresh of an unchanged file keeps the cached body for later `get()` calls.
 */
export declare class SkillCache {
    private readonly entries;
    get(path: string, identity: string): SkillCacheEntry | undefined;
    set(metadata: SkillMetadataRecord, identity: string, content?: string): void;
    clear(): void;
}
/**
 * Suppress repeating diagnostics for the same path and reason, then allow the
 * message again after the cooldown. Distinct failures keep separate keys, and
 * the retained key count is capped so long-running providers stay bounded.
 */
export declare class WarningLimiter {
    private readonly cooldownMs;
    private readonly now;
    private readonly lastWarned;
    constructor(cooldownMs?: number, now?: () => number);
    /** Number of diagnostic keys currently tracked. */
    get size(): number;
    private prune;
    warn(logger: HostLogger | undefined, key: string, message: string): void;
}
/** Include a filesystem error's code and message in a diagnostic. */
export declare function describeFsError(error: unknown): string;
export interface SkillDocumentReadOptions {
    readonly path: string;
    readonly directory: string;
    readonly layout: SkillLayout;
    readonly full: boolean;
    readonly logger?: HostLogger | undefined;
    readonly signal?: AbortSignal | undefined;
    readonly cache?: SkillCache | undefined;
    readonly warnings?: WarningLimiter | undefined;
}
export interface SkillDocumentObservation {
    readonly metadata?: SkillMetadataRecord;
    readonly record?: SkillRecord;
    readonly complete: boolean;
    readonly aborted: boolean;
}
/**
 * Read and validate one skill directory in full.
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
 * Read one skill document, either its frontmatter only or its full body.
 * Exported for the provider's on-demand `get()` path, which validates the
 * locator before reading.
 */
export declare function readSkillDocumentObservation(options: SkillDocumentReadOptions): Promise<SkillDocumentObservation>;
export interface DiscoverOptions {
    /** Directory that holds the skill entries. */
    readonly root: string;
    /** Provider name recorded on every candidate. */
    readonly provider: string;
    readonly rank?: number | undefined;
    readonly logger?: HostLogger | undefined;
    readonly signal?: AbortSignal | undefined;
    readonly cache?: SkillCache | undefined;
    readonly warnings?: WarningLimiter | undefined;
    /** Maximum number of concurrent document reads. */
    readonly concurrency?: number | undefined;
}
/**
 * Discover every skill entry under `root`.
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
 * @param record - the validated skill entry.
 * @param provider - provider name recorded on the summary.
 */
export declare function toSummary(record: SkillMetadataRecord, provider: string): SkillSummary & {
    readonly metadata?: Readonly<Record<string, unknown>>;
};
/** Read the locator this provider attached to a candidate. */
export declare function locatorOf(candidate: SkillCandidate): SkillLocator | undefined;
