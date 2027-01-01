/**
 * W3C design token files (DTCG) as a token source — issue #328.
 *
 * SPEC. dna reads the Design Tokens Format Module 2025.10 and the Design Tokens Color
 * Module 2025.10 (Design Tokens Community Group, Final Community Group Reports of
 * 28 October 2025, designtokens.org/TR/2025.10/format/ and /color/), and also the older
 * string spellings earlier drafts used and many exports still write (`"#ff8800"`,
 * `"16px"`, `"1rem"`). `DTCG_SPEC` below names the revision; the README says the same.
 *
 * WHAT IS READ. A `.json` or `.tokens` file in `tokenSources`, through `JSON.parse` — never
 * a pattern over the text. A TOKEN is an object with `$value`; a GROUP is any other object;
 * keys starting with `$` are properties, never names (except `$root`, a group's own token,
 * recorded under the group's name). `$type` is the token's own, else the nearest enclosing
 * group's; dna never guesses a type from a value (the spec forbids it). A value that is
 * exactly `{group.token}` is an ALIAS of that token, followed to the end of its chain across
 * every DTCG file read; `{ "$ref": "#/a/b" }` (a JSON Pointer into the same file) is read
 * too. A cycle is named with every token in it, never followed forever.
 *
 * TYPES. `color` (the string forms dna already reads in CSS, or the object form
 * `{ colorSpace, components, alpha?, hex? }`), `dimension` (`"16px"` / `"1rem"`, or
 * `{ value, unit }` with unit `px` or `rem`), `number` (only where the token maps to an
 * axis: read as px, as a unitless CSS length is), `fontFamily` (a name or a list of names)
 * and the `typography` composite's `fontSize` and `fontFamily` parts. Every other type is
 * named `unsupported-token-type` with the type; nothing is dropped.
 *
 * NAMES. A token is recorded under its dotted path joined with `-` (`color.brand.primary`
 * → `color-brand-primary`, Style Dictionary's convention for CSS variables), and must be
 * a name the identity can carry: the CSS custom-property name grammar
 * (core/custom-props.mjs). A typography part is `<token name>-fontSize` /
 * `<token name>-fontFamily`. dna records no generated CSS variable name (ADR-0003).
 *
 * AXES. `color` → palette. `dimension` / `number` → spacing, radius or type by the config's
 * `tokenAxes` entries, else by the one name rule shared with CSS custom properties
 * (core/token-axes.mjs); a size token neither places is named `unmapped-dimension` (or
 * `unmapped-number`) with its path and value, never guessed. `fontFamily` → fonts. A
 * typography part → type (fontSize) or fonts (fontFamily).
 *
 * Every value is validated for its type before it is a record; anything that fails is a
 * named skip (`DTCG_SKIP_UNITS`) carrying the file and the token path. Reads only; writes
 * nothing.
 */
import path from 'node:path'
import { isColorForm, normalizeColorFn, isRelativeColorSyntax } from './color-forms.mjs'
import { customPropName, unsupportedCustomProp } from './custom-props.mjs'
import { themeFontStack, primaryFamily, fontKey } from './fonts.mjs'
import { routeLengthByName, readTokenAxes, tokenAxesEntryFor } from './token-axes.mjs'
import { roundPx, colorKey, expandGlobs } from './model.mjs'
import { sortByProjectPath } from './path-order.mjs'
import { escapeInvisible } from './identity.mjs'
import { readSourceText } from './source-read.mjs'

export const DTCG_SPEC = 'Design Tokens Format Module 2025.10 and Color Module 2025.10 (Final Community Group Reports, 28 October 2025)'
/** The token-source files read as DTCG. */
export const DTCG_FILE_RE = /\.(?:json|tokens)$/i
/** Files `dna start` looks at when it writes a starter config (rel path, `/` separated):
 *  the spec's two extensions anywhere, and `tokens.json` or a `.json` under a `tokens/`
 *  directory. Only those that parse as DTCG are added (`dtcgFileKind`). */
export function isDtcgDiscoveryCandidate(rel) {
  const p = String(rel).split(path.sep).join('/')
  const base = path.posix.basename(p)
  return /\.tokens(?:\.json)?$/i.test(base) || base === 'tokens.json' || (/\.json$/i.test(base) && p.split('/').slice(0, -1).includes('tokens'))
}
export const DTCG_DISCOVERY_RE = { test: isDtcgDiscoveryCandidate }

export const NOT_DTCG = 'not-dtcg'
/** #406 — a DTCG resolver document (`sets`, `modifiers`, `resolutionOrder`): a real DTCG file
 *  that holds no token, which dna does not apply. Its own reason, not `not-dtcg`. */
export const DTCG_RESOLVER_NOT_READ = 'dtcg-resolver-not-read'
export const UNSUPPORTED_TOKEN_TYPE = 'unsupported-token-type'
export const INVALID_TOKEN_VALUE = 'invalid-token-value'
export const INVALID_TOKEN_NAME = 'invalid-token-name'
export const UNRESOLVED_ALIAS = 'unresolved-alias'
export const UNMAPPED_DIMENSION = 'unmapped-dimension'
export const UNMAPPED_NUMBER = 'unmapped-number'
export const AXIS_MISMATCH = 'axis-mismatch'
export const UNREAD_TOKEN_PART = 'unread-token-part'
/** #328 — one name declared twice (two DTCG files, or a DTCG file and a CSS custom property or
 *  the theme config) with two different values: the first source is recorded, never both. */
export const CONFLICTING_TOKEN_VALUE = 'conflicting-token-value'
/** #328 — a size token below zero: never a scale step. */
export const NEGATIVE_DIMENSION = 'negative-dimension'
/** Every token-level reason this module names → what one skipped entry is (core/start.mjs
 *  `SKIP_UNIT_OF_REASON`). `not-dtcg`, `dtcg-resolver-not-read`, `parse-error` and `unreadable` are files. */
export const DTCG_SKIP_UNITS = Object.fromEntries([UNSUPPORTED_TOKEN_TYPE, INVALID_TOKEN_VALUE, INVALID_TOKEN_NAME, UNRESOLVED_ALIAS, UNMAPPED_DIMENSION, UNMAPPED_NUMBER, AXIS_MISMATCH, UNREAD_TOKEN_PART, CONFLICTING_TOKEN_VALUE, NEGATIVE_DIMENSION].map((r) => [r, 'token']))
/** The reasons that mean a whole file was not read. */
export const DTCG_FILE_REASONS = new Set(['unreadable', 'parse-error', NOT_DTCG, DTCG_RESOLVER_NOT_READ])

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const show = (v) => { try { return JSON.stringify(v) ?? String(v) } catch { return String(v) } }

