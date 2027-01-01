/**
 * Contrast pairs (#285) — the text/background pairs an identity says are meant to be read
 * together, and whether each one clears WCAG 2.x AA.
 *
 * The identity's top-level `pairs:` block is written by hand; dna never infers a pair from
 * token names (a wrong guess is a false warning, and one of those gets a check switched
 * off) and never writes one. Each entry is a flow map:
 *
 *   - { fg: ink, bg: paper, use: text }                 # fg, bg: names in `palette`
 *   - { fg: muted, bg: paper, use: text, min: 3.5, reason: "decorative caption" }
 *
 * `use` is `text` (4.5), `large-text` (3) or `ui` (3). `min` replaces the threshold; one
 * below the standard needs a `reason`, or it is named as a problem (and still applied).
 * `dna start --force` writes the block back as typed (`pairsKeyLine` / `pairsLines`,
 * core/identity.mjs); this module only reads it. `dna doctor` is the one reader.
 *
 * COMPUTATION. WCAG 2.x relative luminance (sRGB linearised, `<= 0.03928` branch) and
 * ratio `(L1 + 0.05) / (L2 + 0.05)`, compared UNROUNDED with the threshold; rounding is
 * for display only. Hex (3, 4, 6, 8 digits), `rgb()`/`rgba()`, `hsl()`/`hsla()` are read
 * as before — by core/health.mjs (`colorLevel`) and core/model.mjs (`normColor`), which
 * reduce each channel to 8 bits — and so are the sRGB forms `hwb()` and an in-range
 * `color(srgb …)` (#456, unrounded). `oklch()`, `oklab()`, `lch()`, `lab()` and
 * `color(display-p3 …)` (#456) are converted to CIE XYZ D65 FOR COMPARISON ONLY
 * (core/color-space.mjs), and their luminance is the XYZ Y — never that of a clipped sRGB
 * value. A translucent foreground over an opaque background is composited first
 * (`a·fg + (1−a)·bg` per channel, in sRGB); when either side is out of sRGB gamut there is
 * no sRGB value to composite, so the pair is not checked and the colour is named "out of
 * sRGB gamut". NOT CHECKED, with the reason, never guessed: a name that is not in the
 * palette, a value that is not a colour, a form dna does not convert (`color-mix()`,
 * `light-dark()`, `var()`, relative colours, a `none` channel, a `color()` space other
 * than srgb and display-p3 …), and a translucent background (what shows behind it is not
 * known).
 *
 * → `readContrast(identity)`: `null` without a `pairs` block, else
 *   `{ pairs: [{ fg, bg, use, min, standard, reason, fgValue, bgValue, ratio, composited,
 *      status: 'pass' | 'fail' | 'not-checked', why }], problems: [string], counts }`
 *   Entries with a problem that leaves no pair to check (no `fg`, an unknown `use` …) are
 *   in `problems` only.
 */
import { splitLineComment, flowSegments } from './identity.mjs'
import { colorLevel } from './health.mjs'
import { looksLikeColorValue, isNamedColor } from './color-forms.mjs'
import { convertForComparison } from './color-space.mjs'

const GAMUT_COMPOSITE = 'is out of sRGB gamut, and a translucent foreground is composited in sRGB'

/** WCAG 2.x AA, by `use`. */
export const CONTRAST_THRESHOLDS = { text: 4.5, 'large-text': 3, ui: 3 }
const KEYS = new Set(['fg', 'bg', 'use', 'min', 'reason'])
const SHAPE = 'write each pair as "- { fg: <palette name>, bg: <palette name>, use: text | large-text | ui }"'

// ── colour maths ──────────────────────────────────────────────────────────────────────
const lin = (c) => { const v = c / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4 }
export const luminance = ([r, g, b]) => 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
/** The contrast ratio of two opaque sRGB colours (channels 0–255), unrounded. */
export function contrastRatio(a, b) {
  return ratioOf(luminance(a), luminance(b))
}
const ratioOf = (l1, l2) => { const [hi, lo] = [l1, l2].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05) }
/** #456 — the relative luminance of a `parseConvertible` result: CIE Y (D65) when it carries
 *  XYZ, the WCAG 2.x sRGB formula when it is an sRGB colour. */
const luminanceOf = (c) => (c.xyz ? c.xyz[1] : luminance(c.rgb))

/** How a palette value is measured, else `{ why }`:
 *    `{ rgb: [r, g, b], alpha }`            hex, `rgb()`, `hsl()` (8-bit channels), and the sRGB forms
 *                                           `hwb()` / in-range `color(srgb …)` (unrounded, #456);
 *    `{ xyz, rgb?, alpha, outOfGamut }`     `oklch()`, `oklab()`, `lch()`, `lab()`, other
 *                                           `color(srgb …)` and `color(display-p3 …)` (#456): CIE XYZ
 *                                           D65, with `rgb` only inside sRGB (core/color-space.mjs).
 *  For comparison only: nothing stored or printed is made from it. */
