/**
 * Issue #586 — the inline style object dialect: a JS/TS object property with a literal value →
 * facts. `{ color: '#abc', padding: '4px 8px', fontFamily: 'Inter' }` (a `style={{…}}` prop, or
 * any object literal: a key must be a style property before its value is read as a style).
 * Moved here unchanged from core/readers.mjs; the value is read as a stylesheet declaration's is
 * (core/css-values.mjs).
 *
 * As a dialect (core/dialects.mjs): it reads `object-entry` material (today the JS/TS file reader finds it) —
 * `{ key, text, literal }`, `literal` one of `string`, `template` (a template literal without
 * substitutions) or `number`.
 */
import { fontStack } from './fonts.mjs'
import { factOf } from './fact.mjs'
import { STYLE_PROP, classifyStyleValue, fontItem, camel } from './css-values.mjs'

// Issue #247 — the CSS properties (camelCase, vendor prefix stripped) that can hold a
// colour, beyond `STYLE_PROP`. Read ONLY by the JS/TS inline-style path: an object
// literal's key is not known to be a CSS property at all (`{ href: '#fade' }`), so a key
// must be one of these names before its string value is read as a style. A stylesheet
// declaration needs no list — every property is a property there, and every one but
// `COLOR_UNSAFE_PROPS` has its colour literals read (`classifyCssDecl`).
const JS_COLOR_PROPS = new Set([
  'color', 'background', 'backgroundColor', 'backgroundImage',
  'border', 'borderColor', 'borderTop', 'borderRight', 'borderBottom', 'borderLeft',
  'borderTopColor', 'borderRightColor', 'borderBottomColor', 'borderLeftColor',
  'borderBlock', 'borderBlockStart', 'borderBlockEnd', 'borderInline', 'borderInlineStart', 'borderInlineEnd',
  'borderBlockColor', 'borderBlockStartColor', 'borderBlockEndColor', 'borderInlineColor', 'borderInlineStartColor', 'borderInlineEndColor',
  'borderImage', 'borderImageSource',
  'outline', 'outlineColor', 'boxShadow', 'textShadow', 'filter', 'backdropFilter',
  'mask', 'maskImage', 'maskBorder', 'maskBorderSource',
  'columnRule', 'columnRuleColor', 'textDecoration', 'textDecorationColor', 'textEmphasis', 'textEmphasisColor',
  'caretColor', 'accentColor', 'fill', 'stroke', 'stopColor', 'floodColor', 'lightingColor', 'scrollbarColor',
  'tapHighlightColor', 'textStroke', 'textStrokeColor', 'textFillColor', 'listStyle', 'listStyleImage',
])
/** A JS/TS style-object key → the property name `JS_COLOR_PROPS` lists it under:
 *  `WebkitMaskImage` / `webkitMaskImage` / `MozBorderTop` / `msFilter` → `maskImage` /
 *  `borderTop` / `filter`; a quoted kebab key (`'text-shadow'`) is camelCased first. */
function jsColorPropName(key) {
  const c = camel(String(key))
  // The first letter is lowered only when a vendor prefix was really stripped: a
  // PascalCase key that is not prefixed (`Color`, `Background`, `Fill` — column names,
  // data records) is not a CSS property and must not be read as one.
  const unprefixed = c.replace(/^(?:Webkit|webkit|Moz|moz|ms|O)(?=[A-Z])/, '')
  return unprefixed === c ? c : unprefixed.charAt(0).toLowerCase() + unprefixed.slice(1)
}
const isJsColorProp = (key) => JS_COLOR_PROPS.has(jsColorPropName(key))

/** The dialect (core/dialects.mjs): one object property's facts — its style value, then (#284,
 *  `opts.fonts`) its font family. */
export const INLINE_STYLE_OBJECTS = Object.freeze({
  id: 'inline-style-objects',
  reads: Object.freeze(['object-entry']),
  read(_kind, { key, text, literal }, at, opts) {
    const facts = []
    // Issue #247 — a colour-bearing CSS property key (`outline`, `textShadow`,
    // `borderTop`, `WebkitMaskImage`, …) is read too, every colour literal in it, like
    // the same declaration in a stylesheet.
    const colourKey = isJsColorProp(key)
    if ((key in STYLE_PROP || colourKey) && (literal === 'string' || literal === 'number')) {
      const ir = classifyStyleValue(key, text, { file: at.file, line: at.line }, colourKey); if (ir) for (const it of Array.isArray(ir) ? ir : [ir]) facts.push(factOf(it, key, 'inline'))
    }
    // #284 — `fontFamily: '…'`, a string literal only: anything computed is not read.
    if (opts.fonts && camel(key) === 'fontFamily' && (literal === 'string' || literal === 'template')) {
      const stack = fontStack(text)
      if (stack) facts.push(factOf(fontItem({ file: at.file, line: at.line, origin: 'decl' }, 'style-object', stack, `${key}: ${text}`), key, 'inline'))
    }
    return facts
  },
})
