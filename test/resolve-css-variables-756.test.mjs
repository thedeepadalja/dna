#!/usr/bin/env node
/**
 * Issue #756 — `dna resolve` / `dna_resolve` answer a length from the project's CSS custom properties,
 * never with a label dna generated, and say "`dna check` would flag this literal" only where it is true.
 *
 *   [issue]     the issue's project, on both engines: 8px, 16px, 0.5rem; `--spacing-*` on the spacing axis
 *   [seen]      a size only seen in usage: no token name; a size found nowhere: not-a-token, as before
 *   [label]     what makes `radius-8` a label is what the identity records, not how the name looks
 *   [vars]      theme and media blocks, `tokenScopes`, rem, aliases, unread values, bare numbers, many holders
 *   [alias]     an alias is named for the value it has where it is declared, never for an override's
 *   [flags]     the "would flag" answer compared with real `dna check` runs, on both engines
 *   [same]      Tailwind 3, `@theme`, DTCG and named identity entries: the matches 0.2.45 gave
 *   [theme]     lengths a Tailwind 4 `@theme` declares, where the identity's tokens do not hold them
 *   [mcp]       dna_resolve returns the same matches as the command
 *   [check]     resolve changes no model map and no finding
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { runLint, runResolve, runStart, formatResolve } from '../core/index.mjs'
import { withEngine } from '../core/engine.mjs'
import { resolveToolGroup } from '../mcp/tools/resolve-tools.mjs'

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'dna.mjs')
const CONFIG = ['ds-lint', 'config', 'json'].join('.') // the fixture's dna config file name
const TW = ['tailwind', 'config', 'cjs'].join('.') // the fixture's theme config file name
const ENGINES = ['learned', 'old']
const J = JSON.stringify
const FLAG = '`dna check` would flag this literal.'
const NO_AXIS = 'a declared length, its name does not say what it is for'
let failures = 0
const expect = (cond, msg, detail) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`); if (detail !== undefined) console.log(`      ${String(detail).split('\n').join('\n      ')}`) } else console.log(`  ✓ ${msg}`) }
const same = (got, want, msg) => expect(J(got) === J(want), msg, `got  ${J(got)}\nwant ${J(want)}`)

console.log('\ndna resolve and the lengths a project declares as CSS variables (issue #756)')

const tmps = []
const w = (root, f, c) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), c) }
async function quiet(fn) {
  const log = console.log, err = console.error, write = process.stderr.write
  console.log = () => {}; console.error = () => {}; process.stderr.write = () => true
  try { return await fn() } finally { console.log = log; console.error = err; process.stderr.write = write }
}
/** A project in web/, with its identity from `dna start` unless the files hold one. */
async function project(files, config = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-756-'))
  tmps.push(root)
  w(root, CONFIG, J({ includePaths: ['web'], tokenSources: ['web/tokens.css'], ...config }))
  for (const [f, c] of Object.entries(files)) w(root, f, c)
  if (!files['.dna/identity.yaml']) await quiet(() => runStart({ root, yes: true }))
  return root
}
const ask = (root, value, engine = 'learned') => withEngine(engine, () => quiet(() => runResolve({ root, value })))
const names = (r) => r.matches.map((m) => [m.axis, m.token])
const mcpTools = {}
resolveToolGroup.register({ tool: (n, _d, _s, h) => { mcpTools[n] = h } }, async () => ({ root: process.cwd() }))
const askMcp = async (root, value, engine) => JSON.parse((await quiet(() => mcpTools.dna_resolve({ value, cwd: root, engine }))).content[0].text)

const sheet = (step) => `:root { --${step}-2: 8px; --${step}-4: 16px; --radius-md: 8px; --brand: #0055aa; }
.card { padding: var(--${step}-2); margin: 16px; border-radius: var(--radius-md); color: var(--brand); }
`

