#!/usr/bin/env node
/**
 * Issue #710 — `dna mcp --no-exec-config` is a CEILING a tool call cannot raise. Before, a call
 * with `execConfig: true` ran the project's theme config (and cn() helper) on a server the user
 * had started in safe mode, so text in an untrusted repository could steer an agent into it.
 *
 * The fixture's `tailwind.config.js` and its cn() helper each append to a marker file when they // generic-ok: test fixture, not a consumer path
 * are imported, so "did project code run" is a fact about the file system. So do a fake
 * `node_modules/typescript` (the project-typescript lookup, #611) and a fake Tailwind 3
 * `node_modules/tailwindcss` (the utility-class rules ask the project's Tailwind in a child,
 * #502), with a component whose classes send the check down that path (#720).
 *
 *   [ceiling]  a REAL `dna mcp --no-exec-config` server (stdio): EVERY tool whose input takes
 *              `execConfig` (read from `tools/list`, so a new tool is covered without editing
 *              this test), called with `execConfig: true`: no marker, a normal result (the call
 *              ran, with execution off), and the one notice line naming the server flag. A call
 *              with no `execConfig`, or `false`, gets no notice and runs nothing either.
 *   [lower]    a default server still honours `execConfig: false`: no marker, no notice.
 *   [default]  a default server with no `execConfig` runs the config as before (the positive
 *              control), and `execConfig: true` there runs it with no notice.
 *   [one gate] in process: under `setExecConfig(false)`, `withExecConfig(true, …)` sees execution
 *              off, and a toy tool registered through `noteExecConfigCeiling` (no code of its own)
 *              gets the ceiling and the notice.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { startSession } from './fixtures/mcp-stdio-session.mjs'
import { setExecConfig, withExecConfig, execConfigEnabled, EXEC_CONFIG_CEILING_NOTICE } from '../core/exec-config.mjs'
import { noteExecConfigCeiling } from '../mcp/server.mjs'

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'dna.mjs')
let failures = 0
const expect = (cond, msg, detail) => {
  if (!cond) { failures++; console.log(`  ✗ ${msg}`); if (detail) console.log(String(typeof detail === 'function' ? detail() : detail).split('\n').map((l) => `      ${l}`).join('\n')) }
  else console.log(`  ✓ ${msg}`)
}
console.log('\nexec-config-ceiling (issue #710) — dna mcp --no-exec-config is a ceiling a call cannot raise')

const write = (root, rel, text) => { const f = path.join(root, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text) }
function project(name) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `dna-ceiling-${name}-`)))
  const marker = path.join(root, 'ran.marker')
  write(root, 'styles/app.css', ':root { --ink: #111111; }\n.a { color: var(--ink); font-size: 16px; padding: 12px; }\n')
  write(root, 'tailwind.config.js', `require('node:fs').appendFileSync(${JSON.stringify(marker)}, 'tw ')\nmodule.exports = { theme: { spacing: { gutter: '12px' }, colors: { brand: '#123456' } } }\n`) // generic-ok: test fixture, not a consumer path
  write(root, 'lib/cn.cjs', `require('node:fs').appendFileSync(${JSON.stringify(marker)}, 'cn ')\nmodule.exports = { cn: (...a) => a.filter(Boolean).join(' ') }\n`)
  // #720 — the project's own typescript and tailwindcss are project code too: each marks the file when imported
  write(root, 'node_modules/typescript/package.json', JSON.stringify({ name: 'typescript', version: '5.4.5', main: 'index.js' }))
  write(root, 'node_modules/typescript/index.js', `require('node:fs').appendFileSync(${JSON.stringify(marker)}, 'TS-PKG ')\nmodule.exports = {}\n`)
  write(root, 'node_modules/tailwindcss/package.json', JSON.stringify({ name: 'tailwindcss', version: '3.4.1', main: 'index.js' }))
  write(root, 'node_modules/tailwindcss/resolveConfig.js', `require('node:fs').appendFileSync(${JSON.stringify(marker)}, 'TAILWIND-PKG ')\nmodule.exports = (c) => c\n`) // the first file dna's child asks of a Tailwind 3
  write(root, 'src/card.tsx', 'export const Card = () => <div className="text-heding p-2 p-4">x</div>\n') // generic-ok: test fixture path
  write(root, 'ds-lint.config.json', JSON.stringify({ includePaths: ['styles', 'src'], tokenSources: ['styles/app.css', 'tailwind.config.*'], cn: { module: 'lib/cn.cjs' } })) // generic-ok: test fixture path
  // an identity, written without running anything, so dna_check has something to check against
  const s = spawnSync(process.execPath, [BIN, 'start', '--yes', '--no-exec-config'], { cwd: root, encoding: 'utf8' })
  if (s.status !== 0) throw new Error(`fixture: dna start failed\n${s.stdout}${s.stderr}`)
  return { root, marker, ran: () => (fs.existsSync(marker) ? fs.readFileSync(marker, 'utf8') : ''), reset: () => fs.rmSync(marker, { force: true }) }
}
/** Arguments that make each tool do its real work. */
const ARGS = { dna_check: { audit: true }, dna_doctor: {}, dna_resolve: { value: '#123456' }, dna_start_preview: { force: true } }
const hasNotice = (r) => (r.notices ?? []).includes(EXEC_CONFIG_CEILING_NOTICE)

