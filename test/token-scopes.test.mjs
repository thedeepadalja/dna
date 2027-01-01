#!/usr/bin/env node
/**
 * Issue #288 — `tokenScopes.prefer`: a project names which selector / at-rule contexts
 * are canonical for a custom property declared more than once.
 * (#674: the second scope in these fixtures is `.alt` — `.dark` is the dark theme by
 * convention now, which test/dark-mode-default.test.mjs covers.)
 *
 *   - OPT-IN: without the key every name is read as its last declaration and nothing in
 *     the output, the result or the draft changes;
 *   - the entry grammar (core/token-scopes.mjs): exact segments, `@layer` transparent,
 *     one selector of a list, nothing else interpreted;
 *   - precedence: a later `prefer` entry overrides an earlier one, the last declared wins
 *     inside a scope, and a property no entry matches is still read (and named);
 *   - ONE choice: the identity `dna start` writes is what `dna check`, `dna resolve` and
 *     the MCP preview then read, on every axis and through `var()` chains;
 *   - nothing silent: the report says which rule chose, `dna doctor` names an entry that
 *     matches nothing and a malformed key, and the `--force` diff names each change.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import postcss from 'postcss'
import { runStart, computeIdentity, runResolve, runLint, runDoctor, formatDoctor, loadConfig, buildModel, readIdentity, normColor } from '../core/index.mjs'
import { declContextSegments } from '../core/model.mjs'
import { scopeMatches, readTokenScopes, chooseDefinition, redefinedRecords, preferSuggestions } from '../core/token-scopes.mjs'
import { startToolGroup } from '../mcp/tools/start-tools.mjs'
import { setEngine } from '../core/engine.mjs'
// #694: learned is the default engine now; this test is about the old engine's behaviour, so it pins it
setEngine('old')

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
console.log('\ntoken-scopes (issue #288) — tokenScopes.prefer names the canonical context of a redefined custom property')

/** A scratch project: `files` (path → content) plus a config with `tokenScopes` when given. */
function project(name, files, tokenScopes, extra = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `dna-token-scopes-${name}-`))
  const cfg = { includePaths: ['components'], tokenSources: ['styles/*'], ...extra, ...(tokenScopes === undefined ? {} : { tokenScopes }) }
  fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), JSON.stringify(cfg))
  fs.mkdirSync(path.join(tmp, 'components'))
  fs.writeFileSync(path.join(tmp, 'components/a.css'), '.a { color: var(--card); }\n')
  for (const [f, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(tmp, f)), { recursive: true })
    fs.writeFileSync(path.join(tmp, f), content)
  }
  return tmp
}
const setScopes = (tmp, tokenScopes) => {
  const p = path.join(tmp, 'ds-lint.config.json')
  const cfg = JSON.parse(fs.readFileSync(p, 'utf8'))
  if (tokenScopes === undefined) delete cfg.tokenScopes; else cfg.tokenScopes = tokenScopes
  fs.writeFileSync(p, JSON.stringify(cfg))
}
const draftSummary = (out) => out.split('\n').find((l) => l.startsWith('  palette: ')) ?? ''
const palette = (tmp) => Object.fromEntries(Object.entries(readIdentity(tmp).palette).map(([n, e]) => [n, e.value]))
/** The value `dna start` records for each name of a one-off project. */
async function recorded(name, files, tokenScopes) {
  const tmp = project(name, files, tokenScopes)
  const { out, ret } = await capture(() => runStart({ root: tmp }))
  const values = palette(tmp)
  fs.rmSync(tmp, { recursive: true, force: true })
  return { values, out, ret }
}

// ── the entry grammar ──
{
  const ctx = (css) => { let s; postcss.parse(css).walkDecls((d) => { s = declContextSegments(d) }); return s }
  const entry = (text) => readTokenScopes({ tokenScopes: { prefer: [text] } }).prefer[0]
  const m = (css, text) => scopeMatches(ctx(css), entry(text))
  const yes = [
    [':root { --a: 1 }', ':root'],
    [':root\n{ --a: 1 }', '  :root '],
    ['@layer base { :root { --a: 1 } }', ':root'],
    ['@layer base { :root { --a: 1 } }', '@layer base › :root'],
    ['@layer a { @layer b { .app { --a: 1 } } }', '.app'],
    ['@layer { :root { --a: 1 } }', ':root'],
    [':root, .light { --a: 1 }', ':root'],
    [':root, .light { --a: 1 }', '.light'],
    [':root,\n  .light { --a: 1 }', ':root, .light'],
    ['[data-theme="dark"] { --a: 1 }', '[data-theme="dark"]'],
    [':root.alt { --a: 1 }', ':root.alt'],
    ['.alt :root { --a: 1 }', '.alt   :root'],
    ['@media (prefers-color-scheme: dark) { :root { --a: 1 } }', '@media (prefers-color-scheme: dark) › :root'],
    ['@media (prefers-color-scheme: dark) { :root { --a: 1 } }', '@media (prefers-color-scheme: dark)›:root'],
    ['@layer base { @media (prefers-color-scheme: dark) { :root { --a: 1 } } }', '@media (prefers-color-scheme: dark) › :root'],
    ['@supports (color: oklch(0 0 0)) { :root { --a: 1 } }', '@supports (color: oklch(0 0 0)) › :root'],
    ['.app { .card { --a: 1 } }', '.app › .card'],
    ['.a, .b { .c { --a: 1 } }', '.a › .c'],
    [':is(.a, .b) { --a: 1 }', ':is(.a, .b)'],
  ]
  for (const [css, text] of yes) expect(m(css, text), `[grammar] ${JSON.stringify(text)} matches ${JSON.stringify(ctx(css).join(' › '))}`)
  const no = [
    [':root.alt { --a: 1 }', ':root'],
    ['.alt :root { --a: 1 }', ':root'],
    [':root .alt { --a: 1 }', ':root'],
    ['@media (prefers-color-scheme: dark) { :root { --a: 1 } }', ':root'],
    ['@supports (color: oklch(0 0 0)) { :root { --a: 1 } }', ':root'],
    ['@container (min-width: 1px) { :root { --a: 1 } }', ':root'],
    ['@media (prefers-color-scheme: dark) { :root { --a: 1 } }', '@media (prefers-color-scheme: light) › :root'],
    ['@media (prefers-color-scheme: dark) { :root { --a: 1 } }', '@media (prefers-color-scheme: dark)'],
    ['@layer base { :root { --a: 1 } }', '@layer theme › :root'],
    [':root { --a: 1 }', '@layer base › :root'],
    [':root { .card { --a: 1 } }', ':root'],
    [':root { .card { --a: 1 } }', '.card'],
    [':root { --a: 1 }', ':ROOT'],
    [':root { --a: 1 }', ':roo'],
    [':root { --a: 1 }', ':root, .light'],
    ['[data-theme="dark"] { --a: 1 }', '[data-theme=dark]'],
    [':is(.a, .b) { --a: 1 }', '.a'],
    ['[data-x="a, b"] { --a: 1 }', 'b"]'],
    ['.alt { --a: 1 }', '.*'],
    ['@media (min-width: 1px), print { :root { --a: 1 } }', 'print › :root'],
  ]
  for (const [css, text] of no) expect(!m(css, text), `[grammar] ${JSON.stringify(text)} does not match ${JSON.stringify(ctx(css).join(' › '))}`)
}

