/**
 * Issue #599 (ADR-0006 §1, "later SCSS") — SCSS `$variables` and Less `@variables` as a SYSTEM
 * SOURCE (core/system-sources.mjs has the contract and the registry). Learned engine only: it
 * detects only for the learned engine's model (`opts.defaults`, #537), so the old engine's model,
 * and everything it prints, is what it was.
 *
 * Which files: the `.scss` / `.less` token sources and the `.scss` / `.less` files in scope
 * (`scanFiles`, core/scope.mjs — the files `dna check` reads), each once. `node_modules` is never in
 * scope, and `excludePaths` is honoured, as for every file dna reads. A file under a library folder
 * (`LIBRARY_DIRS`: `vendor`, `third_party`, `bower_components`, … — a committed copy of Bootstrap's
 * `_variables.scss`) is a library's, not the project's system: nothing in it is declared, and it is
 * named. A file reached through a link that leads out of the project is not read, and is named.
 *
 * How: parsed with the stylesheet parser every reading of a stylesheet shares (`parseStylesheet`,
 * core/style-syntax.mjs: postcss-scss / postcss-less, the 32 MiB limit, the run's parse cache) and
 * read statically. Nothing is compiled, imported or run; no other file is opened (an `@use` or
 * `@import` is not followed: a variable another file defines is found only when that file is read
 * too).
 *
 * What is read: each TOP-LEVEL variable definition — SCSS `$name: value` (a declaration of the
 * file's root), Less `@name: value` (a variable at-rule of the file's root). A variable inside a
 * rule, a mixin, a function or an `@if` is local, not the system's, and is not read. `!default` and
 * `!global` are flags, not the value: `$s: 12px !default` declares 12px. A value is
 *   - a colour (a hex, or a colour function of literals, `isColorForm`) → colour;
 *   - a length in px or rem (`12px`, `.75rem`; `0`) → on the axis its NAME says (`AXIS_WORDS`:
 *     spacing / spacer / space / gap / gutter / padding / margin / inset → spacing; radius / rounded
 *     / corner → radius; font-size / text-size / `fs-` → font size). A name that says no axis
 *     (`$header-height`, `$bp-m`, `$xs`), or two, is AMBIGUOUS: not declared, named;
 *   - a font list, under a name that says font or family (`$font-body: -apple-system, …`) → font list;
 *   - a reference to another variable (`$a: $b`, `@a: @b`, a module member `v.$b`) → followed, at
 *     most ALIAS_HOPS deep, to a value above; the axis is the referring name's (`$spacing: (…,
 *     ('xs', $xs))` makes `$xs`'s 6px a spacing step). A reference to a variable no file read
 *     defines, defined with different values in several files, a cycle or a chain too deep is named;
 *   - a simple map or list of pairs — `(xs: 4px, s: $s)`, `(('xs', $xs), ('s', $s))` — each entry
 *     read as a value above, named `<map>-<key>`, on the map's axis (else its key's); nested maps
 *     are read to MAP_DEPTH levels.
 * Never evaluated, always named: a function (`darken($c, 10%)`, `math.div(…)`, `calc(…)`), math
 * (`$s * 2`), interpolation (`#{…}`, `@{…}`), an escaped Less string. A value that is none of the
 * above (a shorthand `0 1px 3px #000`, a unitless number, a keyword, a string, `em`/`%`) is not a
 * value an axis judges: counted, named in `notes`, not declared.
 *
 * The definitions themselves are not linted as usage: an SCSS `$x:` declaration's facts carry
 * `definition` (core/dialect-css.mjs, #537), and a Less `@x:` is an at-rule no dialect reads.
 *
 * → `{ declared, modes, notes, outcome }`:
 *   - `declared`: `{ kind, name, value, px?, stack?, file, line }` per value (`kind` color | spacing
 *     | fontSize | radius | fontFamily); `buildModel` keeps them as `styleVariables.declared`, and
 *     core/system-declared.mjs declares each VALUE (origin `source`; the names are not class names
 *     nor custom properties, so they are not declared);
 *   - `modes`: none;
 *   - `notes`: `{ file, line?, name?, reason, detail }` for everything not declared (`NOTE_REASONS`);
 *   - `outcome`: `{ files: [{ file, variables, counts }] }`, each file that defines a variable.
 */
