/**
 * The skill provider registered on `ctx.skills`.
 *
 * @module dsh-superpowers/provider
 */
import { watch } from 'node:fs';
import { basename, dirname } from 'node:path';
import { LOG_PREFIX, PLUGIN_NAME, SKILL_FILE_NAME } from "./constants.js";
import { describeFsError, discoverSkillsObservation, locatorOf, readSkillDocumentObservation, SkillCache, toSummary, WarningLimiter, } from "./discovery.js";
/** How long a burst of filesystem events waits before one invalidation. */
export const WATCH_DEBOUNCE_MS = 100;
/**
 * Whether a discovered skill passes the configured name filters.
 * @param name - the frontmatter skill name.
 * @param filter - allowlist and denylist from the row config.
 * @returns true when the skill may be registered.
 */
export function isSkillEnabled(name, filter) {
    if (filter.enabledSkills !== undefined && !filter.enabledSkills.includes(name))
        return false;
    if (filter.disabledSkills !== undefined && filter.disabledSkills.includes(name))
        return false;
    return true;
}
/**
 * Create the packaged-skill provider.
 * @param options - root directory, provider name, rank, filters, and logger.
 * @returns a provider that lists the tree and loads bodies on demand.
 */
export function createSkillProvider(options) {
    const providerName = options.name ?? PLUGIN_NAME;
    const cache = new SkillCache();
    const warnings = new WarningLimiter(options.warningCooldownMs);
    const filter = {
        ...(options.enabledSkills === undefined ? {} : { enabledSkills: options.enabledSkills }),
        ...(options.disabledSkills === undefined ? {} : { disabledSkills: options.disabledSkills }),
    };
    const discoverOptions = {
        root: options.root,
        provider: providerName,
        rank: options.rank,
        logger: options.logger,
        cache,
        warnings,
    };
    if (options.watch === true && options.control !== undefined) {
        const requestedDebounce = options.watchDebounceMs ?? WATCH_DEBOUNCE_MS;
        const debounceMs = Number.isFinite(requestedDebounce)
            ? Math.max(0, requestedDebounce)
            : WATCH_DEBOUNCE_MS;
        startSkillWatcher({
            root: options.root,
            logger: options.logger,
            warnings,
            control: options.control,
            debounceMs,
            onInvalidate: () => {
                cache.clear();
                options.onInvalidate?.();
            },
        });
    }
    return {
        name: providerName,
        async list(lookup) {
            const observation = await discoverSkillsObservation({ ...discoverOptions, signal: lookup.signal });
            const candidates = observation.candidates.filter(candidate => isSkillEnabled(candidate.name, filter));
            if (observation.complete && lookup.signal?.aborted !== true) {
                reportUnknownFilterNames(observation.candidates, filter, options.logger, warnings);
            }
            return { candidates, complete: observation.complete };
        },
        async get(candidate, lookup) {
            if (!isSkillEnabled(candidate.name, filter))
                return undefined;
            if (candidate.provider !== providerName)
                return undefined;
            const locator = locatorOf(candidate);
            if (locator === undefined)
                return undefined;
            if (candidate.path !== locator.path)
                return undefined;
            if (locator.directory !== dirname(locator.path))
                return undefined;
            if (lookup.signal?.aborted === true)
                return undefined;
            const layout = locator.layout ?? (basename(locator.path) === SKILL_FILE_NAME ? 'directory' : 'file');
            const observation = await readSkillDocumentObservation({
                path: locator.path,
                directory: locator.directory,
                layout,
                full: true,
                ...(options.logger === undefined ? {} : { logger: options.logger }),
                ...(lookup.signal === undefined ? {} : { signal: lookup.signal }),
                cache,
                warnings,
            });
            if (observation.aborted || observation.record === undefined)
                return undefined;
            return { ...toSummary(observation.record, providerName), content: observation.record.content };
        },
    };
}
/** Warn once per configured name that discovery did not recognize. */
function reportUnknownFilterNames(candidates, filter, logger, warnings) {
    const known = new Set(candidates.map(candidate => candidate.name));
    for (const [key, names] of [
        ['enabledSkills', filter.enabledSkills],
        ['disabledSkills', filter.disabledSkills],
    ]) {
        for (const name of names ?? []) {
            if (known.has(name))
                continue;
            warnings.warn(logger, `filter:${key}:${name}`, `${LOG_PREFIX} ${key} names unknown skill "${name}"`);
        }
    }
}
/**
 * Watch a mutable skill root recursively, coalesce a burst of events into one
 * invalidation, and close both the watcher and its pending timer when the
 * provider registration is aborted.
 */
function startSkillWatcher(options) {
    const { root, logger, warnings, control, debounceMs, onInvalidate } = options;
    if (control.signal.aborted)
        return;
    let watcher;
    try {
        watcher = watch(root, { recursive: true, persistent: false }, () => {
            schedule();
        });
    }
    catch (error) {
        const detail = describeFsError(error);
        warnings.warn(logger, `watch:${root}:${detail}`, `${LOG_PREFIX} cannot watch skill root ${root} (${detail}); changes will not be picked up automatically`);
        return;
    }
    let timer;
    let closed = false;
    const close = () => {
        if (closed)
            return;
        closed = true;
        if (timer !== undefined) {
            clearTimeout(timer);
            timer = undefined;
        }
        control.signal.removeEventListener('abort', close);
        try {
            watcher.close();
        }
        catch {
            // The watcher already stopped; there is nothing left to close.
        }
    };
    const schedule = () => {
        if (closed || control.signal.aborted)
            return;
        if (timer !== undefined)
            clearTimeout(timer);
        timer = setTimeout(() => {
            timer = undefined;
            if (closed || control.signal.aborted)
                return;
            cacheOrReport(onInvalidate, logger, warnings, root);
            try {
                control.invalidate();
            }
            catch (error) {
                const detail = describeFsError(error);
                warnings.warn(logger, `watch-invalidate:${root}:${detail}`, `${LOG_PREFIX} skill root watcher could not invalidate the catalog (${detail})`);
            }
        }, debounceMs);
        timer.unref?.();
    };
    watcher.on('error', error => {
        const detail = describeFsError(error);
        warnings.warn(logger, `watch:${root}:${detail}`, `${LOG_PREFIX} skill root watcher for ${root} failed (${detail}); changes will not be picked up automatically`);
        close();
    });
    control.signal.addEventListener('abort', close, { once: true });
}
function cacheOrReport(onInvalidate, logger, warnings, root) {
    try {
        onInvalidate();
    }
    catch (error) {
        const detail = describeFsError(error);
        warnings.warn(logger, `watch-cache:${root}:${detail}`, `${LOG_PREFIX} skill root watcher could not clear the bootstrap cache (${detail})`);
    }
}
