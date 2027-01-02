/**
 * Issue #586 — the Tailwind class style dialect: a class string's tokens → facts. All of the
 * Tailwind class knowledge of reading lives here (utility prefixes, palette families, arbitrary
 * values, variants, Tailwind's default type sizes). Moved here unchanged from core/readers.mjs.
 *
 * As a dialect (core/dialects.mjs): it reads `class-string` material — the tokens of one
 * className / class attribute, class helper call or `@apply` — from every file reader that finds it
 * (today the JS/TS and stylesheet readers; a later Vue or Svelte reader too, with no edit here). `readClass` is also the one reading of one class for `dna start` and `--fix`
 * (`classifyClass`, core/resolvers.mjs).
 */
import { toPx, normColor } from './style-syntax.mjs'
import { isColorForm, decodeArbitrarySpaces, isRelativeColorSyntax, relativeColorOriginToken, RELATIVE_COLOR_REASON } from './color-forms.mjs'
import { firstStrictVarRefName } from './custom-props.mjs'
import { fontStack, arbitraryFontFamily } from './fonts.mjs'
import { splitVariants, splitModifiers, stripClassPrefix } from './class-names.mjs'
import { factOf } from './fact.mjs'
import { fontItem } from './css-values.mjs'

// Tailwind built-in palette families — a color literal by another name.
const FAMILIES = new Set('slate gray zinc neutral stone red orange amber yellow lime green emerald teal cyan sky blue indigo violet purple fuchsia pink rose'.split(' '))
// Shadeless built-in Tailwind colors — literal colors too, just without a numeric shade
// suffix, so the FAMILIES regex (`^[a-z]+-\d{2,3}$`) never matches them.
const SHADELESS_FAMILIES = new Set(['white', 'black'])
// Issue #360 — every family a class can resolve to (`it.family`), the set `dna allow family`
// accepts: `color-family-allowlist` can only ever flag, or be told to allow, one of these.
export const COLOR_FAMILY_NAMES = Object.freeze([...FAMILIES, ...SHADELESS_FAMILIES])
/** Issue #469 review — colour values Tailwind makes as CSS keywords, never from a theme variable:
 *  `bg-transparent` is `transparent` even with a `--color-transparent` in `@theme`. */
export const TAILWIND_COLOUR_KEYWORDS = new Set(['transparent', 'current', 'inherit', 'currentColor'])
/** Issue #480 — a stem that is also a value Tailwind's other utilities of a colour prefix take: a
 *  size (`sm`, `md`, `2xl`, `inner`, `none`, `px`), a number (`2`, `0.5`), a line style
 *  (`dashed`, `wavy`), `auto`, `from-font`. Read only when the project's Tailwind could not be
 *  asked: such a class is then not counted as a use of the theme colour, and that is said. */
export function sizeLikeStem(v) {
  return /^\d+(?:\.\d+)?$/.test(v) || /^(?:[2-9])?x[sl]$/.test(v) || SIZE_LIKE_STEMS.has(v)
}
const SIZE_LIKE_STEMS = new Set(['sm', 'md', 'lg', 'xl', 'xs', 'base', 'none', 'inner', 'px', 'auto', 'full', 'solid', 'dashed', 'dotted', 'double', 'hidden', 'wavy', 'from-font'])
/** Issue #469 — the built-in colour family `classifyClass` reads a colour class of the value `v`
 *  as (`red-500` → `red`, `white` → `white`), by the same two tests it makes; else null. */
export function builtinColourFamily(v) {
  const m = String(v).match(/^([a-z]+)-\d{2,3}$/)
  if (m && FAMILIES.has(m[1])) return m[1]
  return SHADELESS_FAMILIES.has(v) ? v : null
}
// Tailwind's BUILT-IN font-size utility names → the px each one renders at **in a
// stock Tailwind install** (issue #164). These are Tailwind's published defaults, not
// anything measured in the consumer's project: a project that overrides `theme.fontSize`
// renders different px for the same class name, and we deliberately do not read their
// Tailwind config to find out (out of scope per the issue). So every consumer of this
// map must LABEL the number as "Tailwind's default", never assert it as what the page
// actually renders — see rules.mjs's `builtin-type-size` message.
const TW_BUILTIN_TEXT_PX = new Map([
  ['xs', 12], ['sm', 14], ['base', 16], ['lg', 18], ['xl', 20],
  ['2xl', 24], ['3xl', 30], ['4xl', 36], ['5xl', 48], ['6xl', 60],
  ['7xl', 72], ['8xl', 96], ['9xl', 128],
])
const COLOR_PREFIX = new Set('bg text border ring ring-offset from via to fill stroke divide outline decoration accent caret placeholder shadow'.split(' '))
const SPACE_PREFIX = new Set('p px py pt pb pl pr m mx my mt mb ml mr gap gap-x gap-y space-x space-y'.split(' '))

