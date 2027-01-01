/**
 * Which files `dna start` reads as a source — its own enumeration, in one place.
 *
 * `dna start` reads the files in scope and the token sources. The walk and the file-type
 * tests of its scans live here, so that the scans (core/start.mjs) and anything that must
 * say whether start reads a file (`startSourceFiles`, used by core/unscanned.mjs) cannot
 * disagree. WHICH files are in scope is not decided here (#299): the walk is `scanFiles`
 * (core/scope.mjs), the one `dna check` lints from — so a file under `excludePaths` or
 * inside `node_modules` contributes nothing to the identity, and a file two entries reach
 * is read once. The token sources are read wherever they sit.
 */
import path from 'node:path'
import { expandGlobs } from './model.mjs'
import { resolverFor, lintsAsStylesheet } from './resolvers.mjs'
import { scanFiles } from './scope.mjs'

// The file types the `hsl(var(--x))` composition scan reads, in the include walk and among
// the token sources (#234: + `.pcss`, which `dna check` lints).
export const SOURCE_RE = /\.(?:css|scss|less|pcss|[cm]?[jt]sx?)$/
// ...and the theme config, read there whatever its extension test says.
export const THEME_CONFIG_FILE_RE = /tailwind\.config\.[cm]?[jt]s$/
// The JS/TS usage scan (colours, spacing, type, radius) reads these, through their resolver.
export const JSTS_USAGE_RE = /\.[cm]?[jt]sx?$/
// The `var()` consumption scan reads these as text.
export const VAR_REF_JS_RE = /\.[jt]sx?$/

/** Every file in scope (`scanFiles`, core/scope.mjs), absolute, in the order start's scans
 *  read them: entry by entry, each directory's listing in turn, a subdirectory entered
 *  where it is met, each file once. `skipToolDirs` also leaves out dot-directories, `dist`
 *  and `build`, as the composition scan does; the other scans enter those. */
export function* includeWalk(ROOT, cfg, skipToolDirs = false) {
  for (const f of scanFiles(ROOT, cfg, { skipToolDirs })) yield path.resolve(ROOT, f)
}

/** The files one of start's scans reads, root-relative with forward slashes: a token
 *  source of a type the composition scan reads, and a file in scope that the
 *  composition scan, a stylesheet scan or the JS/TS usage scan takes. A JS/TS file in scope
 *  counts only while a resolver for it is available (#397): the composition and `var()`
 *  consumption scans also read its text without one, but they read no style values, so it
 *  is not "read" for `unscannedStyles` (core/unscanned.mjs words that where it lists it).
 *  The tests are the ones those scans apply (core/start.mjs), on the walk they share. */
export function startSourceFiles(ROOT, cfg) {
  const out = new Set()
  const add = (fp) => out.add(path.relative(ROOT, fp).split(path.sep).join('/'))
  for (const f of expandGlobs(cfg.tokenSources || [], ROOT)) if (SOURCE_RE.test(f) || THEME_CONFIG_FILE_RE.test(f)) add(f)
  // #397 — a JS/TS file in scope counts only while a resolver for it is available: with
  // typescript absent the usage scan cannot read its styles (it records the file as
  // `resolver-unavailable`), so `unscannedStyles` must not take it for read. The
  // composition and `var()` consumption scans still read its text (no style values); the
  // token sources above keep their reading.
  for (const fp of includeWalk(ROOT, cfg, true)) if (SOURCE_RE.test(fp) && (!JSTS_USAGE_RE.test(fp) || resolverFor(path.relative(ROOT, fp), cfg))) add(fp)
  for (const fp of includeWalk(ROOT, cfg)) {
    const rel = path.relative(ROOT, fp)
    if (lintsAsStylesheet(rel, cfg) || (JSTS_USAGE_RE.test(fp) && resolverFor(rel, cfg))) add(fp)
  }
  return out
}

/** #425 — the in-scope JS/TS files whose TEXT `dna start` reads for `var()` references, root-relative
 *  with forward slashes, whatever a resolver can do with their style values: the composition scan
 *  (`hsl(var(--x))`) takes a `SOURCE_RE` file outside the dot, `dist` and `build` directories, and the
 *  `var()` consumption scan takes a `.[jt]sx?` file anywhere in scope. A `.mjs`/`.cjs`/`.mts`/`.cts`
 *  file under a `dist`, `build` or dot directory is read by neither. */
export function startVarTextFiles(ROOT, cfg) {
  const out = new Set()
  const add = (fp) => out.add(path.relative(ROOT, fp).split(path.sep).join('/'))
  for (const fp of includeWalk(ROOT, cfg, true)) if (JSTS_USAGE_RE.test(fp)) add(fp)
  for (const fp of includeWalk(ROOT, cfg)) if (VAR_REF_JS_RE.test(fp)) add(fp)
  return out
}
