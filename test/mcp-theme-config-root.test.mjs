#!/usr/bin/env node
/**
 * Issue #448 (item 3) — `dna mcp` loads a theme config in the project's directory, as the
 * CLI does. A theme config that reads `theme.json` by a relative path read it from
 * the SERVER's directory: a server started anywhere but the project named the config
 * `config-load-error` (ENOENT theme.json), and dropped the spacing step only the theme
 * declares, where `dna check` / `dna start` read it.
 *
 * Every case runs the REAL `dna mcp` server over stdio, started in another directory and
 * given the project as its `--cwd` (and, separately, as a call's `cwd` argument):
 *   [preview]  `dna_start_preview`'s identityContent is the identity.yaml the CLI's
 *              `dna start --yes` writes there (timestamps masked), the theme's 13px step in it
 *   [check]    `dna_check` gives the payload a server started IN the project gives, with no
 *              configLoad skip, and the errors the CLI's `dna check` prints
 *   [doctor]   `dna_doctor` has no theme-config warning, and the payload a server in the project gives
 *   [cwd-arg]  a call's own `cwd` argument, the server started without one
 *   [exit]     a config whose top level calls process.exit(3), the server started elsewhere:
 *              a named config-load-error, and the server answers the next call
 *   [relative] review F1 — a two-segment relative `--cwd`, and a relative `cwd` argument
 *   [cache]    review F3 — loaded once for two sequential calls and for two overlapping ones,
 *              again after an edit; every process it was loaded in is gone afterwards
 *   [slow]     round 2 — a 2 s top level with a function section: `dna_resolve 13px` resolves
 *   [killed]   review F2 — the server ended by SIGTERM / SIGINT / SIGHUP while a config loops: it
 *              ends by that signal as before, and the child is gone; SIGKILL too (the child's
 *              watchdog)
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { startSession } from './fixtures/mcp-stdio-session.mjs'

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'dna.mjs')
let failures = 0
const expect = (cond, msg, detail) => {
  if (!cond) { failures++; console.log(`  ✗ ${msg}`); if (detail) console.log(String(typeof detail === 'function' ? detail() : detail).split('\n').map((l) => `      ${l}`).join('\n')) }
  else console.log(`  ✓ ${msg}`)
}
console.log('\nmcp-theme-config-root (issue #448) — dna mcp evaluates a theme config in the project directory')

const BASE = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dna-mcp-theme-root-')))
const P = path.join(BASE, 'p'), ELSE = path.join(BASE, 'elsewhere')
const JS_CONFIG = ['tailwind', 'config', 'js'].join('.')
const write = (root, rel, text) => { const f = path.join(root, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text) }
function project(root, configText) {
  write(root, 'theme.json', '{ "spacing": { "13": "13px" }, "accent": "#abcdef" }\n')
  write(root, JS_CONFIG, configText)
  write(root, 'styles/app.css', ':root { --ink: #111111; }\n.a { color: var(--ink); margin: 13px; padding: 8px; }\n')
  write(root, 'ds-lint.config.json', JSON.stringify({ engine: 'old', includePaths: ['styles'], tokenSources: ['styles/**/*.css', 'tailwind.config.*'] }) + '\n')
}
const READS_THEME_JSON = "const fs = require('fs')\nconst t = JSON.parse(fs.readFileSync('theme.json', 'utf8'))\nmodule.exports = { theme: { spacing: t.spacing, extend: { colors: { accent: t.accent } } } }\n"
fs.mkdirSync(ELSE, { recursive: true })
project(P, READS_THEME_JSON)
const dna = (cwd, args) => { const r = spawnSync(process.execPath, [BIN, ...args], { cwd, encoding: 'utf8' }); return { out: r.stdout, err: r.stderr, code: r.status } }
const mask = (t) => String(t).replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z/g, 'TS')

// ── [preview], before any identity exists ──
const away = await startSession(P, { processCwd: ELSE })
const here = await startSession(P, { processCwd: P })
const preview = await away.call('dna_start_preview', {})
const previewHere = await here.call('dna_start_preview', {})
const start = dna(P, ['start', '--yes'])
const written = fs.readFileSync(path.join(P, '.dna/identity.yaml'), 'utf8')
expect(start.code === 0 && /\b13\b/.test(written), '[preview] control: the CLI\'s `dna start --yes` wrote the theme\'s 13px step', () => written)
expect(preview.payload?.status === 'draft' && mask(preview.payload.identityContent) === mask(written), '[preview] the server started elsewhere previews the identity the CLI wrote', () => JSON.stringify(preview).slice(0, 1500))
expect(JSON.stringify(preview.payload) === JSON.stringify(previewHere.payload), '[preview] ...and the same payload as a server started in the project')

