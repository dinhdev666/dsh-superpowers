/**
 * The session bootstrap: the DeepSeek Harness counterpart of upstream's
 * `SessionStart` hook.
 *
 * Upstream superpowers injects the full `using-superpowers` skill into the
 * model context at the start of every session (`hooks/session-start`), because
 * the rule that skill carries - invoke a relevant skill before acting - only
 * shapes behaviour while it is always present. The upstream porting guide calls
 * that injection the whole integration and "the one non-negotiable capability".
 *
 * This bundle does not rely on a shell hook, so the supported equivalent is a
 * system-prompt section: the text is admitted into the session log as a system message and
 * re-rendered from it on resume, which is what makes the bootstrap durable
 * rather than a per-turn reminder. Sections whose provider returns empty text
 * are withdrawn, which is how a subagent session skips the bootstrap: upstream
 * skips it too, so a worker does not restart the controller workflow its parent
 * already authorized.
 *
 * @module dsh-superpowers/bootstrap
 */
import type { AssembleContext, HostLogger, PromptSessionHeader } from './types.ts';
/** The skill whose body becomes the bootstrap, as in upstream's hook. */
export declare const BOOTSTRAP_SKILL = "using-superpowers";
/** Section name; the nearest scope wins a duplicate name. */
export declare const BOOTSTRAP_SECTION_NAME = "superpowers:bootstrap";
/**
 * Placement: after the deployment persona prefix (0) and before the harness's
 * plan and team policy sections (500 and 600), so the "invoke a skill first"
 * rule is read before any workflow guidance that follows it.
 */
export declare const BOOTSTRAP_ORDER = 100;
/** Opening line, shared with the test suite so the injection is recognizable. */
export declare const BOOTSTRAP_MARKER = "<EXTREMELY_IMPORTANT>\nYou have superpowers.";
/**
 * Whether a session is one this bootstrap must not reach.
 * @param header - the session header an assembly context carries, when any.
 * @returns true for a dispatched subagent session, false for a top-level one.
 */
export declare function isSubagentSession(header: PromptSessionHeader | undefined): boolean;
/**
 * Wrap a skill body the way DSH's bootstrap section carries it.
 * @param body - the `using-superpowers` body, frontmatter already stripped.
 * @returns the complete system-prompt section text.
 */
export declare function composeBootstrap(body: string, skillDir?: string): string;
/** Where the bootstrap skill lives and where diagnostics go. */
export interface BootstrapOptions {
    /** Directory that holds the skill folders. */
    readonly root: string;
    /** Optional sink for the read failure diagnostic. */
    readonly logger?: HostLogger | undefined;
}
/** The bootstrap text provider plus a cache invalidation hook for live roots. */
export interface BootstrapTextProvider {
    /** Return the bootstrap for top-level sessions and empty text for subagents. */
    (context: AssembleContext): string;
    /** Drop a cached successful load so the next assembly re-reads the file. */
    invalidate(): void;
}
/**
 * Build the section's text provider.
 *
 * A successful body is cached because the provider runs for every assembly.
 * Failures are never cached: a missing, unreadable, or invalid skill file
 * withdraws the registered section (empty text) and is reported once per
 * distinct failure instead of failing the plugin, so repairing the file
 * recovers without a reload. A watcher can call {@link BootstrapTextProvider.invalidate}
 * to drop a successful cache after the skill is edited.
 *
 * @param options - skill root and optional logger.
 * @returns a provider that yields the bootstrap for top-level sessions only.
 */
export declare function createBootstrapText(options: BootstrapOptions): BootstrapTextProvider;
