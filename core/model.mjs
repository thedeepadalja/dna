/**
 * Token model + unit normalization — the IR's shared vocabulary.
 * Everything the rules need to know about the design system, loaded from
 * config.tokenSources (globs). No literal filenames, no framework assumptions.
 */
import fs from 'node:fs'
import path from 'node:path'
import { routeLengthByName } from './token-axes.mjs'
import { isColorForm, looksLikeColorValue, isRelativeColorSyntax, URL_CALL_RE, QUOTED_TEXT_RE, stripCssComments } from './color-forms.mjs'
import { UNSUPPORTED_TOKEN_NAME, wholeVarRefName } from './custom-props.mjs'
import { readTokenScopes, chooseDefinition, darkModeVariant } from './token-scopes.mjs'
import { fontStack, fontKey, primaryFamily } from './fonts.mjs'
import { readdirSorted } from './path-order.mjs'
import { walkableDir } from './safe-read.mjs'
import { DTCG_FILE_RE, CONFLICTING_TOKEN_VALUE, tokenValueText, DTCG_FILE_REASONS } from './dtcg.mjs'
import { readClassAttributes, readClassHelpers, readVariantModules } from './class-names.mjs'
// Issue #520 — the system sources (core/system-sources.mjs): every declared value `buildModel`
// reads comes through them. The Tailwind config loader, the custom-property definition reader
// and the `@theme` helpers moved into their sources; every name this module exported is
// re-exported here unchanged.
import { loadSystemSources } from './system-sources.mjs'
import { currentEngine } from './engine.mjs'
import { readUsage } from './usage-file.mjs' // #538
import { CSS_CUSTOM_PROPERTIES, definitionsByName, declContextSegments, declContext, customPropDefinitions } from './source-css-props.mjs'
import { TAILWIND_CONFIG, UNCLASSIFIED_VALUE, TOKEN_CONFIG_RE, CONFIG_LOAD_ERROR, CONFIG_NOT_READ, TAILWIND_CONFIG_ORDER, THEME_SECTION_NOT_READ, THEME_KEY_FAILS, reloadThemeConfigOnEdit, loadThemeConfigInItsRoot, mergeThemeExtend, loadTokenConfig, resolveClassPrefix, classPrefixWithoutModel, CLASS_PREFIX_NOT_READ } from './source-tailwind-config.mjs'
import { declaredLengthReader } from './calc-length.mjs'
import { TAILWIND_THEME, THEME_COLOR_PREFIX, isThemeBlock, isThemeLinkTo, themeSizeUnread } from './source-tailwind-theme.mjs'
import { carriedThemeTokens } from './theme-tokens.mjs' // #663
import { DTCG } from './source-dtcg.mjs'
import { TS_THEME } from './source-ts-theme.mjs'
import { STYLE_VARIABLES } from './source-style-vars.mjs'
import { sourceFileList } from './source-read.mjs'
export { THEME_SECTION_NOT_READ, THEME_KEY_FAILS }
export { declContextSegments, declContext, customPropDefinitions }
export { TOKEN_CONFIG_RE, CONFIG_LOAD_ERROR, CONFIG_NOT_READ, CLASS_PREFIX_NOT_READ, resolveClassPrefix, classPrefixWithoutModel, reloadThemeConfigOnEdit, loadThemeConfigInItsRoot, mergeThemeExtend, loadTokenConfig }
export { THEME_COLOR_PREFIX, isThemeBlock, isThemeLinkTo }
// Issue #518 — unit and colour normalisation and the stylesheet parser live in
// core/style-syntax.mjs, so a reader can use them without importing this module; every name
// is re-exported here unchanged.
import { toPx, roundPx, entryPx, hslToHex, normColor, STYLESHEET_RE, STYLESHEET_PARSE_LIMIT_BYTES, StylesheetTooLargeError, parseStylesheet, hasInterpolation, walkStyleDecls } from './style-syntax.mjs'
export { toPx, roundPx, entryPx, hslToHex, normColor, STYLESHEET_RE, STYLESHEET_PARSE_LIMIT_BYTES, StylesheetTooLargeError, parseStylesheet, hasInterpolation, walkStyleDecls }
// Issue #536 — the token lookups (which palette value a colour is, which tokens hold a value, the
// colour comparison key) live in core/token-lookup.mjs, so core/bind.mjs can ask them without
// reaching this module; every name is re-exported here unchanged.
import { colorKey, canonicalizeColor, paletteValueOf, tokenHolders, colourHolders } from './token-lookup.mjs'
export { colorKey, canonicalizeColor, paletteValueOf, tokenHolders, colourHolders }

// Exported (#176) so callers that need to tell a real palette entry apart from one of
// these universally-seeded CSS keyword idioms — which are never custom properties and
// never will be — can exclude them by the same list `colorTokens` was seeded from,
// rather than hand-typing a second copy that could drift from this one.
export const CSS_KEYWORDS = ['white', 'black', 'transparent', 'current', 'currentColor', 'inherit', 'none', 'auto']

// Issue #135 — the pill/circle idiom's industry-standard literals. Seeded as the
// fallback whenever an identity carries no explicit `scales.radiusIdioms` (no identity
// at all, or a hand-authored one that never mentions idioms) so the idiom concept is
// universally available — "pill/circle is always legal" shouldn't depend on a project
// having already run `dna start` once. See start.mjs's identical constant/comment for
// the auto-detection reasoning; kept here too since model.mjs is the one place this
// fallback actually applies at enforcement time.
export const DEFAULT_RADIUS_IDIOMS = ['999px', '9999px', '50%']

/** Issue #328 — the skip-bucket name for a token source no reader takes. */
export const UNSUPPORTED_TOKEN_SOURCE = 'unsupported-token-source'
// JS/TS token sources (read by `dna start`'s `hsl(var())` composition scan; core/start-sources.mjs)
const TOKEN_SOURCE_JSTS_RE = /\.[cm]?[jt]sx?$/

/** Issue #328 — every token-source FILE dna did not read: a DTCG file it could not read
 *  (`unreadable`, `parse-error`, `not-dtcg`, `dtcg-resolver-not-read`) and a file of a type no
 *  reader takes. `dna check`, `dna start` and `dna doctor` name each. */
export function tokenSourceFileSkips(model) {
  return [...(model?.dtcg?.skips ?? []).filter((s) => DTCG_FILE_REASONS.has(s.reason)), ...(model?.unsupportedTokenSources ?? [])]
}
/** Issue #328 — names declared with two different values (`conflicting-token-value`). */
export function tokenConflicts(model) {
  return (model?.dtcg?.skips ?? []).filter((s) => s.reason === CONFLICTING_TOKEN_VALUE)
}

/** Issue #261 — every token source, and which of them are theme configs, in the order that
 *  decides which ONE is executed (the first):
 *    1. the order `tokenSources` lists its patterns in — what the project wrote decides
 *       first, and a config named on its own is always the one read;
 *    2. among several matches of ONE pattern (a `*` in the file name, or a `**` glob):
 *       the shallowest directory first — the config Tailwind picks up when it runs at the
 *       project root — then Tailwind's extension order within a directory, then the path.
 *  Until #261 it was whichever the directory listing returned first (`.cjs` before `.js`).
 *  `files` is exactly what `expandGlobs(patterns, root)` returns, in the same order — the
 *  order the stylesheets are read in, so the order that decides which of two declarations
 *  of one custom property is "the last one declared" (#385): the patterns in the order
 *  listed, the files of one pattern in project path order, each file at its first pattern. */
export function expandTokenSources(patterns, root) {
  const files = new Set()
  const configs = new Set()
  for (const pat of patterns || []) {
    const matched = expandGlobs([pat], root)
    for (const f of matched) files.add(f)
    const found = matched.filter((f) => TOKEN_CONFIG_RE.test(f))
    if (found.length > 1) {
      const rank = (f) => {
        const rel = path.relative(root, f)
        const ext = TAILWIND_CONFIG_ORDER.indexOf(path.extname(f))
        return [rel.split(path.sep).length, ext < 0 ? TAILWIND_CONFIG_ORDER.length : ext, rel]
      }
      found.sort((a, b) => {
        const [da, ea, ra] = rank(a), [db, eb, rb] = rank(b)
        return da - db || ea - eb || (ra < rb ? -1 : ra > rb ? 1 : 0)
      })
    }
    for (const f of found) configs.add(f)
  }
  return { files: [...files], configs: [...configs] }
}

/** Issue #261 — THE account of what a model did not read from the project's theme configs:
 *  `[{ file, reason, detail }]`, `reason` being `CONFIG_LOAD_ERROR` (the config that should
 *  have been executed could not be) or `CONFIG_NOT_READ` (a further config that matched and
 *  was not executed). Empty for a project with no theme config, or one that loaded.
 *  Issue #277 — and `THEME_SECTION_NOT_READ`, with a `section` field (`'theme.spacing'`):
 *  the config loaded, and that one theme key, written as a function, could not be evaluated
 *  exactly as Tailwind evaluates it. The rest of the config is read.
 *  Issue #2: and `CLASS_PREFIX_NOT_READ` (`section: 'prefix'`): the config sets a class prefix dna
 *  could not read (`resolveClassPrefix`, core/source-tailwind-config.mjs).
 *
 *  Every caller of `buildModel` reports this — the model carries the outcome, so there is no
 *  callback a call site can forget to pass (`dna check --only=cn`, `--only=render` and
 *  `dna resolve` did, and said nothing about a config that never loaded).
 *  test/theme-config-reporting.test.mjs fails on a `buildModel(` call whose file does not
 *  read this. */
export function themeConfigSkips(model) {
  const tc = model?.tokenConfig
  return [
    ...(tc && !tc.loaded ? [{ file: tc.file, reason: tc.reason, detail: tc.defaultsAssumed ? `${tc.detail}; ${tc.defaultsAssumed.assumed ? tc.defaultsAssumed.detail : `no Tailwind 3 defaults assumed: ${tc.defaultsAssumed.why}`}` : tc.detail }] : []),
    ...(tc?.loaded ? (model?.tokenSectionsNotRead ?? []).map((s) => ({ file: tc.file, section: s.section, reason: THEME_SECTION_NOT_READ, detail: s.detail })) : []),
    ...(model?.classPrefixNotRead ? [model.classPrefixNotRead] : []), // #2
    ...(model?.tokenConfigsNotRead ?? []).map((s) => ({ file: s.file, reason: s.reason, detail: s.detail })),
  ]
}

/** Issue #324 (item 2) — the theme keys dna does not read whose function fails when called
 *  as Tailwind calls it: `[{ file, section, reason: 'theme-key-fails', detail }]`. NOT part
 *  of `themeConfigSkips`: nothing dna reads is missing, so no skip count, headline or exit
 *  code changes. Named once per run by `dna start` and by `dna doctor`'s theme-config check,
 *  in the form `themeConfigLine` prints. */
export function themeKeysFailing(model) {
  const tc = model?.tokenConfig
  return tc?.loaded ? (model?.tokenKeysFailing ?? []).map((s) => ({ file: tc.file, section: s.section, reason: THEME_KEY_FAILS, detail: s.detail })) : []
}