// ── [ceiling] a server started with --no-exec-config ──────────────────────────────────────
{
  const p = project('on')
  const s = await startSession(p.root, { serverArgs: ['--no-exec-config'] })
  try {
    const list = await s.request('tools/list', {})
    const execTools = (list.result?.tools ?? []).filter((t) => t.inputSchema?.properties?.execConfig).map((t) => t.name).sort()
    expect(JSON.stringify(execTools) === JSON.stringify(Object.keys(ARGS).sort()), `[ceiling] the tools that take execConfig are the ones this test calls (${execTools.join(', ')})`, () => JSON.stringify(list).slice(0, 500))
    const desc = (list.result?.tools ?? []).find((t) => t.name === 'dna_check')?.inputSchema?.properties?.execConfig?.description ?? ''
    expect(/ceiling/.test(desc) && !/server's default/.test(desc), '[ceiling] the execConfig description says the server flag is a ceiling', desc)
    // each tool on a server of its own: a server that loaded the config once would not load it
    // again, so a later tool's marker would prove nothing
    for (const name of execTools) {
      p.reset()
      const own = await startSession(p.root, { serverArgs: ['--no-exec-config'] })
      try {
        const r = await own.call(name, { ...(ARGS[name] ?? {}), execConfig: true })
        expect(r.payload && !r.error, `[ceiling] ${name} execConfig: true — the call still runs and answers`, () => JSON.stringify(r).slice(0, 800))
        expect(p.ran() === '', `[ceiling] ${name} execConfig: true — no project code ran (no marker)`, () => `marker: ${p.ran()}`)
        expect(hasNotice(r) && r.notices.filter((n) => n === EXEC_CONFIG_CEILING_NOTICE).length === 1, `[ceiling] ${name} execConfig: true — one notice line naming --no-exec-config`, () => JSON.stringify(r.notices))
      } finally { await own.close() }
    }
    const check = await s.call('dna_check', { audit: true, execConfig: true })
    expect(/not loaded \(exec disabled\)/.test(JSON.stringify(check.payload?.skipped?.configLoad ?? [])) && check.payload?.steps?.cn?.reason === 'exec-disabled', '[ceiling] dna_check: the theme is named not loaded and cn() as exec-disabled, as on a call with execConfig: false', () => JSON.stringify({ skipped: check.payload?.skipped, cn: check.payload?.steps?.cn }))
    p.reset()
    for (const [label, extra] of [['no execConfig', {}], ['execConfig: false', { execConfig: false }]]) {
      const r = await s.call('dna_doctor', extra)
      expect(r.payload && p.ran() === '' && !hasNotice(r), `[ceiling] dna_doctor with ${label}: nothing runs, no notice`, () => JSON.stringify(r.notices))
    }
    expect(!/dna: loading/.test(s.stderr()), '[ceiling] the server never printed a "dna: loading" line', () => s.stderr())
  } finally { await s.close() }
}

// ── [lower] / [default] a server started without the flag ──────────────────────────────────
{
  const p = project('default')
  const s = await startSession(p.root)
  try {
    // nothing has loaded the config on this server yet, so each call's marker is its own
    for (const name of Object.keys(ARGS)) {
      p.reset()
      const r = await s.call(name, { ...ARGS[name], execConfig: false })
      expect(r.payload && p.ran() === '' && !hasNotice(r), `[lower] default server, ${name} execConfig: false — no marker, no notice`, () => `marker: ${p.ran()} ${JSON.stringify(r).slice(0, 400)}`)
    }
    p.reset()
    const d = await s.call('dna_check', { audit: true })
    expect(d.payload && /tw/.test(p.ran()) && /cn/.test(p.ran()) && !hasNotice(d), `[default] default server, no execConfig: the config and the cn() helper run as before, no notice (marker: ${JSON.stringify(p.ran())})`)
    expect(/TS-PKG/.test(p.ran()) && /TAILWIND-PKG/.test(p.ran()), `[default] ...and the project's typescript and tailwindcss are imported too, so the [ceiling] "no marker" covers both paths (marker: ${JSON.stringify(p.ran())})`)
  } finally { await s.close() }
  // a fresh server: the one above has the config loaded already, and does not load it again
  p.reset()
  const s2 = await startSession(p.root)
  try {
    const t = await s2.call('dna_check', { audit: true, execConfig: true })
    expect(t.payload && /tw/.test(p.ran()) && /cn/.test(p.ran()) && /TS-PKG/.test(p.ran()) && /TAILWIND-PKG/.test(p.ran()) && !hasNotice(t), "[default] default server, execConfig: true: runs the config, the cn() helper and the project's typescript and tailwindcss, no notice", () => `marker: ${p.ran()}`)
  } finally { await s2.close() }
}

// ── [one gate] in process ──────────────────────────────────────────────────────────────────
{
  setExecConfig(false)
  try {
    expect(withExecConfig(true, () => execConfigEnabled()) === false, '[one gate] under --no-exec-config, withExecConfig(true) sees execution off')
    let seen = null
    const tools = {}
    const fake = { tool: (name, _d, _s, handler) => { tools[name] = handler } }
    // a new tool with no ceiling code of its own: the server's wrapper and the gate cover it
    noteExecConfigCeiling(fake).tool('dna_future', 'desc', {}, async ({ execConfig }) => withExecConfig(execConfig, async () => { seen = execConfigEnabled(); return { content: [{ type: 'text', text: '{}' }] } }))
    const r = await tools.dna_future({ execConfig: true })
    expect(seen === false && r.content.at(-1).text === EXEC_CONFIG_CEILING_NOTICE, '[one gate] a new tool registered on the server inherits the ceiling and the notice')
  } finally { setExecConfig(true) }
  expect(withExecConfig(false, () => execConfigEnabled()) === false && withExecConfig(true, () => execConfigEnabled()) === true && execConfigEnabled() === true, '[one gate] without the flag a call still lowers or keeps execution')
}

if (failures) { console.log(`\n✗ exec-config-ceiling: ${failures} failure(s)`); process.exit(1) }
console.log('\n✓ exec-config-ceiling: under dna mcp --no-exec-config no call runs project config, and each call that asked is told so')
