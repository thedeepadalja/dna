/**
 * Issue #586 — the CSS declaration dialect: one stylesheet declaration → facts (its font family,
 * #284; its values; every `var()` it consumes). Moved here unchanged from core/readers.mjs; the
 * value is read by core/css-values.mjs, as an inline style object's is.
 *
 * As a dialect (core/dialects.mjs): it reads `declaration` material (today the stylesheet reader finds it) —
 * `{ prop, value, interpolated, inFontFace }`: the property and value as written, whether the
 * value holds preprocessor interpolation (`#{$x}`, `@{x}`: #237), and whether it sits in
 * `@font-face`. `readCssDecl` is also the one reading of one declaration for `dna start` and
 * `--fix` (`classifyCssDecl`, core/resolvers.mjs).
 */
import { COLOR_UNSAFE_PROPS, stripCssComments } from './color-forms.mjs'
import { isCustomPropDecl, strictVarRefNames } from './custom-props.mjs'
import { fontStack, fontShorthandFamily } from './fonts.mjs'
import { factOf } from './fact.mjs'
import { classifyStyleValue, fontItem, camel } from './css-values.mjs'

/** One stylesheet declaration (`prop` as written) → its font item, or null. */
function fontDeclItem(prop, value, ctx, inFontFace) {
  const p = String(prop).toLowerCase()
  const list = p === 'font-family' ? value : p === 'font' && !inFontFace ? fontShorthandFamily(value) : null
  const stack = list == null ? null : fontStack(list)
  return stack ? fontItem({ ...ctx, origin: 'decl' }, inFontFace ? 'font-face' : p, stack, `${prop}: ${value}`, inFontFace ? { declared: true } : {}) : null
}

/** #518 — one CSS declaration (`prop` as written, kebab-case) → its items, always an array, as
 *  the stylesheet reader reads it: no model (it never read one). #519 — core/resolvers.mjs
 *  `classifyCssDecl` is this for `dna start` and `--fix`. */
export function readCssDecl(prop, value, ctx) {
  // Issue #247 — every property's colour literals are read, except a custom property (a
  // token DEFINITION, never usage — exempt here as in `dna start`) and
  // `COLOR_UNSAFE_PROPS`, the same exemptions `dna start`'s observed-colour scan has.
  const p = String(prop)
  const scanColours = !isCustomPropDecl(p) && !COLOR_UNSAFE_PROPS.has(p.toLowerCase())
  const ir = classifyStyleValue(camel(prop), value, ctx, scanColours, p, true)
  return ir ? (Array.isArray(ir) ? ir : [ir]) : []
}

/** The dialect (core/dialects.mjs): one declaration's facts, in the order the stylesheet reader
 *  always made them — the font family, the values, then each `var()` not already read. */
export const CSS_DECLARATIONS = Object.freeze({
  id: 'css-declarations',
  reads: Object.freeze(['declaration']),
  read(_kind, decl, at, opts) {
    // custom-property declarations ARE the token definitions — exempt by content, right
    // here, so a file that both defines tokens and styles things still gets its styling
    // linted (whole-file exemption created the single-stylesheet trap).
    if (isCustomPropDecl(decl.prop)) return null
    const facts = []
    // Issue #284 — a `font-family` / `font` declaration (not an interpolated one, #237).
    if (opts.fonts && !decl.interpolated) {
      const font = fontDeclItem(decl.prop, decl.value, at, decl.inFontFace)
      if (font) facts.push(factOf(font, decl.prop, 'css'))
    }
    // Issue #237 — an interpolated value (`#{$x}`, `@{x}`) is only known once the
    // preprocessor runs: no literal is read from it, but a `var()` in it is a real ref.
    const irs = decl.interpolated ? [] : readCssDecl(decl.prop, decl.value, at)
    // #537 — an SCSS `$x:` (or LESS `@x:`) declaration DEFINES a variable: read as before, and
    // marked, so the learned engine does not lint a token definition as usage (core/lint.mjs)
    const definition = /^[$@]/.test(decl.prop)
    for (const it of irs) facts.push(factOf(it, decl.prop, 'css', definition ? { definition } : {}))
    // remaining var() refs (multi-var values, non-classified props) — skip the ones
    // classifyStyleValue already emitted, or every ref double-fires downstream rules.
    // Issue #229 — every ref the call emitted, not just a single one: a gradient emits one
    // per `var()` stop, and the old single-item test (`ir.kind === 'ref'`) never matched an
    // array, so each of them would have been emitted a second time here.
    const emitted = new Set(irs.filter((it) => it.kind === 'ref' && it.token).map((it) => it.token))
    for (const name of strictVarRefNames(stripCssComments(decl.value, { remove: true })))
      if (!emitted.has(name)) facts.push(factOf({ file: at.file, line: at.line, kind: 'ref', token: name, isToken: false, isLiteral: false, raw: decl.prop }, decl.prop, 'css'))
    return facts
  },
})