// ── precedence, on the one function ──
{
  const def = (...segments) => ({ segments })
  const pref = (...texts) => readTokenScopes({ tokenScopes: { prefer: texts } }).prefer
  const root1 = def(':root'), dark = def('.alt'), app = def('.app'), root2 = def('@layer base', ':root')
  expect(chooseDefinition([root1, dark]).def === dark && chooseDefinition([root1, dark]).reason === 'last-declared', '[precedence] no prefer: the last declared, reason last-declared')
  const p = chooseDefinition([root1, dark], pref(':root'))
  expect(p.def === root1 && p.reason === 'tokenScopes.prefer' && p.entry === ':root', '[precedence] a preferred scope wins over a later declaration, and the entry is named')
  expect(chooseDefinition([app, root1, dark], pref(':root', '.app')).def === app, '[precedence] a LATER entry overrides an earlier one, whatever the source order')
  expect(chooseDefinition([app, root1, dark], pref('.app', ':root')).def === root1, '[precedence] …and the reverse list gives the reverse choice')
  expect(chooseDefinition([root1, root2, dark], pref(':root')).def === root2, '[precedence] within a preferred scope the last declared is read')
  expect(chooseDefinition([root1, dark], pref('.app', ':root')).def === root1, '[precedence] an entry that does not declare the property falls through to the earlier entry')
  const none = chooseDefinition([dark, def('.dim')], pref(':root', '.app'))
  expect(none.def.segments[0] === '.dim' && none.reason === 'last-declared', '[precedence] declared in no preferred scope: still read, as the last declared')
}