// ── [issue] ───────────────────────────────────────────────────────────────────────────────────
const issue = await project({ 'web/tokens.css': sheet('space') })
for (const engine of ENGINES) {
  const eight = await ask(issue, '8px', engine)
  same(names(eight), [['radius', '--radius-md'], [null, '--space-2']], `[issue] ${engine}: 8px names --radius-md and --space-2, not radius-8`)
  same(names(await ask(issue, '16px', engine)), [[null, '--space-4']], `[issue] ${engine}: 16px names --space-4`)
  same((await ask(issue, '0.5rem', engine)).matches, eight.matches, `[issue] ${engine}: 0.5rem is 8px`)
  const text = formatResolve(await ask(issue, '16px', engine))
  expect(text.includes(`--space-4 (${NO_AXIS})`) && !text.includes('would flag'), `[issue] ${engine}: a declared length is not said to be flagged, and its name is said to place it nowhere`, text)
}
{
  const r = spawnSync(process.execPath, [BIN, 'resolve', '8px'], { cwd: issue, encoding: 'utf8' })
  expect(r.status === 0 && r.stdout.trimEnd() === `✓ '8px' resolves to:\n    radius   --radius-md\n    —        --space-2 (${NO_AXIS})\n  (2 tokens hold this value — use the one for the property you're setting)`, '[issue] the command prints both', r.stdout + r.stderr)
  const spacing = await project({ 'web/tokens.css': sheet('spacing') })
  same(names(await ask(spacing, '8px')), [['radius', '--radius-md'], ['spacing', '--spacing-2']], '[issue] --spacing-2 is on the spacing axis')
  same(names(await ask(spacing, '16px')), [['spacing', '--spacing-4']], '[issue] --spacing-4 is on the spacing axis')
  same(names(await ask(issue, '-8px')), [], '[issue] but a radius does not answer for a negative length, nor does a name with no axis')
  same(names(await ask(spacing, '-16px')), [['spacing', '--spacing-4']], '[issue] a negative length is read as the spacing step of its magnitude, as other steps are')
}

// ── [seen] ────────────────────────────────────────────────────────────────────────────────────
const used = await project({ 'web/tokens.css': ':root { --brand: #0055aa; }\n', 'web/a.css': '.a { border-radius: 10px; font-size: 15px; margin: 22px; }\n' })
for (const engine of ENGINES) {
  const at = async (v) => { const r = await ask(used, v, engine); return { r, text: formatResolve(r) } }
  const radius = await at('10px'), type = await at('15px'), space = await at('22px'), none = await at('37px')
  same([radius.r.matches, type.r.matches, space.r.matches], [[{ axis: 'radius', token: null }], [{ axis: 'type', token: null }], []], `[seen] ${engine}: a size only seen in usage has no token name`)
  same([radius.r.seenInUsage, type.r.seenInUsage, space.r.seenInUsage], [['radius'], ['type'], ['spacing']], `[seen] ${engine}: and the answer says where it was seen`)
  expect([radius, type, space].every(({ text }) => /^— '\d+px' was seen in usage \(\w+\), and your identity has no token name for it\./.test(text) && !/✓|radius-\d|step-\d/.test(text)), `[seen] ${engine}: printed so, with no ✓ and no generated label`, [radius, type, space].map((x) => x.text).join('\n'))
  expect(none.r.status === 'not-a-token' && none.r.matches.length === 0 && !none.r.seenInUsage && none.text.startsWith("— '37px' is not in your identity — not a token."), `[seen] ${engine}: a size found nowhere is not-a-token, as before`, none.text)
  expect(!J((await at('14px')).r).includes('step-15'), `[seen] ${engine}: nor is a generated label offered as a near step`)
}

