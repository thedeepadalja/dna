#!/usr/bin/env node
/**
 * Issue #469 — Tailwind 4 `@theme` colours: `--color-x` is the class stem `x`.
 *
 *   1. the mapping: `--color-x` inside `@theme` / `@theme inline` / `@theme static` is read as the
 *      class stem `x` (`bg-x` reads back as the token `color-x`); `--color-x` in `:root`, and the
 *      other theme namespaces (`--spacing-*`, `--radius-*`), are not;
 *   2. `--fix`: a lone theme colour and the shadcn chain `:root { --x }` + `@theme inline
 *      { --color-x: var(--x) }` (ONE holder) are written `bg-x`; a `.dark` value of `--x` is still
 *      "more than one value"; a stem that is a built-in colour or another token's name is refused
 *      by name; every class is the exact one the project's Tailwind makes (a stub Tailwind 4 that
 *      lists its classes, and a real Tailwind 4 install when the npm cache has one);
 *   3. `prefer-token-class` names the class (`its class: bg-x`) once Tailwind confirms it, with the
 *      finding's `value` unchanged, and `tokenClass` on the MCP finding;
 *   4. byte identity: a Tailwind 3 project, and a Tailwind 4 project without `@theme` colours,
 *      print exactly what dna printed before (the expected text was produced by dev 15fe7605).
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { runLint, buildModel, classifyClass, runDoctor } from '../core/index.mjs'
import { runUtilityChecks } from '../core/utility-classes.mjs'
import { stemUseProblem } from '../core/fix.mjs'
import { checkToolGroup } from '../mcp/tools/check-tools.mjs'
import { setEngine } from '../core/engine.mjs'
// #694: learned is the default engine now; this test is about the old engine's behaviour, so it pins it
setEngine('old')

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'dna.mjs')
let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
const tmps = []
function project(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-tw4-theme-'))
  tmps.push(root)
  for (const [f, c] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), c) }
  return root
}
const dna = (root, args) => spawnSync(process.execPath, [BIN, ...args], { cwd: root, encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' } })
const read = (root, f) => fs.readFileSync(path.join(root, f), 'utf8')
async function quiet(fn) {
  const log = console.log, err = console.error
  let out = ''
  console.log = (...a) => { out += a.join(' ') + '\n' }
  console.error = (...a) => { out += a.join(' ') + '\n' }
  try { return { ret: await fn(), out } } finally { console.log = log; console.error = err }
}

// ── a stub Tailwind 4: `__unstable__loadDesignSystem` makes CSS for exactly the classes the
// project's `tw-classes.json` maps to their declarations (variants and an opacity modifier
// included), and for an arbitrary colour class (`bg-[#hex]` → background-color: #hex) ──
const TW4_STUB = {
  'node_modules/tailwindcss/package.json': JSON.stringify({ name: 'tailwindcss', version: '4.1.0', main: 'dist/lib.js' }),
  'node_modules/tailwindcss/dist/lib.js': `const fs = require('fs'), path = require('path')
const ARB_PROP = { bg: 'background-color', text: 'color', border: 'border-color', decoration: 'text-decoration-color', outline: 'outline-color', ring: '--tw-ring-color', shadow: '--tw-shadow-color' }
const arbitrary = (c) => { const m = /^(?:[a-z-]+:)*(bg|text|border|decoration|outline|ring|shadow)-\\[(#[0-9a-fA-F]{3,8})\\](?:\\/(\\d+))?$/.exec(c); return m ? ARB_PROP[m[1]] + ': ' + (m[3] ? 'color-mix(in oklab, ' + m[2] + ' ' + m[3] + '%, transparent)' : m[2]) : null }
exports.__unstable__loadDesignSystem = async () => {
  const all = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'tw-classes.json'), 'utf8'))
  const css = (c) => { const d = Object.hasOwn(all, c) ? all[c] : arbitrary(c); return d == null ? null : '.x { ' + d + '; }' }
  return { getClassList: () => Object.keys(all).map((c) => [c, {}]), candidatesToCss: (cs) => cs.map(css), getClassOrder: (cs) => cs.map((c) => [c, 0n]) }
}
`,
}
const PKG = JSON.stringify({ name: 'fixture', private: true, devDependencies: { tailwindcss: '*' } })
const TW = ['tailwind', 'config', 'js'].join('.') // the fixture's theme config file name
const CONFIG = JSON.stringify({ engine: 'old', includePaths: ['app'], tokenSources: ['app/app.css'], rules: { 'unknown-utility': { severity: 'off' }, 'contradicting-utilities': { severity: 'off' } } })
const entry = (n, v, extra = '') => `  ${n}: { value: "${v}",${extra} from: code, at: 2026-10-25 }`
const CSS = [
  '@import "tailwindcss";',
  ':root { --brand: #2f79da; --flip: #222222; --solo: #555555; }',
  '.dark { --flip: #eeeeee; }',
  '@theme inline { --color-brand: var(--brand); --color-flip: var(--flip); }',
  '@theme { --color-plant: #7c3aed; --color-red-500: #ff0000; --color-solo: #121212; --color-nomade: #0a0a0a; }',
  '',
].join('\n')
const IDENTITY = [
  'palette:',
  entry('brand', '#2f79da'),
  entry('color-brand', 'var(--brand)', ' resolves: "#2f79da",'),
  entry('color-flip', 'var(--flip)', ' resolves: "#eeeeee",'),
  entry('color-nomade', '#0a0a0a'),
  entry('color-plant', '#7c3aed'),
  entry('color-red-500', '#ff0000'),
  entry('color-solo', '#121212'),
  entry('flip', '#eeeeee'),
  entry('solo', '#555555'),
  'scales:',
  '  spacing: { value: "4", from: code, at: 2026-10-25 }',
  '',
].join('\n')
const APP = 'export const App = () => <div className="bg-[#2f79da] hover:text-[#2f79da]/50 border-[#7c3aed] bg-[#eeeeee] bg-[#ff0000] bg-[#555555] text-[#121212] bg-[#0a0a0a]" />\n'
const CLASSES = {
  'bg-brand': 'background-color: var(--brand)', 'text-brand': 'color: var(--brand)', 'hover:text-brand/50': 'color: color-mix(in oklab, var(--brand) 50%, transparent)',
  'border-plant': 'border-color: var(--color-plant)', 'bg-flip': 'background-color: var(--flip)', 'bg-solo': 'background-color: var(--color-solo)', 'text-solo': 'color: var(--color-solo)',
}
const tw4Project = (extra = {}) => ({ 'package.json': PKG, ...TW4_STUB, 'ds-lint.config.json': CONFIG, 'app/app.css': CSS, '.dna/identity.yaml': IDENTITY, 'app/App.tsx': APP, 'tw-classes.json': JSON.stringify(CLASSES), ...extra })

console.log('\nTailwind 4 @theme colours (#469): --color-x is the class stem x')

// ── 1. the mapping ─────────────────────────────────────────────────────────────
{
  const root = project({
    'app/app.css': '@import "tailwindcss";\n:root { --brand: #2f79da; --color-rooted: #333333; }\n@theme inline { --color-brand: var(--brand); }\n@theme { --color-plant: #7c3aed; --spacing-gutter: 12px; --radius-card: 8px; }\n@theme static { --color-static-one: #444444; }\n@media (min-width: 1px) { :root { --color-nested: #555555; } }\n@layer base { @theme { --color-layered: #666666; } }\n@media (min-width: 1px) { @theme { --color-mediaed: #777777; } }\n@theme { .inner { --color-in-rule: #888888; } }\n',
  })
  const model = await buildModel({ tokenSources: ['app/app.css'] }, root)
  const stems = Object.fromEntries(model.themeColorStems)
  expect(stems['color-brand'] === 'brand' && stems['color-plant'] === 'plant' && stems['color-static-one'] === 'static-one', `@theme, @theme inline and @theme static colours map to their stems (got ${JSON.stringify(stems)})`)
  expect(!('color-rooted' in stems) && !('color-nested' in stems), '--color-x outside @theme (in :root, under @media) is not a theme colour')
  expect(!('color-layered' in stems) && !('color-mediaed' in stems) && !('color-in-rule' in stems), 'an @theme nested in @layer or @media is not mapped (Tailwind 4 accepts it; dna reads only a top-level @theme), nor a --color-x inside a rule within @theme')
  expect(![...model.themeColorStems.keys()].some((n) => /^(spacing|radius)-/.test(n)), 'the other theme namespaces (--spacing-*, --radius-*) are not mapped')
  expect(model.varDefs.has('color-plant') && !model.varDefs.has('plant'), 'the token keeps its name: color-plant is the custom property, plant is only its class stem')
  const cls = (c) => classifyClass(c, model, { file: 'app/A.tsx', line: 1 })
  expect(cls('bg-plant')?.token === 'color-plant' && cls('bg-plant').isToken, 'bg-plant reads back as the token color-plant')
  expect(cls('hover:text-brand/50')?.token === 'color-brand', 'hover:text-brand/50 reads back as color-brand (Tailwind 4 makes bg-brand from --color-brand, not from --brand)')
  expect(cls('bg-color-plant')?.token === 'color-plant', 'bg-color-plant is read as before (the token name), unchanged')
  expect(cls('bg-rooted') == null, 'bg-rooted is no token: --color-rooted is not in @theme')
}

// ── 2 + 3. --fix and the class prefer-token-class names (stub Tailwind 4) ────────
{
  const root = project(tw4Project())
  const { ret } = await quiet(() => runLint({ root, audit: true, fixes: true }))
  const plan = ret.fixPlan
  const edit = (from, to) => plan.edits.some((e) => e.file === 'app/App.tsx' && e.from === from && e.to === to)
  expect(edit('bg-[#2f79da]', 'bg-brand'), 'the chain :root --brand + @theme inline --color-brand: var(--brand) is ONE holder: bg-[#2f79da] → bg-brand')
  expect(edit('hover:text-[#2f79da]/50', 'hover:text-brand/50'), 'variants and the opacity modifier are kept: hover:text-[#2f79da]/50 → hover:text-brand/50')
  expect(edit('border-[#7c3aed]', 'border-plant'), 'a lone @theme colour: border-[#7c3aed] → border-plant (not border-color-plant)')
  expect(plan.edits.length === 3, `exactly those 3 rewrites (got ${plan.edits.map((e) => `${e.from} → ${e.to}`).join(', ')})`)
  const nf = (raw) => plan.notFixed.find((n) => n.raw === raw)
  expect(nf('bg-[#eeeeee]')?.reason === 'other-values' && /--flip is "#222222" at app\/app\.css:2, under :root/.test(nf('bg-[#eeeeee]').detail), `a chain whose --x has another value (.dark) is still "more than one value" (got ${nf('bg-[#eeeeee]')?.reason}: ${nf('bg-[#eeeeee]')?.detail})`)
  expect(nf('bg-[#ff0000]')?.reason === 'stem-collision' && /--color-red-500 makes the class stem "red-500", which is also a Tailwind built-in colour \(red\)/.test(nf('bg-[#ff0000]').detail), 'a stem that is a built-in colour (red-500) is refused and named')
  expect(nf('text-[#121212]')?.reason === 'stem-collision' && /also the name of the token "solo"/.test(nf('text-[#121212]').detail) && /--color-solo is not var\(--solo\)/.test(nf('text-[#121212]').detail), 'a stem that is another token\'s name (solo) is refused and named')
  expect(nf('bg-[#555555]')?.reason === 'stem-collision' && /your Tailwind 4 theme colour --color-solo/.test(nf('bg-[#555555]').detail), 'a plain token (--solo) whose class bg-solo is another theme colour is refused and named')
  expect(nf('bg-[#0a0a0a]')?.reason === 'not-a-class' && /makes no CSS for bg-nomade/.test(nf('bg-[#0a0a0a]').detail), 'a theme colour whose class the project\'s Tailwind does not make is not written')
  // prefer-token-class names the class; its `value` is as it was
  const w = (raw) => ret.warnings.find((f) => f.rule === 'prefer-token-class' && f.value.startsWith(`${raw} →`))
  expect(w('bg-[#2f79da]')?.value === 'bg-[#2f79da] → use one of your palette tokens ("brand", "color-brand") instead of the arbitrary class', 'the finding\'s value is unchanged (data: the identity names stay)')
  expect(w('bg-[#2f79da]')?.tokenClass === 'bg-brand' && w('hover:text-[#2f79da]')?.tokenClass === 'text-brand' && w('border-[#7c3aed]')?.tokenClass === 'border-plant', 'tokenClass names the confirmed class (bg-brand, text-brand, border-plant)')
  expect(w('bg-[#0a0a0a]') && w('bg-[#0a0a0a]').tokenClass === undefined, 'no tokenClass for a class Tailwind does not make')
  const cli = dna(root, ['check', '--record', '--audit', '--only=lint']).stdout
  const line = (raw) => cli.split('\n').find((l) => l.includes(`prefer-token-class`) && l.includes(` ${raw} →`)) ?? ''
  expect(line('bg-[#2f79da]').endsWith('instead of the arbitrary class (one token, --color-brand is var(--brand); its class: bg-brand)'), `the printed chain line names it as one token and its class (got: ${line('bg-[#2f79da]').trim()})`)
  expect(line('border-[#7c3aed]').endsWith('use your "color-plant" palette token instead of the arbitrary class (its class: border-plant)'), 'the printed lone-colour line names its class')
  expect(line('bg-[#0a0a0a]').endsWith('(no class named: your Tailwind makes no CSS for bg-nomade)'), 'a class Tailwind does not make is said, not named')
  expect(/\(no class named: --color-red-500 makes the class stem "red-500", which is also a Tailwind built-in colour \(red\)/.test(line('bg-[#ff0000]')), 'a collision is said on the line')
  // MCP: the same findings, with tokenClass
  let handler
  checkToolGroup.register({ tool: (name, _d, _s, h) => { if (name === 'dna_check') handler = h } }, () => ({ root }))
  const res = await quiet(() => handler({ audit: true }))
  const body = JSON.parse(res.ret.content[0].text)
  const mf = (body.findings?.warnings ?? body.findings ?? []).find?.((f) => f.rule === 'prefer-token-class' && f.value.startsWith('border-[#7c3aed] →'))
  expect(mf?.tokenClass === 'border-plant', `the MCP finding carries tokenClass (got ${JSON.stringify(mf?.tokenClass)})`)
  // --yes writes; the second --fix is a fixed point
  const yes = dna(root, ['check', '--record', '--audit', '--only=lint', '--fix', '--yes'])
  expect(read(root, 'app/App.tsx') === APP.replace('bg-[#2f79da]', 'bg-brand').replace('hover:text-[#2f79da]/50', 'hover:text-brand/50').replace('border-[#7c3aed]', 'border-plant'), `--yes writes exactly the 3 rewrites (exit ${yes.status})`)
  const again = (await quiet(() => runLint({ root, audit: true, fixes: true }))).ret.fixPlan
  expect(again.edits.length === 0, 'the second --fix is a fixed point (bg-brand reads back as the token)')
  const ghosts = dna(root, ['check', '--record', '--audit', '--only=lint']).stdout
  expect(!/ghost-tokens\s+--color-plant/.test(ghosts) && !/ghost-tokens\s+--color-brand/.test(ghosts), 'once written, border-plant and bg-brand count as uses of --color-plant and --color-brand (no ghost-tokens)')
}

// ── the EXACT class: a Tailwind that makes bg-brand but not hover:text-brand/50 ──
{
  const root = project(tw4Project({ 'tw-classes.json': JSON.stringify({ 'bg-brand': CLASSES['bg-brand'], 'border-plant': CLASSES['border-plant'] }) }))
  const plan = (await quiet(() => runLint({ root, audit: true, fixes: true }))).ret.fixPlan
  expect(plan.edits.some((e) => e.to === 'bg-brand') && !plan.edits.some((e) => e.to === 'hover:text-brand/50'), 'bg-brand made does not mean hover:text-brand/50 is: only the exact class Tailwind makes is written')
  expect(plan.notFixed.some((n) => n.raw === 'hover:text-[#2f79da]' && n.reason === 'not-a-class' && /hover:text-brand\/50/.test(n.detail)), 'the opacity-modified class Tailwind does not make is named as not a class')
}

// ── a chain whose @theme link has a fallback is not one holder ──
{
  const root = project(tw4Project({ 'app/app.css': CSS.replace('--color-brand: var(--brand);', '--color-brand: var(--brand, #2f79da);') }))
  const plan = (await quiet(() => runLint({ root, audit: true, fixes: true }))).ret.fixPlan
  expect(plan.notFixed.some((n) => n.raw === 'bg-[#2f79da]' && n.reason === 'several-holders'), 'var(--brand, #2f79da) is not the link: brand and color-brand stay several holders')
}

// ── #469 review F1 — Tailwind keywords: bg-transparent / fill-current / bg-inherit are never theme colours ──
{
  const root = project(tw4Project({
    'app/app.css': '@import "tailwindcss";\n@theme { --color-transparent: #111111; --color-current: #222222; --color-inherit: #333333; }\n',
    '.dna/identity.yaml': ['palette:', entry('color-transparent', '#111111'), 'scales:', '  spacing: { value: "4", from: code, at: 2026-10-25 }', ''].join('\n'),
    'app/App.tsx': 'export const App = () => <div className="bg-transparent border-transparent fill-current bg-inherit border-[#111111]" />\n',
    'tw-classes.json': JSON.stringify({ 'border-transparent': 'border-color: transparent' }),
  }))
  const model = await buildModel(JSON.parse(CONFIG), root)
  const cls = (c) => classifyClass(c, model, { file: 'app/App.tsx', line: 1 })
  expect(cls('bg-transparent')?.token === 'transparent' && cls('fill-current')?.token === 'current' && cls('bg-inherit')?.token === 'inherit', `bg-transparent, fill-current and bg-inherit read as the keywords, not as --color-transparent / --color-current / --color-inherit (got ${cls('bg-transparent')?.token}, ${cls('fill-current')?.token}, ${cls('bg-inherit')?.token})`)
  const { ret } = await quiet(() => runLint({ root, audit: true, fixes: true }))
  const ghosts = ret.warnings.filter((w) => w.rule === 'ghost-tokens').map((w) => w.value)
  expect(['--color-transparent', '--color-current', '--color-inherit'].every((g) => ghosts.includes(g)), `--color-transparent, --color-current and --color-inherit stay ghost tokens: the keyword classes do not use them (got ${ghosts.join(', ')})`)
  const nf = ret.fixPlan.notFixed.find((n) => n.raw === 'border-[#111111]')
  expect(nf?.reason === 'stem-collision' && /which is a Tailwind keyword: bg-transparent is always transparent, never var\(--color-transparent\)/.test(nf.detail) && !/the token "transparent"/.test(nf.detail), `a theme colour whose stem is a keyword is refused as a Tailwind keyword (got ${nf?.reason}: ${nf?.detail})`)
}

// ── #469 review F3 — `--color-x: hsl(var(--x))` wraps --x: value not read, not a collision ──
{
  const root = project(tw4Project({
    'app/app.css': '@import "tailwindcss";\n:root { --hs: 210 40% 50%; }\n@theme inline { --color-hs: hsl(var(--hs)); }\n',
    '.dna/identity.yaml': ['palette:', entry('color-hs', 'hsl(var(--hs))', ' resolves: "hsl(210 40% 50%)",'), 'scales:', '  spacing: { value: "4", from: code, at: 2026-10-25 }', ''].join('\n'),
    'app/App.tsx': 'export const App = () => <div className="bg-[hsl(210_40%_50%)]" />\n',
  }))
  const plan = (await quiet(() => runLint({ root, audit: true, fixes: true }))).ret.fixPlan
  const nf = plan.notFixed.find((n) => n.raw === 'bg-[hsl(210_40%_50%)]')
  expect(nf?.reason === 'value-not-read' && /--color-hs is "hsl\(var\(--hs\)\)" at app\/app\.css:3, under @theme inline: it wraps var\(--hs\)/.test(nf.detail), `hsl(var(--hs)) in @theme is a value not read, named with where it is (got ${nf?.reason}: ${nf?.detail})`)
}

// ── #469 review F5 — a chain with one member kept by hand is refused ──
{
  const root = project(tw4Project({ '.dna/identity.yaml': IDENTITY.replace('  brand: { value: "#2f79da", from: code, at: 2026-10-25 }', '  brand: { value: "#2f79da", from: figma, at: 2026-10-25 }') }))
  const plan = (await quiet(() => runLint({ root, audit: true, fixes: true }))).ret.fixPlan
  const nf = plan.notFixed.find((n) => n.raw === 'bg-[#2f79da]')
  expect(nf?.reason === 'kept-by-hand' && /"brand" is from: figma/.test(nf.detail) && !plan.edits.some((e) => e.to === 'bg-brand'), `a chain whose --brand entry is from: figma is kept by hand — every member is checked (got ${nf?.reason})`)
}

// ── #469 review F2 — one run asks Tailwind once: a Tailwind that never answers is waited for once ──
{
  const HANG = {
    'node_modules/tailwindcss/package.json': JSON.stringify({ name: 'tailwindcss', version: '4.1.0', main: 'dist/lib.js' }),
    'node_modules/tailwindcss/dist/lib.js': "const fs = require('fs'), path = require('path')\nexports.__unstable__loadDesignSystem = () => { fs.appendFileSync(path.join(process.cwd(), 'asked.log'), 'asked\\n'); return new Promise(() => { setInterval(() => {}, 1000) }) }\n",
  }
  for (const [label, rules] of [['with the utility rules on', {}], ['with the utility rules off', { 'unknown-utility': { severity: 'off' }, 'contradicting-utilities': { severity: 'off' } }]]) {
    const root = project(tw4Project({ ...HANG, 'ds-lint.config.json': JSON.stringify({ engine: 'old', includePaths: ['app'], tokenSources: ['app/app.css'], rules }), 'app/App.tsx': 'export const App = () => <div className="bg-[#2f79da] border-[#7c3aed] text-heding p-2 p-4" />\n' }))
    const started = Date.now()
    const { ret } = await quiet(() => runLint({ root, audit: true, fixes: true, limits: { utilityTimeoutMs: 1500 } }))
    const took = Date.now() - started
    const asks = fs.existsSync(path.join(root, 'asked.log')) ? read(root, 'asked.log').split('\n').filter(Boolean).length : 0
    expect(asks === 1, `${label}: Tailwind is asked once for the utility checks, the hint and --fix together (asked ${asks}×, ${took}ms)`)
    const notAsked = ret.fixPlan.notFixed.filter((n) => n.reason === 'tailwind-not-asked')
    expect(notAsked.length === 2 && notAsked.every((n) => /tailwind-timeout/.test(n.detail)), `${label}: both class rewrites are named as Tailwind not asked (tailwind-timeout)`)
  }
}

// ── 2 (real). a real Tailwind 4 install: what it makes, and the CSS the written classes compile to ──
function installOffline(dir, specs) {
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'package.json'), PKG)
  const npm = process.env.npm_execpath && fs.existsSync(process.env.npm_execpath) ? [process.execPath, [process.env.npm_execpath]] : [process.platform === 'win32' ? 'npm.cmd' : 'npm', []]
  // #524 (m): under `npm publish --dry-run` npm_config_dry_run=true reaches this child, and a dry-run install installs nothing
  const fixtureInstallEnv = () => { const e = { ...process.env }; for (const k of Object.keys(e)) if (k.toLowerCase() === 'npm_config_dry_run') delete e[k]; return e }
  const r = spawnSync(npm[0], [...npm[1], 'install', '--offline', '--no-audit', '--no-fund', '--ignore-scripts', '--no-package-lock', '--loglevel=error', ...specs], { cwd: dir, encoding: 'utf8', timeout: 90_000, env: fixtureInstallEnv() })
  if (r.error || r.status !== 0) return (r.error?.message ?? r.stderr ?? '').split('\n').map((l) => l.trim()).find(Boolean) || `exit ${r.status}`
  return null
}
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-tw4-theme-real-'))
  tmps.push(dir)
  const problem = installOffline(dir, ['tailwindcss@4.1.11'])
  if (problem) console.log(`  - skipped: real Tailwind 4 — not installable offline from the npm cache (${problem})`)
  else {
    const app = 'export const App = () => <div className="bg-[#2f79da] hover:text-[#2f79da]/50 border-[#7c3aed] nope:bg-[#2f79da] bg-[#0a0a0a]" />\n'
    for (const [f, c] of Object.entries({ 'ds-lint.config.json': CONFIG, 'app/app.css': CSS, '.dna/identity.yaml': IDENTITY, 'app/App.tsx': app })) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), c) }
    const plan = (await quiet(() => runLint({ root: dir, audit: true, fixes: true }))).ret.fixPlan
    const to = plan.edits.map((e) => e.to)
    expect(JSON.stringify(to) === JSON.stringify(['bg-brand', 'hover:text-brand/50', 'border-plant', 'bg-nomade']), `real Tailwind 4.1: it makes bg-brand, hover:text-brand/50 (a var() colour takes /50), border-plant and bg-nomade — all four written (got ${to.join(', ')})`)
    expect(plan.notFixed.some((n) => n.raw === 'nope:bg-[#2f79da]' && n.reason === 'not-a-class' && /nope:bg-brand/.test(n.detail)), 'real Tailwind 4.1: a class with a variant it does not know (nope:bg-brand) is not one it makes, and is not written')
    dna(dir, ['check', '--record', '--audit', '--only=lint', '--fix', '--yes'])
    const written = read(dir, 'app/App.tsx')
    expect(written.includes('className="bg-brand hover:text-brand/50 border-plant nope:bg-[#2f79da] bg-nomade"'), 'real Tailwind 4.1: --yes wrote the four classes it makes')
    // compile the written classes with the project's own Tailwind 4
    const req = createRequire(path.join(dir, 'x.js'))
    const twDir = path.dirname(req.resolve('tailwindcss/package.json'))
    const { compile } = req(path.join(twDir, 'dist/lib.js'))
    const loadStylesheet = async (id, base) => { const p = id === 'tailwindcss' ? path.join(twDir, 'index.css') : path.resolve(base, id); return { path: p, base: path.dirname(p), content: fs.readFileSync(p, 'utf8') } }
    const css = (await compile(CSS, { base: path.join(dir, 'app'), loadStylesheet })).build(['bg-brand', 'hover:text-brand/50', 'border-plant', 'bg-nomade'])
    expect(/\.bg-brand\s*\{\s*background-color:\s*var\(--brand\)/.test(css), 'compiled: .bg-brand { background-color: var(--brand) } — the chain\'s own custom property')
    expect(/\.hover\\:text-brand\\\/50[\s\S]*color-mix\(in oklab, var\(--brand\) 50%, transparent\)/.test(css), 'compiled: hover:text-brand/50 is color-mix(in oklab, var(--brand) 50%, transparent)')
    expect(/\.border-plant\s*\{\s*border-color:\s*var\(--color-plant\)/.test(css) && /\.bg-nomade\s*\{\s*background-color:\s*var\(--color-nomade\)/.test(css), 'compiled: .border-plant and .bg-nomade use var(--color-plant) and var(--color-nomade), the @theme variables')
  }
}

// ── #469 review F7 — the class must MEAN the colour: a colour named like another utility's value ──
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-tw4-theme-means-'))
  tmps.push(dir)
  const problem = installOffline(dir, ['tailwindcss@4.1.11'])
  if (problem) console.log(`  - skipped: real Tailwind 4 (class meaning) — not installable offline from the npm cache (${problem})`)
  else {
    const files = {
      'ds-lint.config.json': CONFIG,
      'app/app.css': '@import "tailwindcss";\n@theme { --color-sm: #234567; --color-2: #123456; --color-dashed: #789abc; --color-plant: #7c3aed; }\n',
      '.dna/identity.yaml': ['palette:', entry('color-2', '#123456'), entry('color-dashed', '#789abc'), entry('color-plant', '#7c3aed'), entry('color-sm', '#234567'), 'scales:', '  spacing: { value: "4", from: code, at: 2026-10-25 }', ''].join('\n'),
      'app/App.tsx': 'export const App = () => <div className="shadow-[#234567] decoration-[#123456] border-[#789abc] shadow-[#7c3aed]" />\n',
    }
    for (const [f, c] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), c) }
    const { ret } = await quiet(() => runLint({ root: dir, audit: true, fixes: true }))
    const plan = ret.fixPlan
    const nf = (raw) => plan.notFixed.find((n) => n.raw === raw)
    expect(nf('shadow-[#234567]')?.reason === 'not-this-colour' && /your Tailwind makes shadow-sm as .*box-shadow/.test(nf('shadow-[#234567]').detail), `real Tailwind 4.1: shadow-[#234567] is not rewritten to shadow-sm, a shadow size (got ${nf('shadow-[#234567]')?.reason}: ${nf('shadow-[#234567]')?.detail})`)
    expect(nf('decoration-[#123456]')?.reason === 'not-this-colour' && /text-decoration-thickness/.test(nf('decoration-[#123456]').detail), 'real Tailwind 4.1: decoration-[#123456] is not rewritten to decoration-2, a thickness')
    expect(nf('border-[#789abc]')?.reason === 'not-this-colour' && /border-style: dashed/.test(nf('border-[#789abc]').detail), 'real Tailwind 4.1: border-[#789abc] is not rewritten to border-dashed, which adds a border style')
    const to = plan.edits.map((e) => `${e.from} → ${e.to}`)
    expect(JSON.stringify(to) === JSON.stringify(['shadow-[#7c3aed] → shadow-plant']), `real Tailwind 4.1: shadow-plant, whose CSS is the shadow colour var(--color-plant), is still written (got ${to.join(', ')})`)
    const hint = (raw) => ret.warnings.find((w) => w.rule === 'prefer-token-class' && w.value.startsWith(`${raw} →`))
    expect(hint('shadow-[#234567]') && hint('shadow-[#234567]').tokenClass === undefined && hint('shadow-[#7c3aed]')?.tokenClass === 'shadow-plant', 'the prefer-token-class hint names shadow-plant, and no class that is not this colour (shadow-sm)')
  }
}
// ── #480 — real Tailwind 4: which stem classes are uses of a theme colour (ghost-tokens) ──
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-tw4-theme-stems-'))
  tmps.push(dir)
  const problem = installOffline(dir, ['tailwindcss@4.1.11'])
  if (problem) console.log(`  - skipped: real Tailwind 4 (stem uses) — not installable offline from the npm cache (${problem})`)
  else {
    const files = {
      'ds-lint.config.json': CONFIG,
      'app/app.css': '@import "tailwindcss";\n@theme { --color-md: #234567; --color-2: #123456; --color-dashed: #789abc; --color-plant: #7c3aed; }\n',
      '.dna/identity.yaml': ['palette:', entry('color-plant', '#7c3aed'), 'scales:', '  spacing: { value: "4", from: code, at: 2026-10-25 }', ''].join('\n'),
      'app/App.tsx': 'export const App = () => <div className="shadow-md decoration-2 ring-2 border-dashed hover:bg-plant/50" />\n',
    }
    for (const [f, c] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), c) }
    const { ret } = await quiet(() => runLint({ root: dir, audit: true }))
    const ghosts = ret.warnings.filter((w) => w.rule === 'ghost-tokens').map((w) => w.value)
    expect(JSON.stringify(ghosts) === JSON.stringify(['--color-md']), `real Tailwind 4.1: --color-md is a ghost (shadow-md is a shadow size); ring-2 and border-dashed, which Tailwind makes from --color-2 and --color-dashed, and hover:bg-plant/50 are uses (got ${JSON.stringify(ghosts)})`)
  }
}
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-tw3-means-'))
  tmps.push(dir)
  const problem = installOffline(dir, ['tailwindcss@3.4.17'])
  if (problem) console.log(`  - skipped: real Tailwind 3 (class meaning) — not installable offline from the npm cache (${problem})`)
  else {
    const files = {
      'ds-lint.config.json': JSON.stringify({ engine: 'old', includePaths: ['app'], tokenSources: ['app/app.css', TW], rules: { 'unknown-utility': { severity: 'off' }, 'contradicting-utilities': { severity: 'off' } } }),
      [TW]: "module.exports = { content: ['./app/**/*.tsx'], theme: { extend: { colors: { sm: 'var(--sm)', dashed: 'var(--dashed)', two: 'var(--two)', info: '#2f79da' } } } }\n",
      'app/app.css': '@tailwind utilities;\n:root { --sm: #234567; --dashed: #789abc; --two: #123456; --info: #2f79da; }\n',
      '.dna/identity.yaml': ['palette:', entry('dashed', '#789abc'), entry('info', '#2f79da'), entry('sm', '#234567'), entry('two', '#123456'), 'scales:', '  spacing: { value: "4", from: code, at: 2026-10-25 }', ''].join('\n'),
      'app/App.tsx': 'export const App = () => <div className="shadow-[#234567] border-[#789abc] decoration-[#123456] bg-[#2f79da] hover:text-[#2f79da]/50" />\n',
    }
    for (const [f, c] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), c) }
    const plan = (await quiet(() => runLint({ root: dir, audit: true, fixes: true }))).ret.fixPlan
    const reason = (raw) => plan.notFixed.find((n) => n.raw === raw)?.reason
    expect(reason('shadow-[#234567]') === 'not-this-colour' && reason('border-[#789abc]') === 'not-this-colour', `real Tailwind 3.4: shadow-sm and border-dashed (config colours sm, dashed) are not this colour (got ${reason('shadow-[#234567]')}, ${reason('border-[#789abc]')})`)
    const to = plan.edits.map((e) => `${e.from} → ${e.to}`)
    expect(to.includes('decoration-[#123456] → decoration-two') && to.includes('bg-[#2f79da] → bg-info') && to.includes('hover:text-[#2f79da]/50 → hover:text-info/50'), `real Tailwind 3.4: decoration-two (var(--two)), bg-info and hover:text-info/50 (the same CSS as the arbitrary class) are still written (got ${to.join(', ')})`)
  }
}

