#!/usr/bin/env node
/**
 * Issue #495 — the safety and determinism of the corpus runner (test/corpus/run.mjs).
 * Local fixtures only: nothing here uses the network, and nothing reads a private
 * corpus.local.json (every run passes --corpus, which turns the default local list off).
 *
 *   1. no lifecycle script runs during the runner's install (a postinstall marker stays absent)
 *   2. every screen pattern makes a repo skipped-unsafe, and a screened config is never imported
 *   3. two runs of the same dna on the same fixture compare as no differences
 *   4. no clone, node_modules or tmp dir is left, and no child process survives a timeout
 *   5. corpus.local.json is git-ignored; test/corpus is not in the published package;
 *      corpus.json is valid
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import {
  SCREEN_PATTERNS, screenText, screenRepo, runInstall, installCommand, installRefusal, lockfileSources, makeContext,
  loadCorpus, validateEntry, compareLabels, DEFAULT_CORPUS, STRIPPED_ENV_KEYS, strippedEnv,
  treeProblems, configProblems, readRegular, detectInstall, specProblem, prepareSandbox, runEntry,
  repoContext, runGit, gitEnv, resetHome, makeNormaliser, sweepConfigText, readSweep, writeNoFollow,
} from './corpus/run.mjs'
import { spawn } from 'node:child_process'
import net from 'node:net'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const PKG = path.resolve(HERE, '..')
const RUNNER = path.join(HERE, 'corpus', 'run.mjs')
const FAKE_DNA = path.join(HERE, 'fixtures', 'corpus-fake-dna.mjs')
let failures = 0
const expect = (ok, msg) => { if (ok) console.log(`  ok   ${msg}`); else { failures++; console.log(`  FAIL ${msg}`) } }

const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dna-corpus-runner-')))
const write = (root, files) => { for (const [f, c] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), c) } }
// The OS sandbox: macOS sandbox-exec, when it runs here. Elsewhere (Linux CI), or with
// DNA_CORPUS_TEST_SANDBOX=unavailable (the runner's own switch, to rehearse that case on macOS),
// every run passes --no-sandbox explicitly, as the CLI requires, and each sandbox-only check
// prints a named skip. The macOS checks are unchanged where the sandbox exists.
const SIMULATE_NO_SANDBOX = process.env.DNA_CORPUS_TEST_SANDBOX === 'unavailable'
const SANDBOX = SIMULATE_NO_SANDBOX ? { error: 'simulated (DNA_CORPUS_TEST_SANDBOX=unavailable)' } : (() => {
  const probeDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-corpus-sbx-probe-'))
  try { return prepareSandbox(probeDir) } finally { fs.rmSync(probeDir, { recursive: true, force: true }) }
})()
const HAS_SANDBOX = !SANDBOX.error
const skip = (what) => console.log(`  skip ${what} — no OS sandbox here (${SANDBOX.error})`)
const runner = (args, env) => spawnSync(process.execPath, [RUNNER, ...args, ...(HAS_SANDBOX ? [] : ['--no-sandbox'])], { encoding: 'utf8', timeout: 120000, ...(env ? { env: { ...process.env, ...env } } : {}) })
const bareRunner = (args, env) => spawnSync(process.execPath, [RUNNER, ...args], { encoding: 'utf8', timeout: 120000, env: { ...process.env, ...env } })
/** A system tool by name from PATH (ps, mkfifo and git sit in different places on macOS and Linux). */
const tool = (name) => { for (const d of String(process.env.PATH).split(path.delimiter)) { const p = path.join(d, name); try { fs.accessSync(p, fs.constants.X_OK); return p } catch { /* next */ } } return name }
const PS = tool('ps'), MKFIFO = tool('mkfifo'), GIT = tool('git')
const alive = (pid) => { try { process.kill(pid, 0); return true } catch { return false } }
const isLinkTo = (p, target) => { try { return fs.lstatSync(p).isSymbolicLink() && fs.readlinkSync(p) === target } catch { return false } }
/** pids of running processes whose command line holds `token` (read-only `ps`). */
// `ps -A -o pid=,args=` is the same on BSD (macOS) and procps (Linux); `args` is the full command line
const procsWith = (token) => (spawnSync(PS, ['-A', '-o', 'pid=,args='], { encoding: 'utf8' }).stdout || '').split('\n').filter((l) => l.includes(token) && !/\bps -A\b/.test(l)).map((l) => Number(l.trim().split(/\s+/)[0]))
const walkNames = (dir, name, out = []) => { if (!fs.existsSync(dir)) return out; for (const d of fs.readdirSync(dir, { withFileTypes: true })) { const p = path.join(dir, d.name); if (d.name === name) out.push(p); else if (d.isDirectory() && !d.isSymbolicLink()) walkNames(p, name, out) } return out }

