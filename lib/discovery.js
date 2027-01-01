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
import { open, readdir, readFile, realpath, stat } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import { LOG_PREFIX, SKILL_FILE_NAME } from "./constants.js";
import { parseSkillDocument } from "./frontmatter.js";
import { PACKAGED_SKILL_RANK, SKILL_SOURCE, } from "./types.js";
/** How many skill documents discovery reads at once. */
export const DISCOVERY_CONCURRENCY = 8;
/** How long a repeated diagnostic stays suppressed. */
export const WARNING_COOLDOWN_MS = 60_000;
/** Maximum number of distinct diagnostic keys retained for cooldown tracking. */
export const WARNING_ENTRY_LIMIT = 256;
/** Bytes requested per frontmatter read; most listings stop after the first. */
const FRONTMATTER_CHUNK_BYTES = 4096;
/**
 * Build a cache identity from nanosecond-resolution timestamps plus the file's
 * device, inode, and size. Nanoseconds catch same-size rewrites within one
 * millisecond; ctime catches metadata or content changes even if mtime is
 * deliberately restored.
 */
export function skillFileIdentity(stats) {
    return [
        stats.dev,
        stats.ino,
        stats.size,
        stats.mtimeNs,
        stats.ctimeNs,
        stats.birthtimeNs,
    ].join(':');
}
/**
 * Cache of validated skill records keyed by document path and file identity.
 * Invalid, missing, and unreadable files are never stored. A metadata-only
 * refresh of an unchanged file keeps the cached body for later `get()` calls.
 */
export class SkillCache {
    entries = new Map();
    get(path, identity) {
        const entry = this.entries.get(path);
        return entry?.identity === identity ? entry : undefined;
    }
    set(metadata, identity, content) {
        const previous = this.entries.get(metadata.path);
        const keptContent = content ?? (previous?.identity === identity ? previous.content : undefined);
        this.entries.set(metadata.path, {
            identity,
            metadata,
            ...(keptContent === undefined ? {} : { content: keptContent }),
        });
    }
    clear() {
        this.entries.clear();
    }
}
/**
 * Suppress repeating diagnostics for the same path and reason, then allow the
 * message again after the cooldown. Distinct failures keep separate keys, and
 * the retained key count is capped so long-running providers stay bounded.
 */
export class WarningLimiter {
    cooldownMs;
    now;
    lastWarned = new Map();
    constructor(cooldownMs = WARNING_COOLDOWN_MS, now = Date.now) {
        this.cooldownMs = cooldownMs;
        this.now = now;
    }
    /** Number of diagnostic keys currently tracked. */
    get size() {
        return this.lastWarned.size;
    }
    prune(current) {
        for (const [entryKey, warnedAt] of this.lastWarned) {
            if (current - warnedAt >= this.cooldownMs)
                this.lastWarned.delete(entryKey);
        }
    }
    warn(logger, key, message) {
        if (logger === undefined)
            return;
        const current = this.now();
        const previous = this.lastWarned.get(key);
        if (previous !== undefined && current - previous < this.cooldownMs)
            return;
        if (this.lastWarned.size >= WARNING_ENTRY_LIMIT) {
            this.prune(current);
            if (!this.lastWarned.has(key) && this.lastWarned.size >= WARNING_ENTRY_LIMIT) {
                const oldest = this.lastWarned.keys().next().value;
                if (oldest !== undefined)
                    this.lastWarned.delete(oldest);
            }
        }
        this.lastWarned.delete(key);
        this.lastWarned.set(key, current);
        logger.warn(message);
    }
}
/** Include a filesystem error's code and message in a diagnostic. */
export function describeFsError(error) {
    if (error instanceof Error) {
        const code = error.code;
        return code === undefined ? error.message : `${code}: ${error.message}`;
    }
    return String(error);
}
/** The OS code carried by a filesystem error, when there is one. */
function errorCode(error) {
    if (typeof error !== 'object' || error === null || !('code' in error))
        return undefined;
    const code = error.code;
    return typeof code === 'string' ? code : undefined;
}
function isAbortError(error, signal) {
    if (isSignalAborted(signal))
        return true;
    if (!(error instanceof Error))
        return false;
    return error.name === 'AbortError' || error.code === 'ABORT_ERR';
}
function isSignalAborted(signal) {
    return signal?.aborted === true;
}
function abortReason(signal) {
    const reason = signal.reason;
    if (reason instanceof Error)
        return reason;
    const error = new Error('The operation was aborted');
    error.name = 'AbortError';
    return error;
}
function compareCodePoints(left, right) {
    return left < right ? -1 : left > right ? 1 : 0;
}
function isMarkdownEntry(name) {
    return name.toLowerCase().endsWith('.md');
}
/**
 * Read and validate one skill directory in full.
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
    const observation = await readSkillDocumentObservation({
        path: join(directory, SKILL_FILE_NAME),
        directory,
        layout: 'directory',
        full: true,
        logger,
    });
    return {
        ...(observation.record === undefined ? {} : { record: observation.record }),
        complete: observation.complete,
    };
}
/**
 * Read one skill document, either its frontmatter only or its full body.
 * Exported for the provider's on-demand `get()` path, which validates the
 * locator before reading.
 */
