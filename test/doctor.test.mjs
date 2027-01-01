#!/usr/bin/env node
/**
 * Issue #162 — `dna doctor` one-screen integration status. Reuses existing detectors
 * (identityStaleness/identityTrackingWarning from core/lint.mjs, hasAgentBlock from
 * core/agent-instructions.mjs, isGitRepo/hasDnaPreCommitHook from core/hook.mjs) rather
 * than reimplementing them — these fixtures assert the seven lines flip correctly as
 * each integration is added, on a fresh `dna start`-ed scratch project.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import { runDoctor, formatDoctor, runStart, resolveDnaOnPath } from '../core/index.mjs'
import { doctorToolGroup } from '../mcp/tools/doctor-tools.mjs'

// #720 — isolated from the developer's own git config: a global core.hooksPath (or any other
// global setting) would move the hooks this test installs and reads. Every git call — in this
// process and in each child, which inherits the environment — reads an empty global config.
const NO_GLOBAL_GIT_CONFIG = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dna-no-global-git-')), 'gitconfig')
fs.writeFileSync(NO_GLOBAL_GIT_CONFIG, '')
process.env.GIT_CONFIG_GLOBAL = NO_GLOBAL_GIT_CONFIG

/** Fake McpServer — just enough surface for `server.tool(...)` registration, same
 *  minimal harness test/mcp.test.mjs uses. */
function fakeServer() {
  const tools = {}
  return { tools, tool: (name, _description, _schema, handler) => { tools[name] = handler } }
}

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const BIN = path.join(__dirname, '../bin/dna.mjs')

let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }

console.log('\ndoctor fixture — dna doctor one-screen integration status')

function scratchRepo(prefix, { git: withGit = true } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  if (withGit) { execFileSync('git', ['init', '-q'], { cwd: tmp }); execFileSync('git', ['config', 'maintenance.auto', 'false'], { cwd: tmp }); execFileSync('git', ['config', 'gc.auto', '0'], { cwd: tmp }) }
  return tmp
}

function runDna(cwd, args) {
  try {
    const stdout = execFileSync('node', [BIN, ...args], { cwd, encoding: 'utf8' })
    return { code: 0, stdout, stderr: '' }
  } catch (e) {
    return { code: e.status ?? 1, stdout: e.stdout?.toString() ?? '', stderr: e.stderr?.toString() ?? '' }
  }
}

const byId = (result, id) => result.checks.find((c) => c.id === id)

// --- Fixture 1: bare project, no git, no identity → everything missing/unknown, exit 0 ---
{
  const repo = scratchRepo('dna-doctor-bare-', { git: false })
  const result = await runDoctor({ root: repo })
  expect(result.checks.length === 9, 'fixture 1: exactly nine checks') // #198 added the 'rules' line, #330 the 'typescript' line
  expect(byId(result, 'identity').status === 'missing', 'fixture 1: identity missing')
  expect(byId(result, 'identity-tracked').status === 'missing', 'fixture 1: identity-tracked missing (no identity to track)')
  expect(byId(result, 'agent-block').status === 'missing', 'fixture 1: agent-block missing')
  expect(byId(result, 'hook').status === 'unknown', 'fixture 1: hook unknown — not a git repository')
  expect(byId(result, 'hook').detail.includes('not a git repository'), 'fixture 1: hook detail names the reason')
  expect(byId(result, 'mcp-config').status === 'missing', 'fixture 1: mcp-config missing')
  expect(byId(result, 'ci').status === 'missing', 'fixture 1: ci not detected')
  expect(['ok', 'warn', 'missing'].includes(byId(result, 'which-dna').status), 'fixture 1: which-dna resolves to ok/warn/missing depending on environment')
  for (const c of result.checks) expect(typeof c.detail === 'string' && c.detail.length > 0, `fixture 1: ${c.id} has a non-empty detail`)

  const r = runDna(repo, ['doctor'])
  expect(r.code === 0, 'fixture 1: CLI exit 0 on a bare project')
  expect(r.stdout.includes('dna doctor'), 'fixture 1: CLI prints the report header')
  fs.rmSync(repo, { recursive: true, force: true })
}

// --- Fixture 2: git repo, no identity → identity/identity-tracked missing, hook line usable (unknown→missing, not unknown) ---
{
  const repo = scratchRepo('dna-doctor-git-noidentity-')
  const result = await runDoctor({ root: repo })
  expect(byId(result, 'identity').status === 'missing', 'fixture 2: identity missing')
  expect(byId(result, 'identity-tracked').status === 'missing', 'fixture 2: identity-tracked missing (no identity file yet)')
  expect(byId(result, 'hook').status === 'missing', 'fixture 2: hook missing (git repo, no hook installed)')
  fs.rmSync(repo, { recursive: true, force: true })
}

