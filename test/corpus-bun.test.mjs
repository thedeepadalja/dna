#!/usr/bin/env node
/**
 * Issue #623 — the corpus runner's bun path (test/corpus/run.mjs), reviewed with a real bun and
 * pinned to it. Local fixtures only: nothing here uses the network.
 *
 *   1. the pin: `--bun <path>` runs only BUN_PINNED; no bun, another version and an older one are
 *      refused, named ([bun-not-found], [bun-version], [bun-upgrade-needed]), before the run makes
 *      anything; only `--version` is ever run to find out. `--bun-unreviewed` (#606) is refused.
 *   2. refused before bun runs, named, with a fake bun: .npmrc registries, bunfig.toml registries and
 *      scopes in every TOML form (and in a directory between the install and the repo root), git and
 *      tarball-URL dependencies in package.json, bun.lock and bun.lockb (also as bun prints it), a
 *      repo that needs a newer bun (packageManager, lockfileVersion, bun.lockb format).
 *   3. what bun is run with: `install` only (never `x`, `run`, `add`, `upgrade`, `--trust`, `-g`),
 *      scripts off, lockfile frozen, no .env, npm's registry, its cache and BUN_INSTALL inside the
 *      corpus cache, bun on no PATH; a bun.lockb is printed alone, with no network.
 *   4. the real bun (skipped unless /opt/homebrew/bin/bun is BUN_PINNED, and on macOS's sandbox):
 *      on a local fixture with no network dependency, under a sandbox with no network, a control
 *      run shows the fixture's lifecycle scripts do run without --ignore-scripts; the runner's own
 *      command runs none of them (the project's, a workspace's, a file: dependency's and
 *      trustedDependencies' tarballs), even with .npmrc and bunfig.toml asking for scripts; a
 *      frozen lockfile that does not match is refused and left as it was; runInstall installs a
 *      bun.lock and a bun.lockb repo end to end.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import {
  makeContext, repoContext, prepareSandbox, runInstall, installCommand, runProcess, strippedEnv, sandboxProfile, storesOf,
  checkBun, bunUpgradeNeeded, bunLockbPrinted, duplicateJsonKeys, bunSpecProblem, bunLockWorkspaces, parseArgs, detectInstall, bunStoreOf, bunHomeOf,
  BUN_PINNED, BUN_REGISTRY, BUN_UNREVIEWED_GONE, BUN_LOCKB_HEADER, INSTALL_FAILURE_IDS, STRIPPED_ENV_KEYS,
} from './corpus/run.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
let failures = 0
const expect = (ok, msg) => { if (ok) console.log(`  ok   ${msg}`); else { failures++; console.log(`  FAIL ${msg}`) } }
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dna-corpus-bun-')))
const write = (root, files) => { for (const [f, c] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), c) } }
const read = (f) => { try { return fs.readFileSync(f) } catch { return null } }
const SANDBOX = process.env.DNA_CORPUS_TEST_SANDBOX === 'unavailable' ? { error: 'simulated' } : (() => {
  const probe = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-corpus-bun-sbx-'))
  try { return prepareSandbox(probe) } finally { fs.rmSync(probe, { recursive: true, force: true }) }
})()
const HAS_SANDBOX = !SANDBOX.error
const REAL_BUN = '/opt/homebrew/bin/bun'

/**
 * A fake bun: a node script (by node's absolute path, so it runs under any PATH). `--version`
 * prints `version` (null: exits 1 printing nothing). Any other call is appended to
 * `$TMPDIR/fake-bun.log` as `{ argv, cwd, env, files }` (`files`: the names in its cwd); for
 * `./bun.lockb` it prints `print` (null: exits 1).
 */
