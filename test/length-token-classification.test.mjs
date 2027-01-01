#!/usr/bin/env node
/**
 * Issue #140 — a genuinely length-valued semantic token (a `var(--x)` alias that
 * RESOLVES to a px/rem/em/pt value, e.g. `--font-size-body-md: var(--scale400)`
 * resolving to `16px`) was misclassified into `palette` instead of the correct
 * `scales.type`/`scales.spacing`/`scales.radius` section, because `isValidColorValue`
 * accepted ANY `var(--x)` reference by SYNTAX alone, never checking what it actually
 * resolved to. The fix routes by the RESOLVED (terminal) value: color-form → palette
 * (unchanged), length → routed by NAME to the correct scale, anything else →
 * unclassified-value (unchanged). A related sub-bug (radius idiom crediting) and a
 * skip-report unit-label mismatch are fixed in the same pass — see below.
 *
 * Covers:
 *   1. The exact repro from the issue — semantic length aliases for font-size/spacing/
 *      border-radius, all `var(--scaleN)` — zero length entries in palette;
 *      scales.type/spacing/radius correctly populated with the resolved values.
 *   2. Color alias chains 3+ levels deep — still land in palette, tier: semantic,
 *      correct `resolves` (regression check on #124/#135's alias resolution).
 *   3. Figma string variables (e.g. a font-family/text-content var) — still
 *      unclassified-value, never a palette entry (regression on the fabrication guard).
 *   4. `--scale-full: 999px` aliased by `--border-radius-full` — recorded as an
 *      OBSERVED idiom, not "seeded default — not observed".
 *   5. A length whose name matches no known prefix — falls through to declaredScale,
 *      not guessed into a wrong scale.
 *   6. End-to-end: a realistic multi-hundred-variable export with this shape → `dna
 *      check` on real code using those tokens is a clean baseline (0 errors).
 *   7. Skip-report label fix: several unclassified-value tokens in one file → reports
 *      "N token(s)", not "N file(s)".
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { computeIdentity, runStart, runLint } from '../core/index.mjs'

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
console.log('\nlength-token-classification (issue #140) — palette candidates route by RESOLVED value, not var() reference syntax')

function mktmp(name) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `dna-length-classification-${name}-`))
  fs.mkdirSync(path.join(tmp, 'styles'), { recursive: true })
  fs.mkdirSync(path.join(tmp, 'components'), { recursive: true })
  return tmp
}

// 1. The exact repro from the issue.
{
  const tmp = mktmp('repro')
  fs.writeFileSync(path.join(tmp, 'styles/tokens.css'), `:root {
  --scale400: 16px;
  --scale200: 8px;
  --scale-full: 999px;
  --font-size-body-md: var(--scale400);
  --spacing-xs: var(--scale200);
  --border-radius-full: var(--scale-full);
  --brand: #2E7D32;
}
`)
  const r = await computeIdentity({ root: tmp })
  expect(!r.structured.palette.some((p) => p.name === 'font-size-body-md'), '[repro] font-size-body-md NOT in palette')
  expect(!r.structured.palette.some((p) => p.name === 'spacing-xs'), '[repro] spacing-xs NOT in palette')
  expect(!r.structured.palette.some((p) => p.name === 'border-radius-full'), '[repro] border-radius-full NOT in palette')
  expect(r.structured.palette.some((p) => p.name === 'brand' && p.value === '#2E7D32'), '[repro] brand (real color) still in palette')
  expect(r.structured.palette.length === 1, `[repro] zero length entries in palette — exactly 1 real color entry (got ${r.structured.palette.length})`)
  expect(r.structured.typeScale.some((t) => t.name === 'font-size-body-md' && t.px === 16), `[repro] scales.type populated with font-size-body-md at 16px (got ${JSON.stringify(r.structured.typeScale)})`)
  expect(r.structured.spacingObserved.some((s) => s.px === 8), `[repro] scales.spacingObserved populated with the resolved 8px value (got ${JSON.stringify(r.structured.spacingObserved)})`)
  expect(r.structured.radiusIdioms.some((i) => i.label === '999px' && i.count >= 1 && i.seededDefault === false), `[repro] 999px recorded as an OBSERVED radius idiom, not seeded default (got ${JSON.stringify(r.structured.radiusIdioms)})`)
  expect(!r.skipped || !r.skipped.byReason?.['unclassified-value'], `[repro] no unclassified-value skips for these three well-formed aliases (got ${JSON.stringify(r.skipped)})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

// 2. Color alias chains 3+ levels deep — must still land in palette, tier: semantic,
// correct resolves (regression check, #124/#135's alias resolution must not break).
{
  const tmp = mktmp('color-chain')
  fs.writeFileSync(path.join(tmp, 'styles/tokens.css'), `:root {
  --green-700: #2e7d32;
  --brand-primary: var(--green-700);
  --action-color: var(--brand-primary);
  --cta-background: var(--action-color);
}
`)
  const r = await computeIdentity({ root: tmp })
  expect(r.structured.palette.some((p) => p.name === 'cta-background' && p.tier === 'semantic' && p.resolves === '#2e7d32'), `[color-chain] a 4-level-deep alias still lands in palette with tier: semantic, resolves: #2e7d32 (got ${JSON.stringify(r.structured.palette.find((p) => p.name === 'cta-background'))})`)
  expect(/cta-background:.*tier: semantic.*resolves: "#2e7d32"/.test(r.identityContent), '[color-chain] identity.yaml text carries the resolved chain correctly')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// 3. Figma string variables (text content, font-family names) — still unclassified-value,
// never a palette entry (regression on the existing fabrication guard, #111/#124).
{
  const tmp = mktmp('string-var')
  fs.writeFileSync(path.join(tmp, 'styles/tokens.css'), `:root {
  --font-family-body: "Inter";
  --brand: #2E7D32;
}
`)
  const r = await computeIdentity({ root: tmp })
  expect(!r.structured.palette.some((p) => p.name === 'font-family-body'), '[string-var] Figma string variable never enters palette')
  expect(!r.structured.declaredScale.some((s) => s.name === 'font-family-body'), '[string-var] Figma string variable never enters declaredScale')
  expect(r.skipped?.byReason?.['unclassified-value'] === 1, `[string-var] reported via unclassified-value (got ${JSON.stringify(r.skipped)})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

// 4. --scale-full: 999px aliased by --border-radius-full — recorded as an OBSERVED
// idiom, not "seeded default — not observed in this codebase" (see also repro test 1;
// isolated here to check the identity.yaml TEXT annotation precisely).
{
  const tmp = mktmp('idiom-crediting')
  fs.writeFileSync(path.join(tmp, 'styles/tokens.css'), `:root {
  --scale-full: 999px;
  --border-radius-full: var(--scale-full);
}
`)
  const r = await computeIdentity({ root: tmp })
  // (#359 — an idiom is always legal, so the review rule never questions it: the plain count, no REVIEW)
  expect(/- 999px {3}# seen once$/m.test(r.identityContent), `[idiom-crediting] 999px annotated "seen once" (genuinely observed once), not "seeded default" (got: ${r.identityContent.match(/- 999px.*/)?.[0]})`)
  expect(!/- 999px {3}# seeded default/.test(r.identityContent), '[idiom-crediting] 999px NOT annotated as a seeded default')
  expect(r.structured.radiusIdioms.find((i) => i.label === '999px')?.seededDefault === false, '[idiom-crediting] structured.radiusIdioms marks 999px as observed (seededDefault: false), count 1')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// 5. A length whose name matches no known prefix — falls through to declaredScale, not
// guessed into a wrong scale.
{
  const tmp = mktmp('no-prefix')
  fs.writeFileSync(path.join(tmp, 'styles/tokens.css'), `:root {
  --scale400: 16px;
  --my-custom-length: var(--scale400);
}
`)
  const r = await computeIdentity({ root: tmp })
  expect(r.structured.declaredScale.some((s) => s.name === 'my-custom-length' && s.px === 16), `[no-prefix] my-custom-length (no known name prefix) falls through to declaredScale (got ${JSON.stringify(r.structured.declaredScale)})`)
  expect(!r.structured.typeScale.some((t) => t.name === 'my-custom-length'), '[no-prefix] not guessed into scales.type')
  expect(!r.structured.spacingObserved.some((s) => s.name.includes('my-custom-length')), '[no-prefix] not guessed into scales.spacingObserved')
  expect(!r.structured.radiusScale.some((s) => s.name === 'my-custom-length'), '[no-prefix] not guessed into scales.radius')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// 6. End-to-end: a realistic multi-hundred-variable export with this shape (3-tier
// alias structure, modeled on the issue's real CalibrateDS plugin export) → `dna check`
// on real code using those tokens is a clean baseline (0 errors) — proves the routing
// fix produced a genuinely enforceable identity, not just a tidier-looking file.
{
  const tmp = mktmp('e2e')
  const lines = [':root {']
  // raw scale — the primitive tier.
  const scaleSteps = [0, 2, 4, 8, 12, 16, 20, 24, 32, 40]
  for (const px of scaleSteps) lines.push(`  --scale${px}: ${px}px;`)
  lines.push('  --scale-full: 999px;')
  // 60 real colors.
  for (let i = 0; i < 60; i++) {
    const hex = '#' + (i * 2654435761 % 0xffffff).toString(16).padStart(6, '0')
    lines.push(`  --color-${i}: ${hex};`)
  }
  // semantic color aliases.
  for (let i = 0; i < 60; i++) lines.push(`  --brand-${i}: var(--color-${i});`)
  // semantic length aliases — font-size, spacing, border-radius — the exact shape #140 fixes.
  const fontSizeNames = ['font-size-body-sm', 'font-size-body-md', 'font-size-body-lg', 'font-size-heading-sm', 'font-size-heading-md']
  const fontSizeSteps = [12, 16, 20, 24, 32]
  fontSizeNames.forEach((n, i) => lines.push(`  --${n}: var(--scale${fontSizeSteps[i]});`))
  const spacingNames = ['spacing-xs', 'spacing-sm', 'spacing-md', 'spacing-lg', 'spacing-xl']
  const spacingSteps = [4, 8, 12, 16, 24]
  spacingNames.forEach((n, i) => lines.push(`  --${n}: var(--scale${spacingSteps[i]});`))
  lines.push('  --border-radius-sm: var(--scale4);')
  lines.push('  --border-radius-md: var(--scale8);')
  lines.push('  --border-radius-full: var(--scale-full);')
  lines.push('}')
  fs.writeFileSync(path.join(tmp, 'styles/tokens.css'), lines.join('\n') + '\n')

  const r = await computeIdentity({ root: tmp })
  expect(!r.structured.palette.some((p) => /^(font-size-|spacing-|border-radius-)/.test(p.name)), `[e2e] zero length-named entries land in palette (got ${JSON.stringify(r.structured.palette.filter((p) => /^(font-size-|spacing-|border-radius-)/.test(p.name)))})`)
  expect(r.structured.typeScale.length === 5, `[e2e] all 5 font-size aliases routed into scales.type (got ${r.structured.typeScale.length})`)
  expect(spacingSteps.every((px) => r.structured.spacingObserved.some((s) => s.px === px)), '[e2e] all 5 spacing aliases routed into scales.spacingObserved')
  expect(r.structured.radiusScale.some((s) => s.px === 4) && r.structured.radiusScale.some((s) => s.px === 8), '[e2e] both sub-threshold border-radius aliases routed into scales.radius')
  expect(r.structured.radiusIdioms.some((i) => i.label === '999px' && i.seededDefault === false), '[e2e] border-radius-full (999px) routed into radiusIdioms, observed')

  // build components that use these tokens the way real code would — through Tailwind
  // arbitrary classes at the exact resolved px values — so `dna check` has something to
  // enforce against, and confirm it's clean.
  fs.writeFileSync(path.join(tmp, 'components/Card.tsx'), `
