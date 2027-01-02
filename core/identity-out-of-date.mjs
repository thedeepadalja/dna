/**
 * Issue #664 — the identity is OUT OF DATE: a value it recorded from a declaration (a CSS custom
 * property, a DTCG token, the Tailwind theme) is declared with another value now. A rebrand or a
 * token edit changes the sources; `.dna/identity.yaml` changes only on `dna start --force`. Until
 * then the old value is still the token and the new one is not, and the only notice was the
 * commit-count staleness line (core/lint.mjs `identityStaleness`): a "findings may be stale"
 * paragraph printed after any commit to checked source, naming no value — agents saw it and went on
 * (team-scenario baseline b1, ORB-103).
 *
 * This compares, by name, every identity entry `dna start --force` re-derives from source
 * (`from: code`, or no `from`) with what the code declares for that name NOW (the working tree,
 * as every system source reads it), read the way `dna start` reads it:
 *   - palette: a CSS custom property (the definition `chooseDefinition` picks: `tokenScopes.prefer`,
 *     then the last one outside the dark-mode variant; its `var()` chain followed), else a DTCG
 *     colour token, else a Tailwind theme colour (#663: `theme.colors`, by its key);
 *   - type: a theme `fontSize` key, a DTCG type token, or a custom property routed to the type scale;
 *   - radius: a DTCG radius token, else a Tailwind theme radius (#663: `theme.borderRadius`, or a
 *     Tailwind 4 `@theme --radius-<key>`), else a custom property routed to the radius scale.
 * The comparisons are pinned.mjs's (`pinnedComparison`, `pinnedColorSame`, `pinnedStepSame`), so an
 * entry `dna start` just wrote is never called changed. A name the code no longer declares, an
 * observed entry (declared nowhere) and an entry with another `from` (kept by `--force`; #362's
 * `pinnedValues` names those) are not compared. A declaration holding a preprocessor interpolation
 * cannot be compared and is counted (`notCompared`), never read as "unchanged".
 *
 * ADDED (#664 review): a name the code declares that the identity does not record on that axis
 * (any `from`), which `dna start --force` would add as a `from: code` entry: a CSS custom property
 * whose chosen definition ends in a colour literal (its `var()` chain followed; not a Tailwind 4
 * `@theme` length), a DTCG colour or radius token, a Tailwind theme colour or radius. An identity
 * written before the declarations (team-scenario b1: recorded by an older dna, the rebrand's
 * tokens never in it) is out of date by exactly these. Lengths of custom properties routed to a
 * scale by name are not counted as added (a leftover: `dna start` names them its own way).
 *
 * Read only: it reads the model already built and the identity already parsed, and writes nothing.
 * `dna check` never refreshes the identity: the one line says which command does.
 */
import { chooseDefinition, readTokenScopes } from './token-scopes.mjs'
import { escapeInvisible } from './identity.mjs'
import { isColorForm, isRelativeColorSyntax } from './color-forms.mjs'
import { pinnedComparison, pinnedColorSame, pinnedStepSame, terminalOf, declaredTypeStep } from './pinned.mjs'
import { themeDeclaredTokens, NOT_RECORDED } from './theme-tokens.mjs'
import { routeLengthByName } from './token-axes.mjs'
import { toPx, entryPx } from './model.mjs'
import { colorKey } from './token-lookup.mjs'
import { factAxisKey, showAt } from './declared-in-change.mjs'
import { SHOWN_VALUE } from './rules.mjs'
import { shownName } from './moved-in.mjs'

/** The refresh, as every report says it. */
export const REFRESH = 'run `dna start --force` to refresh, read the "would make legal" list it prints, then commit .dna/identity.yaml'
const SHOWN = 3
const VALUE_CAP = 40

const isCode = (e) => e != null && (e.from == null || e.from === 'code')
const entryOf = (e) => (typeof e === 'string' || typeof e === 'number' ? { value: e } : e)

/**
 * → `{ changed: [{ rule, axis, name, recorded, declared, file, line?, key?, path? }], added: [{ rule,
 * axis, name, declared, file, line?, key?, path? }], notCompared }`, each by rule. `recorded` /
 * `declared` are display strings (a length as `<n>px`).
 */