// ── [label] ───────────────────────────────────────────────────────────────────────────────────
{
  const identity = (line) => `palette:\n  brand: { value: "#0055aa", from: code }\nscales:\n  radius:\n    ${line}\nfamilies:\n  allowed: []\n`
  const tokenOf = async (line) => (await ask(await project({ '.dna/identity.yaml': identity(line), 'web/tokens.css': '.a { color: #0055aa }\n' }), '8px')).matches
  same(await tokenOf('radius-8: { value: "8", from: code }   # seen 3×'), [{ axis: 'radius', token: null }], '[label] an entry recorded from usage under its generated label is no token')
  same(await tokenOf('radius-8: { value: "8", from: code }   # cards · seen 3×'), [{ axis: 'radius', token: null }], '[label] nor with a hand note beside the count')
  same(await tokenOf('radius-8-2: { value: "8", from: code }   # seen once'), [{ axis: 'radius', token: null }], '[label] nor a label with the suffix dna adds when the name is taken')
  const step = await project({ '.dna/identity.yaml': 'palette:\n  brand: { value: "#0055aa", from: code }\nscales:\n  type:\n    step-14: { value: "14", from: code }   # seen 2× (prior scan)\nfamilies:\n  allowed: []\n', [TW]: "module.exports = { theme: { fontSize: { 'step-14': '14px' } } }\n" }, { tokenSources: [TW] })
  same((await ask(step, '14px')).matches, [{ axis: 'type', token: 'step-14' }], '[label] a token stays one: a theme key that is spelled like a label')
  for (const [line, why] of [
    ['radius-8: { value: "8", from: dna allow, reason: "cards" }', 'adopted by a person as radius-8'],
    ['radius-8: { value: "8", from: design }   # seen 3×', 'recorded from the design as radius-8'],
    ['radius-8: { value: "8", from: code }', 'hand-written as radius-8, never counted'],
  ]) same(await tokenOf(line), [{ axis: 'radius', token: 'radius-8' }], `[label] a token stays one: ${why}`)
  same(await tokenOf('card: { value: "8", from: code }   # seen 3×'), [{ axis: 'radius', token: 'card' }], '[label] a token stays one: renamed by a person, the count left in place')
}

// ── [vars] ────────────────────────────────────────────────────────────────────────────────────
{
  const many = Array.from({ length: 30 }, (_, i) => `--gap-${String(i).padStart(2, '0')}: 44px;`).join(' ')
  const root = await project({ 'web/tokens.css': `:root {
  --space-rem: 0.75rem; --pad: var(--space-rem); --pad-2: var( --pad, 3px );
  --loop-a: var(--loop-b); --loop-b: var(--loop-a);
  --calc: calc(10px * 2); --em: 20em; --gone: var(--nowhere, 20px);
  --z-modal: 20; --opacity: 0; --spacing-0: 0;
  --space-m: 24px; --space-d: 32px; ${many}
}
@media (min-width: 40em) { :root { --space-m: 28px; } }
.dark { --space-d: 36px; }
.card { --inset: 18px; }
` })
  const at = async (v) => (await ask(root, v)).matches
  same((await at('12px')).map((m) => [m.token, m.value]), [['--pad', '0.75rem'], ['--pad-2', '0.75rem'], ['--space-rem', '0.75rem']], '[vars] rem is read as px, through var() chains, with the value as it is written')
  same(await at('20px'), [], '[vars] calc(), em, a var() out of the token sources and a bare number hold no length dna read')
  same((await at('3px')), [], '[vars] a fallback dna does not use is not a value of the variable')
  same((await at('0px')).map((m) => m.token), ['--spacing-0'], '[vars] a bare 0 is a length only when its name says so')
  same(await at('28px'), [{ axis: null, token: '--space-m', value: '28px', context: '@media (min-width: 40em) › :root', otherValues: [{ value: '24px', context: ':root' }] }], '[vars] redefined in a media block: each value names it, with where it holds and the other value')
  same(await at('24px'), [{ axis: null, token: '--space-m', value: '24px', context: ':root', otherValues: [{ value: '28px', context: '@media (min-width: 40em) › :root' }] }], '[vars] and its value outside the media block names it too, with where it holds')
  same(await at('32px'), [{ axis: null, token: '--space-d', value: '32px', context: ':root', otherValues: [{ value: '36px', context: '.dark' }] }], '[vars] redefined in the dark theme: the same')
  same(await at('36px'), [{ axis: null, token: '--space-d', value: '36px', context: '.dark', otherValues: [{ value: '32px', context: ':root' }] }], '[vars] a dark-theme value says it holds there')
  const text = async (v) => formatResolve(await ask(root, v))
  expect((await text('32px')).includes(`--space-d (${NO_AXIS}; 36px in .dark)`), '[vars] the other value is printed', await text('32px'))
  expect((await text('18px')).includes('--inset (a declared length, its name does not say what it is for; declared in .card)'), '[vars] a variable declared for one selector says which', await text('18px'))
  const holders = await at('44px')
  expect(holders.length === 30 && holders[0].token === '--gap-00' && holders[29].token === '--gap-29' && (await text('44px')).split('\n').filter((l) => l.includes('--gap-')).length === 30, '[vars] every holder is listed, in name order, in the data and in the text')
  const alias = await project({ 'web/tokens.css': ':root { --a: 30px; --b: var(--a); }\n.wide { --a: 34px; }\n' })
  same([names(await ask(alias, '34px')), names(await ask(alias, '30px'))], [[[null, '--a']], [[null, '--a'], [null, '--b']]], '[vars] a reference is read where it is declared, not through the definition dna start reads')
  w(alias, CONFIG, J({ includePaths: ['web'], tokenSources: ['web/tokens.css'], tokenScopes: { prefer: [':root'] } }))
  same([names(await ask(alias, '34px')), names(await ask(alias, '30px'))], [[[null, '--a']], [[null, '--a'], [null, '--b']]], '[vars] whatever tokenScopes prefers')
  const outside = await project({ 'web/tokens.css': ':root { --brand: #0055aa }\n', 'web/b.css': '.b { --local: 26px }\n' })
  same((await ask(outside, '26px')).matches, [], '[vars] a variable outside the token sources is not named')
}

