#!/usr/bin/env node
/**
 * Issue #334 (item 1) — `dna similar --audit` records its summary in `.dna/state.json`
 * (`lastAudit.similar`). That write had no guard: a state file it could not write (a
 * directory where the file should be, a read-only `.dna/`) ended the run in a raw stack
 * trace after its report — the failure #279 removed from `dna check`. It now goes through
 * the same write guard (`createWriteGuard`, core/lint.mjs):
 *   A. a findings run: the findings are still reported; then one named `✗ dna similar:
 *      could not write .dna/state.json (…)` line on stderr, exit 1, no stack trace, and the
 *      result says `status: 'error'` with `writeFailures` — never that a summary was recorded;
 *   B. the "no JSX files in scope" run, which writes the same summary: the same;
 *   C. `dna_similar`: `status: "error"`, the line as `error`, and `writeFailures`;
 *   D. a state file that can be written: exit 0, the summary recorded, nothing named.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { runSimilar } from '../core/index.mjs'
import { similarToolGroup } from '../mcp/tools/similar-tools.mjs'

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'dna.mjs')
let failures = 0
const expect = (cond, msg, detail) => { if (!cond) { failures++; console.log(`  ✗ ${msg}${detail ? `\n      got: ${detail()}` : ''}`) } else console.log(`  ✓ ${msg}`) }
console.log('\nsimilar-state-write-failure (issue #334) — dna similar --audit and a state.json it cannot write: named, exit 1')

const scratch = []
function project(name, { pages = true } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `dna-similar-state-${name}-`))
  scratch.push(root)
  const w = (f, c) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), c) }
  w('ds-lint.config.json', JSON.stringify({ includePaths: ['app'], tokenSources: ['app/tokens.css'], inventory: { dirs: ['app/components'] }, rules: {} }))
  w('app/tokens.css', ':root { --ink: #111111; }\n')
  w('app/components/Tag.tsx', 'export function Tag({ children }: { children: string }) {\n  return <span className="inline-flex items-center gap-1 rounded-full px-3 py-1 text-xs font-semibold bg-gray-100 text-gray-600">{children}</span>\n}\n')
  if (pages) w('app/pages/Screen.tsx', 'export function Screen() {\n  return <main><span className="inline-flex items-center gap-1 rounded-full px-3 py-1 text-xs font-semibold bg-gray-100 text-gray-600">new</span></main>\n}\n')
  return root
}
const statePath = (root) => path.join(root, '.dna', 'state.json')
const blockState = (root) => fs.mkdirSync(statePath(root), { recursive: true }) // a directory where the file should be
const noStack = (text) => !/^\s+at .*(\.mjs|node:)/m.test(text) && !/^(Error|TypeError): /m.test(text)
const LINE = /✗ dna similar: could not write \.dna[\\/]state\.json \(EISDIR[^)]*\) — this audit's summary is not recorded, so a later diff-mode `dna similar` reports the last one that was \(or none\)/
const quietly = async (fn) => { const l = console.log, e = console.error; console.log = () => {}; console.error = () => {}; try { return await fn() } finally { console.log = l; console.error = e } }

// The check needs the optional `typescript` peer; without it `dna similar` stops before any write.
const probe = await quietly(() => runSimilar({ root: project('probe'), audit: true }))
if (probe.status === 'no-op' && !probe.findings) {
  console.log('  • NOT EXERCISED: `dna similar` needs the optional `typescript` peer, absent here')
} else {
  // ── A. a findings run ──
  {
    const root = project('findings')
    blockState(root)
    const r = spawnSync(process.execPath, [BIN, 'similar', '--audit'], { cwd: root, encoding: 'utf8', timeout: 60000 })
    expect(r.status === 1 && LINE.test(r.stderr) && noStack(r.stdout + r.stderr), '[findings] exit 1, one named line on stderr, no stack trace', () => `exit ${r.status}\n${r.stdout}${r.stderr}`.slice(0, 600))
    expect(/look like a rebuild of an existing component/.test(r.stdout), '[findings] ...and the findings are still reported', () => r.stdout.slice(0, 300))
    expect(/\n {2}advisory: if the similarity is intentional/.test(r.stdout) && !/exit 0/.test(r.stdout), '[findings] ...and the advisory line does not claim "exit 0" on a run that exits 1', () => r.stdout.slice(-300))
    const lib = await quietly(() => runSimilar({ root, audit: true }))
    expect(lib.code === 1 && lib.status === 'error' && LINE.test(`✗ dna similar: ${lib.error}`) && lib.writeFailures?.length === 1 && lib.writeFailures[0].what === 'state' && /^\.dna[\\/]state\.json$/.test(lib.writeFailures[0].file) && lib.findings?.length === 1, '[findings] the result: status error, the line as `error`, writeFailures [{ file, what: "state", detail }], findings kept', () => JSON.stringify(lib).slice(0, 500))
    expect(fs.statSync(statePath(root)).isDirectory(), '[findings] ...and what was in the way is left as it was')
  }
  // ── B. no JSX files in scope: the same summary write ──
  {
    const root = project('nofiles', { pages: false })
    blockState(root)
    const r = spawnSync(process.execPath, [BIN, 'similar', '--audit'], { cwd: root, encoding: 'utf8', timeout: 60000 })
    expect(r.status === 1 && LINE.test(r.stderr) && /nothing to check \(no JSX files in scope\)/.test(r.stdout) && noStack(r.stdout + r.stderr), '[no files] the "nothing to check" run is named the same way, exit 1', () => `exit ${r.status}\n${r.stdout}${r.stderr}`.slice(0, 600))
  }
  // ── C. dna_similar ──
  {
    const root = project('mcp')
    blockState(root)
    const tools = {}
    similarToolGroup.register({ tool: (name, _d, _s, handler) => { tools[name] = handler } }, async () => ({ root }))
    const payload = JSON.parse((await quietly(() => tools.dna_similar({ cwd: root }))).content[0].text)
    expect(payload.status === 'error' && LINE.test(`✗ dna similar: ${payload.error}`) && payload.writeFailures?.[0]?.what === 'state' && payload.count === 1, '[mcp] dna_similar: status error, the line, writeFailures, findings kept', () => JSON.stringify(payload).slice(0, 500))
  }
  // ── D. a state file that can be written ──
  {
    const root = project('ok')
    const r = spawnSync(process.execPath, [BIN, 'similar', '--audit'], { cwd: root, encoding: 'utf8', timeout: 60000 })
    const state = JSON.parse(fs.readFileSync(statePath(root), 'utf8'))
    expect(r.status === 0 && !/✗/.test(r.stdout + r.stderr) && /advisory \(exit 0\):/.test(r.stdout) && state.lastAudit?.similar?.rebuilds === 1, '[ok] exit 0, the summary recorded, nothing named — as before', () => `exit ${r.status} ${r.stderr}`)
  }
}

for (const d of scratch) fs.rmSync(d, { recursive: true, force: true })
if (failures) { console.log(`\n✗ similar-state-write-failure: ${failures} check(s) failed`); process.exit(1) }
console.log('\n✓ similar-state-write-failure: all checks passed')
