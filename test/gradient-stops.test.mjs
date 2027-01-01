#!/usr/bin/env node
/**
 * Issue #229, bug 3 — every colour stop inside a `linear-/radial-/conic-gradient(...)`
 * (and the `repeating-*` forms) in a colour-kind declaration is linted like any other
 * colour literal: one IR item per stop, a literal stop is a `color` item (subject to
 * `color-family-allowlist` exactly like `background: #3a3e3b`), a `var(--x)` stop is a
 * `ref`. Non-colour arguments produce nothing. `background-image` / `backgroundImage` is a
 * colour prop. CSS (postcss) and JS/TS inline style objects are both covered, and
 * `dna start`'s observed scan and `dna check` agree about what a gradient stop is.
 *
 * Before the fix: a gradient was not a whole-value colour, so it produced no IR item and
 * `dna check --audit` reported nothing; a gradient containing any `var()` short-circuited
 * to one `ref`, hiding its literal stops; and `background-image` was not a colour prop.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runStart, runLint, RESOLVERS } from '../core/index.mjs'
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
console.log('\ngradient stops (issue #229) — each colour stop of a gradient is linted; extraction and lint agree')

// A project with an identity whose palette holds two values. Each case writes one
// component file and audits; findings are filtered to that file.
function mktmp(name) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `dna-gradient-${name}-`))
  fs.mkdirSync(path.join(tmp, 'styles'), { recursive: true })
  fs.mkdirSync(path.join(tmp, 'components'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), JSON.stringify({
    includePaths: ['components', 'styles'],
    tokenSources: ['styles/**/*.css'],
  }))
  return tmp
}
const base = mktmp('cases')
fs.writeFileSync(path.join(base, 'styles/tokens.css'), ':root { --a: #102030; --b: #405060; }\n')
fs.mkdirSync(path.join(base, '.dna'), { recursive: true })
fs.writeFileSync(path.join(base, '.dna/identity.yaml'), [
  'palette:',
  '  a: { value: "#102030", from: code, at: 2026-01-01 }',
  '  b: { value: "#405060", from: code, at: 2026-01-01 }',
  'scales:',
  '  spacing: { value: "4", from: code, at: 2026-01-01 }',
  'families:',
  '  allowed: []',
  '',
].join('\n'))

async function findingsFor(file, content) {
  for (const f of fs.readdirSync(path.join(base, 'components'))) fs.rmSync(path.join(base, 'components', f))
  fs.writeFileSync(path.join(base, 'components', file), content)
  const { ret } = await capture(() => runLint({ root: base, audit: true }))
  return [...ret.errors, ...ret.warnings].filter((f) => f.file === `components/${file}` && f.rule === 'color-family-allowlist')
}

