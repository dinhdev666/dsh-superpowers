/**
 * SKILL.md frontmatter parsing and validation.
 *
 * The harness consumes three scalar fields (`name`, `description`,
 * `whenToUse`) plus the two invocation switches. This parser validates that
 * surface and keeps every remaining value as metadata, so richer frontmatter
 * survives. It implements the YAML subset the skill format needs with no
 * dependency: block and flow mappings, block and flow sequences, plain,
 * single-quoted and double-quoted scalars, and literal/folded block scalars.
 *
 * Explicit `metadata` is merged over the unconsumed top-level values, so an
 * explicit key wins a collision while nested metadata keeps its mapping,
 * sequence, string, number, boolean and null types.
 *
 * @module dsh-superpowers/frontmatter
 */
import type { SkillInvocationPolicy } from './types.ts';
/** Validated frontmatter of one skill document. */
export interface SkillFrontmatter {
    readonly name: string;
    readonly description: string;
    readonly whenToUse?: string;
    readonly invocation: SkillInvocationPolicy;
    readonly metadata?: Readonly<Record<string, unknown>>;
}
/** A parsed document, or the reason it was rejected. */
export type SkillDocument = {
    readonly ok: true;
    readonly frontmatter: SkillFrontmatter;
    readonly body: string;
} | {
    readonly ok: false;
    readonly reason: string;
};
/** Whether a name is a valid harness skill name. */
export declare function isSkillName(value: string): boolean;
/**
 * Split a raw SKILL.md into validated frontmatter and its body.
 * @param text - the file's contents.
 * @returns the parsed document, or the reason it cannot be loaded.
 */
export declare function parseSkillDocument(text: string): SkillDocument;