/** Issue #261 — the one printed form of a `themeConfigSkips` record: `⚠ <reason>: <file> —
 *  <detail>`, with what it means for the command printing it in parentheses when given.
 *  No indentation: the caller adds its own. A section record (#277) names its section after
 *  the file: `⚠ theme-section-not-read: tailwind.config.js theme.spacing — …`. */
export function themeConfigLine(skip, consequence = '') {
  return `⚠ ${skip.reason}: ${skip.file}${skip.section ? ` ${skip.section}` : ''} — ${skip.detail}${consequence ? ` (${consequence})` : ''}`
}

// Shared by `dna start`'s observed-colour / consumption scans and `dna check`'s
// ghost-tokens alias scan (#241), so both read a declaration value the same way.
// Strips the two non-color-but-hex-shaped contexts a declaration value can carry before
// it's matched for observed hex colors: `url(...)` contents (SVG fragment ids like
// `url(#fade)` are DOM ids, never colors) and quoted string contents (`content: "#eee"`
// is literal text, not a color). Comments are excluded structurally by walkDecls (it
// never visits Comment nodes), so no separate comment-stripping step is needed here.
// The patterns are shared with `colorLiteralOccurrences` (color-forms.mjs, issue #247).
export function sanitizeValueForColorScan(value) {
  return String(value)
    .replace(URL_CALL_RE, '')
    .replace(QUOTED_TEXT_RE, '')
}

/** Issue #262 — `file:line with value "…"` for each declaration of an unsupported custom
 *  property; the ONE wording `dna start` and `dna check --audit` both print. */
export function describeDeclarations(declarations) {
  return declarations.map((d) => `${d.file}:${d.line} with value ${JSON.stringify(d.value)}`).join(', ')
}

/** Build the token model from config.tokenSources. Framework-agnostic: CSS custom
 *  properties + (if present) a Tailwind theme. `scale` is config-driven (default 4).
 *  `opts.onUnreadable(file, err)` — optional callback fired when a token-source CSS
 *  file can't be read (e.g. permission denied). The file is skipped (excluded from
 *  varDefs, same as if it declared nothing) rather than left to crash the whole
 *  model build; the caller decides whether/how to report the skip (see
 *  start.mjs's coverage-skip accounting, issue #107). With no callback given, this
 *  degrades silently.
 *  `opts.onParseError(file, err)` — the same contract for a token-source stylesheet
 *  `parseStylesheet` rejects (issue #238): it contributes nothing to varDefs, and the
 *  caller names it in its `parse-error` bucket.
 *  `opts.onConfigError(file, { file, reason, detail })` — fired when the theme config
 *  (`tailwind.config.*`) exists but could not be executed (issue #253). The first
 *  argument is the absolute path, like the other two callbacks; the record's `file` is
 *  root-relative and `reason` is `CONFIG_LOAD_ERROR`. The theme then contributes nothing,
 *  and the same outcome is on the returned model as `tokenConfig` whether or not a
 *  callback was given. dna's own commands do not use the callback (#261): they read
 *  `themeConfigSkips(model)`, which also names a config that matched and was not the one
 *  executed (`model.tokenConfigsNotRead`).
 *  Issue #262 — a custom property is a `varDefs` name when `customPropName`
 *  (core/custom-props.mjs) accepts it: the one name rule `dna start`'s value scan, the
 *  ghost-tokens alias scan and every `var()` reference match share. A `--…` declaration
 *  it does not accept is not dropped: it is on the returned model as
 *  `unsupportedCustomProps` — one record per property as written, `[{ prop, reason,
 *  detail, declarations: [{ file, line, value }] }]`, `file` root-relative — which
 *  `dna start` and `dna check --audit` both report by name. */