// ── [alias] ───────────────────────────────────────────────────────────────────────────────────
// Each expected value is what a browser computes for the property where it is declared.
{
  const at40 = (css) => `@media (min-width: 40em) { ${css} }`, at64 = (css) => `@media (min-width: 64em) { ${css} }`
  const base = ':root { --unit: 16px; --card: var(--unit); }', named = { '16px': ['--card', '--unit'], '12px': ['--unit'] }
  const cases = [
    ['a class override', `${base} .compact { --unit: 12px; }`, named],
    ['a class override written first', `.compact { --unit: 12px; } ${base}`, named],
    ['a media override', `${base} ${at40(':root { --unit: 12px; }')}`, named],
    ['a media override written first', `${at40(':root { --unit: 12px; }')} ${base}`, named],
    ['a theme-selector override', `${base} [data-theme="compact"] { --unit: 12px; }`, named],
    ['a theme-selector override written first', `[data-theme="compact"] { --unit: 12px; } ${base}`, named],
    ['@theme inline and a media override', `:root { --unit: 16px; } ${at40(':root { --unit: 12px; }')} @theme inline { --card: var(--unit); }`, named],
    ['a two-step chain', ':root { --unit: 16px; --mid: var(--unit); --card: var(--mid); } .compact { --unit: 12px; }', { '16px': ['--card', '--mid', '--unit'], '12px': ['--unit'] }],
    ['an alias inside the overriding block', ':root { --unit: 16px; } .compact { --unit: 12px; --card: var(--unit); } .wide { --unit: 20px; }', { '12px': ['--card', '--unit'], '16px': ['--unit'], '20px': ['--unit'] }],
    ['an alias inside a block, a target nothing overrides', ':root { --unit: 16px; } .compact { --card: var(--unit); }', { '16px': ['--card', '--unit'] }],
    ['a selector list that covers the alias', ':root { --unit: 16px; } .a, .b { --unit: 12px; } .a { --card: var(--unit); } .wide { --unit: 20px; }', { '12px': ['--card', '--unit'], '16px': ['--unit'], '20px': ['--unit'] }],
    ['a target only overrides declare', ':root { --card: var(--unit); } .compact { --unit: 12px; }', { '12px': ['--unit'] }],
    ['the last of two definitions in one context', ':root { --unit: 16px; } .compact { --unit: 10px; --card: var(--unit); } .compact { --unit: 12px; } .wide { --unit: 20px; }', { '12px': ['--card', '--unit'], '10px': ['--unit'], '20px': ['--unit'] }],
    ['the last of two @theme definitions', '@theme { --unit: 12px; } @theme { --unit: 16px; } @theme inline { --card: var(--unit); } .wide { --unit: 20px; }', { '16px': ['--card', '--unit'], '12px': [], '20px': ['--unit'] }],
    ['two breakpoints', `:root { --gap-sm: 8px; --gap-lg: 16px; --gap: var(--gap-sm); } ${at40(':root { --gap-lg: 24px; }')} ${at64(':root { --gap: var(--gap-lg); }')}`, { '8px': ['--gap', '--gap-sm'], '16px': ['--gap-lg'], '24px': ['--gap-lg'] }],
    ['an alias remapped in the overriding media block', `:root { --unit: 8px; --pad-sm: var(--unit); --pad-lg: 16px; --pad: var(--pad-lg); } ${at40(':root { --unit: 6px; --pad: var(--pad-sm); }')}`, { '8px': ['--pad-sm', '--unit'], '16px': ['--pad', '--pad-lg'], '6px': ['--unit'] }],
    ['a media block around the overriding class', `:root { --unit: 16px; } .compact { --unit: 12px; } ${at40('.compact { --card: var(--unit); }')}`, { '16px': ['--unit'], '12px': ['--unit'] }],
    [':root, then @theme with another value', `${base} @theme { --unit: 12px; }`, named],
    ['@theme, then :root with another value', `@theme { --unit: 12px; } ${base}`, named],
  ]
  for (const [name, css, want] of cases) {
    const root = await project({ 'web/tokens.css': `${css}\n` })
    for (const engine of ENGINES) {
      const got = {}
      for (const v of Object.keys(want)) got[v] = names(await ask(root, v, engine)).map(([, token]) => token).sort()
      same(got, want, `[alias] ${engine}: ${name}`)
    }
  }
  const root = await project({ 'web/tokens.css': ':root { --spacing-unit: 16px; --spacing-card: var(--spacing-unit); }\n.compact { --spacing-unit: 12px; }\n' })
  same((await ask(root, '12px')).matches, [{ axis: 'spacing', token: '--spacing-unit', value: '12px', context: '.compact', otherValues: [{ value: '16px', context: ':root' }] }], '[alias] the target is still named for the override, with where it holds')
}

