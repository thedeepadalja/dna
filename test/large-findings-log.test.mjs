#!/usr/bin/env node
/**
 * Issue #257 — `dna check` must not die on the size of its own output.
 *
 * Before: a run's whole log was `logLines.join('\n')`, one string. A JavaScript string
 * cannot exceed 2^29 − 24 characters, so a run with about 2.2 million log entries threw
 * `RangeError: Invalid string length` in that join — after all the work, before writing
 * the log, the ledger, the state or a single line of report. The MCP `dna_check` handler
 * failed far earlier (`Maximum call stack size exceeded` between 100,000 and 150,000
 * findings, from spreading the findings into `push(...)`).
 *
 * Now the log and the ledger are appended in bounded chunks, and the console and the MCP
 * payload show at most FINDINGS_DISPLAY_CAP findings per severity and SAY how many they
 * left out and where those are.
 *
 * Nothing here generates a large input: the chunk size is injected (`limits`), and the
 * display cap is crossed with a stylesheet of a thousand-odd one-line rules.
 *
 *   1. `appendLinesChunked` writes exactly `lines.join('\n') + '\n'`, at any chunk size,
 *      never hands the filesystem more than one chunk at a time, and never splits a line.
 *   2. A run whose log needs several chunks produces the same log, ledger, state, result
 *      and report as the same run written in one.
 *   3. Past the cap the console prints the cap, then one explicit line per severity; the
 *      headline, the result, the exit code and the recorded audit keep the full counts.
 *   4. At or under the cap nothing is added and nothing changes.
 *   5. `dna_check` caps `findings` the same way, keeps `summary` complete and says so in
 *      `findingsTruncated`; under the cap the key is absent.
 *   6. The ledger is READ in bounded pieces too (a chunked write can produce a ledger longer
 *      than one string, and a whole-file read of it would fail in every later run): at any
 *      piece size `readJsonlTolerant` returns exactly what the whole-file read returned —
 *      BOM, CRLF, blank lines, malformed-line numbers, characters cut by a piece boundary.
 *   7. The CLI: with stdout piped the remainder line is also on stderr, so it survives a
 *      filter; `--all-findings` prints every finding and no remainder line.
 *   8. The CLI never exits with output still queued: a parent that reads the pipe late
 *      still receives every line. (`process.exit()` does not wait for a pipe; the first
 *      CI run of this test on a newer Node lost the tail of a 110 KB report that way.)
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { runStart, runLint, appendLinesChunked, readJsonlTolerant, LOG_CHUNK_CHARS, LEDGER_READ_BYTES, FINDINGS_DISPLAY_CAP } from '../core/index.mjs'
import { checkToolGroup } from '../mcp/tools/check-tools.mjs'
import { fullCall } from './mcp-full-document.mjs'
import { setEngine } from '../core/engine.mjs'
// #694: learned is the default engine now; this test is about the old engine's behaviour, so it pins it
setEngine('old')
import { oldEngine } from './fixtures/old-engine.mjs'

let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
console.log('\nlarge-findings-log (issue #257) — output size never kills a run, and nothing is cut silently')

async function capture(fn) {
  const orig = console.log
  const lines = []
  console.log = (...a) => { lines.push(...a.join(' ').split('\n')) }
  let ret
  try { ret = await fn() } finally { console.log = orig }
  return { lines, ret }
}
/** Every write made while `fn` runs: its target and how much text it was handed.
 *  `core/lint.mjs` calls through the same `fs` object, so this sees its writes. (#279
 *  review F3a — the writer writes through `fs.writeSync` on one descriptor, so that it can
 *  count what landed; `fs.appendFileSync` is watched too, so a return to it is seen.) */
