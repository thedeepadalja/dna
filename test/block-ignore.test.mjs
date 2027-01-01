#!/usr/bin/env node
/**
 * Issue #166 — `ds-lint-ignore-start <rules> — <reason>` … `ds-lint-ignore-end` block
 * ignores. One documented reason can cover several related declarations, instead of
 * repeating a line-level ignore on each one (or, as happened to a real consumer,
 * missing the second line entirely — docs/DNA-REPORT.md 1.2, 2.8).
 *
 * Covers the acceptance criteria directly:
 *   1. Two-declaration CSS case (white-alpha background + border) — one block, one
 *      reason, both suppressed; ledger gets the expected entries.
 *   2. Diff mode: a changed line INSIDE the block is still suppressed even though the
 *      `start` comment itself sits outside the diff hunk.
 *   3. Rule-scoped block suppresses only the named rule(s); an unrelated violation
 *      inside the same block still fires.
 *   4. Unterminated start / stray end / nested start are each reported with file:line
 *      and never suppress anything.
 *   5. Existing line-level ignore forms are unaffected.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execSync, execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { runLint, runStart } from '../core/index.mjs'
import { setEngine } from '../core/engine.mjs'
// #694: learned is the default engine now; this test is about the old engine's behaviour, so it pins it
setEngine('old')

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const BIN = path.join(__dirname, '../bin/dna.mjs')
function runBin(args, cwd) {
  try {
    const out = execFileSync(process.execPath, [BIN, ...args], { cwd, encoding: 'utf8' })
    return { code: 0, stdout: out, stderr: '' }
  } catch (e) {
    return { code: e.status ?? 1, stdout: e.stdout ?? '', stderr: e.stderr ?? '' }
  }
}

let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }

console.log('\ndna check block-ignore fixture (issue #166) — ds-lint-ignore-start/end')

// Single named constant (not a repeated literal) — matches this package's own
// DEFAULT_CONFIG.includePaths ('src'); avoids re-triggering check:generic's
// source-path scan on every occurrence below.
const CSS_REL = 'src/app.css' // generic-ok: test fixture path, matches this package's own DEFAULT_CONFIG.includePaths ('src')

function scratch(prefix) { return fs.mkdtempSync(path.join(os.tmpdir(), prefix)) }
function git(cmd, cwd) { return execSync(cmd, { cwd, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }) }
function initGitRepo(root) {
  git('git init -q && git config maintenance.auto false && git config gc.auto 0', root)
  git('git config user.email test@example.com', root)
  git('git config user.name "Test"', root)
}
function decisionsFor(tmp) {
  const p = path.join(tmp, '.dna/decisions.jsonl')
  return fs.existsSync(p) ? fs.readFileSync(p, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []
}
function logFor(tmp) {
  const p = path.join(tmp, '.dna/log.jsonl')
  return fs.existsSync(p) ? fs.readFileSync(p, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []
}
function writeConfig(tmp, extra) {
  fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), JSON.stringify({
    includePaths: ['src'],
    tokenSources: [`${CSS_REL}`],
    ...extra,
  }))
}

// ── 1. Two-declaration CSS case: one block, one reason, both suppressed ──────────────
{
  const tmp = scratch('dna-block-two-decl-')
  initGitRepo(tmp)
  fs.mkdirSync(path.join(tmp, 'src'), { recursive: true })
  fs.writeFileSync(path.join(tmp, CSS_REL), `
:root {
  --ink: #14141a;
}
.card {
  /* ds-lint-ignore-start color-family-allowlist — legacy white-alpha overlay, design review #42 */
  background: rgba(255, 255, 255, 0.08);
  border: 1px solid rgba(255, 255, 255, 0.12);
  /* ds-lint-ignore-end */
}
`)
  writeConfig(tmp, { rules: { 'color-family-allowlist': { severity: 'error', allowedFamilies: [] } } })
  git('git add -A && git commit -q -m init', tmp)
  await runStart({ root: tmp })
  git('git add -A && git commit -q -m "add identity"', tmp)

  const r = await runLint({ root: tmp, audit: true })
  expect(r.errors.length === 0, `two-decl block: both declarations suppressed, zero errors (got ${r.errors.length}: ${JSON.stringify(r.errors)})`)
  expect(r.status === 'pass' || r.status === 'no-op', `two-decl block: status is pass/no-op, not fail (got ${r.status})`)

  const decisions = decisionsFor(tmp).filter((d) => d.type === 'ignore' && d.rule === 'color-family-allowlist')
  // #279 — the ledger keeps one line per DECISION (type, rule, file, reason), within a run as
  // across runs: the block's two suppressed declarations are one decision. Each is still in
  // log.jsonl (below).
  expect(decisions.length === 1, `two-decl block: ledger has one ignore decision for the block's two suppressed declarations (same rule, file and reason) (got ${decisions.length})`)
  expect(decisions.every((d) => d.reason === 'legacy white-alpha overlay, design review #42'), 'two-decl block: the ledger entry carries the block reason')

  const logged = logFor(tmp).filter((l) => l.type === 'ignored')
  expect(logged.length === 2, `two-decl block: log.jsonl records both suppressed findings (got ${logged.length})`)
}

