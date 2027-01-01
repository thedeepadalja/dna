#!/usr/bin/env node
/**
 * Issue #418 — `dna hook install` run in a package of a monorepo writes its own marked block,
 * `# >>> dna hook install (<package>) >>>` … `# <<< dna hook install (<package>) <<<`, holding the
 * line #416 printed, into the pre-commit file git runs at the top. Through the REAL git binary,
 * with REAL commits, in real scratch repositories:
 *   1. two packages and the top, each with its own block: written only with --force (printed
 *      otherwise, nothing written); every re-run a byte fixed point; a violation in either package,
 *      or at the top, refuses the commit, a clean one goes through (in a linked worktree too); a
 *      re-run with another --config changes only that package's block; doctor checks each block
 *      (ok, outdated, not executable);
 *   2. foreign content in the hook file is kept, blocks are appended; the top's own block needs
 *      --force there, and deleting the blocks gives the original back;
 *   3. dna's whole-file hook at the top, then a package's block: the same write turns the body into
 *      the top's (.) block, so an older dna (dev at 80b4be32) refuses the file instead of replacing it
 *      and the package's block; a body a block already follows (hand-made) is still read as the top's
 *      check, a fixed point, and becomes the (.) block on a re-install with another --config;
 *   4. a top install with no package blocks: the whole file, as before (the file, the messages);
 *   5. the ADR-0002 prompt (an injected `ask`): yes writes, no or end of input writes nothing, a
 *      file changed while asking is not overwritten, --force and an up-to-date block never ask;
 *   6. every refusal holds from a package: a link to an outside file, `.git/hooks` linked outside,
 *      a link loop, a link to an ignored file, an outside core.hooksPath, a non-shell script,
 *      unpaired marker lines (named with their labels), two blocks for one package, a directory
 *      name with a line break, a subdirectory that is not a project; a file other repositories run
 *      gets no line to add, only the per-repository alternative; an inside core.hooksPath file
 *      takes the package's block beside #348's;
 *   8. a block with an older line, a hand-pasted #416 line, a last line with no newline.
 *   7. `dna start`'s hook tip sees the top's own block.
 * There is no `dna hook uninstall`: a block is removed by deleting its lines.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { runStart, runHookInstall, hookContent, hookLine, hookBlock, hasDnaPreCommitHook } from '../core/index.mjs'
import { setEngine } from '../core/engine.mjs'
// #694: learned is the default engine now; this test is about the old engine's behaviour, so it pins it
setEngine('old')
import { oldEngine, pinOldConfig } from './fixtures/old-engine.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const BIN = path.join(__dirname, '../bin/dna.mjs')

let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
console.log('\nmonorepo-hook-blocks (issue #418) — a package writes its own marked block into the top\'s pre-commit hook')

const tmps = []
const mk = (prefix) => { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix))); tmps.push(d); return d }
const emptyGlobal = path.join(mk('dna-mb-gitcfg-'), 'gitconfig')
fs.writeFileSync(emptyGlobal, '')
process.env.GIT_CONFIG_GLOBAL = emptyGlobal
process.env.GIT_CONFIG_NOSYSTEM = '1'

const GITC = ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false']
// Every child process this test spawns goes through `run` (runStart and runHookInstall run in this
// process, not as children): stdin is never the terminal's or the runner's
// (nothing can wait on it: git, its hook, an editor, a pager), and each call has its own time limit.
// A call that does not exit within it is killed and the test stops with the call NAMED (what, where,
// how long, its output so far), not a silent kill by run-checks' watchdog with no clue which call.
const CALL_MS = 60_000
const run = (cmd, args, { cwd, env, input, encoding = 'utf8', maxBuffer = 64 * 1024 * 1024 } = {}) => {
  const t = Date.now()
  const r = spawnSync(cmd, args, { cwd, env, input, encoding, maxBuffer, timeout: CALL_MS, killSignal: 'SIGKILL', stdio: [input == null ? 'ignore' : 'pipe', 'pipe', 'pipe'] })
  if (r.error) {
    const what = `\`${[path.basename(cmd), ...args].join(' ')}\` in ${cwd ?? process.cwd()}`
    const why = r.error.code === 'ETIMEDOUT' ? `did not exit within ${CALL_MS / 1000}s and was killed (after ${Date.now() - t} ms)` : `failed: ${r.error.message}`
    throw new Error(`monorepo-hook-blocks: ${what} ${why}\n  stdout so far: ${String(r.stdout ?? '').slice(-2000)}\n  stderr so far: ${String(r.stderr ?? '').slice(-2000)}`)
  }
  return r
}
const git = (cwd, args) => {
  const r = run('git', [...GITC, ...args], { cwd })
  if (r.status !== 0) throw new Error(`monorepo-hook-blocks: \`git ${args.join(' ')}\` in ${cwd} exited ${r.status ?? r.signal}: ${r.stderr}`)
  return r.stdout
}
const head = (cwd) => git(cwd, ['rev-parse', 'HEAD']).trim()
const tryCommit = (cwd, msg) => { const before = head(cwd); const c = run('git', [...GITC, 'commit', '-q', '-m', msg], { cwd }); return { code: c.status, landed: head(cwd) !== before, out: c.stdout + c.stderr } }
const runDna = (cwd, args) => { const r = run(process.execPath, [BIN, ...oldEngine(args)], { cwd }); return { code: r.status, stdout: r.stdout, stderr: r.stderr } }
const hookOf = (cwd) => JSON.parse(runDna(cwd, ['doctor', '--json']).stdout).checks.find((c) => c.id === 'hook')
const write = (root, rel, text) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), text) }
const read = (p) => fs.readFileSync(p, 'utf8')
const WIN = process.platform === 'win32'
const quiet = async (fn) => { const orig = console.log; console.log = () => {}; try { return await fn() } finally { console.log = orig } }
// every file under a directory, with its bytes: "nothing written" is checked, not assumed
const snapshot = (dir) => {
  const out = []
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else out.push(`${p}\0${e.isSymbolicLink() ? `->${fs.readlinkSync(p)}` : fs.readFileSync(p, 'latin1')}`) } }
  walk(dir)
  return out.sort().join('\n')
}
const OK = '.a{padding:8px}\n'
const OFF = (cls) => `.${cls}{padding:13px}\n` // off the 4px grid: an off-grid-spacing error
const q = (s) => `'${s.replace(/'/g, `'\\''`)}'`
const above = (rel) => `PATH="${rel.split('/').map((_, i) => `$PWD/${'../'.repeat(i + 1)}node_modules/.bin`).join(':')}:$PATH" && ` // #687: the directories above the package
const pkgLine = (rel, cfg = '') => `(cd ${q(rel)} && unset GIT_DIR GIT_WORK_TREE && ${above(rel)}if [ -x ./node_modules/.bin/dna ]; then DNA_HOOK=1 DNA_HOOK_SIMILAR=1 ./node_modules/.bin/dna check --only=lint,cn${cfg} || exit 1; elif command -v dna >/dev/null 2>&1; then DNA_HOOK=1 DNA_HOOK_SIMILAR=1 dna check --only=lint,cn${cfg} || exit 1; else echo "dna: not installed (run npm install) — commit not checked" >&2; fi) || exit 1`
const pkgBlock = (rel, cfg = '') => hookBlock(undefined, { label: rel, line: pkgLine(rel, cfg) })
const topBlock = (cp) => hookBlock(cp, { label: '.', line: hookLine(cp) })
const TOP = "dna's block for the top of the repository (.)"
const stripBlocks = (text) => text.replace(/^# >>> dna hook install \(.*\) >>>.*\n[^\n]*\n# <<< dna hook install \(.*\) <<<\n/gm, '')
// the version under test, as each project's own install
const localDna = (dir) => { write(dir, 'node_modules/.bin/dna', `#!/bin/sh\nexec "${process.execPath}" "${BIN}" "$@"\n`); fs.chmodSync(path.join(dir, 'node_modules/.bin/dna'), 0o755) }

/** A repository whose top is a dna project (its own source dir) and whose packages are dna projects too. */
async function monorepo(prefix, { packages = ['pkg/web', 'pkg/my app'], top = true } = {}) {
  const root = mk(prefix)
  git(root, ['init', '-q'])
  // git's own background upkeep after a commit (`maintenance run --auto`, detached) takes and drops .git/objects/maintenance.lock
  // while a case snapshots the whole repository: not dna's write, and a flaky difference (#521 CI)
  git(root, ['config', 'maintenance.auto', 'false']); git(root, ['config', 'gc.auto', '0'])
  write(root, '.gitignore', 'node_modules\n')
  write(root, 'other/x.css', OK)
  if (top) {
    write(root, 'src/top.css', OK) // generic-ok: test fixture path, the top's own source
    await quiet(() => runStart({ root, yes: true })); pinOldConfig(root) // #694: the hook runs dna with no flag
    write(root, 'ds-lint.config.json', JSON.stringify({ engine: 'old', includePaths: ['src'] }))
    localDna(root)
  }
  for (const rel of packages) {
    const pkg = path.join(root, ...rel.split('/'))
    write(pkg, 'src/a.css', OK) // generic-ok: test fixture path, this package's DEFAULT_CONFIG.includePaths
    await quiet(() => runStart({ root: pkg, yes: true })); pinOldConfig(pkg) // #694: the hook runs dna with no flag
    localDna(pkg)
  }
  git(root, ['add', '-A']); git(root, ['commit', '-q', '-m', 'base'])
  return { root, hook: path.join(root, '.git', 'hooks', 'pre-commit'), pkg: (rel) => path.join(root, ...rel.split('/')) }
}