export function identityOutOfDate(cfg, model) {
  const id = cfg?.identity
  const out = { changed: [], added: [], notCompared: 0, compared: 0, themeRefsUndeclared: [] }
  if (!id || !model) return out
  const prefer = readTokenScopes(cfg).prefer
  const dark = model.darkVariant ?? null
  const definitions = model.propDefinitions ?? new Map()
  const theme = themeDeclaredTokens(model)
  const themeColour = new Map(theme.palette.map((t) => [t.name, t]))
  const themeRadius = new Map(theme.radius.map((t) => [t.name, t]))
  const push = (rule, axis, name, recorded, declared, where) => out.changed.push({ rule, axis, name, recorded, declared, ...where })
  const px = (n) => `${n}px`

  for (const [name, raw] of Object.entries(id.palette ?? {})) {
    const e = entryOf(raw)
    if (!isCode(e) || e.value == null) continue
    const rule = `palette.${name}`
    if (definitions.has(name)) {
      const c = pinnedComparison(e, definitions.get(name), { definitions, prefer, dark })
      if (!c.compared) { out.notCompared++; continue }
      out.compared++
      if (c.same) continue
      const end = terminalOf(c.def, definitions, prefer, dark)
      push(rule, 'palette', name, String(e.value), String(end ?? c.def.value), { file: c.def.file, line: c.def.line })
      continue
    }
    const dtcg = model.dtcgTokens?.get(name)
    if (dtcg?.axis === 'palette') {
      out.compared++
      if (!pinnedColorSame(e, dtcg.resolves)) push(rule, 'palette', name, String(e.value), String(dtcg.resolves), { file: dtcg.file, path: dtcg.path })
      continue
    }
    const t = themeColour.get(name)
    if (t) out.compared++
    if (t && !pinnedColorSame(e, t.value)) push(rule, 'palette', name, String(e.value), String(t.value), { file: t.file, key: t.key })
  }

  for (const [name, raw] of Object.entries(id.typeEntries ?? {})) {
    const e = entryOf(raw)
    if (!isCode(e)) continue
    const step = declaredTypeStep(name, model, prefer, dark)
    if (step) out.compared++
    if (step && !pinnedStepSame(e, step.px)) {
      const s = step.source
      push(`scales.type.${name}`, 'type', name, px(entryPx(e.value)), px(step.px), s.kind === 'css' ? { file: s.file, line: s.line } : s.kind === 'dtcg' ? { file: s.file, path: s.path } : { file: s.file, key: s.key })
    }
  }

  for (const [name, raw] of Object.entries(id.radiusEntries ?? {})) {
    const e = entryOf(raw)
    if (!isCode(e)) continue
    const rule = `scales.radius.${name}`
    const dtcg = model.dtcgTokens?.get(name)
    const t = themeRadius.get(name)
    if (dtcg?.axis === 'radius') {
      out.compared++
      if (!pinnedStepSame(e, dtcg.px)) push(rule, 'radius', name, px(entryPx(e.value)), px(dtcg.px), { file: dtcg.file, path: dtcg.path })
    } else if (t) {
      out.compared++
      if (!pinnedStepSame(e, t.px)) push(rule, 'radius', name, px(entryPx(e.value)), px(t.px), { file: t.file, key: t.key })
    } else if (definitions.has(name) && routeLengthByName(name) === 'radius') {
      const { def } = chooseDefinition(definitions.get(name), prefer, dark)
      if (def.interpolated) { out.notCompared++; continue }
      const end = terminalOf(def, definitions, prefer, dark)
      const n = end == null ? null : model.declaredLength ? model.declaredLength(name, end) : toPx(end)
      if (n != null) out.compared++
      if (n != null && !pinnedStepSame(e, n)) push(rule, 'radius', name, px(entryPx(e.value)), px(n), { file: def.file, line: def.line })
    }
  }
  // ADDED: what `dna start --force` would add as a `from: code` entry
  const has = (block, name) => Object.hasOwn(block ?? {}, name)
  const add = (axis, name, declared, where) => out.added.push({ rule: `${axis === 'palette' ? 'palette' : 'scales.radius'}.${name}`, axis, name, declared, ...where })
  const paletteNamed = new Set()
  for (const [name, defs] of definitions) {
    if (has(id.palette, name) || model.theme4Lengths?.has(name)) continue
    const { def } = chooseDefinition(defs, prefer, dark)
    if (def.interpolated) continue
    const end = terminalOf(def, definitions, prefer, dark)
    if (end == null || isRelativeColorSyntax(String(end)) || !isColorForm(String(end))) continue
    paletteNamed.add(name)
    add('palette', name, String(end), { file: def.file, line: def.line })
  }
  for (const [name, t] of model.dtcgTokens ?? []) {
    if (t.axis === 'palette' && !definitions.has(name) && !has(id.palette, name) && t.resolves != null) { paletteNamed.add(name); add('palette', name, String(t.resolves), { file: t.file, path: t.path }) }
    if (t.axis === 'radius' && !has(id.radiusEntries, name) && typeof t.px === 'number') add('radius', name, px(t.px), { file: t.file, path: t.path })
  }
  for (const [name, t] of themeColour) if (!definitions.has(name) && !paletteNamed.has(name) && !has(id.palette, name)) add('palette', name, String(t.value), { file: t.file, key: t.key })
  for (const [name, t] of themeRadius) if (!(model.dtcgTokens?.get(name)?.axis === 'radius') && !has(id.radiusEntries, name)) add('radius', name, px(t.px), { file: t.file, key: t.key })
  // #674 — a theme `var()` naming a property no token source declares is compared with nothing
  out.themeRefsUndeclared = theme.notRecorded.filter((t) => t.reason === NOT_RECORDED.varUndeclared).map(({ axis, name, key, file, props }) => ({ axis, name, key, file, props }))
  const byRule = (a, b) => (a.rule < b.rule ? -1 : a.rule > b.rule ? 1 : 0)
  out.changed.sort(byRule)
  out.added.sort(byRule)
  return out
}