// ── #480 item 1 — a class read as a theme colour through its stem is a use only when Tailwind's
// CSS for it reads the colour (`shadow-md` is a shadow size whatever `--color-md` holds) ──
const STEM_CSS = '@import "tailwindcss";\n@theme { --color-md: #345678; --color-2: #456789; --color-plant: #7c3aed; --color-nomade: #0a0a0b; }\n@theme inline { --color-ink: #101010; }\n@theme reference { --color-ref: #222223; }\n'
const STEM_IDENTITY = ['palette:', entry('color-plant', '#7c3aed'), 'scales:', '  spacing: { value: "4", from: code, at: 2026-10-25 }', ''].join('\n')
const STEM_APP = 'export const App = () => <div className="shadow-md hover:shadow-md ring-2 hover:bg-plant/50 bg-nomade text-ink bg-ref" />\n'
const STEM_CLASSES = {
  'shadow-md': '--tw-shadow: 0 4px 6px -1px var(--tw-shadow-color, rgb(0 0 0 / 0.1)); box-shadow: var(--tw-shadow)', 'hover:shadow-md': 'box-shadow: var(--tw-shadow)',
  'ring-2': '--tw-ring-color: var(--color-2)', 'hover:bg-plant': 'background-color: var(--color-plant)', 'text-ink': 'color: #101010', 'bg-ref': 'background-color: var(--color-ref, #222223)',
}
const ghostLines = (out) => out.split('\n').filter((l) => l.includes('ghost-tokens')).map((l) => l.trim())
const withRules = (rules) => JSON.stringify({ ...JSON.parse(CONFIG), rules: { ...JSON.parse(CONFIG).rules, ...rules } })
{
  const root = project(tw4Project({ 'app/app.css': STEM_CSS, '.dna/identity.yaml': STEM_IDENTITY, 'app/App.tsx': STEM_APP, 'tw-classes.json': JSON.stringify(STEM_CLASSES) }))
  const { ret } = await quiet(() => runLint({ root, audit: true }))
  const ghosts = ret.warnings.filter((w) => w.rule === 'ghost-tokens').map((w) => w.value)
  expect(ghosts.includes('--color-md'), `#480: --color-md is a ghost — shadow-md (Tailwind makes it a shadow size) is no use of it (got ${ghosts.join(', ')})`)
  expect(!ghosts.includes('--color-2') && !ghosts.includes('--color-plant') && !ghosts.includes('--color-ink') && !ghosts.includes('--color-ref'), '#480: ring-2, hover:bg-plant/50, text-ink (@theme inline: the value in place) and bg-ref (var() with a fallback) read the colour — uses')
  expect(ghosts.includes('--color-nomade'), '#480: a stem class Tailwind makes no CSS for (bg-nomade) is no use')
  const lines = ghostLines(dna(root, ['check', '--record', '--audit', '--only=lint']).stdout)
  expect(lines.includes('warn   ghost-tokens         --color-md (shadow-md, hover:shadow-md are not uses: your Tailwind makes shadow-md set --tw-shadow, box-shadow, none of them from var(--color-md))'), `#480: the ghost line says why the classes are not uses (got ${JSON.stringify(lines)})`)
  expect(lines.includes('warn   ghost-tokens         --color-nomade (not a use: your Tailwind makes no CSS for bg-nomade)'), '#480: a class Tailwind does not make is said')
  const logged = read(root, '.dna/log.jsonl').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((e) => e.rule === 'ghost-tokens').map((e) => e.value)
  expect(logged.includes('--color-md') && logged.every((v) => /^--[\w-]+$/.test(v)), '#480: the finding\'s value (and its log line) is the token name, as before')
  // dna doctor does not ask Tailwind: a size-like stem is not counted, so an allow of --color-md is not stale
  const allowRoot = project(tw4Project({ 'app/app.css': STEM_CSS, '.dna/identity.yaml': STEM_IDENTITY, 'app/App.tsx': STEM_APP, 'tw-classes.json': JSON.stringify(STEM_CLASSES), 'ds-lint.config.json': withRules({ 'ghost-tokens': { severity: 'warn', allow: { 'color-md': 'kept', 'color-plant': 'kept' } } }) }))
  const dec = (await quiet(() => runDoctor({ root: allowRoot }))).ret.checks.find((c) => c.id === 'decisions')
  const stale = (dec?.decisions?.items ?? []).filter((i) => i.kind === 'stale-allow').map((i) => i.token)
  expect(stale.includes('--color-plant') && !stale.includes('--color-md'), `#480: doctor — an allow of --color-plant (bg-plant uses it) is stale, an allow of --color-md (only shadow-md) is not (got ${JSON.stringify(stale)})`)
  expect((dec?.decisions?.notChecked?.allowsNotDecided ?? []).map((a) => a.token).join() === '--color-md', '#480 review: doctor names the --color-md allow as one it cannot decide without Tailwind')
}

