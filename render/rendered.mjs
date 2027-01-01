/**
 * check:rendered — the RENDERED conformance layer (source ≠ DOM).
 *
 * Static layers verify the source; they cannot see what reaches the DOM (a class-merge
 * helper can strip a token class after the source is correct, flattening a whole type
 * scale invisibly). This renders the configured routes in headless Chrome and asserts
 * the identity is ACTUALLY APPLIED:
 *
 *   - PRIMARY: elements declaring a role via `data-ds-size` must compute to that token's
 *     px — the declaration lives outside className, so a class-stripping bug can't hide
 *     the element from the sample.
 *   - SECONDARY: any element carrying a token class (size / text colour / bg colour)
 *     must compute to that token's value. Class-implies-computed, NOT membership — a
 *     collapsed value can still be inside the scale, so membership would pass the bug.
 *
 * Not pixel-diffing, not a design comparison — only "is our own identity applied?".
 * Allowed values come from the SAME model the lint uses: one identity, many layers.
 * Diff-default: skips when no render code (scopePaths + token sources + config) changed.
 *
 * Spawns its own vite (directly, not via npm, so teardown is deterministic) and uses a
 * system Chrome via puppeteer-core — PUPPETEER_EXECUTABLE_PATH > CHROME_PATH > config chromePath >
 * common install paths.
 */
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import dns from 'node:dns/promises'
import path from 'node:path'
import { buildModel, loadConfig, ConfigInvalidError, NO_IDENTITY_MSG, baseRefProblem, gitChangeLists, CSS_KEYWORDS, themeConfigSkips, themeConfigLine, CONFIG_LOAD_ERROR, CONFIG_NOT_READ } from '../core/index.mjs'
import { dnaLog } from '../core/output.mjs'
import { execConfigEnabled } from '../core/exec-config.mjs'
import { parseConfigText } from '../core/lint.mjs'
import { varRefNames, wholeVarRefName } from '../core/custom-props.mjs'
import { stripCssComments } from '../core/color-forms.mjs'
import { isThemeBlock } from '../core/source-tailwind-theme.mjs'
import { chooseDefinition, readTokenScopes } from '../core/token-scopes.mjs'

/** #724 — a value that starts as a CSS colour function (`color-mix()` and `light-dark()` too):
 *  read only against a value a parser already pulled out (a custom property's definition). */
/** #724 — positive evidence that a custom property's value is not a colour: a number, a length,
 *  a percentage, a duration, an angle or a flex fraction (one value, sign allowed)... */