async function spyAppends(fn) {
  const orig = fs.appendFileSync, origWrite = fs.writeSync, origOpen = fs.openSync
  const calls = [], opened = new Map()
  fs.openSync = (p, ...rest) => { const fd = origOpen(p, ...rest); opened.set(fd, p); return fd }
  // `file`: the path written to, whether the call named it or went through a descriptor.
  fs.appendFileSync = (target, data, ...rest) => { calls.push({ target, file: typeof target === 'number' ? opened.get(target) : target, chars: String(data).length }); return orig(target, data, ...rest) }
  fs.writeSync = (fd, data, off, len, ...rest) => {
    const chars = Buffer.isBuffer(data) ? data.toString('utf8', off ?? 0, (off ?? 0) + (len ?? data.length - (off ?? 0))).length : String(data).length
    calls.push({ target: fd, file: opened.get(fd), chars })
    return origWrite(fd, data, off, len, ...rest)
  }
  try { return { ret: await fn(), calls } } finally { fs.appendFileSync = orig; fs.writeSync = origWrite; fs.openSync = origOpen }
}
/** Every `fs.readSync` made while `fn` runs (file and bytes asked for), and every path
 *  handed to `fs.readFileSync`. */
async function spyReads(fn) {
  const origRead = fs.readSync, origOpen = fs.openSync, origWhole = fs.readFileSync
  const reads = [], whole = [], opened = new Map()
  fs.openSync = (p, ...rest) => { const fd = origOpen(p, ...rest); opened.set(fd, p); return fd }
  fs.readSync = (fd, buf, off, len, ...rest) => { const n = origRead(fd, buf, off, len, ...rest); reads.push({ file: opened.get(fd), asked: len, got: n }); return n }
  fs.readFileSync = (p, ...rest) => { whole.push(p); return origWhole(p, ...rest) }
  try { return { ret: await fn(), reads, whole } } finally { fs.readSync = origRead; fs.openSync = origOpen; fs.readFileSync = origWhole }
}
const tmpDir = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `dna-large-log-${name}-`))
const readLines = (p) => fs.readFileSync(p, 'utf8').split('\n').filter(Boolean)

// ── 1. the writer ──
{
  const dir = tmpDir('writer')
  const lines = Array.from({ length: 500 }, (_, i) => JSON.stringify({ i, value: 'x'.repeat(i % 37), note: i % 50 === 0 ? 'é—✓' : '' }))
  const expected = lines.join('\n') + '\n'
  let identical = true, bounded = true, multi = true
  for (const max of [1, 7, 64, 100, 1000, 4096]) {
    const p = path.join(dir, `chunk-${max}.jsonl`)
    const longest = Math.max(...lines.map((l) => l.length + 1))
    const { calls } = await spyAppends(() => appendLinesChunked(p, lines, max))
    if (fs.readFileSync(p, 'utf8') !== expected) identical = false
    if (calls.some((c) => c.chars > Math.max(max, longest))) bounded = false
    if (calls.length < 2 || calls.some((c) => typeof c.target !== 'number')) multi = false
  }
  expect(identical, 'at every chunk size the file is byte-for-byte `lines.join("\\n") + "\\n"`')
  expect(bounded, 'no single write is handed more than one chunk (or one line, when a line alone is longer)')
  expect(multi, 'a log that needs several chunks is written through one open descriptor, chunk by chunk')

  const one = path.join(dir, 'one.jsonl')
  const { calls: oneCalls } = await spyAppends(() => appendLinesChunked(one, lines, LOG_CHUNK_CHARS))
  expect(oneCalls.length === 1 && oneCalls[0].file === one && oneCalls[0].chars === expected.length && fs.readFileSync(one, 'utf8') === expected,
    'a log that fits in one chunk is ONE write of the whole text')

  const exact = path.join(dir, 'exact.jsonl')
  const { calls: exactCalls } = await spyAppends(() => appendLinesChunked(exact, ['aaaa', 'bbbb'], 10))
  const { calls: overCalls } = await spyAppends(() => appendLinesChunked(path.join(dir, 'over.jsonl'), ['aaaa', 'bbbb'], 9))
  expect(exactCalls.length === 1 && exactCalls[0].file === exact && overCalls.length === 2, 'the boundary is exact: text of exactly the chunk size is one write, one character more is two')
  const { calls: fullCalls } = await spyAppends(() => appendLinesChunked(path.join(dir, 'full.jsonl'), ['aaaa', 'bbbb', 'cccc'], 10))
  expect(fullCalls.map((c) => c.chars).join(',') === '10,5', 'and a chunk is filled to exactly the chunk size before the next one starts')

  const appended = path.join(dir, 'appended.jsonl')
  fs.writeFileSync(appended, 'earlier run\n')
  appendLinesChunked(appended, lines, 64)
  expect(fs.readFileSync(appended, 'utf8') === 'earlier run\n' + expected, 'it appends — what an earlier run wrote is still there, in front')

  const lone = path.join(dir, 'lone.jsonl')
  const { calls: loneCalls } = await spyAppends(() => appendLinesChunked(lone, ['short', 'y'.repeat(300), 'short'], 20))
  expect(fs.readFileSync(lone, 'utf8') === `short\n${'y'.repeat(300)}\nshort\n` && loneCalls.length === 3, 'a line longer than a chunk is written whole, as its own chunk — never split')

  const none = path.join(dir, 'none.jsonl')
  appendLinesChunked(none, [], 64)
  expect(!fs.existsSync(none), 'no lines → no write, and no empty file created')
  fs.rmSync(dir, { recursive: true, force: true })
}

