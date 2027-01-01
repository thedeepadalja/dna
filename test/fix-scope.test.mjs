#!/usr/bin/env node
/**
 * Issue #497 — `dna check --fix` writes `var(--x)` only where `--x` renders as the literal it
 * replaces (core/fix-scope.mjs):
 *   1. a variable defined only under another selector, a nested scope, only in a dark theme or
 *      only in `@theme reference` is refused as `scoped-definition`, listed in the fix summary,
 *      and `--fix --yes` writes nothing for it;
 *   2. a variable named anywhere in scope outside a parsed stylesheet and outside a var()
 *      reference (the mention rule: writes and reads alike — setProperty, style="--x:", a <style>
 *      block, jQuery, d3, useCssVar, a Svelte prop, getPropertyValue), or one a computed name
 *      could be (`--${k}`, Blade, ERB, PHP, SCSS `--#{$k}`, LESS `--@{n}`), is refused as
 *      `runtime-override`; `.git`, the ledger and links that hold no file are not read;
 *   3. still fixed: `:root`, `html`, `@layer base › :root`, `:root` plus a dark theme of the same
 *      colour, `@theme`, the declaration's own scope; a dark theme of another colour stays
 *      `other-values`; an in-scope stylesheet that is not a token source is compared too;
 *   4. `dna_check` (MCP) and `dna check --json` carry no `fix` for a refused finding (parity);
 *      a class rewrite is not affected.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { runLint } from '../core/index.mjs'
import { checkToolGroup } from '../mcp/tools/check-tools.mjs'
import { notFixedLines, NOT_FIXED } from '../core/fix.mjs'

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'dna.mjs')
let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
const tmps = []
function project(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-fix-scope-'))
  tmps.push(root)
  for (const [f, c] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), c) }
  return root
}
const dna = (root, args) => spawnSync(process.execPath, [BIN, ...args], { cwd: root, encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' } })
const read = (root, f) => fs.readFileSync(path.join(root, f), 'utf8')
async function quiet(fn) {
  const log = console.log, err = console.error
  try { console.log = () => {}; console.error = () => {}; return await fn() } finally { console.log = log; console.error = err }
}

const CONFIG = (extra = {}) => JSON.stringify({ includePaths: ['app'], tokenSources: ['app/tokens.css'], rules: { 'prefer-token': { severity: 'warn' }, 'unknown-utility': { severity: 'off' }, 'contradicting-utilities': { severity: 'off' } }, ...extra })
const IDENTITY = (names) => `palette:\n${names.map((n) => `  ${n}: { value: "#2f79da", from: code, at: 2026-10-25 }`).join('\n')}\nscales:\n  spacing: { value: "4", from: code, at: 2026-10-25 }\n`
const APP_CSS = '.card { background: #2f79da; }\n'
const fixture = ({ tokens, name = 'brand', files = {}, config }) => ({ 'ds-lint.config.json': config ?? CONFIG(), 'app/tokens.css': tokens, '.dna/identity.yaml': IDENTITY([name]), 'app/app.css': APP_CSS, ...files })
/** The fix plan for `.card { background: #2f79da }` in app/app.css: `{ edit, refusal }`. */
async function planOf(files, declFile = 'app/app.css') {
  const root = project(files)
  const ret = await quiet(() => runLint({ root, audit: true, fixes: true }))
  const plan = ret.fixPlan
  const edit = plan.edits.find((e) => e.file === declFile && e.from === '#2f79da') ?? null
  const refusal = plan.notFixed.find((n) => n.file === declFile && n.rule === 'prefer-token') ?? null
  return { root, plan, ret, edit, refusal }
}
const fixed = (r, to) => r.edit?.to === to && !r.refusal
const refused = (r, reason, re) => !r.edit && r.refusal?.reason === reason && (!re || re.test(r.refusal.detail))
const got = (r) => (r.edit ? `fixed → ${r.edit.to}` : r.refusal ? `${r.refusal.reason}: ${r.refusal.detail}` : 'neither')

console.log('\ncheck --fix (#497): var(--x) only where --x is this colour')