// --- Fixture 3: full `dna start` → `dna hook install` → track identity → .mcp.json → CI file → wire everything on ---
{
  const repo = scratchRepo('dna-doctor-full-')
  fs.mkdirSync(path.join(repo, 'src'), { recursive: true })
  fs.writeFileSync(path.join(repo, 'src/app.css'), ':root{--ink:#14141a}\n.a{color:var(--ink)}\n') // generic-ok: test fixture path, matches this package's own DEFAULT_CONFIG.includePaths ('src')

  // before `dna start`: everything missing/unknown as appropriate
  const before = await runDoctor({ root: repo })
  expect(byId(before, 'identity').status === 'missing', 'fixture 3: before start — identity missing')
  expect(byId(before, 'agent-block').status === 'missing', 'fixture 3: before start — agent-block missing')

  await runStart({ yes: true, root: repo })
  const afterStart = await runDoctor({ root: repo })
  expect(byId(afterStart, 'identity').status === 'ok', 'fixture 3: after start — identity ok')
  expect(byId(afterStart, 'agent-block').status === 'ok', 'fixture 3: after start — agent-block ok (dna start writes it)')
  expect(byId(afterStart, 'identity-tracked').status === 'missing', 'fixture 3: after start — identity-tracked still missing (untracked)')
  expect(byId(afterStart, 'hook').status === 'missing', 'fixture 3: after start — hook still missing')
  expect(byId(afterStart, 'mcp-config').status === 'missing', 'fixture 3: after start — mcp-config still missing')
  expect(byId(afterStart, 'ci').status === 'missing', 'fixture 3: after start — ci still missing')

  runDna(repo, ['hook', 'install'])
  const afterHook = await runDoctor({ root: repo })
  expect(byId(afterHook, 'hook').status === 'ok', 'fixture 3: after hook install — hook ok')
  expect(byId(afterHook, 'hook').detail.includes('current body'), 'fixture 3: after hook install — body matches what dna ships')

  execFileSync('git', ['add', '.dna/identity.yaml'], { cwd: repo })
  const afterTrack = await runDoctor({ root: repo })
  expect(byId(afterTrack, 'identity-tracked').status === 'ok', 'fixture 3: after git add — identity-tracked ok')

  fs.writeFileSync(path.join(repo, '.mcp.json'), JSON.stringify({ mcpServers: { dna: { command: 'dna', args: ['mcp'] } } }))
  const afterMcp = await runDoctor({ root: repo })
  expect(byId(afterMcp, 'mcp-config').status === 'ok', 'fixture 3: after .mcp.json — mcp-config ok')

  fs.mkdirSync(path.join(repo, '.github', 'workflows'), { recursive: true })
  fs.writeFileSync(path.join(repo, '.github', 'workflows', 'ci.yml'), 'name: ci\njobs:\n  check:\n    steps:\n      - run: npx @calibrate-ds/dna check --audit\n')
  const afterCi = await runDoctor({ root: repo })
  expect(byId(afterCi, 'ci').status === 'ok', 'fixture 3: after workflow file — ci ok')
  expect(byId(afterCi, 'ci').detail.includes('ci.yml'), 'fixture 3: ci detail names the file')

  // everything but which-dna (environment-dependent) should now read ok
  const finalResult = await runDoctor({ root: repo })
  for (const id of ['identity', 'identity-tracked', 'agent-block', 'hook', 'mcp-config', 'ci']) {
    expect(byId(finalResult, id).status === 'ok', `fixture 3: final — ${id} ok`)
  }
  expect(finalResult.summary.ok >= 6, 'fixture 3: final — summary.ok counts at least the six wired-in checks')

  fs.rmSync(repo, { recursive: true, force: true })
}

// --- Fixture 4: hook present but body differs from what dna currently ships → warn, never ok ---
{
  const repo = scratchRepo('dna-doctor-stale-hook-')
  fs.mkdirSync(path.join(repo, '.git', 'hooks'), { recursive: true })
  fs.writeFileSync(path.join(repo, '.git', 'hooks', 'pre-commit'), '#!/bin/sh\n# installed by `dna hook install`\necho "an older hook body"\n')
  const result = await runDoctor({ root: repo })
  expect(byId(result, 'hook').status === 'warn', 'fixture 4: dna-marked hook with an outdated body is warn, not ok — a ✓ next to "body differs" would misreport it as fine')
  expect(byId(result, 'hook').detail.includes('outdated'), 'fixture 4: detail flags the body as outdated')
  expect(byId(result, 'hook').fix === 'dna hook install', 'fixture 4: fix names dna hook install (no --force needed — it is already dna-marked, #161)')
  fs.rmSync(repo, { recursive: true, force: true })
}

// --- Fixture 4b: which-dna — self-contained, never depends on what's globally installed ---
//
// #189 CI regression: the original fixture computed a PATH-side shim but never actually
// put it on the child process's PATH, so `checkWhichDna`'s `command -v dna` probe found
// whatever `dna` happened to already be globally installed on the machine running the
// test — present (and matching the developer/Reviewer's own machine) locally, absent on
// the CI runner. Fixed by building a real, disposable PATH for each case and running
// `runDoctor` under it (save/restore `process.env.PATH`), so every case is deterministic
// regardless of the host's own global installs.
//
// Shim layout mirrors a real npm install exactly, because that's what `checkWhichDna`
// walks to resolve a version: `<pkgDir>/bin/dna.mjs` (the real file) + `<pkgDir>/
// package.json`, with the PATH/`node_modules/.bin` entry a symlink INTO that file —
// `fs.realpathSync` on the symlink resolves to `<pkgDir>/bin/dna.mjs`, and
// `checkWhichDna` reads `<pkgDir>/package.json` (dirname(realpath)/../package.json).

/** Writes a `<pkgDir>/bin/dna.mjs` + `<pkgDir>/package.json` pair and returns pkgDir.
 *  `dna.mjs` must be executable (`command -v` — and any real `npm install`'s bin shim —
 *  only resolves an executable file), not just present with the right shebang text. */
function makeDnaPkg(baseDir, version) {
  const pkgDir = path.join(baseDir, 'pkg')
  fs.mkdirSync(path.join(pkgDir, 'bin'), { recursive: true })
  fs.writeFileSync(path.join(pkgDir, 'bin', 'dna.mjs'), '#!/usr/bin/env node\n')
  fs.chmodSync(path.join(pkgDir, 'bin', 'dna.mjs'), 0o755)
  fs.writeFileSync(path.join(pkgDir, 'package.json'), JSON.stringify({ name: '@calibrate-ds/dna', version }))
  return pkgDir
}

