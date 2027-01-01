#!/usr/bin/env node
/**
 * Issue #105 — unified coverage accounting. Third occurrence of the same failure
 * class (empty-scan reporting, then #98's resolver-unavailable-only patch): a file
 * matched by `includePaths` could silently vanish from every count with zero signal.
 * This replaces the ad-hoc per-case patching with one mechanism in `core/lint.mjs`'s
 * `runLint()`: every matched file lands in exactly one bucket — examined, or skipped
 * with a specific reason (`no-resolver`, `resolver-unavailable`, `parse-error`,
 * `unreadable`).
 *
 * Runs `runLint()` directly (in-process, real `typescript` — no loader mocking needed
 * for these three classes, unlike #98's resolver-unavailable case) against REAL
 * on-disk fixtures: a genuinely syntactically-broken `.tsx`, a real `.vue` file with a
 * `<style>` block, and a real permission-denied file — not unit tests of internal
 * functions in isolation.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runLint } from '../core/index.mjs'

let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }

console.log('\ncoverage accounting — every matched file lands in exactly one bucket: examined, or skipped with a reason')

function mktmp(name) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `dna-coverage-${name}-`))
}

async function runQuiet(opts) {
  const realLog = console.log
  let out = ''
  console.log = (...a) => { out += a.join(' ') + '\n' }
  try {
    const ret = await runLint(opts)
    return { ret, out }
  } finally {
    console.log = realLog
  }
}

// ── 1. Syntactically invalid .tsx → parse-error, never silently vanishes ──────────
{
  const tmp = mktmp('parse-error')
  fs.mkdirSync(path.join(tmp, 'components'), { recursive: true })
  // Genuinely broken syntax (unbalanced JSX, dangling attribute) — not "empty", so
  // the old "zero IR items" heuristic would be indistinguishable from a clean file.
  // It also contains an off-palette color literal (bg-white) that MUST NOT be
  // reported as a finding, since the file was never actually examined.
  fs.writeFileSync(
    path.join(tmp, 'components', 'Broken.tsx'),
    'export function Broken( { return <div className="bg-white"  \n',
  )
  fs.writeFileSync(tmp + '/ds-lint.config.json', JSON.stringify({ includePaths: ['components'] }, null, 2))

  const { ret, out } = await runQuiet({ root: tmp, audit: true })
  expect(ret.skipped?.count === 1, `[parse-error] result.skipped.count === 1 (got ${JSON.stringify(ret.skipped)})`)
  expect(ret.skipped?.files?.[0]?.reason === 'parse-error', `[parse-error] reason is 'parse-error' (got ${ret.skipped?.files?.[0]?.reason})`)
  expect(ret.skipped?.files?.[0]?.file === 'components/Broken.tsx', `[parse-error] names the broken file (got ${ret.skipped?.files?.[0]?.file})`)
  expect(!!ret.skipped?.files?.[0]?.detail, `[parse-error] carries a detail message (got ${JSON.stringify(ret.skipped?.files?.[0]?.detail)})`)
  expect(!ret.errors.some((e) => e.file === 'components/Broken.tsx'), '[parse-error] the broken file never contributes a finding (would be a silent-vanish false negative otherwise)')
  expect(/parse-error/.test(out), '[parse-error] stdout mentions parse-error')
  expect(ret.coverage.matched === ret.coverage.examined + ret.coverage.skipped, `[parse-error] sum invariant: examined(${ret.coverage.examined}) + skipped(${ret.coverage.skipped}) === matched(${ret.coverage.matched})`)

  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── 2. .vue with real CSS in <style> → no-resolver, output doesn't read as full coverage ──
{
  const tmp = mktmp('no-resolver')
  fs.mkdirSync(path.join(tmp, 'components'), { recursive: true })
  fs.writeFileSync(
    path.join(tmp, 'components', 'Card.vue'),
    '<template><div class="card">{{ title }}</div></template>\n<style>\n.card { color: #ff00ff; }\n</style>\n',
  )
  fs.writeFileSync(tmp + '/ds-lint.config.json', JSON.stringify({ includePaths: ['components'] }, null, 2))

  const { ret, out } = await runQuiet({ root: tmp, audit: true })
  expect(ret.skipped?.count === 1, `[no-resolver] result.skipped.count === 1 (got ${JSON.stringify(ret.skipped)})`)
  expect(ret.skipped?.files?.[0]?.reason === 'no-resolver', `[no-resolver] reason is 'no-resolver' (got ${ret.skipped?.files?.[0]?.reason})`)
  expect(ret.skipped?.files?.[0]?.file === 'components/Card.vue', `[no-resolver] names the .vue file (got ${ret.skipped?.files?.[0]?.file})`)
  expect(ret.coverage.examined === 0, `[no-resolver] nothing was actually examined (got ${ret.coverage.examined})`)
  expect(/no resolver/.test(out), '[no-resolver] stdout says no resolver, not a clean pass')
  expect(!/✓ ds-lint clean/.test(out), '[no-resolver] output does NOT read as a clean full-coverage pass')
  expect(ret.coverage.matched === ret.coverage.examined + ret.coverage.skipped, `[no-resolver] sum invariant holds (matched=${ret.coverage.matched}, examined=${ret.coverage.examined}, skipped=${ret.coverage.skipped})`)

  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── 3. Permission-denied file → unreadable, same honest treatment ─────────────────
{
  const tmp = mktmp('unreadable')
  fs.mkdirSync(path.join(tmp, 'styles'), { recursive: true })
  const denied = path.join(tmp, 'styles', 'secret.css')
  fs.writeFileSync(denied, '.x { color: #123456; }\n')
  fs.chmodSync(denied, 0o000)
  fs.writeFileSync(tmp + '/ds-lint.config.json', JSON.stringify({ includePaths: ['styles'] }, null, 2))

  let ret, out
  try {
    ({ ret, out } = await runQuiet({ root: tmp, audit: true }))
    // Running as root (some CI/container setups) bypasses permission bits entirely —
    // detect that rather than asserting a skip that can't actually occur.
    if (ret.skipped == null) {
      console.log('  (skipped: process can read despite chmod 000 — likely running as root; unreadable-file behavior not exercised here)')
    } else {
      expect(ret.skipped?.count === 1, `[unreadable] result.skipped.count === 1 (got ${JSON.stringify(ret.skipped)})`)
      expect(ret.skipped?.files?.[0]?.reason === 'unreadable', `[unreadable] reason is 'unreadable' (got ${ret.skipped?.files?.[0]?.reason})`)
      expect(ret.skipped?.files?.[0]?.file === 'styles/secret.css', `[unreadable] names the file (got ${ret.skipped?.files?.[0]?.file})`)
      expect(!!ret.skipped?.files?.[0]?.detail, `[unreadable] carries a detail message (got ${JSON.stringify(ret.skipped?.files?.[0]?.detail)})`)
      expect(/unreadable/.test(out), '[unreadable] stdout mentions unreadable')
      expect(ret.coverage.matched === ret.coverage.examined + ret.coverage.skipped, `[unreadable] sum invariant holds (matched=${ret.coverage.matched}, examined=${ret.coverage.examined}, skipped=${ret.coverage.skipped})`)
    }
  } finally {
    fs.chmodSync(denied, 0o644)
    fs.rmSync(tmp, { recursive: true, force: true })
  }
}

// ── 4. Mixed skips + real examined files → headline reconciles, breakdown lists all reasons ──
{
  const tmp = mktmp('mixed')
  fs.mkdirSync(path.join(tmp, 'components'), { recursive: true })
  fs.mkdirSync(path.join(tmp, 'styles'), { recursive: true })
  fs.writeFileSync(
    path.join(tmp, 'components', 'Good.tsx'),
    'export function Good() { return <div className="p-4">ok</div> }\n',
  )
  fs.writeFileSync(
    path.join(tmp, 'components', 'Broken.tsx'),
    'export function Broken( { return <div  \n',
  )
  fs.writeFileSync(path.join(tmp, 'components', 'Widget.vue'), '<template><div/></template>\n')
  fs.writeFileSync(path.join(tmp, 'styles', 'app.css'), '.ok { color: #000000; }\n')
  fs.writeFileSync(tmp + '/ds-lint.config.json', JSON.stringify({ includePaths: ['components', 'styles'] }, null, 2))

  const { ret, out } = await runQuiet({ root: tmp, audit: true })
  expect(ret.skipped?.count === 2, `[mixed] two files skipped (got ${JSON.stringify(ret.skipped)})`)
  expect(ret.skipped?.byReason?.['parse-error'] === 1, `[mixed] one parse-error (got ${JSON.stringify(ret.skipped?.byReason)})`)
  expect(ret.skipped?.byReason?.['no-resolver'] === 1, `[mixed] one no-resolver (got ${JSON.stringify(ret.skipped?.byReason)})`)
  expect(ret.coverage.examined === 2, `[mixed] two files actually examined — Good.tsx + app.css (got ${ret.coverage.examined})`)
  expect(ret.coverage.matched === 4, `[mixed] four files matched total (got ${ret.coverage.matched})`)
  expect(ret.coverage.matched === ret.coverage.examined + ret.coverage.skipped, `[mixed] sum invariant: examined(${ret.coverage.examined}) + skipped(${ret.coverage.skipped}) === matched(${ret.coverage.matched})`)
  expect(/parse-error/.test(out) && /no-resolver/.test(out), '[mixed] headline breakdown lists both reasons')
  expect(/examined 2 · skipped 2/.test(out), '[mixed] headline states the examined/skipped counts')

  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── 5. Fully clean run, nothing skipped → headline says nothing extra ─────────────
{
  const tmp = mktmp('clean')
  fs.mkdirSync(path.join(tmp, 'styles'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'styles', 'app.css'), '.ok { color: #000000; }\n')
  fs.writeFileSync(tmp + '/ds-lint.config.json', JSON.stringify({ includePaths: ['styles'] }, null, 2))

  const { ret, out } = await runQuiet({ root: tmp, audit: true })
  expect(ret.skipped === null, `[clean] result.skipped is null (got ${JSON.stringify(ret.skipped)})`)
  expect(ret.coverage.matched === ret.coverage.examined, '[clean] matched === examined, zero skipped')
  expect(ret.coverage.matched === ret.coverage.examined + ret.coverage.skipped, '[clean] sum invariant holds trivially')
  expect(!/examined ·/.test(out), '[clean] headline says nothing extra about coverage when nothing was skipped')
  expect(!/skipped \(/.test(out), '[clean] headline has no skip-reason breakdown when nothing was skipped')

  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── 6. An unreadable file matched by tokenSources (DEFAULT_CONFIG's built-in glob)
// must not crash the audit-only ghost-tokens pass — a separate read path from the main
// coverage-accounting loop above (which only walks includePaths), found by direct
// reproduction: `dna check --audit` threw an uncaught EACCES here even after #105's
// fix, because ghost-tokens' own tokenSources-glob reads (core/lint.mjs, three call
// sites) had no try/catch of their own. ──────────────────────────────────────────
{
  const tmp = mktmp('ghost-tokens-unreadable')
  fs.mkdirSync(path.join(tmp, 'src'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'src', 'a.tsx'), 'export const X = "bg-white"\n')
  const denied = path.join(tmp, 'src', 'secret.css')
  fs.writeFileSync(denied, ':root{--dead:#000}\n')
  fs.chmodSync(denied, 0o000)
  fs.writeFileSync(tmp + '/ds-lint.config.json', JSON.stringify({ includePaths: ['src'] }, null, 2))

  try {
    const { ret, out } = await runQuiet({ root: tmp, audit: true })
    expect(ret != null, '[ghost-tokens-unreadable] runLint did not throw (got a result)')
    expect(ret?.skipped?.byReason?.unreadable === 1, `[ghost-tokens-unreadable] the file is reported skipped/unreadable via the main coverage pass (got ${JSON.stringify(ret?.skipped)})`)
    expect(ret.coverage.matched === ret.coverage.examined + ret.coverage.skipped, '[ghost-tokens-unreadable] sum invariant still holds')
    expect(/unreadable/.test(out), '[ghost-tokens-unreadable] stdout mentions the skip')
  } finally {
    fs.chmodSync(denied, 0o644)
    fs.rmSync(tmp, { recursive: true, force: true })
  }
}

// ── #328 — a JSON token file in tokenSources that dna cannot read (not JSON, not DTCG) is
// named by `dna check`: the headline is ⚠, never ✓, and each file is listed with its reason.
// Outside the includePaths reconciliation (a token source need not be in scope), like the theme
// config. A DTCG file that reads cleanly adds nothing to the headline. ─────────────────────
{
  const tmp = mktmp('dtcg-unread')
  fs.mkdirSync(path.join(tmp, 'src'), { recursive: true })
  fs.mkdirSync(path.join(tmp, '.dna'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'src', 'a.css'), '.a { color: #ff8800; }\n')
  fs.writeFileSync(path.join(tmp, 'broken.tokens.json'), '{ "color": { "$type": "color", ')
  fs.writeFileSync(path.join(tmp, 'legacy.json'), JSON.stringify({ color: { value: '#ff8800' } }))
  fs.writeFileSync(path.join(tmp, 'good.tokens.json'), JSON.stringify({ color: { $type: 'color', brand: { $value: '#ff8800' } } }))
  fs.writeFileSync(path.join(tmp, '.dna', 'identity.yaml'), 'palette:\n  color-brand: { value: "#ff8800", from: code, at: 2026-01-01 }\n')
  fs.writeFileSync(tmp + '/ds-lint.config.json', JSON.stringify({ includePaths: ['src'], tokenSources: ['broken.tokens.json', 'legacy.json', 'good.tokens.json'] }, null, 2))
  const { ret, out } = await runQuiet({ root: tmp, audit: true })
  expect(ret?.skipped?.tokenFileCount === 2, `[dtcg-unread] two token files counted as not read (got ${JSON.stringify(ret?.skipped?.tokenFiles)})`)
  expect(/⚠ parse-error: broken\.tokens\.json — not valid JSON/.test(out) && /⚠ not-dtcg: legacy\.json — /.test(out), '[dtcg-unread] each is named with its reason')
  expect(/2 token file\(s\) not read/.test(out) && !/^✓ ds-lint clean/m.test(out), '[dtcg-unread] the headline says so and is not a ✓')
  expect(ret.coverage.matched === ret.coverage.examined + ret.coverage.skipped, '[dtcg-unread] the includePaths sum invariant is untouched')
  fs.writeFileSync(tmp + '/ds-lint.config.json', JSON.stringify({ includePaths: ['src'], tokenSources: ['good.tokens.json'] }, null, 2))
  const clean = await runQuiet({ root: tmp, audit: true })
  expect(!clean.ret?.skipped?.tokenFileCount && /✓ ds-lint clean/.test(clean.out), `[dtcg-unread] a DTCG file that reads cleanly leaves a clean ✓ (got ${JSON.stringify(clean.out.split('\n').find((l) => /ds-lint/.test(l)))})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

console.log(failures === 0 ? `\n✓ coverage accounting: all checks passed\n` : `\n✗ coverage accounting: ${failures} failure(s)\n`)
process.exit(failures === 0 ? 0 : 1)
