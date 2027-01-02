/**
 * Issue #586 — the FILE READERS: how dna finds raw style material in a file type, behind one
 * interface, in one registry. A file reader knows a file type's syntax and nothing of any
 * styling system; the style dialects (core/dialects.mjs) turn what it finds into facts. A new
 * file type (Vue SFC, Svelte, Astro) is a new file reader here, not an edit of another one.
 * (Issue #518, ADR-0006 §1 — a reader never sees the identity, the token model, bind or judge.)
 *
 *   A file reader is `{ id, test(file), finds[], read(file, src, opts, dialects), unavailable?() }`:
 *     - `test`: whether it reads this file (by its name);
 *     - `finds`: the kinds of material it can hand to dialects (core/dialects.mjs lists them;
 *       the reader's own module header gives the shape of each);
 *     - `read(file, src, opts, dialects)` → `{ facts, unread, classStrings, … }`. It parses
 *       `src`, finds its material and hands each piece to `dialects` (`dialectsFor(id)`:
 *       `dialects.read(kind, material, at, opts, facts)` appends the facts of every dialect that
 *       reads that kind here, and is false when none does). Styling material no dialect reads
 *       goes in `unread` (`dialects.unread(kind, at)`), never dropped in silence. A file
 *       it cannot parse throws (`dna check` names it as a parse error). `opts` holds reader
 *       settings only (`readerOpts`, core/resolvers.mjs: `classHelpers`, `variantModules`,
 *       `fonts`, `themes`, `classPrefix`);
 *         facts         what the dialects made, in source order (the fact: core/dialects.mjs)
 *         unread        `{ file, line, construct, reason, library? }`, to `check --json`'s lint
 *                       `stepResults[].unread`; #587 — the CSS-in-JS styling, read by no dialect yet
 *         classStrings  (optional) `{ line, tokens, merge }` per class string, for
 *                       unknown-utility / contradicting-utilities (#368); also `cssClasses`
 *                       and `unreadClassExpressions` (#473/#481), as the built-in readers give them
 *     - `unavailable()`: null while the reader can run, else why not (the JS/TS reader without a
 *       usable typescript, #330): its files are then named, never read.
 *
 * The registry, in its fixed order: JS/TS (core/reader-jsts.mjs), then stylesheets
 * (core/reader-stylesheet.mjs). `registerFileReader` adds one after them (a library caller, a
 * test) and returns the function that removes it again. Each entry the registry holds is
 * `{ id, test, finds, unavailable?, read(file, src, opts) }`: its `read` is handed the dialects
 * for that reader. core/resolvers.mjs pairs the entries with bind (`resolverFor`, `RESOLVERS`).
 * test/dialects.test.mjs holds the contract.
 */
import { JSTS_FILE_READER } from './reader-jsts.mjs'
import { STYLESHEET_FILE_READER } from './reader-stylesheet.mjs'
import { dialectsFor } from './dialects.mjs'

export { JSTS_TEST, JsTsParseError, fileClassStrings } from './reader-jsts.mjs'

/** The registry entry of a file reader: its `read` is handed the dialects for its id. */
function entryOf(r) {
  const entry = { id: r.id, test: r.test, finds: r.finds }
  if (r.unavailable) entry.unavailable = r.unavailable
  entry.read = (file, src, opts) => r.read(file, src, opts, dialectsFor(r.id))
  return Object.freeze(entry)
}

export const JSTS_READER = entryOf(JSTS_FILE_READER)
export const POSTCSS_READER = entryOf(STYLESHEET_FILE_READER)

let registry = Object.freeze([JSTS_READER, POSTCSS_READER])
let version = 0

/** The file readers' registry entries, in their fixed order (the built-in ones, then any registered). */
export function fileReaders() {
  return registry
}

/** A number that changes whenever a file reader is added or removed (core/resolvers.mjs rebuilds then). */
export function fileReadersVersion() {
  return version
}

/** Add a file reader after the others. → the function that removes it. */
export function registerFileReader(reader) {
  const r = reader
  if (!r || typeof r.id !== 'string' || typeof r.test !== 'function' || !Array.isArray(r.finds) || typeof r.read !== 'function') throw new TypeError('a file reader is { id, test(file), finds[], read(file, src, opts, dialects) }')
  if (registry.some((x) => x.id === r.id)) throw new Error(`a file reader "${r.id}" is already registered`)
  const entry = entryOf(r)
  registry = Object.freeze([...registry, entry])
  version++
  return () => {
    if (!registry.includes(entry)) return
    registry = Object.freeze(registry.filter((x) => x !== entry))
    version++
  }
}