const NON_COLOUR_VALUE_RE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?(?:%|px|rem|em|ex|ch|cap|ic|lh|rlh|vw|vh|vi|vb|vmin|vmax|svw|svh|lvw|lvh|dvw|dvh|cqw|cqh|cqi|cqb|cqmin|cqmax|cm|mm|q|in|pt|pc|ms|s|deg|grad|rad|turn|fr|dpi|dpcm|dppx|x)?$/i
/** ...or a maths function of them, or an easing (read only against a value a parser pulled out). */
const NON_COLOUR_FN_RE = /^(?:calc|clamp|min|max|cubic-bezier|steps)\(/i
/** #724 — a theme colour whose value depends on the element it is used on, not a colour the
 *  probe can compute once (`currentColor` is the probe's own text colour). */
const CONTEXT_KEYWORDS = new Set(['currentcolor', 'inherit', 'initial', 'unset', 'revert', 'revert-layer', 'none', 'auto'])

/** #724 — which colour classes the render probe checks, and what each one must compute to.
 *  The class stem (`text-<stem>` / `bg-<stem>`) and the value come from what the project declares,
 *  never from a name built out of the other:
 *    - a Tailwind 3 theme colour (`theme.colors` / `theme.extend.colors`, nested keys and `DEFAULT`
 *      flattened as Tailwind names the class) is checked against its value as written —
 *      `{ name, expr, vars, key }`: `'text-semantic': { error: 'hsl(var(--text-error))' }` is the
 *      class `text-text-semantic-error`, computed from `hsl(var(--text-error))`; `vars` are the
 *      custom properties the value reads (`varRefNames`, the one `var()` grammar dna reads
 *      everywhere), any number of them, wrapped or bare, with or without a fallback. A literal
 *      colour has none and is checked as written. `<alpha-value>` is read as `1`, as Tailwind
 *      writes the class without an opacity modifier. The theme's key wins over a custom property
 *      of the same name;
 *    - a Tailwind 4 `@theme` colour `--color-x` is the class stem `x`, checked against its `@theme`
 *      value (see the loop below);
 *    - a CSS custom property is checked under its own name (`{ name, prop }`, the `var(--x)` /
 *      `hsl(var(--x))` form `pickColorForm` picks in the page) UNLESS its value is positively
 *      something else (a number, length, percentage, duration, angle, calc()/clamp(), easing;
 *      through a declared `var()` alias) and no identity palette entry holds it. A radius or a
 *      length (`--radius: 0.5rem`, `--shell-header-height: 56px`) is in `nonColour`, never in a
 *      colour list (the probe checks no radius or length); a value dna cannot read stays probed.
 *  `notProbed` names each theme colour the probe cannot compute (a value that is not a string, or
 *  one that depends on the element), with why. `covered` is every name accounted for here, so the
 *  "no declared custom property" notice (`colorUndeclaredNotice`) names only the rest.
 *  Pure: `model` from `buildModel`, `cfg` the loaded config (its identity and `tokenScopes`). */
export function renderColorPlan(model, cfg = {}) {
  const palette = cfg?.identity?.palette ?? null
  const inPalette = (n) => palette != null && Object.hasOwn(palette, n)
  const keywordNames = new Set(CSS_KEYWORDS)
  const prefer = readTokenScopes(cfg).prefer
  const defs = model.propDefinitions ?? new Map()
  const valueOf = (name) => {
    const list = defs.get(name)
    if (!list?.length) return null
    const { def } = chooseDefinition(list, prefer, model.darkVariant ?? null)
    return def.interpolated ? null : stripCssComments(String(def.value), { remove: true }).trim()
  }
  // #724 (review) — a custom property leaves the colour list only on POSITIVE evidence that it is
  // something else: a number, a length, a percentage, a duration or an angle, a calc()/clamp()/
  // min()/max() expression, or an easing — followed through a `var()` alias the token sources
  // declare. A value dna cannot read (preprocessor interpolation, `#{$brand}`), bare channels
  // (`10 20 30`) or any other form stays probed under its own name, as before, and the
  // "not verifiable" line names it when it does not resolve on the page.
  const isNonColourValue = (name, seen = new Set()) => {
    if (seen.has(name)) return false
    seen.add(name)
    const v = valueOf(name)
    if (v == null || v === '') return false
    const ref = wholeVarRefName(v)
    if (ref != null) return defs.has(ref) ? isNonColourValue(ref, seen) : false
    return NON_COLOUR_VALUE_RE.test(v) || NON_COLOUR_FN_RE.test(v)
  }
  const byStem = new Map()
  const notProbed = []
  for (const d of model.themeConfigTokens ?? []) {
    if (d.kind !== 'color' || !d.name || byStem.has(d.name)) continue
    byStem.set(d.name, null)
    if (keywordNames.has(d.name)) continue // a keyword idiom (`transparent`, `current`): never named, as before
    const raw = typeof d.value === 'string' ? d.value.trim() : null
    const key = d.key ?? `theme.colors.${d.name}`
    if (raw == null || raw === '') { notProbed.push({ name: d.name, key, reason: `its theme value (${key}) is not a string dna can read` }); continue }
    if (CONTEXT_KEYWORDS.has(raw.toLowerCase())) { notProbed.push({ name: d.name, key, reason: `its theme value ${JSON.stringify(raw)} depends on the element it is used on` }); continue }
    const expr = raw.replace(/<alpha-value>/g, '1')
    byStem.set(d.name, { name: d.name, expr, vars: [...new Set(varRefNames(expr))], key })
  }
  // A Tailwind 4 `@theme` colour `--color-x` is the class `x`, checked against
  // `var(--color-x, <its @theme value>)` (`chooseDefinition` over its `@theme` definitions). Under a
  // plain `@theme` Tailwind writes `var(--color-x)` into the utility, so the live `--color-x` is
  // read, overrides included (`.dark { --color-x: … }`, a `:root` override outside `@theme`). Under
  // `@theme inline` it writes the `@theme` value and never writes `--color-x` to the page, so the
  // fallback is read: shadcn's bridge `--color-primary: var(--primary)` comes to `var(--primary)`.
  // A value that is itself one `var()` of another `@theme` colour is followed to that colour's value.
  // When the value cannot be read (interpolated), the class is read from the custom property `--x`
  // when the token sources declare one (left to the loop below, so a bridge never hides it), else
  // from `--color-x`.
  const themeValueOf = (tok) => {
    const list = (defs.get(tok) ?? []).filter((def) => isThemeBlock(def.segments))
    if (!list.length) return null
    const { def } = chooseDefinition(list, prefer, model.darkVariant ?? null)
    return def.interpolated ? null : stripCssComments(String(def.value), { remove: true }).trim() || null
  }
  const themeExpr = (tok, seen = new Set()) => {
    if (seen.has(tok)) return null
    seen.add(tok)
    const v = themeValueOf(tok)
    if (v == null) return null
    const ref = wholeVarRefName(v)
    if (ref != null && model.themeColorStems?.has(ref) && themeValueOf(ref) != null) return themeExpr(ref, seen)
    return v
  }
  for (const [prop, stem] of model.themeColorStems ?? []) {
    if (byStem.has(stem)) continue
    const expr = themeExpr(prop)
    if (expr != null) byStem.set(stem, { name: stem, expr: `var(--${prop}, ${expr})`, vars: [...new Set([prop, ...varRefNames(expr)])], key: `@theme --${prop}` })
    else if (!(model.varDefs?.has(stem))) byStem.set(stem, { name: stem, prop })
  }
  const nonColour = []
  for (const v of model.varDefs ?? []) {
    if (byStem.has(v)) continue
    if (inPalette(v) || !isNonColourValue(v)) byStem.set(v, { name: v, prop: v })
    else nonColour.push(v)
  }
  const colors = [...byStem.values()].filter(Boolean)
  return { colors, notProbed, nonColour: nonColour.sort(), covered: new Set([...byStem.keys(), ...nonColour]) }
}

/** #724 — one line naming the theme colours the probe cannot compute (`renderColorPlan`'s
 *  `notProbed`), each with why; null when there are none. Column 0, like the step's other notices. */
export function colorNotProbedLine(notProbed, shown = 20) {
  if (!notProbed?.length) return null
  const head = notProbed.slice(0, shown).map((n) => `${n.name} (${n.reason})`)
  const more = notProbed.length > shown ? `, … and ${notProbed.length - shown} more` : ''
  return `⚠ ${notProbed.length} colour token(s) not render-checkable: ${head.join(', ')}${more}`
}

/** #724 — one line naming the theme colours whose value did not come to a colour on any inspected
 *  page (`resolveColorExpr`'s `why`), merged across routes by name; null when there are none. */
export function colorUnresolvedLine(unresolved, shown = 20) {
  if (!unresolved?.length) return null
  const head = unresolved.slice(0, shown).map((u) => `${u.name} — ${u.expr}: ${u.why}`)
  const more = unresolved.length > shown ? `; … and ${unresolved.length - shown} more` : ''
  return `⚠ ${unresolved.length} colour token(s) not verifiable by the render probe (the theme value did not resolve to a colour on the page): ${head.join('; ')}${more}`
}

/** #724 — a theme colour's value as the page resolves it: every `var(--x)` in `expr` (wrapped in a
 *  colour function or bare, nested, any number of them) replaced by `lookup(x)` — the custom
 *  property's computed value on the app's root, which the browser has already resolved through any
 *  alias — or, when that is empty, by its fallback (resolved the same way). Returns `{ value }`
 *  when the result is a colour (`supports('color', value)`), else `{ why }`: which properties are
 *  not set on the page, or what the value came to. A colour with no `var()` is its own value.
 *  Pure and DOM-agnostic (`lookup` and `supports` are injected), so it is unit-tested without
 *  Chrome; stitched into `inspectInPage` like `pickColorForm` (written out, no imports). */
export function resolveColorExpr(expr, lookup, supports) {
  const missing = []
  let broken = false
  const sub = (text, depth) => {
    if (depth > 32) { broken = true; return text }
    const lower = text.toLowerCase()
    let out = '', i = 0
    for (;;) {
      const j = lower.indexOf('var(', i)
      if (j < 0) return out + text.slice(i)
      if (j > 0 && /[\w-]/.test(text[j - 1])) { out += text.slice(i, j + 4); i = j + 4; continue }
      let k = j + 4, open = 1, comma = -1
      for (; k < text.length && open > 0; k++) {
        const ch = text[k]
        if (ch === '(') open++
        else if (ch === ')') open--
        else if (ch === ',' && open === 1 && comma < 0) comma = k
      }
      if (open !== 0) { broken = true; return out + text.slice(i) }
      const close = k - 1
      const name = text.slice(j + 4, comma < 0 ? close : comma).trim()
      out += text.slice(i, j)
      const got = name.startsWith('--') ? String(lookup(name.slice(2)) ?? '').trim() : ''
      if (got) out += got
      else if (comma >= 0) out += sub(text.slice(comma + 1, close).trim(), depth + 1)
      else missing.push(name)
      i = k
    }
  }
  const value = sub(String(expr), 0).trim()
  if (broken) return { why: 'its var() is not closed' }
  if (missing.length) return { why: `${missing.join(', ')} ${missing.length === 1 ? 'is' : 'are'} not set on the page` }
  if (!value || !supports('color', value)) return { why: `it comes to ${JSON.stringify(value)}, which is not a colour` }
  return { value }
}

/** #176 — palette entries the probe has nothing to check against (observed-only colours,
 *  `dna allow color` adoptions, DTCG colours with no custom property) can never be
 *  render-checked. `covered` is every name the probe's plan accounts for (`renderColorPlan`'s
 *  `covered`, #724: the theme's colours, the colour custom properties, and the custom
 *  properties that are not colours); this names the rest instead of letting their exclusion
 *  happen silently. Distinct from #156's colorUnverifiable (declared, but neither probe form
 *  resolved at runtime) — the two lists and their reasons are never merged. Pure + exported
 *  so it is unit-testable without spawning vite/Chrome.
 *  `model.colorTokens` (`core/model.mjs`) is ALWAYS seeded with `CSS_KEYWORDS` — the CSS
 *  keyword idioms (`white`, `transparent`, `currentColor`, …) — which are never custom
 *  properties and never will be; a human cannot "declare" `currentColor` as `--x`. Those
 *  are excluded here, from the SAME list `colorTokens` was seeded from (imported, never a
 *  second hand-typed copy that could drift), so only entries a human could plausibly have
 *  declared as a real custom property are ever named as excluded.
 *  Returns `null` when every colour token is declared (nothing new to report), else
 *  `{ list, line }` — `list` is the FULL, untruncated set (for the result object / MCP);
 *  `line` is the printed/notice text, truncated to the first `shown` names. */
export function colorUndeclaredNotice(colorTokens, covered, shown = 20) {
  const keywords = new Set(CSS_KEYWORDS)
  const list = [...colorTokens].filter((n) => !covered.has(n) && !keywords.has(n)).sort()
  if (!list.length) return null
  const head = list.slice(0, shown)
  const more = list.length > shown ? `, … and ${list.length - shown} more` : ''
  // Zero leading spaces, like the colorUnverifiable line beside it: an indented
  // "  ⚠ <path> — ..." line is a route's line in the printed report.
  const line = `⚠ ${list.length} colour token(s) with no declared custom property — not render-checkable: ${head.join(', ')}${more}`
  return { list, line }
}

/** Where a browser is looked for, in order: puppeteer's own env var, `CHROME_PATH`, the
 *  config's `chromePath`, then the per-platform install locations. Linux CI is where outside
 *  users actually run this — it must not be macOS-only. */
export function platformChromePaths(env = process.env) {
  return [
    // macOS
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    // Linux (incl. common CI images)
    '/usr/bin/google-chrome-stable', '/usr/bin/google-chrome',
    '/usr/bin/chromium', '/usr/bin/chromium-browser', '/snap/bin/chromium',
    '/opt/google/chrome/chrome',
    // Windows
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    env.LOCALAPPDATA && env.LOCALAPPDATA + '\\Google\\Chrome\\Application\\chrome.exe',
  ].filter(Boolean)
}

export const CHROME_CONFIG_SOURCE = '"chromePath" in check-rendered.config.json'

/** #353 — the browser lookup as DATA. `path` is the first candidate that exists (or null);
 *  `missing` is every path a human CONFIGURED (the two env vars and `chromePath`) that does
 *  not exist, each with where it was set — a wrong one used to be passed over without a word;
 *  `looked` is every candidate tried, in order. Pure apart from `fs.existsSync`. */
export function resolveChrome(configured, { env = process.env, platformPaths, root } = {}) {
  // The config's `chromePath` is read relative to the project root (an MCP server's cwd is
  // not the project); the env vars are the process's own, so they stay relative to its cwd.
  const fromConfig = typeof configured === 'string' && configured && root ? path.resolve(root, configured) : configured
  const configuredList = [
    { path: env.PUPPETEER_EXECUTABLE_PATH, source: 'PUPPETEER_EXECUTABLE_PATH' },
    { path: env.CHROME_PATH, source: 'CHROME_PATH' },
    { path: fromConfig, written: configured, source: CHROME_CONFIG_SOURCE },
  ].filter((c) => c.path)
  const looked = [...configuredList.map((c) => String(c.path)), ...(platformPaths || platformChromePaths(env))]
  const exists = (p) => typeof p === 'string' && fs.existsSync(p)
  return {
    path: looked.find(exists) || null,
    missing: configuredList.filter((c) => !exists(c.path)).map((c) => ({ path: String(c.written ?? c.path), resolved: String(c.path), source: c.source })),
    looked,
  }
}

/** #353 — one `⚠` line per configured browser path that does not exist: the path, where it
 *  was set, and which browser was used instead (or that none was found). Column 0, like the
 *  step's other notices, so a reader never takes one for a route's line. */
export function missingChromeLines(lookup) {
  const after = lookup.path ? `using ${lookup.path} instead` : 'no other Chrome was found'
  return lookup.missing.map((m) => `⚠ check:rendered — browser path ${m.path}${m.resolved !== m.path ? ` (resolved to ${m.resolved})` : ''} (set in ${m.source}) does not exist; ${after}`)
}

/** Which CSS colour FORM actually resolves a given token, given the token's raw
 *  declared/computed value (`--x`'s own value, e.g. `#e8c766` or `222 47% 11%`) and a
 *  `supports(prop, value)` probe (`CSS.supports` in the browser; a stub in tests).
 *  Returns the accepted form (`var(--x)` or `hsl(var(--x))`), or `null` when neither
 *  resolves (including when the token isn't declared at all — `resolvedValue` is empty).
 *
 *  IMPORTANT (#156 correction): rejection can NOT be read from `style.color` after
 *  assignment. A declaration containing `var()` is always syntactically valid and is
 *  always echoed back by the inline style — `var()`'s reference is only resolved (and
 *  can only fail) at COMPUTED-value time, invisibly, which is exactly how the original
 *  bug produced a false "expected" value for every full-colour token. The only reliable
 *  test is `CSS.supports('color', <the token's own resolved value>)`: true for a full
 *  colour (hex/`rgb()`/`hsl()`/`oklch()`, all valid as `color` on their own — use
 *  `var(--x)` directly) and false for a bare channel triple like `222 47% 11%` (not a
 *  valid `color` on its own — fall back to wrapping it, `CSS.supports('color',
 *  'hsl(222 47% 11%)')`, the shadcn form). Neither supporting is unverifiable.
 *
 *  Pure and DOM-agnostic (`supports` is injected), so it is unit-testable without
 *  Chrome. `inspect` below runs in page context via `page.evaluate` and cannot close
 *  over this module's scope, so its own source is stitched together with this
 *  function's source (see `inspectInPage`) rather than duplicated by hand — one
 *  implementation, exercised both ways. */
export function pickColorForm(name, resolvedValue, supports) {
  if (!resolvedValue) return null
  if (supports('color', resolvedValue)) return `var(--${name})`
  if (supports('color', `hsl(${resolvedValue})`)) return `hsl(var(--${name}))`
  return null
}

/** Issue #543 (l) — a class token as `splitVariants` (core/class-names.mjs) reads it: `variants` is
 *  everything up to the last ':' outside `[…]` / `(…)` and the quotes inside them (`text-[color:red]`
 *  has none, `md:hover:p-2` has `md:hover:`), `rest` what follows. `bare` is the utility with its `!`
 *  prefix or suffix removed (`!text-xs`, `text-xs!`). This runs in the page, which cannot import, so
 *  it is stitched into `inspectInPage` like `pickColorForm`; a test holds it equal to `splitVariants`. */
export function splitBareClass(raw) {
  const s = String(raw)
  let depth = 0, quote = null, last = 0
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]
    if (ch === '\\') { i++; continue }
    if (quote) { if (ch === quote) quote = null; continue }
    if (depth > 0 && (ch === '"' || ch === "'")) { quote = ch; continue }
    if (ch === '[' || ch === '(') depth++
    else if (ch === ']' || ch === ')') { if (depth > 0) depth-- }
    else if (ch === ':' && depth === 0) last = i + 1
  }
  const rest = s.slice(last)
  return { variants: s.slice(0, last), rest, bare: rest.replace(/^!|!$/g, '') }
}

