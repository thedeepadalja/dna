/**
 * Issue #362 (ADR-0005) — PINNED values.
 *
 * An identity entry whose `from` is not `code` (`dna allow`, `figma`, `design`, anything a
 * human typed) and that no seed rule governs keeps its recorded value across
 * `dna start --force` (`adoptedEntriesOf`, core/seed.mjs): it is pinned. That is the point
 * of recording it — but when the code declares the same custom property with ANOTHER
 * value, the pin is frozen against the code, and nothing said so: `dna check` and
 * `dna doctor` were silent, and only `--force`'s "declared name shadowed" line compared the
 * two. Now `dna check` prints one ⚠ line, `dna doctor` a `pinned-values` line naming each
 * entry with the declaration's file:line, and the `--force` shadow line says the same —
 * all from `pinnedComparison` below, so the three cannot disagree.
 *
 * "What the code declares" is the definition `dna start` reads (`chooseDefinition`,
 * core/token-scopes.mjs): `tokenScopes.prefer`, then the last definition outside the
 * declared dark-mode variant (#358) — so a pin is never compared against the dark value
 * unless the project chose it. A value is the pin's when the pin equals the declaration
 * as written, as `dna start` canonicalises a colour function, as the `hsl(…)` its bare
 * channels compose to, or as the end of its `var()` chain (each read by the same rule),
 * compared with `declaredValuesEquivalent` — the comparison the identity staleness and
 * redefinition reports use. A declaration holding a preprocessor interpolation cannot be
 * compared, and is named as such (`notCompared`), never skipped in silence.
 *
 * Every axis `--force`'s shadow line compares (#362 review): palette (a CSS custom property,
 * else a DTCG colour token), type (a theme `fontSize` key, a DTCG type token, or a custom
 * property routed to the type scale) and radius (a DTCG radius token) — `pinnedValues`.
 */
import { chooseDefinition, readTokenScopes } from './token-scopes.mjs'
import { declaredValuesEquivalent, escapeInvisible, jsonForDisplay } from './identity.mjs'
import { normalizeColorFn, hslChannelsAsColor, stripCssComments } from './color-forms.mjs'
import { wholeVarRefName } from './custom-props.mjs'
import { loadSeed, adoptedEntriesOf, historySeed } from './seed.mjs'
import { toPx, entryPx } from './model.mjs'
import { routeLengthByName } from './token-axes.mjs'

// Every value the declaration `def` can be recorded as (see the module comment).
function declaredForms(def, definitions, prefer, dark) {
  const forms = []
  const seen = new Set()
  for (let d = def; d && !d.interpolated;) {
    forms.push(d.value, normalizeColorFn(d.value), hslChannelsAsColor(d.value))
    const ref = wholeVarRefName(stripCssComments(d.value, { remove: true }))
    if (ref == null || seen.has(ref) || !definitions?.has(ref)) break
    seen.add(ref)
    d = chooseDefinition(definitions.get(ref), prefer, dark).def
  }
  return forms.filter(Boolean)
}

/** THE comparison: does the recorded entry `entry` hold what the code declares for its
 *  name? `defs` is that name's definitions in declaration order; `definitions` every name's
 *  (for a `var()` chain). → `{ compared: false, def }` when the chosen definition holds an
 *  interpolation, else `{ compared: true, same, def, other }` — `def` the definition read,
 *  `other` another definition of the name whose value the entry does hold (or null). */
export function pinnedComparison(entry, defs, { definitions, prefer = [], dark = null } = {}) {
  const { def } = chooseDefinition(defs, prefer, dark)
  if (def.interpolated) return { compared: false, def }
  const pinned = String(entry.value)
  const holds = (d) => declaredForms(d, definitions, prefer, dark).some((v) => declaredValuesEquivalent(pinned, v))
  const same = holds(def)
  const other = same ? null : defs.find((d) => d !== def && !d.interpolated && holds(d)) ?? null
  return { compared: true, same, def, other }
}

const at = (d) => ({ context: d.context, file: d.file, line: d.line })

/** The end of `def`'s `var()` chain, each step read by `chooseDefinition` — `null` when the
 *  chain reaches an interpolation or a name the token sources do not declare. */