// ── fixtures for the runs ──
const CONFIG = { includePaths: ['components'], tokenSources: ['styles/**/*.css'] }
const hex = (i) => '#' + (0x400000 + i * 7).toString(16).padStart(6, '0')
/** A project with an identity, then `errors` off-palette declarations (one finding each),
 *  `ignored` more, each in its own ignore block with its own reason (one log entry and one
 *  ledger entry each — #279 de-duplicates the ledger by decision, and these are distinct), and
 *  `ghosts` declared-but-unused tokens (one ghost-tokens warning each, under --audit). */
async function project(name, { errors = 0, ignored = 0, ghosts = 0 }) {
  const root = tmpDir(name)
  const write = (f, c) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), c) }
  fs.writeFileSync(path.join(root, 'ds-lint.config.json'), JSON.stringify(CONFIG))
  write('styles/tokens.css', `:root {\n  --ink: #14141a;\n  --paper: #fbfbf9;\n${Array.from({ length: ghosts }, (_, i) => `  --spare-${i}: ${hex(900000 + i)};\n`).join('')}}\n`)
  write('components/page.css', '.page { color: var(--ink); background: var(--paper); }\n')
  await capture(() => runStart({ root }))
  let css = Array.from({ length: errors }, (_, i) => `.e${i} { color: ${hex(i)}; }\n`).join('')
  if (ignored) css += Array.from({ length: ignored }, (_, i) => `/* ds-lint-ignore-start color-family-allowlist — vendored ${i} */\n.g${i} { color: ${hex(500000 + i)}; }\n/* ds-lint-ignore-end */\n`).join('')
  write('components/legacy.css', css)
  return root
}
const strip = (text, runId) => text.split(runId).join('<runId>').replace(/"ts":"[^"]+"/g, '"ts":"<ts>"').replace(/"at": ?"[^"]+"/g, '"at":"<at>"')

