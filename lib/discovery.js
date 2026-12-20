/**
 * Discovery and on-demand loading of the packaged `skills/` tree.
 *
 * One directory per skill, each holding a `SKILL.md`. `list()` reads only the
 * frontmatter so a catalog listing stays cheap; `get()` reads the winning
 * candidate again and returns its body.
 *
 * @module dsh-superpowers/discovery
 */
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { LOG_PREFIX, SKILL_FILE_NAME } from "./constants.js";
import { parseSkillDocument } from "./frontmatter.js";
import { PACKAGED_SKILL_RANK, SKILL_SOURCE, } from "./types.js";
/**
 * Read and validate one skill directory.
 * @param directory - absolute path to the skill folder.
 * @param logger - optional sink for rejection diagnostics.
 * @returns the parsed record, or `undefined` when it is absent or invalid.
 */
export async function readSkillDirectory(directory, logger) {
    return (await readSkillDirectoryObservation(directory, logger)).record;
}
/**
 * Read one skill directory while distinguishing absence from a failed read.
 * A missing `SKILL.md` is a normal non-skill folder; an existing file that
 * cannot be read makes discovery incomplete so DSH retries instead of caching
 * the skill as absent.
 */
export async function readSkillDirectoryObservation(directory, logger) {
    const path = join(directory, SKILL_FILE_NAME);
    let text;
    try {
        text = await readFile(path, 'utf8');
    }
    catch (error) {
        const code = typeof error === 'object' && error !== null && 'code' in error
            ? String(error.code)
            : undefined;
        if (code === 'ENOENT' || code === 'ENOTDIR')
            return { complete: true };
        logger?.warn(`${LOG_PREFIX} skill file ${path} is unreadable; discovery is incomplete`);
        return { complete: false };
    }
    const parsed = parseSkillDocument(text);
    if (!parsed.ok) {
        logger?.warn(`${LOG_PREFIX} skill file ${path} ignored: ${parsed.reason}`);
        return { complete: true };
    }
    return {
        record: { frontmatter: parsed.frontmatter, directory, path, content: parsed.body },
        complete: true,
    };
}
/**
 * Discover every skill folder under `root`.
 * @returns candidates sorted by name, empty when the root is unreadable.
 */
export async function discoverSkills(options) {
    return (await discoverSkillsObservation(options)).candidates;
}
/**
 * Discover skills and report whether the root was readable. DSH retries and
 * skips negative caching when `complete` is false, so an unreadable configured
 * root must not masquerade as a confirmed empty catalog.
 */
export async function discoverSkillsObservation(options) {
    const { root, provider, logger, signal } = options;
    const rank = options.rank ?? PACKAGED_SKILL_RANK;
    let entries;
    try {
        entries = await readdir(root, { withFileTypes: true });
    }
    catch {
        logger?.warn(`${LOG_PREFIX} skill root ${root} is unreadable; no skills discovered`);
        return { candidates: [], complete: false };
    }
    const candidates = [];
    let complete = true;
    for (const entry of entries) {
        if (signal?.aborted === true)
            return { candidates, complete: false };
        if (!entry.isDirectory())
            continue;
        const directory = join(root, entry.name);
        const observation = await readSkillDirectoryObservation(directory, logger);
        if (!observation.complete)
            complete = false;
        const record = observation.record;
        if (record === undefined)
            continue;
        candidates.push(toCandidate(record, provider, rank));
    }
    return {
        candidates: candidates.sort((left, right) => left.name.localeCompare(right.name)),
        complete,
    };
}
/** Build the catalog entry for one record. */
function toCandidate(record, provider, rank) {
    return {
        ...toSummary(record, provider),
        rank,
        locator: { directory: record.directory, path: record.path },
    };
}
/**
 * Build the catalog fields a candidate and a loaded definition share, so both
 * paths describe the same skill identically.
 * @param record - the validated skill directory.
 * @param provider - provider name recorded on the summary.
 */
export function toSummary(record, provider) {
    const { frontmatter } = record;
    return {
        name: frontmatter.name,
        description: frontmatter.description,
        ...(frontmatter.whenToUse === undefined ? {} : { whenToUse: frontmatter.whenToUse }),
        invocation: frontmatter.invocation,
        source: SKILL_SOURCE,
        provider,
        resourceBase: { kind: 'directory', path: record.directory },
        path: record.path,
        ...(frontmatter.metadata === undefined ? {} : { metadata: frontmatter.metadata }),
    };
}
/** Read the locator this provider attached to a candidate. */
export function locatorOf(candidate) {
    const locator = candidate.locator;
    if (typeof locator !== 'object' || locator === null)
        return undefined;
    const { directory, path } = locator;
    if (typeof directory !== 'string' || typeof path !== 'string')
        return undefined;
    return { directory, path };
}
