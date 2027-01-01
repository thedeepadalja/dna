#!/usr/bin/env node
/**
 * Issue #368 — `unknown-utility` (a class your Tailwind does not make, with a real one within
 * an edit distance of 2: `text-heding → did you mean text-heading?`) and
 * `contradicting-utilities` (two classes of one string, same variants, same CSS property:
 * `p-2 p-4`). Both warn, and only when sure (founder decision).
 *
 * Part 1 runs offline, on stub `tailwindcss` (3 and 4) and `tailwind-merge` packages this file
 * writes: they answer from a fixed class list, so every decision dna makes on top of Tailwind's
 * answer is pinned exactly — typos found, valid classes left alone (a class Tailwind knows, an
 * `@layer components` class, a plain selector, a class a stylesheet Tailwind 4 loads defines, an
 * arbitrary value, an identity token, a token touching an interpolation, a compared string),
 * contradictions (variants, conditional branches, the tailwind-merge custom-class hazard), the
 * ignore comment, `rules` off, the named line for every way the rules cannot run, no Tailwind
 * setup at all, and MCP `dna_check`.
 *
 * Part 2 runs the same questions against REAL Tailwind 3 and 4 installs, made with
 * `npm install --offline` from the npm cache into a temp directory. When that is not possible
 * (no cache, no npm) each is skipped with a named line.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { runLint, loadConfig } from '../core/index.mjs'
import { splitClassToken, nearestNames, cssClassNamesOf, boundedDistance, propsOfRoot } from '../core/class-names.mjs'
import { pairVerdict, expandLogical } from '../core/utility-classes.mjs'
import { parseStylesheet } from '../core/model.mjs'
import { checkToolGroup } from '../mcp/tools/check-tools.mjs'
import { fullCall } from './mcp-full-document.mjs'
import { setEngine } from '../core/engine.mjs'
// #694: learned is the default engine now; this test is about the old engine's behaviour, so it pins it
setEngine('old')

let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
console.log('\nutility classes (#368): unknown-utility and contradicting-utilities, only when sure')

const TW_CONFIG = 'tailwind.config.js' // generic-ok: test fixture file name
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-utility-classes-'))
const write = (dir, files) => {
  for (const [f, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true })
    fs.writeFileSync(path.join(dir, f), content)
  }
  return dir
}
const IDENTITY = `palette:
  primary: { value: "#123456", from: code }
scales:
  type:
    body: { value: "14", from: code }
  spacing: 4
`
const CONFIG = (extra = {}) => JSON.stringify({ includePaths: ['app'], tokenSources: ['app/**/*.css'], ...extra })
let n = 0
const project = (files, { config = CONFIG(), identity = IDENTITY } = {}) => {
  const d = path.join(tmp, `p${n++}`)
  write(d, { '.dna/identity.yaml': identity, ...(config ? { 'ds-lint.config.json': config } : {}), ...files })
  return d
}
async function lint(root, opts = {}) {
  const orig = console.log, origErr = console.error
  let out = ''
  console.log = (...a) => { out += a.join(' ') + '\n' }
  console.error = (...a) => { out += a.join(' ') + '\n' }
  let ret
  try { ret = await runLint({ root, audit: true, ...opts }) } finally { console.log = orig; console.error = origErr }
  return { out, ret, util: (ret.warnings ?? []).filter((w) => w.rule === 'unknown-utility' || w.rule === 'contradicting-utilities') }
}
const has = (list, rule, re) => list.some((w) => w.rule === rule && re.test(w.value))

// ── stub packages ────────────────────────────────────────────────────────────
const STUB_CLASSES = `
exports.CLASSES = {
  'text-heading': 'font-size: 24px', 'text-sm': 'font-size: 14px; line-height: 20px', 'text-lg': 'font-size: 18px; line-height: 28px',
  'text-primary': 'color: #123456', 'text-bold': 'font-weight: 700', 'bg-primary': 'background-color: #123456',
  'bg-none': 'background-image: none', 'bg-noise': 'background-image: url(n.png)',
  'p-2': 'padding: 8px', 'p-4': 'padding: 16px', 'px-2': 'padding-left: 8px; padding-right: 8px', 'mt-2': 'margin-top: 8px',
  'rounded-lg': 'border-radius: 8px', 'flex': 'display: flex', 'block': 'display: block', 'text-sm/6': 'font-size: 14px; line-height: 24px',
  'pl-4': 'padding-left: 16px',
  'shadow-sm': '@property --tw-shadow { syntax: "*"; inherits: false; initial-value: 0 } .x { --tw-shadow: 0 1px; box-shadow: var(--tw-shadow) }',
  'shadow-lg': '@property --tw-shadow { syntax: "*"; inherits: false; initial-value: 0 } .x { --tw-shadow: 0 9px; box-shadow: var(--tw-shadow) }',
}
const VARIANTS = new Set(['hover', 'md', 'focus', 'dark'])
exports.cssOf = (c, all) => {
  const parts = c.split(':'); let b = parts.pop()
  if (!parts.every((v) => VARIANTS.has(v))) return null
  b = b.replace(/^!/, '').replace(/!$/, '')
  if (all[b]) return all[b]
  const m = /^p-\\[(.+)\\]$/.exec(b); if (m) return 'padding: ' + m[1]
  const o = /^(.+)\\/(\\d+)$/.exec(b); if (o && all[o[1]]) return all[o[1]]
  return null
}
exports.order = (c, all) => { const keys = Object.keys(all); const b = c.split(':').pop().replace(/^!/, ''); const i = keys.indexOf(b); return BigInt(i < 0 ? keys.length : i) }
`
const TW3_STUB = (version = '3.4.0') => ({
  'node_modules/tailwindcss/package.json': JSON.stringify({ name: 'tailwindcss', version }),
  'node_modules/tailwindcss/stub-classes.js': STUB_CLASSES,
  'node_modules/tailwindcss/resolveConfig.js': 'module.exports = (c) => c\n',
  'node_modules/tailwindcss/lib/lib/load-config.js': 'exports.loadConfig = (p) => require(p)\n',
  'node_modules/tailwindcss/lib/lib/setupContextUtils.js': `const { CLASSES, order } = require('../../stub-classes.js')
exports.createContext = (config) => {
  if (config.pidFile) require('fs').writeFileSync(config.pidFile, String(process.pid))
  if (config.hang) for (;;) {}
  const all = { ...CLASSES, ...(config.extraClasses || {}) }
  return { all, getClassList: () => Object.keys(all), getClassOrder: (cs) => cs.map((c) => [c, order(c, all)]) }
}
`,
  'node_modules/tailwindcss/lib/lib/generateRules.js': `const { cssOf } = require('../../stub-classes.js')
exports.generateRules = (set, ctx) => { const out = []; for (const c of set) { const css = cssOf(c, ctx.all); if (css) out.push([{}, { toString: () => (css.startsWith('@') ? css : '.x { ' + css + ' }') }]) } return out }
`,
})
const TW4_STUB = {
  'node_modules/tailwindcss/package.json': JSON.stringify({ name: 'tailwindcss', version: '4.1.0', main: 'dist/lib.js', style: 'index.css' }),
  'node_modules/tailwindcss/index.css': '@layer components { .text-headline { color: red; } }\n',
  'node_modules/tailwindcss/stub-classes.js': STUB_CLASSES,
  'node_modules/tailwindcss/dist/lib.js': `const { CLASSES, cssOf, order } = require('../stub-classes.js')
exports.__unstable__loadDesignSystem = async (css, { base, loadStylesheet }) => {
  for (const m of css.matchAll(/@import\\s+["']([^"']+)["']/g)) await loadStylesheet(m[1], base)
  const all = { ...CLASSES }
  return {
    getClassList: () => Object.keys(all).map((n) => [n, { modifiers: [] }]),
    candidatesToCss: (cs) => cs.map((c) => { const d = cssOf(c, all); return d ? (d.startsWith('@') ? d : '.x { ' + d + ' }') : null }),
    getClassOrder: (cs) => cs.map((c) => [c, order(c, all)]),
  }
}
`,
}
const MERGE_STUB = {
  'node_modules/tailwind-merge/package.json': JSON.stringify({ name: 'tailwind-merge', version: '2.6.0', main: 'index.js' }),
  'node_modules/tailwind-merge/index.js': `const GROUP = (b) => /^p-/.test(b) ? 'p' : /^p[xl]-/.test(b) ? 'px' : /^shadow-/.test(b) ? 'shadow' : /^text-(sm|lg)$/.test(b) ? 'fs' : /^text-/.test(b) ? 'tc' : /^bg-/.test(b) ? 'bg' : b === 'flex' || b === 'block' ? 'display' : /^mt-/.test(b) ? 'mt' : null
exports.twMerge = (s) => {
  const toks = String(s).split(/\\s+/).filter(Boolean), seen = new Set(), keep = []
  for (let i = toks.length - 1; i >= 0; i--) {
    const parts = toks[i].split(':'); const b = parts.pop(); const imp = b.startsWith('!'); const g = GROUP(b.replace(/^!/, ''))
    const key = parts.join(':') + '|' + imp + '|' + g
    if (g && seen.has(key)) continue
    seen.add(key); keep.unshift(toks[i])
  }
  return keep.join(' ')
}
`,
}
const PKG = JSON.stringify({ name: 'fixture', private: true, devDependencies: { tailwindcss: '*' } })

