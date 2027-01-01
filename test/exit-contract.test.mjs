#!/usr/bin/env node
/**
 * Issue #500 — the exit contract (core/exit-contract.mjs, ADR-0006 §6):
 *   0 checked and clean · 1 an error finding or a real failure · 2 nothing was checked (the lint
 *   step examined 0 files or 0 declarations) or a step asked for by name was skipped or verified
 *   nothing. 1 outranks 2, 2 outranks 0. `--allow-empty` makes 2 a 0; a hook run (DNA_HOOK=1)
 *   always behaves as if it were given; no identity stays exit 0 with the seed message.
 * Every path the issue lists has a case asserting the exit code AND the message. The real binary
 * runs in scratch directories; the MCP `dna_check` tool is called through its registered handler.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync, execFileSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { combineExitCodes, checkRunExit, classifyCheckStep } from '../core/exit-contract.mjs'
import { legacyHookContent, legacyHookLine } from '../core/hook.mjs'
import { checkToolGroup } from '../mcp/tools/check-tools.mjs'
import { runAllow } from '../core/index.mjs'
import { setEngine } from '../core/engine.mjs'
// #694: learned is the default engine now; this test is about the old engine's behaviour, so it pins it
setEngine('old')
import { oldEngine, pinOldConfig } from './fixtures/old-engine.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const BIN = path.join(__dirname, '../bin/dna.mjs')
const ABSENT_TS = pathToFileURL(path.join(__dirname, 'fixtures/absent-ts-loader.mjs')).href
let failures = 0
const expect = (cond, msg, detail) => { if (!cond) { failures++; console.log(`  ✗ ${msg}${detail ? `\n      ${String(detail()).slice(0, 1200).replace(/\n/g, '\n      ')}` : ''}`) } else console.log(`  ✓ ${msg}`) }
const tmps = []
const mk = (name) => { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `dna-exit-${name}-`))); tmps.push(d); return d }
const w = (root, rel, text) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), text) }
const emptyGlobal = path.join(mk('gitcfg'), 'gitconfig')
fs.writeFileSync(emptyGlobal, '')
const ENV = { ...process.env, NO_COLOR: '1', GIT_CONFIG_GLOBAL: emptyGlobal, GIT_CONFIG_NOSYSTEM: '1' }
delete ENV.DNA_HOOK
const dna = (root, args, { env = {}, node = [] } = {}) => {
  const r = spawnSync(process.execPath, [...node, BIN, ...oldEngine(args)], { cwd: root, encoding: 'utf8', env: { ...ENV, ...env } })
  return { code: r.status, out: r.stdout, err: r.stderr, all: r.stdout + r.stderr }
}
const parse = (t) => { try { return JSON.parse(t) } catch { return null } }

console.log('\nexit-contract (issue #500) — 0 clean, 1 findings or failure, 2 nothing checked; --allow-empty; hook runs never block on "nothing checked"')

// ── the table ───────────────────────────────────────────────────────────────────────
console.log('\n1. precedence: 1 > 2 > 0')
expect(combineExitCodes([]) === 0 && combineExitCodes([0, 0]) === 0, 'no step, or every step clean: 0')
expect(combineExitCodes([0, 2]) === 2 && combineExitCodes([2, 0, 2]) === 2, 'clean + nothing checked: 2')
expect(combineExitCodes([2, 1]) === 1 && combineExitCodes([1, 2]) === 1 && combineExitCodes([0, 1]) === 1, 'a failure outranks nothing checked and clean: 1')
const LINT_EMPTY = { code: 0, status: 'no-op', emptyReason: 'no-declarations', coverage: { examined: 1, skipped: 0 } }
const LINT_PASS = { code: 0, status: 'pass' }
const CN_NOOP = { code: 0, status: 'no-op', reason: 'cn-not-configured' }
const run = (steps, o) => checkRunExit(steps.map(([id, result, requested = false]) => ({ id, result, requested })), o)
expect(run([['lint', LINT_EMPTY]]).code === 2, 'lint no-op (audit, 0 declarations), alone: 2')
expect(run([['lint', LINT_EMPTY]], { allowEmpty: true }).code === 0, '…with allowEmpty: 0')
expect(run([['lint', { code: 0, status: 'no-identity' }]]).code === 0, 'no identity: 0 (the seed message, by design)')
expect(run([['lint', LINT_PASS], ['cn', CN_NOOP, true]]).code === 0 && run([['lint', LINT_PASS], ['cn', CN_NOOP, true]]).entries[0].step === 'cn', '(a) lint checked, a requested cn checked nothing: 0, cn named')
expect(run([['lint', LINT_PASS], ['cn', CN_NOOP]]).entries.length === 0, 'a cn no-op --only did not name: not named, 0')
expect(run([['cn', CN_NOOP, true]]).code === 2, 'one requested step that checked nothing: 2')
expect(run([['lint', LINT_EMPTY], ['cn', { code: 0, status: 'pass' }, true]]).code === 0, '(a) lint checked nothing, cn checked: 0')
expect(run([['lint', { code: 0, status: 'no-op', emptyReason: 'nothing-changed' }], ['cn', CN_NOOP, true]]).code === 0, '(b) a diff with nothing dna reads changed is an answer: 0, even beside a requested no-op')
{
  const u = run([['lint', { code: 0, status: 'no-op', emptyReason: 'changed-files-unexamined', changedUnexamined: [{ file: 'a.tsx', reason: 'resolver-unavailable' }] }], ['cn', CN_NOOP, true]])
  expect(u.code === 0 && u.entries[0].unexamined[0].file === 'a.tsx', '(b, round 3) a diff whose changed files dna is meant to read were not examined: 0, the files listed')
}
expect(run([['render', { code: 0, status: 'no-op', reason: 'no-changes' }, true]]).code === 0, 'render in a diff with no render code changed: an answer, 0')
expect(run([['render', { code: 0, status: 'no-op', reason: 'no-config' }, true]]).code === 2, '--only=render with no render config: 2')
expect(run([['render', { code: 0, status: 'pass', elements: 0 }, true]]).code === 2 && classifyCheckStep('render', { code: 0, status: 'pass', elements: 0 }, { requested: true }).entry.reason === 'no-elements-verified', 'a requested render step that verified 0 elements: 2, reason no-elements-verified')
expect(run([['render', { code: 0, status: 'pass', elements: 3 }, true]]).code === 0, 'a requested render step that verified elements: 0')
expect(run([['lint', LINT_EMPTY], ['manifest', { code: 1, status: 'fail' }, true]]).code === 1, 'a failed step outranks nothing checked: 1')

// ── fixtures ────────────────────────────────────────────────────────────────────────
const CSS = `:root { --ink: #14141a; --paper: #fbfbf9; }\n.page { color: var(--ink); background: var(--paper); padding: 16px; font-size: 16px; }\n`
function cleanProject() {
  const r = mk('clean')
  w(r, 'styles/app.css', CSS)
  const s = dna(r, ['start', '--yes'])
  if (s.code !== 0) throw new Error(`start failed: ${s.all}`)
  pinOldConfig(r) // #694: the hook runs dna with no flag
  return r
}
function emptyScope() {
  const r = mk('empty')
  // one stylesheet in scope with no declaration in it, and no token source
  w(r, 'ds-lint.config.json', JSON.stringify({ engine: 'old', includePaths: ['app'], tokenSources: [] }))
  w(r, 'app/empty.css', '/* nothing here yet */\n')
  return r
}

