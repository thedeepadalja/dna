/**
 * Issue #690 — the VISUAL evidence `dna similar` needs before it calls one piece of JSX a copy of a
 * library component, and the shapes it reads that evidence from. Kept apart from core/similar.mjs
 * so a second caller (#691: two branches, each adding a component) can ask the same questions of
 * two sides with no diff run around them.
 *
 * Three questions, each a pure function of parsed source:
 *
 *   1. CLASSES (`classEvidence`): the classes one JSX element renders, split into BASE (always
 *      applied) and VARIANT (applied under a condition: a `?:` branch, a `&&`/`||`/`??` side, a
 *      `clsx({ 'p-2': on })` key, a lookup in a table of classes, or a `cva(…)`/`tv(…)` variant).
 *      Read through the one class-string walk (core/class-names.mjs `forEachClassString`), plus
 *      what a className NAMES in its own file: a call of a top-level `const x = cva(…)`/`tv(…)`
 *      (base: the first argument or `base`; variant: everything else), an element access
 *      `tones[tone]` of a top-level object of strings, a property `tones.ok`, or a top-level
 *      string constant. Nothing is read from another file. A shadcn Badge is one `<span>` whose
 *      classes all live in `badgeVariants` — before #690 its shape was one feature, and a
 *      hand-built copy of it was never compared.
 *   2. SAME LOOK (`sameLook`): a candidate element and a library component that renders ONE
 *      element (its children passed through) — a Badge, a Chip, a Card shell. The candidate's base
 *      classes must be explained by the component's base classes (asymmetric, as containment), at
 *      least LOOK_MIN_SHARED of them, covering at least half of the component's base (the size
 *      guard), and at least LOOK_MIN_VISUAL of the shared classes must be visual — not layout
 *      (`isLayoutClass`): `flex flex-col gap-2 p-4` is every stack, never a copy of one.
 *   3. EVIDENCE GATE (`visualGate`): every other match (containment, near-identical) also needs
 *      DOM on both sides and MIN_SHARED_CLASSES classes in common, MIN_SHARED_VISUAL of them
 *      visual. A field test on 5 public repositories found 19 of 22 sampled claims false: trees of
 *      components with no class at all (styled-components, Mantine, a provider tree, an email
 *      template) whose STRUCTURE matched, and rows that share only `flex items-center gap-2`.
 *      Structure alone is not a look. A subtree is DOM when it holds a host element (a lowercase
 *      tag; through a nested library component, that component's answer) or a classed element
 *      that is not a library component (a polymorphic `<Comp className=…>`); a tree of
 *      components with neither (`<Provider><Router>…`, an email's `<Html><Body>`) is not.
 *      A match the gate drops is counted and named by the caller, never dropped in silence.
 *
 * And one about wrappers (`wrapperOf`): a component whose whole render is ONE library component
 * with no JSX children of its own (`StatusChip = (p) => <Badge variant={…} {...p} />`).
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import { activeTypescript } from './ts-capability.mjs'
import { forEachClassString, forEachVariantClassString, variantBindings, CLASS_ATTRIBUTES, stripClassPrefix } from './class-names.mjs'

/** Classes a containment or near-identical match must share with the component (gate 3). */
export const MIN_SHARED_CLASSES = 3
/** Of those, how many must be visual (not layout, `isLayoutClass`). */
export const MIN_SHARED_VISUAL = 2
/** Base classes a one-element component needs, and a same-look candidate must share with it. */
export const LOOK_MIN_SHARED = 4
/** Of the shared base classes, how many must be visual (not layout). */
export const LOOK_MIN_VISUAL = 2
/** The share of the component's base classes a same-look candidate must cover (the size guard). */
export const LOOK_MIN_COVER = 0.5

// The utilities a class bag keeps (core/similar.mjs `classTokens` keeps the same ones): a class
// with a `-` or `/`, or one of these bare words. A plain identifier or a label ('Low', 'neutral')
// read from a table is not a class.
const BARE_UTILS = new Set(['flex', 'grid', 'block', 'inline', 'hidden', 'border', 'rounded', 'uppercase', 'lowercase', 'capitalize', 'italic', 'underline', 'truncate', 'relative', 'absolute', 'sticky', 'fixed', 'container', 'shadow', 'ring', 'transition'])
// Issue #2: the project's Tailwind 3 class prefix, for the length of one run (a `dna mcp` process
// answers for several projects): `withClassPrefix` opens the run, `setClassPrefix` fills it in.
const prefixes = new AsyncLocalStorage()
export const withClassPrefix = (fn) => prefixes.run({ prefix: '' }, fn)
export function setClassPrefix(prefix) { const run = prefixes.getStore(); if (run) run.prefix = prefix }
/** `tok` without its variant prefixes and the project's class prefix (`hover:tw-bg-x` → `bg-x`). A
 *  class of the project's own that does not carry the prefix stays as it is: it is still a class two
 *  components can share. */
