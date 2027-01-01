#!/usr/bin/env node
/**
 * Issue #367 — near matches: for a value that is not a token, the tokens it is close to.
 *
 *   - CIEDE2000 is pinned with the 34 published test pairs of Sharma, Wu & Dalal (2005),
 *     to the 4 decimals they are published at; the sRGB → Lab (D65) conversion with
 *     reference colours.
 *   - `dna resolve` / `dna_resolve` (one function, `runResolve`): the nearest tokens within
 *     `nearMatch.colorDeltaE` (default 2.0), at most 3, by ΔE then name, ΔE to one decimal;
 *     `no token within ΔE 2.0` and never a nearest-anyway guess; a colour with alpha is
 *     `not compared: has alpha`; roles only from declared `pairs:`, never from a name; an
 *     invalid config value named in one line and the default used; spacing and type steps
 *     within `nearMatch.lengthPx` (default 2px). An exact match is answered as before.
 *   - `dna check`: `color-family-allowlist`, `off-grid-spacing` and spacing/type
 *     `arbitrary-values` carry the hint as `nearMatch` and on the printed line; the rule,
 *     the severity and `value` are unchanged; `prefer-token-class` (exact) is unchanged.
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { runResolve, formatResolve, runLint, runAllow, runDoctor } from '../core/index.mjs'
import { deltaE2000, srgbToLab, readNearMatch } from '../core/near-match.mjs'
import { resolveToolGroup } from '../mcp/tools/resolve-tools.mjs'
import { checkToolGroup } from '../mcp/tools/check-tools.mjs'
import { fullCall } from './mcp-full-document.mjs'
import { setEngine } from '../core/engine.mjs'
// #694: learned is the default engine now; this test is about the old engine's behaviour, so it pins it
setEngine('old')

const BIN = fileURLToPath(new URL('../bin/dna.mjs', import.meta.url))
let failures = 0
// #666 — the lines after the near answer (the closest tokens, the dna allow command) are asserted in test/spec-value-path.test.mjs
const base = (text) => text.split('\n').filter((l) => !/^  (closest |prefer a token above|nothing close in the identity)|^    dna allow /.test(l))
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
const J = JSON.stringify
const w = (root, f, c) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), c) }
async function quiet(fn) {
  const orig = console.log
  let out = ''
  console.log = (...a) => { out += a.join(' ') + '\n' }
  try { return { ret: await fn(), out } } finally { console.log = orig }
}
const bin = (root, args) => {
  try { return { code: 0, out: execFileSync(process.execPath, [BIN, ...args], { cwd: root, encoding: 'utf8' }) } } catch (e) { return { code: e.status ?? 1, out: (e.stdout || '') + (e.stderr || '') } }
}

console.log('\nnear-match (issue #367) — the nearest tokens of a value that is not a token, as a hint')

// ── 1. CIEDE2000: Sharma, Wu & Dalal (2005), Table 1 — L1 a1 b1, L2 a2 b2, ΔE00 ──────────
const SHARMA = [
  [50.0000, 2.6772, -79.7751, 50.0000, 0.0000, -82.7485, 2.0425],
  [50.0000, 3.1571, -77.2803, 50.0000, 0.0000, -82.7485, 2.8615],
  [50.0000, 2.8361, -74.0200, 50.0000, 0.0000, -82.7485, 3.4412],
  [50.0000, -1.3802, -84.2814, 50.0000, 0.0000, -82.7485, 1.0000],
  [50.0000, -1.1848, -84.8006, 50.0000, 0.0000, -82.7485, 1.0000],
  [50.0000, -0.9009, -85.5211, 50.0000, 0.0000, -82.7485, 1.0000],
  [50.0000, 0.0000, 0.0000, 50.0000, -1.0000, 2.0000, 2.3669],
  [50.0000, -1.0000, 2.0000, 50.0000, 0.0000, 0.0000, 2.3669],
  [50.0000, 2.4900, -0.0010, 50.0000, -2.4900, 0.0009, 7.1792],
  [50.0000, 2.4900, -0.0010, 50.0000, -2.4900, 0.0010, 7.1792],
  [50.0000, 2.4900, -0.0010, 50.0000, -2.4900, 0.0011, 7.2195],
  [50.0000, 2.4900, -0.0010, 50.0000, -2.4900, 0.0012, 7.2195],
  [50.0000, -0.0010, 2.4900, 50.0000, 0.0009, -2.4900, 4.8045],
  [50.0000, -0.0010, 2.4900, 50.0000, 0.0010, -2.4900, 4.8045],
  [50.0000, -0.0010, 2.4900, 50.0000, 0.0011, -2.4900, 4.7461],
  [50.0000, 2.5000, 0.0000, 50.0000, 0.0000, -2.5000, 4.3065],
  [50.0000, 2.5000, 0.0000, 73.0000, 25.0000, -18.0000, 27.1492],
  [50.0000, 2.5000, 0.0000, 61.0000, -5.0000, 29.0000, 22.8977],
  [50.0000, 2.5000, 0.0000, 56.0000, -27.0000, -3.0000, 31.9030],
  [50.0000, 2.5000, 0.0000, 58.0000, 24.0000, 15.0000, 19.4535],
  [50.0000, 2.5000, 0.0000, 50.0000, 3.1736, 0.5854, 1.0000],
  [50.0000, 2.5000, 0.0000, 50.0000, 3.2972, 0.0000, 1.0000],
  [50.0000, 2.5000, 0.0000, 50.0000, 1.8634, 0.5757, 1.0000],
  [50.0000, 2.5000, 0.0000, 50.0000, 3.2592, 0.3350, 1.0000],
  [60.2574, -34.0099, 36.2677, 60.4626, -34.1751, 39.4387, 1.2644],
  [63.0109, -31.0961, -5.8663, 62.8187, -29.7946, -4.0864, 1.2630],
  [61.2901, 3.7196, -5.3901, 61.4292, 2.2480, -4.9620, 1.8731],
  [35.0831, -44.1164, 3.7933, 35.0232, -40.0716, 1.5901, 1.8645],
  [22.7233, 20.0904, -46.6940, 23.0331, 14.9730, -42.5619, 2.0373],
  [36.4612, 47.8580, 18.3852, 36.2715, 50.5065, 21.2231, 1.4146],
  [90.8027, -2.0831, 1.4410, 91.1528, -1.6435, 0.0447, 1.4441],
  [90.9257, -0.5406, -0.9208, 88.6381, -0.8985, -0.7239, 1.5381],
  [6.7747, -0.2908, -2.4247, 5.8714, -0.0985, -2.2286, 0.6377],
  [2.0776, 0.0795, -1.1350, 0.9033, -0.0636, -0.5514, 0.9082],
]
{
  const off = []
  SHARMA.forEach(([L1, a1, b1, L2, a2, b2, want], i) => {
    const got = deltaE2000([L1, a1, b1], [L2, a2, b2])
    const back = deltaE2000([L2, a2, b2], [L1, a1, b1])
    if (got.toFixed(4) !== want.toFixed(4) || Math.abs(got - back) > 1e-12) off.push(`pair ${i + 1}: ${got.toFixed(4)} (reversed ${back.toFixed(4)}), published ${want.toFixed(4)}`)
  })
  expect(off.length === 0, `[ΔE2000] all ${SHARMA.length} Sharma et al. test pairs match the published ΔE00 to 4 decimals, either way round${off.length ? ` — ${off.join('; ')}` : ''}`)
  expect(deltaE2000([50, 10, -10], [50, 10, -10]) === 0, '[ΔE2000] a colour is ΔE 0 from itself')
}

// ── 2. sRGB → Lab, D65: reference colours ─────────────────────────────────────────────
{
  const near = (a, b, tol = 0.01) => a.every((v, i) => Math.abs(v - b[i]) <= tol)
  const cases = [
    [[255, 255, 255], [100, 0, 0]],
    [[0, 0, 0], [0, 0, 0]],
    [[255, 0, 0], [53.2408, 80.0925, 67.2032]],
    [[0, 255, 0], [87.7347, -86.1827, 83.1793]],
    [[0, 0, 255], [32.2970, 79.1875, -107.8602]],
    [[128, 128, 128], [53.5850, 0, 0]],
  ]
  const bad = cases.filter(([rgb, lab]) => !near(srgbToLab(rgb), lab)).map(([rgb]) => `${J(rgb)} → ${J(srgbToLab(rgb).map((v) => +v.toFixed(4)))}`)
  expect(bad.length === 0, `[Lab] sRGB → CIE Lab (D65) gives the reference values for white, black, red, green, blue and mid grey${bad.length ? ` — ${bad.join('; ')}` : ''}`)
}

// ── the project ───────────────────────────────────────────────────────────────────────
const IDENTITY = [
  'palette:',
  '  border-info: { value: "#2f79da" }',
  '  text-info: { value: "#2f79e0" }',
  '  link: { value: "#2f7ada" }',
  '  icon-info: { value: "rgb(48, 122, 219)" }',
  '  paper: { value: "#ffffff" }',
  '  veil: { value: "#2f79da80" }',
  '  deep: { value: "color(rec2020 0.2 0.3 0.6)" }',
  'scales:',
  '  type:',
  '    body: { value: 14 }',
  '    lead: { value: 20 }',
  '  spacingScale: [4, 8, 12, 16]',
  'pairs:',
  '  - { fg: border-info, bg: paper, use: text }',
  '',
].join('\n')
const mk = (config) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-near-match-'))
  w(root, '.dna/identity.yaml', IDENTITY)
  if (config) w(root, 'ds-lint.config.json', J(config))
  return root
}
const tmp = mk({ includePaths: ['ui'], tokenSources: [] })

// ── 3. resolve: a colour that is not a token ──────────────────────────────────────────
{
  const r = await runResolve({ root: tmp, value: '#3a7bd5' })
  const c = r.near?.color
  expect(r.status === 'not-a-token' && r.matches.length === 0, `[resolve] #3a7bd5 is still not a token — a near match is a hint, never a match (got ${r.status}, ${J(r.matches)})`)
  expect(c?.compared === true && c.threshold === 2, `[resolve] compared against the palette at the default threshold 2 (got ${J(c)})`)
  expect(J(c.matches.map((m) => [m.token, m.deltaE])) === J([['icon-info', 0.8], ['link', 0.8], ['border-info', 0.9]]), `[resolve] the 3 nearest within ΔE 2.0, by ΔE (one decimal) then name (icon-info before link at 0.8) — border-info at ΔE 0.9, as the issue measured; text-info is the 4th (got ${J(c.matches.map((m) => [m.token, m.deltaE]))})`)
  expect(c.more === 1, `[resolve] the one within the threshold past the cap is counted, not dropped (got ${c.more})`)
  expect(J(c.notCompared) === J([{ token: 'deep', value: 'color(rec2020 0.2 0.3 0.6)', reason: 'color(rec2020 …) is in a colour space dna does not convert (it converts color(srgb …) and color(display-p3 …))' }, { token: 'veil', value: '#2f79da80', reason: 'has alpha' }]), `[resolve] the palette entries not compared are named with the reason (got ${J(c.notCompared)})`)
  const bi = c.matches.find((m) => m.token === 'border-info')
  expect(bi.roles.length === 1 && bi.roles[0].text === 'declared as text on paper, 4.31:1 — under the 4.5 it needs', `[roles] border-info's role comes from its declared pair, with the pair's contrast (got ${J(bi.roles)})`)
  expect(c.matches.filter((m) => m.token !== 'border-info').every((m) => m.roles.length === 0), '[roles] a token with no declared pair has no role — "icon-info" and "link" are names, never read as roles')
  const text = base(formatResolve(r))
  expect(J(text) === J([
    "— '#3a7bd5' is not in your identity — not a token. `dna check` would flag this literal.",
    '  nearest tokens within ΔE 2.0 (CIEDE2000):',
    '    icon-info  ΔE 0.8  (rgb(48, 122, 219))',
    '    link  ΔE 0.8  (#2f7ada)',
    '    border-info  ΔE 0.9  (#2f79da) — declared as text on paper, 4.31:1 — under the 4.5 it needs',
    '    … and 1 more within ΔE 2.0',
    '  not compared: 2 palette tokens — deep (color(rec2020 …) is in a colour space dna does not convert (it converts color(srgb …) and color(display-p3 …))), veil (has alpha)',
  ]), `[resolve] printed: the answer as before, then the near tokens (got ${J(text, null, 1)})`)
}
{
  const r = await runResolve({ root: tmp, value: '#ff0000' })
  expect(r.near.color.compared && r.near.color.matches.length === 0, `[resolve] nothing within the threshold → no match at all, no nearest-anyway guess (got ${J(r.near.color.matches)})`)
  // two palette tokens (deep, veil) were not compared, so "no token" would be a claim about them too
  expect(formatResolve(r).split('\n')[1] === '  no compared token within ΔE 2.0', `[resolve] said plainly, of the tokens compared: "no compared token within ΔE 2.0" (got ${J(formatResolve(r))})`)
}
{
  // every palette token compared → "no token within ΔE 2.0"; none in a form dna compares → said so
  const lone = (palette) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-near-palette-'))
    w(root, '.dna/identity.yaml', ['palette:', ...palette, ''].join('\n'))
    w(root, 'ds-lint.config.json', J({ includePaths: ['ui'], tokenSources: [] }))
    return root
  }
  const opaque = lone(['  ink: { value: "#111111" }', '  brand: { value: "#2f79da" }'])
  const a = await runResolve({ root: opaque, value: '#ff0000' })
  expect(base(formatResolve(a)).slice(1).join('\n') === '  no token within ΔE 2.0' && a.near.color.comparedCount === 2, `[resolve] every token compared, none near → "no token within ΔE 2.0", nothing else (got ${J(formatResolve(a))})`)
  const ok = lone(['  background: { value: "color(rec2020 1 1 1)" }', '  foreground: { value: "oklch(none 0 0)" }'])
  const b = await runResolve({ root: ok, value: '#ffffff' })
  expect(J(base(formatResolve(b)).slice(1)) === J(['  no palette token in a form dna compares', '  not compared: 2 palette tokens — background (color(rec2020 …) is in a colour space dna does not convert (it converts color(srgb …) and color(display-p3 …))), foreground (oklch() has a "none" channel (a missing component), which dna does not compare)']) && b.near.color.comparedCount === 0, `[resolve] a palette of forms dna does not convert: no token was compared, and it says so — never "no token within ΔE 2.0" for #ffffff beside background: color(rec2020 1 1 1) (got ${J(formatResolve(b))})`)
  for (const r of [opaque, ok]) fs.rmSync(r, { recursive: true, force: true })
}
for (const v of ['#3a7bd580', 'rgba(58, 123, 213, 0.5)']) {
  const r = await runResolve({ root: tmp, value: v })
  expect(r.near?.color?.compared === false && r.near.color.reason === 'has alpha' && formatResolve(r).split('\n')[1] === '  not compared: has alpha', `[alpha] ${v} → "not compared: has alpha", and no token named (got ${J(r.near)})`)
}
{
  const r = await runResolve({ root: tmp, value: 'color(rec2020 0.2 0.3 0.5)' })
  expect(r.near?.color?.compared === false && /color\(rec2020 …\) is in a colour space dna does not convert/.test(formatResolve(r)), `[forms] a form dna does not convert is named, not compared (got ${J(r.near)})`)
}

// ── 4. resolve: an exact match is answered as before ─────────────────────────────────
{
  const r = await runResolve({ root: tmp, value: '#2F79DA' })
  expect(r.status === 'resolved' && !('near' in r) && formatResolve(r) === "✓ '#2F79DA' resolves to:\n    color    border-info", `[exact] an exact match carries no "near" and prints as before (got ${J(r)})`)
  const l = await runResolve({ root: tmp, value: '12px' })
  expect(l.status === 'resolved' && !('near' in l) && formatResolve(l) === "✓ '12px' resolves to:\n    spacing  (on the spacing scale — 12px)", `[exact] an exact length too (got ${J(l)})`)
}

// ── 5. resolve: lengths ───────────────────────────────────────────────────────────────
{
  const r = await runResolve({ root: tmp, value: '13px' })
  expect(J(r.near) === J({ spacing: { threshold: 2, compared: true, steps: [{ px: 12, distance: 1, tokens: [] }], more: 0 }, type: { threshold: 2, compared: true, steps: [{ px: 14, distance: 1, tokens: ['body'] }], more: 0 } }), `[length] 13px → spacing step 12px, type step 14px (body) (got ${J(r.near)})`)
  expect(J(base(formatResolve(r)).slice(1)) === J(['  nearest spacing step: 12px', '  nearest type step: 14px (body)']), `[length] printed one line per axis (got ${J(formatResolve(r))})`)
  const neg = await runResolve({ root: tmp, value: '-13px' })
  expect(neg.near.spacing.steps[0]?.px === 12, '[length] a negative spacing value is near its magnitude\'s step, as the spacing rule reads it')
  const far = await runResolve({ root: tmp, value: '100px' })
  expect(J(base(formatResolve(far)).slice(1)) === J(['  no spacing step within 2px', '  no type step within 2px']), `[length] nothing near → said plainly, per axis (got ${J(formatResolve(far))})`)
  const rem = await runResolve({ root: tmp, value: '1.125rem' })
  expect(J(rem.near.type.steps.map((s) => s.px)) === J([20]) && J(rem.near.spacing.steps.map((s) => s.px)) === J([16]), `[length] a rem value is compared as its px (18px → 16px spacing, 20px type) (got ${J(rem.near)})`)
}
{
  // a named step: the name the identity gives it
  const named = mk({ includePaths: ['ui'], tokenSources: [] })
  await quiet(() => runAllow({ everywhere: true, root: named, axis: 'spacing', valueArg: '10', as: 'gutter', why: 'the card gutter' }))
  const r = await runResolve({ root: named, value: '11px' })
  expect(formatResolve(r).split('\n')[1] === '  nearest spacing steps: 10px (gutter), 12px', `[length] two steps 1px away are both named, the smaller first, each with its name (got ${J(formatResolve(r))})`)
  fs.rmSync(named, { recursive: true, force: true })
}

// ── 6. config: nearMatch ─────────────────────────────────────────────────────────────
{
  const wide = mk({ includePaths: ['ui'], tokenSources: [], nearMatch: { colorDeltaE: 100, lengthPx: 0.5 } })
  const r = await runResolve({ root: wide, value: '#ff0000' })
  expect(r.near.color.threshold === 100 && r.near.color.matches.length > 0 && /within ΔE 100\.0/.test(formatResolve(r)), `[config] nearMatch.colorDeltaE widens the threshold (got ${J(r.near.color)})`)
  const l = await runResolve({ root: wide, value: '13px' })
  expect(/no spacing step within 0\.5px/.test(formatResolve(l)), '[config] nearMatch.lengthPx narrows it')
  fs.rmSync(wide, { recursive: true, force: true })

  const bad = mk({ includePaths: ['ui'], tokenSources: [], nearMatch: { colorDeltaE: 'two', lengthPx: -1, extra: 1 } })
  const b = await runResolve({ root: bad, value: '#3a7bd5' })
  expect(b.near.color.threshold === 2 && J(b.near.color.matches.map((m) => m.token)) === J(['icon-info', 'link', 'border-info']), '[config] an invalid colorDeltaE → the default 2 is used')
  expect(J(b.nearMatchProblems) === J([
    'config "nearMatch.colorDeltaE" is "two", not a number of 0 or more — the default 2 is used',
    'config "nearMatch.lengthPx" is -1, not a number of 0 or more — the default 2 is used',
    'config "nearMatch" has a key nothing reads: "extra" — the keys are colorDeltaE, lengthPx',
  ]), `[config] each invalid value is named in one line (got ${J(b.nearMatchProblems)})`)
  const lines = formatResolve(b).split('\n')
  expect(lines.filter((x) => x.startsWith('  ⚠ config "nearMatch')).length === 3, '[config] ...and printed under the answer')
  const ex = await runResolve({ root: bad, value: '#2f79da' })
  expect(!('nearMatchProblems' in ex) && !formatResolve(ex).includes('nearMatch'), '[config] an exact match prints as before (nothing near was asked)')
  const { ret } = await quiet(() => runLint({ root: bad, audit: true }))
  expect((ret.ruleWarnings ?? []).filter((x) => x.startsWith('config "nearMatch')).length === 3, `[config] dna check names them with the rule warnings (got ${J(ret.ruleWarnings)})`)
  fs.rmSync(bad, { recursive: true, force: true })

  expect(J(readNearMatch({ nearMatch: [] }).problems) === J(['config "nearMatch" is [], not an object like {"colorDeltaE":2,"lengthPx":2} — the defaults are used']), '[config] a nearMatch that is not an object is named; the defaults are used')
  expect(readNearMatch({}).problems.length === 0 && readNearMatch({}).colorDeltaE === 2 && readNearMatch({}).lengthPx === 2, '[config] no nearMatch → the defaults, nothing said')
}

// ── 7. dna_resolve: the same function, the same answer ───────────────────────────────
{
  const tools = {}
  resolveToolGroup.register({ tool: (name, _d, _s, h) => { tools[name] = h } }, async () => ({ root: tmp }))
  const p = JSON.parse((await tools.dna_resolve({ value: '#3a7bd5', cwd: tmp })).content[0].text)
  const lib = await runResolve({ root: tmp, value: '#3a7bd5' })
  expect(J(p.near) === J(lib.near), `[mcp] dna_resolve carries the same "near" as dna resolve (got ${J(p.near)})`)
  const e = JSON.parse((await tools.dna_resolve({ value: '#2f79da', cwd: tmp })).content[0].text)
  expect(!('near' in e) && J(e) === J({ status: 'resolved', value: '#2f79da', normalized: '#2f79da', matches: [{ axis: 'color', token: 'border-info', value: '#2f79da' }] }), `[mcp] an exact match is the payload it was (got ${J(e)})`)
}

// ── 8. the CLI ───────────────────────────────────────────────────────────────────────
{
  const r = bin(tmp, ['resolve', '#3a7bd5'])
  expect(r.code === 0 && r.out.includes('    border-info  ΔE 0.9  (#2f79da)'), `[cli] dna resolve prints the near tokens, exit 0 (got ${r.code}: ${r.out})`)
}

// ── 9. dna check: the hint on findings that already fire ─────────────────────────────
{
  w(tmp, 'ui/a.css', '.a { color: #3a7bd5; margin: 13px; font-size: 15px; background: #ff0000; padding: 50px; }\n')
  w(tmp, 'ui/B.tsx', 'export const B = () => <div className="bg-[#3a7bd5] bg-[#2f79da] p-[13px] text-[15px] p-[50px] bg-[#3a7bd580]" />\n')
  const { ret, out } = await quiet(() => runLint({ root: tmp, audit: true }))
  const all = [...ret.errors, ...ret.warnings]
  const find = (file, rule, value) => all.find((f) => f.file === file && f.rule === rule && f.value === value)
  const css = find('ui/a.css', 'color-family-allowlist', 'color: #3a7bd5')
  expect(css && ret.errors.includes(css) && css.nearMatch === 'nearest tokens: icon-info, ΔE 0.8; link, ΔE 0.8; border-info, ΔE 0.9 … and 1 more', `[check] color-family-allowlist: still an error, the value as it was, the hint beside it (got ${J(css)})`)
  expect(out.includes("ui/a.css:1  color: #3a7bd5 (nearest tokens: icon-info, ΔE 0.8; link, ΔE 0.8; border-info, ΔE 0.9 … and 1 more; or dna allow color '#3a7bd5' --as \"<name>\" --why \"<reason>\")"), '[check] ...and printed at the end of the finding\'s line')
  const cls = find('ui/B.tsx', 'color-family-allowlist', 'bg-[#3a7bd5]')
  expect(cls && ret.errors.includes(cls) && cls.nearMatch === css.nearMatch, `[check] a class literal gets it too (got ${J(cls)})`)
  const exact = find('ui/B.tsx', 'prefer-token-class', 'bg-[#2f79da] → use your "border-info" palette token instead of the arbitrary class')
  expect(exact && !('nearMatch' in exact) && ret.warnings.includes(exact), `[check] prefer-token-class on an exact match is unchanged (got ${J(all.filter((f) => f.rule === 'prefer-token-class'))})`)
  const red = find('ui/a.css', 'color-family-allowlist', 'background: #ff0000')
  expect(red && !('nearMatch' in red), '[check] a colour with no token near has no hint — the finding as it was')
  const alpha = find('ui/B.tsx', 'color-family-allowlist', 'bg-[#3a7bd580]')
  expect(alpha && !('nearMatch' in alpha), '[check] a translucent colour is not compared, so no hint')
  const grid = find('ui/a.css', 'off-grid-spacing', 'margin: 13px → not a multiple of 4; to keep it: dna allow spacing 13 --why "…"')
  expect(grid?.nearMatch === 'nearest spacing step: 12px' && ret.errors.includes(grid), `[check] off-grid-spacing names the nearest step, still an error (got ${J(grid)})`)
  const pcls = find('ui/B.tsx', 'arbitrary-values', 'p-[13px]')
  expect(pcls?.nearMatch === 'nearest spacing step: 12px', `[check] a spacing arbitrary class too (got ${J(pcls)})`)
  const type = find('ui/a.css', 'arbitrary-values', 'font-size: 15px')
  const tcls = find('ui/B.tsx', 'arbitrary-values', 'text-[15px]')
  expect(type?.nearMatch === 'nearest type step: 14px (body)' && tcls?.nearMatch === 'nearest type step: 14px (body)', `[check] a type arbitrary value names the nearest type step (got ${J([type, tcls])})`)
  const far = [find('ui/a.css', 'off-grid-spacing', 'padding: 50px → not a multiple of 4; to keep it: dna allow spacing 50 --why "…"'), find('ui/B.tsx', 'arbitrary-values', 'p-[50px]')]
  expect(far.every((f) => f && !('nearMatch' in f)), `[check] nothing near → no hint (got ${J(far)})`)
  // dna_check carries the same hint, beside the value
  const tools = {}
  checkToolGroup.register({ tool: (name, _d, _s, h) => { tools[name] = h } }, async () => ({ root: tmp }))
  const { ret: res } = await quiet(() => fullCall(tools.dna_check)({ audit: true, cwd: tmp, only: ['lint'] }))
  const mf = JSON.parse(res.content[0].text).findings ?? []
  const m = mf.find((f) => f.rule === 'color-family-allowlist' && f.value === 'color: #3a7bd5')
  expect(m?.nearMatch === css.nearMatch && m.severity === 'error', `[mcp] dna_check's finding carries "nearMatch", severity unchanged (got ${J(m)})`)
  expect(!('nearMatch' in (mf.find((f) => f.value === 'background: #ff0000') ?? { nearMatch: 1 })), '[mcp] ...and none on a finding with nothing near')
  expect(ret.errors.length === 10 && ret.warnings.length === 1, `[check] the hint adds no finding and moves none between severities (got ${ret.errors.length} errors, ${ret.warnings.length} warnings)`)
}

// ── 10. the spacing hint names only a step the firing rule accepts ───────────────────
const spacingProject = (spacingScale, rules) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-near-spacing-'))
  w(root, '.dna/identity.yaml', ['scales:', `  spacingScale: [${spacingScale.join(', ')}]`, ''].join('\n'))
  w(root, 'ds-lint.config.json', J({ includePaths: ['ui'], tokenSources: [], ...(rules ? { rules } : {}) }))
  return root
}
{
  // grid 4: 10px is a scale step, but off the grid, so the rule would flag it — 12px only
  const g = spacingProject([4, 8, 10, 12])
  w(g, 'ui/a.css', '.a { margin: 11px; }\n')
  w(g, 'ui/B.tsx', 'export const B = () => <div className="p-[11px]" />\n')
  const { ret } = await quiet(() => runLint({ root: g, audit: true }))
  const f = ret.errors.find((e) => e.rule === 'off-grid-spacing')
  expect(f?.nearMatch === 'nearest spacing step: 12px', `[accept] grid mode: margin: 11px names 12px only, never the off-grid step 10px (got ${J(f)})`)
  const c = ret.errors.find((e) => e.rule === 'arbitrary-values' && e.value === 'p-[11px]')
  expect(c?.nearMatch === 'nearest spacing step: 12px', `[accept] grid mode: the class p-[11px] names 12px only too (got ${J(c)})`)
  fs.rmSync(g, { recursive: true, force: true })

  // scale mode: 12px is in the identity's scale but not the rule's, so it is a prefer-scale-step — not named
  const s = spacingProject([4, 8, 12, 16, 24], { 'off-grid-spacing': { severity: 'error', mode: 'scale', scale: [4, 8, 16, 24] } })
  w(s, 'ui/a.css', '.a { margin: 13px; padding: 12px; margin-top: 15px; }\n')
  w(s, 'ui/B.tsx', 'export const B = () => <div className="m-3.5" />\n')
  const { ret: r2 } = await quiet(() => runLint({ root: s, audit: true }))
  const all = [...r2.errors, ...r2.warnings]
  const m13 = all.find((e) => e.rule === 'off-grid-spacing' && e.value.startsWith('margin: 13px'))
  const m15 = all.find((e) => e.rule === 'off-grid-spacing' && e.value.startsWith('margin-top: 15px'))
  expect(m13 && !('nearMatch' in m13), `[accept] scale mode: margin: 13px does not name 12px, which the rule flags (got ${J(m13)})`)
  expect(all.some((e) => e.rule === 'prefer-scale-step' && e.value.startsWith('padding: 12px')), '[accept] ...and padding: 12px is indeed a prefer-scale-step')
  expect(m15?.nearMatch === 'nearest spacing step: 16px', `[accept] scale mode: margin-top: 15px names 16px, on the rule's scale (got ${J(m15)})`)
  const cls = all.find((e) => e.rule === 'off-grid-spacing' && e.value.startsWith('m-3.5'))
  expect(cls?.nearMatch === 'nearest spacing step: 16px', `[accept] scale mode: the scale class m-3.5 (14px) names 16px, never the off-scale 12px (got ${J(cls)})`)
  fs.rmSync(s, { recursive: true, force: true })
}

// ── 10b. #459 — the nearest on-grid value, when it is not the step named ─────────────
{
  // grid 4, 6px adopted: 7px is flagged; the nearest step is 6px, the nearest multiple of 4 is 8px
  const g = spacingProject([4, 12])
  await quiet(() => runAllow({ everywhere: true, root: g, axis: 'spacing', valueArg: '6', why: 'the badge gap' }))
  w(g, 'ui/a.css', '.a { margin: 7px; padding: 13px; }\n')
  w(g, 'ui/B.tsx', 'export const B = () => <div className="p-[7px]" />\n')
  const { ret } = await quiet(() => runLint({ root: g, audit: true }))
  const all = [...ret.errors, ...ret.warnings]
  const d7 = all.find((e) => e.rule === 'off-grid-spacing' && e.value.startsWith('margin: 7px'))
  expect(d7?.nearMatch === 'nearest spacing step: 6px; nearest on-grid: 8px', `[grid] margin: 7px names the adopted 6px and the on-grid 8px (got ${J(d7)})`)
  const c7 = all.find((e) => e.rule === 'arbitrary-values' && e.value === 'p-[7px]')
  expect(c7?.nearMatch === 'nearest spacing step: 6px; nearest on-grid: 8px', `[grid] the class p-[7px] too (got ${J(c7)})`)
  const d9 = all.find((e) => e.rule === 'off-grid-spacing' && e.value.startsWith('padding: 13px'))
  expect(d9?.nearMatch === 'nearest spacing step: 12px', `[grid] 13px: the step named is the on-grid value, nothing is added (got ${J(d9)})`)
  fs.rmSync(g, { recursive: true, force: true })

  // scale mode: the grid is the rule's scale [4, 8, 16, 24], never the multiples of 4 (12 is not a step of it)
  const s = spacingProject([4, 8, 16, 24], { 'off-grid-spacing': { severity: 'error', mode: 'scale', scale: [4, 8, 16, 24] } })
  await quiet(() => runAllow({ everywhere: true, root: s, axis: 'spacing', valueArg: '10', why: 'the dense gap' }))
  w(s, 'ui/a.css', '.a { margin: 11px; }\n')
  const { ret: r2 } = await quiet(() => runLint({ root: s, audit: true }))
  const m11 = [...r2.errors, ...r2.warnings].find((e) => e.rule === 'off-grid-spacing' && e.value.startsWith('margin: 11px'))
  expect(m11?.nearMatch === 'nearest spacing step: 10px; nearest on-scale: 8px', `[grid] scale mode: names the scale's 8px, not 12px (got ${J(m11)})`)
  fs.rmSync(s, { recursive: true, force: true })
}

// ── 10c. #459 — dna_resolve's distance is given as the px are printed ────────────────
{
  const d = spacingProject([4, 8])
  await quiet(() => runAllow({ everywhere: true, root: d, axis: 'spacing', valueArg: '14.7', why: 'odd step' }))
  const r = await runResolve({ root: d, value: '16px' })
  const st = r.near.spacing.steps.find((x) => x.px === 14.7)
  expect(st?.distance === 1.3, `[distance] 16px is 1.3px from 14.7px, not 1.3000000000000007 (got ${J(st)})`)
  expect(formatResolve(r).includes('14.7px'), '[distance] ...and the text prints the same step')
  const cs = await runResolve({ root: tmp, value: '#3a7bd5' })
  expect(cs.near.color.matches.every((m) => m.deltaE === Math.round(m.deltaE * 10) / 10) && formatResolve(cs).includes(`ΔE ${cs.near.color.matches[0].deltaE.toFixed(1)}`), '[distance] ΔE: the JSON value is the one decimal the text prints')
  fs.rmSync(d, { recursive: true, force: true })
}

// ── 10d. #459 review round 1 — thresholds, ties, on-grid steps, zero, labels ────────
{
  const hintOf = async (scale, adopt, css, { grid } = {}) => {
    const root = spacingProject(scale)
    if (grid) w(root, '.dna/identity.yaml', ['scales:', `  spacing: { value: "${grid}", from: code }`, `  spacingScale: [${scale.join(', ')}]`, ''].join('\n'))
    for (const a of adopt) await quiet(() => runAllow({ everywhere: true, root, axis: 'spacing', valueArg: String(a), why: 'probe' }))
    w(root, 'ui/a.css', css)
    const { ret } = await quiet(() => runLint({ root, audit: true }))
    const f = [...ret.errors, ...ret.warnings].find((e) => e.rule === 'off-grid-spacing')
    return { root, hint: f?.nearMatch }
  }
  // 1. a step exactly 2px away (3.9 → 5.9 is 2.0000000000000004 unrounded) is not dropped
  const t = await hintOf([16], [3.9], '.a { margin: 5.9px; }\n')
  // (#472: the on-grid 4px, 1.9px away and so nearer than the step, is named after it)
  expect(t.hint === 'nearest spacing step: 3.9px; nearest on-grid: 4px', `[round 1] a step exactly 2px away is named (got ${J(t.hint)})`)
  const rt = await runResolve({ root: t.root, value: '5.9px' })
  expect(rt.near.spacing.steps.some((s) => s.px === 3.9 && s.distance === 2), `[round 1] ...and dna_resolve gives it, at distance 2 (got ${J(rt.near.spacing)})`)
  fs.rmSync(t.root, { recursive: true, force: true })
  // 2. float noise does not break the tie: 13.1 is 1.1 from 14.2 and from 12
  const f = await hintOf([4], [14.2], '.a { margin: 13.1px; }\n')
  expect(f.hint === 'nearest spacing step: 14.2px; nearest on-grid: 12px', `[round 2] a tie in float noise still adds the on-grid value (got ${J(f.hint)})`)
  fs.rmSync(f.root, { recursive: true, force: true })
  // 3. the step named is already on the grid: 12px is as near as 8px, and is named
  const o = await hintOf([4, 12], [], '.a { padding: 10px; }\n')
  expect(o.hint === 'nearest spacing step: 12px', `[round 3] 12px is on the grid and named: nothing is added (got ${J(o.hint)})`)
  fs.rmSync(o.root, { recursive: true, force: true })
  // 4. zero is never named
  const z = await hintOf([8, 16], [4], '.a { margin: 3px; }\n', { grid: 8 })
  expect(z.hint === 'nearest spacing step: 4px; nearest on-grid: 8px', `[round 4] grid 8, 3px: 8px, never 0px (got ${J(z.hint)})`)
  fs.rmSync(z.root, { recursive: true, force: true })
  // 5. scale mode says on-scale (see section 10b); grid mode keeps on-grid
  // 6. #472 (founder) — a grid value NEARER than the step named is added too: steps [2, 6, 10, 14]
  //    on a 4px grid, 3.5px is 1.5px from 2px and 0.5px from 4px
  const n = await hintOf([2, 6, 10, 14], [], '.a { margin: 3.5px; }\n', { grid: 4 })
  expect(n.hint === 'nearest spacing step: 2px; nearest on-grid: 4px', `[#472] 3.5px names the step 2px and the nearer on-grid 4px (got ${J(n.hint)})`)
  fs.rmSync(n.root, { recursive: true, force: true })
  // (in scale mode the grid IS the steps named, so a nearer on-scale value within reach is always named already)
}

// ── 11. dna doctor names an invalid nearMatch value on its rules line ────────────────
{
  const d = mk({ includePaths: ['ui'], tokenSources: [], nearMatch: { colorDeltaE: 'two' } })
  const { ret } = await quiet(() => runDoctor({ root: d }))
  const rules = ret.checks.find((c) => c.id === 'rules')
  expect(rules?.status === 'warn' && rules.detail.includes('config "nearMatch.colorDeltaE" is "two", not a number of 0 or more — the default 2 is used') && /"nearMatch"/.test(rules.fix ?? ''), `[doctor] the rules line names it, warn, with the fix (got ${J(rules)})`)
  fs.rmSync(d, { recursive: true, force: true })
  const fine = mk({ includePaths: ['ui'], tokenSources: [] })
  const { ret: r2 } = await quiet(() => runDoctor({ root: fine }))
  expect(!/nearMatch/.test(J(r2.checks.find((c) => c.id === 'rules'))), '[doctor] no nearMatch key → nothing said')
  fs.rmSync(fine, { recursive: true, force: true })
}

fs.rmSync(tmp, { recursive: true, force: true })
console.log(failures ? `\n✗ near-match: ${failures} failure(s)\n` : '\n✓ near-match: all checks passed\n')
process.exit(failures ? 1 : 0)