// ── 2. lint checked 0 declarations ──────────────────────────────────────────────────
console.log('\n2. lint: 0 declarations / 0 files examined')
{
  const r = emptyScope()
  const a = dna(r, ['check', '--audit'])
  expect(a.code === 2, `0 declarations: exit 2 (got ${a.code})`, () => a.all)
  expect(/ds-lint — nothing to check \(\d+ file\(s\) in scope, 0 declarations\) — audit \(whole repo\) — examined 1 · skipped 0/.test(a.out), 'the no-op line carries examined N · skipped K', () => a.out)
  expect(a.out.includes('✗ dna check — nothing was checked: lint checked 0 declarations (examined 1 · skipped 0) — exit 2 (pass --allow-empty to exit 0 when nothing is checked)'), 'the closing line names why and the opt-out', () => a.out)
  const b = dna(r, ['check', '--audit', '--allow-empty'])
  expect(b.code === 0 && b.out.includes('ℹ dna check — nothing was checked: lint checked 0 declarations (examined 1 · skipped 0) — exit 0 (--allow-empty)'), `--allow-empty: exit 0, and still said (got ${b.code})`, () => b.out)
  const c = dna(r, ['check', '--audit', '--allow-empty=0'])
  expect(c.code === 2, `--allow-empty=0 is off: exit 2 (got ${c.code})`)
  const h = dna(r, ['check', '--audit'], { env: { DNA_HOOK: '1' } })
  expect(h.code === 0 && h.out.includes('exit 0 (a pre-commit hook run, DNA_HOOK=1, never fails for checking nothing)'), `a hook run (DNA_HOOK=1): exit 0, said (got ${h.code})`, () => h.out)
}
{
  // a JS/TS-only project with TypeScript unavailable: every file skipped, 0 examined
  const r = mk('nots')
  w(r, 'ds-lint.config.json', JSON.stringify({ engine: 'old', includePaths: ['app'] }))
  w(r, 'app/App.tsx', 'export const App = () => <div style={{ color: "#ff0000" }} />\n')
  const a = dna(r, ['check', '--audit'], { node: ['--no-warnings', '--experimental-loader', ABSENT_TS] })
  expect(a.code === 2, `JS/TS only, no TypeScript: exit 2, not a silent pass (got ${a.code})`, () => a.all)
  expect(/examined 0 · skipped 1 \(1 resolver-unavailable\)/.test(a.out) && a.out.includes('nothing was checked: lint examined 0 files (skipped 1)'), 'the headline and the closing line say 0 examined, 1 skipped', () => a.out)
}

