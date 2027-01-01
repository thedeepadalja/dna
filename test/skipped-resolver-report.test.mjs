#!/usr/bin/env node
/**
 * Issue #98 — follow-up to #89. #89 fixed the CRASH when `typescript` is present but
 * API-incompatible (TS7's shape): `RESOLVERS.jsts` unregisters and resolution degrades
 * to CSS-only instead of throwing. But nothing downstream distinguishes THAT from "no
 * resolver ever covered this file type" (e.g. a binary asset) — a `.tsx` file with an
 * unavailable resolver silently vanished from `scope()` (gated by `isHandled()` /
 * `resolverFor()`, both null for it) and therefore from every count `dna check` prints,
 * so a partial scan read as either a complete clean pass or a complete error report.
 *
 * Fix: `core/resolvers.mjs` keeps the jsts extension predicate (`JSTS_TEST`) reachable
 * even when `ts` is unusable, exposed as `jstsUnavailable`/`unavailableResolverFor()`.
 * `core/lint.mjs`'s `runLint()` walks `includePaths` for files that match that predicate
 * but got no working resolver, and reports the count + reason — gated on the count being
 * non-zero, and printed regardless of whether the run also found real errors elsewhere,
 * or was otherwise clean.
 *
 * UPDATED for issue #105: this resolver-unavailable case is no longer its own parallel
 * mechanism — `runLint()` refactored it into one unified coverage-accounting mechanism
 * covering it as one reason (`resolver-unavailable`) among several (`no-resolver`,
 * `parse-error`, `unreadable` — see `test/coverage-accounting.test.mjs` for those).
 * `result.skipped`'s shape changed from `{ count, reason, files: [string] }` to
 * `{ count, byReason, files: [{ file, reason, detail }] }` to carry multiple
 * simultaneous reason types in one run; this file's assertions were updated to match
 * while still exercising the exact same real incompatible/absent-`typescript` degrade
 * paths as before, plus the new sum-invariant.
 *
 * Exercises the real degrade path end-to-end via a child process with a Node ESM loader
 * hook that shadows the `typescript` specifier (same technique as ts-capability.test.mjs)
 * — this proves the actual incompatible-module code path, not just the reporting logic
 * in isolation with a mocked flag.
 */
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { TS_NOT_FOUND_REASON } from '../core/ts-capability.mjs'
import { setEngine } from '../core/engine.mjs'
// #694: learned is the default engine now; this test is about the old engine's behaviour, so it pins it
setEngine('old')

const __dirname = path.dirname(fileURLToPath(import.meta.url))
let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }

console.log('\nskipped-resolver report — dna check names unavailable-resolver files instead of dropping them silently')

function runChild(loader, mode) {
  const raw = execFileSync(
    process.execPath,
    ['--experimental-loader', `./fixtures/${loader}`, './fixtures/skipped-resolver-child.mjs', mode],
    { cwd: __dirname, encoding: 'utf8' },
  )
  return JSON.parse(raw)
}

// ── 1. typescript PRESENT BUT INCOMPATIBLE (TS7 shape), .tsx in scope, no CSS ──────
{
  const r = runChild('fake-ts-loader.mjs', 'tsx-only')
  expect(r.threw !== true, `[incompatible, tsx-only] did not throw (${r.message ?? 'ok'})`)
  expect(r.ret?.skipped?.count === 1, `[incompatible, tsx-only] result.skipped.count === 1 (got ${JSON.stringify(r.ret?.skipped)})`)
  expect(r.ret?.skipped?.byReason?.['resolver-unavailable'] === 1, `[incompatible, tsx-only] byReason.resolver-unavailable === 1 (got ${JSON.stringify(r.ret?.skipped?.byReason)})`)
  expect(/typescript .* is not supported \(requires \^5\)/.test(r.ret?.skipped?.files?.[0]?.detail ?? ''), `[incompatible, tsx-only] skipped file's detail names the version + requirement (got "${r.ret?.skipped?.files?.[0]?.detail}")`)
  expect(/examined 0 · skipped 1 \(1 resolver-unavailable\)/.test(r.out), '[incompatible, tsx-only] stdout states the examined/skipped counts')
  expect(/JS\/TS resolver unavailable: typescript/.test(r.out), '[incompatible, tsx-only] stdout names the reason')
  expect(r.ret?.code === 0, '[incompatible, tsx-only] no OTHER errors — exit 0')
  expect(r.ret?.coverage?.matched === r.ret?.coverage?.examined + r.ret?.coverage?.skipped, `[incompatible, tsx-only] sum invariant holds (${JSON.stringify(r.ret?.coverage)})`)
}

