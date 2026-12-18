/**
 * SKILL.md frontmatter parsing and validation.
 *
 * The harness consumes three scalar fields (`name`, `description`,
 * `whenToUse`) plus the two invocation switches, and it ignores unknown keys
 * apart from a `metadata` object. This parser validates that surface and keeps
 * every remaining scalar verbatim as metadata, so richer frontmatter survives;
 * a full YAML engine would add a dependency for data the skill format does not
 * use.
 *
 * @module dsh-superpowers/frontmatter
 */
/** The name grammar `@deepseek-ai/dsh-skill` enforces for every skill. */
const SKILL_NAME_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
/** Frontmatter keys this parser consumes itself; every other key survives. */
const CONSUMED_FIELDS = new Set([
    'name',
    'description',
    'whenToUse',
    'disable-model-invocation',
    'user-invocable',
    'metadata',
]);
/** Whether a name is a valid harness skill name. */
export function isSkillName(value) {
    return SKILL_NAME_PATTERN.test(value);
}
/**
 * Split a raw SKILL.md into validated frontmatter and its body.
 * @param text - the file's contents.
 * @returns the parsed document, or the reason it cannot be loaded.
 */
export function parseSkillDocument(text) {
    const normalized = text.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
    const split = splitFrontmatter(normalized);
    if (split === undefined)
        return { ok: false, reason: 'missing YAML frontmatter' };
    const fields = parseFields(split.block);
    const name = field(fields, 'name');
    const description = field(fields, 'description');
    if (name === undefined)
        return { ok: false, reason: 'frontmatter requires a name' };
    if (description === undefined) {
        return { ok: false, reason: 'frontmatter requires a description' };
    }
    if (!isSkillName(name))
        return { ok: false, reason: `invalid skill name "${name}"` };
    const invocation = parseInvocation(fields);
    if (typeof invocation === 'string')
        return { ok: false, reason: invocation };
    const body = normalized.slice(split.bodyStart).trim();
    if (body.length === 0)
        return { ok: false, reason: 'empty skill body' };
    const whenToUse = field(fields, 'whenToUse');
    const metadata = collectMetadata(fields);
    return {
        ok: true,
        frontmatter: {
            name,
            description,
            ...(whenToUse === undefined ? {} : { whenToUse }),
            invocation,
            ...(metadata === undefined ? {} : { metadata }),
        },
        body,
    };
}
/** Locate the `---` fenced block in normalized LF text. */
function splitFrontmatter(text) {
    const firstLineEnd = text.indexOf('\n');
    if (firstLineEnd < 0)
        return undefined;
    if (text.slice(0, firstLineEnd).replace(/\r$/, '') !== '---')
        return undefined;
    let lineStart = firstLineEnd + 1;
    while (lineStart <= text.length) {
        const nextNewline = text.indexOf('\n', lineStart);
        const lineEnd = nextNewline < 0 ? text.length : nextNewline;
        if (text.slice(lineStart, lineEnd).replace(/\r$/, '') === '---') {
            return {
                block: text.slice(firstLineEnd + 1, lineStart),
                bodyStart: nextNewline < 0 ? text.length : nextNewline + 1,
            };
        }
        if (nextNewline < 0)
            return undefined;
        lineStart = nextNewline + 1;
    }
    return undefined;
}
/**
 * Parse the YAML subset skill frontmatter uses with no runtime dependency:
 * top-level scalars, quoted multiline scalars, folded/literal block scalars,
 * and the one-level mappings DSH accepts as `metadata` or carries in richer
 * frontmatter. Nested keys never leak into the top-level map.
 */
