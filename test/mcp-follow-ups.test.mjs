#!/usr/bin/env node
/**
 * Issue #278 — `dna mcp` follow-ups. Each section is one item of the issue, on the REAL
 * server over a real stdio transport wherever the item is about the process (every call
 * has its own deadline, and the script has one for the whole run, so a regression fails
 * here rather than hanging the suite):
 *
 *   1. a failed write of the PROJECT's own (ENOSPC, an EPIPE from its own pipe) is reported
 *      and survived — only the protocol streams' failure is fatal;
 *   2. reports are keyed on where an error is thrown, not its message, and capped in all:
 *      `throw new Error('x' + n++)` every 5 ms, and errors with a new stack every time,
 *      cannot write megabytes;
 *   3. stdout carries protocol messages only: `console.log` / `console.info` /
 *      `process.stdout.write` from a theme config's top level, from a theme section
 *      function (#277) and from a timer go to stderr, on every tool;
 *   4. `dna_start_preview` with `force` returns the diff `dna start --force` prints;
 *   6. a cycle fixed in the helper is seen without touching the config; one call gets one
 *      verdict however far apart its model builds are;
 *   7. stdout failing prints one line on stderr before the server exits 1;
 *   9. two calls that arrive together evaluate the config once;
 *  10. a request line over the transport's 10 MB limit: one named stderr line, exit 1;
 *  11. `dna_start_preview`'s description says it can be slow;
 *  #287 notes: a non-string root uri and a root that is not a directory are named; a bare
 *      absolute path root is used.
 * Item 8 (a client that never answers `roots/list`) is covered by mcp-roots-wait.test.mjs;
 * item 5 by start-full-lists.test.mjs.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { startSession, sleep } from './fixtures/mcp-stdio-session.mjs'
import { installLastResortGuard, REPORT_FIRST, REPORT_CEILING } from '../mcp/server.mjs'
import { startToolGroup } from '../mcp/tools/start-tools.mjs'
import * as sdkStdio from '@modelcontextprotocol/sdk/shared/stdio.js'

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const DNA_BIN = path.join(PKG, 'bin', 'dna.mjs')
let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
console.log('\nmcp-follow-ups (issue #278) — dna mcp: fatal rule, report ceiling, a clean protocol stream, the preview diff, transport limit')

// The whole script's deadline: a hang anywhere is a named failure, not a stuck suite.
const DEADLINE_MS = 100_000
setTimeout(() => { console.log(`  ✗ mcp-follow-ups did not finish within ${DEADLINE_MS / 1000} s`); process.exit(1) }, DEADLINE_MS).unref()
const CALL_MS = 20_000 // per tool call

const made = []
function project(tag, files = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `dna-mcp278-${tag}-`)))
  made.push(dir)
  fs.mkdirSync(path.join(dir, 'styles'))
  fs.writeFileSync(path.join(dir, 'styles', 'app.css'), ':root { --ink: #111111; }\n.a { color: var(--ink); font-size: 40px; }\n')
  fs.writeFileSync(path.join(dir, 'ds-lint.config.json'), JSON.stringify({ includePaths: ['styles'], tokenSources: ['styles/app.css', 'tailwind.config.*'] }))
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true })
    fs.writeFileSync(path.join(dir, rel), text)
  }
  return dir
}
const THEME = `export default { theme: { fontSize: { display: '40px' } } }\n`
const reported = (err) => (err.match(/reported, not fatal; the server is still running/g) || []).length

/** `dna mcp` with raw pipes, for the items about the streams themselves. */
function rawServer(dir) {
  const child = spawn(process.execPath, [DNA_BIN, 'mcp', `--cwd=${dir}`], { cwd: dir, stdio: ['pipe', 'pipe', 'pipe'] })
  let out = '', err = '', exited = null
  child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8') // a character split across chunks stays whole
  child.stdout.on('data', (d) => { out += d })
  child.stderr.on('data', (d) => { err += d })
  child.stdin.on('error', () => {})
  const exit = new Promise((resolve) => child.on('exit', (code, signal) => { exited = { code, signal }; resolve(exited) }))
  const send = (m) => child.stdin.write(typeof m === 'string' ? m : JSON.stringify(m) + '\n')
  send({ jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 't', version: '0' } } })
  send({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} })
  const answered = async (id, ms) => {
    const t0 = Date.now()
    while (Date.now() - t0 < ms) {
      if (out.split('\n').some((l) => { try { return JSON.parse(l).id === id } catch { return false } })) return true
      if (exited) return false
      await sleep(25)
    }
    return false
  }
  const exitWithin = (ms) => Promise.race([exit, sleep(ms).then(() => null)])
  return { child, send, answered, exitWithin, out: () => out, err: () => err, exited: () => exited, kill: () => { if (!exited) child.kill('SIGKILL') } }
}

