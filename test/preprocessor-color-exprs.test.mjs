#!/usr/bin/env node
/**
 * Issue #242 — colour values the preprocessor computes, and start/check agreement on
 * the values around them.
 *
 *   1. a colour function over a preprocessor variable, interpolation or escape
 *      (`rgba($c, .5)`, `rgba(@c, .5)`, `hsl(#{$h}, 50%, 50%)`) is not a colour literal:
 *      no `dna check` finding, no `dna start` entry, no `unnamable-observed-color` skip,
 *      no `dna allow` suggestion — in a whole value, a shorthand and a gradient stop;
 *   2. the plain colour layers of `background` / `background-image`
 *      (`url(x.png) #010101`, a gradient plus a trailing colour) are classified by
 *      `dna check`, as `dna start` already observed them;
 *   3. colour arithmetic (`(#ff001c + #111)`, `darken(#123, 10%)`) is not a usage of
 *      any operand — in either tool;
 *   4. the agreement test: on a fixture covering 1–3 in `.css`, `.scss` and `.less`,
 *      every colour `dna start` observes is one `dna check` classifies, and the reverse;
 *   5. controls: ordinary hex, shorthand, gradient and single-layer background values
 *      classify exactly as before, and a hex in every other position is still recorded
 *      by `dna start` (since #247 `dna check` reads those positions too — see
 *      check-colour-coverage.test.mjs).
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { computeIdentity, runStart, runLint, normColor } from '../core/index.mjs'
import { classifyCssDecl, resolverFor, RESOLVERS } from '../core/resolvers.mjs'
import { isColorForm } from '../core/color-forms.mjs'
import { loadDefaultTypescript } from '../core/ts-capability.mjs'
import { setEngine } from '../core/engine.mjs'
// #694: learned is the default engine now; this test is about the old engine's behaviour, so it pins it
setEngine('old')
// #330 — the readers this file calls directly (outside a command) use the typescript found from here
await loadDefaultTypescript()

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
console.log('\npreprocessor-color-exprs (issue #242) — preprocessor colour expressions are not literals; start and check agree')

function project(name, files, config) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `dna-pp-color-${name}-`))
  if (config) fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), JSON.stringify(config))
  for (const [f, c] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(tmp, f)), { recursive: true })
    fs.writeFileSync(path.join(tmp, f), c)
  }
  return tmp
}
const model = { colorTokens: new Set(), varDefs: new Set(), fontTokens: new Map() }
const colorsOf = (prop, value) => classifyCssDecl(prop, value, model, {}).filter((it) => it.kind === 'color').map((it) => it.hex)
const observedValues = (r) => new Set((r.structured?.palette || []).filter((p) => !p.declared).map((p) => String(p.value)))
const skipsOf = (r, reason) => (r.skipped?.files || []).filter((s) => s.reason === reason)
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)

// ── 1. acceptance: preprocessor variables in a colour function ──
{
  for (const v of ['rgba($c, .5)', 'rgba(@c, .5)', 'hsl(#{$h}, 50%, 50%)', 'rgba(~"@{c}", .5)', 'rgba(#fff, $alpha)'])
    expect(!isColorForm(v), `[rule 1] ${v} is not a colour form (so dna allow / dna resolve refuse it too)`)
  for (const v of ['rgba(0, 0, 0, .5)', 'rgba(#fff, .5)', 'hsl(210 50% 40%)', 'oklch(0.7 0.1 150 / 50%)'])
    expect(isColorForm(v), `[rule 1 control] ${v} is still a colour form`)
  for (const [prop, value] of [
    ['color', 'rgba($c, .5)'], ['color', 'rgba(@c, .5)'], ['color', 'hsl(#{$h}, 50%, 50%)'],
    ['border', '1px solid rgba($c, .5)'], ['border', '1px solid rgba(#fff, $a)'],
    ['box-shadow', '0 0 0 1px rgba(@c, .5)'],
  ]) expect(colorsOf(prop, value).length === 0, `[rule 1] check classifies no colour in ${prop}: ${value} (got ${JSON.stringify(colorsOf(prop, value))})`)
  expect(same(colorsOf('background', 'linear-gradient(rgba($c, .5), #fafafa)'), ['#fafafa']), `[rule 1] a gradient stop over a variable is not a stop; the literal stop still is (got ${JSON.stringify(colorsOf('background', 'linear-gradient(rgba($c, .5), #fafafa)'))})`)

  const tmp = project('rule1', {
    'styles/a.scss': '$c: #123456;\n$h: 120;\n.a { color: rgba($c, .5); }\n.b { color: hsl(#{$h}, 50%, 50%); }\n.c { border: 1px solid rgba($c, .5); }\n',
    'styles/b.less': '@c: #654321;\n.a { color: rgba(@c, .5); }\n.b { box-shadow: 0 0 0 1px rgba(@c, .5); }\n',
    'styles/tokens.scss': ':root { --overlay: rgba($c, .5); --ink: #101010; }\n',
  }, { includePaths: ['styles'], tokenSources: ['styles/tokens.scss'] })
  const { out: startOut, ret: started } = await capture(() => runStart({ root: tmp }))
  const r = await computeIdentity({ root: tmp, force: true })
  const preproc = (s) => /[$@~{}]/.test(String(s))
  expect(!skipsOf(started, 'unnamable-observed-color').some((s) => preproc(s.file)), `[rule 1] dna start lists no unnamable-observed-color skip for a variable expression (got ${JSON.stringify(skipsOf(started, 'unnamable-observed-color'))})`)
  expect(!/dna allow color "[^"]*[$@{]/.test(startOut), '[rule 1] dna start prints no `dna allow` suggestion for a variable expression')
  expect(![...observedValues(r)].some(preproc), `[rule 1] no observed palette entry holds a variable expression (got ${JSON.stringify([...observedValues(r)])})`)
  expect(skipsOf(r, 'unclassified-value').some((s) => s.file === '--overlay'), '[rule 1] a custom property holding one is an unclassified-value skip')
  expect(!(r.structured?.palette || []).some((p) => p.name === 'overlay'), '[rule 1] …and never a palette value')
  const { ret: checked } = await capture(() => runLint({ root: tmp, audit: true }))
  const findings = [...checked.errors, ...checked.warnings].filter((f) => f.rule !== 'ghost-tokens')
  expect(!findings.some((f) => preproc(f.value)), `[rule 1] dna check --audit reports no finding on a variable expression (got ${JSON.stringify(findings.map((f) => `${f.file}:${f.line} ${f.rule} ${f.value}`))})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── 2. acceptance: plain colour layers of a background ──
{
  for (const [prop, value, want] of [
    ['background', 'url(x.png) #010101', ['#010101']],
    ['background', '#fff url(y.png) no-repeat', ['#ffffff']],
    ['background', 'linear-gradient(#a0a0a0, #b0b0b0), #c0c0c0', ['#a0a0a0', '#b0b0b0', '#c0c0c0']],
    ['background-image', 'url(z.png), rgba(1, 2, 3, .5)', [normColor('rgba(1, 2, 3, .5)')]],
    ['background', 'url(a.png) center / cover no-repeat #0e0e0e', ['#0e0e0e']],
  ]) expect(same(colorsOf(prop, value), want), `[rule 2] check classifies ${prop}: ${value} → ${JSON.stringify(want)} (got ${JSON.stringify(colorsOf(prop, value))})`)
  const raw = classifyCssDecl('background', 'url(x.png) #010101', model, {})[0]?.raw
  expect(raw === 'background: url(x.png) #010101 (colour layer #010101)', `[rule 2] the finding names the layer (got ${JSON.stringify(raw)})`)
  if (RESOLVERS.jsts) {
    const items = resolverFor('a.tsx', { resolvers: 'auto' }).resolve('a.tsx', "export const A = () => <div style={{ background: 'url(x.png) #0d0101' }} />\n", model)
    expect(items.some((it) => it.kind === 'color' && it.hex === '#0d0101'), '[rule 2] a JS/TS inline style background layer is classified too')
  }
}

// ── 3. acceptance: colour arithmetic ──
{
  for (const [prop, value, want] of [
    ['color', '(#ff001c + #111)', []],
    ['color', 'darken(#123, 10%)', []],
    ['color', '@base + #111', []],
    ['color', '(#c30009 / 2)', []],
    ['color', '#d40001-#111', []],
    ['color', '-#d40004', []],
    ['border', '1px solid (#c3000a / 2)', []],
    ['border', '1px solid darken(#123, 10%)', []],
    ['border', '1px solid (#fff - #111)', []],
    ['box-shadow', '0 0 2px lighten(#222, 5%), 0 1px 0 #0f0f0f', ['#0f0f0f']],
    ['background', 'linear-gradient(#a1a1a1 * 2, #b2b2b2)', ['#b2b2b2']],
    ['background', 'url(x.png) (#c1c1c1 + #010101)', []],
    ['background', 'url(x.png) #c2c2c2 + #010101', []],
    ['background', 'url(x.png), @base + #c3c3c3', []],
    ['background', 'url(x.png) mix(#d1d1d1, #000, 50%)', []],
  ]) expect(same(colorsOf(prop, value), want), `[rule 3] check classifies ${prop}: ${value} → ${JSON.stringify(want)} (got ${JSON.stringify(colorsOf(prop, value))})`)
}

// ── 4. the agreement test: rules 1–3 in .css, .scss and .less ──
{
  // the two sets must be EQUAL (every other position: check-colour-coverage.test.mjs, #247)
  const body = (p, v) => [
    `.r1a { color: rgba(${v}, .5); }`,
    `.r1b { border: 1px solid rgba(${v}, .5); box-shadow: 0 0 0 1px rgba(#fff, ${v}); }`,
    `.r2a { background: url(x.png) #${p}0101; }`,
    `.r2b { background: linear-gradient(#${p}0202, #${p}0303), #${p}0404; }`,
    `.r2c { background-image: url(y.png), rgba(${parseInt(p, 16)}, 5, 5, .5); }`,
    `.r2d { background: #${p}0505 url(z.png) no-repeat; }`,
    `.r3a { color: (#${p}0606 + #111); }`,
    `.r3b { color: darken(#${p}0707, 10%); }`,
    `.r3c { border: 1px solid darken(#${p}0808, 5%); box-shadow: 0 0 2px (#${p}0909 - #010101), 0 1px 0 #${p}1010; }`,
    `.r3d { background: linear-gradient(#${p}1111 * 2, #${p}1212); }`,
    `.ok { color: #${p}1313; border: 2px solid #${p}1414; }`,
  ].join('\n') + '\n'
  // #242 round 2: division in a bracket group, and a `-` written against a hex
  const arith = (p) => [
    `.x1 { color: (#${p}1515 / 2); }`,
    `.x2 { color: #${p}1616-#111; }`,
    `.x3 { color: -#${p}1717; }`,
  ].join('\n') + '\n'
  const files = {
    'styles/a.css': body('a1', '$c'),
    'styles/b.scss': body('b2', '$c') + `.i { color: hsl(#{$h}, 50%, 50%); }\n` + arith('b2'),
    'styles/c.less': body('c3', '@c') + `.i { color: rgba(~"@{c}", .5); }\n` + arith('c3'),
  }
  const expected = new Set()
  for (const p of ['a1', 'b2', 'c3']) {
    for (const n of ['0101', '0202', '0303', '0404', '0505', '1010', '1212', '1313', '1414']) expected.add(`#${p}${n}`)
    expected.add(normColor(`rgba(${parseInt(p, 16)}, 5, 5, .5)`))
  }
  const tmp = project('agree', files, { includePaths: ['styles'] })
  const r = await computeIdentity({ root: tmp })
  const startSet = new Set([...observedValues(r), ...skipsOf(r, 'unnamable-observed-color').map((s) => normColor(s.file))])
  const checkSet = new Set()
  for (const [f, src] of Object.entries(files)) {
    for (const it of resolverFor(f, { resolvers: 'auto' }).resolve(f, src, model)) if (it.kind === 'color' && it.hex) checkSet.add(it.hex)
  }
  const onlyStart = [...startSet].filter((v) => !checkSet.has(v))
  const onlyCheck = [...checkSet].filter((v) => !startSet.has(v))
  expect(onlyStart.length === 0, `[agreement] every colour dna start observes is one dna check classifies (start-only: ${JSON.stringify(onlyStart)})`)
  expect(onlyCheck.length === 0, `[agreement] every colour dna check classifies is one dna start observes (check-only: ${JSON.stringify(onlyCheck)})`)
  const missing = [...expected].filter((v) => !checkSet.has(v))
  const extra = [...checkSet].filter((v) => !expected.has(v))
  expect(missing.length === 0 && extra.length === 0, `[agreement] the set is exactly the literal colours of the fixture, in all three file types (missing: ${JSON.stringify(missing)}, extra: ${JSON.stringify(extra)})`)
  const skipped = (r.skipped?.files || []).filter((s) => s.reason === 'parse-error')
  expect(skipped.length === 0, `[agreement] all three files parse (got ${JSON.stringify(skipped)})`)

  // and end to end: right after dna start, dna check --audit is clean except the
  // non-hex literals start reported as unnamable skips — the same values, no others
  const { ret: started } = await capture(() => runStart({ root: tmp }))
  const { ret: checked } = await capture(() => runLint({ root: tmp, audit: true }))
  const unnamable = new Set(skipsOf(started, 'unnamable-observed-color').map((s) => s.file))
  const findings = [...checked.errors, ...checked.warnings].filter((f) => f.rule !== 'ghost-tokens')
  const unexplained = findings.filter((f) => ![...unnamable].some((u) => String(f.value).endsWith(`(colour layer ${u})`)))
  expect(findings.length === 3 && unexplained.length === 0, `[agreement] after dna start, dna check flags only the three rgba() layers dna start listed as unnamable (got ${JSON.stringify(findings.map((f) => `${f.file}:${f.line} ${f.value}`))})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── 5. controls: ordinary values unchanged; every other position still recorded ──
{
  for (const [prop, value, want] of [
    ['color', '#fff', ['#ffffff']],
    // #247: the hex argument is read beside the call, as `dna start` always recorded it
    ['color', 'rgba(#fff, .5)', [normColor('rgba(#fff, .5)'), '#ffffff']],
    ['background', '#3a3e3b', ['#3a3e3b']],
    ['background', 'rgba(0, 0, 0, .5)', [normColor('rgba(0, 0, 0, .5)')]],
    ['border', '1px solid #e0e0e0', ['#e0e0e0']],
    ['border', '1px solid rgba(0, 0, 0, .1)', [normColor('rgba(0, 0, 0, .1)')]],
    ['box-shadow', '0 1px 2px rgba(0,0,0,.1), inset 0 0 0 1px #ddd', [normColor('rgba(0,0,0,.1)'), '#dddddd']],
    ['background', 'linear-gradient(160deg, #3a3e3b, #181b19 50%)', ['#3a3e3b', '#181b19']],
    ['background-image', 'radial-gradient(circle at center, #0a0a0a, transparent)', ['#0a0a0a']],
    ['background', 'url(x.png) center / cover no-repeat', []],
    // #247: these three were unread by the checker before; the url() fragment id still is
    ['fill', 'url(#grad) #fff', ['#ffffff']],
    ['border-color', '#a1a1a1 #b2b2b2', ['#a1a1a1', '#b2b2b2']],
    ['color', 'var(--x, #fff)', ['#ffffff']],
    ['box-shadow', '0 0 1e+1px #abcdef', ['#abcdef']],
    ['border', '1px solid #abcdef', ['#abcdef']],
  ]) expect(same(colorsOf(prop, value), want), `[control] ${prop}: ${value} → ${JSON.stringify(want)} (got ${JSON.stringify(colorsOf(prop, value))})`)
  const whole = classifyCssDecl('background', '#3a3e3b', model, {})
  expect(whole.length === 1 && whole[0].raw === 'background: #3a3e3b', `[control] a single-colour background is one item with its plain raw (got ${JSON.stringify(whole.map((i) => i.raw))})`)
  const stop = classifyCssDecl('background', 'linear-gradient(#3a3e3b, #181b19)', model, {})[0]
  expect(stop?.raw === 'background: linear-gradient(#3a3e3b, #181b19) (gradient stop #3a3e3b)', `[control] a gradient stop keeps its raw (got ${JSON.stringify(stop?.raw)})`)
  expect(same(colorsOf('background', 'linear-gradient(var(--a), #3a3e3b), var(--b)'), ['#3a3e3b']), '[control] a gradient beside a var() layer is unchanged')

  const tmp = project('controls', {
    'styles/app.css': [
      '.a { color: #111111; border: 1px solid #222222; box-shadow: 0 0 0 1px #333333; }',
      '.b { background: linear-gradient(#444444, #555555); }',
      '.c { outline: 2px solid #666666; border-top: 1px solid #777777; text-shadow: 0 1px 0 #888888; }',
      '.d { color: var(--x, #999999); background: color-mix(in srgb, #aaaaaa 40%, white); }',
      '.e { mask-image: linear-gradient(#bbbbbb, transparent); fill: url(#g) #cccccc; border-color: #dddddd #eeeeee; }',
      // round 2: old IE filters (observed on origin/dev — must stay observed) and a
      // vendor gradient (start-only positions until #247); and a top-level LESS-style `/`,
      // which #256 settled as division: its operand is no longer observed (asserted below)
      '.g { filter: progid:DXImageTransform.Microsoft.Shadow(color=#e50001, Direction=145); }',
      '.h { filter: progid:DXImageTransform.Microsoft.Glow(color=#e50002, Strength=2); }',
      '.i { filter: progid:DXImageTransform.Microsoft.gradient(startColorstr=#e50003, endColorstr=#e50004); }',
      '.j { background: -webkit-linear-gradient(top, #e50005, #e50006); }',
      '.k { color: #e50007 / 2; }',
    ].join('\n') + '\n',
    'styles/v.scss': '$brand: #121212;\n$map: (primary: #131313);\n.f { color: rgba(#141414, .5); }\n',
  }, { includePaths: ['styles'] })
  const r = await computeIdentity({ root: tmp })
  const obs = observedValues(r)
  const want = ['#111111', '#222222', '#333333', '#444444', '#555555', '#666666', '#777777', '#888888', '#999999', '#aaaaaa', '#bbbbbb', '#cccccc', '#dddddd', '#eeeeee', '#121212', '#131313', '#141414', '#e50001', '#e50002', '#e50003', '#e50004', '#e50005', '#e50006']
  const lost = want.filter((v) => !obs.has(v))
  expect(!obs.has('#e50007'), '[control, #256] the operand of a top-level division (`#e50007 / 2`) is not observed')
  expect(lost.length === 0, `[control] ordinary hex — in every position that was start-only before #247 — is still observed (lost: ${JSON.stringify(lost)})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

console.log(failures ? `\n✗ preprocessor-color-exprs: ${failures} failure(s)\n` : '\n✓ preprocessor-color-exprs: all checks passed\n')
process.exit(failures ? 1 : 0)