// ── the in-browser assertion (runs in page context) ──────────────────────────
function inspect({ fontMap, colors, colorNames, rootSelector }) {
  const root = document.querySelector(rootSelector) || document.body
  const cs = (el) => getComputedStyle(el)
  const bare = (c) => splitBareClass(c).variants === '' // #543 (l): no variant, an arbitrary value's ':' is not one
  const baseOf = (c) => splitBareClass(c).bare // the utility of a bare class, minus a `!` marker
  const tag = (el) => el.tagName.toLowerCase() + (el.id ? '#' + el.id : '')
  const txt = (el) => (el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 24)

  const probe = document.createElement('span')
  probe.style.position = 'absolute'; probe.style.opacity = '0'; probe.style.pointerEvents = 'none'
  root.appendChild(probe)
  // Issue #263 — maps keyed by TOKEN NAME must not answer for Object.prototype's members.
  // `colorExpected` has no prototype, and `fontMap` (a plain object by the time it has
  // crossed into the page) is only ever read through `fontPx`, own keys only. Before,
  // `text-constructor` "expected" a font-size of `function Object() { [native code] }px`
  // and `bg-__proto__` a background of `{}` — false violations on a correct page, with or
  // without a token of that name — and a real `--__proto__` was never verified at all.
  // (Written out here rather than imported: this function is serialised into the page.)
  const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k)
  const fontPx = (name) => (own(fontMap, name) ? fontMap[name] : null)
  const colorExpected = Object.create(null)
  const colorUnverifiable = []
  const colorUnresolved = [] // #724 — a theme value that did not come to a colour: { name, expr, why }
  // Read the token's own value the same way the app resolves it — off `root` (where the
  // probe lives), not `document.documentElement`, so an override scoped under the app's
  // root selector is honoured.
  const rootStyle = cs(root)
  const supports = (prop, value) => CSS.supports(prop, value)
  // #724 — `colors` (renderColorPlan): `{ name, prop }` reads the custom property `--prop`,
  // `{ name, expr }` a theme colour's value as written. `colorNames` is the older shape, each name
  // its own custom property.
  const list = colors || (colorNames || []).map((n) => ({ name: n, prop: n }))
  for (const c of list) {
    const n = c.name
    if (c.expr != null) {
      const r = resolveColorExpr(c.expr, (v) => rootStyle.getPropertyValue(`--${v}`), supports)
      if (r.value == null) { colorUnresolved.push({ name: n, expr: c.expr, why: r.why }); continue }
      probe.style.color = ''
      probe.style.color = r.value
      const rgb = cs(probe).color
      if (rgb) colorExpected[n] = rgb
      else colorUnresolved.push({ name: n, expr: c.expr, why: `the browser computed no colour for ${JSON.stringify(r.value)}` })
      continue
    }
    const resolved = rootStyle.getPropertyValue(`--${c.prop}`).trim()
    const form = pickColorForm(c.prop, resolved, supports)
    if (form) {
      probe.style.color = ''
      probe.style.color = form
      const rgb = cs(probe).color
      if (rgb && rgb !== 'rgba(0, 0, 0, 0)') colorExpected[n] = rgb
      else colorUnverifiable.push(n)
    } else {
      colorUnverifiable.push(n)
    }
  }
  probe.remove()

  const V = []
  let checked = 0
  // PRIMARY pass — role intent via data-ds-size (immune to className merging).
  for (const el of root.querySelectorAll('[data-ds-size]')) {
    const token = el.getAttribute('data-ds-size')
    if (token == null || fontPx(token) == null) continue
    checked++
    const exp = fontPx(token) + 'px'
    const got = cs(el).fontSize
    if (got !== exp) V.push({ el: tag(el), cls: `data-ds-size="${token}"`, prop: 'role-size', expected: exp, got, text: txt(el) })
  }
  // SECONDARY passes — token classes present in the DOM must compute to their value.
  for (const el of root.querySelectorAll('*')) {
    const cls = [...el.classList]
    // A variant `text-*` class (`md:text-lg`, `dark:text-ink`, `hover:text-[#123]`) can override the
    // bare class's property at a breakpoint / state dna cannot evaluate, so each is classified (#501):
    //   - a known text utility that sets neither size nor colour (`ltr:text-right`, `md:text-center`,
    //     `text-balance`, `text-ellipsis`, `text-shadow-sm`) hides nothing;
    //   - a colour (a colour token, a Tailwind palette shade `red-500`, `black` / `white` /
    //     `transparent` / `current` / `inherit`, an arbitrary colour) hides the colour check only;
    //   - a size (a size token, a Tailwind step `xs`…`9xl` / `base`, an arbitrary length) hides the
    //     size check only;
    //   - anything else is ambiguous and hides BOTH, since dna cannot tell which applies.
    // A `!` marker and a `/<modifier>` (`text-lg/7`, `text-ink/50`) are stripped first. (Written out
    // here: this function is serialised into the page, so it cannot import.)
    const utilityOf = (c) => { // after the last ':' outside [...], minus `!` and a trailing /modifier
      let depth = 0, cut = 0
      for (let i = 0; i < c.length; i++) { const ch = c[i]; if (ch === '[') depth++; else if (ch === ']') depth = Math.max(0, depth - 1); else if (ch === ':' && !depth) cut = i + 1 }
      let u = c.slice(cut).replace(/^!|!$/g, '')
      depth = 0; let slash = -1
      for (let i = 0; i < u.length; i++) { const ch = u[i]; if (ch === '[') depth++; else if (ch === ']') depth = Math.max(0, depth - 1); else if (ch === '/' && !depth) slash = i }
      return slash > 0 ? u.slice(0, slash) : u
    }
    const arbKind = (v) => { // the inside of `text-[…]`: 'size', 'color' or null
      if (/^length:/i.test(v) || /^[+-]?(\d+(?:\.\d*)?|\.\d+)(px|rem|em|%|vw|vh|vmin|vmax|pt|pc|cm|mm|in|ch|ex)?$/i.test(v) || /^(calc|clamp|min|max)\(/i.test(v)) return 'size'
      if (/^color:/i.test(v) || /^#[0-9a-f]{3,8}$/i.test(v) || /^(rgb|rgba|hsl|hsla|hwb|lab|lch|oklab|oklch|color|color-mix)\(/i.test(v) || v.toLowerCase().startsWith('var(--')) return 'color'
      return null
    }
    const NEUTRAL = /^(left|center|right|justify|start|end|wrap|nowrap|balance|pretty|ellipsis|clip|shadow(-.+)?)$/
    const variantKinds = (u) => { // which checks this variant text-* class hides: { size, color }
      const name = u.slice(5)
      const arb = /^\[(.*)\]$/.exec(name)
      if (arb) { const k = arbKind(arb[1].trim()); return k ? { size: k === 'size', color: k === 'color' } : { size: true, color: true } }
      if (NEUTRAL.test(name)) return { size: false, color: false }
      const size = fontPx(name) != null || /^(xs|sm|base|lg|xl|[2-9]xl)$/.test(name)
      const color = !!colorExpected[name] || /^(black|white|transparent|current|inherit)$/.test(name) || /^[a-z]+(-[a-z]+)?-(50|[1-9]00|950)$/.test(name) || /^opacity-/.test(name)
      return size || color ? { size, color } : { size: true, color: true }
    }
    const variantText = cls.filter((c) => !bare(c)).map(utilityOf).filter((u) => u.startsWith('text-'))
    const variantSize = variantText.some((u) => variantKinds(u).size)
    const variantColor = variantText.some((u) => variantKinds(u).color)
    const s = cs(el)
    const sizes = cls.filter((c) => bare(c) && baseOf(c).startsWith('text-') && fontPx(baseOf(c).slice(5)) != null)
    if (sizes.length === 1 && !variantSize) {
      checked++
      const exp = fontPx(baseOf(sizes[0]).slice(5)) + 'px'
      if (s.fontSize !== exp) V.push({ el: tag(el), cls: sizes[0], prop: 'font-size', expected: exp, got: s.fontSize, text: txt(el) })
    }
    const tcol = cls.filter((c) => bare(c) && baseOf(c).startsWith('text-') && colorExpected[baseOf(c).slice(5)])
    if (tcol.length === 1 && !variantColor) {
      checked++
      const exp = colorExpected[baseOf(tcol[0]).slice(5)]
      if (s.color !== exp) V.push({ el: tag(el), cls: tcol[0], prop: 'color', expected: exp, got: s.color, text: txt(el) })
    }
    const bcol = cls.filter((c) => bare(c) && baseOf(c).startsWith('bg-') && colorExpected[baseOf(c).slice(3)])
    if (bcol.length === 1) {
      checked++
      const exp = colorExpected[baseOf(bcol[0]).slice(3)]
      if (s.backgroundColor !== exp) V.push({ el: tag(el), cls: bcol[0], prop: 'background', expected: exp, got: s.backgroundColor, text: txt(el) })
    }
  }
  return { violations: V, checked, colorUnverifiable, colorUnresolved }
}

/** `inspect` is passed to `page.evaluate`, which serializes ONLY that one function's own
 *  source into the page — a plain reference to `pickColorForm` from inside it would be a
 *  `ReferenceError` in the browser, since the two are separate top-level bindings here,
 *  not a closure `inspect` carries with it. Stitching both functions' `.toString()`s into
 *  one composed function (built once, not per route) keeps a single implementation of
 *  the form-selection decision instead of a hand-copied duplicate that could drift. */
export const inspectInPage = new Function('args', `${pickColorForm.toString()}\n${resolveColorExpr.toString()}\n${splitBareClass.toString()}\n${inspect.toString()}\nreturn inspect(args)`)

// ── per-route logic — browser-agnostic, so it is unit-testable without Chrome ────────

/** Today's content floor: the fallback root selector must hold at least this many
 *  descendant elements before the route counts as rendered (`networkidle2` can fire on
 *  the empty shell). Historically written as `> 20`. */
export const DEFAULT_MIN_ELEMENTS = 21
const WAIT_TIMEOUT_MS = 20000

/** Which readiness waits apply to a route. An explicit `waitFor` already IS the "did it
 *  render" signal, so the default floor is skipped for it (a legitimately small screen
 *  could otherwise never pass). An explicit `minElements` is always honoured — a config
 *  value that is written must affect behaviour. Returns `{ error }` for a malformed one. */
export function readinessFor(route, rootSelector) {
  const readySel = route.waitFor || rootSelector
  const explicit = route.minElements
  if (explicit != null && !(Number.isInteger(explicit) && explicit >= 0)) {
    return { readySel, error: `invalid minElements ${JSON.stringify(explicit)} — expected a non-negative integer` }
  }
  const minElements = explicit != null ? explicit : (route.waitFor ? 0 : DEFAULT_MIN_ELEMENTS)
  return { readySel, minElements }
}

/** The path the browser ended on, when it is NOT the requested route; else null.
 *  Compares pathnames (trailing slash ignored; query ignored — apps append their own).
 *  The hash is compared only when the requested route itself names one (hash routers). */
export function redirectTarget(requestedPath, finalUrl, baseUrl) {
  let want, got
  try { want = new URL(requestedPath, baseUrl); got = new URL(finalUrl, baseUrl) } catch { return null }
  const norm = (p) => (p.length > 1 ? p.replace(/\/+$/, '') : p) || '/'
  // `about:blank` / a browser error page is a navigation that never happened, not a redirect.
  if (!/^https?:$/.test(got.protocol)) return null
  // bounced off-site entirely (e.g. an external sign-in) — name the origin too.
  if (got.origin !== want.origin) return got.origin + norm(got.pathname)
  const samePath = norm(want.pathname) === norm(got.pathname)
  if (samePath && (!want.hash || want.hash === got.hash)) return null
  return norm(got.pathname) + (want.hash ? got.hash : '')
}

/** Inspect every route on its own: one route failing never stops the rest, and its page
 *  is closed on every path. `browser` only needs `newPage()`; each page needs
 *  setViewport/goto/waitForSelector/waitForFunction/evaluate/url/close. Prints each
 *  route's line as it goes and returns one result per route:
 *    { path, outcome: 'pass'|'violations'|'failed'|'redirected'|'empty', ... } */
export async function runRoutes({ browser, routes, baseUrl, rootSelector, viewport, evaluateArgs, log = dnaLog }) {
  const results = []
  for (const route of routes) {
    const result = await inspectRoute({ browser, route, baseUrl, rootSelector, viewport, evaluateArgs })
    results.push(result)
    for (const line of routeLines(result)) log(line)
  }
  return results
}

/** A page or server response is fine to inspect / treat as ready when it is 2xx or 3xx (#501).
 *  A 3xx here is a response the browser or `fetch` did not follow to a final page; where a
 *  redirect did land elsewhere, `redirectTarget` names it as not verified. */
export const isOkStatus = (status) => Number.isInteger(status) && status >= 200 && status < 400

/** The status of a puppeteer `HTTPResponse` (or null: no response, or a shape without one). */
export function responseStatus(response) {
  try { const s = typeof response?.status === 'function' ? response.status() : null; return Number.isInteger(s) ? s : null } catch { return null }
}

/** Poll `url` until it answers 2xx or 3xx (#501). A 404 or 500 is a server that is up but not
 *  serving the app: not ready, and the timeout says what it kept answering. `fetchImpl`,
 *  `intervalMs` are for tests. Resolves true; rejects with the timeout message. */
export async function waitForReady(url, ms = 30000, { fetchImpl = fetch, intervalMs = 300 } = {}) {
  const t0 = Date.now()
  let last = null
  while (Date.now() - t0 < ms) {
    try {
      const r = await fetchImpl(url, { redirect: 'manual' })
      if (isOkStatus(r.status)) return true
      last = r.status
    } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, intervalMs))
  }
  throw new Error(`vite did not become ready on ${url} within ${ms}ms${last != null ? ` (it kept answering HTTP ${last}; ready means a 2xx or 3xx response)` : ' (no response)'}`)
}

