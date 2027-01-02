/**
 * Issue #539 (M3, ADR-0006 §2) — the values the system DECLARES, read off the learned model, as the
 * plain data core/learn-tiers.mjs tiers usage against; and `learnedSystem`, the two together.
 *
 * Declared (each with its origin):
 *   source    a system source: a custom property's value (a colour; a length on the axis its name
 *             routes it to, core/token-axes.mjs — a name it does not route puts it on spacing as
 *             a guess, `guessed`), a theme config's or `@theme`'s
 *             values and names, a DTCG token, a TS/JS theme object's values (#570), an SCSS or
 *             Less variable's values (#599);
 *   default   a framework default the sources declare (#537, `model.declaredValues`); a step the
 *             framework's scale only permits (#598, `model.permittedValues`) is handed on with
 *             `permitted` and declares nothing;
 *   identity  an identity entry dna recorded from the code (`from: code`) that is not an observed
 *             one — no generated part of its note (core/identity.mjs `generatedAnnotation`, the
 *             registry dna writes and reads its own notes by) is a `seen …` count, whatever a
 *             human wrote beside it;
 *   adopted   an identity entry with any other `from` (`dna allow`, a hand entry, figma), and the
 *             spacing steps adopted with `dna allow spacing` (exceptions kept off the grid:
 *             `exception`, no near-miss target and no grid step);
 *   idiom     the radius idioms (`scales.radiusIdioms`, always legal);
 *   keyword   the CSS colour keywords the model always knows (`CSS_KEYWORDS`), and the values of
 *             `white` and `black`.
 * An identity entry that only records what usage showed (`# seen N× …`) is NOT declared: under the
 * learned engine usage makes a value a convention or a suspect, never a declaration (ADR-0006 §2).
 *
 * Unguarded (it reads the model, which knows what a framework declared); what it hands on is
 * framework-free. Nothing here runs on the old engine.
 */
import { CSS_KEYWORDS, toPx } from './model.mjs'
import { isColorForm, stripCssComments } from './color-forms.mjs'
import { wholeVarRefName } from './custom-props.mjs'
import { isThemeTextSize } from './source-tailwind-theme.mjs'
import { routeLengthByName } from './token-axes.mjs'
import { fontKey, primaryFamily } from './fonts.mjs'
import { closedLevel, isFrameworkDefault, recordedGrid } from './closed-axes.mjs' // #721
import { learnedTiers, learnedLines, learnedSummary } from './learn-tiers.mjs'
import { readLearnConfig } from './learn.mjs'
import { readNearMatch } from './near-match.mjs'
import { generatedAnnotation, HUMAN_NOTE_SEP } from './identity.mjs'
import { currentEngine } from './engine.mjs'

/** The values of the colour keywords among `CSS_KEYWORDS`. */
const KEYWORD_COLOURS = [['white', '#ffffff'], ['black', '#000000']]

/** Whether the identity entry under `rule` (`palette.x`, `scales.type.x`, …) only records usage:
 *  recorded from the code, and one of the GENERATED parts of its note is a `seen …` count. A
 *  human note is kept in front of the generated one (`human · seen 3×`, core/identity.mjs
 *  `mergeAnnotation`), so the whole comment's first word says nothing. */
export function observedOnly(identity, rule) {
  const from = identity?.entriesByRule?.[rule]?.from
  const note = identity?.annotations?.[rule]
  if (!(from === 'code' || from == null) || typeof note !== 'string') return false
  return generatedAnnotation(note).split(HUMAN_NOTE_SEP).some((p) => /^seen\b/.test(p))
}
/** An identity entry's origin: `identity` (recorded from the code) or `adopted` (anything else). */
const entryOrigin = (identity, rule) => (identity?.entriesByRule?.[rule]?.from ?? 'code') === 'code' ? 'identity' : 'adopted'