import path from 'node:path'
import { parseStylesheet, toPx } from './style-syntax.mjs'
import { isColorForm } from './color-forms.mjs'
import { fontStack, GENERIC_FAMILIES } from './fonts.mjs'
import { scanFiles } from './scope.mjs'
import { insideRoot } from './inside-root.mjs'
import { readSourceText, sourceFileList } from './source-read.mjs'

const STYLE_VAR_FILE_RE = /\.(?:scss|less)$/i
/** Folder names that hold a library's files, not the project's (a committed copy of a package). */
export const LIBRARY_DIRS = Object.freeze(['vendor', 'vendors', 'third_party', 'third-party', 'thirdparty', 'bower_components', 'jspm_packages', 'node_modules'])
/** The most steps one reference is followed through. */
export const ALIAS_HOPS = 16
/** The most levels of nested maps read. */
export const MAP_DEPTH = 3
/** The most variables (and map entries) one file is read for. */
export const STYLE_VAR_READ_LIMIT = 10000

/** Why a variable is not declared. */
export const NOTE_REASONS = Object.freeze({
  computed: 'computed', // a function, math or interpolation: not evaluated
  unresolved: 'alias-not-resolved', // a reference dna could not follow to one value
  ambiguous: 'ambiguous-axis', // a length whose name says no axis, or two
  other: 'not-a-style-value', // a shorthand, a keyword, a unitless number, a string, em or %
  library: 'library-file', // a file under a library folder
  outside: 'outside-project', // a file reached through a link that leads out of the project
  unreadable: 'unreadable', // a token source that could not be read or parsed
  limit: 'read-limit', // a file with more than STYLE_VAR_READ_LIMIT variables
})

// ── names → axes ──────────────────────────────────────────────────────────────────────────────
const words = (name) => String(name).replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase().split(/[-_.\s]+/).filter(Boolean)
const SPACING_WORDS = new Set(['spacing', 'spacings', 'spacer', 'spacers', 'space', 'spaces', 'gap', 'gaps', 'gutter', 'gutters', 'padding', 'paddings', 'margin', 'margins', 'inset', 'insets'])
const RADIUS_WORDS = new Set(['radius', 'radii', 'rounded', 'rounding', 'corner', 'corners'])
const FONT_WORDS = new Set(['font', 'fonts', 'family', 'families', 'typeface', 'typefaces', 'ff'])
const NOT_FAMILY_WORDS = new Set(['size', 'sizes', 'weight', 'weights', 'height', 'style', 'smoothing', 'feature', 'features', 'variant', 'stretch', 'display', 'scale', 'color', 'colour', 'colors', 'colours', 'url', 'path', 'dir'])
/** Lengths on an axis dna does not judge, though a word above is in the name. */
const OFF_AXIS = [['letter', 'spacing'], ['word', 'spacing'], ['line', 'height'], ['line', 'spacing']]
const hasPair = (w, a, b) => w.some((x, i) => (x === a && w[i + 1] === b) || x === a + b)

/** The length axes a variable's name says: a Set of `spacing` | `radius` | `fontSize`, or `off`
 *  for a length on an axis dna does not judge (`$letter-spacing`, `$line-height`). */
export function lengthAxesOfName(name) {
  const w = words(name)
  const out = new Set()
  if (OFF_AXIS.some(([a, b]) => hasPair(w, a, b)) || w.includes('leading') || w.includes('tracking')) return 'off'
  if (hasPair(w, 'font', 'size') || hasPair(w, 'text', 'size') || hasPair(w, 'type', 'size') || hasPair(w, 'type', 'scale') || w[0] === 'fs') out.add('fontSize')
  if (w.some((x) => RADIUS_WORDS.has(x))) out.add('radius')
  if (w.some((x) => SPACING_WORDS.has(x))) out.add('spacing')
  return out
}
/** Whether a variable's name says font family. */
export function familyName(name) {
  const w = words(name)
  return w.some((x) => FONT_WORDS.has(x)) && !w.some((x) => NOT_FAMILY_WORDS.has(x))
}

