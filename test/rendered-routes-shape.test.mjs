#!/usr/bin/env node
/**
 * Issue #225 — `routes` entries that don't match the documented shape
 * (`{ "path": "/", "waitFor"?, "minElements"? }`) used to reach `runRoutes` with
 * `route.path === undefined`, and EVERY route then failed with the baffling
 * `✗ undefined — navigation failed — Protocol error (Page.navigate): Cannot navigate to
 * invalid URL (selector body)` — never naming the real mistake (a plain string, or an
 * object missing `path`). `invalidRoutesValue` (render/rendered.mjs) is validated at the
 * same stage #180's `invalidRenderHostValue` validates `cfg.host` — before any probe,
 * spawn, or Chrome launch — and `runRendered` fails by name with reason `invalid-routes`.
 *
 * Layer 1 drives `invalidRoutesValue` directly (pure, no Chrome/vite needed) across every
 * documented failure mode plus the base-bug reproduction (string routes). Layer 2 drives
 * `runRendered` end to end against a real canary listener on the port, proving the
 * failure happens BEFORE the port probe/spawn/Chrome — same proof technique
 * `rendered-foreign-server.test.mjs` already uses for `invalid-host`.
 */
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { invalidRoutesValue, runRendered } from '../render/rendered.mjs'
import { plantPuppeteerStub } from './fixtures/puppeteer-stub.mjs'


let failures = 0
function assert(cond, msg) {
  if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`)
}

async function capture(fn) {
  const orig = console.log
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

// ── 1. invalidRoutesValue: the pure validator, every documented failure mode ─────────
console.log('invalidRoutesValue')
{
  // base-bug reproduction: string routes (the exact shape from the issue).
  const { errors, warnings } = invalidRoutesValue(['/', '/about.html'])
  assert(errors.length === 2, `string routes: two entries, two errors (got ${errors.length})`)
  assert(/routes\[0\]/.test(errors[0]) && /routes\[1\]/.test(errors[1]), 'each error names its own index')
  assert(/object of the form/.test(errors[0]) && /"path": "\/"/.test(errors[0]), 'error names the documented shape')
  assert(warnings.length === 0, 'no warnings for the not-an-object case')
}
{
  // object without `path`
  const { errors } = invalidRoutesValue([{ waitFor: 'sel' }])
  assert(errors.length === 1 && /routes\[0\]\.path/.test(errors[0]), `missing path named by index (got ${JSON.stringify(errors)})`)
}
{
  // `path` without a leading `/`
  const { errors } = invalidRoutesValue([{ path: 'about' }])
  assert(errors.length === 1 && /routes\[0\]\.path/.test(errors[0]) && /starting with "\/"/.test(errors[0]), `path without leading slash named (got ${JSON.stringify(errors)})`)
}
{
  // waitFor / minElements wrong types
  const { errors: e1 } = invalidRoutesValue([{ path: '/', waitFor: 123 }])
  assert(e1.length === 1 && /routes\[0\]\.waitFor/.test(e1[0]), `waitFor wrong type named (got ${JSON.stringify(e1)})`)
  const { errors: e2 } = invalidRoutesValue([{ path: '/', minElements: 0 }])
  assert(e2.length === 1 && /routes\[0\]\.minElements/.test(e2[0]), `minElements 0 (not positive) named (got ${JSON.stringify(e2)})`)
  const { errors: e3 } = invalidRoutesValue([{ path: '/', minElements: 1.5 }])
  assert(e3.length === 1 && /routes\[0\]\.minElements/.test(e3[0]), `minElements non-integer named (got ${JSON.stringify(e3)})`)
}
{
  // unknown key → named warning, never a failure
  const { errors, warnings } = invalidRoutesValue([{ path: '/', extra: true }])
  assert(errors.length === 0, 'an unrecognized key alone is never a failure')
  assert(warnings.length === 1 && /routes\[0\]/.test(warnings[0]) && /"extra"/.test(warnings[0]), `unrecognized key named by index and key (got ${JSON.stringify(warnings)})`)
}
{
  // #314 — one stray key on many routes → ONE line naming the key, the count and the routes
  const routes = Array.from({ length: 16 }, (_, i) => ({ path: `/r${i}`, page: 'x' }))
  const { warnings } = invalidRoutesValue(routes)
  assert(warnings.length === 1, `#314 one stray key on 16 routes is one warning line, not 16 (got ${warnings.length})`)
  assert(/"page"/.test(warnings[0]) && /16 routes/.test(warnings[0]) && /routes\[0\]/.test(warnings[0]) && /and 6 more/.test(warnings[0]), `#314 the line names the key, the count, the routes and the capped remainder (got ${JSON.stringify(warnings[0])})`)
  const two = invalidRoutesValue([{ path: '/a', page: 1, x: 1 }, { path: '/b', page: 2 }]).warnings
  assert(two.length === 2 && /"page"/.test(two[0]) && /2 routes/.test(two[0]) && /routes\[1\]/.test(two[0]) && /routes\[0\] has an unrecognized key "x"/.test(two[1]), `#314 distinct keys each get their own line; a key on one route keeps the per-route wording (got ${JSON.stringify(two)})`)
}
{
  // valid config unchanged — byte-identical: no errors, no warnings
  const { errors, warnings } = invalidRoutesValue([{ path: '/' }, { path: '/about', waitFor: '.ready', minElements: 3 }])
  assert(errors.length === 0 && warnings.length === 0, 'a fully valid routes array produces no errors and no warnings')
}

