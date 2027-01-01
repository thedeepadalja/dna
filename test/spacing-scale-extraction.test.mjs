#!/usr/bin/env node
/**
 * Issue #131 — `dna start` never extracted an observed spacing scale from real CSS
 * declarations (`padding:`/`margin:`/`gap:` etc.), only from a declared Tailwind
 * config (`spacingScale`) or CSS custom properties (`declaredScale`, #124). Most real
 * projects never declare a Tailwind spacing theme, so `off-grid-spacing`'s opt-in
 * `mode: "scale"` had nothing to point at on those projects.
 *
 * Covers:
 *   1. A CSS file with several distinct padding/margin/gap px values, no Tailwind
 *      config → `dna start` extracts a frequency-ranked, review-annotated candidate
 *      scale under `scales.spacingObserved`.
 *   2. A project with BOTH JS/TS arbitrary-class spacing usage (#115) AND
 *      CSS-declaration spacing usage, with an overlapping value → merged into ONE
 *      scale (one entry, combined count), not two disconnected lists.
 *   3. `mode: "scale"` + a CSS-declaration value that's on-grid but not in the
 *      reviewed/promoted scale array → `prefer-scale-step` warn naming the nearest
 *      listed step (not `off-grid-spacing`, since it IS on-grid).
 *   4. `mode: "scale"` + a genuinely off-grid CSS-declaration value → still the
 *      existing `off-grid-spacing` error, unchanged.
 *   5. `dna start --force` on a project with an existing single-value `scales.spacing`
 *      (the plain grid divisor) → migrating to also carry `spacingObserved` doesn't
 *      lose or corrupt the existing grid value.
 *   6. Regression: `mode` absent (default `grid`) → CSS-declaration spacing behaviour
 *      is unaffected by this issue's extraction/rule additions.
 *   7. A realistic 13-value multi-declaration CSS fixture (modeled on the issue's real
 *      consumer-app repro), not a toy 2-3-value fixture.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { computeIdentity, runStart, runLint } from '../core/index.mjs'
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
console.log('\nspacing-scale-extraction (issue #131) — observed spacing scale from real CSS declarations, merged with JS/TS usage, prefer-scale-step')

function mktmp(name) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `dna-spacing-scale-${name}-`))
  fs.mkdirSync(path.join(tmp, 'styles'), { recursive: true })
  fs.mkdirSync(path.join(tmp, 'components'), { recursive: true })
  return tmp
}

// 1. CSS-declaration-side extraction, no Tailwind config.
{
  const tmp = mktmp('css-extract')
  fs.writeFileSync(path.join(tmp, 'styles/main.css'), `
.card { padding: 28px; margin: 12px 8px; }
.header { padding: 28px; gap: 56px; }
.footer { margin-top: 80px; }
`)
  const r = await computeIdentity({ root: tmp })
  const byPx = Object.fromEntries(r.structured.spacingObserved.map((s) => [s.px, s]))
  expect(byPx[28]?.count === 2, `[css-extract] 28px seen twice, frequency-ranked (got ${JSON.stringify(byPx[28])})`)
  expect(!!byPx[12], '[css-extract] 12px (from margin shorthand) captured')
  expect(!!byPx[8], '[css-extract] 8px (from margin shorthand, second value) captured')
  expect(!!byPx[56], '[css-extract] 56px (gap) captured')
  expect(!!byPx[80], '[css-extract] 80px (margin-top) captured')
  expect(/spacingObserved:/.test(r.identityContent), '[css-extract] identity.yaml carries the spacingObserved section')
  expect(/spacing-28:.*seen 2×/.test(r.identityContent), '[css-extract] 28px annotated "seen 2×"')
  // #359 — one review rule with `dna doctor`: 12 is on the grid, so nothing questions it
  expect(/spacing-12:.*# seen once$/m.test(r.identityContent), '[css-extract] a once-seen value on the grid carries its count and no REVIEW (it is not unreviewed)')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// 2. Merge: JS/TS arbitrary-class usage AND CSS-declaration usage, overlapping value.
{
  const tmp = mktmp('merge')
  fs.writeFileSync(path.join(tmp, 'styles/main.css'), `.card { padding: 28px; }\n`)
  fs.writeFileSync(path.join(tmp, 'components/Card.tsx'), `
export function Card() {
  return <div className="p-[28px] gap-[40px]">Click</div>
}
`)
  const r = await computeIdentity({ root: tmp })
  const byPx = Object.fromEntries(r.structured.spacingObserved.map((s) => [s.px, s]))
  expect(!!byPx[28], '[merge] 28px present exactly once in the merged list, not twice')
  expect(byPx[28]?.count === 2, `[merge] 28px count combines CSS (1) + JS/TS (1) = 2 (got ${byPx[28]?.count})`)
  expect(!!byPx[40], '[merge] JS/TS-only value (40px) still present')
  const occurrences28 = (r.identityContent.match(/spacing-28:/g) || []).length
  expect(occurrences28 === 1, `[merge] 28px appears exactly ONCE in identity.yaml, not as two disconnected entries (got ${occurrences28})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

// 3 & 4. mode: "scale" — on-grid-but-unlisted → prefer-scale-step; genuinely
// off-grid → still off-grid-spacing, unchanged.
{
  const tmp = mktmp('scale-mode')
  fs.writeFileSync(path.join(tmp, 'styles/main.css'), `
.a { padding: 28px; }   /* on-grid (grid=4), not in the promoted scale below */
.b { padding: 30px; }   /* genuinely off-grid at grid=4 */
.c { padding: 16px; }   /* on-grid AND in the promoted scale */
`)
  await runStart({ yes: true, root: tmp })
  const cfgPath = path.join(tmp, 'ds-lint.config.json')
  const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'))
  cfg.rules['off-grid-spacing'] = { severity: 'error', mode: 'scale', scale: [4, 8, 12, 16, 24, 32] }
  fs.writeFileSync(cfgPath, JSON.stringify(cfg))
  const { out, ret } = await capture(() => runLint({ root: tmp, audit: true }))
  expect(/prefer-scale-step.*28px/.test(out), '[scale-mode] 28px (on-grid, not a promoted step) → prefer-scale-step, names the value')
  expect(!/off-grid-spacing.*28px/.test(out), '[scale-mode] 28px is NOT reported as off-grid-spacing (it IS on-grid)')
  expect(/off-grid-spacing.*30px/.test(out), '[scale-mode] 30px (genuinely off-grid) → still off-grid-spacing, unchanged')
  expect(!/prefer-scale-step.*30px/.test(out), '[scale-mode] 30px is NOT downgraded to prefer-scale-step (it is off-grid, not merely unlisted)')
  expect(!/off-grid-spacing.*16px/.test(out) && !/prefer-scale-step.*16px/.test(out), '[scale-mode] 16px (in the promoted scale) is clean')
  expect(ret.code === 1, '[scale-mode] exit 1 — the real off-grid-spacing violation (30px) still gates')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// 5. `dna start --force` migration: an existing single-value scales.spacing (plain
// grid divisor) must survive alongside the new spacingObserved data, not get lost.
{
  const tmp = mktmp('force-migrate')
  fs.mkdirSync(path.join(tmp, '.dna'), { recursive: true })
  fs.writeFileSync(path.join(tmp, '.dna/identity.yaml'), `# .dna/identity.yaml