// ── values ────────────────────────────────────────────────────────────────────────────────────
// #599 review: every pattern here runs on text a project (or an agent) writes, so none may
// backtrack more than linearly — no two quantifiers that can share the same characters
// (`\d+\.?\d*`, `0*\.?0+`, a leading `\s*` under /g, `\\.|.`). test/style-vars-source.test.mjs
// [hostile] times each on long input.
const NUMBER = String.raw`(?:\d+(?:\.\d*)?|\.\d+)`
const LENGTH_RE = new RegExp(String.raw`^-?${NUMBER}(?:px|rem)$`, 'i')
const ZERO_RE = /^-?(?:0+|0*\.0+)$/
const NUMBER_UNIT_RE = new RegExp(String.raw`^-?${NUMBER}[a-z%]*$`, 'i')
const SCSS_REF_RE = /^(?:[A-Za-z_][\w-]*\.)?\$[A-Za-z_-][\w-]*$/
const LESS_REF_RE = /^@[A-Za-z_-][\w-]*$/
const FLAGS_RE = /!\s*(?:default|global)\b/gi
/** `v` without its quoted strings, in one pass (an unclosed quote runs to the end). */
function withoutStrings(v) {
  let out = '', quote = null
  for (let i = 0; i < v.length; i++) {
    const ch = v[i]
    if (quote) { if (ch === '\\') i++; else if (ch === quote) quote = null; continue }
    if (ch === '"' || ch === "'") { quote = ch; continue }
    out += ch
  }
  return out
}

