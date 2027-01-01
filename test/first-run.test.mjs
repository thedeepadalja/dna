#!/usr/bin/env node
/**
 * First-run fixture — the reviewer's exact case, now with the SELF-CONSISTENCY
 * invariant in front: immediately after `dna start`, `dna check` must be near-clean.
 * Values that came from the codebase are legal in the form they appear there —
 * "these are your colors" must never be followed by "you may not use your colors".
 *
 * Baseline stylesheet deliberately contains what over-strict checking would flag:
 *   - a literal colour that IS a palette value (#0a5c36 — that's --brand)
 *   - seen-once font sizes (24px, 12px) that a recurrence filter would silently drop
 * Post-start check: 0 errors. Then the four plants are added and ALL must fire:
 *   .bad { color: #FF5533; padding: 18px; border-radius: 7px; font-size: 15px }
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runStart, runLint } from '../core/index.mjs'
import { setEngine } from '../core/engine.mjs'
// #694: learned is the default engine now; this test is about the old engine's behaviour, so it pins it
setEngine('old')

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-firstrun-'))
fs.mkdirSync(path.join(tmp, 'styles'), { recursive: true })
const cssPath = path.join(tmp, 'styles/app.css')
fs.writeFileSync(cssPath, `
:root {
  --ink: #14141a;
  --paper: #fbfbf9;
  --brand: #0a5c36;
}
.page { color: var(--ink); background: var(--paper); padding: 16px; font-size: 16px; }
.title { font-size: 24px; color: var(--brand); }
.body { font-size: 16px; }
.note { font-size: 12px; padding: 8px; border-radius: 8px; }
.cta { background: #0a5c36; padding: 12px; border-radius: 12px; }
.grid { margin: 24px; }
.header { color: #fff; border-bottom: 1px solid #fff; }
`)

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
console.log('\nfirst-run fixture — clean after start, then four plants all fire')

// 1. no identity → the seed message, never a tick
const pre = await capture(() => runLint({ root: tmp, audit: true }))
expect(pre.ret.status === 'no-identity' && !pre.out.includes('✓'), 'before start: no-identity, no tick')

// 1b. issue #329 — the default run, not interactive: the identity, and NOTHING outside
// .dna/ (no starter config, no CLAUDE.md, no .gitignore) — each proposed, with how to apply it
{
  const dry = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-firstrun-default-'))
  fs.mkdirSync(path.join(dry, 'styles'), { recursive: true })
  fs.copyFileSync(cssPath, path.join(dry, 'styles/app.css'))
  const def = await capture(() => runStart({ root: dry }))
  expect(def.ret.status === 'pass' && fs.existsSync(path.join(dry, '.dna/identity.yaml')), 'default start (#329): the identity is written')
  expect(JSON.stringify(fs.readdirSync(dry).sort()) === JSON.stringify(['.dna', 'styles']), `default start (#329): nothing created outside .dna/ (got ${fs.readdirSync(dry).sort().join(', ')})`)
  expect(/not changed — 3 proposed changes outside \.dna\//.test(def.out) && /ds-lint\.config\.json \(create\)/.test(def.out) && /apply: dna agent-block/.test(def.out) && /\.gitignore \(create\)/.test(def.out), 'default start (#329): the starter config, the agent block and .gitignore are listed with their apply commands')
  fs.rmSync(dry, { recursive: true, force: true })
}

// 2. dna start --yes — identity with EVERY observed size, seen-once annotated (not dropped)
const start = await capture(() => runStart({ yes: true, root: tmp }))
expect(start.ret.status === 'pass', 'start: identity created')
const idy = fs.readFileSync(path.join(tmp, '.dna/identity.yaml'), 'utf8')
expect(/step-12.*seen once/.test(idy) && /step-24.*seen once/.test(idy), 'seen-once sizes INCLUDED and annotated for review (never silently dropped)')
expect(/step-16.*seen 2×/.test(idy), 'recurring size annotated with its count')
// the messy-reality case: #fff is USED twice but DECLARED nowhere. Both extractors must
// agree usage counts as a source — it enters the palette annotated, and the baseline
// stays clean instead of flagging the codebase's own white.
expect(/white:.*#ffffff.*seen 2× in usage.*REVIEW/.test(idy), 'used-but-undeclared #fff enters the palette, annotated for review')

// 3. SELF-CONSISTENCY: check immediately after start = 0 errors, on the same codebase
// the identity was extracted from — including the literal #0a5c36 (a palette value)
// and the seen-once sizes.
const baseline = await capture(() => runLint({ root: tmp, audit: true }))
expect((baseline.out.match(/^ {2}ERROR/gm) || []).length === 0 && baseline.ret.code === 0, 'post-start baseline: 0 errors (extract-then-check is self-consistent)')
expect(!/color-family-allowlist/.test(baseline.out), 'literal palette value #0a5c36 is legal (prefer-token is opt-in, not an error)')

// 4. the plants — added AFTER start, all four must fire
fs.appendFileSync(cssPath, '.bad { color: #FF5533; padding: 18px; border-radius: 7px; font-size: 15px; }\n')
const post = await capture(() => runLint({ root: tmp, audit: true }))
const errs = (post.out.match(/^ {2}ERROR/gm) || []).length
expect(/color-family-allowlist.*#FF5533/i.test(post.out), 'plant: off-palette colour #FF5533 fired')
expect(/off-grid-spacing.*18px/.test(post.out), 'plant: off-grid padding 18px fired')
expect(/arbitrary-values\s+.*7px/.test(post.out), 'plant: off-scale radius 7px fired')
expect(/arbitrary-values\s+.*15px/.test(post.out), 'plant: off-scale font-size 15px fired')
expect(errs === 4 && post.ret.code === 1, `exactly 4 errors, exit 1 — the good rules stay clean (got ${errs})`)

fs.rmSync(tmp, { recursive: true, force: true })
console.log(failures ? `\n✗ first-run fixture — ${failures} failure(s): the journey does not close.` : '\n✓ first-run fixture — clean baseline after start; all four plants fire.')
process.exit(failures ? 1 : 0)