// ── 2. a run whose log needs many chunks is the same run ──
{
  const whole = await project('whole', { errors: 60, ignored: 40 })
  const chunked = await project('chunked', { errors: 60, ignored: 40 })
  const a = await capture(() => runLint({ root: whole, audit: true }))
  const spied = await spyAppends(() => capture(() => runLint({ root: chunked, audit: true, limits: { logChunkChars: 600 } })))
  const b = spied.ret
  for (const f of ['.dna/log.jsonl', '.dna/decisions.jsonl']) {
    // (#279: the ledger's one-line `rules-merge` marker is the last line of the same append)
    const writes = spied.calls.filter((c) => c.file === path.join(chunked, f) && typeof c.target === 'number')
    expect(writes.length > 5 && writes.every((c) => c.chars <= 600), `${f} was written in bounded pieces (${writes.length} writes, none over the injected limit)`)
  }

  const files = ['.dna/log.jsonl', '.dna/decisions.jsonl', '.dna/state.json']
  const [idA, idB] = [a.ret.findingsLog.runId, b.ret.findingsLog.runId]
  expect(files.every((f) => strip(fs.readFileSync(path.join(whole, f), 'utf8'), idA) === strip(fs.readFileSync(path.join(chunked, f), 'utf8'), idB)),
    'log.jsonl, decisions.jsonl and state.json are identical to the one-write run (timestamps and runId aside)')
  expect(strip(a.lines.join('\n'), idA) === strip(b.lines.join('\n'), idB), 'and so is everything printed')

  const log = readLines(path.join(chunked, '.dna/log.jsonl')).map((l) => JSON.parse(l))
  expect(log.length === 100 && log.every((e) => e.runId === idB), 'the log is complete: one parseable entry per finding and per ignored finding, all under this run\'s runId')
  const violations = log.filter((e) => e.type === 'violation')
  expect(violations.length === 60 && violations.every((e, i) => e.line === b.ret.errors[i].line && e.value === b.ret.errors[i].value), 'in the order lint found them — chunking reordered nothing')
  expect(b.ret.findingsLog.file === '.dna/log.jsonl' && b.ret.findingsLog.entries === 100, 'the result names the log file and how many entries this run wrote to it')
  expect(readLines(path.join(chunked, '.dna/decisions.jsonl')).filter((l) => JSON.parse(l).type === 'ignore').length === 40, 'the ledger holds every ignore decision (it is written by the same chunked append)')
  expect(b.ret.code === 1 && b.ret.status === 'fail' && b.ret.errors.length === 60, 'exit code, status and the returned findings are the run\'s real ones')
  const rec = JSON.parse(fs.readFileSync(path.join(chunked, '.dna/state.json'), 'utf8')).lastAudit?.lint
  expect(rec?.errors === 60 && !!JSON.parse(fs.readFileSync(path.join(chunked, '.dna/state.json'), 'utf8')).severities, 'state.json still records severities and the audit summary (#157) after the chunked write')

  // the NEXT run reads that ledger back — in pieces of 5 bytes here — and is the same run
  const ledger = path.join(chunked, '.dna/decisions.jsonl')
  const size = fs.statSync(ledger).size
  const a2 = await capture(() => runLint({ root: whole, audit: true }))
  const again = await spyReads(() => capture(() => runLint({ root: chunked, audit: true, limits: { ledgerReadBytes: 5 } })))
  const ledgerReads = again.reads.filter((r) => r.file === ledger)
  expect(ledgerReads.length > 0 && ledgerReads.every((r) => r.asked <= 5) && !again.whole.includes(ledger), 'a later run reads the ledger in pieces of the injected size, never whole')
  expect(ledgerReads.reduce((n, r) => n + r.got, 0) === 2 * size, 'both of an --audit run\'s ledger reads (dedupe, dead-path check) go through the bounded reader, start to end')
  expect(strip(a2.lines.join('\n'), a2.ret.findingsLog.runId) === strip(again.ret.lines.join('\n'), again.ret.ret.findingsLog.runId), 'and prints what the whole-read run prints')
  expect(fs.statSync(ledger).size === size, 'nothing is re-appended: every decision read back in pieces was recognised as already recorded')
  for (const r of [whole, chunked]) fs.rmSync(r, { recursive: true, force: true })
}