// ── 2. end to end: runRendered rejects BEFORE any probe/spawn/Chrome ─────────────────
console.log('\nrunRendered — invalid routes rejected before port probe/spawn/Chrome')
plantPuppeteerStub('launch() must never be called for an invalid-routes config')

try {
  const port = 5174 + 711
  const canary = await listen('127.0.0.1', port).catch(() => null)
  if (!canary) {
    console.log('  ⚠ skipped: could not bind a canary port on this machine')
  } else {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-rendered-routes-shape-'))
    fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), JSON.stringify({ includePaths: ['app'], tokenSources: ['app/tokens.css'] }))
    fs.writeFileSync(path.join(tmp, 'check-rendered.config.json'), JSON.stringify({ scopePaths: ['app'], port, routes: ['/', '/about.html'] }))

    const { output, errput, ret, threw } = await capture(() => runRendered({ root: tmp, audit: true }))

    assert(threw === null, `runRendered must not throw — threw: ${threw?.stack || threw}`)
    assert(ret?.code === 1 && ret?.status === 'fail' && ret?.reason === 'invalid-routes', `expected {code:1,status:'fail',reason:'invalid-routes'}, got ${JSON.stringify(ret)}`)
    assert(/routes\[0\]/.test(errput) && /routes\[1\]/.test(errput), `message names both bad entries by index, got: ${JSON.stringify(errput)}`)
    assert(/^✗ check:rendered — /m.test(errput), 'the step\'s column-0 ✗ line')
    // #494 — and it reaches an agent as a finding (this line goes to stderr, which the parsed-text path never saw)
    const rf = ret?.findings ?? []
    assert(rf.length === 1 && rf[0].rule === 'rendered-step-failed' && /routes\[0\]/.test(rf[0].value), `the invalid routes are a rendered-step-failed finding (got ${JSON.stringify(rf)})`)
    assert(!/port \d+ is already in use by another process/.test(output), 'rejected BEFORE the pre-spawn port probe — that check never ran')
    assert(!/stub puppeteer-core/.test(output), 'Chrome is never launched')
    assert(!/route\(s\), Chrome @/.test(output), 'no route header — nothing was inspected')
    assert(canary.listening, 'the canary listener is untouched')
    assert(await (await import('../render/rendered.mjs')).probeHostPort('127.0.0.1', port) === 'in-use', 'the port is still held by the canary afterwards')

    await close(canary)
    fs.rmSync(tmp, { recursive: true, force: true })
  }
} catch (e) {
  failures++
  console.log(`  ✗ unexpected throw in end-to-end block: ${e?.stack || e}`)
}

// ── 3. a config carrying an unknown key on an otherwise-valid route: a named warning,
// never a failure, and the run proceeds (still fails later for unrelated reasons — no
// vite/Chrome in this sandbox — but crucially NOT with reason invalid-routes) ─────────
console.log('\nrunRendered — unrecognized route key warns, never fails')
{
  const port = 5174 + 712
  const canary = await listen('127.0.0.1', port).catch(() => null)
  if (!canary) {
    console.log('  ⚠ skipped: could not bind a canary port on this machine')
  } else {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-rendered-routes-warn-'))
    fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), JSON.stringify({ includePaths: ['app'], tokenSources: ['app/tokens.css'] }))
    fs.writeFileSync(path.join(tmp, 'check-rendered.config.json'), JSON.stringify({ scopePaths: ['app'], port, routes: [{ path: '/', bogusKey: 1 }] }))
    const { output, ret, threw } = await capture(() => runRendered({ root: tmp, audit: true }))
    assert(threw === null, `must not throw — threw: ${threw?.stack || threw}`)
    assert(ret?.reason !== 'invalid-routes', `an unrecognized key alone must never fail the run (got reason ${ret?.reason})`)
    assert(/routes\[0\]/.test(output) && /"bogusKey"/.test(output), `the unrecognized key is named as a warning (got: ${JSON.stringify(output)})`)
    // the run still proceeds far enough to hit the (real) port-occupied path, proving the
    // warning did not short-circuit anything.
    assert(new RegExp(`port ${port} is already in use by another process`).test(output), 'the run proceeded past routes validation to the real port probe')
    await close(canary)
    fs.rmSync(tmp, { recursive: true, force: true })
  }
}

console.log(failures ? `\n${failures} failure(s)\n` : '\nall rendered-routes-shape checks passed\n')
process.exit(failures ? 1 : 0)
