/**
 * Issue #586 — how the value of a CSS declaration is read, shared by the two style dialects whose
 * material is a declaration: CSS declarations in a stylesheet (core/dialect-css.mjs) and inline
 * style objects in JS/TS (core/dialect-style-object.mjs). One reading, so the two cannot disagree
 * about what a value holds. Moved here unchanged from core/readers.mjs.
 *
 * `classifyStyleValue(prop, value, ctx, scanColours, shown, cssComments)` → the items of one
 * declaration (`prop` camelCase), or null. An item is what the rules judge once bound:
 *   { file, line, origin:'decl', kind:'color'|'spacing'|'fontSize'|'radius'|'ref'|'fontFamily',
 *     raw, px?, hex?, token?, family?, isToken, isLiteral }
 *   kind 'ref' = a token reference (for ghost-tokens usage counting).
 *   kind 'fontFamily' (#284) = a font usage: { stack, source } — see `fontItem` below.
 * Also the one splitter `dna check` and `dna start` share (`isSpacingProp`, `spacingLengths`,
 * `radiusValues`). Knows no file type and no framework.
 */
import { toPx, normColor } from './style-syntax.mjs'
// Issue #175 — one shared colour-form vocabulary (hex, rgb/rgba, hsl/hsla, hwb, oklch,
// oklab, lch, lab, color), so the checker and the extractor cannot recognize different sets.
import { EMBEDDED_COLOR_RE, isColorForm, isRelativeColorSyntax, relativeColorOriginToken, RELATIVE_COLOR_REASON, colorExpressionRanges, literalColorMatches, inColorExpression, colorLiteralOccurrences, relativeColorOccurrences, relativeColorRangesOf, isGradientFnName, stripCssComments } from './color-forms.mjs'
// Issue #262 — a `var(--name)` reference is matched with the ONE custom-property name rule
// (core/custom-props.mjs), the same one the token model's `varDefs` and `dna start` use.
import { customPropName, firstStrictVarRefName } from './custom-props.mjs'

export const STYLE_PROP = { color: 'color', background: 'color', backgroundColor: 'color', backgroundImage: 'color', borderColor: 'color', fill: 'color', stroke: 'color', border: 'color', boxShadow: 'color', padding: 'spacing', margin: 'spacing', gap: 'spacing', rowGap: 'spacing', columnGap: 'spacing', inset: 'spacing', fontSize: 'fontSize', borderRadius: 'radius' }
// `border`/`boxShadow` are shorthands: the color is one component among several
// space-separated (border: width style color) or comma-separated (box-shadow: multiple
// shadows, each offset/blur/spread/color) values, unlike the single-value color props
// above. Extract just the embedded color token (hex, or an rgb/rgba/hsl/hsla(...) call —
// matched non-anchored, un-`^`-anchored, since it's not necessarily the first token) so
// widths/style keywords/shadow offsets are never mistaken for a color.
const SHORTHAND_COLOR_PROPS = new Set(['border', 'boxShadow'])

// `box-shadow` alone (never `border`) can hold multiple comma-separated shadows, each
// with its own embedded color — `0 2px 4px rgba(0,0,0,.1), inset 0 1px 0 red`. Splitting
// naively on ',' would also split *inside* an rgba()/hsla() call's own argument list, so
// `splitTopLevelAt` tracks paren depth and only treats a separator at depth 0 as one —
// for any separator, keeping each part's offset in
// `value` (issue #242) so a token found structurally can be tested against
// `colorExpressionRanges` by position. Issue #229 splits on whitespace with it too: one
// gradient argument (`#181b19 50%`, `rgb(0 0 0 / .5) 10% 20%`, `to right`) into its
// top-level tokens without breaking a colour function's own space-separated arguments
// apart. `keepEmpty`: comma splitting keeps empty parts (as it always has); whitespace
// splitting drops them.
function splitTopLevelAt(value, isSep, keepEmpty) {
  const parts = []
  let depth = 0
  let current = ''
  let start = 0
  for (let i = 0; i < value.length; i++) {
    const ch = value[i]
    if (ch === '(') depth++
    else if (ch === ')') depth--
    if (isSep(ch) && depth === 0) {
      if (keepEmpty || current) parts.push({ text: current, start })
      current = ''
      start = i + 1
    } else current += ch
  }
  if (keepEmpty || current) parts.push({ text: current, start })
  return parts
}