/** The declared values of a learned model (core/learn-tiers.mjs's `declared`). */
export function declaredSystem(model, cfg) {
  const names = new Map()
  const colorNames = new Map()
  const colorValues = []
  const spacing = [], fontSize = [], radius = []
  const fontFamily = new Map()
  // #618 — where each declared value is written (`{ file, line? }`), for the values a change declares:
  // per axis, the value's key (core/declared-in-change.mjs `declaredKeys`) → the places, first seen first
  const fontFamilyAt = new Map()
  const name = (n, origin) => { if (typeof n === 'string' && n !== '' && !names.has(n)) names.set(n, origin) }
  const colourName = (n, origin) => { if (typeof n === 'string' && n !== '' && !colorNames.has(n)) colorNames.set(n, origin) }
  const familyAt = (k, at) => { if (at) { if (!fontFamilyAt.has(k)) fontFamilyAt.set(k, []); fontFamilyAt.get(k).push(at) } }
  const family = (stack, origin, at) => { const p = stack && primaryFamily(stack, model.fontProps); if (p?.family == null) return; const k = fontKey(p.family); if (!fontFamily.has(k)) fontFamily.set(k, origin); familyAt(k, at) }
  const length = (axis, px, origin, value, flags = {}) => {
    const list = axis === 'type' || axis === 'fontSize' ? fontSize : axis === 'radius' ? radius : spacing
    list.push(withAt({ ...(px != null ? { px } : {}), ...(value != null ? { value } : {}), origin, ...(flags.guessed ? { guessed: true } : {}), ...(flags.exception ? { exception: true } : {}), ...(flags.permitted ? { permitted: true } : {}), ...(flags.theme != null ? { theme: flags.theme } : {}) }, flags.at))
  }
  // #618 — `at` is not enumerable: the plain data (and every test and output that reads it) is as before
  function withAt(entry, at) { if (at) Object.defineProperty(entry, 'at', { value: at }); return entry }
  const atOf = (file, line) => (typeof file === 'string' && file !== '' ? { file, ...(Number.isInteger(line) ? { line } : {}) } : undefined)
  const IDENTITY_AT = { file: '.dna/identity.yaml' }

  for (const n of CSS_KEYWORDS) { name(n, 'keyword'); colourName(n, 'keyword') }
  // the keyword colours' values too: a colour is one value however it is spelled, so `#fff` is
  // as declared as `white` (and never a near miss of a declared `#f7f7f7`)
  for (const [n, v] of KEYWORD_COLOURS) if (CSS_KEYWORDS.includes(n)) colorValues.push({ value: v, origin: 'keyword' })

  // custom properties of the token sources: every definition (every mode) is declared
  const elsewhere = new Set()
  for (const [n, defs] of model.propDefinitions ?? []) {
    name(n, 'source')
    const textSize = defs.some((d) => isThemeTextSize(n, d.segments)) // #3: a type size, wherever it is set again
    for (const d of defs) {
      if (d.interpolated) continue
      const v = stripCssComments(String(d.value), { remove: true }).trim()
      if (isColorForm(v)) { colorValues.push(withAt({ value: v, origin: 'source' }, atOf(d.file, d.line))); continue }
      // a length on the axis its NAME routes it to (core/token-axes.mjs). A name the rule does not
      // route (`--space-2`, but also `--radius`, `--header-height`) is spacing only as a guess, as
      // the old engine's `declaredScale` is (#124): it declares that exact value, and is never a
      // near-miss target nor a grid step (`guessed`) — a guess may legalise a value, never accuse
      // its neighbour
      const px = toPx(v)
      if (px != null) { const axis = routeLengthByName(n); length(axis ?? 'spacing', px, 'source', undefined, { guessed: !axis, at: atOf(d.file, d.line) }); if (textSize) length('type', px, 'source', undefined, { guessed: true, at: atOf(d.file, d.line) }); continue }
      // #3: a constant `calc()`, and a `var()` that leads to a length. The size of a `@theme` `--text-<key>`
      // is a type size. What only a `var()` holds, and what a value is where a property it is computed
      // from has another one (`.compact { --radius: 4px }`), is declared too, and never what a near value "meant"
      const computed = model.declaredLength?.(n, v)
      const axis = routeLengthByName(n) ?? (textSize ? 'type' : null)
      if (computed != null) length(axis ?? 'spacing', computed, 'source', undefined, { guessed: !axis || wholeVarRefName(v) != null || (textSize && !isThemeTextSize(n, d.segments)), at: atOf(d.file, d.line) })
      for (const other of model.declaredLength?.elsewhere(n, v) ?? []) {
        const key = `${axis} ${other}`
        if (!elsewhere.has(key)) { elsewhere.add(key); length(axis ?? 'spacing', other, 'source', undefined, { guessed: true, at: atOf(d.file, d.line) }) }
      }
    }
  }
  for (const [, p] of model.fontProps ?? []) family(p.stack, 'source', atOf(p.file, p.line))
  for (const n of model.declaredColorNames ?? []) { name(n, 'source'); colourName(n, 'source') }
  for (const stem of model.themeColorByStem?.keys() ?? []) { name(stem, 'source'); colourName(stem, 'source') }

  // what the system sources declare by name (#537), the framework's defaults among them
  // #721 — on a closed axis (core/closed-axes.mjs) a framework's default declares nothing: it is not
  // legal by declaration, nor a "did you mean" target, nor a grid step
  const closed = (kind) => closedLevel(cfg, kind) != null
  for (const [kind, byName] of model.declaredValues ?? []) {
    for (const [n, rec] of byName) {
      const origin = isFrameworkDefault(rec) ? 'default' : 'source'
      if (origin === 'default' && closed(kind)) continue
      name(n, origin)
      if (kind === 'color') colourName(n, origin)
      else if (rec.px != null) length(kind, rec.px, origin, undefined, { at: atOf(rec.file, rec.line) })
    }
  }
  // #598 — the steps a framework's scale allows without naming them (`model.permittedValues`): no
  // name, no declaration — each is handed on as `permitted` (core/learn-tiers.mjs: not declared,
  // no near-miss target, no grid step; usage may still make it a convention)
  for (const [kind, byName] of model.permittedValues ?? []) if (!closed(kind)) for (const [, rec] of byName) if (rec.px != null) length(kind, rec.px, 'default', undefined, { permitted: true })
  for (const s of model.themeFontStacks ?? []) { name(s.key, 'source'); family(s.stack, 'source', atOf(model.tokenConfig?.file)) }
  for (const f of model.theme4Fonts ?? []) name(f.name, 'source') // #3 (the family: `model.fontProps`, above)
  for (const [n, px] of model.declaredFontTokens ?? []) { name(n, 'source'); length('fontSize', px, 'source') }
  // a step adopted with `dna allow spacing` is an exception kept off the grid (off-grid-spacing's
  // own fix: "to keep it: dna allow spacing 14"), folded into the identity's `spacingScale` too:
  // it declares its own value, and is never a near-miss target nor a declared grid step
  // (`exception`) — on a 4px site that kept 2/6/10/14, 8px (142 uses) is not "probably 6px"
  const adoptedSpacing = model.spacingAdopted ?? new Set()
  // #618 — the identity's `scales.spacingScale` when it has one (core/model.mjs), else the theme's and DTCG's spacing steps
  const scaleAt = cfg?.identity?.spacingScale?.length ? IDENTITY_AT : undefined
  for (const px of model.spacingScale ?? []) if (!adoptedSpacing.has(Math.abs(px))) length('spacing', px, 'source', undefined, { at: scaleAt })
  for (const px of adoptedSpacing) length('spacing', px, 'adopted', undefined, { exception: true, at: IDENTITY_AT })
  for (const [n, t] of model.dtcgTokens ?? []) {
    name(n, 'source')
    if (t.axis === 'palette') { colourName(n, 'source'); if (t.resolves && isColorForm(String(t.resolves))) colorValues.push(withAt({ value: String(t.resolves), origin: 'source' }, atOf(t.file))) }
    else if (t.axis === 'fonts' && t.family) { if (!fontFamily.has(fontKey(t.family))) fontFamily.set(fontKey(t.family), 'source'); familyAt(fontKey(t.family), atOf(t.file)) }
    else if (typeof t.px === 'number') length(t.axis, t.px, 'source', undefined, { at: atOf(t.file) })
  }

  // #570 — a TS/JS theme object's values (core/source-ts-theme.mjs): each colour, length and font
  // list it declares. Its names are not declared: a theme object's key is not a class or a custom
  // property name (only a Tailwind config's are, and Tailwind runs that one, not this).
  // #588 — each colour and length carries the theme file it came from (`theme`): until per-theme
  // scope (M5, #363), a near miss whose only target is another theme's is a warning, not an error
  // (core/learn-tiers.mjs `verdictOf`, core/theme-scope.mjs)
  for (const d of model.tsThemes?.declared ?? []) {
    if (d.kind === 'color') colorValues.push(withAt({ value: String(d.value), origin: 'source', theme: d.file }, atOf(d.file, d.line)))
    else if (d.kind === 'fontFamily') family(d.stack, 'source', atOf(d.file, d.line))
    else if (d.px != null) length(d.kind, d.px, 'source', undefined, { theme: d.file, at: atOf(d.file, d.line) })
  }

  // #599 — the SCSS `$variables` and Less `@variables` (core/source-style-vars.mjs): each colour,
  // length and font list they declare, project-wide (a stylesheet is no per-theme scope). Their
  // names are not declared: a variable's name is no class and no custom property.
  for (const d of model.styleVariables?.declared ?? []) {
    if (d.kind === 'color') colorValues.push(withAt({ value: String(d.value), origin: 'source' }, atOf(d.file, d.line)))
    else if (d.kind === 'fontFamily') family(d.stack, 'source', atOf(d.file, d.line))
    else if (d.px != null) length(d.kind, d.px, 'source', undefined, { at: atOf(d.file, d.line) })
  }

  // the identity: hand entries, adoptions, and what dna recorded from the code — never an entry
  // that only records usage
  const id = cfg?.identity
  if (id) {
    for (const [n, e] of Object.entries(id.palette ?? {})) {
      const rule = `palette.${n}`
      if (observedOnly(id, rule)) continue
      const origin = entryOrigin(id, rule)
      name(n, origin); colourName(n, origin)
      const entry = typeof e === 'string' ? { value: e } : e
      for (const v of [entry?.value, entry?.resolves]) if (v != null && isColorForm(String(v))) colorValues.push(withAt({ value: String(v), origin }, IDENTITY_AT))
    }
    for (const [n, px] of Object.entries(id.type ?? {})) {
      const rule = `scales.type.${n}`
      if (observedOnly(id, rule)) continue
      name(n, entryOrigin(id, rule)); length('fontSize', px, entryOrigin(id, rule), undefined, { at: IDENTITY_AT })
    }
    for (const [n, px] of Object.entries(id.radius ?? {})) {
      const rule = `scales.radius.${n}`
      if (observedOnly(id, rule)) continue
      name(n, entryOrigin(id, rule)); length('radius', px, entryOrigin(id, rule), undefined, { at: IDENTITY_AT })
    }
    for (const [n, e] of Object.entries(id.fonts ?? {})) {
      const rule = `fonts.${n}`
      if (observedOnly(id, rule) || e?.value == null) continue
      name(n, entryOrigin(id, rule))
      const k = fontKey(e.value)
      if (!fontFamily.has(k)) fontFamily.set(k, entryOrigin(id, rule))
      familyAt(k, IDENTITY_AT)
    }
  }
  for (const v of model.radiusIdioms ?? []) length('radius', toPx(v), 'idiom', String(v))

  const sparse = markSparseAxes({ spacing, fontSize, radius })
  const out = { names, color: { names: colorNames, values: colorValues }, spacing, fontSize, radius, fontFamily, ...(Object.keys(sparse).length ? { sparse } : {}) }
  Object.defineProperty(out, 'fontFamilyAt', { value: fontFamilyAt }) // #618: not enumerable, so the plain data reads as before
  return out
}

