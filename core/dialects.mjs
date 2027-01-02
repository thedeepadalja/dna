/**
 * Issue #586 — the STYLE DIALECTS: how styling written in a file turns into facts, behind one
 * interface, in one registry. A file reader (core/readers.mjs) finds raw style MATERIAL in a file
 * type; a dialect reads material into facts. A new styling system (styled/Emotion template
 * literals, MUI `sx`, vanilla-extract, Panda) is a new dialect here, not an edit of a reader.
 *
 *   A dialect is `{ id, reads[], read(kind, material, at, opts), readers?[] }`:
 *     - `reads`: the kinds of material it reads. A dialect claims material BY KIND: it reads
 *       that kind from every file reader that finds it, a file reader added later included (a
 *       Vue or Svelte reader that finds `class-string` gets Tailwind classes with no edit here).
 *       A kind has one shape whichever reader finds it. Each file reader names the kinds it
 *       finds (`finds`) and the shape of each (its module header). Today:
 *         class-string   the tokens of one class string: a className / class attribute, a class
 *                        helper call (`cn`, `cva`, `tv`) — JS/TS — or an `@apply` — stylesheet.
 *                        Material: the token array, as written
 *         object-entry   a JS/TS object property with a literal value (`{ key, text, literal }`)
 *         import         a JS/TS import declaration's value named imports (`{ module, named }`)
 *         declaration    a stylesheet declaration (`{ prop, value, interpolated, inFontFace }`)
 *         style-template, style-call, style-prop
 *                        #587 — the CSS-in-JS styling of a JS/TS file (a tagged template of CSS, a
 *                        call holding style objects, JSX style props): `{ library, label, names? }`,
 *                        the library it is written for and what it is (core/css-in-js.mjs), no
 *                        value. No dialect reads them yet: they are `unread`
 *     - `readers` (optional): the ids of the only file readers it reads from (`jsts`, `postcss`),
 *       for a dialect bound to one file type's syntax. Absent: every reader (the built-in ones);
 *     - `read(kind, material, at, opts)` → a fact, an array of facts, or null. `at` is
 *       `{ file, line }` (read-only; `line` may be computed when read, so read it, never keep
 *       the object); `opts` holds reader settings only (`readerOpts`, core/resolvers.mjs:
 *       `classHelpers`, `variantModules`, `fonts`, `themes`, `classPrefix`). A dialect never sees the identity,
 *       the token model, bind or judge: what a value MEANS in the system is core/bind.mjs's.
 *   A fact is `{ file, line, kind, prop, value, unit?, source, variants? }` with the dialect's
 *   whole reading under `DETAIL` — made with `factOf` (core/fact.mjs), the one way to make one:
 *     kind    color | spacing | fontSize | radius | fontFamily | ref
 *     prop    the CSS property or style key as written (`padding-inline`, `backgroundColor`),
 *             or the utility prefix of a class (`bg`, `text`, `p`, `rounded-t`, `font`)
 *     value   a colour (normalised), a number (with `unit` px or %), a token name, a font
 *             stack, or — kind `ref` from a class — the named value the class asks the
 *             design system for (`text-sm` → `sm`), whose meaning the system decides
 *     source  class | inline (a JS/TS style object or font import) | css
 *     variants  a class's variants as written (`md:hover:`), when it has any
 *   and the item it is made of: `{ file, line, origin, kind, raw, px?, hex?, token?, family?,
 *   isToken, isLiteral }` (core/css-values.mjs) — what the rules judge once bound.
 *
 * Material no dialect reads. A file reader hands each piece of material to the dialects that
 * read its kind in that reader (`dialectsFor(readerId).read`, in the registry's order). When none
 * does and the material is styling by its syntax (a class string, a declaration — never a mere
 * object property or import, which most often are not styling at all), the reader reports it in
 * `unread` (`dialects.unread(kind, at)`): `{ file, line, construct, reason }`, carried to
 * `check --json`'s lint `stepResults[].unread`. Nothing a reader sees as styling is dropped
 * without a line (packages/dna/CLAUDE.md). #587 — `unread(kind, at, material)`: material that
 * names itself (`{ label, library }`, the CSS-in-JS kinds) gets the reason "<label> — not read
 * yet" and its `library`. Every styling kind a reader finds today has a dialect but the
 * CSS-in-JS ones; `unreadSummary` (below) counts them for `dna check` and `dna doctor`.
 *
 * The registry, in its fixed order: Tailwind classes, inline style objects, `next/font`, CSS
 * declarations. `registerDialect` adds one after them (a library caller, a test) and returns the
 * function that removes it again. test/dialects.test.mjs holds the contract.
 */