// Issue #281 — the ONE reading of a spacing declaration, shared by `dna check`
// (`classifyByKind` below) and `dna start`'s observed-spacing scan, so the two cannot
// disagree about which property is spacing or which lengths a value holds (design-law
// test 4). Before this the checker read a spacing value only when the WHOLE value was one
// length — `padding: 13px 15px` produced no IR item and was never linted — while start
// split the value on whitespace with a matcher of its own and observed both numbers.
//
// `styleKind` is the property test `classifyStyleValue` has always applied (now also
// `inset` and its logical forms, which start already observed and the checker did not
// read): a name in `STYLE_PROP`, or one containing `color` / `padding` / `margin` / `gap`
// / `inset` — the per-side and logical longhands, `scroll-padding`, `grid-gap`, an SCSS
// `$card-padding`. `prop` is camelCase, as `STYLE_PROP` is keyed.
const styleKind = (prop) => STYLE_PROP[prop] || (/color/i.test(prop) ? 'color' : /padding|margin|gap|inset/i.test(prop) ? 'spacing' : null)
/** Is `prop` (as written in a stylesheet, kebab-case) a spacing property to `dna check`? */
export function isSpacingProp(prop) {
  return styleKind(camel(String(prop))) === 'spacing'
}
/** Every length in a spacing value, each on its own: the top-level, whitespace-separated
 *  tokens that ARE a length (`toPx`: px / rem / pt / unitless, negatives included; an `em`
 *  token is not one — #291 — so `0.5em 13px` holds the one length `13px`).
 *  `tokens` is how many top-level tokens the value has, so a caller can tell `13px` from
 *  `13px auto`. Everything else produces nothing: `auto`, a percentage, a keyword, a
 *  `$var` / `@var`, and any function — `var()`, `calc()`, `min()`, `max()`, `clamp()` are
 *  one token each and their contents are NOT read (a number inside `calc()` may be a
 *  multiplier, and an offset such as `calc(100% - 57px)` is layout arithmetic, not a
 *  spacing step). A value holding a bare arithmetic operator (`$gutter * 2`, `13px + 2`)
 *  is a preprocessor expression whose result is not written in the source: no length is
 *  read from it at all. A trailing `!important` (kept in a JS/TS style string; postcss
 *  has already removed it from a declaration) is not a token. */
export function spacingLengths(value) {
  const toks = splitTopLevelAt(String(value).trim().replace(/\s*!\s*important$/i, ''), (ch) => /\s/.test(ch), false)
  if (toks.some((t) => /^[-+*/%]$/.test(t.text))) return { tokens: toks.length, lengths: [] }
  const lengths = []
  for (const t of toks) { const px = toPx(t.text); if (px != null) lengths.push({ text: t.text, px }) }
  return { tokens: toks.length, lengths }
}

/** Issue #291 — every value of a `border-radius` declaration, each on its own: the
 *  top-level tokens between whitespace and the `/` that separates the horizontal radii
 *  from the vertical ones (`4px 13px`, `4px / 13px`, `50% 4px`). A length (`toPx`) is
 *  `{ text, px }`, a percentage `{ text, px: null, pct }`; a keyword, a `$var` / `@var`
 *  and any function are a token that holds no value, as in `spacingLengths`. Read as
 *  nothing at all: a value holding a bare `+` / `-` / `*` / `%`, and one where `/` sits
 *  beside a preprocessor variable (`$r / 2`) — an expression whose result is not written
 *  in the source. The ONE reading `dna check` and `dna start` both make. */
export function radiusValues(value) {
  const text = String(value).trim().replace(/\s*!\s*important$/i, '')
  const slash = splitTopLevelAt(text, (ch) => ch === '/', true).length > 1
  const toks = splitTopLevelAt(text, (ch) => /\s/.test(ch) || ch === '/', false)
  if (toks.some((t) => /^[-+*%]$/.test(t.text)) || (slash && toks.some((t) => /^[$@]/.test(t.text)))) return { tokens: toks.length, values: [] }
  const values = []
  for (const t of toks) {
    const px = toPx(t.text)
    if (px != null) { values.push({ text: t.text, px }); continue }
    const pct = /^([\d.]+)%$/.exec(t.text)
    if (pct) values.push({ text: t.text, px: null, pct: parseFloat(pct[1]) })
  }
  return { tokens: toks.length, values }
}

