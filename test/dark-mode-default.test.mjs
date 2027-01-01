#!/usr/bin/env node
/**
 * Issue #358 (ADR-0004) — a dark-mode value is never the default identity value.
 *
 * With no `tokenScopes.prefer` entry deciding, `chooseDefinition` (core/token-scopes.mjs) reads
 * the last definition of a custom property declared OUTSIDE the project's declared dark-mode
 * variant — the selector Tailwind's `darkMode` names (and that selector on `:root` / `html`),
 * and `@media (prefers-color-scheme: dark)` — when another definition exists:
 *
 *   [declared]  `darkMode: ['class']` → `.dark`; `['class', '<sel>']`, `'selector'`,
 *               `['selector', '<sel>']`; `'media'`, `false` or no key → the media query only
 *   [no guess]  `.dark-sidebar`, `.theme-dark`, `.dark .panel`, `[data-mode="night"]` (not
 *               declared) are ordinary selectors (last declared, the #349 warning)
 *   [convention] #674: `.dark` and `[data-theme=dark]` (also on `:root` / `html`) are the dark
 *               theme with or without a `darkMode` setting naming them (team-scenario b2)
 *   [not read]  `['variant', …]`, presets, a getter that throws, a config that does not load,
 *               Tailwind 4's `@custom-variant dark` in CSS: named, never guessed
 *   [rule]      a scoped override (`.app`) is still read; a dark-only property is still read;
 *               `tokenScopes.prefer` overrides it
 *   [printed]   the header, the rows, the summary line, doctor's line and `--json`
 *   [upgrade]   an identity holding the dark-mode values is stale in doctor; `--force` changes
 *               exactly those entries, named in its diff; a second `--force` is byte-identical
 *   [agree]     `dna check`, `dna resolve` and the font table read the same choice (#247)
 *   [same]      a project the rule does not touch prints and returns what it did before
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import postcss from 'postcss'
import { runStart, runResolve, runLint, runDoctor, formatDoctor, readIdentity, buildModel, loadConfig } from '../core/index.mjs'
import { declContextSegments } from '../core/model.mjs'
import { chooseDefinition, darkModeVariant, inDarkModeVariant, customDarkVariants, OUTSIDE_DARK_MODE, LAST_DECLARED, TOKEN_SCOPES_PREFER } from '../core/token-scopes.mjs'
import { startToolGroup } from '../mcp/tools/start-tools.mjs'

async function capture(fn) {
  const orig = console.log
  let out = ''
  console.log = (...a) => { out += a.join(' ') + '\n' }
  let ret
  try { ret = await fn() } finally { console.log = orig }
  return { out, ret }
}
let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
console.log('\ndark-mode-default (issue #358) — a dark-mode value is never the default identity value')

const made = []
const THEME_CONFIG = 'tailwind.config.js' // generic-ok: the test project's own theme config, matched by model.mjs's own tailwind.config.[cm]?[jt]s discovery
/** A scratch project: `files` (path → content); the token sources are styles/* and the theme config. */
function project(name, files, extra = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `dna-dark-${name}-`))
  made.push(tmp)
  const cfg = { includePaths: ['components'], tokenSources: ['styles/*', 'tailwind.config.*'], ...extra }
  fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), JSON.stringify(cfg))
  fs.mkdirSync(path.join(tmp, 'components'))
  fs.writeFileSync(path.join(tmp, 'components/a.css'), '.a { color: var(--card); }\n')
  for (const [f, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(tmp, f)), { recursive: true })
    fs.writeFileSync(path.join(tmp, f), content)
  }
  return tmp
}
const tw = (darkMode, more = '') => ({ 'tailwind.config.cjs': `module.exports = { ${darkMode === undefined ? '' : `darkMode: ${darkMode}, `}${more}theme: { extend: { colors: { card: 'var(--card)' } } } }\n` })
const palette = (tmp) => Object.fromEntries(Object.entries(readIdentity(tmp).palette).map(([n, e]) => [n, e.value]))
async function recorded(name, files, extra) {
  const tmp = project(name, files, extra)
  const { out, ret } = await capture(() => runStart({ root: tmp }))
  return { tmp, out, ret, values: palette(tmp) }
}
const ROOT_DARK = ':root { --card: #ffffff; }\n.dark { --card: #000000; }\n'