// ── 3. past the cap: bounded console, explicit remainder, full counts ──
expect(FINDINGS_DISPLAY_CAP === 1000, 'the cap is 1,000 per severity — the number the README, the help text and the MCP description state')
const OVER = FINDINGS_DISPLAY_CAP + 5
const over = await project('over', { errors: OVER, ghosts: OVER })
{
  const { lines, ret } = await capture(() => runLint({ root: over, audit: true }))
  const errorLines = lines.filter((l) => l.startsWith('  ERROR  '))
  const warnLines = lines.filter((l) => l.startsWith('  warn   '))
  expect(errorLines.length === FINDINGS_DISPLAY_CAP && warnLines.length === FINDINGS_DISPLAY_CAP, `${OVER} errors and ${OVER} warnings print ${FINDINGS_DISPLAY_CAP} lines each`)
  const { runId } = ret.findingsLog
  const moreErrors = `  … 5 more error(s) not printed — every finding of this run is in .dna/log.jsonl (runId ${runId}); \`dna check --all-findings\` prints them all`
  const moreWarns = `  … 5 more warning(s) not printed — every finding of this run is in .dna/log.jsonl (runId ${runId}); \`dna check --all-findings\` prints them all`
  expect(lines.includes(moreErrors) && lines.includes(moreWarns), 'then one line per severity says how many were not printed, and where every one of them is')
  expect(lines.indexOf(moreErrors) === lines.indexOf(errorLines[errorLines.length - 1]) + 1 && lines.indexOf(moreWarns) === lines.indexOf(warnLines[warnLines.length - 1]) + 1,
    'each directly under the lines it continues')
  expect(lines.some((l) => l.startsWith(`✗ ds-lint — ${OVER} error(s), ${OVER} warning(s)`)), 'the headline carries the full counts')
  expect(errorLines[0].includes('legacy.css:1 ') && errorLines[FINDINGS_DISPLAY_CAP - 1].includes(`legacy.css:${FINDINGS_DISPLAY_CAP} `), 'what is printed is the FIRST findings, in order')
  expect(ret.errors.length === OVER && ret.warnings.length === OVER && ret.code === 1 && ret.status === 'fail', 'the result still returns every finding, and the exit code is unchanged')
  const logged = readLines(path.join(over, '.dna/log.jsonl')).map((l) => JSON.parse(l)).filter((e) => e.runId === runId && e.type === 'violation')
  expect(logged.length === 2 * OVER, 'the log it points at really holds every finding of this run')
  const rec = JSON.parse(fs.readFileSync(path.join(over, '.dna/state.json'), 'utf8')).lastAudit.lint
  expect(rec.errors === OVER && rec.warnings === OVER, 'and the recorded audit summary counts all of them')

  const low = await capture(() => runLint({ root: over, audit: true, limits: { findingsDisplayCap: 3 } }))
  expect(low.lines.filter((l) => l.startsWith('  ERROR  ')).length === 3 && low.lines.some((l) => l.startsWith(`  … ${OVER - 3} more error(s) not printed`)), 'the remainder line counts exactly what the cap left out')
}

// ── 4. at or under the cap: nothing added, nothing changed ──
{
  const at = await project('at', { errors: FINDINGS_DISPLAY_CAP, ghosts: 3 })
  await capture(() => runLint({ root: at, audit: true })) // first run: also prints its one-time new-decision lines
  const capped = await capture(() => runLint({ root: at, audit: true }))
  const uncapped = await capture(() => runLint({ root: at, audit: true, limits: { findingsDisplayCap: Infinity } }))
  expect(capped.lines.filter((l) => l.startsWith('  ERROR  ')).length === FINDINGS_DISPLAY_CAP && !capped.lines.some((l) => l.includes('not printed')),
    `exactly ${FINDINGS_DISPLAY_CAP} errors: all printed, no remainder line`)
  expect(capped.lines.join('\n') === uncapped.lines.join('\n'), 'and the output is identical to a run with no cap at all')
  fs.rmSync(at, { recursive: true, force: true })
}

