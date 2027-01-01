#!/usr/bin/env node
/**
 * Regression fixture — issue #172: `runRendered` used to inspect, and then SIGKILL, a
 * foreign server that was already listening on the render port.
 *
 * The old sequence was: spawn vite with `--strictPort` (which exits immediately when the
 * port is taken, an exit nobody observed), poll `http://localhost:<port>` until ANYTHING
 * answered — the user's own dev server — inspect that, report pass/fail for it as if it
 * were this working tree (fabricated information under the package's design law), and
 * then let the teardown backstop SIGKILL the listener on that port: the user's server.
 *
 * Covered here, all without Chrome:
 *   1. `decideRenderServer` — the pure three-state decision (occupied-before-spawn /
 *      child-exited-early / ours-and-ready), including that a foreign-occupied port
 *      reports `ourServerRan: false` so the teardown backstop never runs.
 *   2. `probeHostPort` / `findPortListeners` — a real listener on ONE loopback family is
 *      detected, which is the IPv4/IPv6 trap: vite can bind 127.0.0.1 while a foreign
 *      server holds ::1, and `fetch('http://localhost:<port>')` may then reach the
 *      foreign one while our own child is alive.
 *   3. End-to-end `runRendered` against a real canary listener: named failure, code 1,
 *      nothing inspected, AND THE CANARY STILL ALIVE afterwards.
 *   4. `runRendered`'s own `findings` (#494) carry that step-level failure, so MCP's
 *      `dna_check` never hands an agent "fail, 0 findings".
 *
 * `puppeteer-core` is not a dependency of this package; a minimal stub is planted for the
 * duration (same device as `rendered-spawn-failure.test.mjs`) purely so execution reaches
 * the port logic. Its `launch` must never be called — the abort short-circuits first.
 */
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { decideRenderServer, findPortListeners, probeHostPort, runRendered, renderFindings, STDERR_TAIL_LIMIT } from '../render/rendered.mjs'
import { plantPuppeteerStub } from './fixtures/puppeteer-stub.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const dnaRoot = path.resolve(__dirname, '..')

