#!/usr/bin/env node
/**
 * Issue #135 — radius had no identity representation (`dna start` extracted no radius
 * section at all) and no membership-based enforcement (`core/rules.mjs`'s radius check
 * was grid-divisibility only, with no allowlist) — making the pill/circle idiom
 * (`999px`, `9999px`, `50%`) permanently illegal with no legal path except a per-line
 * ignore comment. Mirrors #131's spacing-extraction pattern closely (see
 * spacing-scale-extraction.test.mjs), applied to radius.
 *
 * Covers:
 *   1. A CSS file with several `border-radius`/`border-*-radius` declarations,
 *      including a dominant pill value → `dna start` extracts a frequency-ranked,
 *      review-annotated `scales.radius` (small values) and `scales.radiusIdioms`
 *      (999px auto-detected as a likely idiom, annotated with its observed count).
 *   2. Idiom auto-detection: a large round-number px value (>= 100) and a %-based
 *      value are classified as idioms, not scale steps; a small value stays a scale
 *      step. The three industry-standard defaults (999px/9999px/50%) are always
 *      present even when unobserved.
 *   3. Merge: JS/TS `rounded-[Npx]` Tailwind arbitrary-class usage merges with the
 *      CSS-declaration side by value (one entry, combined count).
 *   4. Enforcement — `dna check`: a modeled radius idiom (999px) is legal (CSS decl
 *      AND Tailwind class); a genuinely off-scale, non-idiom value (13px) still
 *      errors; a value in the reviewed scale is legal as a CSS decl and downgrades
 *      (not errors) as a Tailwind class.
 *   5. `dna start --force` after a radius value has been hand-adopted (promoted from
 *      `scales.radiusIdioms`/observed into `scales.radius`, or vice versa) preserves
 *      the adoption and its provenance — the existing seed/provenance machinery
 *      already used for palette/type/spacing, verified directly for radius too.
 *   6. A realistic fixture: a pill radius used dozens of times (dominant, not a rare
 *      edge case) → recognized, zero false errors.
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
console.log('\nradius-modeling (issue #135) — observed radius scale + idiom modeling from real CSS declarations, merged with JS/TS usage, membership enforcement')

function mktmp(name) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `dna-radius-${name}-`))
  fs.mkdirSync(path.join(tmp, 'styles'), { recursive: true })
  fs.mkdirSync(path.join(tmp, 'components'), { recursive: true })
  return tmp
}

// 1 & 2. CSS-declaration extraction + idiom auto-detection.
{
  const tmp = mktmp('css-extract')
  fs.writeFileSync(path.join(tmp, 'styles/main.css'), `
.button { border-radius: 999px; }
.avatar { border-radius: 999px; }
.badge { border-radius: 999px; }
.card { border-radius: 8px; }
.tooltip { border-radius: 4px; border-top-left-radius: 4px; }
.circle { border-radius: 50%; }
`)
  const r = await computeIdentity({ root: tmp })
  const scaleByPx = Object.fromEntries(r.structured.radiusScale.map((s) => [s.px, s]))
  const idiomByLabel = Object.fromEntries(r.structured.radiusIdioms.map((i) => [i.label, i]))
  expect(!!scaleByPx[8], '[css-extract] 8px captured as a reviewed radius scale step')
  expect(!!scaleByPx[4], '[css-extract] 4px captured as a reviewed radius scale step (border-radius + border-top-left-radius merged)')
  expect(scaleByPx[4]?.count === 2, `[css-extract] 4px count combines border-radius (1) + border-top-left-radius (1) = 2 (got ${scaleByPx[4]?.count})`)
  expect(!scaleByPx[999], '[css-extract] 999px is NOT in the reviewed scale (auto-detected as an idiom instead)')
  expect(!!idiomByLabel['999px'], '[css-extract] 999px auto-detected as a likely idiom')
  expect(idiomByLabel['999px']?.count === 3, `[css-extract] 999px idiom count reflects all 3 observed occurrences (got ${idiomByLabel['999px']?.count})`)
  expect(!!idiomByLabel['50%'], '[css-extract] 50% (percent-based) auto-detected as a likely idiom')
  expect(idiomByLabel['50%']?.count === 1, '[css-extract] 50% observed once')
  expect(!!idiomByLabel['9999px'], '[css-extract] 9999px present as a seeded default even though never observed')
  expect(idiomByLabel['9999px']?.seededDefault === true, '[css-extract] 9999px flagged as a seeded default, not an observed value')
  expect(/scales:/.test(r.identityContent) && /  radius:/.test(r.identityContent), '[css-extract] identity.yaml carries a scales.radius section')
  expect(/radiusIdioms:/.test(r.identityContent), '[css-extract] identity.yaml carries a scales.radiusIdioms section')
  expect(/- 999px {3}# seen 3×/.test(r.identityContent), '[css-extract] 999px annotated "seen 3×" in the idiom list')
  expect(/- 9999px {3}# seeded default/.test(r.identityContent), '[css-extract] 9999px annotated as a seeded default in the idiom list')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// 3. Merge: JS/TS Tailwind arbitrary-class radius usage + CSS-declaration usage.
{
  const tmp = mktmp('merge')
  fs.writeFileSync(path.join(tmp, 'styles/main.css'), `.card { border-radius: 12px; }\n`)
  fs.writeFileSync(path.join(tmp, 'components/Card.tsx'), `
export function Card() {
  return <div className="rounded-[12px] rounded-[999px]">Click</div>
}
`)
  const r = await computeIdentity({ root: tmp })
  const scaleByPx = Object.fromEntries(r.structured.radiusScale.map((s) => [s.px, s]))
  const idiomByLabel = Object.fromEntries(r.structured.radiusIdioms.map((i) => [i.label, i]))
  expect(scaleByPx[12]?.count === 2, `[merge] 12px count combines CSS (1) + JS/TS (1) = 2 (got ${scaleByPx[12]?.count})`)
  const occurrences12 = (r.identityContent.match(/radius-12:/g) || []).length
  expect(occurrences12 === 1, `[merge] 12px appears exactly once in identity.yaml, not as two disconnected entries (got ${occurrences12})`)
  expect(idiomByLabel['999px']?.count === 1, '[merge] JS/TS-only idiom (999px from rounded-[999px]) captured')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// 4. Enforcement — dna check: idiom legal (decl + class), off-scale non-idiom errors,
// scale-member legal as decl / downgrades as class.
{
  const tmp = mktmp('enforce')
  // Extraction fixture WITHOUT the 13px outlier — `dna start` writes 8px into the
  // reviewed scale and 999px/50% into idioms. 13px is added to source only AFTER
  // extraction, simulating the real workflow: a value never reviewed/adopted into the
  // identity (as opposed to one a human deliberately deleted as an outlier — both cases
  // end the same way, "not in the identity").
  fs.writeFileSync(path.join(tmp, 'styles/main.css'), `
.card { border-radius: 8px; }
.button { border-radius: 999px; }
.circle { border-radius: 50%; }
`)
  fs.writeFileSync(path.join(tmp, 'components/Card.tsx'), `
export function Card() {
  return <div className="rounded-[999px] rounded-[8px]">Click</div>
}
`)
  await runStart({ yes: true, root: tmp })
  fs.appendFileSync(path.join(tmp, 'styles/main.css'), `.bad { border-radius: 13px; }\n`)
  const { out, ret } = await capture(() => runLint({ root: tmp, audit: true }))
  expect(!/arbitrary-values.*999px/.test(out), '[enforce] border-radius: 999px (idiom) is legal — no arbitrary-values error')
  expect(!/arbitrary-values.*50%/.test(out), '[enforce] border-radius: 50% (idiom) is legal — no arbitrary-values error')
  expect(!/arbitrary-values.*8px\)/.test(out) || /prefer-token-class.*rounded-\[8px\]/.test(out), '[enforce] border-radius: 8px (reviewed scale step, CSS decl) is legal outright')
  expect(/arbitrary-values.*13px/.test(out), '[enforce] border-radius: 13px (genuinely off-scale, non-idiom) still errors')
  expect(/prefer-token-class.*rounded-\[999px\]/.test(out) === false, '[enforce] rounded-[999px] (idiom, class usage) is legal outright, not merely downgraded')
  expect(!/arbitrary-values.*rounded-\[999px\]/.test(out), '[enforce] rounded-[999px] (idiom) never reported as arbitrary-values')
  expect(/prefer-token-class.*rounded-\[8px\]/.test(out), '[enforce] rounded-[8px] (reviewed scale step, class usage) downgrades to prefer-token-class, not legal outright')
  expect(ret.code === 1, '[enforce] exit 1 — the real off-scale violation (13px) still gates')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// 5. `dna start --force` — a hand-adopted radius value (promoted into scales.radius,
// with a seed-recorded provenance decision) survives re-extraction with its authority
// intact, same machinery already verified for palette/type/spacing.
{
  const tmp = mktmp('force-provenance')
  fs.writeFileSync(path.join(tmp, 'styles/main.css'), `.card { border-radius: 6px; }\n`)
  fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), JSON.stringify({
    includePaths: ['components', 'styles'],
    tokenSources: ['styles/**/*.css'],
    provenanceSeed: 'seed.jsonl',
  }))
  fs.writeFileSync(path.join(tmp, 'seed.jsonl'), JSON.stringify({
    rule: 'scales.radius.radius-6', from: 'design', at: '2025-06-01', reason: 'hand-adopted from Figma radius token',
  }) + '\n')
  const r1 = await computeIdentity({ root: tmp })
  expect(/radius-6: \{ value: "?6"?, from: design, at: 2025-06-01, reason: "hand-adopted from Figma radius token" \}/.test(r1.identityContent),
    `[force-provenance] first extraction honors the seed's provenance for scales.radius.radius-6 (got: ${r1.identityContent.match(/radius-6:.*/)?.[0]})`)
  await runStart({ yes: true, root: tmp })
  // Second run: force a re-extraction — the seed is re-applied (loaded fresh from
  // seed.jsonl every run, same as palette/type/spacing), so provenance must still show
  // design authority, not silently reset to `from: code`.
  const r2 = await computeIdentity({ root: tmp, force: true })
  expect(/radius-6: \{ value: "?6"?, from: design, at: 2025-06-01, reason: "hand-adopted from Figma radius token" \}/.test(r2.identityContent),
    '[force-provenance] `dna start --force` re-derives scales.radius but preserves the seeded provenance decision (from: design), not silently resetting to from: code')
  await runStart({ yes: true, root: tmp, force: true })
  const idy = fs.readFileSync(path.join(tmp, '.dna/identity.yaml'), 'utf8')
  expect(/from: design/.test(idy), '[force-provenance] identity.yaml on disk keeps the design-authority provenance after --force')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// 6. Realistic fixture — dominant pill radius (used dozens of times, not a rare edge