// ── [declared] the forms of `darkMode` ──────────────────────────────────────────────────
{
  const v = (dm, extra = {}) => darkModeVariant({ file: THEME_CONFIG, loaded: true, darkMode: { set: dm !== undefined, value: dm, presets: false, ...extra } })
  const sel = (dm) => v(dm).selector
  expect(sel('class') === '.dark' && sel(['class']) === '.dark' && sel('selector') === '.dark' && sel(['selector']) === '.dark', "[declared] 'class', ['class'], 'selector', ['selector'] name .dark")
  expect(sel(['class', '[data-mode="night"]']) === '[data-mode="night"]' && sel(['selector', '.theme-night']) === '.theme-night', "[declared] ['class', '<sel>'] and ['selector', '<sel>'] name <sel>")
  expect([v('media'), v(['media']), v(false), v(undefined)].every((d) => d.selector === null && d.notRead === null), "[declared] 'media', ['media'], false and no darkMode key: only the media query, nothing to say")
  const variant = v(['variant', '&:not(.light *)'])
  expect(variant.selector === null && variant.notRead === "tailwind.config.js darkMode: ['variant', '&:not(.light *)'] is a custom variant, which dna does not read", `[not read] ['variant', …] is named as not read, with its value (got ${JSON.stringify(variant)})`)
  expect(v({ mode: 'class' }).notRead?.includes('is not a form dna reads') && v(['class', 42]).notRead?.includes('is not a form dna reads'), '[not read] any other form is named as not read')
  expect(v(undefined, { presets: true }).notRead === 'tailwind.config.js sets no darkMode but lists presets, which can set it, and dna does not load presets' && v('class', { presets: true }).selector === '.dark', "[not read] presets that may set darkMode are named; the config's own darkMode is read over them")
  expect(darkModeVariant({ file: THEME_CONFIG, loaded: false }).notRead === 'tailwind.config.js did not load, so its Tailwind darkMode setting is not known' && darkModeVariant(null).notRead === null && darkModeVariant(null).selector === null, '[not read] a config that did not load is named; no config: nothing to know and nothing said')
  expect(darkModeVariant({ file: THEME_CONFIG, loaded: true, darkMode: { error: 'boom' } }).notRead === 'reading darkMode from tailwind.config.js failed (boom)', '[not read] a darkMode getter that throws is named')
}

// ── which contexts are the variant ──────────────────────────────────────────────────────
{
  const seg = (css) => { let s; postcss.parse(css).walkDecls((d) => { s = declContextSegments(d) }); return s }
  const dark = { selector: '.dark' }
  const yes = [':root.dark{--a:1}', 'html.dark{--a:1}', '.dark{--a:1}', '@layer base{.dark{--a:1}}', '.dark, :root.dark{--a:1}',
    '@media (prefers-color-scheme: dark){:root{--a:1}}', '@media screen and (prefers-color-scheme:dark){:root{--a:1}}', '@MEDIA (PREFERS-COLOR-SCHEME : DARK){.x{--a:1}}',
    '@layer base{@media (prefers-color-scheme: dark){:root{--a:1}}}', '@media (prefers-color-scheme: dark) and (min-width: 1px){.app{--a:1}}']
  const no = ['.dark .card{--a:1}', '.dark-sidebar{--a:1}', '.theme-dark{--a:1}', '[data-mode="dark"]{--a:1}', ':root, .dark{--a:1}', 'body.dark{--a:1}', ':root .dark{--a:1}',
    '@media (min-width: 1px){.dark{--a:1}}', '.dark{.x{--a:1}}', '@media (prefers-color-scheme: light){:root{--a:1}}', '@media not all and (prefers-color-scheme: dark){:root{--a:1}}', '@media print, (prefers-color-scheme: dark){:root{--a:1}}']
  const wrongYes = yes.filter((c) => !inDarkModeVariant(seg(c), dark))
  const wrongNo = no.filter((c) => inDarkModeVariant(seg(c), dark))
  expect(!wrongYes.length, `[declared] the variant: .dark, :root.dark, html.dark (layers skipped), a list of them, and every prefers-color-scheme: dark media query${wrongYes.length ? ` — missed: ${wrongYes.join(' | ')}` : ''}`)
  expect(!wrongNo.length, `[no guess] a descendant, a nested rule, another selector or at-rule, a light / negated / partial media query are not the variant${wrongNo.length ? ` — wrongly matched: ${wrongNo.join(' | ')}` : ''}`)
  expect(inDarkModeVariant(seg('.dark{--a:1}'), { selector: null }) === 'convention' && inDarkModeVariant(seg('[data-theme="dark"]{--a:1}'), null) === 'convention' && !inDarkModeVariant(seg('.dark-sidebar{--a:1}'), null) && inDarkModeVariant(seg('@media (prefers-color-scheme: dark){:root{--a:1}}'), null) === 'media', '[convention] with no darkMode selector, .dark and [data-theme="dark"] are the dark theme by convention (#674), .dark-sidebar is not; the media query still counts')
  const night = { selector: '[data-mode="night"]' }
  expect(inDarkModeVariant(seg('[data-mode="night"]{--a:1}'), night) === 'selector' && inDarkModeVariant(seg(':root[data-mode="night"]{--a:1}'), night) === 'selector' && inDarkModeVariant(seg('.dark{--a:1}'), night) === 'convention', '[declared] a declared attribute selector is the variant, on :root too; .dark is still the dark theme by convention (#674)')
  // the choice itself
  const defs = (css) => { const d = []; postcss.parse(css).walkDecls((x) => { const segments = declContextSegments(x); d.push({ value: x.value, segments, context: segments.join(' › '), file: 'f.css', line: x.source.start.line }) }); return d }
  const c1 = chooseDefinition(defs(':root{--a:1}\n.dark{--a:2}\n'), [], dark)
  expect(c1.def.value === '1' && c1.reason === OUTSIDE_DARK_MODE && c1.passed.length === 1 && c1.passed[0].context === '.dark' && c1.passed[0].how === 'selector', `[rule] the last definition outside the variant, with the reason and the definition passed (got ${JSON.stringify(c1)})`)
  const c2 = chooseDefinition(defs('.dark{--a:2}\n:root{--a:1}\n'), [], dark)
  expect(c2.def.value === '1' && c2.reason === LAST_DECLARED && !c2.passed, '[rule] when the last one is not in the variant, it is read as before (reason last-declared)')
  const c3 = chooseDefinition(defs('.dark{--a:1}\n@media (prefers-color-scheme: dark){:root{--a:2}}\n'), [], dark)
  expect(c3.def.value === '2' && c3.reason === LAST_DECLARED, '[rule] every definition in the variant: the last one, never dropped')
}

