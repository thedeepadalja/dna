/**
 * Issue #519 (M2-2, ADR-0006 §1/§3) — bind: each fact a reader read, attached to its entry in the
 * system, or to none. The bound fact is what core/judge.mjs hands the rules.
 *
 *   facts (core/dialects.mjs) ──► bind(facts, system) ──► judge (core/judge.mjs) ──► findings
 *
 * `system` is the token model (core/model.mjs `buildModel`); bind reads it and never changes it.
 * What a fact is bound to today:
 *   - a class whose meaning only the system can give carries `asks` (core/fact.mjs `DETAIL`), and
 *     is asked in the old `classifyClass`'s order: a type token the `text-*` class names, then
 *     what the class says without the system, then a built-in `text-*` size, then a colour the
 *     system names (a Tailwind 4 theme colour by its stem, else a colour token). The bound fact
 *     names the entry (`token`, `isToken`); a class the system gives no meaning (`text-center`
 *     with no token named `center`) is bound to nothing and judged by no rule;
 *   - every other fact (a literal colour or length, a `var()` reference, a font stack) is the
 *     reader's item as it is.
 * Issue #536 (M3) — and every bound fact carries, under `BOUND` (core/fact.mjs), a `Bound`: the
 * reader's variants, and the literal and ref lookups the rules used to make themselves (which
 * palette value a colour literal is and which entries hold it, which steps hold a length,
 * whether the token a reference names is a primitive, a font stack's primary family read through
 * the system's font properties). The rules read those; they still read
 * `raw` and `origin` where they print them. A lookup asks the system only when a rule reads it,
 * so the system is asked exactly what it was asked before, in the same cases.
 * Bound facts are byte for byte the items the old resolvers returned, in the same order (`BOUND`
 * is a Symbol: never logged or serialised).
 *
 * It imports no reader, no rule and no model: the system is a parameter, and the lookups are
 * core/token-lookup.mjs's (test/bind-judge.test.mjs).
 */
import { DETAIL, THEME_STEM, BOUND, FACT } from './fact.mjs'
import { paletteValueOf, colourHolders, tokenHolders } from './token-lookup.mjs'
import { primaryFamily, fontKey } from './fonts.mjs'

/** Issue #536 — what a bound item's value is in the system (`BOUND`, core/fact.mjs). Each lookup
 *  is asked when it is read, so a rule that never reads it never asks the system (and a system
 *  without the map a lookup reads fails in the rule that reads it, as it did there). */