// ── [check] ──
const cli = dna(P, ['check', '--audit', '--only=lint'])
const cliErrors = cli.out.split('\n').filter((l) => /^\s+ERROR /.test(l)).map((l) => l.trim().split(/\s+/).slice(1, 3).join(' '))
expect(!/config-load-error/.test(cli.out + cli.err) && cliErrors.length === 1, '[check] control: the CLI\'s `dna check` read the theme config', () => cli.out + cli.err)
const check = await away.call('dna_check', { only: ['lint'] })
const checkHere = await here.call('dna_check', { only: ['lint'] })
const mcpErrors = (check.payload?.findings ?? []).filter((f) => f.severity === 'error').map((f) => `${f.rule} ${f.file}:${f.line}`)
expect(check.payload && !JSON.stringify(check.payload).includes('config-load-error'), '[check] the server started elsewhere reads the config: no configLoad skip', () => JSON.stringify(check).slice(0, 1500))
expect(JSON.stringify(mcpErrors) === JSON.stringify(cliErrors), `[check] ...and finds what the CLI finds (${JSON.stringify(cliErrors)})`, () => JSON.stringify(mcpErrors))
expect(JSON.stringify(check.payload) === JSON.stringify(checkHere.payload), '[check] ...the payload a server started in the project gives', () => `${JSON.stringify(check.payload).slice(0, 800)}\n---\n${JSON.stringify(checkHere.payload).slice(0, 800)}`)

// ── [doctor] ──
const doc = await away.call('dna_doctor', {})
const docHere = await here.call('dna_doctor', {})
const ids = (r) => (r.payload?.checks ?? []).map((c) => c.id)
// a theme config that loads cleanly gives no `theme-config` check at all; one that did not load is a `warn` line
expect(ids(doc).length > 0 && !ids(doc).includes('theme-config') && !JSON.stringify(doc.payload).includes('config-load-error'), '[doctor] no theme-config warning from a server started elsewhere', () => JSON.stringify(doc).slice(0, 1500))
expect(mask(JSON.stringify(doc.payload)) === mask(JSON.stringify(docHere.payload)), '[doctor] ...the payload a server started in the project gives', () => `${JSON.stringify(doc.payload).slice(0, 800)}\n---\n${JSON.stringify(docHere.payload).slice(0, 800)}`)
await away.close(); await here.close()

// ── [cwd-arg] ──
const bare = await startSession(ELSE, { explicitCwd: false, processCwd: ELSE })
const viaArg = await bare.call('dna_check', { only: ['lint'], cwd: P })
expect(JSON.stringify(viaArg.payload) === JSON.stringify(checkHere.payload), '[cwd-arg] a call\'s own cwd argument: the same payload', () => JSON.stringify(viaArg).slice(0, 800))
await bare.close()

// ── [exit] ──
const Q = path.join(BASE, 'q')
project(Q, "process.exit(3)\nmodule.exports = { theme: {} }\n")
const qs = await startSession(Q, { processCwd: ELSE })
const first = await qs.call('dna_check', { only: ['lint'], audit: true })
const second = await qs.call('dna_start_preview', {})
const named = JSON.stringify(first.payload ?? first)
expect(/config-load-error/.test(named) && /process\.exit\(3\)/.test(named), '[exit] a config calling process.exit(3) is a named config-load-error', () => named.slice(0, 1200))
expect(!qs.exited() && (second.payload?.status === 'draft' || second.payload?.status === 'no-op'), '[exit] ...and the server answers the next call', () => JSON.stringify(second).slice(0, 600))
await qs.close()

// ── [relative] — review F1: a two-segment relative --cwd, and a relative cwd argument ──
{
  const R = path.join(BASE, 'rel', 'web')
  project(R, "module.exports = { theme: { spacing: { 13: '13px' } } }\n")
  const inside = await startSession(R, { processCwd: R })
  const want = await inside.call('dna_start_preview', {})
  await inside.close()
  const rel = await startSession('rel/web', { processCwd: BASE })
  const got = await rel.call('dna_start_preview', {})
  await rel.close()
  const arg = await startSession(BASE, { explicitCwd: false, processCwd: BASE })
  const viaArg = await arg.call('dna_start_preview', { cwd: 'rel/web' })
  await arg.close()
  expect(want.payload?.status === 'draft' && /\b13\b/.test(want.payload.identityContent), '[relative] control: a server started in the project previews the theme\'s 13px step')
  expect(got.payload && !JSON.stringify(got).includes('config-load-error') && got.payload.identityContent === want.payload?.identityContent, '[relative] `dna mcp --cwd=rel/web` started above it: the same identity', () => JSON.stringify(got).slice(0, 1200))
  expect(viaArg.payload && !JSON.stringify(viaArg).includes('config-load-error') && viaArg.payload.identityContent === want.payload?.identityContent, '[relative] a call\'s relative cwd argument: the same identity', () => JSON.stringify(viaArg).slice(0, 1200))
}