export async function readSkillDocumentObservation(options) {
    const { path, directory, layout, full, logger, signal, cache } = options;
    const warnings = options.warnings ?? new WarningLimiter();
    if (isSignalAborted(signal))
        return { complete: false, aborted: true };
    let stats;
    try {
        stats = await stat(path, { bigint: true });
    }
    catch (error) {
        if (isAbortError(error, signal))
            return { complete: false, aborted: true };
        const code = errorCode(error);
        if (code === 'ENOENT' || code === 'ENOTDIR')
            return { complete: true, aborted: false };
        const detail = describeFsError(error);
        warnings?.warn(logger, `unreadable:${path}:${detail}`, `${LOG_PREFIX} skill file ${path} is unreadable (${detail}); discovery is incomplete`);
        return { complete: false, aborted: false };
    }
    if (isSignalAborted(signal))
        return { complete: false, aborted: true };
    const identity = skillFileIdentity(stats);
    const cached = cache?.get(path, identity);
    if (cached !== undefined) {
        if (!full || cached.content !== undefined) {
            const metadata = cached.metadata;
            return {
                metadata,
                ...(cached.content === undefined
                    ? {}
                    : { record: { ...metadata, content: cached.content } }),
                complete: true,
                aborted: false,
            };
        }
    }
    let metadata;
    let content;
    try {
        if (full) {
            const text = await readFile(path, { encoding: 'utf8', signal });
            const parsed = parseSkillDocument(text);
            if (!parsed.ok)
                return invalidDocument(path, parsed.reason, logger, warnings);
            metadata = {
                frontmatter: parsed.frontmatter,
                directory,
                path,
                layout,
            };
            content = parsed.body;
        }
        else {
            const prefix = await readFrontmatterPrefix(path, signal);
            if ('reason' in prefix)
                return invalidDocument(path, prefix.reason, logger, warnings);
            if (!prefix.hasBody)
                return invalidDocument(path, 'empty skill body', logger, warnings);
            const head = prefix.text.endsWith('\n') ? prefix.text : `${prefix.text}\n`;
            const parsed = parseSkillDocument(`${head}__dsh_frontmatter__\n`);
            if (!parsed.ok)
                return invalidDocument(path, parsed.reason, logger, warnings);
            metadata = {
                frontmatter: parsed.frontmatter,
                directory,
                path,
                layout,
            };
        }
    }
    catch (error) {
        if (isAbortError(error, signal))
            return { complete: false, aborted: true };
        const code = errorCode(error);
        if (code === 'ENOENT' || code === 'ENOTDIR')
            return { complete: true, aborted: false };
        const detail = describeFsError(error);
        warnings?.warn(logger, `unreadable:${path}:${detail}`, `${LOG_PREFIX} skill file ${path} is unreadable (${detail}); discovery is incomplete`);
        return { complete: false, aborted: false };
    }
    if (isSignalAborted(signal))
        return { complete: false, aborted: true };
    // Only cache a snapshot that still matches the file now on disk.
    try {
        const after = skillFileIdentity(await stat(path, { bigint: true }));
        if (after === identity)
            cache?.set(metadata, identity, content);
    }
    catch {
        // A file that changed or disappeared between the read and the stat is not
        // cached; the next lookup reports its actual state.
    }
    return {
        metadata,
        ...(content === undefined ? {} : { record: { ...metadata, content } }),
        complete: true,
        aborted: false,
    };
}
function invalidDocument(path, reason, logger, warnings) {
    warnings?.warn(logger, `invalid:${path}:${reason}`, `${LOG_PREFIX} skill file ${path} ignored: ${reason}`);
    return { complete: true, aborted: false };
}
/**
 * Read only through the closing frontmatter delimiter, then far enough into the
 * body to prove it is not empty. A large body is never loaded for a listing.
 */