// ── [flags] ───────────────────────────────────────────────────────────────────────────────────
// The literal is written into the project, on one line per property and form, and `dna check` is run.
{
  const LINES = (v) => ['.probe-check {', `padding: ${v};`, `font-size: ${v};`, `border-radius: ${v};`, `@apply p-[${v}];`, `@apply text-[${v}];`, `@apply rounded-[${v}];`, '}', ''].join('\n')
  const really = async (root, value, engine) => {
    w(root, 'web/probe.css', LINES(value))
    const kept = fs.readFileSync(path.join(root, '.dna/identity.yaml'))
    const r = await withEngine(engine, () => quiet(() => runLint({ root, audit: true, ledger: false, pure: true })))
    fs.rmSync(path.join(root, 'web/probe.css')); fs.writeFileSync(path.join(root, '.dna/identity.yaml'), kept)
    const lines = new Set([...r.errors, ...r.warnings].filter((f) => f.file === 'web/probe.css').map((f) => f.line))
    const n = [2, 3, 4, 5, 6, 7].filter((l) => lines.has(l)).length
    return n === 6 ? 'yes' : n === 0 ? 'no' : 'depends'
  }
  const rules = { 'off-grid-spacing': 'off', 'arbitrary-values': 'off', 'prefer-token-class': 'off', 'unusual-value': 'off', 'off-system-near-miss': 'off' }
  const off = Object.fromEntries(Object.keys(rules).map((r) => [r, { severity: 'off' }]))
  const projects = {
    'the issue\'s project': issue,
    'usage only': used,
    'every length rule off': await project({ 'web/tokens.css': sheet('space') }, { rules: off }),
    'a closed type axis': await project({ 'web/tokens.css': ':root { --font-size-body: 14px; --spacing-4: 16px; }\n.a { font-size: 14px }\n' }, { learn: { closed: { fontSize: 'error' } } }),
    'closed axes, the finding\'s own rule off': await project({ 'web/tokens.css': sheet('space') }, { rules: off, learn: { closed: { spacing: 'warn', fontSize: 'warn', radius: 'warn' } } }),
    'mode: scale': await project({ 'web/tokens.css': sheet('space') }, { rules: { 'off-grid-spacing': { severity: 'error', mode: 'scale', scale: [8, 16] } } }),
  }
  const answers = new Set()
  for (const [name, root] of Object.entries(projects)) {
    for (const engine of ENGINES) {
      const wrong = []
      for (const v of ['8px', '10px', '13px', '15px', '16px', '22px', '37px', '40px']) {
        const r = await ask(root, v, engine)
        if (r.checkFlags === undefined) { if (formatResolve(r).includes(FLAG)) wrong.push(`${v}: printed on a token`); continue }
        const real = await really(root, v, engine)
        answers.add(`${engine} ${real}`)
        if (r.checkFlags !== real || formatResolve(r).includes(FLAG) !== (real === 'yes')) wrong.push(`${v}: resolve says ${r.checkFlags}, dna check ${real}`)
      }
      expect(wrong.length === 0, `[flags] ${name}, ${engine}: resolve and dna check agree on every length`, wrong.join('\n'))
    }
  }
  expect(ENGINES.every((e) => answers.has(`${e} yes`) && answers.has(`${e} no`)) && answers.has('old depends'), '[flags] the runs above cover yes, no and depends', [...answers].join(', '))
  // no recorded usage counts: an audit counts the uses of a seen size itself, so dna cannot say
  const uncounted = await project({ 'web/tokens.css': ':root { --brand: #0055aa; }\n', 'web/a.css': '.a { margin: 22px; }\n' })
  fs.rmSync(path.join(uncounted, '.dna/usage.json'))
  same([(await ask(uncounted, '22px')).checkFlags, (await ask(uncounted, '37px')).checkFlags], ['depends', 'yes'], '[flags] with no usage counts, a size seen in usage is not said to be flagged')
  // legal in one file only (`dna allow --in`): no single answer
  const scoped = await project({ '.dna/identity.yaml': 'palette:\n  brand: { value: "#0055aa", from: code }\nscales:\n  radius:\n    pill: { value: "13", from: dna allow, in: "web/b.css", reason: "x" }\nfamilies:\n  allowed: []\n', 'web/tokens.css': '.a { color: #0055aa }\n' })
  const s = await ask(scoped, '13px'), t = await ask(scoped, '37px')
  same([s.status, s.checkFlags, t.checkFlags], ['not-a-token', 'depends', 'yes'], '[flags] a length allowed in one file only is not said to be flagged')
}