palette:
scales:
  type:
  spacing: { value: 8, from: code, at: 2026-01-01 }
families:
  allowed: []
`)
  fs.writeFileSync(path.join(tmp, 'styles/main.css'), `.card { padding: 24px; margin: 40px; }\n`)
  fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), JSON.stringify({ includePaths: ['components', 'styles'], tokenSources: ['styles/**/*.css'], scale: 8 }))
  const r1 = await computeIdentity({ root: tmp, force: true })
  expect(r1.structured.spacing.grid === 8, `[force-migrate] pre-existing grid divisor (8) preserved through --force (got ${r1.structured.spacing.grid})`)
  expect(r1.structured.spacingObserved.some((s) => s.px === 24), '[force-migrate] new spacingObserved data (24px) extracted alongside the preserved grid value')
  expect(r1.structured.spacingObserved.some((s) => s.px === 40), '[force-migrate] new spacingObserved data (40px) extracted alongside the preserved grid value')
  await runStart({ yes: true, root: tmp, force: true })
  const idy = fs.readFileSync(path.join(tmp, '.dna/identity.yaml'), 'utf8')
  expect(/spacing: \{ value: "?8"?,/.test(idy), '[force-migrate] identity.yaml on disk keeps the grid divisor at 8 after --force')
  expect(/spacingObserved:/.test(idy), '[force-migrate] identity.yaml on disk now also carries spacingObserved')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// 6. Regression — `mode` absent (default "grid") — CSS-declaration spacing values are
// checked purely by grid divisibility, unaffected by spacingObserved or this issue's
// rule addition, exactly as before.
{
  const tmp = mktmp('regression-grid')
  fs.writeFileSync(path.join(tmp, 'styles/main.css'), `
.a { padding: 28px; }
.b { padding: 30px; }
`)
  await runStart({ yes: true, root: tmp })
  const { out, ret } = await capture(() => runLint({ root: tmp, audit: true }))
  expect(!/off-grid-spacing.*28px/.test(out), '[regression-grid] 28px (on-grid) not flagged, default mode unchanged')
  expect(!/prefer-scale-step/.test(out), '[regression-grid] prefer-scale-step never fires outside mode: "scale"')
  expect(/off-grid-spacing.*30px/.test(out), '[regression-grid] 30px (off-grid) still flagged by plain grid check, unchanged')
  expect(ret.code === 1, '[regression-grid] exit 1 — the real off-grid violation still gates')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// 7. Realistic multi-value fixture, modeled on the issue's real 13-step consumer data
// — not a 2-3-value toy.
{
  const tmp = mktmp('realistic')
  const steps = [4, 8, 12, 16, 20, 24, 28, 32, 40, 48, 56, 64, 80]
  const lines = []
  for (const [i, px] of steps.entries()) lines.push(`.step-${i} { padding: ${px}px; margin-bottom: ${px}px; }`)
  fs.writeFileSync(path.join(tmp, 'styles/main.css'), lines.join('\n') + '\n')
  const r = await computeIdentity({ root: tmp })
  expect(r.structured.spacingObserved.length === steps.length, `[realistic] all ${steps.length} distinct steps captured (got ${r.structured.spacingObserved.length})`)
  for (const px of steps) expect(r.structured.spacingObserved.some((s) => s.px === px && s.count === 2), `[realistic] ${px}px captured with count 2 (padding + margin-bottom)`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

console.log(failures ? `\n✗ spacing-scale-extraction: ${failures} failure(s).` : '\n✓ spacing-scale-extraction: all checks passed')
process.exit(failures ? 1 : 0)