// case), modeled on the issue's real 792-occurrence consumer repro.
{
  const tmp = mktmp('realistic')
  const lines = []
  for (let i = 0; i < 40; i++) lines.push(`.pill-${i} { border-radius: 999px; }`)
  for (let i = 0; i < 5; i++) lines.push(`.card-${i} { border-radius: 8px; }`)
  fs.writeFileSync(path.join(tmp, 'styles/main.css'), lines.join('\n') + '\n')
  const r = await computeIdentity({ root: tmp })
  const idiomByLabel = Object.fromEntries(r.structured.radiusIdioms.map((i) => [i.label, i]))
  expect(idiomByLabel['999px']?.count === 40, `[realistic] dominant pill value (999px) captured with its full 40× count (got ${idiomByLabel['999px']?.count})`)
  await runStart({ yes: true, root: tmp })
  const { out, ret } = await capture(() => runLint({ root: tmp, audit: true }))
  expect(!/arbitrary-values.*999px/.test(out), '[realistic] the dominant pill radius produces zero false errors')
  expect(ret.code === 0, `[realistic] clean run — dominant pill idiom + reviewed 8px scale step, no violations (exit ${ret.code})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

console.log(failures ? `\n✗ radius-modeling: ${failures} failure(s).` : '\n✓ radius-modeling: all checks passed')
process.exit(failures ? 1 : 0)
