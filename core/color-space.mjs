/**
 * Issue #456 — CIE XYZ (D65) of the colour forms dna stores as strings, FOR COMPARISON ONLY.
 *
 * `oklch()`, `oklab()`, `lch()`, `lab()`, `hwb()`, `color(srgb …)` and `color(display-p3 …)`
 * are converted here so the near-match ΔE2000 (#367, core/near-match.mjs) and declared-pair
 * contrast (#285, core/contrast.mjs) can measure them. Nothing else reads the result. The
 * value stored in the identity, printed in a finding, compared for an exact match or used
 * as a palette family stays the normalised original string (core/color-forms.mjs, "No
 * conversion, no cross-space equivalence"): no hex is ever made from these forms, and an
 * `oklch()` token is still a different VALUE from its hex twin.
 *
 * THE MATHS. CSS Color 4, §9–§10 and its sample code ("Sample code for color conversions"):
 *   oklab / oklch → LMS (cubed) → XYZ D65 with the OKLab matrices;
 *   lab / lch     → XYZ D50 (CIE Lab, κ = 24389/27, ε = 216/24389, the D50 white of CSS
 *                   Color 4), then the Bradford D50 → D65 adaptation of CSS Color 4;
 *   display-p3    → linear (the sRGB transfer function, sign-preserving) → XYZ D65;
 *   srgb          → linear → XYZ D65, for a value outside 0–1 only (below);
 *   hwb           → sRGB exactly (CSS Color 4 §8, `hwbToRgb`).
 * Components as CSS Color 4 reads them: a percentage is the spec's reference range (lab L
 * 100% = 100, a/b 100% = 125; lch C 100% = 150; oklab/oklch L 100% = 1, a/b/C 100% = 0.4;
 * color() 100% = 1), L is clamped to its range and a chroma below 0 to 0, a hue is a number
 * (degrees) or an angle (`deg` `grad` `rad` `turn`), alpha a number or a percentage
 * clamped to 0–1.
 *
 * sRGB FORMS. `hwb()`, and a `color(srgb …)` whose three channels are all within 0–1, ARE
 * sRGB: they come back as `{ rgb }` (channels 0–255, unrounded) like a hex does, and are
 * measured on exactly the path a hex is. So `hwb(0 0% 0%)` and `color(srgb 1 0 0)` are ΔE 0
 * from `#ff0000` and give the same contrast.
 *
 * OUT OF sRGB GAMUT. Everything else comes back as `{ xyz }`, with `rgb` only when the
 * colour is inside sRGB (each channel within half an 8-bit step of 0–1). ΔE and luminance
 * are computed from the XYZ, never from a clipped sRGB value; where an sRGB value would be
 * needed (compositing a translucent foreground, core/contrast.mjs) an out-of-gamut colour is
 * named "out of sRGB gamut" and not computed.
 *
 * NOT CONVERTED, each with a reason (`{ why }`): relative colour syntax, a `none` channel, a
 * `color()` space other than srgb and display-p3 (custom spaces included), comma syntax
 * (these functions have none), a component of the wrong kind (a percentage hue, an angle
 * where a number belongs), an `hwb()` whiteness or blackness outside 0–100%, and a colour
 * whose luminance would be below 0 (not a colour anyone sees). `color-mix()`,
 * `light-dark()` and `var()` never reach here: they are not these functions.
 */
import { isColorForm, isRelativeColorSyntax } from './color-forms.mjs'

const FN_RE = /^(oklch|oklab|lch|lab|hwb|color)\((.*)\)$/

