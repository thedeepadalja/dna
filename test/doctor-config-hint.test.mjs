#!/usr/bin/env node
/**
 * Issue #261 (item 6) — `dna doctor`'s fix hint for a `--config` value that is not a file.
 *
 * #263 made a directory, or an empty `--config=`, the same named failure as a missing
 * file. Doctor's `rules` line then built its advice from that name: `fix: create adir (not
 * a file), or pass an existing --config path`, and `fix: create (empty path), …` — neither
 * is something a person can do. The advice now depends on WHY the path is not a config
 * file; `ConfigNotFoundError` says (`kind`), and carries the path as given (`given`).
 *
 * Covers the CLI text, `--json`, `runDoctor`, the MCP `dna_doctor` tool, the error object,
 * and that a genuinely missing file keeps the hint it had.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { runDoctor, loadConfig, ConfigNotFoundError } from '../core/index.mjs'
import { doctorToolGroup } from '../mcp/tools/doctor-tools.mjs'

const DNA_BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'dna.mjs')
let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
console.log('\ndoctor-config-hint (issue #261) — the fix for a --config value that is not a file is something a person can do')

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dna-doctorhint-')))
fs.mkdirSync(path.join(tmp, 'styles'))
fs.mkdirSync(path.join(tmp, 'conf', 'lint'), { recursive: true })
fs.writeFileSync(path.join(tmp, 'styles', 'a.css'), ':root { --brand: #112233; }\n.a { color: var(--brand); }\n')
const dna = (args) => {
  const r = spawnSync(process.execPath, [DNA_BIN, ...args], { cwd: tmp, encoding: 'utf8' })
  return { out: r.stdout, err: r.stderr, code: r.status }
}
dna(['start'])
const rulesOf = (out) => { const lines = out.split('\n'); const i = lines.findIndex((l) => /^ {2}. rules: /.test(l)); return { line: lines[i] ?? '', fix: lines[i + 1] ?? '' } }

const DIR_FIX = (dir) => `      fix: ${dir} is a directory — give --config the path of a ds-lint config file, or drop --config to read ds-lint.config.json`
const EMPTY_FIX = '      fix: --config was given no value — write --config=<path to a ds-lint config file>, or drop the flag to read ds-lint.config.json'

// ── a directory ──
for (const dir of ['styles', 'conf/lint', '.']) {
  const r = dna(['doctor', `--config=${dir}`])
  const { line, fix } = rulesOf(r.out)
  expect(r.code === 0 && line === `  ✗ rules: config: ${dir} (not a file) (missing — named by --config, not found)`, `[dir ${dir}] the rules line still names the path as given (got: ${line.trim()})`)
  expect(fix === DIR_FIX(dir), `[dir ${dir}] the fix says it is a directory and what to pass instead (got: ${fix.trim()})`)
  expect(!/create .*\(not a file\)/.test(r.out), `[dir ${dir}] ...and no longer says to "create <dir> (not a file)"`)
}

// ── an empty value ──
{
  const r = dna(['doctor', '--config='])
  const { line, fix } = rulesOf(r.out)
  expect(r.code === 0 && line === '  ✗ rules: config: (empty path) (missing — named by --config, not found)', `[empty] the rules line is unchanged (got: ${line.trim()})`)
  expect(fix === EMPTY_FIX, `[empty] the fix says the flag has no value (got: ${fix.trim()})`)
  expect(!/create \(empty path\)/.test(r.out), '[empty] ...and no longer says to "create (empty path)"')
}

// ── a missing file: the hint it always had ──
{
  const { line, fix } = rulesOf(dna(['doctor', '--config=nope.json']).out)
  // #448 — and names where it was looked for, resolved from the project root
  const abs = path.join(tmp, 'nope.json')
  expect(line === `  ✗ rules: config: nope.json (missing — named by --config, not found at ${abs})` && fix === `      fix: create ${abs}, or pass an existing --config path`, `[missing] a path with nothing at it keeps "create <path>", naming the path it looked for (got: ${line.trim()} / ${fix.trim()})`)
  // an absolute --config is that path already: named once
  const a = rulesOf(dna(['doctor', `--config=${abs}`]).out)
  expect(a.line === `  ✗ rules: config: ${abs} (missing — named by --config, not found)` && a.fix === `      fix: create ${abs}, or pass an existing --config path`, `[missing] an absolute --config is named once (got: ${a.line.trim()})`)
  const c = dna(['check', `--config=${abs}`])
  expect(c.code === 1 && c.err === `✗ config file not found: ${abs}\n`, `[missing] \`dna check\` with an absolute --config names it once (got: ${c.err.trim()})`)
  const r = dna(['check', '--config=nope.json'])
  expect(r.code === 1 && r.err === `✗ config file not found: nope.json (looked for ${abs})\n`, `[missing] \`dna check\` with a relative --config names where it looked (got: ${r.err.trim()})`)
}

// ── --json, runDoctor, MCP ──
{
  const json = JSON.parse(dna(['doctor', '--json', '--config=styles']).out).checks.find((c) => c.id === 'rules')
  expect(json.status === 'missing' && json.fix === DIR_FIX('styles').trim().replace(/^fix: /, ''), `[json] --json carries the same fix (got ${JSON.stringify(json.fix)})`)
  const lib = (await runDoctor({ root: tmp, configPath: '' })).checks.find((c) => c.id === 'rules')
  expect(lib.fix === EMPTY_FIX.trim().replace(/^fix: /, ''), '[lib] runDoctor: the empty-value fix')
  const tools = {}
  doctorToolGroup.register({ tool: (name, _d, _s, handler) => { tools[name] = handler } }, async () => ({ root: tmp }))
  const mcp = JSON.parse((await tools.dna_doctor({ cwd: tmp, config: 'conf/lint' })).content[0].text).checks.find((c) => c.id === 'rules')
  expect(mcp.fix === DIR_FIX('conf/lint').trim().replace(/^fix: /, ''), `[mcp] dna_doctor: the directory fix (got ${JSON.stringify(mcp.fix)})`)
}

// ── the error says why ──
{
  const thrown = (configPath) => { try { loadConfig(tmp, configPath) } catch (e) { return e } return null }
  const dir = thrown('styles'), empty = thrown(''), missing = thrown('nope.json')
  expect([dir, empty, missing].every((e) => e instanceof ConfigNotFoundError), '[error] all three are ConfigNotFoundError')
  expect(dir.kind === 'not-a-file' && dir.given === 'styles' && dir.relPath === 'styles (not a file)', `[error] a directory: kind not-a-file, given the bare path (got ${JSON.stringify({ kind: dir.kind, given: dir.given, relPath: dir.relPath })})`)
  expect(empty.kind === 'empty' && empty.given === '' && empty.relPath === '(empty path)', '[error] an empty value: kind empty')
  expect(missing.kind === 'missing' && missing.given === 'nope.json' && missing.relPath === 'nope.json', '[error] a missing file: kind missing')
  expect(dir.message === 'config file not found: styles (not a file)' && empty.message === 'config file not found: (empty path)', '[error] the message every other command prints is unchanged')
}
// ...and `dna check` prints exactly what it did
{
  const r = dna(['check', '--config=styles'])
  expect(r.code === 1 && r.err.trim() === '✗ config file not found: styles (not a file)', `[check] \`dna check --config=<dir>\` is unchanged (got: ${r.err.trim()})`)
}

fs.rmSync(tmp, { recursive: true, force: true })
if (failures) { console.log(`\n✗ doctor-config-hint: ${failures} check(s) failed`); process.exit(1) }
console.log('\n✓ doctor-config-hint: all checks passed')