let failures = 0
function assert(cond, msg) {
  if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`)
}

async function capture(fn) {
  const orig = console.log
  // Issue #218 — stderr too. The invalid-host rejection is printed with `console.error`
  // (it is a hard stop, not a report line), so a capture that only takes `console.log`
  // sees an empty string and cannot assert what the user is actually told. Returned as
  // its own field so no existing `output` assertion changes meaning.
  const origErr = console.error
  let out = '', err = ''
  console.log = (...a) => { out += a.join(' ') + '\n' }
  console.error = (...a) => { err += a.join(' ') + '\n' }
  let ret, threw = null
  try { ret = await fn() } catch (e) { threw = e } finally { console.log = orig; console.error = origErr }
  return { output: out, errput: err, ret, threw }
}

function listen(host, port) {
  return new Promise((resolve, reject) => {
    const s = net.createServer((c) => { c.on('error', () => {}); c.end('HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nhi') })
    s.once('error', reject)
    s.listen({ host, port, exclusive: true }, () => resolve(s))
  })
}
const close = (s) => new Promise((r) => s.close(r))

// ── 1. the pure decision function ────────────────────────────────────────────────────
console.log('decideRenderServer')
{
  const occupied = decideRenderServer({ port: 5174, occupiedHosts: ['127.0.0.1'] })
  assert(occupied.ok === false, 'a port occupied before spawn is not ok')
  assert(occupied.reason === 'port-occupied', `reason is 'port-occupied', got '${occupied.reason}'`)
  assert(occupied.ourServerRan === false, 'ourServerRan is false — the backstop must not run, a process this run did not start is never killed')
  assert(/port 5174 is already in use by another process; the render check did not run\./.test(occupied.message), `message names the port and says the check did not run: ${occupied.message}`)
  assert(/check-rendered\.config\.json/.test(occupied.message), 'message says how to fix it (stop it, or set another port in the config)')
  assert(occupied.message.startsWith('✗ check:rendered — '), 'message is a column-0 step-level line, never mistakable for a per-route line')

  // occupied wins even if a later signal would say otherwise — we never inspect a port
  // we did not own from the start.
  const both = decideRenderServer({ port: 5174, occupiedHosts: ['::1'], ready: true })
  assert(both.ok === false && both.reason === 'port-occupied', 'an occupied port is never overridden by a "ready" port answering')

  const exited = decideRenderServer({ port: 5174, exit: { code: 1, signal: null }, stderrTail: 'Error: Port 5174 is already in use\n' })
  assert(exited.ok === false && exited.reason === 'child-exited', `an early child exit is named, got '${exited.reason}'`)
  assert(exited.ourServerRan === false, 'ourServerRan is false — a child that exited before the port ever answered never OWNED the port, so whatever is listening there now is somebody else\'s (a foreign process that grabbed the port between our probe and vite\'s bind is exactly this case). Our own dead child is covered by the process-group SIGKILL, not by the port backstop.')
  assert(/exited before it was ready \(exit code 1\)/.test(exited.message), `message names the early exit, not a wait timeout: ${exited.message}`)
  assert(!/timeout|did not start within/i.test(exited.message), 'an early exit is never reported as a 30s waitForServer timeout')
  assert(/Port 5174 is already in use/.test(exited.message), "the child's own stderr tail reaches the human")

  const signalled = decideRenderServer({ port: 5174, exit: { code: null, signal: 'SIGSEGV' } })
  assert(/killed by SIGSEGV/.test(signalled.message), `a crash names the signal: ${signalled.message}`)

  const longTail = decideRenderServer({ port: 5174, exit: { code: 1 }, stderrTail: 'x'.repeat(50000) })
  assert(longTail.message.length < 4000, `the stderr tail in the message stays bounded (${longTail.message.length} chars)`)
  assert(STDERR_TAIL_LIMIT > 0 && STDERR_TAIL_LIMIT <= 64 * 1024, 'the captured stderr tail is bounded by an explicit limit')

  const ok = decideRenderServer({ port: 5174, ready: true })
  assert(ok.ok === true && ok.reason === 'ready' && ok.ourServerRan === true, 'ours-and-ready is the only ok state, and the only one that authorizes the backstop')
  assert(ok.message === null, 'a successful start prints nothing — the stderr tail is never shown on success')

  const stuck = decideRenderServer({ port: 5174 })
  assert(stuck.ok === false && stuck.reason === 'not-ready', 'neither ready nor exited is a failure, never a silent pass')
  assert(stuck.ourServerRan === true, 'a child that is still alive, just not answering yet, may well be holding the port it was given — that one IS ours')

  // Every state accounts for ownership explicitly: a future branch that forgets the field
  // would leave it `undefined`, which the gate below reads as "do not kill" — but silently.
  for (const [name, d] of [['port-occupied', occupied], ['child-exited', exited], ['ready', ok], ['not-ready', stuck]]) {
    assert(typeof d.ourServerRan === 'boolean', `${name} states ownership explicitly (got ${JSON.stringify(d.ourServerRan)})`)
  }
}

// ── the destructive call is gated on the decision itself, and defaults to OFF ────────
// Structural, in the style of the #169 teardown-pid test: the guarantee the assertions
// above give is only worth anything if the value they assert is the SAME value that gates
// the kill. A second local flag tracking "we spawned" is free to drift away from the
// decision object — that drift is precisely what let a foreign process be SIGKILLed.
console.log('\nbackstop gate')
{
  const src = fs.readFileSync(path.join(dnaRoot, 'render', 'rendered.mjs'), 'utf8')
  // `killPortListeners(port[, …])` — #178 added the spawned child's pid as a second
  // argument (the process-group ownership fact); the guard itself is unchanged.
  const gate = /if \(([^)]*?)\)[^\n]*killPortListeners\(port[,)]/.exec(src)
  assert(!!gate, 'the port backstop call is guarded by a condition')
  assert(/killPortListeners\(port, server\?\.pid\)/.test(src), 'the backstop is given the spawned child pid, so it can test process-group ownership (#178)')
  assert(/decision\?\.ourServerRan === true/.test(gate?.[1] || ''), `the guard reads the decision object's own ownership fact, not a parallel flag: ${gate?.[1]}`)
  assert(/let decision = null/.test(src), 'the decision starts as null, so every path that ends before a decision exists kills nothing — the default is "do not kill"')
  // the doc comment still NAMES the old field to explain why it was wrong; what must be
  // gone is a declaration of it — a second mutable flag that could re-diverge.
  assert(!/(let|var|const)\s+startedServer\b/.test(src), 'no leftover parallel "we called spawn" flag that could re-diverge from ownership')
  // `?.` + `=== true` together: null, undefined and a truthy non-true value all fail the
  // gate. A `!!decision.ourServerRan` or a bare `if (decision)` would not.
  assert(/decision\?\./.test(gate?.[1] || '') && /=== true/.test(gate?.[1] || ''), 'the guard is fail-closed: optional chaining plus a strict === true')
}

