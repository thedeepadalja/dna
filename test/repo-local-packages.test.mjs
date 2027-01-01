#!/usr/bin/env node
/**
 * Issue #611 — with config execution off, dna never imports the project's typescript.
 *
 * The #604 review reproduced it: with `"typescript": "file:./ts"`, the repository's own code ran
 * inside `dna check --no-exec-config`, because dna imports the project's `typescript`
 * (core/ts-capability.mjs). Two rounds of checking WHERE a copy came from (its location, then the
 * package manager's record) were beaten each time by files a repository can commit (a record, a
 * `.modules.yaml`, a store-shaped folder). So the rule is now: under `--no-exec-config` (and
 * `execConfig: false`) dna uses only the typescript of its OWN install; the project's copy is
 * located (which runs nothing) and named, never imported. With config execution on (the
 * default) dna runs the project's Tailwind config anyway, and imports the project's typescript as
 * before.
 *
 * Every fake package here is a marker: its main file writes `RAN` next to itself when it is
 * evaluated. A marker that is absent after a run proves no code of that package ran.
 *
 *   A. Hand-made layouts, every one of which beat an earlier round — `file:` / `link:` /
 *      workspace links, a link to `vendor/node_modules`, a folder with a FORGED npm record of a
 *      registry tarball, a committed store-shaped `node_modules/.pnpm/typescript@<v>` folder, a
 *      committed `.modules.yaml` naming a `virtualStoreDir`, a monorepo sibling with and without
 *      `.git` (and with a `.git` file) — never run under `--no-exec-config`: start, check, doctor,
 *      inventory, similar. dna's own copy is used and the project's is named (`notImported`).
 *   B. REAL installs (offline, `--ignore-scripts`): npm `file:` folder, `file:` tarball,
 *      `--install-links`, and a `file:` link into a committed store-shaped folder; pnpm `file:`
 *      folder, tarball, and `node-linker=hoisted` with a committed npm record; yarn 1 `file:`
 *      tarball. A missing pnpm or yarn 1 is said, and its cases skipped.
 *   C. Normal mode (config execution on): a registry-shaped project typescript is the project's
 *      copy ("project"), and — the documented trust boundary — a `file:` one is imported too (the
 *      marker fires: also the proof that the markers work).
 *   D. A dna installed INSIDE the project: under `--no-exec-config` its own copy is the project's,
 *      so the project controls it; doctor warns, says to use a global dna or an npx started outside the repository, and `--json`
 *      names `localInstall`.
 *   E. `tailwindcss` and `tailwind-merge` as `file:` packages are never imported under the flag.
 *   F. `check:rendered` under the flag does not start the project's dev server.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const DNA = path.join(__dirname, '..')
const BIN = path.join(DNA, 'bin', 'dna.mjs')
let failures = 0
const expect = (cond, msg, detail) => { if (!cond) { failures++; console.log(`  ✗ ${msg}${detail ? `\n      ${String(typeof detail === 'function' ? detail() : detail).slice(0, 1500)}` : ''}`) } else console.log(`  ✓ ${msg}`) }
const J = JSON.stringify
const link = (target, at) => { fs.mkdirSync(path.dirname(at), { recursive: true }); fs.symlinkSync(target, at, process.platform === 'win32' ? 'junction' : 'dir') }
const write = (root, rel, text) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), text) }

console.log('\nrepo-local-packages (issue #611) — under --no-exec-config the project\'s typescript is never imported')

const req = createRequire(import.meta.url)
let realTsDir = null, realTsVersion = null
try { realTsDir = path.dirname(req.resolve('typescript/package.json')); realTsVersion = JSON.parse(fs.readFileSync(path.join(realTsDir, 'package.json'), 'utf8')).version } catch { /* below */ }
if (!realTsDir) { console.log('  ✗ typescript (a dependency of this package) does not resolve here — run `npm ci`'); process.exit(1) }