async function inspectRoute({ browser, route, baseUrl, rootSelector, viewport, evaluateArgs }) {
  const { readySel, minElements, error } = readinessFor(route, rootSelector)
  if (error) return { path: route.path, outcome: 'failed', reason: error, selector: readySel }
  let page, stage = 'page open'
  const redirected = () => { try { return page ? redirectTarget(route.path, page.url(), baseUrl) : null } catch { return null } }
  try {
    page = await browser.newPage()
    await page.setViewport(viewport || { width: 1280, height: 900 })
    stage = 'navigation'
    const response = await page.goto(baseUrl + route.path, { waitUntil: 'networkidle2', timeout: 30000 })
    // The HTTP status of the document the browser ended on (puppeteer follows redirects, so this
    // is the final response). `null` when the navigation produced no response (an in-page hash
    // change): then there is no status to judge, and the route is judged by what it renders.
    const status = responseStatus(response)
    // a guarded route that already bounced: don't wait on a selector from the wrong screen.
    let to = redirected()
    if (to) return { path: route.path, outcome: 'redirected', to, status }
    // a 404 / 500 page is not the route: never inspect it as if it were (#501).
    if (status != null && !isOkStatus(status)) return { path: route.path, outcome: 'failed', status, reason: `navigation returned HTTP ${status}; the route was not inspected`, selector: readySel }
    // wait for the route's own ready signal, then (when a floor applies) for it to actually
    // have content. One selector, from config — not two.
    stage = 'selector wait'
    await page.waitForSelector(readySel, { timeout: WAIT_TIMEOUT_MS })
    if (minElements > 0) {
      stage = 'content-count wait'
      await page.waitForFunction((sel, min) => { const e = document.querySelector(sel); return !!e && e.querySelectorAll('*').length >= min }, { timeout: WAIT_TIMEOUT_MS }, readySel, minElements)
    }
    stage = 'inspection'
    const { violations, checked, colorUnverifiable, colorUnresolved } = await page.evaluate(inspectInPage, evaluateArgs)
    // a client-side redirect can land after the first check — never report the wrong screen.
    to = redirected()
    if (to) return { path: route.path, outcome: 'redirected', to, status }
    if (violations.length) return { path: route.path, outcome: 'violations', violations, checked, selector: readySel, colorUnverifiable, colorUnresolved, status }
    if (!checked) return { path: route.path, outcome: 'empty', checked: 0, selector: readySel, colorUnverifiable, colorUnresolved, status }
    return { path: route.path, outcome: 'pass', checked, selector: readySel, colorUnverifiable, colorUnresolved, status }
  } catch (err) {
    // a wait that timed out because the app bounced elsewhere is a redirect, said as one.
    const to = redirected()
    if (to) return { path: route.path, outcome: 'redirected', to }
    const detail = (err?.message || String(err)).split('\n')[0]
    const why = stage === 'selector wait' ? `selector wait failed: the ready selector never appeared — ${detail}`
      : stage === 'content-count wait' ? `content-count wait failed: fewer than ${minElements} elements under the ready selector — ${detail}`
      : `${stage} failed — ${detail}`
    return { path: route.path, outcome: 'failed', reason: why, selector: readySel }
  } finally {
    if (page) await page.close().catch(() => {})
  }
}

/** What a route that was not verified (redirected, nothing to inspect) or that failed says
 *  after its path: the one text `routeLines` prints and `renderFindings` carries (#494). */
function routeNote(r) {
  switch (r.outcome) {
    case 'redirected': return `redirected to ${r.to}; the requested route was not inspected`
    case 'empty': return `0 token-classed elements inspected (did it render? selector ${r.selector})`
    default: return `${r.reason || `unknown route outcome ${JSON.stringify(r.outcome)}`} (selector ${r.selector})`
  }
}

/** The printed text of one element that does not render its token. */
const violationText = (v) => `expected ${v.expected}, got ${v.got}   <${v.el}> "${v.text}"`

/** A `decideRenderServer` message without its `✗ check:rendered — ` prefix (#494). */
const stepFailureText = (message) => message.replace(/^✗ check:rendered — /, '')

/** The printed line(s) for one route result. The findings `dna check --json` and `dna_check`
 *  carry are built from the same result objects (`renderFindings`), never from these lines. */
export function routeLines(r) {
  switch (r.outcome) {
    case 'pass': return [`  ✓ ${r.path} — ${r.checked} token-classed elements all render their token value`]
    case 'violations': return [
      `  ✗ ${r.path} — ${r.violations.length} identity violation(s) of ${r.checked} checks`,
      ...r.violations.map((v) => `      ${v.prop.padEnd(10)} ${v.cls.padEnd(22)} ${violationText(v)}`),
    ]
    case 'redirected': case 'empty': return [`  ⚠ ${r.path} — ${routeNote(r)}`]
    default: return [`  ✗ ${r.path} — ${routeNote(r)}`]
  }
}

/** Issue #494 — the render step's findings, from its result objects: one per element that does
 *  not render its token (`rendered-<prop>`, error), one per route that could not be inspected
 *  (`rendered-route-failed`, error) or was not verified (`rendered-route-not-verified`, warn), in
 *  route order. When there is none and the step itself failed (`stepFailure`: the text after
 *  `✗ check:rendered — `), one `rendered-step-failed` finding, so a failed step never reaches
 *  an agent as "fail, 0 findings". Each is `{ rule, severity, file, line, value, source, kind,
 *  message }` (`file` is the route path, `line` null). */
export function renderFindings(routeResults = [], stepFailure = null) {
  const findings = []
  const add = (rule, severity, file, value, kind) => findings.push({ rule, severity, file, line: null, value, source: 'render', kind, message: value })
  for (const r of routeResults) {
    if (r.outcome === 'pass') continue
    if (r.outcome === 'violations') {
      for (const v of r.violations) add(`rendered-${v.prop}`, 'error', r.path, `expected ${v.expected}, got ${v.got} <${v.el}> "${v.text}"`, 'element')
    } else if (r.outcome === 'redirected' || r.outcome === 'empty') add('rendered-route-not-verified', 'warn', r.path, routeNote(r), 'route')
    else add('rendered-route-failed', 'error', r.path, routeNote(r), 'route')
  }
  if (stepFailure && !findings.length) add('rendered-step-failed', 'error', null, stepFailure, 'step')
  return findings
}

/** Aggregate per-route results into the tri-state step result. Every configured route
 *  lands in exactly one bucket and the summary reconciles against the total:
 *  configured = passed + failed + not-verified. Not-verified (redirected, or rendered with
 *  nothing to inspect) is never a pass and never a violation; a run with no passed and no
 *  failed route is a no-op, not a pass. */
export function summarizeRoutes(results, configured = results.length) {
  const count = (...outcomes) => results.filter((r) => outcomes.includes(r.outcome)).length
  const passed = count('pass'), redirected = count('redirected'), empty = count('empty')
  const notVerified = redirected + empty
  // anything else — violations, a failed wait, an unknown outcome, or a configured route
  // with no result at all — is a failure: unaccounted work is never quietly dropped.
  const failed = configured - passed - notVerified
  const counts = { configured, passed, failed, notVerified }
  const elements = results.reduce((n, r) => n + (r.outcome === 'pass' ? r.checked : 0), 0)
  const badElements = results.reduce((n, r) => n + (r.outcome === 'violations' ? r.violations.length : 0), 0)
  const uninspected = failed - count('violations')
  const lines = ['']
  let code = 0, status, reason = null, failure = null
  if (failed) {
    const parts = [
      badElements && `${badElements} element(s) not rendering their design token (source was fine; the render is not)`,
      uninspected && `${uninspected} route(s) could not be inspected`,
    ].filter(Boolean)
    failure = `${parts.join('; ')}.`
    lines.push(`✗ check:rendered — ${failure}`)
    code = 1; status = 'fail'
  } else if (!passed) {
    const why = !empty ? 'every route redirected; none of the requested routes was inspected'
      : !redirected ? 'routes rendered but 0 token-classed elements found; are markers/token classes present?'
        : 'no route was verified: some redirected, the rest had 0 token-classed elements'
    // machine-readable twin of `why` (#173) — the printed sentence stays byte-identical;
    // this is what the MCP payload's `steps.render.reason` carries, so an agent never has
    // to re-parse the prose to learn WHICH no-op this was.
    reason = !empty ? 'every-route-redirected'
      : !redirected ? 'no-token-classed-elements'
        : 'no-route-verified'
    lines.push(`check:rendered — nothing to check (${why})`)
    status = 'no-op'
  } else {
    lines.push(`✓ check:rendered — ${elements} element(s) across ${passed} of ${configured} route(s): the identity is applied at runtime.`)
    if (notVerified) lines.push(`⚠ ${notVerified} route(s) NOT verified (see above) — they are not part of this pass.`)
    status = 'pass'
  }
  const detail = [redirected && `${redirected} redirected`, empty && `${empty} with nothing to inspect`].filter(Boolean).join(', ')
  lines.push(`  routes: ${configured} configured = ${passed} passed + ${failed} failed + ${notVerified} not verified${detail ? ` (${detail})` : ''}`)
  // `failure` (#494): the text of the ✗ line, for `renderFindings`; null unless the step failed
  return { code, status, counts, lines, elements, reason, failure }
}

// ── whose server is on the port? (#172) ──────────────────────────────────────────────

/** How much of the dev server's stderr is kept for the failure message. Bounded on
 *  purpose: vite can emit megabytes, and this text is only ever shown on a failure. */
export const STDERR_TAIL_LIMIT = 8000

/** The loopback addresses the pre-spawn probe must test. `localhost` is NOT one host: it
 *  resolves to `127.0.0.1` and/or `::1` depending on the machine, and a foreign server can
 *  hold one family while vite happily binds the OTHER — after which `fetch(baseUrl)` may
 *  reach the foreign process while our own child is alive and well. Probing both families
 *  is what makes "the thing that answered is the thing we spawned" hold. */
export async function loopbackHosts() {
  const hosts = new Set(['127.0.0.1', '::1'])
  try { for (const a of await dns.lookup('localhost', { all: true })) hosts.add(a.address) } catch { /* no resolver: the two literals stand */ }
  return [...hosts]
}

export const PROBE_TIMEOUT_MS = 1000

/** The literal address the dev server is BOUND to, polled on, and navigated to (#178).
 *  Not `localhost`: that is a name, resolved per machine to `127.0.0.1` and/or `::1`, so
 *  "which server answers" depended on the resolver and on whichever address vite happened
 *  to pick. A wildcard (`0.0.0.0`) listener and a specific-address listener coexist on one
 *  port on macOS/BSD, and the kernel always routes a connection to the MOST SPECIFIC bound
 *  socket — so binding this exact literal and then talking only to it makes "the server we
 *  inspect is the server we spawned" true by construction, not by detection. If a foreign
 *  process already holds this exact address our bind fails, the `--strictPort` child exits,
 *  and #172's `child-exited` path names it. */
export const DEFAULT_RENDER_HOST = '127.0.0.1'

/** The host as it must appear inside a URL — an IPv6 literal needs brackets (`[::1]`),
 *  an IPv4 literal or a name is used as-is. */
export function hostForUrl(host) {
  const h = String(host || '').trim()
  return h.includes(':') && !h.startsWith('[') ? `[${h}]` : h
}

/** The host the render check binds/polls/navigates: the config's `host` when it is a
 *  non-empty string, else the loopback literal. A config value that is written must affect
 *  behaviour, and a missing/blank one must never silently become `localhost`. */
