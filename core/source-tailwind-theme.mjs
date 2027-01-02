/**
 * Issue #520 (M2-3, ADR-0006 §1) — Tailwind 4 `@theme` as a SYSTEM SOURCE: the theme colours a
 * top-level `@theme` block of a token source declares (#469) and its bridges (#478)
 * (core/system-sources.mjs has the contract and the registry). It reads no file of its own: the
 * definitions are the CSS custom properties source's, loaded before it in the registry, so a
 * stylesheet is read and parsed once and a file it could not read is named once.
 *
 * `THEME_COLOR_PREFIX`, `isThemeBlock` and `isThemeLinkTo` moved here from core/model.mjs
 * unchanged; model.mjs re-exports them (`dna --fix` reads the chain with them).
 */
import { wholeVarRefName, varRefNames } from './custom-props.mjs'
import { definitionsByName } from './source-css-props.mjs'
import { DEFAULT_AXES, tailwindDefaults, isDefaultSpacingBase } from './source-tailwind-defaults.mjs'
import { declaredLengthReader } from './calc-length.mjs'
import { darkModeVariant, readTokenScopes } from './token-scopes.mjs'
import { fontStack } from './fonts.mjs'

/** Issue #469 — the custom-property prefix of a Tailwind 4 theme colour (`--color-x`). */
export const THEME_COLOR_PREFIX = 'color-'
/** Issue #469 — whether a definition (`segments`, `declContextSegments`) sits directly inside a
 *  TOP-LEVEL `@theme` block — `@theme`, `@theme inline`, `@theme static`, …. Tailwind 4 also
 *  accepts an `@theme` nested in `@layer` or `@media` (4.1.7 does); dna does not map one, and the
 *  README names it among what is not mapped. */
export function isThemeBlock(segments) {
  return Array.isArray(segments) && segments.length === 1 && /^@theme(?:\s|$)/.test(segments[0])
}
/** Issue #469 — whether a definition of the theme colour `--color-x` is exactly `var(--x)` (no
 *  fallback): the link of the shadcn Tailwind 4 chain `:root { --x: … }` + `@theme inline
 *  { --color-x: var(--x) }`. (The definition must also sit in `@theme`: `isThemeBlock`.) */
export const isThemeLinkTo = (def, stem) => !def.interpolated && !String(def.value).includes(',') && wholeVarRefName(def.value) === stem

/** Issue #520 — the Tailwind 4 `@theme` system source (contract: core/system-sources.mjs).
 *  `opts.loaded`: the results loaded so far, by source id; this one reads the definitions of
 *  `css-custom-properties`. → `{ declared, modes, notes, outcome }`:
 *    - `declared`: one `{ kind: 'color', name, stem, file, line, bridge }` per custom property
 *      `--color-x` with a definition directly inside a top-level `@theme` block, in the order
 *      the names are first declared: `name` the token (`color-x`), `stem` the class stem
 *      Tailwind 4 makes utilities of (`x`: `bg-x`), `file`/`line` its first `@theme`
 *      definition, `bridge` true when an `@theme` definition of it is exactly `var(--x)` (#478).
 *      #663 — and one `{ kind: 'fontSize' | 'radius', name, prop, px, file, line }` per `--text-<key>`
 *      / `--radius-<key>` length defined there (the theme key is the name), a constant `calc()` read
 *      as the length it is (#3, core/calc-length.mjs), and one `{ kind: 'fontFamily', name, prop,
 *      stack, file, line }` per `--font-<key>` font list (#3: the class is `font-<key>`). `--spacing-*`
 *      is not mapped here: its name routes it (core/token-axes.mjs);
 *    - `modes`, `notes`: empty — the `@custom-variant dark` at-rules and an unread stylesheet
 *      are the CSS source's;
 *    - `outcome`: `{ referencedApartFromBridges }` — the names a definition other than a
 *      bridge's own `@theme` ones refers to (a `--x` only its bridge refers to is no primitive,
 *      #478); empty without a bridge.
 *  Issue #537 — with `opts.defaults` (the learned engine's model only) a token source that imports
 *  Tailwind 4 (`@import "tailwindcss"`) also detects, and `declared` also holds Tailwind 4's default
 *  spacing, font sizes and palette on each namespace `@theme` does not reset, and the type sizes
 *  `@theme` declares itself (`theme4Defaults`), each with a `source`. Not when a theme config was
 *  found: the config source declares the defaults then. */