// ── the repro (#358): shadcn `:root` + `.dark` in @layer base, HSL channels, darkMode: ['class'] ─
const REPRO = {
  'styles/index.css': '@layer base {\n:root{--card:0 0% 100%;--muted:60 5% 95%}\n.dark{--card:60 4% 12%;--muted:60 4% 18%}\n}\n',
  [THEME_CONFIG]: "export default { darkMode:['class'], theme:{ extend:{ colors:{ card:'hsl(var(--card))', muted:'hsl(var(--muted))' } } } }\n",
}
{
  const { tmp, out, ret, values } = await recorded('repro', REPRO)
  expect(values.card === 'hsl(0 0% 100%)' && values.muted === 'hsl(60 5% 95%)', `[declared] the repro records the :root values (got ${JSON.stringify(values)})`)
  expect(out.includes('  ⚠ 2 custom properties are declared with more than one value — dna reads the last one declared outside the dark-mode variant ".dark" (tailwind.config.js darkMode: [\'class\']) or @media (prefers-color-scheme: dark); the other values are in no identity entry:\n'), '[printed] the header states the rule and where the variant is declared')
  expect(out.includes(' · 2 custom properties declared with more than one value (the last outside the dark-mode variant is read) — see warnings'), '[printed] the summary line states the rule')
  expect(out.includes('      --card: reads "hsl(0 0% 100%)" in @layer base › :root (styles/index.css:2) (passed over @layer base › .dark, the Tailwind darkMode variant) — 1 other value: "hsl(60 4% 12%)" in @layer base › .dark (styles/index.css:3)\n'), '[printed] each row names the value read and the dark-mode value passed over')
  expect(out.includes('        "tokenScopes": { "prefer": [".dark"] } — reads 2 properties from @layer base › .dark instead: --card, --muted\n') && out.includes('to keep the values read now and record that choice: add "tokenScopes": { "prefer": [":root"] }'), '[printed] the #349 snippets follow the new choice: .dark reads the other values, :root keeps them')
  const r = ret.redefinedTokens.find((x) => x.name === 'card')
  expect(r?.reason === OUTSIDE_DARK_MODE && r.passed?.[0]?.context === '@layer base › .dark' && r.passed[0].how === 'selector', `[printed] the redefinedTokens record carries reason and passed (got ${JSON.stringify(r)})`)
  const dm = ret.darkModeVariant
  expect(dm?.applied === true && dm.selector === '.dark' && dm.config === THEME_CONFIG && dm.declared === "['class']" && dm.notRead === null, `[printed] darkModeVariant on the result (got ${JSON.stringify(dm)})`)
  // [agree] dna check and dna resolve read the same choice (#247)
  fs.writeFileSync(path.join(tmp, 'components/B.tsx'), 'export const B = () => <div className="bg-[#ffffff] text-[#1f1f1c]" />\n')
  const { out: lint } = await capture(() => runLint({ root: tmp, audit: true }))
  expect(lint.includes('bg-[#ffffff] → use your "card" palette token') && !lint.includes('text-[#1f1f1c] → use your "card"'), `[agree] dna check: prefer-token-class suggests card for the light literal, not for the dark-mode one (got ${lint.split('\n').filter((l) => l.includes('B.tsx')).join(' | ')})`)
  const res = await runResolve({ root: tmp, value: '#ffffff' })
  expect((res.matches ?? []).some((m) => m.token === 'card'), `[agree] dna resolve "#ffffff" answers card (got ${JSON.stringify(res.matches)})`)
  expect(!(await runResolve({ root: tmp, value: 'hsl(60 4% 12%)' })).matches?.some((m) => m.token === 'card'), '[agree] the dark-mode value is not card')
  // doctor: the identity just written is not stale; the line says the dark-mode rule applied
  const c = (await runDoctor({ root: tmp })).checks.find((x) => x.id === 'token-scopes')
  expect(c?.status === 'warn' && c.detail.includes('`dna start` records the last one declared outside the dark-mode variant ".dark" (tailwind.config.js darkMode: [\'class\']) or @media (prefers-color-scheme: dark)') && !c.tokenScopesStale && c.darkModeVariant?.applied === true, `[printed] doctor's token-scopes line says the dark-mode rule applied (got ${JSON.stringify(c?.detail)})`)
  expect(c.redefinedTokens.find((x) => x.name === 'card')?.reason === OUTSIDE_DARK_MODE, "[printed] doctor's records carry the reason, as start's do")
}