try {
// ── 1. two packages and the top, each with its own block; real commits ───────────────────────
if (!WIN) {
  const m = await monorepo('dna-mb-journey-')
  const web = m.pkg('pkg/web'), app = m.pkg('pkg/my app')
  const before = snapshot(m.root)
  const r0 = runDna(web, ['hook', 'install'])
  expect(r0.code === 1 && r0.stdout === '' && r0.stderr.includes(`    ${pkgLine('pkg/web')}\n`) && r0.stderr.includes('    # >>> dna hook install (pkg/web) >>>') && r0.stderr.includes('`dna hook install --force`'), `1: without --force (no terminal), the block is printed, exit 1 (got ${r0.code}: ${JSON.stringify(r0.stderr)})`)
  expect(snapshot(m.root) === before, '1: …and nothing is written anywhere in the repository')
  const r1 = runDna(web, ['hook', 'install', '--force'])
  expect(r1.code === 0 && read(m.hook) === `#!/bin/sh\n${pkgBlock('pkg/web')}` && (fs.statSync(m.hook).mode & 0o111) !== 0, `1: --force creates the top's pre-commit file, executable, with pkg/web's block (got ${r1.code}: ${r1.stderr})`)
  const r2 = runDna(app, ['hook', 'install', '--force'])
  const afterTwo = `#!/bin/sh\n${pkgBlock('pkg/web')}${pkgBlock('pkg/my app')}`
  expect(r2.code === 0 && read(m.hook) === afterTwo && r2.stdout.includes("dna's block for this project (pkg/my app) appended to") && r2.stdout.includes('lines 5–7'), `1: the second package appends its own block; the first is kept byte for byte (got ${r2.code}: ${r2.stdout})`)
  const r3 = runDna(m.root, ['hook', 'install'])
  const all = `${afterTwo}${topBlock()}`
  expect(r3.code === 0 && read(m.hook) === all && r3.stdout.includes(`${TOP} appended to .git/hooks/pre-commit, lines 8–10`) && r3.stdout.includes('holds dna\'s blocks for pkg/web, pkg/my app'), `1: the top's install writes its own (.) block — no --force needed in a file of dna's blocks — and keeps both packages' (got ${r3.code}: ${r3.stdout}${r3.stderr})`)
  // every re-run, with --force or without, is a byte fixed point: the file is not even rewritten
  const mtime = fs.statSync(m.hook).mtimeMs
  for (const [cwd, args] of [[web, ['--force']], [web, []], [app, ['--force']], [app, []], [m.root, []], [m.root, ['--force']]]) {
    const r = runDna(cwd, ['hook', 'install', ...args])
    expect(r.code === 0 && read(m.hook) === all && fs.statSync(m.hook).mtimeMs === mtime && r.stdout.includes('already has') && r.stdout.includes('— nothing written'), `1: re-run in ${path.relative(m.root, cwd) || 'the top'}${args.length ? ` ${args.join(' ')}` : ''} is a fixed point, nothing written (got ${r.code}: ${r.stdout}${r.stderr})`)
  }
  for (const [cwd, label, name] of [[m.root, 'the top', TOP], [web, 'pkg/web', "dna's block for this project (pkg/web)"], [app, 'pkg/my app', "dna's block for this project (pkg/my app)"]]) {
    const h = hookOf(cwd)
    expect(h.status === 'ok' && h.detail.startsWith(`${name} in `) && h.detail.includes('current (no --config)') && h.fix === null, `1: doctor in ${label} checks its own block: ok (got ${h.status}: ${h.detail})`)
  }
  // REAL commits through the written hook
  write(web, 'src/b.css', OFF('b')); git(m.root, ['add', '-A']) // generic-ok: test fixture path
  const badWeb = tryCommit(m.root, 'violation in web')
  expect(badWeb.code !== 0 && !badWeb.landed && /off-grid-spacing/.test(badWeb.out), `1: a commit with a violation in pkg/web is refused (exit ${badWeb.code})`)
  git(m.root, ['reset', '-q', '--hard']); fs.rmSync(path.join(web, 'src/b.css'), { force: true }) // generic-ok: test fixture path
  write(app, 'src/b.css', OFF('b')); git(m.root, ['add', '-A']) // generic-ok: test fixture path
  const badApp = tryCommit(m.root, 'violation in my app')
  expect(badApp.code !== 0 && !badApp.landed, `1: a commit with a violation in pkg/my app is refused (exit ${badApp.code})`)
  write(app, 'src/b.css', '.b{padding:12px}\n'); git(m.root, ['add', '-A']) // generic-ok: test fixture path
  const good = tryCommit(m.root, 'clean')
  expect(good.code === 0 && good.landed, `1: the same commit made clean goes through (exit ${good.code}: ${good.out})`)
  write(m.root, 'src/t2.css', OFF('t')); git(m.root, ['add', '-A']) // generic-ok: test fixture path
  const badTop = tryCommit(m.root, 'violation at the top')
  expect(badTop.code !== 0 && !badTop.landed, `1: a violation in the top's own source is refused by the (.) block (exit ${badTop.code})`)
  git(m.root, ['reset', '-q', '--hard']); fs.rmSync(path.join(m.root, 'src/t2.css'), { force: true }) // generic-ok: test fixture path
  write(m.root, 'other/y.css', OFF('y')); git(m.root, ['add', '-A'])
  const outside = tryCommit(m.root, 'outside every project')
  expect(outside.code === 0 && outside.landed, `1: a violation outside every project is not theirs to refuse (exit ${outside.code})`)
  // a re-run with another --config changes only that package's block, in place
  const cfg = runDna(web, ['hook', 'install', '--force', '--config=ds-lint.config.json'])
  const withCfg = `#!/bin/sh\n${pkgBlock('pkg/web', " --config='ds-lint.config.json'")}${pkgBlock('pkg/my app')}${topBlock()}`
  expect(cfg.code === 0 && read(m.hook) === withCfg && cfg.stdout.includes("dna's block for this project (pkg/web) in ") && cfg.stdout.includes('replaced, lines 2–4'), `1: --config replaces only pkg/web's block, in place; every other byte is kept (got ${cfg.code}: ${cfg.stdout}${cfg.stderr})`)
  const noForce = runDna(web, ['hook', 'install'])
  expect(noForce.code === 1 && read(m.hook) === withCfg && noForce.stderr.includes('is not the one dna would write now'), '1: another --config without --force writes nothing')
  const cfgAgain = runDna(web, ['hook', 'install', '--force', '--config=ds-lint.config.json'])
  expect(cfgAgain.code === 0 && read(m.hook) === withCfg && cfgAgain.stdout.includes('already has'), '1: …and its re-run is a fixed point')
  expect(hookOf(web).detail.includes("current (passes --config=ds-lint.config.json)") && hookOf(app).status === 'ok', '1: doctor reads the --config each block carries')
  runDna(web, ['hook', 'install', '--force'])
  expect(read(m.hook) === all, '1: back without --config: the file is byte-identical to before')
  // doctor: an outdated block, a hook git skips
  // a hand-edited line in the block makes it the user's (#418's ownership rule): never rewritten
  const handEdited = all.replace(`${pkgLine('pkg/web')}`, pkgLine('pkg/web').replace(/\) \|\| exit 1$/, ') || true'))
  fs.writeFileSync(m.hook, handEdited)
  const stale = hookOf(web)
  expect(stale.status === 'warn' && stale.detail.includes('holds no dna check line dna recognises') && stale.fix.startsWith('add this line to it yourself (dna does not rewrite a block holding lines it did not write') && stale.fix.endsWith(pkgLine('pkg/web')), `1: doctor in the package: a hand-edited block is the user's — warn, its fix an edit by hand (got ${stale.status}: ${stale.detail} / ${stale.fix})`)
  expect(hookOf(app).status === 'ok', '1: …the other package\'s block is still ok')
  const keepHand = runDna(web, ['hook', 'install', '--force'])
  expect(keepHand.code === 1 && read(m.hook) === handEdited && keepHand.stderr.includes('dna does not rewrite a block holding lines it did not write, --force or not'), '1: --force does not rewrite it either; the line to add is printed')
  fs.writeFileSync(m.hook, all)
  fs.chmodSync(m.hook, 0o644)
  const skip = hookOf(web)
  expect(skip.status === 'warn' && skip.detail.includes('is not executable, so git skips it') && skip.fix.includes('chmod +x'), `1: doctor in the package: a hook git skips is warn (got ${skip.status}: ${skip.detail})`)
  const skipInstall = runDna(web, ['hook', 'install', '--force'])
  expect(skipInstall.code === 1 && skipInstall.stderr.includes('but git would not run it'), '1: install says it would not run, exit 1')
  fs.chmodSync(m.hook, 0o755)
  // a linked worktree runs the same file at its own top: the blocks are named from the top
  const wt = path.join(mk('dna-mb-wt-'), 'wt')
  git(m.root, ['worktree', 'add', '-q', wt])
  for (const d of [wt, path.join(wt, 'pkg/web'), path.join(wt, 'pkg/my app')]) localDna(d)
  const wInstall = runDna(path.join(wt, 'pkg/web'), ['hook', 'install', '--force'])
  expect(wInstall.code === 0 && wInstall.stdout.includes('already has') && read(m.hook) === all, `1: in a linked worktree, the package's install finds its block in the shared hook: nothing written (got ${wInstall.code}: ${wInstall.stdout}${wInstall.stderr})`)
  write(path.join(wt, 'pkg/web'), 'src/w.css', OFF('w')); git(wt, ['add', '-A']) // generic-ok: test fixture path
  const wbad = tryCommit(wt, 'violation in a worktree')
  expect(wbad.code !== 0 && !wbad.landed, `1: in the worktree, a violation in the package is refused (GIT_DIR unset) (exit ${wbad.code})`)
  write(path.join(wt, 'pkg/web'), 'src/w.css', OK); git(wt, ['add', '-A']) // generic-ok: test fixture path
  const wgood = tryCommit(wt, 'clean in a worktree')
  expect(wgood.code === 0 && wgood.landed, `1: …and a clean commit goes through (exit ${wgood.code}: ${wgood.out})`)
  git(m.root, ['worktree', 'remove', '--force', wt])
}