// ── 2. the probe sees ONE loopback family (the IPv4/IPv6 trap) ───────────────────────
console.log('\nport probe (per address family)')
{
  const port = 5174 + 700
  let v4 = null
  try { v4 = await listen('127.0.0.1', port) } catch { /* port busy on this machine */ }
  if (!v4) {
    console.log('  ⚠ skipped: could not bind a canary port on this machine')
  } else {
    assert(await probeHostPort('127.0.0.1', port) === 'in-use', 'a listener on 127.0.0.1 is seen as in-use')
    const found = await findPortListeners(port, ['127.0.0.1', '::1'])
    assert(found.includes('127.0.0.1'), `findPortListeners reports the occupied family: ${JSON.stringify(found)}`)
    await close(v4)
    assert(await probeHostPort('127.0.0.1', port) === 'free', 'a free port is free (the probe leaves nothing behind)')

    // the trap itself: bound on ::1 only, the IPv4 family still looks free — which is how
    // vite could start on 127.0.0.1 while fetch('http://localhost') reached the OTHER
    // process. Probing both families is what refuses the run.
    let v6 = null
    try { v6 = await listen('::1', port) } catch { /* no IPv6 loopback on this machine */ }
    if (v6) {
      assert((await findPortListeners(port, ['127.0.0.1', '::1'])).includes('::1'), 'a listener on ::1 ALONE is still detected (the IPv4/IPv6 trap)')
      await close(v6)
    } else {
      console.log('  ⚠ ::1 sub-case skipped: no IPv6 loopback on this machine')
    }

    // The case that broke the first implementation of this fix, caught by a real run: a
    // server on the WILDCARD 0.0.0.0 (what almost every dev server does by default). A
    // bind probe reports 127.0.0.1 as FREE here on macOS/BSD, because SO_REUSEADDR lets a
    // specific address be bound under a wildcard — so the check inspected and then killed
    // the foreign server anyway. A connect probe sees it.
    let wild = null
    try { wild = await listen('0.0.0.0', port) } catch { /* busy */ }
    if (wild) {
      assert((await findPortListeners(port, ['127.0.0.1', '::1'])).length > 0, 'a server on the WILDCARD 0.0.0.0 is detected (a bind probe would call this free on macOS)')
      await close(wild)
    } else {
      console.log('  ⚠ wildcard sub-case skipped: could not bind 0.0.0.0')
    }
  }
}

// ── 3. end to end: a foreign listener is never inspected and never killed ────────────
console.log('\nrunRendered with a foreign listener on the port')
const removeStub = plantPuppeteerStub('launch() must never be called when the port is foreign-occupied')

