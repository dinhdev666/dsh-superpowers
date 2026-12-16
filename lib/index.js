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
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BOOTSTRAP_ORDER, BOOTSTRAP_SECTION_NAME, createBootstrapText, } from "./bootstrap.js";
import { createSkillProvider } from "./provider.js";
import { PACKAGED_SKILL_RANK } from "./types.js";
/** The plugin row id and the provider name it registers. */
export const name = 'dsh-superpowers';
/** The registry services this plugin consumes. */
export const inject = ['skills', 'systemPrompt'];
/**
 * Register the packaged superpowers provider on `ctx.skills`, then the session
 * bootstrap section on `ctx.systemPrompt`.
 *
 * @param ctx - harness context that carries the skill registry.
 * @param config - optional row config with a skill-directory override.
 */
export function apply(ctx, config = {}) {
    const root = config.skillsDir === undefined
        ? packagedSkillsDir(import.meta.url)
        : resolve(config.skillsDir);
    ctx.skills.registerProvider(() => createSkillProvider({
        root,
        name,
        rank: PACKAGED_SKILL_RANK,
        ...(ctx.logger === undefined ? {} : { logger: ctx.logger }),
    }));
    if (config.bootstrap === false)
        return;
    const systemPrompt = ctx.systemPrompt;
    if (systemPrompt === undefined) {
        ctx.logger?.warn('dsh-superpowers: ctx.systemPrompt is unavailable; the session bootstrap was not registered');
        return;
    }
    systemPrompt.section({
        name: BOOTSTRAP_SECTION_NAME,
        order: BOOTSTRAP_ORDER,
        text: createBootstrapText({
            root,
            ...(ctx.logger === undefined ? {} : { logger: ctx.logger }),
        }),
        // The bootstrap body is literal text; `{{...}}` in a skill must never be
        // treated as a prompt-variable reference.
        interpolate: false,
    });
}
/**
 * Resolve the packaged `skills/` directory from the module URL.
 * @param moduleUrl - `import.meta.url` of this module.
 * @returns absolute path to the sibling `skills` directory.
 */
export function packagedSkillsDir(moduleUrl) {
    return join(dirname(fileURLToPath(moduleUrl)), '..', 'skills');
}
export { PACKAGED_SKILL_RANK };
export { createSkillProvider };
export { BOOTSTRAP_ORDER, BOOTSTRAP_SECTION_NAME, composeBootstrap } from "./bootstrap.js";
export default { name, inject, apply };
