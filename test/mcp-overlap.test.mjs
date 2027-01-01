#!/usr/bin/env node
/**
 * Issue #326 — `dna mcp`, on the REAL server over a real stdio transport:
 *
 *   1. dna's own printed output is kept off stdout per call, never by replacing the global
 *      `console.log`. 10 calls of every tool, all overlapping, while project code logs (a
 *      theme config's top level, a timer it starts, a cn() helper): every project line
 *      reaches stderr exactly once and none reaches stdout; no tool result carries a
 *      project line; each tool's result is the same as the same call made alone (so no
 *      call took, or lost, another call's lines); project lines keep reaching stderr
 *      after the calls end.
 *   2. a last line with no newline after it: the calls before it are answered, it is
 *      named on stderr in one line, exit 1. A terminated last line, and a tail that is
 *      only whitespace, still exit 0 with nothing on stderr.
 *
 * Every call has its own deadline, every spawned server one, and the script one for the
 * whole run, so a regression fails here rather than hanging the suite.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EventEmitter } from 'node:events'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { startSession, sleep } from './fixtures/mcp-stdio-session.mjs'
import { trackUnterminatedLine, unterminatedLine } from '../mcp/server.mjs'
import { dnaLog, withOutputSink } from '../core/output.mjs'

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const DNA_BIN = path.join(PKG, 'bin', 'dna.mjs')
let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
console.log('\nmcp-overlap (issue #326) — dna mcp: per-call capture under overlapping calls, an unterminated last line')

const DEADLINE_MS = 100_000
setTimeout(() => { console.log(`  ✗ mcp-overlap did not finish within ${DEADLINE_MS / 1000} s`); process.exit(1) }, DEADLINE_MS).unref()
const CALL_MS = 60_000
const SERVER_MS = 20_000

const made = []
const w = (root, f, c) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), c) }

// ── 0. the sink itself, in-process ──────────────────────────────────────────────────────
{
  const seen = []
  const original = console.log
  const printed = []
  console.log = (...a) => printed.push(a)
  try {
    dnaLog('a', 1)
    const a = withOutputSink((args) => seen.push(['A', ...args]), async () => { await sleep(5); dnaLog('in A'); console.log('project in A') })
    const b = withOutputSink((args) => seen.push(['B', ...args]), async () => { dnaLog('in B'); await sleep(10); dnaLog('in B again') })
    await Promise.all([a, b])
  } finally { console.log = original }
  expect(JSON.stringify(printed) === JSON.stringify([['a', 1], ['project in A']]), `[0] without a sink dnaLog is console.log; console.log inside a sink's call is not captured (got ${JSON.stringify(printed)})`)
  expect(JSON.stringify(seen) === JSON.stringify([['B', 'in B'], ['A', 'in A'], ['B', 'in B again']]), `[0] two overlapping sinks each get only their own call's lines (got ${JSON.stringify(seen)})`)
}

// ── 1. ten overlapping calls of every tool while project code logs ──────────────────────
{
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dna-mcp326-')))
  made.push(dir)
  w(dir, 'ds-lint.config.json', JSON.stringify({ includePaths: ['app'], tokenSources: ['app/tokens.css', 'tailwind.config.*'], inventory: { dirs: ['app/components'] } }))
  w(dir, 'app/tokens.css', ':root { --ink: #111111; --brand: #0a5c36; }\n.a { color: var(--ink); font-size: 16px; }\n.b { color: var(--brand); font-size: 16px; padding: 13px; }\n')
  // Same plant as mcp-similar.test.mjs: a page that rebuilds a library component, so
  // `dna_similar`'s findings come from the lines it captures.
  w(dir, 'app/components/Tag.tsx', `
export function Tag({ children }: { children: string }) {
  return <span className="inline-flex items-center gap-1 rounded-full px-3 py-1 text-xs font-semibold bg-gray-100 text-gray-600">{children}</span>
}
`)
  w(dir, 'app/pages/Screen.tsx', `
export function Screen() {
  return (
    <main>
      <span className="inline-flex items-center gap-1 rounded-full px-3 py-1 text-xs font-semibold bg-gray-100 text-gray-600">new</span>
    </main>
  )
}
`)
  const start = spawnSync(process.execPath, [DNA_BIN, 'start'], { cwd: dir, encoding: 'utf8', timeout: SERVER_MS })
  expect(start.status === 0, `[1] setup: dna start exits 0 (got ${start.status} ${start.stderr})`)
  const cfg = JSON.parse(fs.readFileSync(path.join(dir, 'ds-lint.config.json'), 'utf8'))
  fs.writeFileSync(path.join(dir, 'ds-lint.config.json'), JSON.stringify({ ...cfg, cn: { module: 'cn.mjs' } }))
  // Project code that logs, each line numbered so "exactly once" can be checked: the theme
  // config's top level on every load, a timer it starts once, and the cn() helper on load
  // and on every call (it runs inside the cn step of `dna_check`).
  w(dir, 'tailwind.config.mjs', `
const g = globalThis
g.__load = (g.__load ?? -1) + 1
console.info('PROJECT-LOAD ' + g.__load)
if (!g.__tick) { let n = 0; g.__tick = setInterval(() => console.log('PROJECT-TICK ' + n++), 7) }
export default { theme: { extend: {} } }
`)
  w(dir, 'cn.mjs', `
const g = globalThis
console.log('PROJECT-CNLOAD 0')
export const cn = (...a) => { g.__cn = (g.__cn ?? -1) + 1; console.log('PROJECT-CN ' + g.__cn); return a.join(' ') }
`)

  const calls = [
    ['dna_check', { cwd: dir }],
    ['dna_similar', { cwd: dir }],
    ['dna_inventory', { cwd: dir }],
    ['dna_doctor', { cwd: dir }],
    ['dna_resolve', { cwd: dir, value: '#111111' }],
    ['dna_start_preview', { cwd: dir, force: true }],
  ]
  // What a result may differ by between two calls: nothing, once the first call has
  // recorded its one-time state (a rules notice). The log's run id is per call.
  const comparable = (payload) => JSON.stringify(payload, (k, v) => (k === 'runId' ? undefined : v))

  let s
  try {
    s = await startSession(dir)
    for (const [name, args] of calls) await s.call(name, args, CALL_MS) // warm-up: one-time state
    const alone = {}
    for (const [name, args] of calls) alone[name] = await s.call(name, args, CALL_MS)
    for (const [name] of calls) expect(alone[name].payload, `[1] ${name} alone answers (got ${JSON.stringify(alone[name]).slice(0, 200)})`)
    const similarRebuilds = alone.dna_similar.payload?.findings?.filter((f) => f.kind === 'rebuild').length ?? 0
    expect(similarRebuilds > 0, `[1] setup: dna_similar's result carries rebuild findings parsed from its captured lines (got ${similarRebuilds})`)
    expect(alone.dna_check.payload?.steps?.cn?.status === 'pass', `[1] setup: dna_check runs the cn step, which calls the project's cn() (got ${JSON.stringify(alone.dna_check.payload?.steps?.cn)})`)

    const together = await Promise.all(calls.flatMap(([name, args]) => Array.from({ length: 10 }, () => s.call(name, args, CALL_MS).then((r) => [name, r]))))
    const answered = together.filter(([, r]) => r.payload)
    expect(answered.length === 60, `[1] all 60 overlapping calls answered (got ${answered.length}; first other: ${JSON.stringify(together.find(([, r]) => !r.payload)?.[1] ?? null).slice(0, 200)})`)
    const leaked = together.filter(([, r]) => /PROJECT-/.test(JSON.stringify(r)))
    expect(leaked.length === 0, `[1] no tool result carries a project line (got ${leaked.length}: ${leaked.map(([n]) => n).join(', ')})`)
    for (const [name] of calls) {
      const differ = together.filter(([n, r]) => n === name && r.payload && comparable(r.payload) !== comparable(alone[name].payload)).length
      expect(differ === 0, `[1] each of the 10 overlapping ${name} results equals the same call made alone (${differ} differ)`)
    }

    // Project output after the calls: the timer's lines still reach stderr.
    const ticks = () => (s.stderr().match(/PROJECT-TICK \d+/g) || []).length
    const before = ticks()
    await sleep(300)
    expect(ticks() > before, `[1] project console.log still reaches stderr after the overlapping calls (${before} → ${ticks()} timer lines)`)

    const err = s.stderr()
    for (const kind of ['LOAD', 'TICK', 'CN', 'CNLOAD']) {
      const nums = [...err.matchAll(new RegExp(`PROJECT-${kind} (\\d+)`, 'g'))].map((m) => Number(m[1]))
      const max = nums.length ? Math.max(...nums) : -1
      const counts = new Map()
      for (const n of nums) counts.set(n, (counts.get(n) ?? 0) + 1)
      const missing = [], doubled = []
      for (let n = 0; n <= max; n++) { const c = counts.get(n) ?? 0; if (c === 0) missing.push(n); else if (c > 1) doubled.push(n) }
      expect(nums.length > 0 && !missing.length && !doubled.length, `[1] every PROJECT-${kind} line reached stderr exactly once (${nums.length} lines, 0..${max}; missing ${missing.slice(0, 10).join(',') || 'none'}; more than once ${doubled.slice(0, 10).join(',') || 'none'})`)
    }
    expect(s.strayStdout().length === 0, `[1] nothing but protocol messages on stdout (got ${JSON.stringify(s.strayStdout().slice(0, 3))})`)
    expect(!s.exited(), '[1] the server is still running')
  } finally {
    await s?.close()
  }
}

// ── 2. a last line with no newline after it ─────────────────────────────────────────────
{
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dna-mcp326-eof-')))
  made.push(dir)
  const init = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 't', version: '0' } } })
  const initialized = JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} })
  const resolve = JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'dna_resolve', arguments: { value: '#111111' } } })
  const list = JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/list' })
  /** Pipe `input` to `dna mcp` in `chunks` writes, end stdin, wait for the exit. */
  const run = (chunks) => new Promise((done) => {
    const child = spawn(process.execPath, [DNA_BIN, 'mcp', `--cwd=${dir}`], { cwd: dir, stdio: ['pipe', 'pipe', 'pipe'] })
    let out = '', err = ''
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8') // a character split across chunks stays whole
    child.stdout.on('data', (d) => { out += d })
    child.stderr.on('data', (d) => { err += d })
    child.stdin.on('error', () => {})
    const timer = setTimeout(() => { child.kill('SIGKILL'); done({ hung: true, out, err }) }, SERVER_MS)
    child.on('exit', (code) => { clearTimeout(timer); done({ code, out, err, ids: out.split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l).id } catch { return 'not-json' } }) }) })
    ;(async () => { for (const c of chunks) { child.stdin.write(c); await sleep(30) } child.stdin.end() })()
  })

  const cut = await run([`${init}\n${initialized}\n${resolve}\n`, list])
  expect(!cut.hung && cut.code === 1, `[2] a last request without a newline: exit 1 (got ${cut.hung ? 'no exit' : cut.code})`)
  expect(JSON.stringify(cut.ids) === '[1,2]', `[2] …the requests before it are answered, the cut one is not (answered ids ${JSON.stringify(cut.ids)})`)
  const lines = cut.err.split('\n').filter(Boolean)
  expect(lines.length === 1 && lines[0] === unterminatedLine({ bytes: Buffer.byteLength(list), start: list.slice(0, 60) }), `[2] …named on stderr in one line, with its size and start (got ${JSON.stringify(cut.err)})`)

  // split across writes, mid-line: still the one tail after the last newline
  const split = await run([`${init}\n${initialized}\n{"jsonrpc":"2.0",`, '"id":3,"method":"tools/list"}'])
  expect(!split.hung && split.code === 1 && JSON.stringify(split.ids) === '[1]' && split.err.includes(`${Buffer.byteLength(list)} byte(s) after the last newline`), `[2] a last line written in two pieces is one unterminated line (exit ${split.code}, ids ${JSON.stringify(split.ids)}, stderr ${JSON.stringify(split.err)})`)

  const whole = await run([`${init}\n${initialized}\n${list}\n`])
  expect(!whole.hung && whole.code === 0 && JSON.stringify(whole.ids) === '[1,3]' && whole.err === '', `[2] the same requests with the newline: both answered, exit 0, nothing on stderr (exit ${whole.code}, ids ${JSON.stringify(whole.ids)}, stderr ${JSON.stringify(whole.err)})`)

  const blank = await run([`${init}\n${initialized}\n${list}\n \t\r`])
  expect(!blank.hung && blank.code === 0 && JSON.stringify(blank.ids) === '[1,3]' && blank.err === '', `[2] a tail of only whitespace is not a request: exit 0, nothing on stderr (exit ${blank.code}, stderr ${JSON.stringify(blank.err)})`)

  // the tracker alone: only the text after the last newline counts, at most 60 characters shown
  const fake = new EventEmitter()
  const tail = trackUnterminatedLine(fake)
  fake.emit('data', Buffer.from('{"a":1}\n{"b":'))
  fake.emit('data', Buffer.from('2}\n'))
  expect(tail() === null, '[2] tracker: a line finished in a later chunk leaves no tail')
  fake.emit('data', Buffer.from('é'.repeat(100)))
  const t = tail()
  expect(t && t.bytes === 200 && t.start === 'é'.repeat(60), `[2] tracker: the tail's bytes counted, its start cut at 60 characters (got ${JSON.stringify(t)})`)
}

for (const dir of made) fs.rmSync(dir, { recursive: true, force: true })
if (failures) { console.log(`\n✗ mcp-overlap: ${failures} failure(s)`); process.exit(1) }
console.log('\n✓ mcp-overlap: all checks passed')
process.exit(0)