// ── 2. foreign content is kept; blocks are appended ───────────────────────────────────────────
if (!WIN) {
  const m = await monorepo('dna-mb-foreign-', { packages: ['pkg/web'] })
  const web = m.pkg('pkg/web')
  const foreign = '#!/bin/sh\necho "team hook ran" >&2\n'
  fs.writeFileSync(m.hook, foreign, { mode: 0o755 })
  const before = snapshot(m.root)
  const r0 = runDna(web, ['hook', 'install'])
  expect(r0.code === 1 && snapshot(m.root) === before && r0.stderr.includes(`✗ dna's block for this project (pkg/web) is not in ${m.hook} — nothing written.`) && r0.stderr.includes('what is in the file now is kept'), `2: a foreign hook, without --force: the block is printed, nothing written (got ${JSON.stringify(r0.stderr)})`)
  const r1 = runDna(web, ['hook', 'install', '--force'])
  expect(r1.code === 0 && read(m.hook) === `${foreign}${pkgBlock('pkg/web')}` && r1.stdout.includes(`The ${Buffer.byteLength(foreign)} bytes that were in the file are unchanged; to undo, delete lines 3–5.`), `2: --force appends the block after the foreign bytes, unchanged (got ${r1.stdout})`)
  const t0 = runDna(m.root, ['hook', 'install'])
  expect(t0.code === 1 && read(m.hook) === `${foreign}${pkgBlock('pkg/web')}` && t0.stderr.includes(`${TOP} is not in .git/hooks/pre-commit`) && t0.stderr.includes('`dna hook install --force`'), `2: at the top, a foreign hook beside the blocks: the top's block needs --force; the file is never replaced (got ${t0.stderr})`)
  const t1 = runDna(m.root, ['hook', 'install', '--force'])
  expect(t1.code === 0 && read(m.hook) === `${foreign}${pkgBlock('pkg/web')}${topBlock()}`, `2: with --force the top's block is appended; the foreign lines and the package's block are kept (got ${t1.stdout}${t1.stderr})`)
  expect(stripBlocks(read(m.hook)) === foreign, '2: deleting dna\'s blocks gives back the original byte for byte')
  expect(hookOf(m.root).status === 'ok' && hookOf(web).status === 'ok', '2: doctor at the top and in the package: ok')
  write(web, 'src/b.css', OFF('b')); git(m.root, ['add', '-A']) // generic-ok: test fixture path
  const bad = tryCommit(m.root, 'violation')
  expect(bad.code !== 0 && !bad.landed && bad.out.includes('team hook ran'), `2: the team's hook still runs, and the package's violation is refused (exit ${bad.code})`)
}

