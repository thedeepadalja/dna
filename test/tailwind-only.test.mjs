#!/usr/bin/env node
/**
 * Tailwind-only fixture — issue #40: `dna start` on a codebase styled entirely with
 * Tailwind utility classes (no CSS custom properties anywhere) must produce a real
 * identity, not "No identity to extract". Confirmed live (2026-08-04) against two real
 * Tailwind-only codebases: extraction found nothing, and the color-family-allowlist
 * rule's default `allowedFamilies: []` then flagged every Tailwind color class — a
 * 100%-false-positive wall of red.
 *
 * Same self-consistency invariant as first-run.test.mjs (extract-then-check agrees),
 * applied to the additive Tailwind-family extraction path instead of the CSS path:
 *   - no CSS custom properties, no raw hex in CSS, no CSS type-scale declarations
 *   - `dna start` still produces families.allowed, frequency-ranked and review-annotated
 *   - `dna check` immediately after is clean
 *   - a planted OFF-palette Tailwind family still fires — the rule still gates real
 *     violations, it isn't just passing everything
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runStart, runLint } from '../core/index.mjs'
import { setEngine } from '../core/engine.mjs'
// #694: learned is the default engine now; this test is about the old engine's behaviour, so it pins it
setEngine('old')

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-tailwind-only-'))
fs.mkdirSync(path.join(tmp, 'components'), { recursive: true })
const tsxPath = path.join(tmp, 'components/Button.tsx')
// no CSS custom properties, no CSS at all — the dominant AI-IDE-generated-app shape.
fs.writeFileSync(tsxPath, `
export function Button() {
  return (
    <div className="bg-slate-800 text-slate-100 border-slate-700">
      <button className="bg-blue-600 text-white hover:bg-blue-700">Click</button>
      <span className="bg-slate-800 text-slate-200">Label</span>
      <p className="text-red-500">Error state</p>
    </div>
  )
}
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
console.log('\ntailwind-only fixture — no CSS custom properties, families extracted from usage, self-consistent')

// 1. no identity → the seed message, never a tick
const pre = await capture(() => runLint({ root: tmp, audit: true }))
expect(pre.ret.status === 'no-identity' && !pre.out.includes('✓'), 'before start: no-identity, no tick')

// 2. dna start — must NOT say "No identity to extract" (the bug this issue fixes)
const start = await capture(() => runStart({ yes: true, root: tmp }))
expect(start.ret.status === 'pass', 'start: identity created (not "no identity to extract")')
expect(!start.out.includes('No identity to extract'), 'start: never prints the bare no-op message when Tailwind families are found')

const idy = fs.readFileSync(path.join(tmp, '.dna/identity.yaml'), 'utf8')
expect(/families:\s*\n\s*allowed:/.test(idy), 'identity: families.allowed section present')
expect(/-\s*slate\s+# seen 5× in usage — REVIEW: keep or drop/.test(idy), 'identity: dominant family (slate, 5 occurrences) frequency-ranked and review-annotated')
expect(/-\s*blue\s+# seen 2× in usage — REVIEW: keep or drop/.test(idy), 'identity: blue family annotated with its own count')
expect(/-\s*red\s+# seen 1× in usage — REVIEW: keep or drop/.test(idy), 'identity: seen-once family INCLUDED and annotated (never silently dropped)')
// frequency ranking: slate (5) before blue (2) before red (1)
const order = ['slate', 'blue', 'red'].map((f) => idy.indexOf(`- ${f}`))
expect(order[0] < order[1] && order[1] < order[2], 'identity: families frequency-ranked, most-used first')

// 3. SELF-CONSISTENCY: check immediately after start = 0 errors on the same codebase
// the identity was extracted from (extraction and checking must agree).
const baseline = await capture(() => runLint({ root: tmp, audit: true }))
expect((baseline.out.match(/^ {2}ERROR/gm) || []).length === 0 && baseline.ret.code === 0, 'post-start baseline: 0 errors (extract-then-check is self-consistent)')

// 4. a genuinely off-palette family (not extracted — never appeared in source) must
// still fire, proving the rule still gates real violations rather than passing everything.
fs.appendFileSync(tsxPath, '\nexport const Bad = () => <div className="bg-emerald-500" />\n')
const post = await capture(() => runLint({ root: tmp, audit: true }))
expect(/color-family-allowlist.*bg-emerald-500/.test(post.out), 'plant: off-palette Tailwind family (emerald) fired')
expect(post.ret.code === 1, 'plant: exit 1 — the rule still gates real violations')

fs.rmSync(tmp, { recursive: true, force: true })
console.log(failures ? `\n✗ tailwind-only fixture — ${failures} failure(s): the journey does not close.` : '\n✓ tailwind-only fixture — Tailwind-only extraction produces a real, self-consistent identity.')
process.exit(failures ? 1 : 0)