/**
 * The old engine's hold (the #618 rule, for the default engine): its palette and scales are the
 * identity's, so while the identity is out of date the code's NEW value of a changed entry is "not
 * in the system" there — a rebrand would block itself. A finding of the rule that says so
 * (`color-family-allowlist` for a colour literal, `arbitrary-values` for a radius or a font size)
 * on exactly that value is held at warn and names the declaration and the refresh. Only those
 * rules and only those values: everything else keeps its severity, and the old value the identity
 * still records stays as legal as it was (`dna start --force` removes it).
 * → `(d, v) => null | { rule, declared, at }`.
 */
const HOLD_RULES = { color: 'color-family-allowlist', radius: 'arbitrary-values', fontSize: 'arbitrary-values' }
const AXIS_OF = { palette: 'color', radius: 'radius', type: 'fontSize' }
export function outOfDateHold(outcome, allow = () => true) {
  const keys = new Map()
  for (const c of [...(outcome?.changed ?? []), ...(outcome?.added ?? [])]) {
    // (a staged run: only a declaration whose file the index holds as the working tree does)
    if (!allow(c.file)) continue
    const axis = AXIS_OF[c.axis]
    const key = axis === 'color' ? colorKey(c.declared) : parseFloat(c.declared)
    if (key == null || (axis !== 'color' && !Number.isFinite(key))) continue
    const k = `${axis}\0${key}`
    if (!keys.has(k)) keys.set(k, c)
  }
  if (!keys.size) return () => null
  return (d, v) => {
    const k = factAxisKey(d)
    if (!k || HOLD_RULES[k[0]] !== v.rule) return null
    const c = keys.get(`${k[0]}\0${k[1]}`)
    return c ? { rule: c.rule, declared: c.declared, at: { file: c.file, ...(Number.isInteger(c.line) ? { line: c.line } : {}) } } : null
  }
}
/** The note a held finding's printed value carries. */
export const heldNote = (h) => `${shown(h.rule)} is ${shown(h.declared)} in ${showAt(h.at)}, but the identity is out of date — a warning, not an error, until \`dna start --force\` records it`
export const withHeldNote = (v, ev, h) => { ev[SHOWN_VALUE] = `${v[SHOWN_VALUE] ?? v.value} (${heldNote(h)})` }

/** A value for the one line: escaped (control and format characters by code point), at most 40 characters. */
const shown = (v) => { const s = escapeInvisible(v); return s.length > VALUE_CAP ? `${s.slice(0, VALUE_CAP - 1)}…` : s }

/** `dna check`'s ONE line (no ⚠ prefix), or null: nothing changed or added. */
export function identityOutOfDateLine(outcome) {
  if (outcome?.error) return `the identity was not compared with the declared values: ${outcome.error}`
  const changed = outcome?.changed ?? [], added = outcome?.added ?? []
  const n = changed.length + added.length
  if (!n) return null
  const list = [...changed.map((c) => `${shown(c.rule)} ${shown(c.recorded)} → ${shown(c.declared)}`), ...added.map((c) => `${shown(c.rule)} ${shown(c.declared)}${changed.length ? ' (not recorded)' : ''}`)]
  const what = changed.length && added.length ? `changed or not recorded (${changed.length} changed, ${added.length} not recorded; ` : changed.length ? 'changed (' : 'not recorded ('
  return `identity is out of date: ${n} declared value${n === 1 ? '' : 's'} ${what}${list.slice(0, SHOWN).join(', ')}${n > SHOWN ? `, … ${n - SHOWN} more` : ''}) — ${REFRESH}`
}