// ── #480 review — doctor and check agree on an allow whose token appears only in a size-like
// stem class Tailwind DOES make from the colour (bg-lg with --color-lg): check asks Tailwind (a use,
// no ghost, the allow never applies); doctor does not ask, so it says it cannot decide — never
// "unused, dna check --audit records the allow", which check would never do ──
const LG = () => ({
  'ds-lint.config.json': JSON.stringify({ engine: 'old', includePaths: ['app'], tokenSources: ['app/app.css'], rules: { 'ghost-tokens': { severity: 'warn', allow: { 'color-lg': 'r' } } } }),
  'app/app.css': '@import "tailwindcss";\n@theme { --color-lg: #456780; }\n',
  '.dna/identity.yaml': ['palette:', entry('color-lg', '#456780'), 'scales:', '  spacing: { value: "4", from: code, at: 2026-10-25 }', ''].join('\n'),
  'app/A.tsx': 'export const A = () => <div className="bg-lg" />\n',
})
async function lgChecks(label, root) {
  const { ret } = await quiet(() => runLint({ root, audit: true }))
  expect(!ret.warnings.some((w) => w.rule === 'ghost-tokens'), `${label}: check — bg-lg is made from --color-lg, so it is a use: no ghost (got ${JSON.stringify(ret.warnings.map((w) => w.value))})`)
  const dec = (await quiet(() => runDoctor({ root }))).ret.checks.find((c) => c.id === 'decisions')
  const kinds = (dec?.decisions?.items ?? []).map((i) => `${i.kind} ${i.token}`)
  expect(!kinds.length && dec?.status === 'unknown', `${label}: doctor — the allow is neither stale nor "with no ledger decision" (got ${dec?.status}, ${JSON.stringify(kinds)})`)
  const text = dna(root, ['doctor']).stdout
  expect(text.includes('--color-lg appears only in bg-lg, whose stem "lg" other Tailwind utilities also take; dna doctor does not ask Tailwind, so it cannot tell whether this allow is stale — `dna check --audit` asks Tailwind and decides') && !text.includes('records the allow'), `${label}: doctor names the allow it cannot decide, without the "check records it" advice (got ${text.split('\n').filter((l) => /decisions|color-lg/.test(l)).join(' | ')})`)
}
await lgChecks('#480 review (stub Tailwind 4)', project(tw4Project({ ...LG(), 'tw-classes.json': JSON.stringify({ 'bg-lg': 'background-color: var(--color-lg)' }) })))
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-tw4-theme-lg-'))
  tmps.push(dir)
  const problem = installOffline(dir, ['tailwindcss@4.1.11'])
  if (problem) console.log(`  - skipped: real Tailwind 4 (bg-lg allow) — not installable offline from the npm cache (${problem})`)
  else {
    for (const [f, c] of Object.entries(LG())) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), c) }
    await lgChecks('#480 review (real Tailwind 4.1)', dir)
  }
}