export function renderHost(cfg = {}) {
  const h = typeof cfg.host === 'string' ? cfg.host.trim() : ''
  return h || DEFAULT_RENDER_HOST
}

/** True IFF `stripped` (an unbracketed IPv6 literal already confirmed by `net.isIP`) is the
 *  wildcard/unspecified address in any of its equivalent written forms — `::`,
 *  `0:0:0:0:0:0:0:0`, or the IPv4-mapped `::ffff:0.0.0.0`. Node has no built-in "is this
 *  address unspecified" (only `isIP`'s family check), so `::` is expanded by hand: split on
 *  the elision, pad the missing groups with zero, and check every group is all-zero. */
function isUnspecifiedIPv6(stripped) {
  const mapped = stripped.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i)
  if (mapped) return mapped[1] === '0.0.0.0'
  let groups
  if (stripped.includes('::')) {
    const [head, tail] = stripped.split('::')
    const headParts = head ? head.split(':') : []
    const tailParts = tail ? tail.split(':') : []
    const missing = 8 - headParts.length - tailParts.length
    if (missing < 0) return false
    groups = [...headParts, ...Array(missing).fill('0'), ...tailParts]
  } else {
    groups = stripped.split(':')
  }
  return groups.length === 8 && groups.every((g) => /^0+$/.test(g))
}

/** Is `value` a literal, non-wildcard IP address — the only form `host` may take (#180)?
 *  Accepts IPv4/IPv6 literals via `node:net`'s `isIP`, and a bracketed IPv6 form
 *  (`hostForUrl` already tolerates one on the way out, so a config author who writes one in
 *  is not punished for it). Rejects hostnames (including `localhost`, which resolves to
 *  whichever address family the resolver prefers — exactly the ambiguity #178 pinned a
 *  literal to close), values carrying a scheme/port/path, and every wildcard/unspecified
 *  form (`0.0.0.0`, `::`, `::ffff:0.0.0.0`-style): a listener bound to one of those answers
 *  for every address on the machine, not the one we spawned and intend to inspect. */
export function isValidRenderHostLiteral(value) {
  if (typeof value !== 'string') return false
  const stripped = value.startsWith('[') && value.endsWith(']') ? value.slice(1, -1) : value
  // Issue #218 — a scoped IPv6 literal (`fe80::1%en0`) is rejected BEFORE `isIP`, because
  // `net.isIP` accepts the zone id and answers 6. Two distinct problems, one cause:
  //   1. A link-local address is only meaningful together with the interface that zone id
  //      names. It is not a routable destination: Chrome cannot navigate to it (the URL
  //      grammar has no place for a zone id — `%` would have to be percent-encoded and is
  //      not an address component), so a run configured this way could never inspect the
  //      page it spawned. #180 exists to catch exactly that class before anything is
  //      probed, spawned or launched.
  //   2. It defeated #180's own wildcard rejection: `isUnspecifiedIPv6('::%1')` sees the
  //      zone id as a final group, finds it isn't all-zero, and reports the UNSPECIFIED
  //      address as a specific one — so the wildcard this function exists to refuse got
  //      through whenever a zone id was appended to it.
  // Rejecting the whole form fixes both, and matches what `host` is documented to be: a
  // literal, non-wildcard IP address.
  if (stripped.includes('%')) return false
  const family = net.isIP(stripped)
  if (family === 0) return false
  if (family === 4) return stripped !== '0.0.0.0'
  return !isUnspecifiedIPv6(stripped)
}

/** Validates `cfg.host` BEFORE `renderHost` ever turns it into the literal that gets bound,
 *  probed, or navigated to. Missing, blank, or non-string is "not set" — that is always
 *  valid and falls through to `renderHost`'s default, unchanged by #180. A non-blank value
 *  must satisfy `isValidRenderHostLiteral`; anything else is invalid and must be rejected
 *  by name before any probe, spawn, or Chrome launch. Returns the offending trimmed raw
 *  value (for the error message) when invalid, else `null`. */
export function invalidRenderHostValue(cfg = {}) {
  if (typeof cfg.host !== 'string') return null
  const trimmed = cfg.host.trim()
  if (!trimmed) return null
  return isValidRenderHostLiteral(trimmed) ? null : trimmed
}

/** The documented `routes` entry shape (README): `{ "path": "/", "waitFor"?: string,
 *  "minElements"?: positive integer }`. Validated BEFORE any probe/spawn/Chrome launch —
 *  the same stage #180's `invalidRenderHostValue` established for `cfg.host` — because an
 *  entry that fails this shape reaches `runRoutes` with `route.path === undefined`, and
 *  EVERY route then fails with the baffling `✗ undefined — navigation failed — Protocol
 *  error (Page.navigate): Cannot navigate to invalid URL` instead of naming the real
 *  mistake (#225). Called only when `cfg.routes` is non-empty — the caller's existing
 *  "no routes configured" no-op still owns missing/empty `routes`, unchanged.
 *
 *  Returns `{ errors, warnings }`. `errors` names every entry, by index, that fails the
 *  documented shape outright (not a plain object; `path` missing/not a string/without a
 *  leading `/`; `waitFor` present but not a string; `minElements` present but not a
 *  positive integer) — any of these fails the whole run with reason `invalid-routes`.
 *  `warnings` names an entry carrying a key outside the documented set — per the package's
 *  design law (name, don't guess), an unrecognized key is reported, never silently
 *  dropped and never a failure on its own. Both empty for a fully valid `routes` array. */
export function invalidRoutesValue(routes) {
  const KNOWN_KEYS = new Set(['path', 'waitFor', 'minElements'])
  const SHAPE = '{ "path": "/", "waitFor"?: string, "minElements"?: positive integer }'
  const errors = []
  const warnings = []
  const strayKeys = new Map() // key → indexes of the routes carrying it
  routes.forEach((route, i) => {
    if (route === null || typeof route !== 'object' || Array.isArray(route)) {
      errors.push(`routes[${i}] must be an object of the form ${SHAPE}, got ${JSON.stringify(route)}`)
      return
    }
    if (typeof route.path !== 'string' || !route.path.startsWith('/')) {
      errors.push(`routes[${i}].path must be a string starting with "/", got ${JSON.stringify(route.path)}`)
    }
    if (route.waitFor !== undefined && typeof route.waitFor !== 'string') {
      errors.push(`routes[${i}].waitFor must be a string, got ${JSON.stringify(route.waitFor)}`)
    }
    if (route.minElements !== undefined && !(Number.isInteger(route.minElements) && route.minElements > 0)) {
      errors.push(`routes[${i}].minElements must be a positive integer, got ${JSON.stringify(route.minElements)}`)
    }
    for (const key of Object.keys(route)) {
      if (!KNOWN_KEYS.has(key)) { if (!strayKeys.has(key)) strayKeys.set(key, []); strayKeys.get(key).push(i) }
    }
  })
  // Issue #314 — ONE line per unrecognized key, not one per route carrying it: a stray key
  // copied across 16 routes was 16 lines of the same shape. The line names the key, how many
  // routes carry it and which (the first CAP, with an explicit count of the rest). A key on
  // a single route keeps the per-route wording exactly as before.
  const CAP = 10
  for (const [key, idx] of strayKeys) {
    if (idx.length === 1) { warnings.push(`routes[${idx[0]}] has an unrecognized key "${key}" — ignored (documented shape: ${SHAPE})`); continue }
    const shown = idx.slice(0, CAP).map((i) => `routes[${i}]`).join(', ')
    const more = idx.length > CAP ? ` … and ${idx.length - CAP} more` : ''
    warnings.push(`unrecognized key "${key}" on ${idx.length} routes (${shown}${more}) — ignored (documented shape: ${SHAPE})`)
  }
  return { errors, warnings }
}

/** How long the spawned child gets to disqualify itself AFTER the port first answers.
 *  A `--strictPort` clash makes vite exit in well under this; a healthy vite that is
 *  already serving never exits at all, so a normal run pays this once, in full.
 *
 *  KEPT after #178 pinned the host, deliberately. Pinning removes the *wildcard* race (a
 *  foreign `0.0.0.0` listener can no longer answer a poll aimed at the specific address
 *  our own socket holds), but NOT the exact-address one: if a foreign process grabs
 *  `<host>:<port>` in the gap between the pre-spawn probe and vite's bind, OUR bind is the
 *  one that fails, our `--strictPort` child exits — and until it does, the poll aimed at
 *  that exact address is answered by the squatter. Without this window the race is won by
 *  the wrong party and we would inspect, and then be authorized to kill, a stranger. On
 *  Linux the same applies to a wildcard squatter, where a specific bind under it fails
 *  outright. `settleReadiness` below is the one implementation, unit-tested. */
export const READY_SETTLE_MS = 750

/** Give an already-"ready" outcome a bounded chance to be overturned by the child's own
 *  exit. Returns the exit outcome when the child dies within `settleMs`, else the ready
 *  outcome unchanged; a non-ready outcome passes straight through. Pure apart from the
 *  timer (both inputs injected), so the race is testable without vite or a port. */
export async function settleReadiness(outcome, childExited, settleMs = READY_SETTLE_MS) {
  if (!outcome?.ready) return outcome
  return Promise.race([childExited, new Promise((r) => setTimeout(() => r(outcome), settleMs))])
}

/** Is `host:port` already held by someone? Answers by trying to CONNECT to it, per address
 *  family — not by binding it, and not by fetching `localhost`.
 *
 *  A bind probe was the obvious implementation and is WRONG on macOS/BSD: with
 *  `SO_REUSEADDR` (which Node sets), binding the specific `127.0.0.1` SUCCEEDS while
 *  another process holds the wildcard `0.0.0.0` on the same port — so a bind probe
 *  reported "free" for the single most common foreign listener there is, and the check
 *  went on to inspect and then kill it. A connect probe sees a listener however it bound.
 *
 *  Returns 'in-use' when the connection is accepted, 'free' on ECONNREFUSED, and
 *  'unavailable' for anything else (an address family this machine does not have, an
 *  unreachable host, a connect that hangs past PROBE_TIMEOUT_MS) — never an accusation
 *  that someone is squatting when we could not tell. 'unavailable' is safe because it is
 *  not the only guard: a foreign listener we failed to see still makes our own
 *  `--strictPort` child exit early, which `decideRenderServer` names. */
export function probeHostPort(host, port) {
  return new Promise((resolve) => {
    let done = false
    // Close with a clean FIN, not a destroy: the process we are probing is a server we do
    // not own and must not disturb — an abrupt RST shows up in its log as a client error.
    const finish = (v) => { if (!done) { done = true; try { s.end(); s.destroy() } catch { /* already gone */ } resolve(v) } }
    const s = net.connect({ host, port })
    s.setTimeout(PROBE_TIMEOUT_MS, () => finish('unavailable'))
    s.once('connect', () => finish('in-use'))
    s.once('error', (err) => finish(err?.code === 'ECONNREFUSED' ? 'free' : 'unavailable'))
  })
}

/** Which of `hosts` already has a listener on `port`. */
export async function findPortListeners(port, hosts) {
  const found = []
  for (const host of hosts) if (await probeHostPort(host, port) === 'in-use') found.push(host)
  return found
}

