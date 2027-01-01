#!/usr/bin/env node
/**
 * Issue #124 — a CSS custom property whose value correctly fails `isValidColorValue`
 * (per #111) but IS a real, well-formed length (px/rem/unitless — see start.mjs's
 * `isValidLengthValue`, which reuses model.mjs's `toPx()`) is captured into a new
 * `scales.declaredScale` bucket in identity.yaml instead of being discarded with a
 * misleading `invalid-color-value` skip. A value that is neither a color nor a length
 * is still reported skipped, now under the more accurate `unclassified-value` reason.
 * `declaredScale` also becomes a fallback source (below `spacingScale`) in
 * `off-grid-spacing`'s `mode: "scale"` precedence chain (core/lint.mjs).
 *
 * Covers:
 *   1. The exact 8-value spacing/radius scale from the issue's real-world repro
 *      (0px through 24px) → all 8 captured, none reported as invalid-color-value.
 *   2. A valid length in rem → parsed and captured correctly (unit handling).
 *   3. A genuinely malformed/unclassifiable value (a font-family string) → still
 *      reported skipped, under `unclassified-value`, never silently dropped, never
 *      miscategorized as a color or a length.
 *   4. A real color custom property → unchanged behavior (regression check).
 *   5. off-grid-spacing `mode: "scale"` sourcing from declaredScale when no explicit
 *      rule-config array and no identity.spacingScale are present: a class matching a
 *      captured value passes, one that doesn't still fails.
 *   6. A realistic multi-hundred-variable CSS export (colors + the 8-value scale +
 *      semantic aliases), modeled on the issue's real-world repro — zero
 *      invalid-color-value skips remain for values that are genuinely valid lengths.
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
console.log('\ncss-declared-scale (issue #124) — CSS custom-property lengths are captured, not discarded as invalid-color-value')

function mktmp(name) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `dna-declared-scale-${name}-`))
  fs.mkdirSync(path.join(tmp, 'styles'), { recursive: true })
  fs.mkdirSync(path.join(tmp, 'components'), { recursive: true })
  return tmp
}

// 1. The exact 8-value spacing/radius scale from the issue's real-world repro.
{
  const tmp = mktmp('repro8')
  fs.writeFileSync(path.join(tmp, 'styles/tokens.css'), `:root {
  --scale00: 0px;
  --scale502: 2px;
  --scale1004: 4px;
  --scale2008: 8px;
  --scale30012: 12px;
  --scale40016: 16px;
  --scale50020: 20px;
  --scale60024: 24px;
}
`)
  const r = await computeIdentity({ root: tmp })
  const names = ['scale00', 'scale502', 'scale1004', 'scale2008', 'scale30012', 'scale40016', 'scale50020', 'scale60024']
  const expectedPx = [0, 2, 4, 8, 12, 16, 20, 24]
  for (let i = 0; i < names.length; i++) {
    const entry = r.structured.declaredScale.find((s) => s.name === names[i])
    expect(!!entry, `[repro8] ${names[i]} captured into declaredScale`)
    expect(entry?.px === expectedPx[i], `[repro8] ${names[i]} parsed to ${expectedPx[i]}px (got ${entry?.px})`)
  }
  expect(r.structured.declaredScale.length === 8, `[repro8] exactly 8 declaredScale entries (got ${r.structured.declaredScale.length})`)
  expect(!r.skipped || !r.skipped.byReason?.['invalid-color-value'], `[repro8] none of the 8 reported as invalid-color-value (got ${JSON.stringify(r.skipped)})`)
  expect(/declaredScale:/.test(r.identityContent), '[repro8] identity.yaml text carries the declaredScale section')
  for (const n of names) expect(new RegExp(`^\\s*${n}:`, 'm').test(r.identityContent), `[repro8] identity.yaml names ${n}`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

// 2. A valid length in rem — parsed and captured correctly, confirms unit handling
// beyond bare px (rem × 16, same convention as the font-size regex extraction/toPx()).
{
  const tmp = mktmp('rem')
  fs.writeFileSync(path.join(tmp, 'styles/tokens.css'), `:root { --gap: 1.5rem; --brand: #2E7D32; }\n`)
  const r = await computeIdentity({ root: tmp })
  const entry = r.structured.declaredScale.find((s) => s.name === 'gap')
  expect(!!entry, '[rem] --gap: 1.5rem captured into declaredScale')
  expect(entry?.px === 24, `[rem] 1.5rem parsed to 24px (got ${entry?.px})`)
  expect(entry?.value === '1.5rem', `[rem] declaredScale entry keeps the original rem value (got ${entry?.value})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

// 3. A genuinely malformed/unclassifiable value (a font-family string) — still reported
// skipped, under the new `unclassified-value` reason, never silently dropped and never
// miscategorized as a color or a length.
{
  const tmp = mktmp('unclassified')
  fs.writeFileSync(path.join(tmp, 'styles/tokens.css'), `:root { --font-body: "Inter", sans-serif; --brand: #2E7D32; }\n`)
  const r = await computeIdentity({ root: tmp })
  expect(!r.structured.palette.some((p) => p.name === 'font-body'), '[unclassified] font-family value never enters palette')
  expect(!r.structured.declaredScale.some((s) => s.name === 'font-body'), '[unclassified] font-family value never enters declaredScale')
  expect(r.skipped?.byReason?.['unclassified-value'] === 1, `[unclassified] reported via unclassified-value (got ${JSON.stringify(r.skipped)})`)
  expect(r.skipped?.files?.some((f) => f.file === '--font-body'), '[unclassified] skip names the specific custom property')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// 4. A real color custom property — unchanged behavior (regression check against #111).
{
  const tmp = mktmp('color-regression')
  fs.writeFileSync(path.join(tmp, 'styles/tokens.css'), `:root { --brand: #2E7D32; --accent: rgb(10, 20, 30); }\n`)
  const r = await computeIdentity({ root: tmp })
  expect(r.structured.palette.some((p) => p.name === 'brand' && p.value === '#2E7D32'), '[color-regression] --brand still extracts correctly')
  expect(r.structured.palette.some((p) => p.name === 'accent'), '[color-regression] --accent (rgb form) still extracts correctly')
  expect(!r.skipped, `[color-regression] no skips at all for two genuinely valid colors (got ${JSON.stringify(r.skipped)})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

// 5. off-grid-spacing `mode: "scale"` sources from declaredScale (issue #124's new
// fallback rung) when neither an explicit rule-config array nor identity.spacingScale
// are present: p-2 (8px, in the captured scale) passes, p-5 (20px... wait, use a value
// genuinely absent from the captured scale) fails.
{
  const tmp = mktmp('offgrid')
  fs.writeFileSync(path.join(tmp, 'styles/tokens.css'), `:root {
  --scale00: 0px;
  --scale502: 2px;
  --scale1004: 4px;
  --scale2008: 8px;
  --scale30012: 12px;
  --scale40016: 16px;
  --scale50020: 20px;
  --scale60024: 24px;
}
`)
  fs.writeFileSync(path.join(tmp, 'components/Button.tsx'), `
export function Button() {
  return (
    <div className="p-2 p-11">
      Click
    </div>
  )
}
`)
  await runStart({ yes: true, root: tmp })
  const idy = fs.readFileSync(path.join(tmp, '.dna/identity.yaml'), 'utf8')
  expect(!/spacingScale:/.test(idy), '[offgrid] no Tailwind theme.spacing declared → no spacingScale line, so declaredScale is the only scale source')
  const cfgPath = path.join(tmp, 'ds-lint.config.json')
  const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'))
  cfg.rules['off-grid-spacing'] = { severity: 'error', mode: 'scale' } // no rule-config array, no identity.spacingScale — must fall back to declaredScale
  fs.writeFileSync(cfgPath, JSON.stringify(cfg))
  const { out, ret } = await capture(() => runLint({ root: tmp, audit: true }))
  expect(!/off-grid-spacing.*\bp-2\b/.test(out), '[offgrid] p-2 (8px, in the captured declaredScale) NOT flagged')
  expect(/off-grid-spacing.*\bp-11\b/.test(out), '[offgrid] p-11 (44px, not in the captured declaredScale) flagged')
  expect(ret.code === 1, '[offgrid] exit 1 — a real declaredScale-sourced violation gates')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// 6. Realistic multi-hundred-variable CSS export (colors + the 8-value scale + semantic
// aliases resolving through var()), modeled on the issue's real-world repro — not a
// 2-3 variable toy fixture. Zero invalid-color-value skips remain for genuinely valid
// lengths, and colors still extract correctly at scale.
{
  const tmp = mktmp('realistic')
  const lines = [':root {']
  const colorNames = []
  // 77 real colors, mirroring the issue's repro count, spanning hex/rgb/hsl forms.
  for (let i = 0; i < 77; i++) {
    const name = `color-${i}`
    colorNames.push(name)
    const hex = '#' + (i * 2654435761 % 0xffffff).toString(16).padStart(6, '0')
    lines.push(`  --${name}: ${hex};`)
  }
  // the 8-value spacing/radius scale from the issue.
  const scaleEntries = [['scale00', '0px'], ['scale502', '2px'], ['scale1004', '4px'], ['scale2008', '8px'], ['scale30012', '12px'], ['scale40016', '16px'], ['scale50020', '20px'], ['scale60024', '24px']]
  for (const [n, v] of scaleEntries) lines.push(`  --${n}: ${v};`)
  // semantic aliases resolving through var() — additional realistic bulk, never colors
  // or lengths themselves (they resolve through the chain), must not be miscategorized.
  for (let i = 0; i < 100; i++) lines.push(`  --semantic-${i}: var(--color-${i % 77});`)
  lines.push('}')
  fs.writeFileSync(path.join(tmp, 'styles/tokens.css'), lines.join('\n') + '\n')
  const r = await computeIdentity({ root: tmp })
  expect(r.structured.palette.length >= 77 + 100, `[realistic] all colors + semantic aliases extracted (got ${r.structured.palette.length})`)
  expect(r.structured.declaredScale.length === 8, `[realistic] all 8 scale values captured (got ${r.structured.declaredScale.length})`)
  expect(!r.skipped || !r.skipped.byReason?.['invalid-color-value'], `[realistic] zero invalid-color-value skips at realistic scale (got ${JSON.stringify(r.skipped)})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

console.log(failures ? `\n✗ css-declared-scale: ${failures} failure(s).` : '\n✓ css-declared-scale: all checks passed')
process.exit(failures ? 1 : 0)