try {
  const port = 5174 + 701
  let canary = null
  try { canary = await listen('127.0.0.1', port) } catch { /* busy */ }
  if (!canary) {
    console.log('  ⚠ skipped: could not bind a canary port on this machine')
  } else {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-rendered-foreign-'))
    fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), JSON.stringify({ includePaths: ['app'], tokenSources: ['app/tokens.css'], rules: { 'arbitrary-values': { severity: 'error' } } }))
    fs.writeFileSync(path.join(tmp, 'check-rendered.config.json'), JSON.stringify({ scopePaths: ['app'], port, routes: [{ path: '/' }] }))

    const { output, ret, threw } = await capture(() => runRendered({ root: tmp, audit: true }))

    assert(threw === null, `runRendered must not throw — threw: ${threw?.stack || threw}`)
    assert(ret?.code === 1 && ret?.status === 'fail', `expected {code:1,status:'fail'}, got ${JSON.stringify(ret)}`)
    assert(new RegExp(`port ${port} is already in use by another process`).test(output), `expected the named failure, got: ${JSON.stringify(output)}`)
    assert(!/✓/.test(output), 'never a ✓ over a port we do not own')
    assert(!/route\(s\), Chrome @/.test(output) && !/routes: \d+ configured/.test(output), 'nothing was inspected — no route header, no route summary')
    assert(!/stub puppeteer-core/.test(output), 'the browser is never launched')

    // THE point of the issue: the foreign process must still be alive.
    assert(canary.listening, 'the foreign listener is STILL ALIVE — the teardown backstop did not run')
    assert(await probeHostPort('127.0.0.1', port) === 'in-use', 'the port is still held by the foreign process afterwards')

    await close(canary)
    fs.rmSync(tmp, { recursive: true, force: true })

    // ── 4. the failure reaches an agent as a finding, not "fail, 0 findings" ────────
    console.log('\nMCP payload')
    const findings = ret?.findings ?? []
    assert(findings.length === 1, `expected exactly one finding, got ${JSON.stringify(findings)}`)
    assert(findings[0]?.rule === 'rendered-step-failed' && findings[0]?.severity === 'error', `finding is an error naming the step failure: ${JSON.stringify(findings[0])}`)
    assert(new RegExp(`port ${port} is already in use`).test(findings[0]?.value || ''), 'the finding carries the reason the step could not run')

    // a normal violation run must be unchanged: per-route findings only, no duplicate
    // aggregate finding from the step's own failure text.
    const routeFindings = renderFindings(
      [{ path: '/app', outcome: 'violations', checked: 12, selector: 'body', violations: [{ prop: 'font-size', cls: 'text-lg', expected: '18px', got: '16px', el: 'p#x', text: 'hello' }] }],
      '1 element(s) not rendering their design token (source was fine; the render is not).',
    )
    assert(routeFindings.length === 1 && routeFindings[0].rule === 'rendered-font-size', `a normal violation run is unchanged: ${JSON.stringify(routeFindings)}`)

    // ── 5. Issue #218 — an IPv6 ZONE-ID host, end to end ───────────────────────────
    // `net.isIP('fe80::1%en0')` answers 6, so #180's literal-IP gate accepted it. A
    // link-local address is meaningless without the interface its zone id names and has
    // no URL form Chrome can navigate to, so the run could never have inspected the page
    // it was about to spawn. It must be refused with #180's own `invalid-host` reason,
    // naming the value, before the probe, the spawn, or Chrome — which this asserts the
    // only way that proves it: the canary is still listening and the stub's `launch()`
    // (which throws if called) never ran.
    console.log('\nzone-id host (#218)')
    const canary2 = await listen('127.0.0.1', port).catch(() => null)
    if (!canary2) {
      console.log('  ⚠ skipped: could not re-bind the canary port')
    } else {
      const zoned = 'fe80::1%en0'
      const tmp2 = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-rendered-zone-id-'))
      fs.writeFileSync(path.join(tmp2, 'ds-lint.config.json'), JSON.stringify({ includePaths: ['app'], tokenSources: ['app/tokens.css'] }))
      fs.writeFileSync(path.join(tmp2, 'check-rendered.config.json'), JSON.stringify({ scopePaths: ['app'], host: zoned, port, routes: [{ path: '/' }] }))

      const z = await capture(() => runRendered({ root: tmp2, audit: true }))
      assert(z.threw === null, `#218: runRendered must not throw — threw: ${z.threw?.stack || z.threw}`)
      assert(z.ret?.code === 1 && z.ret?.status === 'fail' && z.ret?.reason === 'invalid-host',
        `#218: a zone-id host fails with #180's own stable reason, got ${JSON.stringify(z.ret)}`)
      assert(z.errput.includes(`not "${zoned}"`) && /"host" must be a literal IP address/.test(z.errput),
        `#218: the message names the offending value verbatim, got: ${JSON.stringify(z.errput)}`)
      assert(/^✗ check:rendered — /m.test(z.errput), '#218: …on the step\'s column-0 ✗ line')
      // #494 — and it reaches an agent as a finding (until #494 this line went to stderr, which
      // the parsed-text path never saw)
      const zf = z.ret?.findings ?? []
      assert(zf.length === 1 && zf[0].rule === 'rendered-step-failed' && zf[0].value.includes(`not "${zoned}"`),
        `#218/#494: the invalid host is a rendered-step-failed finding naming the value (got ${JSON.stringify(zf)})`)
      assert(!/already in use by another process/.test(z.output),
        '#218: rejected BEFORE the pre-spawn probe — the port check never ran')
      assert(!/stub puppeteer-core/.test(z.output), '#218: Chrome is never launched')
      assert(canary2.listening, '#218: the foreign listener is untouched')

      await close(canary2)
      fs.rmSync(tmp2, { recursive: true, force: true })
    }
  }
} finally {
  removeStub()
}

console.log(failures ? `\n${failures} failure(s)` : '\nall rendered-foreign-server checks passed')
process.exit(failures ? 1 : 0)