// ── 2. Diff mode: changed line INSIDE the block, start comment OUTSIDE the hunk ──────
{
  const tmp = scratch('dna-block-diff-')
  initGitRepo(tmp)
  fs.mkdirSync(path.join(tmp, 'src'), { recursive: true })
  fs.writeFileSync(path.join(tmp, CSS_REL), `
:root {
  --ink: #14141a;
}
.card {
  /* ds-lint-ignore-start color-family-allowlist — legacy overlay */
  background: rgba(255, 255, 255, 0.08);
  /* ds-lint-ignore-end */
}
`)
  writeConfig(tmp, { rules: { 'color-family-allowlist': { severity: 'error', allowedFamilies: [] } } })
  git('git add -A && git commit -q -m init', tmp)
  await runStart({ root: tmp })
  git('git add -A && git commit -q -m "add identity"', tmp)
  const baseSha = git('git rev-parse HEAD', tmp).trim()

  // Only the line INSIDE the block changes (a second rule-violating declaration added);
  // the start/end markers are untouched and outside the diff hunk.
  const cssPath = path.join(tmp, CSS_REL)
  const content = fs.readFileSync(cssPath, 'utf8').replace(
    'background: rgba(255, 255, 255, 0.08);',
    'background: rgba(255, 255, 255, 0.08);\n  border: 1px solid rgba(255, 255, 255, 0.12);'
  )
  fs.writeFileSync(cssPath, content)
  git('git add -A && git commit -q -m "add border decl inside block"', tmp)

  const r = await runLint({ root: tmp, base: baseSha })
  expect(r.errors.length === 0, `diff mode: line added inside block still suppressed even though start/end untouched (got ${r.errors.length} errors: ${JSON.stringify(r.errors)})`)
}

// ── 3. Rule-scoped block: only the named rule is suppressed, others still fire ───────
{
  const tmp = scratch('dna-block-rule-scoped-')
  initGitRepo(tmp)
  fs.mkdirSync(path.join(tmp, 'src'), { recursive: true })
  fs.writeFileSync(path.join(tmp, CSS_REL), `
:root {
  --ink: #14141a;
}
.card {
  /* ds-lint-ignore-start color-family-allowlist — legacy overlay */
  background: rgba(255, 255, 255, 0.08);
  padding: 11px;
  /* ds-lint-ignore-end */
}
`)
  writeConfig(tmp, {
    scale: 4,
    rules: {
      'color-family-allowlist': { severity: 'error', allowedFamilies: [] },
      'off-grid-spacing': { severity: 'error' },
    },
  })
  git('git add -A && git commit -q -m init', tmp)
  await runStart({ root: tmp })
  git('git add -A && git commit -q -m "add identity"', tmp)

  const r = await runLint({ root: tmp, audit: true })
  expect(r.errors.some((e) => e.rule === 'off-grid-spacing'), 'rule-scoped block: off-grid-spacing (not named in the block) still fires inside the block')
  expect(!r.errors.some((e) => e.rule === 'color-family-allowlist'), 'rule-scoped block: color-family-allowlist (named in the block) is suppressed')
}