export async function buildModel(cfg, root, opts = {}) {
  const expanded = expandTokenSources(cfg.tokenSources || [], root)
  const configFiles = expanded.configs
  const files = sourceFileList('tokens', expanded.files) // #618: as the base had them, when a base model is built
  // Issue #520 — every declared value comes from a system source (core/system-sources.mjs), in
  // the registry's order: CSS custom properties, the Tailwind config, Tailwind 4 `@theme`, DTCG.
  // A stylesheet the CSS source could not read or parse is handed to the callbacks as soon as
  // that source is loaded, before the theme config runs, as it always was.
  // #537 — the learned engine's model also reads the framework defaults the sources declare
  // (`defaults`): each such entry carries `source`, and is read into `declaredValues` only, below.
  // The old engine's model never asks for them, so every source returns what it always did.
  const defaults = currentEngine(cfg) === 'learned'
  const sources = await loadSystemSources(root, { cfg, files, configs: configFiles, ...(defaults ? { defaults } : {}) }, {
    onLoaded: (id, r) => {
      if (id !== CSS_CUSTOM_PROPERTIES.id) return
      for (const n of r?.notes ?? []) {
        if (n.reason === 'unreadable') opts.onUnreadable?.(n.path, n.error)
        else if (n.reason === 'parse-error') opts.onParseError?.(n.path, n.error)
      }
    },
  })
  const css = sources.get(CSS_CUSTOM_PROPERTIES.id)
  // #537 — an entry with a `source` is a declared value the learned engine reads by name
  // (`declaredValues`); the entries without one are read as they always were
  const ownOf = (r) => (r ? { ...r, declared: r.declared.filter((d) => d.source === undefined) } : r)
  const twAll = sources.get(TAILWIND_CONFIG.id)
  const theme4All = sources.get(TAILWIND_THEME.id)
  const tw = ownOf(twAll)
  const theme4 = ownOf(theme4All)
  const dtcgSource = sources.get(DTCG.id)
  const varDefs = new Set((css?.declared ?? []).map((d) => d.name))      // --custom-property names (for ghost-tokens)
  const unsupportedCustomProps = (css?.notes ?? []).filter((n) => n.reason === UNSUPPORTED_TOKEN_NAME) // #262: `--…` declarations whose name dna does not carry
  const propDefs = definitionsByName(css?.declared ?? [])        // #284: name → every definition, in source order (for `fontProps`)
  const darkCustomVariants = css?.modes ?? []     // #358: Tailwind 4 `@custom-variant dark` at-rules (named, never read)
  const colorTokens = new Set(CSS_KEYWORDS)
  // #369 — the colour names the CODE declares (a theme colour, a CSS custom property, a DTCG palette
  // token), never an identity display name `dna start` gave an observed colour: the names
  // `dna check --fix` may write as a class (core/fix.mjs). `colorTokens` holds both kinds.
  const declaredColorNames = new Set()
  const fontTokens = new Map()   // name -> px
  let declaredFontTokens = null  // #362: `fontTokens` before the identity's own steps are folded in
  const spacingScaleValues = new Set() // px values EXPLICITLY declared via theme.spacing/extend.spacing
  // Issue #284 — font families (core/fonts.mjs). `fontProps` is the custom-property table a
  // `var()` in a font stack is resolved through: for every name the token sources declare,
  // the ONE definition that is read — `chooseDefinition` (core/token-scopes.mjs), the same
  // chooser `dna start` reads every other axis with, so `tokenScopes.prefer` decides here
  // too — as `{ stack, file, line, value }`. A value that is not a list at all, or carries
  // preprocessor interpolation, has no entry: a reference to it is unresolvable. Nothing
  // is a font stack for being in this table; `fontStackProps` decides that from usage.
  // Built by `dna start` and `dna check` alike, from this one walk.
  const fontProps = new Map()
  const prefer = readTokenScopes(cfg).prefer
  // ...and the theme's `fontFamily`, one stack per key that is a font list: `[{ key, stack }]`.
  let themeFontStacks = []
  // Issue #253 — the theme config is executed code, and executing it can fail (a plugin
  // import with the project's dependencies not installed, a syntax error, a Node that
  // cannot import the file's type). That used to be swallowed here, which was harmless
  // only while nothing downstream treated "the theme declared nothing" as a finding.
  // Since #240 `dna start --force` does — it removes a type step the theme no longer
  // declares — so a config that merely failed to load deleted the whole theme-sourced
  // type scale and `dna check` then passed with nothing to enforce. The outcome is now
  // carried on the model (`tokenConfig`) and handed to `opts.onConfigError`, so "loaded,
  // declares no fontSize" and "did not load" are different facts to every caller.
  // A failed load contributes NOTHING: the Tailwind source reads the theme all or nothing
  // (core/source-tailwind-config.mjs), so a getter that throws half-way cannot leave a
  // partial theme behind looking like a complete one.
  const tokenConfig = tw?.outcome ?? null
  // Issue #277 — a `theme.spacing` / `theme.fontSize` value that is not a length dna reads as
  // px (`calc()`, `%`, `var()`, `vh`, `em`) never entered the scale, and nothing said so. One
  // `{ section, key, value }` per such entry, in the theme's own order; `dna start` names
  // each (`unclassified-value`). Empty unless the config loaded and declares one.
  const themeValuesNotRead = (tw?.notes ?? []).filter((n) => n.reason === UNCLASSIFIED_VALUE).map(({ section, key, value }) => ({ section, key, value }))
  for (const d of tw?.declared ?? []) {
    if (d.kind === 'color') { colorTokens.add(d.name); declaredColorNames.add(d.name) }
  }
  for (const d of tw?.declared ?? []) if (d.kind === 'fontSize') fontTokens.set(d.name, d.px)
  for (const d of tw?.declared ?? []) if (d.kind === 'spacing') spacingScaleValues.add(d.px)
  // Issue #663 — the colour names the Tailwind 3 config's theme declares itself (never a default):
  // a class of a stock family name the theme declares (`text-white`, `bg-gray-700` with `white` /
  // `gray-700` in `theme.colors`) is the theme's colour, not the stock family (core/bind.mjs)
  const themeConfigColorNames = new Set((tw?.declared ?? []).filter((d) => d.kind === 'color' && d.name).map((d) => d.name))
  // ...and, while the config does not load (`--no-exec-config`, a load error), the theme colours the
  // identity recorded from it (core/theme-tokens.mjs): the names `dna start` carries forward then
  if (tokenConfig && !tokenConfig.loaded) for (const t of carriedThemeTokens(cfg.identity, 'palette', tokenConfig.file)) themeConfigColorNames.add(t.name)
  // ...and the colours and radius steps it declares, as written (`{ kind, name, value?, px?, key, file }`),
  // which `dna start` records in the identity under the theme's names
  const themeConfigTokens = (tw?.declared ?? []).filter((d) => d.kind === 'color' || d.kind === 'radius')
  // Issue #663 — Tailwind 4 `@theme` type sizes and radius steps (`--text-sm`, `--radius-lg` in a
  // top-level `@theme`, core/source-tailwind-theme.mjs): a type size is a type token under its key
  // (`text-sm` is the class), as a Tailwind 3 `theme.fontSize` key is; a theme config's own key wins
  const theme4Lengths = new Map() // custom property name (`radius-lg`) → { kind, name, px, file, line }
  // Issue #673 — the type steps `fontTokens` holds from the `@theme` alone (not a theme config's own
  // key): they do not stop `dna start` reading the sizes the CSS uses, as a theme config's do
  const theme4TypeNames = new Set()
  const theme4Fonts = [] // #3: the `@theme` `--font-<key>` families: [{ name, prop, stack, file, line }]
  for (const d of theme4?.declared ?? []) {
    if (d.kind === 'fontFamily') theme4Fonts.push(d)
    if (d.kind !== 'radius' && d.kind !== 'fontSize') continue
    theme4Lengths.set(d.prop, d)
    if (d.kind === 'fontSize' && !fontTokens.has(d.name)) { fontTokens.set(d.name, d.px); theme4TypeNames.add(d.name) }
  }
  themeFontStacks = (tw?.declared ?? []).filter((d) => d.kind === 'fontFamily').map((d) => ({ key: d.name, stack: d.stack }))
  if (tokenConfig && !tokenConfig.loaded) opts.onConfigError?.(tokenConfig.path, tokenConfig)
  // Issue #358 — the project's declared dark-mode variant (the theme config's Tailwind
  // `darkMode`, core/token-scopes.mjs `darkModeVariant`), which `chooseDefinition` passes over
  // by default. Read once the config's outcome is final: a theme that failed half-way is a
  // config that did not load, so its `darkMode` is not known either.
  // A Tailwind 4 `@custom-variant dark` in a token source is named as not read (`notRead`).
  const darkVariant = darkModeVariant(tokenConfig, darkCustomVariants)
  const declaredLength = declaredLengthReader(propDefs, prefer, darkVariant) // #3: a plain length or a constant `calc()`
  for (const [name, defs] of propDefs) {
    const { def } = chooseDefinition(defs, prefer, darkVariant)
    const stack = def.interpolated ? null : fontStack(def.value)
    if (stack) fontProps.set(name, { stack, file: def.file, line: def.line, value: def.value })
  }
  // custom-property names double as valid color token names (bg-primary ← --primary)
  for (const v of varDefs) { colorTokens.add(v); declaredColorNames.add(v) }
  // Issue #469 — Tailwind 4 theme colours (the `@theme` source, core/source-tailwind-theme.mjs).
  // A custom property `--color-x` defined directly inside an `@theme` block (`@theme`, `@theme
  // inline`, `@theme static`, …) of a token source is a colour Tailwind 4 makes utilities of under
  // the class stem `x` (`bg-x`, `text-x`, …), not `color-x`. The token keeps its name (`color-x`);
  // only the class that names it is `x`. Empty on a project without `@theme` colours.
  const themeColorStems = new Map() // token name (`color-x`) → class stem (`x`)
  const themeColorByStem = new Map() // class stem → token name
  for (const d of theme4?.declared ?? []) {
    if (d.kind !== 'color') continue // #663: the type sizes and radius steps are above
    themeColorStems.set(d.name, d.stem)
    themeColorByStem.set(d.stem, d.name)
  }
  // Issue #478 — the @theme bridges: a theme colour `--color-x` with an `@theme` definition that
  // is exactly `var(--x)` is Tailwind 4's name for the token `--x`, not a token of its own. For
  // `prefer-semantic` it takes the tier of `--x`, and a reference to `--x` from its bridge does not
  // make `--x` a primitive (below, in the identity loop). Empty without such a bridge.
  const themeBridges = new Map() // `color-x` → `x`
  for (const d of theme4?.declared ?? []) if (d.kind === 'color' && d.bridge) themeBridges.set(d.name, d.stem)
  const referencedApartFromBridges = theme4?.outcome?.referencedApartFromBridges ?? new Set()
  // Issue #328 — W3C design token (DTCG) files among the token sources (core/dtcg.mjs). Their
  // tokens are a DECLARED set of their own (`dtcgTokens`), never `varDefs`: that set is "real
  // CSS custom properties only" (#130, ghost-tokens). Read the way a theme config is: a colour
  // token's name is a colour token name, a type token a type step (`fontTokens`), a spacing
  // token a step of the declared spacing scale (`spacingScaleValues`, as `theme.spacing`) whose
  // name `dna resolve` and `prefer-token-class` say (`spacingNameByPx`, below). Radius and font
  // tokens reach `dna check` through the identity `dna start` writes.
  // A token is never repeated: a name a CSS custom property of the token sources (or a theme
  // `fontSize` key) already declares is that one entry, not a second. The same value is noted
  // (`dtcg.alsoDeclared`); another value is a `conflicting-token-value` naming both, and the CSS
  // (theme) value is the one kept — what the app ships. With no JSON token file among the
  // token sources nothing here runs and the model is what it was.
  const dtcg = dtcgSource?.outcome ?? null
  const dtcgTokens = new Map() // name → token record
  const dtcgSpacingNameByPx = new Map()
  const dtcgSpacingNamesByPx = new Map() // #408 — every DTCG spacing token at a px (dtcgSpacingNameByPx keeps the first)
  if (dtcg) {
    // a custom property's value, through its `var()` chain (the definition `tokenScopes` reads)
    const cssValue = (name, seen = new Set()) => {
      const defs = propDefs.get(name)
      if (!defs || seen.has(name)) return null
      seen.add(name)
      const { def } = chooseDefinition(defs, prefer, darkVariant)
      if (def.interpolated) return { def, value: null }
      const ref = wholeVarRefName(stripCssComments(def.value, { remove: true }))
      const next = ref != null && propDefs.has(ref) ? cssValue(ref, seen) : null
      return { def, value: next?.value ?? def.value }
    }
    const sameAsCss = (t, v) => {
      if (v == null) return false
      if (t.axis === 'palette') return isColorForm(v) && colorKey(v) === colorKey(t.resolves)
      return toPx(v) === t.px
    }
    // A custom property's value as the key a DTCG token of the same kind is compared by, or null
    // when it is not one dna reads: px for a size, the primary family for a font.
    const cssReadable = (t, v) => {
      if (v == null) return null
      if (t.axis === 'fonts') { const st = fontStack(String(v)); const fam = st && primaryFamily(st, fontProps)?.family; return fam != null ? fontKey(fam) : null }
      if (t.axis === 'spacing' || t.axis === 'radius' || t.axis === 'type') { const px = toPx(v); return px != null ? String(px) : null }
      return null
    }
    const cssKeyOf = (t) => (t.axis === 'fonts' ? fontKey(t.family) : String(t.px))
    // The axis on which `dna start` records the custom property `name` as a NAMED entry, or
    // null with why it records none — the rules of core/start.mjs's palette filter: a colour
    // (or a `var()` it cannot see the end of) is a palette entry; a length is a named type step
    // only when its name routes it to type (core/token-axes.mjs). A radius or spacing length is
    // counted under no name, a font stack is recorded by its family, anything else is not read.
    const cssEntry = (name, c) => {
      if (c.value == null) return { axis: null, why: 'its value is known only after the preprocessor runs' }
      const v = String(c.value).trim()
      const bare = stripCssComments(v, { remove: true }) // #396: both readers see the value without its comments
      if (isRelativeColorSyntax(bare)) return { axis: null, why: 'its value is relative colour syntax, which dna records no value for' }
      if (isColorForm(v) || wholeVarRefName(bare) != null) return { axis: 'palette' }
      if (toPx(v) != null) {
        const routed = routeLengthByName(name)
        if (routed === 'type') return { axis: 'type' }
        return { axis: null, why: routed ? `a ${routed} custom property is counted as a ${routed} value under no name` : 'a length on no named axis is recorded only under scales.declaredScale' }
      }
      if (v.includes(',') && fontStack(v)) return { axis: null, why: 'a font stack is recorded by its family, not under the property name' }
      return { axis: null, why: `its value ${JSON.stringify(c.def.value)} is not a colour or a length dna reads` }
    }
    for (const t of dtcgSource.declared) {
      const at = `${t.file} ${t.path}`
      // A token is never repeated: a custom property of the same name that `dna start` records
      // as an entry on the SAME axis is that entry (same value: noted; another value: named
      // conflicting-token-value, the CSS value kept — what the app ships). One it records no
      // named entry for leaves the DTCG token recorded, and says so.
      const c = propDefs.has(t.name) ? cssValue(t.name) : null
      const css = c && { kind: 'css', prop: `--${t.name}`, file: c.def.file, line: c.def.line, value: c.def.value }
      if (c) {
        const ce = cssEntry(t.name, c)
        if (ce.axis === t.axis) {
          if (sameAsCss(t, c.value)) dtcg.alsoDeclared.push({ name: t.name, recorded: css, also: { kind: 'dtcg', path: t.path, file: t.file } })
          else dtcg.skips.push({ file: at, reason: CONFLICTING_TOKEN_VALUE, detail: `${t.name} is declared as the CSS custom property --${t.name}: ${JSON.stringify(c.def.value)} (${c.def.file}:${c.def.line}), and as DTCG token ${t.path} in ${t.file}: ${tokenValueText(t)} — the CSS value is the one recorded (what the app ships), the DTCG value is not; make the two agree` })
          continue
        }
        // Recorded from DTCG. A READABLE CSS value of the same kind (a length dna reads as px for
        // a size token, a font stack with a family for a font token) that differs is still a
        // conflict — named, counted like any other; an unreadable one, or the same value, is not.
        const why = ce.axis ? `dna records it on another axis (${ce.axis})` : ce.why
        const readable = cssReadable(t, c.value)
        if (readable != null && readable !== cssKeyOf(t)) {
          dtcg.skips.push({ file: at, reason: CONFLICTING_TOKEN_VALUE, detail: `${t.name} is declared as the CSS custom property --${t.name}: ${JSON.stringify(c.def.value)} (${c.def.file}:${c.def.line}), and as DTCG token ${t.path} in ${t.file}: ${tokenValueText(t)} — the DTCG value is recorded, because dna records no named entry for this CSS property (${why}); make the two agree` })
        } else dtcg.alsoDeclared.push({ name: t.name, recorded: { kind: 'dtcg', path: t.path, file: t.file }, also: { ...css, why } })
      }
      if (t.axis === 'type' && fontTokens.has(t.name)) {
        const themeFile = tokenConfig?.file ?? 'the theme config'
        if (fontTokens.get(t.name) === t.px) dtcg.alsoDeclared.push({ name: t.name, recorded: { kind: 'theme', file: themeFile, key: `theme.fontSize.${t.name}` }, also: { kind: 'dtcg', path: t.path, file: t.file } })
        else dtcg.skips.push({ file: at, reason: CONFLICTING_TOKEN_VALUE, detail: `${t.name} is ${fontTokens.get(t.name)}px in ${themeFile}'s theme.fontSize, and ${t.px}px as DTCG token ${t.path} in ${t.file} — the theme value is the one recorded, the DTCG value is not; make the two agree` })
        continue
      }
      dtcgTokens.set(t.name, t)
      if (t.axis === 'palette') { colorTokens.add(t.name); declaredColorNames.add(t.name) }
      else if (t.axis === 'type') fontTokens.set(t.name, t.px)
      else if (t.axis === 'spacing') { spacingScaleValues.add(t.px); if (!dtcgSpacingNameByPx.has(Math.abs(t.px))) dtcgSpacingNameByPx.set(Math.abs(t.px), t.name); addHolder(dtcgSpacingNamesByPx, Math.abs(t.px), t.name) }
    }
  }
  // Issue #328 — a token source of a type no reader takes (not a stylesheet, not JS/TS, not the
  // theme config, not a JSON / `.tokens` design token file): named, never silently unread.
  const unsupportedTokenSources = files.filter((f) => !STYLESHEET_RE.test(f) && !TOKEN_SOURCE_JSTS_RE.test(f) && !TOKEN_CONFIG_RE.test(f) && !DTCG_FILE_RE.test(f))
    .map((f) => ({ file: path.relative(root, f), reason: UNSUPPORTED_TOKEN_SOURCE, detail: `a ${path.extname(f) || 'extension-less'} file — dna reads stylesheets (.css, .scss, .less, .pcss), JS/TS and W3C design token files (.json, .tokens) as token sources; nothing in this file was read. Take it out of "tokenSources", or export its tokens as DTCG JSON` }))
  // `.dna/identity.yaml` is CANONICAL when present (cfg.identity, attached by
  // loadConfig): its palette/scales feed the model — an identity that is written but
  // never read has zero effect on behaviour, which defeats `dna start` entirely.
  // Identity values UNION with code-derived ones (the identity can introduce tokens the
  // config lacks; full replacement lands when projects commit the identity as the only
  // source), except the type scale and grid, which the identity overrides outright.
  const fontPx = new Set()
  const paletteValues = new Set()
  const paletteValueByKey = new Map() // #275 — `colorKey` → the first palette value with that key (see paletteValueOf)
  const paletteNameByValue = new Map() // normalized colour value → identity palette name (for prefer-token-class messages)
  // #314 — the same map keeping EVERY holder: normalized colour → all palette names whose value is
  // that colour. `paletteNameByValue` keeps the first and stays for single-name callers; anything
  // that says which token(s) hold a colour (dna resolve, prefer-token-class) reads this one.
  const paletteNamesByValue = new Map()
  const fontNameByPx = new Map()       // font size (px) → identity type token name (for prefer-token-class messages)
  const fontNamesByPx = new Map()      // #408 — font size (px) → EVERY identity type token holding it (see tokenHolders)
  const primitives = new Set()       // tier: primitive — raw values other tokens point at
  const semanticByValue = new Map()  // resolved value → semantic token name (for prefer-semantic)
  // #540 — each identity palette entry's resolved value, by `colorKey`: what prefer-semantic's
  // suggestion looks a primitive up by (core/bind.mjs `semanticSuggestion`), so the rules read no
  // identity of their own (they used to read `cfg.identityPalette`, the same entries)
  const paletteResolvesKey = new Map()
  // Issue #478 — the tier `prefer-semantic` reads for a palette entry: its own, except around an
  // @theme bridge (`themeBridges`, above). `dna start` infers tiers with the bridge counted as a
  // token that refers to `--x`, so `--x` is a primitive and `--color-x` a semantic even when
  // nothing else refers to `--x`. Read here instead: a `--x` that only its bridge refers to is no
  // primitive, and the bridge takes the tier of `--x` (`bg-ocean` is a primitive use when
  // `--brand: var(--ocean)` makes `--ocean` one). A bridge whose `--x` has no palette entry keeps
  // its own tier. Without a bridge, every entry's own tier, as before.
  const paletteEntry = (n) => { const p = cfg.identity?.palette; const v = p && Object.hasOwn(p, n) ? p[n] : undefined; return v == null ? undefined : typeof v === 'string' ? { value: v } : v }
  const bridgedStems = new Set(themeBridges.values())
  const ownTier = (n, e) => (e.tier === 'primitive' && bridgedStems.has(n) && !referencedApartFromBridges.has(n) ? undefined : e.tier)
  const tierOf = (n, e) => {
    if (!themeBridges.has(n)) return ownTier(n, e)
    const stem = themeBridges.get(n)
    const x = paletteEntry(stem)
    return x ? ownTier(stem, x) : e.tier
  }
  if (cfg.identity) {
    for (const [n, entry] of Object.entries(cfg.identity.palette)) {
      const e = typeof entry === 'string' ? { value: entry } : entry
      // colorTokens (NOT varDefs) — every identity palette entry, declared or
      // observed-only, is a name literal-usage resolvers/rules may legitimately
      // recognize (e.g. `bg-blue-dark`, bind.mjs). varDefs is different: its
      // ONLY consumer contract (see its declaration above, "for ghost-tokens") is
      // "names that are real, var()-referenceable CSS custom properties." An
      // observed-only entry's name is a synthesized DISPLAY label `dna start`
      // invented for a human reading identity.yaml — it was never declared as
      // `--name: value` anywhere in source and can never legitimately appear inside
      // a `var(--name)` call, so it must never enter varDefs (issue #130: doing so
      // made ghost-tokens fabricate "unused custom property" warnings for entries
      // prefer-token-class recommends using in the very same run). Declared entries
      // don't need adding here either — they're already collected directly from
      // tokenSources CSS by the base scan above (identity.yaml has no declared
      // entry that scan wouldn't already have found, since `dna start` derives
      // identity.yaml's declared palette from that exact same source).
      colorTokens.add(n)
      // the VALUES are part of the identity too: a literal that IS a palette colour is
      // the codebase's own colour, not a foreign one — "these are your colors" must not
      // be followed by "you may not use your colors" on the very next command.
      // #175 — `looksLikeColorValue` is the same prefix test this line always used,
      // widened to the modern colour functions (core/color-forms.mjs); a palette entry
      // declared as `oklch(...)` now enters the comparison map like any other.
      // #275 — relative colour syntax is computed, never a value: an entry holding one (an
      // adoption or a declaration recorded by an older dna) enters no comparison map, and
      // `dna start --force` names it (core/start.mjs).
      for (const v of [e.value, e.resolves]) if (v && looksLikeColorValue(v) && !isRelativeColorSyntax(v)) { const h = normColor(v); if (h) { paletteValues.add(h); if (!paletteValueByKey.has(colorKey(h))) paletteValueByKey.set(colorKey(h), h); if (!paletteNameByValue.has(h)) paletteNameByValue.set(h, n); const held = paletteNamesByValue.get(h) ?? []; if (!held.includes(n)) { held.push(n); paletteNamesByValue.set(h, held) } } }
      // tier is OPTIONAL and inferred — a flat identity has none of these fields, and
      // then primitives/semanticByValue stay empty and nothing tier-related activates.
      const tier = tierOf(n, e)
      // as the entry is written (a bare string entry has neither field, and suggests nothing, as before)
      { const rv = entry && (entry.resolves ?? entry.value); const k = rv ? colorKey(rv) : null; if (k) paletteResolvesKey.set(n, k) }
      if (tier === 'primitive') primitives.add(n)
      if (tier === 'semantic') { const rv = colorKey(e.resolves ?? e.value); if (rv && !semanticByValue.has(rv)) semanticByValue.set(rv, n) } // #316 — by `colorKey`, and looked up by it (rules.mjs)
    }
    declaredFontTokens = new Map(fontTokens)
    for (const [n, px] of Object.entries(cfg.identity.type)) { fontTokens.set(n, px); fontPx.add(px); if (!fontNameByPx.has(px)) fontNameByPx.set(px, n); addHolder(fontNamesByPx, px, n) }
  }
  for (const px of fontTokens.values()) fontPx.add(px)
  // spacingScale: the declared scale ARRAY (distinct from `scale`, the grid number).
  // null when nothing declared it — the overwhelming majority of projects, where
  // `off-grid-spacing` stays on pure grid-divisibility (see rules.mjs). Code-derived
  // (theme.spacing, above) is the fallback; `.dna/identity.yaml`'s own `spacingScale`
  // — written by `dna start` from that same theme.spacing extraction, or hand-edited —
  // is CANONICAL and overrides it outright, same convention as the type scale/grid above.
  let spacingScale = spacingScaleValues.size ? new Set(spacingScaleValues) : null
  if (cfg.identity?.spacingScale?.length) spacingScale = new Set(cfg.identity.spacingScale)
  // declaredScale (issue #124) — CSS custom-property values `dna start` captured as
  // real, well-formed lengths that failed the color-form check (see start.mjs's
  // `isValidLengthValue`). Unlike spacingScale (a curated Tailwind theme.spacing config),
  // this is raw, unreviewed CSS custom-property extraction — a fallback source for
  // `off-grid-spacing`'s `mode: "scale"` precedence chain (core/lint.mjs), one rung below
  // spacingScale, never a replacement for it.
  const declaredScale = cfg.identity?.declaredScale?.length ? new Set(cfg.identity.declaredScale) : null
  // spacingNameByPx (issue #250) — px → the name a human gave an adopted spacing step
  // (`dna allow spacing 14 --as gutter`, or a hand-recorded `scales.spacingScaleAdopted`
  // entry). `spacingScale` itself stays a bare membership set; this only lets
  // `dna resolve` and `prefer-token-class` say the name instead of the px, the way the
  // type and radius axes already do. `step-<px>` is NOT a name: it is the label
  // `dna allow spacing` writes when no `--as` is given — text the tool generated, which
  // must not be handed back as if it were an identifier someone chose
  // (packages/dna/CLAUDE.md, "a synthetic display name … is not a codebase identifier").
  // Those values keep resolving exactly as before: on the scale, with no token name.
  // spacingAdopted (issue #281) — every px those same entries hold, named or not: the
  // values the project chose to keep with `dna allow spacing`. `off-grid-spacing` treats
  // them as legal in every mode (rules.mjs) — the adoption is the decision, and in grid
  // mode nothing else reads it.
  const spacingNameByPx = new Map()
  const spacingNamesByPx = new Map() // #408 — px → EVERY name an adopted step or a DTCG spacing token gives it (see tokenHolders)
  const spacingAdopted = new Set()
  for (const [n, e] of Object.entries(cfg.identity?.spacingScaleAdopted || {})) {
    const px = entryPx(e?.value)
    if (px == null) continue
    spacingAdopted.add(Math.abs(px))
    // (the generated label, also as an identity written before the rounding spelled it)
    if (n === `step-${px}` || n === `step-${String(e.value).trim()}`) continue
    // #443 — held under its MAGNITUDE, as DTCG spacing is and as every reader looks a step up
    // (a hand-recorded `-6` step is the 6 step: `dna resolve` and `prefer-token-class` name it)
    if (!spacingNameByPx.has(Math.abs(px))) spacingNameByPx.set(Math.abs(px), n)
    addHolder(spacingNamesByPx, Math.abs(px), n)
  }
  // #328 — a step a DTCG spacing token declares, under the token's name (an adopted name wins)
  for (const [px, n] of dtcgSpacingNameByPx) if (!spacingNameByPx.has(px)) spacingNameByPx.set(px, n)
  for (const [px, names] of dtcgSpacingNamesByPx) for (const n of names) addHolder(spacingNamesByPx, px, n)
  // spacingObserved/fontSizeObserved (issue #129) — the review-only usage candidates
  // `dna start` writes to `.dna/identity.yaml` (issue #115) but that, until now, were
  // never read back into the model at all (write-only artifact). Exposed here as Sets
  // purely so `prefer-token-class` (core/rules.mjs) can match an arbitrary class's value
  // against them — bringing spacing/font-size to parity with how color already works
  // (matched the moment it's observed once, no manual promotion step required). These
  // are NOT part of `off-grid-spacing`/`arbitrary-values` enforcement — same "review
  // only, not enforced" contract `dna start` documents for them.
  // Issue #281 — `dna start` observes spacing by magnitude and no longer writes a negative
  // step. An identity written before that may still hold one (`spacing--10`): it is read
  // as its magnitude, which is what the next `dna start --force` records in its place.
  const spacingObserved = cfg.identity?.spacingObserved?.length ? new Set(cfg.identity.spacingObserved.map(Math.abs)) : null
  const fontSizeObserved = cfg.identity?.fontSizeObserved?.length ? new Set(cfg.identity.fontSizeObserved) : null
  // radius (issue #135) — MEMBERSHIP-based, like palette/scales.type, not grid-
  // divisibility like spacing's default. `radiusScale` is null (not empty) when the
  // identity carries no reviewed `scales.radius` entries at all, same "no key at all when
  // nothing found" tri-state convention as spacingScale/declaredScale above — a project
  // with no identity, or one that hasn't reviewed a radius scale yet, has every radius
  // declaration flagged except the idiom set (mirrors how model.fontPx being empty flags
  // every font-size declaration today). `radiusIdioms` ALWAYS resolves to a real Set —
  // either the identity's own reviewed list, or DEFAULT_RADIUS_IDIOMS — since the idiom
  // guarantee ("pill/circle is categorically legal") is meant to hold even before a
  // project has ever run `dna start`.
  const radiusScale = cfg.identity?.radius && Object.keys(cfg.identity.radius).length ? new Set(Object.values(cfg.identity.radius)) : null
  const radiusNameByPx = new Map()
  const radiusNamesByPx = new Map() // #408 — px → EVERY identity radius token holding it (see tokenHolders)
  if (cfg.identity?.radius) for (const [n, px] of Object.entries(cfg.identity.radius)) { if (!radiusNameByPx.has(px)) radiusNameByPx.set(px, n); addHolder(radiusNamesByPx, px, n) }
  const radiusIdioms = new Set(cfg.identity?.radiusIdioms?.length ? cfg.identity.radiusIdioms : DEFAULT_RADIUS_IDIOMS)
  // fonts (issue #284) — MEMBERSHIP, by `fontKey`. `null` when the identity has no `fonts`
  // block: `font-family-allowlist` is then inert, and the resolvers emit no font item at
  // all (`readFonts`), so a project without the block is read exactly as before.
  const fontFamilies = cfg.identity?.fonts ? new Map() : null
  for (const [n, e] of Object.entries(cfg.identity?.fonts || {})) if (e?.value != null && !fontFamilies.has(fontKey(e.value))) fontFamilies.set(fontKey(e.value), n)
  // Issue #537 — learned engine only: every value a system source declares BY NAME — a theme
  // config's own colours, sizes and steps, an `@theme` colour's class stem, and the framework's
  // defaults on each axis the project does not override — as kind → name → `{ px?, source, file? }`.
  // `source` says where it came from (`tailwind-default`, `tailwind-theme`, `tailwind-config`), so a
  // finding can say so. Read by core/bind.mjs (`Bound.declared`). Null on the old engine.
  // Issue #598 — a default entry marked `permitted` (a step the framework's scale allows without
  // naming it, core/source-tailwind-defaults.mjs) is NOT declared: it goes to `permittedValues`
  // (kind → name → `{ px, source }`), which core/system-declared.mjs hands to the tiers as a value
  // usage may make a convention. A name the project declares itself stays its own (`put` first).
  let declaredValues = null
  let permittedValues = null
  if (defaults) {
    declaredValues = new Map([['spacing', new Map()], ['fontSize', new Map()], ['color', new Map()]])
    permittedValues = new Map([['spacing', new Map()]])
    const put = (kind, name, rec) => { const m = declaredValues.get(kind); if (m && !m.has(name)) m.set(name, rec) }
    for (const d of tw?.declared ?? []) if (d.kind !== 'fontFamily') put(d.kind, d.name, { ...(d.px != null ? { px: d.px } : {}), source: TAILWIND_CONFIG.id, file: d.file })
    for (const d of theme4?.declared ?? []) if (d.kind === 'color') put('color', d.stem, { source: TAILWIND_THEME.id, file: d.file, line: d.line })
    for (const d of [...(twAll?.declared ?? []), ...(theme4All?.declared ?? [])]) {
      if (d.source === undefined) continue
      const { kind, name, permitted, ...rec } = d
      // #754 — a default size `@theme` sets to a value dna does not read: still declared, as before,
      // marked as not known to be the px the class has
      if (!permitted) { put(kind, name, kind === 'fontSize' && themeSizeUnread(propDefs, name, declaredLength) ? { ...rec, valueUnread: true } : rec); continue }
      const m = permittedValues.get(kind)
      if (m && !m.has(name) && !declaredValues.get(kind)?.has(name)) m.set(name, rec)
    }
  }
  // Issue #538 — learned engine only: the usage counts of `.dna/usage.json` (core/usage-file.mjs),
  // loaded as Maps — `usage.entries`: `kind \0 prop \0 value` → { kind, prop, value, uses, files: Set }.
  // `usage` is null when there is no such file, or it is not read (`usageProblem` says why).
  // Absent on the old engine, which never reads the file.
  const usageRead = defaults ? readUsage(root) : null
  // Issue #570 — learned engine only: the TS/JS theme objects (core/source-ts-theme.mjs), read
  // statically: `{ declared, notes, themes }`. core/system-declared.mjs declares each value; the
  // JS/TS reader marks a theme's definitions (core/resolvers.mjs `readerOpts`); `dna check` names
  // every theme read and every value not read. Absent on the old engine.
  const tsThemeSource = sources.get(TS_THEME.id)
  const tsThemes = tsThemeSource ? { declared: tsThemeSource.declared, notes: tsThemeSource.notes, themes: tsThemeSource.outcome?.themes ?? [] } : null
  // Issue #599 — learned engine only: the SCSS `$variables` and Less `@variables`
  // (core/source-style-vars.mjs), read statically: `{ declared, notes, files }`. core/system-declared.mjs
  // declares each value; `dna check` and `dna start` name what was read and what was not. Absent on
  // the old engine.
  const styleVarSource = sources.get(STYLE_VARIABLES.id)
  const styleVariables = styleVarSource ? { declared: styleVarSource.declared, notes: styleVarSource.notes, files: styleVarSource.outcome?.files ?? [] } : null
  // Issue #2: the Tailwind 3 class prefix, a reader setting (`readerOpts`, core/resolvers.mjs).
  // Absent without one, so every other project's model and reader options are what they were.
  const classPrefix = await resolveClassPrefix(root, twAll?.outcome ?? null, expanded.files)
  const model = {
    ...(classPrefix.prefix ? { classPrefix: classPrefix.prefix } : {}),
    ...(classPrefix.problem ? { classPrefixNotRead: classPrefix.problem } : {}),
    ...(tsThemes ? { tsThemes } : {}), // #570 — see above; absent on the old engine
    ...(styleVariables ? { styleVariables } : {}), // #599 — see above; absent on the old engine
    ...(declaredValues ? { declaredValues } : {}), // #537 — see above; absent on the old engine
    ...(permittedValues ? { permittedValues } : {}), // #598 — see above; absent on the old engine
    ...(usageRead ? { usage: usageRead.usage, ...(usageRead.problem ? { usageProblem: usageRead.problem } : {}) } : {}), // #538
    scale: cfg.identity?.spacing ?? cfg.scale ?? 4,
    spacingScale, // Set<px> | null — see comment above; grid number (`scale`) is always primary/default
    spacingNameByPx, // px → human-given adopted spacing name (dna resolve / prefer-token-class messages); empty when none
    spacingNamesByPx, // #408 — px → every such name (read through tokenHolders)
    spacingAdopted, // Set<px> — values adopted with `dna allow spacing`; legal to off-grid-spacing in every mode; empty when none
    declaredScale, // Set<px> | null — see comment above; fallback source below spacingScale in off-grid-spacing's scale-mode chain
    spacingObserved, // Set<px> | null — see comment above; prefer-token-class match source only, never enforcement
    fontSizeObserved, // Set<px> | null — see comment above; prefer-token-class match source only, never enforcement
    tokenSourceFiles: new Set(files.map((f) => path.relative(root, f))),
    varDefs,
    unsupportedCustomProps, // #262 — see the doc comment above; empty on almost every project
    colorTokens,
    declaredColorNames, // #369 — see its declaration: the colour names the code declares
    themeColorStems, // #469 — Tailwind 4 `@theme` colour token name (`color-x`) → its class stem (`x`)
    themeColorByStem, // #469 — the same, class stem → token name (how `bg-x` is read back)
    themeConfigColorNames, // #663 — the colour names the Tailwind 3 config's theme declares (core/bind.mjs)
    themeConfigTokens, // #663 — its colours and radius steps as written, for `dna start`
    theme4Fonts, // #3: the font families a Tailwind 4 `@theme` declares (`--font-<key>`)
    declaredLength, // #3: (name, value) → px | null, core/calc-length.mjs
    theme4Lengths, // #663 — Tailwind 4 `@theme` `--text-*` / `--radius-*` lengths, by custom property name
    theme4TypeNames, // #673 — the `fontTokens` names the `@theme` declares (`dna start` still scans the CSS sizes)
    fontTokens,
    fontPx, // the SET OF SIZES in the scale — CSS decls validate against values, not names
    paletteValues, // normalized identity colour VALUES — a literal that IS a palette colour is legal
    paletteValueByKey, // #275 — `colorKey` → palette value, for a literal spelled with other separators
    paletteNameByValue, // normalized colour value → identity palette name (prefer-token-class messages)
    paletteNamesByValue, // #314 — normalized colour value → every palette name holding it, in a deterministic order (see colourHolders)
    fontNameByPx, // font size (px) → identity type token name (prefer-token-class messages)
    fontNamesByPx, // #408 — font size (px) → every identity type token holding it (read through tokenHolders)
    // Issue #253 — the executed theme config's outcome: `null` (no config among the token
    // sources), `{ file, loaded: true }`, or `{ file, loaded: false, reason, detail }`.
    // `file` is root-relative. "Loaded and declares nothing" is `loaded: true`.
    // #638 — learned engine only: `defaultsAssumed` (`{ assumed, detail | why }`) when the config did not load
    tokenConfig: tokenConfig ? (tokenConfig.loaded ? { file: tokenConfig.file, loaded: true } : { file: tokenConfig.file, loaded: false, reason: tokenConfig.reason, detail: tokenConfig.detail, ...(tokenConfig.defaultsAssumed ? { defaultsAssumed: tokenConfig.defaultsAssumed } : {}) }) : null,
    // Issue #261 — further theme configs that matched the token sources and were not
    // executed: `[{ file, reason: 'config-not-read', detail }]`, empty on almost every
    // project. Read both through `themeConfigSkips(model)`, never one without the other.
    tokenConfigsNotRead: tokenConfig?.notRead ?? [],
    // Issue #358 — the declared dark-mode variant (`darkModeVariant`, core/token-scopes.mjs):
    // `{ selector, config, declared, notRead }`. `dna start` chooses every custom property's
    // value with it, as `fontProps` above was chosen.
    darkVariant,
    // Issue #362 — every custom property's definitions in the token sources, in declaration
    // order (`customPropDefinitions`: `{ value, context, segments, file, line, interpolated }`),
    // name → list. `dna check` and `dna doctor` compare a pinned identity value with the one
    // `chooseDefinition` reads from these (core/pinned.mjs), as `dna start` does.
    propDefinitions: propDefs,
    // Issue #362 — the type steps the token sources declare (theme `fontSize`, DTCG type
    // tokens), name → px, WITHOUT the identity's own steps that `fontTokens` folds in: what
    // `dna start` reads a type step from, so a pinned type entry is compared with the code.
    declaredFontTokens: declaredFontTokens ?? new Map(fontTokens),
    // Issue #277 — read theme keys written as functions that were not evaluated
    // (`{ section, detail }`; reported through `themeConfigSkips`), and theme spacing /
    // fontSize values that are not lengths (`{ section, key, value }`; named by `dna start`).
    tokenSectionsNotRead: tokenConfig?.loaded ? tokenConfig.sectionsNotRead ?? [] : [],
    // Issue #324 (item 2) — theme keys dna does NOT read whose function fails as Tailwind
    // calls it (`{ section, detail }`; read through `themeKeysFailing(model)`). Not a skip.
    tokenKeysFailing: tokenConfig?.loaded ? tokenConfig.keysFailing ?? [] : [],
    themeValuesNotRead,
    primitives, // tier-annotated primitives (empty in flat projects — then tier logic is inert)
    semanticByValue, // `colorKey` of the resolved value → semantic token (prefer-semantic suggestions)
    paletteResolvesKey, // #540 — palette entry name → `colorKey` of its resolved value (prefer-semantic's lookup)
    radiusScale, // Set<px> | null — reviewed identity radius scale (membership enforcement)
    radiusNameByPx, // px → identity radius token name (prefer-token-class messages)
    radiusNamesByPx, // #408 — px → every identity radius token holding it (read through tokenHolders)
    radiusIdioms, // Set<string> ("999px", "50%", ...) — always legal, identity-set or DEFAULT_RADIUS_IDIOMS
    fontFamilies, // Map<fontKey, identity fonts entry name> | null — see comment above
    classAttributes: readClassAttributes(cfg).names, // #5: the `classAttributes` config key: attribute names read like `className`
    classHelpers: readClassHelpers(cfg).helpers, // #473 — the `classHelpers` config key, validated: `[{ name, merges }]`, extra helpers read inside a className (merges null: not known; the problems are named by `dna check` / doctor)
    variantModules: readVariantModules(cfg).modules, // #482 — the `variantModules` config key, validated: Map<specifier, 'cva'|'tv'> (empty when absent)
    readFonts: fontFamilies != null, // whether the resolvers emit `fontFamily` items (`dna start` turns it on for its own scan)
    fontProps, // Map<custom property, { stack, file, line, value }> — see comment above
    themeFontStacks, // [{ key, stack }] — the loaded theme's fontFamily; empty when none
    // Issue #328 — the DTCG token files' outcome (`readDtcgSources`, core/dtcg.mjs): `{ tokens,
    // skips, files, tokenAxes }`, or null when no JSON token file is among the token sources.
    // `dtcgTokens` is the declared set: name → token record, every token `dna start` records.
    dtcg,
    dtcgTokens,
    unsupportedTokenSources, // #328 — `[{ file, reason: 'unsupported-token-source', detail }]`; empty on almost every project
  }
  sourceResults.set(model, sources) // #618 — read by core/declared-in-change.mjs only, never serialised
  return model
}