// ── 5. MCP dna_check ──
{
  const tools = {}
  const server = { tool: (name, _d, _s, handler) => { tools[name] = handler } }
  const call = async (root) => {
    checkToolGroup.register(server, async () => ({ root }))
    return JSON.parse((await fullCall(tools.dna_check)({ audit: true, only: ['lint'] })).content[0].text)
  }
  const p = await call(over)
  const shown = (sev) => p.findings.filter((f) => f.severity === sev).length
  expect(shown('error') === FINDINGS_DISPLAY_CAP && shown('warn') === FINDINGS_DISPLAY_CAP, `dna_check returns ${FINDINGS_DISPLAY_CAP} findings of each severity out of ${OVER}`)
  expect(p.summary.errors === OVER && p.summary.warnings === OVER && p.status === 'fail', '"summary" and "status" still describe every finding')
  const t = p.findingsTruncated
  expect(!!t && t.limitPerSeverity === FINDINGS_DISPLAY_CAP && t.omitted.errors === 5 && t.omitted.warnings === 5, '"findingsTruncated" says what the limit is and how many of each severity are missing')
  const logged = readLines(path.join(over, '.dna/log.jsonl')).map((l) => JSON.parse(l)).filter((e) => e.runId === t?.runId && e.type === 'violation')
  expect(t?.log === '.dna/log.jsonl' && logged.length === 2 * OVER, 'and names the log file and the runId under which all of them really are')
  expect(typeof t?.message === 'string' && t.message.includes('5 error(s) and 5 warning(s)'), 'with a sentence an agent can read')
  expect(p.findings[0].line === 1 && p.findings[FINDINGS_DISPLAY_CAP - 1].line === FINDINGS_DISPLAY_CAP, 'the findings kept are the first ones, in order')

  const small = await project('small', { errors: 4, ghosts: 2 })
  const q = await call(small)
  expect(q.findings.length === 6 && q.summary.errors === 4 && q.summary.warnings === 2 && !('findingsTruncated' in q), 'under the limit the payload has every finding and no "findingsTruncated" key at all')
  fs.rmSync(small, { recursive: true, force: true })
}

// ── 6. the ledger reader ──
{
  // the reader this replaced, verbatim: one whole-file string, split on newlines
  const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
  const wholeFileRead = (p) => {
    if (!fs.existsSync(p)) return { entries: [], malformed: [] }
    let text = fs.readFileSync(p, 'utf8')
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1)
    const entries = [], malformed = []
    text.split('\n').forEach((rawLine, i) => {
      const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine
      if (!line) return
      let parsed
      try { parsed = JSON.parse(line) }
      catch (e) { malformed.push({ line: i + 1, text: line, reason: e.message }); return }
      if (!isPlainObject(parsed) || typeof parsed.type !== 'string') { malformed.push({ line: i + 1, text: line, reason: 'valid JSON but not a decision (not an object with a string "type")' }); return }
      entries.push(parsed)
    })
    return { entries, malformed }
  }
  const dir = tmpDir('reader')
  const BOM = '\ufeff'
  const body = [
    '{"type":"ignore","rule":"r","scope":"a.css","reason":"é — ✓ 😀 日本語"}\r',
    '',
    '<<<<<<< HEAD',
    '{"type":"allow","rule":"r","scope":"é😀","reason":null}',
    '\r',
    '[]',
    '{"rule":"no type"}',
    '{"type":"severity","rule":"x","scope":"warn","reason":"' + '✓'.repeat(40) + '"}\r',
    '{"type":"ignore","rule":"r","scope":"b.css","reason":"cut {here',
    ...Array.from({ length: 40 }, (_, i) => `{"type":"ignore","rule":"r${i}","scope":"${'😀'.repeat(i % 5)}","reason":"n${i}"}`),
  ].join('\n')
  const corpora = {
    'BOM, CRLF, blank and malformed lines, multi-byte text, no trailing newline': BOM + body + '\n{"type":"last","rule":"é"}',
    'the same, ending in a newline': BOM + body + '\n',
    'no BOM': body,
    'a BOM and nothing else': BOM,
    'an empty file': '',
    'only newlines': '\n\r\n\n',
    'a last line that is malformed and unterminated': body + '\n{"type":',
    'a BOM character at the start of a later line (malformed there, not stripped)': BOM + '{"type":"a"}\n' + BOM + '{"type":"b"}\n{"type":"c"}\n',
    'a file cut off in the middle of a multi-byte character': Buffer.concat([Buffer.from(body + '\n{"type":"cut","reason":"'), Buffer.from('😀').subarray(0, 2)]),
    'bytes that are not UTF-8 at all': Buffer.concat([Buffer.from('{"type":"a"}\n'), Buffer.from([0xff, 0xfe, 0xc3, 0x0a, 0xe2, 0x82]), Buffer.from('\n{"type":"b"}\n')]),
  }
  for (const [what, text] of Object.entries(corpora)) {
    const p = path.join(dir, 'ledger.jsonl')
    fs.writeFileSync(p, text)
    const want = JSON.stringify(wholeFileRead(p))
    const sizes = [1, 2, 3, 4, 5, 7, 16, 61, 4096, LEDGER_READ_BYTES]
    const bad = sizes.filter((readBytes) => JSON.stringify(readJsonlTolerant(p, { readBytes })) !== want)
    expect(!bad.length && JSON.stringify(readJsonlTolerant(p)) === want, `${what}: identical to the whole-file read at every piece size${bad.length ? ` — differs at ${bad.join(', ')}` : ''}`)
  }
  const p = path.join(dir, 'ledger.jsonl')
  fs.writeFileSync(p, corpora['BOM, CRLF, blank and malformed lines, multi-byte text, no trailing newline'])
  const ref = wholeFileRead(p)
  expect(ref.entries.length === 44 && ref.malformed.map((m) => m.line).join(',') === '3,6,7,9', 'that corpus really has what it claims: 44 decisions, and malformed lines numbered 3, 6, 7 and 9')
  const spied = await spyReads(() => readJsonlTolerant(p, { readBytes: 3 }))
  expect(spied.reads.length >= fs.statSync(p).size / 3 && spied.reads.every((r) => r.asked <= 3) && !spied.whole.length, 'the file is read through bounded reads only — never as one whole-file string')
  expect(JSON.stringify(readJsonlTolerant(path.join(dir, 'absent.jsonl'), { readBytes: 3 })) === '{"entries":[],"malformed":[]}', 'a ledger that does not exist is still an empty ledger')
  fs.rmSync(dir, { recursive: true, force: true })
}

