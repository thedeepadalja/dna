/**
 * Issue #3: the px of a constant `calc()`, or of a `var()`, a custom property of the token sources declares
 * (`--radius-sm: calc(var(--radius) - 4px)` with `--radius: 0.625rem` is 6px). It reads a VALUE the
 * stylesheet parser has already pulled out, with a small tokenizer and a recursive descent; nothing
 * is evaluated as code.
 *
 * Read: `+`, `-`, `*`, `/`, parentheses and nested `calc()` over numbers, `px`, `rem`, `pt`, and
 * `var(--x)` when the token sources declare `--x` with such a value (its fallback is not used).
 * The types are CSS's: a length is added to a length, multiplied or divided by a number, and the
 * result is a length. Everything else has no px and is null: `%`, `em`, viewport units, `min()`,
 * `clamp()`, a number added to a length, a division by zero, a reference to nothing or to itself,
 * an expression longer or deeper than the limits below.
 */
import { STRICT_VAR_REF_SRC, varRefNames } from './custom-props.mjs'
import { isGlobalDefinition } from './fix-scope.mjs'
import { isThemeBlock } from './source-tailwind-theme.mjs'
import { roundPx, toPx } from './style-syntax.mjs'
import { routeLengthByName } from './token-axes.mjs'
import { chooseDefinition, CONTEXT_SEP } from './token-scopes.mjs'

const MAX_TEXT = 1000 // characters of one value
const MAX_DEPTH = 24 // nested parentheses in one value
const MAX_HOPS = 64 // properties one value is read through
const MAX_CONTEXTS = 64 // contexts one value is read in
const UNITS = { px: 1, rem: 16, pt: 96 / 72 }