// #618 — each model's system-source results (id → result), so the base model of a change can be
// given the head's Tailwind config result instead of running a base version of the config
const sourceResults = new WeakMap()
/** The system-source results a model was built from (a Map id → result), or null. */
export const sourceResultsOf = (model) => sourceResults.get(model) ?? null

// ── tiny glob (src/**/*.css · tailwind.config.*) — no dep ─────────────────────
/** Every file the patterns match, absolute, each once: pattern by pattern in the order given,
 *  and the files of ONE pattern in project path order (#385, core/path-order.mjs — the
 *  project-relative path compared code unit by code unit, the same on every file system, OS
 *  and locale). A file matched by several patterns is listed once, at its first. */
export function expandGlobs(patterns, root) {
  const out = new Set()
  for (const pat of patterns) {
    // #402 — an entry dna cannot read matches nothing (`scopeProblems` names it)
    if (tokenSourceEntryProblem(pat)) continue
    const [base, rest] = splitGlob(pat)
    const deep = rest.includes('**')
    const fileGlob = rest.split('/').pop()
    const glob = fileGlobMatcher(nfc(fileGlob))
    const start = path.join(root, base)
    if (fs.existsSync(start) && !walkableDir(root, start, undefined, `tokenSources ${JSON.stringify(pat)}`)) continue // #613: never a directory leading out of the repository
    walk(start, deep, (f) => { if (glob.test(nfc(path.basename(f)))) out.add(f) })
  }
  return [...out]
}
/** #431 — whether `expandGlobs([pat], root)` would return a file: the same walk, stopped at the
 *  first file it would return (`scopeProblems` names a `tokenSources` entry that matches none). */
