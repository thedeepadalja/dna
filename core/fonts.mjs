/**
 * Font families (#284) — the ONE reading of "which family does this value name".
 *
 * `dna start` records the families a codebase uses in the identity's `fonts` block and
 * `dna check`'s `font-family-allowlist` flags a family outside it. Both ask the functions
 * here, over the same IR items (the style dialects make them, `kind: 'fontFamily'`: core/css-values.mjs
 * `fontItem`, core/dialect-tailwind.mjs, core/dialect-next-font.mjs), so
 * the two cannot disagree about what a font usage is (design-law test 4). Everything in
 * this file works on a VALUE a parser has already pulled out — a declaration's value, a
 * string literal's text, the inside of an arbitrary class — never on source text.
 *
 * WHAT A FAMILY IS. A name, compared case-insensitively with its quotes stripped and its
 * whitespace collapsed (`fontKey`); the identity keeps the spelling first seen. The
 * generic keywords, the system aliases and the CSS-wide keywords (`GENERIC_FAMILIES`) are
 * never families, quoted or not.
 *
 * PRIMARY FAMILY ONLY. Of a stack, the family that counts is the FIRST name that is not
 * generic. Later names are fallbacks: never recorded, never flagged. A stack with no such
 * name contributes nothing.
 *
 * `var(--x)` is resolved through the custom property's declaration in the token sources
 * (`model.fontProps`, built by `buildModel` in core/model.mjs — the definition
 * `tokenScopes.prefer` chooses, else the last declared). The family then belongs to that DECLARATION, which is where it
 * is written: the reference is never a finding. A reference dna cannot resolve (declared
 * nowhere in the token sources, set at runtime, a cycle) contributes nothing, and neither
 * does anything behind it in the stack: with the first entry unknown, which family is
 * primary is unknown.
 *
 * NOT READ, never guessed: a SCSS `$variable` or LESS `@variable`, preprocessor
 * interpolation, any function other than `var()` (`theme()`, `env()`, `map-get()`). A
 * stack whose primary position holds one of these contributes nothing — and, #443, it is
 * not silent: `dna check` names it as a `font-primary-unread` value skip
 * (`unreadPrimaryEntry`). Its fallbacks are still not judged: which family is primary is
 * unknown, and judging the second entry as if it were would be a guess.
 */
import { customPropName, wholeVarRefName } from './custom-props.mjs'
import { stripCssComments } from './color-forms.mjs'

/** Never a family (compared lowercased). */
export const GENERIC_FAMILIES = new Set([
  'serif', 'sans-serif', 'monospace', 'cursive', 'fantasy', 'system-ui', 'ui-serif', 'ui-sans-serif',
  'ui-monospace', 'ui-rounded', 'emoji', 'math', 'fangsong', '-apple-system', 'blinkmacsystemfont',
  'inherit', 'initial', 'unset', 'revert', 'revert-layer',
])

/** The comparison key of a family name: whitespace collapsed, lowercased. */
export const fontKey = (name) => String(name).replace(/\s+/g, ' ').trim().toLowerCase()

/** The identity key `dna start` writes a family under: `Alpha Sans` → `alpha-sans`. Only
 *  the characters an identity key can hold (core/custom-props.mjs); `font` when nothing
 *  is left. */
export function fontEntryName(family) {
  const slug = fontKey(family).replace(/\s/g, '-').replace(/[^a-z0-9_\u0080-￿-]/g, '').replace(/^-+/, '')
  return slug && customPropName(`--${slug}`) != null ? slug : 'font'
}

// `value` cut at each top-level `sep` (a character test), outside quotes and parentheses.
// `null` when a quote or a parenthesis is left open: not a value dna can read.
function splitTopLevel(value, isSep) {
  const parts = []
  let cur = '', depth = 0, quote = null, start = 0
  for (let i = 0; i < value.length; i++) {
    const ch = value[i]
    if (ch === '\\') { cur += ch + (value[i + 1] ?? ''); i++; continue }
    if (quote) { cur += ch; if (ch === quote) quote = null; continue }
    if (ch === '"' || ch === "'") { quote = ch; cur += ch; continue }
    if (ch === '(') depth++
    else if (ch === ')') { depth--; if (depth < 0) return null }
    if (depth === 0 && isSep(ch)) { parts.push({ text: cur, start }); cur = ''; start = i + 1; continue }
    cur += ch
  }
  if (quote || depth !== 0) return null
  parts.push({ text: cur, start })
  return parts
}

