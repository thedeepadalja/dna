/**
 * The ONE definition of "what shapes count as a colour value" (issue #175).
 *
 * Before this module the same knowledge was written out three times — `start.mjs`'s
 * `COLOR_VALUE_RE`/`COLOR_FN_RE`, a byte-identical copy in `allow.mjs`, and
 * `readers.mjs`'s `EMBEDDED_COLOR_RE` + its `/^(#|rgb|hsl)/` prefix tests — which is
 * exactly the "two readers must not disagree about what a source is" failure this
 * package's CLAUDE.md names: the extractor and the checker each looked correct alone,
 * and a form added to one would have been invisible to the other. Every colour-form
 * decision in `core/` now comes from here.
 *
 * ## Accepted grammar
 *   hex            `#rgb` `#rgba` `#rrggbb` `#rrggbbaa`            (case-insensitive)
 *   sRGB functions `rgb()` `rgba()` `hsl()` `hsla()` `hwb()`
 *   non-sRGB fns   `oklch()` `oklab()` `lch()` `lab()` `color()`
 * A function form must be the WHOLE value, its argument list must contain at least one
 * real argument character, it must contain NO nested parentheses (`[^()]*`), and its
 * arguments must be that function's ARGUMENTS (issue #256 — `colorFnArgsValid` below: the
 * name alone is not enough, `color(primary)` is a call to somebody's `color()` helper). The
 * "at least one" part is not pedantry: `oklch()` / `rgb()` / `hwb(  )` name a function
 * but state no colour, and an empty call sailing through the form check reached
 * `identity.yaml` as `{ value: "oklch()" }` — a token whose value is nothing, which
 * `prefer-token-class` then recommended and `dna resolve` then "resolved" (#175 review).
 * A value entering an artifact must be well-formed for its type; an empty call is a
 * parse failure like any other and goes to the skip bucket. That property is load-bearing, not an implementation shortcut:
 * it is what keeps relative colour syntax (`oklch(from var(--brand) l c h)`),
 * `color-mix(in oklch, …)`, `light-dark(…)` and anything containing an inner `var()`
 * OUTSIDE the accepted set, so they stay unclassified with their existing named reason
 * rather than being half-parsed into a value that was never really there. A malformed
 * or unterminated `oklch(` never matches either, so it lands in the same skip bucket
 * (#111) as any other parse failure — never in an artifact.
 *
 * ## No conversion, no cross-space equivalence
 * Converting `oklch()`/`oklab()`/`lch()`/`lab()`/`color()` to sRGB hex needs real colour
 * maths AND gamut mapping, and an out-of-gamut value has NO exact hex — a clipped hex
 * presented as the token's value would be fabricated data, which this package forbids.
 * So these forms are STORED, PRINTED and matched exactly as their NORMALISED ORIGINAL
 * STRING: no hex, no family inference, and `oklch(...)` is simply a different value from
 * its hex twin (an exact match, `dna resolve`'s `resolved`, `prefer-token-class`, the
 * identity — none of them converts). `hwb()` IS plain sRGB and could be converted exactly,
 * but is deliberately stored the same way: one rule for every function form is easier to
 * trust than "some functions silently equal a hex and others don't".
 *
 * Converted FOR COMPARISON ONLY (#456, core/color-space.mjs): `oklch()`, `oklab()`, `lch()`,
 * `lab()`, `hwb()`, `color(srgb …)` and `color(display-p3 …)` are turned into CIE XYZ (D65)
 * by the CSS Color 4 formulas so the near-match hint (ΔE2000, core/near-match.mjs) and
 * declared-pair contrast (core/contrast.mjs) can measure them. The result is never stored,
 * printed or compared for equality; an out-of-sRGB-gamut colour is measured from its XYZ,
 * never clipped. Still not converted at all: a `none` channel, relative colour syntax,
 * `color-mix()`, `light-dark()` and every other `color()` space — each named with its
 * reason wherever a comparison skips it.
 *
 * ## Normalisation rule (`normalizeColorFn`)
 * trim → lowercase (CSS colour syntax is case-insensitive throughout: function names,
 * `none`, `from`, `display-p3`) → collapse every internal whitespace run to one space →
 * drop the space just inside `(`/`)` → write the alpha separator as exactly ` / `.
 * Nothing else. Percentage and number forms are NOT equated (`oklch(70% 0.1 150)` ≠
 * `oklch(0.7 0.1 150)`), `none` is not equated to `0`, and differing precision is not
 * rounded together — none of those equivalences can be proven without the colour maths
 * this module deliberately does not do.
 *
 * Applied ONLY to the function forms listed above minus the legacy sRGB trio — `rgb()`,
 * `rgba()`, `hsl()`, `hsla()` and hex keep byte-for-byte the normalisation they had
 * before this issue (`normColor` in model.mjs: hex casing/short-hex expansion and the
 * #151 hsl→hex conversion), so no existing project's identity, check output or resolve
 * output moves by a single byte.
 */
import { customPropName, CUSTOM_PROP_NAME_SRC } from './custom-props.mjs'

/** Function names whose value is canonicalized by `normalizeColorFn` (no hex exists). */
export const STRING_COLOR_FNS = ['oklch', 'oklab', 'lch', 'lab', 'hwb', 'color']
/** Legacy sRGB function names, normalized exactly as they were before issue #175. */
export const LEGACY_COLOR_FNS = ['rgb', 'rgba', 'hsl', 'hsla']

/** A complete hex colour — 3, 4, 6 or 8 digits. */
export const COLOR_HEX_RE = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i
/** Issue #242 — characters that never occur in a CSS colour function's arguments but do
 *  in a preprocessor's: a SCSS variable (`$c`), a LESS variable (`@c`), interpolation
 *  (`#{…}`, `@{…}`) and a LESS escape (`~"…"`). `rgba($c, .5)` is an expression over a
 *  variable, known only once the preprocessor runs — not a colour literal, in any file
 *  type (none of these characters is valid there in plain CSS either). `COLOR_FN_SHAPE_RE`'s
 *  argument class excludes them, so every reader of `isColorForm` (check, start,
 *  `dna allow`, `dna resolve`) refuses such a call the same way, and
 *  `colorExpressionRanges` masks such a call wherever it is embedded. This mirrors #237's
 *  "interpolation is not a literal". */
const PREPROCESSOR_ARG_RE = /[$@~{}]/
/** The SHAPE of a complete colour function call: a colour-function name, one argument
 *  list with no nested parens and no preprocessor characters (see the grammar note above).
 *  Shape only — `color(primary)` has it. Whether the call is a colour is `isColorFnCall`,
 *  which also reads the arguments; nothing outside this module tests the shape alone. */
const COLOR_FN_SHAPE_RE = /^(rgb|rgba|hsl|hsla|oklch|oklab|lch|lab|hwb|color)\(\s*([^()\s$@~{}][^()$@~{}]*)\)$/i

