#!/usr/bin/env node
/**
 * Issue #674 — `dna start --force` (the #664 remedy) must not swap in dark-mode values, empty the
 * palette, or silently legalise off-system values. Team-scenario b2 found all three:
 *
 *   [dark]      a rebrand that adds a `:root.dark` block (no Tailwind `darkMode` key) keeps the
 *               light values as the tokens; `.dark`, `[data-theme=dark]` and the media query too;
 *               `.dark-sidebar` is still an ordinary scope (no name guessing)
 *   [compare]   #664's out-of-date comparison reads the light value: a dark block alone is not
 *               "out of date"
 *   [messy]     an observed-only palette whose colours moved into custom properties of a
 *               stylesheet that is no token source: `--force` keeps the previous entries the code
 *               still holds (never the dark value), and names the file and the `tokenSources` fix;
 *               a second `--force` is byte-identical
 *   [launder]   values the previous identity did not hold, newly recorded as observed entries, are
 *               listed as "would make legal: …" (CLI, result and MCP preview); declared tokens,
 *               `dna allow` decisions and on-grid spacing are not
 *   [notice]    `dna check` never says the declared values "match the code" when nothing could be
 *               compared (an observed-only identity, theme `var()`s no token source declares)
 *   [text]      the out-of-date line and the agent block tell the agent to read that list
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { inDarkModeVariant, chooseDefinition, OUTSIDE_DARK_MODE } from '../core/token-scopes.mjs'
import { nothingOutOfDateText, REFRESH } from '../core/identity-out-of-date.mjs'
import { agentInstructionsBlock } from '../core/agent-instructions.mjs'
import { wouldMakeLegal } from '../core/start.mjs'
import { startToolGroup } from '../mcp/tools/start-tools.mjs'
import { setEngine } from '../core/engine.mjs'
// #694: learned is the default engine now; this test is about the old engine's behaviour, so it pins it
setEngine('old')

const DNA_BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'dna.mjs')
let failures = 0
const expect = (cond, msg, got) => { if (!cond) { failures++; console.log(`  ✗ ${msg}${got !== undefined ? ` (got ${typeof got === 'string' ? got : JSON.stringify(got)})` : ''}`) } else console.log(`  ✓ ${msg}`) }
console.log('\nsafe-refresh (issue #674) — start --force keeps the light tokens, keeps what the code holds, and lists what it would make legal')

const dirs = []
function write(root, files) { for (const [f, c] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), c) } }
function project(name, files, config) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `dna-674-${name}-`)))
  dirs.push(root)
  write(root, files)
  fs.writeFileSync(path.join(root, 'ds-lint.config.json'), JSON.stringify({ engine: 'old', includePaths: ['web'], ...config }))
  return root
}
const dna = (root, args) => {
  const r = spawnSync(process.execPath, [DNA_BIN, ...args], { cwd: root, encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' } })
  return { code: r.status, out: `${r.stdout}${r.stderr}`, stdout: r.stdout }
}
const identity = (root) => fs.readFileSync(path.join(root, '.dna/identity.yaml'), 'utf8')
const entry = (root, name) => new RegExp(`^  ${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}: \\{ value: "([^"]*)"`, 'm').exec(identity(root))?.[1] ?? null
const TW = (colors) => `module.exports = { content: ['./web/**/*.tsx'], theme: { colors: { ${colors} } } }\n`

// ── [dark] the conventional dark selectors, with no `darkMode` key ─────────────────────────
{
  const dark = null // no theme config darkMode: what b2's ds arm had
  for (const sel of ['.dark', ':root.dark', 'html.dark', '[data-theme=dark]', '[data-theme="dark"]', ":root[data-theme='dark']", '.dark, :root.dark']) {
    expect(inDarkModeVariant([sel], dark) === 'convention', `[dark] ${sel} is a dark-mode scope with no darkMode setting`)
  }
  expect(inDarkModeVariant(['@layer base', ':root.dark'], dark) === 'convention', '[dark] inside @layer too')
  for (const sel of ['.dark-sidebar', '.theme-dark', '.dark .card', ':root', '.app', '[data-theme=night]', '.dark, .app']) {
    expect(inDarkModeVariant([sel], dark) === null, `[dark] ${sel} is not (no name guessing; a list must be dark throughout)`)
  }
  const defs = [{ segments: [':root'], value: '#ffffff' }, { segments: [':root.dark'], value: '#171a22' }]
  const pick = chooseDefinition(defs, [], dark)
  expect(pick.def.value === '#ffffff' && pick.reason === OUTSIDE_DARK_MODE, '[dark] chooseDefinition reads :root over a later :root.dark', pick)
}

