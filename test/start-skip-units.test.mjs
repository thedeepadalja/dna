#!/usr/bin/env node
/**
 * Issue #263 — `dna start`'s summary counts what it skipped PER UNIT.
 *
 * Before: one unit word for the whole bucket — "token" when every reason was token-level,
 * "file" otherwise. So five observed colour VALUES dna could not name read
 * "5 file(s) skipped (5 unnamable-observed-color)", and one unparseable file beside two
 * unclassified tokens read "3 file(s) skipped".
 *
 * Now each entry is counted as what it is — a file, a declared token, an observed value —
 * and only the units that occur are named. A bucket of one unit reads as it always did.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { runStart } from '../core/index.mjs'
import { SKIP_UNIT_OF_REASON, skipUnitsLabel } from '../core/start.mjs'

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
console.log('\nstart-skip-units (issue #263) — the summary counts skipped files, tokens and values separately')

function project(name, files) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `dna-skip-units-${name}-`))
  fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), JSON.stringify({ includePaths: ['styles'], tokenSources: ['styles/tokens/*.css'] }))
  for (const [f, c] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(tmp, f)), { recursive: true })
    fs.writeFileSync(path.join(tmp, f), c)
  }
  return tmp
}
const skippedClause = (out) => / · ([^·]*? skipped \([^)]*\)) — see warnings/.exec(out)?.[1] ?? null

const TOKENS = ':root { --ink: #111111; }\n'
const VALUES = '.a { color: rgba(1, 2, 3, .5); background: rgb(9 9 9 / .4); outline-color: oklch(0.7 0.1 150); }\n' // three colours dna cannot name
const BAD_TOKENS = ':root { --ink: #111111; --odd: notacolor(1); --odder: 12 apples; }\n'                  // two unclassified tokens
const BROKEN = '.x { color: \n'                                                                              // does not parse

// ── the issue's case: observed VALUES are values, not files ──
{
  const tmp = project('values', { 'styles/tokens/t.css': TOKENS, 'styles/a.css': VALUES })
  const { out, ret } = await capture(() => runStart({ root: tmp }))
  expect(skippedClause(out) === '3 value(s) skipped (3 unnamable-observed-color)', `[values] three unnamable colours read "3 value(s) skipped", never "file(s)" (got ${JSON.stringify(skippedClause(out))})`)
  expect(ret.skipped?.count === 3 && ret.skipped.byReason['unnamable-observed-color'] === 3, '[values] the structured count is unchanged')
  fs.rmSync(tmp, { recursive: true, force: true })
}
// ── one unit: exactly the wording it always had ──
{
  const tmp = project('tokens', { 'styles/tokens/t.css': BAD_TOKENS })
  const { out } = await capture(() => runStart({ root: tmp }))
  expect(skippedClause(out) === '2 token(s) skipped (2 unclassified-value)', `[tokens] token-only skips keep "N token(s) skipped" (got ${JSON.stringify(skippedClause(out))})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}
{
  const tmp = project('files', { 'styles/tokens/t.css': TOKENS, 'styles/broken.css': BROKEN })
  const { out } = await capture(() => runStart({ root: tmp }))
  expect(skippedClause(out) === '1 file(s) skipped (1 parse-error)', `[files] file-only skips keep "N file(s) skipped" (got ${JSON.stringify(skippedClause(out))})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}
// ── mixed: each unit with its own count, none mislabelled ──
{
  const tmp = project('file-token', { 'styles/tokens/t.css': BAD_TOKENS, 'styles/broken.css': BROKEN })
  const { out } = await capture(() => runStart({ root: tmp }))
  expect(skippedClause(out) === '1 file(s) and 2 token(s) skipped (2 unclassified-value, 1 parse-error)', `[mixed] a file and two tokens are not "3 file(s)" (got ${JSON.stringify(skippedClause(out))})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}
{
  const tmp = project('file-value', { 'styles/tokens/t.css': TOKENS, 'styles/a.css': VALUES, 'styles/broken.css': BROKEN })
  const { out } = await capture(() => runStart({ root: tmp }))
  expect(skippedClause(out) === '1 file(s) and 3 value(s) skipped (3 unnamable-observed-color, 1 parse-error)', `[mixed] "N file(s) and M value(s) skipped" (got ${JSON.stringify(skippedClause(out))})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}
{
  const tmp = project('all', { 'styles/tokens/t.css': BAD_TOKENS, 'styles/a.css': VALUES, 'styles/broken.css': BROKEN })
  const { out, ret } = await capture(() => runStart({ root: tmp }))
  expect(skippedClause(out) === '1 file(s), 2 token(s) and 3 value(s) skipped (2 unclassified-value, 3 unnamable-observed-color, 1 parse-error)', `[mixed] all three units (got ${JSON.stringify(skippedClause(out))})`)
  const counts = /(\d+) file\(s\), (\d+) token\(s\) and (\d+) value\(s\)/.exec(out).slice(1).map(Number)
  expect(counts.reduce((a, b) => a + b, 0) === ret.skipped.count, `[mixed] the unit counts add up to skipped.count (${counts.join(' + ')} = ${ret.skipped.count})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}
// ── the label function ──
{
  const of = (...reasons) => skipUnitsLabel(reasons.map((reason) => ({ reason })))
  expect(of('parse-error') === '1 file(s)' && of('unreadable', 'config-load-error') === '2 file(s)', '[label] file-level reasons')
  expect(of('unclassified-value', 'duplicate-type-name', 'unsupported-token-name') === '3 token(s)', '[label] token-level reasons')
  expect(of('unnamable-observed-color') === '1 value(s)', '[label] value-level reasons')
  expect(of('something-new') === '1 file(s)', '[label] a reason with no unit counts as a file')
  expect(of('constructor') === '1 file(s)', '[label] …including one that happens to be an Object.prototype key')
  expect(of('unnamable-observed-color', 'parse-error', 'unclassified-value') === '1 file(s), 1 token(s) and 1 value(s)', '[label] units are named in a fixed order, whatever order the skips arrived in')
}
// ── every reason `dna start` pushes has been given a unit on purpose ──
{
  const src = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '../core/start.mjs'), 'utf8')
  const pushed = new Set([...src.matchAll(/reason: (?:'([a-z-]+)'|(UNSUPPORTED_TOKEN_NAME))/g)].map((m) => m[1] ?? 'unsupported-token-name'))
  const FILE_LEVEL = new Set(['parse-error', 'unreadable', 'config-load-error'])
  const undecided = [...pushed].filter((r) => !FILE_LEVEL.has(r) && !Object.hasOwn(SKIP_UNIT_OF_REASON, r))
  expect(pushed.size >= 6 && undecided.length === 0, `[table] every skip reason in core/start.mjs is a listed file-level reason or has a unit in SKIP_UNIT_OF_REASON (undecided: ${JSON.stringify(undecided)}; found ${JSON.stringify([...pushed])})`)
}

console.log(failures ? `\n✗ start-skip-units: ${failures} failure(s)\n` : '\n✓ start-skip-units: all checks passed\n')
process.exit(failures ? 1 : 0)
