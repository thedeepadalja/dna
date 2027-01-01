#!/usr/bin/env node
/**
 * Issue #80 — follow-up to #75. `classifyStyleValue()`'s `boxShadow` shorthand path
 * extracted only the FIRST embedded color found anywhere in the whole `box-shadow`
 * value (`s.match(EMBEDDED_COLOR_RE)`, non-global). A comma-separated multi-shadow value
 * — `box-shadow: <shadow-1>, <shadow-2>, ...` — can carry a separate color per shadow;
 * any color after the first one that regex happened to match went completely unchecked.
 * Concretely: if the FIRST shadow's color was on-palette (so no violation) and a LATER
 * shadow's color was off-palette, the whole declaration passed silently — a real gap,
 * not just a hypothetical one, since design systems often reuse an on-brand color for
 * the primary shadow layer and a stray literal for an inset/highlight layer.
 *
 * Fix: `box-shadow` values are now split on top-level commas only (paren-depth tracked,
 * so commas inside an `rgba(...)`/`hsla(...)` call's own argument list are never treated
 * as shadow separators), and every resulting shadow segment's embedded color is checked
 * independently. `border` is untouched — its shorthand only ever has one color, so it
 * keeps the single-match path added by #75.
 *
 * Covers every acceptance criterion:
 *   - a multi-shadow value with the violation in the SECOND shadow (not the first) is
 *     flagged — this is the regression case: the old code's first-match-in-string
 *     behavior would have found the first shadow's ON-palette color, concluded there was
 *     nothing to flag, and never looked at the second shadow at all
 *   - a multi-shadow value where every shadow's color is on-palette is not flagged
 *   - single-shadow box-shadow (unchanged, #75 scope) and border (unchanged, #75 scope,
 *     single color only) still behave exactly as before
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runStart, runLint } from '../core/index.mjs'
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
console.log('\nbox-shadow multi-shadow — every comma-separated shadow\'s color is checked, not just the first')

function mkProject(css) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-boxshadow-multi-'))
  fs.mkdirSync(path.join(tmp, 'styles'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'styles/app.css'), css)
  return tmp
}

// Same technique as shorthand-color-props.test.mjs: force allowedFamilies: [] and strip
// any identity palette entries so every literal color hits the raw color-family-allowlist
// rule instead of being treated as "the codebase's own color" (prefer-token).
async function forceRawAllowlist(tmp) {
  const idyPath = path.join(tmp, '.dna/identity.yaml')
  let idy = fs.readFileSync(idyPath, 'utf8')
  idy = idy.replace(/families:\s*\n\s*allowed:[\s\S]*?(?=\n\S|\n*$)/, 'families:\n  allowed: []\n')
  idy = idy.replace(/palette:\s*\n(?:.*\n)*?(?=scales:)/, 'palette:\n')
  fs.writeFileSync(idyPath, idy)
}

// 1. Violation in the SECOND shadow only, with the FIRST shadow's color left genuinely
// on-palette (not forced off via forceRawAllowlist) by having `dna start` observe it
// used elsewhere in the codebase first. This is the actual regression case: the old,
// non-global `s.match(EMBEDDED_COLOR_RE)` over the whole value would find the first
// color in string order — `#4477ee`, on-palette, no violation — and never reach the
// second shadow's `rgba(255,0,0,0.05)` at all, so the declaration passed silently.
{
  const tmp = mkProject(`
.brand { color: #4477ee; }
.dropdown { box-shadow: 0 2px 4px #4477ee, inset 0 1px 0 rgba(255, 0, 0, 0.05); }
`)
  await runStart({ yes: true, root: tmp })
  const { out, ret } = await capture(() => runLint({ root: tmp, audit: true }))
  expect(/color-family-allowlist.*box-shadow: 0 2px 4px #4477ee, inset 0 1px 0 rgba\(255, 0, 0, 0\.05\)/.test(out), 'off-palette color in the SECOND shadow is flagged even though the first shadow\'s color is on-palette')
  expect(ret.code === 1, 'exit 1 — the second-shadow violation is not silently missed')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// 2. Every shadow's color is on-palette (both observed elsewhere in the codebase by
// `dna start`, so both resolve as identity colors, not raw literals) → no
// color-family-allowlist violation for either shadow.
{
  const tmp = mkProject(`
.brand { color: #4477ee; }
.accent { color: #22aa66; }
.dropdown { box-shadow: 0 2px 4px #4477ee, inset 0 1px 0 #22aa66; }
`)
  await runStart({ yes: true, root: tmp })
  const { out, ret } = await capture(() => runLint({ root: tmp, audit: true }))
  expect(!/color-family-allowlist/.test(out), 'multi-shadow value with every shadow on-palette is never flagged')
  expect(ret.code === 0, 'exit 0 — nothing off-palette to flag')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// 3. Both shadows off-palette → both are independently detected (proves the fix checks
// every shadow, not just "the first" vs. "the last").
{
  const tmp = mkProject(`
:root { --brand: #1f6feb; }
.dropdown { box-shadow: 0 2px 4px rgba(10, 20, 30, 0.4), inset 0 1px 0 rgba(255, 0, 0, 0.05); }
`)
  await runStart({ yes: true, root: tmp })
  await forceRawAllowlist(tmp)
  const { out, ret } = await capture(() => runLint({ root: tmp, audit: true }))
  const matches = out.match(/color-family-allowlist/g) || []
  expect(matches.length === 2, 'two independent color-family-allowlist violations — one per off-palette shadow color, proving both were detected rather than one silently overwriting/dropping the other')
  expect(/rgba\(10, 20, 30, 0\.4\)/.test(out) && /rgba\(255, 0, 0, 0\.05\)/.test(out), 'the flagged lines show both shadows, confirming neither was dropped from the raw value')
  expect(ret.code === 1, 'exit 1 — off-palette colors in a multi-shadow value gate the build')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// 4. Commas INSIDE an rgba()/hsla() call's own argument list must never be mistaken for
// a shadow separator — a 3-shadow value where the middle shadow has no color at all, and
// the outer two each have a color, must resolve to exactly 2 detected colors (proving the
// split is comma-depth-aware, not a naive `.split(',')` that would fragment `rgba(0,0,0,.4)`
// into three bogus non-color pieces or otherwise misalign shadow boundaries).
{
  const tmp = mkProject(`
:root { --brand: #1f6feb; }
.stack { box-shadow: 0 2px 4px rgba(0, 0, 0, 0.4), 0 4px 8px, inset 0 1px 0 rgba(255, 0, 0, 0.05); }
`)
  await runStart({ yes: true, root: tmp })
  await forceRawAllowlist(tmp)
  const { out, ret } = await capture(() => runLint({ root: tmp, audit: true }))
  expect(/color-family-allowlist.*box-shadow: 0 2px 4px rgba\(0, 0, 0, 0\.4\), 0 4px 8px, inset 0 1px 0 rgba\(255, 0, 0, 0\.05\)/.test(out), 'a colorless middle shadow does not break detection of colors in the shadows around it')
  expect(ret.code === 1, 'exit 1 — both real colors still gate the build despite the colorless middle shadow and the nested commas inside each rgba(...)')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// 5. Regression: single-shadow box-shadow (issue #75's original scope) and border
// shorthand (single color only, #75, explicitly NOT in scope for this issue) are
// completely unchanged.
{
  const tmp = mkProject(`
:root { --brand: #1f6feb; }
.tag { box-shadow: 0 1px 2px rgba(20, 30, 40, 0.5); }
.card { border: 1px solid rgba(182, 141, 66, 0.45); }
`)
  await runStart({ yes: true, root: tmp })
  await forceRawAllowlist(tmp)
  const { out, ret } = await capture(() => runLint({ root: tmp, audit: true }))
  expect(/color-family-allowlist.*box-shadow: 0 1px 2px rgba\(20, 30, 40, 0\.5\)/.test(out), 'single-shadow box-shadow still flagged exactly as before (#75)')
  expect(/color-family-allowlist.*border: 1px solid rgba\(182, 141, 66, 0\.45\)/.test(out), 'border shorthand single-color behavior completely unchanged (#75)')
  expect(ret.code === 1, 'exit 1')
  fs.rmSync(tmp, { recursive: true, force: true })
}

console.log(failures ? `\n✗ box-shadow multi-shadow — ${failures} failure(s).` : '\n✓ box-shadow multi-shadow — every comma-separated shadow\'s color is checked independently, top-level-vs-nested commas correctly distinguished, single-shadow/border behavior unchanged.')
process.exit(failures ? 1 : 0)