// ── Issue #256 — a colour function's argument grammar ────────────────────────────────
// A call that merely carries a colour function's NAME is not a colour: `color(primary)`
// in a codebase with an SCSS/LESS `color()` helper, `rgb(a)`, `lab(foo)`, `hsl(brand)`.
// Reading one as a literal invented a colour usage — a `color-family-allowlist` error on
// correct code, and an `unnamable-observed-color` line telling the human to `dna allow` a
// value that is not a colour. So the arguments are read, as VALUES ALREADY EXTRACTED (the
// call was located structurally; this only decides what it is).
//
// Deliberately permissive about real CSS, strict about what is not a colour's grammar:
//   component      a number, a percentage, an angle (`deg` `grad` `rad` `turn`) or `none`,
//                  in ANY position — which component may be a percentage or an angle
//                  differs per function and per CSS level, and telling them apart buys
//                  nothing here: no user-defined function is called with three numbers;
//   legacy syntax  `fn(c, c, c)` / `fn(c, c, c, alpha)`, for every function (CSS only
//                  defines it for rgb/hsl; a comma'd `lab(…)` is malformed CSS but still
//                  somebody's attempt at a literal, and was read as one before);
//   modern syntax  `fn(c c c)` / `fn(c c c / alpha)`;
//   Sass           `rgb(<colour>, alpha)` / `rgba(<colour>, alpha)`, the colour a hex or
//                  a CSS named colour (`rgba(#fff, .5)`, `rgba(black, .5)`) — a literal
//                  colour with a literal alpha, computable from the text alone, and one
//                  of the commonest ways a colour is written in SCSS (read before);
//   color()        `color(<colorspace> c c c [/ alpha])`: a predefined colour space takes
//                  exactly three components, a custom one (`--dashed-ident`) one or more;
//   relative       `fn(from <origin> ch ch ch [/ alpha])`, `color(from <origin>
//                  <colorspace> ch ch ch [/ alpha])` — the origin a hex or a keyword, each
//                  channel a component or a channel keyword (`l`, `c`, `h`, `r`, `alpha` …).
//                  Read here so such a call is never mistaken for a helper's; since #275 it
//                  is NOT a colour form (`isColorForm` refuses relative colour syntax) —
//                  every reader treats it as computed.
// Anything else — an identifier where a component belongs (`rgb(a)`, `hsl(brand)`,
// `rgba(brand, .5)`), the wrong number of components (`rgb(1)`), a length (`rgb(1px 2px
// 3px)`), an unknown `color()` space (`color(primary)`, `color(brand 500)`) — is not a
// colour form.
//
// The named colours are read in that ONE position and nowhere else: a bare `color: red`
// is still not an item (a separate decision — a keyword is not a hardcoded value in the
// way a literal is). `rgba(black, .5)` is different: 0.2.19 flagged it, and dropping it
// would have opened a blind spot over a very common SCSS spelling of a raw colour. The
// list is the CSS named colours exactly (148 keywords, both `gray` and `grey` spellings);
// `transparent`, `currentcolor` and the system colours state no colour of their own and
// are not on it. A name that is also a plausible map key (`tan`, `linen`, `snow`, `gold`,
// `navy`) IS a CSS colour and counts: Sass itself resolves `rgba(tan, .5)` to a colour.
const NUMBER_SRC = String.raw`[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?`
const COMPONENT_RE = new RegExp(`^(?:${NUMBER_SRC}(?:%|deg|grad|rad|turn)?|none)$`, 'i')
const IDENT_RE = /^[a-z][\w-]*$/i
// A custom colour space is a `<dashed-ident>` — the same grammar as a custom-property name,
// so it is read with the same rule (core/custom-props.mjs, issue #262).
const DASHED_IDENT_RE = { test: (s) => customPropName(s) != null }
/** The predefined colour spaces of `color()` — CSS Color 4, plus the CSS Color HDR ones. */
const PREDEFINED_COLOR_SPACES = new Set([
  'srgb', 'srgb-linear', 'display-p3', 'a98-rgb', 'prophoto-rgb', 'rec2020', 'xyz', 'xyz-d50', 'xyz-d65',
  'display-p3-linear', 'rec2100-pq', 'rec2100-hlg', 'rec2100-linear',
])
/** The CSS named colours (CSS Color 4 <named-color>): 148 keywords. */
const NAMED_COLORS = new Set(('aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood ' +
  'cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey ' +
  'darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey ' +
  'darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite ' +
  'gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon ' +
  'lightblue lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue ' +
  'lightslategray lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue mediumorchid ' +
  'mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin ' +
  'navajowhite navy oldlace olive olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff ' +
  'peru pink plum powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver ' +
  'skyblue slateblue slategray slategrey snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow ' +
  'yellowgreen').split(' '))
/** Is `name` a CSS named colour (case-insensitive)? Exported for the tests' count check;
 *  `colorFnArgsValid` is its only reader — nothing classifies a bare keyword as a colour. */
export const isNamedColor = (name) => NAMED_COLORS.has(String(name).toLowerCase())
export const NAMED_COLOR_COUNT = NAMED_COLORS.size
const isComponent = (t) => COMPONENT_RE.test(t)
const isChannel = (t) => COMPONENT_RE.test(t) || IDENT_RE.test(t)

/** `c c c` or `c c c / a` (exactly `count` components; `count` null = one or more), each
 *  component passing `ok`. */
function componentsValid(tokens, count, ok) {
  const slash = tokens.indexOf('/')
  const comps = slash === -1 ? tokens : tokens.slice(0, slash)
  if (slash !== -1 && !(tokens.length === slash + 2 && ok(tokens[slash + 1]))) return false
  return (count == null ? comps.length >= 1 : comps.length === count) && comps.every(ok)
}

/** Are `args` (the text between the parens of a call with `COLOR_FN_SHAPE_RE`'s shape)
 *  valid arguments for the colour function `name`? The grammar is in the note above. */
function colorFnArgsValid(name, args) {
  const fn = name.toLowerCase()
  const tokens = args.replace(/[,/]/g, ' $& ').trim().split(/\s+/)
  if (tokens[0].toLowerCase() === 'from') {
    // relative colour syntax: `from <origin>`, then the function's own arguments with a
    // channel keyword allowed wherever a component is
    const [origin, ...rest] = tokens.slice(1)
    if (!origin || !(COLOR_HEX_RE.test(origin) || IDENT_RE.test(origin))) return false
    if (fn !== 'color') return componentsValid(rest, 3, isChannel)
    const [space, ...comps] = rest
    if (!space) return false
    if (DASHED_IDENT_RE.test(space)) return componentsValid(comps, null, isChannel)
    return PREDEFINED_COLOR_SPACES.has(space.toLowerCase()) && componentsValid(comps, 3, isChannel)
  }
  if (fn === 'color') {
    const [space, ...comps] = tokens
    if (DASHED_IDENT_RE.test(space)) return componentsValid(comps, null, isComponent)
    return PREDEFINED_COLOR_SPACES.has(space.toLowerCase()) && componentsValid(comps, 3, isComponent)
  }
  if (tokens.includes(',')) {
    // legacy comma syntax: every other token is a comma, the rest are single components
    if (tokens.length % 2 === 0 || tokens.some((t, i) => (i % 2 === 1) !== (t === ','))) return false
    const parts = tokens.filter((_, i) => i % 2 === 0)
    if ((fn === 'rgb' || fn === 'rgba') && parts.length === 2) return (COLOR_HEX_RE.test(parts[0]) || isNamedColor(parts[0])) && isComponent(parts[1])
    return (parts.length === 3 || parts.length === 4) && parts.every(isComponent)
  }
  return componentsValid(tokens, 3, isComponent)
}

/** Is this whole (trimmed) string a colour-function call that states a colour: the shape
 *  AND that function's arguments? The one test behind `isColorForm`'s function half. */
