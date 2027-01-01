/**
 * Issue #520 (M2-3, ADR-0006 §1) — the SYSTEM SOURCES: every place dna gets the values a
 * project DECLARES, behind one interface, in one registry. A new framework or token format is a
 * new source here, not a change to the core.
 *
 *   A system source is `{ id, detect(root, opts), load(root, opts) → { declared[], modes[],
 *   notes[], outcome } }` (`load` may return a promise):
 *     - `detect` says, without reading anything, whether the source has something to read
 *       among the token sources given (`opts`, below). `loadSystemSources` loads only a source
 *       that detects; one that does not has the result `null`;
 *     - `declared`: the values the source declares, each with where it is declared;
 *     - `modes`: what the source says about themes or modes (the dark-mode variant, token
 *       files that are two modes of one set). Read, never acted on here: dark-mode detection
 *       is unchanged (ADR-0006 §5 is M5);
 *     - `notes`: everything the source did not read or record, each with a reason — a file it
 *       could not read, a config that did not load, a token it could not place. Nothing a
 *       source sees is dropped without one (packages/dna/CLAUDE.md);
 *     - `outcome`: the source's own record, which `buildModel` (core/model.mjs) still keeps on
 *       the model as before (`tokenConfig`, `dtcg`, …): M2 is a pure refactor, so every output
 *       stays byte-identical.
 *   `opts` is `{ cfg, files, configs, loaded, defaults? }` (`defaults`, #537: the learned engine's
 *   model also asks for the framework defaults a source declares): the config, the token-source files (absolute,
 *   `expandTokenSources(…).files`, core/model.mjs), the theme configs among them (`.configs`,
 *   first the one to run) and the results loaded so far, by id (a source may build on an
 *   earlier one: `@theme` reads the CSS source's definitions).
 *
 * The registry, in its fixed order: CSS custom properties, the Tailwind config, Tailwind 4
 * `@theme`, DTCG, and (#570, the learned engine's model only: it detects with `opts.defaults`) a
 * TS/JS theme object, read statically (core/source-ts-theme.mjs), and (#599, the learned engine's
 * model only, likewise) the SCSS `$variables` and Less `@variables` of the project's stylesheets
 * (core/source-style-vars.mjs). `buildModel` loads it, so `dna start` and `dna check` (and every command that
 * builds a model) read declared values through it. Tailwind's default theme is not a source of
 * its own: the two Tailwind sources declare it (#537), for the learned engine's model only
 * (`opts.defaults`), each such entry with a `source` (`tailwind-default`) that `buildModel` reads
 * into `declaredValues` and nowhere else.
 *
 * The execution boundary is the Tailwind source's: only it reaches the code that runs a
 * project's config (core/source-tailwind-config.mjs → core/theme-isolate.mjs,
 * core/theme-config-process.mjs), behind the #502 gate and its disclosure line
 * (core/exec-config.mjs). test/system-sources.test.mjs holds the contract and that boundary.
 */
import { CSS_CUSTOM_PROPERTIES } from './source-css-props.mjs'
import { TAILWIND_CONFIG } from './source-tailwind-config.mjs'
import { TAILWIND_THEME } from './source-tailwind-theme.mjs'
import { DTCG } from './source-dtcg.mjs'
import { TS_THEME } from './source-ts-theme.mjs'
import { STYLE_VARIABLES } from './source-style-vars.mjs'
import { preloadedSource } from './source-read.mjs'

// Built on first use: the sources' modules and core/model.mjs import each other through
// core/dtcg.mjs, and whichever of them is imported first must not find the list unbuilt.
let registry = null
/** The system sources, in their fixed order. */
export function systemSources() {
  return (registry ??= Object.freeze([CSS_CUSTOM_PROPERTIES, TAILWIND_CONFIG, TAILWIND_THEME, DTCG, TS_THEME, STYLE_VARIABLES]))
}

/** The source with this id (it must exist). */
export function systemSource(id) {
  const s = systemSources().find((x) => x.id === id)
  if (!s) throw new Error(`no system source "${id}"`)
  return s
}

/** Load every source, in the registry's order, each that detects with `opts` plus the results
 *  so far (`loaded`). `onLoaded(id, result)` runs after each, before the next starts (`buildModel`
 *  reports a stylesheet it could not read there, before the theme config runs, as it always
 *  did). → Map id → result, or null for a source that did not detect. */
export async function loadSystemSources(root, opts = {}, { onLoaded } = {}) {
  const loaded = new Map()
  for (const s of systemSources()) {
    const o = { ...opts, loaded }
    // #618 — a result given in advance (the base model of a change: the Tailwind config is never run again)
    const given = preloadedSource(s.id)
    const result = given !== undefined ? given : s.detect(root, o) ? await s.load(root, o) : null
    loaded.set(s.id, result)
    onLoaded?.(s.id, result)
  }
  return loaded
}
