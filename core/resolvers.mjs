/**
 * Resolvers: the file readers (core/readers.mjs), auto-detected by extension, and where a reader
 * and bind meet. Issue #519 (M2-2, ADR-0006 §1/§3) — the readers and their style dialects
 * (core/dialects.mjs, #586) never see the identity, the token model, bind or judge; bind lives in
 * core/bind.mjs and never sees a reader. This module puts the two together for the callers that
 * read bound facts:
 *   - each registry entry is a file reader (`id`, `test`, `read`) plus `resolve(file, src, model)`:
 *     `read` with the reader settings of `model` only (`readerOpts`), then `bindRead`;
 *   - `classifyClass(cls, model, ctx)`: one class, read (`readClass`) and bound (`bindFact`);
 *   - `classifyCssDecl(prop, value, model, ctx)`: one CSS declaration as the stylesheet reader
 *     reads it (it needs no binding: the model is not read; judge binds it).
 * The rest is re-exported from the modules that hold it, as it was before the split.
 */
import { fileReaders, fileReadersVersion, JSTS_READER, JSTS_TEST } from './readers.mjs'
import { readClass } from './dialect-tailwind.mjs'
import { readCssDecl } from './dialect-css.mjs'
import { bindFact, bindRead } from './bind.mjs'
import { cachedRead } from './parse-cache.mjs'
export { THEME_STEM } from './fact.mjs'
export { COLOR_FAMILY_NAMES, TAILWIND_COLOUR_KEYWORDS, sizeLikeStem, builtinColourFamily } from './dialect-tailwind.mjs'
export { isSpacingProp, spacingLengths, radiusValues } from './css-values.mjs'
export { JsTsParseError, fileClassStrings } from './readers.mjs'
export { parseStylesheet, walkStyleDecls, hasInterpolation } from './style-syntax.mjs'

/** The reader settings taken from a token model: what to read, never what the system holds. */
export function readerOpts(model) {
  // #570 — `themes`: mark a TS/JS theme object's definitions (core/ts-theme.mjs), on the learned
  // engine's model only (`tsThemes`, core/model.mjs); the old engine's settings are what they were
  return { classHelpers: model?.classHelpers, variantModules: model?.variantModules, fonts: !!model?.readFonts, ...(model?.classPrefix ? { classPrefix: model.classPrefix } : {}), ...(model?.classAttributes?.length ? { classAttributes: model.classAttributes } : {}), ...(model?.tsThemes ? { themes: true } : {}) }
}

/** One class token → its bound fact (or null if not design-relevant, or a class the system gives
 *  no meaning), for the callers that judge one class at a time (`dna start`, `--fix`). */
export function classifyClass(cls, model, ctx) {
  const f = readClass(cls, ctx, readerOpts(model))
  return f ? bindFact(f, model) : null
}

/** One CSS declaration (`prop` as written, kebab-case) → its items, always an array.
 *  Exported (issue #230) so `dna start`'s observed-colour scan classifies a declaration
 *  with exactly the code `dna check` runs on it — whole value, `border` shorthand, every
 *  `box-shadow` layer, every gradient stop — instead of a second, hex-only matcher that
 *  disagreed with the checker about what a colour literal is (design-law test 4). */
export function classifyCssDecl(prop, value, _model, ctx) {
  return readCssDecl(prop, value, ctx)
}

// ── registry + auto-detect ───────────────────────────────────────────────────
// Issue #518 — each entry is a reader (`id`, `test`, `read`), plus `resolve(file, src, model)`:
// #519 — the reader's facts, bound (core/bind.mjs), the items every caller read before.
// `resolve` is the only part that receives a model, and it hands the reader only
// `readerOpts(model)`.
// #521 — through the run's parse cache (core/parse-cache.mjs), so a file read twice in a run is parsed once
const boundResolve = (reader) => (file, src, model) => bindRead(cachedRead(reader, file, src, readerOpts(model)), model)
// #586 — one entry per file reader (core/readers.mjs), the same object whichever readers are
// available; rebuilt only when a reader is registered or removed
let built = { version: -1, entries: new Map(), byUnavailable: new Map() }
// Issue #330 — the registry of the running command: a reader that is unavailable (`jsts` while its
// typescript, `activeTypescript()`, is not usable) is absent. Same keys, order and objects as before.
function activeResolvers() {
  if (built.version !== fileReadersVersion()) built = { version: fileReadersVersion(), entries: new Map(), byUnavailable: new Map() }
  const readers = fileReaders()
  let key = ''
  for (const r of readers) if (r.unavailable && r.unavailable() != null) key += `${r.id}\0`
  let active = built.byUnavailable.get(key)
  if (!active) {
    active = {}
    for (const r of readers) {
      if (r.unavailable && r.unavailable() != null) continue
      let e = built.entries.get(r)
      if (!e) built.entries.set(r, (e = { ...r, resolve: boundResolve(r) }))
      active[r.id] = e
    }
    built.byUnavailable.set(key, active)
  }
  return active
}
export const RESOLVERS = new Proxy({}, {
  get: (_, k) => activeResolvers()[k],
  has: (_, k) => k in activeResolvers(),
  ownKeys: () => Reflect.ownKeys(activeResolvers()),
  getOwnPropertyDescriptor: (_, k) => Object.getOwnPropertyDescriptor(activeResolvers(), k),
})
export function resolverFor(file, cfg) {
  const registry = activeResolvers()
  if (cfg.resolvers && cfg.resolvers !== 'auto') { const r = registry[cfg.resolvers[file] || cfg.resolvers.default]; if (r) return r }
  return Object.values(registry).find((r) => r.test(file)) || null
}

/** Issue #234 — does `dna check` lint `file` (root-relative, as `resolverFor` takes it)
 *  through the stylesheet resolver above? `dna start`'s usage scans ask this instead of
 *  testing an extension of their own, so they read exactly the files the checker lints
 *  as stylesheets — including under a `resolvers` config override. */
export function lintsAsStylesheet(file, cfg) {
  return resolverFor(file, cfg) === RESOLVERS.postcss
}

/** Non-null only when `typescript` is unusable (absent or incompatible) — the jsts slot
 *  in RESOLVERS above is then entirely absent, so this is the only place a caller can
 *  learn "a resolver exists for this file type, it's just currently unavailable, and
 *  here's why" instead of treating the file as uncovered. `{ test, reason }`. */
export function jstsUnavailable() {
  const reason = JSTS_READER.unavailable()
  return reason != null ? { test: JSTS_TEST, reason } : null
}

/** Returns the same `{ test, reason }` shape as `jstsUnavailable()` when `file` matches
 *  a resolver that exists but is currently unavailable, or null when no such resolver
 *  applies to this file (either it's handled fine, or no resolver — available or not —
 *  covers this file type at all). */
export function unavailableResolverFor(file) {
  for (const r of fileReaders()) {
    if (!r.unavailable) continue
    const reason = r.unavailable()
    if (reason != null && r.test(file)) return { test: r.test, reason }
  }
  return null
}
