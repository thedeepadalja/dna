#!/usr/bin/env node
/**
 * Issue #279 (items 1 and 2) — what `dna check` writes, when the write fails and when one run
 * would write the same decision many times.
 *
 *   A. `.dna/log.jsonl` cannot be written (a directory stands where the file should be):
 *      the report is still printed, then one `✗ ds-lint: could not write .dna/log.jsonl
 *      (EISDIR …)` line on stderr; exit 1 and `status: 'error'` whatever the findings say,
 *      `writeFailures` on the result and on the MCP payload; no stack trace. The ledger and
 *      the state are still written.
 *   B. the ledger cannot be written (read-only): named the same way; `.dna/state.json` is
 *      NOT written (it records the severities as seen), the "new trust-decision(s) →" line
 *      is not printed, and the next run, with the ledger writable again, records the
 *      decisions. B2: the ledger cannot even be READ (a directory; write-only) — named,
 *      nothing appended. B3: the ledger cannot be read again at the end of the run — named,
 *      the decisions already recorded. C2: a write that fails after some pieces says how many
 *      entries are on disk in full.
 *   C. a write that stops part-way through a line (a disk filling up mid-append): named; the
 *      torn line stays exactly where it is, and the next append starts on a new line, so
 *      every entry written after it parses (the torn one is reported as malformed). The
 *      same for the log.
 *   D. the ledger is de-duplicated within a run: a block ignore over three declarations of
 *      one file (one rule, one reason) is ONE ledger line, a separate ignore with another
 *      reason is another, the log still holds every ignored finding, a second run appends
 *      nothing, and lines already in the ledger — a hand-made duplicate included — are left
 *      byte for byte.
 *   E. nothing changes for a run whose writes succeed: no `writeFailures`, the status of
 *      its findings.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { runStart, runLint, readJsonlTolerant } from '../core/index.mjs'
import { checkToolGroup } from '../mcp/tools/check-tools.mjs'
import { setEngine } from '../core/engine.mjs'
// #694: learned is the default engine now; this test is about the old engine's behaviour, so it pins it
setEngine('old')

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const BIN = path.join(__dirname, '..', 'bin', 'dna.mjs')
let failures = 0
const expect = (cond, msg, detail) => { if (!cond) { failures++; console.log(`  ✗ ${msg}${detail ? `\n      got: ${detail()}` : ''}`) } else console.log(`  ✓ ${msg}`) }
console.log('\nledger-write-failure (issue #279) — a failed log/ledger/state write is named, and one run writes each decision once')

const STYLES = 'styles'
const LEDGER = path.join('.dna', 'decisions.jsonl')
const LOG = path.join('.dna', 'log.jsonl')
const STATE = path.join('.dna', 'state.json')
const scratch = []

async function quiet(fn) {
  const log = console.log, err = console.error
  const out = [], errs = []
  console.log = (...a) => out.push(a.join(' '))
  console.error = (...a) => errs.push(a.join(' '))
  try { return { ret: await fn(), out: out.join('\n'), err: errs.join('\n') } } finally { console.log = log; console.error = err }
}
/** A project with an identity, one off-grid finding, a block ignore over three off-grid
 *  declarations (one reason) and a line ignore with another reason. */
async function project(name) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `dna-ledger-write-${name}-`))
  scratch.push(root)
  fs.mkdirSync(path.join(root, STYLES))
  fs.writeFileSync(path.join(root, 'ds-lint.config.json'), JSON.stringify({ engine: 'old', includePaths: [STYLES], tokenSources: [`${STYLES}/tokens.css`] }))
  fs.writeFileSync(path.join(root, STYLES, 'tokens.css'), ':root { --ink: #14141a; }\n.page { color: var(--ink); }\n')
  await quiet(() => runStart({ root }))
  fs.writeFileSync(path.join(root, STYLES, 'legacy.css'), [
    '.a { margin: 13px; }',
    '.b {',
    '  /* ds-lint-ignore-start off-grid-spacing — vendored widget, ticket 12 */',
    '  margin: 13px;',
    '  padding: 17px;',
    '  gap: 21px;',
    '  /* ds-lint-ignore-end */',
    '}',
    '/* ds-lint-ignore-next-line off-grid-spacing — print stylesheet */',
    '.c { margin: 13px; } /* ds-lint-ignore-line off-grid-spacing — print stylesheet */',
    '',
  ].join('\n'))
  return root
}
const at = (root, rel) => path.join(root, rel)
const lines = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean) : [])
const ignoreLines = (root) => lines(at(root, LEDGER)).filter((l) => { try { return JSON.parse(l).type === 'ignore' } catch { return false } })
const cli = (root) => {
  const r = spawnSync(process.execPath, [BIN, 'check', '--record', '--audit', '--only=lint'], { cwd: root, encoding: 'utf8', timeout: 60000 })
  return { code: r.status, out: r.stdout, err: r.stderr }
}
const noStack = (text) => !/^\s+at .*(\.mjs|node:)/m.test(text) && !/^(Error|TypeError): /m.test(text)
const mcpCheck = async (root) => {
  const tools = {}
  checkToolGroup.register({ tool: (name, _d, _s, handler) => { tools[name] = handler } }, async () => ({ root }))
  const r = await quiet(() => tools.dna_check({ audit: true, only: ['lint'] }))
  return JSON.parse(r.ret.content[0].text)
}