/** What one recorded token holds, as a key two declarations are compared by: the colour by
 *  `colorKey` (dna's colour comparison), a size by px, a family by `fontKey`. */
export function tokenValueKey(t) {
  if (t.axis === 'palette') return `palette ${colorKey(t.resolves)}`
  if (t.axis === 'fonts') return `fonts ${fontKey(t.family)}`
  return `${t.axis} ${t.px}`
}
/** The same value, for a person to read. */
export function tokenValueText(t) {
  return t.axis === 'palette' ? JSON.stringify(t.resolves) : t.axis === 'fonts' ? JSON.stringify(t.family) : `${t.px}px`
}

/** #328 — the `tokenAxes` entry that would place a size token at `dottedPath`: its parent
 *  path with `*`, and an axis suggested by an obvious segment of the path. The suggestion is
 *  hint text only: dna never maps a token by it. */
const AXIS_HINT_SEGMENTS = [
  [/^(?:space|spacing|spacings|gap|gaps|gutter|inset)$/i, 'spacing'],
  [/^(?:radii|radius|rounded|corner|corners|border-radius)$/i, 'radius'],
  [/^(?:text|fontsize|font-size|fontsizes|type)$/i, 'type'],
]
const axisSuggestion = (dottedPath) => dottedPath.split('.').map((s) => AXIS_HINT_SEGMENTS.find(([re]) => re.test(s))?.[1]).find(Boolean)
const AXIS_PLACEHOLDER = '<spacing|radius|type>'
const tokenAxesText = (entries) => `add to ds-lint.config.json "tokenAxes": [${entries.map(([p, axis]) => `{ "path": ${JSON.stringify(p)}, "axis": ${JSON.stringify(axis ?? AXIS_PLACEHOLDER)} }`).join(', ')}]`
export function tokenAxesHint(dottedPath) {
  const segs = dottedPath.split('.')
  const parent = segs.length > 1 ? segs.slice(0, -1).concat('*').join('.') : dottedPath
  return tokenAxesText([[parent, axisSuggestion(dottedPath)]])
}

/** #407 — the `tokenAxes` entries that place the root-level (single-segment) size tokens `names`
 *  of one file, as one hint. `*` matches a run inside ONE segment (core/token-axes.mjs), so
 *  `size-*` is every root-level token starting `size-` and nothing in a group. The glob is the
 *  names' longest common prefix + `*`, or a bare `*`; but a `tokenAxes` entry decides by PATH
 *  alone, before the name rule and whatever the token's type, so a glob that also matches a
 *  root-level token that is not one of `names` (a colour, a size the name rule already places, a
 *  `number`, …) would move or reject it. `others` are those paths: a prefix that would reach one
 *  is narrowed (a longer prefix, down to the exact name) until none is reached, and the hint says
 *  that it was. One name: the exact path, as before. */
export function rootTokenAxesHint(names, others) {
  const ms = [...new Set(names)].sort()
  const hits = new Set(ms.map(axisSuggestion))
  const axis = hits.size === 1 ? [...hits][0] : undefined
  if (ms.length === 1) return tokenAxesText([[ms[0], axis]])
  // the common prefix by CODE POINT: one code unit would cut an emoji (a surrogate pair) in two
  let lcp = Array.from(ms[0])
  for (const n of ms) { const c = Array.from(n); let k = 0; while (k < lcp.length && k < c.length && lcp[k] === c[k]) k++; lcp = lcp.slice(0, k) }
  lcp = lcp.join('')
  const globs = []
  const cover = (prefix, group, rest) => {
    if (!rest.length) { globs.push(`${prefix}*`); return }
    if (group.includes(prefix)) globs.push(prefix) // the name itself, with no `*`
    const next = [...new Set(group.filter((n) => n.length > prefix.length).map((n) => String.fromCodePoint(n.codePointAt(prefix.length))))]
    for (const c of next) cover(prefix + c, group.filter((n) => n.startsWith(prefix + c)), rest.filter((o) => o.startsWith(prefix + c)))
  }
  const reached = others.filter((o) => o.startsWith(lcp))
  cover(lcp, ms, reached)
  let note = ''
  if (!lcp && !reached.length) note = ' (a bare "*" matches every root-level token)'
  else if (reached.length) note = ` (narrower than ${lcp ? `"${lcp}*"` : '"*"'}, which would also match the root-level token${reached.length === 1 ? '' : 's'} ${reached.slice(0, 3).map((o) => JSON.stringify(o)).join(', ')}${reached.length > 3 ? ` and ${reached.length - 3} more` : ''}: an entry places a token by its path, whatever its type)`
  return tokenAxesText(globs.map((g) => [g, axis])) + note
}

/** #328 — one mode pair (`readDtcgSources().modes`) as the sentence `dna start`, `dna doctor`
 *  and the starter-config line say. */
export function tokenModeLine(m) {
  return `${m.other} declares the same ${m.shared} tokens as ${m.base}, ${m.differing} with different values (another mode?): recorded from ${m.base}, the first in tokenSources; to use the other as the base, list it first in tokenSources`
}

/** The generated note on an identity line recording a DTCG token (registered in
 *  core/identity.mjs `GENERATED_ANNOTATIONS`). */
export function dtcgNote(tok) {
  return `declared as DTCG token ${tok.path} in ${tok.file}`
}

// ── the JSON document ─────────────────────────────────────────────────────────────────
/** Any object with an own `$value`, at any depth. */
function hasToken(v, depth = 0) {
  if (depth > 200 || v === null || typeof v !== 'object') return false
  if (isObj(v) && Object.hasOwn(v, '$value')) return true
  return Object.values(v).some((x) => hasToken(x, depth + 1))
}
function hasLegacyToken(v, depth = 0) {
  if (depth > 200 || v === null || typeof v !== 'object') return false
  if (isObj(v) && Object.hasOwn(v, 'value') && !Object.hasOwn(v, '$value')) return true
  return Object.values(v).some((x) => hasLegacyToken(x, depth + 1))
}
/** #406 — a resolver document, by its SHAPE (never its file name), as the DTCG Resolver Module
 *  writes it: a `resolutionOrder` list, or `sets` that are all `{ sources: [...] }`, or `modifiers`
 *  that are all `{ contexts: {...} }` (each object non-empty). A bare `sets` / `modifiers` key of
 *  any other shape is not enough: an unrelated config file has them too. Asked only of a document
 *  with no token in it and not in the legacy format (`parseDoc`), so a token file that also has a
 *  top-level `sets` key is read as tokens, and a legacy file keeps its own line. */
