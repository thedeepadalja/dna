#!/usr/bin/env node
/**
 * Issue #261 (item 4) — a theme config that one of its own imports imports back, and the
 * rule behind it: no uncaught error may end a `dna mcp` server.
 *
 * The case: an ESM-syntax `.js` config in a CommonJS package is evaluated in memory
 * (#260), where it has no module identity. A dependency that imports the config FILE makes
 * Node load it as CommonJS, which it is not. With a default or side-effect import the
 * dependency's own import still resolved, so the load was reported as LOADED — `dna check`
 * printed `✓` — and Node then rejected a promise nobody held with `SyntaxError: Cannot use
 * import statement outside a module`. The one-shot CLI had exited by then (exit 0). A
 * `dna mcp` server answered that one call and died; every later call failed with a closed
 * transport and no reason.
 *
 * Now: a named `config-load-error` that says it is a cycle, on every Node, in the CLI and
 * in the server, found by READING the config's imports before anything is loaded — and the
 * same verdict on every model build of a process; and a last-resort guard in `dna mcp` for
 * any error nothing caught, which ends the server when the client is gone instead.
 *
 * `"type": "commonjs"` forces the in-memory path on every Node (it switches off the
 * module-syntax detection newer Nodes have), so this runs the same on 18.17 and 22.
 *
 * Covers:
 *   A. the CLI: side-effect, default and named import-back → `config-load-error` naming
 *      the importing file, never `✓`, no stack trace, on EVERY step of a full `dna check`
 *      (no `✓ check:cn` over a theme the same run called unread), and `dna start --force`
 *      adds nothing only the theme declares;
 *   B. a real stdio session, for each: the first call answers and names the cycle, the
 *      server is alive, the second and third calls answer;
 *   C. the shapes: a cycle two files deep, through `export * from`, through a CommonJS
 *      `require()`; and what is NOT a cycle (an acyclic helper, a dependency Node refuses
 *      for its own syntax, a lazy dynamic import-back);
 *   D. one verdict per content per process: N model builds in one process all report the
 *      cycle — and the same holds for a missing package and a throwing config;
 *   E. the loader installs no process listener and yields no event-loop turn: a config
 *      that LOADS, with a dependency that leaves a rejection unhandled, gives the stdout
 *      and exit code of the same project without that rejection, in every
 *      `--unhandled-rejections` mode (what the tool did before #261);
 *   F. the guard over stdio: an unhandled rejection and a timer throw are reported and
 *      survived; a repeating one is rate-limited;
 *   G. the client goes away: killed mid-call (with and without project code holding a
 *      timer) → the server is gone within seconds; stdin ending with calls still owed →
 *      they are answered, then the server exits 0;
 *   H. the guard itself, in-process: the fatal / not-fatal rule, the rate limit, no
 *      re-entry from a report that throws, clean uninstall.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { startSession, sleep } from './fixtures/mcp-stdio-session.mjs'
import { spawn } from 'node:child_process'
import { installLastResortGuard, fatalReason, exitWhenClientGone, REPORT_FIRST } from '../mcp/server.mjs'

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const DNA_BIN = path.join(PKG, 'bin', 'dna.mjs')
let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
console.log('\nmcp-config-cycle (issue #261) — a cyclic theme config is a named load error, and no uncaught error ends dna mcp')

const JS_CONFIG = ['tailwind', 'config', 'js'].join('.')
const CONFIG = `import { size } from './helper.mjs'\nexport default { theme: { fontSize: { display: size } } }\n`
const HELPERS = {
  'side-effect': `import './${JS_CONFIG}'\nexport const size = '40px'\n`,
  default: `import config from './${JS_CONFIG}'\nexport const size = '40px'\nexport const read = () => config\n`,
  named: `import { theme } from './${JS_CONFIG}'\nexport const size = '40px'\nexport const read = () => theme\n`,
}

function mktmp(name, files) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `dna-mcpcycle-${name}-`)))
  fs.mkdirSync(path.join(tmp, 'styles'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'styles', 'app.css'), ':root { --ink: #111111; }\n.a { color: var(--ink); font-size: 40px; }\n')
  fs.writeFileSync(path.join(tmp, 'package.json'), JSON.stringify({ type: 'commonjs' }))
  fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), JSON.stringify({ engine: 'old', includePaths: ['styles'], tokenSources: ['styles/app.css', 'tailwind.config.*'] }))
  for (const [rel, text] of Object.entries(files)) fs.writeFileSync(path.join(tmp, rel), text)
  return tmp
}
const dna = (tmp, args) => {
  const r = spawnSync(process.execPath, [DNA_BIN, ...args], { cwd: tmp, encoding: 'utf8' })
  return { out: r.stdout, err: r.stderr, code: r.status }
}
const CYCLE_RE = /is imported back by helper\.mjs \(an import cycle\)/
const configLoad = (payload) => payload?.skipped?.configLoad?.[0]

for (const [kind, helper] of Object.entries(HELPERS)) {
  const tmp = mktmp(kind, { [JS_CONFIG]: CONFIG, 'helper.mjs': helper })

  // ── A. the CLI ──
  const check = dna(tmp, ['check', '--audit', '--only=lint'])
  expect(!/✓ ds-lint clean/.test(check.out) && / · 1 theme config not loaded$/m.test(check.out), `[${kind}] CLI: \`dna check\` does not report the config as loaded (got: ${check.out.split('\n').find((l) => l.includes('ds-lint'))})`)
  const line = check.out.split('\n').find((l) => l.includes('config-load-error')) ?? ''
  expect(new RegExp(`⚠ config-load-error: tailwind\\.config\\.js — tailwind\\.config\\.js ${CYCLE_RE.source}`).test(line) && /Rename it to \.mjs, set "type": "module" in its package\.json, or remove the import of the config/.test(line), `[${kind}] CLI: the error names the cycle, the file that imports the config back, and what to do (got: ${line.trim().slice(0, 220)})`)
  expect(!line.includes(tmp), `[${kind}] CLI: ...with no absolute project path in it`)
  expect(check.code === 1 && /ERROR +arbitrary-values +styles\/app\.css:2 +font-size: 40px/.test(check.out), `[${kind}] CLI: 40px is NOT accepted as a theme step — the theme was not read (exit ${check.code})`)
  expect(!/^SyntaxError|^\s+at .*node:internal/m.test(check.err), `[${kind}] CLI: no stack trace on stderr (got: ${check.err.split('\n').filter((l) => /SyntaxError|^\s+at /.test(l)).slice(0, 2).join(' | ') || 'none'})`)
  const doctor = dna(tmp, ['doctor'])
  expect(/⚠ theme-config: tailwind\.config\.js could not be loaded \(config-load-error\)/.test(doctor.out) && doctor.code === 0, `[${kind}] CLI: \`dna doctor\` reports the same thing`)

  // A full `dna check` builds the model once per step, in one process. The second build
  // used to "load" the config (Node had its dependency cached by then), so the cn step
  // printed ✓ over the two size tokens only the theme declares.
  const steps = mktmp(`${kind}-steps`, { [JS_CONFIG]: CONFIG, 'helper.mjs': helper })
  fs.mkdirSync(path.join(steps, 'lib'))
  fs.writeFileSync(path.join(steps, 'lib', 'cn.mjs'), `export const cn = (...c) => { const out = []; for (const x of c) { if (/^text-(display|body)$/.test(x)) for (let i = out.length - 1; i >= 0; i--) if (/^text-(display|body)$/.test(out[i])) out.splice(i, 1); out.push(x) } return out.join(' ') }\n`)
  fs.writeFileSync(path.join(steps, 'ds-lint.config.json'), JSON.stringify({ engine: 'old', includePaths: ['styles'], tokenSources: ['styles/app.css', 'tailwind.config.*'], cn: { module: 'lib/cn.mjs' } }))
  fs.writeFileSync(path.join(steps, 'check-rendered.config.json'), JSON.stringify({ scopePaths: ['styles'], routes: [] }))
  const full = dna(steps, ['check', '--audit'])
  const named = full.out.split('\n').filter((l) => /⚠ config-load-error: tailwind\.config\.js — /.test(l))
  expect(named.length === 3 && named.every((l) => CYCLE_RE.test(l)), `[${kind}] CLI: a full \`dna check --audit\` names the cycle on every step that built the model — lint, cn, render (got ${named.length} line(s))`)
  expect(!/✓ check:cn/.test(full.out) && /check:cn — nothing to check \(identity has 0 size token\(s\)/.test(full.out), `[${kind}] CLI: ...and the cn step does not pair, let alone tick, tokens of a theme the run called unread (got: ${full.out.split('\n').filter((l) => /check:cn/.test(l)).join(' | ')})`)

  // `dna start --force` builds it twice. The second build must not hand the theme over.
  const start = dna(steps, ['start'])
  const before = fs.readFileSync(path.join(steps, '.dna/identity.yaml'), 'utf8')
  const force = dna(steps, ['start', '--force'])
  const after = fs.readFileSync(path.join(steps, '.dna/identity.yaml'), 'utf8')
  expect(/config-load-error/.test(start.out) && !/^ {4}display:/m.test(before), `[${kind}] CLI: \`dna start\` names the cycle and extracts no theme step`)
  expect(/config-load-error/.test(force.out) && after === before && !/\+ display|\+ step-/.test(force.out), `[${kind}] CLI: \`dna start --force\` names it again and adds nothing only the theme declares — identity.yaml byte-identical`)

  // ── B. a real stdio session ──
  const session = await startSession(tmp)
  try {
    const first = await session.call('dna_check', { cwd: tmp, audit: true, only: ['lint'] })
    expect(first.payload?.status === 'fail' && configLoad(first.payload)?.reason === 'config-load-error' && CYCLE_RE.test(configLoad(first.payload).detail), `[${kind}] MCP: the first call answers, with the named config-load-error (got ${JSON.stringify(configLoad(first.payload) ?? first).slice(0, 200)})`)
    await sleep(400) // the old death came after the answer, once the stray rejection surfaced
    expect(session.exited() === null, `[${kind}] MCP: the server is still alive after answering (exited: ${JSON.stringify(session.exited())})`)
    const second = await session.call('dna_check', { cwd: tmp, audit: true, only: ['lint'] })
    expect(second.payload?.status === 'fail' && configLoad(second.payload)?.reason === 'config-load-error', `[${kind}] MCP: a second call answers the same (got ${JSON.stringify(second.payload?.status ?? second)})`)
    const third = await session.call('dna_resolve', { cwd: tmp, value: '40px' })
    expect(third.payload?.status === 'not-a-token' && third.payload.configLoad?.[0]?.reason === 'config-load-error', `[${kind}] MCP: a different tool answers too, and carries the same record (got ${JSON.stringify(third.payload ?? third).slice(0, 200)})`)
    await sleep(200)
    expect(session.exited() === null, `[${kind}] MCP: ...and the server is still alive at the end`)
    expect(!/unhandled promise rejection|uncaught exception/.test(session.stderr()), `[${kind}] MCP: the cycle is handled by the loader — the last-resort guard had nothing to report (stderr: ${session.stderr().split('\n').filter((l) => /dna mcp:/.test(l)).join(' | ') || 'no guard line'})`)
  } finally { await session.close() }
}


// ── C. the shapes ────────────────────────────────────────────────────────────────
const lintLine = (tmp) => dna(tmp, ['check', '--audit', '--only=lint']).out.split('\n').find((l) => l.includes('config-load-error')) ?? ''
{
  const deep = mktmp('deep', { [JS_CONFIG]: CONFIG, 'helper.mjs': `export { size } from './sizes.mjs'\n`, 'sizes.mjs': `import './${JS_CONFIG}'\nexport const size = '40px'\n` })
  expect(/is imported back by sizes\.mjs \(an import cycle\)/.test(lintLine(deep)), `[shapes] a cycle two files deep names the file that closes it (got: ${lintLine(deep).trim().slice(0, 150)})`)
  const star = mktmp('star', { [JS_CONFIG]: CONFIG, 'helper.mjs': `export * from './${JS_CONFIG}'\nexport const size = '40px'\n` })
  expect(CYCLE_RE.test(lintLine(star)), `[shapes] \`export * from\` the config is a cycle too (got: ${lintLine(star).trim().slice(0, 150)})`)
  // a CommonJS dependency that require()s the config: Node refuses the file at the
  // dependency, loudly, and that refusal is recognised
  const req = mktmp('require', { [JS_CONFIG]: `import helper from './helper.cjs'\nexport default { theme: { fontSize: { display: helper.size } } }\n`, 'helper.cjs': `require('./${JS_CONFIG}')\nmodule.exports = { size: '40px' }\n` })
  const reqLine = lintLine(req)
  expect(/tailwind\.config\.js is imported back by one of its own imports \(an import cycle\)/.test(reqLine) && !/✓ ds-lint clean/.test(reqLine), `[shapes] a dependency that require()s the config is named as a cycle (got: ${reqLine.trim().slice(0, 200)})`)

  const acyclic = mktmp('acyclic', { [JS_CONFIG]: CONFIG, 'helper.mjs': `export const size = '40px'\n` })
  const ok = dna(acyclic, ['check', '--audit', '--only=lint'])
  expect(ok.code === 0 && /^✓ ds-lint clean/m.test(ok.out) && !/config-load-error/.test(ok.out), `[shapes] a config that imports a helper and is not imported back loads: ✓`)
  const dep = mktmp('esm-dep', { [JS_CONFIG]: `import { size } from './sizes.js'\nexport default { theme: { fontSize: { display: size } } }\n`, 'sizes.js': `export const size = '40px'\n` })
  expect(/config-load-error: tailwind\.config\.js — /.test(lintLine(dep)) && !/import cycle/.test(lintLine(dep)), `[shapes] a dependency Node refuses for its OWN syntax is a load error, not called a cycle (got: ${lintLine(dep).trim().slice(0, 150)})`)
  // a dynamic import-back is lazy: it is the helper's to await and handle, and here it does
  const lazy = mktmp('lazy', { [JS_CONFIG]: CONFIG, 'helper.mjs': `export const size = '40px'\nexport const later = () => import('./${JS_CONFIG}').catch(() => null)\n` })
  const lazyRun = dna(lazy, ['check', '--audit', '--only=lint'])
  expect(lazyRun.code === 0 && /^✓ ds-lint clean/m.test(lazyRun.out), '[shapes] a dynamic import of the config inside a helper is not a static cycle: the config loads')
}

// ── D. one verdict per content, per process ──────────────────────────────────────
{
  const builds = (tmp) => {
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', `
      import { buildModel, themeConfigSkips } from ${JSON.stringify(path.join(PKG, 'core/index.mjs'))}
      const out = []
      for (let i = 0; i < 4; i++) {
        const model = await buildModel({ tokenSources: ['tailwind.config.*'] }, process.cwd())
        out.push({ loaded: model.tokenConfig.loaded, sizes: [...model.fontTokens.keys()], detail: themeConfigSkips(model)[0]?.detail ?? null })
      }
      console.log(JSON.stringify({ out, listeners: [process.listenerCount('unhandledRejection'), process.listenerCount('uncaughtException')] }))
    `], { cwd: tmp, encoding: 'utf8' })
    try { return JSON.parse(r.stdout.trim().split('\n').pop()) } catch { return { out: [], error: r.stderr.slice(0, 300) } }
  }
  for (const [kind, helper] of Object.entries(HELPERS)) {
    const got = builds(mktmp(`stable-${kind}`, { [JS_CONFIG]: CONFIG, 'helper.mjs': helper }))
    expect(got.out.length === 4 && got.out.every((b) => b.loaded === false && b.sizes.length === 0 && CYCLE_RE.test(b.detail)), `[stable ${kind}] four model builds in one process: the cycle every time, never the theme (got ${got.out.map((b) => (b.loaded ? `LOADED ${b.sizes}` : 'cycle')).join(' → ') || got.error})`)
    expect(got.listeners?.join(',') === '0,0', `[stable ${kind}] ...and the loader left no process listener (got ${got.listeners})`)
  }
  // The same rule for any failure: a later build of the same bytes gets the same answer.
  const missing = builds(mktmp('stable-missing', { [JS_CONFIG]: `import plugin from 'not-installed-plugin'\nexport default { theme: { fontSize: { display: '40px' } } }\n` }))
  expect(missing.out.length === 4 && missing.out.every((b) => b.loaded === false && /not-installed-plugin/.test(b.detail)) && new Set(missing.out.map((b) => b.detail)).size === 1, '[stable] a missing package: the same config-load-error on all four builds')
  // a config that throws on its FIRST evaluation only would have "loaded" on the second
  const flaky = builds(mktmp('stable-throw', { [JS_CONFIG]: `import { size } from './helper.mjs'\nif (!globalThis.__dnaSecondTry) { globalThis.__dnaSecondTry = true; throw new Error('first evaluation fails') }\nexport default { theme: { fontSize: { display: size } } }\n`, 'helper.mjs': `export const size = '40px'\n` }))
  expect(flaky.out.length === 4 && flaky.out.every((b) => b.loaded === false && /first evaluation fails/.test(b.detail)), `[stable] a config that threw is not evaluated a second time in the same process (got ${flaky.out.map((b) => (b.loaded ? 'LOADED' : 'error')).join(' → ')})`)
}

// ── E. the loader changes nothing for a config that loads ─────────────────────────
{
  // A dependency leaves a rejection unhandled. Whether that ends the process is Node's
  // business and depends on when the process gets to it; dna's loader must not move that
  // moment (it once waited a turn for it) nor take the decision (it once re-threw).
  const files = (helper) => ({ [JS_CONFIG]: `import { size } from './helper.mjs'\nexport default { theme: { fontSize: { display: size }, spacing: { gutter: '40px' } } }\n`, 'helper.mjs': helper })
  const floating = mktmp('floating', files(`Promise.reject(new Error('UNRELATED-BUG'))\nexport const size = '40px'\n`))
  const clean = mktmp('floating-twin', files(`export const size = '40px'\n`))
  const run = (tmp, mode) => spawnSync(process.execPath, [...(mode ? [`--unhandled-rejections=${mode}`] : []), DNA_BIN, 'resolve', '40px'], { cwd: tmp, encoding: 'utf8' })
  for (const mode of [null, 'none', 'warn', 'warn-with-error-code', 'throw', 'strict']) {
    const a = run(floating, mode), b = run(clean, mode)
    expect(a.status === 0 && b.status === 0 && a.stdout === b.stdout && /^✓ '40px' resolves to:/.test(a.stdout) && !/UNRELATED-BUG/.test(a.stderr), `[unrelated] --unhandled-rejections=${mode ?? '(default)'}: \`dna resolve\` answers exactly as without the floating rejection — exit ${a.status}, same stdout, nothing about it on stderr`)
  }
}

// ── F. the guard, over stdio ─────────────────────────────────────────────────────
for (const [kind, late, reported] of [
  ['rejection', `Promise.reject(new Error('late rejection from the config'))`, /dna mcp: unhandled promise rejection — reported, not fatal; the server is still running:\nError: late rejection from the config/],
  ['timer throw', `setTimeout(() => { throw new Error('late throw from the config') }, 20)`, /dna mcp: uncaught exception — reported, not fatal; the server is still running:\nError: late throw from the config/],
]) {
  const tmp = mktmp('guard', { 'tailwind.config.mjs': `${late}\nexport default { theme: { fontSize: { display: '40px' } } }\n` })
  // without the guard this is what Node does with such a config: the process dies
  const bare = spawnSync(process.execPath, ['--input-type=module', '-e', `await import(${JSON.stringify(path.join(tmp, 'tailwind.config.mjs'))}); await new Promise((r) => setTimeout(r, 200)); console.log('survived')`], { encoding: 'utf8' })
  expect(bare.status !== 0 && !/survived/.test(bare.stdout), `[guard: ${kind}] (control) importing this config in a bare Node process kills it (exit ${bare.status})`)
  const session = await startSession(tmp)
  try {
    const first = await session.call('dna_check', { cwd: tmp, audit: true, only: ['lint'] })
    expect(first.payload?.status === 'pass', `[guard: ${kind}] the call is answered (got ${JSON.stringify(first.payload?.status ?? first)})`)
    await sleep(400)
    expect(session.exited() === null, `[guard: ${kind}] the server survives an error nothing caught (exited: ${JSON.stringify(session.exited())})`)
    expect(reported.test(session.stderr()), `[guard: ${kind}] ...and reports it on stderr, by kind, with the error (got: ${session.stderr().split('\n').filter((l) => /dna mcp:|late/.test(l)).slice(0, 2).join(' | ') || 'nothing'})`)
    const second = await session.call('dna_check', { cwd: tmp, audit: true, only: ['lint'] })
    const third = await session.call('dna_resolve', { cwd: tmp, value: '40px' })
    expect(second.payload?.status === 'pass' && third.payload?.status === 'not-a-token', `[guard: ${kind}] the next calls answer (got ${JSON.stringify([second.payload?.status ?? second, third.payload?.status ?? third])})`)
  } finally { await session.close() }
}
{
  // a config that throws from a timer every 5 ms: reported, counted, not megabytes
  const tmp = mktmp('guard-flood', { 'tailwind.config.mjs': `setInterval(() => { throw new Error('thrown every 5 ms') }, 5)\nexport default { theme: { fontSize: { display: '40px' } } }\n` })
  const session = await startSession(tmp)
  try {
    await session.call('dna_check', { cwd: tmp, audit: true, only: ['lint'] })
    await sleep(1500)
    const err = session.stderr()
    const full = (err.match(/dna mcp: uncaught exception — reported, not fatal/g) || []).length
    expect(full === REPORT_FIRST, `[guard: flood] ~300 identical throws in 1.5 s: ${REPORT_FIRST} are printed in full (got ${full})`)
    expect(/dna mcp: the same uncaught exception keeps occurring — from here it is counted, and the count printed at most every 10 s: Error: thrown every 5 ms/.test(err), '[guard: flood] ...then one line says the rest are counted')
    expect(err.length < 8000, `[guard: flood] ...and stderr stays small (${err.length} bytes)`)
    const after = await session.call('dna_resolve', { cwd: tmp, value: '40px' })
    expect(session.exited() === null && after.payload?.status === 'not-a-token', '[guard: flood] the server is alive and answering through it')
  } finally { await session.close() }
}

// ── G. the client goes away ──────────────────────────────────────────────────────
const alive = (pid) => { try { process.kill(pid, 0); return true } catch { return false } }
async function goneWithin(pid, ms) {
  const t0 = Date.now()
  while (Date.now() - t0 < ms) { if (!alive(pid)) return Date.now() - t0; await sleep(50) }
  return null
}
// A client process that starts `dna mcp` with all three stdio pipes, makes one slow call,
// and reports the server's pid — so the test can SIGKILL the CLIENT and watch the server.
const CLIENT = `
  import { spawn } from 'node:child_process'
  const [bin, cwd] = process.argv.slice(2)
  const server = spawn(process.execPath, [bin, 'mcp', '--cwd=' + cwd], { cwd, stdio: ['pipe', 'pipe', 'pipe'] })
  server.stdout.on('data', () => {}); server.stderr.on('data', () => {})
  const send = (m) => server.stdin.write(JSON.stringify(m) + '\\n')
  send({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'c', version: '0' } } })
  send({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} })
  send({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'dna_check', arguments: { cwd, audit: true, only: ['lint'] } } })
  console.log('SERVER ' + server.pid)
  setInterval(() => {}, 1000)
`
for (const [kind, extra] of [
  ['a slow call', ''],
  // project code that keeps the event loop alive: the server cannot simply run out of work
  ['a slow call, and a timer the config never clears', `setInterval(() => {}, 1000)\n`],
  // ...and one that keeps throwing: every report is a write to a dead stderr
  ['a slow call, and a config that keeps throwing', `setInterval(() => { throw new Error('still throwing') }, 5)\n`],
]) {
  const tmp = mktmp('client-killed', { 'tailwind.config.mjs': `${extra}await new Promise((r) => setTimeout(r, 1500))\nexport default { theme: { fontSize: { display: '40px' } } }\n`, 'client.mjs': CLIENT })
  const client = spawn(process.execPath, [path.join(tmp, 'client.mjs'), DNA_BIN, tmp], { stdio: ['ignore', 'pipe', 'ignore'] })
  const serverPid = await new Promise((resolve) => {
    let out = ''
    client.stdout.on('data', (d) => { out += d; const m = /SERVER (\d+)/.exec(out); if (m) resolve(Number(m[1])) })
    client.on('exit', () => resolve(null))
  })
  await sleep(300) // the call is in flight
  const wasAlive = serverPid != null && alive(serverPid)
  client.kill('SIGKILL')
  const took = serverPid == null ? null : await goneWithin(serverPid, 8000)
  expect(wasAlive && took != null, `[client killed: ${kind}] the server exits once its client is gone (${took == null ? 'STILL RUNNING after 8 s' : `gone after ${took} ms`})`)
  if (serverPid != null && alive(serverPid)) { try { process.kill(serverPid, 'SIGKILL') } catch { /* gone */ } }
}
{
  // stdin that ends with calls still owed: `printf … | dna mcp`. They are answered first.
  const tmp = mktmp('piped', { 'tailwind.config.mjs': `setInterval(() => {}, 1000)\nexport default { theme: { fontSize: { display: '40px' } } }\n` })
  const requests = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'c', version: '0' } } },
    { jsonrpc: '2.0', method: 'notifications/initialized', params: {} },
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'dna_check', arguments: { cwd: tmp, audit: true, only: ['lint'] } } },
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'dna_resolve', arguments: { cwd: tmp, value: '40px' } } },
  ].map((m) => JSON.stringify(m)).join('\n') + '\n'
  const r = spawnSync(process.execPath, [DNA_BIN, 'mcp', `--cwd=${tmp}`], { cwd: tmp, input: requests, encoding: 'utf8', timeout: 20000 })
  const ids = r.stdout.split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l).id } catch { return null } })
  expect(r.status === 0 && [1, 2, 3].every((id) => ids.includes(id)), `[piped] stdin ended right after the requests: all three are answered, then the server exits 0 — though the config holds a timer (exit ${r.status}${r.error ? `, ${r.error.code}` : ''}; answered ${ids})`)
}

