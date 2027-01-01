/**
 * Issue #536 (M3, ADR-0006 §1/§3) — the lookups that say which token a value is: which palette
 * value a colour literal is (`paletteValueOf`), which palette entries hold a colour
 * (`colourHolders`), which tokens hold a length (`tokenHolders`), and the colour comparison key
 * they share (`colorKey`, `canonicalizeColor`). Each takes the token model (core/model.mjs
 * `buildModel`) as a parameter and only reads it.
 *
 * They lived in core/model.mjs; they are here so core/bind.mjs, which resolves a fact's value in
 * the system, can ask them without reaching the model's builder (test/bind-judge.test.mjs).
 * core/model.mjs re-exports every name unchanged. Framework-free: colour and length values only.
 */
import { normColor } from './style-syntax.mjs'
import { canonicalSeparators } from './color-forms.mjs'

/** Issue #275 — the key two colours are COMPARED by: `normColor`, then the separator
 *  spelling folded (`canonicalSeparators`, core/color-forms.mjs), so `rgba(#aabbcc, 0.5)`
 *  and `rgba(#aabbcc,0.5)` are one colour to every palette comparison — `dna check`'s
 *  palette lookup, `dna resolve`, `dna allow color`'s "already legal" test and `dna start`'s
 *  covered-by-the-palette tests. Never printed and never stored: `normColor`'s own result,
 *  which is, keeps its bytes. */
export function colorKey(c) {
  const s = canonicalSeparators(normColor(c))
  return opaqueHexOf(s) ?? s
}

/** Issue #316 — the one place a colour WRITTEN another way is read as its 6-digit hex, for
 *  comparison only (`colorKey`, `canonicalizeColor`). Takes `normColor` text with its
 *  separators folded (`canonicalSeparators`). Equal colours, every one of them opaque:
 *    - an 8-digit hex whose alpha is `ff`, and a 4-digit hex whose alpha is `f`
 *      (`#336699ff`, `#369f` → `#336699`);
 *    - `rgb()` / `rgba()` with three integer channels from 0 to 255, comma or space
 *      separated, and no alpha or an alpha of 1 or more (100% or more):
 *      `rgb(51,102,153)`, `rgb(51 102 153)`, `rgba(51,102,153,1)`, `rgb(51 102 153 / 100%)`.
 *  Nothing translucent is equated: `#33669980`, `rgb(51 102 153 / 50%)` and
 *  `rgba(51,102,153,0.5)` are not `#336699`, and no alpha is rounded to a hex byte. A 4-digit
 *  hex with another alpha is its 8-digit spelling (`#3698` → `#33669988`). A channel that is
 *  not a whole number (`rgb(51.4, 102, 153)`) is not converted — that would round it.
 *  Returns null for anything else. */