function splitPrefix(cls, prefixes) {
  // Negative Tailwind utilities (-mt-2.5, -inset-1.5, ...) start with '-' before the
  // prefix itself, so match against the sign-stripped body and report the sign
  // separately. The sign still matters for the resulting px value, just not for prefix
  // matching or arbitrary-value detection (`-top-[13px]` vs `top-[13px]`).
  const neg = cls.startsWith('-')
  const body = neg ? cls.slice(1) : cls
  for (const p of prefixes) if (body.startsWith(p + '-')) return [p, body.slice(p.length + 1), neg]
  return null
}
const isArbitrary = (v) => v.startsWith('[') && v.endsWith(']')
const arbInner = (v) => v.slice(1, -1)

/** Issue #536 — the variants a class label is written with (`md:hover:` of `md:hover:-m-[0px]`),
 *  split by the one variant stripper as a fact's are: for a declaration a library caller made
 *  itself, which carries its class only as the label (`raw`), never as a fact. The bracketed
 *  value at its end is read as `0` first, as the plain-zero message has always split it. */
export function variantsOfLabel(raw) {
  return splitVariants(String(raw).replace(/\[[^\]]*\]$/, '0')).variants
}

/** One class token → its fact (or null if it is not design-relevant). Tailwind knowledge; no
 *  model (#518): a class whose meaning depends on the design system (`text-sm`, `bg-brand`) is a
 *  `ref` fact naming the value it asks for. `opts.fonts` — read a font-family class (#284).
 *  `opts.classPrefix` (#2): the project's Tailwind 3 class prefix: a class is read without it and
 *  keeps it in its label, and a class that does not carry it is no utility (null). */