/** #617 — the fewest distinct steps a length axis the project declares must have before one of
 *  them can be a "did you mean" target. */
export const SPARSE_AXIS_STEPS = 3

/**
 * #617 (ADR-0006 §2) — a SPARSE declared length axis. The steps the project declares itself on a
 * length axis are counted, as distinct px: `source` (every system source except a framework's
 * defaults) and `identity` (what dna recorded from the code, which mirrors those sources). Fewer
 * than `SPARSE_AXIS_STEPS` is too few to say what a near value meant: each step stays declared
 * (legal), but is marked `sparse` — no near-miss target (core/learn-tiers.mjs), so usage decides
 * around it as it did before it was declared. BookStack's two SCSS font sizes (12px, 14px) no
 * longer make its 16px/1rem text "probably 14px".
 *
 * Neither counted nor marked: a framework's defaults (`default`: a whole scale, the framework's,
 * not a choice of this project's), the radius idioms (`idiom`), a value adopted with `dna allow`
 * or written by hand (`adopted`: a human's decision about that one value — allowing one never
 * turns its neighbours into targets), and steps that are no target anyway (`guessed`,
 * `exception`, `permitted`, zero). A px that an entry not marked also declares (a default, an
 * adopted value) is still a target through that entry.
 * → `{ <axis>: [px, …] }` for each sparse axis (ascending); empty when none is.
 */