// ── E. writes that succeed: nothing new ──
{
  const root = await project('ok')
  const r = await quiet(() => runLint({ root, audit: true }))
  expect(r.ret.status === 'fail' && r.ret.code === 1 && !('writeFailures' in r.ret) && !/could not write/.test(r.err), `[ok] a run whose writes succeed has the status of its findings and no writeFailures (got ${r.ret.status})`)
}

// ── A. the log cannot be written ──
{
  const root = await project('log')
  fs.mkdirSync(at(root, LOG)) // a directory where the file should be
  const r = cli(root)
  expect(r.code === 1, `[log] CLI exit 1 (got ${r.code})`)
  expect(/^✗ ds-lint — 1 error\(s\)/m.test(r.out) && /ERROR +off-grid-spacing/.test(r.out), '[log] the report is still printed in full', () => r.out.slice(0, 300))
  expect(/✗ ds-lint: could not write \.dna[\\/]log\.jsonl \(EISDIR[^)]*\) — none of this run's \d+ log entries were recorded \(the findings are in the report above\)$/m.test(r.err), '[log] one named line on stderr: the file, the error, what was lost', () => r.err.slice(0, 400))
  expect(noStack(r.out + r.err), '[log] no stack trace', () => r.err.slice(0, 400))
  expect(lines(at(root, LEDGER)).length > 0 && fs.existsSync(at(root, STATE)), '[log] the ledger and the state are still written')
  const lib = await quiet(() => runLint({ root, audit: true }))
  expect(lib.ret.status === 'error' && lib.ret.code === 1 && lib.ret.writeFailures?.length === 1 && lib.ret.writeFailures[0].what === 'log' && lib.ret.writeFailures[0].file === LOG.split(path.sep).join('/') && /^EISDIR/.test(lib.ret.writeFailures[0].detail), `[log] runLint: status error, code 1, writeFailures [{ file, what: 'log', detail }]`, () => JSON.stringify(lib.ret.writeFailures))
  expect(lib.ret.errors.length === 1, '[log] ...and the findings are still returned')
  const p = await mcpCheck(root)
  expect(p.status === 'error' && p.writeFailures?.[0]?.what === 'log' && p.findings?.length >= 1, `[log] MCP dna_check: status error, writeFailures, findings (got ${p.status})`, () => JSON.stringify(p.writeFailures))
}

// ── B. the ledger cannot be written (a read-only file) ──
// (Permissions do not stop root, and Windows has no read-only mode bit this honours.)
if (process.platform === 'win32' || process.getuid?.() === 0) console.log('  • NOT EXERCISED here: [ledger] a read-only ledger (running as root, or on win32)')
else {
  const root = await project('ledger')
  fs.rmSync(at(root, STATE), { force: true })
  fs.writeFileSync(at(root, LEDGER), '')
  fs.chmodSync(at(root, LEDGER), 0o444)
  const r = cli(root)
  expect(r.code === 1 && /✗ ds-lint: could not write \.dna[\\/]decisions\.jsonl \(EACCES[^)]*\) — none of this run's \d+ new ledger line\(s\) were recorded, and \.dna[\\/]state\.json was left as it was, so the next run records the decisions that are missing$/m.test(r.err), '[ledger] exit 1 and one named line: the ledger, the error, what the next run does', () => `${r.code} ${r.err.slice(0, 400)}`)
  expect(!/new trust-decision\(s\) →/.test(r.out), '[ledger] the "new trust-decision(s) →" line is not printed for a write that failed')
  expect(!fs.existsSync(at(root, STATE)), '[ledger] state.json is not written, so nothing is recorded as seen')
  expect(noStack(r.out + r.err), '[ledger] no stack trace')
  fs.chmodSync(at(root, LEDGER), 0o644)
  const again = cli(root)
  const types = lines(at(root, LEDGER)).map((l) => JSON.parse(l).type)
  expect(again.code === 1 && !/could not write/.test(again.err) && types.includes('severity') && types.includes('ignore'), '[ledger] the next run, ledger writable again, records the severity and ignore decisions', () => JSON.stringify(types))
}