/** Installs a local `node_modules/.bin/dna` symlinked into a real npm-shaped package dir
 *  (`node_modules/@calibrate-ds/dna`), matching what an actual `npm install` produces. */
function installLocalDna(repo, version) {
  const pkgDir = path.join(repo, 'node_modules', '@calibrate-ds', 'dna')
  fs.mkdirSync(path.join(pkgDir, 'bin'), { recursive: true })
  fs.writeFileSync(path.join(pkgDir, 'bin', 'dna.mjs'), '#!/usr/bin/env node\n')
  fs.chmodSync(path.join(pkgDir, 'bin', 'dna.mjs'), 0o755)
  fs.writeFileSync(path.join(pkgDir, 'package.json'), JSON.stringify({ name: '@calibrate-ds/dna', version }))
  const binDir = path.join(repo, 'node_modules', '.bin')
  fs.mkdirSync(binDir, { recursive: true })
  fs.symlinkSync(path.join(pkgDir, 'bin', 'dna.mjs'), path.join(binDir, 'dna'))
}

/** Builds a standalone directory containing a `dna` shim on its own (this directory IS
 *  what gets added to PATH), symlinked into a sibling npm-shaped package dir. Returns the
 *  directory to prepend to PATH. */
function makePathDnaDir(version) {
  const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-path-shim-'))
  const pkgDir = makeDnaPkg(baseDir, version)
  const binDir = path.join(baseDir, 'bin')
  fs.mkdirSync(binDir, { recursive: true })
  fs.symlinkSync(path.join(pkgDir, 'bin', 'dna.mjs'), path.join(binDir, 'dna'))
  return { binDir, cleanup: () => fs.rmSync(baseDir, { recursive: true, force: true }) }
}

/** The minimal PATH entries `runDoctor` genuinely needs regardless of `dna`: `node`
 *  itself (not directly exec'd by doctor, but keeps the test process's own tooling sane)
 *  and `git` (identityStaleness/identityTrackingWarning shell out to it for git repos —
 *  `git()` in core/lint.mjs already swallows a missing binary to `''`, so its absence
 *  degrades gracefully rather than crashing, but tests using a git repo want it present).
 *  Also includes the directory holding a real `command` executable when one exists (macOS/
 *  most Linux ship `/usr/bin/command` as a real file, not just a shell builtin) — WITHOUT
 *  it, `resolvePathBinary`'s `command -v dna` probe throws ENOENT, caught, returning null
 *  (same as "not found"), which is exactly the environment a minimal CI runner may have;
 *  fixture 4b-iv exercises that reduced case directly.
 *
 *  Deliberately does NOT add `path.dirname(process.execPath)` (node's own bin directory)
 *  to PATH: on a machine where `dna` was installed globally via a Node version manager
 *  (nvm, volta, …), the global `dna` shim lives in THAT SAME directory as `node` itself —
 *  adding it would silently reintroduce the exact "leaks whatever's globally installed"
 *  bug this fixture exists to eliminate. Instead, a disposable directory holds nothing but
 *  a symlink named `node` pointing at the real `process.execPath`, isolated from whatever
 *  else that real binary's directory contains.
 *
 *  #162 round 4: no `/usr/bin/command` special case here any more. That existed only to
 *  paper over the actual product bug (`resolvePathBinary` shelling out to `command -v`,
 *  which Ubuntu/CI has no standalone binary for) — now fixed in core/doctor.mjs by
 *  resolving PATH in Node directly (`resolveDnaOnPath`, no shell-out at all), this test's
 *  reduced PATH no longer needs to smuggle in a `command` binary to make the doctor's
 *  other checks/`git()` calls behave; `git` is located the same shell-out-free way. */
let _nodeOnlyDir = null
function nodeOnlyDir() {
  if (_nodeOnlyDir) return _nodeOnlyDir
  _nodeOnlyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-node-only-'))
  fs.symlinkSync(process.execPath, path.join(_nodeOnlyDir, path.basename(process.execPath)))
  return _nodeOnlyDir
}

/** Finds the real `git` binary's directory by walking the CURRENT (real) PATH in Node —
 *  no shell-out, so this works identically wherever the test itself runs. */
function findRealGitDir() {
  const isWin = process.platform === 'win32'
  const name = isWin ? 'git.exe' : 'git'
  for (const dir of (process.env.PATH || '').split(path.delimiter).filter(Boolean)) {
    const candidate = path.join(dir, name)
    try {
      const st = fs.statSync(candidate)
      if (!st.isFile()) continue
      if (!isWin) fs.accessSync(candidate, fs.constants.X_OK)
      return dir
    } catch { continue }
  }
  return null
}

function corePathDirs() {
  const dirs = [nodeOnlyDir()]
  const gitDir = findRealGitDir()
  if (gitDir) dirs.push(gitDir)
  return [...new Set(dirs)]
}

// #723 — which-dna also reads the global bin directories a package manager names in the
// environment (npm sets npm_config_global_prefix under `npm test`): cleared here, so only the
// disposable PATH is looked at (test/which-dna-723.test.mjs sets them on purpose)
const GLOBAL_BIN_VARS = ['npm_config_global_prefix', 'npm_config_prefix', 'NPM_CONFIG_PREFIX', 'PNPM_HOME', 'BUN_INSTALL']
async function runDoctorWithPath(root, pathDirs) {
  const orig = process.env.PATH
  const saved = Object.fromEntries(GLOBAL_BIN_VARS.map((k) => [k, process.env[k]]))
  process.env.PATH = pathDirs.join(path.delimiter)
  for (const k of GLOBAL_BIN_VARS) delete process.env[k]
  try { return await runDoctor({ root }) } finally {
    process.env.PATH = orig
    for (const [k, v] of Object.entries(saved)) if (v !== undefined) process.env[k] = v
  }
}

