/**
 * Issue #518 — the style syntax every reader and the token model share: unit and colour
 * normalisation (`toPx`, `normColor`) and the one stylesheet parser and declaration walk
 * (`parseStylesheet`, `walkStyleDecls`, `hasInterpolation`). Moved here unchanged from
 * core/model.mjs, which re-exports all of it, so a file reader (core/reader-stylesheet.mjs) can use it
 * without importing the token model (ADR-0006 §1: a reader never sees the model).
 */
import postcss from 'postcss'
import postcssScss from 'postcss-scss'
import postcssLess from 'postcss-less'
import path from 'node:path'
import { normalizeColorFn } from './color-forms.mjs'
import { cachedStylesheet } from './parse-cache.mjs'

// ── unit normalization (once, here — never in a rule) ────────────────────────
// Issue #291 — `em` is not a unit here. It is relative to the font size of the element
// it is written on, which dna does not know, so a px value for it would be invented:
// `toPx('0.5em')` is null, like `50%`. Every reader of a length (`dna check`'s resolvers,
// `dna start`'s scans, the identity loader, `dna resolve`) asks this one function.
export function toPx(raw) {
  const m = String(raw).trim().match(/^(-?(?:\d+|\d*\.\d+))(px|rem|pt)?$/)
  if (!m) return null
  const n = parseFloat(m[1])
  switch (m[2]) {
    case 'rem': return roundPx(n * 16)
    case 'pt': return roundPx(n * (96 / 72))
    default: return roundPx(n) // px or unitless (React Native)
  }
}
// Issue #291 — one rounding, here: at most 2 decimals (`5pt` is 6.67, `0.35rem` is 5.6),
// so the recorded value, the identity key, the finding label and the `dna allow` hint all
// carry the same number. A value already at 2 decimals or fewer comes out as it went in.
// Rounded by magnitude, so `-5pt` is exactly the negative of `5pt`.
export function roundPx(v) {
  const r = Math.round(Math.abs(v) * 100) / 100
  return r === Math.abs(v) ? v : v < 0 ? -r : r
}
/**
 * Issue #291 — the px of a value RECORDED in the identity (`scales.type`, `scales.radius`,
 * the adopted and observed blocks). A plain number (`12`, `"12.5"`) is px; anything else
 * goes through `toPx`, so `"0.375rem"` is 6 and `"50%"` / `"1.5em"` — which have no px —
 * are `null`, not the number they happen to start with. Rounded like a length read from
 * source, so the two always compare equal: an identity written before the rounding
 * holds `6.666666666666666` for `5pt`, and that entry is the 6.67 step.
 */
