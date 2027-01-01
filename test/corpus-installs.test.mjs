#!/usr/bin/env node
/**
 * Issue #516 — the corpus runner's install gaps (test/corpus/run.mjs). Local fixtures only:
 * nothing here uses the network (the package managers are stand-ins, the git remotes are local
 * directories reached through the runner's test-only `unsafeLocalGit` hook).
 *
 *   1. pnpm: the major picked for each lockfile version; the repo's own store; the lock dir
 *      (XDG_RUNTIME_DIR) inside the repo's tmp dir, mode 0700, writable under the sandbox
 *   2. bun: with no bun, a repo that needs it is skipped-unsupported [bun-missing] and bun never
 *      runs (#604 covers the install itself: test/corpus-coverage.test.mjs). #606: a bun on the
 *      runner's PATH is never picked up. #623 lifted #606's fence: `--bun-unreviewed` is refused,
 *      and `--bun <path>` runs only the pinned bun (test/corpus-bun.test.mjs covers the gate)
 *   3. submodules: a local fixture's submodule is fetched; file://, ssh and git@ urls and an
 *      `update = !command` are refused
 *   4. every install-failed reason is named ([id]); the README lists every id
 *   5. the second screen never reads through a link that leaves the repo
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import {
  PNPM_FOR_LOCKFILE, PNPM_12_STORE_LOCK_FIX, pnpmSubstitution, pnpmLockfileVersion, pnpmVersionFor, pnpmRuntimeDir, detectInstall, installCommand, runInstall,
  makeContext, repoContext, prepareSandbox, runProcess, strippedEnv, INSTALL_FAILURE_IDS, reasonIdsOf,
  submoduleUrlProblem, submoduleProblems, fetchSubmodules, runEntry, screenRepo, parseArgs, BUN_UNREVIEWED_GONE,
} from './corpus/run.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
let failures = 0
const expect = (ok, msg) => { if (ok) console.log(`  ok   ${msg}`); else { failures++; console.log(`  FAIL ${msg}`) } }
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dna-corpus-installs-')))
const write = (root, files) => { for (const [f, c] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), c) } }
const SIMULATE_NO_SANDBOX = process.env.DNA_CORPUS_TEST_SANDBOX === 'unavailable'
const SANDBOX = SIMULATE_NO_SANDBOX ? { error: 'simulated (DNA_CORPUS_TEST_SANDBOX=unavailable)' } : (() => {
  const probeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-corpus-sbx-probe-'))
  try { return prepareSandbox(probeDir) } finally { fs.rmSync(probeDir, { recursive: true, force: true }) }
})()
const HAS_SANDBOX = !SANDBOX.error
const skip = (what) => console.log(`  skip ${what} — no OS sandbox here (${SANDBOX.error})`)
const tool = (name) => { for (const d of String(process.env.PATH).split(path.delimiter)) { const p = path.join(d, name); try { fs.accessSync(p, fs.constants.X_OK); return p } catch { /* next */ } } return name }
const GIT = tool('git')
const plainGit = (args, cwd) => spawnSync(GIT, ['-c', 'protocol.file.allow=always', '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-c', 'init.defaultBranch=main', ...args], { cwd, encoding: 'utf8', env: { PATH: process.env.PATH, HOME: TMP, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' } })
/** An executable stand-in for a package manager: a node script (found through the cache's
 *  bin, which holds node) that appends `{ argv, cwd, xdg, xdgMode, xdgWritable }` to
 *  `<cwd>/stand-in.log` and prints a bun.lockb's text when asked to. */
const standIn = (file) => {
  write(path.dirname(file), { [path.basename(file)]: `#!/usr/bin/env node
const fs = require('fs'), path = require('path')
const argv = process.argv.slice(2)
const xdg = process.env.XDG_RUNTIME_DIR || null
let xdgMode = null, xdgWritable = false
if (xdg) { try { xdgMode = (fs.statSync(xdg).mode & 0o777).toString(8); fs.writeFileSync(path.join(xdg, 'all-stores.lock'), ''); xdgWritable = true } catch {} }
fs.appendFileSync(path.join(process.cwd(), 'stand-in.log'), JSON.stringify({ argv, xdg, xdgMode, xdgWritable }) + '\\n')
if (argv.length === 1 && argv[0].endsWith('bun.lockb')) process.stdout.write(fs.readFileSync(argv[0], 'utf8'))
` })
  fs.chmodSync(file, 0o755)
  return file
}
const logOf = (dir) => { try { return fs.readFileSync(path.join(dir, 'stand-in.log'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) } catch { return [] } }

try {
  // ── 1. pnpm ─────────────────────────────────────────────────────────────────────────────
  console.log('1. pnpm: the major per lockfile version, the repo\'s store, the lock dir')
  {
    const parsed = { "lockfileVersion: '9.0'\n": '9.0', 'lockfileVersion: 5.4\n': '5.4', "lockfileVersion: '6.0'\nsettings:\n": '6.0', 'lockfileVersion: 5.3\n': '5.3', 'lockfileVersion: "9.0"\n': '9.0', 'importers: {}\n': null }
    for (const [text, v] of Object.entries(parsed)) expect(pnpmLockfileVersion(text) === v, `lockfileVersion of ${JSON.stringify(text.split('\n')[0])} reads as ${v}`)
    const expected = { '5.3': '6.', '5.4': '7.', '6.0': '8.', '9.0': '10.' }
    expect(JSON.stringify(Object.keys(PNPM_FOR_LOCKFILE).sort()) === JSON.stringify(Object.keys(expected).sort()), `PNPM_FOR_LOCKFILE covers ${Object.keys(expected).join(', ')}`)
    const cache = path.join(TMP, 'cache-pnpm')
    const ctx = makeContext(cache)
    const tools = { corepack: '/x/corepack', npm: '/x/npm', bun: null }
    for (const [lv, major] of Object.entries(expected)) {
      const repo = path.join(TMP, `pnpm-${lv}`)
      write(repo, { 'package.json': '{"name":"p","version":"1.0.0"}', 'pnpm-lock.yaml': `lockfileVersion: '${lv}'\n` })
      const plan = detectInstall(repo, repo)
      const cmd = installCommand(plan, { cache, slug: 'r', tools }, { tmp: path.join(TMP, 't') })
      expect(plan.pnpm?.version === pnpmVersionFor(lv) && plan.pnpm.version.startsWith(major) && /^\d+\.\d+\.\d+$/.test(plan.pnpm.version), `lockfileVersion ${lv} → pnpm ${plan.pnpm?.version} (major ${major.slice(0, -1)}, an exact version)`)
      expect(cmd.argv[1] === `pnpm@${plan.pnpm.version}`, `lockfileVersion ${lv}: corepack runs ${cmd.argv[1]}, not its newest pnpm`)
    }
    // a real lockfile is far over 64 KB: the version comes from its head, whatever its size
    const big = path.join(TMP, 'pnpm-big')
    write(big, { 'package.json': '{"name":"p"}', 'pnpm-lock.yaml': "lockfileVersion: '9.0'\n\nsettings:\n  autoInstallPeers: true\n" + '# padding\n'.repeat(30000) })
    const bp = detectInstall(big, big)
    expect(fs.statSync(path.join(big, 'pnpm-lock.yaml')).size > 256 * 1024 && bp.pnpm?.version === '10.34.9', `a ${Math.round(fs.statSync(path.join(big, 'pnpm-lock.yaml')).size / 1024)} KB lockfile: lockfileVersion 9.0 → pnpm ${bp.pnpm?.version}`)
    // the head is read only from a regular file inside the repo, never through a link
    const linked = path.join(TMP, 'pnpm-linked')
    write(linked, { 'package.json': '{"name":"p"}' })
    write(path.join(TMP, 'pnpm-lock-outside'), { 'pnpm-lock.yaml': "lockfileVersion: '9.0'\n" })
    fs.symlinkSync(path.join(TMP, 'pnpm-lock-outside', 'pnpm-lock.yaml'), path.join(linked, 'pnpm-lock.yaml'))
    const lp = detectInstall(linked, linked)
    expect(lp.pnpm?.lockfileVersion === null && lp.pnpm.version === null, `a pnpm-lock.yaml that is a link out of the repo: not read (${JSON.stringify(lp.pnpm)})`)
    const named = path.join(TMP, 'pnpm-named')
    write(named, { 'package.json': '{"name":"p","packageManager":"pnpm@9.1.0"}', 'pnpm-lock.yaml': "lockfileVersion: '9.0'\n" })
    const pn = detectInstall(named, named)
    expect(pn.pnpm === null && installCommand(pn, { cache, tools })?.argv[1] === 'pnpm', 'packageManager pnpm@9.1.0: corepack runs the version package.json names')
    // pnpm 12.0.0–12.8.1 lock their store in /tmp whatever XDG_RUNTIME_DIR says: run 12.15.0 instead
    expect(PNPM_12_STORE_LOCK_FIX === '12.15.0', 'the substitute is the exact pnpm 12.15.0')
    const subCases = { '12.6.0': true, '12.0.0': true, '12.8.1': true, '12.8.2-beta.1': true, '12.6.0+sha512.abc123': true, '12.8.2': false, '12.17.0': false, '12.15.0': false, '11.28.9': false, '11.0.0': false, '10.34.9': false, '10.17.0': false, '9.15.9': false }
    for (const [v, sub] of Object.entries(subCases)) {
      const dir = path.join(TMP, `pnpm-pm-${v.replace(/[^\w.-]/g, '_')}`)
      write(dir, { 'package.json': JSON.stringify({ name: 'p', packageManager: `pnpm@${v}` }), 'pnpm-lock.yaml': "lockfileVersion: '9.0'\n" })
      const cmd = installCommand(detectInstall(dir, dir), { cache, tools }, { tmp: path.join(TMP, 't') })
      const want = sub ? JSON.stringify({ requested: v.replace(/\+.*$/, ''), used: '12.15.0', reason: 'pnpm-12-store-lock' }) : undefined
      expect(JSON.stringify(pnpmSubstitution(v) ?? undefined) === want && JSON.stringify(cmd.substituted) === want && cmd.argv[1] === (sub ? 'pnpm@12.15.0' : 'pnpm') && cmd.argv.includes('--pm-on-fail=ignore') === sub, `packageManager pnpm@${v}: ${sub ? 'runs as pnpm@12.15.0 (--pm-on-fail=ignore), recorded' : 'runs unchanged'} (${cmd.argv[1]})`)
    }
    for (const lv of Object.keys(PNPM_FOR_LOCKFILE)) expect(pnpmSubstitution(PNPM_FOR_LOCKFILE[lv]) === null, `the lockfile pick for ${lv} (${PNPM_FOR_LOCKFILE[lv]}) is never substituted`)
    // an unknown lockfile version is a named install-failed, nothing run
    const unknown = path.join(TMP, 'pnpm-unknown')
    write(unknown, { 'package.json': '{"name":"p"}', 'pnpm-lock.yaml': "lockfileVersion: '10.0'\n" })
    const uctx = { ...repoContext(ctx, 'unknown'), tools: { ...ctx.tools, corepack: standIn(path.join(TMP, 'tools-unknown', 'corepack')) } }
    fs.mkdirSync(uctx.tmp, { recursive: true })
    const u = await runInstall(unknown, unknown, uctx, { tmp: uctx.tmp, timeoutMs: 30000 })
    expect(u.status === 'failed' && JSON.stringify(u.reasonIds) === '["pnpm-lockfile-version"]' && logOf(unknown).length === 0, `lockfileVersion 10.0: install-failed [pnpm-lockfile-version], pnpm never run (${u.reason})`)

    // the repo's own store and lock dir; the stand-in corepack records what pnpm would see
    const repo = path.join(TMP, 'pnpm-run')
    write(repo, { 'package.json': '{"name":"p","version":"1.0.0"}', 'pnpm-lock.yaml': "lockfileVersion: '9.0'\n" })
    const sctx = makeContext(path.join(TMP, 'cache-pnpm-run'))
    if (HAS_SANDBOX) sctx.sandbox = SANDBOX
    const rctx = repoContext(sctx, 'pnpm-run')
    for (const d of [rctx.work, rctx.tmp, rctx.home]) fs.mkdirSync(d, { recursive: true })
    const runRepo = path.join(rctx.work, 'repo')
    fs.cpSync(repo, runRepo, { recursive: true })
    rctx.tools = { ...rctx.tools, corepack: standIn(path.join(rctx.cache, 'stand-in', 'corepack')) }
    const r = await runInstall(runRepo, runRepo, rctx, { tmp: rctx.tmp, timeoutMs: 30000 })
    const [seen] = logOf(runRepo)
    expect(r.status === 'ok' && seen, `the install ran (${r.status}${r.reason ? `: ${r.reason}` : ''})`)
    expect(seen?.argv.includes(`--store-dir=${path.join(rctx.cache, 'stores', 'pnpm', 'pnpm-run')}`), `pnpm gets the repo's own store, <cache>/stores/pnpm/<slug> (${seen?.argv.find((a) => a.startsWith('--store-dir'))})`)
    expect(seen?.xdg === pnpmRuntimeDir(rctx.tmp) && seen.xdg.startsWith(rctx.tmp + path.sep), `XDG_RUNTIME_DIR (pnpm 12's lock dir) is inside the repo's tmp dir (${seen?.xdg})`)
    expect(seen?.xdgMode === '700', `the lock dir is mode 0700, as pnpm requires before it uses it (${seen?.xdgMode})`)
    expect(seen?.xdgWritable === true, `the package manager can write its lock file there${HAS_SANDBOX ? ' under the install sandbox profile' : ''}`)
    expect(seen?.argv.includes('--ignore-scripts') && seen.argv.includes('--ignore-pnpmfile'), 'scripts stay off')
    expect(JSON.stringify(Object.keys(strippedEnv(rctx, rctx.tmp, { XDG_RUNTIME_DIR: 'x' })).sort()).includes('XDG_RUNTIME_DIR'), 'XDG_RUNTIME_DIR is an allowed install variable')
    // runInstall records the substitution in the install step, and prints a note
    const sRepo = path.join(rctx.work, 'repo-sub')
    write(sRepo, { 'package.json': '{"name":"p","packageManager":"pnpm@12.6.0"}', 'pnpm-lock.yaml': "lockfileVersion: '9.0'\n" })
    const logged = []
    const origLog = console.log
    console.log = (...a) => { logged.push(a.join(' ')) }
    let sr
    try { sr = await runInstall(sRepo, sRepo, rctx, { tmp: rctx.tmp, timeoutMs: 30000 }) } finally { console.log = origLog }
    const [sseen] = logOf(sRepo)
    expect(sr.status === 'ok' && JSON.stringify(sr.pmSubstituted) === '{"requested":"12.6.0","used":"12.15.0","reason":"pnpm-12-store-lock"}' && sseen?.argv[0] === 'pnpm@12.15.0', `pnpm@12.6.0: the install runs pnpm@12.15.0 and the step records pmSubstituted (${JSON.stringify(sr.pmSubstituted)}; ran ${sseen?.argv[0]})`)
    expect(logged.length === 1 && /pnpm 12\.6\.0 runs as pnpm 12\.15\.0 \(pnpm-12-store-lock/.test(logged[0]), `one note is printed (${logged.join(' | ')})`)
    const pRepo = path.join(rctx.work, 'repo-12-17')
    write(pRepo, { 'package.json': '{"name":"p","packageManager":"pnpm@12.17.0"}', 'pnpm-lock.yaml': "lockfileVersion: '9.0'\n" })
    const pr = await runInstall(pRepo, pRepo, rctx, { tmp: rctx.tmp, timeoutMs: 30000 })
    expect(pr.status === 'ok' && !('pmSubstituted' in pr) && logOf(pRepo)[0]?.argv[0] === 'pnpm', 'pnpm@12.17.0: runs unchanged, nothing recorded')
    if (HAS_SANDBOX) {
      // control: pnpm 12's default, /tmp, is not writable under the install profile — the failure the lock dir fixes
      const probe = path.join('/tmp', `dna-corpus-516-probe-${process.pid}`)
      const w = await runProcess(rctx.tools.node, ['-e', `require('fs').writeFileSync(${JSON.stringify(probe)}, 'x')`], { cwd: rctx.work, env: strippedEnv(rctx, rctx.tmp), timeoutMs: 20000, sandbox: rctx.profiles.install })
      expect(w.code !== 0 && !fs.existsSync(probe), `control: under the install profile /tmp is not writable (exit ${w.code})`)
      fs.rmSync(probe, { force: true })
    } else skip('the /tmp control')
  }

  // ── 2. bun ──────────────────────────────────────────────────────────────────────────────
  console.log('2. bun: with no bun, a bun repo is skipped-unsupported [bun-missing] (#604)')
  {
    const ctx = makeContext(path.join(TMP, 'cache-bun'), { bun: null })
    if (HAS_SANDBOX) ctx.sandbox = SANDBOX
    const bun = standIn(path.join(ctx.cache, 'stand-in', 'bun'))
    const lock = '#!/usr/bin/env bun\nbun-lockfile-format-v0\n'
    const kinds = {
      'bun.lock': { 'bun.lock': '{\n  "lockfileVersion": 1,\n  "packages": {}\n}\n' },
      'bun.lockb': { 'bun.lockb': lock },
      'packageManager bun': { 'package.json': '{"name":"b","packageManager":"bun@1.1.0"}', 'package-lock.json': '{"packages":{}}' },
      'bun.lock beside packageManager pnpm': { 'package.json': '{"name":"b","packageManager":"pnpm@9.1.0"}', 'bun.lock': '{}\n' },
    }
    for (const [kind, files] of Object.entries(kinds)) {
      const rctx = repoContext(ctx, `bun-${Object.keys(kinds).indexOf(kind)}`)
      for (const d of [rctx.work, rctx.tmp, rctx.home]) fs.mkdirSync(d, { recursive: true })
      const repo = path.join(rctx.work, 'repo')
      write(repo, { 'package.json': '{"name":"b","version":"1.0.0"}', ...files })
      const r = await runInstall(repo, repo, rctx, { tmp: rctx.tmp, timeoutMs: 30000 })
      expect(r.status === 'unsupported' && JSON.stringify(r.reasonIds) === '["bun-missing"]' && /^\[bun-missing\] /.test(r.reason) && logOf(repo).length === 0, `${kind}, no bun: unsupported [bun-missing], nothing run (${r.status}: ${r.reason})`)
    }
    expect(installCommand({ pm: 'bun', lockfile: 'bun.lock' }, { tools: { bun: null } }) === null, 'no bun: no bun install command')
    // a bun link an older runner left in <cache>/bin is removed; bun is never on a child's PATH
    const stale = path.join(TMP, 'cache-stale-bun')
    fs.mkdirSync(path.join(stale, 'bin'), { recursive: true })
    fs.symlinkSync(bun, path.join(stale, 'bin', 'bun'))
    const sc = makeContext(stale, { bun: null })
    expect(sc.tools.bun === null && !fs.existsSync(path.join(stale, 'bin', 'bun')) && !(() => { try { fs.lstatSync(path.join(stale, 'bin', 'bun')); return true } catch { return false } })(), 'no bun in the cache\'s bin, a stale link removed')
    const given = makeContext(path.join(TMP, 'cache-given-bun'), { bun })
    expect(given.tools.bun === fs.realpathSync(bun) && !fs.existsSync(path.join(given.bin, 'bun')), 'a bun handed in is kept by its real path, and still not linked into the cache\'s bin')
    // end to end: with --bun none the run lists it as skipped-unsupported, not install-failed, and is not a failure
    const src = path.join(TMP, 'bun-src')
    write(src, { 'package.json': '{"name":"b"}', 'bun.lock': '{}\n', 'src/app.css': '.a{}\n' }) // generic-ok: fixture path
    const noop = path.join(TMP, 'noop-dna-bun.mjs'); fs.writeFileSync(noop, "if (process.argv.includes('check')) process.stdout.write('{}')\n")
    const list = path.join(TMP, 'bun-corpus.json'); fs.writeFileSync(list, JSON.stringify({ repos: [{ slug: 'bunrepo', path: src }] }))
    const cache = path.join(TMP, 'cache-bun-cli')
    const run = spawnSync(process.execPath, [path.join(HERE, 'corpus', 'run.mjs'), '--corpus', list, '--cache', cache, '--dna', noop, '--label', 'b', '--bun', 'none', ...(HAS_SANDBOX ? [] : ['--no-sandbox'])], { encoding: 'utf8', timeout: 120000 })
    const snap = (() => { try { return JSON.parse(fs.readFileSync(path.join(cache, 'snapshots', 'b', 'bunrepo.json'), 'utf8')) } catch { return null } })()
    expect(run.status === 0 && snap?.status === 'skipped-unsupported' && /\[bun-missing\]/.test(snap.reason) && /skipped-unsupported: 1/.test(run.stdout) && !/install-failed/.test(run.stdout), `the run: skipped-unsupported, counted apart from install-failed, exit 0 (${run.status}; ${snap?.status}: ${snap?.reason})`)

    // #606 — the bun fence (stubs only: no real bun is needed or run)
    // (a) no automatic lookup: a bun on the runner's own PATH is never picked up
    const pathBefore = process.env.PATH
    process.env.PATH = `${path.dirname(bun)}${path.delimiter}${pathBefore}`
    let auto
    try { auto = makeContext(path.join(TMP, 'cache-bun-path')) } finally { process.env.PATH = pathBefore }
    expect(auto.tools.bun === null, `#606: a bun on the runner's PATH is not picked up (tools.bun ${auto.tools.bun})`)
    // (b) #623: the fence is lifted — --bun <path> alone parses; --bun-unreviewed is refused, named
    const gone = (() => { try { parseArgs(['--bun', bun, '--bun-unreviewed']); return null } catch (e) { return e.message } })()
    expect(gone === BUN_UNREVIEWED_GONE && /removed in #623/.test(gone), `#623: --bun-unreviewed is refused with a clear message (${gone})`)
    const lone = (() => { try { parseArgs(['--bun-unreviewed']); return null } catch (e) { return e.message } })()
    expect(lone === BUN_UNREVIEWED_GONE, '#623: --bun-unreviewed alone is refused the same way')
    expect(parseArgs(['--bun', bun]).bun === path.resolve(bun) && !('bunUnreviewed' in parseArgs(['--bun', bun])), '#623: --bun <path> alone parses')
    expect(parseArgs(['--bun', 'none']).bun === null && parseArgs([]).bun === undefined, '#606: --bun none and no --bun still parse (no bun)')
    // (c) end to end: a bun that is not the pinned one is refused before the run makes anything (no
    // cache, no snapshot), and it never installs (the stand-in prints no version)
    const fenced = path.join(TMP, 'cache-bun-fenced')
    const fr = spawnSync(process.execPath, [path.join(HERE, 'corpus', 'run.mjs'), '--corpus', list, '--cache', fenced, '--dna', noop, '--label', 'f', '--bun', bun, ...(HAS_SANDBOX ? [] : ['--no-sandbox'])], { encoding: 'utf8', timeout: 60000 })
    expect(fr.status === 1 && /\[bun-version\] /.test(fr.stderr) && !fs.existsSync(fenced) && logOf(src).length === 0, `#623: the run with a bun that is not the pinned one exits 1 [bun-version], makes nothing, installs nothing (exit ${fr.status}: ${fr.stderr.split('\n')[0]})`)
  }

  // ── 3. submodules ───────────────────────────────────────────────────────────────────────
  console.log('3. submodules: fetched at the recorded commit; file://, ssh, git@ and update=! refused')
  {
    // (the list below includes relative urls with a newline, space, tab, NUL or DEL in them)
    for (const u of ['file:///x/y.git', 'ssh://git@example.invalid/x.git', 'git@example.invalid:x.git', 'git://example.invalid/x.git', '/abs/path', 'https://user:pw@example.invalid/x.git', 'http://example.invalid/x.git', 'ext::sh -c touch% /tmp/x', '../x\n../y', '../x y', '../x\t', './a\u0000b', '../x\u007f', '']) expect(submoduleUrlProblem(u) !== null, `submodule url ${JSON.stringify(u)}: refused`)
    for (const u of ['https://github.com/a/b.git', '../b.git', './b']) expect(submoduleUrlProblem(u) === null, `submodule url ${u}: allowed`)
    expect(submoduleUrlProblem('file:///x/y.git', { allowFile: true }) === null, 'file:// is allowed only through the test-only hook')
    const upd = submoduleProblems([['submodule.a.url', 'https://github.com/a/b.git'], ['submodule.a.update', '!touch /tmp/x'], ['submodule.b.update', 'checkout']])
    expect(upd.length === 1 && upd[0].id === 'submodule-update', `update = !command refused, checkout allowed (${upd.map((x) => x.why).join('; ')})`)

    // fixtures: a submodule repo, and a superproject that records it at a commit
    const sub = path.join(TMP, 'sub-src')
    write(sub, { 'tailwind.config.js': 'module.exports = { theme: {} }\n', 'sub.txt': 'from the submodule\n' }) // generic-ok: fixture
    plainGit(['init', '-q'], sub); plainGit(['config', 'maintenance.auto', 'false'], sub); plainGit(['config', 'gc.auto', '0'], sub); plainGit(['add', '.'], sub); plainGit(['commit', '-qm', 'sub'], sub)
    const subSha = plainGit(['rev-parse', 'HEAD'], sub).stdout.trim()
    const sup = path.join(TMP, 'super-src')
    write(sup, { 'README.md': 'super\n' })
    plainGit(['init', '-q'], sup); plainGit(['config', 'maintenance.auto', 'false'], sup); plainGit(['config', 'gc.auto', '0'], sup)
    const added = plainGit(['submodule', 'add', '-q', `file://${sub}`, 'lib/sub'], sup)
    plainGit(['commit', '-qam', 'super'], sup)
    const supSha = plainGit(['rev-parse', 'HEAD'], sup).stdout.trim()
    expect(added.status === 0 && /^[0-9a-f]{40}$/.test(supSha), `fixture: a superproject with a submodule (${added.stderr.trim() || 'ok'})`)

    const noop = path.join(TMP, 'noop-dna.mjs')
    fs.writeFileSync(noop, 'process.exit(0)\n')
    const cache = path.join(TMP, 'cache-sub')
    const ctx = makeContext(cache, { dna: noop, timeoutMs: 30000, installTimeoutMs: 60000 })
    if (HAS_SANDBOX) ctx.sandbox = SANDBOX
    const s1 = await runEntry({ slug: 'sup', url: sup, sha: supSha, subdir: '.', category: 'fixture', stack: null }, { ...ctx, unsafeLocalGit: true, keep: true })
    const kept = path.join(cache, 'work', 'sup', 'repo', 'lib', 'sub', 'sub.txt')
    expect(s1.steps.submodules?.ok === true && JSON.stringify(s1.steps.submodules.fetched) === '["lib/sub"]' && fs.existsSync(kept), `the submodule is fetched (${JSON.stringify(s1.steps.submodules)}, status ${s1.status}${s1.reason ? `: ${s1.reason}` : ''})`)
    const at = spawnSync(GIT, ['-C', path.join(cache, 'work', 'sup', 'repo', 'lib', 'sub'), 'rev-parse', 'HEAD'], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: TMP, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' } }).stdout.trim()
    expect(at === subSha, `at the commit the pinned sha records (${at.slice(0, 12)} = ${subSha.slice(0, 12)})`)
    expect(s1.status === 'ok' && s1.screen?.screened?.includes('lib/sub/tailwind.config.js'), `the run goes on, and the screen reads the submodule's config (${s1.screen?.screened?.join(', ')})`) // generic-ok: fixture path
    // the same checkout without the test hook: its file:// url is refused, nothing fetched
    const repo2 = path.join(cache, 'work', 'sup', 'repo')
    fs.rmSync(path.join(repo2, 'lib', 'sub'), { recursive: true, force: true }); fs.mkdirSync(path.join(repo2, 'lib', 'sub'))
    const rctx = repoContext(ctx, 'sup')
    const f2 = await fetchSubmodules(repo2, rctx, { timeoutMs: 30000 })
    expect(f2.ok === false && f2.unsafe?.[0]?.id === 'submodule-url' && fs.readdirSync(path.join(repo2, 'lib', 'sub')).length === 0, `a file:// submodule url without the test hook: refused, nothing fetched (${f2.unsafe?.[0]?.why})`)
    for (const d of ['work', 'home']) fs.rmSync(path.join(cache, d, 'sup'), { recursive: true, force: true })

    // a superproject whose submodule url is ssh / git@: skipped-unsafe, no fetch attempted
    for (const [slug, url] of [['ssh', 'ssh://git@example.invalid/x.git'], ['scp', 'git@example.invalid:x.git']]) {
      const src = path.join(TMP, `super-${slug}`)
      write(src, { 'README.md': 'x\n', '.gitmodules': `[submodule "x"]\n\tpath = lib/x\n\turl = ${url}\n` })
      plainGit(['init', '-q'], src); plainGit(['config', 'maintenance.auto', 'false'], src); plainGit(['config', 'gc.auto', '0'], src); plainGit(['add', '.'], src)
      plainGit(['update-index', '--add', '--cacheinfo', `160000,${subSha},lib/x`], src)
      plainGit(['commit', '-qm', 'x'], src)
      const sha = plainGit(['rev-parse', 'HEAD'], src).stdout.trim()
      const snap = await runEntry({ slug: `sub-${slug}`, url: src, sha, subdir: '.', category: 'fixture', stack: null }, { ...ctx, unsafeLocalGit: true })
      expect(snap.status === 'skipped-unsafe' && /submodule-url/.test(snap.reason) && snap.steps.submodules?.ok === false && !snap.steps.install, `a ${url} submodule: skipped-unsafe [submodule-url], nothing installed or run (${snap.reason})`)
    }
    // a repo with no .gitmodules: no submodules step at all (its snapshot is unchanged)
    const plain = path.join(TMP, 'plain-src')
    write(plain, { 'README.md': 'x\n' })
    plainGit(['init', '-q'], plain); plainGit(['config', 'maintenance.auto', 'false'], plain); plainGit(['config', 'gc.auto', '0'], plain); plainGit(['add', '.'], plain); plainGit(['commit', '-qm', 'x'], plain)
    const ps = await runEntry({ slug: 'plain', url: plain, sha: plainGit(['rev-parse', 'HEAD'], plain).stdout.trim(), subdir: '.', category: 'fixture', stack: null }, { ...ctx, unsafeLocalGit: true })
    expect(ps.steps.clone?.ok === true && !('submodules' in ps.steps) && !('submodulesMs' in ps.timing), 'a repo without .gitmodules: no submodules step in its snapshot')
  }

  // ── 4. named reasons ────────────────────────────────────────────────────────────────────
  console.log('4. every install-failed reason is named')
  {
    const ctx = makeContext(path.join(TMP, 'cache-named'))
    const tmp = path.join(ctx.tmpRoot, 'n'); fs.mkdirSync(tmp, { recursive: true })
    const cases = {
      'git-dependency': { 'package.json': '{"name":"g"}', 'package-lock.json': '{"packages":{"node_modules/x":{"resolved":"git+ssh://git@github.com/a/b.git#abc"}}}' },
      'non-registry-host': { 'package.json': '{"name":"c","dependencies":{"xlsx":"https://cdn.sheetjs.com/xlsx-0.20.2/xlsx-0.20.2.tgz"}}', 'package-lock.json': '{"packages":{"node_modules/xlsx":{"resolved":"https://cdn.sheetjs.com/xlsx-0.20.2/xlsx-0.20.2.tgz"}}}' },
      // #604: a workspace script is stripped now; one whose package.json cannot be rewritten (its
      // directory read-only, below) still refuses
      'workspace-lifecycle-script': { 'package.json': '{"name":"w","workspaces":["apps/*"]}', 'package-lock.json': '{"packages":{}}', 'apps/v4/package.json': '{"name":"v4","scripts":{"postinstall":"node x.js"}}' },
      'install-error': { '.npmrc': 'offline=true\n', 'package.json': '{"name":"e","version":"1.0.0","dependencies":{"dna-corpus-516-missing":"1.0.0"}}', 'package-lock.json': JSON.stringify({ name: 'e', version: '1.0.0', lockfileVersion: 3, requires: true, packages: { '': { name: 'e', version: '1.0.0', dependencies: { 'dna-corpus-516-missing': '1.0.0' } }, 'node_modules/dna-corpus-516-missing': { version: '1.0.0', resolved: 'https://registry.npmjs.org/dna-corpus-516-missing/-/dna-corpus-516-missing-1.0.0.tgz', integrity: 'sha512-AAAA' } } }) },
    }
    for (const [id, files] of Object.entries(cases)) {
      const repo = path.join(TMP, `named-${id}`)
      write(repo, files)
      if (id === 'workspace-lifecycle-script') fs.chmodSync(path.join(repo, 'apps', 'v4'), 0o555)
      const r = await runInstall(repo, repo, ctx, { tmp, timeoutMs: 60000 })
      expect(r.status === 'failed' && r.reasonIds?.includes(id) && r.reason.includes(`[${id}]`), `${id}: install-failed, named (${String(r.reason).slice(0, 160)})`)
      expect(r.reasonIds.every((x) => Object.hasOwn(INSTALL_FAILURE_IDS, x)) && JSON.stringify(reasonIdsOf(r.reason)) === JSON.stringify(r.reasonIds), `${id}: every id is a listed one, and the reason string names the same ids`)
    }
    const ws = await runInstall(path.join(TMP, 'named-workspace-lifecycle-script'), path.join(TMP, 'named-workspace-lifecycle-script'), ctx, { tmp, timeoutMs: 60000 })
    expect(/^refused: \[workspace-lifecycle-script\] workspace package apps\/v4 declares postinstall/.test(ws.reason) && ws.strippedScripts?.[0]?.notWritten === true, `a refusal reads "refused: [id] why"; the strip that could not be written is recorded (${ws.reason})`)
    fs.chmodSync(path.join(TMP, 'named-workspace-lifecycle-script', 'apps', 'v4'), 0o755)
    const readme = fs.readFileSync(path.join(HERE, 'corpus', 'README.md'), 'utf8')
    const missing = Object.keys(INSTALL_FAILURE_IDS).filter((id) => !readme.includes(`\`${id}\``))
    expect(missing.length === 0, `the README names every install-failed id (missing: ${missing.join(', ') || 'none'})`)
  }

  // ── 5. the second screen and links out of the repo ──────────────────────────────────────
  console.log('5. the second screen never reads through a link that leaves the repo')
  {
    const out = path.join(TMP, 'outside')
    write(out, {
      'code/index.js': "require('child_process') // SECRET-OUTSIDE\n",
      'pkgdir/sub/package.json': '{"main":"main.js"}',
      'pkgdir/sub/main.js': '// SECRET-OUTSIDE\n',
      'css/x.css': '@config "./evil.js";\n',
      'evilpkg/package.json': '{"name":"evilpkg","main":"index.js"}',
      'evilpkg/index.js': '// SECRET-OUTSIDE\n',
      'tokens/tailwind.config.js': '// SECRET-OUTSIDE\n', // generic-ok: fixture
    })
    const repo = path.join(TMP, 'screen-repo')
    write(repo, {
      'package.json': '{"name":"s"}',
      'tailwind.config.js': "require('./linked/index.js'); require('./linkdir/sub'); require('evilpkg'); require('aboveonly'); module.exports = {}\n", // generic-ok: fixture
      'src/app.css': '@import "../cssout/x.css";\n', // generic-ok: fixture
      'ds-lint.config.json': '{"tokenSources":["tokens-link/tailwind.config.js"]}', // generic-ok: fixture
    })
    // links the install could have made after the tree walk
    fs.symlinkSync(path.join(out, 'code'), path.join(repo, 'linked'))
    fs.symlinkSync(path.join(out, 'pkgdir'), path.join(repo, 'linkdir'))
    fs.symlinkSync(path.join(out, 'css'), path.join(repo, 'cssout'))
    fs.symlinkSync(path.join(out, 'tokens'), path.join(repo, 'tokens-link'))
    fs.mkdirSync(path.join(repo, 'node_modules'))
    fs.symlinkSync(path.join(out, 'evilpkg'), path.join(repo, 'node_modules', 'evilpkg'))
    // a package only in a node_modules ABOVE the repo: Node's resolver would search up to it
    write(path.join(TMP, 'node_modules', 'aboveonly'), { 'package.json': '{"name":"aboveonly","main":"index.js"}', 'index.js': '// SECRET-OUTSIDE\n' })

    const realRoot = fs.realpathSync(repo)
    const under = (r) => { const x = path.relative(realRoot, r); return x === '' || (!x.startsWith('..') && !path.isAbsolute(x)) }
    const realOf = (p) => { try { return orig.realpathSync.call(fs, p) } catch { return path.resolve(String(p)) } }
    // a read, listing or stat must land inside the repo; a realpath (it reads link targets
    // only) must start from a path inside the repo — Node's resolver calls fs.realpathSync on
    // each file it finds, so a search above the repo shows up here
    const inside = (m, p) => (m === 'realpathSync' ? under(path.resolve(String(p))) : under(realOf(p)))
    const reads = []
    const orig = { realpathSync: fs.realpathSync }
    for (const m of ['readFileSync', 'readdirSync', 'openSync', 'opendirSync', 'statSync', 'realpathSync']) {
      orig[m] = fs[m]
      fs[m] = function (p, ...rest) { if (typeof p === 'string' || p instanceof URL) reads.push([m, String(p)]); return orig[m].call(this, p, ...rest) }
    }
    let res
    try { res = screenRepo(repo, repo, { resolveBare: true }) } finally { for (const [m, f] of Object.entries(orig)) fs[m] = f }
    const leaks = reads.filter(([m, p]) => !inside(m, p)).map(([m, p]) => `${m} ${path.relative(TMP, p)}`)
    expect(leaks.length === 0, `no file or directory outside the repo is read, listed or stat'ed through a link (${leaks.join(', ') || 'none'})`)
    const ids = res.findings.filter((f) => f.id === 'link-outside-repo').map((f) => f.file)
    expect(ids.length >= 4 && res.safe === false, `each link out is a link-outside-repo finding, so the repo is skipped-unsafe (${res.findings.map((f) => `${f.file} ${f.id}`).join('; ')})`)
    expect(!JSON.stringify(res).includes('SECRET-OUTSIDE'), 'nothing from outside appears in the result')
    // tokenSources: the directory checked is the one expandGlobs lists (its base ends before
    // the first segment with a `*`), so `a/[b]/*…` where `a/[b]` leads out is never listed
    const gl = path.join(TMP, 'screen-glob')
    write(gl, { 'package.json': '{"name":"g"}', 'ds-lint.config.json': '{"tokenSources":["a/[b]/*tailwind.config.js"]}' }) // generic-ok: fixture
    fs.mkdirSync(path.join(gl, 'a'))
    fs.symlinkSync(path.join(out, 'tokens'), path.join(gl, 'a', '[b]'))
    const glReads = []
    const gReal = fs.realpathSync(gl)
    const origReaddir = fs.readdirSync
    fs.readdirSync = function (p, ...rest) { glReads.push(String(p)); return origReaddir.call(this, p, ...rest) }
    let glRes
    try { glRes = screenRepo(gl, gl, { resolveBare: true }) } finally { fs.readdirSync = origReaddir }
    const glLeaks = glReads.filter((p) => { let r; try { r = fs.realpathSync(p) } catch { r = p } return path.relative(gReal, r).startsWith('..') })
    expect(glLeaks.length === 0 && glRes.findings.some((f) => f.id === 'link-outside-repo'), `tokenSources a/[b]/*: the outside directory is not listed, a link-outside-repo finding (${glLeaks.map((p) => path.relative(TMP, p)).join(', ') || 'none listed'}; ${glRes.findings.map((f) => f.id).join(', ')})`)
    // a link that stays inside the repo is still followed and read
    const ok = path.join(TMP, 'screen-ok')
    write(ok, { 'package.json': '{"name":"o"}', 'lib/real/index.js': 'module.exports = 1\n', 'tailwind.config.js': "require('./alias/index.js'); module.exports = {}\n" }) // generic-ok: fixture
    fs.symlinkSync(path.join(ok, 'lib', 'real'), path.join(ok, 'alias'))
    const okRes = screenRepo(ok, ok, { resolveBare: true })
    expect(okRes.safe && okRes.screened.includes('alias/index.js'), `a link inside the repo is still read (${okRes.findings.map((f) => f.id).join(', ') || 'no findings'}; screened ${okRes.screened.join(', ')})`)
  }
} finally {
  fs.rmSync(TMP, { recursive: true, force: true })
}

console.log(failures ? `\n✗ corpus-installs: ${failures} failure(s)\n` : '\n✓ corpus-installs: all checks passed\n')
process.exit(failures ? 1 : 0)
