#!/usr/bin/env node
/**
 * Issue #502 (items 1 and 2) — dna says when it runs the project's Tailwind config, and
 * `--no-exec-config` / `execConfig: false` runs none of it.
 *
 * The fixture's `tailwind.config.js` appends to a marker file when it is imported, so "was the // generic-ok: test fixture, not a consumer path
 * config's code run" is a fact about the file system, not about dna's own output.
 *
 *   A. `dna start`: the marker appears AND one `dna: loading tailwind.config.js (this runs the
 *      file's code)` line is on stderr (not stdout), once although the model is built twice.
 *   B. `dna start --no-exec-config`: no marker, no disclosure line, the theme named
 *      `not loaded (exec disabled)`.
 *   C. `dna check --json`: stdout stays one JSON document with the disclosure on stderr;
 *      with the flag, no marker and the theme named in `skipped.configLoad`.
 *   D. `dna doctor`, `dna resolve`: the flag is accepted and nothing runs; without it, it runs.
 *   E. the worker (theme functions) and the child process (`dna mcp` for another root): with
 *      the flag neither imports the file; without it the disclosure is printed once, not twice.
 *   F. MCP tools: `execConfig: false` per call, over a server whose default runs the config.
 *   G. the rules that need Tailwind's answer are named as not run (`exec-disabled`), and the
 *      project's Tailwind is not asked.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { checkToolGroup } from '../mcp/tools/check-tools.mjs'
import { doctorToolGroup } from '../mcp/tools/doctor-tools.mjs'
import { resolveToolGroup } from '../mcp/tools/resolve-tools.mjs'
import { startToolGroup } from '../mcp/tools/start-tools.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const DNA_BIN = path.join(HERE, '..', 'bin', 'dna.mjs')
const CORE = path.join(HERE, '..', 'core', 'index.mjs')
let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
console.log('\nexec-config (issue #502) — the Tailwind config run is disclosed, and --no-exec-config runs none of it')

const LINE = "dna: loading tailwind.config.js (this runs the file's code)"
const count = (text, needle) => text.split(needle).length - 1
const CSS = ':root { --ink: #111111; }\n.a { color: var(--ink); font-size: 16px; padding: 12px; }\n'

/** A project whose tailwind.config.js appends to `marker` when imported. `fn`: a theme section
 *  written as a function, so the worker thread imports the config too. */
function mktmp(name, { fn = false, files = {} } = {}) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `dna-exec-${name}-`)))
  const marker = path.join(tmp, 'ran.marker')
  fs.mkdirSync(path.join(tmp, 'styles'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'styles', 'app.css'), CSS)
  fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), JSON.stringify({ includePaths: ['styles', 'src'], tokenSources: ['styles/app.css', 'tailwind.config.*'] }))
  const spacing = fn ? `spacing: ({ theme }) => ({ gutter: '12px', wide: '28px' })` : `spacing: { gutter: '12px', wide: '28px' }`
  fs.writeFileSync(path.join(tmp, 'tailwind.config.js'), `require('node:fs').appendFileSync(${JSON.stringify(marker)}, 'x')\nmodule.exports = { theme: { ${spacing}, colors: { brand: '#123456' } } }\n`) // generic-ok: test fixture, not a consumer path
  for (const [f, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(tmp, f)), { recursive: true }); fs.writeFileSync(path.join(tmp, f), text) }
  return { tmp, marker, ran: () => (fs.existsSync(marker) ? fs.readFileSync(marker, 'utf8').length : 0) }
}
const dna = (tmp, args) => {
  const r = spawnSync(process.execPath, [DNA_BIN, ...args], { cwd: tmp, encoding: 'utf8' })
  return { out: r.stdout, err: r.stderr, code: r.status }
}
const reset = (p) => fs.rmSync(p.marker, { force: true })
const payloadOf = (res) => JSON.parse(res.content[0].text)
function fakeServer() { const tools = {}; return { tools, tool: (name, _d, _s, handler) => { tools[name] = handler } } }
async function quiet(fn) {
  const o = console.log, e = console.error
  console.log = () => {}; console.error = () => {}
  try { return await fn() } finally { console.log = o; console.error = e }
}