// Issue #229 — gradient colour stops. `linear-gradient(160deg, #3a3e3b, #181b19 50%)`
// is not a whole-value colour, so it used to produce no IR item at all and its stops went
// unlinted — while `dna start`'s observed scan counted those very stops as usage (design-
// law test 4: two extractors disagreeing about what is a source). The gradient functions
// are located STRUCTURALLY — walking the declaration value once, paren-depth aware and
// quote-aware, recording each top-level `name(...)` call with its balanced body — never by
// a regex over the raw value. An unbalanced call (an unterminated `linear-gradient(`) is
// not a gradient dna can read, so it yields nothing rather than a guessed stop.
const GRADIENT_FN = /^(?:repeating-)?(?:linear|radial|conic)-gradient$/i
function topLevelCalls(value) {
  const calls = []
  let depth = 0, name = '', start = -1, callName = null, quote = null
  for (let i = 0; i < value.length; i++) {
    const ch = value[i]
    if (quote) { if (ch === '\\') i++; else if (ch === quote) quote = null; continue }
    if (ch === '"' || ch === "'") { quote = ch; name = ''; continue }
    if (ch === '(') {
      if (depth === 0) { callName = name; start = i + 1 }
      depth++
      name = ''
      continue
    }
    if (ch === ')') {
      depth--
      if (depth < 0) return null
      if (depth === 0) { calls.push({ name: callName, body: value.slice(start, i), start }); callName = null }
      name = ''
      continue
    }
    if (depth === 0) name = /[\w-]/.test(ch) ? name + ch : ''
  }
  return depth === 0 ? calls : null
}

// Issue #284 — font usages, the forms the dialects read (each is one `fontFamily` IR item
// carrying the parsed stack; which family it names, and whether a `var()` in it resolves,
// is `primaryFamily`'s to say — core/fonts.mjs):
//   font-family         a `font-family` declaration in a stylesheet
//   font                a `font` shorthand declaration (the list after the size)
//   font-face           `font-family` inside `@font-face` — a declared family
//   style-object        `fontFamily: '…'` in a JS/TS object literal (a string literal)
//   class               an arbitrary `font-['Name']` / `font-[family-name:…]` class
//   next/font           a named import from `next/font/google` (`DM_Mono` → `DM Mono`)
// Emitted ONLY when the reader is asked to (`opts.fonts`, from `model.readFonts`: the identity
// has a `fonts` block, or `dna start` is extracting one), so a project without the block produces exactly the
// items it always did. A value that is not a font list produces no item.
export const fontItem = (ctx, source, stack, raw, extra = {}) => ({ ...ctx, kind: 'fontFamily', source, stack, raw, isToken: false, isLiteral: true, ...extra })

/** Issue #247 — what an extra colour literal's IR item says about where it sat, so a
 *  finding names the literal and its position, not just the whole declaration. */
// Issue #263 — ONE rule: the label is the literal's INNERMOST enclosing construct. It used
// to be "a gradient anywhere above it wins", so the fallback in
// `linear-gradient(var(--a, #fff), …)` and the argument in `linear-gradient(color-mix(in
// srgb, #abc 40%, white), …)` were both called a gradient stop, which neither is. A bare
// parenthesised group (a SCSS map) is not a construct with a name and is looked through;
// `from()` / `to()` / `color-stop()` directly inside the legacy `-webkit-gradient()` ARE
// that gradient's stops, so they read as one.
function occurrenceLabel(occ) {
  const fns = occ.fns.filter(Boolean)
  const inner = fns[fns.length - 1]
  if (!inner) return `colour ${occ.text}`
  if (isGradientFnName(inner)) return `gradient stop ${occ.text}`
  if (WEBKIT_GRADIENT_STOP_FNS.has(inner) && fns[fns.length - 2] === '-webkit-gradient') return `gradient stop ${occ.text}`
  if (inner === 'var') return `var() fallback ${occ.text}`
  return `${inner}() argument ${occ.text}`
}
const WEBKIT_GRADIENT_STOP_FNS = new Set(['from', 'to', 'color-stop'])

/** `scanColours` (issue #247): also read every colour literal in the value
 *  (`colorLiteralOccurrences`) that the property-specific paths below did not already
 *  emit. The caller decides it — every stylesheet property but `COLOR_UNSAFE_PROPS`
 *  (`readCssDecl`, core/dialect-css.mjs), a colour-bearing key in a JS/TS style object
 *  (core/dialect-style-object.mjs). */