async function readFrontmatterPrefix(path, signal) {
    const handle = await open(path, 'r');
    try {
        const chunk = Buffer.alloc(FRONTMATTER_CHUNK_BYTES);
        let buffer = Buffer.alloc(0);
        let bodyStart;
        for (;;) {
            if (signal !== undefined && isSignalAborted(signal))
                throw abortReason(signal);
            const { bytesRead } = await handle.read(chunk, 0, chunk.length, null);
            if (bytesRead > 0)
                buffer = Buffer.concat([buffer, Buffer.from(chunk.subarray(0, bytesRead))]);
            const text = buffer.toString('utf8');
            if (bodyStart === undefined)
                bodyStart = findFrontmatterEnd(text, bytesRead === 0);
            if (bodyStart !== undefined && /\S/.test(text.slice(bodyStart))) {
                return { text: text.slice(0, bodyStart), hasBody: true };
            }
            if (bytesRead === 0) {
                if (bodyStart === undefined)
                    return { reason: 'missing YAML frontmatter' };
                return { text: text.slice(0, bodyStart), hasBody: /\S/.test(text.slice(bodyStart)) };
            }
        }
    }
    finally {
        await handle.close();
    }
}
/**
 * Locate the byte offset just past the closing frontmatter delimiter.
 * @returns the body start offset, or `undefined` when the block is malformed.
 */