export function globMatchesAnyFile(pat, root) {
  if (tokenSourceEntryProblem(pat)) return false
  const [base, rest] = splitGlob(pat)
  const glob = fileGlobMatcher(nfc(rest.split('/').pop()))
  const start = path.join(root, base)
  if (fs.existsSync(start) && !walkableDir(root, start, undefined, `tokenSources ${JSON.stringify(pat)}`)) return false // #613: as expandGlobs
  return walk(start, rest.includes('**'), (f) => glob.test(nfc(path.basename(f))))
}
/** #431 — `s` in Unicode normalization form C, the form git stores a name in on macOS (and the
 *  one macOS's file systems give back for a name written either way): `café` written with a
 *  combining accent (NFD) and with one code point (NFC) are one name to the file system, so
 *  every comparison of a path dna reads with a path git names is made in NFC. A string of
 *  ASCII characters only is its own NFC and is returned as it is. Off macOS `s` is returned as
 *  it is (`FOLDS_UNICODE_FORM`). */
export const nfc = (s) => (FOLDS_UNICODE_FORM && /[^\x00-\x7f]/.test(s) ? s.normalize('NFC') : s)
// Only macOS: its file systems (APFS, HFS+, exFAT, FAT32 there) read both forms as one name and
// git there stores NFC. On Linux and Windows (ext4, NTFS) the two forms are two names, which
// the model's walk and the scope walk read literally — so every comparison stays literal too.
const FOLDS_UNICODE_FORM = process.platform === 'darwin'
/** The file-name part of a `tokenSources` entry as a matcher: `{ test(name) }`, whether the
 *  whole of `name` is matched. #428 — glob syntax: `*` is any run of characters (but a line
 *  end, below), `?` exactly one character (one code point, never `/`), `[…]` a class and
 *  `[!…]` / `[^…]` the class of every other character; a `]` right after the `[` (or after its
 *  `!` / `^`) is a member of the class, and `*` and `?` inside a class are themselves. `\c` is
 *  the character `c`, whatever it is (`\.`, `\\`, `\?`, `\[`; `\w` is a `w`), in a class too
 *  (`[a\-z]` is three members). Every other character is literal; an unescaped `-` between two
 *  members of a class makes a range. An unclosed `[`, a `\` at the end and a range whose ends
 *  are in the wrong order are refused (`tokenSourceEntryProblem` names them).
 *  #451 — no regular expression: #428 built one, and `*a*a*a*a*a*ab.css` against a long name
 *  backtracked for minutes (on every `start`, `check`, `doctor` and staleness call). This reads
 *  the pattern exactly as that regular expression did (every name it matched, it matches; the
 *  same refusals, with the same words), in at most pattern × name steps. It works on code
 *  points (`Array.from`), as the regular expression's `u` flag did, and keeps its two quirks:
 *  `*` does not take a line end (`\n`, `\r`, U+2028, U+2029: the regular expression's `.`), and
 *  a lone high surrogate written right before a lone low one (`\uD83D\\\uDE00`) is the one code
 *  point they make together. */
