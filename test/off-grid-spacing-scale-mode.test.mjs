#!/usr/bin/env node
/**
 * Issue #45 — opt-in `off-grid-spacing: { mode: "scale" }`. Default behaviour (mode
 * unset, or explicitly "grid") only checks divisibility by the grid, so a value that's
 * on-grid but not a real declared step (e.g. 44px = p-11 at grid=4) silently passes.
 * `mode: "scale"` instead validates exact membership in a declared scale array
 * (authored in the rule config — see lint.mjs's comment for why: identity.yaml's
 * `scales.spacing` is a single grid number, never an array, so there's nothing in the
 * identity to read a scale array from today).
 *
 * Covers every acceptance criterion from the issue:
 *   - default (mode unset) — 44px (p-11), on-grid but not "in" any declared scale,
 *     is NOT flagged (current behaviour, unchanged)
 *   - mode: "scale" + declared scale [4,8,12,16,24,32] + p-11 (44px, on-grid, NOT in
 *     scale) → flagged
 *   - mode: "scale" + p-8 (32px, in scale) → NOT flagged
 *   - mode: "scale" with no scale array declared → falls back to grid behaviour
 *     (half-configured opt-in never silently goes permissive)
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runLint } from '../core/index.mjs'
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
console.log('\noff-grid-spacing scale mode — opt-in validation against a declared scale array, default unchanged')

function mkProject(rulesOverride) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-scalemode-'))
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
  fs.mkdirSync(path.join(tmp, '.dna'), { recursive: true })
  fs.writeFileSync(path.join(tmp, '.dna/identity.yaml'), `# .dna/identity.yaml
palette:
scales:
  type:
  spacing: { value: 4, from: code, at: 2026-01-01 }
families:
  allowed: [slate]
`)
  fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), JSON.stringify({
    includePaths: ['components'],
    tokenSources: [],
    rules: {
      'color-family-allowlist': { severity: 'error', allowedFamilies: ['slate'] },
      'off-grid-spacing': { severity: 'error', ...rulesOverride },
    },
  }))
  return tmp
}

// 1. Default (mode unset) — p-11 (44px, on-grid, grid=4) NOT flagged. Byte-identical
// to pre-existing grid-only behaviour.
{
  const tmp = mkProject({})
  const { out } = await capture(() => runLint({ root: tmp, audit: true }))
  expect(!/off-grid-spacing.*p-11\b/.test(out), 'default mode: p-11 (44px, on-grid but not a real step) NOT flagged')
  expect(!/off-grid-spacing.*p-8\b/.test(out), 'default mode: p-8 (32px, on-grid) NOT flagged')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// 2. Explicit mode: "grid" — same as default, unchanged.
{
  const tmp = mkProject({ mode: 'grid' })
  const { out } = await capture(() => runLint({ root: tmp, audit: true }))
  expect(!/off-grid-spacing.*p-11\b/.test(out), 'mode: "grid": p-11 (44px, on-grid) NOT flagged, same as default')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// 3. mode: "scale" + declared scale [4,8,12,16,24,32] — p-11 (44px, on-grid, NOT in
// scale) flagged; p-8 (32px, in scale) NOT flagged.
{
  const tmp = mkProject({ mode: 'scale', scale: [4, 8, 12, 16, 24, 32] })
  const { out, ret } = await capture(() => runLint({ root: tmp, audit: true }))
  expect(/off-grid-spacing.*p-11\b/.test(out), 'mode: "scale": p-11 (44px, on-grid but not in declared scale) flagged')
  expect(!/off-grid-spacing.*p-8\b/.test(out), 'mode: "scale": p-8 (32px, in declared scale) NOT flagged')
  expect(ret.code === 1, 'exit 1 — real scale-mode violation gates')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// 4. mode: "scale" with no scale array declared — falls back to grid behaviour rather
// than silently going permissive (or flagging everything).
{
  const tmp = mkProject({ mode: 'scale' })
  const { out } = await capture(() => runLint({ root: tmp, audit: true }))
  expect(!/off-grid-spacing.*p-11\b/.test(out), 'mode: "scale", no scale array declared: falls back to grid — p-11 (on-grid) NOT flagged')
  expect(!/off-grid-spacing.*p-8\b/.test(out), 'mode: "scale", no scale array declared: p-8 (on-grid) NOT flagged')
  fs.rmSync(tmp, { recursive: true, force: true })
}

console.log(failures ? `\n✗ off-grid-spacing scale mode — ${failures} failure(s).` : '\n✓ off-grid-spacing scale mode — default unchanged, opt-in scale membership works, half-configured opt-in falls back safely.')
process.exit(failures ? 1 : 0)
