/**
 * Issue #663 — the Tailwind theme's own colours and radius steps, as `dna start` records them: a
 * declared identity entry each, named by its theme key, beside the CSS custom properties and the
 * DTCG tokens. The values come from the two Tailwind system sources and nowhere else
 * (core/source-tailwind-config.mjs reads a Tailwind 3 config's `theme` / `theme.extend` through the
 * guarded loader of #502; core/source-tailwind-theme.mjs reads a Tailwind 4 `@theme` block). This
 * module reads no file and runs nothing: it is handed the model.
 *
 *   - a Tailwind 3 colour (`theme.colors.primary.500: '#4f6ef7'`) → `palette.primary-500`, its value
 *     as written (a modern colour function in the one normalised form, #175). A colour keyword
 *     (`transparent`, `currentColor`) is always known: nothing to record and nothing to name (the
 *     rule of core/ts-theme.mjs). Any other value that is not a colour literal — a `var()`
 *     reference, `hsl(var(--x))`, a function, relative colour syntax — is not recorded and is named
 *     (`notRecorded`), with why;
 *   - a Tailwind 3 radius (`theme.borderRadius.lg: '8px'`) → `scales.radius.lg`; one that is not a
 *     length is the source's `unclassified-value` note, named by `dna start` as before;
 *   - a Tailwind 4 `@theme` radius (`--radius-lg: 0.5rem`) → `scales.radius.lg`. (`@theme` colours
 *     are CSS custom properties and stay the palette entries they always were, `color-x`; `@theme`
 *     type sizes are type tokens of the model, core/model.mjs.)
 * A name the identity cannot hold as a key, or one a CSS custom property or a DTCG token already
 * records on the same axis, is not recorded either and is named. Nothing is dropped unsaid.
 */
import { isColorForm, normalizeColorFn, isRelativeColorSyntax } from './color-forms.mjs'
import { escapeInvisible, THEME_TOKEN_NOTE_RE, HUMAN_NOTE_SEP } from './identity.mjs'
import { varRefNames } from './custom-props.mjs'
import { shownName } from './moved-in.mjs'

/** The colour keywords a theme lists beside its colours (core/ts-theme.mjs `KEYWORD_COLOURS`). */
const KEYWORD_COLOURS = new Set(['transparent', 'currentcolor', 'current', 'inherit', 'initial', 'unset', 'revert', 'none', 'auto'])
/** A name the identity holds as an entry key (a line is split at its first `:`; `#` starts a
 *  comment): letters, digits, `_`, `-` and `.`, not starting with `-` or `.`. Linear. */
const ENTRY_NAME_RE = /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/

/** The generated note of an entry recorded from the theme (registered in core/identity.mjs
 *  `GENERATED_ANNOTATIONS`, so a hand note beside it survives `--force` and it never does). */
export function themeTokenNote(t) {
  // (a carried entry keeps the very note it was written with, as a carried type step does: the
  // run's ⚠ line and `carriedForward` say it was carried, the file is left byte-identical)
  if (t.carried && t.note) return t.note
  return `declared in the Tailwind theme: ${t.key} (${escapeInvisible(String(t.file))})`
}
/** The theme key a generated note names (`theme.colors.primary.500`), or null: the note is no
 *  theme note. Read to carry an entry forward while the config is not loaded. */
export function themeKeyOfNote(note) {
  const m = THEME_TOKEN_NOTE_RE.exec(String(note ?? '').trim())
  return m ? m[1] : null
}