// ── [upgrade] an identity holding the dark-mode values (as written before #358) ───────────
{
  const tmp = project('upgrade', REPRO, { tokenScopes: { prefer: ['.dark'] } })
  await capture(() => runStart({ root: tmp }))
  // the identity now holds the .dark values, from: code — what dna 0.2.24 and earlier wrote
  const cfgPath = path.join(tmp, 'ds-lint.config.json')
  const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8')); delete cfg.tokenScopes; fs.writeFileSync(cfgPath, JSON.stringify(cfg))
  expect(palette(tmp).card === 'hsl(60 4% 12%)', '[upgrade] the old identity records the .dark value')
  const d = await runDoctor({ root: tmp })
  const c = d.checks.find((x) => x.id === 'token-scopes')
  expect(c?.status === 'warn' && (c.tokenScopesStale ?? []).map((x) => x.name).join(',') === 'card,muted' && c.detail.includes('The identity is stale against the dark-mode rule — 2 palette entries record a value `dna start` no longer chooses: card, muted') && c.fix.startsWith('run `dna start --force`'),
    `[upgrade] doctor names the identity stale against the new default, with dna start --force (got ${JSON.stringify(c)})`)
  const text = formatDoctor({ checks: [c], summary: d.summary })
  expect(text.includes('— run `dna start --force`\n') && text.includes('      card: records "hsl(60 4% 12%)" from @layer base › .dark; @layer base › :root now gives "0 0% 100%"\n') && text.includes('      fix: run `dna start --force`: it re-reads each value'), `[upgrade] doctor's text gives each stale entry on a row and dna start --force first (got ${text})`)
  const { out } = await capture(() => runStart({ root: tmp, force: true }))
  expect(out.includes('    palette: 0 added, 0 removed, 2 value changed,') && out.includes('      ~ card: value hsl(60 4% 12%) → hsl(0 0% 100%)\n') && out.includes('      ~ muted: value hsl(60 4% 18%) → hsl(60 5% 95%)\n'), '[upgrade] dna start --force changes exactly those two entries, each named in its diff')
  const once = fs.readFileSync(path.join(tmp, '.dna/identity.yaml'), 'utf8')
  const { out: again } = await capture(() => runStart({ root: tmp, force: true }))
  expect(fs.readFileSync(path.join(tmp, '.dna/identity.yaml'), 'utf8') === once && again.includes('identity unchanged'), '[upgrade] a second --force is byte-identical')
  const after = (await runDoctor({ root: tmp })).checks.find((x) => x.id === 'token-scopes')
  expect(!after.tokenScopesStale, '[upgrade] and doctor no longer calls it stale')
}