// ── 7. the CLI ──
{
  const bin = fileURLToPath(new URL('../bin/dna.mjs', import.meta.url))
  const dna = (cwd, ...args) => spawnSync(process.execPath, [bin, ...oldEngine(args)], { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  const linesOf = (text) => text.split('\n')
  const notices = (text) => linesOf(text).filter((l) => l.includes('not printed'))
  // what a spawned run actually produced — appended to a failing assertion's message, so a
  // failure on a platform nobody has locally can be read off the CI log
  const got = (r) => ` — got: status ${r.status}, signal ${r.signal}${r.error ? `, error ${r.error.message}` : ''}; stdout ${r.stdout.length} chars, ${linesOf(r.stdout).length} lines (${linesOf(r.stdout).filter((l) => l.startsWith('  ERROR  ')).length} ERROR, ${linesOf(r.stdout).filter((l) => l.startsWith('  warn   ')).length} warn, ${notices(r.stdout).length} notice), last line ${JSON.stringify(linesOf(r.stdout).filter(Boolean).pop()?.slice(0, 80))}; stderr ${JSON.stringify(r.stderr.slice(0, 600))}`
  const check = (cond, msg, ...runs) => expect(cond, cond ? msg : msg + runs.map(got).join(''))

  const piped = dna(over, 'check', '--audit', '--only=lint')
  const outNotices = notices(piped.stdout)
  check(piped.status === 1 && outNotices.length === 2 && linesOf(piped.stdout).filter((l) => l.startsWith('  ERROR  ')).length === FINDINGS_DISPLAY_CAP, 'piped `dna check`: capped on stdout, one remainder line per severity, exit code 1', piped)
  check(JSON.stringify(notices(piped.stderr)) === JSON.stringify(outNotices), 'and the same two lines are on stderr, so `| grep ERROR` cannot filter them out of sight', piped)
  check(outNotices.length > 0 && outNotices.every((l) => l.includes('`dna check --all-findings` prints them all')), 'each names the flag that prints the rest', piped)

  const all = dna(over, 'check', '--audit', '--only=lint', '--all-findings')
  const allOut = linesOf(all.stdout)
  check(all.status === 1 && allOut.filter((l) => l.startsWith('  ERROR  ')).length === OVER && allOut.filter((l) => l.startsWith('  warn   ')).length === OVER, `--all-findings prints all ${OVER} errors and all ${OVER} warnings`, all)
  check(!notices(all.stdout).length && !notices(all.stderr).length && !all.stderr.includes('unknown flag'), 'with no remainder line anywhere, and the flag is a known one', all)
  const uncapped = await capture(() => runLint({ root: over, audit: true, limits: { findingsDisplayCap: Infinity } }))
  check(allOut.join('\n') === uncapped.lines.join('\n') + '\n', `its output is the uncapped report, line for line (${uncapped.lines.length} lines expected)`, all)

  const lib = await (async () => { const orig = console.error; const err = []; console.error = (...a) => err.push(a.join(' ')); try { await capture(() => runLint({ root: over, audit: true })) } finally { console.error = orig } return err })()
  expect(!lib.length, 'a library caller (the MCP server) that did not ask for the stderr copy gets nothing on stderr')

  const small = await project('cli-small', { errors: 4, ghosts: 2 })
  const quiet = dna(small, 'check', '--audit', '--only=lint')
  const quietAll = dna(small, 'check', '--audit', '--only=lint', '--all-findings')
  check(quiet.status === 1 && !quiet.stderr.includes('not printed') && !quiet.stdout.includes('not printed'), 'under the cap a piped run says nothing extra, on either stream', quiet)
  const tail = (r) => linesOf(r.stdout).filter((l) => !l.includes('new trust-decision')).join('\n')
  check(tail(quiet).replace(/\n\n\n/g, '\n\n') === tail(quietAll).replace(/\n\n\n/g, '\n\n') && quietAll.stderr === '', 'and --all-findings changes nothing there', quiet, quietAll)
  expect(dna(small, 'check', '--help').stdout.includes('[--all-findings]'), '`dna check --help` lists the flag')

  // ── 8. a reader that is slower than the CLI ──
  // The parent leaves the child's stdout unread until the child has exited, or — when the
  // child correctly refuses to exit with output still queued — for 1.5 s. Either way it
  // then reads everything there is. A CLI that calls `process.exit()` without waiting for
  // the pipe exits at once and the tail of its report is gone.
  const slow = (cwd, args, env = {}) => new Promise((resolve) => {
    const child = spawn(process.execPath, [bin, ...oldEngine(args)], { cwd, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...env } })
    let stdout = '', stderr = ''
    const started = Date.now()
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8')
    child.stdout.on('data', (d) => { stdout += d }); child.stdout.pause()
    child.stderr.on('data', (d) => { stderr += d })
    const timer = setTimeout(() => child.stdout.resume(), 1500)
    child.on('exit', () => { clearTimeout(timer); child.stdout.resume() })
    child.on('error', (error) => resolve({ status: null, signal: null, error, stdout, stderr, ms: Date.now() - started }))
    child.on('close', (status, signal) => resolve({ status, signal, stdout, stderr, ms: Date.now() - started }))
  })
  const BIG = 6000
  const big = await project('cli-big', { errors: BIG })
  await capture(() => runLint({ root: big, audit: true })) // so the runs below print no one-time lines
  const reference = await capture(() => runLint({ root: big, audit: true, allFindings: true }))
  const late = await slow(big, ['check', '--audit', '--only=lint', '--all-findings'])
  check(late.status === 1 && linesOf(late.stdout).filter((l) => l.startsWith('  ERROR  ')).length === BIG, `a parent that starts reading late still receives all ${BIG} findings, and the exit code`, late)
  check(late.stdout === reference.lines.join('\n') + '\n', `the whole report, to its last line (${reference.lines.length} lines expected)`, late)
  const lateHelp = await slow(big, ['help'])
  check(lateHelp.status === 0 && lateHelp.stdout.includes('dna check [--audit]') && lateHelp.ms < 1400, 'a command whose output fits in the pipe does not wait for the reader — it exits at once', lateHelp)
  const lateUnknown = await slow(big, ['no-such-command'])
  check(lateUnknown.status === 1 && lateUnknown.stdout.includes('dna check [--audit]'), 'and an unknown command still prints usage and exits 1', lateUnknown)
  fs.rmSync(big, { recursive: true, force: true })
  fs.rmSync(small, { recursive: true, force: true })
}
fs.rmSync(over, { recursive: true, force: true })

console.log(failures ? `\n${failures} failure(s)\n` : '\nall passed\n')
process.exit(failures ? 1 : 0)