// ── A. without the flag ───────────────────────────────────────────────────────────
{
  const p = mktmp('on')
  const r = dna(p.tmp, ['start'])
  expect(r.code === 0, '[start] exits 0')
  expect(p.ran() > 0, '[start] the config was imported: its marker is there')
  expect(count(r.err, LINE) === 1, `[start] the disclosure line is on stderr exactly once although the model is built twice (stderr: ${JSON.stringify(r.err)})`)
  expect(!r.out.includes('dna: loading'), '[start] ...and not on stdout')
  reset(p)
  // ── C. check --json: stdout stays one document ──
  const j = dna(p.tmp, ['check', '--audit', '--json'])
  let doc = null
  try { doc = JSON.parse(j.out) } catch { /* reported below */ }
  expect(doc != null, `[check --json] stdout is still exactly one JSON document (#494)`)
  expect(count(j.err, LINE) === 1 && p.ran() > 0, '[check --json] the disclosure is on stderr, once, and the config ran')
  reset(p)
  const jn = dna(p.tmp, ['check', '--audit', '--json', '--no-exec-config'])
  let dn = null
  try { dn = JSON.parse(jn.out) } catch { /* reported below */ }
  expect(dn != null && p.ran() === 0 && !jn.err.includes('dna: loading'), '[check --json --no-exec-config] still one JSON document; no marker, no disclosure line')
  const skip = dn?.skipped?.configLoad?.[0]
  expect(skip?.file === 'tailwind.config.js' && /not loaded \(exec disabled\)/.test(skip.detail), `[check --json --no-exec-config] the theme is named in skipped.configLoad (got ${JSON.stringify(dn?.skipped)})`) // generic-ok: test fixture, not a consumer path
  const hum = dna(p.tmp, ['check', '--audit', '--only=lint', '--no-exec-config'])
  expect(p.ran() === 0 && /not loaded \(exec disabled\)/.test(hum.out), `[check --no-exec-config] the human output names it (got:\n${hum.out})`)
  // ── D. doctor, resolve ──
  const d = dna(p.tmp, ['doctor', '--no-exec-config'])
  expect(p.ran() === 0 && d.code === 0 && /not loaded \(exec disabled\)/.test(d.out), `[doctor --no-exec-config] nothing runs and the theme-config line says why (got:\n${d.out})`)
  const rs = dna(p.tmp, ['resolve', '#123456', '--no-exec-config'])
  expect(p.ran() === 0 && !/unknown flag/.test(rs.err), `[resolve --no-exec-config] accepted, nothing runs (stderr ${JSON.stringify(rs.err)})`)
  dna(p.tmp, ['doctor'])
  expect(p.ran() > 0, '[doctor] without the flag the config runs')
  reset(p)
  dna(p.tmp, ['resolve', '#123456'])
  expect(p.ran() > 0, '[resolve] without the flag the config runs')
}

// ── B. start --no-exec-config ─────────────────────────────────────────────────────
{
  const p = mktmp('off')
  const r = dna(p.tmp, ['start', '--no-exec-config'])
  expect(r.code === 0 && p.ran() === 0, '[start --no-exec-config] exits 0 and the config never ran: no marker')
  expect(!r.err.includes('dna: loading') && !r.out.includes('dna: loading'), '[start --no-exec-config] no disclosure line: nothing was loaded')
  expect(/not loaded \(exec disabled\)/.test(r.out), `[start --no-exec-config] the theme is named not loaded (got:\n${r.out})`)
  expect(/colors?|palette/.test(fs.readFileSync(path.join(p.tmp, '.dna/identity.yaml'), 'utf8')) || fs.existsSync(path.join(p.tmp, '.dna/identity.yaml')), '[start --no-exec-config] the identity is still written from the stylesheet')
}

// ── E. the worker and the child process ───────────────────────────────────────────
{
  const p = mktmp('worker', { fn: true })
  dna(p.tmp, ['start', '--no-exec-config'])
  expect(p.ran() === 0, '[worker] a theme function in the config, --no-exec-config: neither dna\'s thread nor the worker imported it')
  const on = dna(p.tmp, ['start', '--force'])
  expect(p.ran() >= 2, `[worker] without the flag the worker imports it again (marker length ${p.ran()}): the positive control`)
  expect(count(on.err, LINE) === 1, `[worker] ...and the worker adds no second disclosure line (stderr ${JSON.stringify(on.err)})`)
}
{
  // the child process of #448: a root that is not the process's directory
  const p = mktmp('child', { fn: true })
  const other = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dna-exec-elsewhere-')))
  const script = (withFlag) => `
    import { loadThemeConfigInItsRoot, buildModel, loadConfig, setExecConfig } from ${JSON.stringify(CORE)}
    ${withFlag ? 'setExecConfig(false)' : ''}
    loadThemeConfigInItsRoot(true)
    const root = ${JSON.stringify(p.tmp)}
    const m = await buildModel(loadConfig(root) ?? { tokenSources: ['tailwind.config.*'] }, root)
    console.log(JSON.stringify(m.tokenConfig))
  `
  const run = (withFlag) => {
    const file = path.join(other, `run-${withFlag ? 'off' : 'on'}.mjs`) // a file, not -e: the child process inherits the parent's Node options
    fs.writeFileSync(file, script(withFlag))
    return spawnSync(process.execPath, [file], { cwd: other, encoding: 'utf8' })
  }
  const off = run(true)
  expect(p.ran() === 0 && /not loaded \(exec disabled\)/.test(off.stdout), `[child process] with the flag the other root's config is not loaded in a child either (got ${off.stdout}${off.stderr})`)
  const on = run(false)
  expect(p.ran() > 0 && JSON.parse(on.stdout.trim().split('\n').pop()).loaded === true, `[child process] without it the child loads it (${on.stdout}${on.stderr})`)
  expect(count(on.stderr, LINE) === 1, `[child process] and the line is printed once, by the parent, not again by the child (stderr ${JSON.stringify(on.stderr)})`)
}