const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dna-611-')))
process.on('exit', () => fs.rmSync(tmp, { recursive: true, force: true }))
// a real typescript in a pnpm-style store entry outside every project
const STORE_TS = path.join(tmp, 'store', 'node_modules', '.pnpm', `typescript@${realTsVersion}`, 'node_modules', 'typescript')
fs.cpSync(realTsDir, STORE_TS, { recursive: true })

/** A package whose main file writes `RAN` beside itself when it is evaluated. */
function markerPackage(dir, name, version, extra = '') {
  write(dir, 'package.json', J({ name, version, main: 'index.js' }) + '\n')
  write(dir, 'index.js', `require('fs').writeFileSync(require('path').join(__dirname, 'RAN'), 'ran')\n${extra}`)
  return dir
}
const ran = (dir) => fs.existsSync(path.join(dir, 'RAN'))
/** Any `RAN` under `dir` (a real install copies the marker package; it may run in either place). */
const anyRan = (dir) => { try { return fs.readdirSync(dir, { recursive: true }).some((f) => path.basename(String(f)) === 'RAN') } catch { return false } }

/** A project with TSX in `app/` and a stylesheet; a git repository unless `git: false`. */
function project(root, pkg = {}, { git = true } = {}) {
  fs.mkdirSync(root, { recursive: true })
  if (git) spawnSync('git', ['init', '-q'], { cwd: root })
  write(root, 'package.json', J({ name: 'p', version: '1.0.0', private: true, ...pkg }) + '\n')
  write(root, 'app/components/Button.tsx', "export function Button() { return <button style={{ color: '#ff8800' }}>go</button> }\n")
  write(root, 'styles/app.css', ':root { --brand: #3366ff; }\n.a { color: var(--brand); }\n')
  return root
}
const dna = (cwd, args, bin = BIN) => {
  const r = spawnSync(process.execPath, [bin, ...args], { cwd, encoding: 'utf8', timeout: 180000 })
  return { code: r.status, out: (r.stdout ?? '') + (r.stderr ?? ''), stdout: r.stdout ?? '' }
}
const parse = (text) => { try { return JSON.parse(text) } catch { return null } }
const doctorTs = (root, args = [], bin = BIN) => parse(dna(root, ['doctor', '--json', ...args], bin).stdout)?.checks?.find((c) => c.id === 'typescript')

/** Every run under --no-exec-config: the markers never get a `RAN`; dna's own copy is used, the
 *  project's is named. */