export function readClass(cls, ctx, opts = {}) {
  ctx = { ...ctx, origin: 'class' } // rules treat Tailwind classes and CSS decls differently
  // #291 — the variants are no part of what the class IS, but they are part of how it is
  // written: the label keeps them (`md:p-[13px]`), so a finding names the class in source.
  // #481 — split by the one variant stripper (core/class-names.mjs `splitVariants`): a bracketed,
  // parenthesized or named variant (`data-[state=open]:`, `has-[>svg]:`, `[&_svg]:`,
  // `group-hover/item:`, `*:`) is a variant like `md:`, and never changes how the class is read.
  // A token whose variants cannot be told from its class is not read (the reader counts it).
  const split = splitVariants(cls)
  if (split.problem) return null
  const variants = split.variants
  // #487 — the important modifier (`!p-2`, `p-2!`) and an arbitrary slash modifier (`/[.3]`: an opacity after a colour, a line height after `text-*`) are no part of
  // what the class IS either (`splitModifiers`, built on `splitClassToken`): the class behind them is
  // read as it is without them, and the label is the token as written. A token whose modifiers cannot
  // be told from the class is not read (the reader counts it, `modifierProblem`); one with neither
  // shape is read exactly as before.
  const written = String(cls)
  const mods = splitModifiers(cls)
  if (mods.problem) return null
  const shaped = mods.important !== '' || mods.slash !== ''
  cls = (shaped ? mods.body : split.rest).replace(/\/\d+$/, '') // strip variants + opacity
  if (!cls || cls.startsWith('[')) return null
  const label = shaped ? written : variants + cls
  if (opts.classPrefix) {
    cls = stripClassPrefix(cls, opts.classPrefix)
    if (!cls) return null
  }
  const mk = (o) => ({ ...ctx, raw: label, isToken: false, isLiteral: false, ...o })
  const fact = (item, prop, more = {}) => factOf(item, prop, 'class', { variants, ...more })
  // #518 — what the system is asked about this class, in the old `classifyClass`'s order
  // (#519: core/bind.mjs `bindFact`): a `text-*` class may name a type token first
  const asksOf = (more = {}) => ({ ctx, raw: label, ...more })

  // fontSize (text-*) before color, since text- is shared
  const text = cls.startsWith('text-') ? cls.slice(5) : null
  let builtinPx
  if (text != null) {
    if (isArbitrary(text)) { const inner = arbInner(text); const px = toPx(inner); if (px != null) return fact(mk({ kind: 'fontSize', px, isLiteral: true }), 'text', { asks: asksOf({ text }) }) }
    // Built-in Tailwind size utility (issue #164) — `text-sm`, `text-lg`, … An identity type
    // token named `sm` still takes precedence (the `typography-role` path, unchanged), and so
    // does a COLOUR named `sm`/`base`, which keeps resolving `text-sm` as a colour reference
    // (the colour branch below). Neither `isToken` nor `isLiteral` — it is neither a token
    // reference nor an arbitrary value, so no existing rule sees it; only `builtin-type-size`
    // does. Both precedences are the system's to decide (core/bind.mjs `bindFact`).
    if (TW_BUILTIN_TEXT_PX.has(text)) builtinPx = TW_BUILTIN_TEXT_PX.get(text)
  }
  // spacing
  const sp = splitPrefix(cls, [...SPACE_PREFIX].sort((a, b) => b.length - a.length))
  if (sp) {
    const [p, v, neg] = sp
    const sign = neg ? -1 : 1
    if (isArbitrary(v)) { const px = toPx(arbInner(v)); if (px != null) return fact(mk({ kind: 'spacing', px: sign * px, isLiteral: true }), p) }
    else if (/^(?:\d+|\d*\.\d+)$/.test(v)) return fact(mk({ kind: 'spacing', px: sign * parseFloat(v) * 4, token: cls }), p, { name: v })
    return null
  }
  // color
  const cp = splitPrefix(cls, [...COLOR_PREFIX].sort((a, b) => b.length - a.length))
  if (cp) {
    const [p, v] = cp
    // a `text-*` class the model may still read as a type token
    const typeAsks = text != null ? asksOf({ text }) : null
    // the same class as a named value the design system decides (`text-[x]` only for a type token)
    const named = (more) => (text != null || more ? fact(null, p, { value: v, asks: asksOf({ text: text ?? undefined, ...more }) }) : null)
    if (isArbitrary(v)) {
      const inner = arbInner(v)
      // Issue #218 — relative colour syntax FIRST, because it contains a `var()` and the
      // token-reference test below would otherwise claim `bg-[oklch(from_var(--b)_l_c_h)]`
      // is a reference to `--b`'s VALUE. It is not: it is a colour computed FROM `--b`,
      // and dna has no way to evaluate it. Decided on the DECODED value (#175's underscore
      // rule), since `from_var(--b)` is how Tailwind spells `from var(--b)`.
      //
      // One IR item carries both halves of the split (see color-forms.mjs):
      //   • `token` — the expression really does consume `--b` at render time, so
      //     `ghost-tokens` must keep counting it as a live use, exactly as #153 settled
      //     for `hsl(var(--x))`. lint.mjs's usage loop reads `d.token` and is unchanged.
      //   • `computed` — the reason name, which says the VALUE is unknown. `checkDecl`
      //     returns immediately on a `ref`, so this is never a colour to compare, never
      //     an `arbitrary-values` violation, and never resolved to `--b`'s colour; it
      //     additionally suppresses `prefer-semantic`, whose "→ use <semantic>" swap
      //     would throw the relative computation away. lint.mjs buckets it by that name
      //     so the human is told what was not resolved instead of it vanishing.
      // A relative colour whose origin is NOT a bare `var()` (`oklch(from #123456 l c h)`)
      // consumes no token, so it carries no `token` — still bucketed, still never a value.
      const decodedInner = decodeArbitrarySpaces(inner)
      if (isRelativeColorSyntax(decodedInner)) {
        const origin = relativeColorOriginToken(decodedInner)
        return fact(mk({ kind: 'ref', ...(origin ? { token: origin } : {}), computed: RELATIVE_COLOR_REASON, value: decodedInner }), p, { asks: typeAsks })
      }
      const refName = firstStrictVarRefName(inner)
      if (refName != null) return fact(mk({ kind: 'ref', token: refName }), p, { asks: typeAsks })
      // Tailwind encodes a space inside an arbitrary value as `_`
      // (`bg-[oklch(0.7_0.1_150)]`), so the underscores are decoded back to spaces before
      // the value is recognized (#175) — otherwise every space-separated colour function
      // is unrecognizable here, and the one that IS recognized would carry a value
      // (`oklch(0.7_0.1_150)`) that no browser would ever parse. Hex and the comma form
      // of rgb()/hsl() contain no underscores, so their behaviour is untouched.
      const decoded = decodeArbitrarySpaces(inner)
      if (isColorForm(decoded)) return fact(mk({ kind: 'color', hex: normColor(decoded), isLiteral: true }), p, { asks: typeAsks })
      return named()
    }
    const famMatch = v.match(/^([a-z]+)-\d{2,3}$/)
    if (famMatch && FAMILIES.has(famMatch[1])) return fact(mk({ kind: 'color', family: famMatch[1], isLiteral: true }), p, { value: v, asks: typeAsks, name: v })
    // Shadeless built-ins (bg-white, text-black, ...) are literal colors too — but
    // transparent/current/inherit/none are idioms, not colors, and must never flag
    // (they're not in SHADELESS_FAMILIES, so they fall through to the token check below).
    if (SHADELESS_FAMILIES.has(v)) return fact(mk({ kind: 'color', family: v, isLiteral: true }), p, { value: v, asks: typeAsks, name: v })
    // #469 — a Tailwind 4 theme colour's class: `bg-brand` is `--color-brand` of an `@theme`
    // block, the one place Tailwind 4 makes a colour utility from — also when `--brand` is a
    // custom property too (`@theme inline { --color-brand: var(--brand) }`, whose `--brand` is
    // then consumed through that definition). Empty without `@theme` colours: no reading changes.
    // `dna check --fix` refuses a stem two tokens share (core/fix.mjs `classAnswer`).
    // #518 — whether the model holds such a theme colour, or a colour token `v`, is the
    // system's to say (core/bind.mjs `bindFact`); a colour keyword is never read through a theme variable.
    return named({ builtinPx, colour: v, keyword: TAILWIND_COLOUR_KEYWORDS.has(v) })
  }
  // radius (arbitrary only — named radii aren't gated). Issue #135: a percent value
  // (`rounded-[50%]`) has no px equivalent (`toPx` has no `%` support — it's a length
  // unit, a percent is relative) but is exactly the pill/circle idiom form this issue
  // models — carried as `radiusPct` alongside the existing `px` field (null here) so
  // rules.mjs's membership+idiom check can match it, instead of silently producing no
  // IR item at all the way this branch used to for any `%` value.
  const rm = cls.match(/^rounded(?:-[a-z]+)?-(\[.+\])$/)
  if (rm && isArbitrary(rm[1])) {
    const p = cls.slice(0, cls.length - rm[1].length - 1)
    const inner = arbInner(rm[1])
    const px = toPx(inner)
    if (px != null) return fact(mk({ kind: 'radius', px, isLiteral: true }), p)
    const pctM = inner.match(/^([\d.]+)%$/)
    if (pctM) return fact(mk({ kind: 'radius', px: null, radiusPct: parseFloat(pctM[1]), isLiteral: true }), p)
  }
  // font family (#284) — the arbitrary form only; `font-sans` and a theme key are names,
  // and `font-[600]` is a weight (`arbitraryFontFamily` takes the two evident family forms).
  if (opts.fonts && cls.startsWith('font-') && isArbitrary(cls.slice(5))) {
    const list = arbitraryFontFamily(decodeArbitrarySpaces(arbInner(cls.slice(5))))
    const stack = list == null ? null : fontStack(list)
    if (stack) return fact(fontItem(ctx, 'class', stack, label), 'font')
  }
  return null
}

/** The dialect (core/dialects.mjs): every token of a class string, in order, each through `readClass`. */
export const TAILWIND_CLASSES = Object.freeze({
  id: 'tailwind-classes',
  reads: Object.freeze(['class-string']),
  read(_kind, tokens, at, opts) {
    const facts = []
    for (const cls of tokens) { const f = readClass(cls, at, opts); if (f) facts.push(f) }
    return facts
  },
})
