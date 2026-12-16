/**
 * The skill provider registered on `ctx.skills`.
 *
 * @module dsh-superpowers/provider
 */
import { discoverSkills, locatorOf, readSkillDirectory, } from "./discovery.js";
/**
 * Create the packaged-skill provider.
 * @param options - root directory, provider name, rank, and logger.
 * @returns a provider that lists the tree and loads bodies on demand.
 */
export function createSkillProvider(options) {
    const providerName = options.name ?? 'dsh-superpowers';
    const discoverOptions = {
        root: options.root,
        provider: providerName,
        ...(options.rank === undefined ? {} : { rank: options.rank }),
        ...(options.logger === undefined ? {} : { logger: options.logger }),
    };
    return {
        name: providerName,
        async list(lookup) {
            return await discoverSkills({
                ...discoverOptions,
                ...(lookup.signal === undefined ? {} : { signal: lookup.signal }),
            });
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
            const { frontmatter } = record;
            return {
                name: frontmatter.name,
                description: frontmatter.description,
                ...(frontmatter.whenToUse === undefined ? {} : { whenToUse: frontmatter.whenToUse }),
                invocation: frontmatter.invocation,
                source: 'custom',
                provider: providerName,
                resourceBase: { kind: 'directory', path: locator.directory },
                path: record.path,
                ...(frontmatter.metadata === undefined ? {} : { metadata: frontmatter.metadata }),
                content: record.content,
            };
        },
    };
}