// ── [same] ────────────────────────────────────────────────────────────────────────────────────
{
  const theme = "module.exports = { theme: { spacing: { 2: '8px', 4: '16px' }, fontSize: { sm: '14px' }, borderRadius: { md: '8px' } } }\n"
  const css = { 'web/a.css': '.a { padding: 16px; border-radius: 8px; font-size: 14px; }\n' }
  const cases = [
    ['a Tailwind 3 theme', await project({ [TW]: theme, ...css }, { tokenSources: [TW] }), { '8px': [['radius', 'md'], ['spacing', null]], '14px': [['type', 'sm']], '16px': [['spacing', null]], '13px': [] }],
    ['a Tailwind 4 @theme', await project({ 'web/tokens.css': '@theme { --radius-lg: 8px; --text-sm: 14px; --spacing-18: 72px; }\n', ...css }), { '8px': [['radius', 'lg']], '14px': [['type', 'sm']] }],
    ['a DTCG file and the CSS built from it', await project({ 'tokens.json': J({ spacing: { $type: 'dimension', md: { $value: '16px' } }, radius: { $type: 'dimension', card: { $value: '8px' } } }), 'web/tokens.css': ':root { --spacing-md: 16px; --radius-card: 8px; }\n', ...css }, { tokenSources: ['tokens.json', 'web/tokens.css'] }), { '8px': [['radius', 'radius-card']], '16px': [['spacing', 'spacing-md']] }],
    ['font sizes recorded under the variable\'s name', await project({ 'web/tokens.css': ':root { --font-size-lead: 16px; --font-size-body: 16px; }\n' }), { '16px': [['type', 'font-size-body'], ['type', 'font-size-lead']] }],
  ]
  for (const [name, root, want] of cases) for (const engine of ENGINES) {
    const got = {}
    for (const v of Object.keys(want)) got[v] = names(await ask(root, v, engine))
    same(got, want, `[same] ${name}, ${engine}: the same tokens`)
  }
  const shadcn = await project({ 'web/tokens.css': ':root { --radius: 0.625rem; }\n@theme inline { --radius-lg: var(--radius); }\n' })
  same(names(await ask(shadcn, '10px')), [['radius', '--radius-lg'], [null, '--radius']], '[same] an @theme radius the identity held only as radius-10 is named by its variable')
  const mixed = await project({ 'web/tokens.css': '@theme { --spacing-2: 8px; --radius-lg: 12px; }\n', 'web/a.css': '.a { border-radius: 8px; font-size: 12px; }\n' })
  same([names(await ask(mixed, '8px')), names(await ask(mixed, '12px'))], [[['spacing', '--spacing-2']], [['radius', 'lg']]], '[same] an @theme spacing step is named where radius-8 was; one with a theme key is not named twice')
  const both = await project({ [TW]: theme, 'web/tokens.css': ':root { --space-4: 16px; }\n', ...css }, { tokenSources: [TW, 'web/tokens.css'] })
  const joined = await ask(both, '16px')
  expect(J(names(joined)) === J([['spacing', null], [null, '--space-4']]) && formatResolve(joined).includes('(1 token and the spacing scale hold this value'), '[same] a theme step and a variable at one size: the theme\'s answer, then the variable', formatResolve(joined))
  const colour = await ask(issue, '#0055aa'), other = formatResolve(await ask(issue, '#ff0000'))
  same(colour.matches, [{ axis: 'color', token: 'brand', value: '#0055aa' }], '[same] a colour is answered as before')
  expect(other.startsWith(`— '#ff0000' is not in your identity — not a token. ${FLAG}`), '[same] and so is a colour that is no token', other)
}