// ── B2. the ledger cannot be read (a directory where the file should be) ──
{
  const root = await project('ledger-read')
  fs.rmSync(at(root, LEDGER), { force: true })
  fs.rmSync(at(root, STATE), { force: true })
  fs.mkdirSync(at(root, LEDGER))
  const r = cli(root)
  expect(r.code === 1 && /✗ ds-lint: could not read \.dna[\\/]decisions\.jsonl \(EISDIR[^)]*\) — nothing was appended to it/.test(r.err), '[ledger-read] exit 1 and one named line: the ledger could not be read, nothing appended', () => `${r.code} ${r.err.slice(0, 400)}`)
  expect(/^✗ ds-lint — 1 error\(s\)/m.test(r.out) && !fs.existsSync(at(root, STATE)) && noStack(r.out + r.err), '[ledger-read] the report is printed, state.json is not written, no stack trace', () => r.err.slice(0, 400))
  // review R2-2 — an --audit run reads the ledger again at the end only after writing it; a
  // ledger it never read is not read again, so there is ONE failure line, not a second one
  // claiming "this run's decisions were recorded"
  const failureLines = r.err.split('\n').filter((l) => /^✗ ds-lint: could not/.test(l))
  expect(failureLines.length === 1 && !/were recorded before that/.test(r.err), `[ledger-read] exactly one failure line on an --audit run (got ${failureLines.length})`, () => failureLines.join(' | ').slice(0, 400))
  const lib = await quiet(() => runLint({ root, audit: true }))
  expect(lib.ret.status === 'error' && lib.ret.writeFailures?.[0]?.what === 'ledger-read', '[ledger-read] runLint: status error, writeFailures [{ what: "ledger-read" }]', () => JSON.stringify(lib.ret.writeFailures))
}

// ── B2b. a write-only ledger (review F2): readable by nobody, writable — nothing appended ──
if (process.platform === 'win32' || process.getuid?.() === 0) console.log('  • NOT EXERCISED here: [ledger write-only] (running as root, or on win32)')
else {
  const root = await project('ledger-write-only')
  fs.rmSync(at(root, STATE), { force: true })
  fs.writeFileSync(at(root, LEDGER), '{"ts":"2026-01-01T00:00:00.000Z","type":"allow","rule":"ghost-tokens","scope":"--old","reason":"kept"}\n')
  const bytes = fs.readFileSync(at(root, LEDGER))
  fs.chmodSync(at(root, LEDGER), 0o200)
  const r = cli(root)
  fs.chmodSync(at(root, LEDGER), 0o644)
  expect(r.code === 1 && /✗ ds-lint: could not read \.dna[\\/]decisions\.jsonl \(EACCES[^)]*\) — nothing was appended to it/.test(r.err) && noStack(r.out + r.err), '[ledger write-only] exit 1, one named "could not read" line, no stack trace', () => `${r.code} ${r.err.slice(0, 300)}`)
  expect(fs.readFileSync(at(root, LEDGER)).equals(bytes), `[ledger write-only] ...and the ledger is byte for byte what it was: nothing appended (${fs.statSync(at(root, LEDGER)).size} vs ${bytes.length} bytes)`)
  expect(!fs.existsSync(at(root, STATE)), '[ledger write-only] ...and state.json is not written')
}

/** A disk that fills up: writes to `target` are taken until `budget` bytes have gone in — the
 *  write that crosses it is taken only in part, as a real one is — and every write after
 *  that fails with ENOSPC (with `atLineEnd`, the partial write stops at the last whole line
 *  that fits). Returns `restore`. */
function diskFull(target, budget, { atLineEnd = false } = {}) {
  const origWrite = fs.writeSync, origOpen = fs.openSync, origAppend = fs.appendFileSync
  const fds = new Map()
  let taken = 0
  const full = () => Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' })
  fs.openSync = (p, ...rest) => { const fd = origOpen(p, ...rest); fds.set(fd, p); return fd }
  fs.writeSync = (fd, data, off = 0, len, ...rest) => {
    if (fds.get(fd) !== target) return origWrite(fd, data, off, len, ...rest)
    const want = len ?? data.length - off
    const room = budget - taken
    if (room <= 0) throw full()
    let take = Math.min(want, room)
    if (atLineEnd && take < want) { const buf = Buffer.isBuffer(data) ? data : Buffer.from(String(data)); const nl = buf.lastIndexOf(0x0a, off + take - 1); take = nl >= off ? nl - off + 1 : 0; if (!take) throw full() }
    const n = origWrite(fd, data, off, take, ...rest)
    taken += n
    return n
  }
  fs.appendFileSync = (t, ...rest) => { if (t === target || fds.get(t) === target) throw full(); return origAppend(t, ...rest) }
  return () => { fs.writeSync = origWrite; fs.openSync = origOpen; fs.appendFileSync = origAppend }
}
/** Lines that landed whole after `before` (the file's text before the run), not counting the
 *  newline that closes a torn last line `before` ended with. */