// ── 2b. diff mode: nothing dna reads changed (0) vs changed files dna could not read (2) ─
console.log('\n2b. diff mode')
const GITC = ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false']
const gitIn = (root) => (args) => execFileSync('git', [...GITC, ...args], { cwd: root, encoding: 'utf8', env: ENV, stdio: ['ignore', 'pipe', 'pipe'] })
function committed(files) {
  const r = mk('diff')
  for (const [f, t] of Object.entries(files)) w(r, f, t)
  const git = gitIn(r)
  git(['init', '-q']); git(['config', 'maintenance.auto', 'false']); git(['config', 'gc.auto', '0']); git(['add', '-A']); git(['commit', '-q', '-m', 'base'])
  return { r, git }
}
{
  const { r } = committed({ 'ds-lint.config.json': JSON.stringify({ engine: 'old', includePaths: ['app'] }), 'app/a.css': '.a { color: #111111; }\n', 'app/notes.md': 'x\n', 'app/data.json': '{}\n', 'README.md': 'x\n' })
  w(r, 'README.md', 'y\n'); w(r, 'app/notes.md', 'y\n'); w(r, 'app/data.json', '{"a":1}\n')
  const a = dna(r, ['check'])
  expect(a.code === 0 && a.out.includes('ℹ dna check — lint: no changed file holds anything dna reads — this does not change the exit code') && !a.out.includes('nothing was checked'), `a diff that changed only README, a .md and a .json (in includePaths too): exit 0, named (got ${a.code})`, () => a.out)
  const n = dna(r, ['check', '--only=lint,cn'])
  expect(n.code === 0 && n.out.includes('cn was asked for with --only and checked nothing (cn-not-configured)'), `…the hook's --only=lint,cn with no cn.module: exit 0 too (got ${n.code})`, () => n.out)
  const j = parse(dna(r, ['check', '--json']).out)
  expect(j?.exitCode === 0 && j?.nothingChecked?.[0]?.reason === 'nothing-changed', '--json: exitCode 0, nothingChecked lint nothing-changed', () => JSON.stringify(j?.nothingChecked))
}
{
  // a changed .tsx with TypeScript unavailable: the file dna is meant to read was not examined
  const { r } = committed({ 'ds-lint.config.json': JSON.stringify({ engine: 'old', includePaths: ['app'] }), 'app/App.tsx': 'export const App = () => <div />\n' })
  w(r, 'app/App.tsx', 'export const App = () => <div style={{ color: "#ff0000" }} />\n')
  const nt = { node: ['--no-warnings', '--experimental-loader', ABSENT_TS] }
  const a = dna(r, ['check'], nt)
  expect(a.code === 0 && a.out.includes('  ⚠ 1 changed file(s) not checked: app/App.tsx (TypeScript unavailable) — the exit code is unchanged') && a.out.includes('ℹ dna check — lint: 1 changed file(s) not checked (named above) — this does not change the exit code'), `a diff touching a .tsx with TypeScript unavailable: exit 0, the file named with a ⚠ (got ${a.code})`, () => a.all)
  const j = parse(dna(r, ['check', '--json'], nt).out)
  expect(j?.exitCode === 0 && j?.nothingChecked?.[0]?.reason === 'changed-files-unexamined' && j.nothingChecked[0].unexamined?.[0]?.file === 'app/App.tsx' && j.nothingChecked[0].unexamined[0].reason === 'resolver-unavailable', '…--json: exitCode 0, nothingChecked lists the file and its reason', () => JSON.stringify(j?.nothingChecked))
  const au = dna(r, ['check', '--audit'], nt)
  expect(au.code === 2 && au.out.includes('nothing was checked: lint examined 0 files (skipped 1)'), `…the same project with --audit, nothing examined: exit 2 (got ${au.code})`, () => au.out)
}
{
  // a changed style-bearing file no resolver reads (.vue) is one dna was meant to read
  const { r } = committed({ 'ds-lint.config.json': JSON.stringify({ engine: 'old', includePaths: ['app'] }), 'app/A.vue': '<template><div/></template>\n' })
  w(r, 'app/A.vue', '<template><div style="color:#f00"/></template>\n')
  const a = dna(r, ['check'])
  expect(a.code === 0 && a.out.includes('⚠ 1 changed file(s) not checked: app/A.vue (no reader for .vue)'), `a diff touching only a .vue file (no resolver, style-bearing): exit 0, named with a ⚠ (got ${a.code})`, () => a.out)
}

