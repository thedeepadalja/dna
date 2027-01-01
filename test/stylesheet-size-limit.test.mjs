#!/usr/bin/env node
/**
 * Issue #279 (item 6) — a very large stylesheet is a named skip, never a heap abort.
 *
 * A parse holds the whole tree in memory, about fifty times the file: a 66 MB stylesheet
 * ended `dna check` and `dna start` with `FATAL ERROR: … JavaScript heap out of memory` on a
 * 2 GB heap — no report, no log, no ledger. `parseStylesheet` now refuses a stylesheet over
 * STYLESHEET_PARSE_LIMIT_BYTES (32 MiB) with a StylesheetTooLargeError that every caller
 * routes into its `parse-error` bucket, naming the file and its size.
 *
 *   A. the limit, exactly: a stylesheet of exactly the limit parses; one byte more is
 *      refused; the limit counts UTF-8 bytes, not characters.
 *   B. `dna check` and `dna start`, on a 512 MB heap, on a project with a 34 MB stylesheet
 *      beside an ordinary one: the big file is one named `parse-error` (file, size, limit),
 *      the ordinary file is checked as before, exit codes are the findings', and nothing is
 *      printed from a crash. The A strings are one long comment, so parsing the one at the
 *      limit is quick; the B file is written once and removed at the end, whatever happens.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { parseStylesheet, STYLESHEET_PARSE_LIMIT_BYTES, StylesheetTooLargeError } from '../core/model.mjs'
import { setEngine } from '../core/engine.mjs'
// #694: learned is the default engine now; this test is about the old engine's behaviour, so it pins it
setEngine('old')

const DNA_BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'dna.mjs')
let failures = 0
const expect = (cond, msg, detail) => { if (!cond) { failures++; console.log(`  ✗ ${msg}${detail ? `\n      got: ${detail()}` : ''}`) } else console.log(`  ✓ ${msg}`) }
console.log('\nstylesheet-size-limit (issue #279) — a stylesheet too large to parse is a named skip, not a heap abort')

const LIMIT = STYLESHEET_PARSE_LIMIT_BYTES
const comment = (bytes) => `/*${'x'.repeat(bytes - 4)}*/`
const refusal = (fn) => { try { fn(); return null } catch (e) { return e } }

// ── A. the limit ──
{
  expect(LIMIT === 32 * 1024 * 1024, `the limit is 32 MiB (got ${LIMIT})`)
  const exact = refusal(() => parseStylesheet('a.css', comment(LIMIT)))
  expect(exact === null, 'a stylesheet of exactly the limit is parsed', () => String(exact?.message))
  const over = refusal(() => parseStylesheet('a.css', comment(LIMIT + 1)))
  expect(over instanceof StylesheetTooLargeError && /^32\.0 MiB \(33554433 bytes\) stylesheet, larger than the 32 MiB \(33554432 bytes\) dna parses — not read/.test(over.message), 'one byte more is refused; the message gives both sizes in MiB and in bytes, so the file is visibly over the limit', () => String(over?.message))
  const scss = refusal(() => parseStylesheet('a.scss', comment(LIMIT + 1)))
  expect(scss instanceof StylesheetTooLargeError, 'the same for a preprocessor stylesheet (.scss)')
  // 'é' is one UTF-16 unit and two UTF-8 bytes: under the limit in characters, over it in bytes
  const wide = `/*${'é'.repeat(LIMIT / 2)}*/`
  expect(wide.length < LIMIT && refusal(() => parseStylesheet('a.css', wide)) instanceof StylesheetTooLargeError, 'the limit is in bytes: a stylesheet under it in characters and over it in bytes is refused')
  expect(refusal(() => parseStylesheet('a.css', '.a { color: red; }')) === null, 'an ordinary stylesheet is parsed as before')
}

// ── B. the commands ──
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-big-stylesheet-'))
try {
  fs.mkdirSync(path.join(tmp, 'styles'))
  fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), JSON.stringify({ engine: 'old', includePaths: ['styles'], tokenSources: ['styles/tokens.css'] }))
  fs.writeFileSync(path.join(tmp, 'styles', 'tokens.css'), ':root { --ink: #111111; }\n.page { color: var(--ink); }\n')
  // Ordinary rules, not one comment: every scan of the file has real work in it, so a scan
  // that still reads the text whole (dna start's comment-stripping fallback did) runs out of
  // the 512 MB heap the commands are given here.
  const rules = Array.from({ length: 800000 }, (_, i) => `.c${i} { color: var(--ink); margin: 4px; }\n`).join('')
  fs.writeFileSync(path.join(tmp, 'styles', 'big.css'), rules)
  const size = `${(Buffer.byteLength(rules) / (1024 * 1024)).toFixed(1)} MiB (${Buffer.byteLength(rules)} bytes)`
  const dna = (args) => {
    const t = Date.now()
    const r = spawnSync(process.execPath, ['--max-old-space-size=512', DNA_BIN, ...args], { cwd: tmp, encoding: 'utf8', timeout: 60000, killSignal: 'SIGKILL' })
    return { out: r.stdout, err: r.stderr, code: r.status, signal: r.signal, ms: Date.now() - t }
  }
  const NAMED = new RegExp(`⚠ parse-error: styles[\\\\/]big\\.css — ${size.replace('.', '\\.').replace('(', '\\(').replace(')', '\\)')} stylesheet, larger than the 32 MiB \\(33554432 bytes\\) dna parses — not read \\(parsing a stylesheet this large can exhaust the memory of the process\\)`)
  const start = dna(['start'])
  expect(start.code === 0 && NAMED.test(start.out) && /1 file\(s\) skipped \(1 parse-error\)/.test(start.out), `dna start: the big stylesheet is one named parse-error, and the identity is written (exit ${start.code}, ${start.ms} ms)`, () => start.out.slice(0, 500) + start.err.slice(0, 300))
  fs.writeFileSync(path.join(tmp, 'styles', 'legacy.css'), '.a { margin: 13px; }\n')
  const check = dna(['check', '--audit', '--only=lint'])
  expect(check.code === 1 && NAMED.test(check.out) && /— examined 2 · skipped 1 \(1 parse-error\)/.test(check.out), `dna check: the big stylesheet is one named parse-error beside the files it examined (exit ${check.code}, ${check.ms} ms)`, () => check.out.slice(0, 500) + check.err.slice(0, 300))
  expect(/ERROR +off-grid-spacing +styles[\\/]legacy\.css:1/.test(check.out), 'dna check: ...and the ordinary stylesheet beside it is checked as before')
  expect(!/heap out of memory|FATAL ERROR|^\s+at /m.test(check.err + start.err) && check.signal == null && start.signal == null, 'nothing from a crash on either command')
} finally {
  fs.rmSync(tmp, { recursive: true, force: true })
}
expect(!fs.existsSync(tmp), 'the 34 MB fixture is removed')

if (failures) { console.log(`\n✗ stylesheet-size-limit: ${failures} check(s) failed`); process.exit(1) }
console.log('\n✓ stylesheet-size-limit: all checks passed')