const wholeAfter = (before, after) => {
  let added = after.slice(before.length)
  if (before && !before.endsWith('\n') && added.startsWith('\n')) added = added.slice(1)
  return (added.match(/\n/g) || []).length
}
const COUNTED = (file) => new RegExp(`could not write \\.dna[\\\\/]${file} \\(ENOSPC[^)]*\\) — (\\d+) of this run's (\\d+) (?:log entries|log entry|new ledger line\\(s\\)) (?:was|were) written in full before the write failed(, followed by part of the next one)?; the rest are not recorded`)

// ── B3. the ledger cannot be read AGAIN at the end of the run (review F1) ──
{
  const root = await project('ledger-reread')
  await quiet(() => runLint({ root, audit: true }))
  fs.rmSync(at(root, STATE), { force: true })
  fs.appendFileSync(at(root, path.join(STYLES, 'legacy.css')), '/* ds-lint-ignore-next-line off-grid-spacing — late reason */\n.e { margin: 13px; }\n')
  // after this run's append to the ledger, every further read of it fails, as when the file
  // is made unreadable or replaced while the run is still going
  const ledger = at(root, LEDGER)
  const origWrite = fs.writeSync, origOpen = fs.openSync
  const fds = new Map()
  let appended = false
  fs.writeSync = (fd, ...rest) => { const n = origWrite(fd, ...rest); if (fds.get(fd) === ledger) appended = true; return n }
  fs.openSync = (p, flags, ...rest) => {
    if (appended && p === ledger && (flags === 'r' || flags === undefined)) throw Object.assign(new Error(`EACCES: permission denied, open '${p}'`), { code: 'EACCES' })
    const fd = origOpen(p, flags, ...rest); fds.set(fd, p); return fd
  }
  let r, threw = null
  try { r = await quiet(() => runLint({ root, audit: true })) } catch (e) { threw = e } finally { fs.writeSync = origWrite; fs.openSync = origOpen }
  expect(!threw && appended, '[ledger re-read] the run does not throw', () => String(threw?.stack ?? 'no append happened').slice(0, 300))
  const w = r?.ret.writeFailures?.find((x) => x.what === 'ledger-read')
  expect(r?.ret.status === 'error' && r.ret.code === 1 && w && /^EACCES/.test(w.detail), '[ledger re-read] status error, exit 1, a ledger-read entry in writeFailures', () => JSON.stringify(r?.ret.writeFailures))
  expect(/✗ ds-lint: could not read \.dna[\\/]decisions\.jsonl again at the end of the run \(EACCES[^)]*\) — this run's decisions were recorded before that/.test(r?.err ?? ''), '[ledger re-read] one named line, saying the decisions were recorded', () => (r?.err ?? '').slice(0, 300))
  expect(/^. ds-lint — 1 error\(s\)/m.test(r?.out ?? '') && fs.existsSync(at(root, STATE)) && lines(ledger).some((l) => l.includes('late reason')), '[ledger re-read] the report is printed, the decision is in the ledger, state.json is written', () => (r?.out ?? '').slice(0, 200))
}

