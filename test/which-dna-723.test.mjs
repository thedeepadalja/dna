#!/usr/bin/env node
/**
 * Issue #723 (1) — doctor's which-dna line under `npm run` / `npx` / pnpm / yarn / bun. Those put
 * each node_modules/.bin (and their own one-run directories) first on PATH, so "the dna on PATH"
 * was the project's own binary and doctor compared it with itself: a global 0.2.18 went unreported.
 * Every PATH here is a disposable one, and the global-bin variables are set only where a case
 * means them, so nothing the host has installed is seen. Nothing found may be run: every fake dna
 * here is a script that would write a marker file, and no marker may appear.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runDoctor } from '../core/index.mjs'
import { isRunnerPathEntry, otherDnaInstalls, dnaPackageOf } from '../core/which-dna.mjs'

let failures = 0
const expect = (cond, msg, extra) => { if (!cond) { failures++; console.log(`  ✗ ${msg}${extra !== undefined ? ` — ${typeof extra === 'string' ? extra : JSON.stringify(extra)}` : ''}`) } else console.log(`  ✓ ${msg}`) }
console.log('\nwhich-dna fixture (#723) — every dna a developer can run, compared with the local one, none of them run')

const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dna-723-which-')))
const MARKER = path.join(TMP, 'RAN')
const runScript = `#!/bin/sh\ntouch '${MARKER}'\n`

/** An npm-shaped package `<dir>/node_modules/@calibrate-ds/dna` (bin/dna.mjs + package.json). */
function pkg(dir, version) {
  const p = path.join(dir, 'node_modules', '@calibrate-ds', 'dna')
  fs.mkdirSync(path.join(p, 'bin'), { recursive: true })
  fs.writeFileSync(path.join(p, 'bin', 'dna.mjs'), runScript)
  fs.chmodSync(path.join(p, 'bin', 'dna.mjs'), 0o755)
  fs.writeFileSync(path.join(p, 'package.json'), JSON.stringify({ name: '@calibrate-ds/dna', version }))
  return p
}
/** A bin directory holding `dna` as a link into a package (npm, yarn and bun installs). */
function linkedBin(binDir, pkgDir) {
  fs.mkdirSync(binDir, { recursive: true })
  fs.symlinkSync(path.join(pkgDir, 'bin', 'dna.mjs'), path.join(binDir, 'dna'))
  return binDir
}
function repoWithLocal(name, version) {
  const repo = path.join(TMP, name)
  fs.mkdirSync(repo, { recursive: true })
  linkedBin(path.join(repo, 'node_modules', '.bin'), pkg(repo, version))
  return repo
}
const nodeDir = (() => { const d = path.join(TMP, 'node-only'); fs.mkdirSync(d); fs.symlinkSync(process.execPath, path.join(d, path.basename(process.execPath))); return d })()
const VARS = ['PATH', 'npm_config_global_prefix', 'npm_config_prefix', 'NPM_CONFIG_PREFIX', 'PNPM_HOME', 'BUN_INSTALL']
async function doctorWith(root, env) {
  const saved = Object.fromEntries(VARS.map((k) => [k, process.env[k]]))
  for (const k of VARS) delete process.env[k]
  Object.assign(process.env, env)
  try { return (await runDoctor({ root })).checks.find((c) => c.id === 'which-dna') } finally {
    for (const k of VARS) delete process.env[k]
    for (const [k, v] of Object.entries(saved)) if (v !== undefined) process.env[k] = v
  }
}
const P = (...dirs) => [...dirs, nodeDir].join(path.delimiter)

// 1. isRunnerPathEntry: npm/pnpm/yarn/bun one-run directories; ordinary bins are not
{
  const runner = ['/p/node_modules/.bin', '/h/.npm/_npx/ab12/node_modules/.bin', '/c/pnpm/dlx/xyz/node_modules/.bin', '/tmp/dlx-123/node_modules/.bin', '/tmp/bunx-501-dna@1/node_modules/.bin', '/tmp/xfs-1a2b/', '/tmp/yarn--1700000000-0.1', '/private/tmp/bun-node-abc', '/n/lib/node_modules/npm/node_modules/@npmcli/run-script/lib/node-gyp-bin']
  const shell = ['/usr/local/bin', '/Users/x/.nvm/versions/node/v22/bin', '/Users/x/Library/pnpm', '/Users/x/.bun/bin', '/Users/x/.yarn/bin', 'C:\\Users\\x\\AppData\\Roaming\\npm']
  expect(runner.every(isRunnerPathEntry), '1: every one-run directory of npm, npx, pnpm, pnpm dlx, yarn, yarn berry, bun and bunx is recognised')
  expect(!shell.some(isRunnerPathEntry), '1: global bin directories (npm/nvm, pnpm, bun, yarn, Windows npm) are not')
}