// ── H. the guard itself ─────────────────────────────────────────────────────────
// The guard is installed process-wide here, and it swallows what it is built to survive: an
// exception thrown by THIS test between install and uninstall would be reported to a fake
// stream and the script would run on to exit 0 without its summary (#280). So the whole
// section is one try: a throw is a counted failure, and the guards are removed on every path.
let uninstall = null, off = null
try {
{
  const before = [process.listenerCount('unhandledRejection'), process.listenerCount('uncaughtException')]
  const lines = [], exits = []
  const fakeStream = () => { const l = []; return { destroyed: false, on: (e, f) => l.push(f), off: (e, f) => l.splice(l.indexOf(f), 1), listeners: l } }
  const out = fakeStream(), err = fakeStream()
  uninstall = installLastResortGuard({ report: (line) => lines.push(line), exit: (code) => exits.push(code), streams: [out, err] })
  expect(process.listenerCount('unhandledRejection') === before[0] + 1 && process.listenerCount('uncaughtException') === before[1] + 1 && out.listeners.length === 1 && err.listeners.length === 1, '[guard] installs one handler per kind, and an error listener on each protocol stream')
  Promise.reject(new Error('nobody holds this'))
  await sleep(20)
  expect(lines.length === 1 && lines[0].startsWith('dna mcp: unhandled promise rejection — reported, not fatal; the server is still running:\nError: nobody holds this') && exits.length === 0, `[guard] an unhandled rejection is reported once, with its stack, and is not fatal (got ${JSON.stringify(lines.map((l) => l.split('\n').slice(0, 2).join(' / ')))})`)
  setTimeout(() => { throw new TypeError('thrown from a timer') }, 0)
  await sleep(20)
  expect(lines.length === 2 && lines[1].startsWith('dna mcp: uncaught exception — reported, not fatal; the server is still running:\nTypeError: thrown from a timer') && exits.length === 0, '[guard] an uncaught exception is reported once, as that kind')
  Promise.reject('a string, not an Error') // eslint-disable-line prefer-promise-reject-errors
  await sleep(20)
  expect(lines.length === 3 && lines[2].endsWith('a string, not an Error'), '[guard] a non-Error reason is reported as it is')

  // the rate limit: one error object thrown again and again is one stack
  lines.length = 0
  const repeated = new Error('the same one')
  for (let i = 0; i < 40; i++) process.emit('uncaughtException', repeated)
  expect(lines.filter((l) => l.includes('reported, not fatal')).length === REPORT_FIRST && lines.length === REPORT_FIRST + 1 && /keeps occurring — from here it is counted/.test(lines[REPORT_FIRST]), `[guard] 40 identical errors: ${REPORT_FIRST} printed in full, then one line saying the rest are counted (got ${lines.length} line(s))`)
  process.emit('uncaughtException', new Error('a different one'))
  expect(lines.length === REPORT_FIRST + 2 && /a different one/.test(lines[lines.length - 1]), '[guard] a different error is still reported in full')

  // fatal: the protocol streams, a stack overflow, out of memory
  const epipe = Object.assign(new Error('write EPIPE'), { code: 'EPIPE', syscall: 'write', errno: -32 })
  const deadStreams = [{ destroyed: true }, {}], aliveStreams = [{}, {}]
  const writeErrors = [epipe, Object.assign(new Error('x'), { code: 'ERR_STREAM_DESTROYED' }), Object.assign(new Error('x'), { code: 'ERR_STREAM_WRITE_AFTER_END' }), Object.assign(new Error('write EIO'), { syscall: 'write' })]
  expect(writeErrors.every((e) => fatalReason(e, deadStreams)) && fatalReason(epipe, [{}, { writableEnded: true }]) && fatalReason(epipe, [{ errored: new Error('x') }, {}]), '[guard] fatal while a protocol stream is destroyed, errored or ended: EPIPE, ERR_STREAM_DESTROYED, ERR_STREAM_WRITE_AFTER_END, any failed write')
  // #278 item 1 — a failed write of the project's own is not the client going away
  const enospc = Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC', syscall: 'write', errno: -28 })
  expect([...writeErrors, enospc].every((e) => fatalReason(e, aliveStreams) === null), '[guard] NOT fatal while both protocol streams are alive: the same errors, and ENOSPC on a write, are the project\'s own (#278)')
  let overflow; try { (function f() { f() })() } catch (e) { overflow = e }
  expect(fatalReason(overflow) === 'stack overflow' && fatalReason(new Error('JavaScript heap out of memory')) === 'out of memory', '[guard] fatal: a stack overflow, out of memory')
  expect(fatalReason(new Error('anything else')) === null && fatalReason(new RangeError('Invalid array length')) === null && fatalReason('a string') === null && fatalReason(undefined) === null, '[guard] not fatal: every other error')
  lines.length = 0
  out.destroyed = true // the client end of stdout is gone
  process.emit('uncaughtException', epipe)
  expect(exits.length === 1 && exits[0] === 1 && /fatal \(the client end of the stdio streams is gone\); the server is exiting/.test(lines[0] ?? ''), `[guard] a fatal error exits 1 after one line (exits ${JSON.stringify(exits)})`)
  process.emit('unhandledRejection', epipe, Promise.resolve())
  expect(exits.length === 2, '[guard] ...as an unhandled rejection too')
  lines.length = 0
  out.listeners[0](epipe)
  expect(exits.length === 3 && lines.length === 1 && lines[0] === 'dna mcp: the protocol stream (stdout) failed (EPIPE) — the client has stopped reading; the server is exiting', `[guard] an error event on stdout exits 1 after one line naming it (#278; got ${JSON.stringify(lines)})`)
  err.listeners[0](epipe)
  expect(exits.length === 4 && exits.every((c) => c === 1) && lines.length === 1, '[guard] an error event on stderr exits 1, with no line — nowhere is left to write one; neither ever becomes a report')
  uninstall(); uninstall = null
  expect(process.listenerCount('unhandledRejection') === before[0] && process.listenerCount('uncaughtException') === before[1] && out.listeners.length === 0 && err.listeners.length === 0, '[guard] the returned function removes everything it installed')

  // a report that itself throws must not come back through the guard
  let calls = 0
  off = installLastResortGuard({ report: () => { calls++; throw epipe }, exit: () => {}, streams: [] })
  let escaped = null
  try { process.emit('uncaughtException', new Error('reported by something broken')) } catch (e) { escaped = e }
  await sleep(20)
  expect(calls === 1 && escaped === null, `[guard] a report that throws is swallowed where it is made: called once, nothing thrown out of the handler, no loop (called ${calls}×; escaped: ${escaped?.message ?? 'nothing'})`)
  try { process.emit('uncaughtException', new Error('a second error, after the failed report')) } catch (e) { escaped = e }
  expect(calls === 2 && escaped === null, `[guard] ...and the guard still reports the next error (called ${calls}×)`)
  off(); off = null
}
{
  // exitWhenClientGone: not while a call is in flight; once idle, after stdout is flushed
  const listeners = {}
  const stdin = { once: (e, f) => { listeners[e] = f } }
  const writes = []
  const stdout = { write: (chunk, cb) => { writes.push(chunk); cb() } }
  const exits = []
  const registered = {}
  const counted = exitWhenClientGone({ tool: (name, handler) => { registered[name] = handler }, other: 7 }, { stdin, stdout, exit: (c) => exits.push(c) })
  expect(counted.other === 7, '[client gone] the wrapper passes everything but tool() through')
  let finish
  counted.tool('slow', () => new Promise((resolve) => { finish = resolve }))
  const call = registered.slow()
  listeners.end()
  await sleep(30)
  expect(exits.length === 0, '[client gone] stdin ended with a call in flight: the server waits for it')
  finish('done')
  expect((await call) === 'done', '[client gone] ...the call returns its result')
  await sleep(30)
  expect(exits.length === 1 && exits[0] === 0 && writes.length === 1, `[client gone] ...and then the server exits 0, once stdout has taken what was written (exits ${JSON.stringify(exits)})`)
}
} catch (e) {
  failures++
  console.log(`  ✗ [guard] the test itself threw, so the rest of this section did not run: ${e?.stack || e}`)
} finally {
  uninstall?.(); off?.()
}

if (failures) { console.log(`\n✗ mcp-config-cycle: ${failures} check(s) failed`); process.exit(1) }
console.log('\n✓ mcp-config-cycle: all checks passed')