try {
  // ── 1. a failed write of the project's own is not fatal ─────────────────────────
  for (const [kind, code] of [['ENOSPC on a write', 'ENOSPC'], ['EPIPE from a pipe of its own', 'EPIPE']]) {
    const dir = project(`write-${code}`, { 'tailwind.config.mjs': `setTimeout(() => { throw Object.assign(new Error('${code}: from the project, write'), { code: '${code}', syscall: 'write' }) }, 20)\n${THEME}` })
    const s = await startSession(dir)
    try {
      const first = await s.call('dna_resolve', { cwd: dir, value: '40px' }, CALL_MS)
      await sleep(400)
      expect(first.payload && s.exited() === null, `[1: ${kind}] the server survives a failed write of the project's own (exited: ${JSON.stringify(s.exited())})`)
      expect(new RegExp(`dna mcp: uncaught exception — reported, not fatal; the server is still running:\\nError: ${code}: from the project`).test(s.stderr()), `[1: ${kind}] ...and reports it as not fatal (stderr: ${s.stderr().split('\n')[0]})`)
      const next = await s.call('dna_resolve', { cwd: dir, value: '40px' }, CALL_MS)
      expect(!!next.payload, `[1: ${kind}] ...and answers the next call (got ${JSON.stringify(next).slice(0, 120)})`)
    } finally { await s.close() }
  }

  // ── 2. reports: one error is one error whatever its message; a ceiling in all ─────
  {
    const dir = project('counter', { 'tailwind.config.mjs': `let n = 0\nsetInterval(() => { throw new Error('x' + n++) }, 5)\n${THEME}` })
    const s = await startSession(dir)
    try {
      await s.call('dna_resolve', { cwd: dir, value: '40px' }, CALL_MS)
      await sleep(2500)
      const err = s.stderr()
      expect(reported(err) === REPORT_FIRST && /the same uncaught exception keeps occurring — from here it is counted/.test(err), `[2: a new message each time] ~500 throws from one place: ${REPORT_FIRST} printed in full, then counted (got ${reported(err)} full report(s))`)
      expect(err.length < 8000 && s.exited() === null, `[2: a new message each time] ...stderr stays small (${err.length} bytes; 0.2.21 wrote ~50 KB a second) and the server is alive`)
    } finally { await s.close() }
  }
  {
    // a new stack every time (a fresh `sourceURL` per eval): the per-error limit cannot
    // group these; the ceiling holds anyway
    const dir = project('fresh-stacks', { 'tailwind.config.mjs': `let n = 0\nsetInterval(() => { eval('throw new Error("fresh " + n)\\n//# sourceURL=fresh-' + n++ + '.js') }, 5)\n${THEME}` })
    const s = await startSession(dir)
    try {
      await s.call('dna_resolve', { cwd: dir, value: '40px' }, CALL_MS)
      await sleep(2500)
      const err = s.stderr()
      expect(reported(err) <= REPORT_CEILING && reported(err) > 0 && err.length < 12000 && s.exited() === null, `[2: a new stack each time] at most ${REPORT_CEILING} report lines per window, whatever the errors (got ${reported(err)}, ${err.length} bytes)`)
    } finally { await s.close() }
  }
  {
    // the ceiling's closing line, in-process with a short window
    const lines = []
    const off = installLastResortGuard({ report: (l) => lines.push(l), exit: () => {}, streams: [], windowMs: 150 })
    try {
      for (let i = 0; i < 40; i++) process.emit('uncaughtException', new Error(`distinct ${i}`, { cause: i }))
      const fullBefore = lines.length
      for (let i = 0; i < 25; i++) { const e = new Error('with no frames'); e.stack = `Error: unique text ${i}`; process.emit('uncaughtException', e) }
      expect(fullBefore === REPORT_FIRST + 1 && lines.length === REPORT_CEILING, `[2: in-process] 40 errors from one line with 40 messages: ${REPORT_FIRST} in full + the "keeps occurring" line; 25 with unique text and no frames fill the ceiling of ${REPORT_CEILING} and no more (got ${fullBefore}, then ${lines.length})`)
      await sleep(250)
      const closing = lines.slice(REPORT_CEILING).filter((l) => /were not printed/.test(l))
      expect(closing.length === 1 && /^dna mcp: 19 more error report line\(s\) were not printed in the last 0\.15 s — at most 10 are printed per 0\.15 s, whatever the errors$/.test(closing[0]), `[2: in-process] when the window closes, one line says how many were not printed (got ${JSON.stringify(lines.slice(REPORT_CEILING))})`)
    } finally { off() }
  }

  // ── 3. stdout carries protocol messages only ────────────────────────────────────
  {
    const sources = {
      'a config\'s top level': { 'tailwind.config.mjs': `console.log('MARK-TOP')\nconsole.info('MARK-TOP-INFO')\nprocess.stdout.write('MARK-TOP-RAW\\n')\n${THEME}` },
      'a theme section function': { 'tailwind.config.mjs': `export default { presets: [], theme: { spacing: () => { console.log('MARK-SECTION'); return { gutter: '40px' } } } }\n` },
      'a timer the config starts': { 'tailwind.config.mjs': `setTimeout(() => { console.log('MARK-TIMER'); process.stdout.write('MARK-TIMER-RAW\\n') }, 100)\n${THEME}` },
    }
    const calls = (dir) => [['dna_resolve', { cwd: dir, value: '40px' }], ['dna_start_preview', { cwd: dir }], ['dna_doctor', { cwd: dir }], ['dna_check', { cwd: dir, audit: true, only: ['lint'] }]]
    for (const [where, files] of Object.entries(sources)) {
      for (const [tool, args] of calls(project('stdout', files))) {
        const dir = args.cwd
        const s = await startSession(dir)
        try {
          const r = await s.call(tool, args, CALL_MS)
          await sleep(300) // the timer
          const marks = Object.values(files).join('').match(/MARK-[A-Z-]+/g)
          expect(!!r.payload && s.strayStdout().length === 0, `[3: ${where} / ${tool}] every stdout line is a protocol message (stray: ${JSON.stringify(s.strayStdout())})`)
          expect(marks.every((m) => s.stderr().includes(m)), `[3: ${where} / ${tool}] ...and what the project printed is on stderr, not lost (${marks.filter((m) => !s.stderr().includes(m)).join(', ') || 'all there'})`)
        } finally { await s.close() }
      }
    }
  }

  // ── 4. the preview of --force carries the diff --force prints ───────────────────
  {
    const dir = project('force-diff')
    fs.writeFileSync(path.join(dir, 'styles', 'app.css'), ':root { --ink: #111111; --paper: #fafafa; }\n.a { color: var(--ink); background: var(--paper); }\n')
    const start = spawnSync(process.execPath, [DNA_BIN, 'start'], { cwd: dir, encoding: 'utf8', timeout: CALL_MS })
    fs.writeFileSync(path.join(dir, 'styles', 'app.css'), ':root { --ink: #222222; --accent: #ff0000; }\n.a { color: var(--ink); background: var(--accent); }\n')
    const s = await startSession(dir)
    let preview, plain
    try {
      preview = await s.call('dna_start_preview', { cwd: dir, force: true }, CALL_MS)
      plain = await s.call('dna_start_preview', { cwd: dir }, CALL_MS)
    } finally { await s.close() }
    const fd = preview.payload?.forceDiff
    const force = spawnSync(process.execPath, [DNA_BIN, 'start', '--force'], { cwd: dir, encoding: 'utf8', timeout: CALL_MS })
    const printed = force.stdout.split('\n')
    const at = fd?.lines?.length ? printed.indexOf(fd.lines[0]) : -1
    expect(start.status === 0 && fd && Array.isArray(fd.lines) && fd.lines.length > 1 && fd.diff?.changed === true, `[4] dna_start_preview { force: true } over an identity carries forceDiff { lines, diff } (got ${JSON.stringify(fd ?? preview).slice(0, 200)})`)
    expect(at >= 0 && fd.lines.every((l, i) => printed[at + i] === l), `[4] ...its lines are exactly the diff \`dna start --force\` then prints, in order (first unmatched: ${JSON.stringify(fd?.lines?.find((l, i) => printed[at + i] !== l) ?? null)})`)
    expect(/paper/.test(fd?.lines?.join('\n') ?? '') && JSON.stringify(fd?.diff ?? {}).includes('"paper"'), '[4] ...and it names what --force would remove (paper), as text and as data')
    expect(plain.payload?.status === 'no-op' && !('forceDiff' in (plain.payload ?? {})), '[4] without force the preview is the no-op, with no forceDiff')
    // More rows than the CLI's 8-row cap: the preview carries them all, exactly as
    // `dna start --force --all` prints them, with no "… and N more" line.
    const many = project('force-diff-many')
    const decl = (n, hex) => Array.from({ length: n }, (_, i) => `--c${String(i + 1).padStart(2, '0')}: #${hex}${String(i + 10).padStart(2, '0')};`).join(' ')
    const use = (n) => Array.from({ length: n }, (_, i) => `.u${i} { color: var(--c${String(i + 1).padStart(2, '0')}); }`).join('\n')
    fs.writeFileSync(path.join(many, 'styles', 'app.css'), `:root { ${decl(12, '1111')} }\n${use(12)}\n`)
    spawnSync(process.execPath, [DNA_BIN, 'start'], { cwd: many, encoding: 'utf8', timeout: CALL_MS })
    fs.writeFileSync(path.join(many, 'styles', 'app.css'), `:root { ${decl(12, '2222')} }\n${use(12)}\n`)
    const s3 = await startSession(many)
    let manyFd
    try { manyFd = (await s3.call('dna_start_preview', { cwd: many, force: true }, CALL_MS)).payload?.forceDiff } finally { await s3.close() }
    const allRun = spawnSync(process.execPath, [DNA_BIN, 'start', '--force', '--all'], { cwd: many, encoding: 'utf8', timeout: CALL_MS }).stdout.split('\n')
    const from = manyFd?.lines?.length ? allRun.indexOf(manyFd.lines[0]) : -1
    const changedRows = (manyFd?.lines ?? []).filter((l) => /^ {6}~ /.test(l)).length
    expect(changedRows > 8 && !(manyFd?.lines ?? []).some((l) => /… and \d+ more/.test(l)), `[4] more than 8 changed rows: forceDiff lists every one, with no "… and N more" line (got ${changedRows} row(s): ${JSON.stringify((manyFd?.lines ?? []).filter((l) => /more/.test(l)))})`)
    expect(from >= 0 && manyFd.lines.every((l, i) => allRun[from + i] === l) && /^\s*$|^  [^ ]/.test(allRun[from + manyFd.lines.length] ?? ''), `[4] ...and equals the block \`dna start --force --all\` prints (first unmatched: ${JSON.stringify(manyFd?.lines?.find((l, i) => allRun[from + i] !== l) ?? null)})`)
    const fresh = project('force-diff-none')
    const s2 = await startSession(fresh)
    try {
      const r = await s2.call('dna_start_preview', { cwd: fresh, force: true }, CALL_MS)
      expect(r.payload?.status === 'draft' && !('forceDiff' in r.payload), '[4] force with no identity on disk: a draft, and no forceDiff (nothing would be replaced)')
    } finally { await s2.close() }
  }

  // ── 6. a fixed helper is seen; one verdict per call ─────────────────────────────
  {
    const JS_CONFIG = ['tailwind', 'config', 'js'].join('.')
    const dir = project('cycle-fixed', { 'package.json': JSON.stringify({ type: 'commonjs' }), [JS_CONFIG]: `import { size } from './helper.mjs'\nexport default { theme: { fontSize: { display: size } } }\n`, 'helper.mjs': `import './${JS_CONFIG}'\nexport const size = '40px'\n` })
    const s = await startSession(dir)
    try {
      const before = await s.call('dna_resolve', { cwd: dir, value: '40px' }, CALL_MS)
      expect(/an import cycle/.test(before.payload?.configLoad?.[0]?.detail ?? ''), `[6] a helper that imports the config back: the cycle is named (got ${JSON.stringify(before.payload?.configLoad ?? before).slice(0, 160)})`)
      fs.writeFileSync(path.join(dir, 'helper.mjs'), `export const size = '40px'\n`)
      await sleep(1200) // past FAILED_RETRY_MS
      const after = await s.call('dna_resolve', { cwd: dir, value: '40px' }, CALL_MS)
      expect(after.payload && !after.payload.configLoad, `[6] the helper fixed, the config untouched: the next call loads the config (got ${JSON.stringify(after.payload?.configLoad ?? after).slice(0, 160)})`)
    } finally { await s.close() }
  }
  {
    // A config that fails on its first evaluation only, and a dna_check whose two model
    // builds (lint, then cn after a cn() module that takes 1.3 s to load) are more than
    // FAILED_RETRY_MS apart: both steps must say the same thing.
    const dir = project('one-verdict', {
      'tailwind.config.mjs': `if (!globalThis.__dnaFirst) { globalThis.__dnaFirst = true; throw new Error('first evaluation fails') }\n${THEME}`,
      'lib/cn.mjs': `await new Promise((r) => setTimeout(r, 1300))\nexport const cn = (...c) => c.filter(Boolean).join(' ')\n`,
    })
    fs.writeFileSync(path.join(dir, 'ds-lint.config.json'), JSON.stringify({ includePaths: ['styles'], tokenSources: ['styles/app.css', 'tailwind.config.*'], cn: { module: 'lib/cn.mjs' } }))
    const s = await startSession(dir)
    try {
      const r = await s.call('dna_check', { cwd: dir, audit: true, only: ['lint', 'cn'] }, CALL_MS)
      const lint = r.payload?.skipped?.configLoad?.[0]?.detail ?? null
      const cn = r.payload?.steps?.cn?.configLoad?.[0]?.detail ?? null
      expect(/first evaluation fails/.test(lint ?? '') && /first evaluation fails/.test(cn ?? ''), `[6] one call, two model builds 1.3 s apart: both report the same load error — never "unread" in one step and loaded in the next (lint: ${lint ? 'error' : 'LOADED'}, cn: ${cn ? 'error' : 'LOADED'})`)
      await sleep(1100)
      const later = await s.call('dna_check', { cwd: dir, audit: true, only: ['lint'] }, CALL_MS)
      expect(later.payload && !later.payload.skipped?.configLoad, '[6] ...and a LATER call retries it, and it loads')
    } finally { await s.close() }
  }

  // ── 7. stdout failing ───────────────────────────────────────────────────────────
  {
    const dir = project('stdout-gone')
    const srv = rawServer(dir)
    try {
      await srv.answered(0, CALL_MS)
      srv.child.stdout.destroy() // the client stops reading; stdin stays open
      srv.send({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'dna_resolve', arguments: { cwd: dir, value: '40px' } } })
      const exit = await srv.exitWithin(10_000)
      expect(exit?.code === 1, `[7] the server exits 1 once stdout fails (got ${JSON.stringify(exit)})`)
      expect(/^dna mcp: the protocol stream \(stdout\) failed \(EPIPE\) — the client has stopped reading; the server is exiting$/m.test(srv.err()), `[7] ...after one line on stderr saying so (stderr: ${JSON.stringify(srv.err())})`)
    } finally { srv.kill() }
  }

  // ── 9. two calls together, one evaluation ───────────────────────────────────────
  {
    const dir = project('together', { 'tailwind.config.mjs': `console.error('EVALUATED-ONCE?')\nawait new Promise((r) => setTimeout(r, 500))\n${THEME}` })
    const s = await startSession(dir)
    try {
      const [a, b] = await Promise.all([s.call('dna_resolve', { cwd: dir, value: '40px' }, CALL_MS), s.call('dna_resolve', { cwd: dir, value: '40px' }, CALL_MS)])
      const n = (s.stderr().match(/EVALUATED-ONCE\?/g) || []).length
      expect(a.payload && b.payload && n === 1, `[9] two calls that arrive together: both answered, the config evaluated once (got ${n})`)
    } finally { await s.close() }
  }

  // ── 10. a request over the transport's limit ────────────────────────────────────
  {
    const dir = project('too-big')
    const srv = rawServer(dir)
    try {
      await srv.answered(0, CALL_MS)
      srv.send('this line is not JSON\n')
      srv.send({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'dna_resolve', arguments: { cwd: dir, value: `${'1'.repeat(1024 * 1024)}px` } } })
      expect(await srv.answered(1, CALL_MS) && srv.exited() === null, '[10] (control) a line that is not JSON, then a 1 MB request: answered, the server running')
      srv.send({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'dna_resolve', arguments: { cwd: dir, value: 'x'.repeat(11 * 1024 * 1024) } } })
      // The cap exists from SDK 1.30.0 (10 MB); the dependency range starts at 1.29.0,
      // which has none and simply answers the line.
      const cap = sdkStdio.STDIO_DEFAULT_MAX_BUFFER_SIZE
      if (cap === undefined) {
        expect(await srv.answered(2, CALL_MS) && srv.exited() === null, '[10] this SDK has no read limit: an 11 MB request line is answered, and the server runs on')
      } else {
        const exit = await srv.exitWithin(15_000)
        expect(exit && exit.code !== 0 && exit.code != null, `[10] an 11 MB request line, stdin still open: the server exits non-zero (got ${JSON.stringify(exit)})`)
        const lines = srv.err().split('\n').filter((l) => /^dna mcp: /.test(l))
        expect(lines.length === 1 && lines[0] === `dna mcp: a request exceeded the stdio transport's limit (ReadBuffer exceeded maximum size of ${cap} bytes) — the transport has stopped reading, so neither that request nor any after it can be answered; the server is exiting`, `[10] ...after one stderr line naming the limit (got ${JSON.stringify(srv.err().slice(0, 400))})`)
      }
    } finally { srv.kill() }
  }

  // ── 11. the preview says it can be slow ─────────────────────────────────────────
  {
    const described = {}
    startToolGroup.register({ tool: (name, description) => { described[name] = description } }, async () => ({ root: process.cwd() }))
    expect(/can take a minute or more on a large project/.test(described.dna_start_preview ?? ''), '[11] dna_start_preview\'s description says the call can take a minute or more')
    expect(/`forceDiff`/.test(described.dna_start_preview ?? ''), '[4] ...and documents `forceDiff`')
  }

  // ── #287 notes: roots the client gives ──────────────────────────────────────────
  {
    const serverDir = project('roots-server')
    const target = project('roots-target')
    spawnSync(process.execPath, [DNA_BIN, 'start'], { cwd: target, encoding: 'utf8', timeout: CALL_MS })
    const ask = async (roots) => {
      const s = await startSession(serverDir, { explicitCwd: false, capabilities: { roots: {} }, onServerRequest: () => ({ roots }) })
      try { return await s.call('dna_resolve', { value: '#111111' }, CALL_MS) } finally { await s.close() }
    }
    const numeric = await ask([{ uri: 42 }])
    expect(/because the client's first workspace root has a uri that is not a string \(42\)/.test(numeric.notices?.[0] ?? ''), `[#287] a root whose uri is a number is named as such, not as "no uri" (got ${JSON.stringify(numeric.notices)})`)
    const missing = path.join(target, 'not-here')
    const gone = await ask([{ uri: pathToFileURL(missing).href }])
    expect(!!gone.payload && (gone.notices?.[0] ?? '').includes(`names ${missing}, which is not a directory on this machine`) && (gone.notices?.[0] ?? '').includes(`this ran on ${serverDir}`), `[#287] a file:// root for a directory that does not exist: the server's directory is used and the notice names the missing one (got ${JSON.stringify(gone.notices)})`)
    const bare = await ask([{ uri: target }])
    expect(bare.payload?.status === 'resolved' && !bare.notices?.length, `[#287] a bare absolute path root is used as that directory, with no notice (got ${JSON.stringify(bare.payload?.status ?? bare)})`)
  }
} catch (e) {
  failures++
  console.log(`  ✗ the test itself threw: ${e?.stack || e}`)
} finally {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true })
}

if (failures) { console.log(`\n✗ mcp-follow-ups: ${failures} check(s) failed`); process.exit(1) }
console.log('\n✓ mcp-follow-ups: all checks passed')
process.exit(0)