export const fileGlobMatcher = (fileGlob) => {
  const toks = globTokens(Array.from(fileGlob))
  return { test: (name) => globTokensMatch(toks, Array.from(name)) }
}
const LINE_END = new Set(['\n', '\r', '\u2028', '\u2029'])
const isHigh = (c) => c.length === 1 && c >= '\uD800' && c <= '\uDBFF'
const isLow = (c) => c.length === 1 && c >= '\uDC00' && c <= '\uDFFF'
// a lone high surrogate then a lone low one, each a literal (`get` gives an item's character,
// `undefined` for anything else), are one literal: `set` makes it (see above)
const joinSurrogates = (list, get, set) => {
  const out = []
  for (const x of list) {
    const a = out.length ? get(out[out.length - 1]) : undefined
    const b = get(x)
    if (a !== undefined && b !== undefined && isHigh(a) && isLow(b)) out[out.length - 1] = set(a + b)
    else out.push(x)
  }
  return out
}
/** The pattern's code points as tokens: `{ star }`, `{ one }` (a `?`), `{ lit }`, or
 *  `{ not, ranges }` (a class: `[lo, hi]` code point ranges). Throws, as #428's regular
 *  expression did not compile, with the words `regexProblem` reads. */
function globTokens(chars) {
  const toks = []
  let reversed = false
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i]
    if (c === '\\') {
      if (i + 1 >= chars.length) throw new Error('a "\\" at the end')
      toks.push({ lit: chars[++i] })
    } else if (c === '*') { // a run of `*` means what one does (#428)
      if (!toks.length || !toks[toks.length - 1].star) toks.push({ star: true })
    }
    else if (c === '?') toks.push({ one: true })
    else if (c !== '[') toks.push({ lit: c })
    else {
      i++
      const not = chars[i] === '!' || chars[i] === '^'
      if (not) i++
      const atoms = [] // `{ c, dash }`: `dash` for an unescaped `-`, which can make a range
      if (chars[i] === ']') { atoms.push({ c: ']' }); i++ }
      let closed = false
      for (; i < chars.length; i++) {
        const d = chars[i]
        if (d === ']') { closed = true; break }
        if (d === '\\' && i + 1 < chars.length) atoms.push({ c: chars[++i] })
        else atoms.push({ c: d, dash: d === '-' })
      }
      if (!closed) throw new Error('Unterminated character class')
      const members = joinSurrogates(atoms, (a) => (a.dash ? undefined : a.c), (c) => ({ c }))
      const ranges = []
      // `a-z` is a range wherever a `-` stands between two members; a `-` first or last is itself
      for (let k = 0; k < members.length;) {
        const lo = members[k].c.codePointAt(0)
        if (k + 2 < members.length && members[k + 1].dash) {
          const hi = members[k + 2].c.codePointAt(0)
          if (lo > hi) reversed = true
          ranges.push([lo, hi])
          k += 3
        } else { ranges.push([lo, lo]); k++ }
      }
      toks.push({ not, ranges })
    }
  }
  // the regular expression was compiled after the whole pattern was read: a range in the wrong
  // order is named only when nothing above was
  if (reversed) throw new Error('Range out of order in character class')
  return joinSurrogates(toks, (t) => t.lit, (lit) => ({ lit }))
}
// whether name code point `ch` is what token `t` (not a `*`) reads
const tokenTakes = (t, ch) => {
  if (t.one) return ch !== '/'
  if (t.lit !== undefined) return ch === t.lit
  const cp = ch.codePointAt(0)
  return t.ranges.some(([lo, hi]) => cp >= lo && cp <= hi) !== t.not
}
/** Whether tokens `toks` match the whole of `s` (code points). The greedy two-pointer glob
 *  match with one `*` to go back to: a mismatch after a `*` lets that `*` take one more
 *  character and retries from there, so no step is repeated more than pattern × name times. A
 *  name holding a line end, which no `*` takes, is read through every state at once instead
 *  (going back to the last `*` alone cannot cross one), in the same bound. */
