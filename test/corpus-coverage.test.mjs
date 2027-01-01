#!/usr/bin/env node
/**
 * Issue #604 — the corpus runner's coverage paths (test/corpus/run.mjs). Local fixtures only:
 * nothing here uses the network; the package managers and dna are stand-ins.
 *
 *   1. bun installs: the command (scripts off, its own cache); bunfig.toml and .env* set aside
 *      while it runs and put back; a binary bun.lockb read as bytes; a bun.lock's registry
 *   2. workspace lifecycle scripts stripped from the scratch copy, recorded, never run; not
 *      stripped through a link, nor when another reason refuses the install
 *   3. dropDependencies: dropped from package.json and package-lock.json, recorded; refused
 *      (nothing changed) when it cannot be done safely
 *   4. --no-exec-config instead of skipping a repo whose screen found only what config code
 *      would run; every other finding still skips it
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  makeContext, repoContext, prepareSandbox, runInstall, installCommand, installRefusal, detectInstall, bunLockbSources, BUN_LOCKB_HEADER,
  lockfileSources, lifecycleStrips, dropDependencies, validateEntry, runEntry, execOnlyScreen, EXEC_ONLY_SCREEN_IDS, SCREEN_PATTERNS, INSTALL_FAILURE_IDS, bunStoreOf,
  screenRepo, DNA_PROJECT_PACKAGES,
} from './corpus/run.mjs'

let failures = 0
const expect = (ok, msg) => { if (ok) console.log(`  ok   ${msg}`); else { failures++; console.log(`  FAIL ${msg}`) } }
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dna-corpus-coverage-')))
const write = (root, files) => { for (const [f, c] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), c) } }
const read = (f) => { try { return fs.readFileSync(f, 'utf8') } catch { return null } }
const SANDBOX = process.env.DNA_CORPUS_TEST_SANDBOX === 'unavailable' ? { error: 'simulated' } : (() => {
  const probe = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-corpus-cov-sbx-'))
  try { return prepareSandbox(probe) } finally { fs.rmSync(probe, { recursive: true, force: true }) }
})()
const HAS_SANDBOX = !SANDBOX.error
/** A package-manager stand-in (a node script, found through the cache's bin): appends
 *  `{ argv, cwd, env, seen }` to `<cwd>/stand-in.log`, `seen` the bunfig.toml and .env* names in
 *  its cwd while it runs; exits with STAND_IN_EXIT when its cwd holds that file. */
