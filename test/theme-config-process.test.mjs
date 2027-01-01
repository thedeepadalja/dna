#!/usr/bin/env node
/**
 * Issue #448 (review F2, F3) — the child process `dna mcp` loads a theme config in
 * (core/theme-config-process.mjs), called in-process:
 *   [backstop]  a config whose top level never ends (`for (;;) {}`) is a named
 *               config-load-error after the limit, and its process is gone
 *   [two-phase] round 2 — the limit bounds the import; the worker's re-import is bounded after it
 *   [pin]       inside one tool call (`withOneConfigVerdict`) a config that failed to load is
 *               not loaded again, even after FAILED_RETRY_MS; outside one it is (the control)
 *   [relative]  a relative root and relative files (review F1) load the config
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { loadTokenConfigInDir } from '../core/theme-config-process.mjs'
import { withOneConfigVerdict, FAILED_RETRY_MS } from '../core/config-import.mjs'

let failures = 0
const expect = (cond, msg, detail) => {
  if (!cond) { failures++; console.log(`  ✗ ${msg}`); if (detail) console.log(String(typeof detail === 'function' ? detail() : detail).split('\n').map((l) => `      ${l}`).join('\n')) }
  else console.log(`  ✓ ${msg}`)
}
console.log('\ntheme-config-process (issue #448) — the child a theme config is loaded in: bounded, kept per call')

const BASE = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dna-theme-process-')))
const JS_CONFIG = ['tailwind', 'config', 'js'].join('.')
const project = (name, text) => { const P = path.join(BASE, name); fs.mkdirSync(P, { recursive: true }); fs.writeFileSync(path.join(P, JS_CONFIG), text); return P }
const failed = (detail) => ({ loaded: false, reason: 'config-load-error', detail })
const load = (P, opts = {}) => loadTokenConfigInDir([path.join(P, JS_CONFIG)], P, { twPath: path.join(P, JS_CONFIG), failed, ...opts })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const alive = (pid) => { try { process.kill(pid, 0); return true } catch { return false } }
async function gone(pid, ms = 3000) { for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) if (!alive(pid)) return true; return !alive(pid) }
const PID_LINE = "require('fs').appendFileSync(require('path').join(__dirname, 'pids'), process.pid + '\\n')\n"
const pidsOf = (P) => { try { return fs.readFileSync(path.join(P, 'pids'), 'utf8').split('\n').filter(Boolean).map(Number) } catch { return [] } }

// what the child prints arrives on this process's stderr
const ownWrite = process.stderr.write
let captured = ''
process.stderr.write = function capture(chunk, ...rest) { captured += String(chunk); return ownWrite.call(process.stderr, chunk, ...rest) }

// ── [backstop] ──
{
  const P = project('loop', `${PID_LINE}for (;;) {}\nmodule.exports = { theme: {} }\n`)
  const started = Date.now()
  // the test's own limit: a load that is never stopped is a failure here, not a hung test
  const tc = await Promise.race([load(P, { limitMs: 1500 }), sleep(8000).then(() => ({ hung: true }))])
  const took = Date.now() - started
  expect(tc?.loaded === false && /^the theme config did not finish loading within 1\.5 s in the process dna loads the theme config in \(started in .*\); that process was stopped$/.test(tc.detail), '[backstop] a config that never finishes loading is a named config-load-error', () => JSON.stringify(tc))
  expect(took < 6000, `[backstop] ...after the limit, not waited out (${took} ms)`)
  const [pid] = pidsOf(P)
  expect(pid > 0 && await gone(pid), '[backstop] ...and its process is gone', () => `pid ${pid}`)
}

// ── [two-phase] — review round 2: only the import is bounded by the limit; the worker that
// imports the config again (a function section) has its own bounds after it ──
{
  const P = project('slow', "const u = Date.now() + 2000\nwhile (Date.now() < u) {}\nmodule.exports = { theme: { spacing: () => ({ 13: '13px' }) } }\n")
  const tc = await load(P, { limitMs: 3000 })
  expect(tc?.loaded === true && tc.theme?.spacing?.[13] === '13px', '[two-phase] a 2 s top level, a function section, a 3 s import limit: loaded (the import runs twice, 4 s in all)', () => JSON.stringify(tc))
}

// ── [pin] ──
{
  const P = project('fails', `${PID_LINE}console.error('PIN-MARK')\nthrow new Error('boom')\n`)
  const count = () => captured.split('PIN-MARK').length - 1
  await withOneConfigVerdict(async () => {
    const first = await load(P)
    await sleep(FAILED_RETRY_MS + 200)
    const second = await load(P)
    expect(first?.loaded === false && /boom/.test(first.detail) && second?.detail === first.detail, '[pin] inside one call: the same verdict both times', () => JSON.stringify([first, second]))
    expect(count() === 1, `[pin] ...and the config was loaded once (printed ${count()} time(s))`)
  })
  await load(P)
  expect(count() === 2, `[pin] control: outside a call, a failed load is tried again after ${FAILED_RETRY_MS} ms (printed ${count()} time(s))`)
  for (const pid of pidsOf(P)) expect(await gone(pid), `[pin] the process ${pid} is gone`)
}

// ── [relative] ──
{
  const P = project('rel/one/p', "module.exports = { theme: { spacing: { 13: '13px' } } }\n")
  const relRoot = path.relative(process.cwd(), P)
  const tc = await loadTokenConfigInDir([path.join(relRoot, JS_CONFIG)], relRoot, { twPath: path.join(relRoot, JS_CONFIG), failed })
  expect(tc?.loaded === true && tc.theme?.spacing?.[13] === '13px' && tc.path === path.join(relRoot, JS_CONFIG) && tc.file === JS_CONFIG, '[relative] a relative root and files: loaded, the path as given', () => JSON.stringify(tc))
}

process.stderr.write = ownWrite
fs.rmSync(BASE, { recursive: true, force: true })
console.log(failures ? `\n${failures} failure(s)\n` : '\nall theme-config-process checks passed\n')
process.exit(failures ? 1 : 0)