// 4b-i: local shim vs a DIFFERENT PATH shim, both real npm-shaped installs → warn.
{
  const repo = scratchRepo('dna-doctor-mismatch-', { git: false })
  installLocalDna(repo, '0.0.1-fake')
  const pathDna = makePathDnaDir('9.9.9-fake')
  const result = await runDoctorWithPath(repo, [pathDna.binDir, ...corePathDirs()])
  const wd = byId(result, 'which-dna')
  expect(wd.status === 'warn', 'fixture 4b-i: local/PATH version mismatch is warn, not ok')
  expect(wd.detail.includes('mismatch'), 'fixture 4b-i: detail names the mismatch')
  expect(wd.detail.includes('0.0.1-fake') && wd.detail.includes('9.9.9-fake'), 'fixture 4b-i: detail names both real fake versions, not fabricated ones')
  expect(!!wd.fix, 'fixture 4b-i: fix is present for the mismatch')
  pathDna.cleanup()
  fs.rmSync(repo, { recursive: true, force: true })
}

// 4b-ii: local shim present, nothing on PATH at all → ok "local install only", deterministic.
{
  const repo = scratchRepo('dna-doctor-localonly-', { git: false })
  installLocalDna(repo, '0.2.5-fake')
  const result = await runDoctorWithPath(repo, corePathDirs())
  const wd = byId(result, 'which-dna')
  expect(wd.status === 'ok', 'fixture 4b-ii: local-only install is ok')
  expect(wd.detail.includes('local install only'), 'fixture 4b-ii: detail says local install only')
  expect(wd.detail.includes('0.2.5-fake'), 'fixture 4b-ii: detail names the real local version')
  expect(wd.fix === null, 'fixture 4b-ii: ok never carries a fix')
  fs.rmSync(repo, { recursive: true, force: true })
}

// 4b-iii: neither local nor PATH → missing, with the install fix, deterministic.
{
  const repo = scratchRepo('dna-doctor-neitherdna-', { git: false })
  const result = await runDoctorWithPath(repo, corePathDirs())
  const wd = byId(result, 'which-dna')
  expect(wd.status === 'missing', 'fixture 4b-iii: neither local nor PATH is missing')
  expect(wd.fix === 'npm install @calibrate-ds/dna (or npm install -g @calibrate-ds/dna)', 'fixture 4b-iii: fix names npm install @calibrate-ds/dna')
  fs.rmSync(repo, { recursive: true, force: true })
}

// 4b-iv: PATH has a plain, non-npm-shaped dna script (no resolvable package.json) → found,
// version genuinely unknown → ok, and the detail must never fabricate a version number.
{
  const repo = scratchRepo('dna-doctor-unversioned-', { git: false })
  const plainShimDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-plain-shim-'))
  const plainShimPath = path.join(plainShimDir, 'dna')
  fs.writeFileSync(plainShimPath, '#!/bin/sh\nexit 0\n')
  fs.chmodSync(plainShimPath, 0o755)
  const result = await runDoctorWithPath(repo, [plainShimDir, ...corePathDirs()])
  const wd = byId(result, 'which-dna')
  // (#354 review: a version nobody could read is `unknown`, said, never a bare ✓)
  expect(wd.status === 'unknown', 'fixture 4b-iv: PATH-only, version-unresolvable install is unknown, not ok (nothing to compare with the running dna)')
  expect(wd.detail.includes('PATH install only') && /version could not be read .* so it was not compared with \d+\.\d+\.\d+/.test(wd.detail), 'fixture 4b-iv: detail says PATH install only and that its version could not be read, so it was not compared')
  expect(!/\d+\.\d+\.\d+/.test(wd.detail.split('so it was not compared')[0]), 'fixture 4b-iv: no fabricated version number for the PATH dna in the detail')
  expect(!!wd.fix, 'fixture 4b-iv: unknown carries a fix')
  fs.rmSync(plainShimDir, { recursive: true, force: true })
  fs.rmSync(repo, { recursive: true, force: true })
}

// 4b-vi (#354): no local install, a PATH `dna` OLDER than the dna running the check. The
// pre-commit hook falls back to PATH's `dna` when ./node_modules/.bin/dna is missing, so the
// hook would enforce the older version: warn, naming both versions, the hook and the fix.
// Equal or newer stays ok with the line it always had. (Whatever the host has globally is
// out of the picture: the PATH is a disposable one, as in the cases above.)
{
  const RUNNING = JSON.parse(fs.readFileSync(path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'package.json'), 'utf8')).version
  const repo = scratchRepo('dna-doctor-pathold-', { git: false })
  const older = makePathDnaDir('0.0.1-fake')
  const result = await runDoctorWithPath(repo, [older.binDir, ...corePathDirs()])
  const wd = byId(result, 'which-dna')
  expect(wd.status === 'warn', 'fixture 4b-vi: an older PATH-only dna is warn, not ok')
  expect(wd.detail.includes('0.0.1-fake') && wd.detail.includes(RUNNING), 'fixture 4b-vi: detail names both versions (PATH\'s and the running one)')
  expect(/pre-commit hook falls back to PATH/.test(wd.detail) && wd.detail.includes(path.join(older.binDir, 'dna')), 'fixture 4b-vi: detail says the hook would run the PATH one, and which file that is')
  expect(/npm install -D @calibrate-ds\/dna/.test(wd.fix) && /npm install -g @calibrate-ds\/dna/.test(wd.fix), 'fixture 4b-vi: fix offers a local install or updating the global')
  expect(!wd.detail.includes('declares'), 'fixture 4b-vi: no package.json range to name, none named')
  // the project's package.json declares dna: the range is named, as information
  fs.writeFileSync(path.join(repo, 'package.json'), JSON.stringify({ name: 'x', devDependencies: { '@calibrate-ds/dna': '^0.2.20' } }))
  const declared = byId(await runDoctorWithPath(repo, [older.binDir, ...corePathDirs()]), 'which-dna')
  expect(declared.status === 'warn' && declared.detail.includes('"@calibrate-ds/dna": "^0.2.20" in devDependencies'), 'fixture 4b-vi: a declared range is named in the detail', declared.detail)
  older.cleanup()
  const same = makePathDnaDir(RUNNING)
  const eq = byId(await runDoctorWithPath(repo, [same.binDir, ...corePathDirs()]), 'which-dna')
  expect(eq.status === 'ok' && eq.fix === null && eq.detail === `PATH install only: ${path.join(same.binDir, 'dna')} (${RUNNING})`, 'fixture 4b-vi: an equal PATH dna is ok, the line unchanged', eq.detail)
  same.cleanup()
  const newer = makePathDnaDir('999.0.0')
  const nw = byId(await runDoctorWithPath(repo, [newer.binDir, ...corePathDirs()]), 'which-dna')
  expect(nw.status === 'ok' && nw.fix === null && nw.detail === `PATH install only: ${path.join(newer.binDir, 'dna')} (999.0.0)`, 'fixture 4b-vi: a newer PATH dna is ok, the line unchanged', nw.detail)
  newer.cleanup()
  fs.rmSync(repo, { recursive: true, force: true })
}

