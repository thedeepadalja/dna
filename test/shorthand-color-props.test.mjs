#!/usr/bin/env node
/**
 * Issue #75 — `classifyStyleValue()` only recognized a color when it was a property's
 * WHOLE value (`background: rgba(...)`), so shorthand properties that carry a color
 * embedded alongside other values — `border: 1px solid rgba(...)` (width, style, color)
 * and `box-shadow: 0 1px 2px rgba(...)` (offsets, blur, spread, color) — went through
 * completely unparsed for color: `border`/`boxShadow` weren't in STYLE_PROP and the
 * `/color/i` regex fallback doesn't match either name either. A real off-palette color
 * sitting in a `border` shorthand sat right next to a correctly-flagged `background`
 * declaration and passed silently.
 *
 * Covers every acceptance criterion:
 *   - border: 1px solid rgba(...) → flagged by color-family-allowlist, hex/rgb/hsl forms
 *   - box-shadow (single and multi-shadow) containing a color → flagged
 *   - existing single-value color props (color, background, backgroundColor, borderColor)
 *     unchanged
 *   - non-color shorthand components (1px, solid, offsets/blur/spread) never mistaken
 *     for a color or otherwise mis-parsed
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
console.log('\nshorthand color props — border/box-shadow embedded colors reach color-family-allowlist')

function mkProject(css) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-shorthand-'))
  fs.mkdirSync(path.join(tmp, 'styles'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'styles/app.css'), css)
  return tmp
}

// Forces allowedFamilies: [] AND strips any palette entries `dna start` observed from
// the fixture's own raw hex usage — otherwise a hex `dna start` sees directly in the
// fixture becomes "the codebase's own color" (paletteValues) and the *opt-in*
// prefer-token rule would apply instead of color-family-allowlist, which isn't what
// these tests are exercising (they test the raw color-family-allowlist rule, same
// technique as color-family-shadeless.test.mjs's "force ... to test the raw rule").
async function forceRawAllowlist(tmp) {
  const idyPath = path.join(tmp, '.dna/identity.yaml')
  let idy = fs.readFileSync(idyPath, 'utf8')
  idy = idy.replace(/families:\s*\n\s*allowed:[\s\S]*?(?=\n\S|\n*$)/, 'families:\n  allowed: []\n')
  idy = idy.replace(/palette:\s*\n(?:.*\n)*?(?=scales:)/, 'palette:\n')
  fs.writeFileSync(idyPath, idy)
}

// 1. border shorthand — rgba, hex, hsl forms, plus non-color parts (1px, solid) never
// mis-parsed as a color, and box-shadow (single + multi-shadow) also flagged.
{
  const tmp = mkProject(`
.card { border: 1px solid rgba(182, 141, 66, 0.45); }
.alert { border: 2px dashed #b68d42; }
.notice { border: 1px solid hsl(30, 60%, 45%); }
.tag { box-shadow: 0 1px 2px rgba(20, 30, 40, 0.5); }
.dropdown { box-shadow: 0 1px 2px rgba(0, 0, 0, 0.1), 0 4px 8px rgba(182, 141, 66, 0.3); }
`)
  await runStart({ yes: true, root: tmp })
  await forceRawAllowlist(tmp)
  const { out, ret } = await capture(() => runLint({ root: tmp, audit: true }))
  expect(/color-family-allowlist.*border: 1px solid rgba\(182, 141, 66, 0\.45\)/.test(out), 'border: 1px solid rgba(...) flagged, embedded color extracted')
  expect(/color-family-allowlist.*border: 2px dashed #b68d42/.test(out), 'border with hex color flagged')
  expect(/color-family-allowlist.*border: 1px solid hsl\(30, 60%, 45%\)/.test(out), 'border with hsl color flagged')
  // The label is the property as the stylesheet writes it (#291): `box-shadow:`, not the
  // camelCase key the classifier looks it up under.
  expect(/color-family-allowlist.*box-shadow: 0 1px 2px rgba\(20, 30, 40, 0\.5\)/.test(out), 'single-shadow box-shadow with color flagged')
  expect(/color-family-allowlist.*box-shadow: 0 1px 2px rgba\(0, 0, 0, 0\.1\), 0 4px 8px rgba\(182, 141, 66, 0\.3\)/.test(out), 'multi-shadow box-shadow (comma-separated) flagged — first embedded color extracted')
  expect(ret.code === 1, 'exit 1 — real violations gate')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// 2. non-color shorthand components never mistaken for a color — a border/box-shadow
// with no color component at all (keyword-only / no color specified) must not fire
// color-family-allowlist, and must not crash or emit a bogus hex.
{
  const tmp = mkProject(`
:root { --brand: #1f6feb; }
.plain { border: 1px solid; }
.thick { border-width: 4px; }
.shadow-none { box-shadow: none; }
.shadow-offsets { box-shadow: 0 2px 4px; }
.uses-token { color: var(--brand); }
`)
  await runStart({ yes: true, root: tmp })
  await forceRawAllowlist(tmp)
  const { out, ret } = await capture(() => runLint({ root: tmp, audit: true }))
  expect(!/color-family-allowlist/.test(out), 'no color component in border/box-shadow → never flagged, no mis-parse')
  expect(ret.code === 0, 'exit 0 — nothing to flag, no crash on colorless shorthand values')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// 3. existing single-value color props (color, background, backgroundColor via camelCase
// in JS, borderColor) completely unchanged — still flagged exactly as before.
{
  const tmp = mkProject(`
.a { color: rgba(182, 141, 66, 0.45); }
.b { background: #b68d42; }
.c { border-color: hsl(30, 60%, 45%); }
`)
  await runStart({ yes: true, root: tmp })
  await forceRawAllowlist(tmp)
  const { out, ret } = await capture(() => runLint({ root: tmp, audit: true }))
  expect(/color-family-allowlist.*color: rgba\(182, 141, 66, 0\.45\)/.test(out), 'existing color: prop still flagged, unchanged')
  expect(/color-family-allowlist.*background: #b68d42/.test(out), 'existing background: prop still flagged, unchanged')
  expect(/color-family-allowlist.*border-color: hsl\(30, 60%, 45%\)/.test(out), 'existing border-color: prop still flagged, unchanged')
  expect(ret.code === 1, 'exit 1 — existing coverage unaffected')
  fs.rmSync(tmp, { recursive: true, force: true })
}

console.log(failures ? `\n✗ shorthand color props — ${failures} failure(s).` : '\n✓ shorthand color props — border/box-shadow embedded colors flagged, non-color parts never mis-parsed, existing coverage unchanged.')
process.exit(failures ? 1 : 0)