export class Bound {
  #item
  #system
  #name
  /** #537 — `name`: the name the fact gives its value, which a system may declare (null: none);
   *  `definition`: the fact is a variable's definition, not a usage (false: a usage). */
  constructor(item, system, variants, name = null, definition = false) { this.#item = item; this.#system = system; this.variants = variants; this.#name = name; this.definition = definition }
  /** #537 — the name, for a copy bound in another system (`bindItem`) */
  get name() { return this.#name }
  /** #537 — what the system declares under the fact's name on its axis (`{ px?, source, file? }`:
   *  `source` says where it is declared), or null: the system declares no such value by name, or
   *  reads none (`declaredValues` is the learned engine's, core/model.mjs) */
  get declared() { return this.#name != null ? this.#system.declaredValues?.get(this.#item.kind)?.get(this.#name) ?? null : null }
  /** Whether this is `item`'s binding in `system` (a spread copy, or another system, is not). */
  isFor(item, system) { return this.#item === item && this.#system === system }
  /** the token a reference (or a token colour) names is a primitive of a tiered palette */
  get primitive() { const s = this.#system; return !!(s.primitives?.size && s.primitives.has(this.#item.token)) }
  /** #540 — the semantic token that resolves to the value of the token a reference names (prefer-
   *  semantic's suggestion), by `colorKey` as the map is keyed (#316); or undefined */
  get semanticSuggestion() { const s = this.#system, k = s.paletteResolvesKey?.get(this.#item.token); return k ? s.semanticByValue?.get(k) : undefined }
  /** a spacing literal's step (its magnitude) is held by the declared, adopted or observed scale */
  get spacingHeld() { const s = this.#system, m = Math.abs(this.#item.px); return !!(s.spacingScale?.has(m) || s.declaredScale?.has(m) || s.spacingObserved?.has(m)) }
  get spacingNames() { return tokenHolders(this.#system, 'spacing', Math.abs(this.#item.px)) }
  /** a font size is a step of the type scale */
  get typeScaleHas() { return !!this.#system.fontPx?.has(this.#item.px) }
  /** … or of the type scale or the observed sizes */
  get typeHeld() { const s = this.#system, px = this.#item.px; return !!(s.fontPx?.has(px) || s.fontSizeObserved?.has(px)) }
  get typeNames() { return tokenHolders(this.#system, 'type', this.#item.px) }
  /** a radius is an idiom (`999px`, `50%`), by its canonical label */
  get radiusIdiom() { const it = this.#item; const label = it.px != null ? `${it.px}px` : it.radiusPct != null ? `${it.radiusPct}%` : null; return label != null && this.#system.radiusIdioms.has(label) }
  get radiusScaleHas() { return !!this.#system.radiusScale?.has(this.#item.px) }
  get radiusNames() { return tokenHolders(this.#system, 'radius', this.#item.px) }
  /** the palette value a colour literal is, or null */
  get paletteValue() { return paletteValueOf(this.#system, this.#item.hex) }
  /** every palette token holding it, in `dna resolve`'s order */
  get paletteHolders() { return colourHolders(this.#system, this.#item.hex).map((h) => h.token) }
  /** the first palette name recorded for it */
  get paletteName() { return this.#system.paletteNameByValue?.get(this.paletteValue) }
  /** the colour arguments of a colour call that are not palette values either, as written */
  get offPaletteArgs() { return (this.#item.args || []).filter((a) => paletteValueOf(this.#system, a.hex) == null).map((a) => a.text) }
  /** a font usage's primary family (`{ family, via? }`, core/fonts.mjs), a `var()` in the stack
   *  read through the system's font properties; or null */
  get primaryFamily() { const it = this.#item; return it.family != null ? { family: it.family } : primaryFamily(it.stack, this.#system.fontProps) }
  /** that family is one of the system's font families */
  get familyDeclared() { return this.#system.fontFamilies.has(fontKey(this.primaryFamily.family)) }
}

/** `item` with its binding in `system` attached (the reader's own item: a fresh read per call). */
function attach(item, system, variants, name = null, definition = false) {
  item[BOUND] = new Bound(item, system, variants, name, definition)
  return item
}

/** Issue #536 — a copy of `item` bound in `system`: for an item that was never bound (a library
 *  caller's own, a stylesheet declaration read without binding), a spread copy of a bound one, or
 *  one bound in another system. `variants` defaults to the ones it was bound with (null: unknown). */
export function bindItem(item, system, variants = item?.[BOUND]?.variants ?? null) {
  const out = Object.create(Object.getPrototypeOf(item), Object.getOwnPropertyDescriptors(item))
  const was = item?.[BOUND]
  out[BOUND] = new Bound(out, system, variants, was?.name ?? null, was?.definition ?? false)
  return out
}

/** `item` if it is bound in `system`, else `bindItem(item, system)`: what judge hands the rules. */
export function boundIn(item, system) {
  const b = item?.[BOUND]
  return b instanceof Bound && b.isFor(item, system) ? item : bindItem(item, system)
}

/** One fact → its bound fact, or null (a class the system gives no meaning). */
export function bindFact(fact, system) {
  const { item, asks, name = null, definition = false } = fact[DETAIL]
  const variants = fact.variants ?? ''
  // #663 — a stock colour family's class (`text-white`, `bg-gray-700`) whose name the project's own
  // Tailwind theme declares (a Tailwind 3 `theme.colors` key, a Tailwind 4 `@theme` `--color-*`) is
  // that theme colour, as Tailwind builds it — not the stock family the reader reads by its name
  const themed = item?.kind === 'color' && item.family && name != null ? themeColourOf(system, name) : null
  if (!asks) return attach(themed ? themed(item) : item, system, variants, name, definition)
  // the order of the old `classifyClass`: a type token named by a `text-*` class first, then what
  // the class says without the system, then a built-in `text-*` size, then a colour the system names
  const mk = (o, n = null) => attach({ ...asks.ctx, raw: asks.raw, isToken: false, isLiteral: false, ...o }, system, variants, n)
  if (asks.text != null && system.fontTokens.has(asks.text)) return mk({ kind: 'fontSize', px: system.fontTokens.get(asks.text), token: asks.text, isToken: true })
  if (item) return attach(themed ? themed(item) : item, system, variants, name, definition)
  // #537 — a size the system declares by the class's name (the learned engine's model: a
  // framework default, or the project's own), before the reader's built-in size: the value is
  // the declared one, and no rule judges a declared size as bypassing the scale
  const declaredSize = asks.text != null ? system.declaredValues?.get('fontSize')?.get(asks.text) : undefined
  // Review of #537 — a declared size that IS the reader's built-in one (a framework default the
  // project keeps) stays marked built-in, so `dna start` tallies it as before and never records it
  // as a project-observed step; the rules read `declared` and do not judge it
  if (declaredSize?.px != null && !system.colorTokens.has(asks.text)) return mk({ kind: 'fontSize', px: declaredSize.px, ...(declaredSize.px === asks.builtinPx ? { isBuiltin: true, builtinName: asks.text } : {}) }, asks.text)
  if (asks.builtinPx != null && !system.colorTokens.has(asks.text)) return mk({ kind: 'fontSize', px: asks.builtinPx, isBuiltin: true, builtinName: asks.text })
  if (asks.colour != null) {
    const v = asks.colour
    const themed = asks.keyword ? null : system.themeColorByStem?.get(v)
    if (themed) return mk({ kind: 'color', token: themed, isToken: true, [THEME_STEM]: v })
    if (system.colorTokens.has(v)) return mk({ kind: 'color', token: v, isToken: true })
  }
  return null
}

/** #663 — the theme colour a family class's name `v` is (`gray-700`, `white`), as a maker of its
 *  bound item from the reader's family item, or null: the system declares no theme colour by it.
 *  A Tailwind 4 `@theme` colour by its stem first (as a colour class is read below), then a
 *  Tailwind 3 config's own colour name. The reader's other fields (where, which prefix) are kept. */
function themeColourOf(system, v) {
  const token = system.themeColorByStem?.get(v)
  const stem = token != null
  if (!stem && !system.themeConfigColorNames?.has(v)) return null
  return (item) => {
    const out = { ...item, isLiteral: false, token: stem ? token : v, isToken: true, ...(stem ? { [THEME_STEM]: v } : {}) }
    delete out.family
    return out
  }
}

/** Facts → their bound facts, in order; a fact bound to nothing is left out. */
export function bind(facts, system) {
  const out = []
  for (const f of facts) {
    const b = bindFact(f, system)
    if (!b) continue
    // #554 — the fact it was bound from, for the count of its key (core/count-rose.mjs)
    Object.defineProperty(b, FACT, { value: f, configurable: true })
    out.push(b)
  }
  return out
}

/** A reader's whole result → its bound facts, with the reader's side channels on the array as
 *  they were (`classStrings`, `cssClasses`, `unreadClassExpressions`, #587 `unread`; a lazy one stays lazy): what
 *  the registry's `resolve(file, src, model)` returns (core/resolvers.mjs). */
export function bindRead(result, system) {
  const out = bind(result.facts, system)
  for (const k of ['classStrings', 'cssClasses', 'unreadClassExpressions', 'unread']) {
    const d = Object.getOwnPropertyDescriptor(result, k)
    if (d) Object.defineProperty(out, k, { ...d, enumerable: false })
  }
  return out
}