// 4b-vii (#354): the comparison and the finding as pure functions, inputs injected (no PATH).
{
  const { compareVersions, pathOnlyFinding } = await import('../core/doctor.mjs')
  const cmp = (a, b) => compareVersions(a, b)
  expect(cmp('0.2.18', '0.2.23') === -1 && cmp('0.2.23', '0.2.18') === 1 && cmp('0.2.23', '0.2.23') === 0, 'fixture 4b-vii: plain versions compare numerically')
  expect(cmp('0.2.9', '0.2.10') === -1 && cmp('1.0.0', '0.99.99') === 1, 'fixture 4b-vii: numerically, not as strings')
  expect(cmp('0.3.0-rc.1', '0.3.0') === -1 && cmp('0.3.0', '0.3.0-rc.1') === 1 && cmp('0.3.0-rc.1', '0.3.0-rc.1') === 0, 'fixture 4b-vii: a prerelease is older than its release')
  expect(cmp('not-a-version', '0.2.1') === null && cmp(null, '0.2.1') === null && cmp('0.2.1', undefined) === null, 'fixture 4b-vii: anything else is not compared (null), never guessed')
  const f = pathOnlyFinding({ pathBin: '/usr/local/bin/dna', pathVersion: '0.2.18', runningVersion: '0.2.23' })
  expect(f.status === 'warn' && f.detail.includes('0.2.18') && f.detail.includes('0.2.23') && f.detail.includes('/usr/local/bin/dna') && !!f.fix, 'fixture 4b-vii: older -> warn naming both versions, the file and a fix')
  const g = pathOnlyFinding({ pathBin: '/usr/local/bin/dna', pathVersion: '0.2.18', runningVersion: '0.2.23', declared: { range: '~0.2.18', section: 'dependencies' } })
  expect(g.detail.includes('"@calibrate-ds/dna": "~0.2.18" in dependencies'), 'fixture 4b-vii: the declared range and its section are named')
  const h = pathOnlyFinding({ pathBin: '/usr/local/bin/dna', pathVersion: null, runningVersion: '0.2.23' })
  expect(h.status === 'unknown' && h.detail.includes("PATH dna's version could not be read (or is not a plain version), so it was not compared with 0.2.23") && !!h.fix, 'fixture 4b-vii: an unreadable PATH version is `unknown`, named, never a bare ok')
  const i = pathOnlyFinding({ pathBin: '/usr/local/bin/dna', pathVersion: '^0.2.0', runningVersion: '0.2.23' })
  expect(i.status === 'unknown' && i.detail.includes('^0.2.0') && i.detail.includes('not compared with 0.2.23'), 'fixture 4b-vii: a non-plain version (a range) is `unknown` too, and shown as it was read')
  const j = pathOnlyFinding({ pathBin: '/usr/local/bin/dna', pathVersion: '0.2.23', runningVersion: null })
  expect(j.status === 'unknown' && j.detail.includes('the dna running this check'), 'fixture 4b-vii: an unreadable running version is `unknown` as well')
  // through the real resolver's injectable inputs (pathEnv), not the process PATH: a bad package.json
  {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-badpkg-'))
    const pkgDir = path.join(base, 'pkg'); fs.mkdirSync(path.join(pkgDir, 'bin'), { recursive: true })
    fs.writeFileSync(path.join(pkgDir, 'bin', 'dna.mjs'), '#!/usr/bin/env node\n'); fs.chmodSync(path.join(pkgDir, 'bin', 'dna.mjs'), 0o755)
    fs.writeFileSync(path.join(pkgDir, 'package.json'), '{ not json')
    fs.mkdirSync(path.join(base, 'bin')); fs.symlinkSync(path.join(pkgDir, 'bin', 'dna.mjs'), path.join(base, 'bin', 'dna'))
    const found = resolveDnaOnPath({ platform: process.platform, pathEnv: path.join(base, 'bin') })
    const k = pathOnlyFinding({ pathBin: found, pathVersion: null, runningVersion: '0.2.23' })
    expect(found === path.join(base, 'bin', 'dna') && k.status === 'unknown', 'fixture 4b-vii: a PATH dna found by resolveDnaOnPath whose package.json is not JSON is `unknown`')
    fs.rmSync(base, { recursive: true, force: true })
  }
}