// ── 3. no identity: exit 0 with the seed message ────────────────────────────────────
console.log('\n3. no identity')
{
  const r = mk('bare')
  const a = dna(r, ['check'])
  expect(a.code === 0 && a.out.includes('No identity found — nothing to check.') && !a.out.includes('nothing was checked:'), `no identity: exit 0, the seed message, no exit-2 line (got ${a.code})`, () => a.out)
  const j = parse(dna(r, ['check', '--json']).out)
  expect(j?.exitCode === 0 && j?.status === 'no-identity', '--json: exitCode 0, status no-identity')
}

// ── 4. a clean run, and the headline counts ─────────────────────────────────────────
console.log('\n4. checked and clean; findings')
{
  const r = cleanProject()
  const a = dna(r, ['check', '--audit'])
  expect(a.code === 0 && /✓ ds-lint clean — 1 file\(s\), \d+ declaration\(s\) — audit \(whole repo\) — examined 1 · skipped 0\n/.test(a.out) && !a.out.includes('nothing was checked'), `clean: exit 0, the headline carries examined 1 · skipped 0 (got ${a.code})`, () => a.out)
  fs.appendFileSync(path.join(r, 'styles/app.css'), '.bad { color: #ff5533; }\n')
  const b = dna(r, ['check', '--audit'])
  expect(b.code === 1 && /✗ ds-lint — \d+ error\(s\), \d+ warning\(s\) — audit \(whole repo\) — examined 1 · skipped 0/.test(b.out), `findings: exit 1, the findings headline carries the counts (got ${b.code})`, () => b.out)
  // precedence through the binary: an error finding + a requested step that checked nothing → 1
  const c = dna(r, ['check', '--audit', '--only=lint,cn'])
  expect(c.code === 1 && c.out.includes('cn was asked for with --only and checked nothing (cn-not-configured)'), `an error finding beside a requested no-op step: exit 1, the no-op still named (got ${c.code})`, () => c.out)
}
{
  // (a) a partly-configured run: lint checked, the requested cn step has no cn.module → 0, cn named
  const r = cleanProject()
  const a = dna(r, ['check', '--audit', '--only=lint,cn'])
  expect(a.code === 0 && a.out.includes('ℹ dna check — cn was asked for with --only and checked nothing (cn-not-configured) — this does not change the exit code'), `--only=lint,cn, lint checked, no cn.module: exit 0, cn named (got ${a.code})`, () => a.out)
}
{
  // decision 2 — a stylesheet that only uses var() is checked and clean
  const r = mk('varonly')
  w(r, 'ds-lint.config.json', JSON.stringify({ engine: 'old', includePaths: ['ui'], tokenSources: ['styles/tokens.css'] }))
  w(r, 'styles/tokens.css', ':root { --ink: #111111; }\n')
  w(r, 'ui/a.css', '.a { color: var(--ink); }\n')
  const a = dna(r, ['check', '--audit'])
  expect(a.code === 0 && /ds-lint clean — 1 file\(s\), 1 declaration\(s\)/.test(a.out) && !a.out.includes('nothing was checked'), `a var()-only stylesheet: clean, 1 declaration, exit 0 (got ${a.code})`, () => a.out)
}

// ── 5. cn.module configured but missing ─────────────────────────────────────────────
console.log('\n5. cn.module names a missing file')
{
  const r = cleanProject()
  const cfgPath = path.join(r, 'ds-lint.config.json')
  const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'))
  fs.writeFileSync(cfgPath, JSON.stringify({ ...cfg, cn: { module: 'lib/cn.mjs' } }, null, 2))
  const a = dna(r, ['check', '--audit', '--only=cn'])
  expect(a.code === 2, `--only=cn, module missing: exit 2 (got ${a.code})`, () => a.all)
  expect(a.out.includes('check:cn — nothing to check (cn.module is configured as "lib/cn.mjs", and that file is missing: ') && !a.out.includes('no cn.module configured'), 'the message says the file is missing, not "not configured"', () => a.out)
  expect(a.out.includes('cn was asked for with --only and checked nothing (cn-module-missing)'), 'the closing line names cn-module-missing', () => a.out)
  const b = dna(r, ['check', '--audit'])
  expect(b.code === 0 && b.out.includes('and that file is missing') && !b.out.includes('nothing was checked'), `default run: the cn step is a named no-op, lint checked: exit 0 (got ${b.code})`, () => b.out)
  const j = parse(dna(r, ['check', '--audit', '--only=cn', '--json']).out)
  expect(j?.exitCode === 2 && j?.steps?.cn?.reason === 'cn-module-missing' && j?.nothingChecked?.[0]?.step === 'cn', '--json: exitCode 2, steps.cn.reason cn-module-missing, nothingChecked names cn', () => JSON.stringify(j))
}