// ── 3. dna's whole-file hook, then a package's block ──────────────────────────────────────────
if (!WIN) {
  const m = await monorepo('dna-mb-body-', { packages: ['pkg/web'] })
  const web = m.pkg('pkg/web')
  const t0 = runDna(m.root, ['hook', 'install'])
  expect(t0.code === 0 && read(m.hook) === hookContent(), '3: with no package block, the top install writes dna\'s whole file, as before')
  const before = snapshot(m.root)
  const p0 = runDna(web, ['hook', 'install'])
  expect(p0.code === 1 && snapshot(m.root) === before && p0.stderr.includes(`With --force, dna's hook body at the start of ${m.hook} (lines 1–12) also becomes ${TOP}`), `3: printed without --force, the block comes with the body's change spelled out (got ${JSON.stringify(p0.stderr)})`)
  const p = runDna(web, ['hook', 'install', '--force'])
  const converted = `#!/bin/sh\n${topBlock()}${pkgBlock('pkg/web')}`
  expect(p.code === 0 && read(m.hook) === converted && !read(m.hook).includes('# installed by `dna hook install`'), `3: in the same write, dna's whole-file body becomes the top's (.) block and the package's block follows: no HOOK_MARKER left (got ${JSON.stringify(read(m.hook))})`)
  expect(p.stdout.includes(`dna's hook body at the start of ${m.hook} (lines 1–12) became ${TOP}, lines 2–4`) && p.stdout.includes("dna's block for this project (pkg/web) appended to") && p.stdout.includes('lines 5–7') && p.stdout.includes('to remove dna\'s block for this project (pkg/web), delete lines 5–7'), `3: …and the output names both changes, with the lines after the write (got ${p.stdout})`)
  const mtime = fs.statSync(m.hook).mtimeMs
  const t1 = runDna(m.root, ['hook', 'install'])
  expect(t1.code === 0 && read(m.hook) === converted && fs.statSync(m.hook).mtimeMs === mtime && t1.stdout.includes(`already has ${TOP}, lines 2–4`), `3: the top's re-install is a fixed point (got ${t1.stdout}${t1.stderr})`)
  // an older dna — dev before #418 — re-installing at the top: it must refuse, never replace the file
  // whole (which would drop the package's block). Read from git at 80b4be32, when this checkout has it.
  const BASE = '80b4be32'
  const have = run('git', ['cat-file', '-e', `${BASE}^{commit}`], { cwd: __dirname }).status === 0
  const deps = path.join(__dirname, '../node_modules')
  const old = have && fs.existsSync(deps) ? mk('dna-mb-old-') : null
  if (old) {
    // the path is read from the top of this checkout, wherever the test runs from
    const repoTop = run('git', ['rev-parse', '--show-toplevel'], { cwd: __dirname }).stdout.trim()
    const tar = run('git', ['archive', BASE, 'packages/dna'], { cwd: repoTop, encoding: 'buffer', maxBuffer: 1 << 28 })
    run('tar', ['-x', '-f', '-', '-C', old], { input: tar.stdout, encoding: 'buffer' })
  }
  const oldBin = old && path.join(old, 'packages/dna/bin/dna.mjs')
  if (!oldBin || !fs.existsSync(oldBin)) console.log(`  - 3: older dna not run: ${!have ? `commit ${BASE} is not in this checkout (a shallow clone)` : !old ? 'no node_modules beside the package' : `git archive ${BASE} could not be extracted`} — the file carries no HOOK_MARKER (checked above), which is what that dna refuses on`)
  else {
    fs.symlinkSync(deps, path.join(old, 'packages/dna/node_modules'))
    // (with --force an older dna replaces a hook it did not write: its documented behaviour)
    const o = run(process.execPath, [path.join(old, 'packages/dna/bin/dna.mjs'), 'hook', 'install'], { cwd: m.root })
    expect(o.status === 1 && o.stderr.includes("already exists and wasn't installed by `dna hook install` — refusing to overwrite it") && read(m.hook) === converted, `3: the older dna (${BASE}) at the top refuses the file instead of replacing it; the package's block is kept (got ${o.status}: ${o.stdout}${o.stderr})`)
  }
  const d = hookOf(m.root)
  expect(d.status === 'ok' && d.detail.startsWith(`${TOP} in .git/hooks/pre-commit (lines 2–4), current (no --config)`), `3: doctor at the top: the (.) block, current, ok (got ${d.status}: ${d.detail})`)
  const t2 = runDna(m.root, ['hook', 'install', '--config=ds-lint.config.json'])
  expect(t2.code === 0 && read(m.hook) === `#!/bin/sh\n${topBlock('ds-lint.config.json')}${pkgBlock('pkg/web')}` && t2.stdout.includes(`${TOP} in .git/hooks/pre-commit replaced, lines 2–4`), `3: with another --config only the (.) block is replaced; the package's block is kept (got ${t2.stdout}${t2.stderr})`)
  write(m.root, 'src/t.css', OFF('t')); git(m.root, ['add', '-A']) // generic-ok: test fixture path
  const bad = tryCommit(m.root, 'violation at the top')
  expect(bad.code !== 0 && !bad.landed, `3: a violation at the top is refused through the (.) block (exit ${bad.code})`)
  git(m.root, ['reset', '-q', '--hard']); fs.rmSync(path.join(m.root, 'src/t.css'), { force: true }) // generic-ok: test fixture path
  // a body that a block already follows (by hand): still the top's check, a fixed point
  const hand = `${hookContent()}${pkgBlock('pkg/web')}`
  fs.writeFileSync(m.hook, hand, { mode: 0o755 })
  const t3 = runDna(m.root, ['hook', 'install'])
  expect(t3.code === 0 && read(m.hook) === hand && t3.stdout.includes("already has dna's hook body, lines 1–12"), `3: dna's body with a block after it (by hand): the top's re-install is a fixed point (got ${t3.stdout}${t3.stderr})`)
  expect(hookOf(m.root).detail.startsWith("dna's hook body in .git/hooks/pre-commit (lines 1–12), current (no --config)"), '3: …doctor at the top: dna\'s body, current')
  const t4 = runDna(m.root, ['hook', 'install', '--config=ds-lint.config.json'])
  expect(t4.code === 0 && read(m.hook) === `#!/bin/sh\n${topBlock('ds-lint.config.json')}${pkgBlock('pkg/web')}` && t4.stdout.includes(`dna's hook body in .git/hooks/pre-commit (lines 1–12) replaced by ${TOP}`), `3: …another --config turns it into the (.) block (got ${t4.stdout}${t4.stderr})`)
  // the sentence that says where the check is is read after the write: it is a block now
  expect(t4.stdout.includes('the top\'s check is a block of its own (.)') && !t4.stdout.includes('becomes a block of its own'), `3: …and the output says the check is a block now, not that it will become one (got ${t4.stdout})`)
  // dna's whole-file hook with the team's own lines in it: never converted, every byte kept, the risk named
  const body = hookContent().split('\n')
  const edited = [...body.slice(0, 3), 'export MY_TEAM_VAR=1', 'npx lint-staged || exit 1', ...body.slice(3, -1), 'echo kept-after', ''].join('\n')
  fs.writeFileSync(m.hook, edited, { mode: 0o755 })
  const risk = (out) => out.includes("⚠ ") && out.includes("still carries dna's whole-file marker (line 2: `# installed by `dna hook install``)") && out.includes('an older dna\'s `dna hook install` at the top would replace the whole file, dna\'s block for this project (pkg/web) included') && out.includes(`To remove that risk, replace line 2 with \`${topBlock().split('\n')[0]}\` and add \`# <<< dna hook install (.) <<<\` as a new line right after dna's check line (\`DNA_HOOK=1 DNA_HOOK_SIMILAR=1 "$DNA" check --only=lint,cn || exit 1\`, line 14)`)
  const e0 = runDna(web, ['hook', 'install'])
  expect(e0.code === 1 && read(m.hook) === edited && risk(e0.stderr) && e0.stderr.includes('it is not byte for byte the hook dna writes'), `3: a hand-edited body, without --force: nothing written, the risk named with its fix (got ${JSON.stringify(e0.stderr)})`)
  const e1 = runDna(web, ['hook', 'install', '--force'])
  expect(e1.code === 0 && read(m.hook) === `${edited}${pkgBlock('pkg/web')}` && risk(e1.stderr) && !e1.stdout.includes('became'), `3: a hand-edited body with --force: not converted — every byte kept, the block appended, the ⚠ printed (got ${JSON.stringify(read(m.hook))} / ${e1.stderr})`)
  expect(read(m.hook).includes('export MY_TEAM_VAR=1\nnpx lint-staged || exit 1\n') && read(m.hook).includes('echo kept-after\n'), '3: …the team\'s lines are all still there')
  // follow the ⚠'s edit literally: the top's block wraps dna's hook, the team's lines included
  const edit = /replace line (\d+) with `([^`]*)` and add `([^`]*)` as a new line right after dna's check line \(`[^`]*`, line (\d+)\)/.exec(e1.stderr)
  if (!edit) expect(false, `3: the ⚠ gives an edit to follow (got ${e1.stderr})`)
  else {
    const ls = read(m.hook).split('\n')
    ls.splice(Number(edit[4]), 0, edit[3]) // after the check line (1-based N: index N)
    ls[Number(edit[1]) - 1] = edit[2]
    const wrapped = ls.join('\n')
    fs.writeFileSync(m.hook, wrapped, { mode: 0o755 })
    const checks = (text) => text.split('check --only=lint,cn').length - 1
    const w = runDna(m.root, ['hook', 'install'])
    expect(w.code === 0 && read(m.hook) === wrapped && w.stdout.includes(`already has ${TOP}, lines 2–15 (dna's check on line 14, beside lines of your own)`), `3: after the edit, the top's install reports its block as dna's own; nothing written (got ${w.code}: ${w.stdout}${w.stderr})`)
    const wf = runDna(m.root, ['hook', 'install', '--force'])
    expect(wf.code === 0 && read(m.hook) === wrapped && checks(read(m.hook)) === checks(`${hookContent()}${pkgBlock('pkg/web')}`), '3: …--force too: no second check of the top is added, the team\'s lines stay')
    const wd = hookOf(m.root)
    expect(wd.status === 'ok' && wd.detail.includes("dna's check on line 14, beside lines of your own") && hookOf(web).status === 'ok', `3: …doctor at the top and in the package: ok (got ${wd.status}: ${wd.detail})`)
    const wc = runDna(m.root, ['hook', 'install', '--config=ds-lint.config.json'])
    expect(wc.code === 1 && read(m.hook) === wrapped && wc.stderr.includes('holds lines of your own beside dna\'s check (line 14)') && wc.stderr.includes("DNA_HOOK=1 DNA_HOOK_SIMILAR=1 \"$DNA\" check --only=lint,cn --config='ds-lint.config.json' || exit 1"), `3: …another --config: dna does not rewrite the block (which would drop the team's lines), it prints the check line to edit (got ${wc.stderr})`)
    if (oldBin && fs.existsSync(oldBin)) {
      const o2 = run(process.execPath, [oldBin, 'hook', 'install'], { cwd: m.root })
      expect(o2.status === 1 && o2.stderr.includes("already exists and wasn't installed by `dna hook install`") && read(m.hook) === wrapped, `3: …and the older dna (${BASE}) refuses the file (got ${o2.status}: ${o2.stderr})`)
    } else console.log(`  - 3: older dna not run on the edited file (see above) — it carries no HOOK_MARKER: ${!read(m.hook).includes('# installed by `dna hook install`')}`)
    write(m.root, 'src/t.css', OFF('t')); git(m.root, ['add', '-A']) // generic-ok: test fixture path
    // the team's `npx lint-staged` line passes (a stub npx), so the refusal is dna's own
    const stub = mk('dna-mb-npx-')
    fs.writeFileSync(path.join(stub, 'npx'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
    const before = head(m.root)
    const wbad = run('git', [...GITC, 'commit', '-q', '-m', 'violation at the top, wrapped hook'], { cwd: m.root, env: { ...process.env, PATH: `${stub}${path.delimiter}${process.env.PATH}` } })
    expect(wbad.status !== 0 && head(m.root) === before && /off-grid-spacing/.test(wbad.stdout + wbad.stderr), `3: …a real commit with a violation at the top is refused by dna's check in the wrapped block (exit ${wbad.status}: ${(wbad.stdout + wbad.stderr).slice(0, 200)})`)
    git(m.root, ['reset', '-q', '--hard']); fs.rmSync(path.join(m.root, 'src/t.css'), { force: true }) // generic-ok: test fixture path
  }
  // a pasted line for this package inside the body: not converted either, and said
  const inside = [...body.slice(0, 3), pkgLine('pkg/web', " --config='old.json'"), ...body.slice(3)].join('\n')
  fs.writeFileSync(m.hook, inside, { mode: 0o755 })
  const e2 = runDna(web, ['hook', 'install', '--force'])
  const wantInside = [...body.slice(0, 3), ...pkgBlock('pkg/web').split('\n').slice(0, -1), ...body.slice(3)].join('\n')
  expect(e2.code === 0 && read(m.hook) === wantInside && e2.stderr.includes("⚠ ") && e2.stderr.includes("dna's block for this project (pkg/web) is inside it (lines 4–6), where dna's line for this project was pasted") && e2.stderr.includes("To remove that risk, first move dna's block for pkg/web (lines 4–6) below dna's check line (`DNA_HOOK=1 DNA_HOOK_SIMILAR=1 \"$DNA\" check --only=lint,cn || exit 1`, line 15); then replace line 2 with"), `3: a pasted line inside the body: replaced by the block in place, the body kept, the ⚠ printed (got ${JSON.stringify(read(m.hook))} / ${e2.stderr})`)
}

// ── 4. no package blocks: the whole file, as before ──────────────────────────────────────────
{
  const m = await monorepo('dna-mb-plain-', { packages: [] })
  const r = runDna(m.root, ['hook', 'install'])
  expect(r.code === 0 && read(m.hook) === hookContent() && r.stdout === '✓ pre-commit hook installed → .git/hooks/pre-commit (runs `dna check --only=lint,cn` with similar (DNA_HOOK_SIMILAR=1) — render/manifest belong in CI, not every commit)\n  When dna is not installed, a commit goes through with `dna: not installed (run npm install) — commit not checked`; `dna hook install --strict` blocks it instead.\n  Session-start habit: `dna inventory` — check what exists before building anything new.\n✓ pre-merge-commit hook installed → .git/hooks/pre-merge-commit (runs the pre-commit check on a merge commit too)\n', `4: a top install with no packages writes the whole file, today's message (got ${JSON.stringify(r.stdout)})`)
  fs.writeFileSync(m.hook, '#!/bin/sh\necho mine\n')
  const f = runDna(m.root, ['hook', 'install'])
  expect(f.code === 1 && read(m.hook) === '#!/bin/sh\necho mine\n' && f.stderr.includes("already exists and wasn't installed by `dna hook install` — refusing to overwrite it"), '4: a foreign hook is refused without --force, as before')
  const ff = runDna(m.root, ['hook', 'install', '--force'])
  expect(ff.code === 0 && read(m.hook) === hookContent(), '4: and replaced whole with --force, as before')
  const c = runDna(m.root, ['hook', 'install', '--config=my cfg.json'])
  expect(c.code === 0 && read(m.hook) === hookContent('my cfg.json') && c.stdout.includes('previous dna-installed pre-commit hook replaced'), '4: another --config replaces dna\'s own file, as before')
}

// ── 5. the ADR-0002 prompt (an injected ask) ─────────────────────────────────────────────────
{
  const m = await monorepo('dna-mb-ask-', { packages: ['pkg/web'], top: false })
  const web = m.pkg('pkg/web')
  const logs = []
  const io = { log: (l) => logs.push(l), error: (l) => logs.push(l) }
  for (const [label, answer] of [['no', 'n'], ['an empty line', ''], ['end of input', null]]) {
    let asked = 0
    const code = await runHookInstall({ root: web, ...io, ask: async () => { asked++; return answer } })
    expect(code === 1 && asked === 1 && !fs.existsSync(m.hook), `5: answered ${label}: asked once, nothing written, exit 1`)
  }
  logs.length = 0
  const yes = await runHookInstall({ root: web, ...io, ask: async () => 'y' })
  expect(yes === 0 && read(m.hook) === `#!/bin/sh\n${pkgBlock('pkg/web')}` && logs.some((l) => l.includes(`${m.hook} (create) — create it, executable, with dna's block for this project (pkg/web):`)) && logs.some((l) => l === `      + ${pkgLine('pkg/web')}`), `5: answered yes: the change is shown, then written (got ${JSON.stringify(logs)})`)
  let asked = 0
  const again = await runHookInstall({ root: web, ...io, ask: async () => { asked++; return 'y' } })
  expect(again === 0 && asked === 0, '5: an up-to-date block is never asked about')
  fs.writeFileSync(m.hook, '#!/bin/sh\necho mine\n', { mode: 0o755 })
  const changed = await runHookInstall({ root: web, ...io, ask: async () => { fs.appendFileSync(m.hook, 'echo typed meanwhile\n'); return 'y' } })
  expect(changed === 1 && read(m.hook) === '#!/bin/sh\necho mine\necho typed meanwhile\n', '5: a file changed while the question was open is not overwritten')
  asked = 0
  const forced = await runHookInstall({ root: web, force: true, ...io, ask: async () => { asked++; return 'n' } })
  expect(forced === 0 && asked === 0 && read(m.hook).endsWith(pkgBlock('pkg/web')), '5: --force writes without asking')
}

// ── 6. every refusal holds from a package ────────────────────────────────────────────────────
if (!WIN) {
  // `line: false` — a file every repository using it runs: the package's line would fail in each
  // (its directory is not there), so no line at all is printed (the top's guarded one neither);
  // the per-repository alternative is
  const refused = async (label, setup, want, { line = true } = {}) => {
    const m = await monorepo('dna-mb-ref-', { packages: ['pkg/web'], top: false })
    const extra = setup(m) ?? []
    const before = snapshot(m.root) + extra.map(snapshot).join('')
    for (const force of [[], ['--force']]) {
      const r = runDna(m.pkg('pkg/web'), ['hook', 'install', ...force])
      expect(r.code === 1 && snapshot(m.root) + extra.map(snapshot).join('') === before && want(r.stderr, m) && r.stderr.includes(pkgLine('pkg/web')) === line && (line || (!r.stderr.includes('node_modules/.bin/dna check') && r.stderr.includes('git config --local core.hooksPath .githooks'))), `6 (${label})${force.length ? ' --force' : ''}: nothing written; the reason is named, and the package's line ${line ? 'is' : 'is not'} printed (got ${JSON.stringify(r.stderr)})`)
    }
    return { m, doctor: hookOf(m.pkg('pkg/web')) }
  }
  const outsideDir = mk('dna-mb-outside-')
  fs.writeFileSync(path.join(outsideDir, 'pre-commit'), '#!/bin/sh\necho theirs\n', { mode: 0o755 })
  const a = await refused('a link to an outside file', (m) => { fs.symlinkSync(path.join(outsideDir, 'pre-commit'), m.hook); return [outsideDir] }, (e) => e.includes(`is a link to ${path.join(outsideDir, 'pre-commit')}, outside this project — dna does not write through it, --force or not`), { line: false })
  expect(a.doctor.status === 'missing' && a.doctor.fix.startsWith('dna does not write through it, --force or not') && !a.doctor.fix.includes('node_modules/.bin/dna check'), `6: …doctor in the package says so, with no line to add there (got ${a.doctor.status}: ${a.doctor.fix})`)
  const hooksDir = mk('dna-mb-shared-hooks-')
  const hd = await refused('.git/hooks linked outside', (m) => { fs.rmSync(path.join(m.root, '.git/hooks'), { recursive: true }); fs.symlinkSync(hooksDir, path.join(m.root, '.git/hooks')); return [hooksDir] }, (e) => e.includes(`is a link to ${hooksDir}, outside this project, and git runs hooks from there — dna does not write there`), { line: false })
  expect(hd.doctor.status === 'missing' && hd.doctor.fix.includes('git config --local core.hooksPath .githooks') && !hd.doctor.fix.includes('node_modules/.bin/dna check'), `6: …doctor in the package: the per-repository alternative, no guarded line (got ${hd.doctor.status}: ${hd.doctor.fix})`)
  await refused('a link loop', (m) => { fs.symlinkSync('pc2', m.hook); fs.symlinkSync('pre-commit', path.join(m.root, '.git/hooks/pc2')) }, (e) => e.includes('is a chain of more than 32 links, or a loop'))
  await refused('a link to an ignored file', (m) => { write(m.root, 'hooks/pc', '#!/bin/sh\n'); fs.chmodSync(path.join(m.root, 'hooks/pc'), 0o755); fs.appendFileSync(path.join(m.root, '.gitignore'), 'hooks/\n'); fs.symlinkSync(path.join(m.root, 'hooks/pc'), m.hook) }, (e, m) => e.includes(`git ignores ${path.join(m.root, 'hooks/pc')}`))
  await refused('an outside core.hooksPath', (m) => { git(m.root, ['config', 'core.hooksPath', outsideDir]); return [outsideDir] }, (e) => e.includes('is outside this repository — dna does not write it, --force or not') && e.includes('git config --local core.hooksPath .githooks'), { line: false })
  await refused('a non-shell hook', (m) => { git(m.root, ['config', 'core.hooksPath', '.githooks']); write(m.root, '.githooks/pre-commit', '#!/usr/bin/env node\nconsole.log(1)\n'); fs.chmodSync(path.join(m.root, '.githooks/pre-commit'), 0o755) }, (e) => e.includes('is a node script') && e.includes('in pkg/web'))
  const um = await refused('unpaired marker lines', (m) => { fs.writeFileSync(m.hook, '#!/bin/sh\n# >>> dna hook install (pkg/other) >>>\necho half\n', { mode: 0o755 }) }, (e) => e.includes('dna block lines marked with a directory that do not pair up (`# >>> dna hook install (pkg/other) >>>` on line 2)'))
  expect(um.doctor.status === 'warn' && um.doctor.detail.includes('do not pair up'), `6: …doctor in the package: warn, the lines named (got ${um.doctor.status}: ${um.doctor.detail})`)
  await refused('two blocks for the package', (m) => { fs.writeFileSync(m.hook, `#!/bin/sh\n${pkgBlock('pkg/web')}${pkgBlock('pkg/web')}`, { mode: 0o755 }) }, (e) => e.includes('two dna blocks for pkg/web') && e.includes('lines 2 and 5'))
  // unpaired marker lines beside good blocks: every block named, each unpaired line by its label
  {
    const m = await monorepo('dna-mb-unpaired-', { packages: ['pkg/web'] })
    fs.writeFileSync(m.hook, `#!/bin/sh\n${pkgBlock('pkg/a')}${pkgBlock('pkg/b')}# <<< dna hook install (pkg/c) <<<\n`, { mode: 0o755 })
    const h = hookOf(m.root)
    expect(h.status === 'warn' && h.detail.includes("holds dna's blocks for pkg/a, pkg/b") && h.detail.includes('(`# <<< dna hook install (pkg/c) <<<` on line 8)') && !h.detail.includes('(…)'), `6: doctor at the top with an unpaired line: the real blocks and the real label are named (got ${h.detail})`)
  }
  // a directory name with a line break: the marker lines cannot carry it
  {
    const m = await monorepo('dna-mb-nl-', { packages: ['pkg/we\nb'], top: false })
    const pkg = m.pkg('pkg/we\nb')
    const before = snapshot(m.root)
    const r = runDna(pkg, ['hook', 'install', '--force'])
    expect(r.code === 1 && snapshot(m.root) === before && r.stderr.includes("nothing written: its directory name holds a line break, which dna's block markers cannot carry") && r.stderr.includes('add this line yourself'), `6 (a line break in the directory name): nothing written, the line to add by hand printed (got ${JSON.stringify(r.stderr)})`)
    expect(hookOf(pkg).status === 'unknown', '6: …doctor there: unknown, naming why')
  }
  // a subdirectory that is no project: today's text
  {
    const m = await monorepo('dna-mb-plain-sub-', { packages: [], top: false })
    fs.mkdirSync(path.join(m.root, 'docs'))
    const r = runDna(path.join(m.root, 'docs'), ['hook', 'install', '--force'])
    expect(r.code === 1 && r.stderr === `✗ ${path.join(m.root, 'docs')} is inside the git repository at ${m.root}, not at its top — run dna from ${m.root}\n` && !fs.existsSync(m.hook), '6 (a subdirectory that is not a project): today\'s text, nothing written')
  }
  // an inside core.hooksPath: the package's block beside #348's
  {
    const m = await monorepo('dna-mb-hp-', { packages: ['pkg/web'] })
    git(m.root, ['config', 'core.hooksPath', '.githooks'])
    const file = path.join(m.root, '.githooks/pre-commit')
    write(m.root, '.githooks/pre-commit', '#!/bin/sh\necho team\n'); fs.chmodSync(file, 0o755)
    const p = runDna(m.pkg('pkg/web'), ['hook', 'install', '--force'])
    expect(p.code === 0 && read(file) === `#!/bin/sh\necho team\n${pkgBlock('pkg/web')}` && p.stdout.includes('git runs hooks from'), `6 (core.hooksPath inside): --force appends the package's block (got ${p.stdout}${p.stderr})`)
    const t = runDna(m.root, ['hook', 'install', '--force'])
    expect(t.code === 0 && read(file) === `#!/bin/sh\necho team\n${pkgBlock('pkg/web')}${hookBlock()}`, '6: …the top\'s #348 block is appended beside it, the package\'s kept')
    const pr = runDna(m.pkg('pkg/web'), ['hook', 'install', '--force'])
    expect(pr.code === 0 && pr.stdout.includes('already has') && hookOf(m.pkg('pkg/web')).status === 'ok' && hookOf(m.root).status === 'ok', '6: …both re-runs are fixed points; doctor ok in both')
    write(m.pkg('pkg/web'), 'src/b.css', OFF('b')); git(m.root, ['add', '-A']) // generic-ok: test fixture path
    const bad = tryCommit(m.root, 'violation')
    expect(bad.code !== 0 && !bad.landed, `6: …and a violation in the package is refused by a real commit (exit ${bad.code})`)
  }
}

// ── 7. dna start's hook tip sees the top's own block ─────────────────────────────────────────
{
  const m = await monorepo('dna-mb-tip-', { packages: ['pkg/web'] })
  fs.writeFileSync(m.hook, `#!/bin/sh\n${pkgBlock('pkg/web')}`, { mode: 0o755 })
  expect(!hasDnaPreCommitHook(m.root), '7: only a package\'s block: the top has no dna hook yet (the tip is given)')
  fs.appendFileSync(m.hook, topBlock())
  expect(hasDnaPreCommitHook(m.root), '7: the top\'s own block: it has one (no tip)')
}

// ── 8. an older line in the block, a pasted line, a last line with no newline ─────────────────
{
  const m = await monorepo('dna-mb-edges-', { packages: ['pkg/web'], top: false })
  const web = m.pkg('pkg/web')
  // (b) the same --config, an older line: #416's first line, before `unset GIT_DIR GIT_WORK_TREE`
  const oldLine = pkgLine('pkg/web').replace(` && unset GIT_DIR GIT_WORK_TREE && ${above('pkg/web')}`, ' && ')
  const oldFile = `#!/bin/sh\necho team\n${hookBlock(undefined, { label: 'pkg/web', line: oldLine })}echo after\n`
  fs.writeFileSync(m.hook, oldFile, { mode: 0o755 })
  const stale = hookOf(web)
  expect(stale.status === 'warn' && stale.detail.includes('is outdated (no --config)') && stale.fix === 'dna hook install --force (run here) — replaces only that block', `8: an older line, the same --config: doctor says outdated (got ${stale.status}: ${stale.detail} / ${stale.fix})`)
  const nf = runDna(web, ['hook', 'install'])
  expect(nf.code === 1 && read(m.hook) === oldFile && nf.stderr.includes('is not the one dna would write now'), '8: …install without --force names it, writes nothing')
  const up = runDna(web, ['hook', 'install', '--force'])
  expect(up.code === 0 && read(m.hook) === `#!/bin/sh\necho team\n${pkgBlock('pkg/web')}echo after\n` && hookOf(web).status === 'ok', `8: …--force updates it in place, the lines around it kept (got ${up.stdout}${up.stderr})`)
  // (c) #416's line pasted by hand: --force leaves exactly one copy, in a block
  fs.writeFileSync(m.hook, `#!/bin/sh\necho team\n${pkgLine('pkg/web')}\necho after\n`, { mode: 0o755 })
  expect(hookOf(web).status === 'ok', '8: a pasted #416 line counts as present (doctor ok)')
  const pastedText = read(m.hook)
  const pasted = runDna(web, ['hook', 'install', '--force'])
  const once = read(m.hook)
  expect(pasted.code === 0 && once === pastedText && once.split(pkgLine('pkg/web')).length === 2 && !once.includes('# >>> dna hook install (pkg/web)') && pasted.stdout.includes("already has dna's line for this project (pkg/web), line 3"), `8: …with --force the pasted line is already there: nothing written, exactly one copy remains (got ${JSON.stringify(once)} / ${pasted.stdout})`)
  // a pasted line with another --config is replaced by the block in place, never doubled
  fs.writeFileSync(m.hook, `#!/bin/sh\n${pkgLine('pkg/web', " --config='old.json'")}\necho after\n`, { mode: 0o755 })
  const re = runDna(web, ['hook', 'install', '--force'])
  expect(re.code === 0 && read(m.hook) === `#!/bin/sh\n${pkgBlock('pkg/web')}echo after\n` && re.stdout.includes('replaced by dna\'s block for this project (pkg/web), lines 2–4'), `8: a pasted line with another --config: replaced by the block, one copy (got ${JSON.stringify(read(m.hook))})`)
  // (d) a last line with no newline before the package's block
  fs.writeFileSync(m.hook, '#!/bin/sh\necho team', { mode: 0o755 })
  const nl = runDna(web, ['hook', 'install', '--force'])
  expect(nl.code === 0 && read(m.hook) === `#!/bin/sh\necho team\n${pkgBlock('pkg/web')}` && nl.stdout.includes('(a newline was added after its last line); to undo, delete lines 3–5'), `8: no newline at the end: one is added before the block, and said (got ${nl.stdout})`)
}

// ── 9. one ownership rule: a block holding lines dna did not write is never rewritten ─────────
{
  const m = await monorepo('dna-mb-own-', { packages: ['pkg/web'] })
  const web = m.pkg('pkg/web')
  const body = hookContent().split('\n')
  const BEGIN = topBlock().split('\n')[0], END = '# <<< dna hook install (.) <<<'
  // (a) the top's block around the team's lines and their own check, in another form
  const teamTop = ['#!/bin/sh', BEGIN, body[2], 'export MY_TEAM_VAR=1', 'npx lint-staged || exit 1', ...body.slice(3, 11), '"$DNA" check --only=lint || exit 1', END, ...pkgBlock('pkg/web').split('\n')].join('\n')
  fs.writeFileSync(m.hook, teamTop, { mode: 0o755 })
  for (const args of [[], ['--force']]) {
    const r = runDna(m.root, ['hook', 'install', ...args])
    expect(r.code === 1 && read(m.hook) === teamTop && r.stderr.includes('holds lines of your own, and no dna check line dna recognises — dna does not rewrite a block holding lines it did not write, --force or not; nothing written.') && r.stderr.includes(`    ${hookLine()}\n`), `9a: the top's block with the team's lines and their own check: a top install${args.length ? ' --force' : ''} leaves every byte, prints the line to add (got ${r.code}: ${r.stderr})`)
  }
  const da = hookOf(m.root)
  expect(da.status === 'warn' && da.detail.includes('(lines 2–15; lines of your own) holds no dna check line dna recognises') && !da.fix.includes('replaces') && da.fix.includes('add this line to it yourself') && da.fix.endsWith(hookLine()), `9a: …doctor: warn, its fix an edit by hand that keeps the lines (got ${da.detail} / ${da.fix})`)
  // the same block with dna's check line: present; another --config prints the line to change
  const teamOk = teamTop.replace('"$DNA" check --only=lint || exit 1', 'DNA_HOOK=1 DNA_HOOK_SIMILAR=1 "$DNA" check --only=lint,cn || exit 1')
  fs.writeFileSync(m.hook, teamOk, { mode: 0o755 })
  const ok = runDna(m.root, ['hook', 'install', '--force'])
  expect(ok.code === 0 && read(m.hook) === teamOk && ok.stdout.includes(`already has ${TOP}, lines 2–15 (dna's check on line 14, beside lines of your own)`), `9a: with dna's check line in it: present, nothing written, --force too (got ${ok.stdout}${ok.stderr})`)
  const cfg = runDna(m.root, ['hook', 'install', '--config=ds-lint.config.json'])
  expect(cfg.code === 1 && read(m.hook) === teamOk && cfg.stderr.includes('To update it, make line 14 this one:') && cfg.stderr.includes("    DNA_HOOK=1 DNA_HOOK_SIMILAR=1 \"$DNA\" check --only=lint,cn --config='ds-lint.config.json' || exit 1"), '9a: …another --config: refused, the exact line to change printed')
  // a `DNA=` assignment is needed before that check line for it to be read as dna's
  const noAssign = teamOk.split('\n').filter((l) => !/^\s*DNA=/.test(l)).join('\n')
  fs.writeFileSync(m.hook, noAssign, { mode: 0o755 })
  expect(hookOf(m.root).detail.includes('holds no dna check line dna recognises'), '9a: …without a DNA= line before it, the check line is not read as dna\'s')
  // (b) a package's block with a line of the user's own added
  const teamPkg = `#!/bin/sh\n${BEGIN.replace('(.)', '(pkg/web)')}\necho before-web\n${pkgLine('pkg/web')}\n# <<< dna hook install (pkg/web) <<<\n`
  fs.writeFileSync(m.hook, teamPkg, { mode: 0o755 })
  const pb = runDna(web, ['hook', 'install', '--force'])
  expect(pb.code === 0 && read(m.hook) === teamPkg && pb.stdout.includes("dna's check on line 4, beside lines of your own"), `9b: a package block with a line of the user's own: present, nothing written (got ${pb.stdout}${pb.stderr})`)
  const pbc = runDna(web, ['hook', 'install', '--force', '--config=ds-lint.config.json'])
  expect(pbc.code === 1 && read(m.hook) === teamPkg && pbc.stderr.includes(`    ${pkgLine('pkg/web', " --config='ds-lint.config.json'")}\n`), '9b: …another --config with --force: refused, every byte kept, the exact line printed')
  // a package block with `echo pkg-mine` beside today's line: the user's (one line of dna's is not
  // enough for dna to own it) — present with --force, refused for another --config, every byte kept
  const mine = `#!/bin/sh\n${BEGIN.replace('(.)', '(pkg/web)')}\necho pkg-mine\n${pkgLine('pkg/web')}\n# <<< dna hook install (pkg/web) <<<\n`
  fs.writeFileSync(m.hook, mine, { mode: 0o755 })
  const pm = runDna(web, ['hook', 'install', '--force'])
  expect(pm.code === 0 && read(m.hook) === mine && pm.stdout.includes('— nothing written') && pm.stdout.includes("(dna's check on line 4, beside lines of your own)"), `9b: \`echo pkg-mine\` beside today's line, --force: nothing written, reported present beside lines of your own (got ${pm.code}: ${pm.stdout}${pm.stderr})`)
  const pmc = runDna(web, ['hook', 'install', '--force', '--config=ds-lint.config.json'])
  expect(pmc.code === 1 && read(m.hook) === mine && pmc.stderr.includes('make line 4 this one'), `9b: …--force --config=ds-lint.config.json: exit 1, the file byte-identical, "make line 4 this one" (got ${pmc.code}: ${pmc.stderr})`)
  const pmd = hookOf(web)
  expect(pmd.status === 'ok' && !(pmd.fix ?? '').includes('replaces only that block') && !pmd.detail.includes('replaces only that block'), `9b: …doctor in the package never says "replaces only that block" (got ${pmd.status}: ${pmd.detail} / ${pmd.fix})`)
  const oldForm = (rel) => `(cd ${q(rel)} && ${hookLine()}) || exit 1`
  // the reverse order — dna's line FIRST, `echo pkg-mine` after it — in today's form and #416's older
  // one: still the user's block (a dna line leading it does not make it dna's), every byte kept
  for (const [form, dnaLine] of [['today\'s line', pkgLine('pkg/web')], ['#416\'s older form', oldForm('pkg/web')]]) {
    const rev = `#!/bin/sh\n${BEGIN.replace('(.)', '(pkg/web)')}\n${dnaLine}\necho pkg-mine\n# <<< dna hook install (pkg/web) <<<\n`
    fs.writeFileSync(m.hook, rev, { mode: 0o755 })
    const rc = runDna(web, ['hook', 'install', '--force', '--config=ds-lint.config.json'])
    expect(rc.code === 1 && read(m.hook) === rev && rc.stderr.includes('make line 3 this one'), `9b (${form} first, then echo pkg-mine): --force --config: exit 1, the file byte-identical, "make line 3 this one" (got ${rc.code}: ${rc.stderr})`)
    const rf = runDna(web, ['hook', 'install', '--force'])
    const today = dnaLine === pkgLine('pkg/web')
    expect(read(m.hook) === rev && read(m.hook).includes('echo pkg-mine\n') && (today ? rf.code === 0 && rf.stdout.includes("— nothing written") && rf.stdout.includes("(dna's check on line 3, beside lines of your own)") : rf.code === 1 && rf.stderr.includes('which is in an older form') && rf.stderr.includes('make line 3 this one')), `9b (${form} first, then echo pkg-mine): plain --force keeps \`echo pkg-mine\` — ${today ? 'reported present' : 'refused, the line to change printed'} (got ${rf.code}: ${rf.stdout}${rf.stderr})`)
    const rd = hookOf(web)
    expect(rd.status === (today ? 'ok' : 'warn') && !`${rd.detail} ${rd.fix ?? ''}`.includes('replaces only that block') && (today || rd.fix.startsWith('make line 3 this one yourself')), `9b (${form} first, then echo pkg-mine): doctor never says "replaces only that block" (got ${rd.status}: ${rd.detail} / ${rd.fix})`)
  }
  const teamOld = teamPkg.replace(pkgLine('pkg/web'), oldForm('pkg/web'))
  fs.writeFileSync(m.hook, teamOld, { mode: 0o755 })
  const dbo = hookOf(web)
  expect(dbo.status === 'warn' && dbo.detail.includes('its check line is in an older form') && dbo.fix.startsWith('make line 4 this one yourself') && dbo.fix.endsWith(pkgLine('pkg/web')) && !dbo.fix.includes('replaces'), `9b: …its line in #416's older form: doctor says outdated, the fix an edit by hand (got ${dbo.detail} / ${dbo.fix})`)
  const pbo = runDna(web, ['hook', 'install', '--force'])
  expect(pbo.code === 1 && read(m.hook) === teamOld && pbo.stderr.includes('which is in an older form'), '9b: …install --force: refused, every byte kept')
  // (c) dna's own exact blocks are still updated in place
  const ownOld = `#!/bin/sh\necho team\n${hookBlock(undefined, { label: 'pkg/web', line: oldForm('pkg/web') })}`
  fs.writeFileSync(m.hook, ownOld, { mode: 0o755 })
  const uo = runDna(web, ['hook', 'install', '--force'])
  expect(uo.code === 0 && read(m.hook) === `#!/bin/sh\necho team\n${pkgBlock('pkg/web')}`, `9c: dna's own block with #416's older line: updated in place (got ${uo.stdout}${uo.stderr})`)
  const exactWrap = ['#!/bin/sh', BEGIN, ...body.slice(2, -1), END, ...pkgBlock('pkg/web').split('\n')].join('\n')
  fs.writeFileSync(m.hook, exactWrap, { mode: 0o755 })
  const ew = runDna(m.root, ['hook', 'install'])
  expect(ew.code === 0 && read(m.hook) === exactWrap && hookOf(m.root).status === 'ok', `9c: the (.) block wrapping dna's exact hook body: dna's own, current — nothing written (got ${ew.stdout}${ew.stderr})`)
  const ewc = runDna(m.root, ['hook', 'install', '--config=ds-lint.config.json'])
  expect(ewc.code === 0 && read(m.hook) === `#!/bin/sh\n${topBlock('ds-lint.config.json')}${pkgBlock('pkg/web')}`, `9c: …another --config: dna's own, so it is rewritten in place (got ${ewc.stdout}${ewc.stderr})`)
}
} finally {
  for (const d of tmps) fs.rmSync(d, { recursive: true, force: true })
}

console.log(failures ? `\n${failures} failure(s)\n` : '\nall monorepo-hook-blocks checks passed\n')
process.exit(failures ? 1 : 0)
