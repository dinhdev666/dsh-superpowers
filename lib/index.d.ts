/**
 * DSH Superpowers: a DeepSeek Harness bundle that registers the packaged
 * superpowers skills into the host layer of the `ctx.skills` registry and
 * admits the `using-superpowers` bootstrap into every top-level session's
 * system prompt.
 *
 * The row is mounted by `cordis.patch.yml`. Skill bodies live in
 * `../skills/<name>/SKILL.md` inside this package and are located from
 * `import.meta.url`, an assembly fact of the package rather than user config.
 *
 * @module dsh-superpowers
 */
import { createSkillProvider } from './provider.ts';
import { PACKAGED_SKILL_RANK, type PluginContext } from './types.ts';
/** The plugin row id and the provider name it registers. */
export declare const name = "dsh-superpowers";
/** The registry services this plugin consumes. */
export declare const inject: readonly ["skills"];
/** Grace period before a missing optional prompt service is reported. */
export declare const PROMPT_READINESS_TIMEOUT_MS = 50;
/**
 * Injectable scheduling hooks for the bounded optional-service readiness check.
 * Cordis calls `apply(ctx, config)` with the defaults; tests can supply a manual
 * scheduler to open and close the readiness window deterministically.
 */
export interface PluginRuntime {
    readonly readinessTimeoutMs?: number | undefined;
    readonly setTimeout?: (callback: () => void, milliseconds: number) => unknown;
    readonly clearTimeout?: (handle: unknown) => void;
}
/** Options the bundle row may carry. */
export interface Config {
    /** Override the packaged skill directory. Defaults to `<package>/skills`. */
    skillsDir?: string;
    /**
     * Register the session bootstrap section. Defaults to `true`, because the
     * bootstrap is what makes the skills auto-trigger; `false` leaves the skills
     * discoverable through the catalog only.
     */
    bootstrap?: boolean;
    /**
     * Watch a mutable `skillsDir` recursively. Defaults to `false`; when true a
     * debounced change invalidates the catalog and the bootstrap cache so new or
     * edited skills appear without reloading the profile.
     */
    watch?: boolean;
    /** When present, only these kebab-case skill names are registered. */
    enabledSkills?: readonly string[];
    /** Kebab-case skill names to exclude; a name on both lists is disabled. */
    disabledSkills?: readonly string[];
    /**
     * Provider label shown in the catalog. Defaults to `dsh-superpowers`; set it
     * when two rows with different roots must be distinguishable.
     */
    providerName?: string;
}
/** A compile-time-free Standard Schema result, the shape DSH validates rows with. */
interface ConfigIssue {
    readonly message: string;
    readonly path?: readonly (string | number)[];
}
interface ConfigValidation {
    readonly value?: Config;
    readonly issues?: readonly ConfigIssue[];
}
interface ConfigSchema {
    readonly '~standard': {
        readonly version: 1;
        readonly vendor: string;
        readonly validate: (value: unknown) => ConfigValidation;
    };
}
/**
 * Runtime schema for the row options. DSH reads this export before activating
 * the plugin; without it, a mistyped `bootstrap` would be silently ignored.
 */
export declare const Config: ConfigSchema;
/**
 * Register the packaged superpowers provider on `ctx.skills`, then the session
 * bootstrap section on `ctx.systemPrompt`.
 *
 * @param ctx - harness context that carries the skill registry.
 * @param config - optional row config with a skill-directory override.
 */
export declare function apply(ctx: PluginContext, config?: Config, runtime?: PluginRuntime): void;
/**
 * Resolve the packaged `skills/` directory from the module URL.
 * @param moduleUrl - `import.meta.url` of this module.
 * @returns absolute path to the sibling `skills` directory.
 */
export declare function packagedSkillsDir(moduleUrl: string): string;
export { PACKAGED_SKILL_RANK };
export { createSkillProvider };
export { BOOTSTRAP_ORDER, BOOTSTRAP_SECTION_NAME, composeBootstrap } from './bootstrap.ts';
export type { SkillProvider, SkillCandidate, SkillDefinition } from './types.ts';
declare const _default: {
    name: string;
    inject: readonly ["skills"];
    Config: ConfigSchema;
    apply: typeof apply;
};
export default _default;