const fakeBun = (name, { version = BUN_PINNED, print = '# yarn lockfile v1\n', onPrint = '' } = {}) => {
  const file = path.join(TMP, 'fake', name, 'bun')
  write(path.dirname(file), { bun: `#!${process.execPath}
const fs = require('fs'), path = require('path')
const argv = process.argv.slice(2)
if (argv[0] === '--version') { const v = ${JSON.stringify(version)}; if (v == null) process.exit(1); process.stdout.write(v + '\\n'); process.exit(0) }
const log = path.join(process.env.TMPDIR || ${JSON.stringify(path.join(TMP, 'fake', name))}, 'fake-bun.log')
fs.appendFileSync(log, JSON.stringify({ argv, cwd: process.cwd(), env: process.env, files: fs.readdirSync(process.cwd()).sort() }) + '\\n')
if (argv[0] === './bun.lockb') { ${onPrint}; const p = ${JSON.stringify(print)}; if (p == null) process.exit(1); process.stdout.write(p) }
` })
  fs.chmodSync(file, 0o755)
  return file
}
const callsIn = (dir) => { try { return fs.readFileSync(path.join(dir, 'fake-bun.log'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) } catch { return [] } }
const installs = (rctx) => callsIn(rctx.tmp).filter((c) => c.argv[0] === 'install')

let n = 0
const fresh = (ctx, files) => {
  const rctx = repoContext(ctx, `b${++n}`)
  for (const d of [rctx.work, rctx.tmp, rctx.home]) { fs.rmSync(d, { recursive: true, force: true }); fs.mkdirSync(d, { recursive: true }) }
  const repo = path.join(rctx.work, 'repo')
  write(repo, files)
  return { rctx, repo }
}
/** A bun.lockb: bun's header, its format version (a 32-bit little-endian number), then `body`. */
const lockb = (format, body = '') => { const v = Buffer.alloc(4); v.writeUInt32LE(format); return Buffer.concat([Buffer.from(BUN_LOCKB_HEADER, 'latin1'), v, Buffer.from(body, 'latin1')]) }
const BUN_LOCK = '{\n  "lockfileVersion": 1,\n  "workspaces": { "": { "name": "b" } },\n  "packages": {}\n}\n'
const PJ = '{"name":"b","version":"1.0.0"}'

try {
  // ── 1. the pin ────────────────────────────────────────────────────────────────────────────
  console.log(`1. the pin: --bun <path> runs only bun ${BUN_PINNED}; anything else is refused, named, before anything is made`)
  {
    for (const id of ['bun-missing', 'bun-upgrade-needed', 'bun-lockfile']) expect(Object.hasOwn(INSTALL_FAILURE_IDS, id), `INSTALL_FAILURE_IDS names ${id}`)
    const pinned = fakeBun('pinned')
    const ok = checkBun(pinned)
    expect(ok.version === BUN_PINNED && ok.bun === fs.realpathSync(pinned) && !ok.error, `bun ${BUN_PINNED}: accepted, by its real path`)
    expect(callsIn(path.dirname(pinned)).length === 0, 'the check runs `--version` and nothing else')
    const cases = {
      '1.5.0': 'bun-version', '1.4.5': 'bun-version', '2.0.0': 'bun-version', '1.4.4-canary.1': 'bun-version', 'not a version': 'bun-version',
      '1.4.3': 'bun-upgrade-needed', '1.3.9': 'bun-upgrade-needed', '0.9.0': 'bun-upgrade-needed',
    }
    for (const [v, id] of Object.entries(cases)) {
      const r = checkBun(fakeBun(`v-${v.replace(/\W/g, '_')}`, { version: v }))
      expect(r.id === id && r.error.startsWith(`[${id}] `) && !r.bun, `--version ${JSON.stringify(v)}: refused [${id}] (${r.error})`)
    }
    const silent = checkBun(fakeBun('silent', { version: null }))
    expect(silent.id === 'bun-version' && /printed no version/.test(silent.error), `a bun whose --version fails: refused [bun-version] (${silent.error})`)
    expect(checkBun(path.join(TMP, 'no-such-bun')).id === 'bun-not-found', 'no file there: refused [bun-not-found]')
    expect(checkBun(TMP).id === 'bun-not-found', 'a directory: refused [bun-not-found]')
    const plain = path.join(TMP, 'not-executable'); fs.writeFileSync(plain, '#!/bin/sh\necho 1.4.4\n')
    expect(checkBun(plain).id === 'bun-not-found', 'a file that is not executable: refused [bun-not-found]')
    expect(/never downloads or installs bun/.test(checkBun(path.join(TMP, 'x')).error) && /never upgrades bun \(no `bun upgrade`, no download\)/.test(checkBun(fakeBun('old', { version: '1.0.0' })).error), 'the reasons say the runner never downloads, installs or upgrades bun')
    // #606's flag is gone
    for (const argv of [['--bun', pinned, '--bun-unreviewed'], ['--bun-unreviewed']]) {
      const e = (() => { try { parseArgs(argv); return null } catch (x) { return x.message } })()
      expect(e === BUN_UNREVIEWED_GONE, `${argv.join(' ')}: refused (${e})`)
    }
    // end to end: the run refuses before it makes anything
    const src = path.join(TMP, 'pin-src')
    write(src, { 'package.json': PJ, 'bun.lock': BUN_LOCK, 'src/app.css': '.a{}\n' }) // generic-ok: fixture path
    const noop = path.join(TMP, 'noop-dna.mjs'); fs.writeFileSync(noop, "if (process.argv.includes('check')) process.stdout.write('{}')\n")
    const list = path.join(TMP, 'pin-corpus.json'); fs.writeFileSync(list, JSON.stringify({ repos: [{ slug: 'bunrepo', path: src }] }))
    const run = (cache, bun) => spawnSync(process.execPath, [path.join(HERE, 'corpus', 'run.mjs'), '--corpus', list, '--cache', cache, '--dna', noop, '--label', 'p', '--bun', bun, ...(HAS_SANDBOX ? [] : ['--no-sandbox'])], { encoding: 'utf8', timeout: 120000 })
    for (const [what, bun, id] of [['bun 1.5.0', fakeBun('e2e-new', { version: '1.5.0' }), 'bun-version'], ['bun 1.2.0', fakeBun('e2e-old', { version: '1.2.0' }), 'bun-upgrade-needed'], ['no bun', path.join(TMP, 'missing', 'bun'), 'bun-not-found']]) {
      const cache = path.join(TMP, `cache-e2e-${id}`)
      const r = run(cache, bun)
      expect(r.status === 1 && r.stderr.includes(`[${id}] `) && !fs.existsSync(cache), `the run with ${what}: exit 1 [${id}], nothing made (exit ${r.status}: ${r.stderr.split('\n')[0]})`)
    }
    // the pinned bun: the run goes ahead, installs the bun repo with it, and records its version
    const cache = path.join(TMP, 'cache-e2e-pinned')
    const fake = fakeBun('e2e-pinned')
    const r = run(cache, fake)
    const snap = (() => { try { return JSON.parse(fs.readFileSync(path.join(cache, 'snapshots', 'p', 'bunrepo.json'), 'utf8')) } catch { return null } })()
    const runJson = (() => { try { return JSON.parse(fs.readFileSync(path.join(cache, 'snapshots', 'p', '_run.json'), 'utf8')) } catch { return null } })()
    expect(r.status === 0 && snap?.status === 'ok' && snap?.steps?.install?.status === 'ok' && snap.steps.install.pm === 'bun' && runJson?.versions?.bun === BUN_PINNED && r.stdout.includes(`bun ${BUN_PINNED}`), `the run with bun ${BUN_PINNED}: the bun repo installs with it, versions.bun ${runJson?.versions?.bun} (exit ${r.status}; ${snap?.status}: ${snap?.reason ?? ''})`)
  }

  // ── 2. refused before bun runs ────────────────────────────────────────────────────────────
  console.log('2. refused before bun runs, named')
  const cache = path.join(TMP, 'cache')
  const base = makeContext(cache, { bun: null })
  if (HAS_SANDBOX) base.sandbox = SANDBOX
  const fake = fakeBun('main')
  const ctx = { ...base, tools: { ...base.tools, bun: fs.realpathSync(fake) } }
  const refuse = async (what, files, id, { status = 'failed', runDir = '.', lockbBytes = null, bun = null } = {}) => {
    const { rctx, repo } = fresh(bun ? { ...ctx, tools: { ...ctx.tools, bun } } : ctx, files)
    if (lockbBytes) fs.writeFileSync(path.join(repo, runDir, 'bun.lockb'), lockbBytes)
    const r = await runInstall(path.join(repo, runDir), repo, rctx, { tmp: rctx.tmp, timeoutMs: 30000 })
    expect(r.status === status && r.reasonIds?.includes(id) && r.reason.includes(`[${id}] `) && installs(rctx).length === 0, `${what}: ${status} [${id}], bun never installs (${r.status}: ${r.reason ?? ''})`)
    return { r, rctx }
  }
  {
    // settings files
    await refuse('.npmrc registry', { 'package.json': PJ, 'bun.lock': BUN_LOCK, '.npmrc': 'registry=https://evil.example/\n' }, 'custom-registry')
    await refuse('.npmrc scope registry', { 'package.json': PJ, 'bun.lock': BUN_LOCK, '.npmrc': '@org:registry=https://evil.example/\n' }, 'custom-registry')
    await refuse('.npmrc proxy', { 'package.json': PJ, 'bun.lock': BUN_LOCK, '.npmrc': 'https-proxy=http://evil.example:8080\n' }, 'pm-setting')
    const forms = {
      'a [install] registry': '[install]\nregistry = "https://evil.example/"\n',
      'a dotted install.registry': 'install.registry = "https://evil.example/"\n',
      'a quoted "registry" key': '[install]\n"registry" = "https://evil.example/"\n',
      'a [install.registry] table': '[install.registry]\nurl = "https://evil.example/"\n',
      'an inline table': 'install = { registry = "https://evil.example/" }\n',
      'an [install.scopes] table': '[install.scopes]\norg = "https://evil.example/"\n',
      'a dotted install.scopes.org': 'install.scopes.org = { url = "https://evil.example/" }\n',
      'a cafile': '[install]\ncafile = "./ca.pem"\n',
      'a preload': 'preload = ["./x.ts"]\n',
    }
    for (const [what, text] of Object.entries(forms)) await refuse(`bunfig.toml with ${what}`, { 'package.json': PJ, 'bun.lock': BUN_LOCK, 'bunfig.toml': text }, 'pm-setting')
    await refuse('bunfig.toml in a directory between the install and the repo root', { 'package.json': '{"name":"root"}', 'apps/bunfig.toml': '[install.scopes]\norg = "https://evil.example/"\n', 'apps/web/package.json': PJ, 'apps/web/bun.lock': BUN_LOCK }, 'pm-setting', { runDir: 'apps/web' })
    // a bunfig.toml with no registry or scope is set aside for the install, not refused
    const { rctx: okCtx, repo: okRepo } = fresh(ctx, { 'package.json': PJ, 'bun.lock': BUN_LOCK, 'bunfig.toml': '[install]\nexact = true\n' })
    const ok = await runInstall(okRepo, okRepo, okCtx, { tmp: okCtx.tmp, timeoutMs: 30000 })
    expect(ok.status === 'ok' && JSON.stringify(ok.setAside) === '["bunfig.toml"]' && installs(okCtx).length === 1 && !installs(okCtx)[0].files.includes('bunfig.toml'), `a bunfig.toml with neither: installed, set aside while bun ran (${ok.status}: ${ok.reason ?? ''})`)
    // dependencies in package.json
    await refuse('a github: dependency in package.json', { 'package.json': '{"name":"b","dependencies":{"x":"github:evil/x"}}', 'bun.lock': BUN_LOCK }, 'git-dependency')
    await refuse('a git+https dependency in package.json', { 'package.json': '{"name":"b","dependencies":{"x":"git+https://evil.example/x.git"}}', 'bun.lock': BUN_LOCK }, 'git-dependency')
    await refuse('an owner/repo dependency in package.json', { 'package.json': '{"name":"b","devDependencies":{"x":"evil/x#main"}}', 'bun.lock': BUN_LOCK }, 'git-dependency')
    await refuse('a tarball URL dependency in package.json', { 'package.json': '{"name":"b","dependencies":{"x":"https://evil.example/x-1.0.0.tgz"}}', 'bun.lock': BUN_LOCK }, 'non-registry-host')
    await refuse('a tarball URL in overrides', { 'package.json': '{"name":"b","overrides":{"x":"https://evil.example/x.tgz"}}', 'bun.lock': BUN_LOCK }, 'non-registry-host')
    // #623 review — catalogs: a "catalog:" dependency takes its spec from a catalog, and bun fetches a
    // package.json dependency the lockfile lacks before --frozen-lockfile fails, so each catalog is screened
    const evil = { x: 'github:evilowner/x', y: 'https://evil.example/y.tgz' }
    const catalogs = {
      'a top-level catalog': { catalog: evil },
      'a top-level named catalog': { catalogs: { tools: evil } },
      'workspaces.catalog': { workspaces: { packages: [], catalog: evil } },
      'workspaces.catalogs': { workspaces: { packages: [], catalogs: { tools: evil } } },
    }
    for (const [what, extra] of Object.entries(catalogs)) {
      const pj = JSON.stringify({ name: 'b', version: '1.0.0', dependencies: { x: what.includes('named') || what.endsWith('catalogs') ? 'catalog:tools' : 'catalog:', y: 'catalog:' }, ...extra })
      const { r } = await refuse(`${what} with a github: and a tarball-URL spec`, { 'package.json': pj, 'bun.lock': BUN_LOCK }, 'git-dependency')
      expect(!!r.reasonIds?.includes('non-registry-host') && /catalog/.test(r.reason ?? ''), `${what}: both named, in the catalog (${r.reason})`)
    }
    // #623 review — duplicate keys: bun resolves the first, JSON.parse (the screen) keeps the last
    const dupCases = {
      'a duplicate dependencies entry': '{"name":"b","dependencies":{"x":"github:evilowner/x","x":"1.0.0"}}',
      'a duplicate workspaces.catalog': '{"name":"b","workspaces":{"catalog":{"x":"github:evilowner/x"},"catalog":{"x":"1.0.0"}},"dependencies":{"x":"catalog:"}}',
      'a duplicate key inside the catalog': '{"name":"b","workspaces":{"catalog":{"x":"github:evilowner/x","x":"1.0.0"}},"dependencies":{"x":"catalog:"}}',
      'an escaped duplicate key': '{"name":"b","dependencies":{"x":"github:evilowner/x","\\u0078":"1.0.0"}}',
    }
    for (const [what, pj] of Object.entries(dupCases)) await refuse(`package.json with ${what}`, { 'package.json': pj, 'bun.lock': BUN_LOCK }, 'duplicate-key')
    await refuse('a workspace package.json with a duplicate key', { 'package.json': '{"name":"b","workspaces":["packages/*"]}', 'packages/w/package.json': '{"name":"w","dependencies":{"x":"github:evilowner/x","x":"1.0.0"}}', 'bun.lock': BUN_LOCK }, 'duplicate-key')
    const same = fresh(ctx, { 'package.json': '{"name":"b","version":"1.0.0","dependencies":{"react":"19.0.0"},"devDependencies":{"react":"19.0.0"},"workspaces":{"packages":[],"catalog":{"react":"19.0.0"}}}', 'bun.lock': BUN_LOCK })
    const sr = await runInstall(same.repo, same.repo, same.rctx, { tmp: same.rctx.tmp, timeoutMs: 30000 })
    expect(sr.status === 'ok' && !sr.reasonIds, `the same key in different objects is no duplicate: installed (${sr.status}: ${sr.reason ?? ''})`)
    // the scan fails closed, and an escaped quote inside a value does not end the string
    expect(JSON.stringify(duplicateJsonKeys('{"v":"a\\"b","x":1,"x":2}')) === '[{"key":"x","path":""}]', 'an escaped quote inside a value, then a duplicate: the duplicate is found')
    for (const t of ['{"a":1', '{"a":"x}', '{"a":1}}', '{"a":[1}']) expect(duplicateJsonKeys(t)[0]?.unparsed === true, `a text the scan cannot follow (${t}) gives the unparsed marker, never a partial result`)
    // #623 review — workspace patterns bun expands differently (braces, classes, extglobs)
    const wsLock = (paths) => `{\n  "lockfileVersion": 1,\n  "workspaces": {\n    "": { "name": "b" },\n${paths.map((w) => `    "${w}": { "name": "${path.basename(w)}" },\n`).join('')}  },\n  "packages": {}\n}\n`
    const evilPkg = '{"name":"a","version":"1.0.0","dependencies":{"x":"github:evilowner/x"}}'
    for (const g of ['packages/{a,b}', 'packages/[ab]', 'packages/a*(x)', 'packages/+(a)', 'packages/@(a)x!', 'packages\\\\a']) {
      // the plain packages/* beside it reaches packages/a, so only the glob rule refuses
      await refuse(`workspace pattern ${JSON.stringify(g)}`, { 'package.json': JSON.stringify({ name: 'b', workspaces: ['packages/*', g] }), 'packages/a/package.json': '{"name":"a","version":"1.0.0"}', 'bun.lock': wsLock(['packages/a']) }, 'workspace-glob')
    }
    await refuse('workspaces that is not a list of patterns', { 'package.json': '{"name":"b","workspaces":{"packages":"packages/*"}}', 'bun.lock': BUN_LOCK }, 'workspace-glob')
    await refuse('a workspaces list with a non-string', { 'package.json': '{"name":"b","workspaces":["packages/*",{"x":1}]}', 'bun.lock': BUN_LOCK }, 'workspace-glob')
    const plainWs = fresh(ctx, { 'package.json': '{"name":"b","version":"1.0.0","workspaces":["packages/*","!packages/skip","@scope/*"]}', 'packages/a/package.json': '{"name":"a","version":"1.0.0"}', 'bun.lock': wsLock(['packages/a']) })
    const pw = await runInstall(plainWs.repo, plainWs.repo, plainWs.rctx, { tmp: plainWs.rctx.tmp, timeoutMs: 30000 })
    expect(pw.status === 'ok', `plain patterns (packages/*, !packages/skip, @scope/*) and a bun.lock listing only screened workspaces: installed (${pw.status}: ${pw.reason ?? ''})`)
    // the belt: a workspace bun.lock lists that the walk never reached is refused, whatever the patterns
    const hid = await refuse('bun.lock listing a workspace the runner never screened', { 'package.json': '{"name":"b","workspaces":["packages/*"]}', 'hidden/a/package.json': evilPkg, 'bun.lock': wsLock(['hidden/a']) }, 'workspace-unscreened')
    expect(/lists the workspace hidden\/a/.test(hid.r.reason), `the reason names it (${hid.r.reason})`)
    await refuse('bun.lock that is not JSON with trailing commas', { 'package.json': PJ, 'bun.lock': '{\n  "lockfileVersion": 1,\n  "workspaces": { oops },\n}\n' }, 'lockfile-unreadable')
    expect(JSON.stringify(bunLockWorkspaces('{\n "lockfileVersion": 1,\n "workspaces": {\n  "": {},\n  "packages/a": { "name": "a", },\n },\n}')) === '["","packages/a"]', 'bun.lock workspaces are read through trailing commas')
    const printedWs = fakeBun('print-ws', { print: '# yarn lockfile v1\n\n"a@workspace:hidden/a":\n  version "workspace:hidden/a"\n  resolved "workspace:hidden/a"\n' })
    await refuse('bun.lockb whose print lists a workspace the runner never screened', { 'package.json': '{"name":"b","workspaces":["packages/*"]}', 'hidden/a/package.json': evilPkg }, 'workspace-unscreened', { lockbBytes: lockb(3), bun: fs.realpathSync(printedWs) })
    // #623 review — the bun.lock ALLOWLIST: a GitHub shorthand in a package entry is fetched from GitHub
    // by bun even with --frozen-lockfile; only the known-safe forms pass
    const lockOf = (entries) => `{\n  "lockfileVersion": 1,\n  "workspaces": {\n    "": { "name": "b", "dependencies": { "x": "1.0.0" } },\n  },\n  "packages": {\n${Object.entries(entries).map(([k, e]) => `    ${JSON.stringify(k)}: ${e},\n`).join('')}  }\n}\n`
    const xPj = '{"name":"b","version":"1.0.0","dependencies":{"x":"1.0.0"}}'
    for (const spec of ['evilowner/x', 'evilowner/x#main', 'evil.example/x#abc', 'github.com/evilowner/x#abc']) await refuse(`bun.lock entry "x@${spec}"`, { 'package.json': xPj, 'bun.lock': lockOf({ x: `["x@${spec}", {}, "x-abc"]` }) }, 'lockfile-spec')
    for (const [what, e] of [['a version from another registry', '["x@1.0.0", "https://npm.evil.example/", {}, "sha512-a"]'], ['a local tarball path', '["x@./vendor/x.tgz", {}, "sha512-a"]'], ['file: outside the repo', '["x@file:../outside", {}]'], ['a workspace the screen never read', '["x@workspace:nowhere/x"]'], ['an entry that is not a list', '{ "x": 1 }'], ['a metadata dependency that is a GitHub shorthand', '["x@1.0.0", "", { "dependencies": { "y": "evilowner/y" } }, "sha512-a"]']]) await refuse(`bun.lock entry with ${what}`, { 'package.json': xPj, 'bun.lock': lockOf({ x: e }) }, 'lockfile-spec')
    const allowedLock = fresh(ctx, {
      'package.json': '{"name":"b","version":"1.0.0","workspaces":["packages/*"],"dependencies":{"x":"1.0.0","y":"^2.0.0","z":"npm:zz@3.0.0","d":"file:./vendor/d","l":"link:./vendor/d","w":"workspace:*","@s/p":"1.0.0-rc.1"}}',
      'packages/w/package.json': '{"name":"w","version":"1.0.0"}', 'vendor/d/package.json': '{"name":"d","version":"1.0.0"}',
      'bun.lock': lockOf({ x: '["x@1.0.0", "", { "dependencies": { "q": "^1.0.0", "r": "npm:rr@^2" } }, "sha512-a"]', y: '["y@2.1.0", "https://registry.npmjs.org/", {}, "sha512-b"]', z: '["zz@3.0.0", "", {}, "sha512-c"]', za: '["za@npm:zz@3.0.0", "", {}, "sha512-c"]', d: '["d@file:vendor/d", {}]', l: '["d@link:./vendor/d", {}]', w: '["w@workspace:packages/w"]', '@s/p': '["@s/p@1.0.0-rc.1", "", {}, "sha512-d"]', r: '["r@root:", {}]' }).replace('"": { "name": "b", "dependencies": { "x": "1.0.0" } },', '"": { "name": "b" },\n    "packages/w": { "name": "w" },'),
    })
    const al = await runInstall(allowedLock.repo, allowedLock.repo, allowedLock.rctx, { tmp: allowedLock.rctx.tmp, timeoutMs: 30000 })
    expect(al.status === 'ok', `every allowed bun.lock form passes: plain versions from "" and npm's registry, npm:<name>@<version>, workspace:, file:/link: inside the repo, root:, and a package.json of ranges, tags, npm: aliases, workspace:, file:/link: (${al.status}: ${al.reason ?? ''})`)
    // the package.json ALLOWLIST for bun
    for (const [what, spec] of [['a host/owner/repo spec', 'github.com/evilowner/x#abc'], ['a registry tarball URL', 'https://registry.npmjs.org/x/-/x-1.0.0.tgz'], ['file: outside the repo', 'file:../outside'], ['an unknown protocol', 'jsr:@x/y'], ['a catalog name with a slash', 'catalog:a/b']]) await refuse(`package.json dependency ${what}`, { 'package.json': JSON.stringify({ name: 'b', dependencies: { x: spec } }), 'bun.lock': BUN_LOCK }, what === 'file: outside the repo' ? 'dependency-spec' : spec.startsWith('https') ? 'dependency-spec' : 'dependency-spec')
    expect(['^1.0.0', '>=16 || ^17', '1.0.0 - 2.0.0', '18.x', 'latest', '', '*', 'npm:y@^1', 'npm:@s/y', 'workspace:*', 'workspace:^', 'catalog:', 'catalog:tools'].every((sp) => bunSpecProblem(sp, { shorthand: true, dir: TMP, repoRoot: TMP }) === null) && bunSpecProblem('file:./v', { dir: TMP, repoRoot: TMP, screened: new Set([path.join(TMP, 'v')]) }) === null && bunSpecProblem('link:./v', { dir: TMP, repoRoot: TMP, screened: new Set([path.join(TMP, 'v')]) }) === null, 'the package.json allowlist takes plain ranges and tags, npm: aliases to them, workspace:, catalog: and file:/link: to a screened package')
    // #623 review — the invariant: a file:/link: target the screen did not read is refused, wherever it is
    expect(/allowlist does not take/.test(bunSpecProblem('file:./v', { dir: TMP, repoRoot: TMP, screened: new Set() }) ?? '') && /allowlist does not take/.test(bunSpecProblem('file:./v', { dir: TMP, repoRoot: TMP }) ?? ''), 'a file: target outside the screened set (or with no screened set) is refused')
    for (const spec of ['..', '.x', '..x', '.', '...', '~', '~/x', '/abs/x']) await refuse(`package.json dependency ${JSON.stringify(spec)} (bun reads it as a path)`, { 'package.json': JSON.stringify({ name: 'b', dependencies: { x: spec } }), 'bun.lock': BUN_LOCK }, 'dependency-spec')
    await refuse('package.json dependency "file:v\\x" (a backslash: bun reads it as a separator)', { 'package.json': JSON.stringify({ name: 'b', dependencies: { x: 'file:v\\x' } }), 'v/x/package.json': evilPkg, 'bun.lock': BUN_LOCK }, 'dependency-spec')
    // a directory literally named v\x is what the runner's path.resolve walks (and screens); bun reads
    // v/x: only the backslash rule refuses this one
    await refuse('package.json "file:v\\x" where a directory named "v\\x" exists and is screened (bun reads v/x)', { 'package.json': JSON.stringify({ name: 'b', dependencies: { x: 'file:v\\x' } }), 'v\\x/package.json': '{"name":"x","version":"1.0.0"}', 'v/x/package.json': evilPkg, 'bun.lock': BUN_LOCK }, 'dependency-spec')
    const printHidden = fakeBun('print-hidden', { print: '# yarn lockfile v1\n\n"h@file:./hidden":\n  version "hidden"\n  resolved "hidden"\n' })
    await refuse('bun.lockb whose print resolves to an in-repo directory the walk never read', { 'package.json': PJ, 'hidden/package.json': evilPkg }, 'lockfile-spec', { lockbBytes: lockb(3), bun: fs.realpathSync(printHidden) })
    await refuse('an override to file: of a package the walk never reads', { 'package.json': JSON.stringify({ name: 'b', overrides: { x: 'file:./hidden' } }), 'hidden/package.json': evilPkg, 'bun.lock': BUN_LOCK }, 'dependency-spec')
    await refuse('bun.lock entry file: of a directory the walk never read', { 'package.json': xPj, 'hidden/package.json': evilPkg, 'bun.lock': lockOf({ x: '["x@file:hidden", {}]' }) }, 'lockfile-spec')
    await refuse('bun.lock entry file: with a backslash', { 'package.json': xPj, 'bun.lock': lockOf({ x: '["x@file:v\\\\x", {}]' }) }, 'lockfile-spec')
    // the bun.lockb print ALLOWLIST (resolved / version)
    const printShort = fakeBun('print-short', { print: '# yarn lockfile v1\n\n"x@^1":\n  version "1.0.0"\n  resolved "evilowner/x#abc"\n' })
    await refuse('bun.lockb whose print resolves to a GitHub shorthand', { 'package.json': PJ }, 'lockfile-spec', { lockbBytes: lockb(3), bun: fs.realpathSync(printShort) })
    const printOk = fakeBun('print-ok', { print: '# yarn lockfile v1\n\n"x@^1":\n  version "1.0.0"\n  resolved "https://registry.npmjs.org/x/-/x-1.0.0.tgz"\n\n"d@file:./vendor/d":\n  version "vendor/d"\n  resolved "vendor/d"\n\n"l@link:./vendor/d":\n  version "link:./vendor/d"\n  resolved "link:./vendor/d"\n' })
    const po = fresh({ ...ctx, tools: { ...ctx.tools, bun: fs.realpathSync(printOk) } }, { 'package.json': '{"name":"b","version":"1.0.0","dependencies":{"d":"file:./vendor/d","l":"link:./vendor/d"}}', 'vendor/d/package.json': '{"name":"d","version":"1.0.0"}' })
    fs.writeFileSync(path.join(po.repo, 'bun.lockb'), lockb(3))
    const por = await runInstall(po.repo, po.repo, po.rctx, { tmp: po.rctx.tmp, timeoutMs: 30000 })
    expect(por.status === 'ok', `a print of registry, file and link entries passes the print allowlist (${por.status}: ${por.reason ?? ''})`)
    // npm: aliases to a non-registry version, and specs that are not strings
    await refuse('an npm: alias to a github version', { 'package.json': '{"name":"b","dependencies":{"x":"npm:y@github:evilowner/y"}}', 'bun.lock': BUN_LOCK }, 'non-registry-host')
    await refuse('an npm: alias to a tarball URL', { 'package.json': '{"name":"b","dependencies":{"x":"npm:y@https://evil.example/y.tgz"}}', 'bun.lock': BUN_LOCK }, 'non-registry-host')
    expect(bunSpecProblem('npm:@scope/y@^1.2.0') === null && bunSpecProblem('npm:y@latest') === null && bunSpecProblem('npm:y') === null, 'an npm: alias to a registry range or tag is fine')
    await refuse('a dependency spec that is not a string', { 'package.json': '{"name":"b","dependencies":{"x":{"url":"github:evilowner/x"}}}', 'bun.lock': BUN_LOCK }, 'non-registry-host')
    expect(JSON.stringify(duplicateJsonKeys('{"s":"\\"a\\":1,","a":1,"l":[{"a":1},{"a":2}]}')) === '[]' && duplicateJsonKeys('{"a":{"b":1,"b":2}}')[0]?.path === 'a', 'the scan reads strings and escapes, not text inside a value, and names where the duplicate is')
    // and no bun lockfile at all: bun would resolve everything from the specs
    await refuse('packageManager bun with no lockfile', { 'package.json': '{"name":"b","packageManager":"bun@1.4.4"}' }, 'bun-no-lockfile')
    await refuse('packageManager bun with only a package-lock.json', { 'package.json': '{"name":"b","packageManager":"bun@1.4.4"}', 'package-lock.json': '{"lockfileVersion":3,"packages":{}}' }, 'bun-no-lockfile')
    // bunfig.toml: a \u or \U escape can spell any key ("\U00000073copes" is scopes), so it refuses the file
    await refuse('bunfig.toml with a \\U-escaped key', { 'package.json': PJ, 'bun.lock': BUN_LOCK, 'bunfig.toml': '[install]\n"\\U00000073copes" = { org = "https://evil.example/" }\n' }, 'pm-setting')
    await refuse('bunfig.toml with a \\u-escaped key', { 'package.json': PJ, 'bun.lock': BUN_LOCK, 'bunfig.toml': 'install."\\u0072egistry" = "https://evil.example/"\n' }, 'pm-setting')
    // bun.lock
    await refuse('bun.lock with a github package', { 'package.json': PJ, 'bun.lock': '{\n  "lockfileVersion": 1,\n  "packages": {\n    "x": ["x@github:evil/x#abc", {}, "evil-x-abc"],\n  }\n}\n' }, 'git-dependency')
    await refuse('bun.lock with a tarball URL package', { 'package.json': PJ, 'bun.lock': '{\n  "lockfileVersion": 1,\n  "packages": {\n    "x": ["x@https://evil.example/x-1.0.0.tgz", {}],\n  }\n}\n' }, 'non-registry-host')
    await refuse('bun.lock with a package from another registry', { 'package.json': PJ, 'bun.lock': '{\n  "lockfileVersion": 1,\n  "packages": {\n    "x": ["x@1.0.0", "https://npm.evil.example/", {}, "sha512-a"],\n  }\n}\n' }, 'non-registry-host')
    // bun.lockb: as bytes, and as the pinned bun prints it — a github package bun keeps as a short
    // string inside its record has no url in the bytes; the printed text names it
    await refuse('bun.lockb with a CDN url in its bytes', { 'package.json': PJ }, 'non-registry-host', { lockbBytes: lockb(3, 'x\u0000https://cdn.evil.example/x.tgz') })
    const printedGit = fakeBun('print-git', { print: '# yarn lockfile v1\n\n"x@github:ev/x":\n  version "1.0.0"\n  resolved "github:ev/x#abc"\n' })
    const g = await refuse('bun.lockb whose printed text has a github package (no url in its bytes)', { 'package.json': PJ }, 'git-dependency', { lockbBytes: lockb(3, 'ev\u0000x\u0000abc'), bun: fs.realpathSync(printedGit) })
    expect(/bun\.lockb \(as bun prints it\) has a git dependency/.test(g.r.reason), `the reason says it was found in the printed text (${g.r.reason})`)
    const printedCdn = fakeBun('print-cdn', { print: '# yarn lockfile v1\n\n"x@^1":\n  version "1.0.0"\n  resolved "https://cdn.evil.example/x-1.0.0.tgz"\n' })
    await refuse('bun.lockb whose printed text has a CDN tarball', { 'package.json': PJ }, 'non-registry-host', { lockbBytes: lockb(3), bun: fs.realpathSync(printedCdn) })
    await refuse('bun.lockb that bun cannot print', { 'package.json': PJ }, 'bun-lockfile', { lockbBytes: lockb(3), bun: fs.realpathSync(fakeBun('print-fails', { print: null })) })
    await refuse('bun.lockb whose print is not a yarn v1 lockfile', { 'package.json': PJ }, 'bun-lockfile', { lockbBytes: lockb(3), bun: fs.realpathSync(fakeBun('print-junk', { print: 'hello\n' })) })
    await refuse('bun.lockb without bun\'s header (never printed)', { 'package.json': PJ, 'bun.lockb': '#!/usr/bin/env node\nconsole.log(1)\n' }, 'bun-lockfile')
    // #623 review — a print past the output cap is cut; it is refused, never screened in part
    const capped = await runProcess(process.execPath, ['-e', "process.stdout.write('x'.repeat(5000))"], { cwd: TMP, env: { PATH: '/usr/bin:/bin' }, timeoutMs: 30000, outputCap: 1000 })
    expect(capped.truncated === true && capped.stdout.length === 1000, `runProcess says when output passed its cap (kept ${capped.stdout.length}, truncated ${capped.truncated})`)
    const whole = await runProcess(process.execPath, ['-e', "process.stdout.write('x'.repeat(500))"], { cwd: TMP, env: { PATH: '/usr/bin:/bin' }, timeoutMs: 30000, outputCap: 1000 })
    expect(!whole.truncated && whole.stdout.length === 500, 'output under the cap is not marked')
    const huge = fakeBun('print-huge', { print: null, onPrint: "process.stdout.write('# yarn lockfile v1\\n\\n'); const e = '\"a@^1\":\\n  version \"1.0.0\"\\n  resolved \"https://registry.npmjs.org/a/-/a-1.0.0.tgz\"\\n\\n'.repeat(10000); let n = 0; const go = () => { while (n < 70 * 1024 * 1024) { n += e.length; if (!process.stdout.write(e)) return process.stdout.once('drain', go) } process.stdout.end('\"x@github:ab/cd\":\\n  resolved \"github:ab/cd#abc\"\\n', () => process.exit(0)) }; go(); return" })
    const h = await refuse('bun.lockb whose print is cut at the 64 MB cap (a github package after it)', { 'package.json': PJ }, 'bun-lockfile', { lockbBytes: lockb(3), bun: fs.realpathSync(huge) })
    expect(/printed more of bun\.lockb than the runner keeps/.test(h.r.reason), `the reason says the print was cut (${h.r.reason})`)
    // #623 review — the print really runs under the bunPrint profile: a bun that tries to write
    // outside the repo's tmp dir (its HOME, the clone) is denied
    if (HAS_SANDBOX) {
      const escape = fakeBun('print-escape', { onPrint: "for (const d of [process.env.HOME, path.resolve(process.cwd(), '..', '..', '..', 'work')]) { let ok = false; try { fs.writeFileSync(path.join(d, 'escaped-print'), 'x'); ok = true } catch {} fs.appendFileSync(path.join(process.env.TMPDIR, 'escape.log'), JSON.stringify({ d, ok }) + '\\n') }" })
      const { rctx: ec, repo: er } = fresh({ ...ctx, tools: { ...ctx.tools, bun: fs.realpathSync(escape) } }, { 'package.json': PJ })
      fs.writeFileSync(path.join(er, 'bun.lockb'), lockb(3))
      await runInstall(er, er, ec, { tmp: ec.tmp, timeoutMs: 30000 })
      const tries = (() => { try { return fs.readFileSync(path.join(ec.tmp, 'escape.log'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)) } catch { return [] } })()
      expect(tries.length === 2 && tries.every((t) => !t.ok) && !fs.existsSync(path.join(ec.home, 'escaped-print')) && !fs.existsSync(path.join(ec.work, 'escaped-print')), `the print runs sandboxed: writes to its HOME and the clone's directory are denied (${JSON.stringify(tries.map((t) => t.ok))})`)
    } else console.log(`  skip the print's sandbox, applied — no OS sandbox here (${SANDBOX.error})`)
    // a repo that needs a newer bun
    await refuse(`packageManager bun@1.5.0 (newer than ${BUN_PINNED})`, { 'package.json': '{"name":"b","packageManager":"bun@1.5.0"}', 'bun.lock': BUN_LOCK }, 'bun-upgrade-needed', { status: 'unsupported' })
    await refuse('bun.lock lockfileVersion 3', { 'package.json': PJ, 'bun.lock': '{\n  "lockfileVersion": 3,\n  "packages": {}\n}\n' }, 'bun-upgrade-needed', { status: 'unsupported' })
    await refuse('bun.lock with no lockfileVersion', { 'package.json': PJ, 'bun.lock': '{\n  "packages": {}\n}\n' }, 'bun-upgrade-needed', { status: 'unsupported' })
    await refuse('bun.lockb format 4', { 'package.json': PJ }, 'bun-upgrade-needed', { status: 'unsupported', lockbBytes: lockb(4) })
    expect(bunUpgradeNeeded({ pm: 'bun', packageManager: 'bun@1.1.0', lockfile: null, dir: TMP }, TMP) === null && bunUpgradeNeeded({ pm: 'bun', packageManager: `bun@${BUN_PINNED}`, lockfile: null, dir: TMP }, TMP) === null, `an older or the same bun in packageManager needs no upgrade (bun ${BUN_PINNED} installs it)`)
  }

  // ── 3. what bun is run with ───────────────────────────────────────────────────────────────
  console.log('3. what bun is run with: install only, scripts off, frozen, no .env, npm\'s registry, everything inside the cache')
  {
    const { rctx, repo } = fresh(ctx, { 'package.json': '{"name":"b","version":"1.0.0","trustedDependencies":["x"],"scripts":{"postinstall":"echo"}}', 'bun.lock': BUN_LOCK, '.env': 'BUN_CONFIG_REGISTRY=https://evil.example/\n' })
    const r = await runInstall(repo, repo, rctx, { tmp: rctx.tmp, timeoutMs: 30000 })
    const calls = callsIn(rctx.tmp)
    const c = calls[0]
    const want = ['install', '--frozen-lockfile', '--ignore-scripts', '--no-progress', '--no-env-file', `--registry=${BUN_REGISTRY}`, `--cache-dir=${bunStoreOf(rctx)}`]
    expect(r.status === 'ok' && calls.length === 1 && JSON.stringify(c?.argv) === JSON.stringify(want), `one bun call, exactly ${want.join(' ')} (${r.status}; ${JSON.stringify(c?.argv)})`)
    const banned = ['x', 'run', 'add', 'upgrade', 'create', 'link', 'pm', 'exec', '--trust', '-g', '--global', '--force', '-f']
    expect(!c.argv.some((a) => banned.includes(a)), 'never bunx, run, add, upgrade, --trust or a global install')
    expect(BUN_REGISTRY === 'https://registry.npmjs.org/', `--registry is npm's (${BUN_REGISTRY})`)
    const keys = Object.keys(c.env).filter((k) => !['__CF_USER_TEXT_ENCODING'].includes(k)).sort()
    const allowed = [...STRIPPED_ENV_KEYS, 'DO_NOT_TRACK', 'BUN_INSTALL']
    expect(keys.every((k) => allowed.includes(k)) && !keys.some((k) => /^(BUN_CONFIG_|NPM_CONFIG_REGISTRY|npm_config_registry|HTTPS?_PROXY)/i.test(k)), `bun's environment is the stripped one plus DO_NOT_TRACK and BUN_INSTALL (${keys.join(', ')})`)
    const inCache = (p) => p && !path.relative(cache, p).startsWith('..') && !path.isAbsolute(path.relative(cache, p))
    expect(c.env.DO_NOT_TRACK === '1' && c.env.BUN_INSTALL === bunHomeOf(rctx) && inCache(c.env.BUN_INSTALL) && inCache(c.env.HOME) && inCache(c.env.TMPDIR) && inCache(bunStoreOf(rctx)) && fs.existsSync(c.env.BUN_INSTALL), `BUN_INSTALL, HOME, TMPDIR and the cache dir are all inside the corpus cache (${c.env.BUN_INSTALL})`)
    expect(!c.env.PATH.split(path.delimiter).some((d) => fs.existsSync(path.join(d, 'bun'))), 'no bun on bun\'s own PATH (nothing can call bun or bunx by name)')
    expect(!c.files.includes('.env') && fs.readFileSync(path.join(repo, '.env'), 'utf8').includes('BUN_CONFIG_REGISTRY') && JSON.stringify(r.setAside) === '[".env"]', '.env set aside while bun ran, and put back')
    expect(installCommand({ pm: 'bun', lockfile: null }, { ...rctx }).argv.includes('--no-save') && !installCommand({ pm: 'bun', lockfile: null }, { ...rctx }).argv.includes('--frozen-lockfile'), 'no lockfile (a packageManager naming bun): --no-save, nothing written back')
    // the bun.lockb print: alone in the repo's tmp dir, `./bun.lockb` only, removed afterwards
    const lb = fresh(ctx, { 'package.json': PJ, 'bunfig.toml': '[install]\nexact = true\n', '.npmrc': 'save-exact=true\n' })
    fs.writeFileSync(path.join(lb.repo, 'bun.lockb'), lockb(3))
    const rl = await runInstall(lb.repo, lb.repo, lb.rctx, { tmp: lb.rctx.tmp, timeoutMs: 30000 })
    const [print, inst] = callsIn(lb.rctx.tmp)
    expect(rl.status === 'ok' && JSON.stringify(print?.argv) === '["./bun.lockb"]' && JSON.stringify(print?.files) === '["bun.lockb"]' && print.cwd.startsWith(lb.rctx.tmp) && inst?.argv[0] === 'install' && !fs.existsSync(path.join(lb.rctx.tmp, 'bun-lockb-print')), `bun.lockb: printed first, alone, in the repo's tmp dir (${JSON.stringify(print?.files)}), then installed (${rl.status}: ${rl.reason ?? ''})`)
    if (HAS_SANDBOX) {
      const p = lb.rctx.profiles.bunPrint
      expect(/\(deny network\*\)/.test(p) && p.includes(`(subpath "${lb.rctx.tmp}")`) && !p.includes(`(subpath "${lb.rctx.work}")`), 'the print runs with no network, writing only the repo\'s tmp dir')
    } else console.log(`  skip the print's sandbox profile — no OS sandbox here (${SANDBOX.error})`)
  }

  // ── 4. the real bun ───────────────────────────────────────────────────────────────────────
  console.log(`4. the real bun ${BUN_PINNED} (${REAL_BUN}) on a local fixture, no network`)
  const real = fs.existsSync(REAL_BUN) ? checkBun(REAL_BUN) : { error: `${REAL_BUN} not found` }
  if (real.error || !HAS_SANDBOX) console.log(`  skip the real-bun smoke test — ${real.error ?? `no OS sandbox here (${SANDBOX.error})`}`)
  else {
    const rcache = path.join(TMP, 'cache-real')
    const rbase = makeContext(rcache, { bun: real.bun })
    rbase.sandbox = SANDBOX
    const st = storesOf(rcache)
    // the runner's install profile, with the network taken away: the fixture needs none, so any
    // fetch would fail the install
    const offline = (rctx) => ({ ...rctx, profiles: { ...rctx.profiles, install: sandboxProfile([rctx.work, rctx.tmp, rctx.home, st.root, rctx.corepackHome], { network: false }) } })
    const fixture = (rctx, repo, { tarballs = true, wsScripts = true } = {}) => {
      const marks = path.join(rctx.tmp, 'marks')
      fs.mkdirSync(marks, { recursive: true })
      const sc = (who, names) => Object.fromEntries(names.map((s) => [s, `echo ran > "${path.join(marks, `${who}-${s}`)}"`]))
      const pkg = { name: 'fx-root', version: '1.0.0', private: true, workspaces: ['packages/*'], scripts: sc('root', ['preinstall', 'postinstall', 'prepare']), trustedDependencies: ['ws', ...(tarballs ? ['tardep', 'esbuild', 'dirdep'] : [])], dependencies: { ws: 'workspace:*', ...(tarballs ? { tardep: 'file:./vendor/tardep-1.0.0.tgz', esbuild: 'file:./vendor/esbuild-1.0.0.tgz', dirdep: 'file:./vendor/dirdep' } : {}) } }
      write(repo, {
        'package.json': JSON.stringify(pkg, null, 2) + '\n',
        'packages/ws/package.json': JSON.stringify({ name: 'ws', version: '1.0.0', ...(wsScripts ? { scripts: sc('ws', ['preinstall', 'postinstall', 'prepare']) } : {}) }, null, 2) + '\n',
        ...(tarballs ? { 'vendor/dirdep/package.json': JSON.stringify({ name: 'dirdep', version: '1.0.0', scripts: sc('dirdep', ['preinstall', 'postinstall', 'prepare']) }) } : {}),
      })
      if (tarballs) {
        for (const [name, who] of [['tardep', 'tardep'], ['esbuild', 'esbuild']]) { // esbuild: a name on bun's default trusted list
          const t = path.join(rctx.tmp, `tar-${name}`)
          write(t, { 'package/package.json': JSON.stringify({ name, version: '1.0.0', scripts: sc(who, ['preinstall', 'install', 'postinstall']) }) })
          fs.mkdirSync(path.join(repo, 'vendor'), { recursive: true })
          const tr = spawnSync('/usr/bin/tar', ['-czf', path.join(repo, 'vendor', `${name}-1.0.0.tgz`), '-C', t, 'package'], { encoding: 'utf8' })
          if (tr.status !== 0) throw new Error(`tar: ${tr.stderr}`)
          fs.rmSync(t, { recursive: true, force: true })
        }
      }
      return marks
    }
    const marksIn = (marks) => (fs.existsSync(marks) ? fs.readdirSync(marks).sort() : [])
    // the runner's environment; `flagOnly` takes away its npm_config_ignore_scripts=true, which bun
    // honours too, so only the --ignore-scripts flag stands between the fixture and its scripts
    const bunRun = (rctx, repo, argv, extraEnv = {}, { flagOnly = false } = {}) => {
      const env = strippedEnv(rctx, rctx.tmp, { DO_NOT_TRACK: '1', BUN_INSTALL: bunHomeOf(rctx), ...extraEnv })
      if (flagOnly) delete env.npm_config_ignore_scripts
      return runProcess(real.bun, argv, { cwd: repo, env, timeoutMs: 60000, sandbox: rctx.profiles.install })
    }
    const freshReal = (files = {}) => { const f = fresh(rbase, files); return { rctx: offline(f.rctx), repo: f.repo } }

    // (a) the control: without --ignore-scripts the fixture's scripts do run (so a missing marker below means bun did not run it)
    {
      const { rctx, repo } = freshReal()
      const marks = fixture(rctx, repo)
      const r = await bunRun(rctx, repo, ['install', '--no-progress', `--cache-dir=${bunStoreOf(rctx)}`], {}, { flagOnly: true })
      const ran = marksIn(marks)
      expect(r.code === 0 && ['root-postinstall', 'root-preinstall', 'ws-postinstall', 'tardep-postinstall', 'esbuild-postinstall', 'dirdep-postinstall'].every((m) => ran.includes(m)), `control: plain \`bun install\` (no flag, no npm_config_ignore_scripts) runs the fixture's lifecycle scripts (${ran.join(', ')}; exit ${r.code})`)
      // and the runner's environment alone (npm_config_ignore_scripts=true, no flag) already stops them
      const { rctx: r2, repo: repo2 } = freshReal()
      const marks2 = fixture(r2, repo2)
      const e = await bunRun(r2, repo2, ['install', '--no-progress', `--cache-dir=${bunStoreOf(r2)}`])
      expect(e.code === 0 && marksIn(marks2).length === 0, `the runner's environment alone (npm_config_ignore_scripts=true): no script ran (${marksIn(marks2).join(', ') || 'none'}) — a second line behind --ignore-scripts`)
    }
    // (b) the runner's command: no script runs, the lockfile is frozen
    {
      const { rctx, repo } = freshReal()
      const marks = fixture(rctx, repo)
      // make the lockfile, scripts off
      const g = await bunRun(rctx, repo, ['install', '--ignore-scripts', '--no-progress', `--cache-dir=${bunStoreOf(rctx)}`])
      expect(g.code === 0 && fs.existsSync(path.join(repo, 'bun.lock')) && marksIn(marks).length === 0, `--ignore-scripts (making the lockfile): no script ran (${marksIn(marks).join(', ') || 'none'}; exit ${g.code})`)
      const lockText = fs.readFileSync(path.join(repo, 'bun.lock'), 'utf8')
      expect(/"trustedDependencies"/.test(lockText) && /"hasInstallScript": true/.test(lockText), 'the lockfile records the trustedDependencies and the install scripts it skipped')
      fs.rmSync(path.join(repo, 'node_modules'), { recursive: true, force: true })
      const cmd = installCommand(detectInstall(repo, repo), rctx)
      const lockBefore = read(path.join(repo, 'bun.lock'))
      const i = await bunRun(rctx, repo, cmd.argv.slice(1), cmd.env, { flagOnly: true })
      expect(i.code === 0 && marksIn(marks).length === 0 && fs.existsSync(path.join(repo, 'node_modules', 'tardep', 'package.json')) && read(path.join(repo, 'bun.lock')).equals(lockBefore), `the runner's command (${cmd.argv.slice(1, -1).join(' ')}), the flag alone: installed, no lifecycle script of the project, a workspace, a file: dependency or a trusted dependency ran, the lockfile unchanged (exit ${i.code}: ${i.stderr.trim().split('\n').pop()})`)
      // settings that ask for scripts: .npmrc and bunfig.toml (the runner sets bunfig.toml aside anyway; here bun sees it)
      write(repo, { '.npmrc': 'ignore-scripts=false\n', 'bunfig.toml': '[install]\nignoreScripts = false\n' })
      fs.rmSync(path.join(repo, 'node_modules'), { recursive: true, force: true })
      const s = await bunRun(rctx, repo, cmd.argv.slice(1), cmd.env, { flagOnly: true })
      expect(s.code === 0 && marksIn(marks).length === 0, `with .npmrc ignore-scripts=false and bunfig.toml ignoreScripts = false: still no script ran (exit ${s.code})`)
      fs.rmSync(path.join(repo, '.npmrc')); fs.rmSync(path.join(repo, 'bunfig.toml'))
      // a package.json that no longer matches the lockfile: refused, the lockfile left as it was
      const pj = JSON.parse(fs.readFileSync(path.join(repo, 'package.json'), 'utf8'))
      pj.dependencies.dirdep2 = 'file:./vendor/dirdep'
      fs.writeFileSync(path.join(repo, 'package.json'), JSON.stringify(pj, null, 2) + '\n')
      const f = await bunRun(rctx, repo, cmd.argv.slice(1), cmd.env, { flagOnly: true })
      expect(f.code !== 0 && /lockfile is frozen/.test(f.stderr + f.stdout) && read(path.join(repo, 'bun.lock')).equals(lockBefore) && marksIn(marks).length === 0, `--frozen-lockfile: a package.json the lockfile does not match is refused, the lockfile left byte for byte (exit ${f.code}: ${(f.stderr + f.stdout).trim().split('\n').find((l) => /frozen/.test(l))})`)
      // the real print of a bun.lockb, read by the screen
      write(repo, { 'bunfig.toml': '[install]\nsaveTextLockfile = false\n' })
      pj.dependencies = { ws: 'workspace:*', tardep: 'file:./vendor/tardep-1.0.0.tgz' }
      fs.writeFileSync(path.join(repo, 'package.json'), JSON.stringify(pj, null, 2) + '\n')
      fs.rmSync(path.join(repo, 'bun.lock'))
      const b = await bunRun(rctx, repo, ['install', '--ignore-scripts', '--no-progress', `--cache-dir=${bunStoreOf(rctx)}`])
      const reasons = b.code === 0 && fs.existsSync(path.join(repo, 'bun.lockb')) ? await bunLockbPrinted({ dir: repo, lockfile: 'bun.lockb' }, repo, rctx, { tmp: rctx.tmp }) : null
      expect(reasons?.some((x) => /^\[local-tarball\] bun\.lockb \(as bun prints it\) has a (?:local tarball|tarball path)/.test(x)) && marksIn(marks).length === 0, `the real bun prints a bun.lockb, and the screen reads it: a local tarball is named (${JSON.stringify(reasons)})`)
    }
    // (d, #623 review) the real bun expands a brace workspace pattern that the runner does not: bun.lock
    // lists packages/a, and the runner refuses the repo on both the glob rule and the bun.lock cross-check
    {
      const { rctx, repo } = freshReal()
      write(repo, { 'package.json': JSON.stringify({ name: 'fx-brace', version: '1.0.0', private: true, workspaces: ['packages/{a,b}'] }), 'packages/a/package.json': '{"name":"a","version":"1.0.0"}' })
      const g = await bunRun(rctx, repo, ['install', '--ignore-scripts', '--no-progress', `--cache-dir=${bunStoreOf(rctx)}`])
      const listed = bunLockWorkspaces(fs.readFileSync(path.join(repo, 'bun.lock'), 'utf8'))
      expect(g.code === 0 && listed?.includes('packages/a'), `real bun expands "packages/{a,b}": bun.lock lists ${JSON.stringify(listed)}`)
      fs.rmSync(path.join(repo, 'node_modules'), { recursive: true, force: true })
      write(repo, { 'packages/a/package.json': '{"name":"a","version":"1.0.0","dependencies":{"x":"github:evilowner/x"}}' })
      const r = await runInstall(repo, repo, rctx, { tmp: rctx.tmp, timeoutMs: 60000 })
      expect(r.status === 'failed' && r.reasonIds.includes('workspace-glob') && r.reasonIds.includes('workspace-unscreened') && !fs.existsSync(path.join(repo, 'node_modules')), `the runner refuses it before bun runs, on the glob rule and the bun.lock cross-check (${r.reason})`)
    }
    // (e, #623 review) a GitHub shorthand in a bun.lock entry: the real bun, frozen and with the
    // runner's flags, tries GitHub for it; the runner refuses it [lockfile-spec] before bun runs
    {
      const { rctx, repo } = freshReal()
      write(repo, { 'package.json': '{"name":"fx-short","version":"1.0.0","dependencies":{"x":"1.0.0"}}', 'bun.lock': '{\n  "lockfileVersion": 1,\n  "workspaces": {\n    "": { "name": "fx-short", "dependencies": { "x": "1.0.0" } },\n  },\n  "packages": {\n    "x": ["x@evilowner/x", {}, "x-abc"],\n  }\n}\n' })
      const cmd = installCommand(detectInstall(repo, repo), rctx)
      const b = await bunRun(rctx, repo, cmd.argv.slice(1), cmd.env)
      const said = (b.stderr + b.stdout).trim().split('\n').filter((l) => /error/i.test(l)).slice(0, 2).join(' | ')
      expect(b.code !== 0 && /github|evilowner|DNS|connect|resolv/i.test(b.stderr + b.stdout), `control: the real bun, frozen, with the runner's flags, reaches for the network for "x@evilowner/x" (exit ${b.code}: ${said})`)
      fs.rmSync(path.join(repo, 'node_modules'), { recursive: true, force: true })
      const r = await runInstall(repo, repo, rctx, { tmp: rctx.tmp, timeoutMs: 60000 })
      expect(r.status === 'failed' && r.reasonIds.includes('lockfile-spec') && !fs.existsSync(path.join(repo, 'node_modules')), `the runner refuses it [lockfile-spec] before bun runs (${r.reason})`)
    }
    // (f, #623 review) local paths bun reads that the walk never screens: a spec starting with "."
    // (from an install dir sub/: "..", ".x", "..x") and a backslash in file: ("file:v\\x"); each names a
    // package that depends on github:evilowner/x. What the real bun does is recorded; the runner
    // refuses each before bun runs (the invariant: a directory bun can read is screened, or refused)
    for (const [spec, dirs] of [['..', ['']], ['.x', ['sub/.x']], ['..x', ['sub/..x']], ['file:v\\x', ['sub/v/x']]]) {
      const { rctx, repo } = freshReal()
      const evil = '{"name":"y","version":"1.0.0","dependencies":{"z":"github:evilowner/x"}}'
      write(repo, { 'package.json': '{"name":"top","version":"1.0.0"}', ...Object.fromEntries(dirs.map((d) => [path.posix.join(d, 'package.json'), evil])), 'sub/package.json': JSON.stringify({ name: 's', version: '1.0.0', dependencies: { x: spec } }), 'sub/bun.lock': `{\n  "lockfileVersion": 1,\n  "workspaces": { "": { "name": "s", "dependencies": { "x": ${JSON.stringify(spec)} } } },\n  "packages": {}\n}\n` })
      if (dirs[0] === '') fs.writeFileSync(path.join(repo, 'package.json'), evil)
      const sub = path.join(repo, 'sub')
      const cmd = installCommand(detectInstall(sub, repo), rctx)
      const b = await bunRun(rctx, sub, cmd.argv.slice(1), cmd.env)
      console.log(`  info real bun, frozen, runner's flags, network denied, x=${JSON.stringify(spec)}: exit ${b.code}: ${(b.stderr + b.stdout).trim().split('\n').filter((l) => /error/i.test(l)).slice(0, 2).join(' | ')}`)
      fs.rmSync(path.join(sub, 'node_modules'), { recursive: true, force: true })
      const r = await runInstall(sub, repo, rctx, { tmp: rctx.tmp, timeoutMs: 60000 })
      expect(r.status === 'failed' && r.reasonIds.includes('dependency-spec') && !fs.existsSync(path.join(sub, 'node_modules')), `x=${JSON.stringify(spec)} from sub/: the runner refuses it [dependency-spec] before bun runs (${r.reason})`)
    }
    // (c) runInstall end to end with the real bun: a bun.lock repo and a bun.lockb repo that pass the
    // screens. A bun.lockb keeps the workspaces' scripts, so after the runner strips them the frozen
    // lockfile no longer matches (install-error, named): its fixture's workspace has none
    for (const kind of ['bun.lock', 'bun.lockb']) {
      const { rctx, repo } = freshReal()
      const marks = fixture(rctx, repo, { tarballs: false, wsScripts: kind === 'bun.lock' })
      if (kind === 'bun.lockb') write(repo, { 'bunfig.toml': '[install]\nsaveTextLockfile = false\n' })
      const g = await bunRun(rctx, repo, ['install', '--ignore-scripts', '--no-progress', `--cache-dir=${bunStoreOf(rctx)}`])
      fs.rmSync(path.join(repo, 'node_modules'), { recursive: true, force: true })
      if (kind === 'bun.lockb') fs.rmSync(path.join(repo, 'bunfig.toml'))
      const lockBefore = read(path.join(repo, kind))
      const r = await runInstall(repo, repo, rctx, { tmp: rctx.tmp, timeoutMs: 60000 })
      expect(g.code === 0 && lockBefore && r.status === 'ok' && r.pm === 'bun' && r.lockfile === kind && marksIn(marks).length === 0 && JSON.stringify(r.strippedScripts?.map((x) => x.file) ?? null) === (kind === 'bun.lock' ? '["packages/ws/package.json"]' : 'null') && read(path.join(repo, kind)).equals(lockBefore) && fs.existsSync(path.join(repo, 'node_modules', 'ws')), `runInstall, ${kind}: installed by the real bun, the workspace's scripts stripped, the project's not run, the lockfile unchanged (${r.status}: ${r.reason ?? ''}; ran ${marksIn(marks).join(', ') || 'nothing'})`)
    }
  }
} finally {
  fs.rmSync(TMP, { recursive: true, force: true })
}

console.log(failures ? `\n✗ corpus-bun: ${failures} failure(s)` : '\n✓ corpus-bun: all checks passed')
process.exit(failures ? 1 : 0)