// ── 6. --only=render with no render config; --only=manifest no-op ───────────────────
console.log('\n6. requested steps that were skipped')
{
  const r = cleanProject()
  const a = dna(r, ['check', '--audit', '--only=render'])
  expect(a.code === 2 && a.out.includes('check:rendered — nothing to check (no check-rendered config)') && a.out.includes('render was asked for with --only and checked nothing (no-config)'), `--only=render, no render config: exit 2, named (got ${a.code})`, () => a.all)
  const m = dna(r, ['check', '--audit', '--only=manifest'])
  expect(m.code === 2 && m.out.includes('check:manifest — nothing to check (no manifest config)') && m.out.includes('manifest was asked for with --only and checked nothing (no-config)'), `--only=manifest, no manifest config: exit 2, named (got ${m.code})`, () => m.all)
  const ok = dna(r, ['check', '--audit', '--only=manifest', '--allow-empty'])
  expect(ok.code === 0 && ok.out.includes('exit 0 (--allow-empty)'), `--only=manifest --allow-empty: exit 0 (got ${ok.code})`, () => ok.all)
  const d = dna(r, ['check', '--audit'])
  expect(d.code === 0 && !d.out.includes('nothing was checked'), `default run: the unconfigured render/manifest steps do not make it 2 (got ${d.code})`, () => d.out)
}

// ── 7. --json and the MCP tool follow the same contract ─────────────────────────────
console.log('\n7. check --json and dna_check')
const tools = {}
checkToolGroup.register({ tool: (name, _d, _s, handler) => { tools[name] = handler } }, async () => ({ root: process.cwd() }))
{
  const r = emptyScope()
  const j = parse(dna(r, ['check', '--audit', '--json']).out)
  const jr = dna(r, ['check', '--audit', '--json'])
  expect(jr.code === 2 && j?.exitCode === 2 && j?.status === 'no-op' && j?.nothingChecked?.[0]?.step === 'lint' && j.nothingChecked[0].reason === 'no-declarations', `--json: exit 2 and exitCode 2, nothingChecked names lint (got ${jr.code})`, () => jr.out)
  const ja = parse(dna(r, ['check', '--audit', '--json', '--allow-empty']).out)
  expect(ja?.exitCode === 0 && ja?.nothingChecked?.length === 1, '--json --allow-empty: exitCode 0, nothingChecked still present')
  const m = parse((await tools.dna_check({ cwd: r, audit: true })).content[0].text)
  expect(m?.exitCode === 2 && m?.status === 'no-op' && m?.nothingChecked?.[0]?.reason === 'no-declarations', 'dna_check: exitCode 2, the same status and nothingChecked', () => JSON.stringify(m))
  const ma = parse((await tools.dna_check({ cwd: r, audit: true, allowEmpty: true })).content[0].text)
  expect(ma?.exitCode === 0, 'dna_check allowEmpty: exitCode 0')
  const c = cleanProject()
  const mc = parse((await tools.dna_check({ cwd: c, audit: true })).content[0].text)
  expect(mc?.exitCode === 0 && mc?.status === 'pass' && mc?.nothingChecked === undefined, 'dna_check on a clean project: exitCode 0, no nothingChecked')
}

// ── 8. figma diff ───────────────────────────────────────────────────────────────────
console.log('\n8. figma diff')
{
  const r = mk('figma')
  w(r, 'manifest.config.json', JSON.stringify({ cacheDir: '.dna/figma', screens: { home: { figma: 'x', page: 'pages/home.tsx' } } }))
  w(r, '.dna/figma/home.figma.json', JSON.stringify({ frames: [{ name: 'home', type: 'frame', children: [{ name: 'Sec-hero', type: 'frame', y: 0 }] }] }))
  fs.mkdirSync(path.join(r, 'fresh'))
  const a = dna(r, ['figma', 'diff', '--fresh=fresh'])
  expect(a.code === 2 && a.err.includes("✗ figma diff — no fresh dump found for 'home'") && a.err.includes('✗ dna figma diff checked nothing — exit 2 (pass --allow-empty to exit 0 when nothing is checked)'), `no fresh dump: exit 2, named (got ${a.code})`, () => a.all)
  const b = dna(r, ['figma', 'diff', '--fresh=fresh', '--allow-empty'])
  expect(b.code === 0 && b.err.includes("• figma diff — no fresh dump found for 'home'") && b.err.includes('ℹ dna figma diff checked nothing — exit 0 (--allow-empty)'), `--allow-empty: exit 0 (got ${b.code})`, () => b.all)
  w(r, 'fresh/home.figma.json', JSON.stringify({ frames: [{ name: 'home', type: 'frame', children: 'not-a-list' }] }))
  const c = dna(r, ['figma', 'diff', '--fresh=fresh'])
  expect(c.code === 1, `a malformed fresh dump stays a real failure: exit 1 (got ${c.code})`, () => c.all)
  const n = mk('figma-none')
  const d = dna(n, ['figma', 'diff', '--fresh=fresh'])
  expect(d.code === 2 && d.out.includes('figma diff — nothing to diff (no manifest config)'), `no manifest config: exit 2 (got ${d.code})`, () => d.all)
}