export function classifyStyleValue(prop, value, ctx, scanColours = false, shown = prop, cssComments = false) {
  ctx = { ...ctx, origin: 'decl' } // rules treat CSS decls and Tailwind classes differently
  const kind = styleKind(prop)
  if (!kind && !scanColours) return null
  // `shown` (#291) is the property as the source writes it, for the label only: a
  // stylesheet's `padding-inline` / `$card-padding`, a style object's own key.
  const mk = (o) => ({ ...ctx, raw: `${shown}: ${value}`, isToken: false, isLiteral: false, ...o })
  // Issue #320 — a CSS comment inside a stylesheet value (`rgb(/*a*/from #a1b2c3 r g b)`) is
  // not part of the colour: classify the value with each comment blanked to spaces of its own
  // length (`cssComments`), so a position in `s` is the same position in the source text, and
  // the label (`value`) and any text sliced from the source keep the comment the author wrote.
  // Only a COLOUR reads the blanked text; a spacing or radius value is classified exactly as
  // before. `src(text, index)` is the source's own text for a piece of `s` found at `index`.
  const raw0 = String(value)
  const blanked = cssComments ? stripCssComments(raw0, { keepLength: true }) : raw0
  const lead = blanked.length - blanked.trimStart().length
  const sCol = blanked.trim()
  const orig = raw0.slice(lead, lead + sCol.length)
  const src = (text, index) => orig.slice(index, index + text.length)
  const s = (styleKind(prop) === 'color' ? sCol : raw0.trim())
  // the positions in `s` of the colour literals the paths below emitted an item for, each
  // with that item (#263: a colour call's item is told about the hex arguments inside it)
  const covered = new Map()
  const base = kind ? classifyByKind(prop, kind, s, value, mk, covered, shown, src) : null
  const items = base ? (Array.isArray(base) ? base : [base]) : []
  if (scanColours) {
    // Issue #247 — every other colour literal in the value: the per-side and logical
    // borders, `outline`, `text-shadow`, `filter: drop-shadow(…)`, `mask-image`,
    // `column-rule`, the second colour of `border-color: #a #b`, `fill: url(#g) #fff`, a
    // `var(--x, #fff)` fallback, a hex argument of a colour function, `color-mix()` /
    // `light-dark()` arguments, vendor-prefixed gradient stops, an SCSS `$var` definition.
    // Each is the same `color` item a whole-value literal is, so `color-family-allowlist`
    // and `prefer-token` judge it the same way. Appended after the property-specific
    // items, which are unchanged, so a value with no further literal produces exactly
    // the items (and findings, in the same order) it did before.
    // The raw names the literal and where it sat — `(gradient stop #x)`, `(var() fallback
    // #x)`, `(colour #x)` — unless it is the value's only literal and sits at its top
    // level (`outline: 1px solid #x`, `$brand: #x`): then the declaration says it all, as
    // `border: 1px solid #x` always has.
    //
    // Issue #263 — a hex ARGUMENT of a colour-function literal (`rgba(#abc, .5)`) is part
    // of that literal, not a second one beside it. It is still an item — `dna start`
    // observes the hex, and both tools must go on reading the same set — but it is marked
    // `argumentOf` and its call's item lists it in `args`, so the rules report the pair
    // ONCE, on the call (rules.mjs). And it no longer counts towards "is this the value's
    // only literal": `text-shadow: 0 1px 0 rgba(#fff, .6)` holds one literal at its top
    // level, exactly as `text-shadow: 0 1px 0 rgba(0, 0, 0, .6)` does, and is labelled
    // (not labelled) the same way.
    const occs = colorLiteralOccurrences(sCol)
    const calls = occs.filter((o) => o.text[0] !== '#')
    const callOf = (occ) => (occ.text[0] === '#' ? calls.find((c) => occ.index > c.index && occ.index < c.index + c.text.length) : undefined)
    const literals = occs.filter((o) => !callOf(o))
    const plain = literals.length === 1 && !literals[0].fns.length
    const itemAt = new Map()
    for (const occ of occs) {
      const call = callOf(occ)
      let item = covered.get(occ.index)
      if (!item) {
        item = mk({ kind: 'color', hex: normColor(occ.text), isLiteral: true, ...(plain && !call ? {} : { raw: `${shown}: ${value} (${occurrenceLabel({ ...occ, text: src(occ.text, occ.index) })})` }) })
        items.push(item)
      }
      itemAt.set(occ.index, item)
      if (!call) continue
      item.argumentOf = call.text
      const callItem = itemAt.get(call.index)
      ;(callItem.args ??= []).push({ text: occ.text, hex: item.hex })
    }
    // Issue #275 — every relative colour in the value (`relativeColorOccurrences`, masked
    // exactly as the literals above are) that the property-specific paths did not already
    // emit: in `border` / `box-shadow` / `outline` / `text-shadow`, a per-side border, a
    // `drop-shadow()`, a `var()` fallback, an SCSS `$var`, a JS/TS style key. Each is the
    // same computed `ref` a whole `color:` value is — reported under `relative-color-syntax`,
    // carrying the token its origin consumes, never a colour to compare. Nothing inside it
    // is read as a literal (`colorLiteralOccurrences` leaves its origin out), so a relative
    // colour is one item wherever it sits. Before this a relative colour in a shorthand was a
    // plain literal (or, over a named origin, nothing at all) and its origin hex a second one.
    for (const rel of relativeColorOccurrences(sCol)) {
      if (covered.has(rel.index)) continue
      const origin = relativeColorOriginToken(rel.text)
      items.push(mk({ kind: 'ref', ...(origin ? { token: origin } : {}), computed: RELATIVE_COLOR_REASON, value: src(rel.text, rel.index) }))
    }
  }
  return items.length ? items : null
}