// ── the acceptance fixture: `:root` then `.alt` ──
const THEMED = ':root { --card: hsl(0 0% 100%); }\n.alt { --card: hsl(60 4% 12%); }\n'
{
  const tmp = project('acceptance', { 'styles/tokens.css': THEMED }, { prefer: [':root'] })
  const { out, ret } = await capture(() => runStart({ root: tmp }))
  expect(palette(tmp).card === 'hsl(0 0% 100%)', `[acceptance] prefer [":root"] records card as white (got ${palette(tmp).card})`)
  const res = await runResolve({ root: tmp, value: '#ffffff' })
  expect(res.matches?.some((x) => x.token === 'card'), `[acceptance] dna resolve "#ffffff" names card (got ${JSON.stringify(res.matches)})`)
  expect(out.includes('      --card: reads "hsl(0 0% 100%)" in :root (styles/tokens.css:1) (tokenScopes.prefer) — 1 other value: "hsl(60 4% 12%)" in .alt (styles/tokens.css:2)'), '[report] the row says the knob chose, and still lists the other value')
  expect(/dna reads the one declared in a tokenScopes\.prefer scope \(":root" — within the scope the last declared is read\), and the LAST one declared where no preferred scope declares the property/.test(out) && !/a later entry overrides/.test(out), '[report] the header states the rule, and with one entry does not speak of a later entry overriding an earlier one (#289)')
  expect(/1 custom property declared with more than one value \(read per tokenScopes\.prefer\)/.test(out), '[report] the summary line says so too')
  const t = ret.redefinedTokens?.[0]
  expect(t?.reason === 'tokenScopes.prefer' && t.preferred === ':root' && t.context === ':root' && t.line === 1 && t.others[0].definitions[0].context === '.alt', `[report] the record carries reason and the matching entry (got ${JSON.stringify(t)})`)
  expect(JSON.stringify(ret.tokenScopes) === JSON.stringify({ prefer: [':root'], problems: [], unmatched: [], outsidePreferred: [] }), `[report] the result carries what the key did (got ${JSON.stringify(ret.tokenScopes)})`)

  // start and check agree: the model `dna check` builds reads the same value
  const model = await buildModel(loadConfig(tmp), tmp)
  const DARK = normColor('hsl(60 4% 12%)')
  expect(model.paletteNameByValue.get('#ffffff') === 'card' && !model.paletteValues.has(DARK), '[agreement] dna check\'s model holds the preferred value under the same name, and not the other one')
  fs.writeFileSync(path.join(tmp, 'components/b.css'), `.b { background: #ffffff; }\n.c { background: ${DARK}; }\n`)
  const { ret: lint } = await capture(() => runLint({ root: tmp, audit: true }))
  const flagged = (lint.errors || []).map((e) => e.value)
  expect(flagged.some((v) => v.toLowerCase().includes(DARK)) && !flagged.some((v) => /ffffff/i.test(v)), `[agreement] dna check accepts the literal start recorded and flags the other theme's (got ${JSON.stringify(flagged)})`)

  // the MCP preview reads the same draft
  const tools = {}
  startToolGroup.register({ tool: (n, _d, _s, h) => { tools[n] = h } }, async () => ({ root: tmp }))
  const payload = JSON.parse((await tools.dna_start_preview({ cwd: tmp, force: true })).content[0].text)
  expect(payload.redefinedTokens?.[0]?.reason === 'tokenScopes.prefer' && payload.redefinedTokens[0].value === 'hsl(0 0% 100%)' && payload.tokenScopes?.prefer[0] === ':root', '[mcp] dna_start_preview carries the reason field and `tokenScopes`')
  expect(/card: \{ value: "hsl\(0 0% 100%\)"/.test(payload.identityContent), '[mcp] …and the draft it previews holds the preferred value')

  // removing the key and re-running --force: back to the last declared, the diff names it
  setScopes(tmp, undefined)
  const back = await capture(() => runStart({ root: tmp, force: true }))
  expect(palette(tmp).card === 'hsl(60 4% 12%)' && back.out.includes('      ~ card: value hsl(0 0% 100%) → hsl(60 4% 12%)'), '[force] without the key --force reads the last declared again, and the diff names the entry with both values')
  // …and setting it: the first --force changes the entry, named the same way
  setScopes(tmp, { prefer: [':root'] })
  const again = await capture(() => runStart({ root: tmp, force: true }))
  const changed = Object.entries(again.ret.diff?.axes ?? {}).flatMap(([axis, d]) => d.valueChanged.map((c) => `${axis}.${c.name}: ${c.from} → ${c.to}`))
  expect(palette(tmp).card === 'hsl(0 0% 100%)' && JSON.stringify(changed) === '["palette.card: hsl(60 4% 12%) → hsl(0 0% 100%)"]' && again.out.includes('      ~ card: value hsl(60 4% 12%) → hsl(0 0% 100%)'), `[force] the first --force after setting the key changes exactly the affected entry, named in the diff (got ${JSON.stringify(changed)})`)
  const idle = await capture(() => runStart({ root: tmp, force: true }))
  expect(/identity unchanged/.test(idle.out), '[force] a second --force changes nothing')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── opt-in: without the key nothing moves ──
{
  const tmp = project('no-key', { 'styles/tokens.css': THEMED })
  const { out, ret } = await capture(() => runStart({ root: tmp }))
  expect(palette(tmp).card === 'hsl(60 4% 12%)', '[no key] the last declared value is recorded, as before')
  expect(out.includes('  ⚠ 1 custom property is declared with more than one value — dna reads the LAST one declared; the other value is in no identity entry:\n      --card: reads "hsl(60 4% 12%)" in .alt (styles/tokens.css:2) — 1 other value: "hsl(0 0% 100%)" in :root (styles/tokens.css:1)\n'), '[no key] the block is the text it always was')
  // #349 — the block now ENDS with the config that reads the other value; the summary clause is as it was
  expect(/declared with more than one value \(the last is read\) — see warnings/.test(out) && !/tokenScopes/.test(draftSummary(out)), '[no key] the summary clause is unchanged and does not mention tokenScopes')
  expect(out.includes('\n        "tokenScopes": { "prefer": [":root"] } — reads 1 property from :root instead: --card\n'), '[no key] #349: the block ends with the tokenScopes snippet that reads the other value')
  expect(!('tokenScopes' in ret) && JSON.stringify(Object.keys(ret.redefinedTokens[0])) === JSON.stringify(['name', 'value', 'context', 'file', 'line', 'others']), '[no key] the result has no `tokenScopes`, and a record has exactly the fields it had')
  const draft = await computeIdentity({ root: tmp, force: true })
  expect(!('tokenScopes' in draft.structured) && !('reason' in draft.structured.redefinedTokens[0]), '[no key] the structured draft has neither addition')
  expect((await runDoctor({ root: tmp })).checks.find((c) => c.id === 'token-scopes')?.status === 'warn', '[no key] #349: dna doctor warns on a token-scopes line (it used to have none)')
  const res = await runResolve({ root: tmp, value: '#ffffff' })
  expect(!res.matches?.length, '[no key] dna resolve "#ffffff" is not a token, as before')
  // `prefer: []` is the key with nothing preferred: values as without it
  setScopes(tmp, { prefer: [] })
  await capture(() => runStart({ root: tmp, force: true }))
  expect(palette(tmp).card === 'hsl(60 4% 12%)', '[no key] an empty prefer list prefers nothing')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── the fixtures the issue names ──
{
  // layered order: a scope class overriding :root, whatever order the source has them in
  const css = '.app { --card: #0000aa; --brand: #00aa00; }\n:root { --card: #ffffff; --ink: #111111; }\n.alt { --card: #000000; --ink: #eeeeee; --brand: #aa0000; }\n'
  let r = await recorded('scope-class', { 'styles/tokens.css': css }, { prefer: [':root', '.app'] })
  expect(r.values.card === '#0000aa' && r.values.ink === '#111111' && r.values.brand === '#00aa00', `[scope class] [":root", ".app"]: the app scope overrides root, root still beats .alt (got ${JSON.stringify(r.values)})`)
  expect(/--card: reads "#0000aa" in \.app \(styles\/tokens\.css:1\) \(tokenScopes\.prefer\) — 2 other values: "#ffffff" in :root \(styles\/tokens\.css:2\); "#000000" in \.alt/.test(r.out), '[scope class] every other value is still listed, later ones included')
  r = await recorded('scope-class-rev', { 'styles/tokens.css': css }, { prefer: ['.app', ':root'] })
  expect(r.values.card === '#ffffff' && r.values.brand === '#00aa00', `[scope class] [".app", ":root"]: root overrides the app scope; a name only the app scope declares is still its value (got ${JSON.stringify(r.values)})`)

  // @media (prefers-color-scheme): not `:root` unless the entry names the at-rule
  const media = ':root { --card: #ffffff; }\n@media (prefers-color-scheme: dark) { :root { --card: #000000; } }\n'
  r = await recorded('media', { 'styles/tokens.css': media }, { prefer: [':root'] })
  expect(r.values.card === '#ffffff', '[media] ":root" does not match the :root inside @media (prefers-color-scheme: dark)')
  r = await recorded('media-named', { 'styles/tokens.css': ':root { --card: #ffffff; }\n@media (prefers-color-scheme: dark) { :root { --card: #000000; } }\n.late { --card: #333333; }\n' }, { prefer: [':root', '@media (prefers-color-scheme: dark) › :root'] })
  expect(r.values.card === '#000000', '[media] an entry that names the at-rule matches it')

  // @layer: a wrapper, not a scope
  const layer = '@layer base { :root { --card: #ffffff; } .alt { --card: #000000; } }\n'
  r = await recorded('layer', { 'styles/tokens.css': layer }, { prefer: [':root'] })
  expect(r.values.card === '#ffffff' && /reads "#ffffff" in @layer base › :root \(styles\/tokens\.css:1\) \(tokenScopes\.prefer\)/.test(r.out), '[layer] ":root" matches `@layer base › :root`, printed with its layer')

  // a second file
  r = await recorded('two-files', { 'styles/a.css': ':root { --card: #ffffff; --ink: #111111; }\n', 'styles/b.css': '.alt { --card: #000000; }\n:root { --ink: #222222; }\n' }, { prefer: [':root'] })
  expect(r.values.card === '#ffffff' && r.values.ink === '#222222', `[second file] the preferred scope wins across files, and its last declaration is the one read (got ${JSON.stringify(r.values)})`)

  // a selector list
  r = await recorded('selector-list', { 'styles/tokens.css': ':root, .light { --card: #ffffff; }\n.alt, .dim { --card: #000000; }\n' }, { prefer: ['.light'] })
  expect(r.values.card === '#ffffff', '[selector list] an entry matches one selector of a list')

  // SCSS and LESS, nested rules included
  for (const ext of ['scss', 'less']) {
    r = await recorded(ext, { [`styles/tokens.${ext}`]: ':root {\n  --card: #ffffff; // light\n  --deep: #ffffff;\n  .inner { --deep: #cccccc; }\n}\n.alt {\n  --card: #000000;\n  --deep: #000000;\n}\n' }, { prefer: [':root'] })
    expect(r.values.card === '#ffffff' && r.values.deep === '#ffffff', `[${ext}] the preferred scope is read in a .${ext} token source, and a rule nested in it is not that scope (got ${JSON.stringify(r.values)})`)
    r = await recorded(`${ext}-nested`, { [`styles/tokens.${ext}`]: ':root {\n  --deep: #ffffff;\n  .inner { --deep: #cccccc; }\n}\n.alt { --deep: #000000; }\n' }, { prefer: [':root › .inner'] })
    expect(r.values.deep === '#cccccc', `[${ext}] a nested rule is matched by an entry that spells each level`)
  }
  // a preferred declaration whose value is preprocessor interpolation is the one chosen: no value is guessed from another scope
  r = await recorded('interpolated', { 'styles/tokens.scss': ':root { --card: #{$card}; --ink: #111111; }\n.alt { --card: #000000; }\n' }, { prefer: [':root'] })
  expect(!('card' in r.values) && /unclassified-value: --card — preprocessor interpolation/.test(r.out), '[scss] a preferred declaration with an interpolated value is a named skip, not the other scope\'s value')

  // var() chains: the chain target is itself redefined
  const chain = ':root { --white: #ffffff; --card: var(--white); --edge: var(--card); }\n.alt { --white: #111111; --edge: #222222; }\n'
  const tmp = project('chain', { 'styles/tokens.css': chain }, { prefer: [':root'] })
  await capture(() => runStart({ root: tmp }))
  let idy = readIdentity(tmp).palette
  expect(idy.white.value === '#ffffff' && idy.card.value === 'var(--white)' && idy.card.resolves === '#ffffff' && idy.edge.value === 'var(--card)' && idy.edge.resolves === '#ffffff', `[chain] an alias resolves through the preferred value of its target (got ${JSON.stringify(idy)})`)
  expect((await runResolve({ root: tmp, value: '#ffffff' })).matches?.length > 0 && !(await runResolve({ root: tmp, value: '#111111' })).matches?.length, '[chain] dna resolve agrees: the preferred value is a token, the other theme\'s is not')
  setScopes(tmp, undefined)
  await capture(() => runStart({ root: tmp, force: true }))
  idy = readIdentity(tmp).palette
  expect(idy.white.value === '#111111' && idy.card.resolves === '#111111' && idy.edge.value === '#222222', '[chain] without the key the chain resolves through the last declared, as before')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── every axis reads the chosen value, not only the palette ──
{
  const css = ':root { --font-size-base: 16px; --radius-card: 8px; --spacing-gap: 12px; --gutter: 24px; }\n.dense { --font-size-base: 13px; --radius-card: 2px; --spacing-gap: 6px; --gutter: 10px; }\n'
  const on = project('axes', { 'styles/tokens.css': css }, { prefer: [':root'] })
  const off = project('axes-off', { 'styles/tokens.css': css })
  await capture(() => runStart({ root: on })); await capture(() => runStart({ root: off }))
  const a = readIdentity(on), b = readIdentity(off)
  expect(a.type['font-size-base'] === 16 && b.type['font-size-base'] === 13, `[axes] type: preferred 16, last-declared 13 (got ${a.type['font-size-base']}, ${b.type['font-size-base']})`)
  expect(JSON.stringify(Object.values(a.radius)) === '[8]' && JSON.stringify(Object.values(b.radius)) === '[2]', `[axes] radius: preferred 8, last-declared 2 (got ${JSON.stringify(a.radius)}, ${JSON.stringify(b.radius)})`)
  expect(a.spacingObserved.includes(12) && !a.spacingObserved.includes(6) && b.spacingObserved.includes(6) && !b.spacingObserved.includes(12), `[axes] spacing: preferred 12, last-declared 6 (got ${JSON.stringify(a.spacingObserved)}, ${JSON.stringify(b.spacingObserved)})`)
  expect(a.declaredScale.includes(24) && !a.declaredScale.includes(10) && b.declaredScale.includes(10) && !b.declaredScale.includes(24), `[axes] declared scale: preferred 24, last-declared 10 (got ${JSON.stringify(a.declaredScale)}, ${JSON.stringify(b.declaredScale)})`)
  fs.rmSync(on, { recursive: true, force: true }); fs.rmSync(off, { recursive: true, force: true })
}

// ── never dropped: a property no preferred scope declares ──
{
  const { values, out, ret } = await recorded('outside', { 'styles/tokens.css': ':root { --card: #ffffff; }\n.alt { --card: #000000; --glow: #00ff00; --dim: #333333; }\n.dim { --dim: #444444; }\n' }, { prefer: [':root'] })
  expect(values.glow === '#00ff00' && values.dim === '#444444', `[outside] a property declared only outside the preferred scopes is still read, as its last declaration (got ${JSON.stringify(values)})`)
  expect(JSON.stringify(ret.tokenScopes.outsidePreferred) === JSON.stringify([{ name: 'dim', context: '.dim', file: 'styles/tokens.css', line: 3 }, { name: 'glow', context: '.alt', file: 'styles/tokens.css', line: 2 }]), `[outside] …and each is named with where it is read from (got ${JSON.stringify(ret.tokenScopes.outsidePreferred)})`)
  expect(out.includes('  ⚠ tokenScopes: 2 custom properties are declared in no tokenScopes.prefer scope and are read as last declared: --dim in .dim (styles/tokens.css:3), --glow in .alt (styles/tokens.css:2)'), '[outside] printed by name')
  expect(out.includes('--dim: reads "#444444" in .dim (styles/tokens.css:3) (last declared: in no tokenScopes.prefer scope) — 1 other value'), '[outside] a redefined one says which rule chose in its row')
}

// ── an adopted entry that disagrees with the newly preferred value keeps its value, and is named ──
{
  const tmp = project('adopted', { 'styles/tokens.css': THEMED })
  await capture(() => runStart({ root: tmp }))
  const p = path.join(tmp, '.dna/identity.yaml')
  fs.writeFileSync(p, fs.readFileSync(p, 'utf8').replace(/card: \{ value: "hsl\(60 4% 12%\)", from: code/, 'card: { value: "#fafafa", from: design'))
  setScopes(tmp, { prefer: [':root'] })
  const { out, ret } = await capture(() => runStart({ root: tmp, force: true }))
  const s = ret.declaredShadowed?.[0]
  expect(palette(tmp).card === '#fafafa', '[adopted] a non-code entry keeps its recorded value across the --force that applies the key')
  expect(s?.name === 'card' && s.declaredValue === 'hsl(0 0% 100%)' && s.adoptedValue === '#fafafa' && s.sameValue === false && /declared name shadowed by an adopted entry: palette\.card — declared in source as hsl\(0 0% 100%\)/.test(out), `[adopted] …and the disagreement is reported against the PREFERRED declared value (got ${JSON.stringify(s)})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── dna doctor, and a malformed key ──
{
  const tmp = project('doctor', { 'styles/tokens.css': THEMED, 'styles/more.css': '@layer base { :root { --ink: #111111; } }\n' }, { prefer: [':root', '.app'] })
  const line = async () => (await runDoctor({ root: tmp })).checks.find((c) => c.id === 'token-scopes')
  let c = await line()
  expect(c?.status === 'warn' && /"tokenScopes\.prefer" entry "\.app" matches no custom-property declaration in the token sources — it does nothing/.test(c.detail) && JSON.stringify(c.tokenScopesUnmatched) === '[".app"]' && /":root" — 2 declaration\(s\), "\.app" — 0 declaration\(s\)/.test(c.detail) && !!c.fix, `[doctor] an entry that matches nothing is a named warning with a fix (got ${JSON.stringify(c)})`)
  expect(/⚠ token-scopes: /.test(formatDoctor(await runDoctor({ root: tmp }))), '[doctor] …printed as a ⚠ line')
  const started = await capture(() => runStart({ root: tmp }))
  expect(/⚠ tokenScopes: "tokenScopes\.prefer" entry "\.app" matches no custom-property declaration/.test(started.out) && JSON.stringify(started.ret.tokenScopes.unmatched) === '[".app"]' && /tokenScopes: 1 entry does nothing — see warnings/.test(started.out), '[doctor] dna start names the same entry')
  setScopes(tmp, { prefer: [':root', '.alt'] })
  // #298 — the identity above was written under [":root", ".app"]: it records :root's card, and the key now chooses .alt's
  c = await line()
  expect(c?.status === 'warn' && c.detail.endsWith('. The identity is stale against tokenScopes — 1 palette entry records a value the config no longer chooses: card') && formatDoctor(await runDoctor({ root: tmp })).includes('\n      card: records "hsl(0 0% 100%)" from :root; .alt now gives "hsl(60 4% 12%)"\n') && /^run `dna start --force`/.test(c.fix)
    && JSON.stringify(c.tokenScopesStale) === JSON.stringify([{ name: 'card', recorded: 'hsl(0 0% 100%)', recordedContext: ':root', now: 'hsl(60 4% 12%)', context: '.alt', file: 'styles/tokens.css', line: 2 }]) && !('tokenScopesUnmatched' in c),
    `[stale] the key changed after dna start: warn, the entry named with both values, --force as the fix (got ${JSON.stringify(c)})`)
  await capture(() => runStart({ root: tmp, force: true }))
  c = await line()
  expect(palette(tmp).card === 'hsl(60 4% 12%)' && c?.status === 'ok' && !('tokenScopesStale' in c), '[stale] …and gone once dna start --force has re-read the values')
  expect(c?.status === 'ok' && c.fix === null && /a later entry overrides an earlier one/.test(c.detail) && /"\.alt" — 1 declaration\(s\)/.test(c.detail), `[doctor] every entry matching: ok, with the counts and the order rule (got ${JSON.stringify(c)})`)
  fs.writeFileSync(path.join(tmp, 'styles/broken.css'), '.x { color: \n')
  expect(/1 token source\(s\) could not be read or parsed and were not searched/.test((await line()).detail), '[doctor] a token source that does not parse is counted, not silently unsearched')
  fs.rmSync(path.join(tmp, 'styles/broken.css'))

  const bad = [
    [[':root'], /"tokenScopes" is not an object — it does nothing/],
    ['x', /"tokenScopes" is not an object/],
    [null, /"tokenScopes" is not an object/],
    [{}, /"tokenScopes\.prefer" is missing — "tokenScopes" does nothing/],
    [{ prefer: ':root' }, /"tokenScopes\.prefer" is not an array/],
    [{ prefer: [':root'], report: ['.alt'] }, /"tokenScopes\.report" is not a known key — it does nothing/],
    [{ prefer: [':root', 7] }, /"tokenScopes\.prefer\[1\]" \(7\) is not a context/],
    [{ prefer: [':root', ''] }, /"tokenScopes\.prefer\[1\]" \(""\) is not a context/],
    [{ prefer: [':root › '] }, /"tokenScopes\.prefer\[0\]" \(":root › "\) is not a context/],
    [{ prefer: [':root', ' :root'] }, /"tokenScopes\.prefer\[1\]" repeats ":root"/],
  ]
  for (const [value, re] of bad) {
    setScopes(tmp, value)
    c = await line()
    const { out, ret } = await capture(() => runStart({ root: tmp, force: true }))
    expect(c?.status === 'warn' && re.test(c.detail) && c.tokenScopesProblems?.length === 1, `[malformed] ${JSON.stringify(value)}: a named problem in dna doctor (got ${JSON.stringify(c?.detail)})`)
    expect(out.split('\n').some((l) => l.startsWith('  ⚠ tokenScopes: ') && re.test(l)) && ret.tokenScopes.problems.length === 1, `[malformed] ${JSON.stringify(value)}: and in dna start`)
  }
  // the usable entries of a partly malformed key still act
  setScopes(tmp, { prefer: [7, ':root'] })
  await capture(() => runStart({ root: tmp, force: true }))
  expect(palette(tmp).card === 'hsl(0 0% 100%)', '[malformed] the usable entries of a partly malformed list still act')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── #298: what is and is not called stale, and the cap ──
{
  // shadcn-style bare channels (recorded as the hsl() they compose to), spelling variants, an adopted entry, a name declared once
  const css = [
    ':root { --primary: 222 47% 11%; --paper: #FFF; --ink: #111111; --solo: #123456; --kept: #aaaaaa; }',
    '.alt { --primary: 210 40% 98%; --paper: #000; --ink: #111; --kept: #bbbbbb; }',
    '',
  ].join('\n')
  const tmp = project('stale', { 'styles/tokens.css': css, 'components/a.css': '.a { color: hsl(var(--primary)); background: var(--paper); }\n' }, { prefer: ['.alt'] })
  await capture(() => runStart({ root: tmp }))
  const line = async () => (await runDoctor({ root: tmp })).checks.find((c) => c.id === 'token-scopes')
  expect((await line()).status === 'ok', `[stale] straight after dna start nothing is stale (got ${JSON.stringify((await line()).detail)})`)
  // adopt `kept`, then turn the key round
  const idPath = path.join(tmp, '.dna/identity.yaml')
  fs.writeFileSync(idPath, fs.readFileSync(idPath, 'utf8').replace(/^( {2}kept: \{ value: "[^"]*", from: )code/m, '$1design'))
  setScopes(tmp, { prefer: [':root'] })
  const c = await line()
  const names = (c.tokenScopesStale ?? []).map((x) => x.name)
  expect(c.status === 'warn' && JSON.stringify(names) === '["paper","primary"]', `[stale] named: the entries whose recorded value is another scope's — not the same value spelled two ways (ink), a name declared once (solo), or an adopted entry (kept) (got ${JSON.stringify(c.tokenScopesStale)})`)
  expect(c.tokenScopesStale.find((x) => x.name === 'primary')?.recorded === 'hsl(210 40% 98%)' && c.tokenScopesStale.find((x) => x.name === 'primary')?.now === '222 47% 11%', '[stale] bare HSL channels are compared as the hsl() the identity records')
  // a recorded value that is no declaration's value is not called stale
  fs.writeFileSync(idPath, fs.readFileSync(idPath, 'utf8').replace(/^( {2}paper: \{ value: ")[^"]*/m, '$1#eeeeee'))
  expect(JSON.stringify(((await line()).tokenScopesStale ?? []).map((x) => x.name)) === '["primary"]', '[stale] a recorded value that matches no declaration is not called stale')
  fs.rmSync(tmp, { recursive: true, force: true })

  // the cap: 8 named, then the count
  const many = Array.from({ length: 11 }, (_, i) => `c${String(i).padStart(2, '0')}`)
  const big = project('stale-cap', { 'styles/tokens.css': `:root { ${many.map((n, i) => `--${n}: #0000${String(i).padStart(2, '0')};`).join(' ')} }\n.alt { ${many.map((n, i) => `--${n}: #ffff${String(i).padStart(2, '0')};`).join(' ')} }\n` }, { prefer: ['.alt'] })
  await capture(() => runStart({ root: big }))
  setScopes(big, { prefer: [':root'] })
  const capped = (await runDoctor({ root: big })).checks.find((x) => x.id === 'token-scopes')
  expect(capped.tokenScopesStale.length === 11 && capped.detail.endsWith('The identity is stale against tokenScopes — 11 palette entries record a value the config no longer chooses: c00, c01, c02, c03, c04, c05, c06, c07, … and 3 more'), `[stale] 8 entries are named, then the count; the data holds all 11 (got ${JSON.stringify(capped.detail.slice(-160))})`)
  const text = formatDoctor(await runDoctor({ root: big })).split('\n')
  const at = text.findIndex((l) => l.startsWith('  ⚠ token-scopes: '))
  expect(text[at] === '  ⚠ token-scopes: tokenScopes.prefer: ":root" — 11 declaration(s). The identity is stale against tokenScopes — 11 palette entries record a value the config no longer chooses — run `dna start --force`' && !/c0\d/.test(text[at]), `[stale] the headline has the count and what to run, not the names its rows list (got ${JSON.stringify(text[at])})`)
  expect(text.slice(at + 10).findIndex((l) => !/^ {6}(fix: | {5})\S/.test(l)) === 1 && text[at + 10].length <= 120, `[stale] the fix is one short line (got ${JSON.stringify(text.slice(at + 10, at + 12))})`)
  // a quoted value is never broken across lines, however long the row
  const long = { checks: [{ id: 'token-scopes', status: 'warn', detail: 'tokenScopes.prefer: ":root" — 1 declaration(s). The identity is stale against tokenScopes — 1 palette entry records a value the config no longer chooses: primary-foreground-muted', fix: 'f', tokenScopesStale: [{ name: 'primary-foreground-muted', recorded: 'hsl(210 40% 98% / 0.5)', recordedContext: '@media (prefers-color-scheme: dark) › :root', now: '60 4% 11% / 0.5', context: '@layer base › :root', file: 'a.css', line: 1 }] }], summary: { ok: 0, warn: 1, missing: 0, unknown: 0 } }
  const wrapped = formatDoctor(long).split('\n').slice(2, -2)
  expect(wrapped.length > 1 && wrapped.every((l) => (l.match(/"/g) || []).length % 2 === 0) && wrapped.map((l) => l.trim()).join(' ') === 'primary-foreground-muted: records "hsl(210 40% 98% / 0.5)" from @media (prefers-color-scheme: dark) › :root; @layer base › :root now gives "60 4% 11% / 0.5"', `[stale] a row that wraps never breaks inside a quoted value (got ${JSON.stringify(wrapped)})`)
  expect(text[at + 1] === '      c00: records "#ffff00" from .alt; :root now gives "#000000"' && text[at + 8] === '      c07: records "#ffff07" from .alt; :root now gives "#000007"' && text[at + 9] === '      … and 3 more (`--json` names all 11)' && text[at + 10].startsWith('      fix: run `dna start --force`'), `[stale] the text gives each of the first 8 its two values on a row, then the count and the fix (got ${JSON.stringify(text.slice(at + 1, at + 11))})`)
  fs.rmSync(big, { recursive: true, force: true })
}

// ── #289 review notes: a key that does nothing is not a tick; the header says "later" only when there are two ──
{
  const css = ':root { --card: #ffffff; }\n.alt { --card: #000000; }\n'
  const tmp = project('empty-prefer', { 'styles/tokens.css': css }, { prefer: [] })
  const c = (await runDoctor({ root: tmp })).checks.find((x) => x.id === 'token-scopes')
  expect(c?.status === 'warn' && /tokenScopes names no usable scope/.test(c.detail) && /"tokenScopes\.prefer" is empty — "tokenScopes" does nothing/.test(c.detail) && !!c.fix && c.tokenScopesProblems?.length === 1, `[empty prefer] { "prefer": [] } is a named warning that the key does nothing, not a tick (got ${JSON.stringify(c)})`)
  expect(/⚠ token-scopes: /.test(formatDoctor(await runDoctor({ root: tmp }))), '[empty prefer] …printed as a ⚠ line')
  const started = await capture(() => runStart({ root: tmp }))
  expect(/⚠ tokenScopes: "tokenScopes\.prefer" is empty — "tokenScopes" does nothing/.test(started.out), '[empty prefer] dna start says the same')
  expect(/ · tokenScopes: the key does nothing — see warnings/.test(started.out) && !/tokenScopes: 1 entr/.test(started.out), '[empty prefer] the summary does not count an entry that is not there')
  expect(palette(tmp).card === '#000000', '[empty prefer] values are still read as without the key')
  setScopes(tmp, { prefer: [':root'] })
  // #298 — the entry is usable again, and the identity (written with no scope: the last declared) is now stale against it
  const again = (await runDoctor({ root: tmp })).checks.find((x) => x.id === 'token-scopes')
  expect(again?.status === 'warn' && !('tokenScopesProblems' in again) && again.tokenScopesStale?.length === 1 && again.tokenScopesStale[0].now === '#ffffff', `[empty prefer] one real entry: no problem with the key left, and the stale identity is named (got ${JSON.stringify(again)})`)
  const two = await capture(() => runStart({ root: tmp, force: true }))
  expect((await runDoctor({ root: tmp })).checks.find((x) => x.id === 'token-scopes')?.status === 'ok', '[empty prefer] …and ok again after dna start --force')
  expect(!/a later entry overrides/.test(two.out), '[header] one entry: no "later entry overrides" sentence')
  setScopes(tmp, { prefer: [':root', '.alt'] })
  const three = await capture(() => runStart({ root: tmp, force: true }))
  expect(/\(":root", ".alt" — a later entry overrides an earlier one, and within a scope the last declared is read\)/.test(three.out), '[header] two entries: the sentence is unchanged')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── #349: without the key, `dna start` and `dna doctor` print the config that reads the other value ──
// Every snippet is APPLIED: parsed as the config member it says it is, written into the
// config, `dna start --force` run, and the recorded value compared with the one it promised.
const SHADCN = '@layer base {\n:root{--card:0 0% 100%;--muted:60 5% 95%;--muted-foreground:60 3% 45%}\n.alt{--card:60 4% 12%;--muted:60 4% 18%;--muted-foreground:60 3% 65%}\n}\n'
/** Applies a snippet exactly as printed: `{<snippet>}` must be JSON with only `tokenScopes`. */
function applySnippet(tmp, snippet) {
  const member = JSON.parse(`{${snippet}}`)
  if (JSON.stringify(Object.keys(member)) !== '["tokenScopes"]') throw new Error(`snippet is not one tokenScopes member: ${snippet}`)
  const r = readTokenScopes(member)
  if (r.problems.length || r.prefer.length !== 1) throw new Error(`readTokenScopes rejects ${snippet}: ${r.problems.join('; ')}`)
  setScopes(tmp, member.tokenScopes)
}
const hintLines = (out) => out.split('\n').filter((l) => /tokenScopes|to record another|to keep the values|no one-entry/.test(l))
{
  // (the bare HSL channels are colours once usage wraps them in hsl(), as a Tailwind config does)
  const tmp = project('hint-shadcn', { 'styles/index.css': SHADCN, 'components/b.css': '.b { color: hsl(var(--card)); background: hsl(var(--muted)); border-color: hsl(var(--muted-foreground)); }\n' })
  const { out, ret } = await capture(() => runStart({ root: tmp }))
  expect(out.includes([
    '      to record another value, add this to ds-lint.config.json, then run `dna start --force`:',
    '        "tokenScopes": { "prefer": [":root"] } — reads 3 properties from @layer base › :root instead: --card, --muted, --muted-foreground',
    '      to keep the values read now and record that choice: add "tokenScopes": { "prefer": [".alt"] } to ds-lint.config.json',
    '',
  ].join('\n')), `[hint] the warning block ends with the snippet (\`@layer base › :root\` written ":root"), the next command and the keep entry (got ${JSON.stringify(hintLines(out))})`)
  const block = out.slice(out.indexOf('  ⚠ 3 custom properties'))
  expect(block.indexOf('--muted-foreground: reads') < block.indexOf('to record another value'), '[hint] …after the rows of the block')
  const h = ret.tokenScopesHint
  expect(h?.suggestions.length === 1 && h.suggestions[0].snippet === '"tokenScopes": { "prefer": [":root"] }' && h.suggestions[0].count === 3 && JSON.stringify(h.suggestions[0].names) === '["card","muted","muted-foreground"]' && h.keep?.entry === '.alt' && !h.unreachable.length && !h.unspellable.length, `[hint] the run's result carries it as data (got ${JSON.stringify(h)})`)
  const draft = await computeIdentity({ root: tmp, force: true })
  expect(JSON.stringify(draft.structured.tokenScopesHint?.lines) === JSON.stringify(h.lines) && h.lines.every((l) => out.includes(`      ${l}\n`)), '[hint] structured.tokenScopesHint.lines is the text the CLI printed')
  const tools = {}
  startToolGroup.register({ tool: (n, _d, _s, hd) => { tools[n] = hd } }, async () => ({ root: tmp }))
  const payload = JSON.parse((await tools.dna_start_preview({ cwd: tmp, force: true })).content[0].text)
  expect(payload.tokenScopesHint?.suggestions[0]?.snippet === h.suggestions[0].snippet, '[hint] dna_start_preview carries tokenScopesHint')
  // doctor, before the key: warn, the count and names, the same snippet and `dna start --force`
  const doc = await runDoctor({ root: tmp })
  const c = doc.checks.find((x) => x.id === 'token-scopes')
  expect(c?.status === 'warn' && c.detail.startsWith('3 custom properties are declared with more than one value and the ds-lint config sets no "tokenScopes" key') && c.detail.endsWith(': card, muted, muted-foreground'), `[doctor] a token-scopes warn line with the count and names (got ${JSON.stringify(c?.detail)})`)
  expect(c.fix.startsWith('add "tokenScopes": { "prefer": [":root"] } to ds-lint.config.json, then run `dna start --force`') && c.redefinedTokens?.length === 3 && c.redefinedTokens[0].others[0].definitions[0].context === '@layer base › :root', `[doctor] the fix is the snippet and dna start --force; every record is in the result (got ${JSON.stringify(c.fix)})`)
  expect(JSON.stringify(c.tokenScopesHint.suggestions) === JSON.stringify(h.suggestions) && JSON.stringify(c.tokenScopesHint.lines) === JSON.stringify(h.lines), '[doctor] start and doctor give the same suggestions and the same text')
  const text = formatDoctor(doc)
  expect(text.includes('\n  ⚠ token-scopes: 3 custom properties are declared with more than one value and the ds-lint config sets no "tokenScopes" key — `dna start` records the LAST one declared\n      card: reads "60 4% 12%" in @layer base › .alt (styles/index.css:3);\n          also "0 0% 100%" in @layer base › :root (styles/index.css:2)\n')
    && text.includes('\n      fix: to record another value, add this to ds-lint.config.json, then run `dna start --force`:\n             "tokenScopes": { "prefer": [":root"] } — reads 3 properties'), `[doctor] the text: headline, a row per property with both values, the snippet as the fix (got ${JSON.stringify(text.split('\n').filter((l) => /token-scopes|card:|fix: to/.test(l)))})`)
  // apply exactly the snippet, then `dna start --force`: the :root values are recorded and doctor is the existing ok line
  applySnippet(tmp, h.suggestions[0].snippet)
  const forced = await capture(() => runStart({ root: tmp, force: true }))
  const p = palette(tmp)
  expect(p.card === 'hsl(0 0% 100%)' && p.muted === 'hsl(60 5% 95%)' && p['muted-foreground'] === 'hsl(60 3% 45%)', `[apply] the snippet + dna start --force records the :root values (got ${JSON.stringify(p)})`)
  expect(!('tokenScopesHint' in forced.ret) && !/to record another value/.test(forced.out), '[apply] with the key set the hint is gone')
  const after = (await runDoctor({ root: tmp })).checks.find((x) => x.id === 'token-scopes')
  expect(after?.status === 'ok' && after.detail === 'tokenScopes.prefer: ":root" — 3 declaration(s)', `[apply] doctor is the existing ok line (got ${JSON.stringify(after)})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}
// two other contexts: one snippet each, each with its count, by count; each applied
{
  const css = ':root{--a:#111111;--b:#222222;--d:#444444}\n.app{--b:#bbbbbb;--c:#cccccc}\n.alt{--a:#000001;--b:#000002;--c:#000003;--d:#000004}\n'
  const tmp = project('hint-two', { 'styles/t.css': css })
  const { out, ret } = await capture(() => runStart({ root: tmp }))
  const s = ret.tokenScopesHint?.suggestions ?? []
  expect(s.length === 2 && s[0].entry === ':root' && s[0].count === 3 && JSON.stringify(s[0].names) === '["a","b","d"]' && s[1].entry === '.app' && s[1].count === 2 && JSON.stringify(s[1].names) === '["b","c"]', `[two] one suggestion per context with its count (got ${JSON.stringify(s)})`)
  expect(out.includes('      to record another value, add one of these to ds-lint.config.json, then run `dna start --force` (to prefer more than one scope, list them in one "prefer" array — a later entry overrides an earlier one):\n        "tokenScopes": { "prefer": [":root"] } — reads 3 properties from :root instead: --a, --b, --d\n        "tokenScopes": { "prefer": [".app"] } — reads 2 properties from .app instead: --b, --c\n'), '[two] both snippets are printed, each with its count')
  for (const [i, want] of [[0, { a: '#111111', b: '#222222', c: '#000003', d: '#444444' }], [1, { a: '#000001', b: '#bbbbbb', c: '#cccccc', d: '#000004' }]]) {
    applySnippet(tmp, s[i].snippet)
    await capture(() => runStart({ root: tmp, force: true }))
    const p = palette(tmp)
    expect(Object.entries(want).every(([n, v]) => p[n] === v), `[two] applying ${s[i].snippet} changes exactly its ${s[i].count} properties (got ${JSON.stringify(p)})`)
  }
  fs.rmSync(tmp, { recursive: true, force: true })
}
// selector shapes: each snippet is the entry `scopeMatches` accepts, and applying it records the other value
for (const [label, files, entry, name, want] of [
  // #358 — the base value is read by default (the media query is the dark-mode variant): the
  // snippet is the one that reads the dark-mode value
  ['@media', { 'styles/t.css': ':root{--x:#ffffff}\n@media (prefers-color-scheme: dark){:root{--x:#000000}}\n' }, '@media (prefers-color-scheme: dark) › :root', 'x', '#000000'],
  ['@media other', { 'styles/t.css': '@media (prefers-color-scheme: dark){:root{--x:#000000}}\n:root{--x:#ffffff}\n' }, '@media (prefers-color-scheme: dark) › :root', 'x', '#000000'],
  ['@layer › @media', { 'styles/t.css': '@layer base{@media (prefers-color-scheme: dark){:root{--x:#000000}}}\n:root{--x:#ffffff}\n' }, '@media (prefers-color-scheme: dark) › :root', 'x', '#000000'],
  ['compound :root.alt', { 'styles/t.css': ':root{--x:#ffffff}\n:root.alt{--x:#000000}\n' }, ':root', 'x', '#ffffff'],
  ['compound html.alt', { 'styles/t.css': 'html.alt{--x:#000000}\n:root{--x:#ffffff}\n' }, 'html.alt', 'x', '#000000'],
  ['selector list', { 'styles/t.css': ':root, .light{--x:#ffffff}\n.alt{--x:#000000}\n' }, ':root, .light', 'x', '#ffffff'],
  ['attribute', { 'styles/t.css': '[data-theme="light"]{--x:#ffffff}\n[data-theme="night"]{--x:#000000}\n' }, '[data-theme="light"]', 'x', '#ffffff'],
  ['two files', { 'styles/a.css': ':root{--x:#ffffff}\n', 'styles/b.css': '.alt{--x:#000000}\n' }, ':root', 'x', '#ffffff'],
  // the shortest form `:root` would also match the plain `:root` read now (and change nothing): the layered form is the one that works
  ['layer needed', { 'styles/t.css': '@layer base{:root{--x:#ffffff}}\n:root{--x:#000000}\n' }, '@layer base › :root', 'x', '#ffffff'],
]) {
  const tmp = project(`hint-shape-${label.replace(/\W+/g, '-')}`, files)
  const { ret } = await capture(() => runStart({ root: tmp }))
  const s = ret.tokenScopesHint?.suggestions ?? []
  expect(s.length === 1 && s[0].entry === entry && s[0].snippet === `"tokenScopes": { "prefer": [${JSON.stringify(entry)}] }`, `[shape: ${label}] the entry is ${JSON.stringify(entry)} (got ${JSON.stringify(s.map((x) => x.entry))})`)
  if (s.length) {
    applySnippet(tmp, s[0].snippet)
    await capture(() => runStart({ root: tmp, force: true }))
    expect(palette(tmp)[name] === want, `[shape: ${label}] applying it records ${want} (got ${palette(tmp)[name]})`)
  }
  fs.rmSync(tmp, { recursive: true, force: true })
}
// a fallback pair in one block: no one-entry list changes it — said, with the way forward
{
  const tmp = project('hint-same-scope', { 'styles/t.css': ':root{--x:#ffffff;--x:#000000}\n' })
  const { out, ret } = await capture(() => runStart({ root: tmp }))
  const u = ret.tokenScopesHint.unreachable
  expect(!ret.tokenScopesHint.suggestions.length && u.length === 1 && u[0].name === 'x' && u[0].value === '#ffffff' && u[0].instead.line === 1 && out.includes('      no one-entry "tokenScopes.prefer" list reads this value — every entry that matches the declaration also matches a later one, which is read instead; remove the declaration that is not wanted, or move it to a scope of its own: --x "#ffffff" in :root (styles/t.css:1) (read instead: :root (styles/t.css:1))\n'), `[same scope] no snippet; the line names the value, what is read instead, and what to do (got ${JSON.stringify(u)})`)
  const c = (await runDoctor({ root: tmp })).checks.find((x) => x.id === 'token-scopes')
  expect(c?.status === 'warn' && formatDoctor({ checks: [c], summary: { ok: 0, warn: 1, missing: 0, unknown: 0 } }).includes('fix: no one-entry "tokenScopes.prefer" list'), '[same scope] doctor says the same')
  fs.rmSync(tmp, { recursive: true, force: true })
}
// a context no entry can spell (a selector holding " › "): no snippet for it, and a line names it
{
  const tmp = project('hint-unspellable', { 'styles/t.css': '[data-x="a › b"]{--x:#ffffff}\n.alt{--x:#000000}\n' })
  const { out, ret } = await capture(() => runStart({ root: tmp }))
  const h = ret.tokenScopesHint
  expect(!h.suggestions.length && !h.unreachable.length && JSON.stringify(h.unspellable) === '["[data-x=\\"a › b\\"]"]' && out.includes('      [data-x="a › b"] cannot be written as a "tokenScopes.prefer" entry (an entry is split at "›"), so no snippet reads the value declared there'), `[unspellable] the context is named, not dropped (got ${JSON.stringify(h)})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}
// #349 review — contexts that share a shortest form: each value gets the form that reads IT,
// and a suggestion names only the contexts it really reads from. Every snippet PRINTED is applied.
const printedSnippets = (out) => [...out.matchAll(/^ {8}("tokenScopes": \{ "prefer": \[.*?\] \}) — reads \d+ propert(?:y|ies) from (.*?) instead: /gm)].map((m) => ({ snippet: m[1], from: m[2] }))
for (const [label, files, want, unreachable] of [
  ['one layer', { 'styles/t.css': '@layer base{:root{--a:#ff0000}}\n:root{--a:#00ff00}\n.alt{--a:#0000ff}\n' },
    [[':root', ':root', '#00ff00'], ['@layer base › :root', '@layer base › :root', '#ff0000']], []],
  ['two layers', { 'styles/t.css': '@layer a{:root{--a:#ff0000}}\n@layer b{:root{--a:#00ff00}}\n.alt{--a:#0000ff}\n' },
    [[':root', '@layer b › :root', '#00ff00'], ['@layer a › :root', '@layer a › :root', '#ff0000']], []],
  // `:root` in a.css is overridden by `:root` in b.css: no one-entry list reads it — named, not dropped
  ['unreachable across files', { 'styles/a.css': ':root{--a:#ff0000}\n', 'styles/b.css': ':root{--a:#00ff00}\n', 'styles/c.css': '.alt{--a:#0000ff}\n' },
    [[':root', ':root', '#00ff00']], ['--a "#ff0000" in :root (styles/a.css:1) (read instead: :root (styles/b.css:1))']],
]) {
  const tmp = project(`hint-shared-${label.replace(/\W+/g, '-')}`, files)
  const { out, ret } = await capture(() => runStart({ root: tmp }))
  const s = ret.tokenScopesHint.suggestions
  const printed = printedSnippets(out)
  expect(JSON.stringify(s.map((x) => [x.entry, x.contexts.join(', ')])) === JSON.stringify(want.map(([e, c]) => [e, c])) && printed.length === want.length, `[shared ${label}] one entry per value, each naming only the context it reads (got ${JSON.stringify(s.map((x) => [x.entry, x.contexts]))}; printed ${JSON.stringify(printed)})`)
  for (const { snippet, from } of printed) {
    const w = want.find(([e]) => snippet === `"tokenScopes": { "prefer": [${JSON.stringify(e)}] }`)
    applySnippet(tmp, snippet)
    await capture(() => runStart({ root: tmp, force: true }))
    expect(w && from === w[1] && palette(tmp).a === w[2], `[shared ${label}] applying the printed ${snippet} records ${w?.[2]} from ${from} (got ${palette(tmp).a})`)
    setScopes(tmp, undefined)
  }
  const u = ret.tokenScopesHint.unreachable
  expect(JSON.stringify(u.map((x) => `--${x.name} ${JSON.stringify(x.value)} in ${x.context} (${x.file}:${x.line}) (read instead: ${x.instead.context} (${x.instead.file}:${x.instead.line}))`)) === JSON.stringify(unreachable) && unreachable.every((row) => out.includes(row)), `[shared ${label}] the values no entry reads are named (got ${JSON.stringify(u)})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}
// #247 — start and doctor agree: a name declared in a token source that does not parse is
// left out by both; a bare-HSL name is composed only when usage corroborates it, by both
{
  const tmp = project('hint-parse-failed', { 'styles/a.css': ':root{--bg:#ffffff;--fg:#000000}\n.alt{--bg:#111111;--fg:#eeeeee}\n', 'styles/b.css': ':root{--bg:#000000\n' })
  const { ret } = await capture(() => runStart({ root: tmp }))
  const c = (await runDoctor({ root: tmp })).checks.find((x) => x.id === 'token-scopes')
  expect(JSON.stringify(ret.redefinedTokens.map((t) => t.name)) === '["fg"]' && JSON.stringify(c?.redefinedTokens.map((t) => t.name)) === '["fg"]', `[agree parse] both leave out --bg, declared in a file that does not parse (start ${JSON.stringify(ret.redefinedTokens.map((t) => t.name))}, doctor ${JSON.stringify(c?.redefinedTokens?.map((t) => t.name))})`)
  expect(c.detail.endsWith(': fg; 1 token source(s) could not be read or parsed and were not searched'), `[doctor] the key-less line counts the source it could not parse (got ${JSON.stringify(c.detail)})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}
for (const [label, usage] of [['uncorroborated', '.a { color: red; }\n'], ['corroborated', '.a { color: hsl(var(--x)); }\n']]) {
  const tmp = project(`hint-hsl-${label}`, { 'styles/t.css': ':root{--x:0 0% 100%}\n.alt{--x:0deg 0% 100%}\n:root{--y:0 0% 0%}\n.alt{--y:0 0% 0%}\n' })
  fs.writeFileSync(path.join(tmp, 'components/a.css'), usage)
  const { ret } = await capture(() => runStart({ root: tmp }))
  const c = (await runDoctor({ root: tmp })).checks.find((x) => x.id === 'token-scopes')
  const startNames = JSON.stringify((ret.redefinedTokens ?? []).map((t) => t.name)), doctorNames = JSON.stringify((c?.redefinedTokens ?? []).map((t) => t.name))
  expect(startNames === doctorNames, `[agree hsl ${label}] start and doctor report the same names (start ${startNames}, doctor ${doctorNames})`)
  if (label === 'uncorroborated') expect(startNames === '["x"]', `[agree hsl] an uncorroborated --x is two values as written (got ${startNames})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}
// doctor's detail is capped like its other lists, and the text says where the rest is
{
  const css = `:root{${Array.from({ length: 10 }, (_, i) => `--c${i}:#00000${i};`).join('')}}\n.alt{${Array.from({ length: 10 }, (_, i) => `--c${i}:#ffffff;`).join('')}}\n`
  const tmp = project('hint-doctor-cap', { 'styles/t.css': css })
  const doc = await runDoctor({ root: tmp })
  const c = doc.checks.find((x) => x.id === 'token-scopes')
  expect(c.detail.endsWith(': c0, c1, c2, c3, c4, c5, c6, c7, … and 2 more') && c.redefinedTokens.length === 10 && formatDoctor(doc).includes('\n      … and 2 more (`--json` names all 10)\n'), `[doctor cap] 8 names, then how many more; every record in --json (got ${JSON.stringify(c.detail)})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}
// `preferSuggestions` with a `current` other than the last declared (as ADR-0004 will pass):
// `keep` is an entry that changes NOTHING against that current choice, or null
{
  const ctx = (sel) => [sel]
  const defOf = (sel, value, line) => ({ value, context: sel, segments: ctx(sel), file: 't.css', line })
  const opts = { key: (n, d) => d.value, same: (a, b) => a === b }
  const run = (defs, current) => {
    const definitions = new Map([['x', defs]])
    const records = redefinedRecords(definitions, { ...opts, choose: () => ({ def: current }) })
    return preferSuggestions(records, definitions, { ...opts, current: () => current })
  }
  const root = defOf(':root', '#ffffff', 1), dark = defOf('.alt', '#000000', 2)
  const a = run([root, dark], root)
  expect(a.keep?.entry === ':root' && a.suggestions.length === 1 && a.suggestions[0].entry === '.alt' && JSON.stringify(a.suggestions[0].contexts) === '[".alt"]', `[unit] current :root: keep is ":root", the suggestion is ".alt" (got ${JSON.stringify(a)})`)
  // current is an earlier :root that a later :root overrides under ":root": that entry changes a value, so it is no keep
  const root2 = defOf(':root', '#aaaaaa', 3)
  const b = run([root, dark, root2], root)
  expect(b.keep === null, `[unit] an entry that would change the current value is not offered as keep (got ${JSON.stringify(b.keep)})`)
}
// doctor before any identity, and with --config: the command is the one that applies
{
  const tmp = project('hint-doctor-no-identity', { 'styles/t.css': ':root{--x:#ffffff}\n.alt{--x:#000000}\n' })
  const c = (await runDoctor({ root: tmp })).checks.find((x) => x.id === 'token-scopes')
  expect(c?.status === 'warn' && c.fix.startsWith('add "tokenScopes": { "prefer": [":root"] } to ds-lint.config.json, then run `dna start` —'), `[doctor] no identity yet: the fix runs \`dna start\` (got ${JSON.stringify(c?.fix)})`)
  fs.renameSync(path.join(tmp, 'ds-lint.config.json'), path.join(tmp, 'alt.json'))
  const { ret } = await capture(() => runStart({ root: tmp, configPath: 'alt.json' }))
  expect(ret.tokenScopesHint.lines[0] === 'to record another value, add this to alt.json, then run `dna start --force --config=alt.json`:', `[config] with --config the hint names that file and passes it on (got ${JSON.stringify(ret.tokenScopesHint.lines[0])})`)
  const dc = (await runDoctor({ root: tmp, configPath: 'alt.json' })).checks.find((x) => x.id === 'token-scopes')
  expect(dc?.fix.startsWith('add "tokenScopes": { "prefer": [":root"] } to alt.json, then run `dna start --force --config=alt.json` —') && dc.tokenScopesHint.lines[0] === ret.tokenScopesHint.lines[0], `[config] doctor's fix names the --config file and passes it on (got ${JSON.stringify(dc?.fix)})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}
// nothing redefined: no hint anywhere, no doctor line
{
  const tmp = project('hint-none', { 'styles/t.css': ':root{--card:#ffffff}\n.x{--card:#FFFFFF}\n' })
  const { out, ret } = await capture(() => runStart({ root: tmp }))
  const draft = await computeIdentity({ root: tmp, force: true })
  expect(!('tokenScopesHint' in ret) && !('tokenScopesHint' in draft.structured) && !/tokenScopes/.test(out) && !(await runDoctor({ root: tmp })).checks.some((c) => c.id === 'token-scopes'), '[none] no redefined property: no hint, no doctor line')
  fs.rmSync(tmp, { recursive: true, force: true })
}

console.log(failures ? `\n✗ token-scopes: ${failures} failure(s)\n` : '\n✓ token-scopes: all checks passed\n')
process.exit(failures ? 1 : 0)