// CSS escapes in a name: `\` + 1–6 hex digits (+ one optional space) is that code point,
// `\` + any other character is the character.
const unescapeCss = (s) => s.replace(/\\([0-9a-f]{1,6})\s?|\\([\s\S])/gi, (_, hex, ch) => {
  if (hex == null) return ch
  const cp = parseInt(hex, 16)
  return cp > 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '�'
})
// One word of an unquoted family name: a CSS identifier (escapes allowed).
const IDENT_RE = /^-?(?:[A-Za-z_]|[^\u0000-\u007f]|\\[\s\S])(?:[\w-]|[^\u0000-\u007f]|\\[\s\S])*$/

const named = (name) => {
  const clean = name.replace(/\s+/g, ' ').trim()
  if (!clean) return { type: 'unknown' }
  return GENERIC_FAMILIES.has(clean.toLowerCase()) ? { type: 'generic', name: clean } : { type: 'family', name: clean }
}

/** #606 — `s` without a trailing `!important` (any case, with any whitespace around the `!`): what
 *  `s.replace(/\s*!\s*important$/i, '')` gives, in linear time (that pattern re-scanned a long run
 *  of whitespace from each of its positions: quadratic). */
export function withoutImportant(s) {
  if (s.length < 10 || !/important$/i.test(s.slice(-9))) return s
  let j = s.length - 9
  while (j > 0 && /\s/.test(s[j - 1])) j--
  if (j === 0 || s[j - 1] !== '!') return s
  j--
  while (j > 0 && /\s/.test(s[j - 1])) j--
  return s.slice(0, j)
}

/**
 * A font-family list, read: `{ items, known }`, or `null` when `value` is not one (an
 * unterminated quote or parenthesis, an empty entry, nothing at all).
 *
 * Each comma-separated entry is one item, in order:
 *   `{ type: 'family', name }`   a quoted string (commas, escapes and all: `"Alpha, Sans"`
 *                                is one name), or unquoted identifiers joined by single
 *                                spaces (`Alpha   Sans` is `Alpha Sans`)
 *   `{ type: 'generic', name }`  one of `GENERIC_FAMILIES`
 *   `{ type: 'var', name }`      `var(--name)` / `var(--name, fallback)`; the fallback is
 *                                not read (one holding parentheses of its own, such as a
 *                                nested `var()`, makes the item `unknown`)
 *   `{ type: 'unknown' }`        anything else: a `$var` / `@var`, a number, a length,
 *                                another function
 * `known` is whether no item is `unknown`. A trailing `!important` is not part of the list.
 */
export function fontStack(value) {
  // #396: a CSS comment is not part of a family or of a `var()` name. Each is blanked to spaces of
  // its own length, not removed: `Alpha/**/Sans` is "Alpha Sans" in CSS, never "AlphaSans". A
  // quoted string and a `url()` keep their text.
  const s = withoutImportant(stripCssComments(String(value ?? ''), { keepLength: true }).trim())
  const parts = splitTopLevel(s, (ch) => ch === ',')
  if (!parts) return null
  const items = []
  for (const part of parts) {
    const t = part.text.trim()
    if (!t) return null
    const q = t[0]
    if (q === '"' || q === "'") {
      // one whole quoted string: the first unescaped closing quote is the entry's last character
      let end = 1
      while (end < t.length && t[end] !== q) end += t[end] === '\\' ? 2 : 1
      items.push(end === t.length - 1 ? named(unescapeCss(t.slice(1, -1))) : { type: 'unknown' })
      continue
    }
    // `var(--name)` / `var(--name, fallback)`, by the one custom-property name rule
    // (core/custom-props.mjs); any other function is not read
    if (t.includes('(')) { const name = wholeVarRefName(t); items.push(name != null ? { type: 'var', name } : { type: 'unknown' }); continue }
    const words = splitTopLevel(t, (ch) => /\s/.test(ch))?.map((w) => w.text).filter(Boolean) ?? []
    items.push(words.length && words.every((w) => IDENT_RE.test(w)) ? named(words.map(unescapeCss).join(' ')) : { type: 'unknown' })
  }
  return { items, known: items.every((i) => i.type !== 'unknown') }
}