// ── #480 review M5 — the variable is var(--color-md) exactly: it ends at ")", "," or a space ──
{
  const root = project({ 'app/app.css': '@theme { --color-md: #345678; }\n' })
  const model = await buildModel({ tokenSources: ['app/app.css'] }, root)
  const reads = (v) => stemUseProblem(`.x { color: ${v}; }`, 'color-md', model) == null
  expect(reads('var(--color-md)') && reads('var(--color-md, #345678)') && reads('color-mix(in oklab, var(--color-md ) 50%, transparent)'), '#480 review: var(--color-md), with a fallback, and with a space before ) read the colour')
  expect(!reads('var(--color-mdx)') && !reads('var(--color-md-2)'), '#480 review: var(--color-mdx) and var(--color-md-2) are other variables, not this colour')
}

// Tailwind cannot be asked: a size-like stem class is not counted and that is said; any other is counted
{
  const root = project({ 'package.json': PKG, 'ds-lint.config.json': CONFIG, 'app/app.css': STEM_CSS, '.dna/identity.yaml': STEM_IDENTITY, 'app/App.tsx': STEM_APP })
  const lines = ghostLines(dna(root, ['check', '--record', '--audit', '--only=lint']).stdout)
  expect(lines.includes('warn   ghost-tokens         --color-md (shadow-md, hover:shadow-md not counted as uses: Tailwind could not be asked (tailwind-not-installed), and "md" and the like are values other Tailwind utilities take)'), `#480, no Tailwind: shadow-md is not counted, and that is said (got ${JSON.stringify(lines)})`)
  expect(lines.includes('warn   ghost-tokens         --color-2 (ring-2 not counted as a use: Tailwind could not be asked (tailwind-not-installed), and "2" is a value other Tailwind utilities take)'), '#480, no Tailwind: ring-2 is not counted either (a number is size-like), and that is said')
  expect(!lines.some((l) => /--color-(plant|nomade|ink|ref)\b/.test(l)), '#480, no Tailwind: bg-plant, bg-nomade, text-ink and bg-ref are counted, as before')
}