// ── CSS Color 4 matrices and constants ───────────────────────────────────────────────
const D50 = [0.3457 / 0.3585, 1, (1 - 0.3457 - 0.3585) / 0.3585]
const D65 = [0.3127 / 0.3290, 1, (1 - 0.3127 - 0.3290) / 0.3290]
const KAPPA = 24389 / 27
const EPSILON = 216 / 24389
const OKLAB_TO_LMS = [
  [1.0000000000000000, 0.3963377773761749, 0.2158037573099136],
  [1.0000000000000000, -0.1055613458156586, -0.0638541728258133],
  [1.0000000000000000, -0.0894841775298119, -1.2914855480194092],
]
const LMS_TO_XYZ = [
  [1.2268798758459243, -0.5578149944602171, 0.2813910456659647],
  [-0.0405757452148008, 1.1122868032803170, -0.0717110580655164],
  [-0.0763729366746601, -0.4214933324022432, 1.5869240198367816],
]
const D50_TO_D65 = [
  [0.955473421488075, -0.02309845494876471, 0.06325924320057072],
  [-0.0283697093338637, 1.0099953980813041, 0.021041441191917323],
  [0.012314014864481998, -0.020507649298898964, 1.330365926242124],
]
const SRGB_TO_XYZ = [
  [506752 / 1228815, 87881 / 245763, 12673 / 70218],
  [87098 / 409605, 175762 / 245763, 12673 / 175545],
  [7918 / 409605, 87881 / 737289, 1001167 / 1053270],
]
const XYZ_TO_SRGB = [
  [12831 / 3959, -329 / 214, -1974 / 3959],
  [-851781 / 878810, 1648619 / 878810, 36519 / 878810],
  [705 / 12673, -2585 / 12673, 705 / 667],
]
const P3_TO_XYZ = [
  [608311 / 1250200, 189793 / 714400, 198249 / 1000160],
  [35783 / 156275, 247089 / 357200, 198249 / 2500400],
  [0, 32229 / 714400, 5220557 / 5000800],
]
/** How far past 0–1 an sRGB channel may be and still count as inside sRGB: half an 8-bit
 *  step, so a colour whose nearest 8-bit value is a real sRGB colour is in gamut. */
const GAMUT_TOLERANCE = 0.5 / 255

const mul = (m, v) => m.map((row) => row[0] * v[0] + row[1] * v[1] + row[2] * v[2])
const toLinear = (c) => { const a = Math.abs(c); return a <= 0.04045 ? c / 12.92 : Math.sign(c) * ((a + 0.055) / 1.055) ** 2.4 }
const toGamma = (c) => { const a = Math.abs(c); return a > 0.0031308 ? Math.sign(c) * (1.055 * a ** (1 / 2.4) - 0.055) : 12.92 * c }

function labD50ToXyzD65([L, a, b]) {
  const f1 = (L + 16) / 116
  const f0 = a / 500 + f1
  const f2 = f1 - b / 200
  const x = f0 ** 3 > EPSILON ? f0 ** 3 : (116 * f0 - 16) / KAPPA
  const y = L > KAPPA * EPSILON ? ((L + 16) / 116) ** 3 : L / KAPPA
  const z = f2 ** 3 > EPSILON ? f2 ** 3 : (116 * f2 - 16) / KAPPA
  return mul(D50_TO_D65, [x * D50[0], y * D50[1], z * D50[2]])
}
const oklabToXyz = (lab) => mul(LMS_TO_XYZ, mul(OKLAB_TO_LMS, lab).map((c) => c ** 3))
const lchToLab = (L, C, H) => [L, C * Math.cos((H * Math.PI) / 180), C * Math.sin((H * Math.PI) / 180)]

/** CIE Lab (D65, the CSS Color 4 white) of an XYZ D65 colour — the Lab near matching measures. */
export function xyzToLab(xyz) {
  const f = (t) => (t > EPSILON ? Math.cbrt(t) : (KAPPA * t + 16) / 116)
  const [fx, fy, fz] = xyz.map((v, i) => f(v / D65[i]))
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)]
}
/** sRGB (gamma-encoded, 0–1, NOT clipped) of an XYZ D65 colour. */
export const xyzToSrgb = (xyz) => mul(XYZ_TO_SRGB, xyz).map(toGamma)

// ── components ───────────────────────────────────────────────────────────────────────
const NUM = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i
/** A number, or a percentage of `full` (when `full` is given). NaN for anything else. */
function num(t, full) {
  if (NUM.test(t)) return Number(t)
  if (full != null && t.endsWith('%') && NUM.test(t.slice(0, -1))) return (Number(t.slice(0, -1)) / 100) * full
  return NaN
}
const ANGLE_UNITS = { deg: 1, grad: 0.9, rad: 180 / Math.PI, turn: 360 }
/** A hue in degrees: a number or an angle. NaN for a percentage or anything else. */
function hue(t) {
  if (NUM.test(t)) return Number(t)
  const m = /^(.+?)(deg|grad|rad|turn)$/.exec(t)
  return m && NUM.test(m[1]) ? Number(m[1]) * ANGLE_UNITS[m[2]] : NaN
}
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v))

/** The parsed channels of a colour function: `{ chans, alpha }`, or `{ why }`. */
function readArgs(body) {
  const [main, alphaText, extra] = body.split('/').map((p) => p.trim())
  const tokens = main.split(/\s+/).filter(Boolean)
  if (extra != null || alphaText === '') return { bad: true }
  let alpha = 1
  if (alphaText != null) {
    alpha = num(alphaText, 1)
    if (Number.isNaN(alpha)) return { bad: true }
    alpha = clamp(alpha, 0, 1)
  }
  return { tokens, alpha }
}