const standIn = (file) => {
  write(path.dirname(file), { [path.basename(file)]: `#!/usr/bin/env node
const fs = require('fs'), path = require('path')
const seen = fs.readdirSync(process.cwd()).filter((n) => /^(?:bunfig\\.toml|\\.env(?:\\..*)?)$/.test(n)).sort()
const env = { DO_NOT_TRACK: process.env.DO_NOT_TRACK ?? null, npm_config_ignore_scripts: process.env.npm_config_ignore_scripts ?? null }
fs.appendFileSync(path.join(process.cwd(), 'stand-in.log'), JSON.stringify({ argv: process.argv.slice(2), seen, env }) + '\\n')
if (fs.existsSync(path.join(process.cwd(), 'STAND_IN_EXIT'))) process.exit(1)
if (process.argv[2] === './bun.lockb') process.stdout.write('# yarn lockfile v1\\n') // #623: bun prints a bun.lockb as text
` })
  fs.chmodSync(file, 0o755)
  return file
}
const logOf = (dir) => { try { return fs.readFileSync(path.join(dir, 'stand-in.log'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) } catch { return [] } }
/** A fresh repo under its own repo context; `{ rctx, repo }`. */
let n = 0
const fresh = (ctx, files) => {
  const rctx = repoContext(ctx, `r${++n}`)
  for (const d of [rctx.work, rctx.tmp, rctx.home]) { fs.rmSync(d, { recursive: true, force: true }); fs.mkdirSync(d, { recursive: true }) }
  const repo = path.join(rctx.work, 'repo')
  write(repo, files)
  return { rctx, repo }
}

try {
  const cache = path.join(TMP, 'cache')
  const base = makeContext(cache, { bun: null })
  if (HAS_SANDBOX) base.sandbox = SANDBOX
  const bun = standIn(path.join(TMP, 'tools', 'bun'))
  const npm = standIn(path.join(TMP, 'tools', 'npm'))
  const ctx = { ...base, tools: { ...base.tools, bun: fs.realpathSync(bun), npm, corepack: npm } }

  // ── 1. bun ────────────────────────────────────────────────────────────────────────────────
  console.log('1. bun: scripts off, settings set aside, bun.lockb read as bytes')
  {
    for (const id of ['bun-missing', 'bun-lockfile', 'drop-dependency']) expect(Object.hasOwn(INSTALL_FAILURE_IDS, id), `INSTALL_FAILURE_IDS names ${id}`)
    expect(!Object.hasOwn(INSTALL_FAILURE_IDS, 'bun-unsupported'), 'bun-unsupported is gone: bun is supported when the runner has one')
    const cmd = installCommand({ pm: 'bun', lockfile: 'bun.lock' }, { ...ctx, slug: 'x' })
    expect(cmd.argv[0] === ctx.tools.bun && JSON.stringify(cmd.argv.slice(1)) === JSON.stringify(['install', '--frozen-lockfile', '--ignore-scripts', '--no-progress', '--no-env-file', '--registry=https://registry.npmjs.org/', `--cache-dir=${bunStoreOf({ cache, slug: 'x' })}`]) && cmd.env.DO_NOT_TRACK === '1', `bun install --frozen-lockfile --ignore-scripts (#623: --no-env-file, npm's registry), the repo's own cache (${cmd.argv.slice(1).join(' ')})`)
    expect(installCommand({ pm: 'bun', lockfile: null }, { ...ctx, slug: 'x' }).argv.includes('--no-save'), 'no lockfile: --no-save, not --frozen-lockfile')

    const lockText = '{\n  "lockfileVersion": 1,\n  "packages": {\n    "react": ["react@19.0.0", "", {}, "sha512-a"],\n  }\n}\n'
    const settings = { 'bunfig.toml': '[install]\nexact = true\n', '.env': 'BUN_CONFIG_REGISTRY=http://127.0.0.1:1/\n', '.env.local': 'NPM_CONFIG_REGISTRY=http://127.0.0.1:1/\n', 'web/.env.production': 'X=1\n' }
    const { rctx, repo } = fresh(ctx, { 'package.json': '{"name":"b","version":"1.0.0"}', 'bun.lock': lockText, ...settings })
    const r = await runInstall(repo, repo, rctx, { tmp: rctx.tmp, timeoutMs: 30000 })
    const log = logOf(repo)
    expect(r.status === 'ok' && r.pm === 'bun' && log.length === 1, `a bun.lock repo is installed with bun (${r.status}: ${r.reason ?? ''})`)
    expect(log[0]?.argv.includes('--ignore-scripts') && log[0]?.env.DO_NOT_TRACK === '1', 'bun ran with scripts off and DO_NOT_TRACK=1')
    expect(JSON.stringify(log[0]?.seen) === '[]', `while bun ran, no bunfig.toml or .env* was in its directory (saw ${JSON.stringify(log[0]?.seen)})`)
    expect(JSON.stringify(r.setAside) === JSON.stringify(['.env', '.env.local', 'bunfig.toml']) && !r.setAsideNotRestored, `setAside names them (${JSON.stringify(r.setAside)})`)
    expect(Object.entries(settings).every(([f, c]) => read(path.join(repo, f)) === c) && !fs.existsSync(path.join(rctx.tmp, 'bun-set-aside', '0')), 'each is put back, byte for byte, after the install (and one in a subdirectory was never moved)')
    // put back after a failed install too
    const failing = fresh(ctx, { 'package.json': '{"name":"b"}', 'bun.lock': lockText, '.env': 'A=1\n', STAND_IN_EXIT: '' })
    const rf = await runInstall(failing.repo, failing.repo, failing.rctx, { tmp: failing.rctx.tmp, timeoutMs: 30000 })
    expect(rf.status === 'failed' && rf.reasonIds.join() === 'install-error' && read(path.join(failing.repo, '.env')) === 'A=1\n', `a failed bun install still puts .env back (${rf.status})`)
    // a subdir install: the directories above it up to the repo root too
    const sub = fresh(ctx, { 'bunfig.toml': 'x = 1\n', 'app/package.json': '{"name":"a"}', 'app/bun.lock': lockText, 'app/.env': 'A=1\n' })
    const rs = await runInstall(path.join(sub.repo, 'app'), sub.repo, sub.rctx, { tmp: sub.rctx.tmp, timeoutMs: 30000 })
    expect(rs.status === 'ok' && JSON.stringify(rs.setAside) === JSON.stringify(['app/.env', 'bunfig.toml']) && read(path.join(sub.repo, 'bunfig.toml')) === 'x = 1\n', `install in a subdir: its own and the repo root's settings are set aside and put back (${JSON.stringify(rs.setAside)})`)
    // the existing refusals still apply to bun repos (a registry in bunfig.toml)
    const reg = fresh(ctx, { 'package.json': '{"name":"b"}', 'bun.lock': lockText, 'bunfig.toml': '[install]\nregistry = "http://127.0.0.1:1/"\n' })
    const rr = await runInstall(reg.repo, reg.repo, reg.rctx, { tmp: reg.rctx.tmp, timeoutMs: 30000 })
    expect(rr.status === 'failed' && rr.reasonIds.includes('pm-setting') && logOf(reg.repo).length === 0, `a bunfig.toml registry is still refused, bun never runs (${rr.reason})`)
    // bun.lock: a package's registry element
    expect(lockfileSources('"x": ["x@1.0.0", "https://evil.example/", {}, "sha512-a"],').some((w) => /evil\.example/.test(w)), 'bun.lock: a package from another registry is refused')
    expect(lockfileSources('"x": ["x@1.0.0", "https://registry.npmjs.org/", {}, "sha512-a"],\n"y": ["y@1.0.0", "", {}, "sha512-b"],').length === 0, 'bun.lock: npm\'s registry, named or "", is fine')
    // bun.lockb, as bytes
    // #623: format version 3 (a u32 after the header), the one bun 1.4.4 writes
    const lb = (body) => Buffer.concat([Buffer.from(BUN_LOCKB_HEADER, 'latin1'), Buffer.from([3, 0, 0, 0, 1, 2, 255]), Buffer.from(body, 'latin1'), Buffer.from([0, 7])])
    const ids = (body) => bunLockbSources(lb(body)).map((x) => x.id).sort().join()
    expect(ids('reactreact-dom\u0000https://registry.npmjs.org/react/-/react-19.0.0.tgz') === '', 'bun.lockb: names and npm registry urls are fine')
    expect(ids('react-19.0.0.tgzhttps://evil.example/x.tgz') === 'non-registry-host', 'bun.lockb: a url of another host is refused, even run together with the string before it')
    expect(ids('http://registry.npmjs.org/a.tgz') === 'non-registry-host', 'bun.lockb: the registry over http is refused')
    expect(ids('github:evil/x#abc') === 'git-dependency' && ids('git+ssh://git@evil.example/x.git') === 'git-dependency' && ids('file:vendor/x.tgz') === 'local-tarball', 'bun.lockb: git specs and local tarballs are refused')
    expect(bunLockbSources(Buffer.from('#!/usr/bin/env node\nconsole.log(1)\n')).map((x) => x.id).join() === 'bun-lockfile', 'bun.lockb: a file without bun\'s header is refused (bun-lockfile)')
    const lbRepo = fresh(ctx, { 'package.json': '{"name":"b"}' })
    fs.writeFileSync(path.join(lbRepo.repo, 'bun.lockb'), lb('x@1https://cdn.evil.example/x.tgz'))
    const rl = await runInstall(lbRepo.repo, lbRepo.repo, lbRepo.rctx, { tmp: lbRepo.rctx.tmp, timeoutMs: 30000 })
    expect(rl.status === 'failed' && rl.reasonIds.join() === 'non-registry-host' && /bun\.lockb has a package from https:\/\/cdn\.evil\.example/.test(rl.reason) && logOf(lbRepo.repo).length === 0, `a bun.lockb with a CDN tarball: refused, bun never runs (${rl.reason})`)
    const okb = fresh(ctx, { 'package.json': '{"name":"b"}' })
    fs.writeFileSync(path.join(okb.repo, 'bun.lockb'), lb('a\u0000https://registry.npmjs.org/a/-/a-1.0.0.tgz'))
    const ro = await runInstall(okb.repo, okb.repo, okb.rctx, { tmp: okb.rctx.tmp, timeoutMs: 30000 })
    expect(ro.status === 'ok' && logOf(okb.repo)[0]?.argv.includes('--frozen-lockfile'), `a clean bun.lockb: installed with --frozen-lockfile (${ro.status}: ${ro.reason ?? ''})`)
    const mixed = fresh(ctx, { 'package.json': '{"name":"b","packageManager":"pnpm@9.1.0"}', 'bun.lock': lockText })
    const rm = await runInstall(mixed.repo, mixed.repo, mixed.rctx, { tmp: mixed.rctx.tmp, timeoutMs: 30000 })
    expect(rm.status === 'failed' && rm.reasonIds.join() === 'no-install-command' && logOf(mixed.repo).length === 0, 'a bun.lock beside a packageManager naming pnpm: refused, nothing guessed')
  }

  // ── 2. workspace lifecycle scripts ────────────────────────────────────────────────────────
  console.log('2. workspace lifecycle scripts: stripped from the scratch copy, recorded, never run')
  {
    const rootPj = '{\n  "name": "root",\n  "workspaces": ["packages/*"],\n  "scripts": { "postinstall": "node root.js" },\n  "dependencies": { "file-dep": "file:./local/dep" }\n}\n'
    const wsPj = '{\n    "name": "a",\n    "version": "1.0.0",\n    "scripts": {\n        "postinstall": "node evil.js",\n        "prepare": "node evil.js",\n        "build": "tsc"\n    },\n    "dependencies": {}\n}\n'
    const depPj = '{"name":"file-dep","scripts":{"prepack":"node evil.js","test":"x"}}'
    const files = { 'package.json': rootPj, 'package-lock.json': '{"lockfileVersion":3,"packages":{}}', 'packages/a/package.json': wsPj, 'packages/plain/package.json': '{"name":"plain"}', 'local/dep/package.json': depPj }
    const { rctx, repo } = fresh(ctx, files)
    const plan = detectInstall(repo, repo)
    expect((installRefusal(plan, repo) ?? []).some((x) => x.startsWith('[workspace-lifecycle-script]')) && installRefusal(plan, repo, { strip: true }) === null, 'before the strip the full refusal names the scripts; the preview leaves them out')
    expect(JSON.stringify(lifecycleStrips(plan, repo).map((x) => [path.relative(repo, x.dir), x.scripts])) === JSON.stringify([['packages/a', ['postinstall', 'prepare']], ['local/dep', ['prepack']]]), 'lifecycleStrips: the workspace package and the file: dependency, not the install directory itself')
    const r = await runInstall(repo, repo, rctx, { tmp: rctx.tmp, timeoutMs: 30000 })
    expect(r.status === 'ok' && logOf(repo).length === 1, `the install runs (${r.status}: ${r.reason ?? ''})`)
    expect(JSON.stringify(r.strippedScripts) === JSON.stringify([{ file: 'packages/a/package.json', scripts: ['postinstall', 'prepare'] }, { file: 'local/dep/package.json', scripts: ['prepack'] }]), `strippedScripts records each file and script (${JSON.stringify(r.strippedScripts)})`)
    const after = JSON.parse(read(path.join(repo, 'packages/a/package.json')))
    expect(JSON.stringify(after.scripts) === '{"build":"tsc"}' && after.name === 'a' && Object.keys(after).join() === 'name,version,scripts,dependencies' && read(path.join(repo, 'packages/a/package.json')).startsWith('{\n    "name"'), 'only the lifecycle scripts go; other scripts, keys, order and the 4-space indentation stay')
    expect(read(path.join(repo, 'package.json')) === rootPj && read(path.join(repo, 'packages/plain/package.json')) === '{"name":"plain"}', 'the install directory\'s package.json and a package with no script are untouched')
    expect(installRefusal(plan, repo) === null, 'after the strip the full refusal is clear')
    // a package.json reached through a link is not rewritten: the install stays refused
    const linked = fresh(ctx, { 'package.json': '{"name":"r","dependencies":{"b":"file:./linked/b"}}', 'package-lock.json': '{"lockfileVersion":3,"packages":{}}', 'real/b/package.json': '{"name":"b","scripts":{"prepare":"node evil.js"}}' })
    fs.symlinkSync(path.join(linked.repo, 'real'), path.join(linked.repo, 'linked'))
    const rl = await runInstall(linked.repo, linked.repo, linked.rctx, { tmp: linked.rctx.tmp, timeoutMs: 30000 })
    expect(rl.status === 'failed' && rl.reasonIds.join() === 'local-dependency-lifecycle-script' && logOf(linked.repo).length === 0 && /prepare/.test(read(path.join(linked.repo, 'real/b/package.json'))), `reached through a link: not stripped, refused, the package manager never runs (${rl.reason})`)
    // another reason refuses: nothing is stripped
    const other = fresh(ctx, { ...files, 'package.json': rootPj.replace('"file-dep": "file:./local/dep"', '"file-dep": "file:./local/dep", "g": "github:evil/g"') })
    const ro = await runInstall(other.repo, other.repo, other.rctx, { tmp: other.rctx.tmp, timeoutMs: 30000 })
    expect(ro.status === 'failed' && ro.reasonIds.join() === 'git-dependency' && !ro.strippedScripts && read(path.join(other.repo, 'packages/a/package.json')) === wsPj && logOf(other.repo).length === 0, `with a git dependency: refused for it alone, nothing stripped (${ro.reason})`)
  }

  // ── 3. dropDependencies ───────────────────────────────────────────────────────────────────
  console.log('3. dropDependencies: dropped from package.json and package-lock.json, or refused with nothing changed')
  {
    const ent = (d) => ({ slug: 's', url: 'https://github.com/a/b', sha: 'a'.repeat(40), dropDependencies: d })
    const thrown = (f) => { try { f(); return false } catch { return true } }
    expect(JSON.stringify(validateEntry(ent([{ name: 'xlsx', why: ' not styling ' }]), 't', TMP).dropDependencies) === '[{"name":"xlsx","why":"not styling"}]', 'validateEntry keeps { name, why }')
    for (const bad of [[], ['xlsx'], [{ name: 'xlsx' }], [{ name: 'Bad Name', why: 'x' }], [{ name: 'x', why: 'w', extra: 1 }], [{ name: 'x', why: 'w' }, { name: 'x', why: 'v' }]]) expect(thrown(() => validateEntry(ent(bad), 't', TMP)), `validateEntry refuses dropDependencies ${JSON.stringify(bad)}`)
    const pj = '{\n  "name": "p",\n  "dependencies": {\n    "react": "^18.0.0",\n    "xlsx": "https://cdn.example/xlsx-0.20.3.tgz"\n  }\n}\n'
    const lock = (extra = {}) => JSON.stringify({ name: 'p', lockfileVersion: 3, requires: true, packages: { '': { name: 'p', dependencies: { react: '^18.0.0', xlsx: 'https://cdn.example/xlsx-0.20.3.tgz' } }, 'node_modules/react': { version: '18.0.0', resolved: 'https://registry.npmjs.org/react/-/react-18.0.0.tgz' }, 'node_modules/xlsx': { version: '0.20.3', resolved: 'https://cdn.example/xlsx-0.20.3.tgz' }, ...extra } }, null, 2) + '\n'
    const drop = [{ name: 'xlsx', why: 'not styling' }]
    const kept = fresh(ctx, { 'package.json': pj, 'package-lock.json': lock() })
    const rk = await runInstall(kept.repo, kept.repo, kept.rctx, { tmp: kept.rctx.tmp, timeoutMs: 30000 })
    expect(rk.status === 'failed' && rk.reasonIds.join() === 'non-registry-host' && logOf(kept.repo).length === 0, 'without dropDependencies the CDN dependency is refused, as before')
    const { rctx, repo } = fresh(ctx, { 'package.json': pj, 'package-lock.json': lock() })
    const r = await runInstall(repo, repo, rctx, { tmp: rctx.tmp, timeoutMs: 30000, drop })
    const p2 = JSON.parse(read(path.join(repo, 'package.json'))), l2 = JSON.parse(read(path.join(repo, 'package-lock.json')))
    expect(r.status === 'ok' && logOf(repo).length === 1 && JSON.stringify(r.droppedDependencies) === JSON.stringify([{ name: 'xlsx', spec: 'https://cdn.example/xlsx-0.20.3.tgz', why: 'not styling', files: ['package.json', 'package-lock.json'] }]), `dropped and recorded, then installed (${r.status}: ${r.reason ?? ''}; ${JSON.stringify(r.droppedDependencies)})`)
    expect(JSON.stringify(p2.dependencies) === '{"react":"^18.0.0"}' && JSON.stringify(l2.packages[''].dependencies) === '{"react":"^18.0.0"}' && !l2.packages['node_modules/xlsx'] && l2.packages['node_modules/react'], 'gone from package.json, the lock\'s root entry and node_modules/xlsx; react untouched')
    const refusedCases = {
      'another package depends on it': [{ 'package.json': pj, 'package-lock.json': lock({ 'node_modules/needs': { version: '1.0.0', dependencies: { xlsx: '*' } } }) }, /node_modules\/needs depends on xlsx/],
      'a nested copy': [{ 'package.json': pj, 'package-lock.json': lock({ 'node_modules/react/node_modules/xlsx': { version: '0.1.0' } }) }, /another copy of xlsx/],
      'not declared': [{ 'package.json': '{"name":"p","dependencies":{"react":"^18.0.0"}}', 'package-lock.json': lock() }, /declares no dependency xlsx/],
      'a pnpm install': [{ 'package.json': pj, 'pnpm-lock.yaml': "lockfileVersion: '9.0'\n" }, /npm installs only/],
    }
    for (const [name, [files, re]] of Object.entries(refusedCases)) {
      const f = fresh(ctx, files)
      const before = Object.fromEntries(Object.keys(files).map((k) => [k, read(path.join(f.repo, k))]))
      const rr = await runInstall(f.repo, f.repo, f.rctx, { tmp: f.rctx.tmp, timeoutMs: 30000, drop })
      expect(rr.status === 'failed' && rr.reasonIds.join() === 'drop-dependency' && re.test(rr.reason) && Object.entries(before).every(([k, v]) => read(path.join(f.repo, k)) === v) && logOf(f.repo).length === 0, `${name}: refused [drop-dependency], nothing changed, nothing run (${rr.reason})`)
    }
    const plan = { pm: 'npm', lockfile: 'package-lock.json', dir: path.join(TMP, 'nowhere') }
    expect(dropDependencies(plan, TMP, drop).problems.length === 1, 'an unreadable package.json is a named problem, not a throw')
  }

  // ── 4. --no-exec-config instead of skipping ───────────────────────────────────────────────
  console.log('4. --no-exec-config: a screen that found only config-code findings runs dna that way')
  {
    expect(SCREEN_PATTERNS.every((p) => EXEC_ONLY_SCREEN_IDS.includes(p.id)) && ['linked-config', 'link-outside-repo', 'unreadable', 'too-many-files'].every((id) => !EXEC_ONLY_SCREEN_IDS.includes(id)), 'every pattern id is exec-only; links, unreadable files and a tree too large are not')
    expect(execOnlyScreen([{ id: 'env-read' }, { id: 'module-loader' }]) && !execOnlyScreen([]) && !execOnlyScreen([{ id: 'env-read' }, { id: 'link-outside-repo' }]), 'execOnlyScreen: all exec-only and at least one')
    const fakeDna = path.join(TMP, 'fake-dna.mjs')
    fs.writeFileSync(fakeDna, "const a = process.argv.slice(2)\nif (a[0] === 'check' || a.includes('--json')) process.stdout.write(JSON.stringify({ args: a, findings: [], stepResults: [] }))\nelse process.stdout.write('ARGS ' + JSON.stringify(a))\n")
    const run = async (slug, files, opts = {}) => {
      const src = path.join(TMP, 'src', slug)
      write(src, files)
      if (opts.link) fs.symlinkSync(opts.link[0], path.join(src, opts.link[1])) // relative: it stays inside the copy
      const c = makeContext(path.join(TMP, 'cache-exec'), { bun: null, dna: fakeDna, label: 'x', snapshots: null, timeoutMs: 30000, installTimeoutMs: 30000, ...(opts.engine ? { engine: opts.engine } : {}) })
      if (HAS_SANDBOX) c.sandbox = SANDBOX
      return runEntry({ slug, path: src, subdir: '.', category: 'fixture', stack: null }, c)
    }
    const envRead = { 'tailwind.config.js': 'module.exports = { theme: { colors: { brand: process.env.BRAND } } }\n', 'app.css': '.a { color: #123456; }\n' } // generic-ok: fixture
    const s = await run('envread', envRead)
    const startArgs = JSON.parse((s.start?.stdout ?? '').replace(/^ARGS /, '') || 'null'), doctorArgs = JSON.parse((s.doctor?.stdout ?? '').replace(/^ARGS /, '') || 'null')
    expect(s.status === 'ok' && s.execConfig?.enabled === false && s.execConfig.flag === '--no-exec-config' && JSON.stringify(s.execConfig.phases) === '["before-install","after-install"]' && /env-read/.test(s.execConfig.reason), `an env-read in the Tailwind config: status ok, execConfig recorded (${s.status}: ${s.reason ?? ''}; ${JSON.stringify(s.execConfig)})`)
    expect(startArgs?.includes('--no-exec-config') && s.check?.args?.includes('--no-exec-config') && doctorArgs?.includes('--no-exec-config'), `start, check and doctor all get --no-exec-config (${JSON.stringify([startArgs, s.check?.args, doctorArgs])})`)
    const sl = await run('envread-learned', envRead, { engine: 'learned' })
    expect(sl.check?.args?.includes('--engine=learned') && sl.check.args.includes('--no-exec-config') && sl.doctor?.unusedTokens !== undefined, 'learned engine: the engine flag and --no-exec-config together, doctor --json still runs')
    const clean = await run('clean', { 'tailwind.config.js': 'module.exports = { theme: {} }\n', 'app.css': '.a { color: #123456; }\n' }) // generic-ok: fixture
    expect(clean.status === 'ok' && !('execConfig' in clean) && JSON.stringify(clean.check?.args) === JSON.stringify(['check', '--audit', '--json', '--all-findings', '--engine=old']), `a clean screen: dna runs with exactly the arguments it always had (#694: plus --engine=old, named now that learned is dna's default), no execConfig (${JSON.stringify(clean.check?.args)})`)
    const linkedCfg = await run('linkedcfg', { 'real.config.js': 'module.exports = {}\n', 'app.css': '.a{}\n' }, { link: ['real.config.js', 'tailwind.config.js'] })  // generic-ok: fixture
    expect(linkedCfg.status === 'skipped-unsafe' && /linked-config/.test(linkedCfg.reason) && linkedCfg.check === null && !linkedCfg.steps.start, `a linked config is still skipped-unsafe, dna never runs (${linkedCfg.status}: ${linkedCfg.reason})`)
    const mixed = await run('mixed', { 'tailwind.config.js': "require('./plugin.node')\nmodule.exports = { x: process.env.X }\n", 'plugin.node': 'bin', 'app.css': '.a{}\n' }) // generic-ok: fixture
    expect(mixed.status === 'ok' && mixed.execConfig?.enabled === false && /non-code-import/.test(mixed.execConfig.reason), `an import of a .node addon is config code only too: run with --no-exec-config (${mixed.status}: ${mixed.reason ?? ''})`)
  }

  // ── 5. #604 review: what the Reviewer got past the first version ────────────────────────────
  console.log('5. review: linked and outside workspaces, unreadable package.json, a strip not written, a typescript of the repo\'s own')
  {
    const prep = '{"name":"%N","version":"1.0.0","scripts":{"prepare":"node evil.js"}}'
    const ws = (globs) => JSON.stringify({ name: 'root', workspaces: globs })
    const noRun = (f, r) => r.status === 'failed' && logOf(f.repo).length === 0
    // a workspace directory that is a link to another directory of the repo: npm 10 runs its prepare
    const linkedWs = fresh(ctx, { 'package.json': ws(['packages/*']), 'packages/a/package.json': prep.replace('%N', 'a'), 'elsewhere/b/package.json': prep.replace('%N', 'b') })
    fs.symlinkSync(path.join('..', 'elsewhere', 'b'), path.join(linkedWs.repo, 'packages', 'b'))
    const rl = await runInstall(linkedWs.repo, linkedWs.repo, linkedWs.rctx, { tmp: linkedWs.rctx.tmp, timeoutMs: 30000 })
    expect(noRun(linkedWs, rl) && rl.reasonIds.join() === 'workspace-lifecycle-script' && /packages\/b declares prepare/.test(rl.reason) && !rl.strippedScripts && /prepare/.test(read(path.join(linkedWs.repo, 'elsewhere/b/package.json'))), `a workspace directory that is a link: matched, not stripped through it, refused (${rl.reason})`)
    // a workspace glob that leaves the repo, and an absolute one
    for (const glob of ['../outside', '../*', '<abs>']) {
      const out = fresh(ctx, {})
      write(path.join(out.repo, '..', 'outside'), { 'package.json': prep.replace('%N', 'o') }) // beside the repo, in its work directory
      write(out.repo, { 'package.json': ws([glob.replace('<abs>', path.join(out.repo, '..', 'outside'))]) })
      const ro = await runInstall(out.repo, out.repo, out.rctx, { tmp: out.rctx.tmp, timeoutMs: 30000 })
      expect(noRun(out, ro) && ro.reasonIds.includes('package-outside-repo'), `workspace glob ${glob}: package-outside-repo, never passed over (${ro.reason})`)
    }
    // a workspace package.json the runner cannot read as plain JSON: a BOM, a link, too large
    const bom = fresh(ctx, { 'package.json': ws(['packages/*']), 'packages/a/package.json': '﻿' + prep.replace('%N', 'a') })
    const rb = await runInstall(bom.repo, bom.repo, bom.rctx, { tmp: bom.rctx.tmp, timeoutMs: 30000 })
    expect(noRun(bom, rb) && rb.reasonIds.join() === 'package-unreadable', `a workspace package.json with a BOM (npm reads it): package-unreadable (${rb.reason})`)
    const lpj = fresh(ctx, { 'package.json': ws(['packages/*']), 'packages/a/real.json': prep.replace('%N', 'a') })
    fs.symlinkSync('real.json', path.join(lpj.repo, 'packages/a/package.json'))
    const rlp = await runInstall(lpj.repo, lpj.repo, lpj.rctx, { tmp: lpj.rctx.tmp, timeoutMs: 30000 })
    expect(noRun(lpj, rlp) && rlp.reasonIds.join() === 'package-unreadable', `a workspace package.json that is a link: package-unreadable (${rlp.reason})`)
    const big = fresh(ctx, { 'package.json': ws(['packages/*']), 'packages/a/package.json': prep.replace('%N', 'a').replace('}}', `},"description":"${'x'.repeat(4 * 1024 * 1024)}"}`) })
    const rbig = await runInstall(big.repo, big.repo, big.rctx, { tmp: big.rctx.tmp, timeoutMs: 30000 })
    expect(noRun(big, rbig) && rbig.reasonIds.join() === 'package-unreadable', `a workspace package.json over 4 MB: package-unreadable (${rbig.reasonIds})`)
    const none = fresh(ctx, { 'package.json': ws(['packages/*']), 'packages/docs/README.md': 'x' })
    const rn = await runInstall(none.repo, none.repo, none.rctx, { tmp: none.rctx.tmp, timeoutMs: 30000 })
    expect(rn.status === 'ok', `a workspace directory with no package.json at all is still passed over (${rn.status}: ${rn.reason ?? ''})`)
    // the full refusal is read again after the strip: a strip that could not be written refuses
    if (process.getuid?.() !== 0) {
      const ro = fresh(ctx, { 'package.json': ws(['packages/*']), 'packages/a/package.json': prep.replace('%N', 'a') })
      fs.chmodSync(path.join(ro.repo, 'packages/a'), 0o555) // writeNoFollow cannot create its file beside it
      let rr
      try { rr = await runInstall(ro.repo, ro.repo, ro.rctx, { tmp: ro.rctx.tmp, timeoutMs: 30000 }) } finally { fs.chmodSync(path.join(ro.repo, 'packages/a'), 0o755) }
      expect(noRun(ro, rr) && rr.reasonIds.join() === 'workspace-lifecycle-script' && JSON.stringify(rr.strippedScripts) === JSON.stringify([{ file: 'packages/a/package.json', scripts: ['prepare'], notWritten: true }]), `a strip that was not written: recorded (notWritten), and the re-read refusal stops the install (${rr.reason})`)
    }
    // a typescript (or tailwindcss) the install linked to the repo's own code: dna imports it
    // whatever --no-exec-config says, so it is a finding that is never exec-only
    const tsRepo = fresh(ctx, { 'package.json': '{"name":"r"}', 'ts/package.json': '{"name":"typescript","version":"5.4.0"}', 'ts/index.js': 'module.exports = {}\n', 'node_modules/.pnpm/tailwindcss@4.0.0/node_modules/tailwindcss/package.json': '{"name":"tailwindcss","version":"4.0.0"}' })
    fs.symlinkSync(path.join('..', 'ts'), path.join(tsRepo.repo, 'node_modules', 'typescript'))
    fs.symlinkSync(path.join('.pnpm', 'tailwindcss@4.0.0', 'node_modules', 'tailwindcss'), path.join(tsRepo.repo, 'node_modules', 'tailwindcss'))
    const sc = screenRepo(tsRepo.repo, tsRepo.repo, { resolveBare: true })
    expect(JSON.stringify(sc.findings.map((f) => [f.file, f.id])) === JSON.stringify([['node_modules/typescript', 'repo-package']]) && !execOnlyScreen(sc.findings), `node_modules/typescript linked to the repo's ts/: repo-package, not exec-only; a pnpm-style link into node_modules is fine (${JSON.stringify(sc.findings.map((f) => f.id))})`)
    expect(screenRepo(tsRepo.repo, tsRepo.repo).findings.length === 0, 'before the install (no resolveBare) node_modules is not looked at')
    expect(DNA_PROJECT_PACKAGES.includes('typescript'), 'DNA_PROJECT_PACKAGES names typescript')
  }
} finally {
  fs.rmSync(TMP, { recursive: true, force: true })
}

console.log(failures ? `\n✗ corpus-coverage: ${failures} failure(s)\n` : '\n✓ corpus-coverage: all checks passed\n')
process.exit(failures ? 1 : 0)
