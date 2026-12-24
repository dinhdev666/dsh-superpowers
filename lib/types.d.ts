/**
 * Structural contract for the part of the DeepSeek Harness skill registry that
 * this plugin implements.
 *
 * Transcribed from the `@deepseek-ai/dsh-skill` 0.3.0-rc.2 declarations and
 * revalidated against the installed 0.4.0-alpha.1 SDK so this package keeps zero
 * dependencies: the SDK ships inside the harness archive and is not resolvable
 * from a normal `node` process, so a structural copy is the only way to get
 * compile-time checking without a `peerDependency` that would put the plugin
 * behind the harness compatibility gate.
 *
 * @module dsh-superpowers/types
 */
/**
 * Registry precedence for packaged skill providers.
 *
 * Within one layer the registry sorts candidates by ascending `rank` and keeps
 * the first one, so a LOWER number wins a duplicate name. 550 keeps three
 * relationships stable: the user's own project and user roots (100-500) and
 * runtime registrations (250) still override a packaged skill, while DSH's
 * bundled skills (600) do not, so this package can ship a skill the harness
 * also bundles instead of being ignored.
 */
export declare const PACKAGED_SKILL_RANK = 550;
/** Prompt-visible source bucket these skills advertise. */
export declare const SKILL_SOURCE: "custom";
/** Whether a model and a human may both invoke the skill. */
export interface SkillInvocationPolicy {
    readonly modelInvocable: boolean;
    readonly userInvocable: boolean;
}
/** Where a skill's relative references (scripts, templates) resolve from. */
export type SkillResourceBase = {
    readonly kind: 'directory';
    readonly path: string;
    readonly host?: string;
} | {
    readonly kind: 'url';
    readonly url: string;
} | {
    readonly kind: 'opaque';
    readonly description: string;
};
/** Source bucket shown in the skill catalog. */
export type SkillSource = 'project-dsh' | 'project-agents' | 'runtime' | 'user-dsh' | 'user-agents' | 'custom' | 'bundled' | (string & {});
/** Invocation-neutral catalog entry. */
export interface SkillSummary {
    readonly path?: string;
    readonly name: string;
    readonly description: string;
    readonly whenToUse?: string;
    readonly invocation: SkillInvocationPolicy;
    readonly source: SkillSource;
    readonly provider: string;
    readonly resourceBase?: SkillResourceBase;
}
/** A discovered skill whose body has not been read yet. */
export interface SkillCandidate extends SkillSummary {
    readonly rank: number;
    readonly locator: unknown;
    readonly metadata?: Readonly<Record<string, unknown>>;
}
/** A fully loaded skill, body included. */
export interface SkillDefinition extends SkillSummary {
    readonly content: string;
    readonly metadata?: Readonly<Record<string, unknown>>;
}
/** Per-lookup options; `signal` cancels discovery and reads. */
export interface SkillLookupOptions {
    readonly cwd?: string;
    readonly host?: string;
    readonly signal?: AbortSignal;
}
/** One borrowed skill provider, as registered on `ctx.skills`. */
export interface SkillProvider {
    readonly name: string;
    readonly list: (options: SkillLookupOptions) => Promise<readonly SkillCandidate[] | SkillProviderObservation>;
    readonly get: (candidate: SkillCandidate, options: SkillLookupOptions) => Promise<SkillDefinition | undefined>;
}
/** A partial observation, used when some roots could not be read. */
export interface SkillProviderObservation {
    readonly candidates: readonly SkillCandidate[];
    readonly complete: boolean;
}
/** Lifecycle handed to a provider factory. */
export interface SkillProviderControl {
    readonly signal: AbortSignal;
    readonly invalidate: () => void;
}
/** The registry surface this plugin registers into. */
export interface SkillProviderRegistry {
    registerProvider(create: (control: SkillProviderControl) => SkillProvider): () => void;
}
/** The harness logger surface used for diagnostics. */
export interface HostLogger {
    warn(message: string): void;
}
/**
 * The part of a Session an assembly context carries that this plugin reads.
 * Transcribed from `@deepseek-ai/dsh-session`; only the two header fields that
 * identify a dispatched subagent session are part of this contract.
 */
export interface PromptSession {
    readonly header: PromptSessionHeader;
}
/** Session header fields that mark a session as dispatched work. */
export interface PromptSessionHeader {
    /**
     * Source session for a side conversation, rewind child, or subagent. Presence
     * alone does not classify the session as dispatched work.
     */
    readonly parentSession?: unknown;
    /** 1 for a dispatched child session, absent for a top-level one. */
    readonly delegationDepth?: number;
    /**
     * DSH product classification. Only `subagent` marks dispatched work; `side`
     * and `rewind` children are user-facing sessions and still receive the
     * controller bootstrap.
     */
    readonly origin?: 'subagent' | 'side' | 'rewind' | (string & {});
}
/** Context handed to every prompt provider for one assembly. */
export interface AssembleContext {
    /** Session receiving the assembly; absent for a registry-only read. */
    readonly session?: PromptSession;
    readonly scope?: object;
    readonly signal?: AbortSignal;
}
/**
 * One contributed section of the system prompt, transcribed from
 * `@deepseek-ai/dsh-system-prompt`. Empty (or whitespace-only) text withdraws
 * the section's instructions for that assembly.
 */
export interface PromptSection {
    /** Logical source name; the nearest scope and latest registration win. */
    readonly name: string;
    /** Sections are concatenated in ascending order. */
    readonly order: number;
    /** Static text, or a provider evaluated for each assembly. */
    readonly text: string | ((context: AssembleContext) => string);
    /** Whether to interpolate `{{variable}}` references. Defaults to true. */
    readonly interpolate?: boolean;
    readonly complete?: boolean;
    readonly replacement?: string;
    readonly retirement?: string;
}
/** The prompt registry surface this plugin registers the bootstrap into. */
export interface SystemPromptRegistry {
    section(section: PromptSection): () => void;
}
/**
 * The Cordis context this plugin consumes. A real harness context carries many
 * more services; only these are part of this plugin's contract. `systemPrompt`
 * is optional here so a host that provides only the skill registry still loads
 * the bundled skills instead of failing outright.
 */
export interface PluginContext {
    readonly skills: SkillProviderRegistry;
    readonly systemPrompt?: SystemPromptRegistry;
    readonly logger?: HostLogger;
    /**
     * Cordis nested-injection helper. The plugin uses it to wait for the optional
     * `systemPrompt` service without making the skill catalog depend on it.
     */
    readonly inject?: (services: readonly string[], callback: (context: PluginContext) => void) => unknown;
    /**
     * Cordis reflection read that does not require injection. Used to probe
     * whether the optional `systemPrompt` service is already provided.
     */
    readonly get?: (name: string) => unknown;
    /**
     * Cordis effect helper used to clear the bounded prompt-readiness timer when
     * the plugin scope is disposed. Optional for structural test contexts.
     */
    readonly effect?: (execute: () => void | (() => void)) => unknown;
}