/** The tail of the short ℹ staleness line when nothing is out of date: never "nothing to refresh"
 *  while a declaration could not be compared. */
export function nothingOutOfDateText(outcome) {
  const k = outcome?.notCompared ?? 0
  // #674 — never "match the code" when nothing could be compared (team-scenario b2, TL-209: an
  // observed-only palette, the colours moved into custom properties no token source declares)
  const refs = outcome?.themeRefsUndeclared ?? []
  if (refs.length) {
    const names = refs.slice(0, SHOWN).map((t) => shownName(shown(t.name))).join(', ') + (refs.length > SHOWN ? ', …' : '')
    return `${refs.length} Tailwind theme value${refs.length === 1 ? ' names a custom property' : 's name custom properties'} no token source declares (${names}), so the identity is not compared with ${refs.length === 1 ? 'it' : 'them'} — add the stylesheet that declares ${refs.length === 1 ? 'it' : 'them'} to "tokenSources", then ${REFRESH}`
  }
  if (!k && !(outcome?.compared ?? 0)) return `the identity holds no declared \`from: code\` value to compare with the code (its entries are observed in usage or recorded with another \`from\`), so a changed colour or size is not detected here — after a rebrand or a theme change, ${REFRESH}`
  return k
    ? `${k} declared value${k === 1 ? '' : 's'} not compared with it (a preprocessor interpolation) — \`dna doctor\` names pinned ones; the rest match`
    : 'its declared values match the code — nothing to refresh'
}

/** What `dna check --json` and `dna_check` carry: present only with a change (or an error). */
export function identityOutOfDateResult(outcome) {
  if (outcome?.error) return { identityOutOfDate: { count: 0, changed: [], error: outcome.error, message: identityOutOfDateLine(outcome) } }
  const n = (outcome?.changed?.length ?? 0) + (outcome?.added?.length ?? 0)
  if (!n) return {}
  return { identityOutOfDate: { count: n, changed: outcome.changed, added: outcome.added ?? [], ...(outcome.notCompared ? { notCompared: outcome.notCompared } : {}), refresh: 'dna start --force, read the "would make legal" list it prints, then commit .dna/identity.yaml', message: identityOutOfDateLine(outcome) } }
}

/**
 * Issue #723 (4) — the ONE staleness test `dna check` and `dna doctor` share, and its one message.
 * Doctor used to call the identity stale (and say "run `dna start --force`") whenever a commit had
 * touched checked source since it was extracted, while `dna check` on the same tree compared the
 * declared values and said "its declared values match the code — nothing to refresh". The test is
 * now `dna check`'s: the identity is out of date when a value it recorded from a declaration is
 * declared with another value now, or a declared one is not recorded (`identityOutOfDate`). The
 * commit count only says how much moved since; it is the test on its own only when the values could
 * not be compared (`outOfDate` an error, or not computed).
 *
 * `staleness`: `identityStaleness`'s outcome (core/lint.mjs; null, or `{ notChecked }` which the
 * callers name themselves); `outOfDate`: `identityOutOfDate`'s outcome, or null when not computed.
 * → null (nothing to say), or `{ state, line }`:
 *   - 'out-of-date'  — values changed or not recorded: `identityOutOfDateLine` (⚠; doctor `warn`);
 *   - 'stale'        — commits since, and the values were not compared: the full count message (⚠;
 *                      doctor `warn`);
 *   - 'not-compared' — commits since, and nothing the identity holds could be compared (no `from:
 *                      code` value, or theme values naming undeclared custom properties): the count
 *                      and why (ℹ; doctor `unknown` — it cannot say);
 *   - 'current'      — commits since, every compared value matches (ℹ; doctor `ok`).
 */
export function identityFreshness(staleness, outOfDate) {
  const n = (outOfDate?.changed?.length ?? 0) + (outOfDate?.added?.length ?? 0)
  if (outOfDate && !outOfDate.error && n) return { state: 'out-of-date', line: identityOutOfDateLine(outOfDate) }
  if (!staleness || staleness.notChecked) return null
  if (!outOfDate || outOfDate.error || !staleness.brief) return { state: 'stale', line: staleness.message }
  // nothing compared (whatever could not be compared) is never "current": the values were not looked at
  const undecided = (outOfDate.themeRefsUndeclared?.length ?? 0) > 0 || !(outOfDate.compared ?? 0)
  return { state: undecided ? 'not-compared' : 'current', line: `${staleness.brief}; ${nothingOutOfDateText(outOfDate)}` }
}