export function entryPx(value) {
  const v = String(value ?? '').trim()
  return /^-?(?:\d+|\d*\.\d+)$/.test(v) ? roundPx(parseFloat(v)) : toPx(v)
}
// Issue #151 — canonicalize an `hsl()`/`hsla()` colour to a lowercase hex so an HSL-form
// value and its equivalent hex compare EQUAL through the one shared normalizer. Handles
// BOTH the legacy comma form (`hsl(142, 71%, 29%)`) AND the modern space-separated form
// (`hsl(142 71% 29%)` / `hsl(142 71% 29% / 0.5)`), since the shadcn/Tailwind token
// convention this issue targets composes channels as the space form. Returns null for
// anything that isn't a well-formed hsl()/hsla() call (a hex, an rgb(), a keyword) — the
// caller then leaves the value untouched, so this is purely additive: no colour form that
// worked before changes, HSL just stops being an opaque string that never matched its
// own hex. A sub-1 alpha yields an 8-digit hex; alpha of exactly 1 (or absent) yields 6.
export function hslToHex(raw) {
  const s = String(raw).trim().toLowerCase()
  const m = s.match(/^hsla?\(\s*(-?(?:\d+(?:\.\d+)?|\.\d+))(?:deg)?\s*[,\s]\s*((?:\d+(?:\.\d+)?|\.\d+))%\s*[,\s]\s*((?:\d+(?:\.\d+)?|\.\d+))%\s*(?:[,/]\s*((?:\d+(?:\.\d+)?|\.\d+))(%?)\s*)?\)$/)
  if (!m) return null
  let h = parseFloat(m[1]) % 360
  if (h < 0) h += 360
  const S = Math.min(100, Math.max(0, parseFloat(m[2]))) / 100
  const L = Math.min(100, Math.max(0, parseFloat(m[3]))) / 100
  const C = (1 - Math.abs(2 * L - 1)) * S
  const X = C * (1 - Math.abs(((h / 60) % 2) - 1))
  const mm = L - C / 2
  let r = 0, g = 0, b = 0
  if (h < 60) { r = C; g = X; b = 0 }
  else if (h < 120) { r = X; g = C; b = 0 }
  else if (h < 180) { r = 0; g = C; b = X }
  else if (h < 240) { r = 0; g = X; b = C }
  else if (h < 300) { r = X; g = 0; b = C }
  else { r = C; g = 0; b = X }
  const to = (v) => Math.round((v + mm) * 255).toString(16).padStart(2, '0')
  let hex = `#${to(r)}${to(g)}${to(b)}`
  if (m[4] != null) {
    let a = m[5] === '%' ? parseFloat(m[4]) / 100 : parseFloat(m[4])
    a = Math.max(0, Math.min(1, a))
    if (a < 1) hex += Math.round(a * 255).toString(16).padStart(2, '0')
  }
  return hex
}
export function normColor(c) {
  const s = String(c).trim().toLowerCase()
  const short = s.match(/^#([0-9a-f])([0-9a-f])([0-9a-f])$/)
  if (short) return `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}`
  const hex = hslToHex(s)
  if (hex) return hex
  // Issue #175 — modern colour functions (oklch/oklab/lch/lab/hwb/color) have no hex dna
  // will claim (see core/color-forms.mjs: converting them needs colour maths + gamut
  // mapping, and an out-of-gamut value has no exact hex — a clipped one would be
  // fabricated data). They are canonicalized as a STRING instead, by the one documented
  // rule, so two spellings of the same literal compare equal without any cross-space
  // equivalence being claimed. Returns null for every other form, so hex and the legacy
  // rgb/hsl trio fall through to exactly the normalisation they had before.
  const fn = normalizeColorFn(s)
  if (fn) return fn
  return s
}

/** Issue #234 — the stylesheet file types `dna check`'s postcss resolver lints
 *  (core/reader-stylesheet.mjs's file reader tests with this) and that every `dna start`
 *  stylesheet scan reads — ONE definition, so the checker, the token model and the
 *  extractor cannot disagree about what a stylesheet is (design-law test 4). Before
 *  #234 this scan read `.css`/`.scss`/`.less` but not `.pcss`, which `dna check` lints. */
export const STYLESHEET_RE = /\.(?:css|scss|less|pcss)$/
/** Issue #234 — THE parser choice for a stylesheet, per file. `dna check` (via
 *  core/reader-stylesheet.mjs's `readStylesheet`), the token model below and
 *  every `dna start` stylesheet scan call this, so no two of them can parse the same
 *  file differently: a file one side reads, the other reads the same way, and a file one
 *  side cannot parse is a `parse-error` on both. Issue #237 — `.scss` is read with
 *  `postcss-scss` and `.less` with `postcss-less`, so idiomatic preprocessor source (a
 *  `//` comment, `#{}`/`@{}` interpolation, a LESS mixin call) parses instead of being a
 *  whole-file `parse-error`; `.css` and `.pcss` stay on core postcss's own parser. The
 *  syntaxes add node shapes core postcss never produces, so a stylesheet's declarations
 *  are read through `walkStyleDecls` below, never a bare `walkDecls`. Choosing a
 *  different syntax for an extension is a change to `PREPROCESSOR_SYNTAX` alone.
 *  Throws on a syntax error. (Issue #238 — defined outside the readers so
 *  `buildModel` can use it without an import cycle; #518 moved it from model.mjs to here.)
 *
 *  Issue #279 (item 6) — a stylesheet larger than `STYLESHEET_PARSE_LIMIT_BYTES` is not
 *  parsed: it throws a `StylesheetTooLargeError` naming the size and the limit, which every
 *  caller already routes into its named skip bucket (`⚠ parse-error: <file> — …`), as it
 *  does a syntax error. A parse holds the whole tree in memory, about fifty times the file
 *  (measured: a 16 MB stylesheet does not fit a 512 MB heap, a 32 MB one does not fit
 *  1 GB, a 66 MB one does not fit 2 GB) — and running out of heap is not an error dna can
 *  catch: Node aborts the process (`FATAL ERROR: … JavaScript heap out of memory`), with no
 *  report, no log, no ledger. The limit is a fixed number, so the verdict on a file is the
 *  same on every machine; 32 MiB parses in a 2 GB heap, and a hand-written stylesheet is a
 *  small fraction of it (a whole framework build is a few MB). */
export const STYLESHEET_PARSE_LIMIT_BYTES = 32 * 1024 * 1024
export class StylesheetTooLargeError extends Error {
  constructor(bytes) {
    // review F3 — MiB, as the limit is, and the byte counts, so a file just over the limit
    // reads as over it (`32.0 MiB` alone cannot show one byte)
    const mib = (n) => `${(n / (1024 * 1024)).toFixed(1)} MiB`
    super(`${mib(bytes)} (${bytes} bytes) stylesheet, larger than the ${STYLESHEET_PARSE_LIMIT_BYTES / (1024 * 1024)} MiB (${STYLESHEET_PARSE_LIMIT_BYTES} bytes) dna parses — not read (parsing a stylesheet this large can exhaust the memory of the process); split it, or keep a generated bundle out of includePaths / tokenSources`)
    this.name = 'StylesheetTooLargeError'
    this.code = 'DNA_STYLESHEET_TOO_LARGE'
  }
}
export function parseStylesheet(file, src) {
  // `length` counts UTF-16 units, at most the UTF-8 byte count and at least a third of it:
  // a file whose length is within a third of the limit cannot be over it.
  if (src.length * 3 > STYLESHEET_PARSE_LIMIT_BYTES) {
    const bytes = Buffer.byteLength(src, 'utf8')
    if (bytes > STYLESHEET_PARSE_LIMIT_BYTES) throw new StylesheetTooLargeError(bytes)
  }
  const pre = preprocessorFor(file)
  // #521 — once per run: the Root is shared and read-only (core/parse-cache.mjs)
  return cachedStylesheet(file, src, () => (pre ? pre.syntax.parse(src) : postcss.parse(src)))
}

/** Issue #237 — the preprocessor syntaxes, by extension, with each one's interpolation
 *  opener. Only these extensions get a non-core parser or any of the declaration
 *  handling in `walkStyleDecls`. */
const PREPROCESSOR_SYNTAX = {
  '.scss': { name: 'scss', syntax: postcssScss, interpolation: '#{' },
  '.less': { name: 'less', syntax: postcssLess, interpolation: '@{' },
}
function preprocessorFor(file) {
  return PREPROCESSOR_SYNTAX[path.extname(String(file)).toLowerCase()] || null
}

/** Issue #237 — does `text` (a prop or a value already pulled out by the parser) carry
 *  the file's preprocessor interpolation (`#{…}` in SCSS, `@{…}` in LESS)? Always false
 *  for `.css`/`.pcss`, which have none. An interpolated prop or value is only known once
 *  the preprocessor runs, so it is not a literal. */
export function hasInterpolation(file, text) {
  const pre = preprocessorFor(file)
  return !!pre && String(text).includes(pre.interpolation)
}

/** Issue #237 — `postcss-less` keeps a `//` comment that sits INSIDE a declaration's value
 *  (`color: #555 // was #999` before the `;`) as part of `decl.value`, so the comment's
 *  text would be read as the value (`postcss-scss` already moves it into `raws`). Drop
 *  each such comment, to the end of its line. A stateful character scan, not a regex, so
 *  a `//` inside a quoted string or an unquoted `url(//host/…)` is kept. */
function stripLessValueComments(value) {
  if (!value.includes('//')) return value
  let out = '', quote = null, urlDepth = 0, cut = false
  for (let i = 0; i < value.length; i++) {
    const c = value[i]
    if (quote) {
      out += c
      if (c === '\\') { out += value[++i] ?? ''; continue }
      if (c === quote) quote = null
      continue
    }
    if (c === '"' || c === "'") { quote = c; out += c; continue }
    if (/url\($/i.test(value.slice(Math.max(0, i - 3), i + 1))) { urlDepth++; out += c; continue }
    if (urlDepth && c === ')') { urlDepth--; out += c; continue }
    if (!urlDepth && c === '/' && value[i + 1] === '/') {
      cut = true
      while (i < value.length && value[i] !== '\n') i++
      if (i < value.length) out += '\n'
      continue
    }
    out += c
  }
  return cut ? out.trim() : value
}

/** Issue #237 — SCSS nested properties (`font: { size: 12px }`, `margin: 0 { left: 4px }`)
 *  hold declarations whose real property is the containing name joined with their own
 *  (`font-size`, `margin-left`). `postcss-scss` gives the container as a declaration
 *  flagged `isNested`, or as a rule whose selector is a bare `name:`. */
function scssPropName(decl) {
  let prop = decl.prop
  for (let p = decl.parent; p; p = p.parent) {
    if (p.type === 'decl' && p.isNested) prop = `${p.prop}-${prop}`
    else if (p.type === 'rule' && /^[^\s,{}]+:$/.test(p.selector.trim())) prop = `${p.selector.trim().slice(0, -1)}-${prop}`
    else break
  }
  return prop
}

/** Issue #237 — every stylesheet declaration walk in `dna check` and `dna start` goes
 *  through this, so the checker and the extractor read the same declarations from the
 *  same file. `.css`/`.pcss` get exactly `root.walkDecls(cb)`. For `.scss`/`.less`:
 *   - `//` comments are never values: both syntaxes give them as comment nodes, which a
 *     declaration walk never visits, and a `//` comment `postcss-less` leaves inside a
 *     value is dropped (`stripLessValueComments`).
 *   - interpolation is not a literal. A declaration whose PROP is interpolated is not
 *     visited at all: its property is unknown until the preprocessor runs. One whose
 *     VALUE is interpolated is visited, because its name and any `var(--x)` reference in
 *     it are real (`--brand: #{$brand}` declares `--brand`; `calc(var(--gap) * #{$n})`
 *     consumes `--gap`), but every scan that reads a LITERAL from a value skips it via
 *     `hasInterpolation`, and the colour/length validators a custom property's value
 *     goes through never accept it (a named skip, never a guessed value).
 *   - a SCSS nested property is visited under its real name (`scssPropName`).
 *  LESS mixin calls and `@var:` definitions are at-rules in `postcss-less`, and SCSS
 *  `@use`/`@include`/`@mixin` are at-rules in both, so no declaration walk reads them;
 *  an SCSS `$var: value` is a declaration with a `$` prop and is visited like any other
 *  (it is never a `--name` custom property, so never a declared palette token). `cb`
 *  receives the declaration node, or, when the name or value had to be rewritten, a
 *  `{ prop, value, source, parent }` view of it (`parent` since #262, for
 *  `declContext`). */
export function walkStyleDecls(file, root, cb) {
  const pre = preprocessorFor(file)
  if (!pre) return root.walkDecls(cb)
  return root.walkDecls((decl) => {
    const prop = pre.name === 'scss' ? scssPropName(decl) : decl.prop
    const value = pre.name === 'less' ? stripLessValueComments(decl.value) : decl.value
    if (prop.includes(pre.interpolation)) return
    return cb(prop === decl.prop && value === decl.value ? decl : { prop, value, source: decl.source, parent: decl.parent })
  })
}