/**
 * The comparison reading of one colour value (lowercase, trimmed):
 *   `null`                         not one of these functions — the caller reads it as before;
 *   `{ rgb, alpha }`               an sRGB colour (hwb, in-range color(srgb …)), channels 0–255;
 *   `{ xyz, rgb?, alpha, outOfGamut }` XYZ D65; `rgb` (0–255, unclipped) only inside sRGB;
 *   `{ why }`                      one of these functions, not converted, with the reason.
 */
export function convertForComparison(s) {
  const m = FN_RE.exec(s)
  if (!m) return null
  const fn = m[1]
  const name = `${fn}()`
  if (isRelativeColorSyntax(s)) return { why: `${name} is relative colour syntax — a colour computed from another one, which dna does not compare` }
  const generic = { why: `${name} is written as a colour, but not in a form dna converts` }
  if (!isColorForm(s)) return generic
  if (m[2].includes(',')) return { why: `${name} is written with commas, which ${name} does not take — not a form dna converts` }
  if (/(?:^|[\s/])none(?=$|[\s/])/.test(m[2])) return { why: `${name} has a "none" channel (a missing component), which dna does not compare` }
  const a = readArgs(m[2])
  if (a.bad) return generic
  const t = a.tokens
  let xyz
  if (fn === 'color') {
    const space = t[0]
    if (space !== 'srgb' && space !== 'display-p3') return { why: `color(${space} …) is in a colour space dna does not convert (it converts color(srgb …) and color(display-p3 …))` }
    const c = t.slice(1).map((x) => num(x, 1))
    if (c.length !== 3 || c.some(Number.isNaN)) return generic
    if (space === 'srgb' && c.every((v) => v >= 0 && v <= 1)) return { rgb: c.map((v) => v * 255), alpha: a.alpha }
    xyz = mul(space === 'srgb' ? SRGB_TO_XYZ : P3_TO_XYZ, c.map(toLinear))
  } else if (fn === 'hwb') {
    if (t.length !== 3) return generic
    const h = hue(t[0]), w = num(t[1], 100), b = num(t[2], 100)
    if ([h, w, b].some(Number.isNaN)) return generic
    if (w < 0 || w > 100 || b < 0 || b > 100) return { why: `${name} has a whiteness or blackness outside 0–100%, which dna does not compare` }
    return { rgb: hwbToRgb(h, w / 100, b / 100).map((v) => v * 255), alpha: a.alpha }
  } else {
    if (t.length !== 3) return generic
    const ok = fn === 'oklab' || fn === 'oklch'
    const L = clamp(num(t[0], ok ? 1 : 100), 0, ok ? 1 : 100)
    let lab
    if (fn === 'lab' || fn === 'oklab') lab = [L, num(t[1], ok ? 0.4 : 125), num(t[2], ok ? 0.4 : 125)]
    else {
      const C = Math.max(0, num(t[1], ok ? 0.4 : 150)), H = hue(t[2])
      if ([L, C, H].some(Number.isNaN)) return generic
      lab = lchToLab(L, C, H)
    }
    if (lab.some(Number.isNaN)) return generic
    xyz = ok ? oklabToXyz(lab) : labD50ToXyzD65(lab)
  }
  if (!xyz.every(Number.isFinite) || xyz[1] < 0) return { why: `${name} is outside the colours anyone sees (its luminance is below 0), so dna does not compare it` }
  const srgb = xyzToSrgb(xyz)
  const inGamut = srgb.every((v) => v >= -GAMUT_TOLERANCE && v <= 1 + GAMUT_TOLERANCE)
  return { xyz, ...(inGamut ? { rgb: srgb.map((v) => v * 255) } : {}), alpha: a.alpha, outOfGamut: !inGamut }
}

/** CSS Color 4 §8 — hwb → sRGB (0–1). */
function hwbToRgb(h, w, b) {
  if (w + b >= 1) { const g = w / (w + b); return [g, g, g] }
  const hh = ((h % 360) + 360) % 360
  const f = (n) => { const k = (n + hh / 30) % 12; return 0.5 - 0.5 * Math.max(-1, Math.min(k - 3, 9 - k, 1)) }
  return [f(0), f(8), f(4)].map((c) => c * (1 - w - b) + w)
}