/** The whole "may we inspect what is on this port?" decision, as one pure function so it
 *  is unit-testable without a browser, a port, or a child process — same pattern as
 *  `summarizeRoutes` / `selectKillPids`.
 *
 *  Inputs: `occupiedHosts` (the pre-spawn probe's result, before we spawned anything),
 *  `exit` (`{code, signal}` if the child we spawned exited before becoming ready, else
 *  null), `ready` (the port answered HTTP), `stderrTail` (bounded tail of the child's
 *  stderr, for the message only).
 *
 *  Returns `{ ok, reason, ourServerRan, message }`.
 *
 *  `ourServerRan` is the OWNERSHIP fact the teardown backstop needs, and it is the only
 *  thing that may authorize it: "a server of ours is, or has been, running on this port."
 *  It deliberately does NOT mean "we called spawn" — that was the earlier field name
 *  (`startedServer`) and it was wrong, because a child that exited before the port ever
 *  answered never owned the port, so whatever is listening there NOW is by definition
 *  somebody else's (a foreign process that grabbed the port in the gap between our probe
 *  and vite's bind is exactly how that happens, and `--strictPort` then makes our child
 *  exit). Our own dead child needs no backstop: the process-group SIGKILL in `finally`
 *  already covers it. The backstop exists only for esbuild children of a server that
 *  actually RAN.
 *
 *    - `port-occupied`   — someone was already listening BEFORE we spawned. `ok:false`,
 *      `ourServerRan:false`: nothing on this port is ours. A process this run did not
 *      start is never killed.
 *    - `child-exited`    — our child exited before the port answered (strictPort clash,
 *      a vite config error, a crash). `ok:false`, named promptly instead of surfacing as
 *      a 30s wait timeout, and NEVER as a false "ready". `ourServerRan:false` — it never
 *      served on this port, so anything listening there now is not ours to kill.
 *    - `ready`           — the port answered AND our child is still the only thing that
 *      could have put it there (the probe said every loopback family was free). `ok:true`,
 *      `ourServerRan:true` — this is the case the backstop was written for.
 *    - `not-ready`       — defensive: neither ready nor exited, so our child is still
 *      alive and may well be holding the port it was given. `ourServerRan:true`. */
export function decideRenderServer({ port, occupiedHosts = [], exit = null, ready = false, stderrTail = '' } = {}) {
  if (occupiedHosts.length) {
    return {
      ok: false,
      reason: 'port-occupied',
      ourServerRan: false,
      message: `✗ check:rendered — port ${port} is already in use by another process; the render check did not run. Stop it or set a different "port" in check-rendered.config.json.`,
    }
  }
  if (exit) {
    const how = exit.signal ? `killed by ${exit.signal}` : `exit code ${exit.code}`
    // Stack FRAMES are dropped first: a node stack is mostly `    at …` lines, and keeping
    // the last few of those buries the one line that says what actually went wrong.
    // Bounded twice over regardless — the capture keeps at most STDERR_TAIL_LIMIT bytes,
    // and the MESSAGE keeps a few lines of that, each clipped, so a single unbroken
    // megabyte-long line can never become the failure message.
    const tail = String(stderrTail || '').trim().split(/\r?\n/)
      .map((l) => l.trim()).filter((l) => l && !/^at\s/.test(l)).slice(-5)
      .map((l) => (l.length > 200 ? l.slice(0, 200) + '…' : l)).join(' | ')
    return {
      ok: false,
      reason: 'child-exited',
      // NOT true: a child that exited before the port answered never owned the port, so
      // whatever is listening there now is somebody else's. Our dead child is already
      // covered by the process-group SIGKILL in `finally`.
      ourServerRan: false,
      message: `✗ check:rendered — the dev server exited before it was ready (${how}); the render check did not run.${tail ? ` Last output: ${tail}` : ''}`,
    }
  }
  if (ready) return { ok: true, reason: 'ready', ourServerRan: true, message: null }
  return {
    ok: false,
    reason: 'not-ready',
    ourServerRan: true,
    message: `✗ check:rendered — the dev server never answered on port ${port}; the render check did not run.`,
  }
}

// ── teardown backstop — which pids may be killed to free the port ────────────────────

/** A port has one listener, occasionally two (IPv4 + IPv6 held by different processes).
 *  More pids than this is not "a busy port", it is output we have misread — and a
 *  misread list must never reach SIGKILL. Deliberately generous; still far below "every
 *  process on the machine". */
export const MAX_PLAUSIBLE_LISTENERS = 8

/** The pids the backstop may SIGKILL, from raw `lsof -t` output. Pure, so it is
 *  unit-testable. Returns `{ pids, skipped }`:
 *    - `skipped: null` — the output was understood; `pids` (possibly empty) is the list.
 *    - `skipped: 'unrecognised-output'` — some non-empty line was not a bare integer.
 *    - `skipped: 'implausible-count'` — more than MAX_PLAUSIBLE_LISTENERS distinct pids.
 *  When `skipped` is set, `pids` is ALWAYS empty: this feeds a destructive operation, so
 *  malformed output ABORTS the whole selection rather than being filtered line by line
 *  (an lsof that ignores `-t`/`-sTCP:LISTEN` — BusyBox's does, and exits 0 — prints
 *  pid/exe/fd/target for every process; picking the digit tokens out of that would kill
 *  unrelated processes and fd numbers read as pids).
 *  On top of that, whatever lsof returns, this process and its parent are never in the
 *  list (this process holds a keep-alive CLIENT socket on the port from `waitForServer`;
 *  killing it destroys the result before it is printed), nor are pids 0 and 1. */
export function selectKillPids(lsofOutput, { selfPid = process.pid, parentPid = process.ppid } = {}) {
  const lines = String(lsofOutput ?? '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  // all-or-nothing: a `-123` line (a process GROUP in kill(2)), a tab, a path — anything
  // that is not a bare non-negative integer means this is not `lsof -t` output at all.
  if (!lines.every((l) => /^\d+$/.test(l))) return { pids: [], skipped: 'unrecognised-output' }
  const all = [...new Set(lines.map(Number))]
  if (!all.every(Number.isSafeInteger)) return { pids: [], skipped: 'unrecognised-output' }
  // the cap judges lsof's output, so it is applied BEFORE the protected set is removed.
  if (all.length > MAX_PLAUSIBLE_LISTENERS) return { pids: [], skipped: 'implausible-count' }
  const protectedPids = new Set([selfPid, parentPid, 0, 1])
  return { pids: all.filter((pid) => !protectedPids.has(pid)), skipped: null }
}

/** The one line printed when the backstop refused to act. Starts at column 0 so it can
 *  never be read as a per-route line (`  ⚠ <path> — …`) by the MCP log parser. */
export function backstopSkippedLine(port, skipped) {
  const why = skipped === 'implausible-count' ? `implausible lsof output (more than ${MAX_PLAUSIBLE_LISTENERS} listeners)` : 'unrecognised lsof output'
  return `⚠ check:rendered port backstop skipped: ${why}; nothing was killed. If the next run reports the port in use, free tcp:${port} manually.`
}

/** Raw `ps -o pid=,pgid= -p <list>` output → which of `pids` this run provably started
 *  (#178). Pure, so the destructive decision is unit-testable without spawning anything.
 *
 *  Ownership rule: the dev server is spawned `detached`, so it LEADS its own process
 *  group — its pgid equals its own pid, and every descendant it spawns (vite's esbuild
 *  children, the reason this backstop exists at all) inherits that pgid. A listener is
 *  therefore ours exactly when `pgid === childPid`. "Same port number" was never evidence
 *  of ownership; process-group membership is.
 *
 *  Returns `{ pids, foreign, exited, skipped }`:
 *    - `skipped: null` — the facts were understood. `pids` is the owned (killable) list,
 *      `foreign` the listeners left alone, `exited` the ones `ps` no longer knows about.
 *    - `'ps-unavailable'`     — `ps` could not be run at all (`psOutput` null/undefined).
 *    - `'unrecognised-ps-output'` — some non-empty line was not exactly `<pid> <pgid>`, or
 *      it named a pid we never asked about, or one pid came back with two different pgids.
 *    - `'invalid-child-pid'`  — no usable pid for our own child.
 *  When `skipped` is set, `pids` (and `foreign`) are ALWAYS empty — the same all-or-nothing
 *  rule as `selectKillPids`: this feeds SIGKILL, so a fact we could not read aborts the
 *  whole selection rather than being filtered line by line. Unknown never resolves to kill.
 *
 *  A candidate ABSENT from well-formed `ps` output is NOT a missing fact: `ps` answered,
 *  and the answer is that the process is gone (it died between `lsof` and here — routine,
 *  the process-group SIGKILL in `finally` runs first). It is reported in `exited`, killed
 *  never, and does not abort the rest — an already-dead pid is not ambiguity. */
export function selectOwnedPids(pids, psOutput, childPid) {
  const none = (skipped) => ({ pids: [], foreign: [], exited: [], skipped })
  const candidates = [...new Set(pids || [])]
  if (!candidates.length) return { pids: [], foreign: [], exited: [], skipped: null }
  if (!Number.isSafeInteger(childPid) || childPid <= 1) return none('invalid-child-pid')
  if (psOutput == null) return none('ps-unavailable')
  const lines = String(psOutput).split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  const want = new Set(candidates)
  const pgid = new Map()
  for (const line of lines) {
    // strict, all-or-nothing shape — exactly two bare non-negative integers. A header row,
    // a BusyBox `ps` that ignored `-o` and printed a full listing, an extra column: all
    // land here and stop the selection dead.
    const m = /^(\d+)[ \t]+(\d+)$/.exec(line)
    if (!m) return none('unrecognised-ps-output')
    const pid = Number(m[1]), group = Number(m[2])
    if (!Number.isSafeInteger(pid) || !Number.isSafeInteger(group)) return none('unrecognised-ps-output')
    // ps answering about something we never asked about means we are not reading `ps -p`.
    if (!want.has(pid)) return none('unrecognised-ps-output')
    if (pgid.has(pid) && pgid.get(pid) !== group) return none('unrecognised-ps-output')
    pgid.set(pid, group)
  }
  const owned = [], foreign = [], exited = []
  for (const pid of candidates) {
    if (!pgid.has(pid)) exited.push(pid)
    else if (pgid.get(pid) === childPid) owned.push(pid)
    else foreign.push(pid)
  }
  return { pids: owned, foreign, exited, skipped: null }
}

/** The one line naming a listener on our port that this run did not start, so it is left
 *  running. Column 0, like `backstopSkippedLine`, so the MCP log parser can never read it
 *  as a per-route line. */
export function foreignListenerLine(port, pids) {
  const who = pids.length === 1 ? `pid ${pids[0]}` : `pids ${pids.join(', ')}`
  return `⚠ check:rendered left tcp:${port} listener ${who} alone: not started by this run.`
}

/** The one line printed when ownership could not be established at all — nothing is killed,
 *  including processes that may well have been ours. Column 0, same reason as above. */
export function ownershipSkippedLine(port, skipped) {
  const why = skipped === 'ps-unavailable' ? 'ps could not be run'
    : skipped === 'invalid-child-pid' ? 'the dev server child has no usable pid'
      : 'unrecognised ps output'
  return `⚠ check:rendered port backstop skipped: could not establish process-group ownership (${why}); nothing was killed. If the next run reports the port in use, free tcp:${port} manually.`
}

/** Kill whatever is still LISTENING on the port (never a mere client of it). Silent in
 *  the normal cases — lsof missing, a non-zero exit (nothing listening, or a real lsof
 *  rejecting the flag), or empty output. An lsof that IGNORES the flags, exits 0 and
 *  prints some other format (BusyBox) is caught by `selectKillPids`'s shape check: the
 *  kill list is empty and the skip is reported in one line — a safety step that did not
 *  run is never silent. The line changes neither the exit code nor the tri-state status.
 *
 *  Returns `{ killed, notices }` (#173): `notices` is every line this printed, returned as
 *  data so the MCP payload can report a safety step that did not run without re-parsing
 *  stdout. Printing is unchanged — a notice is a copy of the line, not a replacement. */
function killPortListeners(port, childPid, print = dnaLog) {
  const notices = []
  // `log` still prints exactly what it always printed, and additionally keeps the line as
  // data (#173). Collecting at the single point every notice already goes through is what
  // keeps "printed" and "reported" from ever drifting apart.
  const log = (line) => { notices.push(line); print(line) }
  let out = ''
  // maxBuffer: a whole-system BusyBox listing can exceed the 1 MB default, and an overflow
  // would throw into the silent branch — hiding exactly the skip this must report.
  try { out = execFileSync('lsof', ['-ti', `tcp:${port}`, '-sTCP:LISTEN'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 }) } catch { return { killed: [], notices } }
  const { pids, skipped } = selectKillPids(out)
  if (skipped) log(backstopSkippedLine(port, skipped))
  if (skipped || !pids.length) return { killed: [], notices }
  // #178 — well-formed is not the same as OURS. Ask `ps` for each candidate's process
  // group and kill only our own detached child's group. `ps` exiting non-zero because
  // every candidate has already gone is an ANSWER (empty output), not a tool failure;
  // anything else (ENOENT, a signal) leaves the facts unknown, so nothing is killed.
  let psOut = null
  try {
    psOut = execFileSync('ps', ['-o', 'pid=,pgid=', '-p', pids.join(',')], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 4 * 1024 * 1024 })
  } catch (err) { psOut = typeof err?.status === 'number' ? String(err.stdout ?? '') : null }
  const owned = selectOwnedPids(pids, psOut, childPid)
  if (owned.skipped) { log(ownershipSkippedLine(port, owned.skipped)); return { killed: [], notices } }
  if (owned.foreign.length) log(foreignListenerLine(port, owned.foreign))
  for (const pid of owned.pids) { try { process.kill(pid, 'SIGKILL') } catch { /* already gone */ } }
  return { killed: owned.pids, notices }
}