// ── the issue's repro: three off-palette stops → three findings ──
{
  const f = await findingsFor('a.css', '.hero { background: linear-gradient(160deg, #3a3e3b, #181b19 50%, #2c302d); }\n')
  expect(f.length === 3, `[repro] linear-gradient with three off-palette stops → 3 color-family-allowlist findings (got ${f.length})`)
  for (const hex of ['#3a3e3b', '#181b19', '#2c302d']) expect(f.some((x) => x.value.includes(`gradient stop ${hex}`)), `[repro] the finding names the stop ${hex}`)
}
// ── stops that are all palette values or var() refs → none ──
{
  const f = await findingsFor('a.css', '.x { background: linear-gradient(to right, #102030, var(--b) 40%, #405060); }\n')
  expect(f.length === 0, `[palette] a gradient whose stops are all palette values or var() refs → no finding (got ${JSON.stringify(f.map((x) => x.value))})`)
}
// ── mixed: var() first used to hide the literal ──
{
  const f = await findingsFor('a.css', '.x { background: linear-gradient(var(--a), #3a3e3b); }\n')
  expect(f.length === 1 && /#3a3e3b/.test(f[0].value), `[mixed] linear-gradient(var(--a), #3a3e3b) → exactly one finding, for #3a3e3b (got ${JSON.stringify(f.map((x) => x.value))})`)
}
// ── background-image is a colour prop; radial/conic/repeating forms ──
{
  const f = await findingsFor('a.css', '.x { background-image: radial-gradient(circle at center, #aa0000 0, transparent 70%); }\n')
  expect(f.length === 1 && /#aa0000/.test(f[0].value), `[background-image] radial-gradient stop under background-image is linted; the angle/shape/position/transparent arguments are not (got ${JSON.stringify(f.map((x) => x.value))})`)
  const r = await findingsFor('a.css', '.x { background: repeating-linear-gradient(45deg, #00aa00 0 10px, #102030 10px 20px); }\n.y { background: conic-gradient(from 90deg at 50% 50%, rgb(0 0 170), #405060); }\n')
  expect(r.length === 2 && r.some((x) => /#00aa00/.test(x.value)) && r.some((x) => /rgb\(0 0 170\)/.test(x.value)),
    `[forms] repeating-linear-gradient and conic-gradient stops (hex and rgb()) are linted (got ${JSON.stringify(r.map((x) => x.value))})`)
}
// ── JS/TS inline style objects ──
{
  const f = await findingsFor('Hero.tsx', "export const Hero = () => <div style={{ background: 'linear-gradient(90deg, #3a3e3b, var(--a))', backgroundImage: 'linear-gradient(#181b19, #405060)' }} />\n")
  expect(f.length === 2 && f.some((x) => /#3a3e3b/.test(x.value)) && f.some((x) => /#181b19/.test(x.value)),
    `[jsts] style={{ background / backgroundImage: 'linear-gradient(...)' }} stops are linted (got ${JSON.stringify(f.map((x) => x.value))})`)
}
// ── IR shape: one item per stop, refs for var() stops, nothing for non-colour args ──
{
  const model = { colorTokens: new Set(), fontTokens: new Map() }
  const items = RESOLVERS.postcss.resolve('x.css', '.x { background: linear-gradient(to right, var(--a), #3a3e3b 20%, transparent, currentColor); }\n', model)
  const kinds = items.map((i) => `${i.kind}:${i.hex ?? i.token}`)
  expect(kinds.join(',') === 'ref:a,color:#3a3e3b', `[ir] one ref for the var() stop, one color for the literal, nothing for "to right"/positions/transparent/currentColor, and no second copy of the ref (got ${kinds.join(',')})`)
  // (postcss itself rejects an unclosed bracket as a parse error — the coverage bucket's
  // job — so the unbalanced case only reaches classifyStyleValue through a JS string.)
  const broken = RESOLVERS.jsts.resolve('x.tsx', "export const X = () => <div style={{ background: 'linear-gradient(#3a3e3b, #181b19' }} />\n", model)
  expect(!broken.some((i) => i.kind === 'color'), '[ir] an unterminated gradient yields no invented stop')
}

// ── agreement: dna start on a gradient-only project, then dna check ──
{
  const tmp = mktmp('agreement')
  fs.writeFileSync(path.join(tmp, 'components/hero.css'), '.hero { background: linear-gradient(160deg, #3a3e3b, #181b19 50%, #2c302d); }\n')
  fs.writeFileSync(path.join(tmp, 'components/Banner.tsx'), "export const Banner = () => <div style={{ backgroundImage: 'linear-gradient(#5a6b7c, #6b7c8d)' }} />\n")
  await capture(() => runStart({ root: tmp }))
  const idy = fs.readFileSync(path.join(tmp, '.dna/identity.yaml'), 'utf8')
  expect(['#3a3e3b', '#181b19', '#2c302d', '#5a6b7c', '#6b7c8d'].every((h) => idy.includes(`"${h}"`)), '[agreement] dna start records every gradient stop (CSS and JS/TS) as observed usage')
  const clean = await capture(() => runLint({ root: tmp, audit: true }))
  const colorFindings = (r) => [...r.errors, ...r.warnings].filter((f) => f.rule === 'color-family-allowlist')
  expect(colorFindings(clean.ret).length === 0, `[agreement] dna check --audit right after dna start is clean (got ${JSON.stringify(colorFindings(clean.ret).map((f) => f.value))})`)
  fs.writeFileSync(path.join(tmp, 'components/hero.css'), '.hero { background: linear-gradient(160deg, #3a3e3b, #181b19 50%, #2c302d, #9e1b42); }\n')
  const dirty = await capture(() => runLint({ root: tmp, audit: true }))
  const f = colorFindings(dirty.ret)
  expect(f.length === 1 && /#9e1b42/.test(f[0].value), `[agreement] a new off-palette stop then fires, alone (got ${JSON.stringify(f.map((x) => x.value))})`)
}

console.log(failures === 0 ? '\n✓ gradient stops: all checks passed\n' : `\n✗ gradient stops — ${failures} failure(s).\n`)
process.exit(failures === 0 ? 0 : 1)