// ── [cache] — review F3: a config is loaded once per bytes, however many calls ask ──
const alive = (pid) => { try { process.kill(pid, 0); return true } catch { return false } }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function gone(pid, ms = 5000) { for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) if (!alive(pid)) return true; return !alive(pid) }
const PID_LINE = "require('fs').appendFileSync(require('path').join(__dirname, 'pids'), process.pid + '\\n')\n"
const pidsOf = (root) => { try { return fs.readFileSync(path.join(root, 'pids'), 'utf8').split('\n').filter(Boolean).map(Number) } catch { return [] } }
const marked = (mark) => `${PID_LINE}console.error('${mark}')\nmodule.exports = { theme: { spacing: { 13: '13px' } } }\n`
{
  const C = path.join(BASE, 'cache'), O = path.join(BASE, 'overlap')
  project(C, marked('CACHE-MARK-1'))
  project(O, marked('OVERLAP-MARK'))
  const s = await startSession(C, { processCwd: ELSE })
  const count = (mark) => s.stderr().split(mark).length - 1
  const a = await s.call('dna_start_preview', {})
  const b = await s.call('dna_check', { audit: true })
  expect(a.payload?.status === 'draft' && b.payload && count('CACHE-MARK-1') === 1, `[cache] two sequential calls (one of them a full dna_check, several model builds): the config loaded once (printed ${count('CACHE-MARK-1')} time(s))`)
  const [o1, o2] = await Promise.all([s.call('dna_start_preview', { cwd: O }), s.call('dna_start_preview', { cwd: O })])
  expect(o1.payload?.status === 'draft' && JSON.stringify(o1.payload) === JSON.stringify(o2.payload) && count('OVERLAP-MARK') === 1, `[cache] two overlapping calls: loaded once, the same answer (printed ${count('OVERLAP-MARK')} time(s))`)
  fs.writeFileSync(path.join(C, JS_CONFIG), marked('CACHE-MARK-2'))
  const c = await s.call('dna_start_preview', {})
  expect(c.payload?.status === 'draft' && count('CACHE-MARK-2') === 1 && count('CACHE-MARK-1') === 1, `[cache] the config edited: loaded again, once (printed ${count('CACHE-MARK-2')} time(s))`)
  await s.close()
  const pids = [...pidsOf(C), ...pidsOf(O)]
  expect(pids.length === 3, `[cache] three loads in all (${pids.length})`)
  for (const pid of pids) expect(await gone(pid), `[cache] the process ${pid} the config loaded in is gone`)
}

// ── [slow] — review round 2: a slow top level with a function section is imported twice (the
// child, then the theme-function worker); it is bounded once, as from the CLI ──
{
  const W = path.join(BASE, 'slow')
  project(W, "const u = Date.now() + 2000\nwhile (Date.now() < u) {}\nmodule.exports = { theme: { spacing: () => ({ 13: '13px' }) } }\n")
  const s = await startSession(W, { processCwd: ELSE })
  const r = await s.call('dna_resolve', { value: '13px' })
  await s.close()
  expect(r.payload?.status === 'resolved' && !JSON.stringify(r).includes('config-load-error'), '[slow] dna_resolve 13px from a server started elsewhere: resolved through the theme function', () => JSON.stringify(r).slice(0, 1200))
}

// ── [killed] — review F2: the server ended by a signal leaves no child running ──
for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP', 'SIGKILL']) {
  const L = path.join(BASE, `loop-${signal}`)
  project(L, `${PID_LINE}for (;;) {}\nmodule.exports = { theme: {} }\n`)
  const s = await startSession(L, { processCwd: ELSE })
  s.call('dna_start_preview', {}) // never answers: the server is ended while the child loops
  let pid
  for (const end = Date.now() + 15000; !pid && Date.now() < end; await sleep(50)) pid = pidsOf(L)[0]
  expect(pid > 0 && alive(pid), `[killed] ${signal}: control: the child is running (pid ${pid})`)
  const ended = await s.signal(signal)
  expect(ended.signal === signal && ended.code === null, `[killed] ${signal}: the server still ends by the signal (got ${JSON.stringify(ended)})`)
  // The server kills its children as it ends: the child is gone at once — sooner than its own
  // watchdog (about once a second) would notice. SIGKILL runs no clean-up in the server: then
  // the watchdog is what ends it.
  expect(pid > 0 && await gone(pid, signal === 'SIGKILL' ? 6000 : 400), `[killed] ${signal}: ...and the child is gone${signal === 'SIGKILL' ? ' (its watchdog)' : ' at once (the server ended it)'}`)
  if (pid && alive(pid)) process.kill(pid, 'SIGKILL') // never leave one behind
}

fs.rmSync(BASE, { recursive: true, force: true })
console.log(failures ? `\n${failures} failure(s)` : '\nall passed')
process.exit(failures ? 1 : 0)