/** Issue #261 — what an unread theme config means for the render probe, by
 *  `themeConfigSkips` reason: the probe is given the model's size and colour tokens, and a
 *  theme that was not read contributes none. */
const RENDER_THEME_CONFIG_CONSEQUENCE = {
  [CONFIG_LOAD_ERROR]: 'theme config: its type scale and colours were not read, so an element styled with a size token only the theme declares is not probed — this step covers what .dna/identity.yaml and the CSS token sources declare',
  [CONFIG_NOT_READ]: 'theme config: an element styled with a size token only this file declares is not probed',
}

/** Issue #261 — the summary lines as printed: with a theme config unread, the pass line is
 *  `⚠`, never `✓` (the same rule `dna check`'s lint headline follows). Pure, so it is
 *  testable without Chrome. Every other line is returned as it is. */
export function renderSummaryLines(lines, configLoad) {
  if (!configLoad?.length) return lines
  return lines.map((l) => (l.startsWith('✓ check:rendered') ? `⚠${l.slice(1)}` : l))
}

/** Issue #261 — `runRendered` built the token model without the config-error callback, so
 *  `dna check --only=render` said nothing about a theme config that never loaded. The run
 *  itself is `runRenderedStep`; this wrapper is where the model's account of it
 *  (`themeConfigSkips`) reaches the result object — as `configLoad`, on EVERY return path
 *  after the model exists, so no early return can drop it. */
export async function runRendered(opts = {}) {
  // #494 — `routeResults` (each route's result object) and `failure` (the text of the step's
  // `✗ check:rendered — …` line) are set where they are produced; `findings` is built from them
  // (`renderFindings`), on every return path, so no consumer reads the printed lines.
  const report = { configLoad: [], routeResults: [], failure: null }
  const result = await runRenderedStep(opts, report)
  const findings = renderFindings(report.routeResults, report.failure)
  return report.configLoad.length ? { ...result, configLoad: report.configLoad, findings } : { ...result, findings }
}