function isResolverDoc(doc) {
  const every = (v, test) => isObj(v) && Object.keys(v).length > 0 && Object.values(v).every((x) => isObj(x) && test(x))
  return (Object.hasOwn(doc, 'resolutionOrder') && Array.isArray(doc.resolutionOrder))
    || (Object.hasOwn(doc, 'sets') && every(doc.sets, (x) => Array.isArray(x.sources)))
    || (Object.hasOwn(doc, 'modifiers') && every(doc.modifiers, (x) => isObj(x.contexts)))
}
const RESOLVER_NAMES_CAP = 10
function resolverDetail(doc) {
  // the names under `sets` / `modifiers`, then the ones declared inline in `resolutionOrder`
  // ({ "type": "set", "name": "core", … })
  const inline = (type) => (Array.isArray(doc.resolutionOrder) ? doc.resolutionOrder : []).filter((x) => isObj(x) && x.type === type && typeof x.name === 'string').map((x) => x.name)
  const names = (key, type) => {
    const list = [...new Set([...(Object.hasOwn(doc, key) && isObj(doc[key]) ? Object.keys(doc[key]) : []), ...inline(type)])].map(escapeInvisible)
    if (!list.length) return `no ${key}`
    return `${key}: ${list.slice(0, RESOLVER_NAMES_CAP).join(', ')}${list.length > RESOLVER_NAMES_CAP ? `, … and ${list.length - RESOLVER_NAMES_CAP} more` : ''}`
  }
  return `a DTCG resolver document (${names('sets', 'set')}; ${names('modifiers', 'modifier')}) — dna reads token files only, so its sets and modifiers are not applied; not read`
}
const NOT_DTCG_HINT = 'dna reads W3C design tokens (DTCG), where a token is an object with "$value"'
function notDtcgDetail(doc) {
  if (!isObj(doc)) return `the file holds ${Array.isArray(doc) ? 'a list' : `a ${doc === null ? 'null' : typeof doc}`}, not an object of token groups — ${NOT_DTCG_HINT}; not read`
  if (hasLegacyToken(doc)) return `no "$value" anywhere, but objects with "value" — the Style Dictionary 3 / Tokens Studio legacy format, which dna does not read; ${NOT_DTCG_HINT} (Style Dictionary 4 and Tokens Studio can export it); not read`
  return `no token in it — ${NOT_DTCG_HINT}; not read`
}
/** Parse a token file's text. → `{ doc }` | `{ reason: 'parse-error' | 'not-dtcg' | 'dtcg-resolver-not-read', detail }` */
function parseDoc(text) {
  let doc
  try { doc = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text) }
  catch (e) { return { reason: 'parse-error', detail: `not valid JSON (${e.message}) — no token in it was read` } }
  if (isObj(doc) && !hasToken(doc) && !hasLegacyToken(doc) && isResolverDoc(doc)) return { reason: DTCG_RESOLVER_NOT_READ, detail: resolverDetail(doc) }
  if (!isObj(doc) || !hasToken(doc)) return { reason: NOT_DTCG, detail: notDtcgDetail(doc) }
  return { doc }
}
/** Starter-config discovery: is this file's text a DTCG token file? */
export function dtcgFileKind(text) {
  const r = parseDoc(text)
  return r.doc ? { kind: 'dtcg' } : { kind: r.reason, detail: r.detail }
}

// ── values ────────────────────────────────────────────────────────────────────────────
const RGB_SPACES = new Set(['srgb', 'srgb-linear', 'display-p3', 'a98-rgb', 'prophoto-rgb', 'rec2020'])
const COLOR_SPACES = new Set([...RGB_SPACES, 'hsl', 'hwb', 'lab', 'lch', 'oklab', 'oklch', 'xyz-d65', 'xyz-d50'])
// Component ranges the Color Module states (`null`: unbounded). Hue is [0, 360).
const RANGES = {
  srgb: [[0, 1], [0, 1], [0, 1]], 'srgb-linear': [[0, 1], [0, 1], [0, 1]], 'display-p3': [[0, 1], [0, 1], [0, 1]],
  'a98-rgb': [[0, 1], [0, 1], [0, 1]], 'prophoto-rgb': [[0, 1], [0, 1], [0, 1]], rec2020: [[0, 1], [0, 1], [0, 1]],
  hsl: [[0, 360, 'hue'], [0, 100], [0, 100]], hwb: [[0, 360, 'hue'], [0, 100], [0, 100]],
  lab: [[0, 100], null, null], lch: [[0, 100], [0, Infinity], [0, 360, 'hue']],
  oklab: [[0, 1], null, null], oklch: [[0, 1], [0, Infinity], [0, 360, 'hue']],
  'xyz-d65': [null, null, null], 'xyz-d50': [null, null, null],
}
const num = (n) => String(n)
const fail = (why) => ({ error: why })