export function Card() {
  return (
    <div className="text-[16px] p-[8px] rounded-[4px] rounded-[999px] bg-[${'#' + (0 * 2654435761 % 0xffffff).toString(16).padStart(6, '0')}]">
      Hello
    </div>
  )
}
`)
  await runStart({ root: tmp })
  const { out, ret } = await capture(() => runLint({ root: tmp, audit: true }))
  expect((out.match(/^ {2}ERROR/gm) || []).length === 0, `[e2e] dna check — 0 errors on a realistic multi-hundred-variable export using its own routed tokens (got: ${out})`)
  expect(ret.code === 0, `[e2e] dna check exits 0 — clean baseline (got ${ret.code})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

// 7. Skip-report label fix: several unclassified-value tokens in ONE file → reports
// "N token(s)", not "N file(s)".
{
  const tmp = mktmp('skip-label')
  fs.writeFileSync(path.join(tmp, 'styles/tokens.css'), `:root {
  --font-a: "Inter", sans-serif;
  --font-b: "Roboto", sans-serif;
  --font-c: "Georgia", serif;
  --brand: #2E7D32;
}
`)
  const r = await computeIdentity({ root: tmp })
  expect(r.skipped?.byReason?.['unclassified-value'] === 3, `[skip-label] 3 unclassified-value skips recorded (got ${JSON.stringify(r.skipped)})`)
  expect(/3 token\(s\) skipped \(3 unclassified-value\)/.test(r.summaryLine), `[skip-label] summary reads "3 token(s) skipped", not "3 file(s) skipped" (got: ${r.summaryLine})`)
  expect(!/3 file\(s\) skipped/.test(r.summaryLine), '[skip-label] does NOT say "file(s)" for these per-token skips')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// 7b. Genuinely file-level skips (unreadable) still say "file(s)" — regression check
// that the label fix didn't flip the meaning for the case it's supposed to keep.
{
  const tmp = mktmp('skip-label-file')
  fs.mkdirSync(path.join(tmp, 'styles'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'styles/tokens.css'), `:root { --brand: #2E7D32; }\n`)
  fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), JSON.stringify({
    includePaths: ['components', 'styles'],
    tokenSources: ['styles/**/*.css', 'styles/missing.css'],
  }))
  await computeIdentity({ root: tmp })
  // missing.css doesn't exist — cssVarValues silently skips nonexistent globs (not a
  // skip-report entry), so instead directly exercise a genuinely unreadable file via a
  // 0-permission file, matching start-unreadable-file.test.mjs's own approach.
  fs.writeFileSync(path.join(tmp, 'styles/broken.css'), ':root { --x: 1px; }\n')
  fs.chmodSync(path.join(tmp, 'styles/broken.css'), 0o000)
  const r2 = await computeIdentity({ root: tmp, force: true })
  if (r2.skipped?.byReason?.unreadable) {
    expect(/file\(s\) skipped/.test(r2.summaryLine), `[skip-label-file] genuinely unreadable file still says "file(s)" (got: ${r2.summaryLine})`)
  } else {
    console.log('  (skipped: unreadable-file permission test not exercised in this environment — running as root or on a filesystem that ignores chmod 000)')
  }
  fs.chmodSync(path.join(tmp, 'styles/broken.css'), 0o644)
  fs.rmSync(tmp, { recursive: true, force: true })
}

console.log(failures ? `\n✗ length-token-classification: ${failures} failure(s).` : '\n✓ length-token-classification: all checks passed')
process.exit(failures ? 1 : 0)
