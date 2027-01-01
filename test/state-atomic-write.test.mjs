#!/usr/bin/env node
/**
 * Issue #400 — `.dna/state.json` is written atomically, and one that cannot be used is named.
 *
 * `writeState` used to truncate and refill `state.json` in place: a kill or a full disk in
 * between left a truncated file, and `readState` then answered `{}` without a word, so the
 * recorded severities and `lastAudit` were lost silently and the next write started over.
 *
 *   A. the write is write-temp-then-rename (core/atomic-write.mjs):
 *      A1 a normal write: the same bytes as before, no temporary file left;
 *      A2 the rename fails: the old file is byte-identical, the error reaches the caller, the
 *         temporary file is removed; A3 the same when the write of the temporary file fails;
 *      A4 a process KILLED between the temporary file and the rename: the old file is intact
 *         and valid, the next run reads it and replaces it (skipped on Windows);
 *      A5 several `dna check` / `dna similar` runs at once, several rounds: `state.json` is
 *         valid JSON afterwards, no run ever saw it unreadable, no temporary file is left.
 *   B. a `state.json` that cannot be used is named once and the run goes on from an empty
 *      state (never stops a check): truncated, empty, whitespace, a list, `null`, a number, a
 *      directory; for `dna check` and `dna similar` (both modes), the library result's
 *      `stateWarning`, and the MCP `dna_check` payload; `stateFile` redirects it.
 *      A missing file is not a problem and says nothing.
 *   C. a `state.json` that is a symbolic link (or has another hard link) is NEVER replaced:
 *      the link stays; #685: the run is refused (no write through a link inside the project).
 *   D. a write that fails (a read-only `.dna/`) is named as before (#279/#334), with no
 *      temporary file left.
 *   E. normal runs: `state.json` holds exactly `JSON.stringify(state, null, 2)`, and the
 *      report of a run with a good state file is unchanged (no state line).
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn, spawnSync, execSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { runStart, runLint, runSimilar } from '../core/index.mjs'
import { writeState, readStateReport } from '../core/lint.mjs'
import { writeFileAtomic } from '../core/atomic-write.mjs'
import { checkToolGroup } from '../mcp/tools/check-tools.mjs'
import { similarToolGroup } from '../mcp/tools/similar-tools.mjs'
import { setEngine } from '../core/engine.mjs'
// #694: learned is the default engine now; this test is about the old engine's behaviour, so it pins it
setEngine('old')
import { oldEngine } from './fixtures/old-engine.mjs'

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'dna.mjs')
const WIN = process.platform === 'win32'
const ROOT_USER = typeof process.getuid === 'function' && process.getuid() === 0
let failures = 0
const expect = (cond, msg, detail) => { if (!cond) { failures++; console.log(`  ✗ ${msg}${detail ? `\n      got: ${detail()}` : ''}`) } else console.log(`  ✓ ${msg}`) }
console.log('\nstate-atomic-write (issue #400) — state.json is written atomically, and an unusable one is named')

// `src` is this package's OWN DEFAULT_CONFIG.includePaths value, used to build throwaway fixtures
const SRC = 'src' // generic-ok: this package's own DEFAULT_CONFIG.includePaths value
const scratch = []
const tmpDir = (name) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), `dna-state-${name}-`)); scratch.push(d); return d }
const CSS = ':root { --ink: #14141a; --paper: #fbfbf9; }\n.page { color: var(--ink); background: var(--paper); padding: 16px; }\n.odd { padding: 13px; }\n'
async function project(name, config) {
  const root = tmpDir(name)
  fs.mkdirSync(path.join(root, 'src'), { recursive: true })
  fs.writeFileSync(path.join(root, 'src', 'app.css'), CSS)
  if (config) fs.writeFileSync(path.join(root, 'ds-lint.config.json'), JSON.stringify(config))
  const l = console.log; console.log = () => {}
  try { await runStart({ root }) } finally { console.log = l }
  return root
}
const statePath = (root) => path.join(root, '.dna', 'state.json')
const readBytes = (p) => fs.readFileSync(p, 'utf8')
const leftovers = (dir) => fs.existsSync(dir) ? fs.readdirSync(dir).filter((n) => n.endsWith('.tmp')) : []
const dna = (root, args, env) => spawnSync(process.execPath, [BIN, ...oldEngine(args)], { cwd: root, encoding: 'utf8', timeout: 90000, env: { ...process.env, ...env } })
const dnaAsync = (root, args) => new Promise((resolve) => {
  const c = spawn(process.execPath, [BIN, ...oldEngine(args)], { cwd: root })
  let out = ''
  c.stdout.on('data', (d) => { out += d }); c.stderr.on('data', (d) => { out += d })
  c.on('close', (status) => resolve({ status, out }))
})
const LINE = /could not be read \(([^)]*)\) — starting from an empty state/g
const lines = (text) => [...text.matchAll(LINE)].map((m) => m[1])
const CHECK = ['check', '--record', '--audit', '--only=lint']

// ── A1. a normal write ──
{
  const dir = tmpDir('a1')
  const p = path.join(dir, '.dna', 'state.json')
  writeState(dir, p, { severities: { a: 'error' } })
  writeState(dir, p, { lastAudit: { lint: { at: 'x', errors: 1 } } })
  const want = JSON.stringify({ severities: { a: 'error' }, lastAudit: { lint: { at: 'x', errors: 1 } } }, null, 2)
  expect(readBytes(p) === want, '[A1] a write is exactly JSON.stringify(state, null, 2), the second write keeps the first one\'s keys', () => readBytes(p))
  expect(leftovers(path.dirname(p)).length === 0, '[A1] no temporary file is left')
  expect(readStateReport(dir, path.join(dir, 'nothing.json')).problem === null, '[A1] a missing state file is not a problem')
}

// ── A2 / A3. a write that fails part-way leaves the old file intact ──
{
  const dir = tmpDir('a2')
  const p = path.join(dir, 'state.json')
  const old = JSON.stringify({ severities: { keep: 'warn' } }, null, 2)
  fs.writeFileSync(p, old)
  const realRename = fs.renameSync
  fs.renameSync = () => { throw Object.assign(new Error('EIO: i/o error, rename'), { code: 'EIO' }) }
  let err = null
  try { writeState(dir, p, { severities: { other: 'error' } }) } catch (e) { err = e } finally { fs.renameSync = realRename }
  expect(err?.code === 'EIO', '[A2] the rename failing reaches the caller (the write guard names it)', () => String(err))
  expect(readBytes(p) === old, '[A2] ...and the old state.json is byte-identical', () => readBytes(p))
  expect(leftovers(dir).length === 0, '[A2] ...and the temporary file is removed', () => String(fs.readdirSync(dir)))

  const realWrite = fs.writeSync
  fs.writeSync = () => { throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' }) }
  err = null
  try { writeState(dir, p, { severities: { other: 'error' } }) } catch (e) { err = e } finally { fs.writeSync = realWrite }
  expect(err?.code === 'ENOSPC' && readBytes(p) === old && leftovers(dir).length === 0, '[A3] the temporary file failing to fill (a full disk): named error, old file intact, nothing left behind', () => `${err} ${readBytes(p)} ${fs.readdirSync(dir)}`)
}

// ── A4. a process killed between the temporary file and the rename ──
if (WIN) console.log('  • A4 skipped on Windows (a process cannot be killed by its own signal)')
else {
  const root = await project('a4')
  expect(dna(root, CHECK).status === 1, '[A4] setup: the first run records a state.json')
  const old = readBytes(statePath(root))
  const preload = path.join(tmpDir('a4-preload'), 'kill.cjs')
  fs.writeFileSync(preload, "const fs = require('node:fs'); const rename = fs.renameSync; fs.renameSync = (a, b) => { if (/state\\.json$/.test(String(b))) process.kill(process.pid, 'SIGKILL'); return rename(a, b) }\n")
  const killed = dna(root, CHECK, { NODE_OPTIONS: `--require ${JSON.stringify(preload)}` })
  expect(killed.signal === 'SIGKILL', '[A4] the run was killed at the rename', () => `${killed.status} ${killed.signal}`)
  expect(readBytes(statePath(root)) === old, '[A4] the old state.json is byte-identical after the kill', () => readBytes(statePath(root)).slice(0, 80))
  expect(leftovers(path.join(root, '.dna')).length === 1, '[A4] ...and the killed run left its temporary file (nothing else)', () => String(leftovers(path.join(root, '.dna'))))
  const next = dna(root, CHECK)
  expect(next.status === 1 && lines(next.stdout + next.stderr).length === 0, '[A4] the next run reads it without a word and carries on', () => next.stdout + next.stderr)
  expect(leftovers(path.join(root, '.dna')).length === 0, '[A4] ...and removes the dead run\'s temporary file after its own successful write', () => String(leftovers(path.join(root, '.dna'))))
  expect(JSON.parse(readBytes(statePath(root))).lastAudit?.lint, '[A4] ...and writes it again')
}

// ── A5. several runs at once never leave state.json unreadable ──
if (WIN) console.log('  • A5 skipped on Windows (the rename can lose a race with an open reader there)')
else {
  const root = await project('a5', { includePaths: [SRC, 'app'], tokenSources: [`${SRC}/app.css`], inventory: { dirs: ['app/components'] }, rules: {} })
  fs.mkdirSync(path.join(root, 'app', 'components'), { recursive: true })
  fs.writeFileSync(path.join(root, 'app', 'components', 'Tag.tsx'), 'export function Tag({ children }: { children: string }) {\n  return <span className="inline-flex items-center gap-1 rounded-full px-3 py-1 text-xs font-semibold bg-gray-100 text-gray-600">{children}</span>\n}\n')
  let worst = null
  for (let round = 0; round < 4 && !worst; round++) {
    const runs = await Promise.all([CHECK, CHECK, CHECK, CHECK, ['similar', '--audit'], ['similar', '--audit']].map((a) => dnaAsync(root, a)))
    const bad = runs.find((r) => lines(r.out).length || /\bat .*\.mjs:\d+/.test(r.out))
    if (bad) worst = `round ${round}: ${bad.out.slice(0, 400)}`
    try { const s = JSON.parse(readBytes(statePath(root))); if (!s.severities || !s.lastAudit?.lint) worst = `round ${round}: keys missing ${JSON.stringify(Object.keys(s))}` } catch (e) { worst = `round ${round}: ${e.message}` }
    if (leftovers(path.join(root, '.dna')).length) worst = `round ${round}: ${leftovers(path.join(root, '.dna'))}`
  }
  expect(!worst, '[A5] 4 rounds of 4 x dna check + 2 x dna similar at once: valid state.json, nobody saw it unreadable, no temporary file left', () => worst)
}

// ── B. an unusable state.json is named once; the run goes on ──
const BAD = [
  ['truncated', '{\n  "severities": {\n', (r) => /line 3, column 1/.test(r)],
  ['empty', '', (r) => r === 'the file is empty'],
  ['whitespace', ' \n\t\n', (r) => r === 'the file is empty'],
  ['a list', '[]', (r) => r === 'its top level is a list, not an object'],
  ['null', 'null', (r) => r === 'its top level is null, not an object'],
  ['a number', '5', (r) => r === 'its top level is a number, not an object'],
]
const control = dna(await project('b-control'), CHECK)
for (const [name, text, reasonOk] of BAD) {
  const root = await project(`b-${name.replace(/ /g, '')}`)
  fs.writeFileSync(statePath(root), text)
  const r = dna(root, CHECK)
  const got = lines(r.stdout + r.stderr)
  expect(got.length === 1 && reasonOk(got[0]) && /\n {2}⚠ \.dna[\\/]state\.json could not be read \(/.test(r.stdout), `[B ${name}] \`dna check\` names it once, with the reason`, () => `${r.stdout}${r.stderr}`.slice(-500))
  expect(r.status === control.status && r.status !== null, `[B ${name}] ...and runs on: the same exit code as with no state (${r.status})`, () => `${r.status} vs ${control.status}`) // (the control has findings: exit 1, as a refused write's)
  if (text.trim() === '' || name === 'truncated') {
    const after = JSON.parse(readBytes(statePath(root)))
    expect(!!after.severities && !!after.lastAudit?.lint, `[B ${name}] ...and the run's write replaced it with a valid state (empty: nothing to lose; cut short: still dna's)`)
    const again = dna(root, CHECK)
    expect(lines(again.stdout + again.stderr).length === 0, `[B ${name}] ...so the next run says nothing`, () => again.stdout.slice(-300))
  } else {
    // #685 — a file that is not dna's state is never replaced (a config once pointed it at a source file)
    expect(readBytes(statePath(root)) === text && /state\.json is not dna's state file/.test(r.stderr), `[B ${name}] ...and is never replaced: the write is refused and named, the bytes kept (#685)`, () => r.stderr.slice(-400))
  }
}
{
  const root = await project('b-lib')
  fs.writeFileSync(statePath(root), '{ "severities": ')
  const l = console.log; console.log = () => {}
  let res; try { res = await runLint({ root, audit: true }) } finally { console.log = l }
  expect(/^\.dna[\\/]state\.json could not be read \(.*\) — starting from an empty state/.test(res.stateWarning ?? '') && res.status === 'fail', '[B lib] runLint returns `stateWarning`, the status of its findings unchanged', () => JSON.stringify(res.stateWarning))
  fs.writeFileSync(statePath(root), '')
  const tools = {}
  checkToolGroup.register({ tool: (name, _d, _s, handler) => { tools[name] = handler } }, async () => ({ root }))
  const payload = JSON.parse((await tools.dna_check({ cwd: root, audit: true })).content[0].text)
  expect(/state\.json could not be read \(the file is empty\)/.test(payload.stateWarning ?? '') && payload.status === 'fail', '[B mcp] the dna_check payload carries `stateWarning` (empty file), status unchanged', () => JSON.stringify(payload).slice(0, 300))
  fs.writeFileSync(statePath(root), JSON.stringify({ severities: {} })) // #665: a check no longer repairs it
  const clean = JSON.parse((await tools.dna_check({ cwd: root, audit: true })).content[0].text)
  expect(!('stateWarning' in clean), '[B mcp] ...and a good state file adds no key')
}
{
  // the "nothing to check" report (a diff-mode run with no change in scope) names it too
  const root = await project('b-noop')
  for (const cmd of ['git init -q && git config maintenance.auto false && git config gc.auto 0', 'git config user.email t@example.com', 'git config user.name T', 'git add -A', 'git commit -q -m init']) execSync(cmd, { cwd: root, stdio: 'pipe' })
  fs.writeFileSync(statePath(root), '{"severities": ')
  const r = dna(root, ['check', '--only=lint'])
  expect(r.status === 0 && /nothing to check/.test(r.stdout) && lines(r.stdout + r.stderr).length === 1, '[B no-op] a diff-mode run with nothing in scope (status no-op, exit 0) names it once as well', () => `${r.status}\n${r.stdout.slice(-400)}`)
}
{
  // a directory where the file should be: named as unreadable, and the write failure is named as before
  const root = await project('b-dir')
  fs.mkdirSync(statePath(root), { recursive: true })
  const r = dna(root, CHECK)
  const got = lines(r.stdout + r.stderr)
  expect(got.length === 1 && /EISDIR/.test(got[0]) && /✗ ds-lint: could not write \.dna[\\/]state\.json \(EISDIR/.test(r.stderr) && r.status === 1 && !/^\s+at .*\.mjs/m.test(r.stderr), '[B directory] named as unreadable (EISDIR), the failed write named as before (#279), exit 1, no stack trace', () => `${r.status}\n${r.stdout.slice(-300)}${r.stderr}`)
  expect(fs.statSync(statePath(root)).isDirectory() && leftovers(path.join(root, '.dna')).length === 0, '[B directory] ...the directory is left as it was and no temporary file remains')
}
if (WIN || ROOT_USER) console.log('  • B unreadable-by-permission skipped (Windows / running as root)')
else {
  // 000: neither readable nor writable. 444: readable, not writable. Neither is replaced by a rename
  // (it would copy the mode, or swap the file in without a word): the in-place write fails and is named, as before #400.
  for (const [mode, label] of [[0o000, '000'], [0o444, '444']]) {
    const root = await project(`b-perm-${label}`)
    fs.writeFileSync(statePath(root), '{"keep":1,"severities":{}}') // (#685: dna's state, so only the permission refuses it)
    fs.chmodSync(statePath(root), mode)
    const r = dna(root, CHECK)
    const r2 = dna(root, CHECK)
    fs.chmodSync(statePath(root), 0o600)
    const got = lines(r.stdout + r.stderr)
    if (mode === 0) expect(got.length === 1 && /EACCES/.test(got[0]) && r.status === 1, `[B permission ${label}] a state.json this process may not read is named (EACCES) and the run goes on`, () => `${r.status}\n${r.stdout.slice(-300)}`)
    expect(/✗ ds-lint: could not write \.dna[\\/]state\.json \(EACCES/.test(r.stderr) && r.status === 1 && !/^\s+at .*\.mjs/m.test(r.stderr), `[B permission ${label}] the write is refused and named (EACCES), exit 1, no stack trace`, () => `${r.status}\n${r.stderr.slice(-300)}`)
    expect(readBytes(statePath(root)) === '{"keep":1,"severities":{}}' && leftovers(path.join(root, '.dna')).length === 0, `[B permission ${label}] ...the file is not replaced (same bytes), no temporary file`)
    expect(/could not write \.dna[\\/]state\.json/.test(r2.stderr), `[B permission ${label}] ...and the next run says so again, not a quiet replacement`)
  }
}
{
  // #685 — a config's `stateFile` is ignored: the state stays .dna/state.json, the other file untouched
  const root = await project('b-statefile', { stateFile: 'cache/lint-state.json', includePaths: [SRC], tokenSources: [`${SRC}/app.css`], rules: {} })
  fs.mkdirSync(path.join(root, 'cache'), { recursive: true })
  fs.writeFileSync(path.join(root, 'cache', 'lint-state.json'), 'not json')
  const r = dna(root, CHECK)
  expect(/"stateFile": "cache\/lint-state\.json" in ds-lint\.config\.json is ignored/.test(r.stderr) && readBytes(path.join(root, 'cache', 'lint-state.json')) === 'not json', '[B stateFile] a config\'s `stateFile` is named as ignored, and that file is untouched (#685)', () => r.stderr.slice(-300))
  expect(JSON.parse(readBytes(statePath(root))).severities && leftovers(path.join(root, '.dna')).length === 0, '[B stateFile] ...and the atomic write lands in .dna/state.json, with no temporary file')
}
{
  // a missing file says nothing, in both commands
  const root = await project('b-missing')
  const r = dna(root, CHECK)
  expect(lines(r.stdout + r.stderr).length === 0 && !/state\.json/.test(r.stdout), '[B missing] no state.json: nothing said (the first run of a project)', () => r.stdout.slice(-300))
}

// ── B similar: both modes (needs the optional `typescript` peer) ──
{
  const simProject = async (name) => {
    const root = tmpDir(name)
    const w = (f, c) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), c) }
    w('ds-lint.config.json', JSON.stringify({ engine: 'old', includePaths: ['app'], tokenSources: ['app/tokens.css'], inventory: { dirs: ['app/components'] }, rules: {} }))
    w('app/tokens.css', ':root { --ink: #111111; }\n')
    w('app/components/Tag.tsx', 'export function Tag({ children }: { children: string }) {\n  return <span className="inline-flex items-center gap-1 rounded-full px-3 py-1 text-xs font-semibold bg-gray-100 text-gray-600">{children}</span>\n}\n')
    w('app/pages/Screen.tsx', 'export function Screen() {\n  return <main><span className="inline-flex items-center gap-1 rounded-full px-3 py-1 text-xs font-semibold bg-gray-100 text-gray-600">new</span></main>\n}\n')
    return root
  }
  const probeRoot = await simProject('b-sim-probe')
  const probe = dna(probeRoot, ['similar', '--audit'])
  if (!/rebuild of an existing component/.test(probe.stdout)) console.log('  • B similar NOT EXERCISED: `dna similar` needs the optional `typescript` peer, absent here')
  else {
    for (const [mode, args] of [['--audit', ['similar', '--audit']], ['diff-mode', ['similar']]]) {
      const root = await simProject(`b-sim-${mode.replace('-', '')}`)
      if (mode === 'diff-mode') for (const cmd of ['git init -q && git config maintenance.auto false && git config gc.auto 0', 'git config user.email t@example.com', 'git config user.name T', 'git add -A', 'git commit -q -m init']) execSync(cmd, { cwd: root, stdio: 'pipe' })
      fs.mkdirSync(path.join(root, '.dna'), { recursive: true })
      fs.writeFileSync(statePath(root), '{"lastAudit": ')
      const r = dna(root, args)
      expect(lines(r.stdout + r.stderr).length === 1 && /⚠ \.dna[\\/]state\.json could not be read \(/.test(r.stdout) && r.status === 0, `[B similar ${mode}] named once, the run goes on (exit 0)`, () => `${r.status}\n${r.stdout.slice(0, 400)}${r.stderr}`)
      if (mode === '--audit') expect(JSON.parse(readBytes(statePath(root))).lastAudit?.similar, '[B similar --audit] ...and the summary is recorded into a valid file')
    }
    // the library result and the MCP payload carry it, on a findings run and on an early error return
    const quietly = async (fn) => { const l = console.log, e = console.error; console.log = () => {}; console.error = () => {}; try { return await fn() } finally { console.log = l; console.error = e } }
    const root = await simProject('b-sim-lib')
    fs.mkdirSync(path.join(root, '.dna'), { recursive: true })
    fs.writeFileSync(statePath(root), '')
    const res = await quietly(() => runSimilar({ root, audit: true }))
    expect(/^\.dna[\\/]state\.json could not be read \(the file is empty\) — starting from an empty state/.test(res.stateWarning ?? '') && res.status === 'findings', '[B similar lib] runSimilar returns `stateWarning`, its status unchanged', () => JSON.stringify(res).slice(0, 300))
    fs.writeFileSync(statePath(root), '')
    const tools = {}
    similarToolGroup.register({ tool: (name, _d, _s, handler) => { tools[name] = handler } }, async () => ({ root }))
    const payload = JSON.parse((await quietly(() => tools.dna_similar({ cwd: root }))).content[0].text)
    expect(/state\.json could not be read \(the file is empty\)/.test(payload.stateWarning ?? '') && payload.count === 1, '[B similar mcp] the dna_similar payload carries `stateWarning`', () => JSON.stringify(payload).slice(0, 300))
    fs.writeFileSync(statePath(root), '')
    const bad = await quietly(() => runSimilar({ root, audit: false, base: 'no-such-ref' }))
    expect(bad.status === 'error' && !!bad.stateWarning, '[B similar lib] an early error return (an unresolvable base) carries `stateWarning` too', () => JSON.stringify(bad).slice(0, 300))
  }
}

// ── C. a symbolic link (or a second hard link) is never replaced ──
if (WIN) console.log('  • C skipped on Windows (links need privileges)')
else {
  const root = await project('c-link')
  const real = path.join(root, '.dna', 'shared-state.json')
  fs.writeFileSync(real, JSON.stringify({ severities: { 'x-old': 'warn' }, keep: 1 }, null, 2))
  fs.symlinkSync('shared-state.json', statePath(root))
  const before = readBytes(real)
  const r = dna(root, CHECK)
  expect(fs.lstatSync(statePath(root)).isSymbolicLink() && fs.readlinkSync(statePath(root)) === 'shared-state.json', '[C symlink] state.json is still the same symbolic link after a run', () => `${r.stdout.slice(-200)}`)
  // #685 — a link inside the project is no longer written through: refused, named, the target unchanged
  expect(r.status === 1 && readBytes(real) === before && /\.dna\/state\.json is a link \(to shared-state\.json\)/.test(r.stdout + r.stderr), '[C symlink] ...the run is refused and the link named; its target is unchanged (#685)', () => (r.stdout + r.stderr).slice(-400))
  expect(leftovers(path.join(root, '.dna')).length === 0, '[C symlink] ...and no temporary file was made')
  const h = tmpDir('c-hard')
  const a = path.join(h, 'a.json'); const b = path.join(h, 'b.json')
  fs.writeFileSync(a, '{"k":1}'); fs.linkSync(a, b)
  writeFileAtomic(a, '{"k":2}')
  expect(readBytes(b) === '{"k":2}' && fs.statSync(a).ino === fs.statSync(b).ino, '[C hard link] a file with another hard link is written in place, so the other name sees it')
  // a dangling link is created through, as before
  const d = path.join(h, 'dangling.json')
  fs.symlinkSync(path.join(h, 'gone.json'), d)
  writeFileAtomic(d, '{}')
  expect(fs.lstatSync(d).isSymbolicLink() && readBytes(path.join(h, 'gone.json')) === '{}', '[C dangling] a dangling link is written through (creating its target), not replaced')
}

// ── D. a write that fails is named, with no temporary file left ──
if (WIN || ROOT_USER) console.log('  • D skipped (Windows / running as root: a read-only directory still writes)')
else {
  const dir = tmpDir('d')
  fs.mkdirSync(path.join(dir, '.dna'))
  fs.writeFileSync(path.join(dir, '.dna', 'state.json'), '{"severities":{}}')
  fs.chmodSync(path.join(dir, '.dna'), 0o555)
  // an existing, writable state.json in a directory no file can be made in: written in place, as before #400
  let err = null
  try { writeState(dir, path.join(dir, '.dna', 'state.json'), { severities: { a: 'error' } }) } catch (e) { err = e }
  expect(!err && JSON.parse(readBytes(path.join(dir, '.dna', 'state.json'))).severities?.a === 'error' && leftovers(path.join(dir, '.dna')).length === 0, '[D] a read-only .dna/ holding a writable state.json: written in place, as before — no error, no temporary file', () => String(err))
  // no state.json yet: the system's own error, named by the write guard, nothing left behind
  fs.chmodSync(path.join(dir, '.dna'), 0o755)
  fs.rmSync(path.join(dir, '.dna', 'state.json'))
  fs.chmodSync(path.join(dir, '.dna'), 0o555)
  err = null
  try { writeState(dir, path.join(dir, '.dna', 'state.json'), { severities: { a: 'error' } }) } catch (e) { err = e }
  fs.chmodSync(path.join(dir, '.dna'), 0o755)
  expect(err?.code === 'EACCES' && !fs.existsSync(path.join(dir, '.dna', 'state.json')) && leftovers(path.join(dir, '.dna')).length === 0, '[D] a read-only .dna/ with no state.json: EACCES (the creation) reaches the caller, nothing left behind', () => String(err))
  // the same through the CLI: a second `dna check` in a project whose .dna/ became read-only still runs as before
  const root = await project('d-cli')
  const first = dna(root, CHECK)
  fs.chmodSync(path.join(root, '.dna'), 0o555)
  const second = dna(root, CHECK)
  fs.chmodSync(path.join(root, '.dna'), 0o755)
  expect(second.status === first.status && !/could not write/.test(second.stderr) && leftovers(path.join(root, '.dna')).length === 0, '[D] `dna check` with a read-only .dna/ behaves as before: same exit code as the first run, no write failure named', () => `${first.status} ${second.status}\n${second.stderr.slice(-300)}`)
  // a full disk is not a reason to write in place: named, old file intact
  const full = tmpDir('d-full')
  const fp = path.join(full, 'state.json')
  fs.writeFileSync(fp, '{"keep":1,"severities":{}}')
  const realOpen = fs.openSync
  fs.openSync = (f, ...rest) => { if (String(f).endsWith('.tmp')) throw Object.assign(new Error('ENOSPC: no space left on device, open'), { code: 'ENOSPC' }); return realOpen(f, ...rest) }
  err = null
  try { writeState(full, fp, { severities: { a: 'error' } }) } catch (e) { err = e } finally { fs.openSync = realOpen }
  expect(err?.code === 'ENOSPC' && readBytes(fp) === '{"keep":1,"severities":{}}', '[D] no room for the temporary file (ENOSPC) is named and the old file is left intact, not written in place', () => String(err))
}

// ── F. BOM, mode, and the sweep of a dead run's temporary files ──
{
  const dir = tmpDir('f-bom')
  const p = path.join(dir, 'state.json')
  fs.writeFileSync(p, '﻿' + JSON.stringify({ severities: { a: 'warn' } }))
  const r = readStateReport(dir, p)
  expect(r.problem === null && r.state.severities?.a === 'warn', '[F BOM] a state.json written with a byte-order mark reads like one without (#356)', () => JSON.stringify(r))
}
if (WIN) console.log('  • F mode / sweep skipped on Windows (modes, pids)')
else {
  const dir = tmpDir('f-mode')
  const p = path.join(dir, 'state.json')
  fs.writeFileSync(p, '{}')
  fs.chmodSync(p, 0o640)
  writeState(dir, p, { severities: {} })
  expect((fs.statSync(p).mode & 0o777) === 0o640, '[F mode] the atomic write keeps the old file\'s mode (640)', () => (fs.statSync(p).mode & 0o777).toString(8))

  const dead = spawnSync(process.execPath, ['-e', '0']).pid // a process that has ended
  const sweepDir = tmpDir('f-sweep')
  const sp = path.join(sweepDir, 'state.json')
  const names = {
    deadTmp: `.state.json.${dead}.deadbeef.tmp`,
    liveTmp: `.state.json.${process.ppid}.deadbeef.tmp`,
    otherFile: `.state.json.${dead}.notes.tmp`,
    otherName: `.other.json.${dead}.deadbeef.tmp`,
    backup: 'state.json.bak',
  }
  for (const n of Object.values(names)) fs.writeFileSync(path.join(sweepDir, n), 'x')
  writeState(sweepDir, sp, { severities: {} })
  const left = fs.readdirSync(sweepDir)
  expect(!left.includes(names.deadTmp), '[F sweep] a temporary file of a process that is no longer running is removed after a successful write', () => String(left))
  expect(left.includes(names.liveTmp) && left.includes(names.otherFile) && left.includes(names.otherName) && left.includes(names.backup), '[F sweep] ...a running process\'s file and every file not of the exact name are left alone', () => String(left))
  // a failed write sweeps nothing
  const failDir = tmpDir('f-sweep-fail')
  fs.writeFileSync(path.join(failDir, 'state.json'), '{}')
  fs.writeFileSync(path.join(failDir, names.deadTmp), 'x')
  const realRename = fs.renameSync
  fs.renameSync = () => { throw Object.assign(new Error('EIO'), { code: 'EIO' }) }
  try { writeState(failDir, path.join(failDir, 'state.json'), {}) } catch { /* expected */ } finally { fs.renameSync = realRename }
  expect(fs.existsSync(path.join(failDir, names.deadTmp)), '[F sweep] ...and a write that failed removes none')
}

// ── E. a good state file: no state line ──
{
  const root = await project('e')
  const first = dna(root, CHECK)
  const second = dna(root, CHECK)
  expect(!/state\.json/.test(first.stdout + second.stdout), '[E] a run with a good (or no) state file mentions state.json nowhere')
  const text = readBytes(statePath(root))
  expect(text === JSON.stringify(JSON.parse(text), null, 2), '[E] state.json is written as JSON.stringify(state, null, 2), as before')
}

for (const d of scratch) fs.rmSync(d, { recursive: true, force: true })
console.log(failures ? `\n${failures} failure(s)\n` : '\nall passed\n')
process.exit(failures ? 1 : 0)
