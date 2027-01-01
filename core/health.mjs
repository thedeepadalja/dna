/**
 * Identity health (#283) — advisory notes about the SHAPE of the recorded identity.
 *
 * `dna start` turns the current state into the standard, so a messy codebase gets a messy
 * identity and from then on dna protects the mess. Nothing commented on the identity
 * itself. `identityHealth` is the ONE function that does: `dna doctor` lists its notes,
 * `dna start` counts them for a pointer line, the MCP `dna_doctor` tool carries them as
 * data. It reads only what `.dna/identity.yaml` already records (entries, and the usage
 * counts in `dna start`'s own annotations, through the reader `core/backlog.mjs` uses) —
 * no file scan — and it writes nothing. A note is a suggestion, never a finding: no exit
 * code, no rule, no edit to the identity or to code.
 *
 * Three kinds of note (the off-base spacing and radius values are `unreviewed-values`'s,
 * core/backlog.mjs, and are not repeated here):
 *
 *   type-scale     ONE note for the type scale, when it has steps within `typeStepGap` px
 *                  of another, or more than `maxTypeSteps` steps. A STEP is one distinct
 *                  size: every entry of `scales.type` and `scales.fontSizeObserved` holding
 *                  that px is the same step, its count the sum of the counts recorded on
 *                  them. Its origin says which kind of entry holds it — `adopted` (a
 *                  provenance other than `from: code`), else `declared` (a `from: code`
 *                  entry with no usage count of this run's: what `dna start` writes for a
 *                  theme- or custom-property-declared step), else `observed`.
 *                  A CLUSTER is a maximal run of steps, ascending, each within the gap of
 *                  the next (10, 11, 12, 13 is one cluster; 10, 11, 13 is 10–11 and 13).
 *                  The SUGGESTED SCALE is derived, never chosen: inside each cluster the
 *                  steps are taken in order — one at or above `minTextSize` before one
 *                  below it (#298: the suggestion never keeps a size the small-text note
 *                  lists when a readable one is within reach), then adopted or declared
 *                  before observed (a recorded decision outranks an observation), then
 *                  most used, then larger — and each one not yet folded is kept and takes
 *                  with it every remaining step within the gap of it. No step moves
 *                  further than the gap. Steps outside a cluster are kept as they are,
 *                  and so is a cluster none of whose steps has a usage count (#298:
 *                  with nothing to choose by, the near-duplicates are listed and no fold
 *                  is suggested). `suggestion` is `null` when nothing is folded.
 *   small-text     ONE note listing the steps under `minTextSize` px.
 *   alpha-cluster  one note PER colour of the palette whose TRANSLUCENT levels trip one
 *                  of two rules: there are more than `maxAlphaLevels` of them, or two of
 *                  them are within `alphaGap` of each other (near-duplicates — runs,
 *                  chained as for type: 0.03, 0.04, 0.05 is one run). The gap is
 *                  measured on the alpha as written — an 8-digit hex's is its byte over
 *                  255, unrounded (#298) — while a level is NAMED, here and in the id,
 *                  by two decimals. A level is an
 *                  alpha strictly between 0 and 1. The opaque colour (1) is the colour
 *                  itself, not a level of it, and alpha 0 shows no colour at all: neither
 *                  is counted, both are carried in `notCounted` for context.
 *                  Two entries are the same colour when dna's own normalisation gives
 *                  them the same channels: hex, `hsl()`/`hsla()` (`normColor`,
 *                  core/model.mjs) and `rgb()`/`rgba()` by their sRGB hex;
 *                  `oklch()`/`oklab()`/`lch()`/`lab()`/`hwb()`/`color()` by their
 *                  normalised text without the alpha (`normalizeColorFn` — no conversion,
 *                  so never equal to a hex). An entry written as a colour
 *                  (`looksLikeColorValue`) that dna cannot read that way (a relative
 *                  colour, `none`, a named colour argument, an inner `var()`) is skipped
 *                  and counted in `alphaSkipped`, never guessed.
 *
 *   font-families  ONE note (#284) when the `fonts` block holds more than
 *                  `maxFontFamilies` families, every entry counted — declared, observed
 *                  and adopted alike, one per `fontKey`. No note without the block.
 *
 * IDS. Every note has an id made of its kind and the VALUES it is about — the step sizes,
 * the colour and its translucent levels, or the family names — and nothing else: a usage count moving does not change
 * it. A change of membership does (a step added to the scale, a fourth alpha becoming a
 * fifth): that is a different note with a different id, so an acknowledgement of the old
 * one stops matching, is reported as matching nothing, and the new note is listed.
 *
 * CONFIG. One key in the ds-lint config, `identityHealth`: the five thresholds, and
 * `acknowledge`, a list of `{ id, reason }`. An acknowledged note is not listed; it is
 * counted, and returned in `acknowledged` with its reason. An entry without a reason
 * acknowledges nothing. Everything in the key that cannot do what its author meant is a
 * sentence in `problems`, as in `readTokenScopes` (core/token-scopes.mjs).
 */