// ── [rule] scoped overrides, dark-only, media, prefer ─────────────────────────────────────
{
  let r = await recorded('scoped', { 'styles/t.css': ':root{--primary:#111111;--card:#ffffff}\n.dark{--primary:#222222;--card:#000000}\n.app{--primary:#333333}\n.dark{--glow:#444444}\n', ...tw("['class']") })
  expect(r.values.primary === '#333333' && r.values.glow === '#444444' && r.values.card === '#ffffff', `[rule] .app after :root and .dark is still read; a .dark-only property is recorded from .dark (got ${JSON.stringify(r.values)})`)
  // the #349 hint runs each entry through the same rule: ".app" matches no --card, which then
  // stays the :root value — so ".app" is the entry that keeps every value read now
  const h = r.ret.tokenScopesHint
  expect(h?.keep?.entry === '.app' && h.suggestions.find((x) => x.entry === '.dark')?.count === 2 && h.suggestions.find((x) => x.entry === ':root')?.count === 1, `[printed] the snippets are worked out with the dark-mode rule (keep ".app"; ".dark" changes 2, ":root" 1) (got ${JSON.stringify(h && { keep: h.keep, s: h.suggestions.map((x) => [x.entry, x.count]) })})`)
  for (const [label, files] of [['media, no config', { 'styles/t.css': ':root{--card:#ffffff}\n@media (prefers-color-scheme: dark){:root{--card:#000000}}\n' }], ['media, config', { 'styles/t.css': ':root{--card:#ffffff}\n@media (prefers-color-scheme: dark){:root{--card:#000000}}\n', ...tw("'media'") }]]) {
    r = await recorded(label.replace(/\W+/g, '-'), files)
    expect(r.values.card === '#ffffff' && r.out.includes('dna reads the last one declared outside the dark-mode variant .dark / [data-theme=dark] (on :root or html too) or @media (prefers-color-scheme: dark);') && r.out.includes('(passed over @media (prefers-color-scheme: dark) › :root, the prefers-color-scheme: dark variant)'), `[rule] @media (prefers-color-scheme: dark) after :root (${label}): the base value is recorded, and said`)
  }
  r = await recorded('night', { 'styles/t.css': ':root{--card:#ffffff;--ink:#111111}\n[data-mode="night"]{--card:#000000}\n.dark{--ink:#222222}\n', ...tw(`['class', '[data-mode="night"]']`) })
  expect(r.values.card === '#ffffff' && r.values.ink === '#111111' && r.out.includes('outside the dark-mode variant "[data-mode=\\"night\\"]" (tailwind.config.cjs darkMode: [\'class\', \'[data-mode="night"]\']), .dark / [data-theme=dark] (on :root or html too) or @media'), `[declared] darkMode: ['class', '[data-mode="night"]']: that selector is the variant, and .dark still is by convention (#674) (got ${JSON.stringify(r.values)})`)
  r = await recorded('prefer-dark', { 'styles/t.css': ROOT_DARK + ':root{--ink:#111111}\n.app{--ink:#333333}\n.dark{--ink:#222222}\n', ...tw("['class']") }, { tokenScopes: { prefer: ['.dark'] } })
  expect(r.values.card === '#000000' && r.values.ink === '#222222' && r.ret.redefinedTokens.find((x) => x.name === 'card')?.reason === TOKEN_SCOPES_PREFER, '[rule] tokenScopes.prefer: [".dark"] still records the dark values')
  r = await recorded('prefer-app', { 'styles/t.css': ROOT_DARK + '.app{--ink:#333333}\n.dark{--glow:#444444}\n', ...tw("['class']") }, { tokenScopes: { prefer: ['.app'] } })
  const why = r.out.split('\n').find((l) => l.startsWith('      --card: '))
  expect(r.values.card === '#ffffff' && why?.includes('(last declared outside the dark-mode variant: in no tokenScopes.prefer scope; passed over .dark, the Tailwind darkMode variant)') && r.out.includes('and the last one declared outside the dark-mode variant ".dark" (tailwind.config.cjs darkMode: [\'class\']) or @media (prefers-color-scheme: dark) where no preferred scope declares the property'),
    `[rule] a property no prefer entry matches is read by the default rule, and its row says so (got ${why})`)
  expect(r.out.includes('  ⚠ tokenScopes: 1 custom property is declared in no tokenScopes.prefer scope and is read as the last declared outside the dark-mode variant ".dark" (tailwind.config.cjs darkMode: [\'class\']) or @media (prefers-color-scheme: dark): --card in :root (styles/t.css:1)\n')
    && r.out.includes('  ⚠ tokenScopes: 1 custom property is declared in no tokenScopes.prefer scope and is read as last declared: --glow in .dark (styles/t.css:4)\n'),
    '[printed] the "declared in no preferred scope" lines: the dark-mode rule\'s properties on their own line; a .dark-only property is not listed as read outside the variant')
  const k = (await runDoctor({ root: r.tmp })).checks.find((x) => x.id === 'token-scopes')
  expect(k?.status === 'ok' && k.detail === 'tokenScopes.prefer: ".app" — 1 declaration(s); where no entry declares a property, the last one declared outside the dark-mode variant ".dark" (tailwind.config.cjs darkMode: [\'class\']) or @media (prefers-color-scheme: dark) is read', `[printed] doctor's keyed line says where the dark-mode rule decided (got ${JSON.stringify(k?.detail)})`)
}