// ── #480 item 2 — a single holder whose theme colour wraps it: value not read ──
{
  const root = project(tw4Project({
    'app/app.css': '@import "tailwindcss";\n:root { --hs: 210 40% 50%; --hx: #2f79db; }\n@theme inline { --color-hs: hsl(var(--hs)); --color-hx: rgb(from var(--hx) r g b); }\n',
    '.dna/identity.yaml': ['palette:', entry('hx', '#2f79db'), 'scales:', '  spacing: { value: "4", from: code, at: 2026-10-25 }', ''].join('\n'),
    'app/App.tsx': 'export const App = () => <div className="bg-[#2f79db]" />\n',
  }))
  const { ret } = await quiet(() => runLint({ root, audit: true, fixes: true }))
  const nf = ret.fixPlan.notFixed.find((n) => n.raw === 'bg-[#2f79db]')
  expect(nf?.reason === 'value-not-read' && /--color-hx is "rgb\(from var\(--hx\) r g b\)" at app\/app\.css:3, under @theme inline: it wraps var\(--hx\) in a function/.test(nf.detail), `#480: one holder (--hx) whose class bg-hx is a theme colour wrapping it — value not read, not a taken name (got ${nf?.reason}: ${nf?.detail})`)
}

// ── #480 item 3 — @theme reference: var(--color-x, <this colour>) is this colour ──
{
  const root = project(tw4Project({
    'app/app.css': '@import "tailwindcss";\n@theme reference { --color-plant: #7c3aed; --color-other: #7c3aee; }\n',
    '.dna/identity.yaml': ['palette:', entry('color-other', '#7c3aee'), entry('color-plant', '#7c3aed'), 'scales:', '  spacing: { value: "4", from: code, at: 2026-10-25 }', ''].join('\n'),
    'app/App.tsx': 'export const App = () => <div className="border-[#7c3aed] bg-[#7c3aee]" />\n',
    'tw-classes.json': JSON.stringify({ 'border-plant': 'border-color: var(--color-plant, #7C3AED)', 'bg-other': 'background-color: var(--color-other, #000000)' }),
  }))
  const { ret } = await quiet(() => runLint({ root, audit: true, fixes: true }))
  expect(ret.fixPlan.edits.some((e) => e.from === 'border-[#7c3aed]' && e.to === 'border-plant'), `#480: var(--color-plant, #7C3AED) is this colour — border-[#7c3aed] → border-plant (got ${JSON.stringify(ret.fixPlan.notFixed.map((n) => `${n.raw}: ${n.reason}`))})`)
  expect(ret.warnings.find((w) => w.rule === 'prefer-token-class' && w.value.startsWith('border-[#7c3aed]'))?.tokenClass === 'border-plant', '#480: the hint names border-plant')
  const nf = ret.fixPlan.notFixed.find((n) => n.raw === 'bg-[#7c3aee]')
  expect(nf?.reason === 'not-this-colour', `#480: a fallback that is another colour is still not this colour (got ${nf?.reason})`)
}