function globTokensMatch(toks, s) {
  if (s.some((c) => LINE_END.has(c))) return globTokensMatchAll(toks, s)
  let p = 0
  let n = 0
  let starP = -1
  let starN = 0
  while (n < s.length) {
    const t = toks[p]
    if (t && t.star) { starP = p++; starN = n; continue }
    if (t && tokenTakes(t, s[n])) { p++; n++; continue }
    if (starP < 0) return false
    p = starP + 1
    n = ++starN
  }
  while (p < toks.length && toks[p].star) p++
  return p === toks.length
}
function globTokensMatchAll(toks, s) {
  const close = (on) => { for (let p = 0; p < toks.length; p++) if (on[p] && toks[p].star) on[p + 1] = 1; return on }
  let on = new Uint8Array(toks.length + 1)
  on[0] = 1
  close(on)
  for (const ch of s) {
    const next = new Uint8Array(toks.length + 1)
    for (let p = 0; p < toks.length; p++) {
      if (!on[p]) continue
      if (toks[p].star) { if (!LINE_END.has(ch)) next[p] = 1 }
      else if (tokenTakes(toks[p], ch)) next[p + 1] = 1
    }
    on = close(next)
  }
  return on[toks.length] === 1
}
/** Issue #402 — the ONE check of a `tokenSources` entry, which every reader of the key asks
 *  first (`expandGlobs`, `globMatches`, `tokenSourcePathspecProblem`, and through them
 *  `expandTokenSources`, `startSourceFiles` and identity staleness): `null` for an entry dna
 *  reads, else `{ notAString, why }` for one it cannot — not a string, a NUL character (no
 *  file name holds one, and git cannot be handed one), a file-name part `fileGlobMatcher`
 *  refuses (an unclosed `[`, a `\` at the end, a range in the wrong order), or (#403) an absolute path
 *  (`/styles/*.css`; on Windows `C:/x` too): `/` is the file system's root, and the model used
 *  to read such an entry under the project root while staleness refused it, so every reader
 *  refuses it now (`absolute: true`; `tokenSourceEntryLine` gives the entry to write
 *  instead). Such an entry matches nothing; it is
 *  named once by `scopeProblems` (`dna start`, `dna check`, `dna doctor`'s `scan-paths`) and
 *  listed as not counted for staleness, and the other entries are read as before. Both the
 *  entry as written (what `expandGlobs` walks) and normalised (what `globMatches` asks) are
 *  tried, so neither reader can fail on an entry the other passed. */
export function tokenSourceEntryProblem(pat) {
  if (typeof pat !== 'string') return { notAString: true, why: 'not a string' }
  if (pat.includes('\0')) return { notAString: false, why: 'a NUL character' }
  for (const p of [pat, path.posix.normalize(pat)]) {
    const fileGlob = splitGlob(p)[1].split('/').pop()
    try { fileGlobMatcher(fileGlob) } catch (e) { return { notAString: false, why: regexProblem(e, fileGlob) } }
  }
  // #403 — after the pattern checks, so the entry the line proposes instead is one dna reads
  if (pat.startsWith('/') || path.isAbsolute(pat)) return { notAString: false, absolute: true, why: 'an absolute path' }
  return null
}
/** `p` (absolute) with its longest existing leading part resolved through symlinks; a part that
 *  does not exist is kept as written below it. `dna`'s scope (core/scope.mjs) places an
 *  absolute entry with it too. */
export function realExisting(p) {
  for (let head = p, tail = ''; ; tail = path.join(path.basename(head), tail), head = path.dirname(head)) {
    try { return path.join(fs.realpathSync(head), tail) } catch { if (path.dirname(head) === head) return p }
  }
}
const posixRel = (from, to) => path.relative(from, to).split(path.sep).join('/')
const leavesRoot = (rel) => rel === '..' || rel.startsWith('../') || path.isAbsolute(rel)
/** #403 — an absolute `tokenSources` entry written relative to the project root, normalised
 *  (`/./styles/*.css` is `styles/*.css`), or `''` when no entry would mean what it names:
 *   1. it lies inside `ROOT`, compared as written and, failing that, as real paths (a root
 *      reached through a symlink, `/tmp/p` for `/private/tmp/p`): its root-relative path;
 *   2. else, when the project holds its literal part without the leading `/` (on Windows, the
 *      drive) — what the model read it as before #403: that (`/styles/*.css` → `styles/*.css`);
 *   3. else (#431), when its literal part is the file system root (`/`, `//`, `/..`) or a
 *      directory that holds the project root (its parent, `<parent>/*.css`): `''`;
 *   4. else, when its literal part exists outside the project: its path from the project root
 *      (`../shared/tokens.css`), which the not-counted-for-staleness line then names as
 *      outside the project — the truth about it, never a relative entry that silently
 *      matches nothing;
 *   5. else `''` (the line says to write a path inside the project). */
function relativeEntry(pat, ROOT) {
  const rest = splitGlob(pat)[1]
  // the literal part as written (`/` for `/*.css`), not `splitGlob`'s `.` for an empty one
  const literal = pat.slice(0, pat.length - rest.length) || '/'
  const proposal = (rel) => { const n = path.posix.normalize(rel); return n === '.' ? '' : n }
  const abs = path.resolve(pat)
  for (const [r, a] of [[path.resolve(ROOT), abs], [realExisting(path.resolve(ROOT)), realExisting(abs)]]) {
    const rel = posixRel(r, a)
    if (!leavesRoot(rel)) return proposal(rel)
  }
  const stripped = proposal(pat.replace(/^(?:[A-Za-z]:)?[\\/]+/, ''))
  // its literal part: the directory a glob is walked from, or the whole path of a plain file
  const strippedLiteral = splitGlob(stripped)[1].includes('*') ? splitGlob(stripped)[0] : stripped
  if (stripped && !leavesRoot(stripped) && fs.existsSync(path.join(ROOT, strippedLiteral))) return stripped
  // #431 — a literal part that is the file system root or holds the project (`/`, `//`, `/..`,
  // the project's parent): a path to it from the root reads nothing a person meant
  const holdsRoot = [[path.resolve(literal), path.resolve(ROOT)], [realExisting(path.resolve(literal)), realExisting(path.resolve(ROOT))]]
    .some(([dir, r]) => path.dirname(dir) === dir || !leavesRoot(posixRel(dir, r)))
  if (holdsRoot) return ''
  if (fs.existsSync(path.resolve(literal))) return proposal(posixRel(realExisting(path.resolve(ROOT)), realExisting(abs)))
  return ''
}
// Why the file-name pattern did not compile (V8: `Invalid regular expression: /^[ab\.css$/:
// Unterminated character class`), said of the pattern as written, not of the regular expression.
// #451 — `fileGlobMatcher` throws the words V8 used, so every reason is worded as before.
function regexProblem(e, _fileGlob) {
  const v8 = String(e?.message ?? e).split(': ').pop()
  if (/unterminated character class/i.test(v8)) return 'unclosed "["'
  return v8.charAt(0).toLowerCase() + v8.slice(1)
}
/** #402 — whether a `stalenessNotCounted` entry is one dna cannot read at all
 *  (`tokenSourceEntryProblem`), whose fix is `TOKEN_SOURCE_ENTRY_FIX`, not a path inside the project. */
export const unreadableTokenSource = (x) => tokenSourceEntryProblem(x.pattern) !== null
/** #402 — the fix for a `tokenSources` entry dna cannot read: `dna doctor`'s `scan-paths` line
 *  and the not-counted-for-staleness advice give the same one. */
export const TOKEN_SOURCE_ENTRY_FIX = 'in "tokenSources", write each such entry as a string naming a file or a glob relative to the project root (no leading "/", no NUL character, every "[" closed by a "]", no "\\" at the end), or take it out'
/** #403 — the fix for a `tokenSources` entry dna reads but staleness cannot count (outside the
 *  project, or empty): what clears the `⚠`. The not-counted line (`stalenessNotCountedLine`)
 *  and `dna doctor`'s identity fix give the same one. There is no setting that accepts it:
 *  the line is true for as long as the entry is there. */
export const TOKEN_SOURCE_OUTSIDE_FIX = 'list each such token source by a path inside the project in "tokenSources" to have its commits counted, or, if they need not mark the identity stale, take the entry out (dna then no longer reads its tokens either)'
/** #402 — the `⚠` sentence for a `tokenSources` entry dna cannot read (`tokenSourceEntryProblem`).
 *  #403 — an absolute entry also gets the entry to write instead (`relativeEntry`; `ROOT`
 *  places it; `''` from it says to write a path inside the project). The entry is quoted as
 *  JSON (`"a\\b/*.css"`), so it can be pasted into the config as it is. */
export const tokenSourceEntryLine = (pat, problem, ROOT) => {
  const line = `tokenSources ${JSON.stringify(pat) ?? String(pat)} ${problem.notAString ? 'is not a string' : `is not a pattern dna reads (${problem.why})`} — not read`
  if (!problem.absolute) return line
  const instead = ROOT === undefined ? '' : relativeEntry(pat, ROOT)
  return `${line}; patterns are relative to the project root: ${instead ? `write it as ${JSON.stringify(instead)}` : 'write a path inside the project'}`
}
/** #431 — the built-in `tokenSources` (`DEFAULT_CONFIG`, core/lint.mjs). */
export const DEFAULT_TOKEN_SOURCES = Object.freeze(['src/**/*.css', 'tailwind.config.*']) // generic-ok: built-in default, fully overridden by any config file
/** #431 — set (to `true`) on a config `loadConfig` made whose `tokenSources` are the built-in
 *  ones: no config file, or one without the key. A Symbol key, so no config file can set it. */
export const BUILT_IN_TOKEN_SOURCES = Symbol('tokenSources are the built-in ones')
/** #431 — whether a `tokenSources` entry that matches no file goes unnamed: `tailwind.config.*`
 *  always (`dna start`'s starter config lists it on every project, Tailwind or not), and the
 *  other built-in entries only while they are the built-in ones (`BUILT_IN_TOKEN_SOURCES`) — a
 *  config file that lists the built-in `src` glob itself is told when it matches nothing. */
export const quietWhenUnmatched = (pat, cfg) => pat === 'tailwind.config.*' || (cfg?.[BUILT_IN_TOKEN_SOURCES] === true && DEFAULT_TOKEN_SOURCES.includes(pat)) // generic-ok: built-in default
/** #431 — the phrase every no-match line carries (`tokenSourceNoMatchLine`); doctor's
 *  `scan-paths` fix finds those lines by it. */