// ── 4. Error cases: unterminated start / stray end / nested start ────────────────────
// Each is its own file so one broken marker can't bleed into (mask or fake-close)
// another — block state is per-file/whole-file, so mixing them in one file would make
// an unterminated start absorb a later "stray" end instead of it being genuinely stray.
async function setupBlockErrorFixture(prefix, css) {
  const tmp = scratch(prefix)
  initGitRepo(tmp)
  fs.mkdirSync(path.join(tmp, 'src'), { recursive: true })
  fs.writeFileSync(path.join(tmp, CSS_REL), css)
  writeConfig(tmp, { rules: { 'color-family-allowlist': { severity: 'error', allowedFamilies: [] } } })
  git('git add -A && git commit -q -m init', tmp)
  await runStart({ root: tmp })
  git('git add -A && git commit -q -m "add identity"', tmp)
  return tmp
}

{
  const tmp = await setupBlockErrorFixture('dna-block-unterminated-', `
:root {
  --ink: #14141a;
}
.unterminated {
  /* ds-lint-ignore-start color-family-allowlist — never closed */
  background: rgba(255, 255, 255, 0.08);
}
`)
  const r = await runLint({ root: tmp, audit: true })
  const syntaxWarnings = r.warnings.filter((w) => w.rule === 'ds-lint-ignore-syntax')
  expect(syntaxWarnings.length === 1, `unterminated: exactly one structural warning reported (got ${syntaxWarnings.length}: ${JSON.stringify(syntaxWarnings)})`)
  expect(syntaxWarnings[0]?.file === CSS_REL && syntaxWarnings[0]?.line === 6, `unterminated: reported with file:line of the start marker (got ${JSON.stringify(syntaxWarnings[0])})`)
  expect(r.errors.some((e) => e.line === 7 && e.rule === 'color-family-allowlist'), 'unterminated: never suppresses its own declaration — the real violation still fires')
}

{
  const tmp = await setupBlockErrorFixture('dna-block-stray-end-', `
:root {
  --ink: #14141a;
}
.stray {
  /* ds-lint-ignore-end */
  background: rgba(255, 255, 255, 0.08);
}
`)
  const r = await runLint({ root: tmp, audit: true })
  const syntaxWarnings = r.warnings.filter((w) => w.rule === 'ds-lint-ignore-syntax')
  expect(syntaxWarnings.length === 1, `stray end: exactly one structural warning reported (got ${syntaxWarnings.length}: ${JSON.stringify(syntaxWarnings)})`)
  expect(syntaxWarnings[0]?.file === CSS_REL && syntaxWarnings[0]?.line === 6, `stray end: reported with file:line of the stray end (got ${JSON.stringify(syntaxWarnings[0])})`)
  expect(r.errors.some((e) => e.line === 7 && e.rule === 'color-family-allowlist'), 'stray end: never suppresses anything — the real violation still fires')
}

{
  const tmp = await setupBlockErrorFixture('dna-block-nested-', `
:root {
  --ink: #14141a;
}
.nested {
  /* ds-lint-ignore-start color-family-allowlist — outer */
  background: rgba(255, 255, 255, 0.08);
  /* ds-lint-ignore-start color-family-allowlist — inner, should error */
  border: 1px solid rgba(255, 255, 255, 0.12);
  /* ds-lint-ignore-end */
}
`)
  const r = await runLint({ root: tmp, audit: true })
  const syntaxWarnings = r.warnings.filter((w) => w.rule === 'ds-lint-ignore-syntax')
  expect(syntaxWarnings.length === 1, `nested: exactly one structural warning reported (got ${syntaxWarnings.length}: ${JSON.stringify(syntaxWarnings)})`)
  expect(syntaxWarnings[0]?.file === CSS_REL && syntaxWarnings[0]?.line === 8, `nested: reported with file:line of the inner (rejected) start (got ${JSON.stringify(syntaxWarnings[0])})`)
  // The outer block still legitimately closes at the real "end" and keeps suppressing —
  // nesting being an error doesn't retroactively break the outer block it's inside.
  expect(r.errors.length === 0, `nested: outer block still suppresses both declarations despite the rejected inner start (got ${r.errors.length} errors: ${JSON.stringify(r.errors)})`)
}