import { TAILWIND_CLASSES } from './dialect-tailwind.mjs'
import { INLINE_STYLE_OBJECTS } from './dialect-style-object.mjs'
import { NEXT_FONT } from './dialect-next-font.mjs'
import { CSS_DECLARATIONS } from './dialect-css.mjs'

/** #587 — the end of an unread entry's reason when its material names itself. */
export const NOT_READ_YET = ' — not read yet'

const BUILT_IN = Object.freeze([TAILWIND_CLASSES, INLINE_STYLE_OBJECTS, NEXT_FONT, CSS_DECLARATIONS])
let registry = BUILT_IN
// readerId → its router; rebuilt when the registry changes
const routers = new Map()

/** The style dialects, in their fixed order (the built-in ones, then any registered). */
export function styleDialects() {
  return registry
}

/** Add a dialect after the others. → the function that removes it. */
export function registerDialect(dialect) {
  const d = dialect
  if (!d || typeof d.id !== 'string' || (d.readers !== undefined && !Array.isArray(d.readers)) || !Array.isArray(d.reads) || typeof d.read !== 'function') throw new TypeError('a style dialect is { id, reads[], read(kind, material, at, opts), readers?[] }')
  if (registry.some((x) => x.id === d.id)) throw new Error(`a style dialect "${d.id}" is already registered`)
  registry = Object.freeze([...registry, d])
  routers.clear()
  return () => {
    if (!registry.includes(d)) return
    registry = Object.freeze(registry.filter((x) => x !== d))
    routers.clear()
  }
}

/** What the dialects make of a file reader's material: `reads(kind)` — does any dialect read
 *  this kind in this reader; `read(kind, material, at, opts, facts)` — every such dialect's facts,
 *  appended to `facts` in the registry's order; false when no dialect reads the kind here (the
 *  reader then decides whether it is `unread`); `unread(kind, at)` — the `unread` entry for such
 *  material (see the header). One per reader, built once per registry. */
export function dialectsFor(readerId) {
  let r = routers.get(readerId)
  if (!r) {
    const byKind = new Map()
    for (const d of registry) {
      if (d.readers && !d.readers.includes(readerId)) continue
      for (const kind of d.reads) { if (!byKind.has(kind)) byKind.set(kind, []); byKind.get(kind).push(d) }
    }
    r = Object.freeze({
      reads: (kind) => byKind.has(kind),
      read(kind, material, at, opts, facts) {
        const list = byKind.get(kind)
        if (!list) return false
        for (const d of list) {
          const out = d.read(kind, material, at, opts)
          if (!out) continue
          if (Array.isArray(out)) { for (const f of out) facts.push(f) } else facts.push(out)
        }
        return true
      },
      // #587 — material that names itself (`{ label, library }`: the CSS-in-JS kinds) is reported by
      // its label and library; other material by its kind
      unread: (kind, at, material) => (typeof material?.label === 'string'
        ? { file: at.file, line: at.line, construct: kind, reason: `${material.label}${NOT_READ_YET}`, ...(material.library ? { library: material.library } : {}) }
        : { file: at.file, line: at.line, construct: kind, reason: `no style dialect reads ${kind} material in the ${readerId} reader` }),
    })
    routers.set(readerId, r)
  }
  return r
}

/** #587 — the one summary of a run's `unread` material (`[{ file, line, construct, reason,
 *  library? }]`), for `dna check`'s headline and closing line, `--json` and `dna doctor`; null
 *  when there is none. `{ total, counts: { '<label>': n }, libraries: [name…], files: { '<file>':
 *  n }, summary, headline }`: a label is the reason without its `NOT_READ_YET` end (the kind, for
 *  material that does not name itself), most frequent first, then by name; a library likewise by
 *  its blocks (the kind for an entry with no library); `files` in path order. */
export function unreadSummary(entries) {
  if (!entries?.length) return null
  const labelOf = (u) => (typeof u.reason === 'string' && u.reason.endsWith(NOT_READ_YET) ? u.reason.slice(0, -NOT_READ_YET.length) : u.construct)
  const tally = (key) => {
    const m = new Map()
    for (const u of entries) { const k = key(u); m.set(k, (m.get(k) ?? 0) + 1) }
    return [...m].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
  }
  const counts = tally(labelOf)
  const libraries = tally((u) => u.library ?? u.construct).map(([l]) => l)
  const files = [...tally((u) => u.file)].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
  const n = entries.length
  const blocks = `${n} style block${n === 1 ? '' : 's'}`
  return {
    total: n,
    counts: Object.fromEntries(counts),
    libraries,
    files: Object.fromEntries(files),
    summary: `${blocks} not read yet (${counts.map(([l, c]) => `${l} ×${c}`).join(', ')})`,
    headline: `${blocks} not read (${libraries.join(', ')})`,
  }
}