/** A DTCG colour value as the CSS colour text the identity records, or `{ error }`. */
export function dtcgColor(raw) {
  if (typeof raw === 'string') {
    const s = raw.trim()
    if (isRelativeColorSyntax(s)) return fail(`${show(raw)} is relative colour syntax — a colour computed from another colour, never a palette value`)
    if (!isColorForm(s)) return fail(`${show(raw)} is not a colour dna reads (a hex, rgb(), hsl(), hwb(), lab(), lch(), oklab(), oklch() or color())`)
    return { value: normalizeColorFn(s) || s }
  }
  if (!isObj(raw)) return fail(`${show(raw)} is neither a colour string nor a colour object { "colorSpace", "components", "alpha"?, "hex"? }`)
  const extra = Object.keys(raw).filter((k) => !['colorSpace', 'components', 'alpha', 'hex'].includes(k))
  if (extra.length) return fail(`the colour object has key${extra.length === 1 ? '' : 's'} ${extra.map(show).join(', ')} the Color Module does not define`)
  const { colorSpace: space, components: comps, alpha, hex } = raw
  if (!COLOR_SPACES.has(space)) return fail(`"colorSpace" ${show(space)} is not one of the Color Module's (${[...COLOR_SPACES].join(', ')})`)
  if (!Array.isArray(comps) || comps.length !== 3 || !comps.every((c) => c === 'none' || (typeof c === 'number' && Number.isFinite(c)))) return fail(`"components" ${show(comps)} is not three numbers (or "none")`)
  for (const [i, c] of comps.entries()) {
    const r = RANGES[space][i]
    if (!r || c === 'none') continue
    const [lo, hi, hue] = r
    if (c < lo || (hue ? c >= hi : c > hi)) return fail(`component ${i + 1} of ${space} is ${c}, outside the Color Module's range [${lo}, ${hi}${hue ? ')' : ']'}`)
  }
  if (alpha !== undefined && !(typeof alpha === 'number' && Number.isFinite(alpha) && alpha >= 0 && alpha <= 1)) return fail(`"alpha" ${show(alpha)} is not a number from 0 to 1`)
  if (hex !== undefined && !(typeof hex === 'string' && /^#[0-9a-f]{6}$/i.test(hex))) return fail(`"hex" ${show(hex)} is not a 6-digit hex (the Color Module's fallback form)`)
  const a = alpha === undefined || alpha === 1 ? '' : ` / ${num(alpha)}`
  let text
  if (space === 'srgb' && comps.every((c) => c !== 'none')) {
    const byte = comps.map((c) => c * 255)
    let ch = null
    if (hex !== undefined) {
      const h = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16))
      // the fallback must be the colour the components state (each channel within its rounding)
      if (!byte.every((b, i) => Math.abs(b - h[i]) <= 0.5 + 1e-9)) return fail(`"hex" ${hex} is not the colour the srgb components ${show(comps)} state — dna does not choose between them`)
      ch = h
    } else if (byte.every((b) => Math.abs(b - Math.round(b)) < 1e-9)) ch = byte.map((b) => Math.round(b))
    if (ch) text = a ? `rgb(${ch.join(' ')}${a})` : '#' + ch.map((c) => c.toString(16).padStart(2, '0')).join('')
  }
  if (!text) {
    const [c1, c2, c3] = comps.map(num)
    const pct = (c) => (c === 'none' ? c : `${c}%`)
    text = space === 'hsl' ? `hsl(${c1} ${pct(c2)} ${pct(c3)}${a})`
      : space === 'hwb' ? `hwb(${c1} ${pct(c2)} ${pct(c3)}${a})`
        : ['lab', 'lch', 'oklab', 'oklch'].includes(space) ? `${space}(${c1} ${c2} ${c3}${a})`
          : `color(${space} ${c1} ${c2} ${c3}${a})`
  }
  if (!isColorForm(text)) return fail(`${show(raw)} does not make a colour dna reads (${text})`)
  return { value: normalizeColorFn(text) || text }
}

/** A DTCG dimension as px, or `{ error }`. Only `px` and `rem` (the spec's two units). */
export function dtcgDimension(raw) {
  const unitHint = 'a dimension is px or rem (the spec\'s two units); dna reads no other unit as px'
  if (typeof raw === 'string') {
    const m = /^\s*(-?(?:\d+(?:\.\d+)?|\.\d+))(px|rem)\s*$/.exec(raw)
    if (!m) return fail(`${show(raw)} is not a dimension — ${unitHint}`)
    const n = parseFloat(m[1])
    return { px: roundPx(m[2] === 'rem' ? n * 16 : n) }
  }
  if (!isObj(raw)) return fail(`${show(raw)} is neither a dimension string ("16px") nor an object { "value", "unit" }`)
  const extra = Object.keys(raw).filter((k) => k !== 'value' && k !== 'unit')
  if (extra.length) return fail(`the dimension object has key${extra.length === 1 ? '' : 's'} ${extra.map(show).join(', ')} the spec does not define`)
  if (typeof raw.value !== 'number' || !Number.isFinite(raw.value)) return fail(`"value" ${show(raw.value)} is not a number`)
  if (raw.unit !== 'px' && raw.unit !== 'rem') return fail(`"unit" ${show(raw.unit)} — ${unitHint}`)
  return { px: roundPx(raw.unit === 'rem' ? raw.value * 16 : raw.value) }
}
function dtcgNumber(raw) {
  return typeof raw === 'number' && Number.isFinite(raw) ? { px: roundPx(raw) } : fail(`${show(raw)} is not a JSON number`)
}
/** A DTCG font family (a name, or a list of names in order of preference). */
export function dtcgFontFamily(raw) {
  const stack = themeFontStack(raw)
  if (!stack) return fail(`${show(raw)} is not a font name or a list of font names`)
  const p = primaryFamily(stack, null)
  if (p?.family == null) return fail(`${show(raw)} names no font family dna records (only generic families, or something it cannot read first)`)
  return { family: p.family }
}

// ── reading ───────────────────────────────────────────────────────────────────────────
const SUPPORTED = new Set(['color', 'dimension', 'number', 'fontFamily', 'typography'])
const TYPOGRAPHY_READ = ['fontSize', 'fontFamily']
const ALIAS_RE = /^\{([^{}]+)\}$/
const POINTER_PREFIX = '#'

/** The alias path a raw value refers to: `{a.b}` → `a.b`; `{ "$ref": "#/a/b" }` → a pointer
 *  record; otherwise null. */
function refOf(raw) {
  if (typeof raw === 'string') { const m = ALIAS_RE.exec(raw.trim()); return m ? { alias: m[1].trim() } : null }
  if (isObj(raw) && Object.keys(raw).length === 1 && typeof raw.$ref === 'string') return { pointer: raw.$ref }
  return null
}
const decodePointerSeg = (s) => s.replace(/~1/g, '/').replace(/~0/g, '~')