// ── #480 item 4 — the split Tailwind question: entry stylesheets that differ are asked apart;
// a question that failed is not asked again (one wait) ──
{
  const LOGGED = {
    'node_modules/tailwindcss/package.json': JSON.stringify({ name: 'tailwindcss', version: '4.1.0', main: 'dist/lib.js' }),
    'node_modules/tailwindcss/dist/lib.js': `const fs = require('fs'), path = require('path')
exports.__unstable__loadDesignSystem = (css) => {
  fs.appendFileSync(path.join(process.cwd(), 'asked.log'), process.pid + ' ' + css.split('\\n')[1] + '\\n')
  if (fs.existsSync(path.join(process.cwd(), 'hang'))) return new Promise(() => { setInterval(() => {}, 1000) })
  const all = { 'text-heading': 'color: red', 'bg-brand': 'background-color: var(--brand)' }
  return { getClassList: () => Object.keys(all).map((c) => [c, {}]), candidatesToCss: (cs) => cs.map((c) => (Object.hasOwn(all, c) ? '.x { ' + all[c] + '; }' : null)), getClassOrder: (cs) => cs.map((c) => [c, 0n]) }
}
`,
    'app/a.css': '@import "tailwindcss";\n/* a */\n', 'app/b.css': '@import "tailwindcss";\n/* b */\n',
  }
  const ask = async (root, sheets, classSheets) => {
    const model = await buildModel({ tokenSources: [] }, root)
    const started = Date.now()
    const u = await runUtilityChecks({ root, cfg: {}, model, strings: [{ file: 'app/A.tsx', line: 1, tokens: ['text-heding'], merge: null }], defined: { names: new Set(), prefixes: new Set() }, stylesheets: sheets, on: { unknown: true, contradicting: false }, timeoutMs: 1500, classes: ['bg-brand'], classStylesheets: classSheets })
    const log = fs.existsSync(path.join(root, 'asked.log')) ? read(root, 'asked.log').split('\n').filter(Boolean) : []
    return { u, took: Date.now() - started, children: new Set(log.map((l) => l.split(' ')[0])).size, entries: log.map((l) => l.split(' ').slice(1).join(' ')) }
  }
  const same = await ask(project(LOGGED), ['app/a.css'], ['app/a.css'])
  expect(same.children === 1 && same.u.classes?.valid.has('bg-brand') && same.u.findings.length === 1, `#480: the same entry stylesheets — one question answers the utility check and the classes (${same.children} child(ren), ${JSON.stringify(same.entries)})`)
  const apart = await ask(project(LOGGED), ['app/a.css'], ['app/b.css'])
  expect(apart.children === 2 && JSON.stringify(apart.entries) === JSON.stringify(['/* a */', '/* b */']) && apart.u.classes?.valid.has('bg-brand') && !apart.u.classes.problem && apart.u.findings.length === 1, `#480: different entry stylesheets — the classes are asked of their own entry, apart (${apart.children} child(ren), ${JSON.stringify(apart.entries)})`)
  const hung = await ask(project({ ...LOGGED, hang: '' }), ['app/a.css'], ['app/b.css'])
  expect(hung.children === 1 && hung.u.classes?.problem?.reason === 'tailwind-timeout' && hung.u.notRun.some((n) => n.reason === 'tailwind-timeout'), `#480: different entry stylesheets and a Tailwind that never answers — asked once, the classes take that failure (${hung.children} child(ren), ${hung.u.classes?.problem?.reason})`)
  expect(hung.took < 1500 * 2, `#480: one wait after a timeout, not two (${hung.took}ms for a 1500ms limit)`)
}

