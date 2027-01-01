/**
 * Issue #586 — the stylesheet file reader (plain CSS, CSS Modules, SCSS, Less, PCSS): stylesheet
 * syntax only. It parses the file (`parseStylesheet`, core/style-syntax.mjs — once per run) and
 * hands the style material it finds to the style dialects (core/dialects.mjs) that read it here.
 *
 * Material it finds (`finds`), in source order:
 *   declaration    `{ prop, value, interpolated, inFontFace }`, every declaration
 *                  (`walkStyleDecls`, #237: the one way any stylesheet's declarations are read):
 *                  the property and value as written, whether the value holds preprocessor
 *                  interpolation (`#{$x}`, `@{x}`), and whether it sits in `@font-face`.
 *                  Styling: `unread` when no dialect reads it.
 *   class-string   the tokens of one `@apply` (not a LESS mixin call `.apply();`), after every
 *                  declaration. Styling: `unread` when no dialect reads it.
 * Beside the facts, read on demand (#368): each `@apply` as a class string and the class names
 * this stylesheet defines; and (#481) an `@apply` holding a class whose variants cannot be told
 * from the class, counted once (`unreadClassExpressions`).
 */
import { STYLESHEET_RE, parseStylesheet, walkStyleDecls, hasInterpolation } from './style-syntax.mjs'
import { applyClassString, cssClassNamesOf, splitVariants, modifierProblem, showToken } from './class-names.mjs'
import { DETAIL } from './fact.mjs'

/**
 * Issue #694 — learned engine (`opts.themes`, the same setting that marks a TS/JS theme's
 * definitions): the page background a GLOBAL stylesheet (not a CSS Module) sets on the root
 * element is a theme definition, not usage — `:root { @apply bg-[#fcfcfc] }`,
 * `html, body { background-color: #f4f1ea }`, also inside `@media (prefers-color-scheme: dark)` or
 * `@layer base`. Only a `background` / `background-color` declaration, or a `bg-*` class of an
 * `@apply`, written directly in a rule whose every selector is the root element: `:root`, `html` or
 * `body`, alone or with a qualifier on that same element (`:root.dark`, `html[data-theme="dark"]`).
 * A descendant (`body .card`), any other property, and a CSS Module are judged as before. Marked,
 * never dropped: core/lint.mjs counts them on the theme-definitions line.
 */
export const ROOT_DEFINITION = 'root'
/**
 * Issue #694 — learned engine (`opts.themes`): a THEME STYLESHEET, by its name — `_variables`,
 * `_palette` or `theme` (with or without the partial's `_`, any stylesheet extension:
 * `_variables.scss`, `palette.less`, `themes/dark/theme.scss`). Its DEFINITIONS are not usage: a
 * `$x:` / custom property (as in any stylesheet), and every declaration in a rule whose every
 * selector is the root element (`:root`, `html`, `body`, qualified on it) or inside `@theme`. Its
 * other rules (`.promo { padding: 13px }`) are still judged — at warn only, never blocking
 * (core/lint.mjs, as a story is, #641): a name says theme, it does not prove every rule is one.
 */