export function bareClass(tok) {
  const t = String(tok).replace(/^(?:[a-z][\w-]*:)+/, '')
  return stripClassPrefix(t, prefixes.getStore()?.prefix) ?? t
}
/** `tok` with its variant prefixes taken off (`hover:bg-x` → `bg-x`) when it is a utility, else null. */
export function utilityOf(tok) {
  const t = bareClass(tok)
  return /^[a-z]/.test(t) && (t.includes('-') || t.includes('/') || BARE_UTILS.has(t)) ? t : null
}

// Layout: where a box sits and how its children flow, not how it looks. Everything else (colour,
// border, radius, shadow, type, padding of a chip) is visual.
const LAYOUT_RE = /^(?:flex|grid|inline-flex|inline-grid|block|inline-block|inline|hidden|contents|relative|absolute|fixed|sticky|static|container|isolate|(?:items|justify|content|self|place|gap|space-[xy]|divide-[xy]|flex|grid|col|row|order|basis|w|h|min-w|min-h|max-w|max-h|size|overflow|overscroll|inset|inset-[xy]|top|left|right|bottom|start|end|z|m|mx|my|mt|mr|mb|ml|ms|me|-m|-mx|-my|-mt|-mr|-mb|-ml)-|grow|shrink|mx-auto)/
/** Whether a utility (variants taken off) is layout rather than look. */
export const isLayoutClass = (cls) => LAYOUT_RE.test(cls)

const unwrap = (ts, e) => {
  while (e && (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isNonNullExpression(e) || (ts.isSatisfiesExpression && ts.isSatisfiesExpression(e)))) e = e.expression
  return e
}

const fileCache = new WeakMap()
/** The top-level `const`s of a file (name → initializer, unwrapped) and its cva/tv bindings. */
function fileFacts(sf) {
  let f = fileCache.get(sf)
  if (f) return f
  const { ts } = activeTypescript()
  const consts = new Map()
  for (const st of sf.statements) {
    if (!ts.isVariableStatement(st)) continue
    for (const d of st.declarationList.declarations) if (ts.isIdentifier(d.name) && d.initializer) consts.set(d.name.text, unwrap(ts, d.initializer))
  }
  f = { consts, bound: variantBindings(ts, sf) }
  fileCache.set(sf, f)
  return f
}

const LOGICAL = (ts, k) => k === ts.SyntaxKind.AmpersandAmpersandToken || k === ts.SyntaxKind.BarBarToken || k === ts.SyntaxKind.QuestionQuestionToken
/** Whether `node` is applied only under a condition, looking up to (not past) `top`. */
function conditional(ts, node, top) {
  for (let n = node, p = node.parent; p && n !== top; n = p, p = p.parent) {
    if (ts.isConditionalExpression(p) && (p.whenTrue === n || p.whenFalse === n)) return true
    if (ts.isBinaryExpression(p) && LOGICAL(ts, p.operatorToken.kind)) return true
    if (ts.isPropertyAssignment(p) && p.name === n) return true // clsx({ 'p-2': on })
    if (ts.isElementAccessExpression(p) && p.expression === n) return true // a table lookup
  }
  return false
}

/** The kind (`cva`/`tv`) of a call to a top-level variant function of this file, else null. */
function variantCallKind(ts, call, bound) {
  const e = call.expression
  if (ts.isIdentifier(e)) return bound.names.get(e.text) ?? null
  if (ts.isPropertyAccessExpression(e) && ts.isIdentifier(e.expression)) { const k = bound.namespaces.get(e.expression.text); return k && e.name.text === k ? k : null }
  return null
}

/**
 * The classes JSX element `el` renders (module comment, 1): `{ base: Set, variant: Set }`, each a
 * utility with its variants taken off. `sf` is its parsed file.
 */