async function runRenderedStep({ root = process.cwd(), audit = false, base = 'HEAD', configPath = 'check-rendered.config.json', requested = false, chromeCandidates } = {}, report) {
  const ROOT = root
  // #173 — notices are the lines this step prints that are NEITHER a finding NOR the
  // status (the teardown backstop's skip/left-alone lines, the unverifiable-colour list).
  // They are threaded as DATA from where they are produced so the MCP payload never has to
  // re-parse the printed text; the printed lines themselves are untouched. One array, a
  // shared reference carried on every return — the teardown backstop runs in `finally`,
  // i.e. AFTER an early `return`'s object is built, so it must be able to append to the
  // very array that object already holds.
  const notices = []
  const cfgFile = path.resolve(ROOT, configPath)
  if (!fs.existsSync(cfgFile)) { dnaLog('check:rendered — nothing to check (no check-rendered config)'); return { code: 0, status: 'no-op', reason: 'no-config', notices } }
  let cfg
  try { cfg = parseConfigText(fs.readFileSync(cfgFile, 'utf8'), configPath) } catch (e) {
    if (!(e instanceof ConfigInvalidError)) throw e
    // #398 — the render config is not valid JSON (or not an object): one named line, not a
    // SyntaxError stack. `message` reaches the MCP payload as `steps.render.message`.
    const message = `${e.message} — the render check did not run`
    console.error(`✗ check:rendered — ${message}`)
    report.failure = message
    return { code: 1, status: 'fail', reason: 'config-invalid', message, notices }
  }
  const rootSelector = cfg.rootSelector || 'body'

  let dsCfg
  try { dsCfg = loadConfig(ROOT, cfg.dsLintConfig) } catch (e) {
    if (!(e instanceof ConfigInvalidError)) throw e
    // #356 — the ds-lint config is not valid JSON: one named line, not a SyntaxError stack
    const message = `${e.message} — the render check did not run`
    console.error(`✗ check:rendered — ${message}`)
    report.failure = message
    return { code: 1, status: 'error', message, notices }
  }
  if (!dsCfg) { dnaLog(NO_IDENTITY_MSG); return { code: 0, status: 'no-identity', reason: 'no-identity', notices } }
  const model = await buildModel(dsCfg, ROOT)
  // #261 — named here, once, before any outcome below (most of which are early returns),
  // at column 0 like this step's other notices (an indented `  ⚠ <path> — …` is a route's line).
  report.configLoad = themeConfigSkips(model)
  for (const s of report.configLoad) {
    const line = themeConfigLine(s, RENDER_THEME_CONFIG_CONSEQUENCE[s.reason])
    dnaLog(line)
    notices.push(line)
  }
  // (`Object.fromEntries` defines own properties, so a step named `__proto__` is a key)
  const fontMap = Object.fromEntries(model.fontTokens)
  // #724 — the colour classes the probe checks, each with the value it must compute to, read
  // from what the project declares (renderColorPlan): never a variable name built from a token key,
  // and never a token that is not a colour.
  const colorPlan = renderColorPlan(model, dsCfg)
  const colors = colorPlan.colors

  // diff-default: app source (config) + the token files the model loaded + this config.
  if (!audit) {
    // Same failure class as `runLint` (see `baseRefResolves` in core/lint.mjs): an unresolvable `base` (shallow
    // clone / bad ref) or an unanswered git is indistinguishable from a genuine no-op unless checked up front.
    const baseProblem = baseRefProblem(ROOT, base)
    if (baseProblem) {
      console.error(`✗ ${baseProblem}`)
      return { code: 1, status: 'error', error: baseProblem, reason: 'unresolvable-base', notices }
    }
    // #398 — `scopePaths` names the app source whose change starts the run. Absent, it is
    // an empty list and says so (once, column 0 like this step's other notices); present
    // but not a list, it is an invalid config (a string would have been spread letter by
    // letter into one-character globs). `--audit` never reads it.
    if (cfg.scopePaths !== undefined && !Array.isArray(cfg.scopePaths)) {
      const got = cfg.scopePaths === null ? 'null' : typeof cfg.scopePaths === 'object' ? 'an object' : `a ${typeof cfg.scopePaths}`
      const message = `invalid "scopePaths" in ${configPath} — it must be a list of paths or globs (got ${got}); the render check did not run.`
      console.error(`✗ check:rendered — ${message}`)
      report.failure = message
      return { code: 1, status: 'fail', reason: 'invalid-scope-paths', message, notices }
    }
    if (cfg.scopePaths === undefined) {
      const line = `⚠ check:rendered — no "scopePaths" in ${configPath}, read as an empty list: this run starts only when a token source or ${configPath} changed vs ${base} (--audit does not read it).`
      dnaLog(line)
      notices.push(line)
    }
    // #398 — an entry that is not a path string cannot name anything, so it is left out of the
    // pathspec; each one is named (index and value), never dropped without a word.
    const scopeEntries = cfg.scopePaths ?? []
    const ignored = scopeEntries.map((g, i) => [i, g]).filter(([, g]) => typeof g !== 'string' || !g.trim())
    if (ignored.length) {
      const shown = ignored.slice(0, 10).map(([i, g]) => `[${i}] ${JSON.stringify(g)}`).join(', ')
      const line = `⚠ check:rendered — ${ignored.length} "scopePaths" entr${ignored.length === 1 ? 'y' : 'ies'} in ${configPath} ${ignored.length === 1 ? 'is' : 'are'} not a non-empty path string and ${ignored.length === 1 ? 'was' : 'were'} ignored: ${shown}${ignored.length > 10 ? `, and ${ignored.length - 10} more` : ''}.`
      dnaLog(line)
      notices.push(line)
    }
    const globs = [...scopeEntries, ...model.tokenSourceFiles, path.relative(ROOT, cfgFile)].filter((g) => typeof g === 'string' && g.trim())
    // `scopePaths` may hold globs, so this one call keeps git's own pathspec reading (the others are literal, #301).
    // #429 — and runs without the GIT_*_PATHSPECS variables (`cleanPathspecEnv`): GIT_LITERAL_PATHSPECS
    // made every glob a literal name, so a changed file read as "nothing to check"
    const lists = gitChangeLists(ROOT, ['diff', '--name-only', base], globs, { magicPathspecs: true, cleanPathspecEnv: true })
    if (lists.problem) {
      console.error(`✗ ${lists.problem}`)
      return { code: 1, status: 'error', error: lists.problem, reason: 'git-failed', notices }
    }
    const changed = lists.outs.join('').replace(/\0/g, '').trim() // the untracked listing is NUL-separated
    if (!changed) { dnaLog('check:rendered — nothing to check (no render code changed vs ' + base + '; --audit for a full run)'); return { code: 0, status: 'no-op', reason: 'no-changes', notices } }
  }

  // #611 — this step starts the project's dev server (`node_modules/.bin/vite`), which runs the
  // project's Vite config and app code: with config execution off it does not start, and the step
  // says it did not run (a named no-op; the exit contract makes it exit 2 only when `--only` asked
  // for it and nothing else checked), as check:cn does.
  if (!execConfigEnabled()) {
    dnaLog('check:rendered — did not run (exec disabled): it starts your dev server (node_modules/.bin/vite), which runs your Vite config and app code, and dna was run with --no-exec-config (or execConfig: false). Run without it to check the rendered pages')
    return { code: 0, status: 'no-op', reason: 'exec-disabled', notices }
  }
  // #353 — a configured browser path that does not exist is named on every run that gets
  // this far (it never changes the exit code by itself), and goes into `notices` for MCP.
  const chrome = resolveChrome(cfg.chromePath, { platformPaths: chromeCandidates, root: ROOT })
  for (const line of missingChromeLines(chrome)) { dnaLog(line); notices.push(line) }
  // A requested `--only=render` that cannot run is a failure, not "nothing to check" (the
  // `bin/dna.mjs` precedent for a missing render module); a plain `dna check` keeps the no-op.
  const couldNotRun = (reason, why) => {
    const message = `could not run: ${why}`
    dnaLog(`✗ check:rendered — ${message}`)
    report.failure = message
    return { code: 1, status: 'fail', reason, message, notices }
  }
  let puppeteer
  try { puppeteer = (await import('puppeteer-core')).default } catch {
    if (requested) return couldNotRun('no-puppeteer-core', 'puppeteer-core is not installed (npm i -D puppeteer-core)')
    dnaLog('check:rendered — nothing to check (puppeteer-core not installed)'); return { code: 0, status: 'no-op', reason: 'no-puppeteer-core', notices }
  }
  const chromePath = chrome.path
  if (!chromePath) {
    const where = `no Chrome found (looked in: ${chrome.looked.join(', ')})`
    if (requested) return couldNotRun('no-chrome', where)
    dnaLog(`check:rendered — nothing to check (${where}; set chromePath in config or CHROME_PATH)`); return { code: 0, status: 'no-op', reason: 'no-chrome', notices }
  }

  if (!cfg.routes?.length) { dnaLog('check:rendered — nothing to check (no routes configured)'); return { code: 0, status: 'no-op', reason: 'no-routes', notices } }
  const port = cfg.port || 5174
  // #180 — a `host` the author DID set must be a literal, non-wildcard IP, checked before
  // anything is probed, spawned, or launched. Missing/blank/non-string is "not set" and
  // falls through to `renderHost`'s default untouched — only a value that was actually
  // written and is wrong gets rejected here.
  const invalidHost = invalidRenderHostValue(cfg)
  if (invalidHost != null) {
    const msg = `"host" must be a literal IP address (e.g. "127.0.0.1" or "::1"), not "${invalidHost}"`
    console.error(`✗ check:rendered — ${msg}; the render check did not run.`)
    report.failure = `${msg}; the render check did not run.`
    return { code: 1, status: 'fail', reason: 'invalid-host', notices }
  }
  // #225 — every `routes` entry must satisfy the documented shape BEFORE anything is
  // probed, spawned, or launched, for the same reason #180 gates `host` here: an entry
  // that fails this reaches `runRoutes` with `route.path === undefined`, and every route
  // then fails with an unhelpful "undefined — navigation failed" instead of naming the
  // real mistake. `cfg.routes` is guaranteed non-empty here (the no-op above already
  // returned for missing/empty).
  const { errors: routeErrors, warnings: routeWarnings } = invalidRoutesValue(cfg.routes)
  if (routeErrors.length) {
    const msg = `invalid "routes" entry — ${routeErrors.join('; ')}`
    console.error(`✗ check:rendered — ${msg}; the render check did not run.`)
    report.failure = `${msg}; the render check did not run.`
    return { code: 1, status: 'fail', reason: 'invalid-routes', notices }
  }
  for (const warning of routeWarnings) {
    const line = `⚠ check:rendered — ${warning}`
    dnaLog(line)
    notices.push(line)
  }
  // #178 — one literal address, used for the bind, the readiness poll AND every page.goto.
  // Never `localhost`: see DEFAULT_RENDER_HOST.
  const host = renderHost(cfg)
  const baseUrl = `http://${hostForUrl(host)}:${port}`
  let server, browser, results = []
  // The ONE thing that may authorize the destructive teardown backstop — and it is the
  // very object `decideRenderServer` returns, not a second local variable tracking the
  // same idea: a separate flag is a value the unit tests can assert while the kill is
  // gated on something else, free to drift apart. `null` until a decision exists, and the
  // backstop reads `?.ourServerRan === true`, so EVERY path that leaves before then — the
  // probe throwing, spawn ENOENT, a rejected wait — defaults to "do not kill".
  let decision = null

  const waitForServer = (ms = 30000) => waitForReady(baseUrl, ms)

  // spawn vite DIRECTLY (not via `npm run`) so teardown by pid is deterministic — an npm
  // wrapper leaks the vite child and squats the port for the next run.
  const viteBin = path.join(ROOT, 'node_modules/.bin', process.platform === 'win32' ? 'vite.cmd' : 'vite')

  try {
    // #172 — before spawning anything, refuse a port someone else already holds. Probing
    // BOTH loopback families is the point: vite can bind 127.0.0.1 while a foreign server
    // holds ::1, and `fetch('http://localhost:<port>')` may then reach the foreign one.
    // The pinned host is always probed, even when it is a config-supplied non-loopback one.
    const occupiedHosts = await findPortListeners(port, [...new Set([host, ...await loopbackHosts()])])
    if (occupiedHosts.length) {
      decision = decideRenderServer({ port, occupiedHosts })
      dnaLog(`\n${decision.message}`)
      report.failure = stepFailureText(decision.message)
      return { code: 1, status: 'fail', reason: decision.reason, notices }
    }

    // `--host <literal>` pins the bind to the same address the poll and every page.goto
    // use; `detached` makes the child lead its own process group, which is what the
    // teardown backstop's ownership test reads (#178).
    server = spawn(viteBin, ['--host', host, '--port', String(port), '--strictPort'], { cwd: ROOT, detached: true, stdio: ['ignore', 'ignore', 'pipe'] })
    // A bounded tail of the child's stderr, used ONLY in the child-exited message below —
    // never printed on a successful run. Unbounded capture of a dev server's output would
    // be a memory leak; `stdio: 'ignore'` would throw the reason for the exit away.
    let stderrTail = ''
    server.stderr?.on('data', (d) => { stderrTail = (stderrTail + d).slice(-STDERR_TAIL_LIMIT) })
    server.stderr?.on('error', () => {})
    // spawn() does not throw synchronously for a missing binary (ENOENT) — the child
    // process emits an async 'error' event instead. Race it against waitForServer() so
    // either failure mode is caught here, not left to crash the process uncaught.
    const spawnFailure = new Promise((_, reject) => { server.once('error', reject) })
    // The AUTHORITATIVE signal that the answering server is ours is the child itself: an
    // early exit (strictPort clash, config error, crash) must surface by name here rather
    // than as a 30s waitForServer timeout — and must never be reported as "ready".
    const childExited = new Promise((resolve) => { server.once('exit', (code, signal) => resolve({ exit: { code, signal } })) })
    let outcome = await Promise.race([waitForServer().then(() => ({ ready: true })), childExited, spawnFailure])
    // "Ready" alone is not proof the answer came from US. Pinning the host (#178) removes
    // the wildcard case by construction — a foreign `0.0.0.0` listener cannot answer a
    // poll aimed at the specific address our own socket holds — but not the exact-address
    // one: a process that grabs `<host>:<port>` in the gap between the probe and vite's
    // bind answers the very first poll, instantly, while our own `--strictPort` child is
    // still on its way to exiting. Give the child a short, bounded chance to disqualify
    // itself before we believe it. Verified by forcing exactly that race with the probe
    // stubbed out; the window itself is unit-tested via `settleReadiness`.
    outcome = await settleReadiness(outcome, childExited)
    decision = decideRenderServer({ port, exit: outcome.exit || null, ready: !!outcome.ready, stderrTail })
    if (!decision.ok) {
      dnaLog(`\n${decision.message}`)
      report.failure = stepFailureText(decision.message)
      return { code: 1, status: 'fail', reason: decision.reason, notices }
    }
    browser = await puppeteer.launch({ executablePath: chromePath, headless: 'new', args: ['--no-sandbox', '--disable-gpu'] })

    dnaLog(`\ncheck:rendered — ${cfg.routes.length} route(s), Chrome @ ${baseUrl}`)
    results = report.routeResults = await runRoutes({ browser, routes: cfg.routes, baseUrl, rootSelector, viewport: cfg.viewport, evaluateArgs: { fontMap, colors, rootSelector } })
  } catch (err) {
    // The dev server or the browser never came up (binary missing/unspawnable) — a real
    // attempt that couldn't even start is a fail, never a silent no-op. A single route
    // failing does NOT land here: `runRoutes` accounts for each route on its own.
    const msg = err?.code === 'ENOENT'
      ? `vite binary not found at ${viteBin} — is it installed? (run \`npm install\` in the project root)`
      : (err?.message || String(err))
    dnaLog(`\n✗ check:rendered — could not run the render check: ${msg}`)
    report.failure = `could not run the render check: ${msg}`
    return { code: 1, status: 'fail', reason: 'could-not-run', notices }
  } finally {
    if (browser) await browser.close().catch(() => {})
    if (server?.pid) {
      for (const target of [-server.pid, server.pid]) { try { process.kill(target, 'SIGKILL') } catch { /* already gone */ } }
    }
    // backstop: vite spawns esbuild children that can outlive the signal — free the port hard.
    // Gated on the decision's own ownership fact (#172), never on a parallel flag: unless
    // a server of OURS actually ran on this port, nothing listening on it is ours to kill.
    // `decision` is null on every path that ended before a decision existed, so the
    // default — for a probe that threw, an unspawnable vite, any unforeseen throw — is to
    // kill nothing. Inside that gate, #178 adds a second, NARROWER condition: each surviving
    // listener must also belong to our detached child's process group, so a foreign process
    // that merely shares the port number is named and left running.
    // #173 — the backstop's own lines (skip / left-alone) come back as data alongside the
    // pids, so the MCP payload can carry them without re-parsing stdout. They are still
    // printed, byte-identically, by `killPortListeners` itself.
    if (decision?.ourServerRan === true && process.platform !== 'win32') notices.push(...killPortListeners(port, server?.pid).notices)
  }

  // Colour tokens neither probe form resolved, across every inspected route — named once
  // here (never silently dropped, never given a fabricated "expected" value from #156).
  // Zero leading spaces: an indented "  ⚠ <path> — ..." line is a route's line in the report.
  const colorUnverifiable = new Set()
  for (const r of results) for (const n of r.colorUnverifiable || []) colorUnverifiable.add(n)
  if (colorUnverifiable.size) {
    const line = `⚠ ${colorUnverifiable.size} colour token(s) not verifiable by the render probe (neither hsl(var(--x)) nor var(--x) resolved): ${[...colorUnverifiable].join(', ')}`
    dnaLog(line)
    notices.push(line)
  }

  // #724 — a theme colour whose value did not come to a colour on the page, with why (merged
  // across routes by name, the first route's reason kept).
  const unresolved = new Map()
  for (const r of results) for (const u of r.colorUnresolved || []) if (!unresolved.has(u.name)) unresolved.set(u.name, u)
  const unresolvedLine = colorUnresolvedLine([...unresolved.values()])
  if (unresolvedLine) {
    dnaLog(unresolvedLine)
    notices.push(unresolvedLine)
  }
  // #724 — a theme colour the probe cannot compute at all (not a string, or element-dependent).
  const notProbedLine = colorNotProbedLine(colorPlan.notProbed)
  if (notProbedLine) {
    dnaLog(notProbedLine)
    notices.push(notProbedLine)
  }

  // #176 — every colour token the probe has nothing to check against (an observed-only colour,
  // a `dna allow color` adoption, a DTCG colour with no custom property) is named here, separately
  // from #156's colorUnverifiable above. #724: what `renderColorPlan` covered (the theme's colours,
  // the colour custom properties, and the custom properties that are not colours) is not named.
  const undeclared = colorUndeclaredNotice(model.colorTokens, colorPlan.covered)
  const colorUndeclared = undeclared?.list || []
  if (undeclared) {
    dnaLog(undeclared.line)
    notices.push(undeclared.line)
  }

  // three outcomes; a run that verified zero routes is not a pass.
  const summary = summarizeRoutes(results, cfg.routes.length)
  report.failure = summary.failure
  for (const line of renderSummaryLines(summary.lines, report.configLoad)) dnaLog(line)
  // `elements` / `reason` / `notices` (#173) are what the MCP payload's `steps.render`
  // reports; `elements` is the very number the ✓ summary line prints, so the payload and
  // the CLI can never disagree about how much was verified. `colorUndeclared` (#176) is the
  // FULL list (never truncated, unlike the printed line above) so an MCP consumer can see
  // every excluded token, not just the first N named on stdout.
  return { code: summary.code, status: summary.status, routes: summary.counts, elements: summary.elements, reason: summary.reason, notices, colorUndeclared }
}