import { generatedAnnotation } from './identity.mjs'
import { entriesOf } from './backlog.mjs'
import { normColor } from './model.mjs'
import { isColorForm, isRelativeColorSyntax, normalizeColorFn, looksLikeColorValue } from './color-forms.mjs'
import { fontKey } from './fonts.mjs'

// Two text sizes this close are not told apart as two levels: they read as one size, set inconsistently.
export const TYPE_STEP_GAP_PX = 1
// A scale from caption to display rarely needs more than eight sizes; past that, sizes stop mapping to roles.
export const MAX_TYPE_STEPS = 8
// 12px is the usual floor for text meant to be read; smaller sizes suit short labels at most.
export const MIN_TEXT_PX = 12
// Three levels of one colour (solid, a tint, a wash) are distinct roles; more are usually near-copies of each other.
export const MAX_ALPHA_LEVELS = 3
// Alphas 0.02 apart differ by about 5 of the 255 steps of opacity: on screen they are one level.
export const ALPHA_GAP = 0.02
// A text face, a display face and a monospace cover most interfaces; a fourth family is usually one page's exception.
export const MAX_FONT_FAMILIES = 3

/** The thresholds by config name: the default, and what a value must be to replace it. */
const THRESHOLDS = {
  typeStepGap: { default: TYPE_STEP_GAP_PX, ok: (n) => n >= 0, want: 'a number of 0 or more' },
  maxTypeSteps: { default: MAX_TYPE_STEPS, ok: (n) => Number.isInteger(n) && n >= 1, want: 'a whole number of 1 or more' },
  minTextSize: { default: MIN_TEXT_PX, ok: (n) => n >= 0, want: 'a number of 0 or more' },
  maxAlphaLevels: { default: MAX_ALPHA_LEVELS, ok: (n) => Number.isInteger(n) && n >= 1, want: 'a whole number of 1 or more' },
  alphaGap: { default: ALPHA_GAP, ok: (n) => n >= 0, want: 'a number of 0 or more' },
  maxFontFamilies: { default: MAX_FONT_FAMILIES, ok: (n) => Number.isInteger(n) && n >= 1, want: 'a whole number of 1 or more' },
}
export const HEALTH_KINDS = ['type-scale', 'small-text', 'alpha-cluster', 'font-families']

/** The config's `identityHealth`, validated: `{ configured, thresholds, overridden:
 *  [{ key, value, default }], acknowledge: [{ id, reason }], problems: [string] }`.
 *  `acknowledge` holds only the entries that can acknowledge something (an id and a
 *  reason); every other part of the key is named in `problems`. */
export function readIdentityHealth(cfg) {
  const thresholds = Object.fromEntries(Object.entries(THRESHOLDS).map(([k, t]) => [k, t.default]))
  const raw = cfg?.identityHealth
  if (raw === undefined) return { configured: false, thresholds, overridden: [], acknowledge: [], problems: [] }
  const shape = 'use { "minTextSize": 11, "acknowledge": [{ "id": "<a note\'s id>", "reason": "…" }] }'
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return { configured: true, thresholds, overridden: [], acknowledge: [], problems: [`"identityHealth" is not an object — it does nothing; ${shape}`] }
  const problems = [], overridden = [], acknowledge = []
  for (const [k, v] of Object.entries(raw)) {
    if (k === 'acknowledge') continue
    const t = THRESHOLDS[k]
    if (!t) { problems.push(`"identityHealth.${k}" is not a known key — it does nothing (the keys are ${Object.keys(THRESHOLDS).join(', ')}, acknowledge)`); continue }
    if (typeof v !== 'number' || !Number.isFinite(v) || !t.ok(v)) { problems.push(`"identityHealth.${k}" (${JSON.stringify(v)}) is not ${t.want} — the default ${t.default} is used`); continue }
    thresholds[k] = v
    if (v !== t.default) overridden.push({ key: k, value: v, default: t.default })
  }
  if (raw.acknowledge !== undefined && !Array.isArray(raw.acknowledge)) problems.push(`"identityHealth.acknowledge" is not an array — it acknowledges nothing; ${shape}`)
  for (const [i, a] of (Array.isArray(raw.acknowledge) ? raw.acknowledge : []).entries()) {
    const at = `"identityHealth.acknowledge[${i}]"`
    if (a === null || typeof a !== 'object' || Array.isArray(a) || typeof a.id !== 'string' || !a.id.trim()) { problems.push(`${at} (${JSON.stringify(a)}) is not { "id", "reason" } — it acknowledges nothing`); continue }
    for (const k of Object.keys(a)) if (k !== 'id' && k !== 'reason') problems.push(`${at}.${k} is not a known key — it does nothing (an entry is { "id", "reason" })`)
    const id = a.id.trim()
    if (typeof a.reason !== 'string' || !a.reason.trim()) { problems.push(`${at} (${JSON.stringify(id)}) has no reason — it acknowledges nothing, and the note stays listed; add "reason"`); continue }
    if (acknowledge.some((x) => x.id === id)) { problems.push(`${at} repeats ${JSON.stringify(id)} — the repeat does nothing`); continue }
    acknowledge.push({ id, reason: a.reason.trim() })
  }
  return { configured: true, thresholds, overridden, acknowledge, problems }
}