function isColorFnCall(s) {
  const m = s.match(COLOR_FN_SHAPE_RE)
  return !!m && colorFnArgsValid(m[1], m[2])
}
/** The shape, un-anchored — for pulling the colour out of a shorthand (`border`,
 *  `box-shadow`), where it is one component among several. `\b` after the hex keeps a
 *  longer hex-shaped run from matching a short prefix of itself. A match is a SHAPE, not
 *  yet a colour, and two things decide the rest:
 *    - it must not sit inside a colour expression, so this is only ever read through
 *      `literalColorMatches` — which drops `rgba($c, .5)` and, since #256, `color(line)`
 *      (a call with a colour function's name but not its arguments is an expression range);
 *    - it must be a colour form (`isColorForm`), which the caller asks of each match
 *      (`firstColorForm` in css-values.mjs). The expression ranges do NOT cover every
 *      non-colour this pattern matches: a hex-like run of the wrong length (`#12345`), and
 *      a relative colour (`rgb(from b2)`, `rgb(from #123 r g b)` — never an expression
 *      range), both match here and are not colour forms;
 *    - issue #275: it must not sit inside a relative colour (`relativeColorRangesOf`): the
 *      origin hex of `rgb(from #123 calc(r + 1) g b)` is matched here on its own, because
 *      the call itself has a nested paren, and it is not the shorthand's colour. */