// ── F. MCP tools ──────────────────────────────────────────────────────────────────
{
  const p = mktmp('mcp')
  const server = fakeServer()
  for (const g of [checkToolGroup, doctorToolGroup, resolveToolGroup, startToolGroup]) g.register(server, async () => ({ root: p.tmp }))
  const check = payloadOf(await quiet(() => server.tools.dna_check({ audit: true, cwd: p.tmp, only: ['lint'], execConfig: false })))
  expect(p.ran() === 0 && /not loaded \(exec disabled\)/.test(JSON.stringify(check.skipped?.configLoad ?? [])), `[mcp dna_check] execConfig: false runs nothing and names the theme (got ${JSON.stringify(check.skipped)})`)
  await quiet(() => server.tools.dna_doctor({ cwd: p.tmp, execConfig: false }))
  await quiet(() => server.tools.dna_resolve({ value: '#123456', cwd: p.tmp, execConfig: false }))
  await quiet(() => server.tools.dna_start_preview({ cwd: p.tmp, force: true, execConfig: false }))
  expect(p.ran() === 0, '[mcp] dna_doctor, dna_resolve and dna_start_preview with execConfig: false run nothing either')
  await quiet(() => server.tools.dna_doctor({ cwd: p.tmp }))
  expect(p.ran() > 0, '[mcp dna_doctor] a call that gives no execConfig keeps the server default: it runs the config')
}

// ── G. the rules that ask the project's Tailwind ──────────────────────────────────
{
  const p = mktmp('utility', { files: {
    'node_modules/tailwindcss/package.json': JSON.stringify({ name: 'tailwindcss', version: '3.4.1', main: 'index.js' }),
    'node_modules/tailwindcss/index.js': `require('node:fs').appendFileSync(${JSON.stringify(path.join(os.tmpdir(), 'unused'))}, 'x')\n`,
    'src/a.tsx': `export const A = () => <div className="text-heding p-2">x</div>\n`, // generic-ok: test fixture, not a consumer path
  } })
  dna(p.tmp, ['start', '--no-exec-config'])
  const r = dna(p.tmp, ['check', '--audit', '--only=lint', '--json', '--no-exec-config'])
  let doc = null
  try { doc = JSON.parse(r.out) } catch { /* reported below */ }
  const notRun = doc?.rulesNotRun ?? []
  expect(p.ran() === 0, '[utility rules] nothing ran the config')
  expect(notRun.some((n) => n.rule === 'unknown-utility' && n.reason === 'exec-disabled' && /exec disabled/.test(n.detail)), `[utility rules] unknown-utility is named as not run, reason exec-disabled (got ${JSON.stringify(notRun)})`)
}