// the ds arm's shape (ORB-110): a theme naming custom properties, then a dark block added
const DS_CSS = ':root {\n  --color-surface: #ffffff;\n  --color-gray-900: #151821;\n}\n'
const DS_DARK = `${DS_CSS}:root.dark {\n  --color-surface: #171a22;\n  --color-gray-900: #f1f3f7;\n}\n[data-theme=dark] {\n  --color-surface: #101010;\n}\n@media (prefers-color-scheme: dark) {\n  :root { --color-gray-900: #eeeeee; }\n}\n`
{
  const root = project('dark', {
    'web/index.css': DS_CSS,
    'web/App.tsx': 'export const App = () => <div className="bg-surface text-gray-900 p-4" />\n',
    'tailwind.config.cjs': TW("surface: 'var(--color-surface)', gray: { 900: 'var(--color-gray-900)' }"),
  }, { tokenSources: ['web/index.css', 'tailwind.config.*'] })
  dna(root, ['start'])
  expect(entry(root, 'color-surface') === '#ffffff' && entry(root, 'color-gray-900') === '#151821', '[dark] the first start records the light values', identity(root).slice(0, 0))
  write(root, { 'web/index.css': DS_DARK })
  // [compare] the out-of-date comparison reads the same (light) definition
  const check = dna(root, ['check', '--json', '--audit'])
  let json = null
  try { json = JSON.parse(check.stdout) } catch { /* named below */ }
  expect(json != null && json.identityOutOfDate === undefined, '[compare] a dark block alone does not make the identity out of date (check --json)', json?.identityOutOfDate ?? check.out.slice(0, 300))
  expect(!/identity is out of date/.test(dna(root, ['check', '--audit']).out), '[compare] and no out-of-date line is printed')
  const before = identity(root)
  const forced = dna(root, ['start', '--force'])
  expect(entry(root, 'color-surface') === '#ffffff' && entry(root, 'color-gray-900') === '#151821', '[dark] --force after the dark block keeps the light values as the tokens', `${entry(root, 'color-surface')} ${entry(root, 'color-gray-900')}`)
  expect(!/#171a22|#f1f3f7|#101010|#eeeeee/.test(identity(root)), '[dark] no dark value is recorded as an entry')
  expect(/passed over :root\.dark, a conventional dark-mode selector/.test(forced.out), '[dark] --force names the dark scope it passed over', forced.out.slice(0, 600))
  expect(!/color-surface: value|color-gray-900: value/.test(forced.out), '[dark] the diff changes neither token')
  expect(identity(root).replace(/^#.*\n/gm, '') === before.replace(/^#.*\n/gm, ''), '[dark] the identity body is unchanged by the refresh')
  // a rebrand on top: the LIGHT value changes, the dark one too — the light one is the token
  write(root, { 'web/index.css': DS_DARK.replace('--color-surface: #ffffff', '--color-surface: #fafafa').replace('--color-surface: #171a22', '--color-surface: #222222') })
  const ood = dna(root, ['check', '--audit']).out
  expect(/palette\.color-surface #ffffff → #fafafa/.test(ood) && !/→ #222222/.test(ood), '[compare] a light rebrand is out of date with the light value, never the dark one', ood.split('\n').find((l) => /out of date/.test(l)))
  dna(root, ['start', '--force'])
  expect(entry(root, 'color-surface') === '#fafafa', '[dark] the rebrand refresh records the new light value', entry(root, 'color-surface'))
}

// ── [messy] observed-only palette, colours moved into custom properties outside the token sources ──
{
  const root = project('messy', {
    'web/App.tsx': 'export const App = () => <div className="text-[#1d2129] bg-[#ffffff] border-[#000000] text-[#2f6fed]" />\n',
    'tailwind.config.cjs': TW("white: '#ffffff'"),
  }, { tokenSources: ['tailwind.config.*'] })
  dna(root, ['start'])
  const ink = /^ {2}([\w-]+): \{ value: "#1d2129"/m.exec(identity(root))?.[1]
  expect(ink != null && /^ {2}[\w-]+: \{ value: "#000000"/m.test(identity(root)), '[messy] the first start observes the colours', identity(root).split('\n').filter((l) => /^ {2}\S/.test(l)).join(' | '))
  // TL-209/210: every colour moves into CSS variables (light + .dark) the theme names; the brand changes
  write(root, {
    'web/index.css': ':root {\n  --ink: #1d2129;\n  --page: #ffffff;\n  --brand: #7c3aed;\n}\n.dark {\n  --ink: #000000;\n  --page: #0f1216;\n  --brand: #a78bfa;\n}\n',
    'web/App.tsx': 'export const App = () => <div className="text-ink bg-page text-brand" />\n',
    'tailwind.config.cjs': TW("ink: 'var(--ink)', page: 'var(--page)', brand: 'var(--brand)'"),
  })
  const forced = dna(root, ['start', '--force'])
  const id = identity(root)
  expect(entry(root, ink) === '#1d2129', '[messy] --force keeps the previous entry whose colour a custom property still holds (light)', id.split('\n').filter((l) => /^ {2}\S/.test(l)).join(' | '))
  expect(/kept from the previous identity: --ink holds it in web\/index\.css, which is not a token source — REVIEW/.test(id), '[messy] the kept entry says which property and file hold it, with REVIEW')
  expect(!/value: "#000000"/.test(id), '[messy] a colour only the dark scope holds is not kept (dropped, and named in the diff)')
  expect(/- [\w-]+: #000000/.test(forced.out) && /- [\w-]+: #2f6fed/.test(forced.out), '[messy] the dropped entries are named in the diff', forced.out.slice(0, 800))
  expect(/palette: 0 declared \+ 0 observed-in-usage \(review-annotated\) \+ \d+ kept from the previous identity/.test(forced.out), '[messy] the summary line counts the kept entries')
  expect(/⚠ 3 Tailwind theme values name custom properties no token source declares \(ink, page, brand\).*web\/index\.css declares them but is not among the token sources — add "web\/index\.css" to "tokenSources" in ds-lint\.config\.json, then run `dna start --force`/.test(forced.out), '[messy] the theme var()s are named with the file and the fix, never "recorded through the custom properties they name"', forced.out.split('\n').find((l) => /Tailwind theme value/.test(l)))
  expect(/⚠ \d+ palette entr(?:y|ies) kept from the previous identity: .*--ink.*add "web\/index\.css" to "tokenSources"/.test(forced.out), '[messy] a ⚠ line names the kept entries and the fix')
  const again = identity(root)
  const second = dna(root, ['start', '--force'])
  expect(identity(root) === again && /identity unchanged/.test(second.out), '[messy] a second --force is byte-identical', second.out.split('\n').find((l) => /identity/.test(l)))
  // [notice] check: never "declared values match the code" while the theme names undeclared properties
  const text = nothingOutOfDateText({ changed: [], added: [], notCompared: 0, compared: 0, themeRefsUndeclared: [{ name: 'ink' }, { name: 'page' }] })
  expect(/2 Tailwind theme values name custom properties no token source declares \(ink, page\).*"tokenSources"/.test(text) && !/match the code/.test(text), '[notice] theme var()s no token source declares: said, with the fix', text)
  // following the fix records the light values as declared tokens
  const cfg = JSON.parse(fs.readFileSync(path.join(root, 'ds-lint.config.json'), 'utf8'))
  fs.writeFileSync(path.join(root, 'ds-lint.config.json'), JSON.stringify({ ...cfg, tokenSources: ['web/index.css', 'tailwind.config.*'] }))
  dna(root, ['start', '--force'])
  expect(entry(root, 'brand') === '#7c3aed' && entry(root, 'ink') === '#1d2129' && entry(root, 'page') === '#ffffff', '[messy] with the stylesheet a token source, the light values are the declared tokens', identity(root).split('\n').filter((l) => /^ {2}\S/.test(l)).join(' | '))
}
{
  const plain = nothingOutOfDateText({ changed: [], added: [], notCompared: 0, compared: 0, themeRefsUndeclared: [] })
  expect(/holds no declared `from: code` value to compare/.test(plain) && !/match the code/.test(plain) && plain.includes(REFRESH), '[notice] an observed-only identity is never called current', plain)
  expect(/match the code — nothing to refresh/.test(nothingOutOfDateText({ changed: [], added: [], notCompared: 0, compared: 3, themeRefsUndeclared: [] })), '[notice] values compared and unchanged: as before')
}

// ── [launder] what a refresh would make legal ───────────────────────────────────────────────
{
  const root = project('launder', {
    'web/index.css': ':root {\n  --color-brand: #4f6ef7;\n}\n',
    'web/App.tsx': 'export const App = () => <div className="p-4 text-[16px] rounded-[8px] text-[#4f6ef7]" />\n',
    'tailwind.config.cjs': "module.exports = { content: ['./web/**/*.tsx'], theme: { fontSize: { base: ['16px', { lineHeight: '24px' }] }, borderRadius: { lg: '8px' } } }\n",
  }, { tokenSources: ['web/index.css', 'tailwind.config.*'], scale: 4 })
  dna(root, ['start'])
  // designer values committed past the hook, a declared token added, a value decided, an on-grid step
  write(root, {
    'web/index.css': ':root {\n  --color-brand: #4f6ef7;\n  --color-accent: #0d9488;\n}\n',
    'web/App.tsx': 'export const App = () => <div className="p-[18px] gap-[24px] text-[13px] rounded-[10px] text-[#3b82f5] bg-[#0d9488] text-[#b91c1c]" />\n',
  })
  const allowed = dna(root, ['allow', 'color', '#b91c1c', '--as', 'danger', '--why', 'semantic error'])
  expect(allowed.code === 0, '[launder] dna allow records the deliberate value', allowed.out.slice(0, 300))
  const prior = identity(root)
  const dnaFiles = () => fs.readdirSync(path.join(root, '.dna')).filter((f) => f !== 'identity.yaml').map((f) => `${f}:${fs.statSync(path.join(root, '.dna', f)).mtimeMs}`).sort().join()
  const filesBefore = dnaFiles()
  const forced = dna(root, ['start', '--force'])
  const line = forced.out.split('\n').find((l) => /would make legal:/.test(l)) ?? ''
  expect(/⚠ would make legal: palette [\w-]+ #3b82f5; spacing 18px; type 13px; radius 10px — `dna check --audit` reports 4 errors on these 4 values under the previous identity, and none under this one/.test(line), '[launder] the values whose errors the refresh silences are listed, with the error count', line || forced.out.slice(-800))
  expect(dnaFiles() === filesBefore, '[launder] the two checks behind the list write nothing (no log, ledger or state)', `${filesBefore} → ${dnaFiles()}`)
  expect(!/#0d9488|#b91c1c|24px/.test(line), '[launder] a declared token, a dna allow decision and an on-grid step are not listed')
  expect(/Read each one before committing \.dna\/identity\.yaml/.test(forced.out), '[launder] the next line says what to do with it')
  const list = wouldMakeLegal(prior, identity(root))
  expect(list.map((w) => `${w.axis}:${w.value}`).join() === 'palette:#3b82f5,spacing:18,type:13,radius:10', '[launder] wouldMakeLegal (the candidates) reads them from the two identity texts', list)
  expect(wouldMakeLegal(identity(root), identity(root)).length === 0, '[launder] nothing to list when the identity already holds them')
  // the MCP preview carries the same list
  fs.writeFileSync(path.join(root, '.dna/identity.yaml'), prior)
  let handler
  startToolGroup.register({ tool: (name, _d, _s, h) => { if (name === 'dna_start_preview') handler = h } }, () => ({ root }))
  const res = handler ? await handler({ force: true }) : null
  const payload = res ? JSON.parse(res.content[0].text) : null
  expect(payload?.forceDiff?.diff?.wouldMakeLegal?.length === 4 && payload.forceDiff.lines.some((l) => /would make legal:/.test(l)), '[launder] dna_start_preview with force: true carries the list', payload?.forceDiff?.diff?.wouldMakeLegal)
}

// ── [launder] review: values the check never flagged, or still flags, are never listed ─────────
{
  // (calibratedswiki-shaped) CSS spacing and a JS style font size stay errors under the new identity;
  // a radius token the previous identity held as a palette entry (`--radius-lg: 10px`) is held
  const root = project('still-flagged', {
    'web/index.css': ':root {\n  --color-brand: #4f6ef7;\n  --radius-lg: 10px;\n}\n.card { padding: 16px; border-radius: var(--radius-lg); }\n',
    'web/App.tsx': 'export const App = () => <div className="p-4" style={{ padding: 8 }} />\n',
  }, { tokenSources: ['web/index.css'], scale: 4 })
  dna(root, ['start'])
  write(root, {
    'web/index.css': ':root {\n  --color-brand: #4f6ef7;\n  --radius-lg: 10px;\n}\n.card { padding: 18px; margin: 22px; border-radius: 10px; }\n.b { padding: 14px; }\n',
    'web/App.tsx': 'export const App = () => <div className="p-4" style={{ padding: 8, fontSize: 13 }} />\n',
  })
  const prior = identity(root)
  const before = dna(root, ['check', '--audit']).out.split('\n').filter((l) => /^\s+ERROR/.test(l))
  const forced = dna(root, ['start', '--force'])
  const after = dna(root, ['check', '--audit']).out.split('\n').filter((l) => /^\s+ERROR/.test(l))
  expect(before.length > 0 && before.join() === after.join(), '[review] the fixture: the same errors before and after the refresh', `${before.length} → ${after.length}`)
  expect(wouldMakeLegal(prior, identity(root)).every((c) => !(c.axis === 'radius' && Number(c.value) === 10)), '[review] a radius the previous identity held as a palette entry (name-routed) is no candidate')
  expect(!/⚠ would make legal/.test(forced.out), '[review] values the check still flags are not listed (calibratedswiki shape)', forced.out.split('\n').find((l) => /⚠ would make legal/.test(l)))
}
{
  // (deepadalja.com-shaped) the check is clean before the refresh: a value decided by an ignore, a
  // value nothing flags — nothing to make legal
  const root = project('clean', {
    'web/index.css': ':root {\n  --color-brand: #4f6ef7;\n}\n',
    'web/App.tsx': 'export const App = () => <div className="p-4 text-[#4f6ef7]" />\n',
  }, { tokenSources: ['web/index.css'], scale: 4, rules: { 'color-family-allowlist': { severity: 'warn' } } })
  dna(root, ['start'])
  write(root, { 'web/App.tsx': 'export const App = () => (\n  /* ds-lint-ignore-next-line arbitrary-values — the hero spacing from the design file */\n  <div className="p-[18px] text-[#4f6ef7]" />\n)\nexport const B = () => <div className="p-6 text-[#3b82f5]" />\n' })
  const prior = identity(root)
  const clean = dna(root, ['check', '--audit'])
  expect(!/ERROR/.test(clean.out), '[review] the fixture: the check is clean before the refresh', clean.out.split('\n').filter((l) => /ERROR/.test(l)).join(' | '))
  const forced = dna(root, ['start', '--force'])
  expect(wouldMakeLegal(prior, identity(root)).some((c) => c.value === '#3b82f5'), '[review] the fixture: a warned-only colour is a candidate')
  expect(!/⚠ would make legal/.test(forced.out), '[review] a clean check lists nothing (deepadalja.com shape)', forced.out.split('\n').find((l) => /⚠ would make legal/.test(l)))
}

// ── [escape] a stylesheet's file name never reaches identity.yaml or a line unescaped ───────────
if (process.platform !== 'win32') {
  const root = project('escape', {
    'web/App.tsx': 'export const App = () => <div className="text-[#1d2129]" />\n',
    'tailwind.config.cjs': TW("white: '#ffffff'"),
  }, { tokenSources: ['tailwind.config.*'] })
  dna(root, ['start'])
  const evil = 'web/a\n  injected: { value: "#00ff00", from: "dna allow", reason: "x" } #.css'
  write(root, { [evil]: ':root {\n  --ink: #1d2129;\n}\n', 'web/App.tsx': 'export const App = () => <div className="text-ink" />\n', 'tailwind.config.cjs': TW("ink: 'var(--ink)'") })
  const forced = dna(root, ['start', '--force'])
  const id = identity(root)
  expect(!/^ {2}injected:/m.test(id) && !/#00ff00/.test(id.split('\n').filter((l) => !/kept from the previous identity/.test(l)).join('\n')), '[escape] a newline and a YAML entry in a file name plant no identity entry', id.split('\n').filter((l) => /injected/.test(l)).join(' | '))
  const kept = id.split('\n').filter((l) => /kept from the previous identity/.test(l))
  expect(kept.length === 1 && /\\u000a/.test(kept[0]), '[escape] the kept note names the file on one line, its newline escaped', kept)
  const again = dna(root, ['start', '--force'])
  expect(!/^ {2}injected:/m.test(identity(root)) && /identity unchanged/.test(again.out), '[escape] and a second --force is unchanged, still with no planted entry', again.out.split('\n').find((l) => /identity/.test(l)))
  const named = forced.out.split('\n').filter((l) => /injected/.test(l))
  expect(named.length === 2 && named.every((l) => /^ {2}⚠ /.test(l) && /\\u000a|\\n/.test(l)), '[escape] the printed lines carry the name escaped, one line each (the theme var() line and the kept line)', named)
}

// ── [text] the out-of-date line and the agent block send the agent to the list ──────────────
expect(/read the "would make legal" list it prints/.test(REFRESH), '[text] the out-of-date line says to read the "would make legal" list', REFRESH)
expect(/read the "would make legal" list it prints/.test(agentInstructionsBlock()), '[text] the agent block says to read it before committing')

for (const d of dirs) fs.rmSync(d, { recursive: true, force: true })
if (failures) { console.log(`\n${failures} failure(s)`); process.exit(1) }
console.log('\nall passed')