// ── type ──────────────────────────────────────────────────────────────────────────────
const ORIGIN_RANK = { adopted: 0, declared: 1, observed: 2 }
const EPS = 1e-9 // 11.2 + 0.8 is not exactly 12

/** The type scale's steps, ascending: one per distinct px (see the module comment). */
function typeSteps(identity) {
  const byPx = new Map()
  for (const e of [...entriesOf(identity, 'scales.type.'), ...entriesOf(identity, 'scales.fontSizeObserved.')]) {
    // a count `dna start` carried from an earlier scan is recorded, but is not this run's
    const prior = /\(prior scan\)/.test(generatedAnnotation(identity.annotations?.[e.rule], { rule: e.rule }))
    const origin = !e.observed ? 'adopted' : e.count == null || prior ? 'declared' : 'observed'
    const s = byPx.get(e.px) ?? { px: e.px, origin, names: [], count: null }
    if (ORIGIN_RANK[origin] < ORIGIN_RANK[s.origin]) { s.origin = origin; s.names = [] }
    if (origin === s.origin) s.names.push(e.name)
    if (e.count != null) s.count = (s.count ?? 0) + e.count
    if (e.count != null && prior) s.prior = true // #298: the count is a prior scan's, and is shown as one
    byPx.set(e.px, s)
  }
  return [...byPx.values()].sort((a, b) => a.px - b.px)
}

function typeScaleNote(steps, t) {
  const clusters = []
  let run = []
  for (const s of steps) {
    if (run.length && s.px - run[run.length - 1].px > t.typeStepGap + EPS) { if (run.length > 1) clusters.push(run); run = [] }
    run.push(s)
  }
  if (run.length > 1) clusters.push(run)
  const tooMany = steps.length > t.maxTypeSteps
  if (!clusters.length && !tooMany) return null
  // the suggested scale (module comment): `into` px → the px folded into it
  const folds = []
  const gone = new Set()
  const small = (s) => s.px < t.minTextSize
  for (const cluster of clusters) {
    if (cluster.every((s) => s.count == null)) continue // no usage count in the run: nothing to choose by (module comment)
    const order = [...cluster].sort((a, b) => small(a) - small(b) || (a.origin === 'observed') - (b.origin === 'observed') || (b.count ?? 0) - (a.count ?? 0) || b.px - a.px)
    const kept = new Set()
    for (const keep of order) {
      if (gone.has(keep.px)) continue
      kept.add(keep.px)
      const from = cluster.filter((s) => s !== keep && !kept.has(s.px) && !gone.has(s.px) && Math.abs(s.px - keep.px) <= t.typeStepGap + EPS).map((s) => s.px)
      for (const px of from) gone.add(px)
      if (from.length) folds.push({ into: keep.px, from })
    }
  }
  const scale = steps.filter((s) => !gone.has(s.px)).map((s) => s.px)
  return {
    id: `type-scale:${steps.map((s) => s.px).join(',')}`,
    kind: 'type-scale',
    stepCount: steps.length,
    maxTypeSteps: t.maxTypeSteps,
    tooMany,
    typeStepGap: t.typeStepGap,
    steps,
    clusters: clusters.map((c) => c.map((s) => s.px)),
    // `null` with nothing folded — no cluster, or none with a usage count: dna does not pick steps to drop
    suggestion: folds.length ? { scale, folds: folds.sort((a, b) => a.into - b.into), stillTooMany: scale.length > t.maxTypeSteps } : null,
  }
}