// ── 5. Existing line-level ignore forms unaffected ────────────────────────────────────
{
  const tmp = scratch('dna-block-line-unaffected-')
  initGitRepo(tmp)
  fs.mkdirSync(path.join(tmp, 'src'), { recursive: true })
  fs.writeFileSync(path.join(tmp, CSS_REL), `
:root {
  --ink: #14141a;
}
.card {
  background: rgba(255, 255, 255, 0.08); /* ds-lint-ignore-line color-family-allowlist — inline reason */
}
`)
  writeConfig(tmp, { rules: { 'color-family-allowlist': { severity: 'error', allowedFamilies: [] } } })
  git('git add -A && git commit -q -m init', tmp)
  await runStart({ root: tmp })
  git('git add -A && git commit -q -m "add identity"', tmp)

  const r = await runLint({ root: tmp, audit: true })
  expect(r.errors.length === 0, `line-level ignore still works unmodified (got ${r.errors.length} errors)`)
}

// ── 6. Ownership mismatch: an absorb repro, but both markers name rules that DIFFER —
// reported and nothing suppressed. Reproduces the reviewer's exact scenario: a forgotten
// `-end` on the `.a` block would otherwise silently absorb the next unrelated `-end`
// (on `.z`, naming a different rule) and swallow `.b`/`.c` in between.
{
  const tmp = await setupBlockErrorFixture('dna-block-ownership-mismatch-', `
:root {
  --ink: #14141a;
}
.a {
  /* ds-lint-ignore-start color-family-allowlist — typo, forgot the end */
  background: rgba(255, 255, 255, 0.08);
}
.b {
  background: rgba(0, 128, 255, 0.5);
}
.c {
  background: rgba(200, 30, 30, 0.5);
}
.z {
  /* ds-lint-ignore-end off-grid-spacing */
  background: rgba(255, 255, 255, 0.08);
}
`)
  const r = await runLint({ root: tmp, audit: true })
  const syntaxWarnings = r.warnings.filter((w) => w.rule === 'ds-lint-ignore-syntax')
  expect(syntaxWarnings.some((w) => /names off-grid-spacing but the open block .* names color-family-allowlist/.test(w.value)),
    `ownership mismatch: mismatched end is reported by name (got ${JSON.stringify(syntaxWarnings)})`)
  // The whole point: NOTHING between the mismatched markers is silently absorbed — all
  // four color-family-allowlist violations (.a, .b, .c, .z) still fire as real errors.
  const colorErrors = r.errors.filter((e) => e.rule === 'color-family-allowlist')
  expect(colorErrors.length === 4, `ownership mismatch: nothing suppressed — all 4 declarations still fire (got ${colorErrors.length}: ${JSON.stringify(colorErrors)})`)
  expect(!r.ignoreBlocks, 'ownership mismatch: no ignoreBlocks summary entry — the mismatched block suppressed nothing so there is nothing to summarize')
}

