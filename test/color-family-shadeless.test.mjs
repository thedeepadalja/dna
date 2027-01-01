#!/usr/bin/env node
/**
 * Shadeless Tailwind colors — issue #43: `classifyClass()`'s color branch required a
 * numeric shade suffix (`^[a-z]+-\d{2,3}$`), so shadeless built-in classes like
 * bg-white/text-white/border-white/bg-black never matched, fell through to
 * model.colorTokens.has(v) (false unless declared), and classifyClass returned null —
 * meaning the class was never even classified as a color, so color-family-allowlist
 * never saw it and a real violation passed silently.
 *
 * Covers every acceptance criterion from the issue:
 *   - allowedFamilies: [] + bg-white/text-white/border-white → flagged
 *   - allowedFamilies: ["white"] + bg-white → NOT flagged (allowlisting works)
 *   - bg-transparent, text-current, bg-none → never flagged, under any config
 *   - existing shaded-family cases (bg-violet-500) unchanged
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
console.log('\nshadeless Tailwind colors — bg-white/text-black etc. must classify as colors')

function mkProject(tsx) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-shadeless-'))
  fs.mkdirSync(path.join(tmp, 'components'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'components/Button.tsx'), tsx)
  return tmp
}

// 1. allowedFamilies: [] → bg-white/text-white/border-white all flagged, plus the
// existing shaded-family case (bg-violet-500) still fires unchanged.
{
  const tmp = mkProject(`
export function Button() {
  return (
    <div className="bg-white text-white border-white bg-violet-500">
      Click
    </div>
  )
}
`)
  await runStart({ yes: true, root: tmp })
  // force allowedFamilies: [] regardless of what start extracted, to test the raw rule
  const idyPath = path.join(tmp, '.dna/identity.yaml')
  let idy = fs.readFileSync(idyPath, 'utf8')
  idy = idy.replace(/families:\s*\n\s*allowed:[\s\S]*?(?=\n\S|\n*$)/, 'families:\n  allowed: []\n')
  fs.writeFileSync(idyPath, idy)
  const { out, ret } = await capture(() => runLint({ root: tmp, audit: true }))
  expect(/color-family-allowlist.*bg-white/.test(out), 'bg-white flagged under allowedFamilies: []')
  expect(/color-family-allowlist.*text-white/.test(out), 'text-white flagged under allowedFamilies: []')
  expect(/color-family-allowlist.*border-white/.test(out), 'border-white flagged under allowedFamilies: []')
  expect(/color-family-allowlist.*bg-violet-500/.test(out), 'existing shaded-family case (bg-violet-500) still flagged, unchanged')
  expect(ret.code === 1, 'exit 1 — real violations gate')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// 2. allowedFamilies: ["white"] → bg-white NOT flagged (allowlisting works for
// shadeless names too), while an unrelated off-palette family still fires.
{
  const tmp = mkProject(`
export function Button() {
  return <div className="bg-white bg-emerald-500">Click</div>
}
`)
  await runStart({ yes: true, root: tmp })
  const idyPath = path.join(tmp, '.dna/identity.yaml')
  let idy = fs.readFileSync(idyPath, 'utf8')
  idy = idy.replace(/families:\s*\n\s*allowed:[\s\S]*?(?=\n\S|\n*$)/, 'families:\n  allowed:\n    - white\n')
  fs.writeFileSync(idyPath, idy)
  const { out } = await capture(() => runLint({ root: tmp, audit: true }))
  expect(!/color-family-allowlist.*bg-white/.test(out), 'bg-white NOT flagged once "white" is in allowedFamilies')
  expect(/color-family-allowlist.*bg-emerald-500/.test(out), 'unrelated off-palette family (emerald) still fired')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// 3. idioms — bg-transparent, text-current, bg-none — never flagged, under any config
// (allowedFamilies: [] is the strictest possible config; if idioms survive that, they
// survive everything).
{
  // an unrelated real family (slate) is present too, purely so `dna start` produces an
  // identity to check against — the idiom classes themselves must never classify as
  // colors in the first place, so they cannot appear in any family list either way.
  const tmp = mkProject(`
export function Button() {
  return (
    <div className="bg-slate-500 bg-transparent text-current bg-none">
      Click
    </div>
  )
}
`)
  await runStart({ yes: true, root: tmp })
  const idyPath = path.join(tmp, '.dna/identity.yaml')
  let idy = fs.readFileSync(idyPath, 'utf8')
  idy = idy.replace(/families:\s*\n\s*allowed:[\s\S]*?(?=\n\S|\n*$)/, 'families:\n  allowed: []\n')
  fs.writeFileSync(idyPath, idy)
  const { out, ret } = await capture(() => runLint({ root: tmp, audit: true }))
  expect(!/color-family-allowlist.*(transparent|current|bg-none)/.test(out), 'idioms (transparent/current/none) never flagged, even under allowedFamilies: []')
  expect(/color-family-allowlist.*bg-slate-500/.test(out), 'the real off-palette family (slate) still fires — idioms are silent by not being colors, not by a rule exemption')
  expect(ret.code === 1, 'exit 1 — from the real slate violation, not from any idiom')
  fs.rmSync(tmp, { recursive: true, force: true })
}

console.log(failures ? `\n✗ shadeless Tailwind colors — ${failures} failure(s).` : '\n✓ shadeless Tailwind colors — bg-white/text-black flagged, allowlisting works, idioms stay silent, shaded families unchanged.')
process.exit(failures ? 1 : 0)
