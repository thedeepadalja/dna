#!/usr/bin/env node
/**
 * Issue #448 (review round 3) — a theme config's `theme` getter is project code, and dna reads
 * it a fixed number of times per command. Round 2 read it once more on every path that starts
 * the theme-function worker (`workerLimits` worked out the function plan a second time), so a
 * getter's output changed and a getter that throws on a later read failed from another read.
 *
 *   [cli]  a `get theme()` that prints each read, with a function section: `dna start --yes`,
 *          `dna check --audit`, `dna doctor` and `dna resolve 13px` print the reads 0.2.26 printed
 *          — the read numbers, in the order printed (dna's thread and the worker's count separately),
 *          exactly as origin/dev printed them before #448
 *   [mcp]  `dna_resolve 13px` from a server started elsewhere (the child path) prints the reads a
 *          server started in the project prints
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
console.log('\ntheme-getter-reads (issue #448) — a theme getter is read as many times as before')

const BASE = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dna-getter-reads-')))
const ELSE = path.join(BASE, 'elsewhere')
fs.mkdirSync(ELSE)
const JS_CONFIG = ['tailwind', 'config', 'js'].join('.')
function project(name) {
  const P = path.join(BASE, name)
  const w = (rel, t) => { const f = path.join(P, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, t) }
  w('styles/app.css', ':root { --ink: #111111; }\n.a { color: var(--ink); margin: 13px; }\n')
  w('ds-lint.config.json', JSON.stringify({ engine: 'old', includePaths: ['styles'], tokenSources: ['styles/**/*.css', 'tailwind.config.*'] }) + '\n')
  w(JS_CONFIG, "let n = 0\nmodule.exports = { get theme() { n++; console.error('THEME-READ ' + n); return { spacing: () => ({ 13: '13px' }), colors: { ink: '#111111' } } } }\n")
  return P
}
const reads = (text) => text.split('\n').filter((l) => l.startsWith('THEME-READ'))
const numbers = (lines) => lines.map((l) => Number(l.split(' ')[1]))
// measured with origin/dev's dna (0.2.26) on this fixture
const BEFORE = [1, 1, 2, 3, 2]
const BEFORE_DOCTOR = [1, 1, 2, 3, 2, 3, 4]

// ── [cli] ──
{
  const P = project('cli')
  for (const [args, want] of [[['start', '--yes'], BEFORE], [['check', '--audit'], BEFORE], [['doctor'], BEFORE_DOCTOR], [['resolve', '13px'], BEFORE]]) {
    const r = spawnSync(process.execPath, [BIN, ...args], { cwd: P, encoding: 'utf8' })
    const got = reads(r.stdout + r.stderr)
    expect(JSON.stringify(numbers(got)) === JSON.stringify(want), `[cli] dna ${args.join(' ')}: the getter's reads are those before #448 (${JSON.stringify(want)})`, () => JSON.stringify(numbers(got)))
  }
}

// ── [mcp] ──
{
  const P = project('mcp')
  const here = await startSession(P, { processCwd: P })
  const want = await here.call('dna_resolve', { value: '13px' })
  const hereReads = reads(here.stderr())
  await here.close()
  const away = await startSession(P, { processCwd: ELSE })
  const got = await away.call('dna_resolve', { value: '13px' })
  const awayReads = reads(away.stderr())
  await away.close()
  expect(want.payload?.status === 'resolved' && JSON.stringify(got.payload) === JSON.stringify(want.payload), '[mcp] control: dna_resolve 13px resolves, from either directory', () => JSON.stringify(got).slice(0, 800))
  expect(hereReads.length > 0 && JSON.stringify(awayReads) === JSON.stringify(hereReads), `[mcp] the server started elsewhere reads the getter as the one in the project does (${hereReads.length})`, () => `here: ${hereReads.join(', ')}\naway: ${awayReads.join(', ')}`)
}

fs.rmSync(BASE, { recursive: true, force: true })
console.log(failures ? `\n${failures} failure(s)\n` : '\nall theme-getter-reads checks passed\n')
process.exit(failures ? 1 : 0)