/** The colour of a `border` / `box-shadow` shorthand: the first literal in it that IS a
 *  colour form. `EMBEDDED_COLOR_RE` matches shapes — a hex-like run of any length up to 8,
 *  any call with a colour function's name — so each match is asked the one question every
 *  other path asks (`isColorForm`, #256): `1px solid #12345` (not a hex length) and
 *  `1px solid rgb(from b2)` (malformed relative colour) hold no colour, exactly as
 *  `color: #12345` and `color: rgb(from b2)` hold none. Without it `dna check` flagged a
 *  value `dna start` never observed and `dna allow color` refuses. */
function firstColorForm(text) {
  // #275 — never a match inside a relative colour (its origin hex): the relative colour is
  // reported as computed, by `classifyStyleValue`'s relative-colour pass
  const relative = relativeColorRangesOf(text)
  return literalColorMatches(text, EMBEDDED_COLOR_RE).find((m) => isColorForm(m[1]) && !inColorExpression(relative, m.index))
}

/** The property-specific classification, unchanged by issue #247 except that every colour
 *  item it emits records its literal's position in `s`, and itself, in `covered`. */
function classifyByKind(prop, kind, s, value, mk, covered, shown, src = (t) => t) {
  // Issue #218 — the same relative-colour branch the class path takes, and for the same
  // reason: `color: oklch(from var(--b) l c h)` contains a `var()`, so the generic ref
  // match below would report it as a reference to `--b`'s value. No underscore decoding
  // here — a CSS declaration is written with real spaces.
  if (isRelativeColorSyntax(s)) {
    const origin = relativeColorOriginToken(s)
    const it = mk({ kind: 'ref', ...(origin ? { token: origin } : {}), computed: RELATIVE_COLOR_REASON, value: src(s, 0) })
    covered.set(0, it) // #275: the relative-colour pass in classifyStyleValue does not emit it again
    return it
  }
  // Issue #229 — a colour-kind value carrying a gradient: one IR item PER STOP, each
  // classified exactly like a whole-value colour would be — a literal stop is a `color`
  // item (so `color-family-allowlist`/`prefer-token` treat `#3a3e3b` inside a gradient
  // exactly as they treat `background: #3a3e3b`), a `var(--x)` stop is a `ref`, a relative
  // colour stop is the same computed `ref` the whole-value path produces. Angles, `to
  // right`, `circle at center`, positions and keywords (`transparent`, `currentColor` —
  // never colour forms, the same exemption the plain path has) produce nothing. Runs
  // BEFORE the whole-value `var()` short-circuit below, which used to turn
  // `linear-gradient(var(--a), #3a3e3b)` into one ref and hide the literal stop. Not for
  // `border`/`boxShadow`, whose shorthand handling below is unchanged.
  //
  // Issue #242 — and a `background`/`background-image` value's PLAIN colour layers:
  // `url(x.png) #010101`, `linear-gradient(…), #c0c0c0`, `#fff url(y.png) no-repeat`. Each
  // top-level token that is itself a colour form is a colour item, alongside the gradient
  // stops — the same literal `background: #010101` alone would be. Before this the
  // checker read nothing from such a value while `dna start` observed the hex in it
  // (design-law test 4). A colour inside a colour EXPRESSION (`colorExpressionRanges`:
  // an operand of `+`/`-`/`*`, an argument of `darken()`, …) is neither a stop nor a layer.
  if (kind === 'color' && !SHORTHAND_COLOR_PROPS.has(prop)) {
    const calls = topLevelCalls(s)
    const isBackground = prop === 'background' || prop === 'backgroundImage'
    const exprRanges = calls ? colorExpressionRanges(s) : []
    const plainLayers = []
    if (calls && isBackground && !isColorForm(s)) {
      for (const layer of splitTopLevelAt(s, (ch) => ch === ',', true))
        for (const tok of splitTopLevelAt(layer.text, (ch) => /\s/.test(ch), false))
          if (isColorForm(tok.text) && !inColorExpression(exprRanges, layer.start + tok.start)) plainLayers.push({ text: tok.text, pos: layer.start + tok.start })
    }
    if (calls && (calls.some((c) => GRADIENT_FN.test(c.name)) || plainLayers.length)) {
      const items = []
      const stopItem = (tok, at) => {
        if (isRelativeColorSyntax(tok)) {
          const origin = relativeColorOriginToken(tok)
          return mk({ kind: 'ref', ...(origin ? { token: origin } : {}), computed: RELATIVE_COLOR_REASON, value: src(tok, at) })
        }
        const r = firstStrictVarRefName(tok)
        if (r != null) return mk({ kind: 'ref', token: r })
        if (isColorForm(tok)) return mk({ kind: 'color', hex: normColor(tok), isLiteral: true, raw: `${shown}: ${value} (gradient stop ${src(tok, at)})` })
        return null
      }
      for (const c of calls) {
        if (!GRADIENT_FN.test(c.name)) {
          // a non-gradient layer beside a gradient: a bare `var(--bg)` layer is a reference
          // like any other; anything else (`url(…)`, `image-set(…)`) keeps the treatment it
          // had before #229 — the leftover-`var()` pass in core/dialect-css.mjs still counts it.
          const r = c.name.toLowerCase() === 'var' ? customPropName(c.body.trim()) : null
          if (r != null) items.push(mk({ kind: 'ref', token: r }))
          continue
        }
        for (const arg of splitTopLevelAt(c.body, (ch) => ch === ',', true)) {
          const lead = arg.text.length - arg.text.trimStart().length
          for (const tok of splitTopLevelAt(arg.text.trim(), (ch) => /\s/.test(ch), false)) {
            const pos = c.start + arg.start + lead + tok.start
            const it = stopItem(tok.text, pos)
            if (!it) continue
            // #242: a literal stop inside an operator expression is an operand, not a stop
            if (it.kind === 'color' && inColorExpression(exprRanges, pos)) continue
            if (it.kind === 'color' || it.computed) covered.set(pos, it)
            items.push(it)
          }
        }
      }
      for (const { text: tok, pos } of plainLayers) {
        const layer = mk({ kind: 'color', hex: normColor(tok), isLiteral: true, raw: `${shown}: ${value} (colour layer ${src(tok, pos)})` })
        covered.set(pos, layer)
        items.push(layer)
      }
      return items.length ? items : null
    }
  }
  const ref = firstStrictVarRefName(stripCssComments(String(value), { remove: true })) // #320: a comment in var( ) is not part of the name
  // Issue #281 — spacing: one item PER LENGTH in the value (`spacingLengths`), so each of
  // `padding: 13px 15px`'s two values is judged by `off-grid-spacing` exactly as
  // `padding: 13px` alone is. A `var()` beside them is still the reference it was. When
  // the value has more than one token the raw names the length the item is for —
  // `padding: 13px 15px (13px)` — and a single-token value reads as it always has. A
  // length the value repeats (`margin: 7px 8px 7px 14px`) is one item: the second `7px`
  // would only be the same finding, word for word, on the same line.
  if (kind === 'spacing') {
    const items = ref != null ? [mk({ kind: 'ref', token: ref })] : []
    const { tokens, lengths } = spacingLengths(s)
    for (const l of lengths.filter((l, i) => lengths.findIndex((o) => o.px === l.px) === i)) items.push(mk({ kind, px: l.px, isLiteral: true, ...(tokens > 1 ? { raw: `${shown}: ${s.replace(/\s+/g, ' ')} (${l.text})` } : {}) }))
    return items.length ? items : null
  }
  // Issue #291 — radius: a value of more than one token (`border-radius: 4px 13px`, the
  // `/` form) is one item per px value (`radiusValues`), each judged as that value alone
  // is, with a raw naming the value it is for. A percentage, a keyword and a zero (no
  // step: `dna start`'s stylesheet scan records none, and rules.mjs accepts a lone `0` too) contribute
  // nothing; a single-token value takes the path below, as it always has.
  if (kind === 'radius') {
    const { tokens, values } = radiusValues(s)
    if (tokens > 1) {
      const items = ref != null ? [mk({ kind: 'ref', token: ref })] : []
      const lengths = values.filter((v) => v.px != null && v.px !== 0)
      for (const l of lengths.filter((l, i) => lengths.findIndex((o) => o.px === l.px) === i)) items.push(mk({ kind, px: l.px, isLiteral: true, raw: `${shown}: ${s.replace(/\s+/g, ' ')} (${l.text})` }))
      return items.length ? items : null
    }
  }
  if (ref != null) return mk({ kind: 'ref', token: ref })
  if (kind === 'color') {
    // `boxShadow` is comma-separated (multiple shadows, each with its own optional
    // color) — check every shadow's color, not just the first, so an off-palette color
    // buried in a later shadow isn't silently missed. `border`'s shorthand only ever
    // has one color, so it keeps the single-match path below unchanged (issue #75).
    if (prop === 'boxShadow') {
      const items = []
      // Issue #242 — the first colour in each shadow that is a LITERAL: a colour inside a
      // colour expression (`darken(#123, 10%)`, `(#fff - #111)`, `rgba(#fff, $a)`) is
      // skipped, never taken as the shadow's colour (`literalColorMatches`, shared with
      // `dna start`'s hex scan). An ordinary shorthand's first match is unchanged.
      for (const { text: shadow, start } of splitTopLevelAt(s, (ch) => ch === ',', true)) {
        const m = firstColorForm(shadow)
        if (m) { const it = mk({ kind: 'color', hex: normColor(m[1]), isLiteral: true }); covered.set(start + m.index, it); items.push(it) }
      }
      return items.length ? items : null
    }
    if (SHORTHAND_COLOR_PROPS.has(prop)) {
      const m = firstColorForm(s)
      if (m) { const it = mk({ kind: 'color', hex: normColor(m[1]), isLiteral: true }); covered.set(m.index, it); return it }
      return null
    }
    // A whole-value colour literal — `color: oklch(0.7 0.1 150)` is now seen here like
    // `color: #2e7d32` always was (#175). The test is the shared ANCHORED one, so a
    // half-parseable value (`color-mix(...)`, `oklch(from var(--x) …)`, `light-dark(...)`,
    // an unterminated `oklch(`) produces no IR item at all rather than a colour whose
    // value dna made up — the same treatment it gets today.
    if (isColorForm(s)) { const it = mk({ kind: 'color', hex: normColor(s), isLiteral: true }); covered.set(0, it); return it }
    return null
  }
  const px = toPx(s)
  if (px != null) return mk({ kind, px, isLiteral: true })
  // radius percent values (issue #135) — see `readClass`'s matching branch (core/dialect-tailwind.mjs) for
  // why this needs its own field: `border-radius: 50%` is the single most common form
  // of the pill/circle idiom in plain CSS and must reach rules.mjs as a real IR item,
  // not silently vanish because `toPx` (correctly) doesn't parse percentages as lengths.
  if (kind === 'radius') {
    const pctM = s.match(/^([\d.]+)%$/)
    if (pctM) return mk({ kind, px: null, radiusPct: parseFloat(pctM[1]), isLiteral: true })
  }
  return null
}

/** `padding-inline` → `paddingInline`. */
export const camel = (p) => p.replace(/-([a-z])/g, (_, c) => c.toUpperCase())