// ── unit: the token reader and the suggestion ────────────────────────────────
{
  const s = splitClassToken('md:hover:!-mt-2')
  expect(s && s.variants === 'md:hover:' && s.important === '!' && s.negative && s.base === 'mt-2' && s.lead + s.base + s.trail === 'md:hover:!-mt-2', 'splitClassToken: variants, !, - and the base, written back as written')
  const a = splitClassToken('[&>*]:data-[state=open]:p-2!')
  expect(a && a.variants === '[&>*]:data-[state=open]:' && a.base === 'p-2' && a.important === '!end', 'splitClassToken: a colon inside an arbitrary variant does not split it; a trailing ! is Tailwind 4\'s important')
  expect(boundedDistance('text-heding', 'text-heading', 2) === 1 && boundedDistance('p-2', 'p-200', 2) === 2 && boundedDistance('abc', 'xyz12', 2) === 3, 'boundedDistance: edits counted, and capped past the limit')
  expect(JSON.stringify(nearestNames('text-heding', ['text-heading', 'bg-heading', 'text-header'])) === '["text-heading"]', 'nearestNames: only the nearest are named')
  expect(nearestNames('text-zzzzzz', ['text-heading']).length === 0, 'nearestNames: nothing within 2 is no suggestion at all')
  const css = cssClassNamesOf(parseStylesheet('a.scss', '.btn { &-primary { color: red } .inner { color: blue } }\n.hover\\:x, .a.b { color: red }\n@utility tab-* { tab-size: 2 }\n@utility bg-noise2 { color: red }'))
  expect(['btn', 'btn-primary', 'inner', 'hover:x', 'a', 'b', 'bg-noise2'].every((x) => css.names.has(x)) && css.prefixes.has('tab-'), 'cssClassNamesOf: nested SCSS, escapes, compound selectors and @utility (a family by prefix)')
}