/** Split `text` at depth-0 `sep` characters, quote-aware. null when quotes or brackets do not balance. */
function splitTop(text, isSep) {
  const parts = []
  let cur = '', depth = 0, quote = null
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (quote) { cur += ch; if (ch === '\\') { cur += text[++i] ?? '' } else if (ch === quote) quote = null; continue }
    if (ch === '"' || ch === "'") { quote = ch; cur += ch; continue }
    if (ch === '(' || ch === '[') depth++
    else if (ch === ')' || ch === ']') { if (--depth < 0) return null }
    if (depth === 0 && isSep(ch)) { parts.push(cur); cur = ''; continue }
    cur += ch
  }
  if (quote || depth) return null
  parts.push(cur)
  return parts
}
/** `(…)` whose closing paren is its last character → the inside; else null. */
function parenInside(v) {
  if (!v.startsWith('(') || !v.endsWith(')')) return null
  let depth = 0, quote = null
  for (let i = 0; i < v.length; i++) {
    const ch = v[i]
    if (quote) { if (ch === '\\') i++; else if (ch === quote) quote = null; continue }
    if (ch === '"' || ch === "'") { quote = ch; continue }
    if (ch === '(') depth++
    else if (ch === ')' && --depth === 0) return i === v.length - 1 ? v.slice(1, -1) : null
  }
  return null
}
const unquote = (k) => { const t = k.trim(); return /^(["']).*\1$/s.test(t) ? t.slice(1, -1) : t }

/** The entries of a simple map or list of pairs — `(k: v, …)` or `((k, v), …)` — as
 *  `[{ key, value }]`, or null when `v` is not one. */
export function mapEntries(v) {
  const inside = parenInside(v)
  if (inside == null) return null
  const items = splitTop(inside, (c) => c === ',')
  if (!items) return null
  const list = items.map((s) => s.trim())
  if (list.length && list[list.length - 1] === '') list.pop() // a trailing comma
  if (!list.length || list.some((s) => !s)) return null
  const out = []
  for (const item of list) {
    const pair = parenInside(item)
    if (pair != null) {
      const two = splitTop(pair, (c) => c === ',')
      if (!two || two.length !== 2) return null
      out.push({ key: unquote(two[0]), value: two[1].trim() })
      continue
    }
    const kv = splitTop(item, (c) => c === ':')
    if (!kv || kv.length !== 2) return null
    out.push({ key: unquote(kv[0]), value: kv[1].trim() })
  }
  return out.every((e) => e.key && /^[\w-]+$/.test(e.key)) ? out : null
}

/** How a variable's value text reads, before its axis: `{ type, … }`, `type` one of
 *  ref | color | length | zero | map | computed | stack | other. */
export function valueShape(raw, syntax) {
  const v = String(raw).replace(FLAGS_RE, '').trim()
  if (!v) return { type: 'other', detail: 'no value' }
  if (syntax === 'scss' ? SCSS_REF_RE.test(v) : LESS_REF_RE.test(v)) return { type: 'ref', ref: v }
  if (v.includes('#{') || v.includes('@{')) return { type: 'computed', detail: 'interpolation is only known once the preprocessor runs' }
  if (syntax === 'less' && (/^~\s*["'`]/.test(v) || v.includes('`'))) return { type: 'computed', detail: 'an escaped or evaluated Less string' }
  if (isColorForm(v)) return { type: 'color', value: v }
  if (LENGTH_RE.test(v)) return { type: 'length', value: v, px: toPx(v) }
  if (ZERO_RE.test(v)) return { type: 'zero', value: v }
  if (syntax === 'scss' && v.startsWith('(')) { const entries = mapEntries(v); if (entries) return { type: 'map', entries } }
  const parts = splitTop(v, (c) => /\s/.test(c))?.filter(Boolean) ?? []
  const refs = /[$@][A-Za-z_-]/.test(withoutStrings(v))
  // math: an operator standing between operands, or one glued to a variable (`$s*2`, `-$s`)
  if (parts.some((p) => /^[*/+%-]$/.test(p)) || (refs && /(?:^|[\w)$@.])[*/+%-]\s*[\w($@.]/.test(v) && !v.includes(','))) return { type: 'computed', detail: 'math is not evaluated' }
  // a comma list: a font list when every entry is a family (one with a variable is not evaluated)
  if (splitTop(v, (c) => c === ',')?.length > 1) {
    const stack = fontStack(v)
    if (stack?.known && stack.items.length) return { type: 'stack', value: v, stack }
    if (refs) return { type: 'computed', detail: 'a list built from other variables is not evaluated' }
  }
  if (parts.length === 1) {
    if (/^[A-Za-z_][\w.-]*\(/.test(v) && !/^url\(/i.test(v)) return { type: 'computed', detail: 'a function call is not evaluated' }
    if (refs) return { type: 'computed', detail: 'a value built from other variables is not evaluated' }
    // one family alone only when quoted, or a generic family: a bare word is as likely a keyword
    if (/^["']/.test(v) || GENERIC_FAMILIES.has(v.toLowerCase())) { const stack = fontStack(v); if (stack?.known && stack.items.length === 1) return { type: 'stack', value: v, stack } }
  }
  return { type: 'other', detail: parts.length > 1 ? 'a list or shorthand, not one colour, length or font list' : NUMBER_UNIT_RE.test(v) ? (/\d$/.test(v) ? 'a unitless number' : 'a unit dna reads no px for') : 'a keyword or string' }
}

const lineOf = (n) => n.source?.start?.line ?? 1
const relOf = (root, f) => (path.isAbsolute(f) ? path.relative(root, f) : f).split(path.sep).join('/')
const libraryDirOf = (rel) => rel.split('/').slice(0, -1).find((seg) => LIBRARY_DIRS.includes(seg.toLowerCase())) ?? null
const keyOf = (name) => name.replace(/_/g, '-') // Sass: `$a_b` and `$a-b` are one variable

/** The top-level variable definitions of one parsed file: `[{ name, value, line }]` (name without
 *  `$`/`@`). A Less detached ruleset (`@r: { … }`) and a variable variable (`@@x`) are returned
 *  with `skip`, so they are named. */
function topLevelDefinitions(sheet, syntax) {
  const defs = []
  for (const n of sheet.nodes ?? []) {
    if (syntax === 'scss' && n.type === 'decl' && n.prop.startsWith('$') && !n.prop.includes('#{')) defs.push({ name: n.prop.slice(1), value: String(n.value), line: lineOf(n) })
    else if (syntax === 'less' && n.type === 'atrule' && n.variable) {
      if (n.name.startsWith('@')) defs.push({ name: n.name, value: '', line: lineOf(n), skip: 'a variable variable (@@x) is not evaluated' })
      else if (n.nodes) defs.push({ name: n.name, value: '', line: lineOf(n), skip: 'a detached ruleset is not a value' })
      else defs.push({ name: n.name, value: String(n.value ?? n.params ?? ''), line: lineOf(n) })
    } else if (syntax === 'less' && n.type === 'atrule' && !n.variable && !n.nodes) {
      // #599 review: postcss-less reads `@a:1px;` as an at-rule named `a:1px` and `@b : 2px;` as
      // `b` with params `: 2px`, neither marked as a variable; both are Less variables (an at-rule
      // name is never followed by a colon). Read them, never drop them silently.
      const m = /^([A-Za-z_-][\w-]*)\s*:([^]*)$/.exec(`${n.name}${n.params ? `${n.raws?.afterName ?? ' '}${n.params}` : ''}`)
      if (m) defs.push({ name: m[1], value: m[2].trim(), line: lineOf(n) })
    }
  }
  return defs
}

export const STYLE_VARIABLES = Object.freeze({
  id: 'style-variables',
  detect: (root, { defaults = false } = {}) => !!defaults,
  load(root, { cfg = {}, files = [] } = {}) {
    const declared = [], notes = [], outFiles = []
    const tokenSources = files.filter((f) => STYLE_VAR_FILE_RE.test(f)).map((f) => relOf(root, f))
    const sourceSet = new Set(tokenSources)
    let inScope = []
    try { inScope = sourceFileList('scan', [...scanFiles(root, cfg)]).map((f) => relOf(root, f)).filter((f) => STYLE_VAR_FILE_RE.test(f)) } catch { /* the scope's own problems are `dna check`'s and doctor's lines */ }

    // 1 — every top-level definition of every file read: [{ file, syntax, name, key, value, line }]
    const all = []
    const byKey = new Map() // syntax \0 key → [def]
    for (const file of [...new Set([...tokenSources, ...inScope])]) {
      const isSource = sourceSet.has(file)
      const syntax = file.toLowerCase().endsWith('.less') ? 'less' : 'scss'
      if (!insideRoot(root, file)) { notes.push({ file, reason: NOTE_REASONS.outside, detail: 'reached through a link that leads out of the project: not read' }); continue }
      let src, sheet
      try { src = readSourceText(path.join(root, file)) /* #618 */ } catch (e) { if (isSource) notes.push({ file, reason: NOTE_REASONS.unreadable, detail: `not read: ${e.code ?? e.message}` }); continue }
      // a quick necessary condition before a parse: a file with no `$`/`@` defines no variable
      if (!src.includes(syntax === 'scss' ? '$' : '@')) continue
      try { sheet = parseStylesheet(file, src) } catch (e) { if (isSource) notes.push({ file, reason: NOTE_REASONS.unreadable, detail: `not read: the file does not parse (${e.message})` }); continue }
      const defs = topLevelDefinitions(sheet, syntax)
      if (!defs.length) continue
      const lib = libraryDirOf(file)
      if (lib) { notes.push({ file, reason: NOTE_REASONS.library, detail: `${defs.length} variable${defs.length === 1 ? '' : 's'} in a library folder (${lib}/): a library's system, not the project's — not declared` }); continue }
      const limited = defs.length > STYLE_VAR_READ_LIMIT
      if (limited) notes.push({ file, reason: NOTE_REASONS.limit, detail: `${defs.length} variables, more than the ${STYLE_VAR_READ_LIMIT} read from one file: the first ${STYLE_VAR_READ_LIMIT} are read` })
      for (const d of limited ? defs.slice(0, STYLE_VAR_READ_LIMIT) : defs) {
        const def = { file, syntax, ...d, key: keyOf(d.name) }
        all.push(def)
        const k = `${syntax}\0${def.key}`
        if (!byKey.has(k)) byKey.set(k, [])
        byKey.get(k).push(def)
      }
    }

    // 2 — references: the definition a reference names, as SCSS and Less read it, without running
    // anything: the same file's (SCSS: the last one above the reference; Less, lazy: the file's
    // last), else the one value every other file that defines it agrees on
    const NOT_FOUND = { why: 'no file dna read defines it' }
    // #599 review: indexed once, so a reference costs a lookup, not a scan of every definition of
    // its name (10,000 `$s: $s;` lines in one file took seconds): per key, the definitions per file
    // in source order, and the answer for "every other file" per (key, file), computed once
    const index = new Map() // syntax \0 key → Map(file → [def], source order)
    for (const [k, defs] of byKey) {
      const perFile = new Map()
      for (const d of defs) { if (!perFile.has(d.file)) perFile.set(d.file, []); perFile.get(d.file).push(d) }
      index.set(k, perFile)
    }
    const othersMemo = new Map()
    function fromOthers(k, perFile, file) {
      const memo = `${k}\0${file}`
      if (othersMemo.has(memo)) return othersMemo.get(memo)
      let last = null, files = 0
      const values = new Set()
      for (const [f, list] of perFile) {
        if (f === file) continue
        files++
        for (const d of list) { values.add(String(d.value).replace(FLAGS_RE, '').trim()); last = d }
      }
      const out = !files ? null : values.size === 1 ? { def: last } : { why: `${files} files define it with different values` }
      othersMemo.set(memo, out)
      return out
    }
    function target(ref, from) {
      const syntax = from.syntax
      const name = syntax === 'scss' ? ref.replace(/^[^$]*\$/, '') : ref.slice(1)
      const namespaced = syntax === 'scss' && !ref.startsWith('$')
      const k = `${syntax}\0${keyOf(name)}`
      const perFile = index.get(k)
      if (!perFile) return NOT_FOUND
      const own = perFile.get(from.file)
      if (!namespaced && own) {
        if (syntax === 'less') return { def: own[own.length - 1] }
        // the last definition above the reference: binary search on the line, then any other
        // definition on the reference's own line
        let lo = 0, hi = own.length
        while (lo < hi) { const mid = (lo + hi) >> 1; if (own[mid].line < from.line) lo = mid + 1; else hi = mid }
        let pick = lo > 0 ? own[lo - 1] : null
        for (let i = lo; i < own.length && own[i].line === from.line; i++) if (own[i] !== from) pick = own[i]
        if (pick) return { def: pick }
      }
      return fromOthers(k, perFile, from.file) ?? (own ? { why: 'this file defines it only further down (Sass reads a file top to bottom)' } : NOT_FOUND)
    }
    /** A value text followed through references: `{ shape, via }` or `{ unresolved }`. */
    function follow(raw, from) {
      let shape = valueShape(raw, from.syntax)
      let at = from
      const seen = new Set()
      const via = []
      for (let hop = 0; shape.type === 'ref'; hop++) {
        if (hop >= ALIAS_HOPS) return { unresolved: `the chain of references is longer than ${ALIAS_HOPS}` }
        const t = target(shape.ref, at)
        if (!t.def) return { unresolved: `${shape.ref}: ${t.why}` }
        if (seen.has(t.def)) return { unresolved: `${shape.ref}: the references form a cycle` }
        seen.add(t.def)
        via.push(t.def)
        at = t.def
        shape = valueShape(t.def.value, t.def.syntax)
      }
      return { shape, via }
    }

    // 3 — each definition (and map entry) → a declared value, or a note
    const sigil = (def) => (def.syntax === 'scss' ? '$' : '@')
    const counts = new Map() // file → { kind → n }
    const variables = new Map() // file → defs read
    const referenced = new Set() // definitions a declared entry reached through a reference
    const pending = [] // notes on definitions, dropped when a declared entry reached them
    const declare = (def, kind, name, value, extra) => {
      declared.push({ kind, name, value, ...extra, file: def.file, line: def.line })
      const c = counts.get(def.file) ?? {}
      c[kind] = (c[kind] ?? 0) + 1
      counts.set(def.file, c)
    }
    // #599 review: one budget per FILE, shared by its definitions and every map entry they reach —
    // per definition, `$a: $map` × N multiplied one map's entries (a 55 KB file declared 2 million
    // values). Running out is named once per file, never silent.
    const budgets = new Map() // file → { left, noted }
    function readValue(def, name, raw, axisName, depth, budget) {
      if (budget.left <= 0) {
        if (!budget.noted) { budget.noted = true; notes.push({ file: def.file, line: def.line, reason: NOTE_REASONS.limit, detail: `more than ${STYLE_VAR_READ_LIMIT} values (variables and the map entries they reach) in one file: the rest, from ${sigil(def)}${name} on, are not read` }) }
        return
      }
      budget.left--
      const shown = `${sigil(def)}${name}`
      const note = (reason, detail) => pending.push({ def, note: { file: def.file, line: def.line, name: shown, reason, detail } })
      const f = follow(raw, def)
      if (f.unresolved) { note(NOTE_REASONS.unresolved, f.unresolved); return }
      const { shape } = f
      const reached = () => { for (const d of f.via) referenced.add(d) }
      if (shape.type === 'computed') { note(NOTE_REASONS.computed, shape.detail); return }
      if (shape.type === 'color') { reached(); declare(def, 'color', shown, shape.value); return }
      if (shape.type === 'map') {
        if (depth >= MAP_DEPTH) { note(NOTE_REASONS.other, `a map nested deeper than ${MAP_DEPTH} levels is not read`); return }
        for (const e of shape.entries) {
          const axes = lengthAxesOfName(axisName)
          readValue(def, `${name}-${e.key}`, e.value, axes !== 'off' && axes.size ? axisName : `${axisName}-${e.key}`, depth + 1, budget)
        }
        return
      }
      if (shape.type === 'length' || shape.type === 'zero') {
        const axes = lengthAxesOfName(axisName)
        if (axes === 'off') { note(NOTE_REASONS.ambiguous, 'a length on an axis dna does not judge (letter-spacing, line-height)'); return }
        if (axes.size !== 1) { note(NOTE_REASONS.ambiguous, axes.size ? `its name says more than one axis (${[...axes].join(', ')})` : 'a length whose name says no axis (spacing, radius, font size)'); return }
        const kind = [...axes][0]
        const px = shape.type === 'zero' ? 0 : shape.px
        reached()
        declare(def, kind, shown, shape.value, { px: kind === 'spacing' ? Math.abs(px) : px })
        return
      }
      if (shape.type === 'stack' && familyName(axisName)) { reached(); declare(def, 'fontFamily', shown, shape.value, { stack: shape.stack }); return }
      note(NOTE_REASONS.other, shape.type === 'stack' ? 'a font list under a name that says no font or family' : shape.detail)
    }
    for (const def of all) {
      variables.set(def.file, (variables.get(def.file) ?? 0) + 1)
      if (def.skip) { pending.push({ def, note: { file: def.file, line: def.line, name: `@${def.name}`, reason: NOTE_REASONS.computed, detail: def.skip } }); continue }
      if (!budgets.has(def.file)) budgets.set(def.file, { left: STYLE_VAR_READ_LIMIT, noted: false })
      readValue(def, def.name, def.value, def.name, 0, budgets.get(def.file))
    }
    // a definition another declared entry reached (`$xs: 6px`, read through `$spacing`) is declared
    // by that entry: its own "no axis" note would say the opposite
    for (const p of pending) if (!(p.note.reason === NOTE_REASONS.ambiguous && referenced.has(p.def))) notes.push(p.note)
    for (const [file, n] of variables) outFiles.push({ file, variables: n, counts: counts.get(file) ?? {} })
    return { declared, modes: [], notes, outcome: { files: outFiles } }
  },
})

/** How many items a closing line names before it counts the rest (`--json` lists every one). */
const SHOWN = 5
const listed = (items, show) => `${items.slice(0, SHOWN).map(show).join(' · ')}${items.length > SHOWN ? ` · … and ${items.length - SHOWN} more` : ''}`
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
const KIND_WORDS = { color: ['colour', 'colours'], spacing: ['spacing step', 'spacing steps'], fontSize: ['font size', 'font sizes'], radius: ['radius', 'radii'], fontFamily: ['font list', 'font lists'] }
const countsText = (c) => Object.entries(c).map(([k, n]) => plural(n, ...(KIND_WORDS[k] ?? [k]))).join(', ') || 'no value declared'

/** Issue #599 — the closing lines `dna check` (and `dna start`) print for the SCSS/Less variables of
 *  a learned model (`model.styleVariables`): `[{ mark, text }]`, empty when there are none. */
export function styleVariableLines(sv) {
  if (!sv) return []
  const out = []
  const { files = [], notes = [] } = sv
  const read = files.filter((f) => Object.keys(f.counts).length)
  if (read.length) {
    const total = {}
    for (const f of read) for (const [k, n] of Object.entries(f.counts)) total[k] = (total[k] ?? 0) + n
    out.push({ mark: 'ℹ', text: `SCSS/Less variables read as a declared system source (statically: nothing compiled): ${countsText(total)} from ${plural(read.length, 'file')} — ${listed(read, (f) => `${f.file} (${countsText(f.counts)})`)} (learned engine)` })
  }
  const by = (r) => notes.filter((n) => n.reason === r)
  const notEvaluated = [...by(NOTE_REASONS.computed), ...by(NOTE_REASONS.unresolved)]
  if (notEvaluated.length) out.push({ mark: 'ℹ', text: `${plural(notEvaluated.length, 'SCSS/Less variable')} not evaluated, so not declared (a function, math, interpolation, or a reference dna could not follow): ${listed(notEvaluated, (n) => `${n.file}:${n.line} ${n.name} — ${n.detail}`)} (learned engine)` })
  const ambiguous = by(NOTE_REASONS.ambiguous)
  const other = by(NOTE_REASONS.other)
  if (ambiguous.length || other.length) out.push({ mark: 'ℹ', text: `SCSS/Less variables not declared: ${[ambiguous.length ? `${plural(ambiguous.length, 'length')} whose name says no axis (spacing, radius, font size) — ${listed(ambiguous, (n) => `${n.file}:${n.line} ${n.name}`)}` : null, other.length ? `${plural(other.length, 'value')} no axis judges (a shorthand, keyword, string or unitless number)` : null].filter(Boolean).join('; ')} (learned engine)` })
  const files2 = [...by(NOTE_REASONS.library), ...by(NOTE_REASONS.outside), ...by(NOTE_REASONS.unreadable), ...by(NOTE_REASONS.limit)]
  if (files2.length) out.push({ mark: '⚠', text: `${plural(files2.length, 'SCSS/Less file')} whose variables are not (all) declared: ${listed(files2, (n) => `${n.file} (${n.reason}) — ${n.detail}`)} (learned engine)` })
  return out
}

/** …and the same as data (the library's `learnedSystem.styleVariables`): null when there is nothing. */
export function styleVariablesResult(sv) {
  if (!sv || (!sv.files?.length && !sv.notes?.length)) return null
  return { files: sv.files.map((f) => ({ file: f.file, variables: f.variables, declared: f.counts })), ...(sv.notes.length ? { notDeclared: sv.notes } : {}) }
}