export const THEME_STYLESHEET = 'theme-stylesheet'
const THEME_STYLESHEET_NAMES = new Set(['variables', 'palette', 'theme'])
export const isThemeStylesheet = (file) => {
  const base = String(file).split('/').pop() ?? ''
  const dot = base.indexOf('.')
  const stem = (dot < 0 ? base : base.slice(0, dot)).toLowerCase()
  return dot > 0 && STYLESHEET_RE.test(base) && THEME_STYLESHEET_NAMES.has(stem.startsWith('_') ? stem.slice(1) : stem) && base.split('.').length === 2
}
const ROOT_SELECTOR_RE = /^(?::root|html|body)(?:[.#[:][^\s>+~]*)?$/i
const ROOT_BACKGROUND_PROPS = new Set(['background', 'background-color'])
const MODULE_RE = /\.module\.[a-z]+$/i
const rootRule = (node) => {
  const r = node?.parent
  if (r?.type !== 'rule' || !Array.isArray(r.selectors) || !r.selectors.length) return false
  return r.selectors.every((sel) => ROOT_SELECTOR_RE.test(String(sel).trim()))
}
// #694 — a declaration (or @apply) of a theme stylesheet that defines the theme: in a root-element rule or in `@theme`
const themeDefinition = (node) => {
  for (let p = node?.parent; p; p = p.parent) if (p.type === 'atrule' && String(p.name).toLowerCase() === 'theme') return true
  return rootRule(node)
}
const markAs = (facts, from, definition) => { for (let i = from; i < facts.length; i++) if (facts[i][DETAIL] && facts[i].kind !== 'ref' && !facts[i][DETAIL].definition) facts[i][DETAIL].definition = definition }
const markRoot = (facts, from, test) => { for (let i = from; i < facts.length; i++) if (facts[i][DETAIL] && test(facts[i])) facts[i][DETAIL].definition = ROOT_DEFINITION }

/** A declaration as the dialects are handed it. Whether its value is interpolated, and whether it
 *  sits in `@font-face`, are found when a dialect asks (a custom property is never asked). */
class Declaration {
  #file; #decl; #interpolated
  constructor(file, decl) { this.#file = file; this.#decl = decl; this.prop = decl.prop; this.value = decl.value }
  get interpolated() { return (this.#interpolated ??= hasInterpolation(this.#file, this.value)) }
  get inFontFace() { const p = this.#decl.parent; return p?.type === 'atrule' && p.name.toLowerCase() === 'font-face' }
}

function readStylesheet(file, src, opts, dialects) {
  const facts = []
  // #586 — styling material no dialect reads (core/dialects.mjs); empty while every kind has one
  const unread = []
  // A genuine CSS syntax error used to be swallowed here (`catch { return out }`),
  // silently returning empty IR — indistinguishable from a real "no design-relevant
  // declarations" clean file. Let it propagate: the caller (lint.mjs's coverage
  // accounting, and the main scan loop) now wraps every `.resolve()` call in try/catch
  // and buckets a thrown error as a `parse-error` skip instead of a silent pass.
  const rootNode = parseStylesheet(file, src)
  const rootDefs = !!opts?.themes && !MODULE_RE.test(file) // #694
  const themeSheet = !!opts?.themes && isThemeStylesheet(file) // #694
  walkStyleDecls(file, rootNode, (decl) => {
    const at = { file, line: decl.source?.start?.line ?? 1 }
    const from = facts.length
    if (!dialects.read('declaration', new Declaration(file, decl), at, opts, facts)) unread.push(dialects.unread('declaration', at))
    if (rootDefs && ROOT_BACKGROUND_PROPS.has(String(decl.prop).toLowerCase()) && rootRule(decl)) markRoot(facts, from, (f) => f.kind !== 'ref') // #694
    if (themeSheet && themeDefinition(decl)) markAs(facts, from, THEME_STYLESHEET) // #694
  })
  // #368 — each @apply as one class string, and the class names this stylesheet defines
  // (core/utility-classes.mjs): read on demand, beside the items, never one of them
  const applies = []
  // #481 — an @apply with a class whose variants dna cannot tell from the class: counted once, as
  // the JS/TS reader counts a className (`dna check`'s closing line, `dna doctor`)
  const unreadApply = []
  rootNode.walkAtRules('apply', (at) => { // Tailwind @apply → class usage (for refs)
    if (at.mixin) return // #237: a LESS mixin call `.apply();` is not Tailwind's @apply
    applies.push(at)
    const line = at.source?.start?.line ?? 1
    const tokens = at.params.split(/\s+/).filter(Boolean)
    const from = facts.length
    if (tokens.length) { const where = { file, line }; if (!dialects.read('class-string', tokens, where, opts, facts)) unread.push(dialects.unread('class-string', where)) }
    if (rootDefs && rootRule(at)) markRoot(facts, from, (f) => f.kind === 'color' && f.prop === 'bg') // #694: a `bg-*` class of the root's @apply
    if (themeSheet && themeDefinition(at)) markAs(facts, from, THEME_STYLESHEET) // #694
    let variant = null, modifier = null
    for (const cls of tokens) {
      if (!variant && cls.includes(':') && splitVariants(cls).problem) variant = cls
      if (!modifier && modifierProblem(cls)) modifier = cls
    }
    if (variant) unreadApply.push({ line, kind: 'variant', name: variant })
    if (modifier) unreadApply.push({ line, kind: 'modifier', name: showToken(modifier) }) // #487
  })
  // the class strings and the class names this stylesheet defines are read on demand, as before
  return {
    facts,
    unread,
    get classStrings() { return applies.map((at) => ({ line: at.source?.start?.line ?? 1, tokens: applyClassString(at.params), merge: null })).filter((s) => s.tokens.length) },
    get cssClasses() { return cssClassNamesOf(rootNode) },
    unreadClassExpressions: unreadApply,
  }
}

/** The file reader (core/readers.mjs). */
export const STYLESHEET_FILE_READER = Object.freeze({
  id: 'postcss',
  test: (f) => STYLESHEET_RE.test(f),
  finds: Object.freeze(['declaration', 'class-string']),
  read: readStylesheet,
})