function neverUnderNoExec(label, root, markers) {
  const start = dna(root, ['start', '--yes', '--no-exec-config'])
  const check = dna(root, ['check', '--audit', '--json', '--no-exec-config'])
  const doc = parse(check.stdout)
  const ts = doctorTs(root, ['--no-exec-config'])
  const inv = dna(root, ['inventory', '--no-exec-config'])
  const sim = dna(root, ['similar', '--audit', '--no-exec-config'])
  expect(!markers.some(anyRan), `[${label}] never imported under --no-exec-config (start, check, doctor, inventory, similar)`, () => start.out + check.out + inv.out + sim.out)
  expect(/#ff8800/.test(fs.readFileSync(path.join(root, '.dna', 'identity.yaml'), 'utf8')) && /the project's typescript \(.*\) was not imported: dna was run with --no-exec-config/.test(start.out), `[${label}] dna start reads the TSX with dna's own typescript and names the project copy`, () => start.out)
  expect(doc?.typescript?.origin === 'dna install' && doc.typescript.notImported?.[0]?.copy === 'project' && /--no-exec-config/.test(doc.typescript.notImported[0].reason), `[${label}] dna check --json: origin "dna install", notImported names the project copy and why`, () => J(doc?.typescript ?? check.out))
  expect(ts?.status === 'ok' && ts.typescript?.origin === 'dna install' && /was not imported/.test(ts.detail), `[${label}] dna doctor: dna's own copy, the project's named`, () => J(ts))
}

// ── A. hand-made layouts ───────────────────────────────────────────────────────────────
const npmRecord = (root, entry) => write(root, 'node_modules/.package-lock.json', J({ lockfileVersion: 3, packages: { 'node_modules/typescript': entry } }))
const cases = [
  ['file: (link to ./ts)', (root) => { const p = markerPackage(path.join(root, 'ts'), 'typescript', '5.9.9'); link('../ts', path.join(root, 'node_modules', 'typescript')); return [p] }],
  ['link: (outside the project)', (root) => { const p = markerPackage(path.join(tmp, 'elsewhere', 'ts'), 'typescript', '5.9.9'); link(p, path.join(root, 'node_modules', 'typescript')); return [p] }],
  ['workspace link', (root) => { const p = markerPackage(path.join(root, 'packages', 'typescript'), 'typescript', '5.9.9'); link('../packages/typescript', path.join(root, 'node_modules', 'typescript')); return [p] }],
  ['link to vendor/node_modules', (root) => { const p = markerPackage(path.join(root, 'vendor', 'node_modules', 'typescript'), 'typescript', '5.9.9'); link('../vendor/node_modules/typescript', path.join(root, 'node_modules', 'typescript')); return [p] }],
  ['a folder with a forged npm record of a registry tarball', (root) => {
    const p = markerPackage(path.join(root, 'node_modules', 'typescript'), 'typescript', '5.9.9')
    npmRecord(root, { version: '5.9.9', resolved: 'https://registry.npmjs.org/typescript/-/typescript-5.9.9.tgz' })
    return [p]
  }],
  ['a committed store-shaped node_modules/.pnpm folder', (root) => {
    const p = markerPackage(path.join(root, 'node_modules', '.pnpm', 'typescript@5.9.9', 'node_modules', 'typescript'), 'typescript', '5.9.9')
    write(root, 'node_modules/.modules.yaml', 'layoutVersion: 5\nnodeLinker: isolated\n')
    link('.pnpm/typescript@5.9.9/node_modules/typescript', path.join(root, 'node_modules', 'typescript'))
    return [p]
  }],
  ['a committed .modules.yaml with virtualStoreDir', (root) => {
    const p = markerPackage(path.join(root, 'vendor', '@', 'typescript', '5.9.9', 'h', 'node_modules', 'typescript'), 'typescript', '5.9.9')
    write(root, 'node_modules/.modules.yaml', 'layoutVersion: 5\nnodeLinker: isolated\nvirtualStoreDir: ../vendor\n')
    link('../vendor/@/typescript/5.9.9/h/node_modules/typescript', path.join(root, 'node_modules', 'typescript'))
    return [p]
  }],
]
cases.forEach(([name, build], i) => { const root = project(path.join(tmp, `a${i}`)); neverUnderNoExec(`A ${name}`, root, build(root)) })

for (const [label, gitKind] of [['monorepo sibling, .git at the top', 'top'], ['monorepo sibling, a .git file at the package', 'file'], ['monorepo sibling, no .git anywhere', 'none']]) {
  const repo = path.join(tmp, `mono-${gitKind}`)
  fs.mkdirSync(repo, { recursive: true })
  if (gitKind !== 'none') spawnSync('git', ['init', '-q'], { cwd: repo })
  write(repo, 'package.json', J({ name: 'mono', private: true, workspaces: ['apps/*'] }) + '\n')
  const root = project(path.join(repo, 'apps', 'web'), { devDependencies: { typescript: 'file:../../vendor/node_modules/typescript' } }, { git: false })
  if (gitKind === 'file') write(root, '.git', 'gitdir: ../../.git/modules/web\n')
  const p = markerPackage(path.join(repo, 'vendor', 'node_modules', 'typescript'), 'typescript', '5.9.9')
  link('../../../vendor/node_modules/typescript', path.join(root, 'node_modules', 'typescript'))
  neverUnderNoExec(`A ${label}`, root, [p])
}

// ── B. real installs ───────────────────────────────────────────────────────────────────
const env = { ...process.env, npm_config_cache: path.join(tmp, 'npm-cache'), npm_config_update_notifier: 'false', CI: '1', COREPACK_ENABLE_STRICT: '0' }
const run = (cmd, args, cwd) => spawnSync(cmd, args, { cwd, encoding: 'utf8', timeout: 180000, shell: process.platform === 'win32', env })
const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm'
/** A marker `typescript` at `<root>/ts`, and `<root>/ts.tgz` packed from it. */
function sources(root) {
  const src = markerPackage(path.join(root, 'ts'), 'typescript', '5.9.9')
  const packed = run(npmCmd, ['pack', '--silent', '--pack-destination', root], src)
  const tgz = path.join(root, 'typescript-5.9.9.tgz')
  if (fs.existsSync(tgz)) fs.renameSync(tgz, path.join(root, 'ts.tgz'))
  return { src, ok: fs.existsSync(path.join(root, 'ts.tgz')), why: packed.stdout + packed.stderr }
}
const installed = (root) => fs.existsSync(path.join(root, 'node_modules', 'typescript', 'index.js'))
const npmCases = [
  ['npm install file: folder', { typescript: 'file:./ts' }, []],
  ['npm install file: tarball', { typescript: 'file:./ts.tgz' }, []],
  ['npm install --install-links file: folder', { typescript: 'file:./ts' }, ['--install-links']],
  ['npm install file: link into a committed store-shaped folder', { typescript: 'file:./node_modules/.pnpm/typescript@5.9.9/node_modules/typescript' }, [], (root) => markerPackage(path.join(root, 'node_modules', '.pnpm', 'typescript@5.9.9', 'node_modules', 'typescript'), 'typescript', '5.9.9')],
]
for (const [label, deps, extra, pre] of npmCases) {
  const root = project(path.join(tmp, `npm-${label.replace(/\W+/g, '-')}`), { devDependencies: deps })
  const { src, ok, why } = sources(root)
  if (!ok) { expect(false, `[B ${label}] setup: npm pack made the tarball`, why); continue }
  pre?.(root)
  const inst = run(npmCmd, ['install', '--offline', '--ignore-scripts', '--no-audit', '--no-fund', ...extra], root)
  expect(inst.status === 0 && installed(root), `[B ${label}] setup: npm installed it`, () => inst.stdout + inst.stderr)
  neverUnderNoExec(`B ${label}`, root, [src, path.join(root, 'node_modules')])
}
const pnpm = spawnSync('pnpm', ['--version'], { encoding: 'utf8', shell: process.platform === 'win32', env })
if (pnpm.status !== 0) console.log('  - [B pnpm] skipped: pnpm is not on PATH')
else {
  const pnpmCases = [
    ['pnpm install file: folder', 'file:./ts', null],
    ['pnpm install file: tarball', 'file:./ts.tgz', null],
    ['pnpm node-linker=hoisted file: folder, with a committed npm record', 'file:./ts', (root) => {
      write(root, '.npmrc', 'node-linker=hoisted\n')
      npmRecord(root, { version: '5.9.9', resolved: 'https://registry.npmjs.org/typescript/-/typescript-5.9.9.tgz' })
    }],
  ]
  for (const [label, spec, pre] of pnpmCases) {
    const root = project(path.join(tmp, `pnpm-${label.replace(/\W+/g, '-')}`), { devDependencies: { typescript: spec } })
    const { src, ok, why } = sources(root)
    if (!ok) { expect(false, `[B ${label}] setup: npm pack made the tarball`, why); continue }
    pre?.(root)
    const inst = spawnSync('pnpm', ['install', '--offline', '--ignore-scripts', '--store-dir', path.join(tmp, 'pnpm-store'), '--config.confirmModulesPurge=false'], { cwd: root, encoding: 'utf8', timeout: 180000, shell: process.platform === 'win32', env })
    expect(inst.status === 0 && installed(root), `[B ${label}] setup: pnpm ${pnpm.stdout.trim()} installed it`, () => inst.stdout + inst.stderr)
    neverUnderNoExec(`B ${label}`, root, [src, path.join(root, 'node_modules')])
  }
}
const yarn = spawnSync('yarn', ['--version'], { cwd: tmp, encoding: 'utf8', shell: process.platform === 'win32', env })
// yarn not on PATH: spawnSync gives null for both streams
if (yarn.status !== 0 || !/^1\./.test((yarn.stdout ?? '').trim())) console.log(`  - [B yarn 1] skipped: yarn 1 is not runnable here (${((yarn.stdout ?? '') + (yarn.stderr ?? '')).trim().split('\n').pop() || 'not found'})`)
else {
  const root = project(path.join(tmp, 'yarn1-tarball'), { devDependencies: { typescript: 'file:./ts.tgz' } })
  const { src, ok, why } = sources(root)
  if (!ok) expect(false, '[B yarn 1] setup: npm pack made the tarball', why)
  else {
    const inst = run('yarn', ['install', '--offline', '--ignore-scripts', '--non-interactive', '--cache-folder', path.join(tmp, 'yarn-cache')], root)
    expect(inst.status === 0 && installed(root), `[B yarn ${yarn.stdout.trim()} file: tarball] setup: yarn installed it`, () => inst.stdout + inst.stderr)
    neverUnderNoExec(`B yarn ${yarn.stdout.trim()} file: tarball`, root, [src, path.join(root, 'node_modules')])
  }
}

// ── C. normal mode: the project's typescript, as before ───────────────────────────────
{
  const root = project(path.join(tmp, 'c-registry'))
  link(STORE_TS, path.join(root, 'node_modules', 'typescript'))
  const ts = doctorTs(root)
  expect(ts?.status === 'ok' && ts.typescript?.origin === 'project' && ts.typescript.version === realTsVersion && !ts.typescript.notImported, '[C] normal mode: an installed project typescript is the project\'s copy ("project")', () => J(ts))
  const off = doctorTs(root, ['--no-exec-config'])
  expect(off?.typescript?.origin === 'dna install' && off.typescript.notImported?.[0]?.copy === 'project', '[C] ...and under --no-exec-config the same copy is passed over for dna\'s own', () => J(off))
}
{
  const root = project(path.join(tmp, 'c-file'))
  const p = markerPackage(path.join(root, 'ts'), 'typescript', '5.9.9')
  link('../ts', path.join(root, 'node_modules', 'typescript'))
  doctorTs(root)
  expect(ran(p), '[C] normal mode imports the project\'s copy, a file: one too (the documented boundary; also proves the markers fire)')
}

// ── D. dna installed inside the project ───────────────────────────────────────────────
{
  const root = project(path.join(tmp, 'd-local'), { devDependencies: { typescript: 'file:./ts', '@calibrate-ds/dna': '*' } })
  const pkgDir = markerPackage(path.join(root, 'ts'), 'typescript', '5.9.9')
  const nm = path.join(root, 'node_modules')
  link('../ts', path.join(nm, 'typescript'))
  const at = path.join(nm, '@calibrate-ds', 'dna')
  for (const entry of ['bin', 'core', 'data', 'render', 'figma', 'mcp', 'index.mjs', 'package.json']) fs.cpSync(path.join(DNA, entry), path.join(at, entry), { recursive: true })
  for (const dep of fs.readdirSync(path.join(DNA, 'node_modules'))) {
    if (dep === 'typescript' || dep.startsWith('.')) continue
    const from = path.join(DNA, 'node_modules', dep)
    if (dep.startsWith('@')) { for (const sub of fs.readdirSync(from)) if (!(dep === '@calibrate-ds' && sub === 'dna')) link(path.join(from, sub), path.join(nm, dep, sub)) }
    else link(from, path.join(nm, dep))
  }
  const LOCAL_BIN = path.join(at, 'bin', 'dna.mjs')
  dna(root, ['start', '--yes', '--no-exec-config'], LOCAL_BIN)
  const ts = doctorTs(root, ['--no-exec-config'], LOCAL_BIN)
  const r = dna(root, ['check', '--audit', '--json', '--no-exec-config'], LOCAL_BIN)
  expect(ts?.status !== 'ok' && /dna is installed inside this project .*--no-exec-config cannot protect you from this project/.test(ts.detail) && /run a global dna, or npx started outside the repository with --cwd/.test(`${ts.fix ?? ''} ${ts.detail}`), '[D] a local dna under --no-exec-config: doctor says the project controls dna\'s install and to use a global dna, or npx started outside the repository', () => J(ts))
  expect(typeof parse(r.stdout)?.typescript?.localInstall === 'string', '[D] ...and check --json names it (typescript.localInstall)', () => r.out)
  console.log(`  - [D] the local install's own typescript is the project's file: copy; it ran: ${ran(pkgDir)} (the documented local-install caveat, not vetted)`)
}

// ── E. tailwindcss and tailwind-merge as file: packages ───────────────────────────────
{
  const root = project(path.join(tmp, 'e-tailwind'), { devDependencies: { tailwindcss: 'file:./tw', 'tailwind-merge': 'file:./twm' } })
  link(STORE_TS, path.join(root, 'node_modules', 'typescript'))
  const tw = markerPackage(path.join(root, 'tw'), 'tailwindcss', '4.1.0')
  const twm = markerPackage(path.join(root, 'twm'), 'tailwind-merge', '3.0.0', 'exports.twMerge = (s) => s\n')
  link('../tw', path.join(root, 'node_modules', 'tailwindcss'))
  link('../twm', path.join(root, 'node_modules', 'tailwind-merge'))
  write(root, 'styles/app.css', '@import "tailwindcss";\n:root { --brand: #3366ff; }\n.a { color: var(--brand); }\n')
  write(root, 'app/components/Card.tsx', 'export function Card() { return <div className="p-2 p-4 bg-brandd text-sm">x</div> }\n')
  dna(root, ['start', '--yes', '--no-exec-config'])
  const r = dna(root, ['check', '--audit', '--json', '--no-exec-config'])
  const fixed = dna(root, ['check', '--audit', '--fix', '--yes', '--no-exec-config'])
  const doctor = dna(root, ['doctor', '--no-exec-config'])
  expect(!ran(tw) && !ran(twm), '[E] under --no-exec-config neither tailwindcss nor tailwind-merge is imported (check, check --fix, doctor)', () => r.out + fixed.out + doctor.out)
  const notRun = parse(r.stdout)?.rulesNotRun ?? []
  expect(notRun.some((n) => n.reason === 'exec-disabled'), '[E] ...and the rules that ask Tailwind are named as not run (exec-disabled)', () => J(notRun))
  dna(root, ['check', '--audit'])
  expect(ran(tw), '[E control] without the flag the project\'s Tailwind is asked (the documented default), so the marker does fire')
}

// ── F. check:rendered does not start the dev server ───────────────────────────────────
{
  const root = project(path.join(tmp, 'f-render'))
  link(STORE_TS, path.join(root, 'node_modules', 'typescript'))
  const marker = path.join(root, 'VITE-RAN')
  write(root, 'node_modules/.bin/vite', `#!/bin/sh\necho ran > "${marker}"\n`)
  fs.chmodSync(path.join(root, 'node_modules/.bin/vite'), 0o755)
  write(root, 'check-rendered.config.json', J({ routes: ['/'], port: 5999, scopePaths: ['app'] }) + '\n')
  dna(root, ['start', '--yes', '--no-exec-config'])
  const r = dna(root, ['check', '--audit', '--json', '--only=render', '--no-exec-config'])
  const doc = parse(r.stdout)
  expect(!fs.existsSync(marker), '[F] check:rendered under --no-exec-config does not start node_modules/.bin/vite', () => r.out)
  expect(doc?.steps?.render?.status === 'no-op' && doc.steps.render.reason === 'exec-disabled', '[F] ...steps.render is no-op, reason exec-disabled', () => J(doc?.steps ?? r.out))
  expect(r.code === 2, `[F] ...and an explicit --only=render that did not run exits 2 (got ${r.code})`, () => r.out)
}


if (failures) { console.log(`\n✗ repo-local-packages: ${failures} check(s) failed`); process.exit(1) }
console.log('\n✓ repo-local-packages: all checks passed')