// ── 9. shapes --json ────────────────────────────────────────────────────────────────
console.log('\n9. shapes')
{
  const r = mk('shapes')
  const a = dna(r, ['shapes', '--json'])
  const j = parse(a.out)
  expect(a.code === 2 && j?.status === 'skipped' && j?.reason === 'no-dump-configured' && /no shapes\.dump configured/.test(j?.message ?? '') && j?.exitCode === 2, `shapes --json, no dump: a JSON {status, reason}, exit 2 (got ${a.code}: ${a.out})`)
  const b = dna(r, ['shapes'])
  expect(b.code === 2 && b.out.includes('shapes — skipped (no shapes.dump configured in manifest config) — exit 2 (pass --allow-empty'), `shapes, no dump: exit 2, said (got ${b.code})`, () => b.out)
  const c = dna(r, ['shapes', '--json', '--allow-empty'])
  expect(c.code === 0 && parse(c.out)?.status === 'skipped' && parse(c.out)?.exitCode === 0, `shapes --json --allow-empty: exit 0 (got ${c.code})`)
  w(r, 'manifest.config.json', JSON.stringify({ shapes: { dump: 'dump.json' } }))
  const d = parse(dna(r, ['shapes', '--json']).out)
  expect(d?.status === 'skipped' && d?.reason === 'dump-not-found', 'shapes --json, dump missing: reason dump-not-found')
}

// ── 10. similar and inventory run on their own ──────────────────────────────────────
console.log('\n10. similar and inventory')
{
  const r = cleanProject()
  const s = dna(r, ['similar', '--audit'])
  expect(s.code === 2 && s.out.includes('similar — nothing to check (no inventory.dirs configured') && s.out.includes('✗ dna similar checked nothing — exit 2'), `similar, no inventory.dirs: exit 2, said (got ${s.code})`, () => s.all)
  const i = dna(r, ['inventory'])
  expect(i.code === 2 && i.out.includes('inventory — nothing to list (no inventory.dirs configured') && i.out.includes('✗ dna inventory checked nothing — exit 2'), `inventory, no inventory.dirs: exit 2, said (got ${i.code})`, () => i.all)
  const ia = dna(r, ['inventory', '--allow-empty'])
  expect(ia.code === 0 && ia.out.includes('ℹ dna inventory checked nothing — exit 0 (--allow-empty)'), `inventory --allow-empty: exit 0 (got ${ia.code})`, () => ia.all)
  const cfgPath = path.join(r, 'ds-lint.config.json')
  fs.writeFileSync(cfgPath, JSON.stringify({ ...JSON.parse(fs.readFileSync(cfgPath, 'utf8')), inventory: { dirs: ['components'] } }, null, 2))
  w(r, 'components/Button.tsx', 'export function Button() { return <button className="p-2">b</button> }\n')
  const nt = { node: ['--no-warnings', '--experimental-loader', ABSENT_TS] }
  const st = dna(r, ['similar', '--audit'], nt)
  expect(st.code === 2 && st.out.includes('similar — nothing to check (') && st.out.includes('dna similar checked nothing — exit 2'), `similar, no TypeScript: exit 2 (got ${st.code})`, () => st.all)
  const it = dna(r, ['inventory'], nt)
  expect(it.code === 2 && it.out.includes('inventory — nothing to list (') && it.out.includes('dna inventory checked nothing — exit 2'), `inventory, no TypeScript: exit 2 (got ${it.code})`, () => it.all)
}

// ── 11. allow family, not a terminal ────────────────────────────────────────────────
console.log('\n11. allow family with no terminal')
{
  const r = mk('family')
  w(r, 'ds-lint.config.json', JSON.stringify({ engine: 'old', includePaths: ['ui'], rules: { 'color-family-allowlist': { severity: 'error', allowedFamilies: [] } } }, null, 2) + '\n')
  w(r, '.dna/identity.yaml', 'families:\n  allowed: []\n')
  const a = dna(r, ['allow', 'family', 'white', '--why', 'x'])
  expect(a.code === 1 && /^not changed — "white" is not allowed: not an interactive terminal/.test(a.out) && a.out.includes('apply: dna allow family white --why "x" --yes'), `nothing changed for want of a terminal: exit 1, with the apply command (got ${a.code})`, () => a.all)
  const q = []
  const quiet = await runAllow({ root: r, axis: 'family', valueArg: 'white', why: 'x', log: (l) => q.push(l) })
  expect(quiet.code === 1 && quiet.status === 'no-op', 'runAllow returns code 1 for it')
}