// The `font` shorthand: `[style variant weight stretch] size[/line-height] family-list`.
const SYSTEM_FONTS = new Set(['caption', 'icon', 'menu', 'message-box', 'small-caption', 'status-bar'])
const SIZE_KEYWORDS = new Set(['xx-small', 'x-small', 'small', 'medium', 'large', 'x-large', 'xx-large', 'xxx-large', 'larger', 'smaller'])
const SIZE_RE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[a-z]+|%)$/i // a number WITH a unit: a bare number is a weight
const SIZE_FN_RE = /^(?:calc|clamp|min|max)\(/i

/** The family list of a `font` shorthand value — the text after the size (and the
 *  line-height, `12px/1.5` or `12px / 1.5`) — or `null` when the value has none dna can
 *  locate: a system font (`caption`, `menu`, …), a CSS-wide keyword, or a value with no
 *  recognisable size (a `var()` where the size would be is not guessed at). */
export function fontShorthandFamily(value) {
  // #443: a CSS comment is blanked to spaces of its own length first, as `fontStack` does (#396),
  // so `12px/*c*/Other, serif` is size `12px` then the list `Other, serif`, never a line-height.
  // A quoted string and a `url()` keep their text.
  const s = withoutImportant(stripCssComments(String(value ?? ''), { keepLength: true }).trim())
  const toks = splitTopLevel(s, (ch) => /\s/.test(ch))?.filter((t) => t.text !== '')
  if (!toks?.length) return null
  if (toks.length === 1 && (SYSTEM_FONTS.has(toks[0].text.toLowerCase()) || GENERIC_FAMILIES.has(toks[0].text.toLowerCase()))) return null
  for (let i = 0; i < toks.length; i++) {
    const [size, ...lh] = splitTopLevel(toks[i].text, (ch) => ch === '/').map((p) => p.text)
    if (!(SIZE_RE.test(size) || SIZE_KEYWORDS.has(size.toLowerCase()) || SIZE_FN_RE.test(size))) {
      if (toks[i].text.includes(',')) return null // already inside a list: no size came first
      continue
    }
    let next = i + 1
    if (lh.length && lh[lh.length - 1] === '') next++ // `12px/ 1.5`
    else if (toks[next]?.text === '/') next += 2 // `12px / 1.5`
    else if (toks[next]?.text.startsWith('/')) next++ // `12px /1.5`
    return toks[next] ? s.slice(toks[next].start) : null
  }
  return null
}

/** An arbitrary Tailwind `font-[…]` value (the text between the brackets, underscores
 *  decoded to spaces by the caller) as a family list, or `null`. `font-[…]` is also how a
 *  WEIGHT is written (`font-[600]`, `font-[var(--w)]`), so only the two evident forms are
 *  a family: a value that starts with a quote (`font-['Alpha_Sans']`), and one carrying
 *  Tailwind's own `family-name:` type hint. */
export function arbitraryFontFamily(inner) {
  const s = String(inner).trim()
  const hinted = /^family-name:/i.test(s)
  const list = hinted ? s.slice('family-name:'.length) : s
  return hinted || /^["']/.test(list) ? list : null
}

/** A `next/font/google` named import as the family it loads: `DM_Mono` → `DM Mono`. */
export const nextFontFamily = (importedName) => String(importedName).replace(/_/g, ' ')

/** One Tailwind `theme.fontFamily` value as a stack: a string (a list), an array of names
 *  (each element itself a list), or `[names, { fontFeatureSettings }]`. `null` when it is
 *  none of those, or any part is not a font list. */
export function themeFontStack(value) {
  let v = value
  if (Array.isArray(v) && v.length === 2 && v[1] !== null && typeof v[1] === 'object' && !Array.isArray(v[1])) v = v[0]
  const parts = typeof v === 'string' ? [v] : Array.isArray(v) && v.every((x) => typeof x === 'string') ? v : null
  if (!parts?.length) return null
  const items = []
  for (const p of parts) { const st = fontStack(p); if (!st) return null; items.push(...st.items) }
  return { items, known: items.every((i) => i.type !== 'unknown') }
}

/**
 * The primary family of a stack (module comment). `props` is the custom-property table
 * (`model.fontProps`): name → `{ stack, … }`.
 *   `null`                 unknown: an unresolvable `var()` or an unread item came first
 *   `{ family: null }`     read in full, and it names no family (generics only)
 *   `{ family }`           the family, written in this stack itself
 *   `{ family, via }`      the family, written in the declaration of custom property `via`
 * `reached`, when given, collects every custom property the walk resolved through — one
 * whose own stack could be read to its end or to a family, not one that led to an unknown.
 */
export function primaryFamily(stack, props, seen = new Set(), reached) {
  for (const it of stack?.items ?? []) {
    if (it.type === 'generic') continue
    if (it.type === 'family') return { family: it.name }
    if (it.type !== 'var' || seen.has(it.name) || !props?.has(it.name)) return null
    const r = primaryFamily(props.get(it.name).stack, props, new Set([...seen, it.name]), reached)
    if (r === null) return null
    reached?.add(it.name)
    if (r.family != null) return { family: r.family, via: r.via ?? it.name }
  }
  return { family: null }
}

/**
 * #443 — why `primaryFamily` answered `null`, when the reason is an entry dna does not READ
 * (`{ type: 'unknown' }`: a `$variable`, an `@variable`, a token that is not a family name,
 * a function other than `var()`) in the primary position — directly, or at the head of the
 * declaration of a custom property the walk resolved through. → `{ via }` (`via` the
 * property whose declaration holds it, or `null` when it is in this stack itself), else
 * `null`: the stack names a family, names none, or stops on a `var()` dna cannot resolve
 * (declared in no token source, or a cycle), which keeps its documented reading.
 * The walk is `primaryFamily`'s, step for step, so the two cannot disagree.
 */
export function unreadPrimaryEntry(stack, props, seen = new Set()) {
  for (const it of stack?.items ?? []) {
    if (it.type === 'generic') continue
    if (it.type === 'family') return null
    if (it.type === 'unknown') return { via: null }
    if (seen.has(it.name) || !props?.has(it.name)) return null
    const sub = props.get(it.name).stack
    const r = primaryFamily(sub, props, new Set([...seen, it.name]))
    if (r === null) { const u = unreadPrimaryEntry(sub, props, new Set([...seen, it.name])); return u ? { via: u.via ?? it.name } : null }
    if (r.family != null) return null
  }
  return null
}

/**
 * Which custom properties ARE font stacks: the ones a `font-family` / `font` declaration,
 * a style object, a class or the theme reaches on the way to its primary family — never
 * one that merely looks like a list. `items` are the `fontFamily` IR items of every
 * scanned file, `themeStacks` the theme's (`model.themeFontStacks`).
 * → `{ families, reached }`: `families` maps a custom property to the family its own
 *   declaration writes; `reached` is every property a walk resolved through, those
 *   included (an alias such as `--font-mono: var(--font-code), monospace` is a font stack
 *   that writes no family itself). A property whose stack starts with a `var()` dna cannot
 *   resolve is in neither: what it names is unknown.
 */
export function fontStackProps(items, themeStacks, props) {
  const families = new Map(), reached = new Set()
  for (const stack of [...items.map((i) => i.stack), ...(themeStacks ?? []).map((t) => t.stack)]) {
    const r = primaryFamily(stack, props, new Set(), reached)
    if (r?.via != null && !families.has(r.via)) families.set(r.via, r.family)
  }
  return { families, reached }
}

/** The IR item for a custom property that is a font stack, at its declaration: what
 *  `dna check` judges and `dna start` records as declared. */
export function fontPropItem(name, family, def) {
  return { file: def.file, line: def.line, kind: 'fontFamily', source: 'custom-property', raw: `--${name}: ${def.value}`, family, declared: true, origin: 'decl', isToken: false, isLiteral: true }
}