export function terminalOf(def, definitions, prefer, dark) {
  const seen = new Set()
  for (let d = def; d && !d.interpolated;) {
    const ref = wholeVarRefName(stripCssComments(d.value, { remove: true }))
    if (ref == null) return d.value
    if (seen.has(ref) || !definitions?.has(ref)) return null
    seen.add(ref)
    d = chooseDefinition(definitions.get(ref), prefer, dark).def
  }
  return null
}

/** Issue #362 review — the type step `dna start` reads for `name`: a theme `fontSize` key or a
 *  DTCG type token (`model.declaredFontTokens`), else a custom property whose name routes it
 *  to the type scale (`routeLengthByName`), its length read through its `var()` chain — the
 *  order `dna start` merges them in. → `{ px, source }` or `null`. */
export function declaredTypeStep(name, model, prefer, dark) {
  if (model.declaredFontTokens?.has(name)) {
    const t = model.dtcgTokens?.get(name)
    return { px: model.declaredFontTokens.get(name), source: t?.axis === 'type' ? { kind: 'dtcg', file: t.file, path: t.path } : { kind: 'theme', file: model.tokenConfig?.file ?? null, key: `theme.fontSize.${name}` } }
  }
  const defs = model.propDefinitions?.get(name)
  if (!defs || routeLengthByName(name) !== 'type') return null
  const { def } = chooseDefinition(defs, prefer, dark)
  const terminal = terminalOf(def, model.propDefinitions, prefer, dark)
  const px = terminal == null ? null : model.declaredLength ? model.declaredLength(name, terminal) : toPx(terminal) // #3: a constant `calc()` too
  return px == null ? null : { px, source: { kind: 'css', ...at(def) } }
}

/** Issue #362 review — the ONE comparison for the axes `dna start --force`'s shadow line
 *  compares besides a CSS custom property: a type or radius step by its px, a DTCG colour by
 *  `declaredValuesEquivalent` with the colour it resolves to. */
export const pinnedStepSame = (entry, px) => entryPx(entry.value) === px
export const pinnedColorSame = (entry, value) => declaredValuesEquivalent(String(entry.value), value)

/** The pinned identity entries the code declares with another value, for `dna check` and
 *  `dna doctor`, read from `model` (`buildModel`) and the seed as `dna start` reads it — on
 *  every axis the `--force` shadow line compares: palette (a CSS custom property, else a DTCG
 *  colour token), type (a theme `fontSize` key, a DTCG type token or a custom property routed
 *  to the type scale) and radius (a DTCG radius token). → `{ pinned: [{ rule, name, axis,
 *  pinned, from, at, declared, source, file, …(css: context, line, resolves?, pinnedMatches?)
 *  }], notCompared: [{ rule, name, file, line }] }`, by rule. Throws only what reading the
 *  seed file throws. */
export function pinnedValues(ROOT, cfg, model) {
  const id = cfg?.identity
  const empty = { pinned: [], notCompared: [] }
  if (!id || !model) return empty
  const recorded = (entries) => Object.entries(entries || {}).filter(([, e]) => e?.from && e.from !== 'code')
  const axes = [['palette', 'palette.', recorded(id.palette)], ['type', 'scales.type.', recorded(id.typeEntries)], ['radius', 'scales.radius.', recorded(id.radiusEntries)]]
  if (!axes.some(([, , list]) => list.length)) return empty
  const { entries: seed } = loadSeed(ROOT, cfg.provenanceSeed)
  const priorSeed = historySeed(id)
  const prefer = readTokenScopes(cfg).prefer
  const dark = model.darkVariant ?? null
  const definitions = model.propDefinitions ?? new Map()
  const pinned = [], notCompared = []
  for (const [axis, prefix, list] of axes) {
    if (!list.length) continue
    for (const [name, e] of adoptedEntriesOf(Object.fromEntries(list), seed, prefix, priorSeed)) {
      const base = { rule: prefix + name, name, axis, pinned: String(e.value), from: String(e.from), at: e.at ?? null }
      const dtcg = model.dtcgTokens?.get(name)
      if (axis === 'palette' && definitions.has(name)) {
        const c = pinnedComparison(e, definitions.get(name), { definitions, prefer, dark })
        if (!c.compared) { notCompared.push({ rule: base.rule, name, file: c.def.file, line: c.def.line }); continue }
        if (c.same) continue
        const end = terminalOf(c.def, definitions, prefer, dark)
        pinned.push({ ...base, declared: c.def.value, source: { kind: 'css', ...at(c.def) }, ...at(c.def), ...(end != null && end !== c.def.value ? { resolves: end } : {}), ...(c.other ? { pinnedMatches: at(c.other) } : {}) })
      } else if (axis === 'palette' && dtcg?.axis === 'palette') {
        if (!pinnedColorSame(e, dtcg.resolves)) pinned.push({ ...base, declared: String(dtcg.resolves), source: { kind: 'dtcg', file: dtcg.file, path: dtcg.path }, file: dtcg.file })
      } else if (axis === 'type') {
        const step = declaredTypeStep(name, model, prefer, dark)
        if (step && !pinnedStepSame(e, step.px)) pinned.push({ ...base, declared: `${step.px}px`, source: step.source, file: step.source.file, ...(step.source.kind === 'css' ? { context: step.source.context, line: step.source.line } : {}) })
      } else if (axis === 'radius' && dtcg?.axis === 'radius') {
        if (!pinnedStepSame(e, dtcg.px)) pinned.push({ ...base, declared: `${dtcg.px}px`, source: { kind: 'dtcg', file: dtcg.file, path: dtcg.path }, file: dtcg.file })
      }
    }
  }
  const byRule = (a, b) => (a.rule < b.rule ? -1 : a.rule > b.rule ? 1 : 0)
  return { pinned: pinned.sort(byRule), notCompared: notCompared.sort(byRule) }
}