export function classEvidence(el, sf) {
  const { ts } = activeTypescript()
  const base = new Set(), variant = new Set()
  const opening = ts.isJsxElement(el) ? el.openingElement : ts.isJsxSelfClosingElement(el) ? el : null
  if (!opening) return { base, variant }
  const { consts, bound } = fileFacts(sf)
  const put = (into, tokens) => { for (const t of tokens) { const u = utilityOf(t); if (u) into.add(u) } }
  const seen = new Set() // a constant read once per element (a cycle `const a = b; const b = a` ends here)
  // the class strings of `expr`, every one into `into` (or by its own condition when `into` is null)
  const readStrings = (expr, top, into) => forEachClassString(ts, sf, expr, (s) => put(into ?? (conditional(ts, s.node, top) ? variant : base), s.tokens))
  // what an expression of the className NAMES in this file
  const follow = (expr, top) => {
    const visit = (n) => {
      if (ts.isCallExpression(n)) {
        const callee = n.expression
        const name = ts.isIdentifier(callee) ? callee.text : null
        const init = name ? consts.get(name) : null
        if (init && ts.isCallExpression(init) && !seen.has(name)) {
          const kind = variantCallKind(ts, init, bound)
          if (kind) {
            seen.add(name)
            const cond = conditional(ts, n, top)
            const baseArg = kind === 'cva' && init.arguments[0] && !ts.isObjectLiteralExpression(unwrap(ts, init.arguments[0])) ? init.arguments[0] : null
            const inBase = (s) => {
              if (baseArg && s.pos >= baseArg.pos && s.end <= baseArg.end) return true
              for (let p = s.parent; p && p !== init; p = p.parent) if (ts.isPropertyAssignment(p) && p.name.getText(sf) === 'base' && ts.isObjectLiteralExpression(p.parent) && p.parent.parent === init) return true
              return false
            }
            forEachVariantClassString(ts, sf, init, kind, (s) => put(!cond && inBase(s.node) ? base : variant, s.tokens))
          }
        }
      } else if (ts.isElementAccessExpression(n) && ts.isIdentifier(n.expression)) {
        const name = n.expression.text
        const init = consts.get(name)
        if (init && ts.isObjectLiteralExpression(init) && !seen.has(name)) { seen.add(name); tableStrings(init, variant, 2) }
      } else if (ts.isPropertyAccessExpression(n) && ts.isIdentifier(n.expression)) {
        const name = n.expression.text
        const init = consts.get(name)
        if (init && ts.isObjectLiteralExpression(init)) {
          const p = init.properties.find((q) => ts.isPropertyAssignment(q) && q.name.getText(sf).replace(/^['"]|['"]$/g, '') === n.name.text)
          if (p) { const v = unwrap(ts, p.initializer); if (ts.isStringLiteralLike(v) || ts.isTemplateExpression(v)) readStrings(v, v, conditional(ts, n, top) ? variant : base) }
        }
        return
      } else if (ts.isIdentifier(n) && n.parent && !ts.isPropertyAccessExpression(n.parent) && !ts.isElementAccessExpression(n.parent) && !(ts.isCallExpression(n.parent) && n.parent.expression === n)) {
        const init = consts.get(n.text)
        if (init && (ts.isStringLiteralLike(init) || ts.isTemplateExpression(init)) && !seen.has(n.text)) { seen.add(n.text); readStrings(init, init, conditional(ts, n, top) ? variant : base) }
      }
      n.forEachChild(visit)
    }
    visit(expr)
  }
  // the string values of a table of classes, `depth` objects deep (`{ ok: { classes: '…', label: 'Ok' } }`)
  const tableStrings = (obj, into, depth) => {
    for (const p of obj.properties) {
      if (!ts.isPropertyAssignment(p)) continue
      const v = unwrap(ts, p.initializer)
      if (ts.isStringLiteralLike(v) || ts.isTemplateExpression(v)) readStrings(v, v, into)
      else if (depth > 1 && ts.isObjectLiteralExpression(v)) tableStrings(v, into, depth - 1)
    }
  }
  for (const a of opening.attributes?.properties ?? []) {
    if (!ts.isJsxAttribute(a) || !a.initializer || !CLASS_ATTRIBUTES.has(a.name.getText(sf))) continue
    const init = a.initializer
    const top = ts.isJsxExpression(init) ? init.expression : init
    if (!top) continue
    readStrings(top, top, null)
    follow(top, top)
  }
  return { base, variant }
}

/** Every JSX element of the subtree at `node` (fragments looked through), the root first. */
export function elementsOf(node) {
  const { ts } = activeTypescript()
  const out = []
  const visit = (n) => {
    if (ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n)) out.push(n)
    n.forEachChild(visit)
  }
  visit(node)
  return out
}

const tagText = (el) => { const { ts } = activeTypescript(); return ts.isJsxElement(el) ? el.openingElement.tagName.getText() : el.tagName.getText() }
/** A host (DOM) element: a lowercase tag, or a lowercase member's last part (`motion.div`). */
export const isHostTag = (tag) => /^[a-z]/.test(String(tag).split('.').pop() ?? '')

/**
 * The visual facts of a subtree (the candidate or a library component's render):
 * `{ classes: Set, host: boolean }` — every class any element of it renders (base and variant),
 * with `extra` (the class features of its bag, which hold a library component's expanded
 * children) added, and whether any element is a host element (`hostOf(tag)`: a nested library
 * component's own answer, else `isHostTag`).
 */
export function visualFacts(node, sf, extra = [], hostOf = null) {
  const classes = new Set(extra)
  let host = false
  for (const el of elementsOf(node)) {
    const ev = classEvidence(el, sf)
    for (const c of ev.base) classes.add(c)
    for (const c of ev.variant) classes.add(c)
    const tag = tagText(el)
    // a host tag; a nested library component's own answer; or a classed tag that is not a library
    // component (a polymorphic `<Comp className=…>`, which renders the element it is given)
    const known = hostOf ? hostOf(tag) : null
    if (!host) host = isHostTag(tag) || known === true || (known === null && (ev.base.size + ev.variant.size) > 0)
  }
  return { classes, host }
}

/** Gate 3 (module comment): `null` when `a` and `b` share visual evidence, else why not, in words. */
export function visualGate(a, b) {
  if (!a.host || !b.host) return 'not DOM: a tree of components with no host element'
  let shared = 0, visual = 0
  for (const c of a.classes) if (b.classes.has(c)) { shared++; if (!isLayoutClass(c)) visual++ }
  if (shared < MIN_SHARED_CLASSES) return `${shared} class(es) in common (${MIN_SHARED_CLASSES} needed)`
  return visual >= MIN_SHARED_VISUAL ? null : `${visual} visual class(es) in common, the rest layout (${MIN_SHARED_VISUAL} visual needed)`
}

/** Whether a library component renders ONE element: no JSX element children, at its root. */
export function isOneElement(jsx) {
  const { ts } = activeTypescript()
  if (!ts.isJsxElement(jsx) && !ts.isJsxSelfClosingElement(jsx)) return false
  return !elementsOf(jsx).some((el) => el !== jsx)
}

const SEMANTIC_ROOTS = new Set(['button', 'input', 'select', 'textarea', 'img', 'svg', 'a', 'table', 'tr', 'td', 'th', 'label'])
/**
 * Rule 2 (module comment): the score (the share of the candidate's base classes the component's
 * base explains) when `cand` (`{ tag, base }`, a host element) has the look of the one-element
 * component `comp` (`{ tag, base }`), else 0. A component whose root is a semantic element
 * (`<button>`, `<a>`) is matched only by the same element; one whose root is a capitalised tag
 * (a polymorphic `Comp`/`Slot`) by any host element.
 */
export function sameLook(cand, comp) {
  if (!isHostTag(cand.tag) || comp.base.size < LOOK_MIN_SHARED || !cand.base.size) return 0
  const ct = String(cand.tag).toLowerCase(), kt = String(comp.tag)
  if (isHostTag(kt) && (SEMANTIC_ROOTS.has(ct) || SEMANTIC_ROOTS.has(kt)) && ct !== kt) return 0
  let shared = 0, visual = 0
  for (const c of cand.base) if (comp.base.has(c)) { shared++; if (!isLayoutClass(c)) visual++ }
  if (shared < LOOK_MIN_SHARED || visual < LOOK_MIN_VISUAL || shared < LOOK_MIN_COVER * comp.base.size) return 0
  return shared / cand.base.size
}

/**
 * A wrapper (module comment): when `jsx` — a component's rendered root — is ONE element whose tag is
 * in `names` (the library's components, `self` excepted) and which renders no JSX of its own
 * (children are text or expressions with no JSX), `{ name, props }`: the wrapped component and the
 * props the wrapper sets on it (`{...spread}` left out). Else null.
 */
export function wrapperOf(jsx, names, self) {
  const { ts } = activeTypescript()
  if (!ts.isJsxElement(jsx) && !ts.isJsxSelfClosingElement(jsx)) return null
  const tag = tagText(jsx)
  if (tag === self || !names.has(tag)) return null
  if (elementsOf(jsx).some((el) => el !== jsx)) return null
  let fragmentKid = false
  if (ts.isJsxElement(jsx)) jsx.children.forEach((c) => { if (ts.isJsxFragment(c)) fragmentKid = true })
  if (fragmentKid) return null
  const opening = ts.isJsxElement(jsx) ? jsx.openingElement : jsx
  const props = []
  for (const a of opening.attributes?.properties ?? []) {
    if (!ts.isJsxAttribute(a)) continue
    const n = a.name.getText()
    const v = a.initializer
    const fixed = v && (ts.isStringLiteral(v) || (ts.isJsxExpression(v) && v.expression && (ts.isStringLiteralLike(v.expression) || ts.isNumericLiteral(v.expression))))
    props.push(fixed ? `${n}=${ts.isStringLiteral(v) ? JSON.stringify(v.text) : v.expression.getText()}` : `${n}={…}`)
  }
  return { name: tag, props }
}