// ── [no guess] and [not read] ─────────────────────────────────────────────────────────────
{
  let r = await recorded('no-config', { 'styles/t.css': ROOT_DARK })
  expect(r.values.card === '#ffffff' && r.out.includes('dna reads the last one declared outside the dark-mode variant .dark / [data-theme=dark] (on :root or html too) or @media (prefers-color-scheme: dark);') && r.out.includes('(passed over .dark, a conventional dark-mode selector)') && r.ret.redefinedTokens[0].reason === OUTSIDE_DARK_MODE && r.ret.redefinedTokens[0].passed[0].how === 'convention',
    '[convention] .dark with no theme config: the :root value, and the row says which scope was passed over (#674)')
  r = await recorded('no-darkmode', { 'styles/t.css': ROOT_DARK, ...tw(undefined) })
  expect(r.values.card === '#ffffff' && r.ret.darkModeVariant?.applied === true && r.ret.darkModeVariant.selector === null, '[convention] .dark with a theme config that sets no darkMode: the :root value (#674)')
  r = await recorded('names', { 'styles/t.css': ':root{--a:#ffffff;--b:#ffffff;--c:#ffffff}\n.dark-sidebar{--a:#000000}\n.theme-dark{--b:#000000}\n[data-theme="dark"]{--c:#000000}\n', ...tw("['class']") })
  expect(r.values.a === '#000000' && r.values.b === '#000000' && r.values.c === '#ffffff', '[no guess] .dark-sidebar and .theme-dark are ordinary selectors under darkMode: [\'class\']; [data-theme="dark"] is the dark theme by convention (#674)')
  r = await recorded('variant', { 'styles/t.css': ROOT_DARK, ...tw("['variant', '&:not(.light *)']") })
  expect(r.values.card === '#ffffff' && r.out.includes("      darkMode not read: tailwind.config.cjs darkMode: ['variant', '&:not(.light *)'] is a custom variant, which dna does not read — only .dark / [data-theme=dark] (on :root or html too) and @media (prefers-color-scheme: dark) count as the dark-mode variant; to choose which value is read, set \"tokenScopes\"\n") && r.ret.darkModeVariant?.applied === true,
    "[not read] darkMode: ['variant', …]: .dark is still the dark theme by convention (#674), and the run says darkMode was not read")
  const c = (await runDoctor({ root: r.tmp })).checks.find((x) => x.id === 'token-scopes')
  expect(c?.detail.includes('; darkMode not read: tailwind.config.cjs darkMode:'), '[not read] doctor says it too')
  r = await recorded('broken', { 'styles/t.css': ROOT_DARK, 'tailwind.config.cjs': "module.exports = { darkMode: ['class'] }\nrequire('a-package-that-is-not-installed')\n" })
  expect(r.values.card === '#ffffff' && r.out.includes('      darkMode not read: tailwind.config.cjs did not load, so its Tailwind darkMode setting is not known — only .dark / [data-theme=dark] (on :root or html too) and @media (prefers-color-scheme: dark) count'), '[not read] a theme config that does not load: .dark by convention (#674), and one line says why')
  r = await recorded('one-value', { 'styles/t.css': ':root{--card:#ffffff}\n', ...tw("['variant', '&:is(.dark *)']") })
  expect(!r.out.includes('darkMode not read') && !('darkModeVariant' in r.ret), '[not read] with nothing redefined, nothing depends on darkMode and nothing is said')
}