// ── #480 item 5 (#478) — prefer-semantic: an @theme bridge --color-x: var(--x) takes the tier of --x ──
{
  const root = project(tw4Project({
    'ds-lint.config.json': withRules({ 'prefer-semantic': { severity: 'warn' } }),
    'app/app.css': '@import "tailwindcss";\n:root { --ocean: #0a5f8a; --brand: var(--ocean); --muted: #777778; --note: #111111 /* was var(--muted) */; --sea: 200 50% 40%; }\n@theme { --color-muted: hsl(var(--muted)); }\n@theme inline { --color-ocean: var(--ocean); --color-brand: var(--brand); --color-muted: var(--muted); --color-sea: var(--sea); }\n',
    '.dna/identity.yaml': ['palette:',
      entry('brand', 'var(--ocean)', ' tier: semantic, resolves: "#0a5f8a",'), entry('color-brand', 'var(--brand)', ' tier: semantic, resolves: "#0a5f8a",'),
      entry('color-muted', 'var(--muted)', ' tier: semantic, resolves: "#777778",'), entry('color-ocean', 'var(--ocean)', ' tier: semantic, resolves: "#0a5f8a",'),
      entry('color-sea', '#33668a', ' tier: primitive,'), entry('muted', '#777778', ' tier: primitive,'), entry('ocean', '#0a5f8a', ' tier: primitive,'), 'scales:', '  spacing: { value: "4", from: code, at: 2026-10-25 }', ''].join('\n'),
    'app/App.tsx': 'export const App = () => <div className="bg-ocean text-brand text-muted bg-sea" />\n',
    'app/x.css': '.a { color: var(--muted); border-color: var(--ocean); }\n',
  }))
  const { ret } = await quiet(() => runLint({ root, audit: true }))
  const ps = ret.warnings.filter((w) => w.rule === 'prefer-semantic').map((w) => w.value).sort()
  expect(JSON.stringify(ps) === JSON.stringify(['bg-ocean → use brand', 'bg-sea', 'border-color: var(--ocean) → use brand']), `#478 (and #480 review: a bridge whose --sea has no palette entry keeps its own tier, primitive here; a var(--muted) in a comment refers to nothing): bg-ocean (the bridge of the primitive --ocean) is a primitive use and suggests brand; text-brand, text-muted and var(--muted) (a --muted only its bridge refers to) are not findings (got ${JSON.stringify(ps)})`)
}