export const TAILWIND_THEME = Object.freeze({
  id: 'tailwind-theme',
  detect: (root, { loaded, defaults = false } = {}) => (loaded?.get('css-custom-properties')?.declared ?? []).some((d) => isThemeBlock(d.segments)) || (defaults && importsTailwindTheme(loaded)),
  load(root, { cfg, loaded, defaults = false } = {}) {
    const css = loaded?.get('css-custom-properties')
    const propDefs = definitionsByName(css?.declared ?? [])
    const pxOf = declaredLengthReader(propDefs, readTokenScopes(cfg).prefer, darkModeVariant(loaded?.get('tailwind-config')?.outcome ?? null, css?.modes ?? []))
    const declared = []
    for (const [name, defs] of propDefs) {
      if (!name.startsWith(THEME_COLOR_PREFIX) || name.length <= THEME_COLOR_PREFIX.length) continue
      const first = defs.find((def) => isThemeBlock(def.segments))
      if (!first) continue
      const stem = name.slice(THEME_COLOR_PREFIX.length)
      declared.push({ kind: 'color', name, stem, file: first.file, line: first.line, bridge: defs.some((def) => isThemeBlock(def.segments) && isThemeLinkTo(def, stem)) })
    }
    // #663 — the type sizes and radius steps a top-level `@theme` declares (`--text-sm: 14px`,
    // `--radius-lg: 0.5rem`): `{ kind: 'fontSize' | 'radius', name, prop, px, file, line }`, `name` the
    // theme key (`sm`, `lg`: the class is `text-sm`, `rounded-lg`), `prop` the custom property. The
    // last `@theme` definition is read, as Tailwind reads it; `--text-sm--line-height` is no size. A
    // definition that is not a length is left to the CSS source, which names it as before, and so is
    // one that is only a `var()`: what it leads to is the token.
    for (const [name, defs] of propDefs) {
      const ns = THEME_LENGTHS.find((l) => name.startsWith(l.prefix) && name.length > l.prefix.length)
      if (!ns || name.includes('--')) continue
      const def = defs.filter((d) => isThemeBlock(d.segments)).at(-1)
      const px = def && !def.interpolated && wholeVarRefName(def.value) == null ? pxOf(name, def.value) : null
      if (px == null) continue
      declared.push({ kind: ns.kind, name: name.slice(ns.prefix.length), prop: name, px, file: def.file, line: def.line })
    }
    // #3: the font families a top-level `@theme` declares (`--font-inter: 'Inter', sans-serif`), used
    // through the class and so reached by no `font-family`. `--font-weight-*` is another namespace,
    // `--font-size-*` a length, and `--font-sans--font-feature-settings` a part of `--font-sans`.
    for (const [name, defs] of propDefs) {
      if (!name.startsWith(FONT_PREFIX) || name.length <= FONT_PREFIX.length || name.includes('--')) continue
      const key = name.slice(FONT_PREFIX.length)
      if (NOT_A_FAMILY_KEY.test(key)) continue
      const def = defs.filter((d) => isThemeBlock(d.segments)).at(-1)
      const stack = def && !def.interpolated ? fontStack(def.value) : null
      if (stack?.known && !(stack.items.length === 1 && /^[a-z-]+$/i.test(def.value.trim()) && FONT_KEYWORDS.has(stack.items[0].name?.toLowerCase()))) declared.push({ kind: 'fontFamily', name: key, prop: name, stack, file: def.file, line: def.line })
    }
    // the names some definition other than a bridge's own in @theme refers to (`--brand:
    // var(--ocean)`). A bridge's other @theme definitions are left out too: shadcn's Tailwind 4
    // templates keep `@theme { --color-x: hsl(var(--x)) }` beside `@theme inline { --color-x:
    // var(--x) }`, which is the same token written for an older Tailwind
    const bridges = new Set(declared.filter((d) => d.kind === 'color' && d.bridge).map((d) => d.name))
    const referencedApartFromBridges = new Set()
    if (bridges.size) for (const [name, defs] of propDefs) for (const def of defs) {
      if (bridges.has(name) && isThemeBlock(def.segments)) continue
      // (a definition's value never holds a comment: every parser dna reads with keeps comments in
      // `raws`, so a `var(--x)` written in a comment is no reference — pinned by the tw4 test)
      for (const ref of varRefNames(String(def.value))) referencedApartFromBridges.add(ref)
    }
    // #537 — learned engine only: Tailwind 4's default theme, on each namespace not reset
    if (defaults && importsTailwindTheme(loaded) && !loaded?.get('tailwind-config')?.outcome) declared.push(...theme4Defaults(loaded, propDefs, pxOf))
    return { declared, modes: [], notes: [], outcome: { referencedApartFromBridges } }
  },
})