export const EMBEDDED_COLOR_RE = /(#[0-9a-f]{3,8}\b|(?:rgba?|hsla?|oklch|oklab|lch|lab|hwb|color)\(\s*[^()\s][^()]*\))/i

const COLOR_FN_NAME_RE = /^(?:rgb|rgba|hsl|hsla|oklch|oklab|lch|lab|hwb|color)$/
/** Issue #242 — the CSS functions a colour may legitimately sit inside: the colour
 *  functions themselves, gradients (with the legacy vendor and `-webkit-gradient()`
 *  helper forms; every call of an old IE `progid:…` filter is one too), references with a
 *  fallback, and the image/filter functions that take a colour. A colour inside any OTHER
 *  call — `darken(#123, 10%)`, `mix(#fff, #000)`, `color.adjust(…)`, `fade(…)`, a
 *  postcss `color-mod(…)` — is an argument to a preprocessor or plugin colour function,
 *  i.e. arithmetic over a colour, not the colour the browser receives. */
const CSS_COLOR_BEARING_FNS = new Set([
  'rgb', 'rgba', 'hsl', 'hsla', 'oklch', 'oklab', 'lch', 'lab', 'hwb', 'color',
  'color-mix', 'light-dark', 'contrast-color', 'color-contrast', 'device-cmyk',
  '-webkit-gradient', 'color-stop', 'from', 'to',
  'var', 'env', 'attr', 'if',
  'drop-shadow', 'url', 'image', 'image-set', '-webkit-image-set', 'cross-fade', '-webkit-cross-fade', 'element', '-moz-element', 'paint',
  'calc', 'min', 'max', 'clamp',
])
const CSS_GRADIENT_FN_RE = /^(?:-(?:webkit|moz|o|ms)-)?(?:repeating-)?(?:linear|radial|conic)-gradient$/

/** Issue #256 — is the token directly before or after the `/` at `i` a colour: a hex, or
 *  a colour-function call (`colorCallEnd`: where the last such call at this nesting level
 *  closed)? No CSS value puts a colour next to a `/`: the separator sits between a
 *  position and a size (`background: #fff url(x) center / cover` — the colour is elsewhere
 *  in the layer), a font size and a line height, two grid lines, two radii, the channels
 *  and the alpha of a colour function (`rgb(0 0 0 / .5)`, `rgb(from #123 r g b / .5)` —
 *  the hex is the origin, not the operand). So a colour as an operand of `/` is division
 *  (LESS/SCSS `#888 / 2`): the stylesheet emits either the computed colour or the text
 *  `#888 / 2`, which no browser reads as a colour — never `#888`. */
function colourOperandOfSlash(s, i, colorCallEnd) {
  // a bounded window either side (a hex is at most 9 characters, a function name 5), so a
  // long value full of slashes — an unquoted data URI — costs nothing
  let b = i
  while (b > 0 && /\s/.test(s[b - 1])) b--
  if (b === colorCallEnd || /(?:^|[\s,(])#[0-9a-f]{3,8}$/i.test(s.slice(Math.max(0, b - 10), b))) return true
  let a = i + 1
  while (a < s.length && /\s/.test(s[a])) a++
  return /^(?:#[0-9a-f]{3,8}\b|(?:rgba?|hsla?|oklch|oklab|lch|lab|hwb|color)\()/i.test(s.slice(a, a + 10))
}

/** Is `i` the position of an arithmetic operator in `s`? `+` and `*` anywhere (CSS has
 *  neither in a colour-bearing value outside `calc()`, whose arguments hold no colour),
 *  except the `+` of a number's exponent (`1e+3`); `-` and `%` as a standalone token,
 *  because both are part of ordinary values when attached (`-1px`, `-webkit-…`, `50%`);
 *  and a `-` written straight against a hex (`#d40001-#111`, unary `-#d40004`), which no
 *  CSS value contains. `/` is an operator inside a bare parenthesised group
 *  (`inBareGroup` — LESS division, `(#c30009 / 2)`) and, issue #256, wherever one of its
 *  two operands is a colour (`colourOperandOfSlash` — `#888 / 2`, `2 / #888`,
 *  `rgb(1, 2, 3) / 2`). Everywhere else it is the alpha separator (`rgb(0 0 0 / .5)`) or
 *  a CSS separator (`center / cover`, `12px/1.5`, `1 / 3`). */
function isOperatorAt(s, i, inBareGroup, colorCallEnd) {
  const ch = s[i]
  if (ch === '*') return true
  if (ch === '/') return inBareGroup || colourOperandOfSlash(s, i, colorCallEnd)
  if (ch === '+') return !(i >= 2 && /[eE]/.test(s[i - 1]) && /[\d.]/.test(s[i - 2]))
  if (ch === '-' && s[i + 1] === '#') return true
  if (ch === '-' || ch === '%') {
    const before = i === 0 ? ' ' : s[i - 1]
    const after = i + 1 >= s.length ? ' ' : s[i + 1]
    return /[\s,(]/.test(before) && /[\s,)]/.test(after)
  }
  return false
}

/** Issue #242 — the character ranges of a declaration value that are colour EXPRESSIONS,
 *  not colour literals. A colour inside one is never observed by `dna start` and never
 *  flagged by `dna check`: the value the browser receives is computed by the preprocessor
 *  from it, so reading the operand as "the colour used here" would invent a usage.
 *  A range is:
 *    - one comma-separated argument (or top-level layer) that holds an arithmetic
 *      operator (`isOperatorAt`) — `(#ff001c + #111)`, `@a + #111`, `#d40001-#111`,
 *      `-#d40004`, `(#c30009 / 2)`, `#888 / 2`, `linear-gradient(#a * 2, …)`;
 *    - a call to a function outside `CSS_COLOR_BEARING_FNS` — `darken(#123, 10%)` — other
 *      than a call in an IE `progid:` filter chain;
 *    - a colour-function call whose arguments carry a preprocessor variable, interpolation
 *      or escape — `rgba(#fff, $alpha)` (the same rule `COLOR_FN_SHAPE_RE` applies);
 *    - issue #256: a call that has a colour function's name but not its arguments —
 *      `color(#fff)`, `rgb(#fff)`, `rgba(#fff, half)`. It is a call to something else (a
 *      preprocessor or project helper that shares the name), so a hex inside it is that
 *      function's argument, exactly like `darken(#123, 10%)`. Decided only for a call
 *      with no nested call and not in relative colour syntax: `rgb(var(--c, #fff))`,
 *      `rgb(calc(1) 2 3)` and `oklch(from #123 calc(l + .1) c h)` are the CSS function
 *      (dna just cannot evaluate them), and what they hold is read as before.
 *  A plain parenthesised group with no operator (`(#fff)`, a SCSS map `(a: #fff)`) is not
 *  an expression: it holds the literal unchanged. Quote-aware; an unbalanced call yields
 *  no range for itself (nothing is guessed about where it would have ended). Structural,
 *  not a regex over the value: one walk, tracking each open call's name and its current
 *  argument, so the extractor and the checker mask exactly the same characters.
 *  Returns `[start, end)` pairs. */
export function colorExpressionRanges(value) {
  const s = String(value)
  const ranges = []
  const stack = [{ name: null, open: -1, nameStart: 0, argStart: 0, op: false }]
  const closeArg = (f, end) => { if (f.op) ranges.push([f.argStart, end]); f.op = false }
  let quote = null
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]
    if (quote) { if (ch === '\\') i++; else if (ch === quote) quote = null; continue }
    if (ch === '"' || ch === "'") { quote = ch; continue }
    const f = stack[stack.length - 1]
    if (ch === '(') {
      let j = i
      while (j > 0 && /[\w-]/.test(s[j - 1])) j--
      // an old IE filter (`progid:DXImageTransform.Microsoft.Shadow(color=#e50001)`):
      // every call in a `progid:` chain takes a colour, whatever its last segment is called
      const progid = /progid:[\w.]*$/i.test(s.slice(0, i))
      stack.push({ name: s.slice(j, i).toLowerCase(), progid, open: i, nameStart: j, argStart: i + 1, op: false })
      continue
    }
    if (ch === ')') {
      if (stack.length === 1) continue // a stray `)` closes nothing we opened
      closeArg(f, i)
      stack.pop()
      const known = f.progid || CSS_COLOR_BEARING_FNS.has(f.name) || CSS_GRADIENT_FN_RE.test(f.name)
      const args = s.slice(f.open + 1, i)
      const preprocessorColorFn = COLOR_FN_NAME_RE.test(f.name) && PREPROCESSOR_ARG_RE.test(args)
      // #256: the name of a colour function, the arguments of something else
      const call = s.slice(f.nameStart, i + 1)
      const notTheColorFn = COLOR_FN_NAME_RE.test(f.name) && !/[()]/.test(args) && !isRelativeColorSyntax(call) && !isColorFnCall(call)
      if (f.name && (!known || preprocessorColorFn || notTheColorFn)) ranges.push([f.nameStart, i + 1])
      if (COLOR_FN_NAME_RE.test(f.name)) stack[stack.length - 1].colorCallEnd = i + 1
      continue
    }
    if (ch === ',') { closeArg(f, i); f.argStart = i + 1; continue }
    if (isOperatorAt(s, i, f.name === '', f.colorCallEnd)) f.op = true
  }
  if (stack.length === 1) closeArg(stack[0], s.length)
  return ranges
}

/** Every match of `re` in `value` that is a colour LITERAL — i.e. does not start inside a
 *  `colorExpressionRanges` range — in source order. The one way both tools pull colours
 *  out of a value by pattern: `dna check` with `EMBEDDED_COLOR_RE` for the `border` /
 *  `box-shadow` shorthands, `dna start` with its hex scan. `re` need not be global. */
export function literalColorMatches(value, re) {
  const s = String(value)
  const ranges = colorExpressionRanges(s)
  const g = new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g')
  return [...s.matchAll(g)].filter((m) => !ranges.some(([a, b]) => m.index >= a && m.index < b))
}

/** The two non-colour contexts a declaration value can carry that hold colour-SHAPED text:
 *  a `url(…)` body (`url(#fade)` is an SVG fragment id) and a quoted string
 *  (`content: "#eee"` is text). `model.mjs`'s `sanitizeValueForColorScan` removes them with
 *  these exact patterns; `colorLiteralOccurrences` blanks them (same length, so positions
 *  survive). One pair of patterns, so the two can never mask different text. */
export const URL_CALL_RE = /url\((['"]?)[^)]*\1\)/gi
export const QUOTED_TEXT_RE = /(['"])(?:\\.|(?!\1).)*\1/g

/** Issue #247 — properties whose value never holds a colour, but can hold colour-SHAPED
 *  text (an identifier, a font name, a grid area name): `dna start` never observes a colour
 *  in them and `dna check` never reads one. A deny-list rather than an allow-list, because
 *  properties and shorthands are open-ended: an allow-list would silently miss real colour
 *  usage on every property it did not enumerate. (Moved here from start.mjs, unchanged.) */
export const COLOR_UNSAFE_PROPS = new Set(['content', 'font-family', 'grid-template-areas', 'quotes', 'counter-reset', 'will-change', 'transition-property', 'animation-name'])

const HEX_SCAN_RE = /#[0-9a-f]{3,8}\b/gi
// `(?<![\w-])`: the name must be the whole function name — the `color(` at the end of
// `contrast-color(#fff)` is not a `color()` call.
const FN_SCAN_RE = /(?<![\w-])(?:rgba?|hsla?|oklch|oklab|lch|lab|hwb|color)\(\s*[^()\s][^()]*\)/gi

/** Issue #247 — EVERY colour literal in a declaration value, wherever it sits: the whole
 *  value, any top-level token (`border-color: #a #b`, `fill: url(#g) #fff`, every layer of
 *  a `text-shadow`), and any argument of a function — a gradient stop (vendor-prefixed and
 *  `-webkit-gradient(…, from(#a), to(#b), color-stop(…))` forms included), a `var()`
 *  fallback, a hex argument of a colour function (`rgba(#fff, .5)`), an argument of
 *  `color-mix()` / `light-dark()` / `drop-shadow()`, a call in an IE `progid:` filter.
 *  This is the ONE place both tools take colour literals from a value: `dna check`'s
 *  classifier (`classifyStyleValue` in css-values.mjs) emits an IR item for each, and
 *  `dna start`'s observed-colour scan routes each one — so what start records and what
 *  check reads cannot diverge. It is `literalColorMatches` (#242) run for each of the two
 *  literal shapes, not a second definition of a literal:
 *    - a hex of a valid length (`isColorForm`), and separately
 *    - a complete colour-function call (`isColorForm`, no nested parens — never relative
 *      colour syntax, #275);
 *  in both cases outside a `url(…)` body, a quoted string, a colour EXPRESSION
 *  (`colorExpressionRanges` — #242's rule, unchanged) and, issue #275, a relative colour:
 *  `oklch(from #123 l c h)` is one computed value, and its `#123` origin is not a literal
 *  either (`relativeColorOccurrences` finds the call). A hex inside a colour function is a
 *  literal of its own as well as part of the call: `rgba(#fff, .5)` holds the colour
 *  `#fff`, which is what `dna start` has always recorded from it.
 *
 *  Returns `[{ text, index, fns }]` in source order: `index` is the position in `value`,
 *  `fns` the names of the calls enclosing the literal, outermost first (`''` for a bare
 *  parenthesised group such as a SCSS map). A value that leaves a call open
 *  (`linear-gradient(#a, #b` — only a JS string can: the stylesheet parsers reject an
 *  unclosed bracket) yields nothing: where the call would have ended is a guess (#229). */
export function colorLiteralOccurrences(value) {
  const b = blankNonColourText(String(value))
  if (b == null) return []
  // Issue #275 — nothing inside a relative colour is a literal of its own: its origin
  // (`rgb(from #123456 r g b)`), a `var()` fallback in it, a colour call as its origin. The
  // whole call is ONE computed value (`relativeColorOccurrences`), reported once under
  // `relative-color-syntax`; reading `#123456` beside it gave such a declaration two
  // findings, and flagged as off-palette a colour the browser never paints.
  const relative = relativeRanges(b)
  const found = [
    ...literalColorMatches(b, HEX_SCAN_RE).filter((m) => isColorForm(m[0])),
    ...literalColorMatches(b, FN_SCAN_RE).filter((m) => isColorForm(m[0])),
  ].filter((m) => !inColorExpression(relative, m.index))
    .map((m) => ({ text: m[0], index: m.index })).sort((x, y) => x.index - y.index)
  // the calls enclosing each literal: one walk over the blanked value (its quoted text is spaces)
  let k = 0
  const stack = []
  for (let i = 0; i < b.length && k < found.length; i++) {
    while (k < found.length && found[k].index === i) found[k++].fns = [...stack]
    const ch = b[i]
    if (ch === '(') {
      let j = i
      while (j > 0 && /[\w-]/.test(b[j - 1])) j--
      stack.push(b.slice(j, i).toLowerCase())
    } else if (ch === ')') stack.pop()
  }
  return found
}

/** `value` with every `url(…)` body and quoted string blanked to spaces, delimiters kept —
 *  or null when the value leaves a call open (#229: where it would have ended is a guess).
 *  Blank the BODY and keep the delimiters (`url(   )`, `"   "`), so the value keeps its
 *  structure: `#c3c3c3 url(b.png) / 10px` must not become `#c3c3c3 … / 10px`, where the
 *  hex would look like an operand of the `/` (#256). The background path in css-values.mjs
 *  computes `colorExpressionRanges` on the raw value; with the delimiters kept, the two
 *  texts have the same calls, quotes and separators, so both answer alike. Same length as
 *  `value`, so a position in one is the same position in the other. */
function blankNonColourText(s) {
  const blank = (m) => m.length < 2 ? m : m[0] + ' '.repeat(m.length - 2) + m[m.length - 1]
  const blankUrl = (m) => m.slice(0, 4) + ' '.repeat(m.length - 5) + ')'
  const b = s.replace(URL_CALL_RE, blankUrl).replace(QUOTED_TEXT_RE, blank)
  let depth = 0
  for (const ch of b) { if (ch === '(') depth++; else if (ch === ')' && depth > 0) depth-- }
  return depth === 0 ? b : null
}

/** The `[start, end)` ranges of the OUTERMOST relative colour calls in an already-blanked
 *  value (`blankNonColourText`): a call with a colour function's name whose text is
 *  relative colour syntax (`isRelativeColorSyntax` — the one test every reader asks, so a
 *  malformed `rgb(from b2)` is one too, exactly as it is as a whole `color:` value). A call
 *  that starts inside a colour EXPRESSION (`darken(rgb(from red r g b), 10%)`, #242) is an
 *  argument of that expression, not the value used, and is not one. */
function relativeRanges(b) {
  const out = []
  const stack = []
  for (let i = 0; i < b.length; i++) {
    const ch = b[i]
    if (ch === '(') {
      let j = i
      while (j > 0 && /[\w-]/.test(b[j - 1])) j--
      stack.push({ name: b.slice(j, i).toLowerCase(), start: j })
    } else if (ch === ')' && stack.length) {
      const f = stack.pop()
      if (COLOR_FN_NAME_RE.test(f.name) && isRelativeColorSyntax(b.slice(f.start, i + 1))) out.push([f.start, i + 1])
    }
  }
  // an inner call closes first: keep only the calls no other one contains
  const outer = out.filter((r) => !out.some((o) => o !== r && o[0] <= r[0] && o[1] >= r[1]))
  const expr = outer.length ? colorExpressionRanges(b) : []
  return outer.filter(([a]) => !inColorExpression(expr, a)).sort((x, y) => x[0] - y[0])
}

/** Issue #275 — EVERY relative colour in a declaration value, wherever it sits: the whole
 *  value, a `border` / `box-shadow` / `outline` / `text-shadow` component, a gradient stop, a
 *  `var()` fallback, a `drop-shadow()` argument. The relative-colour counterpart of
 *  `colorLiteralOccurrences`, with the same masking (no `url(…)` body, no quoted text, no
 *  colour expression, nothing when a call is left open), so a relative colour is found in
 *  exactly the positions a literal would be. Each one is a COMPUTED value: `dna check`
 *  reports it under `relative-color-syntax` (css-values.mjs, dialect-tailwind.mjs), and nothing inside it is read
 *  as a literal. Returns `[{ text, index }]` in source order, outermost calls only. */
export function relativeColorOccurrences(value) {
  const s = String(value)
  const b = blankNonColourText(s)
  if (b == null) return []
  return relativeRanges(b).map(([a, z]) => ({ text: s.slice(a, z), index: a }))
}

/** Issue #275 — the colour literals a relative colour HOLDS, at any depth: its origin hex, a
 *  `var()` fallback, a colour call as its origin, and the same inside a relative colour
 *  nested in it (`rgb(from rgb(from #444444 r g b) r g b)` holds `#444444`). Exactly what
 *  `colorLiteralOccurrences` read from such a value before #275 — the same masking (url()
 *  bodies, quoted text, colour expressions), without the relative-colour filter — so
 *  `dna start` can name every relative colour whose literal it no longer observes. Texts,
 *  in source order. */
export function colorLiteralsHeldBy(text) {
  const t = String(text)
  const open = t.indexOf('(')
  const inner = open === -1 ? t : t.slice(open + 1, -1)
  // Issue #320 — a CSS comment in the call is not part of it: read the comment-blanked text,
  // name each literal as the source wrote it (the same positions, `keepLength`)
  const b = blankNonColourText(stripCssComments(inner, { keepLength: true }))
  if (b == null) return []
  return [
    ...literalColorMatches(b, HEX_SCAN_RE).filter((m) => isColorForm(m[0])),
    ...literalColorMatches(b, FN_SCAN_RE).filter((m) => isColorForm(m[0])),
  ].sort((x, y) => x.index - y.index).map((m) => inner.slice(m.index, m.index + m[0].length))
}

/** Does position `i` of `text` start inside a relative colour (`relativeColorOccurrences`)?
 *  For the `border` / `box-shadow` shorthand path in css-values.mjs, which locates its colour
 *  with a pattern: a hex inside a relative colour is its origin, never the shorthand's
 *  colour. */
export function relativeColorRangesOf(text) {
  const b = blankNonColourText(String(text))
  return b == null ? [] : relativeRanges(b)
}

/** Is a call named `name` a gradient — standard, `repeating-`, vendor-prefixed, or the
 *  legacy `-webkit-gradient()` (whose `from()` / `to()` / `color-stop()` helpers sit
 *  inside it)? */
export function isGradientFnName(name) {
  return CSS_GRADIENT_FN_RE.test(name) || name === '-webkit-gradient'
}

/** Does position `i` of `value` start inside a colour expression? For callers that locate
 *  tokens structurally (the gradient-stop and background-layer walk in css-values.mjs). */
export function inColorExpression(ranges, i) {
  return ranges.some(([a, b]) => i >= a && i < b)
}

/** Is this whole value a recognized colour form? The strict test — used everywhere a
 *  value is classified as a colour (extraction, checking, `dna allow`, `dna resolve`).
 *
 *  Issue #275 — relative colour syntax is NOT one, well-formed or not. #218 settled that it
 *  is computed, never a value; but a paren-free one (`rgb(from #123456 r g b)`) still
 *  passed this test, so `dna allow color` adopted it, a custom property holding it entered
 *  the palette, and the `border` / `box-shadow` shorthand path flagged it as a plain
 *  literal — while the same text in `color:` was the computed `relative-color-syntax`.
 *  Every reader now answers alike: a relative colour is found by `isRelativeColorSyntax` /
 *  `relativeColorOccurrences` and reported as computed, and nothing classifies it as a
 *  colour value. (`isColorFnCall` still reads its arguments, so a relative call is never
 *  mistaken for a helper's in `colorExpressionRanges`.) */
export function isColorForm(v) {
  const s = String(v).trim()
  return COLOR_HEX_RE.test(s) || (isColorFnCall(s) && !isRelativeColorSyntax(s))
}

/** Issue #275 — the channel keywords of each colour function in relative colour syntax, and
 *  the position (0-based) of its hue channel, the one channel that takes an angle. */
const RELATIVE_CHANNELS = {
  rgb: ['rgb', -1], rgba: ['rgb', -1], hsl: ['hsl', 0], hsla: ['hsl', 0], hwb: ['hwb', 0],
  lab: ['lab', -1], oklab: ['lab', -1], lch: ['lch', 2], oklch: ['lch', 2],
}
/** `color(from <origin> <space> …)`: the RGB spaces take `r g b`, the XYZ spaces `x y z`. */
const RELATIVE_RGB_SPACES = new Set(['srgb', 'srgb-linear', 'display-p3', 'display-p3-linear', 'a98-rgb', 'prophoto-rgb', 'rec2020', 'rec2100-pq', 'rec2100-hlg', 'rec2100-linear'])
const RELATIVE_XYZ_SPACES = new Set(['xyz', 'xyz-d50', 'xyz-d65'])
const NUMBER_OR_PERCENT_RE = new RegExp(`^(?:${NUMBER_SRC}%?|none)$`, 'i')
const NUMBER_OR_NONE_RE = new RegExp(`^(?:${NUMBER_SRC}|none)$`, 'i') // a hue: no percentage
const ANGLE_RE = new RegExp(`^${NUMBER_SRC}(?:deg|grad|rad|turn)$`, 'i')
const CALL_NAME_RE = /^-?[a-z_][\w-]*\(/i
/** Is token `t` ONE function call — a name, and a `(` whose matching `)` is its last
 *  character? `var(--a)var(--b)` is two calls glued together, not one. */
function isOneCall(t) {
  if (!CALL_NAME_RE.test(t) || !t.endsWith(')')) return false
  let depth = 0
  for (let i = t.indexOf('('); i < t.length; i++) {
    if (t[i] === '(') depth++
    else if (t[i] === ')' && --depth === 0) return i === t.length - 1
  }
  return false
}
/** CSS comments removed (each replaced by a space), so `rgb(/* a *\/from #123 r g b)` reads
 *  as the relative colour it is. For `dna resolve` (core/resolve.mjs) and the test below. */
export function stripCssComments(v, { keepLength = false, remove = false } = {}) {
  const t = String(v)
  if (!keepLength && !remove) return t.replace(/\/\*[\s\S]*?\*\//g, ' ') // `dna resolve`'s reading, unchanged
  // Issue #320 — the two classifier modes leave a quoted string and a `url()` alone: CSS has
  // no comment inside either (postcss agrees), so `url("a/*.png")` or `content: "/*"` is not
  // the start of one. They are matched first and kept as written; only a real comment goes.
  //   `remove`     deletes the comment outright, to read a `var(--name)` reference
  //                (`var(/*x*/--ink)` is `var(--ink)`);
  //   `keepLength` blanks it to spaces of its own length, so a position in the result is the
  //                same position in `v` — the classifier reads the stripped text but prints
  //                and slices the original.
  // #606 — the same reading as the pattern
  //   /("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|url\([^)]*\))|\/\*[\s\S]*?\*\//gi
  // (a quoted string or a `url()` kept, a comment blanked or removed), in one pass: that pattern
  // re-scanned the rest of the value from every unclosed quote, `url(` and `/*`, so a long run of
  // them (`"\"\…`, 60k characters) took a second (quadratic). `t`'s own text is copied, never
  // re-read from a start already passed.
  return scanCssComments(t, remove)
}

/** CSS line terminators, which the `.` of a JS pattern never matches. */
const isLineTerminator = (c) => c === '\n' || c === '\r' || c === '\u2028' || c === '\u2029'
/** #606 — for each position j of `t`, where a quoted string's body that starts at j stops: the
 *  first `q`, or the first backslash with no character after it on its line (or at the end), or
 *  `t.length` — the greedy reading of `(?:\\.|[^q\\])*`, which never gives anything back (the
 *  next character after a given-back step is never `q`). Computed right to left, once. */
function quoteStops(t, q) {
  const n = t.length
  const stop = new Int32Array(n + 2)
  stop[n] = n; stop[n + 1] = n
  for (let j = n - 1; j >= 0; j--) {
    const c = t[j]
    if (c === q) stop[j] = j
    else if (c === '\\') stop[j] = j + 1 < n && !isLineTerminator(t[j + 1]) ? stop[j + 2] : j
    else stop[j] = stop[j + 1]
  }
  return stop
}
const URL_OPEN_RE = /url\(/iy
function scanCssComments(t, remove) {
  const n = t.length
  let dq = null, sq = null // quoteStops, made on the first quote of each kind
  let paren = -2, close = -2 // the next `)` and `*/` found so far (-1: none at all)
  let out = '', from = 0 // `t.slice(from, i)` is copied as it is
  let i = 0
  while (i < n) {
    const c = t[i]
    if (c === '"' || c === "'") {
      const stops = c === '"' ? (dq ??= quoteStops(t, '"')) : (sq ??= quoteStops(t, "'"))
      const j = stops[i + 1]
      if (j < n && t[j] === c) { i = j + 1; continue } // a whole string: kept
      i++; continue
    }
    if (c === 'u' || c === 'U') {
      URL_OPEN_RE.lastIndex = i
      if (URL_OPEN_RE.test(t)) {
        if (paren !== -1 && paren < i + 4) paren = t.indexOf(')', i + 4)
        if (paren !== -1) { i = paren + 1; continue } // a whole url(): kept
      }
      i++; continue
    }
    if (c === '/' && t[i + 1] === '*') {
      if (close !== -1 && close < i + 2) close = t.indexOf('*/', i + 2)
      if (close !== -1) {
        out += t.slice(from, i) + (remove ? '' : ' '.repeat(close + 2 - i))
        i = from = close + 2
        continue
      }
    }
    i++
  }
  return from === 0 ? t : out + t.slice(from)
}

/** Issue #275 — is this whole value WELL-FORMED relative colour syntax? `dna resolve`'s
 *  test, so a malformed `fn(from …)` (`rgb(from nonsense garbage)`, `rgb(from brand r g b)`,
 *  `rgb(from #123456 l c h)`) is refused as invalid input, exit 1, as `dna allow color`
 *  refuses it — instead of being answered "relative colour syntax" on its prefix alone.
 *  It changes no other reader: `dna check` reports any `fn(from …)` call, well-formed or not.
 *
 *  The rule, after CSS comments are removed (`rgb(from /* c *\/ #6789ab r g b)` is valid):
 *  one call spanning the whole value, no top-level comma, no preprocessor variable, and
 *    `fn(from <origin> <channel> <channel> <channel> [/ <alpha>])`
 *    `color(from <origin> <space> <channel> <channel> <channel> [/ <alpha>])`
 *  ORIGIN   a hex, a CSS named colour, `currentcolor`, `transparent`, or a balanced call
 *           (`var(--brand)`, a colour function, a nested relative colour);
 *  CHANNEL  one of the function's own channel keywords — `r g b alpha` for rgb()/rgba(),
 *           `h s l alpha` for hsl()/hsla(), `h w b alpha` for hwb(), `l a b alpha` for
 *           lab()/oklab(), `l c h alpha` for lch()/oklch(), and for color() `r g b alpha` in an
 *           RGB space (`srgb`, `srgb-linear`, `display-p3`, `display-p3-linear`, `a98-rgb`,
 *           `prophoto-rgb`, `rec2020`, `rec2100-pq`, `rec2100-hlg`, `rec2100-linear`) and
 *           `x y z alpha` in an XYZ space (`xyz`, `xyz-d50`, `xyz-d65`), any other space
 *           malformed — or a number, `none`, or ONE balanced call (`calc()`, `var()`,
 *           `clamp()` …), plus a percentage in any channel but the hue and an angle in the
 *           hue channel only (first of hsl()/hsla()/hwb(), third of lch()/oklch());
 *  ALPHA    the same, minus the angle.
 *  Keywords in any letter case. What is inside a nested call is not checked: dna does not
 *  evaluate it, it only needs the shape of the outer call. No list of CSS system colours
 *  exists in this package, so a system colour is not an origin here. */
export function isWellFormedRelativeColor(v) {
  const s = stripCssComments(v).trim()
  if (!isRelativeColorSyntax(s) || PREPROCESSOR_ARG_RE.test(s)) return false
  const open = s.indexOf('(')
  const tokens = []
  let depth = 0, cur = '', close = -1
  for (let i = open + 1; i < s.length; i++) {
    const ch = s[i]
    if (ch === '(') depth++
    if (ch === ')') {
      if (depth === 0) { close = i; break }
      depth--
    }
    if (depth === 0 && (/\s/.test(ch) || ch === '/' || ch === ',')) {
      if (ch === ',') return false
      if (cur) tokens.push(cur)
      if (ch === '/') tokens.push('/')
      cur = ''
    } else cur += ch
  }
  if (close !== s.length - 1) return false
  if (cur) tokens.push(cur)
  const fn = s.slice(0, open).toLowerCase()
  const [from, origin, ...rest] = tokens
  if (from.toLowerCase() !== 'from' || !origin) return false
  const o = origin.toLowerCase()
  if (!(COLOR_HEX_RE.test(origin) || isNamedColor(o) || o === 'currentcolor' || o === 'transparent' || isOneCall(origin))) return false
  let keys, hue, comps
  if (fn === 'color') {
    const [space, ...cs] = rest
    if (!space) return false
    const sp = space.toLowerCase()
    keys = RELATIVE_RGB_SPACES.has(sp) ? 'rgb' : RELATIVE_XYZ_SPACES.has(sp) ? 'xyz' : null
    if (!keys) return false
    hue = -1
    comps = cs
  } else {
    if (!RELATIVE_CHANNELS[fn]) return false
    ;[keys, hue] = RELATIVE_CHANNELS[fn]
    comps = rest
  }
  const keyword = (t) => [...keys].includes(t.toLowerCase()) || t.toLowerCase() === 'alpha' // one letter each: `rg` is no channel
  // the hue channel takes a number, an angle, `none`, its keyword or a call — never a
  // percentage; every other channel and the alpha a number, a percentage, `none`, a keyword
  // or a call — never an angle
  const value = (t, hue) => keyword(t) || isOneCall(t) || (hue ? NUMBER_OR_NONE_RE.test(t) || ANGLE_RE.test(t) : NUMBER_OR_PERCENT_RE.test(t))
  const slash = comps.indexOf('/')
  const chans = slash === -1 ? comps : comps.slice(0, slash)
  if (slash !== -1 && !(comps.length === slash + 2 && value(comps[slash + 1], false))) return false
  return chans.length === 3 && chans.every((t, i) => value(t, i === hue))
}

/** Is this value a HEX colour specifically? `dna allow color` needs to know, because a
 *  readable name (`green-dark`) can only be derived from a colour whose channels are
 *  actually known — see allow.mjs. */
export function isHexColor(v) {
  return COLOR_HEX_RE.test(String(v).trim())
}

/** A colour function whose ONLY defect is an inner `var()` — `hsl(var(--primary))`,
 *  `rgb(var(--x), 0.5)`. This is NOT a colour form: dna cannot know the value behind the
 *  reference, so such a string is never classified as a colour, never extracted, and
 *  never compared. It exists for exactly one caller, `dna resolve`, whose documented
 *  contract (#147) separates "well-formed input that simply isn't a token" (exit 0, an
 *  honest answer) from "malformed input" (exit 1, a usage error). `hsl(var(--primary))`
 *  is perfectly well-formed CSS — it is THE shadcn/Tailwind channel idiom (#151) — so
 *  answering "not a token" with exit 0 is the truthful response, and calling it invalid
 *  would be wrong about the input rather than about the identity. An invalid hex length
 *  (`#12`, `#1234567`) is genuinely malformed and stays exit 1. */
const COLOR_FN_WITH_VAR_RE = new RegExp(String.raw`^(?:rgb|rgba|hsl|hsla|oklch|oklab|lch|lab|hwb|color)\(\s*[^()]*var\(\s*--${CUSTOM_PROP_NAME_SRC}\s*(?:,[^()]*)?\)[^()]*\)$`, 'i')
export function isColorFnWithVarRef(v) {
  return COLOR_FN_WITH_VAR_RE.test(String(v).trim())
}

/** The stable reason name for relative colour syntax, used by every reader (the checker's
 *  value-level skip bucket, the `dna_check` payload, `dna resolve`). One constant so the
 *  extractor, the checker and the CLI can never call the same thing by different names. */
export const RELATIVE_COLOR_REASON = 'relative-color-syntax'

/** CSS relative colour syntax — `<colour-fn>(from <origin> …)` (issue #218).
 *
 *  This is a COMPUTED value: the browser takes the origin colour apart into channels and
 *  builds a new colour from expressions over them. dna cannot evaluate that without the
 *  colour maths this package deliberately does not do, so the result is a colour whose
 *  value is unknown — and an unknown value must never be filled in from somewhere else.
 *
 *  The specific thing that went wrong before this constant existed: the arbitrary-class
 *  path in `readers.mjs` tested the raw inner text for `var(--x)` and, finding one,
 *  classified `bg-[oklch(from_var(--b)_l_c_h)]` as a plain token REFERENCE to `--b`. That
 *  reads a derived colour as if it were `--b`'s own value — wrong on the colour axis in
 *  both directions (it is neither `--b`'s colour nor an arbitrary literal to flag).
 *
 *  Note this is a strictly separate question from whether the expression CONSUMES `--b`.
 *  It does: delete `--b` and the declaration breaks. So `ghost-tokens` liveness still
 *  counts it, exactly as #153 established for `hsl(var(--x))` — "a token can't be dead
 *  while a live composition consumes it, regardless of the wrapping function". The split
 *  is: live for liveness, unresolvable for value. See `dialect-tailwind.mjs`'s relative-colour
 *  branch, which emits one IR item carrying both halves.
 *
 *  Nothing here widens what counts as a colour — it only gives the computed case a name
 *  instead of letting the value fall through to a different, wrong classification. Since
 *  #275 no relative colour is a colour form (`isColorForm`), with or without nested parens,
 *  so asking this first is a matter of naming it, not of keeping it out of a palette. */
export function isRelativeColorSyntax(v) {
  return /^(?:rgb|rgba|hsl|hsla|oklch|oklab|lch|lab|hwb|color)\(\s*from\s/i.test(String(v).trim())
}

/** The custom property a relative colour derives FROM, when its origin is a bare `var()`
 *  — `oklch(from var(--b) l c h)` → `b`. Null when the origin is a literal
 *  (`oklch(from #123456 l c h)`) or anything else dna does not model. This is the token
 *  the expression genuinely consumes, and the ONLY thing about such a value dna may
 *  assert: not its colour, just which token it reads. */
const RELATIVE_ORIGIN_RE = new RegExp(String.raw`^(?:rgb|rgba|hsl|hsla|oklch|oklab|lch|lab|hwb|color)\(\s*from\s+var\(\s*--(${CUSTOM_PROP_NAME_SRC})\s*\)`, 'i')
export function relativeColorOriginToken(v) {
  const m = String(v).trim().match(RELATIVE_ORIGIN_RE)
  return m ? m[1] : null
}

/** Deliberately LOOSER than `isColorForm`: "does this value begin as a colour?".
 *
 *  Used at exactly one site — `model.mjs`'s intake of an identity palette entry's value
 *  into `paletteValues` — where it replaces the pre-existing `/^(#|rgb|hsl)/i` prefix
 *  test with the same test widened to the new function names. It stays a prefix test so
 *  a HAND-AUTHORED identity holding e.g. `hsl(var(--brand))` keeps being accepted into
 *  the comparison map exactly as it is today; narrowing it to `isColorForm` would be an
 *  unrelated behaviour change. This is a superset of `isColorForm`, never a disagreement
 *  with it: nothing is CLASSIFIED as a colour here — these values only ever get compared
 *  for equality against values the strict test already accepted. (Issue #275: the model's
 *  intake leaves relative colour syntax out beside this test — it is never a value.) */
export function looksLikeColorValue(v) {
  return /^(?:#|rgba?\(|hsla?\(|oklch\(|oklab\(|lch\(|lab\(|hwb\(|color\()/i.test(String(v).trim())
}

const STRING_FN_RE = new RegExp(`^(?:${STRING_COLOR_FNS.join('|')})\\(`, 'i')

/** True for a complete colour-function value this module canonicalizes as a STRING
 *  (oklch/oklab/lch/lab/hwb/color) — i.e. one with no hex representation dna will claim.
 *  Never relative colour syntax (#275: a computed value is no colour form). */
export function isStringColorFn(v) {
  const s = String(v).trim()
  return isColorForm(s) && STRING_FN_RE.test(s)
}

/** Issue #275 — the separator spelling of a colour, for COMPARISON ONLY — never for
 *  anything stored or printed. The rules `normalizeColorFn` documents (collapse internal
 *  whitespace runs, no space just inside the parens, the alpha separator as exactly ` / `)
 *  plus comma spacing, the legacy trio's own argument separator. `normColor` leaves the
 *  legacy `rgb()` / `rgba()` / `hsl()` / `hsla()` text at trim + lowercase to keep its
 *  byte-stability contract (what it returns is printed and stored), so two spellings of one
 *  legacy literal — `rgba(#aabbcc, 0.5)` and `rgba(#aabbcc,0.5)` — used to be two colours:
 *  adopted as one, still flagged as the other. Every comparison of a colour against the
 *  palette goes through `colorKey` (core/model.mjs), which applies this to `normColor`'s
 *  result. Moved here from core/identity.mjs (#217), where `--force` already compared with
 *  it. Equates nothing a spelling change cannot explain: no number is rounded, no form is
 *  converted. */
export function canonicalSeparators(s) {
  return String(s)
    .replace(/\s+/g, ' ')        // collapse internal whitespace runs
    .replace(/\(\s+/g, '(')      // no space just inside the opening paren
    .replace(/\s+\)/g, ')')      // ...or before the closing one
    .replace(/\s*,\s*/g, ',')    // argument separator, the legacy trio's own
    .replace(/\s*\/\s*/g, ' / ') // alpha separator spacing, exactly ` / `
}

/** The normalisation rule documented at the top of this file. Returns null for anything
 *  that is not one of the string-canonicalized function forms, so callers can fall
 *  through to their existing normalisation untouched (same contract as `hslToHex`). */
export function normalizeColorFn(raw) {
  const s = String(raw).trim()
  if (!isStringColorFn(s)) return null
  return s
    .toLowerCase()
    .replace(/\s+/g, ' ')        // collapse internal whitespace runs
    .replace(/\(\s+/, '(')       // no space just inside the opening paren
    .replace(/\s+\)$/, ')')      // …or before the closing one
    .replace(/\s*\/\s*/g, ' / ') // alpha separator spacing, exactly ` / `
}

/** Tailwind writes a space inside an arbitrary value as `_` (`bg-[oklch(0.7_0.1_150)]`)
 *  — that underscore is SYNTAX, not part of the colour, and a value carrying it is not a
 *  colour any browser would parse. Decoding it is therefore the opposite of inventing
 *  data: it recovers the value the author actually wrote. `\_` is Tailwind's escape for
 *  a literal underscore; no colour value contains one, but it is honoured anyway so the
 *  decoding can never turn an escaped underscore into a space. */
export function decodeArbitrarySpaces(v) {
  return String(v).replace(/\\_|_/g, (m) => (m === '_' ? ' ' : '_'))
}

/** The user-facing list of accepted forms — one string, so a CLI error message can never
 *  drift from what the code above actually accepts. */
export const COLOR_FORMS_HELP =
  'hex, rgb()/rgba(), hsl()/hsla(), hwb(), oklch(), oklab(), lch(), lab(), color()'

// Issue #151 — the shadcn/Tailwind convention: a custom property holding BARE HSL channels
// (`--primary: 142 71% 29%`, optionally `/ 0.5`), a colour only once composed as
// `hsl(var(--primary))`. This only SHAPES a candidate (`dna start` gates recognition on real
// `hsl(var())` corroboration, `scanHslVarCorroboration`); the `%` on S and L keeps `1 2 3` out.
// Moved here from core/start.mjs (#362) for the pinned-value comparison (core/pinned.mjs).
const HSL_CHANNELS_RE = /^(-?(?:\d+(?:\.\d+)?|\.\d+))(?:deg)?\s+((?:\d+(?:\.\d+)?|\.\d+))%\s+((?:\d+(?:\.\d+)?|\.\d+))%(?:\s*\/\s*((?:\d+(?:\.\d+)?|\.\d+)%?))?$/
/** Bare HSL channels as the `hsl(…)` colour they compose to — the form the identity
 *  records for a corroborated name — or `null` when `val` is not shaped like channels.
 *  (Also `dna doctor`'s `token-scopes` check, to compare a declaration with a record.) */
export function hslChannelsAsColor(val) {
  const cm = String(val).trim().match(HSL_CHANNELS_RE)
  return cm ? `hsl(${cm[1]} ${cm[2]}% ${cm[3]}%${cm[4] ? ` / ${cm[4]}` : ''})` : null
}