// ── 1. scoped definitions ─────────────────────────────────────────────────────
{
  // the issue's repro: --btn-color is defined on .btn only, and .card is not .btn
  const r = await planOf(fixture({ tokens: '.btn { --btn-color: #2f79da; }\n', name: 'btn-color' }))
  expect(refused(r, 'scoped-definition', /--btn-color is defined only under \.btn \(app\/tokens\.css:1\) — not on :root, html or @theme, nor under \.card where this declaration is/), `a variable defined only under .btn is not written into .card: scoped-definition (got ${got(r)})`)
  const line = notFixedLines(r.plan.notFixed).find((l) => l.includes('app/app.css:1'))
  expect(NOT_FIXED['scoped-definition'] === 'defined only in another scope' && /prefer-token {2}background: #2f79da — defined only in another scope: --btn-color is defined only under \.btn/.test(line ?? ''), `the fix summary lists it with its reason (got ${JSON.stringify(line)})`)
  const pre = dna(r.root, ['check', '--audit', '--only=lint', '--fix'])
  expect(/not fixed — 1 finding/.test(pre.stdout) && /defined only in another scope: --btn-color/.test(pre.stdout) && !pre.stdout.includes('+.card { background: var(--btn-color)'), 'the CLI preview lists the refusal and proposes no var(--btn-color)')
  const yes = dna(r.root, ['check', '--audit', '--only=lint', '--fix', '--yes'])
  expect(read(r.root, 'app/app.css') === APP_CSS && yes.status === 0, `--fix --yes leaves .card as it was (exit ${yes.status})`)
  // parity: dna_check and dna check --json carry no fix for it
  const tools = {}
  checkToolGroup.register({ tool: (name, _d, _s, handler) => { tools[name] = handler } }, async () => ({ root: r.root }))
  const mcp = JSON.parse((await tools.dna_check({ audit: true, cwd: r.root, only: ['lint'] })).content[0].text)
  const mf = mcp.findings.find((f) => f.rule === 'prefer-token' && f.file === 'app/app.css')
  expect(mf && !('fix' in mf), `dna_check: the refused finding is there and carries no fix (got ${JSON.stringify(mf?.fix)})`)
  const json = dna(r.root, ['check', '--audit', '--only=lint', '--json'])
  const jf = JSON.parse(json.stdout).findings.find((f) => f.rule === 'prefer-token' && f.file === 'app/app.css')
  expect(jf && !('fix' in jf), 'dna check --json: the same finding, no fix')
}
{
  const r = await planOf(fixture({ tokens: '@media (min-width: 640px) {\n  .a .b { --brand: #2f79da; }\n}\n' }))
  expect(refused(r, 'scoped-definition', /only under @media \(min-width: 640px\) › \.a \.b \(app\/tokens\.css:2\)/), `a nested scope (@media › .a .b) is scoped-definition (got ${got(r)})`)
}
{
  const r = await planOf(fixture({ tokens: '@media (prefers-color-scheme: dark) {\n  :root { --brand: #2f79da; }\n}\n' }))
  expect(refused(r, 'scoped-definition', /the dark-mode variant only, so it is undefined in the light theme/), `a variable defined only in the dark theme is scoped-definition, and says so (got ${got(r)})`)
}
{
  const r = await planOf(fixture({ tokens: '@theme reference {\n  --color-brand: #2f79da;\n}\n', name: 'color-brand' }))
  expect(refused(r, 'scoped-definition', /@theme reference \(app\/tokens\.css:2\), which is @theme reference: Tailwind does not emit it as a variable — not on/), `@theme reference is not emitted, so it is scoped-definition (got ${got(r)})`)
}

// ── 2. runtime overrides ──────────────────────────────────────────────────────
const ROOT_TOKENS = ':root { --brand: #2f79da; }\n'
for (const [what, file, text, line] of [
  ['setProperty(\'--brand\', …) in a script', 'app/theme.js', 'export function paint(c) {\n  document.documentElement.style.setProperty(\'--brand\', c)\n}\n', 2],
  ['setProperty("--brand", …) in TypeScript', 'app/theme.ts', 'el.style.setProperty("--brand", c)\n', 1],
  ['style="--brand: …" in HTML', 'app/index.html', '<!doctype html>\n<body style="--brand: #ff0000">\n</body>\n', 2],
  ['a <style> block in a template whose type dna does not lint', 'app/layout.blade.php', '<head>\n<style>\n  :root { --brand: {{ $color }}; }\n</style>\n</head>\n', 3],
  ['a <style> block in a Vue file', 'app/Page.vue', '<template><p /></template>\n<style>\n.page { --brand: red; }\n</style>\n', 3],
  ['style={{ \'--brand\': … }} in JSX', 'app/Box.tsx', 'export const Box = ({ c }) => <div style={{ \'--brand\': c }} />\n', 1],
  ['a computed key ["--brand"]:', 'app/vars.js', 'export const v = { ["--brand"]: c }\n', 1],
  ['Svelte style:--brand=', 'app/Card.svelte', '<div style:--brand={c} />\n', 1],
  ['a name with a computed part (setProperty(`--br${k}`, …))', 'app/dyn.js', 'el.style.setProperty(`--br${k}`, v)\n', 1],
  ['a name joined with + (setProperty(\'--' + 'bra\' + k, …))', 'app/dyn2.js', "el.style.setProperty('--bra' + k, v)\n", 1],
  // #497 review
  ['Angular [style.--brand]="…"', 'app/card.component.html', '<div class="card"\n  [style.--brand]="color"></div>\n', 2],
  ['Angular @HostBinding(\'style.--brand\')', 'app/card.component.ts', 'class Card {\n  @HostBinding(\'style.--brand\') color = c\n}\n', 2],
  ['Typed OM attributeStyleMap.set(\'--brand\', …)', 'app/om.js', 'el.attributeStyleMap.set(\'--brand\', c)\n', 1],
  ['Typed OM with a computed name (attributeStyleMap.set(`--br${k}`, …))', 'app/om2.js', 'el.attributeStyleMap.set(`--br${k}`, c)\n', 1],
  // #497 round 2 — the mention rule: any naming of --brand outside a parsed stylesheet
  ['jQuery .css(\'--brand\', c)', 'app/jq.js', '$(el)\n  .css(\'--brand\', c)\n', 2],
  ['d3 .style(\'--brand\', c)', 'app/chart.js', 'd3.select(el).style(\'--brand\', c)\n', 1],
  ['VueUse useCssVar(\'--brand\')', 'app/useTheme.ts', 'const brand = useCssVar(\'--brand\', el)\nbrand.value = c\n', 1],
  ['a Svelte component prop <Child --brand={c}/>', 'app/Page.svelte', '<Child\n  --brand={c} />\n', 2],
  ['a getPropertyValue(\'--brand\') read (a read refuses too: dna cannot tell it from a write)', 'app/read.js', 'const v = getComputedStyle(el).getPropertyValue(\'--brand\')\n', 1],
  // #497 round 2 — computed names in CSS text
  ['cssText with a computed name (`--${k}: …`)', 'app/css-text.js', 'el.style.cssText = `--${k}: ${v}`\n', 1],
  ['a Blade loop (--{{ $k }}: …)', 'app/theme.blade.php', '<style>:root {\n@foreach ($colors as $k => $v)\n  --{{ $k }}: {{ $v }};\n@endforeach\n}</style>\n', 3],
  ['a Vue computed :style (`--${k}…`)', 'app/Swatch.vue', '<template>\n  <div :style="`--${k}: ${v}`" />\n</template>\n', 2],
  ['ERB (--<%= k %>: …)', 'app/theme.html.erb', '<style>:root { --<%= k %>: <%= v %>; }</style>\n', 1],
  ['PHP (--<?= $k ?>: …)', 'app/theme.php', '<style>:root { --<?= $k ?>: <?= $v ?>; }</style>\n', 1],
]) {
  const r = await planOf(fixture({ tokens: ROOT_TOKENS, files: { [file]: text } }))
  expect(refused(r, 'runtime-override', new RegExp(`--brand is also named outside the stylesheets dna parses, at ${file.replace(/[.$]/g, '\\$&')}:${line}`)), `${what}: runtime-override (got ${got(r)})`)
}
{
  const r = await planOf(fixture({ tokens: ROOT_TOKENS, files: { 'app/theme.js': 'el.style.setProperty(\'--brand\', c)\n' } }))
  const line = notFixedLines(r.plan.notFixed).find((l) => l.includes('app/app.css:1')) ?? ''
  expect(NOT_FIXED['runtime-override'] === 'set or read at runtime' && /— set or read at runtime: --brand is also named outside the stylesheets dna parses, at app\/theme\.js:1 \("el\.style\.setProperty\('--brand', c\)"\) — dna does not tell a read from a write there, and a write can give it another value than #2f79da/.test(line), `the fix summary lists the runtime write and where it is (got ${JSON.stringify(line)})`)
  const tools = {}
  checkToolGroup.register({ tool: (name, _d, _s, handler) => { tools[name] = handler } }, async () => ({ root: r.root }))
  const mcp = JSON.parse((await tools.dna_check({ audit: true, cwd: r.root, only: ['lint'] })).content[0].text)
  const mf = mcp.findings.find((f) => f.rule === 'prefer-token' && f.file === 'app/app.css')
  expect(mf && !('fix' in mf), 'dna_check: a runtime-override finding carries no fix')
}
{
  // a var(--brand) reference is not a mention, and --brand-2 / --brand_x are other names
  const r = await planOf(fixture({ tokens: ROOT_TOKENS, files: { 'app/a.js': 'el.style.setProperty(\'--brand-2\', c)\nconst x = \'--brand_x\'\nconst y = \'var( --brand)\'\n', 'app/b.html': '<p style="color: var(--brand)"></p>\n' } }))
  expect(fixed(r, 'var(--brand)'), `var(--brand), var( --brand), --brand-2 and --brand_x are not mentions of --brand (got ${got(r)})`)
}
{
  // .git and dna's own ledger hold no source: not read, even with the project root in scope
  const r = await planOf(fixture({ tokens: ROOT_TOKENS, config: CONFIG({ includePaths: ['.'] }), files: { '.git/COMMIT_EDITMSG': 'set --brand: red\n', '.dna/notes.txt': '--brand: red\n' } }))
  expect(fixed(r, 'var(--brand)'), `.git and .dna are not scanned for writes (got ${got(r)})`)
}
if (process.platform !== 'win32' && process.getuid?.() !== 0) {
  const root = project(fixture({ tokens: ROOT_TOKENS, files: { 'app/locked.js': 'nothing\n' } }))
  fs.chmodSync(path.join(root, 'app/locked.js'), 0)
  const ret = await quiet(() => runLint({ root, audit: true, fixes: true }))
  fs.chmodSync(path.join(root, 'app/locked.js'), 0o644)
  const n = ret.fixPlan.notFixed.find((x) => x.file === 'app/app.css')
  expect(!ret.fixPlan.edits.some((e) => e.file === 'app/app.css') && n?.reason === 'runtime-override' && /app\/locked\.js, which could not be read \(EACCES\)/.test(n.detail), `a file in scope that cannot be read refuses the var() rewrite, named (got ${n?.reason}: ${n?.detail})`)
}

// ── #497 review: a property registered with inherits: false does not reach another scope ──
{
  const PROP = (inherits) => `@property --brand {\n  syntax: '<color>';\n  inherits: ${inherits};\n  initial-value: #000000;\n}\n`
  const inToken = await planOf(fixture({ tokens: `${PROP('false')}:root { --brand: #2f79da; }\n` }))
  expect(refused(inToken, 'non-inheriting-property', /--brand is registered with inherits: false at app\/tokens\.css:1, so its definition on :root or under another selector does not reach \.card, where var\(--brand\) is its initial-value/), `@property --brand { inherits: false } in a token source: non-inheriting-property (got ${got(inToken)})`)
  const line = notFixedLines(inToken.plan.notFixed).find((l) => l.includes('app/app.css:1')) ?? ''
  expect(NOT_FIXED['non-inheriting-property'] === 'registered with inherits: false' && /— registered with inherits: false: --brand is registered/.test(line), `the fix summary lists it (got ${JSON.stringify(line)})`)
  const inScope = await planOf(fixture({ tokens: ROOT_TOKENS, files: { 'app/props.css': PROP('false') } }))
  expect(refused(inScope, 'non-inheriting-property', /at app\/props\.css:1/), `@property in an in-scope stylesheet that is not a token source (got ${got(inScope)})`)
  const inVue = await planOf(fixture({ tokens: ROOT_TOKENS, files: { 'app/Page.vue': `<template><p /></template>\n<style>\n${PROP('false')}</style>\n` } }))
  expect(refused(inVue, 'non-inheriting-property', /at app\/Page\.vue:3/), `@property in a <style> block (got ${got(inVue)})`)
  const reg = await planOf(fixture({ tokens: ROOT_TOKENS, files: { 'app/reg.js': 'CSS.registerProperty({\n  name: \'--brand\',\n  syntax: \'<color>\',\n  inherits: false,\n  initialValue: \'#000\',\n})\n' } }))
  expect(refused(reg, 'non-inheriting-property', /at app\/reg\.js:1/), `CSS.registerProperty({ name: '--brand', inherits: false }) (got ${got(reg)})`)
  const inherits = await planOf(fixture({ tokens: `${PROP('true')}:root { --brand: #2f79da; }\n`, files: { 'app/reg.js': 'CSS.registerProperty({ name: \'--other\', inherits: false })\n' } }))
  expect(fixed(inherits, 'var(--brand)'), `@property --brand { inherits: true }, or another property's inherits: false: still fixed (got ${got(inherits)})`)
  const regTrue = await planOf(fixture({ tokens: ROOT_TOKENS, files: { 'app/reg.js': 'CSS.registerProperty({ name: \'--brand\', syntax: \'<color>\', inherits: true, initialValue: \'#000\' })\n' } }))
  expect(refused(regTrue, 'runtime-override'), `registerProperty('--brand', inherits: true) is still a mention of --brand in a script (got ${got(regTrue)})`)
  const own = await planOf(fixture({ tokens: `${PROP('false')}.card { --brand: #2f79da; }\n` }))
  expect(fixed(own, 'var(--brand)'), `inherits: false with a definition in the declaration's own scope (.card): still fixed (got ${got(own)})`)
}

// ── #497 review: CSS Modules hash class names per file ─────────────────────────
{
  const MOD = '.card { background: #2f79da; }\n'
  const other = await planOf(fixture({ tokens: '.card { --brand: #2f79da; }\n', files: { 'app/Card.module.css': MOD } }), 'app/Card.module.css')
  expect(refused(other, 'scoped-definition', /nor under \.card where this declaration is \(a CSS Module's class names are its own/), `.card in a CSS Module is not .card in the token source (got ${got(other)})`)
  const reverse = await planOf(fixture({ tokens: '.btn { --brand: #2f79da; }\n', files: { 'app/Other.module.css': '.card { --brand: #2f79da; }\n' } }))
  expect(refused(reverse, 'scoped-definition'), `.card in another file's CSS Module is not app.css's .card (got ${got(reverse)})`)
  const same = await planOf(fixture({ tokens: '.btn { --brand: #2f79da; }\n', files: { 'app/Card.module.css': '.card { --brand: #2f79da; }\n.card { background: #2f79da; }\n' } }), 'app/Card.module.css')
  expect(fixed(same, 'var(--brand)'), `the same CSS Module file's own .card: still fixed (got ${got(same)})`)
  const plain = await planOf(fixture({ tokens: '.btn { --brand: #2f79da; }\n', files: { 'app/other.css': '.card { --brand: #2f79da; }\n' } }))
  expect(fixed(plain, 'var(--brand)'), `.card in another plain stylesheet: still the same scope (got ${got(plain)})`)
}

// ── #497 review: a link to a directory, and a dangling link, are not unreadable files ──
if (process.platform !== 'win32') {
  const root = project(fixture({ tokens: ROOT_TOKENS, files: { 'shared/x.txt': 'nothing\n' } }))
  fs.symlinkSync(path.join(root, 'shared'), path.join(root, 'app/linked'))
  fs.symlinkSync(path.join(root, 'nowhere.js'), path.join(root, 'app/dangling.js'))
  const ret = await quiet(() => runLint({ root, audit: true, fixes: true }))
  const e = ret.fixPlan.edits.find((x) => x.file === 'app/app.css')
  const n = ret.fixPlan.notFixed.find((x) => x.file === 'app/app.css')
  expect(e?.to === 'var(--brand)' && !n, `a link to a directory and a dangling link in scope do not refuse the var() rewrite (got ${e?.to ?? `${n?.reason}: ${n?.detail}`})`)
  const out = dna(root, ['check', '--audit', '--only=lint']).stdout
  expect(/skipped 2 \(1 no-resolver, 1 unreadable\)/.test(out) && /unreadable: app\/dangling\.js/.test(out), `dna check still accounts for both among its skipped files (the link as no-resolver, the dangling link named as unreadable) (got ${JSON.stringify(out.slice(0, 600))})`)
}

// ── #497 Lead: Tailwind 4's -(--x) shorthand is a read of var(--x); [--x:…] writes it ──
{
  const shorthand = await planOf(fixture({ tokens: ROOT_TOKENS, files: { 'app/App.tsx': 'export const App = () => <p className="bg-(--brand) hover:text-(--brand)/50">x</p>\n' } }))
  expect(fixed(shorthand, 'var(--brand)'), `bg-(--brand) and text-(--brand)/50 in a class string are not mentions: still fixed (got ${got(shorthand)})`)
  const arbitrary = await planOf(fixture({ tokens: ROOT_TOKENS, files: { 'app/App.tsx': 'export const App = () => <p className="[--brand:#f00] p-2">x</p>\n' } }))
  expect(refused(arbitrary, 'runtime-override', /at app\/App\.tsx:1/), `the arbitrary property [--brand:#f00] writes it: refused (got ${got(arbitrary)})`)
  // #497 round 3 — Tailwind 3.3's -[--x] shorthand
  const tw3 = await planOf(fixture({ tokens: ROOT_TOKENS, files: { 'app/App.tsx': 'export const App = () => <p className="bg-[--brand] hover:text-[--brand]/50">x</p>\n' } }))
  expect(fixed(tw3, 'var(--brand)'), `bg-[--brand] and text-[--brand]/50 (Tailwind 3.3) are not mentions: still fixed (got ${got(tw3)})`)
  const tw3write = await planOf(fixture({ tokens: ROOT_TOKENS, files: { 'app/App.tsx': 'export const App = () => <p className="p-2 [--brand:theme(colors.red.500)]">x</p>\n' } }))
  expect(refused(tw3write, 'runtime-override', /at app\/App\.tsx:1/), `[--brand:…] beside them still refuses (got ${got(tw3write)})`)
}

// ── #497 round 3: `--` inside a word (a BEM modifier) is not a computed name ──
for (const [what, file, text] of [
  ["'card--' + v", 'app/Card.tsx', "export const Card = ({ v }) => <div className={'card--' + v} />\n"],
  ['`card card--${v}`', 'app/Card2.tsx', 'export const Card = ({ v }) => <div className={`card card--${v}`} />\n'],
  ['Vue :class="`btn--${size}`"', 'app/Btn.vue', '<template>\n  <button :class="`btn--${size}`" />\n</template>\n'],
]) {
  const r = await planOf(fixture({ tokens: ROOT_TOKENS, files: { [file]: text } }))
  expect(fixed(r, 'var(--brand)'), `a BEM modifier ${what} is not a computed variable name: still fixed (got ${got(r)})`)
}
for (const [what, file, text] of [
  ['setProperty(`--${k}`, …)', 'app/a.js', 'el.style.setProperty(`--${k}`, v)\n'],
  ["'--' + k", 'app/b.js', "el.style.setProperty('--' + k, v)\n"],
  ['--{{ $k }}', 'app/c.blade.php', '<style>:root { --{{ $k }}: red; }</style>\n'],
  ['--<%= k %>', 'app/d.html.erb', '<style>:root { --<%= k %>: red; }</style>\n'],
  ['SCSS --#{$k}', 'app/e.scss', ':root { @each $k in (a) { --#{$k}: red; } }\n'],
]) {
  const r = await planOf(fixture({ tokens: ROOT_TOKENS, files: { [file]: text } }))
  expect(refused(r, 'runtime-override', /a name "--…" with a computed part/), `${what} at a word boundary still refuses every var() rewrite (got ${got(r)})`)
}

// ── #497 round 2: computed names in stylesheets, the raw declarations walked ──
{
  const scss = await planOf(fixture({ tokens: ROOT_TOKENS, files: { 'app/theme.scss': '$colors: (brand: #ff0000, ink: #000);\n:root {\n  @each $k, $v in $colors {\n    --#{$k}: #{$v};\n  }\n}\n' } }))
  expect(refused(scss, 'runtime-override', /at app\/theme\.scss:4, a name "--…" with a computed part/), `an in-scope SCSS @each --#{$k}: refused (got ${got(scss)})`)
  const prefixed = await planOf(fixture({ tokens: ROOT_TOKENS, files: { 'app/theme.scss': ':root { @each $k in (a, b) { --brand-#{$k}: red; } }\n' } }))
  expect(fixed(prefixed, 'var(--brand)'), `--brand-#{$k} covers names starting with "brand-", not --brand itself (got ${got(prefixed)})`)
  const less = await planOf(fixture({ tokens: ROOT_TOKENS, files: { 'app/theme.less': '@n: brand;\n:root {\n  --@{n}: #ff0000;\n}\n' } }))
  expect(refused(less, 'runtime-override', /at app\/theme\.less:3, a name "--…" with a computed part/), `an in-scope LESS --@{n}: refused (got ${got(less)})`)
  const tokenScss = await planOf(fixture({ tokens: ROOT_TOKENS, config: CONFIG({ tokenSources: ['app/tokens.css', 'styles/gen.scss'] }), files: { 'styles/gen.scss': ':root { @each $k in (brand) { --#{$k}: red; } }\n' } }))
  expect(refused(tokenScss, 'runtime-override', /at styles\/gen\.scss:1, a name "--…" with a computed part/), `a computed name in a token-source stylesheet (outside includePaths): refused (got ${got(tokenScss)})`)
}

// ── #497 round 2: a cyclic link is skipped like a dangling one ────────────────
if (process.platform !== 'win32') {
  const root = project(fixture({ tokens: ROOT_TOKENS }))
  fs.symlinkSync(path.join(root, 'app/loop-b.js'), path.join(root, 'app/loop-a.js'))
  fs.symlinkSync(path.join(root, 'app/loop-a.js'), path.join(root, 'app/loop-b.js'))
  const ret = await quiet(() => runLint({ root, audit: true, fixes: true }))
  const e = ret.fixPlan.edits.find((x) => x.file === 'app/app.css')
  const n = ret.fixPlan.notFixed.find((x) => x.file === 'app/app.css')
  expect(e?.to === 'var(--brand)' && !n, `a cyclic link (ELOOP) does not refuse the var() rewrite (got ${e?.to ?? `${n?.reason}: ${n?.detail}`})`)
}

// ── #497 round 2: a selector list covers each of its selectors ────────────────
{
  const covers = await planOf(fixture({ tokens: '.a, .card { --brand: #2f79da; }\n' }))
  expect(fixed(covers, 'var(--brand)'), `a definition in ".a, .card" covers a use in .card (got ${got(covers)})`)
  const narrower = await planOf(fixture({ tokens: '.card { --brand: #2f79da; }\n', files: { 'app/app.css': '.card, .x { background: #2f79da; }\n' } }))
  expect(refused(narrower, 'scoped-definition', /nor under \.card, \.x where this declaration is/), `a definition only in .card does not cover a use in ".card, .x" (got ${got(narrower)})`)
  const nested = await planOf(fixture({ tokens: '@media (min-width: 1px) {\n  .a, .card { --brand: #2f79da; }\n}\n', files: { 'app/app.css': '@media (min-width: 1px) {\n  .card { background: #2f79da; }\n}\n' } }))
  expect(fixed(nested, 'var(--brand)'), `the same at-rule above, and a list holding .card: covers (got ${got(nested)})`)
  const otherAt = await planOf(fixture({ tokens: '@media (min-width: 2px) {\n  .a, .card { --brand: #2f79da; }\n}\n', files: { 'app/app.css': '@media (min-width: 1px) {\n  .card { background: #2f79da; }\n}\n' } }))
  expect(refused(otherAt, 'scoped-definition'), `another at-rule above: does not cover (got ${got(otherAt)})`)
}

// ── #497 round 2: a UTF-16 file is decoded; an absolute ledgerDir is not scanned ──
{
  const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("el.style.setProperty('--brand', c)\n", 'utf16le')])
  const le = project(fixture({ tokens: ROOT_TOKENS }))
  fs.writeFileSync(path.join(le, 'app/wide.js'), utf16)
  const r = await quiet(() => runLint({ root: le, audit: true, fixes: true }))
  const n = r.fixPlan.notFixed.find((x) => x.file === 'app/app.css')
  expect(n?.reason === 'runtime-override' && /app\/wide\.js:1/.test(n.detail), `a UTF-16 (byte order mark) file mentioning --brand is read: refused (got ${n?.reason})`)
  const be = project(fixture({ tokens: ROOT_TOKENS }))
  fs.writeFileSync(path.join(be, 'app/wide.js'), Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from("x('--brand')\n", 'utf16le').swap16()]))
  const rb = await quiet(() => runLint({ root: be, audit: true, fixes: true }))
  expect(rb.fixPlan.notFixed.find((x) => x.file === 'app/app.css')?.reason === 'runtime-override', 'a big-endian UTF-16 file too')
  const abs = project(fixture({ tokens: ROOT_TOKENS }))
  fs.mkdirSync(path.join(abs, 'app/ledger'), { recursive: true })
  fs.writeFileSync(path.join(abs, 'app/ledger/notes.txt'), '--brand: red\n')
  fs.writeFileSync(path.join(abs, 'ds-lint.config.json'), CONFIG({}))
  process.env.DNA_LEDGER_DIR = path.join(abs, 'app/ledger') // #685: the ledger directory is the user's (a config's ledgerDir is ignored)
  let ra
  try { ra = await quiet(() => runLint({ root: abs, audit: true, fixes: true })) } finally { delete process.env.DNA_LEDGER_DIR }
  const ea = ra.fixPlan?.edits.find((x) => x.file === 'app/app.css')
  expect(ea?.to === 'var(--brand)', `an absolute ledgerDir inside the project is not scanned (got ${ea?.to ?? JSON.stringify(ra.fixPlan?.notFixed.find((x) => x.file === 'app/app.css'))})`)
}

// ── 3. still fixed, and the theme-variant rule ────────────────────────────────
for (const [what, tokens, name = 'brand'] of [
  [':root with one value', ':root { --brand: #2f79da; }\n'],
  ['html', 'html { --brand: #2f79da; }\n'],
  ['@layer base › :root', '@layer base {\n  :root { --brand: #2f79da; }\n}\n'],
  [':root, :host (a list holding :root)', ':root, :host { --brand: #2f79da; }\n'],
  [':root and a dark theme of the same colour', ':root { --brand: #2f79da; }\n@media (prefers-color-scheme: dark) {\n  :root { --brand: #2f79da; }\n}\n.dark { --brand: #2f79da; }\n'],
  ['@theme', '@theme {\n  --color-brand: #2f79da;\n}\n', 'color-brand'],
  ['@theme inline', '@theme inline {\n  --color-brand: #2f79da;\n}\n', 'color-brand'],
  ['the declaration\'s own scope (.card)', '.card { --brand: #2f79da; }\n'],
]) {
  const r = await planOf(fixture({ tokens, name }))
  expect(fixed(r, `var(--${name})`), `${what}: still fixed (got ${got(r)})`)
}
{
  const r = await planOf(fixture({ tokens: ':root { --brand: #2f79da; }\n.dark { --brand: #0b1220; }\n' }))
  expect(refused(r, 'other-values', /--brand is "#0b1220" at app\/tokens\.css:2, under \.dark/), `a dark theme of another colour stays other-values (got ${got(r)})`)
}
{
  // an in-scope stylesheet that is not a token source: its definitions are compared too
  const other = await planOf(fixture({ tokens: ROOT_TOKENS, files: { 'app/other.css': '.promo { --brand: #ff0000; }\n' } }))
  expect(refused(other, 'other-values', /--brand is "#ff0000" at app\/other\.css:1, under \.promo/), `another colour for --brand in an in-scope stylesheet: other-values (got ${got(other)})`)
  const same = await planOf(fixture({ tokens: ROOT_TOKENS, files: { 'app/other.css': '.promo { --brand: #2f79da; }\n' } }))
  expect(fixed(same, 'var(--brand)'), `the same colour there: still fixed (got ${got(same)})`)
  const only = await planOf(fixture({ tokens: ':root { --other: #000000; }\n.btn { --brand: #2f79da; }\n', files: { 'app/other.css': '.promo { --brand: #2f79da; }\n' } }))
  expect(refused(only, 'scoped-definition', /\.btn \(app\/tokens\.css:2\), \.promo \(app\/other\.css:1\)/), `scoped in the token source and in the other stylesheet: scoped-definition naming both (got ${got(only)})`)
}

// ── 4. a class rewrite is not affected ────────────────────────────────────────
{
  const r = await planOf(fixture({ tokens: '.btn { --btn-color: #2f79da; }\n', name: 'btn-color', files: { 'app/App.tsx': 'export const App = () => <div className="bg-[#2f79da]" />\n' } }))
  const cls = r.plan.notFixed.find((n) => n.file === 'app/App.tsx')
  expect(cls && !['scoped-definition', 'runtime-override'].includes(cls.reason), `the class finding beside it is decided as before, not by the var() scope (got ${cls?.reason})`)
}

for (const t of tmps) fs.rmSync(t, { recursive: true, force: true })
console.log(failures ? `\n✗ fix scope — ${failures} failure(s).` : '\n✓ fix scope — var(--x) is written only where --x is this colour; scoped and runtime-set variables are refused by name.')
process.exit(failures ? 1 : 0)
