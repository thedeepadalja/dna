#!/usr/bin/env node
/**
 * Regression fixture — issue #57: `runRendered` used to let a vite spawn/startup
 * failure (ENOENT when the binary doesn't exist, or the "vite did not start within
 * Xms" timeout from its own `waitForServer`) propagate as an UNHANDLED exception
 * instead of the tri-state `{code, status}` result every other check in this package
 * returns. Reproduced by both a Builder and a Reviewer during #53's review.
 *
 * This deterministically forces the exact failure mode (a real route configured,
 * `vite` unspawnable because no `node_modules/.bin/vite` exists in the fixture root)
 * and proves BOTH that the crash is gone (the promise resolves, not rejects) AND that
 * the result is a real 'fail' — never a silent no-op, per this package's own
 * tri-state law (a crashed real attempt is not "nothing to check").
 *
 * `puppeteer-core` is not a real dependency of this package (optional peer, not
 * installed here) — `runRendered` bails out to a 'no-op' before ever reaching the
 * vite-spawn code if the dynamic `import('puppeteer-core')` fails. A minimal stub
 * package is planted in this package's own node_modules for the duration of this
 * test (removed in a finally) purely so execution reaches the vite-spawn path being
 * regression-tested — the stub's `launch` is never called, since the spawn failure
 * must short-circuit before that point.
 *
 * Issue #213 — `runRendered` probes port occupancy BEFORE ever spawning vite (#172),
 * so a config that omits "port" falls back to `cfg.port || 5174` and this test's
 * assumed failure mode (vite binary missing) is silently replaced by a DIFFERENT one
 * (port already in use) whenever something else — a founder's own dev server, another
 * test run, CI running two jobs on one host — already holds 5174. That would fail this
 * test's own assertion for the wrong reason, and would pass by accident on a machine
 * where 5174 happens to be free. A real regression test must not depend on host state
 * it never controls, so a free port is picked here (bind to port 0, read back the OS-
 * assigned port, close) and written into the fixture's own `check-rendered.config.json`
 * as "port" — this is the pattern to copy for any other check-rendered fixture that
 * needs a real, unoccupied port rather than a value from a unit test's own pure inputs.
 */
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { runRendered } from '../render/rendered.mjs'
import { plantPuppeteerStub } from './fixtures/puppeteer-stub.mjs'


function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.once('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address()
      srv.close(() => resolve(port))
    })
  })
}

let failures = 0
function assert(cond, msg) {
  if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`)
}

async function capture(fn) {
  const orig = console.log
  let out = ''
  console.log = (...a) => { out += a.join(' ') + '\n' }
  let ret, threw = null
  try { ret = await fn() } catch (e) { threw = e } finally { console.log = orig }
  return { output: out, ret, threw }
}

const removeStub = plantPuppeteerStub('launch() should never be called in this test')

try {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-rendered-spawn-'))
  const identity = JSON.stringify({ includePaths: ['app'], tokenSources: ['app/tokens.css'], rules: { 'arbitrary-values': { severity: 'error' } } })
  fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), identity)
  // a real route configured, but NO node_modules/.bin/vite in this root — spawn(viteBin)
  // must fail with ENOENT, exactly the crash this issue is about. An explicit, freshly
  // bound port keeps this deterministic regardless of what else is listening on 5174.
  const port = await getFreePort()
  fs.writeFileSync(path.join(tmp, 'check-rendered.config.json'), JSON.stringify({
    scopePaths: ['app'],
    port,
    routes: [{ path: '/' }],
  }))

  const { output, ret, threw } = await capture(() => runRendered({ root: tmp, audit: true }))

  assert(threw === null, `runRendered must not throw — instead it threw: ${threw?.stack || threw}`)
  assert(ret?.code === 1, `expected code 1, got ${JSON.stringify(ret)}`)
  assert(ret?.status === 'fail', `expected status 'fail' (never a silent no-op for a crashed real attempt), got '${ret?.status}'`)
  assert(!output.includes('✓'), `must not print a ✓ over a failed startup: "${output.trim().split('\n')[0]}"`)
  assert(/vite binary not found|could not run the render check/i.test(output), `expected a human-readable message naming the problem, got: ${JSON.stringify(output)}`)
  assert(!/at\s+\S+\s+\(.*rendered\.mjs/.test(output), `output must not look like a raw stack trace: ${JSON.stringify(output)}`)
} finally {
  removeStub()
}

console.log(failures ? `\n${failures} failure(s)` : '\nall rendered-spawn-failure checks passed')
process.exit(failures ? 1 : 0)
