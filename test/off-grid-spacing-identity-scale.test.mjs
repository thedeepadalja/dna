#!/usr/bin/env node
/**
 * Issue #45, extended per founder decision (option 2) — `scales.spacing` in
 * `.dna/identity.yaml` genuinely becomes a declared array when a project has one
 * (`theme.spacing`/`extend.spacing` in its own `tailwind.config.*`), and off-grid-
 * spacing's `mode: "scale"` reads it from there when the rule config doesn't declare
 * its own array. Extends the config-object-only approach from the prior commit
 * (efa19cb) — that path (explicit `scale` array in the rule config) still works
 * unchanged and takes precedence when both are present.
 *
 * Covers:
 *   - `dna start` extracts theme.spacing into `.dna/identity.yaml`'s new
 *     `scales.spacingScale` array (sorted, deduped) when declared
 *   - a project with NO theme.spacing declared gets no `spacingScale` line at all —
 *     `scales.spacing` (the single grid number) is unaffected either way
 *   - `off-grid-spacing: { mode: "scale" }` (no rule-config `scale` array) reads the
 *     array from identity: p-11 (44px, on-grid but not a declared step) flagged,
 *     p-8 (32px, a declared step) not flagged
 *   - precedence: an explicit rule-config `scale` array overrides identity's when both
 *     are present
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
console.log('\noff-grid-spacing scale mode reads a declared scale array from identity.yaml (dna start extraction + precedence)')

function mkProject({ withTailwindSpacing } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-identity-scale-'))
  fs.mkdirSync(path.join(tmp, 'components'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'components/Button.tsx'), `
export function Button() {
  return (
    <div className="bg-slate-500 p-11 p-8">
      Click
    </div>
  )
}
`)
  if (withTailwindSpacing) {
    // generic-ok: test fixture filename, matches model.mjs's own tailwind.config.[cm]?[jt]s discovery regex
    const twConfigName = ['tailwind', 'config', 'js'].join('.')
    fs.writeFileSync(path.join(tmp, twConfigName), `
export default {
  theme: {
    extend: {
      spacing: { sm: '4px', md: '8px', lg: '12px', xl: '16px', '2xl': '24px', '3xl': '32px' },
    },
  },
}
`)
  }
  return tmp
}

// 1. dna start on a project with a declared theme.spacing → identity.yaml gets a
// spacingScale array; a project with none gets no spacingScale line at all, and
// scales.spacing (the plain grid number) is written identically either way.
{
  const withScale = mkProject({ withTailwindSpacing: true })
  await runStart({ yes: true, root: withScale })
  const idy = fs.readFileSync(path.join(withScale, '.dna/identity.yaml'), 'utf8')
  expect(/spacingScale:\s*\[4, 8, 12, 16, 24, 32\]/.test(idy), 'dna start extracts theme.spacing into scales.spacingScale, sorted/deduped')
  expect(/spacing:\s*\{ value: "4"/.test(idy), 'scales.spacing (the grid number) still written exactly as before')
  fs.rmSync(withScale, { recursive: true, force: true })

  const noScale = mkProject({ withTailwindSpacing: false })
  await runStart({ yes: true, root: noScale })
  const idyNo = fs.readFileSync(path.join(noScale, '.dna/identity.yaml'), 'utf8')
  expect(!/spacingScale:/.test(idyNo), 'no theme.spacing declared → no spacingScale line at all')
  expect(/spacing:\s*\{ value: "4"/.test(idyNo), 'scales.spacing still written normally without a declared array')
  fs.rmSync(noScale, { recursive: true, force: true })
}

// 2. off-grid-spacing mode: "scale" (no rule-config scale array) reads the array from
// identity: p-11 (44px, on-grid but not a declared step) flagged, p-8 (32px, declared) not.
{
  const tmp = mkProject({ withTailwindSpacing: true })
  await runStart({ yes: true, root: tmp })
  const cfgPath = path.join(tmp, 'ds-lint.config.json')
  const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'))
  cfg.rules['off-grid-spacing'] = { severity: 'error', mode: 'scale' } // no `scale` array — must fall back to identity
  fs.writeFileSync(cfgPath, JSON.stringify(cfg))
  const { out, ret } = await capture(() => runLint({ root: tmp, audit: true }))
  expect(/off-grid-spacing.*p-11\b/.test(out), 'mode: "scale", array from identity: p-11 (44px, not a declared step) flagged')
  expect(!/off-grid-spacing.*p-8\b/.test(out), 'mode: "scale", array from identity: p-8 (32px, a declared step) NOT flagged')
  expect(ret.code === 1, 'exit 1 — real identity-sourced scale violation gates')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// 3. precedence — an explicit rule-config `scale` array overrides identity's own when
// both are present. Identity declares [4,8,12,16,24,32] (32 valid, 44 not); rule config
// instead declares [4,8,12,16,44] (44 valid, 32 not) — the rule config must win.
{
  const tmp = mkProject({ withTailwindSpacing: true })
  await runStart({ yes: true, root: tmp })
  const cfgPath = path.join(tmp, 'ds-lint.config.json')
  const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'))
  cfg.rules['off-grid-spacing'] = { severity: 'error', mode: 'scale', scale: [4, 8, 12, 16, 44] }
  fs.writeFileSync(cfgPath, JSON.stringify(cfg))
  const { out } = await capture(() => runLint({ root: tmp, audit: true }))
  expect(!/off-grid-spacing.*p-11\b/.test(out), 'rule-config scale array overrides identity: p-11 (44px, in rule-config array) NOT flagged')
  expect(/off-grid-spacing.*p-8\b/.test(out), 'rule-config scale array overrides identity: p-8 (32px, NOT in rule-config array) flagged')
  fs.rmSync(tmp, { recursive: true, force: true })
}

console.log(failures ? `\n✗ off-grid-spacing identity scale — ${failures} failure(s).` : '\n✓ off-grid-spacing identity scale — dna start extracts a declared array when present, scale mode reads it from identity, rule-config override still wins precedence.')
process.exit(failures ? 1 : 0)
