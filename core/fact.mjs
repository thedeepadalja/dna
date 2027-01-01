/**
 * Issue #519 (M2-2, ADR-0006 §1) — the keys a fact carries beside its contract fields, shared by
 * the style dialects (core/dialects.mjs, which set them) and core/bind.mjs (which reads them). It imports
 * nothing, so neither side reaches the other through it.
 */

/** A fact's reading, non-enumerable (never logged or serialised): `{ item, asks }`.
 *   item  the item the reader made of the value — what the rules judge once the fact is bound —
 *         or null for a class whose meaning only the system can give (`text-sm`, `bg-brand`);
 *   asks  for a class, what core/bind.mjs asks the system about it, in the old `classifyClass`'s
 *         order: `{ ctx, raw, text?, builtinPx?, colour?, keyword? }`; else null. */
export const DETAIL = Symbol('factDetail')

/** Issue #480 — on a bound fact core/bind.mjs read as a Tailwind 4 theme colour through its class
 *  stem (`bg-brand` → `--color-brand`): the stem. A Symbol, so it is never logged or serialised.
 *  Tailwind makes such a class from the colour only when no other utility of that prefix takes
 *  the stem first (`shadow-md` is a shadow size whatever `--color-md` holds): `ghost-tokens`
 *  counts it as a use only once the project's Tailwind says its CSS reads the colour.
 *  (core/resolvers.mjs re-exports it.) */
export const THEME_STEM = Symbol('themeStem')

/** Issue #536 (M3) — on a bound fact: what core/bind.mjs resolved about its value in the system,
 *  read by the rules instead of looking the value up themselves. A `Bound` (core/bind.mjs):
 *    variants  a class's variants as written (`md:hover:`), from the reader's fact; '' when it
 *              has none, null when the item never came from a reader (a library caller's own);
 *    and the lookups, each asked of the system only when a rule reads it — which token a `var()`
 *    or token class names is a primitive (`primitive`), which palette value a colour literal is
 *    (`paletteValue`, `paletteHolders`, `paletteName`, `offPaletteArgs`), which steps hold a
 *    length (`spacingHeld`, `spacingNames`, `typeScaleHas`, `typeHeld`, `typeNames`,
 *    `radiusIdiom`, `radiusScaleHas`, `radiusNames`), a font stack's primary family
 *    (`primaryFamily`, `familyDeclared`).
 *  A Symbol, so it is never logged or serialised; enumerable, so a spread copy keeps it (judge
 *  re-binds a copy, or a fact judged against another system, keeping its variants). */
export const BOUND = Symbol('bound')

/** Issue #554 (M4, ADR-0006 §4) — on a bound fact core/bind.mjs made from a reader's fact: that
 *  fact (`{ kind, prop, value, unit }`), so a finding can be counted under the fact's key
 *  (core/count-rose.mjs). Non-enumerable, so it is never logged, serialised or spread. */
export const FACT = Symbol('fact')

/** Issue #518 — a fact for an item a style dialect made (the fact's shape: core/dialects.mjs).
 *  `value` and `unit` are read off the item unless the caller names them. #519 — the item rides
 *  along, non-enumerable under `DETAIL`, for core/bind.mjs, with `asks`: what a class whose
 *  meaning the system decides asks it. (#586: moved here from core/readers.mjs, unchanged, so
 *  every dialect, a new one included, makes its facts the one way.) */
export function factOf(item, prop, source, { value, unit, variants, asks = null, name, definition } = {}) {
  if (value === undefined) ({ value, unit } = itemValue(item))
  const at = item ?? asks.ctx
  const fact = { file: at.file, line: at.line, kind: item ? item.kind : 'ref', prop, value }
  if (unit) fact.unit = unit
  fact.source = source
  if (variants) fact.variants = variants
  // #537 — `name`: the name a class gives its value (`0.5` of `p-0.5`, `slate-500` of
  // `bg-slate-500`), which a system may declare; `definition`: the declaration defines a variable
  // (`$x:`), it is no usage. Both on DETAIL only, so the fact itself is unchanged.
  Object.defineProperty(fact, DETAIL, { value: { item: item ?? null, asks, ...(name != null ? { name } : {}), ...(definition ? { definition } : {}) } })
  return fact
}
/** The value (and unit) an item holds. */
function itemValue(it) {
  switch (it.kind) {
    case 'color': return { value: it.hex ?? it.token ?? it.family }
    case 'ref': return { value: it.token ?? it.value }
    case 'fontFamily': return { value: it.stack }
    default: return it.px != null ? { value: it.px, unit: 'px' } : { value: it.radiusPct, unit: '%' }
  }
}