// ── 1. typos, valid classes left alone, contradictions (stub Tailwind 3) ─────
const APP = `import { cn } from './cn'
export function App({ on, size, tone }) {
  return (
    <div className="text-heding bg-primry p-2 p-4 md:p-2">
      <span className="bg-noise text-headline mt-22 mt-[2] p-[13px] text-body hover:bg-primry/50 !text-heding">a</span>
      <span className={\`text-\${size} bg-primary-\${size} \${'bg-' + tone} ok\`}>b</span>
      <span className={size === 'text-heding' ? 'flex' : 'block'}>c</span>
      <span className={cn('text-sm text-lg', on && 'p-2', on ? 'p-4' : 'mt-2')}>d</span>
      <span className="text-heading text-primary flex hover:flex">e</span>
      <span className={cn('p-4', on && 'p-2')}>f</span>
      {/* ds-lint-ignore-next-line unknown-utility — fixture: kept on purpose */}
      <span className="text-heding">g</span>
      <span className="p-4 p-2">h</span>
    </div>
  )
}
`
const STYLES = `@tailwind utilities;
@layer components { .text-headline { color: red; } }
.mt-22 { margin-top: 88px; }
.badge { @apply text-heding px-2 px-2; }
`
const tw3Files = { 'package.json': PKG, [TW_CONFIG]: 'module.exports = { extraClasses: {} }\n', ...TW3_STUB(), ...MERGE_STUB, 'app/App.tsx': APP, 'app/styles.css': STYLES, 'app/cn.ts': 'export const cn = (...a) => a.join(" ")\n' }
{
  const root = project(tw3Files)
  const { out, ret, util } = await lint(root)
  expect(has(util, 'unknown-utility', /^text-heding → did you mean text-heading\?$/), 'text-heding → did you mean text-heading?')
  expect(has(util, 'unknown-utility', /^bg-primry → did you mean bg-primary\?$/), 'bg-primry → did you mean bg-primary?')
  expect(has(util, 'unknown-utility', /^hover:bg-primry\/50 → did you mean hover:bg-primary\/50\?$/), 'a variant and a modifier are kept on the suggestion (hover:bg-primary/50)')
  expect(has(util, 'unknown-utility', /^!text-heding → did you mean !text-heading\?$/), 'the ! prefix is stripped to check and kept on the suggestion')
  expect(util.find((w) => w.rule === 'unknown-utility' && w.value.startsWith('text-heding'))?.suggestions?.[0] === 'text-heading', 'the finding carries its suggestions as data')
  expect(util.some((w) => w.rule === 'unknown-utility' && w.file === 'app/styles.css' && /^text-heding/.test(w.value)), '@apply is read: text-heding in @apply is found')
  expect(!has(util, 'unknown-utility', /^bg-noise /), 'a class Tailwind makes (a plugin class) is never flagged, even beside a near one (bg-none)')
  expect(!has(util, 'unknown-utility', /^text-headline /), 'an @layer components class is never flagged (text-headline, 2 from text-heading)')
  expect(!has(util, 'unknown-utility', /^mt-22 /), 'a class a plain stylesheet selector defines is never flagged (.mt-22)')
  expect(!has(util, 'unknown-utility', /^mt-\[2\] /), 'an arbitrary value is never flagged (mt-[2], 2 from mt-2)')
  expect(!has(util, 'unknown-utility', /^text-body /), 'an identity token name is never flagged (text-body, 2 from text-bold)')
  expect(!util.some((w) => /^text- |^bg- |^bg-primary- /.test(w.value)), 'a token touching an interpolation or a + is not a class (text-${size}, bg-primary-${size}, \'bg-\' + tone)')
  expect(util.filter((w) => w.rule === 'unknown-utility' && /^text-heding /.test(w.value) && w.file === 'app/App.tsx').length === 1, 'a compared string (size === \'text-heding\') is not read, and the ignore comment suppresses its line')
  expect(ret.ignoreBlocks === undefined && /"ignore","rule":"unknown-utility"/.test(fs.readFileSync(path.join(root, '.dna/decisions.jsonl'), 'utf8')), 'the ignored finding is recorded in the decisions ledger with its reason')

  expect(has(util, 'contradicting-utilities', /^p-2 p-4 → both set padding: p-4 applies \(Tailwind's stylesheet puts it later/), 'p-2 p-4 → both set padding, p-4 applies (named from Tailwind\'s own order)')
  expect(has(util, 'contradicting-utilities', /^text-sm text-lg → both set font-size, line-height: cn\(\) keeps the later one, text-lg; remove text-sm$/), 'inside cn(): the later one is kept — named so')
  expect(util.find((w) => /^text-sm text-lg/.test(w.value))?.pair?.applies === 'text-lg', 'the pair is carried as data ({ first, second, applies })')
  expect(!has(util, 'contradicting-utilities', /md:p-2/), 'md:p-2 p-4 is not a contradiction (different variants)')
  expect(!has(util, 'contradicting-utilities', /^flex hover:flex|hover:flex flex/), 'flex hover:flex is not a contradiction')
  expect(!util.some((w) => w.rule === 'contradicting-utilities' && w.line === 8 && !/^text-sm text-lg/.test(w.value)), 'cn() arguments are different strings: the conditional branches (p-2 / p-4 / mt-2) are not compared')
  expect(!util.some((w) => w.rule === 'contradicting-utilities' && w.line === 10), 'cn(\'p-4\', on && \'p-2\') is not compared either')
  expect(!has(util, 'contradicting-utilities', /text-heading text-primary/), 'text-heading text-primary: tailwind-merge\'s custom-class guess (one "text" group) is not a finding — they set different properties')
  expect(has(util, 'contradicting-utilities', /^p-4 p-2 → both set padding: p-4 applies/), 'p-4 p-2 in a plain string: the one the stylesheet puts later applies, whatever the order written')
  expect(!has(util, 'contradicting-utilities', /^px-2 px-2/), 'a repeated class is not a contradiction with itself')
  expect(!/did not run/.test(out), 'nothing is named as not run when both rules could run')
  expect(!ret.rulesNotRun, 'no rulesNotRun on the result')
  expect((ret.errors ?? []).every((e) => e.rule !== 'unknown-utility' && e.rule !== 'contradicting-utilities'), 'both are warnings, never errors')

  // MCP dna_check reaches the same findings, with their data
  const tools = {}
  checkToolGroup.register({ tool: (name, _d, _s, handler) => { tools[name] = handler } }, async () => ({ root }))
  const payload = JSON.parse((await fullCall(tools.dna_check)({ cwd: root, only: ['lint'] })).content[0].text)
  const mcpUnknown = payload.findings?.find((f) => f.rule === 'unknown-utility' && /^text-heding/.test(f.value))
  const mcpPair = payload.findings?.find((f) => f.rule === 'contradicting-utilities' && /^text-sm text-lg/.test(f.value))
  expect(mcpUnknown?.severity === 'warn' && mcpUnknown.suggestions?.[0] === 'text-heading', 'MCP dna_check: an unknown-utility finding with its suggestions')
  expect(mcpPair?.pair?.applies === 'text-lg', 'MCP dna_check: a contradicting-utilities finding with its pair')
}

// ── 1b. the project's own cn() is the conflict model when the config names it ──
{
  // a naive cn(): one group per utility prefix, variants NOT told apart
  const naive = `export const cn = (s) => { const out = new Map(); for (const t of String(s).split(/\\s+/).filter(Boolean)) out.set(t.split(':').pop().split('-')[0], t); return [...out.values()].join(' ') }\n`
  const root = project({ ...tw3Files, 'app/naive-cn.mjs': naive, 'app/App.tsx': 'export const A = () => <div className="md:p-2 p-4 hover:mt-2 mt-2">x</div>\nexport const B = () => <div className="p-2 p-4">y</div>\n' }, { config: CONFIG({ cn: { module: 'app/naive-cn.mjs' } }) })
  const { util } = await lint(root)
  expect(has(util, 'contradicting-utilities', /^p-2 p-4 → both set padding/), 'cn.module configured: the project\'s cn() is the conflict model (p-2 p-4)')
  expect(!util.some((w) => w.rule === 'contradicting-utilities' && w.line === 1), 'only classes with the same variants are compared, even when the conflict model does not tell variants apart (md:p-2 p-4, hover:mt-2 mt-2)')
}

// ── 1c. a diff run checks the changed lines only, and asks nothing when none hold a class ──
{
  const GITC = ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false']
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: path.join(tmp, 'no-gitconfig') }
  const git = (cwd, ...args) => spawnSync('git', [...GITC, ...args], { cwd, encoding: 'utf8', env })
  const root = project({ ...tw3Files, 'app/App.tsx': 'export const A = () => <div className="text-heding p-2 p-4">x</div>\n' })
  if (git(root, 'init', '-q').status !== 0) console.log('  - skipped: diff run — git is not available')
  else {
    git(root, 'config', 'maintenance.auto', 'false'); git(root, 'config', 'gc.auto', '0')
    git(root, 'add', '-A'); git(root, 'commit', '-qm', 'base')
    const before = await lint(root, { audit: false })
    fs.appendFileSync(path.join(root, 'app/App.tsx'), 'export const B = () => <div className="bg-primry">y</div>\n')
    const after = await lint(root, { audit: false })
    expect(before.util.length === 0 && !before.ret.rulesNotRun, 'diff run, no changed line: no finding and nothing asked')
    expect(after.util.length === 1 && has(after.util, 'unknown-utility', /^bg-primry → did you mean bg-primary\?$/) && after.util[0].line === 2, 'diff run: only the changed line\'s class is checked (bg-primry on line 2; the committed text-heding / p-2 p-4 are not)')
  }
}

// ── 2. the rules can be turned off; projects without these classes are unchanged ──
{
  const root = project(tw3Files, { config: CONFIG({ rules: { 'unknown-utility': { severity: 'off' }, 'contradicting-utilities': { severity: 'off' } } }) })
  const { out, util } = await lint(root)
  expect(util.length === 0 && !/unknown-utility|contradicting-utilities/.test(out.replace(/\n.*trust-decision[\s\S]*$/, '')), 'both rules off in "rules": no finding and no line about them')
}
{
  const clean = { 'package.json': PKG, [TW_CONFIG]: 'module.exports = {}\n', ...TW3_STUB(), ...MERGE_STUB, 'app/App.tsx': 'export const A = () => <div className="p-2 text-heading md:p-4 bg-primary">x</div>\n' }
  const on = await lint(project(clean))
  const off = await lint(project(clean, { config: CONFIG({ rules: { 'unknown-utility': { severity: 'off' }, 'contradicting-utilities': { severity: 'off' } } }) }))
  const head = (o) => o.split('\n').find((l) => /ds-lint/.test(l))
  expect(on.util.length === 0 && head(on.out) === head(off.out) && /^✓ ds-lint clean/.test(head(on.out)), 'a Tailwind project with no such classes: the same ✓ headline as with both rules off, and no finding')
}
{
  // no Tailwind setup at all: the rules are not in the table — a project runs as before
  const root = project({ 'app/App.tsx': 'export const A = () => <div className="text-heding p-2 p-4">x</div>\n' })
  const cfg = loadConfig(root)
  const { out, util, ret } = await lint(root)
  expect(!('unknown-utility' in cfg.rules) && !('contradicting-utilities' in cfg.rules), 'no Tailwind setup (no tailwind.config.*, no Tailwind dependency): neither rule is in the rule table')
  expect(util.length === 0 && !/unknown-utility|contradicting-utilities|did not run/.test(out) && !ret.rulesNotRun, 'no Tailwind setup: no finding, no line, nothing on the result')
}

// ── 3. every way the rules cannot run is one named line ──────────────────────
{
  const root = project({ [TW_CONFIG]: 'module.exports = {}\n', 'app/App.tsx': 'export const A = () => <div className="text-heding p-2 p-4">x</div>\n' })
  const { out, ret } = await lint(root)
  const nr = ret.rulesNotRun ?? []
  expect(nr.some((r) => r.rule === 'unknown-utility' && r.reason === 'tailwind-not-installed' && r.unchecked === 3), 'a Tailwind config, no tailwindcss installed: unknown-utility did not run (tailwind-not-installed), its 3 class names not checked')
  expect(nr.some((r) => r.rule === 'contradicting-utilities' && r.reason === 'tailwind-not-installed' && /decides each pair on Tailwind's own CSS/.test(r.detail)), '…and contradicting-utilities did not run either, on its own line (it decides each pair on Tailwind\'s CSS)')
  expect(/To turn the rule off: "rules": \{ "unknown-utility": \{ "severity": "off" \} \}/.test(out) && /To turn the rule off: "rules": \{ "contradicting-utilities": \{ "severity": "off" \} \}/.test(out), 'each not-run line says how to turn its rule off')
  expect(/⚠ unknown-utility did not run \(tailwind-not-installed\) — .*3 class names not checked against your Tailwind — dna does not guess without it/.test(out), 'the line names the rule, the reason, how to fix it and what was not checked')
  expect(/^⚠ ds-lint clean — .* unknown-utility not run · contradicting-utilities not run/m.test(out), 'the headline is ⚠, never ✓, and says which rules did not run')
  expect((ret.warnings ?? []).length === 0, 'nothing is guessed: no finding')
}
{
  const root = project({ 'package.json': PKG, [TW_CONFIG]: 'module.exports = {}\n', ...TW3_STUB('2.2.19'), 'app/App.tsx': 'export const A = () => <div className="text-heding">x</div>\n' })
  const { ret } = await lint(root)
  expect(ret.rulesNotRun?.[0]?.reason === 'tailwind-version-unsupported' && /tailwindcss 2\.2\.19/.test(ret.rulesNotRun[0].detail), 'Tailwind 2: did not run (tailwind-version-unsupported), the version named')
}
{
  const root = project({ 'package.json': PKG, [TW_CONFIG]: 'module.exports = { hang: true }\n', ...TW3_STUB(), 'app/App.tsx': 'export const A = () => <div className="text-heding">x</div>\n' })
  const started = Date.now()
  const { ret } = await lint(root, { limits: { utilityTimeoutMs: 1500 } })
  expect(ret.rulesNotRun?.[0]?.reason === 'tailwind-timeout' && Date.now() - started < 15000, 'a Tailwind that never answers: stopped at the limit, did not run (tailwind-timeout)')
}
{
  const root = project({ 'package.json': PKG, ...TW4_STUB, 'app/App.tsx': 'export const A = () => <div className="text-heding">x</div>\n' })
  const { ret } = await lint(root)
  expect(ret.rulesNotRun?.[0]?.reason === 'tailwind-entry-not-found', 'Tailwind 4 with no stylesheet that imports it: did not run (tailwind-entry-not-found)')
}

// ── 4. Tailwind 4 (stub): the design system, and classes of the stylesheets it loads ──
{
  const root = project({ 'package.json': PKG, ...TW4_STUB, ...MERGE_STUB, 'app/app.css': '@import "tailwindcss";\n', 'app/App.tsx': 'export const A = () => <div className="text-heding text-headline bg-noise p-2 p-4">x</div>\n' })
  const { util } = await lint(root)
  expect(has(util, 'unknown-utility', /^text-heding → did you mean text-heading\?$/), 'Tailwind 4: text-heding → did you mean text-heading?')
  expect(!has(util, 'unknown-utility', /^text-headline /), 'Tailwind 4: a class defined in a stylesheet Tailwind loads (not one dna scans) is never flagged')
  expect(has(util, 'contradicting-utilities', /^p-2 p-4 → both set padding/), 'Tailwind 4: p-2 p-4 is a contradiction')
}

// ── 4b. review round 1: a class is only "removed" when it has no effect left ───
{
  // pairVerdict: the class that loses must be fully covered by the one that applies
  const pl = { propsI: ['padding-left'], propsJ: ['padding-left', 'padding-right'] }
  expect(pairVerdict('pl-4', 'px-2', { ...pl, cssLater: 'i' }, null) === null, 'pairVerdict: pl-4 px-2, pl-4 later in the stylesheet → px-2 still sets padding-right: no finding')
  expect(pairVerdict('px-2', 'pl-4', { propsI: pl.propsJ, propsJ: pl.propsI, cssLater: 'j' }, null) === null, 'pairVerdict: px-2 pl-4, pl-4 applies → px-2 is not covered: no finding')
  expect(/^both set padding-left: px-2 applies .*remove pl-4$/.test(pairVerdict('pl-4', 'px-2', { ...pl, cssLater: 'j' }, null)?.text ?? ''), 'pairVerdict: when px-2 applies, pl-4 is fully covered: remove pl-4')
  expect(/cn\(\) keeps the later one, px-2; remove pl-4$/.test(pairVerdict('pl-4', 'px-2', pl, 'cn')?.text ?? '') && pairVerdict('px-2', 'pl-4', { propsI: pl.propsJ, propsJ: pl.propsI }, 'cn') === null, 'pairVerdict in cn(): remove the earlier only when the later covers every property it sets')
  expect(pairVerdict('a', 'b', { propsI: ['x'], propsJ: ['x', 'y'], cssLater: null }, null) === null && /depends on the order/.test(pairVerdict('a', 'b', { propsI: ['x'], propsJ: ['x'], cssLater: null }, null)?.text ?? ''), 'pairVerdict: order not known → only equal property sets, no class named')
  // #473 review — inside a classHelpers helper not known to merge: equal sets only, "keep one", even when the stylesheet order is known
  expect(pairVerdict('pl-4', 'px-2', { ...pl, cssLater: 'j' }, null, 'myCx') === null && pairVerdict('a', 'b', { propsI: ['x'], propsJ: ['x'], cssLater: 'j' }, null, 'myCx')?.applies === null && /whether myCx\(\) merges, which dna does not know; keep one$/.test(pairVerdict('a', 'b', { propsI: ['x'], propsJ: ['x'], cssLater: 'j' }, null, 'myCx')?.text ?? ''), 'pairVerdict in a helper not known to merge: equal property sets only, "keep one", no winner')
  // #459 — Tailwind 4's logical shorthands, offline (the property sets Tailwind 4 writes)
  const v4pl = { propsI: ['padding-left'], propsJ: ['padding-inline'] }
  expect(pairVerdict('pl-4', 'px-2', v4pl, 'cn')?.text === 'pl-4 sets padding-left; px-2 sets padding-inline, which includes it: cn() keeps the later one, px-2; remove pl-4', 'v4 pairVerdict in cn(): padding-inline covers padding-left, and each class is named with the property it really writes (#472)')
  expect(pairVerdict('pl-4', 'px-2', { ...v4pl, cssLater: 'j' }, null)?.text === "pl-4 sets padding-left; px-2 sets padding-inline, which includes it: px-2 applies (Tailwind's stylesheet puts it later, whatever the order written); remove pl-4", 'v4 pairVerdict, plain string, px-2 applies: the same wording (#472)')
  expect(pairVerdict('a', 'b', { propsI: ['padding-left', 'padding-right'], propsJ: ['padding-inline'] }, 'cn')?.text === 'a sets padding-left, padding-right; b sets padding-inline, which includes them: cn() keeps the later one, b; remove a', 'pairVerdict: two properties covered by one shorthand → "which includes them" (#472)')
  expect(pairVerdict('px-2', 'px-4', { propsI: ['padding-inline'], propsJ: ['padding-inline'] }, 'cn')?.text === 'both set padding-inline: cn() keeps the later one, px-4; remove px-2', 'v4 pairVerdict: two classes writing the same property keep "both set" (#472)')
  expect(pairVerdict('px-2', 'pl-4', { propsI: v4pl.propsJ, propsJ: v4pl.propsI }, 'cn') === null, 'v4 pairVerdict: padding-left does not cover padding-inline')
  expect(pairVerdict('pl-4', 'px-2', { ...v4pl, cssLater: 'i' }, null) === null, 'v4 pairVerdict, plain string, pl-4 applies: px-2 still sets padding-right — no finding')
  const bt = { propsI: ['border-top-style', 'border-top-width'], propsJ: ['border-block-style', 'border-block-width'] }
  expect(pairVerdict('border-t-2', 'border-y', bt, 'cn')?.text === 'border-t-2 sets border-top-style, border-top-width; border-y sets border-block-style, border-block-width, which include them: cn() keeps the later one, border-y; remove border-t-2', 'v4 pairVerdict: border-block-style/-width cover border-top-style/-width, each named (#472)')
  expect(pairVerdict('border-t-2', 'border-y', { propsI: ['border-top-style', 'border-top-width'], propsJ: ['border-block-width'] }, 'cn') === null, 'v4 pairVerdict: border-block-width alone does not cover border-top-style: no finding')
  expect(pairVerdict('p-2', 'px-4', { propsI: ['padding'], propsJ: ['padding-inline'] }, 'cn') === null, 'v4 pairVerdict: padding-inline does not cover padding (not mapped)')
  expect([...expandLogical(new Set(['padding-inline']))].sort().join() === 'padding-inline,padding-inline-end,padding-inline-start,padding-left,padding-right', 'expandLogical: padding-inline → left, right and its own start/end')
  expect(expandLogical(new Set(['padding-left', 'padding-right'])).has('padding-inline') && !expandLogical(new Set(['padding-left'])).has('padding-inline'), 'expandLogical: the shorthand is added back only when both physical sides are set')
  const pr = propsOfRoot(parseStylesheet('a.css', '@property --tw-shadow { syntax: "*"; inherits: false; initial-value: 0 }\n.x { --tw-shadow: 0 1px; box-shadow: var(--tw-shadow) }'))
  expect([...pr].join() === 'box-shadow', 'propsOfRoot: @property descriptors (syntax, inherits, initial-value) are not properties a class sets')

  const root = project({ 'package.json': PKG, [TW_CONFIG]: 'module.exports = {}\n', ...TW3_STUB(), ...MERGE_STUB, 'app/App.tsx': `import { cn } from './cn'
export const A = () => <div className="pl-4 px-2">x</div>
export const B = () => <div className={cn('pl-4 px-2')}>y</div>
export const C = () => <div className="shadow-sm shadow-lg">z</div>
` })
  const { util } = await lint(root)
  expect(!util.some((w) => w.line === 2), 'plain "pl-4 px-2": pl-4 applies and px-2 still sets the right padding — no finding (never "remove px-2")')
  expect(has(util, 'contradicting-utilities', /^pl-4 px-2 → both set padding-left: cn\(\) keeps the later one, px-2; remove pl-4$/), 'cn(\'pl-4 px-2\'): cn() drops pl-4 and px-2 covers it — reported')
  expect(has(util, 'contradicting-utilities', /^shadow-sm shadow-lg → both set box-shadow: shadow-lg applies/), 'an @property rule\'s descriptors are not named, and do not feed the comparison (both set box-shadow)')
}
{
  // Lead decision: tailwind-merge alone (no Tailwind to ask) is a guess — the rule does not run
  const root = project({ [TW_CONFIG]: 'module.exports = {}\n', ...MERGE_STUB, 'app/App.tsx': 'export const A = () => <div className="text-heading text-shadowy p-2 p-4">x</div>\n' })
  const { util, ret } = await lint(root)
  expect(util.length === 0 && ret.rulesNotRun?.some((r) => r.rule === 'contradicting-utilities' && r.reason === 'tailwind-not-installed'), 'tailwind-merge installed, Tailwind not: contradicting-utilities does not run (named), no finding from tailwind-merge\'s guess')
}
{
  // Tailwind 4: a package stylesheet whose exports map does not list ./package.json, a workspace
  // package linked into node_modules, and an @import that does not resolve, named as such
  const files = {
    'package.json': PKG, ...TW4_STUB, ...MERGE_STUB,
    'node_modules/anim-css/package.json': JSON.stringify({ name: 'anim-css', exports: { '.': { style: './dist/anim.css', import: './dist/index.mjs' } } }),
    'node_modules/anim-css/dist/anim.css': '.animate-x { color: red }\n',
    'packages/ui/package.json': JSON.stringify({ name: '@acme/ui', exports: { '.': { default: './ui.css' }, './extra': { style: './extra.css' } } }),
    'packages/ui/ui.css': '.text-ui { color: red }\n', 'packages/ui/extra.css': '.text-extra { color: red }\n',
    'app/App.tsx': 'export const A = () => <div className="text-heding">x</div>\n',
  }
  const root = project({ ...files, 'app/app.css': '@import "tailwindcss";\n@import "anim-css";\n@import "@acme/ui";\n@import "@acme/ui/extra";\n' })
  fs.mkdirSync(path.join(root, 'node_modules/@acme'), { recursive: true })
  fs.symlinkSync(path.join(root, 'packages/ui'), path.join(root, 'node_modules/@acme/ui'), 'junction')
  const ok = await lint(root)
  expect(!ok.ret.rulesNotRun && has(ok.util, 'unknown-utility', /^text-heding → did you mean text-heading\?$/), 'Tailwind 4: @import of a package with an exports map (no ./package.json in it) and of a linked workspace package resolve; the rules run')
  const bad = await lint(project({ ...files, 'app/app.css': '@import "tailwindcss";\n@import "nope-css";\n' }))
  const nr = bad.ret.rulesNotRun?.[0]
  expect(nr?.reason === 'stylesheet-import-failed' && /@import "nope-css" \(from app\) could not be read/.test(nr.detail) && !/could not be loaded/.test(nr.detail), 'an @import that does not resolve is named as that @import (stylesheet-import-failed), not as "Tailwind could not be loaded"')
}

// ── 4c. the child never outlives dna (SIGTERM, SIGKILL) ───────────────────────
if (process.platform === 'win32') console.log('  - skipped: parent SIGTERM / SIGKILL — POSIX signals')
else for (const signal of ['SIGTERM', 'SIGKILL']) {
  const pidFile = path.join(tmp, `child-${signal}.pid`)
  const root = project({ 'package.json': PKG, [TW_CONFIG]: `module.exports = { hang: true, pidFile: ${JSON.stringify(pidFile)} }\n`, ...TW3_STUB(), 'app/App.tsx': 'export const A = () => <div className="text-heding">x</div>\n' })
  const driver = path.join(tmp, `driver-${signal}.mjs`)
  // #459 — the driver records every SIGKILL sent to a child process (it wraps
  // `ChildProcess.prototype.kill`), so the exit handler's kill is read from a file, not guessed from
  // how soon the child is gone
  const killLog = path.join(tmp, `kills-${signal}.log`)
  fs.writeFileSync(driver, `import fs from 'node:fs'
import { ChildProcess } from 'node:child_process'
import { runLint } from ${JSON.stringify(new URL('../core/index.mjs', import.meta.url).href)}
const kill = ChildProcess.prototype.kill
ChildProcess.prototype.kill = function (sig) { if (sig === 'SIGKILL') fs.appendFileSync(${JSON.stringify(killLog)}, this.pid + ' SIGKILL\\n'); return kill.apply(this, arguments) }
console.log = () => {}
await runLint({ root: ${JSON.stringify(root)}, audit: true })
`)
  const { spawn } = await import('node:child_process')
  const parent = spawn(process.execPath, [driver], { stdio: 'ignore' })
  const alive = (pid) => { try { process.kill(pid, 0); return true } catch (e) { return e.code !== 'ESRCH' } }
  const wait = async (cond, ms) => { const end = Date.now() + ms; while (Date.now() < end) { if (cond()) return true; await new Promise((r) => setTimeout(r, 100)) } return cond() }
  const started = await wait(() => fs.existsSync(pidFile) && fs.readFileSync(pidFile, 'utf8').length > 0, 20_000)
  const pid = started ? Number(fs.readFileSync(pidFile, 'utf8')) : null
  const exited = new Promise((r) => parent.once('exit', r))
  parent.kill(signal)
  await exited
  // SIGTERM: dna's exit handler sends the child a SIGKILL before dna itself ends — read from the
  // driver's record, which is written before `parent` exits, so there is no window to wait out;
  // SIGKILL runs no handler, and the child's watchdog thread ends it within about a second
  const kills = fs.existsSync(killLog) ? fs.readFileSync(killLog, 'utf8').split('\n').filter(Boolean) : []
  const sent = pid != null && kills.includes(`${pid} SIGKILL`)
  const gone = pid != null && await wait(() => !alive(pid), 6_000)
  if (pid != null && alive(pid)) { try { process.kill(pid, 'SIGKILL') } catch { /* gone */ } }
  try { parent.kill('SIGKILL') } catch { /* gone */ }
  if (signal === 'SIGTERM') expect(sent, 'dna killed with SIGTERM: its exit handler sent the child a SIGKILL (recorded by the driver)')
  expect(started && gone, `the child asking a hung Tailwind ends when dna is killed with ${signal}${signal === 'SIGKILL' ? ' (its watchdog thread)' : ' (the exit handler)'}`)
}

// ── 5. real Tailwind 3 and 4 ─────────────────────────────────────────────────
function installOffline(dir, specs) {
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'fixture', private: true }))
  const npm = process.env.npm_execpath && fs.existsSync(process.env.npm_execpath) ? [process.execPath, [process.env.npm_execpath]] : [process.platform === 'win32' ? 'npm.cmd' : 'npm', []]
  // #524 (m): under `npm publish --dry-run` npm_config_dry_run=true reaches this child, and a dry-run install installs nothing
  const fixtureInstallEnv = () => { const e = { ...process.env }; for (const k of Object.keys(e)) if (k.toLowerCase() === 'npm_config_dry_run') delete e[k]; return e }
  const r = spawnSync(npm[0], [...npm[1], 'install', '--offline', '--no-audit', '--no-fund', '--ignore-scripts', '--no-package-lock', '--loglevel=error', ...specs], { cwd: dir, encoding: 'utf8', timeout: 90_000, env: fixtureInstallEnv() })
  if (r.error || r.status !== 0) return (r.error?.message ?? r.stderr ?? '').split('\n').map((l) => l.trim()).find(Boolean) || `exit ${r.status}`
  return null
}
const REAL_APP = `import { cn } from './cn'
export function App({ on }) {
  return (
    <div className="text-heding bg-primry p-2 p-4 md:p-2 prose bg-noise text-headline mt-[2]">
      <span className={cn('text-sm text-lg', on ? 'p-2' : 'p-4')}>a</span>
      <span className="text-heading text-primary p-[13px]">b</span>
      <span className="pl-4 px-2 border-t-2 border-y mt-2 my-4 left-4 inset-x-0 rounded-tl-none rounded-t-lg">c</span>
      <span className={cn('pl-4 px-2')}>d</span>
      <span className={cn('mt-2 my-4 left-4 inset-x-0 border-t-2 border-y')}>e</span>
      <span className={cn('border-l-red-500 border-x-blue-500')}>f</span>
    </div>
  )
}
`
const realChecks = (label, util, out, v4 = false) => {
  // #472 — Tailwind 3 writes the physical sides, so "both set" is true and byte-identical; on
  // Tailwind 4 the broader class writes a logical shorthand, and each class's own property is named
  const sets = (l, lp, w, wp, them = false) => (v4 ? `${l} sets ${lp}; ${w} sets ${wp}, which ${wp.includes(', ') ? 'include' : 'includes'} ${them ? 'them' : 'it'}` : `both set ${lp}`)
  const esc = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  expect(!util.some((w) => w.rule === 'contradicting-utilities' && w.line === 7), `${label}: partial overrides (pl-4 px-2, border-t-2 border-y, mt-2 my-4, left-4 inset-x-0, rounded-tl-none rounded-t-lg) are never "remove" findings: the broader class still has an effect`)
  expect(has(util, 'unknown-utility', /^text-heding → did you mean text-heading\?$/), `${label}: text-heding → did you mean text-heading?`)
  expect(has(util, 'unknown-utility', /^bg-primry → did you mean bg-primary\?$/), `${label}: bg-primry → did you mean bg-primary?`)
  expect(!util.some((w) => w.rule === 'unknown-utility' && /^(prose|bg-noise|text-headline|p-\[13px\]|mt-\[2\]) /.test(w.value)), `${label}: a plugin class (bg-noise, prose), an @layer components class and arbitrary values are never flagged`)
  expect(has(util, 'contradicting-utilities', /^p-2 p-4 → both set padding: p-4 applies/), `${label}: p-2 p-4 → both set padding, p-4 applies`)
  expect(has(util, 'contradicting-utilities', /^text-sm text-lg → both set font-size, line-height: cn\(\) keeps the later one, text-lg/), `${label}: text-sm text-lg inside cn() → the later one is kept`)
  expect(!has(util, 'contradicting-utilities', /md:p-2|text-heading text-primary/) && !util.some((w) => w.rule === 'contradicting-utilities' && w.line === 5 && /p-2 p-4|p-4 p-2/.test(w.value)), `${label}: md:p-2 p-4, the cn() branches and text-heading text-primary are not contradictions`)
  // #459 — Tailwind 4 writes px-2 / my-4 / inset-x-0 / border-y as logical shorthands (padding-inline, …):
  // they still cover the physical side the narrower class sets, inside cn() (which drops the earlier)
  expect(has(util, 'contradicting-utilities', new RegExp(`^pl-4 px-2 → ${esc(sets('pl-4', 'padding-left', 'px-2', 'padding-inline'))}: cn\\(\\) keeps the later one, px-2; remove pl-4$`)), `${label}: cn('pl-4 px-2') is flagged — px-2 covers pl-4 (on Tailwind 4 through padding-inline, named as such)`)
  expect(util.some((w) => w.rule === 'contradicting-utilities' && w.line === 9 && new RegExp(`^mt-2 my-4 → ${esc(sets('mt-2', 'margin-top', 'my-4', 'margin-block'))}: cn\\(\\) keeps the later one, my-4; remove mt-2$`).test(w.value)), `${label}: cn('mt-2 my-4 …') flags mt-2 under my-4`)
  expect(util.some((w) => w.rule === 'contradicting-utilities' && w.line === 9 && new RegExp(`^left-4 inset-x-0 → ${esc(sets('left-4', 'left', 'inset-x-0', 'inset-inline'))}: cn\\(\\) keeps the later one, inset-x-0; remove left-4$`).test(w.value)), `${label}: cn('… left-4 inset-x-0') flags left-4 under inset-x-0`)
  expect(util.some((w) => w.rule === 'contradicting-utilities' && w.line === 9 && new RegExp(`^border-t-2 border-y → ${v4 ? 'border-t-2 sets border-top-\\S.*; border-y sets border-block-\\S.*, which include them' : 'both set .*'}: cn\\(\\) keeps the later one, border-y; remove border-t-2$`).test(w.value)), `${label}: cn('… border-t-2 border-y') flags border-t-2 under border-y`)
  expect(util.some((w) => w.rule === 'contradicting-utilities' && w.line === 10 && new RegExp(`^border-l-red-500 border-x-blue-500 → ${v4 ? esc(sets('border-l-red-500', 'border-left-color', 'border-x-blue-500', 'border-inline-color')) : 'both set .*'}: cn\\(\\) keeps the later one, border-x-blue-500; remove border-l-red-500$`).test(w.value)), `${label}: cn('border-l-red-500 border-x-blue-500') flags the left colour under the x colour`)
  expect(!util.some((w) => w.rule === 'contradicting-utilities' && w.line === 8 && /^px-2 pl-4/.test(w.value)), `${label}: nothing flags px-2 for pl-4`)
  expect(!/did not run/.test(out), `${label}: both rules ran`)
}
{
  const dir = path.join(tmp, 'real3')
  const problem = installOffline(dir, ['tailwindcss@3.4.17', 'tailwind-merge@2.6.0', '@tailwindcss/typography@0.5.15'])
  if (problem) console.log(`  - skipped: real Tailwind 3 — not installable offline from the npm cache (${problem})`)
  else {
    write(dir, {
      '.dna/identity.yaml': IDENTITY, 'ds-lint.config.json': CONFIG(),
      [TW_CONFIG]: `const plugin = require('tailwindcss/plugin')
module.exports = { content: ['./app/**/*.tsx'], theme: { extend: { colors: { primary: '#123456' }, fontSize: { heading: '24px' } } },
  plugins: [require('@tailwindcss/typography'), plugin(({ addUtilities }) => addUtilities({ '.bg-noise': { 'background-image': 'url(n.png)' } }))] }
`,
      'app/styles.css': '@tailwind utilities;\n@layer components { .text-headline { color: red; } }\n',
      'app/cn.ts': 'export const cn = (...a) => a.join(" ")\n', 'app/App.tsx': REAL_APP,
    })
    const { util, out } = await lint(dir)
    realChecks('real Tailwind 3.4', util, out)
    // #473 review — a `classHelpers` helper: a bare name is not known to merge (only two classes
    // setting the same properties are reported, as "keep one"); `{ "merges": true }` is read like cn
    const HELPERS = [
      'export const A = () => <div className={myCx("pl-4 px-2")} />', // 1
      'export const B = () => <div className={myCx("px-4 px-2")} />', // 2
      'export const C = () => <div className={myMerge("pl-4 px-2")} />', // 3
      'export const D = () => <div className={myMerge("px-4 px-2")} />', // 4
      '',
    ].join('\n')
    write(dir, { 'app/App.tsx': HELPERS, 'ds-lint.config.json': CONFIG({ classHelpers: ['myCx', { name: 'myMerge', merges: true }] }) })
    const h = (await lint(dir)).util.filter((w) => w.rule === 'contradicting-utilities')
    const on = (line) => h.filter((w) => w.line === line).map((w) => w.value)
    expect(on(1).length === 0, `real Tailwind 3.4: myCx("pl-4 px-2") with a bare classHelpers name — no finding (merging not known; px-2 still sets the right padding) (got ${JSON.stringify(on(1))})`)
    expect(on(2).length === 1 && /^px-4 px-2 → both set padding-left, padding-right: which one applies depends on whether myCx\(\) merges, which dna does not know; keep one$/.test(on(2)[0]), `real Tailwind 3.4: myCx("px-4 px-2") — "keep one", no winner named (got ${JSON.stringify(on(2))})`)
    expect(on(3).length === 1 && /: myMerge\(\) keeps the later one, px-2; remove pl-4$/.test(on(3)[0]), `real Tailwind 3.4: { "name": "myMerge", "merges": true } is read like cn: pl-4 px-2 → remove pl-4 (got ${JSON.stringify(on(3))})`)
    expect(on(4).length === 1 && /: myMerge\(\) keeps the later one, px-2; remove px-4$/.test(on(4)[0]), `real Tailwind 3.4: myMerge("px-4 px-2") → remove px-4 (got ${JSON.stringify(on(4))})`)
  }
}
{
  const dir = path.join(tmp, 'real4')
  const problem = installOffline(dir, ['tailwindcss@4.1.11', 'tailwind-merge@3.3.1', 'tw-animate-css@1.3.4'])
  if (problem) console.log(`  - skipped: real Tailwind 4 — not installable offline from the npm cache (${problem})`)
  else {
    write(dir, {
      '.dna/identity.yaml': IDENTITY, 'ds-lint.config.json': CONFIG(),
      'app/app.css': '@import "tailwindcss";\n@import "tw-animate-css";\n@plugin "./noise.js";\n@theme { --color-primary: #123456; --text-heading: 24px; }\n@utility prose { max-width: 65ch; }\n@layer components { .text-headline { color: red; } }\n',
      'app/noise.js': "module.exports = function ({ addUtilities }) { addUtilities({ '.bg-noise': { 'background-image': 'url(n.png)' } }) }\n",
      'app/cn.ts': 'export const cn = (...a) => a.join(" ")\n', 'app/App.tsx': REAL_APP,
    })
    const { util, out } = await lint(dir)
    realChecks('real Tailwind 4.1 (with shadcn\'s @import "tw-animate-css")', util, out, true)
    expect(!util.some((w) => w.rule === 'unknown-utility' && /^animate-/.test(w.value)), 'real Tailwind 4.1: tw-animate-css loaded — its classes are real')
  }
}

fs.rmSync(tmp, { recursive: true, force: true })
if (failures) { console.log(`\n✗ utility classes — ${failures} failure(s)`); process.exit(1) }
console.log('\n✓ utility classes — all passed')