// --- Fixture 4b-v: resolveDnaOnPath unit fixtures — the resolver itself, no shell-out,
// no doctor/repo scaffolding, pure inputs → pure output. #162 round 4: this is the exact
// function that replaced the `command -v dna` shell-out (Ubuntu/CI has no standalone
// `/usr/bin/command`, so that always resolved to null there regardless of what was
// actually on PATH — the root cause of round 3's CI failure). ---
{
  // (a) PATH lists a non-executable `dna` file first, an executable one later → the
  // executable one is what a real shell would run, and is what this must return.
  const unitDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-resolver-unit-'))
  const noExecDir = path.join(unitDir, 'no-exec')
  const execDir = path.join(unitDir, 'exec')
  fs.mkdirSync(noExecDir, { recursive: true })
  fs.mkdirSync(execDir, { recursive: true })
  fs.writeFileSync(path.join(noExecDir, 'dna'), '#!/bin/sh\nexit 0\n') // no chmod — not executable
  const execPath = path.join(execDir, 'dna')
  fs.writeFileSync(execPath, '#!/bin/sh\nexit 0\n')
  fs.chmodSync(execPath, 0o755)
  const pathEnv = [noExecDir, execDir].join(path.delimiter)
  const found = resolveDnaOnPath({ platform: 'darwin', pathEnv })
  expect(found === execPath, 'fixture 4b-v(a): a non-executable dna earlier on PATH is skipped; the executable one later is returned')

  // (b) no `dna` anywhere on PATH → null, never a guessed/fabricated path.
  const emptyDir = path.join(unitDir, 'empty')
  fs.mkdirSync(emptyDir, { recursive: true })
  const notFound = resolveDnaOnPath({ platform: 'darwin', pathEnv: emptyDir })
  expect(notFound === null, 'fixture 4b-v(b): no dna anywhere on PATH resolves to null')

  // (c) win32 PATHEXT handling — no execute-bit concept on win32; existence of `dna` +
  // any configured extension is what a real shell would run. Testable without Windows
  // since resolveDnaOnPath takes platform/pathext as plain inputs.
  const winDir = path.join(unitDir, 'win')
  fs.mkdirSync(winDir, { recursive: true })
  const cmdPath = path.join(winDir, 'dna.CMD')
  fs.writeFileSync(cmdPath, '@echo off\n') // no chmod — win32 has no execute bit to check
  const winFound = resolveDnaOnPath({ platform: 'win32', pathEnv: winDir, pathext: '.COM;.EXE;.BAT;.CMD' })
  expect(winFound === cmdPath, 'fixture 4b-v(c): win32 resolves dna.CMD via PATHEXT, no execute-bit check')
  const winNotFound = resolveDnaOnPath({ platform: 'win32', pathEnv: winDir, pathext: '.COM;.EXE' }) // .CMD not in this PATHEXT
  expect(winNotFound === null, 'fixture 4b-v(c): win32 does not match an extension outside PATHEXT')

  fs.rmSync(unitDir, { recursive: true, force: true })
}

// --- Fixture 4c: stale identity (commits touched in-scope source since extraction) → warn, never ok ---
{
  const repo = scratchRepo('dna-doctor-stale-identity-')
  fs.mkdirSync(path.join(repo, 'src'), { recursive: true })
  fs.writeFileSync(path.join(repo, 'src/app.css'), ':root{--ink:#14141a}\n.a{color:var(--ink)}\n') // generic-ok: test fixture path, matches this package's own DEFAULT_CONFIG.includePaths ('src')
  execFileSync('git', ['add', '.'], { cwd: repo })
  execFileSync('git', ['-c', 'user.email=t@t.com', '-c', 'user.name=t', 'commit', '-m', 'init'], { cwd: repo })
  await runStart({ yes: true, root: repo })
  // commit the identity on its own, THEN change source: only a commit after the identity's
  // own commit counts as staleness (#314).
  execFileSync('git', ['add', '.'], { cwd: repo })
  execFileSync('git', ['-c', 'user.email=t@t.com', '-c', 'user.name=t', 'commit', '-m', 'add identity'], { cwd: repo })
  // #723 — a declared value changed: out of date by the one test `dna check` makes (a commit that only
  // added `.b{color:red}` is not: test/staleness-one-test-723.test.mjs)
  fs.writeFileSync(path.join(repo, 'src/app.css'), ':root{--ink:#202030}\n.a{color:var(--ink)}\n.b{color:red}\n') // generic-ok: test fixture path
  execFileSync('git', ['add', '.'], { cwd: repo })
  execFileSync('git', ['-c', 'user.email=t@t.com', '-c', 'user.name=t', 'commit', '-m', 'touch source after identity extraction'], { cwd: repo })

  const result = await runDoctor({ root: repo })
  const identityCheck = byId(result, 'identity')
  expect(identityCheck.status === 'warn', 'fixture 4c: stale identity is warn, not ok')
  expect(identityCheck.detail.startsWith('present, but identity is out of date: 1 declared value changed (palette.ink #14141a → #202030)'), 'fixture 4c: detail says it is out of date, in dna check\'s words (#723)', identityCheck.detail)
  expect(/^run `dna start --force` to refresh/.test(identityCheck.fix ?? ''), 'fixture 4c: fix names dna start --force (the refresh dna check names)', identityCheck.fix)
  fs.rmSync(repo, { recursive: true, force: true })
}

// --- Fixture 5: foreign (non-dna) pre-commit hook → missing, not ok ---
{
  const repo = scratchRepo('dna-doctor-foreign-hook-')
  fs.mkdirSync(path.join(repo, '.git', 'hooks'), { recursive: true })
  fs.writeFileSync(path.join(repo, '.git', 'hooks', 'pre-commit'), '#!/bin/sh\necho "someone else\'s hook"\n')
  const result = await runDoctor({ root: repo })
  expect(byId(result, 'hook').status === 'missing', 'fixture 5: foreign hook reports missing (not dna-marked)')
  fs.rmSync(repo, { recursive: true, force: true })
}