export const MATCHES_NO_FILE = 'matches no file'
/** #431 — the `⚠` sentence for a `tokenSources` entry the config lists that matches no file (a
 *  typo, a folder that is not there): nothing is read through it. A `?` or `[` in its directory
 *  part is literal there (a glob character only in the file name), which the line says. */
export const tokenSourceNoMatchLine = (pat) => {
  const dirPart = splitGlob(pat)[0]
  return `tokenSources ${JSON.stringify(pat)} ${MATCHES_NO_FILE} — no token is read through it${/[?[]/.test(dirPart) ? '; "?" and "[" are glob characters only in the file name, and literal in a directory' : ''}`
}
/** #431 — the fix `dna doctor`'s `scan-paths` gives for such an entry. */
export const TOKEN_SOURCE_NO_MATCH_FIX = 'correct each "tokenSources" entry that matches no file so that it names a file or a glob relative to the project root, or take it out'
/** #403 — what `caseOnlySpelling` reads, kept for one pass over a config (`scopeReport`,
 *  core/scope.mjs): each directory's listing, read once however many entries pass through it,
 *  and the project root's real path. */
export const caseCache = () => ({ names: new Map(), rootReal: undefined })
/** #403 — the on-disk spelling of root-relative `rel` (forward slashes, normalised, inside the
 *  project) when it exists ONLY because the file system ignores case: some part of it is
 *  spelled with another case than its directory lists it (`Styles` for `styles`). `null` when
 *  every part is spelled as listed, or when it does not exist — on a case-sensitive file
 *  system a wrongly-cased path does not exist, so the answer there is always `null`. A part is
 *  matched to the listed name that is the same directory entry (`lstat`'s device and inode),
 *  never by its letters alone.
 *  Cheap for the usual entry: when the system's real path of it (`realpathSync.native`, which
 *  gives each name as it is on disk) is the root's real path and `rel` as written, every part
 *  is spelled as on disk and nothing is listed. Only an entry that differs (a case, or a
 *  symlink on the way) has its directories listed, each once per `cache`. #431 — that holds
 *  only where `realpathSync.native` gives the name on disk, not the name asked for: tested on
 *  APFS, exFAT and FAT32 (macOS), not on a network volume (SMB, NFS). So the fast answer is
 *  taken only after `realpathGivesDiskCase` confirms it for `rel`, and otherwise the
 *  directories are listed. A part that differs from its listed name only in its Unicode form
 *  (NFC / NFD, `nfc`) is no case mismatch: git and `globMatches` read both as one name. */
export function caseOnlySpelling(ROOT, rel, cache = caseCache()) {
  let real
  try { real = fs.realpathSync.native(path.join(ROOT, rel)) } catch { return null } // it does not exist
  if (cache.rootReal === undefined) { try { cache.rootReal = fs.realpathSync.native(ROOT) } catch { cache.rootReal = null } }
  if (cache.rootReal !== null && real === path.join(cache.rootReal, rel) && realpathGivesDiskCase(ROOT, rel)) return null
  const listing = (dir) => {
    if (!cache.names.has(dir)) { let n = null; try { n = fs.readdirSync(dir) } catch {} cache.names.set(dir, n && { list: n, set: new Set(n) }) }
    return cache.names.get(dir)
  }
  let dir = ROOT
  const parts = []
  let differs = false
  for (const seg of rel.split('/')) {
    if (seg === '' || seg === '.') continue
    const listed = listing(dir)
    if (!listed) return null
    const names = listed.list
    let name = seg
    if (!listed.set.has(seg)) {
      let want
      try { want = fs.lstatSync(path.join(dir, seg)) } catch { return null }
      // #431 — compared in NFC (`nfc`): a name listed with a combining accent (as exFAT lists
      // every name on macOS) is the entry written with one code point, and the reverse
      const key = nfc(seg).toLowerCase()
      name = names.find((n) => {
        if (nfc(n).toLowerCase() !== key) return false
        try { const st = fs.lstatSync(path.join(dir, n)); return st.ino === want.ino && st.dev === want.dev } catch { return false }
      })
      if (name === undefined) return null
      // a part that differs only in its Unicode form is the same name to git (`globMatches`)
      if (nfc(name) !== nfc(seg)) differs = true
    }
    parts.push(name)
    dir = path.join(dir, name)
  }
  return differs ? parts.join('/') : null
}
/** #431 — whether `realpathSync.native` can be trusted to give each part of root-relative `rel`
 *  (which exists) as it is spelled on disk: for each part holding an ASCII letter, the same
 *  part with the case of those letters swapped is asked for. Not found: the file system there
 *  compares case, so `rel`, which exists, is spelled as on disk. Found and given back with the
 *  case on disk: the call reports names as listed. Found and given back as asked (a volume
 *  that echoes the spelling, or a case-sensitive one holding both names): `false`, and the
 *  caller lists the directories. One system call per such part; nothing is listed. */
function realpathGivesDiskCase(ROOT, rel) {
  const parts = rel.split('/').filter((s) => s !== '' && s !== '.')
  for (let i = 0; i < parts.length; i++) {
    const swapped = parts[i].replace(/[A-Za-z]/g, (c) => (c === c.toLowerCase() ? c.toUpperCase() : c.toLowerCase()))
    if (swapped === parts[i]) continue
    let got
    try { got = fs.realpathSync.native(path.join(ROOT, ...parts.slice(0, i), swapped)) } catch (e) {
      if (e?.code === 'ENOENT') continue
      return false
    }
    if (path.basename(got) === swapped) return false
  }
  return true
}
/** #403 — the phrase every case-mismatch line carries (`scopeProblems`); doctor's `scan-paths`
 *  fix finds those lines by it. */
export const CASE_ONLY = 'only because this file system ignores case'
/** #403 — a `tokenSources` entry the model reads only because the file system ignores case:
 *  its directory part (what `expandGlobs` walks; the file-name part is a case-sensitive
 *  pattern) is spelled with another case than on disk, and it matches a file. git compares
 *  names with their case, so staleness does not count commits to those files. The entry
 *  spelled as on disk, or `null` for every other entry (one dna cannot read, empty, outside
 *  the project, spelled as on disk, matching no file). The reading is kept, and named
 *  (`scopeProblems`, and as not counted for staleness). */
export function tokenSourceCaseSpelling(pat, ROOT, cache) {
  if (typeof pat !== 'string' || pat.trim() === '' || tokenSourceEntryProblem(pat)) return null
  const n = path.posix.normalize(pat)
  if (n === '..' || n.startsWith('../')) return null
  const [base, rest] = splitGlob(n)
  if (base === '.') return null
  const disk = caseOnlySpelling(ROOT, base, cache)
  if (disk === null || !expandGlobs([pat], ROOT).length) return null
  return `${disk}/${rest}`
}
/** #403 — the `⚠` sentence for such an entry (`tokenSourceCaseSpelling`), its spelling on disk
 *  quoted as JSON so it can be pasted into the config. */
export const tokenSourceCaseLine = (pat, disk) => `tokenSources ${JSON.stringify(pat)} matches ${disk} ${CASE_ONLY} — git does not, so a commit to it does not mark the identity stale; write it as ${JSON.stringify(disk)}`
/** Whether `rel` (root-relative, forward slashes) is a file `expandGlobs([pat], root)`
 *  returns — the same split and the same file-name pattern, asked of a path instead of
 *  walked for. An entry dna cannot read (#402, `tokenSourceEntryProblem`) matches nothing.
 *  #431 — both are compared in NFC (`nfc`): an entry written `café/t.css` with a combining
 *  accent is read by the model on macOS, and git names the file with the one code point. */
export function globMatches(pat, rel) {
  if (tokenSourceEntryProblem(pat)) return false
  const [base, rest] = splitGlob(nfc(path.posix.normalize(pat)))
  rel = nfc(rel)
  const dir = path.posix.dirname(rel)
  const under = rest.includes('**') ? base === '.' || dir === base || dir.startsWith(base + '/') : dir === base
  return under && fileGlobMatcher(rest.split('/').pop()).test(path.posix.basename(rel))
}
/** Issue #350 — why a `tokenSources` pattern cannot be given to git (so commits to it are not
 *  counted for identity staleness), or `null` when it can. #402: an entry dna cannot read
 *  (`tokenSourceEntryProblem`) is one of them. */
export function tokenSourcePathspecProblem(pat) {
  // #402 — the one entry check first: not a string, a NUL character, a pattern dna cannot read
  const entry = tokenSourceEntryProblem(pat)
  if (entry) return entry.notAString ? 'not a string' : `not a pattern dna reads: ${entry.why}`
  if (pat.trim() === '') return 'empty'
  // #403 — an absolute entry is one dna cannot read (above), for the model too
  const n = path.posix.normalize(pat)
  if (n === '..' || n.startsWith('../')) return 'outside the project'
  return null
}
/** Issue #350 — one `tokenSources` pattern as a git pathspec, for identity staleness: every
 *  file `expandGlobs([pat], root)` returns is matched by it, and so is a file of that name
 *  deleted since (the walk cannot find those). The pathspec only limits what git lists;
 *  which names count is still asked of `globMatches`, so it may match more, never less: a
 *  file-name pattern holding anything but plain characters and `*` (`?`, `[`, which the
 *  walk reads as a glob's one character and class, #428) is given to git as `*`. `null` for a pattern git
 *  cannot be asked about: not a string, one dna cannot read (#402: a NUL character, an
 *  unclosed `[`; #403: an absolute path), empty or outside the project root. */
export function tokenSourcePathspec(pat) {
  if (tokenSourcePathspecProblem(pat)) return null
  const n = path.posix.normalize(pat)
  const [base, rest] = splitGlob(n)
  const file = rest.split('/').pop()
  const fileSpec = /^[\w.@+ *-]+$/.test(file) ? file.replace(/\*+/g, '*') : '*'
  const prefix = base === '.' ? '' : `${base.replace(/[*?[\]\\]/g, '\\$&')}/`
  return `:(glob)${prefix}${rest.includes('**') ? '**/' : ''}${fileSpec}`
}
export function splitGlob(pat) {
  const parts = pat.split('/')
  const i = parts.findIndex((p) => p.includes('*'))
  return [parts.slice(0, i).join('/') || '.', parts.slice(i).join('/')]
}
// #385 — each directory in walk order (core/path-order.mjs), so the files one pattern matches
// come in project path order on every file system, never in the order a listing returned
// #431 — `cb` returning `true` stops the walk, which then returns `true` (`globMatchesAnyFile`)
function walk(dir, deep, cb) {
  if (!fs.existsSync(dir)) return false
  for (const e of readdirSorted(dir)) {
    const fp = path.join(dir, e.name)
    if (e.isDirectory()) { if (deep && walk(fp, deep, cb)) return true }
    else if (cb(fp) === true) return true
  }
  return false
}

/** #408 — add `name` to the list a px holds in a name-list map, once. */
function addHolder(map, px, name) {
  const held = map.get(px)
  if (!held) map.set(px, [name])
  else if (!held.includes(name)) held.push(name)
}