const RGB_COMMA_RE = /^rgba?\(([\d.]+),([\d.]+),([\d.]+)(?:,([\d.]+)(%?))?\)$/
const RGB_SPACE_RE = /^rgba?\(([\d.]+) ([\d.]+) ([\d.]+)(?: \/ ([\d.]+)(%?))?\)$/
const rgbParts = (s) => RGB_COMMA_RE.exec(s) ?? RGB_SPACE_RE.exec(s)
function opaqueHexOf(s) {
  const h4 = /^#([0-9a-f])([0-9a-f])([0-9a-f])([0-9a-f])$/.exec(s)
  const hex = h4 ? `#${h4[1]}${h4[1]}${h4[2]}${h4[2]}${h4[3]}${h4[3]}${h4[4]}${h4[4]}` : s
  const h8 = /^(#[0-9a-f]{6})([0-9a-f]{2})$/.exec(hex)
  if (h8) return h8[2] === 'ff' ? h8[1] : h4 ? hex : null
  const m = rgbParts(s)
  if (!m) return null
  if (m[4] !== undefined && !(Number(m[4]) >= (m[5] === '%' ? 100 : 1))) return null
  const chans = [m[1], m[2], m[3]]
  if (!chans.every((c) => /^\d+$/.test(c) && Number(c) <= 255)) return null
  return '#' + chans.map((c) => Number(c).toString(16).padStart(2, '0')).join('')
}

/** Issue #694 — the opaque colour a TRANSLUCENT colour is written from, as `colorKey` writes it
 *  (`#rrggbb`), or null: `rgba(255, 55, 199, 0.1)`, `rgb(255 55 199 / 10%)`, `#ff37c71a`,
 *  `#f3c8`. Null for an opaque colour (its own `colorKey` is that already) and for any other form
 *  (`hsl()`, a name, a channel that is not a whole number from 0 to 255). Comparison only. */
export function translucentBaseKey(c) { return translucentParts(c)?.base ?? null }
/** #694 — `translucentBaseKey`'s colour and its alpha (0 to under 1): `{ base: '#rrggbb', alpha }`, or null. */
export function translucentParts(c) {
  const s = canonicalSeparators(normColor(c))
  const h4 = /^#([0-9a-f])([0-9a-f])([0-9a-f])([0-9a-f])$/.exec(s)
  if (h4) return h4[4] === 'f' ? null : { base: `#${h4[1]}${h4[1]}${h4[2]}${h4[2]}${h4[3]}${h4[3]}`, alpha: parseInt(h4[4] + h4[4], 16) / 255 }
  const h8 = /^(#[0-9a-f]{6})([0-9a-f]{2})$/.exec(s)
  if (h8) return h8[2] === 'ff' ? null : { base: h8[1], alpha: parseInt(h8[2], 16) / 255 }
  const m = rgbParts(s)
  if (!m || m[4] === undefined || Number(m[4]) >= (m[5] === '%' ? 100 : 1)) return null
  const chans = [m[1], m[2], m[3]]
  if (!chans.every((x) => /^\d+$/.test(x) && Number(x) <= 255)) return null
  return { base: '#' + chans.map((x) => Number(x).toString(16).padStart(2, '0')).join(''), alpha: Number(m[4]) / (m[5] === '%' ? 100 : 1) }
}

/** Issue #275 — the palette value (`model.paletteValues`' own spelling) that is the colour
 *  `hex` (an IR item's normalized colour), or null. Exact first, so a project whose literals
 *  are spelled as its palette is answered exactly as before; otherwise by `colorKey`. */
export function paletteValueOf(model, hex) {
  if (hex == null || !model.paletteValues) return null
  if (model.paletteValues.has(hex)) return hex
  return model.paletteValueByKey?.get(colorKey(hex)) ?? null
}

/** The canonical form `dna resolve` compares and prints a colour in: `normColor`'s, with an
 *  opaque colour written another way read as its 6-digit hex (`opaqueHexOf`: an opaque
 *  8-digit hex, comma or space-separated `rgb()`/`rgba()`), so every spelling of one opaque
 *  colour compares equal. Since #316 a translucent `rgba()` keeps its alpha — it used to be
 *  read as its opaque hex — and a fractional channel is not rounded. Lives here (not in
 *  resolve.mjs) so the palette lookup below and the CLI share it without an import cycle.
 *  Returns null for an `rgb()` with a channel over 255. */
export function canonicalizeColor(raw) {
  const s = normColor(raw)
  const sep = canonicalSeparators(s)
  const m = rgbParts(sep)
  if (m && [m[1], m[2], m[3]].some((c) => !Number.isFinite(Number(c)) || Number(c) > 255)) return null
  return opaqueHexOf(sep) ?? s
}

/** #408 — code-unit order: the one order every holder list is in (colour, type, radius, spacing). */
const codeUnitOrder = (a, b) => (a < b ? -1 : a > b ? 1 : 0)

/** #408 — every identity token holding the size `px` on a length axis (`'type'`, `'radius'`,
 *  `'spacing'`): names, sorted by name (code unit) so the order never depends on how the identity
 *  lists its entries, and the same order `colourHolders` uses. ONE function for `dna resolve`,
 *  `dna_resolve` and the `prefer-token-class` / `builtin-type-size` messages, so they cannot name
 *  different sets. Spacing: only what a human or a token file NAMED (an adopted step's own name,
 *  a DTCG spacing token), never the generated `step-<px>` label. A model built by hand with only
 *  the one-name map (`fontNameByPx` …) is read through it. */
export function tokenHolders(model, axis, px) {
  const [many, one] = axis === 'type' ? ['fontNamesByPx', 'fontNameByPx'] : axis === 'radius' ? ['radiusNamesByPx', 'radiusNameByPx'] : ['spacingNamesByPx', 'spacingNameByPx']
  const names = model[many]?.get(px) ?? (model[one]?.get(px) != null ? [model[one].get(px)] : [])
  return [...names].sort(codeUnitOrder)
}

/** #314 — every palette entry holding the colour `raw`: `[{ token, value }]`, sorted by name
 *  (code unit) so the order never depends on how the identity file lists its entries. ONE
 *  function for `dna resolve` and `prefer-token-class`, so they cannot name different sets:
 *  it walks every key of `paletteNamesByValue` and compares canonical colours, so an entry
 *  stored as `rgb(...)` (which `normColor` leaves as its own key) is found like a hex one. */
export function colourHolders(model, raw) {
  const out = []
  if (canonicalizeColor(raw) == null) return out
  // #316 — by `colorKey`, the comparison `paletteValueOf` (`dna check`'s palette lookup) makes,
  // so the holders named are exactly the entries that make the literal legal
  const key = colorKey(raw)
  for (const [val, names] of model.paletteNamesByValue ?? []) {
    if (colorKey(val) === key) for (const token of names) out.push({ token, value: val })
  }
  return out.sort((a, b) => codeUnitOrder(a.token, b.token))
}