// ── 2. Same, but WITH a real CSS error present — skip report must not be swallowed
// by either an "all clean" or "errors found" framing ─────────────────────────────
{
  const r = runChild('fake-ts-loader.mjs', 'tsx-plus-css-err')
  expect(r.threw !== true, `[incompatible, tsx+css-err] did not throw (${r.message ?? 'ok'})`)
  expect(r.ret?.code === 1, '[incompatible, tsx+css-err] real CSS violation still fails the run (exit 1)')
  expect(r.ret?.errors?.some((e) => e.rule === 'color-family-allowlist'), '[incompatible, tsx+css-err] the real color-family-allowlist error is still reported')
  expect(r.ret?.skipped?.count === 1, `[incompatible, tsx+css-err] skipped.count === 1 even though other errors exist (got ${JSON.stringify(r.ret?.skipped)})`)
  expect(/skipped 1 \(1 resolver-unavailable\)/.test(r.out), '[incompatible, tsx+css-err] stdout states the skipped count alongside the error report')
  expect(r.ret?.coverage?.matched === r.ret?.coverage?.examined + r.ret?.coverage?.skipped, `[incompatible, tsx+css-err] sum invariant holds (${JSON.stringify(r.ret?.coverage)})`)
}

// ── 3. No .tsx/.jsx/.ts files in scope at all — presence-of-skipped-files-gated:
// must show NOTHING extra, not a blanket disclaimer ────────────────────────────
{
  const r = runChild('fake-ts-loader.mjs', 'css-only')
  expect(r.threw !== true, `[incompatible, css-only] did not throw (${r.message ?? 'ok'})`)
  expect(r.ret?.skipped == null, `[incompatible, css-only] result.skipped is null — nothing to skip (got ${JSON.stringify(r.ret?.skipped)})`)
  expect(!/examined ·/.test(r.out), '[incompatible, css-only] stdout has no skipped-file mention')
  expect(!/JS\/TS resolver unavailable/.test(r.out), '[incompatible, css-only] stdout has no unavailable-resolver mention')
  expect(r.ret?.coverage?.matched === r.ret?.coverage?.examined, '[incompatible, css-only] sum invariant holds trivially (matched === examined, zero skipped)')
}

// ── 4. typescript genuinely ABSENT (not incompatible) — same gap, so the same
// reporting should apply (this is the finding for the issue's open question) ───
{
  const r = runChild('absent-ts-loader.mjs', 'tsx-only')
  expect(r.threw !== true, `[absent, tsx-only] did not throw (${r.message ?? 'ok'})`)
  expect(r.ret?.skipped?.count === 1, `[absent, tsx-only] result.skipped.count === 1 (got ${JSON.stringify(r.ret?.skipped)})`)
  // #330 — the absent message names where dna looked and what to install
  expect(r.ret?.skipped?.files?.[0]?.detail === TS_NOT_FOUND_REASON, `[absent, tsx-only] skipped file's detail is the absent-specific message (got "${r.ret?.skipped?.files?.[0]?.detail}")`)
  expect(/examined 0 · skipped 1 \(1 resolver-unavailable\)/.test(r.out), '[absent, tsx-only] stdout states the examined/skipped counts')
  expect(r.ret?.coverage?.matched === r.ret?.coverage?.examined + r.ret?.coverage?.skipped, `[absent, tsx-only] sum invariant holds (${JSON.stringify(r.ret?.coverage)})`)
}

console.log(failures === 0 ? `\n✓ skipped-resolver report: all checks passed\n` : `\n✗ skipped-resolver report: ${failures} failure(s)\n`)
process.exit(failures === 0 ? 0 : 1)