// --- Fixture 6: --json output parses and has all 7 entries; find-listing before/after is a no-op (zero writes) ---
{
  const repo = scratchRepo('dna-doctor-json-')
  const before = fs.readdirSync(repo, { recursive: true }).sort()
  const r = runDna(repo, ['doctor', '--json'])
  expect(r.code === 0, 'fixture 6: --json exit 0')
  let parsed
  try { parsed = JSON.parse(r.stdout) } catch { parsed = null }
  expect(parsed !== null, 'fixture 6: --json output is valid JSON')
  expect(parsed?.checks?.length === 9, 'fixture 6: parsed JSON has 9 checks') // #330: + typescript
  expect(typeof parsed?.summary?.ok === 'number', 'fixture 6: parsed JSON has a summary.ok count')
  expect(typeof parsed?.summary?.warn === 'number', 'fixture 6: parsed JSON has a summary.warn count')
  expect(typeof parsed?.summary?.missing === 'number', 'fixture 6: parsed JSON has a summary.missing count')
  expect(typeof parsed?.summary?.unknown === 'number', 'fixture 6: parsed JSON has a summary.unknown count')
  const after = fs.readdirSync(repo, { recursive: true }).sort()
  expect(JSON.stringify(before) === JSON.stringify(after), 'fixture 6: directory listing identical before/after — zero writes')
  fs.rmSync(repo, { recursive: true, force: true })
}

// --- Fixture 7: formatDoctor is a pure function of runDoctor's result ---
{
  const repo = scratchRepo('dna-doctor-format-', { git: false })
  const result = await runDoctor({ root: repo })
  const text = formatDoctor(result)
  expect(text.includes('dna doctor'), 'fixture 7: formatted output has the report header')
  for (const c of result.checks) expect(text.includes(c.id), `fixture 7: formatted output mentions ${c.id}`)
  fs.rmSync(repo, { recursive: true, force: true })
}

// --- Fixture 8: unparseable .mcp.json → unknown, not a guessed ok/missing ---
{
  const repo = scratchRepo('dna-doctor-badmcp-', { git: false })
  fs.writeFileSync(path.join(repo, '.mcp.json'), '{ not valid json')
  const result = await runDoctor({ root: repo })
  expect(byId(result, 'mcp-config').status === 'unknown', 'fixture 8: unparseable .mcp.json reports unknown')
  fs.rmSync(repo, { recursive: true, force: true })
}

// --- Fixture 9: structural guard — no check ever reports `ok` with a `fix` set. An `ok`
// line means "nothing to do"; a non-null `fix` on it would be self-contradictory and is
// exactly the defect this revision fixes (a ✓ next to text describing a real problem).
// Runs across every scenario exercised above, git and non-git, wired and unwired.
{
  const scenarios = []
  const bare = scratchRepo('dna-doctor-guard-bare-', { git: false })
  scenarios.push(bare)
  const gitOnly = scratchRepo('dna-doctor-guard-git-')
  scenarios.push(gitOnly)
  const staleHookRepo = scratchRepo('dna-doctor-guard-stalehook-')
  fs.mkdirSync(path.join(staleHookRepo, '.git', 'hooks'), { recursive: true })
  fs.writeFileSync(path.join(staleHookRepo, '.git', 'hooks', 'pre-commit'), '#!/bin/sh\n# installed by `dna hook install`\necho old\n')
  scenarios.push(staleHookRepo)

  for (const repo of scenarios) {
    const result = await runDoctor({ root: repo })
    for (const c of result.checks) {
      expect(!(c.status === 'ok' && c.fix != null), `fixture 9 (${path.basename(repo)}): ${c.id} is ok with no fix set`)
    }
  }
  for (const repo of scenarios) fs.rmSync(repo, { recursive: true, force: true })
}

// --- Fixture 10: dna_doctor MCP tool carries the same `warn` status and summary.warn ---
{
  const repo = scratchRepo('dna-doctor-mcp-')
  fs.mkdirSync(path.join(repo, '.git', 'hooks'), { recursive: true })
  fs.writeFileSync(path.join(repo, '.git', 'hooks', 'pre-commit'), '#!/bin/sh\n# installed by `dna hook install`\necho old\n')
  const server = fakeServer()
  doctorToolGroup.register(server, async () => ({ root: repo }))
  const result = await server.tools['dna_doctor']({})
  const payload = JSON.parse(result.content[0].text)
  expect(byId(payload, 'hook').status === 'warn', 'fixture 10: dna_doctor MCP tool reports warn for the outdated hook body')
  expect(typeof payload.summary.warn === 'number' && payload.summary.warn >= 1, 'fixture 10: dna_doctor summary.warn counts it')
  expect(!payload.checks.some((c) => c.status === 'ok' && c.fix != null), 'fixture 10: dna_doctor never returns ok with a fix set')
  fs.rmSync(repo, { recursive: true, force: true })
}