const clean = (value) => String(value ?? '').trim()
const CALC_RE = /^calc\(/i
/** Whether a value is written as a `calc()`. */
export const isCalc = (value) => CALC_RE.test(clean(value))

/** `text` as `{ n, length }` (px when `length`), or null. `refer(name)` gives the same for a property. */
function evaluate(text, refer) {
  if (text.length > MAX_TEXT) return null
  let i = 0
  // past white space and comments; whether there was white space, which a comment is not
  const space = () => {
    for (let any = false; ;) {
      if (i < text.length && /\s/.test(text[i])) { any = true; i++; continue }
      const end = text.startsWith('/*', i) ? text.indexOf('*/', i + 2) : -1
      if (end < 0) return any
      i = end + 2
    }
  }
  const number = /[+-]?(?:\d+(?:\.\d+)?|\.\d+)([a-z%]*)/iy
  const reference = new RegExp(STRICT_VAR_REF_SRC, 'y')
  const operand = (depth) => {
    if (depth > MAX_DEPTH) return null
    space()
    const call = /^calc\(/i.exec(text.slice(i, i + 5))
    if (call || text[i] === '(') {
      i += call ? 5 : 1
      const v = sum(depth + 1)
      space()
      return v && text[i++] === ')' ? v : null
    }
    reference.lastIndex = i
    const ref = reference.exec(text)
    if (ref) {
      i = reference.lastIndex
      for (let open = 1; open; i++) { // past the fallback, which is not read
        if (i >= text.length) return null
        if (text[i] === '(') open++
        else if (text[i] === ')') open--
      }
      return refer(ref[1])
    }
    number.lastIndex = i
    const m = number.exec(text)
    if (!m) return null
    const unit = m[1].toLowerCase()
    if (unit && !Object.hasOwn(UNITS, unit)) return null
    i = number.lastIndex
    return { n: parseFloat(m[0]) * (unit ? UNITS[unit] : 1), length: unit !== '' }
  }
  const product = (depth) => {
    let a = operand(depth)
    while (a) {
      const from = i
      space()
      const op = text[i]
      if (op !== '*' && op !== '/') { i = from; return a }
      i++
      const b = operand(depth)
      if (!b) return null
      if (op === '*' ? a.length && b.length : b.length || b.n === 0) return null
      a = { n: op === '*' ? a.n * b.n : a.n / b.n, length: a.length || b.length }
    }
    return null
  }
  function sum(depth) {
    let a = product(depth)
    while (a) {
      const from = i
      const before = space()
      const op = text[i]
      if (op !== '+' && op !== '-') { i = from; return a }
      i++
      if (!before || !space()) return null // CSS needs the space on both sides
      const b = product(depth)
      if (!b || a.length !== b.length) return null
      a = { n: op === '+' ? a.n + b.n : a.n - b.n, length: a.length }
    }
    return null
  }
  const v = operand(0)
  space()
  return v && i === text.length && Number.isFinite(v.n) ? v : null
}

/**
 * The px reader of the token sources' custom properties: `(name, value) → px | null`, `value` a value
 * the property `name` is given. A plain length is `toPx`'s; a constant `calc()`, or a `var()` that leads
 * to a length, is evaluated, each `var()` through the one definition dna reads (`chooseDefinition`). A
 * radius or a type size below 0 is none. `definitions`: name → its definitions
 * (core/source-css-props.mjs `definitionsByName`).
 *
 * `.elsewhere(name, value)` → the other px such a value has where a property it refers to is given
 * another value (`.compact { --radius: 4px }`, a media block, the dark theme): each context that sets
 * one is read as the cascade does, its own definition and the base one of every other property.
 */
export function declaredLengthReader(definitions, prefer = [], dark = null) {
  const read = readerBy(definitions, (defs) => chooseDefinition(defs, prefer, dark).def)
  const byContext = new Map() // property name → its definitions by context, the last of each
  const definitionsIn = (name) => {
    let m = byContext.get(name)
    if (!m) { m = new Map(); for (const d of definitions?.get(name) ?? []) m.set(contextOf(d), d); byContext.set(name, m) }
    return m
  }
  const inContext = new Map() // context → its reader
  const pxIn = (context) => {
    let r = inContext.get(context)
    if (!r) inContext.set(context, (r = readerBy(definitions, (defs, name) => definitionsIn(name).get(context) ?? baseDefinition(defs) ?? chooseDefinition(defs, prefer, dark).def)))
    return r
  }
  // the properties a property's definitions refer to, and the contexts that set one of several values
  const about = new Map()
  const aboutOf = (name) => {
    let r = about.get(name)
    if (r) return r
    r = { refs: new Set(), contexts: [] }
    for (const d of definitions?.get(name) ?? []) for (const ref of r.refs.size < MAX_HOPS && !d.interpolated ? refsIn(d.value) : []) r.refs.add(ref)
    const at = definitionsIn(name)
    if (at.size > 1) for (const c of at.keys()) { if (r.contexts.length >= MAX_CONTEXTS) break; r.contexts.push(c) }
    about.set(name, r)
    return r
  }
  const reader = (name, value) => read(name, value)
  reader.elsewhere = (name, value) => {
    if (!isComputed(value) || toPx(value) != null) return []
    const contexts = new Set(), seen = new Set(refsIn(value))
    for (const ref of seen) { // a set takes what is added while it is walked
      if (ref === name) continue
      const { refs, contexts: cs } = aboutOf(ref)
      for (const c of cs) if (contexts.size < MAX_CONTEXTS) contexts.add(c)
      for (const r of refs) if (seen.size < MAX_HOPS) seen.add(r)
    }
    const own = read(name, value)
    return [...new Set([...contexts].map((c) => pxIn(c)(name, value)))].filter((px) => px != null && px !== own)
  }
  return reader
}

const refsIn = (value) => { const v = clean(value); return v.length > MAX_TEXT ? [] : varRefNames(v) }
const contextOf = (d) => (d.segments ?? []).join(CONTEXT_SEP)
/** The definition a page has outside every other context: a plain `:root` before `@theme`. */
const baseDefinition = (defs) => { const base = defs.filter(isGlobalDefinition); return base.findLast((d) => !isThemeBlock(d.segments)) ?? base.at(-1) }
const isComputed = (value) => isCalc(value) || /^var\(/i.test(clean(value))

function readerBy(definitions, pick) {
  const known = new Map() // property name → { n, length } | null
  let start = null // the property asked about: a reference back to it has no value
  let hops = 0, cut = false // `cut`: this null is this question's only (the limit, or `start`), so it is not kept
  const refer = (name) => {
    if (name === start) { cut = true; return null }
    if (known.has(name)) return known.get(name)
    const defs = definitions?.get(name)
    if (!defs?.length) return null
    if (hops >= MAX_HOPS) { cut = true; return null }
    const def = pick(defs, name)
    if (def.interpolated) return null
    known.set(name, null) // a property defined by itself
    hops++
    const v = evaluate(clean(def.value), refer)
    hops--
    if (v || !cut) known.set(name, v)
    else known.delete(name)
    return v
  }
  return (name, value) => {
    const plain = toPx(value)
    if (plain != null || !isComputed(value)) return plain
    start = name
    cut = false
    const v = evaluate(clean(value), refer)
    const px = v?.length ? roundPx(v.n) : null
    return px != null && px < 0 && (name.startsWith('text-') || ['type', 'radius'].includes(routeLengthByName(name))) ? null : px
  }
}