export function parseConvertible(value) {
  const s = String(value).trim().toLowerCase()
  const chans = (hex) => [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16))
  // a hex alpha is read exactly here (`colorLevel` rounds it to two decimals for its own use)
  const long = /^#([0-9a-f]{6})([0-9a-f]{2})$/.exec(s)
  if (long) return { rgb: chans(long[1]), alpha: parseInt(long[2], 16) / 255 }
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])([0-9a-f])$/.exec(s)
  if (short) return { rgb: chans(`${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}`), alpha: parseInt(short[4] + short[4], 16) / 255 }
  const lv = colorLevel(s)
  if (lv && /^#[0-9a-f]{6}$/.test(lv.color)) return { rgb: chans(lv.color.slice(1)), alpha: lv.alpha }
  // #456 — oklch/oklab/lch/lab/hwb/color(): CIE XYZ for comparison only (core/color-space.mjs);
  // anything else falls through to the readings below, unchanged
  const conv = convertForComparison(s)
  if (conv) return conv
  const fn = /^([a-z][a-z0-9-]*)\(/.exec(s)
  if (lv) return { why: `${fn ? `${fn[1]}()` : 'the value'} is a colour dna does not convert to sRGB` }
  if (isNamedColor(s) || s === 'transparent' || s === 'currentcolor') return { why: `${s} is a named colour, which dna does not convert` }
  if (looksLikeColorValue(s)) return { why: `${fn ? `${fn[1]}()` : 'the value'} is written as a colour, but not in a form dna converts (hex, rgb(), hsl())` }
  return { why: fn ? `${fn[1]}() is not a colour value dna reads` : 'the value is not a colour' }
}

// ── reading the block ─────────────────────────────────────────────────────────────────
const short = (t) => (t.length > 60 ? `${t.slice(0, 57)}…` : t)

/** The block's entries as text: `{ items: [string], problems }`. */
function blockItems(identity) {
  const problems = []
  const items = []
  const inline = splitLineComment(identity.pairsKeyLine).code.slice(identity.pairsKeyLine.indexOf(':') + 1).trim()
  if (inline && !/^\[\s*\]$/.test(inline)) { problems.push(`"pairs: ${short(inline)}" is not a list of pairs — it holds none; ${SHAPE}`); return { items, problems } }
  let bad = 0
  for (const raw of identity.pairsLines) {
    const t = splitLineComment(raw).code.trim()
    if (!t) continue
    if (t.startsWith('-')) { items.push(t.slice(1).trim()); continue }
    // a line under an item that continues it (a flow map written over several lines)
    const last = items[items.length - 1]
    if (last != null && last.startsWith('{') && !last.includes('}')) { items[items.length - 1] += ` ${t}`; continue }
    if (!bad++) problems.push(`"pairs" is not a list — ${JSON.stringify(short(t))} is not a "- " item, so it is read as no pair; ${SHAPE}`)
  }
  return { items, problems }
}

function readEntry(text, at) {
  const name = `"pairs" entry ${at}`
  const w = text.startsWith('{') ? flowSegments(text) : null
  if (!w || !w.closed) return { problem: `${name} (${JSON.stringify(short(text))}) is not a { … } mapping — it is not checked; ${SHAPE}` }
  const notes = []
  if (w.after) notes.push(`${name} has text after its closing brace (${JSON.stringify(short(w.after))}), which nothing reads`)
  const f = {}
  for (const seg of w.segs) {
    if (seg.key == null) { if (seg.text) notes.push(`${name} has a part that is not "key: value" (${JSON.stringify(short(seg.text))}) — it does nothing`); continue }
    if (!KEYS.has(seg.key)) { notes.push(`${name} has an unknown key "${seg.key}" — it does nothing (the keys are ${[...KEYS].join(', ')})`); continue }
    if (seg.key in f) notes.push(`${name} writes "${seg.key}" twice — the last one is read`)
    f[seg.key] = seg.value.trim()
  }
  const label = f.fg && f.bg ? `"pairs" entry ${at} (${f.fg} on ${f.bg})` : name
  const missing = ['fg', 'bg', 'use'].filter((k) => !f[k])
  if (missing.length) return { notes, problem: `${label} has no ${missing.map((k) => `"${k}"`).join(' or ')} — it is not checked; ${SHAPE}` }
  if (!Object.hasOwn(CONTRAST_THRESHOLDS, f.use)) return { notes, problem: `${label} has use ${JSON.stringify(f.use)}, which is not one of ${Object.keys(CONTRAST_THRESHOLDS).join(', ')} — it is not checked` }
  const standard = CONTRAST_THRESHOLDS[f.use]
  let min = standard
  if (f.min != null && f.min !== '') {
    const n = /^[+-]?(\d+(?:\.\d*)?|\.\d+)$/.test(f.min) ? Number(f.min) : NaN
    if (!(n > 0) || !Number.isFinite(n)) notes.push(`${label} has min ${JSON.stringify(f.min)}, which is not a number above 0 — the standard ${standard} is used`)
    else {
      min = n
      if (n < standard && !f.reason) notes.push(`${label} sets min ${n}, below the ${standard} that "${f.use}" needs, with no "reason" — it is applied, but say why the owner accepts it (add reason: "…")`)
    }
  } else if (f.min === '') notes.push(`${label} has an empty min — the standard ${standard} is used`)
  return { notes, pair: { fg: f.fg, bg: f.bg, use: f.use, min, standard, reason: f.reason || null } }
}

/** The contrast reading of an identity (module comment). `null` without a `pairs` block. */
export function readContrast(identity) {
  if (identity?.pairsKeyLine == null) return null
  const { items, problems } = blockItems(identity)
  const rep = identity.pairsRepeated ?? []
  if (rep.length) problems.push(`"pairs:" is written again on line ${rep[0].line} — that key ${rep.length > 1 ? 'and the lines under it are' : 'is'} read by nobody, so ${rep.length > 1 ? 'the pairs there are' : 'a pair on it is'} not checked (${rep.map((r) => `line ${r.line}: ${JSON.stringify(short(r.text.trim()))}`).join('; ')}); ${rep.length > 1 ? 'put them under the first "pairs:"' : 'delete it, or put its pairs under the first "pairs:"'}`)
  const lost = identity.pairsUnread ?? []
  if (lost.length) problems.push(`${lost.length} line${lost.length === 1 ? '' : 's'} after "pairs:" ${lost.length === 1 ? 'was' : 'were'} not read as pairs, so any pair on ${lost.length === 1 ? 'it is' : 'them is'} not checked (${lost.map((r) => `line ${r.line}: ${JSON.stringify(short(r.text.trim()))}`).join('; ')}); every pair is a "- { fg, bg, use }" line, and the block ends at the next top-level key`)
  const pairs = []
  items.forEach((text, i) => {
    const r = readEntry(text, i + 1)
    problems.push(...(r.notes ?? []))
    if (r.problem) { problems.push(r.problem); return }
    pairs.push(check(r.pair, identity.palette ?? {}))
  })
  const counts = { total: pairs.length, pass: 0, fail: 0, 'not-checked': 0 }
  for (const p of pairs) counts[p.status]++
  return { pairs, problems, counts }
}

function check(p, palette) {
  const out = { ...p, fgValue: null, bgValue: null, ratio: null, composited: false, status: 'not-checked', why: null }
  const why = []
  const side = (name, which) => {
    const e = palette[name]
    if (!e) { why.push(`${which} "${name}" is not in the palette`); return null }
    out[`${which}Value`] = String(e.value)
    const c = parseConvertible(e.value)
    if (c.why) { why.push(`${which} "${name}" (${e.value}): ${c.why}`); return null }
    return c
  }
  const fg = side(p.fg, 'fg'), bg = side(p.bg, 'bg')
  if (fg && bg && bg.alpha < 1) why.push(`bg "${p.bg}" (${out.bgValue}) is translucent — what shows behind it is not known`)
  // #456 — a translucent foreground is composited in sRGB, so both sides need an sRGB value:
  // a colour outside sRGB has none (it is never clipped to one), and the pair is not checked
  if (fg && bg && bg.alpha >= 1 && fg.alpha < 1) {
    for (const [c, which, name, value] of [[fg, 'fg', p.fg, out.fgValue], [bg, 'bg', p.bg, out.bgValue]]) {
      if (!c.rgb) why.push(`${which} "${name}" (${value}) ${GAMUT_COMPOSITE} — the colour shown is not known`)
    }
  }
  if (why.length) return { ...out, why: why.join('; ') }
  let fgL
  if (fg.alpha < 1) { fgL = luminance(fg.rgb.map((c, i) => fg.alpha * c + (1 - fg.alpha) * bg.rgb[i])); out.composited = true } else fgL = luminanceOf(fg)
  out.ratio = ratioOf(fgL, luminanceOf(bg))
  out.status = out.ratio >= p.min ? 'pass' : 'fail'
  // #467 — an opaque pair with a colour outside sRGB is measured from XYZ Y (unchanged); the
  // field exists ONLY then, so a pair of hex/rgb()/hsl() colours serialises as it always did
  const gamut = [['fg', fg], ['bg', bg]].filter(([, c]) => c.outOfGamut).map(([w]) => w)
  if (gamut.length) out.outOfGamut = gamut
  return out
}

/** #467 — is this pair NOT CHECKED for a reason that only exists since the colour forms of
 *  #456: a side written as oklch()/oklab()/lch()/lab()/hwb()/color() that dna does not
 *  convert (relative syntax, a `none` channel, an unconverted `color()` space, commas, a
 *  malformed component …), or a side out of sRGB gamut under a translucent foreground.
 *  Derived from the pair's own values, so it is the same for JSON and text. */
export function notCheckedForNewForm(p) {
  if (p.status !== 'not-checked') return false
  if (typeof p.why === 'string' && p.why.includes(GAMUT_COMPOSITE)) return true
  return [p.fgValue, p.bgValue].some((v) => v != null && convertForComparison(String(v).trim().toLowerCase())?.why)
}

/** A ratio for a person to read: two decimals — and more when two decimals would print the
 *  threshold itself for a pair that is under it. */
export function formatRatio(p) {
  const two = p.ratio.toFixed(2)
  return p.status === 'fail' && Number(two) >= p.min ? p.ratio.toFixed(4) : two
}
