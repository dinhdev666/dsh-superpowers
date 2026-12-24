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
export const PACKAGED_SKILL_RANK = 550;
/** Prompt-visible source bucket these skills advertise. */
export const SKILL_SOURCE = 'custom';