// ── [not read] end to end: presets, a throwing getter, through loadTokenConfig and dna start ─
{
  const r = await recorded('presets', { 'styles/t.css': ROOT_DARK, [THEME_CONFIG]: "export default { presets:[{darkMode:'class'}], theme:{ extend:{ colors:{ card:'var(--card)' } } } }\n" })
  expect(r.values.card === '#ffffff' && r.out.includes(`      darkMode not read: ${THEME_CONFIG} sets no darkMode but lists presets, which can set it, and dna does not load presets — only .dark / [data-theme=dark] (on :root or html too) and @media (prefers-color-scheme: dark) count as the dark-mode variant`) && r.ret.darkModeVariant?.notRead?.includes('lists presets'),
    '[not read] a config whose presets may set darkMode: .dark by convention (#674), and named as not read')
  const g = await recorded('getter', { 'styles/t.css': ROOT_DARK, 'tailwind.config.cjs': "module.exports = { get darkMode() { throw new Error('boom') }, theme: { extend: { colors: { card: 'var(--card)', brand: '#123456' } } } }\n" })
  expect(g.values.card === '#ffffff' && g.out.includes('      darkMode not read: reading darkMode from tailwind.config.cjs failed (boom) — only .dark / [data-theme=dark] (on :root or html too) and @media') && !g.out.includes('config-load-error'), `[not read] a darkMode getter that throws is named, and is not a config that failed to load (got ${g.out.split('\n').filter((l) => /darkMode not read|config-load/.test(l)).join(' | ')})`)
  const model = await buildModel(loadConfig(g.tmp), g.tmp)
  expect(model.tokenConfig?.loaded === true && model.colorTokens.has('brand') && model.colorTokens.has('card'), '[not read] …and the theme is still read: its colours are in the token model')
}

// ── [not read] Tailwind 4: `@custom-variant dark` in CSS ───────────────────────────────────
{
  const sheet = (css) => postcss.parse(css)
  const found = (css) => customDarkVariants(sheet(css), 'a.css').map((v) => v.text)
  expect(JSON.stringify(found('@custom-variant dark (&:is(.dark *));\n@custom-variant dark {\n  &:where(.dark, .dark *) { @slot; }\n}\n@custom-variant dark-hc (&:is(.hc *));\n@custom-variant theme-dark (&:is(.x *));\n')) === JSON.stringify(['@custom-variant dark (&:is(.dark *))', '@custom-variant dark']),
    `[not read] @custom-variant dark is found in both forms; dark-hc and theme-dark are other variants (got ${JSON.stringify(found('@custom-variant dark (&:is(.dark *));\n@custom-variant dark-hc (x);'))})`)
  const css = '@import "tailwindcss";\n@custom-variant dark (&:is(.dark *));\n:root{--card:oklch(1 0 0);--muted:oklch(0.97 0 0)}\n.dark{--card:oklch(0.2 0 0);--muted:oklch(0.27 0 0)}\n@theme inline{--color-card:var(--card);--color-muted:var(--muted)}\n'
  const want = '@custom-variant dark (&:is(.dark *)) in styles/index.css:2 is a Tailwind 4 custom variant, which dna does not read'
  const r = await recorded('tw4', { 'styles/index.css': css, 'package.json': '{"name":"x"}\n' })
  expect(r.values.card === 'oklch(1 0 0)' && r.out.includes(`      darkMode not read: ${want} — only .dark / [data-theme=dark] (on :root or html too) and @media (prefers-color-scheme: dark) count as the dark-mode variant; to choose which value is read, set "tokenScopes"\n`),
    '[not read] Tailwind 4 @custom-variant dark, no theme config: never read as a selector (.dark is the dark theme by convention, #674), and named with the at-rule and its file:line')
  expect(r.ret.darkModeVariant?.notRead === want && r.ret.darkModeVariant.selector === null && r.ret.darkModeVariant.applied === true, `[not read] darkModeVariant.notRead names it on the result (got ${JSON.stringify(r.ret.darkModeVariant)})`)
  const tools = {}
  startToolGroup.register({ tool: (n, _d, _s, h) => { tools[n] = h } }, async () => ({ root: r.tmp }))
  const payload = JSON.parse((await tools.dna_start_preview({ cwd: r.tmp, force: true })).content[0].text)
  expect(payload.darkModeVariant?.notRead === want, '[not read] …and in the dna_start_preview payload')
  const c = (await runDoctor({ root: r.tmp })).checks.find((x) => x.id === 'token-scopes')
  expect(c?.detail.includes(`; darkMode not read: ${want}`) && c.darkModeVariant?.notRead === want, `[not read] …and on doctor's token-scopes line and its --json (got ${JSON.stringify(c?.darkModeVariant)})`)
  const once = await recorded('tw4-once', { 'styles/index.css': '@custom-variant dark (&:is(.dark *));\n:root{--card:#ffffff}\n', 'package.json': '{"name":"x"}\n' })
  const oc = (await runDoctor({ root: once.tmp })).checks.find((x) => x.id === 'token-scopes')
  expect(!once.out.includes('darkMode not read') && !('darkModeVariant' in once.ret) && !oc, '[not read] with nothing redefined, @custom-variant dark changes nothing and nothing is said')
}