// ── H. the cn() helper (cn.module) is project code too ────────────────────────────
{
  const CN = "require('node:fs').appendFileSync(MARKER, 'x')\nmodule.exports = { cn: (...a) => a.filter(Boolean).join(' ') }\n" // generic-ok: test fixture helper
  const p = mktmp('cn')
  const cnMarker = path.join(p.tmp, 'cn.marker')
  fs.mkdirSync(path.join(p.tmp, 'lib'), { recursive: true })
  fs.writeFileSync(path.join(p.tmp, 'lib', 'cn.cjs'), CN.replace('MARKER', JSON.stringify(cnMarker)))
  fs.writeFileSync(path.join(p.tmp, 'ds-lint.config.json'), JSON.stringify({ includePaths: ['styles'], tokenSources: ['styles/app.css', 'tailwind.config.*'], cn: { module: 'lib/cn.cjs' } }))
  dna(p.tmp, ['start', '--no-exec-config'])
  const cnRan = () => (fs.existsSync(cnMarker) ? fs.readFileSync(cnMarker, 'utf8').length : 0)
  const off = dna(p.tmp, ['check', '--only=cn', '--no-exec-config'])
  expect(cnRan() === 0 && p.ran() === 0, '[cn --no-exec-config] neither the cn() helper nor the theme config was imported: no marker')
  expect(/check:cn — did not run \(exec disabled\)/.test(off.out) && off.code === 2, `[cn --only=cn --no-exec-config] the step names itself as not run, and an explicit --only that did not run is exit 2 (exit ${off.code}: ${off.out.split('\n')[0]})`)
  const audit = dna(p.tmp, ['check', '--audit', '--no-exec-config'])
  expect(cnRan() === 0 && audit.code !== 2 && /check:cn — did not run \(exec disabled\)/.test(audit.out), `[cn] a run that did not ask for cn names the step and keeps its own exit code (exit ${audit.code})`)
  const j = JSON.parse(dna(p.tmp, ['check', '--audit', '--json', '--no-exec-config']).out)
  expect(j.steps?.cn?.reason === 'exec-disabled' && j.steps.cn.status === 'no-op', `[cn --json] steps.cn is a no-op with reason exec-disabled (got ${JSON.stringify(j.steps?.cn)})`)
  const on = dna(p.tmp, ['check', '--only=cn'])
  expect(cnRan() > 0, '[cn] without the flag the helper is imported: the positive control')
  expect(count(on.err, "dna: loading lib/cn.cjs (this runs the file's code)") === 1, `[cn] ...and the same disclosure line names it, once (stderr ${JSON.stringify(on.err)})`)
  fs.rmSync(cnMarker, { force: true })
  const srv = fakeServer()
  checkToolGroup.register(srv, async () => ({ root: p.tmp }))
  const m = payloadOf(await quiet(() => srv.tools.dna_check({ audit: true, cwd: p.tmp, only: ['cn'], execConfig: false })))
  expect(cnRan() === 0 && m.steps?.cn?.reason === 'exec-disabled', `[cn mcp] execConfig: false does not import it and reports exec-disabled (got ${JSON.stringify(m.steps?.cn)})`)
}

// ── I. no false disclosure: a line only for a file that really runs (review round 1) ──
{
  const CNJS = "require('node:fs').appendFileSync(MARKER, 'x')\nmodule.exports = { cn: (...a) => a.filter(Boolean).join(' ') }\n" // generic-ok: test fixture helper
  const p = mktmp('falseline', { files: {
    'node_modules/tailwindcss/package.json': JSON.stringify({ name: 'tailwindcss', version: '3.4.1', main: 'index.js' }),
    'node_modules/tailwindcss/index.js': 'module.exports = {}\n',
    'src/a.tsx': `export const A = () => <div className="p-2 p-4">x</div>\n`, // generic-ok: test fixture path
  } })
  const cnMarker = path.join(p.tmp, 'cn.marker')
  fs.mkdirSync(path.join(p.tmp, 'lib'), { recursive: true })
  fs.writeFileSync(path.join(p.tmp, 'lib', 'cn.cjs'), CNJS.replace('MARKER', JSON.stringify(cnMarker)))
  fs.writeFileSync(path.join(p.tmp, 'ds-lint.config.json'), JSON.stringify({ includePaths: ['styles', 'src'], tokenSources: ['styles/app.css', 'tailwind.config.*'], cn: { module: 'lib/cn.cjs' } })) // generic-ok: test fixture path
  dna(p.tmp, ['start', '--no-exec-config'])
  const off = dna(p.tmp, ['check', '--audit', '--only=lint', '--no-exec-config'])
  expect(!off.err.includes('dna: loading') && !fs.existsSync(cnMarker) && p.ran() === 0, `[no false line] Tailwind 3 + cn.module + a contradicting string, --no-exec-config: no "dna: loading" line, and nothing ran (stderr ${JSON.stringify(off.err)})`)
  // in one long-lived process (what dna mcp is): a call with execConfig:false must not use up the line
  const srv = fakeServer()
  checkToolGroup.register(srv, async () => ({ root: p.tmp }))
  const seen = []; let afterOff, afterOn
  const write = process.stderr.write
  process.stderr.write = function (chunk, ...rest) { seen.push(String(chunk)); return typeof rest.at(-1) === 'function' ? rest.at(-1)() || true : true }
  try {
    await quiet(() => srv.tools.dna_check({ audit: true, cwd: p.tmp, only: ['lint'], execConfig: false }))
    afterOff = seen.join('')
    await quiet(() => srv.tools.dna_check({ audit: true, cwd: p.tmp, only: ['lint'], execConfig: true }))
    afterOn = seen.join('')
  } finally { process.stderr.write = write }
  expect(!afterOff.includes('dna: loading'), '[no false line] mcp: the execConfig:false call printed no line')
  expect(afterOn.includes("dna: loading lib/cn.cjs (this runs the file's code)"), `[no false line] mcp: a later execConfig:true call still announces the cn helper (stderr ${JSON.stringify(afterOn)})`)
}