/**
 * Read every DTCG file among `absFiles` (absolute paths, any order — read sorted by their
 * root-relative path, so the outcome never depends on directory listing order).
 * → `{ tokens, skips, files, tokenAxes }`
 *   `tokens` — `{ name, path, file, type, axis, ...value }` per recorded token, in file
 *     order then document order. `axis` is `palette` (`value`: the colour text the
 *     identity records — `{a.b}` for an alias — and `resolves`: the colour it ends at),
 *     `spacing` / `radius` / `type` (`px`), or `fonts` (`family`). `aliasOf` is the name
 *     of the token the value refers to directly (null for a literal); `refs` every name
 *     the token's value refers to.
 *   `skips` — `{ file, reason, detail }`: `file` is the root-relative path for a whole
 *     file, `<path> <token path>` for one token.
 *   `files` — `{ file, read: boolean, tokens }` per file.
 *   `tokenAxes` — `{ configured, entries, problems, unmatched }` (core/token-axes.mjs).
 */
export function readDtcgSources(absFiles, root, cfg = {}) {
  const tokenAxes = readTokenAxes(cfg)
  const files = tokenSourceOrder(absFiles, root, cfg).map((abs) => ({ abs, file: path.relative(root, abs).split(path.sep).join('/') }))
  const skips = []
  const fileReport = []
  const raw = new Map() // dotted path → { path, segs, name, file, doc, node, type }
  // #328 — every declaration of each path, in path order. `raw` holds the one that is read
  // for the path (the first ACCEPTED one, settled in pass 2); the others are compared with it.
  const decls = new Map()
  const skip = (file, tokPath, reason, detail) => skips.push({ file: tokPath == null ? file : `${file} ${tokPath}`, reason, detail })
  // pass 1: every token of every file, keyed by its dotted path
  for (const f of files) {
    let text
    try { text = readSourceText(f.abs) } // #618: the base's text when a base model is built
    catch (e) { skip(f.file, null, 'unreadable', e.message); fileReport.push({ file: f.file, read: false, tokens: 0 }); continue }
    const r = parseDoc(text)
    if (!r.doc) { skip(f.file, null, r.reason, r.detail); fileReport.push({ file: f.file, read: false, tokens: 0 }); continue }
    const rep = { file: f.file, read: true, tokens: 0 }
    fileReport.push(rep)
    f.doc = r.doc
    const walk = (node, segs, inherited, depth) => {
      if (depth > 100) { skip(f.file, segs.join('.'), INVALID_TOKEN_NAME, 'nested more than 100 groups deep — not read'); return }
      for (const key of Object.keys(node)) {
        if (key.startsWith('$') && key !== '$root') continue // a group's own properties ($type, $description, $extensions, …)
        const child = node[key]
        const childSegs = [...segs, key]
        const p = childSegs.join('.')
        if (!isObj(child)) { skip(f.file, p, INVALID_TOKEN_VALUE, `${show(child)} sits under a name but is not a token (a token is an object with "$value") or a group — not read`); continue }
        if (!Object.hasOwn(child, '$value')) {
          if (key === '$root') { skip(f.file, p, INVALID_TOKEN_VALUE, '"$root" is a group\'s own token and needs a "$value" — not read'); continue }
          const kids = Object.keys(child).filter((k) => !k.startsWith('$') || k === '$root')
          if (!kids.length && Object.hasOwn(child, '$extensions')) { skip(f.file, p, UNSUPPORTED_TOKEN_TYPE, 'only "$extensions" (tool-specific data) and no "$value" — not a token dna reads'); continue }
          walk(child, childSegs, Object.hasOwn(child, '$type') ? child.$type : inherited, depth + 1)
          continue
        }
        const nested = Object.keys(child).filter((k) => (!k.startsWith('$') || k === '$root') && isObj(child[k]))
        for (const k of nested) skip(f.file, `${p}.${k}`, INVALID_TOKEN_NAME, `nested inside the token ${p}, which the spec does not allow (an object with "$value" is a token, not a group) — not read`)
        const badSeg = childSegs.find((s) => /[{}.]/.test(s))
        if (badSeg != null) { skip(f.file, p, INVALID_TOKEN_NAME, `the name ${show(badSeg)} contains "{", "}" or ".", which the spec does not allow in a token or group name — not read`); continue }
        const nameSegs = childSegs.filter((s, i) => !(s === '$root' && i === childSegs.length - 1))
        const name = nameSegs.join('-')
        if (customPropName('--' + name) == null) { skip(f.file, p, INVALID_TOKEN_NAME, `the name dna would record, ${show(name)}, is not one the identity can carry: ${unsupportedCustomProp('--' + name) ?? 'the name has a character outside the custom-property grammar'} — not read`); continue }
        const rec = { path: nameSegs.join('.'), refPath: p, name, file: f.file, doc: f.doc, node: child, type: Object.hasOwn(child, '$type') ? child.$type : inherited }
        rep.tokens++
        if (!decls.has(p)) { decls.set(p, []); raw.set(p, rec) }
        decls.get(p).push(rec)
      }
    }
    walk(r.doc, [], undefined, 0)
  }

  // A pointer `#/a/b` into `doc` → `{ token }` (it names a whole token) | `{ value }` | `{ error }`
  const followPointer = (ptr, entry) => {
    if (!ptr.startsWith(POINTER_PREFIX + '/') && ptr !== POINTER_PREFIX) return { error: `the reference ${show(ptr)} is not a JSON Pointer into this file ("#/…"); dna does not follow references into other files` }
    const segs = ptr === '#' ? [] : ptr.slice(2).split('/').map(decodePointerSeg)
    let node = entry.doc
    for (const s of segs) {
      if (node === null || typeof node !== 'object' || !Object.hasOwn(node, s)) return { error: `the reference ${show(ptr)} points at nothing in ${entry.file}` }
      node = node[s]
    }
    const asPath = segs.join('.')
    if (isObj(node) && Object.hasOwn(node, '$value')) return raw.has(asPath) && raw.get(asPath).file === entry.file ? { token: asPath } : { error: `the reference ${show(ptr)} points at a token dna did not read` }
    return { value: node }
  }

  // Resolve a token to its final raw value and type. → `{ value, type, chain }` | `{ error, reason }`
  const resolving = new Map()
  const resolveToken = (p, stack = []) => {
    if (resolving.has(p)) return resolving.get(p)
    if (stack.includes(p)) { const cyc = stack.slice(stack.indexOf(p)); return { reason: UNRESOLVED_ALIAS, error: `alias cycle: ${[...cyc, p].join(' → ')}`, cycle: true, cyclePaths: cyc } }
    const e = raw.get(p)
    const res = resolveRaw(e.node.$value, e, [...stack, p], e.type)
    if (!res.cycle || stack.length === 0) resolving.set(p, res)
    return res
  }
  // `raw` is a value written in `entry`; `ownType` the type that value must have, if known.
  const resolveRaw = (value, entry, stack, ownType, pointers = []) => {
    const ref = refOf(value)
    if (!ref) {
      // a `$ref` inside a value object (`{ "value": { "$ref": "#/…/$value/value" }, "unit": "px" }`)
      const d = derefDeep(value, entry, pointers)
      return d.error ? { reason: UNRESOLVED_ALIAS, error: d.error } : { value: d.value, type: ownType, chain: [] }
    }
    let target
    if (ref.alias != null) {
      target = ref.alias
      if (!raw.has(target)) {
        const groupish = [...raw.keys()].some((k) => k.startsWith(target + '.'))
        return { reason: UNRESOLVED_ALIAS, error: `refers to {${target}}, ${groupish ? 'which is a group, not a token (a group\'s own token is {…$root})' : 'which no DTCG token source dna read defines'}${skippedTarget(target)}` }
      }
    } else {
      // a pointer to a value that is a pointer again is followed, but never in a circle
      if (pointers.includes(ref.pointer)) return { reason: UNRESOLVED_ALIAS, error: `reference cycle: ${[...pointers, ref.pointer].join(' → ')}` }
      const r = followPointer(ref.pointer, entry)
      if (r.error) return { reason: UNRESOLVED_ALIAS, error: r.error }
      if (r.value !== undefined) return resolveRaw(r.value, entry, stack, ownType, [...pointers, ref.pointer])
      target = r.token
    }
    const t = resolveToken(target, stack)
    if (t.error) return t.cycle && t.cyclePaths.includes(stack[stack.length - 1]) ? t : { reason: UNRESOLVED_ALIAS, error: `refers to {${target}}, which dna did not read (${t.error})` }
    const tType = t.type
    if (ownType !== undefined && tType !== undefined && ownType !== tType) return { reason: INVALID_TOKEN_VALUE, error: `its $type is ${show(ownType)} but it refers to {${target}}, a ${show(tType)} token` }
    return { value: t.value, type: ownType ?? tType, chain: [target, ...t.chain] }
  }
  // every `{ "$ref" }` at any depth of a value replaced by what it points at (same cycle guard)
  const derefDeep = (value, entry, pointers, depth = 0) => {
    if (depth > 50) return { error: 'a value nested more than 50 levels deep' }
    if (Array.isArray(value)) {
      const out = []
      for (const v of value) { const d = derefDeep(v, entry, pointers, depth + 1); if (d.error) return d; out.push(d.value) }
      return { value: out }
    }
    if (!isObj(value)) return { value }
    const ref = refOf(value)
    if (ref?.pointer != null) {
      if (pointers.includes(ref.pointer)) return { error: `reference cycle: ${[...pointers, ref.pointer].join(' → ')}` }
      const r = followPointer(ref.pointer, entry)
      if (r.error) return r
      if (r.token) return { error: `the reference ${show(ref.pointer)} inside the value points at a whole token, not a value` }
      return derefDeep(r.value, entry, [...pointers, ref.pointer], depth + 1)
    }
    const out = {}
    for (const [k, v] of Object.entries(value)) { const d = derefDeep(v, entry, pointers, depth + 1); if (d.error) return d; out[k] = d.value }
    return { value: out }
  }
  const skippedTarget = (target) => {
    const s = skips.find((x) => x.file.endsWith(` ${target}`))
    return s ? ` (${target} was not read: ${s.reason})` : ''
  }

  // pass 2: resolve, validate, map to an axis. `evaluate` turns one declaration (`e`, its
  // resolution `r`) into the records it gives (`out.tokens`) and what it could not record
  // (`out.skips`), so a second declaration of a path is read exactly as the first was.
  const tokens = []
  const names = new Map() // name → the token holding it
  const alsoDeclared = [] // #328 — a name declared again with the same value: one entry, noted
  const matchedAxes = new Set()
  const nameOf = (p) => raw.get(p)?.name ?? null
  const evaluate = (e, r, out) => {
    const at = e.refPath
    const sk = (tokPath, reason, detail) => out.skips.push({ file: `${e.file} ${tokPath}`, reason, detail })
    const add = (t) => out.tokens.push(t)
    if (r.error) { sk(at, r.reason, r.error); return }
    const type = r.type
    const aliasOf = r.chain.length ? nameOf(r.chain[0]) : null
    const refs = r.chain.length ? [nameOf(r.chain[0])] : []
    const shown = show(e.node.$value)
    if (type === undefined) { sk(at, INVALID_TOKEN_VALUE, `no "$type" on it or on any group above it — the spec makes such a token invalid, and dna does not guess a type from its value ${shown}`); return }
    if (!SUPPORTED.has(type)) { sk(at, UNSUPPORTED_TOKEN_TYPE, `$type ${show(type)} — dna has no axis for it; only color, dimension, number (on an axis), fontFamily and typography's fontSize / fontFamily are read`); return }
    const base = { name: e.name, path: e.path, file: e.file, type, aliasOf, refs }
    if (type === 'typography') {
      if (!isObj(r.value)) { sk(at, INVALID_TOKEN_VALUE, `a typography value is an object of fontFamily, fontSize, fontWeight, letterSpacing and lineHeight, not ${show(r.value)}`); return }
      const others = Object.keys(r.value).filter((k) => !TYPOGRAPHY_READ.includes(k))
      if (others.length) sk(at, UNREAD_TOKEN_PART, `part${others.length === 1 ? '' : 's'} ${others.join(', ')} of this typography token ${others.length === 1 ? 'is' : 'are'} not read — dna has no axis for ${others.length === 1 ? 'it' : 'them'}; fontSize (type scale) and fontFamily (fonts) are`)
      for (const part of TYPOGRAPHY_READ) {
        if (!Object.hasOwn(r.value, part)) continue
        const want = part === 'fontSize' ? 'dimension' : 'fontFamily'
        const pr = resolveRaw(r.value[part], e, [e.refPath], want)
        const partPath = `${at}.${part}`
        if (pr.error) { sk(partPath, pr.reason, pr.error); continue }
        const v = want === 'dimension' ? dtcgDimension(pr.value) : dtcgFontFamily(pr.value)
        if (v.error) { sk(partPath, INVALID_TOKEN_VALUE, v.error); continue }
        const partBase = { name: `${e.name}-${part}`, path: `${e.path}.${part}`, file: e.file, type: want, part, aliasOf: pr.chain.length ? nameOf(pr.chain[0]) : null, refs: pr.chain.length ? [nameOf(pr.chain[0])] : [] }
        if (customPropName('--' + partBase.name) == null) { sk(partPath, INVALID_TOKEN_NAME, `the name dna would record, ${show(partBase.name)}, is not one the identity can carry — not read`); continue }
        add(want === 'dimension' ? { ...partBase, axis: 'type', px: v.px } : { ...partBase, axis: 'fonts', family: v.family })
      }
      return
    }
    if (type === 'fontFamily') {
      const v = dtcgFontFamily(r.value)
      if (v.error) { sk(at, INVALID_TOKEN_VALUE, v.error); return }
      add({ ...base, axis: 'fonts', family: v.family })
      return
    }
    // color / dimension / number: the axis, by `tokenAxes` first, then the name rule
    const entry = tokenAxesEntryFor(e.path, tokenAxes)
    if (entry) matchedAxes.add(entry)
    // #407 — a root-level path that reaches the `tokenAxes` step: what a glob over it would touch
    const rootAt = e.path.includes('.') ? null : { path: e.path, outcome: null }
    if (rootAt) out.rootLevel.push(rootAt)
    if (type === 'color') {
      if (entry && entry.axis !== 'palette') { sk(at, AXIS_MISMATCH, `"tokenAxes" entry ${entry.index + 1} (${show(entry.path)}) puts this colour token on ${entry.axis}, which holds sizes — not recorded`); return }
      const v = dtcgColor(r.value)
      if (v.error) { sk(at, INVALID_TOKEN_VALUE, v.error); return }
      add({ ...base, axis: 'palette', value: r.chain.length ? `{${r.chain[0]}}` : v.value, resolves: v.value })
      return
    }
    const v = type === 'dimension' ? dtcgDimension(r.value) : dtcgNumber(r.value)
    if (v.error) { sk(at, INVALID_TOKEN_VALUE, v.error); return }
    if (entry?.axis === 'palette') { sk(at, AXIS_MISMATCH, `"tokenAxes" entry ${entry.index + 1} (${show(entry.path)}) puts this ${type} token on palette, which holds colours — not recorded`); return }
    const axis = entry?.axis ?? routeLengthByName(e.name)
    const valueText = `${shown}${shown !== String(v.px) && shown !== `"${v.px}px"` ? ` (${v.px}px)` : ''}`
    if (!axis) {
      const hint = tokenAxesHint(e.path)
      const reason = type === 'dimension' ? UNMAPPED_DIMENSION : UNMAPPED_NUMBER
      const detailOf = (h) => `${valueText} — its name ${e.name} says neither spacing, radius nor type (dna routes names starting font-size-, spacing-, radius- or border-radius-), so it is on no axis; to place it, ${h}`
      out.skips.push({ file: `${e.file} ${at}`, reason, detail: detailOf(hint), group: hint, brief: valueText, ...(rootAt ? { rootAt: { path: e.path, file: e.file }, detailOf } : {}) })
      if (rootAt) rootAt.outcome = reason
      return
    }
    // a negative size is no step of a scale: dna reads spacing by magnitude (#281) and records
    // no negative step, and a radius or type size is never negative
    if (v.px < 0) { sk(at, NEGATIVE_DIMENSION, `${valueText} — a negative ${axis === 'spacing' ? 'spacing value is no step of the scale (dna reads spacing by its magnitude and records no negative step)' : `${axis} size is no step of a scale`}; not recorded`); return }
    add({ ...base, axis, px: v.px })
  }
  // A name a recorded token already holds: the same value is one entry (the first), noted;
  // another value is a `conflicting-token-value`, and the first is kept — never both.
  const addToken = (t) => {
    const held = names.get(t.name)
    if (!held) { names.set(t.name, t); tokens.push(t); return }
    if (tokenValueKey(held) === tokenValueKey(t)) { alsoDeclared.push({ name: t.name, recorded: { kind: 'dtcg', path: held.path, file: held.file }, also: { kind: 'dtcg', path: t.path, file: t.file } }); return }
    skips.push({ file: `${t.file} ${t.path}`, reason: CONFLICTING_TOKEN_VALUE, detail: `${t.name} is ${tokenValueText(held)} as DTCG token ${held.path} in ${held.file}, and ${tokenValueText(t)} here — the first (in tokenSources order) is recorded, this value is not; make the two agree or rename one` })
  }
  // Each path is read from its first ACCEPTED declaration (one that gives a record). A
  // rejected declaration (no `$type`, an invalid value) never wins first-wins and is never
  // compared: a later valid one is recorded. Choosing that can change what an alias resolves
  // to, so the choice is settled first (resolution re-run until no path changes).
  const accepted = (out) => out.tokens.length > 0
  let results
  for (let round = 0; round < 10; round++) {
    resolving.clear()
    results = new Map()
    for (const [p, list] of decls) {
      results.set(p, list.map((rec) => {
        const out = { tokens: [], skips: [], rootLevel: [] }
        evaluate(rec, rec === raw.get(p) ? resolveToken(p) : resolveRaw(rec.node.$value, rec, [p], rec.type), out)
        return { rec, out }
      }))
    }
    let changed = false
    for (const [p, rs] of results) {
      const first = rs.find((x) => accepted(x.out))
      if (first && first.rec !== raw.get(p)) { raw.set(p, first.rec); changed = true }
    }
    if (!changed) break
  }
  // #328 — MODE PAIRS. Two files that declare exactly the same set of accepted token paths,
  // at least 2 of them, with at least one value different, are two modes of one set of tokens
  // (a theme exported once per mode), not hundreds of conflicts. A file that declares only
  // some of another's paths (a brand override) is not a mode: its tokens stay per-token
  // conflicts. The base is the one first in tokenSources order — the one the per-path rule
  // above already records from; a shared path is not a conflict and not an "also declared"
  // line, it is counted on the pair.
  // The other file's values are in no identity entry, as the value of a custom property's
  // definition `tokenScopes` did not choose is in none.
  const valueOf = new Map() // file → Map(path → what it gives)
  for (const [p, rs] of results) for (const x of rs) {
    if (!accepted(x.out)) continue
    const m = valueOf.get(x.rec.file) ?? new Map()
    valueOf.set(x.rec.file, m)
    if (!m.has(p)) m.set(p, x.out.tokens.map((t) => `${t.name}=${tokenValueKey(t)}`).join('|'))
  }
  const modes = []
  const paired = new Set()
  const order = files.map((f) => f.file).filter((f) => valueOf.has(f))
  order.forEach((a, i) => order.slice(i + 1).forEach((b) => {
    const A = valueOf.get(a), B = valueOf.get(b)
    const shared = [...A.keys()].filter((k) => B.has(k))
    if (shared.length < 2 || shared.length !== A.size || shared.length !== B.size) return // the SAME path set
    const differing = shared.filter((k) => A.get(k) !== B.get(k)).length
    if (!differing) return
    modes.push({ base: a, other: b, shared: shared.length, differing, baseOnly: A.size - shared.length, otherOnly: B.size - shared.length })
    paired.add(`${a}\n${b}`)
  }))
  for (const [p, rs] of results) {
    const keptAt = rs.findIndex((x) => accepted(x.out))
    const kept = keptAt === -1 ? null : rs[keptAt]
    // rejected declarations: their skips, once per (reason, token, value) — the same rejected
    // value in a second file adds that file to the first skip, never a second count
    const rejectedSeen = new Map()
    const reportRejected = ({ rec, out }) => {
      for (const x of out.skips) {
        const tok = x.file.slice(rec.file.length + 1)
        const key = `${x.reason}\n${tok}\n${show(rec.node.$value)}`
        const seen = rejectedSeen.get(key)
        if (seen) { seen.alsoIn.push(rec.file); seen.detail = `${seen.base} (declared again, with the same value, in ${seen.alsoIn.join(', ')})`; continue }
        const copy = { ...x }
        rejectedSeen.set(key, Object.assign(copy, { base: copy.detail, alsoIn: [] }))
        skips.push(copy)
      }
    }
    rs.forEach((x, i) => {
      if (x === kept) { skips.push(...x.out.skips); x.out.tokens.forEach(addToken); return }
      if (!accepted(x.out)) { reportRejected(x); return }
      if (i < keptAt) return // (cannot happen: the first accepted is kept)
      if (paired.has(`${kept.rec.file}\n${x.rec.file}`)) return // another mode: counted on its pair
      // a later accepted declaration of the same path: the same value is one entry, noted;
      // another value is a conflict, the first kept
      const same = x.out.tokens.length === kept.out.tokens.length && x.out.tokens.every((t, k) => t.name === kept.out.tokens[k].name && tokenValueKey(t) === tokenValueKey(kept.out.tokens[k]))
      if (same) alsoDeclared.push({ name: x.rec.name, recorded: { kind: 'dtcg', path: kept.rec.path, file: kept.rec.file }, also: { kind: 'dtcg', path: x.rec.path, file: x.rec.file } })
      else skips.push({ file: `${x.rec.file} ${p}`, reason: CONFLICTING_TOKEN_VALUE, detail: `${p} is declared in ${kept.rec.file} as ${show(kept.rec.node.$value)} and here as ${show(x.rec.node.$value)} — the first (in tokenSources order) is recorded, this one is not; make the two agree or remove one` })
    })
  }
  // #407 — the size tokens at the ROOT of a file that are on no axis: one hint per file and
  // reason (they have no parent path to give, so each used to be a line of its own). Every
  // root-level path any declaration took to the `tokenAxes` step, and what became of it:
  const rootOutcomes = new Map()
  for (const rs of results.values()) for (const x of rs) for (const r of x.out.rootLevel) rootOutcomes.set(r.path, [...(rootOutcomes.get(r.path) ?? []), r.outcome])
  const rootGroups = new Map()
  for (const x of skips) if (x.rootAt) { const k = `${x.rootAt.file}\n${x.reason}`; rootGroups.set(k, [...(rootGroups.get(k) ?? []), x]) }
  for (const list of rootGroups.values()) {
    if (list.length < 2) continue
    const mine = new Set(list.map((x) => x.rootAt.path))
    const others = [...rootOutcomes].filter(([p, outs]) => !mine.has(p) && outs.some((o) => o !== list[0].reason)).map(([p]) => p).sort()
    const hint = rootTokenAxesHint([...mine], others)
    for (const x of list) {
      x.group = hint
      x.detail = x.detailOf(hint)
      // (a rejected value declared again in other files keeps what said so)
      if (x.alsoIn?.length) x.detail = `${x.detail} (declared again, with the same value, in ${x.alsoIn.join(', ')})`
    }
  }
  // the bookkeeping fields of a merged skip are not part of the record
  for (const x of skips) { delete x.base; delete x.alsoIn; delete x.rootAt; delete x.detailOf }
  const unmatched = tokenAxes.entries.filter((x) => !matchedAxes.has(x)).map((x) => x.text)
  return { tokens, skips, alsoDeclared, modes, files: fileReport, tokenAxes: { ...tokenAxes, unmatched } }
}

/** #328 — the order the token files are read in, which decides which declaration of a path
 *  is the one recorded: `tokenSources` order — the entries in the order the config lists them,
 *  the files one glob matches in path order — each file once, at its first entry. A file not
 *  matched by `cfg.tokenSources` (a caller passing files directly) comes after, in path order. */
function tokenSourceOrder(absFiles, root, cfg) {
  const want = new Set(absFiles)
  const out = []
  const seen = new Set()
  // #385 — the path order is the one every reader uses (core/path-order.mjs): `expandGlobs`
  // returns the files of one pattern in it, and the leftovers are put in it here
  for (const pat of Array.isArray(cfg?.tokenSources) ? cfg.tokenSources : []) {
    if (typeof pat !== 'string') continue
    for (const f of expandGlobs([pat], root)) if (want.has(f) && !seen.has(f)) { seen.add(f); out.push(f) }
  }
  for (const f of sortByProjectPath([...want].filter((x) => !seen.has(x)), root)) { seen.add(f); out.push(f) }
  return out
}

/** Skip records that are about a whole file (not one token). */
export function dtcgFileSkips(dtcg) {
  return (dtcg?.skips ?? []).filter((s) => DTCG_FILE_REASONS.has(s.reason))
}