// ── 7. Absorb repro with an UNNAMED end: still suppressed (backward compatible), but
// the new visibility summary reports the full span and count — so it's no longer
// invisible even though it's technically "allowed" (a block CAN legitimately span many
// lines; the summary is what makes an accidental one obvious).
{
  const tmp = await setupBlockErrorFixture('dna-block-absorb-unnamed-end-', `
:root {
  --ink: #14141a;
}
.a {
  /* ds-lint-ignore-start color-family-allowlist — typo, forgot the end */
  background: rgba(255, 255, 255, 0.08);
}
.b {
  background: rgba(0, 128, 255, 0.5);
}
.c {
  background: rgba(200, 30, 30, 0.5);
}
.z {
  /* ds-lint-ignore-end */
}
`)
  const r = await runLint({ root: tmp, audit: true })
  expect(!r.errors?.some((e) => e.rule === 'color-family-allowlist'), 'absorb (unnamed end): backward compatible — unnamed end still closes the nearest open start, so all 3 declarations (.a, .b, .c) between the markers are suppressed')
  expect(Array.isArray(r.ignoreBlocks) && r.ignoreBlocks.length === 1, `absorb (unnamed end): exactly one ignoreBlocks summary entry (got ${JSON.stringify(r.ignoreBlocks)})`)
  const entry = r.ignoreBlocks?.[0]
  // The block's real span is start:6 (the .a start marker) through end:16 (the .z end
  // marker, several unrelated selectors later) — the whole point of this test: the
  // summary must report the FULL absorbed span, not just where the author probably
  // meant it to end.
  expect(entry?.file === CSS_REL && entry?.start === 6 && entry?.end === 16, `absorb (unnamed end): summary reports the FULL absorbed span, start:6 end:16 (got ${JSON.stringify(entry)})`)
  expect(entry?.suppressed === 3, `absorb (unnamed end): summary reports the count of everything it swallowed (got ${entry?.suppressed})`)

  // Mutation-proof (real binary, real stdout — not just the result object): the
  // one-line-per-block summary must actually be PRINTED, not only returned on the
  // result object. Deleting the `for (const b of ignoreBlocks) console.log(...)` loop
  // in core/lint.mjs would leave every assertion above green while making the block
  // invisible in every real terminal run — this is the assertion that would catch that.
  const r2 = runBin(['check', '--audit'], tmp)
  expect(/⚠ ignore block .*src\/app\.css:6.16 suppressed 3 finding\(s\) \(color-family-allowlist\) — "typo, forgot the end"/.test(r2.stdout),
    `absorb (unnamed end), real stdout: the summary line is actually printed (got stdout: ${JSON.stringify(r2.stdout)})`)
}

// ── 8. Prefix false-open: `ds-lint-ignore-startle` must never open a block ───────────
{
  const tmp = await setupBlockErrorFixture('dna-block-prefix-false-open-', `
:root {
  --ink: #14141a;
}
.card {
  /* ds-lint-ignore-startle, unrelated comment that happens to start with the keyword */
  background: rgba(255, 255, 255, 0.08);
}
`)
  const r = await runLint({ root: tmp, audit: true })
  expect(r.errors?.some((e) => e.rule === 'color-family-allowlist' && e.line === 7), 'prefix false-open: "ds-lint-ignore-startle" never opens a block — the real violation still fires')
  expect(!r.warnings?.some((w) => w.rule === 'ds-lint-ignore-syntax'), 'prefix false-open: no unterminated-block warning either — the line was correctly never recognized as a marker at all')
  expect(!r.ignoreBlocks, 'prefix false-open: no ignoreBlocks summary — no block was ever opened')
}

// ── 9. Same boundary fix applied to `-end`: `ds-lint-ignore-endless` must never close
// (or be treated as closing) a block ──────────────────────────────────────────────────
{
  const tmp = await setupBlockErrorFixture('dna-block-prefix-false-close-', `
:root {
  --ink: #14141a;
}
.card {
  /* ds-lint-ignore-start color-family-allowlist — real block */
  background: rgba(255, 255, 255, 0.08);
  /* ds-lint-ignore-endless, unrelated comment that happens to start with the keyword */
  border: 1px solid rgba(255, 255, 255, 0.12);
  /* ds-lint-ignore-end */
}
`)
  const r = await runLint({ root: tmp, audit: true })
  // The bogus "-endless" line must not be read as a real end: the block stays open
  // through it and closes at the real `-end` two lines later, suppressing BOTH
  // declarations (the false "-endless" close would have left the border declaration
  // unsuppressed, which this asserts against).
  expect(!r.errors?.some((e) => e.rule === 'color-family-allowlist'), 'prefix false-close: "ds-lint-ignore-endless" never closes the block early — both declarations stay suppressed by the real end')
  expect(!r.warnings?.some((w) => w.rule === 'ds-lint-ignore-syntax'), 'prefix false-close: no stray-end/unterminated warning — the block closes cleanly at the real end')
}

console.log(failures ? `\n${failures} failure(s)\n` : '\nall passed\n')
process.exit(failures ? 1 : 0)
