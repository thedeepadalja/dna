/**
 * Near matches (#367) — for a value that is NOT a token, the tokens it is close to.
 *
 * A hint only. Nothing here decides a finding or changes its severity: `dna resolve` /
 * `dna_resolve` name the near tokens of a value that is not a token, and the findings that
 * already fire for such a value (`color-family-allowlist`, `off-grid-spacing`, a spacing or
 * type `arbitrary-values`) carry the same hint in their text. An exact match is answered
 * exactly as before; this module is never asked about one.
 *
 * COLOUR. Perceptual distance is CIEDE2000 (Sharma, Wu & Dalal, "The CIEDE2000
 * color-difference formula: implementation notes, supplementary test data, and mathematical
 * observations", 2005 — the test pairs are pinned in test/near-match.test.mjs), between CIE
 * Lab values, D65 white. Hex, `rgb()`, `hsl()` and the sRGB forms `hwb()` / in-range
 * `color(srgb …)` go sRGB (IEC 61966-2-1 transfer curve) → XYZ → Lab, as before; `oklch()`,
 * `oklab()`, `lch()`, `lab()` and `color(display-p3 …)` go to CIE XYZ D65 by the CSS Color 4
 * formulas (core/color-space.mjs, #456) → Lab — FOR COMPARISON ONLY: the value named and
 * stored is the token's own string, and an out-of-sRGB-gamut colour is measured from its
 * XYZ, never clipped. All are read by `parseConvertible` (core/contrast.mjs), the reader
 * contrast already uses — and only OPAQUE ones: a translucent colour looks different on
 * every background, so its distance is not known. A colour that is not compared is named
 * with its reason, never dropped: the query (`not compared: has alpha`) and each palette
 * entry alike.
 *
 * LENGTH. Plain px distance to a step of the axis's own scale: spacing (`model.spacingScale`,
 * by magnitude, as the spacing rule reads a step) and type (the named type tokens). The
 * same steps `dna resolve` answers an exact match from.
 *
 * THRESHOLDS. `nearMatch` in the ds-lint config: `{ "colorDeltaE": 2, "lengthPx": 2 }`
 * (the defaults). A distance counts when it is at most the threshold, compared unrounded.
 * At most 3 near tokens are named, nearest first, ties by name (code unit). Nothing within
 * the threshold is said plainly (`no token within ΔE 2.0`), never with a nearest-anyway
 * guess. A value in the key that is not a number of 0 or more is named in one line, and the
 * default is used.
 *
 * ROLES. Only from the identity's declared `pairs:` (#285): "declared as text on paper,
 * 4.52:1". A role is never guessed from a token's name.
 */
import { parseConvertible, readContrast, formatRatio } from './contrast.mjs'
import { xyzToLab } from './color-space.mjs'
import { tokenHolders } from './model.mjs'

export const NEAR_MATCH_DEFAULTS = Object.freeze({ colorDeltaE: 2, lengthPx: 2 })
/** How many near tokens (or steps) are named, at most. */
export const NEAR_MATCH_CAP = 3
const KEYS = Object.keys(NEAR_MATCH_DEFAULTS)
/** How many not-compared palette entries are named before the rest are counted. */
const SKIP_NAMES = 5

const codeUnit = (a, b) => (a < b ? -1 : a > b ? 1 : 0)

// ── the exception path (#666) ─────────────────────────────────────────────────────────
/** A value as ONE POSIX shell word, single-quoted: inside single quotes nothing is special, and
 *  a quote in the value is closed, escaped and reopened (`'\''`). Linear: one pass. */