/** Where the code declares a pinned entry's value, as the reports say it. */
export function declaredWhere(p) {
  const s = p.source ?? { kind: 'css', context: p.context, file: p.file, line: p.line }
  if (s.kind === 'theme') return `as ${s.key} (${s.file ?? 'the theme config'})`
  if (s.kind === 'dtcg') return `as DTCG token ${s.path} (${s.file})`
  return `in ${s.context} (${s.file}:${s.line})`
}

const PINNED_CHECK_CAP = 3
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`
/** One entry as the reports name it: `palette.card (from: design) holds "…"; the code
 *  declares "…" in :root (src/index.css:1)`. Identity text escaped for reading (#322);
 *  the declaration is source text, as written. */
export const pinnedEntryText = (p) => `${escapeInvisible(p.rule)} (from: ${escapeInvisible(p.from)}) holds ${jsonForDisplay(p.pinned)}; the code declares ${JSON.stringify(p.declared)}${p.resolves != null ? ` (→ ${JSON.stringify(p.resolves)})` : ''} ${declaredWhere(p)}`
/** The fix, in the one wording `dna check` and `dna doctor` give. */
export const PINNED_FIX = 'if the code is right, set the entry\'s `from:` to `code` in .dna/identity.yaml and run `dna start --force` (it records the declared value), or update the pinned value there with a new `at` and `reason`; if the pin is right, change the declaration'
/** `dna check`'s ONE line (no ⚠ prefix) — the count and the first few entries with both
 *  values, then where the rest are. `null` when there is nothing to say. */
export function pinnedValuesLine(outcome) {
  if (outcome?.error) return `pinned values not compared with the code: ${outcome.error}`
  const list = outcome?.pinned ?? [], skipped = outcome?.notCompared ?? []
  // (a pin whose declaration holds a preprocessor interpolation cannot be compared: said, never silent)
  const notCompared = skipped.length ? `${plural(skipped.length, 'pinned identity entry', 'pinned identity entries')} not compared with the code — the declaration read holds a preprocessor interpolation: ${skipped.map((x) => `${escapeInvisible(x.rule)} (${x.file}:${x.line})`).join(', ')}` : ''
  if (!list.length) return notCompared || null
  const shown = list.slice(0, PINNED_CHECK_CAP).map(pinnedEntryText).join('; ')
  return `${plural(list.length, 'pinned identity entry differs', 'pinned identity entries differ')} from the code — \`dna start --force\` keeps a value whose \`from\` is not \`code\` as recorded: ${shown}${list.length > PINNED_CHECK_CAP ? `; … and ${list.length - PINNED_CHECK_CAP} more` : ''} — \`dna doctor\` lists ${list.length === 1 ? 'it' : 'each'} with the fix${notCompared ? `; ${notCompared}` : ''}`
}