// 2. the field report: `npm run doctor` — the project's .bin and every ancestor's first, npx's cache,
// npm's node-gyp-bin, then the shell's PATH with a global 0.2.18. Before #723: "local 0.2.43, PATH
// 0.2.43, agree". Now: warn, the global named with its version, and the yarn/bun shim folders ignored
{
  const repo = repoWithLocal('app', '0.2.43')
  const npx = linkedBin(path.join(TMP, '.npm', '_npx', 'ab12', 'node_modules', '.bin'), pkg(path.join(TMP, '.npm', '_npx', 'ab12'), '0.2.43'))
  const yarnShim = linkedBin(path.join(TMP, 'yarn--1700000000-0.5'), pkg(path.join(TMP, 'yarnpkg'), '0.0.1'))
  const gyp = path.join(TMP, 'npm', 'node_modules', '@npmcli', 'run-script', 'lib', 'node-gyp-bin'); fs.mkdirSync(gyp, { recursive: true })
  const global = linkedBin(path.join(TMP, 'global018', 'bin'), pkg(path.join(TMP, 'global018', 'lib'), '0.2.18'))
  const wd = await doctorWith(repo, { PATH: P(path.join(repo, 'node_modules', '.bin'), path.join(TMP, 'node_modules', '.bin'), npx, yarnShim, gyp, global) })
  expect(wd.status === 'warn', '2: npm run shape — a global 0.2.18 beside a local 0.2.43 is warn, not "agree"', wd)
  expect(wd.detail.includes('0.2.18') && wd.detail.includes(path.join(global, 'dna')) && /Older than the local one/.test(wd.detail), '2: the older install is named, with its path and version', wd.detail)
  expect(wd.installs?.length === 1 && wd.installs[0].first === true && wd.installs[0].version === '0.2.18', '2: --json `installs` lists it as the first dna on PATH (the npx cache and the yarn shim folder are one-run, not listed)', wd.installs)
  expect(/npm install -g @calibrate-ds\/dna@0\.2\.43/.test(wd.fix) && /npm uninstall -g @calibrate-ds\/dna/.test(wd.fix), '2: the fix updates it to the local version, or removes it', wd.fix)
}

// 3. the global bin a package manager names in the environment, not on PATH (npm sets
// npm_config_global_prefix under `npm run`), and pnpm (a text shim, not a link) and bun installs
{
  const repo = repoWithLocal('app3', '0.2.43')
  const npmPrefix = path.join(TMP, 'npmprefix')
  linkedBin(path.join(npmPrefix, 'bin'), pkg(path.join(npmPrefix, 'lib'), '0.2.20'))
  const pnpmHome = path.join(TMP, 'pnpmhome')
  pkg(path.join(pnpmHome, 'global', '5'), '0.2.30')
  fs.mkdirSync(pnpmHome, { recursive: true })
  fs.writeFileSync(path.join(pnpmHome, 'dna'), `#!/bin/sh\ntouch '${MARKER}'\nbasedir=$(dirname "$(echo "$0" | sed -e 's,\\\\,/,g')")\nexec node "$basedir/global/5/node_modules/@calibrate-ds/dna/bin/dna.mjs" "$@"\n`)
  fs.chmodSync(path.join(pnpmHome, 'dna'), 0o755)
  const bunInstall = path.join(TMP, 'buninstall')
  linkedBin(path.join(bunInstall, 'bin'), pkg(path.join(bunInstall, 'install', 'global'), '0.2.43'))
  const env = { PATH: P(path.join(repo, 'node_modules', '.bin'), pnpmHome), npm_config_global_prefix: npmPrefix, PNPM_HOME: pnpmHome, BUN_INSTALL: bunInstall }
  const wd = await doctorWith(repo, env)
  const by = Object.fromEntries((wd.installs ?? []).map((i) => [i.version, i]))
  expect(wd.status === 'warn', '3: an older global under npm\'s prefix and an older pnpm global are warn', wd)
  expect(by['0.2.20']?.where.includes('npm_config_global_prefix'), '3: npm\'s global prefix, not on PATH, is looked in and named as where it came from', wd.installs)
  expect(by['0.2.30']?.first === true, '3: pnpm\'s text shim is read (never run) to find its package and version', wd.installs)
  expect(by['0.2.43']?.where.includes('BUN_INSTALL'), '3: bun\'s global bin is looked in', wd.installs)
  expect(/pnpm add -g @calibrate-ds\/dna@0\.2\.43/.test(wd.fix) && /npm install -g @calibrate-ds\/dna@0\.2\.43/.test(wd.fix), '3: each fix uses the manager that installed it', wd.fix)
  expect(dnaPackageOf(path.join(pnpmHome, 'dna')).via === 'shim', '3: the pnpm version came through the shim, by text')
}

// 4. every install agrees → ok, with the list; unreadable → unknown, never "agree"
{
  const repo = repoWithLocal('app4', '0.2.43')
  const g = linkedBin(path.join(TMP, 'g4', 'bin'), pkg(path.join(TMP, 'g4', 'lib'), '0.2.43'))
  const one = await doctorWith(repo, { PATH: P(path.join(repo, 'node_modules', '.bin'), g) })
  expect(one.status === 'ok' && one.fix === null && one.detail === "local ./node_modules/.bin/dna (0.2.43) and PATH's `dna` (0.2.43) agree", '4: one other, same version — the line it always had', one.detail)
  const plain = path.join(TMP, 'plain4'); fs.mkdirSync(plain); fs.writeFileSync(path.join(plain, 'dna'), runScript); fs.chmodSync(path.join(plain, 'dna'), 0o755)
  const un = await doctorWith(repo, { PATH: P(path.join(repo, 'node_modules', '.bin'), g, plain) })
  expect(un.status === 'unknown' && un.detail.includes(path.join(plain, 'dna')) && /could not be read/.test(un.detail) && !!un.fix, '4: a dna whose version cannot be read is unknown and named — never "agree"', un)
}