export const shellQuote = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`

/** #679 — what a printed `dna allow <axis> …` command covers, when that is wider than the one value
 *  shown: `dna allow family red` allows EVERY `red-*` shade, not the one that was flagged. `null` for
 *  an axis that allows exactly its value (or when no command is written). */
export function allowScope(axis, value) {
  return axis === 'family' && allowCommand(axis, value) ? `allows every ${value}-* shade` : null
}

/** The command that records a deliberate exception for a value that is not a token:
 *  `dna allow <axis> <value> [--as <name>] --why "<reason>"`, or `null` when no safe command can
 *  be written (control or invisible characters, a very long value, a length that is not a
 *  positive number). A colour or font value is echoed from the source, so it is quoted for a
 *  shell (an agent copies the line); a length is written as the plain number `dna allow` reads.
 *  `--as "<name>"` is shown (quoted: a bare `<name>` is a redirect in a shell) where `dna allow` requires it (colour, radius). */
export function allowCommand(axis, value) {
  // a colour family (`red`, not `red-600`): recorded by its own name, in the config's allowed list
  if (axis === 'family') return /^[a-z]{1,30}$/.test(String(value)) ? `dna allow family ${value} --why "<reason>"` : null
  let arg
  if (axis === 'color' || axis === 'font') {
    const s = String(value ?? '').trim()
    if (!s || s.length > 200 || /[\p{Cc}\p{Cf}\u2028\u2029]/u.test(s)) return null
    arg = shellQuote(s)
  } else {
    const n = Math.abs(Number(value))
    if (!Number.isFinite(n) || n <= 0) return null
    arg = String(n)
  }
  return `dna allow ${axis} ${arg}${axis === 'color' || axis === 'radius' ? ' --as "<name>"' : ''} --why "<reason>"`
}

// ── colour maths ──────────────────────────────────────────────────────────────────────
const D65 = [0.95047, 1, 1.08883]
const lin = (c) => { const v = c / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4 }
const f = (t) => (t > (6 / 29) ** 3 ? Math.cbrt(t) : t / (3 * (6 / 29) ** 2) + 4 / 29)

/** CIE Lab (D65) of an sRGB colour, channels 0–255. The one conversion near matching uses. */
export function srgbToLab([r8, g8, b8]) {
  const [r, g, b] = [lin(r8), lin(g8), lin(b8)]
  const x = 0.4124564 * r + 0.3575761 * g + 0.1804375 * b
  const y = 0.2126729 * r + 0.7151522 * g + 0.0721750 * b
  const z = 0.0193339 * r + 0.1191920 * g + 0.9503041 * b
  const [fx, fy, fz] = [f(x / D65[0]), f(y / D65[1]), f(z / D65[2])]
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)]
}

/** #456 — the Lab of a `parseConvertible` result: from its XYZ when it carries one
 *  (oklch, oklab, lch, lab, display-p3 — never from a clipped sRGB value), else from sRGB. */
const labOf = (c) => (c.xyz ? xyzToLab(c.xyz) : srgbToLab(c.rgb))

const rad = (d) => (d * Math.PI) / 180
const deg = (r) => (r * 180) / Math.PI
const hue = (b, a) => { if (a === 0 && b === 0) return 0; const h = deg(Math.atan2(b, a)); return h < 0 ? h + 360 : h }

/** CIEDE2000 colour difference of two Lab colours (kL = kC = kH = 1), as Sharma et al. 2005. */
export function deltaE2000([L1, a1, b1], [L2, a2, b2]) {
  const C1 = Math.hypot(a1, b1), C2 = Math.hypot(a2, b2)
  const Cbar7 = ((C1 + C2) / 2) ** 7
  const G = 0.5 * (1 - Math.sqrt(Cbar7 / (Cbar7 + 25 ** 7)))
  const a1p = (1 + G) * a1, a2p = (1 + G) * a2
  const C1p = Math.hypot(a1p, b1), C2p = Math.hypot(a2p, b2)
  const h1p = hue(b1, a1p), h2p = hue(b2, a2p)
  const dLp = L2 - L1, dCp = C2p - C1p
  let dhp = 0
  if (C1p * C2p !== 0) { dhp = h2p - h1p; if (dhp > 180) dhp -= 360; else if (dhp < -180) dhp += 360 }
  const dHp = 2 * Math.sqrt(C1p * C2p) * Math.sin(rad(dhp / 2))
  const Lbp = (L1 + L2) / 2, Cbp = (C1p + C2p) / 2
  let hbp = h1p + h2p
  if (C1p * C2p !== 0) hbp = Math.abs(h1p - h2p) <= 180 ? hbp / 2 : hbp < 360 ? (hbp + 360) / 2 : (hbp - 360) / 2
  const T = 1 - 0.17 * Math.cos(rad(hbp - 30)) + 0.24 * Math.cos(rad(2 * hbp)) + 0.32 * Math.cos(rad(3 * hbp + 6)) - 0.2 * Math.cos(rad(4 * hbp - 63))
  const dTheta = 30 * Math.exp(-(((hbp - 275) / 25) ** 2))
  const Cbp7 = Cbp ** 7
  const RC = 2 * Math.sqrt(Cbp7 / (Cbp7 + 25 ** 7))
  const SL = 1 + (0.015 * (Lbp - 50) ** 2) / Math.sqrt(20 + (Lbp - 50) ** 2)
  const SC = 1 + 0.045 * Cbp, SH = 1 + 0.015 * Cbp * T
  const RT = -Math.sin(rad(2 * dTheta)) * RC
  const l = dLp / SL, c = dCp / SC, h = dHp / SH
  return Math.sqrt(l * l + c * c + h * h + RT * c * h)
}

// ── the config key ────────────────────────────────────────────────────────────────────
const configCache = new WeakMap()
const isThreshold = (n) => typeof n === 'number' && Number.isFinite(n) && n >= 0

/** `{ colorDeltaE, lengthPx, problems }` from the ds-lint config's `nearMatch` key: each
 *  threshold as written when it is a number of 0 or more, else the default — and then one
 *  sentence in `problems` naming what was written and the default used. */
export function readNearMatch(cfg) {
  if (cfg && typeof cfg === 'object' && configCache.has(cfg)) return configCache.get(cfg)
  const out = { ...NEAR_MATCH_DEFAULTS, problems: [] }
  const nm = cfg?.nearMatch
  if (nm !== undefined) {
    if (nm === null || typeof nm !== 'object' || Array.isArray(nm)) {
      out.problems.push(`config "nearMatch" is ${JSON.stringify(nm)}, not an object like ${JSON.stringify(NEAR_MATCH_DEFAULTS)} — the defaults are used`)
    } else {
      for (const k of KEYS) {
        if (!Object.hasOwn(nm, k)) continue
        if (isThreshold(nm[k])) out[k] = nm[k]
        else out.problems.push(`config "nearMatch.${k}" is ${JSON.stringify(nm[k]) ?? String(nm[k])}, not a number of 0 or more — the default ${NEAR_MATCH_DEFAULTS[k]} is used`)
      }
      const unknown = Object.keys(nm).filter((k) => !KEYS.includes(k))
      if (unknown.length) out.problems.push(`config "nearMatch" has ${unknown.length === 1 ? 'a key' : 'keys'} nothing reads: ${unknown.map((k) => JSON.stringify(k)).join(', ')} — the keys are ${KEYS.join(', ')}`)
    }
  }
  if (cfg && typeof cfg === 'object') configCache.set(cfg, out)
  return out
}

/** A ΔE threshold as printed: one decimal, or as written when that would round it. */
export const deltaELabel = (t) => (Number.isInteger(t * 10) ? t.toFixed(1) : String(t))
const pxLabel = (n) => `${n}px`

// ── colour near matches ───────────────────────────────────────────────────────────────
const paletteCache = new WeakMap()

/** Every palette value `model.paletteNamesByValue` holds, read once per model: the opaque
 *  ones with their Lab, the rest with the reason they are not compared. */
function paletteLab(model) {
  if (paletteCache.has(model)) return paletteCache.get(model)
  const compared = [], skipped = []
  for (const [value, names] of model.paletteNamesByValue ?? []) {
    const c = parseConvertible(value)
    const reason = c.why ?? (c.alpha < 1 ? 'has alpha' : null)
    for (const token of names) {
      if (reason) skipped.push({ token, value, reason })
      else compared.push({ token, value, lab: labOf(c) })
    }
  }
  skipped.sort((a, b) => codeUnit(a.token, b.token))
  const out = { compared, skipped }
  paletteCache.set(model, out)
  return out
}

/** Why a queried colour is not compared, or `null` with its Lab. */
function queryLab(raw, { varRef = false } = {}) {
  if (varRef) return { why: 'it reads a var(), which dna cannot see through' }
  const c = parseConvertible(raw)
  if (c.why) return { why: c.why }
  if (c.alpha < 1) return { why: 'has alpha' }
  return { lab: labOf(c) }
}

/** Issue #539 — the CIE Lab (D65) of a colour, for comparison only: `{ lab }`, or `{ why }` when
 *  it is not compared (a form dna does not convert, or translucent) — the reading `nearColours`
 *  gives a query. The learned engine's tiers measure a used colour against the declared ones
 *  with it (core/learn-tiers.mjs). */
export const colourLab = (raw) => queryLab(raw)

/** The palette tokens within `threshold` ΔE2000 of the colour `raw`:
 *  `{ threshold, compared: true, comparedCount, matches: [{ token, value, deltaE }], more, notCompared }`
 *  (`deltaE` to one decimal) —
 *  at most NEAR_MATCH_CAP matches, nearest first, ties by name; `more` counts the ones
 *  within the threshold past the cap; `notCompared` the palette entries that were not
 *  compared, with the reason. `{ threshold, compared: false, reason }` for a query that is
 *  not compared at all. */
export function nearColours(model, raw, threshold, opts) {
  const q = queryLab(raw, opts)
  if (q.why) return { threshold, compared: false, reason: q.why }
  const { compared, skipped } = paletteLab(model)
  // compared with the threshold unrounded; then ordered, and given, at the one decimal printed,
  // so two tokens printed at the same ΔE are in name order
  const all = compared
    .map((e) => ({ token: e.token, value: e.value, d: deltaE2000(q.lab, e.lab) }))
    .filter((e) => e.d <= threshold)
    .map(({ token, value, d }) => ({ token, value, deltaE: Math.round(d * 10) / 10 }))
    .sort((a, b) => a.deltaE - b.deltaE || codeUnit(a.token, b.token))
  return { threshold, compared: true, comparedCount: compared.length, matches: all.slice(0, NEAR_MATCH_CAP), more: Math.max(0, all.length - NEAR_MATCH_CAP), notCompared: skipped.map(({ token, value, reason }) => ({ token, value, reason })) }
}

/** Issue #367 — the declared roles of a palette token, from the identity's `pairs:` (#285)
 *  and nowhere else: `[{ as: 'fg' | 'bg', fg, bg, use, ratio, status, text }]`. */
export function declaredRoles(identity, token) {
  const c = readContrast(identity)
  if (!c) return []
  const out = []
  for (const p of c.pairs) {
    if (p.fg !== token && p.bg !== token) continue
    const as = p.fg === token ? 'fg' : 'bg'
    const head = as === 'fg' ? `declared as ${p.use} on ${p.bg}` : `declared as the background of ${p.fg} (${p.use})`
    const text = p.status === 'not-checked'
      ? `${head} — contrast not checked (${p.why})`
      : `${head}, ${formatRatio(p)}:1${p.status === 'fail' ? ` — under the ${p.min} it needs` : ''}`
    out.push({ as, fg: p.fg, bg: p.bg, use: p.use, ratio: p.ratio, status: p.status, text })
  }
  return out
}

// ── length near matches ───────────────────────────────────────────────────────────────
/** The steps of a length axis: spacing → `model.spacingScale` (by magnitude), type → every
 *  px a named type token holds. `null` when the identity has none. */
function axisSteps(model, axis) {
  if (axis === 'spacing') return model.spacingScale?.size ? [...model.spacingScale].map(Math.abs) : null
  const px = new Set([...(model.fontNamesByPx?.keys() ?? []), ...(model.fontNameByPx?.keys() ?? [])])
  return px.size ? [...px] : null
}

/** The steps of `axis` within `threshold` px of `px` (spacing by magnitude):
 *  `{ threshold, compared: true, steps: [{ px, tokens, distance }], more }` — nearest first,
 *  ties by the smaller step, at most NEAR_MATCH_CAP; `{ threshold, compared: false, reason }`
 *  when the identity has no steps on the axis. `accept(step)` (findings only) keeps a step
 *  only when the rule that fired would accept it. */
export function nearSteps(model, axis, px, threshold, accept = null) {
  const steps = axisSteps(model, axis)
  if (!steps) return { threshold, compared: false, reason: `the identity has no ${axis} steps` }
  const at = axis === 'spacing' ? Math.abs(px) : px
  const all = [...new Set(steps)]
    .filter((s) => !accept || accept(s))
    // #459 — `distance` is given as the px are printed, and the threshold is applied to it: no
    // float noise (13.1 − 11.1 is 2.0000000000000004, a step exactly 2px away), as `deltaE` is
    // given at the one decimal it is printed at
    .map((s) => ({ px: s, distance: Number(Math.abs(s - at).toFixed(6)) }))
    .filter((s) => s.distance <= threshold && s.distance > 0)
    .sort((a, b) => a.distance - b.distance || a.px - b.px)
    .map((s) => ({ ...s, tokens: tokenHolders(model, axis, s.px) }))
  return { threshold, compared: true, steps: all.slice(0, NEAR_MATCH_CAP), more: Math.max(0, all.length - NEAR_MATCH_CAP) }
}

// ── text ──────────────────────────────────────────────────────────────────────────────
const stepText = (s, n) => `${pxLabel(s.px)}${s.tokens.length ? ` (${s.tokens.map(n).join(', ')})` : ''}`
const moreText = (k) => (k ? ` … and ${k} more` : '')

/** The hint a colour finding carries, or '' — `nearest token: border-info, ΔE 0.9`. */
export function colourHint(model, cfg, raw, n = (x) => x) {
  const r = nearColours(model, raw, readNearMatch(cfg).colorDeltaE)
  if (!r.compared || !r.matches.length) return ''
  const list = r.matches.map((m) => `${n(m.token)}, ΔE ${m.deltaE.toFixed(1)}`).join('; ')
  return `nearest token${r.matches.length + r.more > 1 ? 's' : ''}: ${list}${moreText(r.more)}`
}

/** The hint a spacing or type finding carries, or '' — `nearest spacing step: 12px (spacing-3)`.
 *  `grid` (#459, spacing findings only): `{ label, nearest }` — `nearest(magnitude)` is every value
 *  of the grid the rule that fired uses (a multiple of the grid, labelled `on-grid`; in scale mode
 *  a step of the scale, `on-scale`) that is nearest the one written, that the rule accepts, never
 *  zero. When none of them is a step already named, the hint ends with the smaller, whether it
 *  is nearer than the step named, as near or farther — `nearest spacing step: 6px; nearest
 *  on-grid: 8px`, and `nearest spacing step: 2px; nearest on-grid: 4px` for 3.5px (#472);
 *  otherwise the hint is as it was. */
export function lengthHint(model, cfg, axis, px, accept, n = (x) => x, grid = null) {
  if (px == null) return ''
  const r = nearSteps(model, axis, px, readNearMatch(cfg).lengthPx, accept)
  if (!r.compared || !r.steps.length) return ''
  const base = `nearest ${axis} step${r.steps.length + r.more > 1 ? 's' : ''}: ${r.steps.map((s) => stepText(s, n)).join(', ')}${moreText(r.more)}`
  const at = Math.abs(px)
  const gs = grid ? grid.nearest(at) : []
  if (!gs.length) return base
  if (gs.some((g) => r.steps.some((s) => s.px === g))) return base // already named
  // #472 (founder) — named whether the step is nearer, as near, or farther off: a grid value
  // nearer than the step named is the better answer, never one to leave out
  return `${base}; nearest ${grid.label}: ${pxLabel(gs[0])}`
}

/** #666 — the farthest a colour may be (CIEDE2000) and still be named as "closest". 10 is a clearly
 *  different shade of the same hue family at most (ΔE 2 is the near threshold; around 5 is plain to see
 *  side by side); beyond it the nearest token is a different colour, and naming it invites swapping a
 *  meaning (an error red for a brand blue at ΔE 38) just to pass. Lengths have no such cut: a step is
 *  still the step. */
export const CLOSEST_MAX_DELTA_E = 10

/** #666 — the closest tokens of a value that has none within the threshold, outside it: the same
 *  maths, colours cut at CLOSEST_MAX_DELTA_E. `{ color?, spacing?, type? }` of what was compared; each as its near
 *  answer is (`matches` / `steps`), empty when nothing could be compared. */
export function closestTokens(model, near, raw, px) {
  const out = {}
  if (near.color?.compared && !near.color.matches.length) {
    const c = nearColours(model, raw, CLOSEST_MAX_DELTA_E)
    if (c.matches.length) out.color = { matches: c.matches, more: c.more }
  }
  for (const axis of ['spacing', 'type']) {
    if (px != null && near[axis]?.compared && !near[axis].steps.length) {
      const a = nearSteps(model, axis, px, Infinity)
      if (a.steps.length) out[axis] = { steps: a.steps, more: a.more }
    }
  }
  return out
}

/** #666 — the lines `dna resolve` prints for the closest tokens, marked as outside the threshold. */
export function closestLines(closest, n = (x) => x) {
  const lines = []
  if (closest.color) lines.push(`closest token${closest.color.matches.length + closest.color.more > 1 ? 's' : ''} (not near): ${closest.color.matches.map((m) => `${n(m.token)}, ΔE ${m.deltaE.toFixed(1)}${m.roles?.length ? ` — ${m.roles.map((r) => n(r.text)).join('; ')}` : ''}`).join('; ')}${moreText(closest.color.more)}`)
  for (const axis of ['spacing', 'type']) {
    const a = closest[axis]
    if (a) lines.push(`closest ${axis} step${a.steps.length + a.more > 1 ? 's' : ''} (not near): ${a.steps.map((s) => `${stepText(s, n)} (${pxLabel(s.distance)} away)`).join(', ')}${moreText(a.more)}`)
  }
  return lines
}

/** The lines `dna resolve` prints under a not-a-token answer (indented two spaces). */
export function nearLines(near, n = (x) => x) {
  const lines = []
  if (near.color) {
    const c = near.color
    const t = deltaELabel(c.threshold)
    if (!c.compared) lines.push(`not compared: ${c.reason}`)
    // a "no token" is said only of the tokens compared: with some not compared it is "no
    // compared token", and with none compared there was nothing to measure
    else if (!c.matches.length) lines.push(!c.notCompared.length ? `no token within ΔE ${t}` : c.comparedCount ? `no compared token within ΔE ${t}` : 'no palette token in a form dna compares')
    else {
      lines.push(`nearest token${c.matches.length + c.more > 1 ? 's' : ''} within ΔE ${t} (CIEDE2000):`)
      for (const m of c.matches) lines.push(`  ${n(m.token)}  ΔE ${m.deltaE.toFixed(1)}  (${m.value})${m.roles?.length ? ` — ${m.roles.map((r) => n(r.text)).join('; ')}` : ''}`)
      if (c.more) lines.push(`  … and ${c.more} more within ΔE ${t}`)
    }
    if (c.compared && c.notCompared.length) {
      const shown = c.notCompared.slice(0, SKIP_NAMES).map((s) => `${n(s.token)} (${s.reason})`).join(', ')
      lines.push(`not compared: ${c.notCompared.length} palette token${c.notCompared.length === 1 ? '' : 's'} — ${shown}${moreText(c.notCompared.length - SKIP_NAMES > 0 ? c.notCompared.length - SKIP_NAMES : 0)}`)
    }
  }
  for (const axis of ['spacing', 'type']) {
    const a = near[axis]
    if (!a) continue
    if (!a.compared) lines.push(`not compared on ${axis}: ${a.reason}`)
    else if (!a.steps.length) lines.push(`no ${axis} step within ${pxLabel(a.threshold)}`)
    else lines.push(`nearest ${axis} step${a.steps.length + a.more > 1 ? 's' : ''}: ${a.steps.map((s) => stepText(s, n)).join(', ')}${moreText(a.more)}`)
  }
  return lines
}