// ── compound shapes ───────────────────────────────────────────────────────────────────────
for (const [label, css] of [[':root.dark', ':root{--card:#ffffff}\n:root.dark{--card:#000000}\n'], ['html.dark', ':root{--card:#ffffff}\nhtml.dark{--card:#000000}\n']]) {
  const r = await recorded(label.replace(/\W+/g, '-'), { 'styles/t.css': css, ...tw("'selector'") })
  expect(r.values.card === '#ffffff', `[declared] ${label} under darkMode: 'selector' is the variant: the :root value is recorded`)
}
{
  const r = await recorded('descendant', { 'styles/t.css': ':root{--card:#ffffff}\n.dark .panel{--card:#000000}\n', ...tw("['class']") })
  expect(r.values.card === '#000000', '[no guess] .dark .panel is a scoped rule, not the variant: last declared')
}

// ── [agree] fonts: the font table `dna check` resolves `var()` stacks through ─────────────
{
  const tmp = project('fonts', { 'styles/t.css': ':root{--font-body:"Alpha Sans", sans-serif}\n.dark{--font-body:"Beta Sans", sans-serif}\n', ...tw("['class']") })
  const model = await buildModel(loadConfig(tmp), tmp)
  expect(model.fontProps.get('font-body')?.stack?.items?.[0]?.name === 'Alpha Sans' && model.darkVariant.selector === '.dark', `[agree] buildModel's font table reads the :root stack (got ${JSON.stringify(model.fontProps.get('font-body'))})`)
}

// ── --force's "declared name shadowed by an adopted entry" line compares with the new choice ─
{
  const tmp = project('shadow', { 'styles/t.css': ROOT_DARK, ...tw("['class']") })
  await capture(() => runStart({ root: tmp }))
  const idPath = path.join(tmp, '.dna/identity.yaml')
  fs.writeFileSync(idPath, fs.readFileSync(idPath, 'utf8').replace(/card: \{ value: "#ffffff", from: code, at: ([^ ]+) \}/, 'card: { value: "#123456", from: design, at: $1, reason: "brand" }'))
  const { out } = await capture(() => runStart({ root: tmp, force: true }))
  // (#362: the line also says where the value read is declared)
  expect(/⚠ declared name shadowed by an adopted entry: palette\.card — declared in source as #ffffff \(the value read: :root, styles\/t\.css:\d+\), but the identity's "card" is an adopted entry \(from: design\) holding #123456/.test(out), `[rule] the shadowed-name line names the value now chosen (#ffffff), not the dark one (got ${out.split('\n').find((l) => l.includes('shadowed')) ?? 'no line'})`)
}

// ── [same] a project the rule does not touch: nothing new anywhere ───────────────────────
{
  const r = await recorded('untouched', { 'styles/t.css': ':root{--card:#ffffff}\n.app{--card:#eeeeee}\n.dark{--ink:#111111}\n', ...tw("['class']") })
  const c = (await runDoctor({ root: r.tmp })).checks.find((x) => x.id === 'token-scopes')
  expect(r.values.card === '#eeeeee' && r.out.includes('dna reads the LAST one declared;') && r.out.includes('(the last is read)') && !r.out.includes('dark-mode') && !('darkModeVariant' in r.ret) && !('reason' in r.ret.redefinedTokens[0])
    && c.detail.includes('`dna start` records the LAST one declared') && !('darkModeVariant' in c) && !('reason' in c.redefinedTokens[0]),
    '[same] darkMode: [\'class\'] with only a scoped override redefined: start, its result and doctor are as before')
}

for (const d of made) fs.rmSync(d, { recursive: true, force: true })
console.log(failures ? `\n✗ dark-mode-default: ${failures} failure(s)\n` : '\n✓ dark-mode-default: all checks passed\n')
process.exit(failures ? 1 : 0)