function smallTextNote(steps, t) {
  const small = steps.filter((s) => s.px < t.minTextSize)
  if (!small.length) return null
  return { id: `small-text:${small.map((s) => s.px).join(',')}`, kind: 'small-text', minTextSize: t.minTextSize, steps: small }
}

// ── alpha ─────────────────────────────────────────────────────────────────────────────
// A number or a percentage, as an alpha in 0–1. These read VALUES `isColorForm` has already
// accepted as a whole colour; nothing here locates a colour in text.
const alphaOf = (tok) => {
  const m = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+))(%?)$/.exec(tok)
  if (!m) return null
  return Number(Math.min(1, Math.max(0, m[2] ? parseFloat(m[1]) / 100 : parseFloat(m[1]))).toFixed(3))
}
const channelOf = (tok) => {
  const m = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+))(%?)$/.exec(tok)
  if (!m) return null
  return Math.min(255, Math.max(0, Math.round(m[2] ? parseFloat(m[1]) * 2.55 : parseFloat(m[1])))).toString(16).padStart(2, '0')
}
// An 8-bit alpha (a hex's, or one `hslToHex` wrote) has 256 steps: two decimals name it.
// `exact` is the alpha itself, which the gap test compares (#298: `08` and `0e` are 0.031
// and 0.055 — 0.024 apart, not the 0.02 their names suggest).
const hexLevel = (hex) => {
  const m = /^#([0-9a-f]{6})([0-9a-f]{2})?$/.exec(hex)
  if (!m) return null
  const exact = m[2] ? parseInt(m[2], 16) / 255 : 1
  return { color: `#${m[1]}`, alpha: Number(exact.toFixed(2)), exact }
}

/** `{ color, alpha }` for a palette value, or `null` when dna cannot read it as a colour
 *  at an alpha (module comment: skipped and counted, never guessed). */
export function colorLevel(value) {
  const level = exactLevel(value)
  return level && { color: level.color, alpha: level.alpha }
}
/** `colorLevel`, with `exact`: the alpha before it is rounded to name the level. */
function exactLevel(value) {
  const s = String(value).trim().toLowerCase()
  if (!isColorForm(s) || isRelativeColorSyntax(s)) return null
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])([0-9a-f])$/.exec(s) // `#rgba`, which `normColor` leaves as written
  const hex = hexLevel(short ? `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}${short[4]}${short[4]}` : normColor(s))
  // only a hex is written as a byte: an `hsl()` alpha reaches here through `normColor`'s
  // 8-bit hex, and is compared as the two decimals that name it, as it always was
  if (hex) return s.startsWith('#') ? hex : { ...hex, exact: hex.alpha }
  const rgb = /^rgba?\((.*)\)$/.exec(s)
  if (rgb) {
    const tok = rgb[1].replace(/[,/]/g, ' ').trim().split(/\s+/)
    // Sass's `rgba(#hex, alpha)`; a named colour there has no channels dna holds
    if (tok.length === 2) { const base = hexLevel(normColor(tok[0])); const a = alphaOf(tok[1]); return base && base.alpha === 1 && a != null ? { color: base.color, alpha: a, exact: a } : null }
    const ch = tok.slice(0, 3).map(channelOf), a = tok.length === 4 ? alphaOf(tok[3]) : 1
    return (tok.length === 3 || tok.length === 4) && ch.every(Boolean) && a != null ? { color: `#${ch.join('')}`, alpha: a, exact: a } : null
  }
  const fn = normalizeColorFn(s)
  if (!fn || fn.includes(',')) return null
  const [body, alpha] = fn.slice(0, -1).split(' / ')
  if (/\bnone\b/.test(body)) return null
  const a = alpha == null ? 1 : alphaOf(alpha)
  return a == null ? null : { color: `${body})`, alpha: a, exact: a }
}

