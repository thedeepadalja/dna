#!/usr/bin/env node
/**
 * Negative Tailwind spacing utilities — issue #44: `splitPrefix()`'s
 * `cls.startsWith(p + '-')` check can never match a class beginning with `-`
 * (e.g. `-mt-2.5` doesn't start with `"mt-"`), so every negative spacing class was
 * silently dropped before it even reached classification — off-grid-spacing never saw
 * it, and a real off-grid negative value passed silently.
 *
 * Covers every acceptance criterion from the issue:
 *   - -mt-2.5 (grid=4, -10px) → flagged as off-grid-spacing
 *   - -mt-3 (-12px, on-grid) → NOT flagged
 *   - -space-x-2.5 → flagged (the space/divide prefix family)
 *     (note: `inset` is not a recognized prefix in SPACE_PREFIX at all — even for
 *     positive values — so it's pre-existing out-of-scope per the issue, not covered
 *     here; only prefixes already in SPACE_PREFIX are exercised)
 *   - existing positive-value cases (mt-2.5, gap-4, ...) unchanged
 *   - fractional utilities, arbitrary values (mt-[13px]), and negative arbitrary
 *     values (-mt-[13px]) remain correctly handled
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
console.log('\nnegative Tailwind spacing utilities — -mt-2.5 etc. must be checked against the grid like their positive counterparts')

function mkProject(tsx) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-negspacing-'))
  fs.mkdirSync(path.join(tmp, 'components'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'components/Button.tsx'), tsx)
  return tmp
}

// 1. -mt-2.5 (grid=4, -10px, off-grid) → flagged. -mt-3 (-12px, on-grid) → NOT
// flagged. -space-x-2.5 (off-grid, space family) → flagged. Existing positive cases
// (mt-2.5 off-grid, gap-4 on-grid) unchanged alongside the negative ones.
{
  const tmp = mkProject(`
export function Button() {
  return (
    <div className="bg-slate-500 -mt-2.5 -mt-3 -space-x-2.5 mt-2.5 gap-4">
      Click
    </div>
  )
}
`)
  await runStart({ yes: true, root: tmp })
  const { out, ret } = await capture(() => runLint({ root: tmp, audit: true }))
  expect(/off-grid-spacing.*-mt-2\.5/.test(out), '-mt-2.5 (-10px) flagged as off-grid-spacing')
  expect(!/off-grid-spacing.*-mt-3\b/.test(out), '-mt-3 (-12px, on-grid) NOT flagged')
  expect(/off-grid-spacing.*-space-x-2\.5/.test(out), '-space-x-2.5 (off-grid, space family) flagged')
  expect(/off-grid-spacing.*(?<!-)mt-2\.5/.test(out), 'existing positive case (mt-2.5, off-grid) still flagged, unchanged')
  expect(!/off-grid-spacing.*gap-4\b/.test(out), 'existing positive on-grid case (gap-4) still not flagged, unchanged')
  expect(ret.code === 1, 'exit 1 — real off-grid violations gate')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// 2. Arbitrary values, negative arbitrary values, and fractional utilities remain
// correctly handled (regression guard — arbitrary-values is its own rule, distinct
// from off-grid-spacing, and must not be affected by the sign-stripping fix).
{
  const tmp = mkProject(`
export function Button() {
  return (
    <div className="bg-slate-500 mt-[13px] -mt-[13px] p-1.5 -mx-1.5">
      Click
    </div>
  )
}
`)
  await runStart({ yes: true, root: tmp })
  // Issue #129: `dna start` now auto-observes any arbitrary spacing value used in
  // JS/TS (even once) into scales.spacingObserved, and prefer-token-class matches
  // against it — the same parity behavior color already has. That's this fixture's
  // own 13px value self-observing and downgrading, which is correct #129 behavior but
  // orthogonal to what THIS test checks (sign-handling in arbitrary-values
  // classification, from #44) — strip the auto-observed entries so this test keeps
  // isolating what it was written to verify. Issue #131 merged the JS/TS-observed and
  // CSS-declaration-observed spacing sources into one list under unprefixed
  // `spacing-{px}` names (previously `js-spacing-{px}`) — match the new key.
  const idyPath = path.join(tmp, '.dna/identity.yaml')
  const idyStripped = fs.readFileSync(idyPath, 'utf8').split('\n').filter((l) => !/spacing--?13:/.test(l)).join('\n')
  fs.writeFileSync(idyPath, idyStripped)
  const { out } = await capture(() => runLint({ root: tmp, audit: true }))
  expect(/arbitrary-values.*(?<!-)mt-\[13px\]/.test(out), 'positive arbitrary value (mt-[13px]) still flagged as arbitrary-values')
  expect(/arbitrary-values.*-mt-\[13px\]/.test(out), 'negative arbitrary value (-mt-[13px]) flagged as arbitrary-values (still parsed as arbitrary, not swallowed)')
  expect(/off-grid-spacing.*-mx-1\.5/.test(out), '-mx-1.5 (fractional, negative, -6px, off-grid) classified and flagged, not silently dropped')
  fs.rmSync(tmp, { recursive: true, force: true })
}

console.log(failures ? `\n✗ negative Tailwind spacing utilities — ${failures} failure(s).` : '\n✓ negative Tailwind spacing utilities — negative classes now classified and checked against the grid same as positive ones, positive cases unchanged.')
process.exit(failures ? 1 : 0)