// ── C. a disk that fills up part-way through a write (review F3a): the count is exact ──
// One piece cut in the middle of a line; a log written in several pieces and cut in a later
// one; and a file that already ended part-way through a line (the newline put before the new
// lines is not one of them).
for (const [which, shape, budget] of [['ledger', 'one piece', 330], ['log', 'one piece', 700], ['log', 'several pieces', 900], ['ledger', 'after a torn last line', 330], ['log', 'after a torn last line', 700], ['log', 'cut at a line end', 700]]) {
  const label = `[part-way ${which}, ${shape}]`
  const root = await project(`part-${which}-${shape.replace(/\W+/g, '-')}`)
  const target = at(root, which === 'ledger' ? LEDGER : LOG)
  await quiet(() => runLint({ root, audit: true })) // a first run: the files exist
  fs.rmSync(at(root, STATE), { force: true })
  if (which === 'ledger') fs.rmSync(target) // so the run has a ledger's worth of lines to write
  if (shape === 'after a torn last line') fs.appendFileSync(target, '{"type":"ignore","rule":"hand","scope":"x.css","reas')
  const before = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : ''
  const restore = diskFull(target, budget, { atLineEnd: shape === 'cut at a line end' })
  let r
  try { r = await quiet(() => runLint({ root, audit: true, ...(shape === 'several pieces' ? { limits: { logChunkChars: 200 } } : {}) })) } finally { restore() }
  const after = fs.readFileSync(target, 'utf8')
  const m = COUNTED(which === 'ledger' ? 'decisions\\.jsonl' : 'log\\.jsonl').exec(r.err)
  const whole = wholeAfter(before, after)
  const leftPartial = !after.endsWith('\n')
  expect(!!m && Number(m[1]) === whole && Number(m[2]) > whole, `${label} the count of entries written in full is what is on disk (${m?.[1]} said, ${whole} on disk, of ${m?.[2]})`, () => r.err.slice(0, 400))
  expect(!!m && !!m[3] === leftPartial && /The partial line stays as it is at the end of the file; the next write starts on a new line after it/.test(r.err) === leftPartial, `${label} a partial last line is mentioned exactly when one was left (left: ${leftPartial})`, () => r.err.slice(0, 400))
  expect(after.startsWith(before) && r.ret.status === 'error', `${label} what was in the file before is untouched; status error`)
  // the next run, with room again: the partial line stays alone, everything after it parses
  const next = await quiet(() => runLint({ root, audit: true }))
  const later = fs.readFileSync(target, 'utf8')
  const tail = later.slice(after.length + (leftPartial ? 1 : 0)).split('\n').filter(Boolean)
  expect((!leftPartial || later.startsWith(after + '\n')) && tail.length > 0 && tail.every((l) => { try { JSON.parse(l); return true } catch { return false } }), `${label} the next run starts on a new line, and every line it writes parses (${tail.length})`)
  if (which === 'ledger' && leftPartial) {
    const { malformed } = readJsonlTolerant(target)
    expect(malformed.length >= 1 && malformed.some((x) => after.endsWith(x.text)) && next.ret.malformedLedgerLines?.length === malformed.length, `${label} the partial line is reported as malformed by the next run`, () => JSON.stringify(malformed))
  }
}

// ── D. one run writes each decision once ──
{
  const root = await project('dedupe')
  fs.rmSync(at(root, LEDGER), { force: true })
  fs.rmSync(at(root, STATE), { force: true })
  const hand = '{"ts":"2026-01-01T00:00:00.000Z","type":"allow","rule":"ghost-tokens","scope":"--old","reason":"kept by hand"}\n'
  fs.writeFileSync(at(root, LEDGER), hand + hand) // a duplicate a human (or a merge) made
  const first = await quiet(() => runLint({ root, audit: true }))
  const ignores = ignoreLines(root).map((l) => JSON.parse(l))
  expect(ignores.length === 2, `[dedupe] three declarations under one block ignore are ONE ledger line; the line ignore with another reason is another (got ${ignores.length})`, () => JSON.stringify(ignores.map((d) => d.reason)))
  expect(ignores.map((d) => d.reason).sort().join('|') === 'print stylesheet|vendored widget, ticket 12', '[dedupe] ...one per reason, each with its own')
  const logged = lines(at(root, LOG)).map((l) => JSON.parse(l)).filter((e) => e.type === 'ignored')
  expect(logged.length === 4, `[dedupe] the log still holds every ignored finding (got ${logged.length})`)
  const ledgerAfterFirst = fs.readFileSync(at(root, LEDGER), 'utf8')
  expect(ledgerAfterFirst.startsWith(hand + hand), '[dedupe] lines already in the ledger, a duplicate included, are left byte for byte')
  const freshCount = Number(/(\d+) new trust-decision\(s\)/.exec(first.out)?.[1])
  expect(freshCount === lines(at(root, LEDGER)).length - 2 - 1, `[dedupe] "N new trust-decision(s)" counts the lines appended (the rules-merge marker aside) (got ${freshCount})`)
  await quiet(() => runLint({ root, audit: true }))
  expect(fs.readFileSync(at(root, LEDGER), 'utf8') === ledgerAfterFirst, '[dedupe] a second run appends nothing')
}

for (const d of scratch) fs.rmSync(d, { recursive: true, force: true })
if (failures) { console.log(`\n✗ ledger-write-failure: ${failures} check(s) failed`); process.exit(1) }
console.log('\n✓ ledger-write-failure: all checks passed')
