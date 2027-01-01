#!/usr/bin/env node
/**
 * Issue #659 — a link to /dev/zero, or a FIFO, in the scan scope never hangs `dna check`.
 *
 * A token or style source is read through core/safe-read.mjs (real path inside the repository,
 * a regular file, within the size cap). The theme config was the one source read around it: its
 * bytes were hashed (`fileHash`, core/theme-isolate.mjs) before the import was guarded, so a
 * theme config linked to /dev/zero grew the process until the system killed it, and a FIFO
 * with no writer never returned.
 *
 *   [zero]   a stylesheet, a design-token file and a theme config, each a link to /dev/zero: the
 *            check finishes (a hard timeout), exits 0 and names each file on the unsafe line
 *   [fifo]   the same with a FIFO each
 *   [json]   `--json` carries them as `notReadUnsafe`
 *   [mcp]    `--no-exec-config` and the MCP `dna_check` tool (real stdio session) finish too
 *
 * KILLS (each applied once):
 *   U1  the `readProjectBytes` gate in `loadTokenConfig` removed → [zero], [fifo] (the check hangs)
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync, execFileSync } from 'node:child_process'
import { startSession } from './fixtures/mcp-stdio-session.mjs'

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '../bin/dna.mjs')
let failures = 0
const expect = (cond, msg, detail) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`); if (detail) console.log(String(detail).split('\n').map((l) => `      ${l}`).join('\n')) } else console.log(`  ✓ ${msg}`) }
console.log('\nunsafe-token-source (issue #659) — a device or a FIFO in scope never hangs dna check')

if (process.platform === 'win32') {
  console.log('  - skipped on Windows: links and FIFOs need a privilege or a tool a CI runner does not have')
  console.log('\n✓ unsafe-token-source: skipped on Windows\n')
  process.exit(0)
}

const tmps = []
process.on('exit', () => { for (const d of tmps) { try { fs.rmSync(d, { recursive: true, force: true }) } catch { /* nothing to do */ } } })
const emptyGlobal = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dna-659-cfg-')), 'gitconfig')
fs.writeFileSync(emptyGlobal, '')
const env = { ...process.env, GIT_CONFIG_GLOBAL: emptyGlobal, GIT_CONFIG_NOSYSTEM: '1' }
const git = (cwd, args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })

function project(kind) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `dna-659-${kind}-`)))
  tmps.push(root)
  git(root, ['init', '-q'])
  fs.mkdirSync(path.join(root, 'src')); fs.mkdirSync(path.join(root, 'styles'))
  fs.writeFileSync(path.join(root, 'src/a.css'), ':root { --ink: #14141a; }\n.a { color: var(--ink); padding: 16px; }\n') // generic-ok: test fixture path, as in link-safety.test.mjs
  fs.writeFileSync(path.join(root, 'ds-lint.config.json'), JSON.stringify({ tokenSources: ['styles/*.css', 'styles/*.json', 'tailwind.config.*'] }))
  const make = kind === 'zero' ? (p) => fs.symlinkSync('/dev/zero', p) : (p) => execFileSync('mkfifo', [p])
  for (const f of ['styles/dev.css', 'styles/dev.json', 'tailwind.config.ts']) make(path.join(root, f)) // generic-ok: test fixture path, as in link-safety.test.mjs
  git(root, ['add', '-A']); git(root, ['commit', '-qm', 'init'])
  return root
}
const run = (root, args) => {
  const t = Date.now()
  const r = spawnSync(process.execPath, [BIN, 'check', ...args], { cwd: root, env, encoding: 'utf8', timeout: 20000, killSignal: 'SIGKILL' })
  return { ms: Date.now() - t, code: r.status, signal: r.signal, out: r.stdout ?? '', err: r.stderr ?? '' }
}

for (const kind of ['zero', 'fifo']) {
  const root = project(kind)
  const r = run(root, [])
  expect(r.signal === null && r.code === 0, `[${kind}] the check finishes, exit 0 (${r.ms} ms, status ${r.code}, signal ${r.signal})`, r.err.slice(0, 300))
  const line = r.out.split('\n').find((l) => l.includes('not read — dna never reads a FIFO')) ?? ''
  for (const f of ['styles/dev.css', 'styles/dev.json', 'tailwind.config.ts']) expect(line.includes(f), `[${kind}] the unsafe line names ${f}`, line.slice(0, 400)) // generic-ok: test fixture path, as in link-safety.test.mjs
  expect(/theme config not loaded/.test(r.out) || /config-load-error: tailwind\.config\.ts/.test(r.out), `[${kind}] the theme config is reported not loaded`)
  const ne = run(root, ['--no-exec-config'])
  expect(ne.signal === null && ne.code === 0, `[${kind}] --no-exec-config finishes too (${ne.ms} ms)`)
  const j = run(root, ['--json'])
  let doc = null
  try { doc = JSON.parse(j.out) } catch { /* reported below */ }
  const names = JSON.stringify(doc?.notReadUnsafe ?? null)
  expect(j.signal === null && doc !== null && ['styles/dev.css', 'styles/dev.json', 'tailwind.config.ts'].every((f) => names.includes(f)), `[${kind}] --json notReadUnsafe names the three files`, names.slice(0, 400)) // generic-ok: test fixture path, as in link-safety.test.mjs

  // the MCP `dna_check` tool reads the same sources: a real stdio session, a hard call timeout
  const session = await startSession(root, { env })
  try {
    const t = Date.now()
    const m = await session.call('dna_check', { cwd: root }, 20000)
    const names = JSON.stringify(m.payload?.notReadUnsafe ?? null)
    expect(!m.timeout && !m.exited && m.payload, `[${kind}] MCP dna_check answers (${Date.now() - t} ms)`, JSON.stringify(m).slice(0, 300))
    expect(['styles/dev.css', 'styles/dev.json', 'tailwind.config.ts'].every((f) => names.includes(f)), `[${kind}] MCP dna_check notReadUnsafe names the three files`, names.slice(0, 400)) // generic-ok: test fixture path, as in link-safety.test.mjs
  } finally { await session.close() }
}

console.log(failures ? `\n${failures} failure(s)\n` : '\nall passed\n')
process.exit(failures ? 1 : 0)