function parseFields(block) {
    const lines = block.split('\n');
    const fields = new Map();
    let index = 0;
    while (index < lines.length) {
        const line = lines[index] ?? '';
        if (line.trim().length === 0 || line.trimStart().startsWith('#') || /^[ \t]/.test(line)) {
            index += 1;
            continue;
        }
        const match = /^([A-Za-z][\w-]*):[ \t]*(.*)$/.exec(line);
        if (match === null) {
            index += 1;
            continue;
        }
        const key = match[1];
        const raw = (match[2] ?? '').trim();
        index += 1;
        if (raw.length === 0) {
            const nested = {};
            while (index < lines.length) {
                const child = lines[index] ?? '';
                if (child.trim().length === 0) {
                    index += 1;
                    continue;
                }
                if (!/^[ \t]+/.test(child))
                    break;
                const entry = /^[ \t]+([A-Za-z][\w-]*):[ \t]*(.*)$/.exec(child);
                if (entry !== null) {
                    nested[entry[1]] = decodeQuoted(stripPlainComment((entry[2] ?? '').trim()));
                }
                index += 1;
            }
            if (Object.keys(nested).length > 0)
                fields.set(key, nested);
            continue;
        }
        if (/^[|>][+-]?$/.test(raw)) {
            const folded = raw.startsWith('>');
            const chomp = raw.length === 2 ? (raw[1] ?? '') : '';
            const collected = [];
            while (index < lines.length) {
                const child = lines[index] ?? '';
                if (child.trim().length === 0) {
                    collected.push('');
                    index += 1;
                    continue;
                }
                if (!/^[ \t]/.test(child))
                    break;
                collected.push(child);
                index += 1;
            }
            fields.set(key, decodeBlockScalar(collected, folded, chomp));
            continue;
        }
        if (raw.startsWith('"') || raw.startsWith("'")) {
            const quote = raw[0];
            let combined = raw;
            while (!hasClosingQuote(combined, quote) && index < lines.length) {
                combined += ` ${(lines[index] ?? '').trim()}`;
                index += 1;
            }
            fields.set(key, decodeQuoted(combined));
            continue;
        }
        const parts = [stripPlainComment(raw)];
        while (index < lines.length) {
            const child = lines[index] ?? '';
            if (child.trim().length === 0 || !/^[ \t]/.test(child))
                break;
            parts.push(stripPlainComment(child.trim()));
            index += 1;
        }
        const value = parts.filter(part => part.length > 0).join(' ').trim();
        if (value.length > 0)
            fields.set(key, value);
    }
    return fields;
}
function stripPlainComment(value) {
    return value.replace(/[ \t]+#.*$/, '').trim();
}
/** Whether a quoted scalar has its closing quote, respecting YAML escapes. */
function hasClosingQuote(value, quote) {
    return closingQuoteIndex(value, quote) >= 0;
}
/** Index of the closing quote, or -1 when the scalar continues on a later line. */
function closingQuoteIndex(value, quote) {
    for (let index = 1; index < value.length; index += 1) {
        const char = value[index];
        if (quote === '"' && char === '\\') {
            index += 1;
            continue;
        }
        if (char !== quote)
            continue;
        if (quote === "'" && value[index + 1] === "'") {
            index += 1;
            continue;
        }
        return index;
    }
    return -1;
}
/** Strip one matching quote pair and decode the escapes used by YAML scalars. */
function decodeQuoted(value) {
    const first = value[0];
    if (first !== '"' && first !== "'")
        return value;
    const close = closingQuoteIndex(value, first);
    if (close < 0)
        return value;
    const inner = value.slice(1, close);
    if (first === "'")
        return inner.replaceAll("''", "'");
    let out = '';
    for (let index = 0; index < inner.length; index += 1) {
        const char = inner[index];
        if (char !== '\\') {
            out += char;
            continue;
        }
        const next = inner[index + 1];
        index += 1;
        switch (next) {
            case 'n':
                out += '\n';
                break;
            case 'r':
                out += '\r';
                break;
            case 't':
                out += '\t';
                break;
            case '"':
            case '\\':
                out += next;
                break;
            default:
                if (next !== undefined)
                    out += next;
                break;
        }
    }
    return out;
}
/** Decode a `|` literal or `>` folded block scalar with YAML chomping. */
function decodeBlockScalar(lines, folded, chomp) {
    const nonEmpty = lines.filter(line => line.trim().length > 0);
    const indent = nonEmpty.reduce((least, line) => Math.min(least, /^[ \t]*/.exec(line)?.[0].length ?? 0), Number.POSITIVE_INFINITY);
    const content = lines.map(line => line.trim().length === 0 ? '' : line.slice(Number.isFinite(indent) ? indent : 0));
    let out = '';
    for (const line of content) {
        if (line.length === 0) {
            out += '\n';
            continue;
        }
        if (folded) {
            if (out.length > 0 && !out.endsWith('\n'))
                out += ' ';
            out += line;
        }
        else {
            if (out.length > 0 && !out.endsWith('\n'))
                out += '\n';
            out += line;
        }
    }
    out = out.replace(/\n+$/, '');
    if (chomp === '-')
        return out;
    if (chomp === '+')
        return `${out}\n`;
    return out.length === 0 ? '' : `${out}\n`;
}
function field(fields, key) {
    const value = fields.get(key);
    return typeof value !== 'string' || value.length === 0 ? undefined : value;
}
/**
 * Read the invocation switches.
 * @returns the policy, or an error message naming the offending field.
 */
function parseInvocation(fields) {
    for (const [legacy, canonical] of [
        ['disableModelInvocation', 'disable-model-invocation'],
        ['modelInvocable', 'disable-model-invocation'],
        ['userInvocable', 'user-invocable'],
    ]) {
        if (fields.has(legacy)) {
            return `frontmatter field "${legacy}" is unsupported; use "${canonical}"`;
        }
    }
    const disableModel = booleanField(fields, 'disable-model-invocation');
    if (typeof disableModel === 'string')
        return disableModel;
    const userInvocable = booleanField(fields, 'user-invocable');
    if (typeof userInvocable === 'string')
        return userInvocable;
    return {
        modelInvocable: disableModel !== true,
        userInvocable: userInvocable !== false,
    };
}
function booleanField(fields, key) {
    const raw = field(fields, key);
    if (raw === undefined)
        return undefined;
    switch (raw.toLowerCase()) {
        case 'true':
        case 'yes':
        case 'on':
        case '1':
            return true;
        case 'false':
        case 'no':
        case 'off':
        case '0':
            return false;
        default:
            return `frontmatter field "${key}" must be a boolean`;
    }
}
/** Every scalar not consumed by this parser, so richer metadata survives. */
function collectMetadata(fields) {
    const nested = fields.get('metadata');
    if (typeof nested === 'object')
        return { ...nested };
    const metadata = {};
    for (const [key, value] of fields) {
        if (CONSUMED_FIELDS.has(key))
            continue;
        if (typeof value !== 'string')
            continue;
        metadata[key] = value;
    }
    return Object.keys(metadata).length === 0 ? undefined : metadata;
}