/** Issue #537 — whether a token-source stylesheet imports Tailwind 4 with its default theme:
 *  `@import "tailwindcss"` (or `tailwindcss/theme`), as the CSS source recorded the imports
 *  (`outcome.imports`, read only with `opts.defaults`). */
function importsTailwindTheme(loaded) {
  for (const { params } of loaded?.get('css-custom-properties')?.outcome?.imports ?? []) {
    const m = /^\s*(?:url\(\s*)?(["'])([^"']+)\1/.exec(params)
    if (m && (m[2] === 'tailwindcss' || /^tailwindcss\/theme(?:\.css)?$/.test(m[2]))) return true
  }
  return false
}

/** Issue #537 — the default entries a Tailwind 4 project keeps (core/source-tailwind-defaults.mjs),
 *  read from the token sources' `@theme` blocks:
 *    - `--*: initial` resets every namespace, `--<namespace>-*: initial` one (`--color-*`,
 *      `--text-*`, `--spacing-*`): that axis declares no default; `--color-lime-*: initial` drops
 *      the defaults named `lime-…` only;
 *    - a `--spacing` in `@theme` other than the default base changes what every spacing number
 *      means: no default spacing is declared;
 *    - `--text-<name>` in `@theme` is that size's own value (`source: 'tailwind-theme'`), in place
 *      of the default's. (A `--color-<name>` is a theme colour already, read above.) */
function theme4Defaults(loaded, propDefs, pxOf) {
  const css = loaded.get('css-custom-properties')
  const resets = new Set()
  for (const n of css?.notes ?? []) {
    if (!n.declarations?.some((d) => String(d.value).trim() === 'initial')) continue
    // `--*` resets every namespace, `--<namespace>-*` one (plain string tests: the one place that
    // spells a custom-property name pattern is core/custom-props.mjs)
    const prop = String(n.prop ?? '')
    if (prop === '--*') resets.add('*')
    // (and `--color-lime-*` a part of one: every default named `lime-…`)
    else if (prop.startsWith('--') && prop.endsWith('-*')) { const ns = prop.slice(2, -2); if (ns && [...ns].every((c) => (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c === '-')) resets.add(ns) }
  }
  const inTheme = (name) => (propDefs.get(name) ?? []).filter((def) => isThemeBlock(def.segments))
  // the type sizes `@theme` declares itself (`--text-sm: …`; `--text-sm--line-height` is not one)
  const ownSizes = new Map()
  for (const name of propDefs.keys()) {
    if (!name.startsWith(TEXT_PREFIX) || name.length <= TEXT_PREFIX.length || name.includes('--')) continue
    const def = inTheme(name).at(-1)
    const px = def && !def.interpolated && wholeVarRefName(def.value) == null ? pxOf(name, def.value) : null
    const key = name.slice(TEXT_PREFIX.length)
    if (px != null) ownSizes.set(key, { kind: 'fontSize', name: key, px, source: 'tailwind-theme', file: def.file, line: def.line })
  }
  const out = []
  for (const axis of DEFAULT_AXES) {
    const own = axis.kind === 'fontSize' ? ownSizes : new Map()
    const reset = resets.has('*') || resets.has(axis.namespace4)
      || (axis.kind === 'spacing' && inTheme('spacing').some((def) => !isDefaultSpacingBase(def.value)))
    // a part of the namespace reset (`--color-lime-*`): the defaults named under it are dropped
    const parts = [...resets].filter((r) => r.startsWith(`${axis.namespace4}-`)).map((r) => `${r.slice(axis.namespace4.length + 1)}-`)
    if (!reset) out.push(...tailwindDefaults(axis.kind, 4, new Set(own.keys())).filter((d) => !parts.some((p) => d.name.startsWith(p))))
    out.push(...own.values())
  }
  return out
}

/** Issue #537 — the custom-property prefix of a Tailwind 4 type size (`--text-sm`). */
const TEXT_PREFIX = 'text-'
/** Issue #3: the custom-property prefix of a Tailwind 4 font family (`--font-inter`). */
const FONT_PREFIX = 'font-'
/** Issue #3: whether a definition (its `segments`) makes the custom property `name` a type size: a
 *  `--text-<key>` of a top-level `@theme`, not a part of one (`--text-sm--line-height`). */
export const isThemeTextSize = (name, segments) => name.startsWith(TEXT_PREFIX) && name.length > TEXT_PREFIX.length && !name.includes('--') && isThemeBlock(segments ?? [])
/** What a `--font-…` name says when it holds another font property than the family (`--font-weight-bold`,
 *  `--font-feature-settings`, `--font-heading-weight`), and the keywords of those properties. */
const NOT_A_FAMILY_KEY = /^(?:weight|size)(?:-|$)|(?:^|-)(?:weight|size|style|variant|stretch|width|smoothing|kerning|synthesis|features?|settings|sizing|spacing|line-height|leading|tracking)$/
const FONT_KEYWORDS = new Set(['normal', 'bold', 'bolder', 'lighter', 'italic', 'oblique', 'small-caps', 'none', 'auto', 'antialiased', 'condensed', 'expanded', 'thin', 'light', 'regular', 'medium', 'semibold', 'black', 'swap', 'optional', 'block'])
/** Issue #754 — whether a top-level `@theme` sets the type size `name` to a value dna does not read
 *  (`--text-sm: var(--fs-sm)`, `clamp()`; the last definition, as Tailwind reads it).
 *  `propDefs`: `definitionsByName`; `pxOf`: its `declaredLengthReader`. core/model.mjs asks it of every
 *  default size, whichever source declares the defaults (this one, or a JS config loaded through `@config`). */
export function themeSizeUnread(propDefs, name, pxOf = declaredLengthReader(propDefs)) {
  const def = (propDefs.get(TEXT_PREFIX + name) ?? []).filter((d) => isThemeBlock(d.segments)).at(-1)
  return !!def && (def.interpolated || wholeVarRefName(def.value) != null || pxOf(TEXT_PREFIX + name, def.value) == null)
}
/** Issue #663 — the Tailwind 4 theme namespaces of the lengths read as declared steps. */
const THEME_LENGTHS = Object.freeze([{ prefix: TEXT_PREFIX, kind: 'fontSize' }, { prefix: 'radius-', kind: 'radius' }])
