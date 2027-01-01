#!/usr/bin/env node
/**
 * Issue #115 — `core/start.mjs`'s JS/TS extraction (formerly `tailwindFamilyCounts`,
 * renamed `jsTsExtractedItems`) discarded everything from the resolver's returned IR
 * except `kind === 'color' && family`, silently dropping colors without a Tailwind
 * family, spacing values, and font-size values the resolver already extracted. The CSS
 * path already captures all of these (declared tokens, observed colors, a type scale);
 * this closes that completeness gap for the JS/TS path too, informational/review only.
 *
 * CORRECTED SCOPE (verified directly against source before writing this fixture, not
 * merely cited from the issue): an external report claimed this gap was *why* `dna
 * check` failed immediately after `dna start` on Tailwind arbitrary-class-literal
 * syntax (text-[15px], bg-[#0F172A], ...), and that fixing extraction would produce a
 * clean baseline. That causal claim is WRONG. Read `core/rules.mjs` directly:
 * off-grid-spacing/arbitrary-values/prefer-token are all gated on `d.origin ===
 * 'decl'` (rules.mjs's own comment: "a Tailwind class literal (p-[14px]) is ALWAYS a
 * violation — the scale utilities exist, use them"). Read `core/resolvers.mjs`
 * directly: `classifyClass` (used for every `className`-sourced item) always sets
 * `ctx.origin = 'class'`, never `'decl'` — only `classifyStyleValue` (CSS declarations,
 * and generic JS/TS object-literal properties matching STYLE_PROP, NOT gated on a JSX
 * `style` attribute specifically) sets `origin: 'decl'`. Every fixture below uses plain
 * Tailwind class-literal syntax (`className="..."`), which only ever produces `origin:
 * 'class'` — so extracting these values into identity.yaml here structurally CANNOT
 * change whether `dna check` flags them. Fixture 6 below asserts this explicitly.
 *
 * UPDATED SCOPE (#123): the "structurally cannot change the verdict" claim above was
 * itself the bug #123 fixes — `core/rules.mjs`'s leniency checks being gated on
 * `d.origin === 'decl'` regardless of whether the identity already carried the value is
 * exactly what issue #123 calls dishonest, and it is now fixed for values the identity
 * genuinely accepted. Fixture 6's COLOR assertion below changes accordingly: `dna
 * start` auto-writes any observed color straight into `palette:` (review-annotated), so
 * immediately after `start` the color literal's value IS already in the identity — it
 * now downgrades to the warn-severity `prefer-token-class` rule instead of staying a raw
 * `color-family-allowlist` error (see test/prefer-token-class-downgrade.test.mjs for
 * full coverage of the new rule, including the regression case where a value is NOT in
 * the identity). Font-size/spacing assertions below are UNCHANGED and still correct:
 * `dna start` extraction for those lands in the separate, inert `fontSizeObserved`/
 * `spacingObserved` sections (never merged into `scales.type`/`scales.spacingScale`
 * automatically), so those class-literals genuinely stay full errors immediately after
 * `start` — the asymmetry with color is real, not an oversight: it's exactly why #123's
 * fix reads as an explicit "review, then promote" workflow for spacing/fontSize but has
 * an immediate effect for auto-observed colors.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { oldEngine } from './fixtures/old-engine.mjs'

const __dirname = path.dirname(new URL(import.meta.url).pathname)
const DNA_BIN = path.join(__dirname, '..', 'bin', 'dna.mjs')

let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
console.log('\njsts-extraction-completeness (issue #115) — JS/TS extraction captures non-family IR data (colors, spacing, font-sizes) the CSS path already captures, without changing dna check\'s verdict on class-literal values')

function mkFixture(files) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-jsts-extraction-'))
  for (const [rel, content] of Object.entries(files)) {
    const fp = path.join(tmp, rel)
    fs.mkdirSync(path.dirname(fp), { recursive: true })
    fs.writeFileSync(fp, content)
  }
  return tmp
}

function runBin(args, cwd) {
  try {
    const out = execFileSync(process.execPath, [DNA_BIN, ...oldEngine(args)], { cwd, encoding: 'utf8' })
    return { out, code: 0 }
  } catch (e) {
    return { out: (e.stdout || '') + (e.stderr || ''), code: e.status ?? 1 }
  }
}

// ── 1. JS/TS-only project, arbitrary hex color, no CSS files ──────────────────────────
{
  const tmp = mkFixture({
    'components/Box.tsx': `
export function Box() {
  return <div className="bg-[#0F172A] p-4">Box</div>
}
`,
  })
  const start = runBin(['start', '--yes'], tmp)
  expect(start.code === 0, `[fixture 1] dna start exits 0 (got ${start.code}, out: ${start.out})`)
  const idy = fs.readFileSync(path.join(tmp, '.dna/identity.yaml'), 'utf8')
  expect(/#0f172a/i.test(idy), '[fixture 1] arbitrary hex color recorded in identity.yaml')
  expect(/seen 1× in usage, declared nowhere — REVIEW/.test(idy), '[fixture 1] recorded in `observed`, annotated for review (same convention as CSS-side observed colors)')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── 2. JS/TS-only project, arbitrary font-sizes + spacing (arbitrary and plain-numeric) ──
{
  const tmp = mkFixture({
    'components/Card.tsx': `
export function Card() {
  return (
    <div className="p-2.5 gap-[10px]">
      <h1 className="text-[22px]">Title</h1>
      <p className="text-[15px]">Body</p>
    </div>
  )
}
`,
  })
  const start = runBin(['start', '--yes'], tmp)
  expect(start.code === 0, `[fixture 2] dna start exits 0 (got ${start.code}, out: ${start.out})`)
  const idy = fs.readFileSync(path.join(tmp, '.dna/identity.yaml'), 'utf8')
  expect(/fontSizeObserved:/.test(idy), '[fixture 2] new fontSizeObserved section present')
  expect(/js-fontSize-22:/.test(idy), '[fixture 2] text-[22px] captured as a review candidate')
  expect(/js-fontSize-15:/.test(idy), '[fixture 2] text-[15px] captured as a review candidate')
  expect(/spacingObserved:/.test(idy), '[fixture 2] new spacingObserved section present')
  expect(/spacing-10:/.test(idy), '[fixture 2] gap-[10px] captured as a review candidate')
  // p-2.5 → 2.5 * 4 = 10px, same px value as gap-[10px] — must merge into ONE spacing-10
  // candidate with a combined count of 2, not two separate rows (annotated with the count,
  // not the "seen once" REVIEW note, since 2 occurrences were seen).
  expect(/spacing-10:.*seen 2×/.test(idy), '[fixture 2] p-2.5 (10px) and gap-[10px] (10px) merge into one candidate, combined count, annotated for review')
  expect(/js-fontSize-22:.*seen once — REVIEW/.test(idy), '[fixture 2] a seen-once font-size candidate gets the "seen once — REVIEW" annotation, same convention as the CSS-side type scale')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── 3. Family classes only → output unchanged (regression check) ──────────────────────
{
  const tmp = mkFixture({
    'components/Button.tsx': `
export function Button() {
  return (
    <div className="bg-slate-800 text-slate-100 border-slate-700">
      <button className="bg-blue-600 text-white">Click</button>
    </div>
  )
}
`,
  })
  const start = runBin(['start', '--yes'], tmp)
  expect(start.code === 0, `[fixture 3] dna start exits 0 (got ${start.code})`)
  const idy = fs.readFileSync(path.join(tmp, '.dna/identity.yaml'), 'utf8')
  expect(/families:\s*\n\s*allowed:/.test(idy), '[fixture 3] families.allowed section present (unchanged)')
  expect(/-\s*slate\s+# seen 3× in usage — REVIEW: keep or drop/.test(idy), '[fixture 3] slate family count unchanged (3 occurrences)')
  expect(/-\s*blue\s+# seen 1× in usage — REVIEW: keep or drop/.test(idy), '[fixture 3] blue family count unchanged (1 occurrence)')
  expect(!/spacingObserved:/.test(idy), '[fixture 3] no spacingObserved section (nothing to observe)')
  expect(!/fontSizeObserved:/.test(idy), '[fixture 3] no fontSizeObserved section (nothing to observe)')
  expect(!/seen \d+× in usage, declared nowhere — REVIEW/.test(idy), '[fixture 3] no observed-color entries (family classes only, no arbitrary colors)')
  const check = runBin(['check', '--audit'], tmp)
  expect(check.code === 0, `[fixture 3] dna check --audit is clean immediately after start (got ${check.code}, out: ${check.out})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── 4. Mixed CSS + JS/TS project, same color in both → counted once, not double ───────
{
  const tmp = mkFixture({
    'styles/app.css': `.a { color: #336699; }\n`,
    'components/Box.tsx': `
export function Box() {
  return <div className="bg-[#336699]">Box</div>
}
`,
  })
  const start = runBin(['start', '--yes'], tmp)
  expect(start.code === 0, `[fixture 4] dna start exits 0 (got ${start.code}, out: ${start.out})`)
  const idy = fs.readFileSync(path.join(tmp, '.dna/identity.yaml'), 'utf8')
  const occurrences = (idy.match(/#336699/gi) || []).length
  expect(occurrences === 1, `[fixture 4] #336699 appears exactly once in identity.yaml, not double-counted as two separate rows (got ${occurrences})`)
  expect(/#336699.*seen 2× in usage/.test(idy), '[fixture 4] combined count across CSS (1) + JS/TS (1) usage sums to 2, on the one merged entry')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── 5. JS/TS-only project, genuinely nothing extractable → still the no-op ────────────
{
  const tmp = mkFixture({
    'lib/utils.ts': `
export function add(a: number, b: number) {
  return a + b
}
`,
  })
  const start = runBin(['start', '--yes'], tmp)
  expect(start.out.includes('No identity to extract') || start.out.includes('No sources found'), `[fixture 5] still the honest no-op, unaffected by this change (out: ${start.out})`)
  expect(!fs.existsSync(path.join(tmp, '.dna/identity.yaml')), '[fixture 5] no identity.yaml written')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── 6. UPDATED (#123, #129): extracting a class-literal value into identity.yaml
// changes `dna check`'s verdict for every value the identity ends up carrying —
// colors (auto-observed straight into `palette:` by `dna start`) downgrade to
// `prefer-token-class` immediately; spacing/font-size (parked in the `spacingObserved`/
// `fontSizeObserved` sections) ALSO downgrade immediately as of #129, which extended
// `prefer-token-class` to read those sections too — bringing them to parity with how
// color already worked, since #115 wrote these sections but nothing read them back
// until #129. If the color assertion below regresses to a raw `color-family-allowlist`
// error, or the spacing/font-size assertions regress to a raw `arbitrary-values` error
// while their value is still present in the Observed sections, something changed the
// origin/identity-matching logic unexpectedly — stop and reconsider rather than
// "fixing" this fixture to pass.
{
  const tmp = mkFixture({
    'components/Box.tsx': `
export function Box() {
  return (
    <div className="bg-[#0F172A]">
      <p className="text-[15px]">Body</p>
      <span className="gap-[10px]">Gap</span>
    </div>
  )
}
`,
  })
  // Before `dna start`, no identity/config exists yet, so `dna check` is an honest
  // 'no-identity' no-op (exit 0, nothing verified) — not yet a meaningful comparison
  // point. The real assertion this fixture exists for: after `dna start` genuinely
  // extracts these class-literal values into identity.yaml (proving the extraction
  // fix's positive half, #115), `dna check --audit` reflects exactly what #123 now
  // makes of that: the color (already promoted into `palette:` by `start`) downgrades,
  // the font-size/spacing values (parked in the inert Observed sections) stay full
  // errors until hand-promoted.
  const start = runBin(['start', '--yes'], tmp)
  expect(start.code === 0, `[fixture 6] dna start exits 0 (got ${start.code}, out: ${start.out})`)
  const idy = fs.readFileSync(path.join(tmp, '.dna/identity.yaml'), 'utf8')
  expect(/#0f172a/i.test(idy), '[fixture 6] the color value was genuinely extracted into identity.yaml')
  expect(/js-fontSize-15:/.test(idy), '[fixture 6] the font-size value was genuinely extracted into identity.yaml')
  expect(/spacing-10:/.test(idy), '[fixture 6] the spacing value was genuinely extracted into identity.yaml')

  const postCheck = runBin(['check', '--audit'], tmp)
  expect(postCheck.code === 0, `[fixture 6] AFTER start: dna check --audit exits 0 — every extracted value (color promoted, font-size/spacing merely observed) downgrades to warn-only prefer-token-class, nothing left gating (got exit ${postCheck.code}, out: ${postCheck.out})`)
  // #123: the color literal's value was auto-promoted into `palette:` by `dna start` —
  // it downgrades from a raw error to `prefer-token-class`.
  expect(/prefer-token-class.*bg-\[#0F172A\]/i.test(postCheck.out), '[fixture 6] (#123) the extracted+auto-promoted color literal downgrades to prefer-token-class, not a raw error')
  expect(!/color-family-allowlist.*bg-\[#0F172A\]/i.test(postCheck.out), '[fixture 6] (#123) the color literal is no longer reported as a raw color-family-allowlist error')
  // #129: font-size/spacing land in the spacingObserved/fontSizeObserved sections
  // (never auto-merged into scales.type/scales.spacingScale) — but prefer-token-class
  // now reads those sections too, so a merely-observed value downgrades exactly like
  // an already-promoted one, matching color's "no promotion required" treatment.
  expect(/prefer-token-class.*text-\[15px\]/.test(postCheck.out), '[fixture 6] (#129) the extracted-but-not-promoted font-size literal downgrades to prefer-token-class (observed-only match)')
  expect(/prefer-token-class.*gap-\[10px\]/.test(postCheck.out), '[fixture 6] (#129) the extracted-but-not-promoted spacing literal downgrades to prefer-token-class (observed-only match)')
  expect(!/arbitrary-values.*text-\[15px\]/.test(postCheck.out), '[fixture 6] (#129) the font-size literal is no longer reported as a raw arbitrary-values error')
  expect(!/arbitrary-values.*gap-\[10px\]/.test(postCheck.out), '[fixture 6] (#129) the spacing literal is no longer reported as a raw arbitrary-values error')
  fs.rmSync(tmp, { recursive: true, force: true })
}

console.log(failures ? `\n✗ jsts-extraction-completeness: ${failures} failure(s)\n` : '\n✓ jsts-extraction-completeness: all checks passed\n')
process.exit(failures ? 1 : 0)