function alphaNotes(identity, t) {
  const byColor = new Map()
  const exact = new Map() // "<colour> <level>" → { lo, hi }
  let skipped = 0
  for (const [name, e] of Object.entries(identity.palette || {})) {
    const level = exactLevel(e.value)
    if (!level) { if (looksLikeColorValue(e.value)) skipped++; continue } // a font stack or a length under `palette` is no colour
    const levels = byColor.get(level.color) ?? new Map()
    levels.set(level.alpha, [...(levels.get(level.alpha) ?? []), name])
    byColor.set(level.color, levels)
    // the alphas as written that one named level holds (two hex bytes can share two decimals)
    const span = exact.get(`${level.color} ${level.alpha}`) ?? { lo: level.exact, hi: level.exact }
    exact.set(`${level.color} ${level.alpha}`, { lo: Math.min(span.lo, level.exact), hi: Math.max(span.hi, level.exact) })
  }
  const notes = []
  for (const [color, levels] of byColor) {
    const at = (alpha) => ({ alpha, names: levels.get(alpha) })
    const translucent = [...levels.keys()].filter((a) => a > 0 && a < 1).sort((a, b) => a - b)
    const near = []
    let run = []
    for (const a of translucent) {
      // the gap between two levels is between the alphas as written, at their closest
      if (run.length && exact.get(`${color} ${a}`).lo - exact.get(`${color} ${run[run.length - 1]}`).hi > t.alphaGap + EPS) { if (run.length > 1) near.push(run); run = [] }
      run.push(a)
    }
    if (run.length > 1) near.push(run)
    const tooMany = translucent.length > t.maxAlphaLevels
    if (!tooMany && !near.length) continue
    notes.push({
      id: `alpha-cluster:${color}:${translucent.join(',')}`,
      kind: 'alpha-cluster',
      color,
      maxAlphaLevels: t.maxAlphaLevels,
      tooMany,
      alphaGap: t.alphaGap,
      near,
      levels: [...translucent].reverse().map(at),
      notCounted: [...levels.keys()].filter((a) => !(a > 0 && a < 1)).sort((a, b) => b - a).map(at),
    })
  }
  return { notes: notes.sort((a, b) => (a.color < b.color ? -1 : a.color > b.color ? 1 : 0)), skipped }
}

// ── fonts ─────────────────────────────────────────────────────────────────────────────
function fontFamiliesNote(identity, t) {
  if (identity.fonts == null) return null
  const byKey = new Map()
  for (const [name, e] of Object.entries(identity.fonts || {})) {
    const f = byKey.get(fontKey(e.value)) ?? { family: String(e.value), names: [] }
    f.names.push(name)
    byKey.set(fontKey(e.value), f)
  }
  if (byKey.size <= t.maxFontFamilies) return null
  const families = [...byKey.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))
  return { id: `font-families:${families.map(([k]) => k).join(',')}`, kind: 'font-families', maxFontFamilies: t.maxFontFamilies, families: families.map(([, f]) => f) }
}

/**
 * THE health reading (module comment). `identity` is a parsed identity (`readIdentity` /
 * `parseIdentityText`), `cfg` the loaded ds-lint config.
 *
 * → `{ configured, thresholds, overridden, notes, acknowledged, problems, alphaSkipped }`
 *   `notes`         the notes nobody acknowledged, in the order type-scale, small-text,
 *                   alpha-cluster (by colour), font-families; each `{ id, kind, … }`
 *   `acknowledged`  `{ id, kind, reason }` per note an `acknowledge` entry holds back
 *   `problems`      what `readIdentityHealth` found, then each acknowledgement that
 *                   matches no current note
 *   `alphaSkipped`  palette entries written as a colour and left out of the alpha reading
 */
export function identityHealth(identity, cfg) {
  const conf = readIdentityHealth(cfg)
  // #284 — `maxFontFamilies` is a threshold of the `fonts` block: without the block (and
  // without the config setting it) it is not part of the reading at all, so an identity
  // that has none reports exactly the thresholds it always did.
  if (identity.fonts == null && cfg?.identityHealth?.maxFontFamilies === undefined) delete conf.thresholds.maxFontFamilies
  const steps = typeSteps(identity)
  const alpha = alphaNotes(identity, conf.thresholds)
  const all = [typeScaleNote(steps, conf.thresholds), smallTextNote(steps, conf.thresholds), ...alpha.notes, fontFamiliesNote(identity, conf.thresholds)].filter(Boolean)
  const reasonOf = new Map(conf.acknowledge.map((a) => [a.id, a.reason]))
  const stale = conf.acknowledge.filter((a) => !all.some((n) => n.id === a.id))
    .map((a) => `"identityHealth.acknowledge" entry ${JSON.stringify(a.id)} matches no current note — the values it named have changed, or the note is gone; it does nothing (each note's line gives its id)`)
  return {
    configured: conf.configured,
    thresholds: conf.thresholds,
    overridden: conf.overridden,
    notes: all.filter((n) => !reasonOf.has(n.id)),
    acknowledged: all.filter((n) => reasonOf.has(n.id)).map((n) => ({ id: n.id, kind: n.kind, reason: reasonOf.get(n.id) })),
    problems: [...conf.problems, ...stale],
    alphaSkipped: alpha.skipped,
  }
}

/** "5 identity health notes" — the words `dna doctor`'s line and `dna start`'s pointer
 *  share, so the two cannot state different numbers. */
export function healthSummary(health) {
  return `${health.notes.length} identity health note${health.notes.length === 1 ? '' : 's'}`
}