// ── 12. the pre-commit hook: a commit that touches only a non-style file goes through ─
console.log('\n12. the pre-commit hook never blocks on "nothing checked"')
if (process.platform !== 'win32') {
  // Three hooks, each running THIS dna (an upgrade without a reinstall): the one `dna hook
  // install` writes now (DNA_HOOK=1), the whole-file hook 0.2.30 and earlier wrote, and the
  // 0.2.30 line in a core.hooksPath file. The project has no cn.module, and the hooks run
  // `--only=lint,cn`. A docs-only commit lands; a style commit is still checked (a finding
  // blocks it, a clean one lands).
  const forms = [
    ['the current hook', (r) => { const i = dna(r, ['hook', 'install']); if (i.code !== 0) throw new Error(i.all) }],
    ['the 0.2.30-and-earlier whole-file hook', (r) => { w(r, '.git/hooks/pre-commit', legacyHookContent()); fs.chmodSync(path.join(r, '.git/hooks/pre-commit'), 0o755) }],
    ['the 0.2.30 line in a core.hooksPath file', (r) => { gitIn(r)(['config', '--local', 'core.hooksPath', '.githooks']); w(r, '.githooks/pre-commit', `#!/bin/sh\n${legacyHookLine()}\n`); fs.chmodSync(path.join(r, '.githooks/pre-commit'), 0o755) }],
  ]
  for (const [what, install] of forms) {
    const r = cleanProject()
    const git = gitIn(r)
    git(['init', '-q']); git(['config', 'maintenance.auto', 'false']); git(['config', 'gc.auto', '0'])
    // dna installed in the project, as `npm i -D @calibrate-ds/dna` puts it
    w(r, 'node_modules/.bin/dna', `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(BIN)} "$@"\n`)
    fs.chmodSync(path.join(r, 'node_modules/.bin/dna'), 0o755)
    w(r, '.gitignore', 'node_modules/\n')
    git(['add', '-A']); git(['commit', '-q', '-m', 'base'])
    install(r)
    const commit = (msg) => {
      const before = git(['rev-parse', 'HEAD']).trim()
      const c = spawnSync('git', [...GITC, 'commit', '-q', '-m', msg], { cwd: r, encoding: 'utf8', env: ENV })
      return { code: c.status, landed: git(['rev-parse', 'HEAD']).trim() !== before, out: (c.stdout ?? '') + (c.stderr ?? '') }
    }
    w(r, 'README.txt', 'notes\n'); git(['add', 'README.txt'])
    const docs = commit('docs only')
    expect(docs.code === 0 && docs.landed && docs.out.includes('lint: no changed file holds anything dna reads'), `${what}: a docs-only commit lands (exit ${docs.code})`, () => docs.out)
    fs.appendFileSync(path.join(r, 'styles/app.css'), '.bad { color: #ff5533; }\n'); git(['add', '-A'])
    const bad = commit('a violation')
    expect(bad.code !== 0 && !bad.landed && /ERROR .* styles\/app\.css:\d+/.test(bad.out), `${what}: a style commit with a finding is checked and blocked (exit ${bad.code})`, () => bad.out)
    fs.writeFileSync(path.join(r, 'styles/app.css'), CSS + '.b { color: var(--ink); }\n'); git(['add', '-A'])
    const ok = commit('a clean style change')
    expect(ok.code === 0 && ok.landed && /ds-lint clean — 1 file\(s\)/.test(ok.out) && ok.out.includes('cn was asked for with --only and checked nothing (cn-not-configured)'), `${what}: a clean style commit is checked and lands, with no cn.module (exit ${ok.code})`, () => ok.out)
  }
  // #500 round 3 — commits whose changed files dna is meant to read and cannot (no reader for
  // .vue/.mdx/.html, a parse error, a .tsx with TypeScript unavailable) land under every legacy
  // hook form, with the ⚠ line; a --audit of the same project, which reads nothing, still exits 2
  const NOT_READ = [
    ['a .vue-only commit', 'app/A.vue', '<template><div style="color:#f00"/></template>\n', 'app/A.vue (no reader for .vue)'],
    ['an .mdx-only commit', 'app/B.mdx', '# b\n<div style={{ color: "#f00" }} />\n', 'app/B.mdx (no reader for .mdx)'],
    ['an .html-only commit', 'app/C.html', '<p style="color:#f00">c</p>\n', 'app/C.html (no reader for .html)'],
    ['a commit of a .css that does not parse', 'app/bad.css', '.a { color: #f00;\n', 'app/bad.css (parse error)'],
    ['a .tsx commit with TypeScript unavailable', 'app/D.tsx', 'export const D = () => <i style={{ color: "#f00" }} />\n', 'app/D.tsx (TypeScript unavailable)'],
  ]
  const legacyForms = [
    ['the 0.2.30-and-earlier whole-file hook', '', (top) => { w(top, '.git/hooks/pre-commit', legacyHookContent()); fs.chmodSync(path.join(top, '.git/hooks/pre-commit'), 0o755) }],
    ['the 0.2.30 line in a husky/core.hooksPath file', '', (top) => { gitIn(top)(['config', '--local', 'core.hooksPath', '.husky']); w(top, '.husky/pre-commit', `#!/bin/sh\n${legacyHookLine()}\n`); fs.chmodSync(path.join(top, '.husky/pre-commit'), 0o755) }],
    ['a 0.2.30 monorepo package block', 'pkg/web', (top) => { w(top, '.git/hooks/pre-commit', `#!/bin/sh\n(cd 'pkg/web' && unset GIT_DIR GIT_WORK_TREE && ${legacyHookLine()}) || exit 1\n`); fs.chmodSync(path.join(top, '.git/hooks/pre-commit'), 0o755) }],
  ]
  for (const [form, pkg, install] of legacyForms) {
    const top = mk('legacy')
    const proj = pkg ? path.join(top, pkg) : top
    const git = gitIn(top)
    git(['init', '-q']); git(['config', 'maintenance.auto', 'false']); git(['config', 'gc.auto', '0'])
    w(proj, 'ds-lint.config.json', JSON.stringify({ engine: 'old', includePaths: ['app'] }))
    w(proj, 'app/README.txt', 'the app\n')
    // dna installed in the project, run with TypeScript unavailable (the .tsx case)
    w(proj, 'node_modules/.bin/dna', `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} --no-warnings --experimental-loader ${JSON.stringify(ABSENT_TS)} ${JSON.stringify(BIN)} "$@"\n`)
    fs.chmodSync(path.join(proj, 'node_modules/.bin/dna'), 0o755)
    w(top, '.gitignore', 'node_modules/\n')
    git(['add', '-A']); git(['commit', '-q', '-m', 'base'])
    install(top)
    for (const [what, rel, text, named] of NOT_READ) {
      w(proj, rel, text); git(['add', '-A'])
      const before = git(['rev-parse', 'HEAD']).trim()
      const c = spawnSync('git', [...GITC, 'commit', '-q', '-m', what], { cwd: top, encoding: 'utf8', env: ENV })
      const out = (c.stdout ?? '') + (c.stderr ?? '')
      expect(c.status === 0 && git(['rev-parse', 'HEAD']).trim() !== before && out.includes(`⚠ 1 changed file(s) not checked: ${named}`), `${form}: ${what} lands, the file named with a ⚠ (exit ${c.status})`, () => out)
    }
    const au = spawnSync(path.join(proj, 'node_modules/.bin/dna'), ['check', '--audit'], { cwd: proj, encoding: 'utf8', env: ENV })
    expect(au.status === 2 && au.stdout.includes('nothing was checked: lint examined 0 files'), `${form}: dna check --audit of the same project, which reads none of them: exit 2 (got ${au.status})`, () => au.stdout + au.stderr)
  }
} else console.log('  (skipped on Windows: the hook is a sh script)')