// ── [theme] ───────────────────────────────────────────────────────────────────────────────────
{
  const root = await project({ 'web/tokens.css': `@import "tailwindcss";
:root { --base: 26px; }
@theme { --radius-lg: 8px; --text-sm: 14px; --spacing-8: 8px; --spacing-14: 14px; --spacing-18: 72px; --spacing-20: 80px; --spacing-21: 84px; }
@theme inline { --spacing-26: var(--base); --container-side: 300px; --spacing-22: calc(44px * 2); --spacing-23: clamp(1px, 2vw, 92px); --spacing-24: var(--nowhere, 96px); }
@theme static { --spacing-19: 76px; --spacing-20: initial; --spacing-21: 85px; --spacing-25: initial; }
`, 'web/a.css': '.a { border-radius: 8px; font-size: 14px; }\n' })
  for (const engine of ENGINES) {
    const at = async (v) => names(await ask(root, v, engine))
    const step = await ask(root, '72px', engine)
    same(step.matches, [{ axis: 'spacing', token: '--spacing-18', value: '72px', context: '@theme' }], `[theme] ${engine}: --spacing-18: 72px is named on the spacing axis`)
    expect(formatResolve(step) === "✓ '72px' resolves to:\n    spacing  --spacing-18 (declared in @theme)", `[theme] ${engine}: and printed so, with no "would flag"`, formatResolve(step))
    same([await at('76px'), await at('300px')], [[['spacing', '--spacing-19']], [[null, '--container-side']]], `[theme] ${engine}: @theme static and @theme inline too, with no axis for a name the rule does not place`)
    same(await at('26px'), [['spacing', '--spacing-26'], [null, '--base']], `[theme] ${engine}: a var() to a :root variable, and that variable`)
    same([await at('80px'), await at('84px'), await at('85px')], [[], [], [['spacing', '--spacing-21']]], `[theme] ${engine}: a step set to initial holds nothing, and the last @theme definition is the one that counts`)
    same([await at('88px'), await at('44px'), await at('92px'), await at('96px')], [[], [], [], []], `[theme] ${engine}: calc(), clamp() and a var() that leads out are not named`)
    same([await at('12px'), await at('640px'), await at('4px')], [[], [], []], `[theme] ${engine}: Tailwind's own defaults are never named`)
    const key = await ask(root, '8px', engine), type = await ask(root, '14px', engine)
    same([key, type], [{ status: 'resolved', value: '8px', normalized: '8px', matches: [{ axis: 'radius', token: 'lg' }] }, { status: 'resolved', value: '14px', normalized: '14px', matches: [{ axis: 'type', token: 'sm' }] }], `[theme] ${engine}: a theme token that resolved before is answered identically, with no @theme variable beside it`)
    expect(formatResolve(key) === "✓ '8px' resolves to:\n    radius   lg", `[theme] ${engine}: in the same words`, formatResolve(key))
    same((await askMcp(root, '72px', engine)).matches, step.matches, `[theme] ${engine}: dna_resolve returns the same match`)
  }
  const order = await project({ 'web/tokens.css': ':root { --spacing-10: 72px; --radius-a: 72px; --a: 72px; }\n@theme { --spacing-18: 72px; --spacing-17: 72px; --container-x: 72px; }\n' })
  same(names(await ask(order, '72px')), [['spacing', '--spacing-17'], ['spacing', '--spacing-18'], [null, '--container-x'], ['radius', '--radius-a'], ['spacing', '--spacing-10'], [null, '--a']], '[theme] @theme variables come before :root ones, each by axis and name')
  const preferred = await project({ 'web/tokens.css': '@theme { --spacing-20: 80px; }\n@theme static { --spacing-20: initial; }\n' }, { tokenScopes: { prefer: ['@theme'] } })
  same((await ask(preferred, '80px')).matches, [], '[theme] nor does tokenScopes bring back a step a later @theme takes away')
}