// --- Fixture 11 (#214): dna_doctor MCP tool's `config` input reads the rule table from
// that path, exactly like `dna doctor --config` — an explicit path that doesn't exist
// reports the `rules` check as `missing` (never `unknown`), naming the path. ---
{
  const repo = scratchRepo('dna-doctor-mcp-config-', { git: false })
  fs.mkdirSync(path.join(repo, 'src'), { recursive: true })
  fs.writeFileSync(path.join(repo, 'src/app.css'), ':root{--ink:#14141a}\n.a{color:var(--ink)}\n') // generic-ok: test fixture path
  await runStart({ yes: true, root: repo })

  fs.writeFileSync(path.join(repo, 'custom.json'), JSON.stringify({ rules: { 'prefer-token': { severity: 'off' } } }))
  const server = fakeServer()
  doctorToolGroup.register(server, async () => ({ root: repo }))

  const withConfig = JSON.parse((await server.tools['dna_doctor']({ config: 'custom.json' })).content[0].text)
  const rulesWithConfig = byId(withConfig, 'rules')
  expect(rulesWithConfig.status === 'ok', 'fixture 11: dna_doctor with config: "custom.json" (present) reports rules ok')
  expect(rulesWithConfig.detail.includes('custom.json'), 'fixture 11: dna_doctor rules detail names custom.json')
  expect(rulesWithConfig.detail.includes('prefer-token (config)'), 'fixture 11: dna_doctor rules detail reflects that config\'s severity')

  const withMissingConfig = JSON.parse((await server.tools['dna_doctor']({ config: 'nope.json' })).content[0].text)
  const rulesMissing = byId(withMissingConfig, 'rules')
  expect(rulesMissing.status === 'missing', `fixture 11: dna_doctor with a nonexistent config reports rules missing (got "${rulesMissing.status}")`)
  expect(rulesMissing.detail.includes('nope.json'), 'fixture 11: dna_doctor missing-config detail names the path')

  // `dna start` writes a starter ds-lint.config.json — remove it so this actually
  // exercises "identity exists, no JSON config file at all" (fully-supported setup).
  fs.rmSync(path.join(repo, 'ds-lint.config.json'), { force: true })
  const withoutConfig = JSON.parse((await server.tools['dna_doctor']({})).content[0].text)
  const rulesDefault = byId(withoutConfig, 'rules')
  expect(rulesDefault.status === 'ok', 'fixture 11: dna_doctor with no config input reads the default (absent ds-lint.config.json is fine)')
  expect(rulesDefault.detail.includes('built-in defaults'), 'fixture 11: dna_doctor default-config detail names built-in defaults')

  fs.rmSync(repo, { recursive: true, force: true })
}

// --- Fixture 12 (issue #215 revision): the hook line must never guess a config path
// from DOCTOR's own --config argument — it parses whichever --config (if any) the
// INSTALLED hook body actually carries, and compares against that. Before this fix,
// checkHook compared against hookContent(doctor's own configPath), so a hook installed
// with one --config and a doctor run with a different (or no) --config produced a false
// "outdated" — the exact bug this fixture guards against. -------------------------------
{
  const repo = scratchRepo('dna-doctor-hookconfig-')
  fs.writeFileSync(path.join(repo, 'custom.json'), JSON.stringify({ includePaths: ['src'] }))
  runDna(repo, ['hook', 'install', '--config=custom.json'])

  // doctor with NO --config → must still see the hook as current, not outdated.
  const noConfig = await runDoctor({ root: repo })
  expect(byId(noConfig, 'hook').status === 'ok', `fixture 12: hook installed with --config=custom.json reports ok when doctor passes no --config (got ${byId(noConfig, 'hook').status}: ${byId(noConfig, 'hook').detail})`)
  expect(byId(noConfig, 'hook').detail.includes('--config=custom.json'), 'fixture 12: hook detail names the --config the hook itself carries')

  // doctor with a DIFFERENT --config → still ok — doctor's own --config is irrelevant here.
  const differentConfig = await runDoctor({ root: repo, configPath: 'other.json' })
  expect(byId(differentConfig, 'hook').status === 'ok', `fixture 12: a different doctor --config does not cause a false "outdated" (got ${byId(differentConfig, 'hook').status})`)

  // a genuinely stale body (hand-edited after install) must still report outdated.
  const hookPath = path.join(repo, '.git', 'hooks', 'pre-commit')
  fs.writeFileSync(hookPath, fs.readFileSync(hookPath, 'utf8') + '\necho "hand-edited"\n')
  const stillDetects = await runDoctor({ root: repo })
  expect(byId(stillDetects, 'hook').status === 'warn', 'fixture 12: a genuinely stale body (post-install hand-edit) is still detected as outdated')
  expect(byId(stillDetects, 'hook').detail.includes('outdated'), 'fixture 12: …and the detail says so')
  fs.rmSync(repo, { recursive: true, force: true })
}

// --- Fixture 13 (post-review): a --config path containing a SPACE must round-trip
// through doctor's hook line with no false "outdated" — the body single-quotes it
// (core/hook.mjs), and checkHook's parser must read the quoted form back correctly. ---
{
  const repo = scratchRepo('dna-doctor-hookconfig-space-')
  fs.mkdirSync(path.join(repo, 'my configs'), { recursive: true })
  fs.writeFileSync(path.join(repo, 'my configs/custom.json'), JSON.stringify({ includePaths: ['src'] }))
  runDna(repo, ['hook', 'install', '--config=my configs/custom.json'])

  const result = await runDoctor({ root: repo })
  expect(byId(result, 'hook').status === 'ok', `fixture 13: a spaced --config path reports ok, not a false "outdated" (got ${byId(result, 'hook').status}: ${byId(result, 'hook').detail})`)
  expect(byId(result, 'hook').detail.includes('--config=my configs/custom.json'), `fixture 13: hook detail names the full spaced path, unsplit (got: ${byId(result, 'hook').detail})`)
  fs.rmSync(repo, { recursive: true, force: true })
}

if (_nodeOnlyDir) fs.rmSync(_nodeOnlyDir, { recursive: true, force: true })

console.log(failures ? `\n${failures} failure(s)\n` : '\nall doctor checks passed\n')
process.exit(failures ? 1 : 0)
