/**
 * The skill provider registered on `ctx.skills`.
 *
 * @module dsh-superpowers/provider
 */
import { discoverSkillsObservation, locatorOf, readSkillDirectory, toSummary, } from "./discovery.js";
import { PLUGIN_NAME } from "./constants.js";
/**
 * Create the packaged-skill provider.
 * @param options - root directory, provider name, rank, and logger.
 * @returns a provider that lists the tree and loads bodies on demand.
 */
export function createSkillProvider(options) {
    const providerName = options.name ?? PLUGIN_NAME;
    const discoverOptions = {
        root: options.root,
        provider: providerName,
        rank: options.rank,
        logger: options.logger,
    };
    return {
        name: providerName,
        async list(lookup) {
            return await discoverSkillsObservation({ ...discoverOptions, signal: lookup.signal });
        },
        async get(candidate, lookup) {
            const locator = locatorOf(candidate);
            if (locator === undefined)
                return undefined;
            if (lookup.signal?.aborted === true)
                return undefined;
            const record = await readSkillDirectory(locator.directory, options.logger);
            if (record === undefined)
                return undefined;
            return { ...toSummary(record, providerName), content: record.content };
        },
    };
}