function findFrontmatterEnd(text, atEof) {
    const start = text.startsWith('\uFEFF') ? 1 : 0;
    const firstLineEnd = text.indexOf('\n', start);
    if (firstLineEnd < 0)
        return undefined;
    if (text.slice(start, firstLineEnd).replace(/\r$/, '') !== '---')
        return undefined;
    let lineStart = firstLineEnd + 1;
    while (lineStart <= text.length) {
        const nextNewline = text.indexOf('\n', lineStart);
        const lineEnd = nextNewline < 0 ? text.length : nextNewline;
        if ((nextNewline >= 0 || atEof) && text.slice(lineStart, lineEnd).replace(/\r$/, '') === '---') {
            return nextNewline < 0 ? text.length : nextNewline + 1;
        }
        if (nextNewline < 0)
            return undefined;
        lineStart = nextNewline + 1;
    }
    return undefined;
}
function directoryTarget(entryName, directory) {
    return {
        entryName,
        directory,
        path: join(directory, SKILL_FILE_NAME),
        layout: 'directory',
    };
}
function flatTarget(entryName, path) {
    return {
        entryName,
        directory: dirname(path),
        path,
        layout: 'file',
    };
}
async function resolveEntryTarget(root, entry, logger, warnings) {
    const entryPath = join(root, entry.name);
    if (entry.isDirectory())
        return directoryTarget(entry.name, entryPath);
    if (entry.isFile())
        return isMarkdownEntry(entry.name) ? flatTarget(entry.name, entryPath) : undefined;
    if (!entry.isSymbolicLink())
        return undefined;
    let resolved;
    try {
        resolved = await realpath(entryPath);
    }
    catch (error) {
        const detail = describeFsError(error);
        warnings?.warn(logger, `symlink:${entryPath}:${detail}`, `${LOG_PREFIX} skill entry ${entryPath} is an unresolved symlink (${detail}); skipped`);
        return undefined;
    }
    try {
        const target = await stat(resolved);
        if (target.isDirectory())
            return directoryTarget(entry.name, resolved);
        if (target.isFile() && isMarkdownEntry(entry.name))
            return flatTarget(entry.name, resolved);
    }
    catch (error) {
        const detail = describeFsError(error);
        warnings?.warn(logger, `symlink:${entryPath}:${detail}`, `${LOG_PREFIX} skill entry ${entryPath} is an unresolved symlink (${detail}); skipped`);
    }
    return undefined;
}
/**
 * Discover every skill entry under `root`.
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
    const cache = options.cache;
    const warnings = options.warnings ?? new WarningLimiter();
    if (isSignalAborted(signal))
        return { candidates: [], complete: false };
    let entries;
    try {
        entries = await readdir(root, { withFileTypes: true });
    }
    catch (error) {
        if (isAbortError(error, signal))
            return { candidates: [], complete: false };
        const detail = describeFsError(error);
        const missing = errorCode(error) === 'ENOENT';
        warnings?.warn(logger, `root:${missing ? 'missing' : 'unreadable'}:${root}:${detail}`, `${LOG_PREFIX} skill root ${root} is ${missing ? 'missing' : 'unreadable'} (${detail}); no skills discovered`);
        return { candidates: [], complete: false };
    }
    entries.sort((left, right) => compareCodePoints(left.name, right.name));
    const targets = [];
    for (const entry of entries) {
        if (isSignalAborted(signal))
            return { candidates: [], complete: false };
        const target = await resolveEntryTarget(root, entry, logger, warnings);
        if (target !== undefined)
            targets.push(target);
    }
    const results = new Array(targets.length);
    let next = 0;
    const requestedConcurrency = options.concurrency ?? DISCOVERY_CONCURRENCY;
    const concurrency = Number.isFinite(requestedConcurrency)
        ? Math.max(1, Math.min(64, Math.floor(requestedConcurrency)))
        : DISCOVERY_CONCURRENCY;
    const worker = async () => {
        for (;;) {
            if (isSignalAborted(signal))
                return;
            const index = next;
            next += 1;
            if (index >= targets.length)
                return;
            const target = targets[index];
            results[index] = await readSkillDocumentObservation({
                path: target.path,
                directory: target.directory,
                layout: target.layout,
                full: false,
                logger,
                signal,
                cache,
                warnings,
            });
            if (results[index]?.aborted === true)
                return;
        }
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, Math.max(1, targets.length)) }, () => worker()));
    // Frontmatter `name` is authoritative, so a folder name does not need to
    // match it. When two entries claim one name, the first entry in sorted
    // directory-name order wins, independent of read completion order.
    const winners = new Map();
    let complete = !isSignalAborted(signal);
    for (let index = 0; index < targets.length; index += 1) {
        const observation = results[index];
        if (observation === undefined) {
            complete = false;
            continue;
        }
        if (!observation.complete || observation.aborted)
            complete = false;
        const metadata = observation.metadata;
        if (metadata === undefined)
            continue;
        const name = metadata.frontmatter.name;
        const existing = winners.get(name);
        if (existing !== undefined) {
            warnings?.warn(logger, `duplicate:${name}`, `${LOG_PREFIX} duplicate skill name "${name}" from ${metadata.path} ignored; using ${existing.path}`);
            continue;
        }
        winners.set(name, metadata);
    }
    return {
        candidates: [...winners.values()]
            .sort((left, right) => compareCodePoints(left.frontmatter.name, right.frontmatter.name))
            .map(record => toCandidate(record, provider, rank)),
        complete,
    };
}
/** Build the catalog entry for one record. */
function toCandidate(record, provider, rank) {
    return {
        ...toSummary(record, provider),
        rank,
        locator: {
            directory: record.directory,
            path: record.path,
            layout: record.layout,
        },
    };
}
/**
 * Build the catalog fields a candidate and a loaded definition share, so both
 * paths describe the same skill identically.
 * @param record - the validated skill entry.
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
    const { directory, path, layout } = locator;
    if (typeof directory !== 'string' || directory.length === 0)
        return undefined;
    if (typeof path !== 'string' || path.length === 0 || !isAbsolute(path))
        return undefined;
    if (layout !== undefined && layout !== 'directory' && layout !== 'file')
        return undefined;
    return { directory, path, ...(layout === undefined ? {} : { layout }) };
}
