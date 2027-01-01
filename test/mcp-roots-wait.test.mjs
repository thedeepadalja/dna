#!/usr/bin/env node
/**
 * Issue #287 — a tool call must not wait out the SDK's 60 s request timeout because the
 * MCP client does not answer `roots/list`, and must not quietly report on the wrong project
 * when it did not.
 *
 * `resolveCwd()` used to ask the client for its workspace roots on the first call
 * whatever the client had declared; a client that declared no `roots` capability (or did,
 * and never replied) held the call for the SDK default of 60 s before the server fell back
 * to its own working directory. Now:
 *   A. a client that did not declare `roots` is never asked, and is answered at once from
 *      the server's working directory, with nothing added to the result;
 *   B. a client that declares `roots` and answers has its FIRST root used — asked once per
 *      session, not once per call;
 *   C. a client that declares `roots` and never answers is waited for at most
 *      ROOTS_TIMEOUT_MS, once; the fallback is the server's working directory, and every
 *      result produced on it says so (one extra text item naming the directory);
 *   D. an explicit `cwd` tool argument — on each of the six tools — and the `--cwd` option
 *      send no `roots/list` at all, and the directory they name is the one used;
 *   E. `notifications/roots/list_changed` drops the kept answer — a changed root is seen,
 *      and so is a client that was silent before and answers now;
 *   F. a client that answers with an error falls back at once, noted, and is not re-asked;
 *   G. a LATE answer is not thrown away: the call that gave up falls back and returns, the
 *      request stays outstanding (never sent twice), and when the answer comes the next
 *      call uses the real root, without the notice;
 *   J. the notice says what happened, per cause: an error answer (F), no roots, a first
 *      root that is not a local file path (https, a file URI on another host, no uri), a
 *      reply that is not a list; a late answer that is itself an error replaces the cause;
 *   K. roots that change while a call is waiting: that call returns the new root;
 *   I. calls that arrive together while the request is outstanding share it: one request;
 *   H. a late answer to a request asked BEFORE a roots/list_changed does not overwrite the
 *      newer root.
 *
 * The REAL server over a real stdio transport (the SDK's request timeout belongs to the
 * server process), with a scripted client on the other end. Timing limits are deliberately
 * loose — the bug is a 60 s wait, the fix a few ms to ~3 s; nothing here depends on a
 * machine being fast, only on it not being several times slower than the fix's own timeout.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { startSession, sleep } from './fixtures/mcp-stdio-session.mjs'
import { ROOTS_TIMEOUT_MS } from '../mcp/server.mjs'
import { runStart } from '../core/index.mjs'

let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
console.log('\nmcp-roots-wait (issue #287) — a client that does not answer roots/list does not stall a tool call, or hide that it did not')

const made = []
// Each project declares one custom property whose NAME says which project the server read.
const project = (tag) => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `dna-mcproots-${tag}-`)))
  made.push(dir)
  fs.mkdirSync(path.join(dir, 'styles'))
  fs.writeFileSync(path.join(dir, 'styles', 'app.css'), `:root { --${tag}-ink: #111111; }\n.a { color: var(--${tag}-ink); padding: 16px; }\n`)
  return dir
}
const serverDir = project('serverdir')
const rootA = project('rootone')
const rootB = project('roottwo')
const otherDir = project('otherdir')

// A call that outlives this is reported as a timeout, never waited out for 60 s.
const CALL_LIMIT_MS = 25_000
// "Well under 2 s" in the issue; 5 s leaves a slow CI runner room and still sits 12x below 60 s.
const PROMPT_MS = 5_000
// The silent-client call: the short wait plus room — but far below what a ROOTS_TIMEOUT_MS of 20 s
// (or the SDK's 60 s) would give, so a raised limit fails here.
const SLOW_MS = 8_000
// The notice, spelled out per cause — written here, not imported, so a swapped message fails.
const SECS = ROOTS_TIMEOUT_MS / 1000
const tail = 'That may not be the project meant. Pass `cwd` or start the server with --cwd to name it.'
const notice = (dir, why) => `dna mcp: this ran on ${dir}, the server's working directory, because ${why}. ${tail}`
const WHY = {
  noAnswer: `the client declared workspace roots but did not answer the roots request within ${SECS} s`,
  error: 'the client answered the roots request with an error (-32601: Method not found)',
  empty: 'the client reported no workspace roots',
  https: "the client's first workspace root (https://example.com/ws) is not a local file path",
  remote: "the client's first workspace root (file://remote-host/ws) is not a local file path",
}

const file = (dir) => ({ uri: 'file://' + dir, name: path.basename(dir) })
const saw = (r) => ['serverdir', 'rootone', 'roottwo', 'otherdir'].filter((t) => JSON.stringify(r).includes(`${t}-ink`))
const rootsRequests = (s) => s.serverRequests.filter((m) => m.method === 'roots/list').length
async function timed(session, args = {}, tool = 'dna_start_preview') {
  const t = Date.now()
  const r = await session.call(tool, args, CALL_LIMIT_MS)
  const ms = Date.now() - t
  return { r, ms, saw: saw(r), notice: (r.notices?.length ?? 0) > 0, notices: r.notices ?? [] }
}
// a server with no --cwd: its working directory is `serverDir`
const open = (opts) => startSession(serverDir, { explicitCwd: false, ...opts })

try {
  // ── A. no `roots` capability ──
  {
    const s = await open({ capabilities: {}, onServerRequest: () => undefined })
    try {
      const a = await timed(s)
      expect(a.saw.join() === 'serverdir', `[A] no roots capability: answered from the server's working directory (saw ${a.saw.join() || JSON.stringify(a.r).slice(0, 120)})`)
      expect(a.ms < PROMPT_MS, `[A] ...in ${a.ms} ms, not the SDK's 60 s (limit ${PROMPT_MS} ms)`)
      expect(rootsRequests(s) === 0, `[A] ...and no roots/list request was sent (${rootsRequests(s)})`)
      expect(!a.notice && a.notices.length === 0, '[A] ...and the result carries no extra text item')
    } finally { await s.close() }
  }

  // ── B. declares `roots`, answers ──
  {
    const s = await open({ capabilities: { roots: {} }, onServerRequest: (m) => m.method === 'roots/list' ? { roots: [file(rootA), file(rootB)] } : undefined })
    try {
      const a = await timed(s)
      expect(a.saw.join() === 'rootone', `[B] roots answered: the FIRST root is used (saw ${a.saw.join() || JSON.stringify(a.r).slice(0, 120)})`)
      expect(a.ms < PROMPT_MS && a.notices.length === 0, `[B] ...in ${a.ms} ms, no extra text item`)
      const b = await timed(s)
      expect(b.saw.join() === 'rootone' && rootsRequests(s) === 1, `[B] second call: same root, still ONE roots/list request (${rootsRequests(s)}) — once per session`)
    } finally { await s.close() }
  }

  // ── C. declares `roots`, never answers ──
  {
    const s = await open({ capabilities: { roots: {} }, onServerRequest: () => undefined })
    try {
      const a = await timed(s)
      expect(a.saw.join() === 'serverdir', `[C] roots never answered: falls back to the server's working directory (saw ${a.saw.join() || JSON.stringify(a.r).slice(0, 120)})`)
      expect(a.ms < SLOW_MS, `[C] ...in ${a.ms} ms: not blocked beyond the short limit (allowed ${SLOW_MS} ms; ROOTS_TIMEOUT_MS is ${ROOTS_TIMEOUT_MS})`)
      expect(a.notices.length === 1 && a.notices[0] === notice(serverDir, WHY.noAnswer), `[C] ...and the result says so, naming the directory and the cause (got ${JSON.stringify(a.notices)})`)
      expect(rootsRequests(s) === 1, `[C] one roots/list request was made (${rootsRequests(s)})`)
      const b = await timed(s)
      expect(b.saw.join() === 'serverdir' && b.ms < PROMPT_MS && rootsRequests(s) === 1, `[C] second call: ${b.ms} ms, no new roots/list request (${rootsRequests(s)}) while the first is outstanding`)
      expect(b.notice, '[C] ...and it is still noted: the fallback is still the directory in use')
    } finally { await s.close() }
  }

  // ── D. an explicit cwd never asks — on each of the six tools ──
  {
    // A project the tools can tell from a bare directory: an identity, one component.
    fs.mkdirSync(path.join(otherDir, 'src'))
    fs.writeFileSync(path.join(otherDir, 'src', 'Btn.tsx'), 'export function Btn() { return <button className="a">x</button> }\n')
    const log = console.log; console.log = () => {}
    try { await runStart({ yes: true, root: otherDir }) } finally { console.log = log }
    const cfgPath = path.join(otherDir, 'ds-lint.config.json')
    fs.writeFileSync(cfgPath, JSON.stringify({ ...JSON.parse(fs.readFileSync(cfgPath, 'utf8')), inventory: { dirs: ['src'] } }))
    const TOOLS = [
      ['dna_check', {}, (j) => j.includes('"status":"pass"')],
      ['dna_doctor', {}, (j) => j.includes('"id":"identity","status":"ok"')],
      ['dna_inventory', {}, (j) => j.includes('Btn')],
      ['dna_resolve', { value: '#111111' }, (j) => j.includes('otherdir-ink')],
      ['dna_similar', {}, (j) => j.includes('"mode"')],
      ['dna_start_preview', {}, (j) => j.includes('identity already exists')],
    ]
    const s = await open({ capabilities: { roots: {} }, onServerRequest: () => undefined })
    try {
      for (const [tool, args, usedOther] of TOOLS) {
        const a = await timed(s, { ...args, cwd: otherDir }, tool)
        expect(usedOther(JSON.stringify(a.r)) && a.ms < PROMPT_MS && rootsRequests(s) === 0 && a.notices.length === 0, `[D] ${tool}: the cwd argument's directory is used, in ${a.ms} ms, no roots/list request (${rootsRequests(s)}), no extra text item`)
      }
    } finally { await s.close() }
    const f = await startSession(rootA, { explicitCwd: true, processCwd: serverDir, capabilities: { roots: {} }, onServerRequest: () => undefined })
    try {
      const a = await timed(f)
      expect(a.saw.join() === 'rootone' && a.ms < PROMPT_MS && rootsRequests(f) === 0 && a.notices.length === 0, `[D] --cwd option is used, no roots/list request, no extra text item (saw ${a.saw.join()}, ${a.ms} ms, ${rootsRequests(f)} request(s))`)
    } finally { await f.close() }
  }

  // ── E. roots/list_changed drops the kept answer ──
  {
    let answer = { roots: [file(rootA)] }
    const s = await open({ capabilities: { roots: { listChanged: true } }, onServerRequest: (m) => m.method === 'roots/list' ? answer : undefined })
    try {
      expect((await timed(s)).saw.join() === 'rootone', '[E] first root is rootone')
      answer = { roots: [file(rootB)] }
      expect((await timed(s)).saw.join() === 'rootone' && rootsRequests(s) === 1, '[E] no notification yet: the kept answer is used, nothing re-asked')
      s.notify('notifications/roots/list_changed')
      const c = await timed(s)
      expect(c.saw.join() === 'roottwo' && rootsRequests(s) === 2, `[E] after roots/list_changed: the new root is used (saw ${c.saw.join()}), asked again (${rootsRequests(s)})`)
    } finally { await s.close() }

    let silent = true
    const q = await open({ capabilities: { roots: { listChanged: true } }, onServerRequest: (m) => (m.method === 'roots/list' && !silent) ? { roots: [file(rootB)] } : undefined })
    try {
      expect((await timed(q)).saw.join() === 'serverdir', '[E] a silent client first: fallback to the server directory')
      silent = false
      q.notify('notifications/roots/list_changed')
      const c = await timed(q)
      expect(c.saw.join() === 'roottwo' && c.ms < PROMPT_MS && c.notices.length === 0, `[E] ...the fallback does not hide the answer it gives later (saw ${c.saw.join()}, ${c.ms} ms)`)
    } finally { await q.close() }
  }

  // ── F. an error answer ──
  {
    const s = await open({ capabilities: { roots: {} }, onServerRequest: () => ({ error: { code: -32601, message: 'Method not found' } }) })
    try {
      const a = await timed(s)
      expect(a.saw.join() === 'serverdir' && a.ms < PROMPT_MS, `[F] an error answer: server directory at once (saw ${a.saw.join() || JSON.stringify(a.r).slice(0, 120)}, ${a.ms} ms)`)
      expect(a.notices.length === 1 && a.notices[0] === notice(serverDir, WHY.error), `[F] ...and the notice says it was an error answer, with its message (got ${JSON.stringify(a.notices)})`)
      const b = await timed(s)
      expect(b.saw.join() === 'serverdir' && rootsRequests(s) === 1, `[F] not asked again (${rootsRequests(s)} request)`)
    } finally { await s.close() }
  }

  // ── G. a late answer is kept ──
  {
    const s = await open({ capabilities: { roots: {} }, onServerRequest: () => undefined })
    try {
      const a = await timed(s)
      expect(a.saw.join() === 'serverdir' && a.notice && a.ms < SLOW_MS, `[G] first call: fallback, noted, returned (${a.ms} ms)`)
      expect(rootsRequests(s) === 1, '[G] the request is still outstanding')
      s.reply(s.serverRequests[0], { roots: [file(rootA)] })
      await sleep(300)
      const b = await timed(s)
      expect(b.saw.join() === 'rootone' && b.ms < PROMPT_MS && b.notices.length === 0, `[G] after the late answer: the real root is used, no notice (saw ${b.saw.join()}, ${b.ms} ms)`)
      expect(rootsRequests(s) === 1, `[G] ...and nothing was asked a second time (${rootsRequests(s)})`)
    } finally { await s.close() }
  }

  // ── H. a stale late answer does not overwrite a newer root ──
  {
    let asked = 0 // the first request stays unanswered, the second is answered
    const s = await open({ capabilities: { roots: { listChanged: true } }, onServerRequest: (m) => (m.method === 'roots/list' && ++asked >= 2) ? { roots: [file(rootB)] } : undefined })
    try {
      const a = await timed(s)
      expect(a.saw.join() === 'serverdir' && a.notice && rootsRequests(s) === 1, '[H] first request unanswered: fallback, noted')
      s.notify('notifications/roots/list_changed')
      const b = await timed(s)
      expect(b.saw.join() === 'roottwo' && rootsRequests(s) === 2, `[H] after list_changed the second request is answered: ${b.saw.join()} (${rootsRequests(s)} requests)`)
      s.reply(s.serverRequests[0], { roots: [file(rootA)] })
      await sleep(300)
      const c = await timed(s)
      expect(c.saw.join() === 'roottwo' && c.notices.length === 0, `[H] the stale answer to the first request is ignored (saw ${c.saw.join()})`)
    } finally { await s.close() }
  }

  // ── J. each cause is worded truthfully ──
  for (const [label, roots, why] of [
    ['no roots', [], WHY.empty],
    ['an https root', [{ uri: 'https://example.com/ws', name: 'w' }], WHY.https],
    ['a file URI on another host', [{ uri: 'file://remote-host/ws', name: 'w' }], WHY.remote],
    ['a root without a uri', [{ name: 'w' }], "the client's first workspace root has no uri"],
    ['a reply that is not a list', 'nope', 'the client replied to the roots request with something that is not a list of roots'],
  ]) {
    const s = await open({ capabilities: { roots: {} }, onServerRequest: () => ({ roots }) })
    try {
      const a = await timed(s)
      expect(a.saw.join() === 'serverdir' && a.ms < PROMPT_MS && a.notices.length === 1 && a.notices[0] === notice(serverDir, why), `[J] ${label}: fallback at once, and the notice says so (got ${JSON.stringify(a.notices)})`)
    } finally { await s.close() }
  }
  {
    // timeout first, then the late answer is itself an error: later notices describe THAT
    const s = await open({ capabilities: { roots: {} }, onServerRequest: () => undefined })
    try {
      const a = await timed(s)
      expect(a.notices[0] === notice(serverDir, WHY.noAnswer), '[J] first the notice says there was no answer')
      s.reply(s.serverRequests[0], { error: { code: -32601, message: 'Method not found' } })
      await sleep(300)
      const b = await timed(s)
      expect(b.saw.join() === 'serverdir' && b.notices.length === 1 && b.notices[0] === notice(serverDir, WHY.error), `[J] after a late error answer the notice says that instead (got ${JSON.stringify(b.notices)})`)
    } finally { await s.close() }
  }

  // ── K. roots change while a call is waiting ──
  {
    let asked = 0 // the first request is held, the second is answered
    const s = await open({ capabilities: { roots: { listChanged: true } }, onServerRequest: (m) => (m.method === 'roots/list' && ++asked >= 2) ? { roots: [file(rootB)] } : undefined })
    try {
      const t = Date.now()
      const waiting = timed(s)
      await sleep(500)
      s.notify('notifications/roots/list_changed')
      const a = await waiting
      expect(a.saw.join() === 'roottwo' && a.notices.length === 0 && rootsRequests(s) === 2 && a.ms < SLOW_MS, `[K] the call that was waiting returns the NEW root, not the fallback (saw ${a.saw.join()}, ${rootsRequests(s)} requests, ${Date.now() - t} ms)`)
    } finally { await s.close() }
  }

  // ── I. concurrent first calls share one request ──
  {
    const s = await open({ capabilities: { roots: {} }, onServerRequest: () => undefined })
    try {
      const all = await Promise.all([timed(s), timed(s, {}, 'dna_doctor'), timed(s, {}, 'dna_inventory')])
      expect(rootsRequests(s) === 1 && all.every((x) => x.notice && x.ms < SLOW_MS), `[I] three calls at once: ONE roots/list request (${rootsRequests(s)}), each returned (${all.map((x) => x.ms).join('/')} ms) and noted`)
    } finally { await s.close() }
  }
} finally {
  for (const dir of made) fs.rmSync(dir, { recursive: true, force: true })
}

console.log(failures ? `\n✗ ${failures} failure(s)` : '\n✓ all mcp-roots-wait checks passed')
process.exit(failures ? 1 : 0)