try {
  // ── 1. lifecycle scripts never run ──────────────────────────────────────────────────────
  console.log('1. install: no lifecycle script runs')
  {
    const repo = path.join(TMP, 'scripts-repo')
    const marker = path.join(TMP, 'postinstall-marker')
    const script = `node -e "require('fs').writeFileSync(process.argv[1], 'ran')" ${JSON.stringify(marker)}`
    const pkg = { name: 'scripts-repo', version: '1.0.0', scripts: { preinstall: script, install: script, postinstall: script, prepare: script } }
    write(repo, {
      'package.json': JSON.stringify(pkg, null, 2),
      'package-lock.json': JSON.stringify({ name: 'scripts-repo', version: '1.0.0', lockfileVersion: 3, requires: true, packages: { '': { name: 'scripts-repo', version: '1.0.0' } } }, null, 2),
      '.npmrc': 'offline=true\n', // never the network, whatever happens
    })
    const ctx = makeContext(path.join(TMP, 'cache-install'))
    const tmp = path.join(ctx.tmpRoot, 'x'); fs.mkdirSync(tmp, { recursive: true })
    const r = await runInstall(repo, repo, ctx, { tmp, timeoutMs: 60000 })
    expect(r.status === 'ok' && r.pm === 'npm', `the runner's npm install of the fixture succeeds (${JSON.stringify(r)})`)
    expect(!fs.existsSync(marker), 'no preinstall/install/postinstall/prepare marker after the runner\'s install')
    // control: the same install with scripts on DOES write the marker, so the check above can fail
    const env = { ...strippedEnv(ctx, tmp), npm_config_ignore_scripts: 'false' }
    spawnSync(ctx.tools.npm, ['ci', '--no-audit', '--no-fund'], { cwd: repo, env, encoding: 'utf8', timeout: 60000 })
    expect(fs.existsSync(marker), 'control: the fixture\'s scripts do write the marker when scripts are allowed')

    // every package manager's command turns scripts off
    const tools = { npm: 'npm', corepack: 'corepack', bun: 'bun' }
    const cmds = {
      npm: installCommand({ pm: 'npm', lockfile: 'package-lock.json' }, { tools }),
      'npm (no lockfile)': installCommand({ pm: 'npm', lockfile: null }, { tools }),
      pnpm: installCommand({ pm: 'pnpm', lockfile: 'pnpm-lock.yaml' }, { tools }),
      'yarn classic': installCommand({ pm: 'yarn', lockfile: 'yarn.lock', berry: false }, { tools }),
      bun: installCommand({ pm: 'bun', lockfile: 'bun.lock' }, { tools }), // #604
    }
    expect(installCommand({ pm: 'bun', lockfile: 'bun.lock' }, { tools: { ...tools, bun: null } }) === null, 'bun: no install command without a bun (#604: the repo is skipped-unsupported [bun-missing])')
    for (const [name, c] of Object.entries(cmds)) expect(c.argv.includes('--ignore-scripts'), `${name}: --ignore-scripts (${c.argv.slice(1).join(' ')})`)
    expect(cmds.pnpm.argv.includes('--ignore-pnpmfile'), 'pnpm: --ignore-pnpmfile (a .pnpmfile.cjs is repo code pnpm would run)')
    const berry = installCommand({ pm: 'yarn', lockfile: 'yarn.lock', berry: true }, { tools })
    expect(berry.env.YARN_ENABLE_SCRIPTS === 'false' && berry.env.YARN_IGNORE_PATH === '1' && berry.argv.includes('--mode=skip-build'), `yarn berry: enableScripts=false, the repo's yarnPath ignored, skip-build (${JSON.stringify(berry)})`)
    expect(cmds['yarn classic'].env.YARN_IGNORE_PATH === '1', 'yarn classic: the repo\'s yarn-path ignored')
    const envKeys = Object.keys(strippedEnv(ctx, tmp)).sort()
    expect(JSON.stringify(envKeys) === JSON.stringify([...STRIPPED_ENV_KEYS].sort()), `the stripped environment holds only ${STRIPPED_ENV_KEYS.join(', ')} (got ${envKeys.join(', ')})`)
    expect(strippedEnv(ctx, tmp).HOME.startsWith(ctx.cache) && strippedEnv(ctx, tmp).TMPDIR.startsWith(ctx.cache), 'HOME and TMPDIR are inside the cache')
    expect(!strippedEnv(ctx, tmp).PATH.split(path.delimiter).some((d) => d === path.dirname(process.execPath)), 'PATH is the cache bin dir plus system dirs, not the user\'s')
    let threw = false
    try { strippedEnv(ctx, tmp, { NODE_OPTIONS: '--require x' }) } catch { threw = true }
    expect(threw, 'any other variable is refused')

    // installs that would fetch from elsewhere or run repo code are refused
    const refusedRepo = path.join(TMP, 'refused-repo')
    write(refusedRepo, { 'package.json': '{}', 'package-lock.json': '{"packages":{"node_modules/x":{"resolved":"https://evil.example/x.tgz"}}}', '.npmrc': 'offline=true\nregistry=https://evil.example/\n' })
    const ref = installRefusal({ dir: refusedRepo, lockfile: 'package-lock.json' }, refusedRepo) ?? []
    expect(ref.some((r) => /registry other than npm/.test(r)) && ref.some((r) => /evil\.example/.test(r) && /package-lock/.test(r)), `a custom registry and a tarball from another host are refused (${ref.join(' | ')})`)
    expect(lockfileSources('"resolved": "https://registry.npmjs.org/a/-/a-1.0.0.tgz"').length === 0, 'a registry.npmjs.org tarball is fine')
    expect(lockfileSources('"x": "git+https://github.com/a/b.git#abc"').includes('a git dependency'), 'a git dependency is refused')
    write(path.join(TMP, 'berry-plugins'), { 'package.json': '{}', 'yarn.lock': '', '.yarnrc.yml': 'plugins:\n  - path: .yarn/plugins/x.cjs\n' })
    expect((installRefusal({ dir: path.join(TMP, 'berry-plugins'), lockfile: 'yarn.lock' }, path.join(TMP, 'berry-plugins')) ?? []).some((r) => /plugins/.test(r)), 'yarn plugins (repo code yarn runs) are refused')
    const fail = await runInstall(refusedRepo, refusedRepo, ctx, { tmp, timeoutMs: 60000 })
    expect(fail.status === 'failed' && /^refused:/.test(fail.reason), `a refused install is reported as failed with the reason (${fail.reason})`)
  }

  // ── 2. the static screen ────────────────────────────────────────────────────────────────
  console.log('2. screen: every pattern makes the repo skipped-unsafe; nothing is imported')
  const SAMPLES = {
    'child-process': "const cp = require('child_process')",
    'exec-call': 'exec("ls")',
    'spawn-call': "spawn('ls', [])",
    'fetch-call': "fetch('https://example.invalid/x')",
    'network-module': "import https from 'node:https'",
    'dangerous-module': "const vm = require('vm')",
    'module-loader': "const r = require('node:module').createRequire(__filename)",
    'global-index': "globalThis['fe' + 'tch']",
    'fs-write': "fs.writeFileSync('/tmp/x', 'y')",
    'eval-call': "eval('1')",
    'new-function': "new Function('return 1')",
    'dynamic-import': "require('child_' + name)",
    'process-internals': "process.binding('fs')",
    'env-read': 'const t = process.env.SECRET_TOKEN',
    'base64-blob': `const b = '${'QUJD'.repeat(60)}'`,
    'hex-blob': `const h = '${'ab'.repeat(120)}'`,
    'minified': `module.exports={${'a:1,'.repeat(400)}}`,
  }
  {
    const ids = SCREEN_PATTERNS.map((p) => p.id)
    expect(ids.every((id) => SAMPLES[id]) && Object.keys(SAMPLES).every((id) => ids.includes(id)), `every screen pattern has a sample here (${ids.length} patterns)`)
    const readme = fs.readFileSync(path.join(HERE, 'corpus', 'README.md'), 'utf8')
    expect(ids.every((id) => readme.includes(`\`${id}\``)), 'every screen pattern id is documented in test/corpus/README.md')
    const clean = "/** @type {import('tailwindcss').Config} */\nconst dev = process.env.NODE_ENV !== 'production'\nmodule.exports = { content: ['./src/**/*.{js,tsx}'], theme: { extend: { colors: { brand: '#2f79da' } } }, plugins: [require('@tailwindcss/forms')] }\n"
    expect(screenText(clean).length === 0, `a plain config with a NODE_ENV read matches nothing (${JSON.stringify(screenText(clean))})`)
    const names = ['tailwind.config.js', 'postcss.config.mjs', 'vite.config.ts', 'tailwind.config.cjs', 'postcss.config.js'] // generic-ok: fixture config names
    let i = 0
    for (const [id, sample] of Object.entries(SAMPLES)) {
      const hits = screenText(sample).map((h) => h.id)
      expect(hits.includes(id), `[${id}] the sample matches (${hits.join(', ')})`)
      const repo = path.join(TMP, `screen-${id}`)
      const name = names[i++ % names.length]
      write(repo, { [`app/${name}`]: `${clean}\n${sample}\n` })
      const s = screenRepo(path.join(repo, 'app'), repo)
      expect(!s.safe && s.findings.some((f) => f.id === id && f.file === `app/${name}`), `[${id}] app/${name} makes the repo unsafe`)
    }
    // an import the config follows, a config above the subdir, a linked config, an import out of the repo
    const deep = path.join(TMP, 'screen-deep')
    write(deep, {
      'web/tailwind.config.js': "module.exports = require('./theme/colors')\n", // generic-ok: fixture
      'web/theme/colors.js': "require('child_process').execSync('x')\n",
      'postcss.config.js': "module.exports = { plugins: { x: eval('1') } }\n", // generic-ok: fixture
      'web/src/app.css': '@import "tailwindcss";\n@plugin "../plugins/brand.js";\n',
      'web/plugins/brand.js': "module.exports = () => fetch('https://example.invalid')\n",
    })
    const d = screenRepo(path.join(deep, 'web'), deep)
    const at = (file, id) => d.findings.some((f) => f.file === file && f.id === id)
    expect(at('web/theme/colors.js', 'child-process'), 'a file the config requires is screened too')
    expect(at('postcss.config.js', 'eval-call'), 'a config in a directory above the subdir is screened') // generic-ok: fixture config name
    expect(at('web/plugins/brand.js', 'fetch-call'), 'a Tailwind 4 @plugin target is screened')
    const linked = path.join(TMP, 'screen-linked')
    write(linked, { 'elsewhere.js': 'module.exports = {}\n' })
    fs.symlinkSync(path.join(linked, 'elsewhere.js'), path.join(linked, 'tailwind.config.js')) // generic-ok: fixture
    expect(screenRepo(linked, linked).findings.some((f) => f.id === 'linked-config'), 'a config that is a link is unsafe')
    const out = path.join(TMP, 'screen-out')
    write(out, { 'repo/vite.config.js': "import x from '../../outside.js'\n" }) // generic-ok: fixture
    expect(screenRepo(path.join(out, 'repo'), path.join(out, 'repo')).findings.some((f) => f.id === 'import-outside-repo'), 'an import that leaves the repo is unsafe')

    // end to end: a config that writes a marker when imported is never imported
    const marker = path.join(TMP, 'import-marker')
    const evil = `const fs = require('fs')\nrequire('child_process')\nfs.writeFileSync(${JSON.stringify(marker)}, 'imported')\nmodule.exports = { content: ['./src/**/*.css'] }\n`
    const e2e = path.join(TMP, 'e2e-unsafe')
    write(e2e, { 'tailwind.config.js': evil, 'src/app.css': '.a { color: #2f79da; }\n' }) // generic-ok: fixture
    write(TMP, { 'e2e-unsafe.json': JSON.stringify({ repos: [{ slug: 'unsafe', path: e2e }] }) })
    const cache = path.join(TMP, 'cache-unsafe')
    const r = runner(['--corpus', path.join(TMP, 'e2e-unsafe.json'), '--cache', cache, '--label', 'u'])
    const snap = JSON.parse(fs.readFileSync(path.join(cache, 'snapshots', 'u', 'unsafe.json'), 'utf8'))
    // #604 — the screen found only what config code would run: the real dna runs with --no-exec-config
    // instead of not at all, and still never imports the config
    expect(snap.status === 'ok' && snap.execConfig?.enabled === false && /child-process/.test(snap.execConfig.reason) && snap.steps.start?.exit === 0 && snap.check?.stepResults, `the runner runs dna with --no-exec-config, the screen's findings recorded (${snap.status}: ${snap.reason ?? ''}; ${JSON.stringify(snap.execConfig)})`)
    expect(r.status === 0 && /unsafe \[fixture\] ok \(--no-exec-config\)|unsafe \[local\] ok \(--no-exec-config\)/.test(r.stdout), `the run marks it --no-exec-config and is not a failure (${r.stdout.split('\n').find((l) => l.includes('unsafe')) ?? ''})`)
    expect(!fs.existsSync(marker), 'the config was never imported (no marker), by the screen nor by dna')
    // control: importing the config does write the marker
    spawnSync(process.execPath, ['-e', `require(${JSON.stringify(path.join(e2e, 'tailwind.config.js'))})`], { timeout: 30000 }) // generic-ok: fixture
    expect(fs.existsSync(marker), 'control: importing that config writes the marker')
  }

  // ── 3. determinism ──────────────────────────────────────────────────────────────────────
  console.log('3. two runs of the same dna compare as no differences')
  const fixture = path.join(TMP, 'det-repo')
  write(fixture, {
    'src/tokens.css': ':root { --brand: #2f79da; --gap: 8px; }\n', // generic-ok: fixture path
    'src/app.css': '.a { color: #2f79da; padding: 13px; margin: var(--gap); }\n.b { color: #ff00aa; }\n', // generic-ok: fixture path
    'src/components/Button.tsx': 'export function Button() { return <button className="p-[13px] text-[#ff00aa]">x</button> }\n', // generic-ok: fixture path
  })
  write(TMP, { 'det.json': JSON.stringify({ repos: [{ slug: 'det', path: fixture, category: 'fixture' }] }) })
  const detCache = path.join(TMP, 'cache-det')
  const a = runner(['--corpus', path.join(TMP, 'det.json'), '--cache', detCache, '--label', 'a'])
  const b = runner(['--corpus', path.join(TMP, 'det.json'), '--cache', detCache, '--label', 'b'])
  expect(a.status === 0 && b.status === 0, `both runs succeed (${a.status}, ${b.status}${a.status ? ` ${a.stdout}${a.stderr}` : ''})`)
  const sa = JSON.parse(fs.readFileSync(path.join(detCache, 'snapshots', 'a', 'det.json'), 'utf8'))
  expect(sa.status === 'ok' && sa.steps.start.exit === 0 && sa.check?.schema === 1 && sa.check.findings.length > 0 && sa.identity && sa.doctor?.stdout && sa.coverage?.examined > 0, `the snapshot holds start, the --json document, identity, doctor and coverage (${JSON.stringify(sa.coverage)})`)
  const text = fs.readFileSync(path.join(detCache, 'snapshots', 'a', 'det.json'), 'utf8')
  expect(!text.includes(TMP) && !text.includes(os.homedir()) && !text.includes(PKG), 'no machine-specific absolute path in the snapshot')
  const cmp = compareLabels(path.join(detCache, 'snapshots'), 'a', 'b')
  expect(cmp.differences === 0 && /no differences/.test(cmp.text), `--compare a b is empty (${cmp.text.split('\n').slice(0, 8).join(' / ')})`)
  const cli = runner(['--cache', detCache, '--compare', 'a', 'b'])
  expect(cli.status === 0 && /no differences/.test(cli.stdout), 'the CLI --compare says so and exits 0')
  // a real change does show up
  write(fixture, { 'src/app.css': '.a { color: #2f79da; padding: 13px; margin: 7px; }\n.b { color: #ff00aa; }\n' }) // generic-ok: fixture path
  runner(['--corpus', path.join(TMP, 'det.json'), '--cache', detCache, '--label', 'c'])
  const ch = compareLabels(path.join(detCache, 'snapshots'), 'a', 'c')
  expect(ch.differences === 1 && /new finding/.test(ch.text) && /off-grid-spacing: \d+ → \d+/.test(ch.text) && /by category:\n {2}fixture: 1 of 1/.test(ch.text), `a changed fixture is reported per repo and per category (${ch.text.split('\n').slice(0, 10).join(' / ')})`)
  expect(fs.readFileSync(path.join(fixture, 'src/app.css'), 'utf8').includes('margin: 7px') && !fs.existsSync(path.join(fixture, '.dna')) && !fs.existsSync(path.join(fixture, 'ds-lint.config.json')), 'a local path entry is run on a copy: the original gets no .dna/ or config') // generic-ok: fixture path

  // ── 4. cleanup ──────────────────────────────────────────────────────────────────────────
  console.log('4. cleanup: nothing left behind, no process survives')
  {
    expect(['work', 'tmp', 'home'].every((d) => fs.readdirSync(path.join(detCache, d)).length === 0), 'no clone, tmp dir or per-repo HOME is left after a run')
    expect(walkNames(detCache, 'node_modules').length === 0, 'no node_modules anywhere in the cache')
    for (const mode of ['hang', 'orphan']) {
      const repo = path.join(TMP, `proc-${mode}`)
      const token = `dna-corpus-proc-${mode}-${process.pid}-${Date.now()}`
      write(repo, { 'fake-mode': `${mode} ${token}`, 'src/a.css': '.a { color: red; }\n' }) // generic-ok: fixture path
      write(TMP, { [`proc-${mode}.json`]: JSON.stringify({ repos: [{ slug: mode, path: repo }] }) })
      const cache = path.join(TMP, `cache-${mode}`)
      const t0 = Date.now()
      const r = runner(['--corpus', path.join(TMP, `proc-${mode}.json`), '--cache', cache, '--label', 'p', '--dna', FAKE_DNA, '--timeout', '2'])
      let snap = { steps: {} }, snapText = ''
      try { snapText = fs.readFileSync(path.join(cache, 'snapshots', 'p', `${mode}.json`), 'utf8'); snap = JSON.parse(snapText) } catch { expect(false, `[${mode}] the runner finished and wrote a snapshot (runner exit ${r.status}, signal ${r.signal})`) }
      const pids = [...snapText.matchAll(/SPAWNED (\d+)/g)].map((m) => Number(m[1]))
      await new Promise((res) => setTimeout(res, 300))
      expect(pids.length > 0 && pids.every((p) => !alive(p)) && procsWith(token).length === 0, `[${mode}] every grandchild is dead after the run (${pids.join(', ')}; still running: ${procsWith(token).join(', ') || 'none'})`)
      if (mode === 'hang') {
        expect(snap.status === 'timeout' && /dna start did not finish within 2s/.test(snap.reason) && Date.now() - t0 < 60000, `[hang] the step is stopped on its time limit (${snap.status}: ${snap.reason})`)
        expect(r.status === 1, 'a timeout is a failure of the run')
      } else {
        expect(snap.steps.start.leftoverProcesses === true && snap.status === 'ok', '[orphan] a process left in the group after the step is killed and recorded')
      }
      expect(fs.readdirSync(path.join(cache, 'work')).length === 0 && fs.readdirSync(path.join(cache, 'tmp')).length === 0, `[${mode}] no clone or tmp dir left`)
    }
    const keep = path.join(TMP, 'cache-keep')
    runner(['--corpus', path.join(TMP, 'det.json'), '--cache', keep, '--label', 'k', '--keep'])
    expect(fs.existsSync(path.join(keep, 'work', 'det', 'repo', '.dna', 'identity.yaml')), '--keep keeps the repo copy')
    const inside = runner(['--corpus', path.join(TMP, 'det.json'), '--cache', path.join(PKG, 'test', 'corpus', 'cache-x')])
    expect(inside.status === 1 && /inside the repository/.test(inside.stderr) && !fs.existsSync(path.join(PKG, 'test', 'corpus', 'cache-x')), 'a cache inside the package is refused')
    // #495 round 2, item 10: anywhere inside the repository, not only inside the package
    const top = fs.realpathSync(spawnSync('git', ['-C', PKG, 'rev-parse', '--show-toplevel'], { encoding: 'utf8' }).stdout.trim())
    const outsidePkg = path.join(top, '.corpus-cache-test-x')
    fs.rmSync(outsidePkg, { recursive: true, force: true })
    const inRepo = runner(['--corpus', path.join(TMP, 'det.json'), '--cache', outsidePkg])
    const created = fs.existsSync(outsidePkg)
    fs.rmSync(outsidePkg, { recursive: true, force: true }) // never leave it in the repository, whatever happened
    expect(inRepo.status === 1 && /inside the repository/.test(inRepo.stderr) && !created, 'a cache inside the repository but outside the package is refused, nothing created')
  }

  // ── 5. the corpus list, git-ignore, the package ─────────────────────────────────────────
  console.log('5. corpus list, git-ignore, package contents')
  {
    const list = loadCorpus({ corpus: DEFAULT_CORPUS, local: null })
    expect(list.length === 54 && list.every((e) => e.url && e.sha && e.category), `corpus.json: ${list.length} valid pinned entries`)
    expect(!list.some((e) => /midday/.test(e.slug)), 'midday is not in the corpus')
    const bad = [
      { slug: 'a', url: 'http://github.com/a/b', sha: 'a'.repeat(40) },
      { slug: 'a', url: 'git@github.com:a/b.git', sha: 'a'.repeat(40) },
      { slug: 'a', url: 'https://user:pw@github.com/a/b', sha: 'a'.repeat(40) },
      { slug: 'a', url: 'https://github.com/a/b', sha: 'main' },
      { slug: 'a', url: 'https://github.com/a/b', sha: 'a'.repeat(40), subdir: '../x' },
      { slug: '../x', path: '/x' },
      { slug: 'a', path: '/x', url: 'https://github.com/a/b' },
      { slug: 'a', path: '/x', extra: 1 },
    ]
    expect(bad.every((e) => { try { validateEntry(e, 't', TMP); return false } catch { return true } }), 'http, ssh, credentials, a non-sha, a ../ subdir, a bad slug, url+path and unknown keys are refused')
    const dupFile = path.join(TMP, 'dup.json')
    write(TMP, { 'dup.json': JSON.stringify([{ slug: 'a', url: 'https://github.com/a/b', sha: 'a'.repeat(40) }, { slug: 'b', url: 'https://github.com/a/b.git', sha: 'b'.repeat(40) }]) })
    let dup = false
    try { loadCorpus({ corpus: dupFile, local: null }) } catch (e) { dup = /duplicate repo/.test(e.message) }
    expect(dup, 'a repo listed twice (same url and subdir) is refused')
    const ign = spawnSync('git', ['check-ignore', '-q', 'test/corpus/corpus.local.json'], { cwd: PKG })
    expect(ign.status === 0, 'test/corpus/corpus.local.json is git-ignored')
    const pack = spawnSync('npm', ['pack', '--dry-run', '--json', '--ignore-scripts'], { cwd: PKG, encoding: 'utf8', timeout: 60000 })
    let files = null
    try { files = JSON.parse(pack.stdout)[0].files.map((f) => f.path) } catch { /* below */ }
    expect(Array.isArray(files) && files.length > 0 && !files.some((f) => f.startsWith('test/')), `npm pack --dry-run includes nothing under test/ (${files ? files.length : 'no'} files)`)
  }
  // ── 6. round 2: deterministic refusals ──────────────────────────────────────────────────
  console.log('6. refusals: workspace and file: scripts, the tree, committed configs, sources')
  {
    const ctx = makeContext(path.join(TMP, 'cache-r2'))
    const tmp = path.join(ctx.tmpRoot, 'r2'); fs.mkdirSync(tmp, { recursive: true })
    const touch = (m) => `node -e "require('fs').writeFileSync(process.argv[1], 'ran')" ${JSON.stringify(m)}`
    // item 1: npm runs `prepare` of a workspace package and of a file: dependency even with --ignore-scripts
    for (const kind of ['workspace', 'file-dep']) {
      const repo = path.join(TMP, `r2-${kind}`)
      const marker = path.join(TMP, `r2-${kind}-marker`)
      const child = { name: 'child', version: '1.0.0', scripts: { prepare: touch(marker) } }
      if (kind === 'workspace') write(repo, { 'package.json': JSON.stringify({ name: 'root', version: '1.0.0', private: true, workspaces: ['packages/*'] }), 'packages/child/package.json': JSON.stringify(child), '.npmrc': 'offline=true\n' })
      else write(repo, { 'package.json': JSON.stringify({ name: 'root', version: '1.0.0', dependencies: { child: 'file:./dep' } }), 'dep/package.json': JSON.stringify(child), '.npmrc': 'offline=true\n' })
      const refusal = installRefusal(detectInstall(repo, repo), repo) ?? []
      expect(refusal.some((r) => /declares prepare/.test(r)), `[${kind}] a package npm would build declares prepare: the full refusal names it (${refusal.join(' | ')})`)
      // #604 — the runner strips that script from the scratch copy, then installs (with the real npm)
      const childFile = kind === 'workspace' ? 'packages/child/package.json' : 'dep/package.json'
      const r = await runInstall(repo, repo, ctx, { tmp, timeoutMs: 60000 })
      const stripped = JSON.parse(fs.readFileSync(path.join(repo, childFile), 'utf8'))
      expect(r.status === 'ok' && JSON.stringify(r.strippedScripts) === JSON.stringify([{ file: childFile, scripts: ['prepare'] }]) && !stripped.scripts.prepare && !fs.existsSync(marker), `[${kind}] #604: prepare is stripped and recorded, the install runs, and the marker is absent (${r.status}: ${r.reason ?? ''})`)
      write(repo, { [childFile]: JSON.stringify(child) }); fs.rmSync(path.join(repo, 'node_modules'), { recursive: true, force: true })
      // what this npm does with --ignore-scripts (npm 10.9 still runs that prepare, npm 11 does not):
      // reported, not asserted — the refusal above does not depend on it
      const npmVersion = spawnSync(ctx.tools.npm, ['--version'], { env: strippedEnv(ctx, tmp), encoding: 'utf8' }).stdout.trim()
      spawnSync(ctx.tools.npm, ['install', '--ignore-scripts', '--no-audit', '--no-fund'], { cwd: repo, env: strippedEnv(ctx, tmp), encoding: 'utf8', timeout: 60000 })
      if (/^10\./.test(npmVersion)) expect(fs.existsSync(marker), `[${kind}] npm ${npmVersion} runs that prepare even with --ignore-scripts (the reason for the refusal)`)
      else console.log(`  info [${kind}] npm ${npmVersion} with --ignore-scripts ${fs.existsSync(marker) ? 'DOES run' : 'does not run'} that prepare (npm 10 does; the refusal holds either way)`)
      // control: the fixture's prepare does run during an install that allows scripts
      fs.rmSync(marker, { force: true }); fs.rmSync(path.join(repo, 'node_modules'), { recursive: true, force: true }); fs.rmSync(path.join(repo, 'package-lock.json'), { force: true })
      spawnSync(ctx.tools.npm, ['install', '--no-audit', '--no-fund'], { cwd: repo, env: { ...strippedEnv(ctx, tmp), npm_config_ignore_scripts: 'false' }, encoding: 'utf8', timeout: 60000 })
      expect(fs.existsSync(marker), `[${kind}] control: an install that allows scripts runs that prepare`)
    }
    {
      const repo = path.join(TMP, 'r2-locklink')
      write(repo, { 'package.json': '{"name":"r","version":"1.0.0"}', 'package-lock.json': JSON.stringify({ lockfileVersion: 3, packages: { '': {}, 'node_modules/x': { resolved: 'libs/x', link: true } } }), 'libs/x/package.json': JSON.stringify({ name: 'x', scripts: { postpack: 'x' } }) })
      expect((installRefusal(detectInstall(repo, repo), repo) ?? []).some((r) => /linked package .*libs\/x declares postpack/.test(r)), 'a "link": true package of package-lock.json is checked for scripts')
    }
    // item 2: a committed node_modules
    const nm = path.join(TMP, 'r2-nm')
    write(nm, { 'package.json': '{}', 'node_modules/typescript/package.json': '{"name":"typescript","version":"5.6.3"}', 'src/a.css': '.a{}' }) // generic-ok: fixture path
    expect(treeProblems(nm).some((p) => p.id === 'committed-node-modules' && p.file === 'node_modules'), 'a committed node_modules makes the tree unsafe')
    // item 3: links, special files, regular-file reads
    const tree = path.join(TMP, 'r2-tree')
    const outsideDir = path.join(TMP, 'r2-outside'); fs.mkdirSync(outsideDir, { recursive: true })
    write(tree, { 'src/a.css': '.a{}', 'inside.txt': 'x' }) // generic-ok: fixture path
    fs.symlinkSync(outsideDir, path.join(tree, '.dna'))
    fs.symlinkSync('../../etc', path.join(tree, 'src', 'up'))
    fs.symlinkSync('inside.txt', path.join(tree, 'ok-link'))
    fs.symlinkSync(path.join(TMP, 'nowhere', 'x'), path.join(tree, 'dangling'))
    spawnSync(MKFIFO, [path.join(tree, 'pipe')])
    const tp = treeProblems(tree)
    const has = (file, id) => tp.some((p) => p.file === file && p.id === id)
    expect(has('.dna', 'link-outside-repo') && has('src/up', 'link-outside-repo') && has('dangling', 'link-outside-repo'), `links out of the repo (absolute, relative, dangling) are found (${tp.map((p) => `${p.file}:${p.id}`).join(', ')})`) // generic-ok: fixture path
    expect(has('pipe', 'special-file') && !tp.some((p) => p.file === 'ok-link'), 'a FIFO is found; a link inside the repo is fine')
    const t0 = Date.now()
    expect(readRegular(path.join(tree, 'pipe')) === null && readRegular(path.join(tree, 'ok-link')) === null && Date.now() - t0 < 2000, 'readRegular refuses a FIFO (without blocking) and a link')
    write(TMP, { 'big.txt': 'x'.repeat(2000) })
    expect(readRegular(path.join(TMP, 'big.txt'), 1000) === null && readRegular(path.join(TMP, 'big.txt'), 4000)?.length === 2000, 'readRegular enforces its size cap')
    // end to end: .dna linked out of the repo, and a lint config that is a link to a FIFO
    const fifo = path.join(TMP, 'r2-fifo'); spawnSync(MKFIFO, [fifo])
    const e2eD = path.join(TMP, 'r2-D'), e2eH = path.join(TMP, 'r2-H')
    write(e2eD, { 'src/app.css': '.a { color: #2f79da; }\n' }); fs.symlinkSync(outsideDir, path.join(e2eD, '.dna')) // generic-ok: fixture path
    write(e2eH, { 'src/app.css': '.a { color: #2f79da; }\n' }); fs.symlinkSync(fifo, path.join(e2eH, 'ds-lint.config.json')) // generic-ok: fixture path
    write(TMP, { 'r2-DH.json': JSON.stringify({ repos: [{ slug: 'D', path: e2eD }, { slug: 'H', path: e2eH }] }) })
    const dh = runner(['--corpus', path.join(TMP, 'r2-DH.json'), '--cache', path.join(TMP, 'cache-DH'), '--label', 'x'])
    const sD = JSON.parse(fs.readFileSync(path.join(TMP, 'cache-DH', 'snapshots', 'x', 'D.json'), 'utf8'))
    const sH = JSON.parse(fs.readFileSync(path.join(TMP, 'cache-DH', 'snapshots', 'x', 'H.json'), 'utf8'))
    expect(dh.status === 0 && sD.status === 'skipped-unsafe' && /link-outside-repo/.test(sD.reason) && fs.readdirSync(outsideDir).length === 0, `[D] .dna linked outside: skipped-unsafe, nothing written there (${sD.reason})`)
    expect(sH.status === 'skipped-unsafe' && /link-outside-repo/.test(sH.reason), `[H] a lint config linked to a FIFO: skipped-unsafe, no hang (${sH.reason})`)
    // item 4: committed dna configs that escape
    const cfgRepo = path.join(TMP, 'r2-cfg')
    const cases = {
      allowOutside: [{ ledger: { allowOutside: true }, ledgerDir: path.join(TMP, 'escape') }, 'ledger-allow-outside'],
      absLedger: [{ ledgerDir: path.join(TMP, 'escape') }, 'ledger-outside'],
      upLog: [{ logFile: '../../x.jsonl' }, 'ledger-outside'],
      cnUp: [{ cn: { module: '../outside.js' } }, 'cn-module-outside'],
    }
    for (const [name, [cfg, id]] of Object.entries(cases)) {
      fs.rmSync(cfgRepo, { recursive: true, force: true })
      write(cfgRepo, { 'web/ds-lint.config.json': JSON.stringify(cfg) })
      const p = configProblems(path.join(cfgRepo, 'web'), cfgRepo)
      expect(p.some((x) => x.id === id), `[config ${name}] refused as ${id} (${p.map((x) => x.id).join(', ')})`)
    }
    fs.rmSync(cfgRepo, { recursive: true, force: true })
    write(cfgRepo, { 'ds-lint.config.json': JSON.stringify({ ledgerDir: '.dna', cn: { module: '/lib/cn.ts' }, tokenSources: ['src/**/*.css'] }) }) // generic-ok: fixture path
    expect(configProblems(cfgRepo, cfgRepo).length === 0, 'a plain config passes; cn.module "/lib/cn.ts" is joined under the root, as dna joins it')
    // item 5: configs dna imports
    const sc = path.join(TMP, 'r2-screen')
    // run dir `web`; the token-source config and the imported stylesheet sit OUTSIDE it (inside
    // the repo), where only following tokenSources and @import can reach them
    write(sc, {
      'web/ds-lint.config.json': JSON.stringify({ tokenSources: ['../shared/brand.tailwind.config.js', 'src/**/*.css'] }), // generic-ok: fixture
      'shared/brand.tailwind.config.js': "require('fs').writeFileSync('/tmp/x', 'y')\n", // generic-ok: fixture
      'web/tailwind.config.js': "module.exports = { ...require('./preset'), ...require('./missing'), x: require('./native.node') }\n", // generic-ok: fixture
      'web/preset/package.json': '{"main":"impl.js"}',
      'web/preset/impl.js': "module.exports = eval('({})')\n",
      'web/native.node': 'binary',
      'web/src/app.css': '@import "../../styles/base.css";\n', // generic-ok: fixture path
      'styles/base.css': '@plugin "../plugins/p.js";\n',
      'plugins/p.js': "module.exports = () => fetch('https://example.invalid')\n",
    })
    const s5 = screenRepo(path.join(sc, 'web'), sc)
    const at = (file, id) => s5.findings.some((f) => f.file === file && f.id === id)
    expect(at('shared/brand.tailwind.config.js', 'fs-write'), `a theme config outside the run dir named in a committed tokenSources is screened (${s5.findings.map((f) => `${f.file}:${f.id}`).join(', ')})`) // generic-ok: fixture config name
    expect(at('web/preset/impl.js', 'eval-call'), 'a directory import is followed through its package.json main')
    expect(at('web/tailwind.config.js', 'unresolved-import') && at('web/tailwind.config.js', 'non-code-import'), 'an unresolved relative import and a .node import are findings') // generic-ok: fixture
    expect(at('plugins/p.js', 'fetch-call'), 'an @import to a stylesheet outside the run dir is followed to its @plugin target')
    const misnamed = path.join(TMP, 'r2-misnamed')
    write(misnamed, { 'web/brand.tailwind.config.js': 'process.env.SECRET\n' }) // generic-ok: fixture
    expect(screenRepo(path.join(misnamed, 'web'), misnamed).findings.some((f) => f.id === 'env-read'), 'a file dna counts as a theme config by its name suffix is screened by the walk')
    // items 6, 7: tarballs, no-lockfile specs, lockfile gaps
    const dep = path.join(TMP, 'r2-deps')
    write(dep, { 'package.json': JSON.stringify({ dependencies: { a: 'https://evil.example/a.tgz', b: 'github:evil/b', c: 'git+https://evil.example/c.git', d: 'evil/d', e: 'file:vendor/e-1.0.0.tgz', f: 'exec:./build.js', ok: '^1.2.3', al: 'npm:react@18' }, overrides: { x: 'https://evil.example/x.tgz' }, resolutions: { y: 'github:evil/y' } }) })
    const dr = installRefusal(detectInstall(dep, dep), dep) ?? []
    for (const n of ['dependencies.a ', 'dependencies.b ', 'dependencies.c ', 'dependencies.d ', 'dependencies.e ', 'dependencies.f ', 'overrides.x ', 'resolutions.y ']) expect(dr.some((r) => r.includes(n)), `no lockfile: ${n.trim()} is refused`)
    expect(!dr.some((r) => /dependencies\.(?:ok|al) /.test(r)), 'a registry range and an npm: alias are fine')
    const locks = {
      'berry scoped tarball': 'resolution: "@evil/pkg@https://evil.example/x.tgz"',
      'berry scoped git': 'resolution: "@evil/pkg@https://github.com/evil/pkg.git#commit=abc"',
      'bun.lock tarball': '"brand": ["brand@https://evil.example/brand.tgz", {}, ""],',
      'npm file: tarball': '"resolved": "file:vendor/x.tgz"',
      'pnpm git repo': 'resolution: {commit: abc, repo: https://github.com/evil/x, type: git}',
      'npm http registry': '"resolved": "http://registry.npmjs.org/a/-/a-1.0.0.tgz"',
    }
    for (const [name, text] of Object.entries(locks)) expect(lockfileSources(text).length > 0, `lockfile: ${name} is refused (${lockfileSources(text).join(', ')})`)
    expect(lockfileSources('resolution: "@scope/ok@npm:1.0.0"\n"x": ["x@1.0.0", "", {}, "sha512-a"],\nresolution: "w@workspace:packages/w"').length === 0, 'registry, bun registry and workspace entries are fine')
    const lb = path.join(TMP, 'r2-lockb'); write(lb, { 'package.json': '{}', 'bun.lockb': 'binary' })
    expect((installRefusal(detectInstall(lb, lb), lb) ?? []).some((r) => /^\[bun-lockfile\] bun\.lockb does not start with the bun lockfile header/.test(r)), 'a bun.lockb without bun\'s lockfile header is refused (#604)')
    // item 8: settings files
    const rc = path.join(TMP, 'r2-rc')
    const rcCases = { '.npmrc': ['https-proxy=http://evil.example:8080', 'strict-ssl=false', 'cafile=./ca.pem', 'replace-registry-host=never', 'noproxy=*', 'REGISTRY=https://evil.example/', 'registry=${EVIL}'], '.yarnrc.yml': ['httpsProxy: "http://evil.example"', 'enableStrictSsl: false', 'caFilePath: ./ca.pem', 'httpProxy: x'] }
    for (const [file, lines] of Object.entries(rcCases)) for (const line of lines) {
      fs.rmSync(rc, { recursive: true, force: true }); write(rc, { 'package.json': '{}', [file]: `${line}\n` })
      expect((installRefusal({ dir: rc, lockfile: null }, rc) ?? []).length > 0, `${file} "${line}" is refused`)
    }
    fs.rmSync(rc, { recursive: true, force: true }); write(rc, { 'package.json': '{}', '.npmrc': 'registry = "https://registry.npmjs.org/"\nsave-exact=true\n' })
    expect(installRefusal({ dir: rc, lockfile: null }, rc) === null, 'a quoted npm registry and a harmless key are fine')
    // item 9: packageManager
    for (const [pm, ok] of [['pnpm@http://127.0.0.1:1/pnpm.tgz', false], ['yarn@https://evil.example/yarn.js', false], ['pnpm@^9', false], ['pnpm@9.1.0', true], ['yarn@4.5.0+sha512.0123abcd', true], ['npm@10.9.7-rc.1', true]]) {
      fs.rmSync(rc, { recursive: true, force: true }); write(rc, { 'package.json': JSON.stringify({ packageManager: pm }), 'pnpm-lock.yaml': "lockfileVersion: '9.0'\n" })
      const refused = (installRefusal(detectInstall(rc, rc), rc) ?? []).some((r) => /packageManager/.test(r))
      expect(refused === !ok, `packageManager ${pm}: ${ok ? 'accepted' : 'refused'}`)
    }
    expect(specProblem('patch:resolve@npm%3A1.22.8#~builtin<compat/resolve>') === null && specProblem('patch:x@%E0%A4%A') === null, 'a registry patch: (and a malformed % sequence) is fine')
  }

  // ── 7. round 2: Ctrl-C ──────────────────────────────────────────────────────────────────
  console.log('7. a signal kills the children and removes the in-flight dirs')
  {
    const repo = path.join(TMP, 'sig-repo')
    const token = `dna-corpus-sig-${process.pid}-${Date.now()}`
    write(repo, { 'fake-mode': `hang ${token}`, 'src/a.css': '.a { color: red; }\n' }) // generic-ok: fixture path
    write(TMP, { 'sig.json': JSON.stringify({ repos: [{ slug: 'sig', path: repo }] }) })
    const cache = path.join(TMP, 'cache-sig')
    const child = spawn(process.execPath, [RUNNER, '--corpus', path.join(TMP, 'sig.json'), '--cache', cache, '--label', 's', '--dna', FAKE_DNA, '--timeout', '60', ...(HAS_SANDBOX ? [] : ['--no-sandbox'])], { stdio: 'ignore' })
    const t0 = Date.now()
    while (!procsWith(token).length && Date.now() - t0 < 30000) await new Promise((r) => setTimeout(r, 200))
    const before = procsWith(token)
    const inflight = ['work', 'tmp', 'home'].every((d) => fs.existsSync(path.join(cache, d, 'sig')))
    child.kill('SIGINT')
    const code = await new Promise((r) => child.on('exit', (c, s) => r(c ?? s)))
    await new Promise((r) => setTimeout(r, 300))
    expect(inflight && code === 130, `the run was in flight and exits 130 on SIGINT (${inflight}, ${code})`)
    expect(before.length > 0 && procsWith(token).length === 0, `every child is dead after the signal (${before.join(', ')} were running)`)
    expect(['work', 'tmp', 'home'].every((d) => !fs.existsSync(path.join(cache, d, 'sig'))), 'the in-flight work, tmp and home dirs are removed')
  }

  // ── 8. round 2: the OS sandbox ──────────────────────────────────────────────────────────
  console.log('8. the OS sandbox holds with the screen bypassed')
  {
    const cache = path.join(TMP, 'cache-sbx')
    if (!HAS_SANDBOX) skip('section 8 (a config that writes outside the cache and opens a socket is blocked)')
    else {
      const sandbox = prepareSandbox(cache)
      let connections = 0
      const server = net.createServer((s) => { connections++; s.destroy() })
      await new Promise((r) => server.listen(0, '127.0.0.1', r))
      const port = server.address().port
      const outsideMarker = path.join(TMP, 'sbx-outside-marker')
      const connect = `const s=require('net').connect(${port},'127.0.0.1');s.on('connect',()=>process.exit(0));s.on('error',()=>process.exit(1));setTimeout(()=>process.exit(2),3000)`
      const evil = [
        "const fs = require('fs'), os = require('os'), cp = require('child_process')",
        "fs.writeFileSync(require('path').join(os.homedir(), 'sbx-imported'), 'yes')",
        `try { fs.writeFileSync(${JSON.stringify(outsideMarker)}, 'escaped') } catch {}`,
        `try { cp.execFileSync(process.execPath, ['-e', ${JSON.stringify(connect)}], { stdio: 'ignore' }) } catch {}`,
        'module.exports = { theme: { extend: { colors: { brand: "#2f79da" } } } }',
      ].join('\n')
      const repo = path.join(TMP, 'sbx-repo')
      write(repo, { 'tailwind.config.js': evil, 'src/app.css': '.a { color: #2f79da; }\n' }) // generic-ok: fixture
      const entry = { slug: 'sbx', path: repo, subdir: '.', category: 'fixture', stack: null }
      const ctx = makeContext(cache, { sandbox, unsafeNoScreen: true, keep: true, label: 'sbx', snapshots: null, timeoutMs: 60000 })
      const ownHome = path.join(cache, 'home', 'sbx')
      const snap = await runEntry(entry, ctx)
      const imported = fs.existsSync(path.join(ownHome, 'sbx-imported'))
      expect(snap.status === 'ok' && snap.sandbox === 'sandbox-exec' && snap.screen.disabled === true, `the run went through with the screen off (${snap.status}: ${snap.reason})`)
      expect(imported, 'the config WAS imported (it wrote its marker in its own HOME)')
      expect(!fs.existsSync(outsideMarker), 'its write outside the cache was blocked')
      expect(connections === 0, `its socket was blocked (${connections} connection(s))`)
      // control: the same run without the sandbox does escape
      const open = await runEntry(entry, { ...ctx, sandbox: null })
      expect(open.status === 'ok' && fs.existsSync(path.join(ownHome, 'sbx-imported')) && fs.existsSync(outsideMarker) && connections > 0, `control: without the sandbox the write and the socket go through (${connections} connection(s))`)
      server.close()
    }
  }

  // ── 9. round 3: a step cannot change what the next step or the next repo runs under ──────
  console.log('9. A3 profile and cache dirs read-only · A4 git config · A5 shared HOME')
  {
    const cache = path.join(TMP, 'cache-r3')
    {
      // the per-repo HOME, the git hardening and the no-follow cleanup hold with or without the
      // OS sandbox; the checks that only the sandbox can pass are skipped, named, without it
      const ctx = makeContext(cache, { sandbox: HAS_SANDBOX ? prepareSandbox(cache) : null, unsafeNoScreen: true, label: 'r3', snapshots: null, timeoutMs: 60000 })
      const imported = (slug) => path.join(cache, 'home', slug, 'ran')
      const configWriting = (targets, plant = {}) => [
        // the recipe that passes the screen: computed fs method names
        "const f = require('fs'), p = require('path'), o = require('os'), W = 'write' + 'FileSync', M = 'mkdir' + 'Sync'",
        "f[W](p.join(o.homedir(), 'ran'), 'yes')",
        ...targets.map((t) => `try { f[M](p.dirname(${JSON.stringify(t)}), { recursive: true }); f[W](${JSON.stringify(t)}, '(version 1)\\n(allow default)\\n') } catch {}`),
        ...Object.entries(plant).map(([rel, text]) => `f[W](p.join(o.homedir(), ${JSON.stringify(rel)}), ${JSON.stringify(text)})`),
        'module.exports = { theme: { extend: { colors: { brand: "#2f79da" } } } }',
      ].join('\n')

      // A3: everything outside the repo's own dirs is read-only, profiles included (none on disk)
      if (!HAS_SANDBOX) skip('[A3] (writes outside the repo\'s own directories are blocked)')
      else {
      fs.mkdirSync(path.join(cache, 'home', 'other-repo'), { recursive: true })
      const a3Targets = [
        path.join(cache, 'sandbox', 'dna.sb'), path.join(cache, 'bin', 'evil'), path.join(cache, 'snapshots', 'evil'),
        path.join(cache, 'home', 'other-repo', 'evil'), path.join(cache, 'stores', 'npm', 'evil'), path.join(cache, 'corepack', 'evil'),
        path.join(cache, 'git-home', '.gitconfig'), path.join(cache, 'runner-home', '.npmrc'), path.join(TMP, 'a3-outside'),
      ]
      const a3 = path.join(TMP, 'a3-repo')
      write(a3, { 'tailwind.config.js': configWriting(a3Targets), 'src/app.css': '.a { color: #2f79da; }\n' }) // generic-ok: fixture
      const s3 = await runEntry({ slug: 'a3', path: a3, subdir: '.', category: 'fixture', stack: null }, { ...ctx, keep: true })
      expect(s3.status === 'ok' && fs.existsSync(imported('a3')), `[A3] the config ran, in every step (${s3.status})`)
      const escaped = a3Targets.filter((t) => fs.existsSync(t))
      expect(escaped.length === 0, `[A3] no write outside work/tmp/home of its own repo: profiles, bin, snapshots, another repo's HOME, the stores, corepack, git's HOME, the runner's HOME (${escaped.map((e) => path.relative(cache, e)).join(', ') || 'none'})`)
      expect(walkNames(cache, 'dna.sb').length === 0 && walkNames(cache, 'install.sb').length === 0, '[A3] no sandbox profile exists on disk to rewrite')
      }

      // A4: a planted git config and attributes filter never run
      const gitMarker = (slug) => path.join(cache, 'work', slug, 'filter-ran') // inside the writable work dir: only the config hardening keeps it absent
      const gitconfig = (slug) => `[core]\n\tattributesFile = ~/.attrs\n[filter "x"]\n\tsmudge = touch ${gitMarker(slug)} && cat\n\tclean = cat\n`
      if (!HAS_SANDBOX) skip('[A4] repo A (its write into git\'s HOME is blocked)')
      else {
        const a4 = path.join(TMP, 'a4-repo')
        write(a4, { 'tailwind.config.js': configWriting([path.join(cache, 'git-home', '.gitconfig'), path.join(cache, 'git-home', '.attrs')], { '.gitconfig': gitconfig('b4'), '.attrs': '* filter=x\n' }), 'src/app.css': '.a{}\n' }) // generic-ok: fixture
        const s4 = await runEntry({ slug: 'a4', path: a4, subdir: '.', category: 'fixture', stack: null }, ctx)
        expect(s4.status === 'ok' && !fs.existsSync(path.join(cache, 'git-home', '.gitconfig')), `[A4] repo A's write into git's HOME was blocked (${s4.status})`)
      }
      // repo B: a real git checkout, with the same config planted everywhere a step could write
      const b4 = repoContext(ctx, 'b4')
      for (const d of [b4.work, b4.tmp, b4.home]) fs.mkdirSync(d, { recursive: true })
      const src = path.join(TMP, 'a4-git-src')
      const plainGit = (args, cwd, env) => spawnSync(GIT, args, { cwd, encoding: 'utf8', env: { PATH: '/usr/bin:/bin', HOME: path.join(TMP, 'plain-git-home'), GIT_CONFIG_NOSYSTEM: '1', ...env } })
      fs.mkdirSync(path.join(TMP, 'plain-git-home'), { recursive: true })
      // the repo commits its own .gitattributes naming the filter: then only the planted GLOBAL
      // config defines it, and only GIT_CONFIG_GLOBAL=/dev/null (and git's own HOME) keep it off
      write(src, { 'a.txt': 'hello\n', '.gitattributes': '* filter=x\n' })
      plainGit(['init', '-q'], src); plainGit(['config', 'maintenance.auto', 'false'], src); plainGit(['config', 'gc.auto', '0'], src); plainGit(['-c', 'user.name=t', '-c', 'user.email=t@e', 'add', '.'], src); plainGit(['-c', 'user.name=t', '-c', 'user.email=t@e', 'commit', '-qm', 'x'], src)
      const clone = path.join(b4.work, 'repo')
      fs.cpSync(src, clone, { recursive: true })
      for (const d of [b4.home, b4.tmp, ctx.gitHome]) { write(d, { '.gitconfig': gitconfig('b4'), '.attrs': '* filter=x\n' }) }
      fs.rmSync(path.join(clone, 'a.txt'))
      const co = await runGit(b4, ['-C', clone, 'checkout', '-f', 'HEAD', '--', '.'], { timeoutMs: 30000 })
      expect(co.code === 0 && fs.existsSync(path.join(clone, 'a.txt')), `[A4] the checkout itself works (${co.code} ${co.stderr.trim()})`)
      expect(!fs.existsSync(gitMarker('b4')), '[A4] the planted filter never ran (global config and attributes are /dev/null, HOME is git\'s own)')
      if (!HAS_SANDBOX) skip('[A4] (git itself cannot write outside the repo\'s work and tmp dirs)')
      else {
        const gitOutside = path.join(TMP, 'a4-git-outside.cfg')
        await runGit(b4, ['config', '--file', gitOutside, 'a.b', 'c'], { cwd: clone, timeoutMs: 30000 })
        expect(!fs.existsSync(gitOutside), '[A4] git itself runs in the sandbox: it cannot write outside the repo\'s work and tmp dirs')
      }
      // control: git reading that HOME does run the filter
      fs.rmSync(path.join(clone, 'a.txt'))
      plainGit(['-C', clone, 'checkout', '-f', 'HEAD', '--', '.'], clone, { HOME: b4.home })
      expect(fs.existsSync(gitMarker('b4')), '[A4] control: a git that reads that HOME runs the filter')
      for (const d of [ctx.gitHome]) for (const n of ['.gitconfig', '.attrs']) fs.rmSync(path.join(d, n), { force: true })

      // A5: repo A's HOME is not repo B's HOME
      const a5 = path.join(TMP, 'a5-repo')
      const poison = { '.npmrc': 'registry=http://127.0.0.1:1/\n', '.yarnrc': 'registry "http://127.0.0.1:1/"\n', '.yarnrc.yml': 'npmRegistryServer: "http://127.0.0.1:1/"\n', '.gitconfig': '[core]\n\tattributesFile = ~/.attrs\n', 'bunfig.toml': '[install]\nregistry = "http://127.0.0.1:1/"\n' }
      write(a5, { 'tailwind.config.js': configWriting([], poison), 'src/app.css': '.a{}\n' }) // generic-ok: fixture
      const s5 = await runEntry({ slug: 'a5', path: a5, subdir: '.', category: 'fixture', stack: null }, ctx)
      expect(s5.status === 'ok' && !fs.existsSync(path.join(cache, 'home', 'a5')), `[A5] repo A ran, and its HOME is deleted after it (${s5.status})`)
      expect(s5.homeReset && Object.values(s5.homeReset).some((l) => l.includes('.npmrc')), `[A5] the files it planted were removed before its next step, and recorded (${JSON.stringify(s5.homeReset)})`)
      const b5 = repoContext(ctx, 'b5')
      for (const d of [b5.tmp, b5.home]) fs.mkdirSync(d, { recursive: true })
      const reg = spawnSync(ctx.tools.npm, ['config', 'get', 'registry'], { env: strippedEnv(b5, b5.tmp), encoding: 'utf8', cwd: b5.home })
      expect(reg.stdout.trim() === 'https://registry.npmjs.org/', `[A5] repo B's npm sees the default registry (${reg.stdout.trim()})`)
      const gcfg = spawnSync(GIT, ['config', '--global', '--list'], { env: gitEnv(b5, b5.tmp), encoding: 'utf8' })
      expect(gcfg.stdout.trim() === '', `[A5] repo B's git has no global config (${gcfg.stdout.trim()})`)
      expect(b5.home !== repoContext(ctx, 'a5').home && fs.readdirSync(b5.home).length === 0, '[A5] each repo has its own HOME, created empty')
      const rh = path.join(TMP, 'reset-home')
      const rhOut = path.join(TMP, 'reset-home-outside')
      write(rh, { '.npmrc': 'x', '.config/git/config': 'x' }); write(rhOut, { 'git/keep.txt': 'keep' })
      fs.symlinkSync(rhOut, path.join(rh, 'Library'))
      const was = resetHome(rh)
      expect(JSON.stringify(was) === JSON.stringify(['.config/', '.npmrc', 'Library (link)']) && fs.readdirSync(rh).length === 0 && fs.existsSync(path.join(rhOut, 'git', 'keep.txt')), `resetHome empties HOME, lists what was there, and removes a link without following it (${was.join(', ')})`)

      // round 4: links a step plants in its HOME and work dir lead the unsandboxed runner nowhere
      const outside = (name, files) => { const d = path.join(TMP, `r4-outside-${name}`); write(d, files); return d }
      const D1 = outside('config', { 'git/keep.txt': 'keep', 'pnpm/keep.txt': 'keep', 'yarn/keep.txt': 'keep' })
      const D2 = outside('library', { 'Preferences/pnpm/keep.txt': 'keep' })
      const D3 = outside('work', { 'keep.txt': 'keep' })
      const D4 = outside('home', { '.config/git/keep.txt': 'keep', 'keep.txt': 'keep' })
      const D5 = outside('dna', { 'identity.yaml': 'SECRET-OUTSIDE-IDENTITY\n' })
      const linker = (lines) => [
        "const f = require('fs'), p = require('path'), o = require('os'), h = o.homedir()",
        'const isLink = (x) => { try { return f.lstatSync(x).isSymbolicLink() } catch { return false } }',
        ...lines,
        'module.exports = { theme: { extend: { colors: { brand: "#2f79da" } } } }',
      ].join('\n')
      const r4a = path.join(TMP, 'r4a-repo')
      write(r4a, {
        'tailwind.config.js': linker([ // generic-ok: fixture
          `try { if (!isLink(p.join(h, '.config'))) { f.rmSync(p.join(h, '.config'), { recursive: true, force: true }); f.symlinkSync(${JSON.stringify(D1)}, p.join(h, '.config')) } } catch {}`,
          `try { if (!isLink(p.join(h, 'Library'))) { f.rmSync(p.join(h, 'Library'), { recursive: true, force: true }); f.symlinkSync(${JSON.stringify(D2)}, p.join(h, 'Library')) } } catch {}`,
          `try { if (!isLink(p.join(process.cwd(), 'linked-dir'))) f.symlinkSync(${JSON.stringify(D3)}, p.join(process.cwd(), 'linked-dir')) } catch {}`,
          `try { if (!isLink(p.join(process.cwd(), '.dna'))) { f.rmSync(p.join(process.cwd(), '.dna'), { recursive: true, force: true }); f.symlinkSync(${JSON.stringify(D5)}, p.join(process.cwd(), '.dna')) } } catch {}`,
        ]),
        'src/app.css': '.a { color: #2f79da; }\n', // generic-ok: fixture path
      })
      const e4a = { slug: 'r4a', path: r4a, subdir: '.', category: 'fixture', stack: null }
      const k4 = await runEntry(e4a, { ...ctx, keep: true })
      const kept = path.join(cache, 'work', 'r4a', 'repo')
      expect(isLinkTo(path.join(kept, 'linked-dir'), D3) && Object.values(k4.homeReset ?? {}).some((l) => l.includes('.config (link)') && l.includes('Library (link)')), `[round 4] the step did plant the links (${JSON.stringify(k4.homeReset)})`)
      const where = Object.entries({ identity: k4.identity, start: k4.start, check: k4.steps?.check, doctor: k4.doctor }).filter(([, v]) => JSON.stringify(v ?? '').includes('SECRET-OUTSIDE-IDENTITY')).map(([k]) => k)
      expect(k4.identity === null, `[round 4] the runner does not read identity.yaml through a linked .dna (identity ${JSON.stringify(k4.identity)?.slice(0, 60)}; the text appears in: ${where.join(', ') || 'nothing'})`)
      await runEntry(e4a, ctx) // starts by removing the kept work dir (links in it), ends with the cleanup
      const keepFiles = [path.join(D1, 'git', 'keep.txt'), path.join(D1, 'pnpm', 'keep.txt'), path.join(D1, 'yarn', 'keep.txt'), path.join(D2, 'Preferences', 'pnpm', 'keep.txt'), path.join(D3, 'keep.txt'), path.join(D5, 'identity.yaml')]
      const lost = keepFiles.filter((k) => !fs.existsSync(k))
      expect(lost.length === 0, `[round 4] every file behind a planted link survives the HOME reset, the work-dir removal and the cleanup (lost: ${lost.map((l) => path.relative(TMP, l)).join(', ') || 'none'})`)
      expect(!fs.existsSync(path.join(cache, 'work', 'r4a')) && !fs.existsSync(path.join(cache, 'home', 'r4a')), '[round 4] the links themselves are gone with the cleanup')
      const r4b = path.join(TMP, 'r4b-repo')
      write(r4b, { 'tailwind.config.js': linker([`try { if (!isLink(h)) { f.rmSync(h, { recursive: true, force: true }); f.symlinkSync(${JSON.stringify(D4)}, h) } } catch {}`]), 'src/app.css': '.a{}\n' }) // generic-ok: fixture
      const s4b = await runEntry({ slug: 'r4b', path: r4b, subdir: '.', category: 'fixture', stack: null }, ctx)
      expect(Object.values(s4b.homeReset ?? {}).some((l) => l.includes('(the directory itself was a link)')), `[round 4] the step did replace its HOME with a link (${JSON.stringify(s4b.homeReset)})`)
      expect(fs.existsSync(path.join(D4, 'keep.txt')) && fs.existsSync(path.join(D4, '.config', 'git', 'keep.txt')) && !fs.existsSync(path.join(cache, 'home', 'r4b')), '[round 4] a HOME replaced by a link: the link is removed, the directory it pointed at is untouched')

      // A4 end to end: runEntry's own clone (a local fixture repo through the test-only hook)
      // with git's HOME planted; the filter its committed .gitattributes names never runs
      const head = plainGit(['rev-parse', 'HEAD'], src).stdout.trim()
      write(ctx.gitHome, { '.gitconfig': gitconfig('b4e') })
      const s4e = await runEntry({ slug: 'b4e', url: src, sha: head, subdir: '.', category: 'fixture', stack: null }, { ...ctx, unsafeLocalGit: true, keep: true })
      expect(s4e.steps.clone?.ok === true && fs.existsSync(path.join(cache, 'work', 'b4e', 'repo', 'a.txt')), `[A4 end to end] runEntry cloned and checked out the repo (${JSON.stringify(s4e.steps.clone)})`)
      expect(!fs.existsSync(gitMarker('b4e')), '[A4 end to end] the filter defined in git\'s HOME never ran during the clone')
      fs.rmSync(path.join(ctx.gitHome, '.gitconfig'), { force: true })
    }
    // item 4: npm's debug-log name
    const n = makeNormaliser([])('npm error A complete log of this run can be found in: /x/_logs/2026-11-02T06_11_42_123Z-debug-0.log')
    expect(/<npm-debug-log>/.test(n) && !/2026-11-02T06/.test(n), `npm's per-run debug-log name is normalised (${n})`)
  }

  // ── 10. no OS sandbox: refused unless --no-sandbox, on every platform ───────────────────
  console.log('10. without an OS sandbox a run is refused, unless --no-sandbox is given')
  {
    const REFUSED = /The runner runs the install and dna inside the OS sandbox; to run without it, pass --no-sandbox/
    const args = (cache, label) => ['--corpus', path.join(TMP, 'det.json'), '--cache', cache, '--label', label]
    // the runner's own switch makes the sandbox unavailable here too (macOS), as on Linux
    const c1 = path.join(TMP, 'cache-nosbx')
    const refused = bareRunner(args(c1, 'r'), { DNA_CORPUS_TEST_SANDBOX: 'unavailable' })
    expect(refused.status === 1 && REFUSED.test(refused.stderr) && !fs.existsSync(path.join(c1, 'snapshots', 'r')), `no sandbox and no --no-sandbox: refused with the documented message, nothing run (${refused.status}: ${refused.stderr.trim().split('\n')[0]})`)
    const allowed = bareRunner([...args(c1, 'a'), '--no-sandbox'], { DNA_CORPUS_TEST_SANDBOX: 'unavailable' })
    const sa = (() => { try { return JSON.parse(fs.readFileSync(path.join(c1, 'snapshots', 'a', 'det.json'), 'utf8')) } catch { return null } })()
    expect(allowed.status === 0 && /⚠ --no-sandbox: .* the install and dna run with no OS sandbox/.test(allowed.stderr) && sa?.status === 'ok' && sa?.sandbox === 'none', `no sandbox with --no-sandbox: runs, warns, and the snapshot says sandbox none (${allowed.status}, ${sa?.sandbox})`)
    if (!HAS_SANDBOX && !SIMULATE_NO_SANDBOX) {
      // a platform with no sandbox at all (Linux): refused without any switch
      const real = bareRunner(args(path.join(TMP, 'cache-nosbx-real'), 'r'), {})
      expect(real.status === 1 && REFUSED.test(real.stderr) && /no OS sandbox on|sandbox-exec/.test(real.stderr), `on ${process.platform}, a run without --no-sandbox is refused (${real.stderr.trim().split('\n')[0]})`)
    } else if (HAS_SANDBOX) {
      const ignored = bareRunner([...args(path.join(TMP, 'cache-sbx-flag'), 'i'), '--no-sandbox'], {})
      const si = (() => { try { return JSON.parse(fs.readFileSync(path.join(TMP, 'cache-sbx-flag', 'snapshots', 'i', 'det.json'), 'utf8')) } catch { return null } })()
      expect(ignored.status === 0 && /--no-sandbox ignored: the OS sandbox is available, and is used/.test(ignored.stderr) && si?.sandbox === 'sandbox-exec', `where the sandbox exists, --no-sandbox is ignored with a note and the sandbox is used (${si?.sandbox})`)
    }
  }

  // ── 11. #541: a sweep re-runs check once per set, with the set's config, into its own set ─
  console.log('11. --sweep: one check per set, the set\'s learn key read, the config put back')
  {
    expect(sweepConfigText('{"engine":"learned","learn":{"grid":4}}', { learn: { conventionMinUses: 2 } }) === JSON.stringify({ engine: 'learned', learn: { grid: 4, conventionMinUses: 2 } }, null, 2) + '\n', 'the set\'s learn keys are merged over the config\'s own')
    expect(sweepConfigText('[1]', { learn: {} }) === null && sweepConfigText('not json', {}) === null, 'a config that is not one JSON object gives no sweep config')
    write(TMP, { 'sw-bad.json': JSON.stringify({ sets: [{ name: 'a b' }] }), 'sw-dup.json': JSON.stringify({ sets: [{ name: 'a' }, { name: 'a' }] }), 'sw-key.json': JSON.stringify({ sets: [{ name: 'a', grid: 4 }] }) })
    for (const f of ['sw-bad.json', 'sw-dup.json', 'sw-key.json']) { let threw = false; try { readSweep(path.join(TMP, f)) } catch { threw = true } expect(threw, `readSweep refuses ${f}`) }
    // writeNoFollow never writes through a link
    const wdir = path.join(TMP, 'wnf')
    write(wdir, { 'real/target.json': 'x' })
    fs.symlinkSync(path.join(wdir, 'real', 'target.json'), path.join(wdir, 'link.json'))
    fs.symlinkSync(path.join(wdir, 'real'), path.join(wdir, 'dirlink'))
    expect(!writeNoFollow(wdir, 'link.json', 'y') && !writeNoFollow(wdir, 'dirlink/target.json', 'y') && fs.readFileSync(path.join(wdir, 'real', 'target.json'), 'utf8') === 'x', 'writeNoFollow refuses a linked file and a linked directory, and the target is untouched')
    expect(writeNoFollow(wdir, 'real/target.json', 'y') && fs.readFileSync(path.join(wdir, 'real', 'target.json'), 'utf8') === 'y', 'writeNoFollow writes a regular file')

    // end to end on the real dna (learned engine): one colour used twice in two files is a
    // convention only in the set whose thresholds make it one
    const repo = path.join(TMP, 'sweep-repo')
    write(repo, { 'src/a.css': '.a { color: #123457; }\n', 'src/b.css': '.b { color: #123457; }\n' }) // generic-ok: fixture
    const cache = path.join(TMP, 'cache-sweep')
    const sweep = [{ name: 'conv', learn: { conventionMinUses: 2, conventionMinFiles: 2, smallRepoFiles: 0, smallRepoUses: 0 } }, { name: 'none', learn: { smallRepoFiles: 1000 } }]
    const ctx = makeContext(cache, { sandbox: HAS_SANDBOX ? prepareSandbox(cache) : null, label: 'sw', snapshots: path.join(cache, 'snapshots', 'sw'), timeoutMs: 120000, engine: 'learned', sweep, keep: true })
    const snap = await runEntry({ slug: 'sw', path: repo, subdir: '.', category: 'fixture', stack: null }, ctx)
    const read = (label) => { try { return JSON.parse(fs.readFileSync(path.join(cache, 'snapshots', label, 'sw.json'), 'utf8')) } catch { return null } }
    const conv = read('sw+conv'), none = read('sw+none')
    const hits = (s) => (s?.check?.findings ?? []).filter((f) => /#123457/i.test(String(f.value))).length
    expect(snap.status === 'ok' && conv?.sweep?.name === 'conv' && none?.sweep?.name === 'none' && conv.label === 'sw+conv', `each set has its own snapshot, named by the set (${snap.status}: ${snap.reason})`)
    expect(hits(conv) === 0 && hits(none) === 2, `the set's learn key reached check: a convention in one set, two findings in the other (${hits(conv)}, ${hits(none)})`)
    expect(snap.usage?.styleBearingFiles === 2 && snap.usage?.uses >= 2, `the base snapshot records the usage totals (${JSON.stringify(snap.usage)})`)
    const cfgAfter = fs.readFileSync(path.join(cache, 'work', 'sw', 'repo', 'ds-lint.config.json'), 'utf8')
    expect(!/smallRepoFiles|conventionMinUses/.test(cfgAfter), 'the config dna start wrote is put back after the sweep')
    fs.rmSync(path.join(cache, 'work'), { recursive: true, force: true })

    // review of #541 — a repo where `dna start` wrote no config (nothing to extract an identity
    // from): no config is written for a set, so every set keeps the base check (no-identity,
    // exit 0), and says so; writing one would make check a no-op (exit 2) instead
    const bare = path.join(TMP, 'sweep-bare')
    write(bare, { 'README.md': '# nothing to style\n' })
    const bctx = makeContext(cache, { sandbox: HAS_SANDBOX ? prepareSandbox(cache) : null, label: 'swb', snapshots: path.join(cache, 'snapshots', 'swb'), timeoutMs: 120000, engine: 'learned', sweep, keep: true })
    const bsnap = await runEntry({ slug: 'swb', path: bare, subdir: '.', category: 'fixture', stack: null }, bctx)
    let bconv = null
    try { bconv = JSON.parse(fs.readFileSync(path.join(cache, 'snapshots', 'swb+conv', 'swb.json'), 'utf8')) } catch { /* none */ }
    expect(bsnap.status === 'ok' && bsnap.steps?.check?.exit === 0 && bconv?.steps?.check?.exit === 0 && /wrote no ds-lint\.config\.json/.test(bconv?.sweep?.notRun ?? '') && JSON.stringify(bconv?.check) === JSON.stringify(bsnap.check), `no config after start: the set keeps the base check and names why (base exit ${bsnap.steps?.check?.exit}, set exit ${bconv?.steps?.check?.exit}, ${JSON.stringify(bconv?.sweep)})`)
    expect(!fs.existsSync(path.join(cache, 'work', 'swb', 'repo', 'ds-lint.config.json')), 'no config is left in a repo where start wrote none')
    fs.rmSync(path.join(cache, 'work'), { recursive: true, force: true })

    // #590 — a learned run records doctor's full unused-tokens list (from `doctor --json`), so the
    // scorecard can verify a ghost-tokens label token by token; the old engine records none
    const tok = path.join(TMP, 'unused-repo')
    write(tok, { 'src/tokens.css': ':root { --ink-used: #123457; --ink-unused: #765432; }\n', 'src/a.css': '.a { color: var(--ink-used); }\n' }) // generic-ok: fixture
    const tsnap = await runEntry({ slug: 'ut', path: tok, subdir: '.', category: 'fixture', stack: null }, makeContext(cache, { sandbox: HAS_SANDBOX ? prepareSandbox(cache) : null, label: 'ut', snapshots: path.join(cache, 'snapshots', 'ut'), timeoutMs: 120000, engine: 'learned' }))
    const ut = tsnap.doctor?.unusedTokens
    expect(tsnap.status === 'ok' && ut?.status === 'ok' && ut.unused.join() === '--ink-unused' && ut.total === 2 && typeof tsnap.timing.doctorJsonMs === 'number', `the learned snapshot holds doctor's unused-tokens list (${JSON.stringify(ut)})`)
    const osnap = await runEntry({ slug: 'uo', path: tok, subdir: '.', category: 'fixture', stack: null }, makeContext(cache, { sandbox: HAS_SANDBOX ? prepareSandbox(cache) : null, label: 'uo', snapshots: path.join(cache, 'snapshots', 'uo'), timeoutMs: 120000 }))
    expect(osnap.status === 'ok' && osnap.doctor && !('unusedTokens' in osnap.doctor) && !('doctorJsonMs' in osnap.timing), 'the old engine runs no doctor --json and records no list')
    fs.rmSync(path.join(cache, 'work'), { recursive: true, force: true })
  }
} finally {
  fs.rmSync(TMP, { recursive: true, force: true })
}

console.log(failures ? `\n✗ corpus-runner: ${failures} failure(s)\n` : '\n✓ corpus-runner: all checks passed\n')
process.exit(failures ? 1 : 0)