// ── #694 review: the learned engine (the default) — an error finding exits 1, a warning alone 0 ──
{
  const r = mk('learned')
  w(r, 'ds-lint.config.json', JSON.stringify({ includePaths: ['app'], tokenSources: ['app/tokens.css'] }))
  w(r, 'app/tokens.css', ':root { --font-size-sm: 12px; --font-size-body: 16px; --font-size-lg: 24px; }\n')
  w(r, 'app/a.css', '.a { font-size: 16px; }\n')
  w(r, '.dna/identity.yaml', 'palette:\n  ink: { value: "#111111" }\n')
  const learned = (args) => { const x = spawnSync(process.execPath, [BIN, ...args], { cwd: r, encoding: 'utf8', env: ENV }); return { code: x.status, all: x.stdout + x.stderr } }
  const clean = learned(['check', '--audit'])
  expect(clean.code === 0, `[learned] a clean audit exits 0 (got ${clean.code})`, () => clean.all)
  w(r, 'app/b.css', '.b { padding: 13px; }\n')
  const warnOnly = learned(['check', '--audit'])
  expect(warnOnly.code === 0 && /warn\s+unusual-value/.test(warnOnly.all), `[learned] a warning alone exits 0 (got ${warnOnly.code})`, () => warnOnly.all)
  w(r, 'app/c.css', '.c { font-size: 15px; }\n')
  const err = learned(['check', '--audit'])
  expect(err.code === 1 && /ERROR\s+off-system-near-miss .*app\/c\.css/.test(err.all), `[learned] an error finding (a near miss of a declared type step) exits 1 (got ${err.code})`, () => err.all)
}

for (const d of tmps) fs.rmSync(d, { recursive: true, force: true })
console.log(failures ? `\n✗ exit-contract: ${failures} failure(s)\n` : '\n✓ exit-contract: all checks passed\n')
process.exit(failures ? 1 : 0)