// 5. no local install: the first dna on PATH outside the runner directories (the hook's fallback),
// and an older global named beside it
{
  const repo = path.join(TMP, 'app5'); fs.mkdirSync(repo)
  const RUNNING = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version
  const cur = linkedBin(path.join(TMP, 'g5', 'bin'), pkg(path.join(TMP, 'g5', 'lib'), RUNNING))
  const oldPrefix = path.join(TMP, 'old5'); linkedBin(path.join(oldPrefix, 'bin'), pkg(path.join(oldPrefix, 'lib'), '0.2.18'))
  const npx = linkedBin(path.join(TMP, 'c5', '_npx', 'x', 'node_modules', '.bin'), pkg(path.join(TMP, 'c5', '_npx', 'x'), RUNNING))
  const wd = await doctorWith(repo, { PATH: P(npx, cur), npm_config_prefix: oldPrefix })
  expect(wd.status === 'warn' && wd.detail.startsWith(`no ./node_modules/.bin/dna; first dna on PATH: ${path.join(cur, 'dna')} (${RUNNING})`) && /Other dna installs a developer can run: .*0\.2\.18/.test(wd.detail), '5: npx with no local install — the PATH dna outside the npx cache, and the older global under npm_config_prefix, both named; warn', wd.detail)
}

// 5b. review round 1 — no local install: another install whose version cannot be read, or is not a
// plain version (an ESC in it), is `unknown`, never ✓; a newer one differs, so warn; never "install only"
{
  const repo = path.join(TMP, 'app5b'); fs.mkdirSync(repo)
  const RUNNING = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version
  const cur = linkedBin(path.join(TMP, 'g5b', 'bin'), pkg(path.join(TMP, 'g5b', 'lib'), RUNNING))
  const wrap = path.join(TMP, 'wrap5b'); fs.mkdirSync(wrap); fs.writeFileSync(path.join(wrap, 'dna'), runScript); fs.chmodSync(path.join(wrap, 'dna'), 0o755)
  const a = await doctorWith(repo, { PATH: P(cur, wrap) })
  expect(a.status === 'unknown' && /version not read \(not compared\): .*wrap5b/.test(a.detail) && !/install only/.test(a.detail) && /--version/.test(a.fix ?? ''), '5b: a wrapper beside the PATH dna, version not read: unknown, named — not ✓ "install only"', a)
  const esc = linkedBin(path.join(TMP, 'esc5b', 'bin'), pkg(path.join(TMP, 'esc5b', 'lib'), '0.2.18\u001b[31mred'))
  const b = await doctorWith(repo, { PATH: P(cur, esc) })
  expect(b.status === 'unknown' && !b.detail.includes('\u001b') && b.detail.includes('\\u001b'), '5b: an install whose version is not a plain version (an ESC in it): unknown, printed escaped', b)
  const newer = linkedBin(path.join(TMP, 'new5b', 'bin'), pkg(path.join(TMP, 'new5b', 'lib'), '999.0.0'))
  const c = await doctorWith(repo, { PATH: P(cur, newer) })
  expect(c.status === 'warn' && /different from/.test(c.detail) && /npm install -g @calibrate-ds\/dna@/.test(c.fix ?? ''), '5b: a newer other install differs: warn, with the align command', c)
}

// 6. a path is the machine's text: a control character in a directory name is escaped, never printed raw
{
  const repo = repoWithLocal('app6', '0.2.43')
  const weird = linkedBin(path.join(TMP, 'we\u001b[2Jird', 'bin'), pkg(path.join(TMP, 'we\u001b[2Jird', 'lib'), '0.2.1'))
  const wd = await doctorWith(repo, { PATH: P(path.join(repo, 'node_modules', '.bin'), weird) })
  expect(wd.status === 'warn' && !wd.detail.includes('\u001b') && wd.detail.includes('\\u001b') && !wd.fix.includes('\u001b'), '6: an ESC in a found path is escaped in the detail and the fix', wd.detail)
}

// 7. nothing found was run
{
  const { installs } = otherDnaInstalls({ env: { PATH: P(path.join(TMP, 'pnpmhome'), path.join(TMP, 'plain4')) } })
  expect(installs.length === 2, '7: otherDnaInstalls reads the environment it is given', installs)
  expect(!fs.existsSync(MARKER), '7: no dna found on PATH or in a global bin was run (each would have written a marker)')
}

fs.rmSync(TMP, { recursive: true, force: true })
if (failures) { console.log(`\n${failures} failure(s)`); process.exit(1) }
console.log('\nall which-dna checks passed')
