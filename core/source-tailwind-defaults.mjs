/**
 * Issue #537 (M3, ADR-0006 §1) — Tailwind's DEFAULT theme, as values the Tailwind system sources
 * declare (core/source-tailwind-config.mjs for Tailwind 3, core/source-tailwind-theme.mjs for
 * Tailwind 4). Learned engine only: `buildModel` asks for them (`opts.defaults`) only when the
 * engine is `learned`, so the old engine never sees them and its output is unchanged.
 *
 * Each value is a `declared` entry `{ kind, name, px?, source: 'tailwind-default' }`, by the name a
 * class gives it (`p-0.5` → spacing `0.5`, `text-sm` → fontSize `sm`, `bg-slate-500` → color
 * `slate-500`). The core reads them by kind and name (`model.declaredValues`, core/model.mjs) and
 * never knows they came from Tailwind; `source` says so to anyone who asks.
 *
 * An axis the project overrides declares no default: Tailwind 3 `theme.X` (not `theme.extend.X`)
 * replaces the axis, `presets: []` drops the whole default theme; Tailwind 4 `--*: initial` and
 * `--<namespace>-*: initial` reset it, and a `--spacing` other than the default changes what every
 * spacing number means. Line heights, radius and the rest are not declared: no rule judges a named
 * class of them against a built-in table.
 *
 * Lengths are written as Tailwind writes them (rem) and read through `toPx`, the one place a rem
 * becomes px (core/style-syntax.mjs).
 *
 * Issue #598 — Tailwind 4 spacing: the scale allows every multiple of 0.25, but only the steps
 * Tailwind names are DECLARED: Tailwind 3's names (`0.5` to `3.5` among them) and every whole
 * number (a multiple of the 4px base). Every other quarter step (`3.25`, `4.5`, `9.5`, `12.25`) is
 * a step the scale allows without naming it: `permitted`. A permitted step is not declared, so its
 * class, and an arbitrary `[Npx]` of the same length, is judged against the named steps (a near
 * miss of the step it is within 2px of). The project can still make it legal: by use (a
 * convention, core/learn-tiers.mjs — a permitted value used often enough is one even within the
 * near-miss distance of a declared step) or with `dna allow spacing <px>`. Tailwind 3 never had
 * such steps, so nothing there changes.
 */
import { toPx } from './style-syntax.mjs'

export const TAILWIND_DEFAULT = 'tailwind-default'

/** Tailwind 3's default `theme.spacing` (also every step Tailwind 4 had by name in 3). */
const SPACING_3 = [
  ['px', '1px'], ['0', '0px'], ['0.5', '0.125rem'], ['1', '0.25rem'], ['1.5', '0.375rem'], ['2', '0.5rem'],
  ['2.5', '0.625rem'], ['3', '0.75rem'], ['3.5', '0.875rem'], ['4', '1rem'], ['5', '1.25rem'], ['6', '1.5rem'],
  ['7', '1.75rem'], ['8', '2rem'], ['9', '2.25rem'], ['10', '2.5rem'], ['11', '2.75rem'], ['12', '3rem'],
  ['14', '3.5rem'], ['16', '4rem'], ['20', '5rem'], ['24', '6rem'], ['28', '7rem'], ['32', '8rem'],
  ['36', '9rem'], ['40', '10rem'], ['44', '11rem'], ['48', '12rem'], ['52', '13rem'], ['56', '14rem'],
  ['60', '15rem'], ['64', '16rem'], ['72', '18rem'], ['80', '20rem'], ['96', '24rem'],
]

/** Tailwind 4's spacing: `--spacing` (0.25rem) times any multiple of 0.25, up to 96 (the range
 *  Tailwind 3 named; a larger one is not read as a default). #598 — a step Tailwind names (a
 *  Tailwind 3 name, or a whole number) is declared; any other quarter step is `permitted` (third
 *  field), see above. */
const SPACING_4_BASE = '0.25rem'
const NAMED_3 = new Set(SPACING_3.map(([n]) => n))
function spacing4() {
  const out = [['px', '1px']]
  for (let q = 0; q <= 96 * 4; q++) {
    const name = String(q / 4)
    out.push([name, `${q / 16}rem`, ...(q % 4 === 0 || NAMED_3.has(name) ? [] : [true])])
  }
  return out
}

/** Tailwind 3 and 4's default font sizes (the line height that comes with each is not read). */
const FONT_SIZE = [
  ['xs', '0.75rem'], ['sm', '0.875rem'], ['base', '1rem'], ['lg', '1.125rem'], ['xl', '1.25rem'],
  ['2xl', '1.5rem'], ['3xl', '1.875rem'], ['4xl', '2.25rem'], ['5xl', '3rem'], ['6xl', '3.75rem'],
  ['7xl', '4.5rem'], ['8xl', '6rem'], ['9xl', '8rem'],
]

/** Tailwind 3 and 4's default palette, by name (the colour carries its name only, as a theme
 *  colour of the config does). */
const FAMILIES = 'slate gray zinc neutral stone red orange amber yellow lime green emerald teal cyan sky blue indigo violet purple fuchsia pink rose'.split(' ')
const SHADES = ['50', '100', '200', '300', '400', '500', '600', '700', '800', '900', '950']
const COLOURS = [...FAMILIES.flatMap((f) => SHADES.map((s) => `${f}-${s}`)), 'white', 'black']

/** The axes a default is declared on, by the name each has in Tailwind 3's `theme` and in
 *  Tailwind 4's `@theme` namespaces. */
export const DEFAULT_AXES = Object.freeze([
  { kind: 'spacing', theme3: 'spacing', namespace4: 'spacing' },
  { kind: 'fontSize', theme3: 'fontSize', namespace4: 'text' },
  { kind: 'color', theme3: 'colors', namespace4: 'color' },
])

const entry = (kind, name, value, permitted) => ({ kind, name, ...(value != null ? { px: toPx(value) } : {}), source: TAILWIND_DEFAULT, ...(permitted ? { permitted: true } : {}) })

/** The default entries of one axis (`kind`), for Tailwind `major` 3 or 4, leaving out the names in
 *  `skip` (a name the project declares itself is its own entry, not the default's). An entry with
 *  `permitted: true` (#598, Tailwind 4 spacing only) is a step the scale allows but does not name:
 *  core/model.mjs reads it into `permittedValues`, never `declaredValues`. */
export function tailwindDefaults(kind, major, skip = new Set()) {
  const rows = kind === 'spacing' ? (major === 4 ? spacing4() : SPACING_3)
    : kind === 'fontSize' ? FONT_SIZE
    : COLOURS.map((n) => [n, null])
  return rows.filter(([n]) => !skip.has(n)).map(([n, v, permitted]) => entry(kind, n, v, permitted))
}

/** Whether a Tailwind 4 `--spacing` value is the default base (so the default numbers hold). */
export const isDefaultSpacingBase = (value) => toPx(String(value).trim()) === toPx(SPACING_4_BASE)