// ── [mcp] ─────────────────────────────────────────────────────────────────────────────────────
for (const [root, values] of [[issue, ['8px', '16px', '13px', '#0055aa']], [used, ['10px', '15px', '22px', '37px']]]) {
  for (const engine of ENGINES) {
    let equal = true
    for (const v of values) { const lib = await ask(root, v, engine), mcp = await askMcp(root, v, engine); for (const k of ['status', 'normalized', 'matches', 'seenInUsage', 'checkFlags', 'message', 'near', 'allow']) if (J(lib[k]) !== J(mcp[k])) equal = false }
    expect(equal, `[mcp] ${engine}: dna_resolve returns what the command does for ${values.join(', ')}`)
  }
}

// ── [check] ───────────────────────────────────────────────────────────────────────────────────
{
  const root = await project({ 'web/tokens.css': sheet('space'), 'web/b.css': '.b { @apply rounded-[8px]; }\n' })
  const findings = async () => { const r = await withEngine('old', () => quiet(() => runLint({ root, audit: true, ledger: false, pure: true }))); return [...r.errors, ...r.warnings].map((f) => f.value) }
  const before = await findings()
  const dir = () => fs.readdirSync(path.join(root, '.dna')).sort().map((f) => [f, fs.readFileSync(path.join(root, '.dna', f), 'utf8')])
  const disk = dir()
  await ask(root, '8px', 'old'); await ask(root, '13px')
  same(dir(), disk, '[check] resolve writes nothing')
  same(await findings(), before, '[check] and changes no finding')
  expect(before.some((v) => v.includes('"radius-8"')), '[check] prefer-token-class still reads its own map', before.join('\n'))
}

for (const t of tmps) fs.rmSync(t, { recursive: true, force: true })
console.log(failures ? `\n✗ resolve-css-variables-756 — ${failures} failure(s)` : '\n✓ resolve-css-variables-756 — all checks passed')
process.exit(failures ? 1 : 0)