/** Why a theme value is not recorded, as `notRecorded[].reason`: the ℹ line groups by it. */
export const NOT_RECORDED = Object.freeze({
  varReference: 'var-reference', // a `var()` reference (a colour, or a radius such as shadcn's `var(--radius)`)
  notLiteral: 'not-a-literal', // a colour that is not a colour literal (a function, relative colour syntax)
  name: 'unusable-name', // a name the identity cannot hold as an entry key
  taken: 'name-taken', // a name another source already records on the axis
  // #674 — a `var()` reference to a custom property NO token source declares: it is recorded through
  // nothing (team-scenario b2, TL-210: the stylesheet declaring `--brand` was not a token source, and
  // the palette came out empty while the line said "recorded through the custom properties they name")
  varUndeclared: 'var-undeclared',
})
const VAR_REF_RE = /var\(/i
const valueText = (v) => (v == null ? 'a value that is not a string (a function or a number)' : JSON.stringify(v))

/**
 * The theme's entries for `dna start`. `model`: the token model; `taken`: `{ palette, radius }`,
 * Sets of the names a CSS custom property or a DTCG token records on that axis. → `{ palette,
 * radius, notRecorded }`:
 *   - `palette`: `{ name, axis: 'palette', value, resolves, file, key, theme: true }`;
 *   - `radius`: `{ name, axis: 'radius', px, file, key, theme: true }`;
 *   - `notRecorded`: `{ axis, name, key, file, reason, why }`, one per theme value not recorded;
 *     `reason` is one of NOT_RECORDED (the ℹ line groups by it), `why` the sentence for this value.
 */
export function themeDeclaredTokens(model, taken = {}) {
  const palette = [], radius = [], notRecorded = []
  const seen = { palette: new Set(), radius: new Set() }
  const tokens = [
    ...(model.themeConfigTokens ?? []).map((d) => ({ ...d, key: d.key ?? `theme.colors.${d.name}` })),
    ...[...(model.theme4Lengths?.values() ?? [])].filter((d) => d.kind === 'radius').map((d) => ({ ...d, key: `@theme --${d.prop}` })),
  ]
  for (const d of tokens) {
    const axis = d.kind === 'color' ? 'palette' : 'radius'
    const skip = (reason, why) => notRecorded.push({ axis, name: d.name, key: d.key, file: d.file, reason, why })
    const varRef = (raw) => {
      // #674 — which referenced properties no token source declares (`model.propDefinitions`)
      const missing = [...new Set(varRefNames(String(raw ?? '')))].filter((n) => model.propDefinitions && !model.propDefinitions.has(n))
      if (missing.length) return notRecorded.push({ axis, name: d.name, key: d.key, file: d.file, reason: NOT_RECORDED.varUndeclared, props: missing, why: `its value ${valueText(raw)} names ${missing.map((n) => `--${shownName(n)}`).join(', ')}, which no token source declares, so nothing records it — add the stylesheet that declares ${missing.length === 1 ? 'it' : 'them'} to "tokenSources", then run \`dna start --force\`` })
      skip(NOT_RECORDED.varReference, `its value ${valueText(raw)} is a reference to a custom property, recorded as that property's own entry when a token source declares it`)
    }
    const badName = () => skip(NOT_RECORDED.name, 'its name is not one the identity can hold as an entry key (letters, digits, _, - and .)')
    if (!d.name) continue // `DEFAULT` at the top of `theme.colors` names no colour (no class either)
    if (axis === 'palette') {
      const raw = typeof d.value === 'string' ? d.value.trim() : null
      if (raw != null && KEYWORD_COLOURS.has(raw.toLowerCase())) continue
      if (raw != null && VAR_REF_RE.test(raw)) { varRef(raw); continue }
      if (raw == null || isRelativeColorSyntax(raw) || !isColorForm(raw)) { skip(NOT_RECORDED.notLiteral, `its value ${valueText(raw)} is not a colour literal dna records`); continue }
      if (!ENTRY_NAME_RE.test(d.name)) { badName(); continue }
      if (taken.palette?.has(d.name)) { skip(NOT_RECORDED.taken, 'the name is already a palette entry declared by a CSS custom property or a DTCG token, which is the one recorded'); continue }
      if (seen.palette.has(d.name)) continue
      seen.palette.add(d.name)
      const value = normalizeColorFn(raw) ?? raw
      palette.push({ name: d.name, axis, value, resolves: value, file: d.file, key: d.key, theme: true })
    } else {
      // a radius written as a `var()` reference (shadcn: `var(--radius)`, `calc(var(--radius) - 2px)`):
      // read by the config source as `px: null, value` (core/source-tailwind-config.mjs)
      if (d.px == null) { varRef(d.value); continue }
      if (!ENTRY_NAME_RE.test(d.name)) { badName(); continue }
      if (taken.radius?.has(d.name)) { skip(NOT_RECORDED.taken, 'the name is already a radius entry declared by a DTCG token, which is the one recorded'); continue }
      if (seen.radius.has(d.name)) { skip(NOT_RECORDED.taken, `the name is also declared by ${radius.find((r) => r.name === d.name)?.key}, which is the one recorded`); continue }
      seen.radius.add(d.name)
      radius.push({ name: d.name, axis, px: d.px, file: d.file, key: d.key, theme: true })
    }
  }
  return { palette, radius, notRecorded }
}

/** Issue #663 — while the theme config did not load (or its `colors` / `borderRadius` section was
 *  not read), the theme entries the previous identity recorded on that axis are CARRIED FORWARD,
 *  as #253 carries the type steps: "not read" is not "declares nothing". An entry is the theme's
 *  when its generated note says so (`themeTokenNote`) and its `from` is `code` (an adopted or
 *  seed-stamped entry survives on its own). → records shaped as `themeDeclaredTokens`' with
 *  `carried: true`. `identity`: `cfg.identity`; `file`: the config's root-relative name. */
export function carriedThemeTokens(identity, axis, file) {
  if (!identity) return []
  const out = []
  const entries = axis === 'palette' ? identity.palette : identity.radiusEntries
  const prefix = axis === 'palette' ? 'palette.' : 'scales.radius.'
  for (const [name, entry] of Object.entries(entries ?? {})) {
    const e = typeof entry === 'string' ? { value: entry } : entry
    if (e?.value == null || (e.from != null && e.from !== 'code')) continue
    // the note as written (a config renamed since keeps the file the entry was read from)
    const written = String(identity.annotations?.[prefix + name] ?? '').split(HUMAN_NOTE_SEP).map((s) => s.trim()).find((s) => themeKeyOfNote(s))
    const key = written ? themeKeyOfNote(written) : null
    if (!key || !key.startsWith('theme.')) continue
    if (axis === 'palette') out.push({ name, axis, value: String(e.value), resolves: String(e.value), file, key, note: written, theme: true, carried: true })
    else {
      const px = Number(e.value)
      if (Number.isFinite(px)) out.push({ name, axis, px, file, key, note: written, theme: true, carried: true })
    }
  }
  return out
}