function markSparseAxes(axes) {
  const out = {}
  for (const [kind, list] of Object.entries(axes)) {
    const own = list.filter((d) => (d.origin === 'source' || d.origin === 'identity') && typeof d.px === 'number' && d.px !== 0 && !d.guessed && !d.exception && !d.permitted)
    const steps = new Set(own.map((d) => (kind === 'spacing' ? Math.abs(d.px) : d.px)))
    if (steps.size === 0 || steps.size >= SPARSE_AXIS_STEPS) continue
    for (const d of own) d.sparse = true
    out[kind] = [...steps].sort((a, b) => a - b)
  }
  return out
}

/** Issue #539 — the learned system of a model: the tiers of `usage` against what the model
 *  declares, and the grid (core/learn-tiers.mjs `learnedTiers`). #643 — `recorded`: the recorded
 *  counts (`.dna/usage.json`, `model.usage` by default) a near miss's frequency is read from; an
 *  `--audit` tiers this run's counts, but never lets them make its own near misses frequent. */
export function learnedSystem(model, cfg, usage, recorded = model?.usage ?? null) {
  const near = readNearMatch(cfg)
  // #721 — on a closed spacing axis, the grid the project records itself when none is inferred
  const fallbackGrid = closedLevel(cfg, 'spacing') == null ? null : recordedGrid(cfg)
  return learnedTiers(usage ?? null, declaredSystem(model, cfg), { limits: readLearnConfig(cfg), near: { colorDeltaE: near.colorDeltaE, lengthPx: near.lengthPx }, recorded, recordedGrid: fallbackGrid })
}

export { learnedLines, learnedSummary }

/** Issue #539 — what is wrong with the `learn` key of the config (core/learn.mjs `readLearnConfig`)
 *  on the learned engine; on the old engine, a `learn` key is named once as not used. Printed with
 *  the other config warnings (`dna check`) and on doctor's `rules` line. */
export function learnConfigProblems(cfg) {
  if (currentEngine(cfg) === 'learned') return [...readLearnConfig(cfg).problems]
  return cfg?.learn !== undefined ? ['config "learn" is read by the learned engine only, and the engine is "old" — it is not used'] : []
}