// ── 4. byte identity: projects the change must not affect (expected text from dev 15fe7605) ──
const TW3_STUB = {
  'node_modules/tailwindcss/package.json': JSON.stringify({ name: 'tailwindcss', version: '3.4.0' }),
  'node_modules/tailwindcss/resolveConfig.js': 'module.exports = (c) => c\n',
  'node_modules/tailwindcss/lib/lib/load-config.js': 'exports.loadConfig = (p) => require(p)\n',
  'node_modules/tailwindcss/lib/lib/setupContextUtils.js': `exports.createContext = (config) => {
  const all = { ...(config.extraClasses || {}) }
  return { all, getClassList: () => Object.keys(all), getClassOrder: (cs) => cs.map((c) => [c, 0n]) }
}
`,
  'node_modules/tailwindcss/lib/lib/generateRules.js': `const ARB_PROP = { bg: 'background-color', text: 'color', border: 'border-color', decoration: 'text-decoration-color', outline: 'outline-color', ring: '--tw-ring-color', shadow: '--tw-shadow-color' }
const arbitrary = (c) => { const m = /^(?:[a-z-]+:)*(bg|text|border|decoration|outline|ring|shadow)-\\[(#[0-9a-fA-F]{3,8})\\](?:\\/(\\d+))?$/.exec(c); return m ? ARB_PROP[m[1]] + ': ' + (m[3] ? 'color-mix(in oklab, ' + m[2] + ' ' + m[3] + '%, transparent)' : m[2]) : null }
exports.generateRules = (set, ctx) => { const out = []; for (const c of set) { const css = Object.hasOwn(ctx.all, c) ? ctx.all[c] : arbitrary(c); if (css) out.push([{}, { toString: () => '.x { ' + css + ' }' }]) } return out }
`,
}
const SAME_IDENTITY = ['palette:', entry('brand', '#2f79da'), entry('color-brand', '#2f79da'), entry('solo', '#555555'), entry('color-ink', '#111111'), 'scales:', '  spacing: { value: "4", from: code, at: 2026-10-25 }', ''].join('\n')
const SAME_APP = 'export const App = () => <div className="bg-[#2f79da] bg-[#555555] hover:text-[#555555]/50 text-[#111111] bg-solo bg-ink" />\n'
const identical = {
  'Tailwind 3': {
    'package.json': PKG, ...TW3_STUB,
    'ds-lint.config.json': JSON.stringify({ engine: 'old', includePaths: ['app'], tokenSources: ['app/app.css', TW], rules: { 'unknown-utility': { severity: 'off' }, 'contradicting-utilities': { severity: 'off' } } }),
    [TW]: `module.exports = { theme: { extend: { colors: { solo: 'var(--solo)' } } }, extraClasses: { 'bg-solo': 'background-color: var(--solo)', 'text-ink': 'color: #111111' } }\n`,
    'app/app.css': ':root { --brand: #2f79da; --color-brand: #2f79da; --solo: #555555; --color-ink: #111111; }\n',
    '.dna/identity.yaml': SAME_IDENTITY, 'app/App.tsx': SAME_APP,
  },
  'Tailwind 4 without @theme colours': {
    ...tw4Project(),
    'app/app.css': '@import "tailwindcss";\n:root { --brand: #2f79da; --color-brand: #2f79da; --solo: #555555; --color-ink: #111111; }\n@theme { --spacing-gutter: 12px; --radius-card: 8px; }\n',
    // (#664: the @theme radius step recorded, as `dna start` records it since #663 — the identity is not out of date)
    '.dna/identity.yaml': SAME_IDENTITY + '  radius:\n    card: { value: "8", from: code, at: 2026-10-25 }\n', 'app/App.tsx': SAME_APP, 'tw-classes.json': JSON.stringify({ 'bg-solo': 'background-color: var(--solo)', 'text-ink': 'color: #111111' }),
  },
}
// the whole stdout of `dna check --audit --only=lint --fix` on each, as dev 15fe7605 printed it
// (DNA_469_GOLDEN=<file> writes what this dna prints, to refresh it deliberately)
const EXPECTED = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'tw4-theme-colours-identical.json'), 'utf8'))
const printed = {}
for (const [label, files] of Object.entries(identical)) {
  const root = project(files)
  const out = dna(root, ['check', '--record', '--audit', '--only=lint', '--fix']).stdout.replaceAll('--record ', '') // #665: the golden text was made without it; the preview echoes the command
  printed[label] = out
  expect(out === EXPECTED[label], `${label}: \`dna check --audit --fix\` prints byte for byte what it printed before #469${out === EXPECTED[label] ? '' : `\n--- expected\n${EXPECTED[label]}\n--- got\n${out}`}`)
  const model = await buildModel(JSON.parse(files['ds-lint.config.json']), root)
  expect((model.themeColorStems?.size ?? 0) === 0, `${label}: no theme colour is read (--color-brand in :root is a custom property, nothing more)`)
}
if (process.env.DNA_469_GOLDEN) fs.writeFileSync(process.env.DNA_469_GOLDEN, JSON.stringify(printed, null, 2) + '\n')

for (const t of tmps) fs.rmSync(t, { recursive: true, force: true })
console.log(failures ? `\n✗ tw4 theme colours — ${failures} failure(s).` : '\n✓ tw4 theme colours — --color-x is written as its class stem x, one chain is one holder, collisions and .dark are refused, Tailwind confirms every class, Tailwind 3 unchanged.')
process.exit(failures ? 1 : 0)