// ── J. Tailwind 4 @config and @plugin files are announced, and stopped by the flag ───
{
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dna-exec-tw4-')))
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'fixture', private: true }))
  const npm = process.env.npm_execpath && fs.existsSync(process.env.npm_execpath) ? [process.execPath, [process.env.npm_execpath]] : [process.platform === 'win32' ? 'npm.cmd' : 'npm', []]
  const inst = spawnSync(npm[0], [...npm[1], 'install', '--offline', '--no-audit', '--no-fund', '--ignore-scripts', '--no-package-lock', '--loglevel=error', 'tailwindcss@4.1.11'], { cwd: dir, encoding: 'utf8', timeout: 90_000, env: { ...process.env, npm_config_dry_run: undefined } }) // #524 (m): a dry-run install installs nothing
  if (inst.error || inst.status !== 0) console.log(`  - skipped: real Tailwind 4 — not installable offline from the npm cache (${(inst.error?.message ?? inst.stderr ?? '').split('\n').find(Boolean)})`)
  else {
    const m1 = path.join(dir, 'legacy.marker'), m2 = path.join(dir, 'noise.marker')
    fs.mkdirSync(path.join(dir, 'styles'), { recursive: true }); fs.mkdirSync(path.join(dir, 'src'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'styles', 'app.css'), ':root { --ink: #111111; }\n@import "tailwindcss";\n@config "./legacy.config.js";\n@plugin "./noise.js";\n.a { color: var(--ink); font-size: 16px; }\n') // generic-ok: test fixture
    fs.writeFileSync(path.join(dir, 'styles', 'legacy.config.js'), `require('node:fs').appendFileSync(${JSON.stringify(m1)}, 'x')\nmodule.exports = { theme: { extend: {} } }\n`) // generic-ok: test fixture
    fs.writeFileSync(path.join(dir, 'styles', 'noise.js'), `require('node:fs').appendFileSync(${JSON.stringify(m2)}, 'x')\nmodule.exports = function () {}\n`)
    fs.writeFileSync(path.join(dir, 'src', 'a.tsx'), `export const A = () => <div className="text-heding">x</div>\n`) // generic-ok: test fixture path
    fs.writeFileSync(path.join(dir, 'ds-lint.config.json'), JSON.stringify({ includePaths: ['styles', 'src'], tokenSources: ['styles/app.css'] })) // generic-ok: test fixture path
    dna(dir, ['start'])
    for (const f of [m1, m2]) fs.rmSync(f, { force: true })
    const off = dna(dir, ['check', '--audit', '--only=lint', '--no-exec-config'])
    expect(!fs.existsSync(m1) && !fs.existsSync(m2) && !off.err.includes('dna: loading'), `[tailwind 4] --no-exec-config: neither the @config nor the @plugin file ran, and no line (stderr ${JSON.stringify(off.err)})`)
    const on = dna(dir, ['check', '--audit', '--only=lint'])
    expect(fs.existsSync(m1) && fs.existsSync(m2), '[tailwind 4] without the flag Tailwind 4 loads both files: the positive control')
    expect(count(on.err, "dna: loading styles/legacy.config.js (this runs the file's code)") === 1 && count(on.err, "dna: loading styles/noise.js (this runs the file's code)") === 1, `[tailwind 4] ...and each is announced once, before it runs (stderr ${JSON.stringify(on.err)})`)
  }
  fs.rmSync(dir, { recursive: true, force: true })
}

// ── K. inventory, similar and allow accept the flag without a warning ───────────────
{
  const p = mktmp('noop')
  for (const args of [['inventory'], ['similar'], ['allow', 'type', '16']]) {
    const r = dna(p.tmp, [...args, '--no-exec-config'])
    expect(!/unknown flag/.test(r.err) && p.ran() === 0, `[no-op flag] dna ${args[0]} --no-exec-config: accepted without an unknown-flag warning, nothing ran (stderr ${JSON.stringify(r.err.slice(0, 120))})`)
  }
}

console.log(failures ? `\n✗ exec-config: ${failures} failure(s)\n` : '\n✓ exec-config: all checks passed\n')
process.exit(failures ? 1 : 0)
