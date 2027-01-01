#!/usr/bin/env node
/**
 * Issue #416 — a dna project below the top of its git repository (a package of a monorepo:
 * `.dna/` and `ds-lint.config.json` in `pkg/web/`, `.git` at the top). Git names a diff's files
 * from the top (`+++ b/pkg/web/src/b.css`) while the scope is read from the package, so diff
 * mode checked 0 files, said "nothing to check" and exited 0 with violations staged. Through the
 * REAL git binary in real scratch repositories:
 *   1. `dna check` in diff mode (staged, unstaged line, untracked, `--base`) checks the lines
 *      changed in the package, and nothing changed outside it (the top, a sibling package whose
 *      name starts with the same letters);
 *   2. a diff name outside the project (only possible with no include entry) is named:
 *      `outsideProject` and the ⚠ line, for `dna check` and `dna similar`;
 *   3. `dna similar` in diff mode sees a staged rebuild in the package;
 *   4. identity staleness is counted from the package: a commit to its source and one to a
 *      token source outside its includePaths count, a commit outside the package does not, nor
 *      does one to a file at the top with the same relative path as the token source (the
 *      `:(glob)` pathspec is read from the package); `stalenessNotCounted` is named there;
 *   5. `.dna/identity.yaml` tracking is asked from the package: `dna check`'s ⚠ line, doctor's
 *      `identity-tracked` (untracked, tracked, git-ignored);
 *   6. no repository: nothing new — with no git installed too; git that does not answer is named;
 *   7. the line `dna hook install` prints for a package, added to the top's pre-commit file for
 *      two packages: a REAL commit with a violation in either package is refused, a clean one
 *      goes through (and through a linked worktree of the repository).
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync, execFileSync } from 'node:child_process'
import { runLint, runSimilar, runStart } from '../core/index.mjs'
import { setEngine } from '../core/engine.mjs'
// #694: learned is the default engine now; this test is about the old engine's behaviour, so it pins it
setEngine('old')
import { oldEngine, pinOldConfig } from './fixtures/old-engine.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const BIN = path.join(__dirname, '../bin/dna.mjs')

let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
console.log('\nmonorepo-diff (issue #416) — a dna project below the top of its git repository')

const tmps = []
const mk = (prefix) => { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix))); tmps.push(d); return d }
const emptyGlobal = path.join(mk('dna-mr-gitcfg-'), 'gitconfig')
fs.writeFileSync(emptyGlobal, '')
process.env.GIT_CONFIG_GLOBAL = emptyGlobal
process.env.GIT_CONFIG_NOSYSTEM = '1'

const GITC = ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false']
const git = (cwd, args) => execFileSync('git', [...GITC, ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
const commit = (cwd, msg) => spawnSync('git', [...GITC, 'commit', '-q', '-m', msg], { cwd, encoding: 'utf8' })
const head = (cwd) => git(cwd, ['rev-parse', 'HEAD']).trim()
const runDna = (cwd, args, env = process.env) => { const r = spawnSync(process.execPath, [BIN, ...oldEngine(args)], { cwd, encoding: 'utf8', env }); return { code: r.status, stdout: r.stdout, stderr: r.stderr } }
const byId = (result, id) => result.checks.find((c) => c.id === id)
const doctorJson = (cwd, env) => JSON.parse(runDna(cwd, ['doctor', '--json'], env).stdout)
const WIN = process.platform === 'win32'
const quiet = async (fn) => { const orig = console.log; const lines = []; console.log = (...a) => lines.push(a.join(' ')); let result; try { result = await fn() } finally { console.log = orig } return { result, out: lines.join('\n') } }
const write = (root, rel, text) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), text) }
const OK = '.a{padding:8px}\n'
const OFF = (cls) => `.${cls}{padding:13px}\n` // off the 4px grid: an off-grid-spacing error
const files = (r) => [...new Set(r.errors.map((e) => `${e.file}:${e.line}`))].sort().join(' ')

/** A repository whose package `pkg/web` (and any `extra` packages) is a dna project; the base
 *  commit holds them, the identity included. */
async function monorepo(prefix, { extra = [], config = {}, legacy = false } = {}) {
  const top = mk(prefix)
  git(top, ['init', '-q']); git(top, ['config', 'maintenance.auto', 'false']); git(top, ['config', 'gc.auto', '0'])
  write(top, '.gitignore', 'node_modules\n')
  write(top, 'other/x.css', OK) // generic-ok: test fixture path, outside every package
  write(top, 'src/top.css', OK) // generic-ok: test fixture path, the same relative path as the package's source, at the top
  for (const rel of ['pkg/web', ...extra]) {
    const pkg = path.join(top, ...rel.split('/'))
    write(pkg, 'src/a.css', OK) // generic-ok: test fixture path, this package's DEFAULT_CONFIG.includePaths
    await quiet(() => runStart({ root: pkg, yes: true })); pinOldConfig(pkg) // #694: the hook runs dna with no flag
    const cfg = JSON.parse(fs.readFileSync(path.join(pkg, 'ds-lint.config.json'), 'utf8'))
    fs.writeFileSync(path.join(pkg, 'ds-lint.config.json'), JSON.stringify({ ...cfg, ...config }, null, 2))
    // an old violation, committed: diff mode must not read it as a change (#416 review)
    if (legacy) write(pkg, 'src/legacy.css', OFF('old')) // generic-ok: test fixture path
  }
  git(top, ['add', '-A'])
  commit(top, 'base')
  return { top, pkg: path.join(top, 'pkg', 'web') }
}

try {
// ── 1. diff mode checks the lines changed in the package, nothing outside it ──────────────
{
  const { top, pkg } = await monorepo('dna-mr-diff-', { extra: ['pkg/web-old'] })
  write(pkg, 'src/b.css', OFF('b')) // staged, new // generic-ok: test fixture path
  write(pkg, 'src/a.css', `${OK}${OFF('a2')}`) // tracked, one line added (unstaged) // generic-ok: test fixture path
  write(top, 'other/y.css', OFF('y')) // outside the package
  write(top, 'src/top2.css', OFF('t')) // the top's own src/, not the package's // generic-ok: test fixture path
  write(top, 'pkg/web-old/src/c.css', OFF('c')) // a sibling package whose name starts with "web"
  git(top, ['add', 'pkg/web/src/b.css', 'other/y.css', 'src/top2.css', 'pkg/web-old/src/c.css']) // generic-ok: test fixture path
  write(pkg, 'src/u.css', OFF('u')) // untracked // generic-ok: test fixture path
  const { result: r } = await quiet(() => runLint({ root: pkg, audit: false, base: 'HEAD' }))
  expect(r.status === 'fail' && files(r) === 'src/a.css:2 src/b.css:1 src/u.css:1', `1: diff mode in the package checks its staged, changed and untracked lines, and only those (got ${r.status}: ${files(r)})`) // generic-ok: test fixture path
  expect(!r.outsideProject && !r.pathWarnings.length, `1: no file is named outside the project: the pathspecs are the package's (got ${JSON.stringify(r.outsideProject)} / ${JSON.stringify(r.pathWarnings)})`)
  const cli = runDna(pkg, ['check', '--only=lint'])
  expect(cli.code === 1 && /ERROR {2}off-grid-spacing +src\/b\.css:1/.test(cli.stdout) && !cli.stdout.includes('nothing to check'), `1: \`dna check\` in the package fails on the staged violation, exit 1 (got ${cli.code})`)
  // committed: --base names the commit before
  git(top, ['add', '-A']); commit(top, 'changes')
  const { result: rb } = await quiet(() => runLint({ root: pkg, audit: false, base: 'HEAD~1' }))
  expect(rb.status === 'fail' && files(rb) === 'src/a.css:2 src/b.css:1 src/u.css:1', `1: --base=HEAD~1 checks the lines the commit changed in the package (got ${rb.status}: ${files(rb)})`) // generic-ok: test fixture path
  const { result: rn } = await quiet(() => runLint({ root: pkg, audit: false, base: 'HEAD' }))
  expect(rn.status === 'no-op' && !rn.errors.length, `1: nothing changed since HEAD: nothing to check, as at the top (got ${rn.status})`)
  // the same tree checked from the top (its own config): only the top's files, as before
  write(top, 'ds-lint.config.json', JSON.stringify({ engine: 'old', includePaths: ['src', 'other'] }))
  write(top, 'src/top3.css', OFF('t3')) // generic-ok: test fixture path
  const { result: rt } = await quiet(() => runLint({ root: top, audit: false, base: 'HEAD~1' }))
  expect(files(rt) === 'other/y.css:1 src/top2.css:1 src/top3.css:1', `1: at the top, the top's own scope, as before (got ${files(rt)})`)
}

// ── 2. a diff name outside the project is named, never dropped ────────────────────────────
{
  const { top, pkg } = await monorepo('dna-mr-outside-', { config: { includePaths: [], inventory: { dirs: ['src'] } } })
  write(top, 'other/y.css', OFF('y'))
  write(top, 'other/Y.tsx', 'export const Y = () => <b className="x">y</b>\n')
  git(top, ['add', '-A'])
  const { result: r, out } = await quiet(() => runLint({ root: pkg, audit: false, base: 'HEAD' }))
  expect(JSON.stringify(r.outsideProject) === JSON.stringify(['other/Y.tsx', 'other/y.css']), `2: dna check — the changed files outside the project are named in outsideProject (got ${JSON.stringify(r.outsideProject)})`)
  expect(out.includes('⚠ 2 changed file(s) outside this project, not checked: other/Y.tsx, other/y.css — git names them from the top of the repository, and this project is pkg/web there') && !r.errors.length, `2: …and on a ⚠ line; nothing outside is checked (got ${JSON.stringify(out.split('\n').filter((l) => l.includes('outside this project')))})`)
  const { result: s, out: sOut } = await quiet(() => runSimilar({ root: pkg, audit: false, base: 'HEAD' }))
  expect(JSON.stringify(s.outsideProject) === JSON.stringify(['other/Y.tsx', 'other/y.css']) && sOut.includes('⚠ 2 changed file(s) outside this project, not checked: other/Y.tsx, other/y.css'), `2: dna similar names them too (got ${JSON.stringify(s.outsideProject)})`)
}

// ── 3. dna similar sees a staged rebuild in the package ───────────────────────────────────
{
  const { top, pkg } = await monorepo('dna-mr-similar-', { config: { inventory: { dirs: ['src/components'] } } }) // generic-ok: test fixture path
  const chip = 'inline-flex items-center gap-1 rounded-full px-3 py-1 text-xs font-semibold bg-gray-100 text-gray-600'
  write(pkg, 'src/components/Tag.tsx', `export function Tag({ children }: { children: string }) {\n  return <span className="${chip}">{children}</span>\n}\n`) // generic-ok: test fixture path
  git(top, ['add', '-A']); commit(top, 'library')
  write(pkg, 'src/pages/Screen.tsx', `export function Screen() {\n  return <main><span className="${chip}">new</span></main>\n}\n`) // generic-ok: test fixture path
  git(top, ['add', '-A']) // staged: only the diff names it
  const { result: s } = await quiet(() => runSimilar({ root: pkg, audit: false, base: 'HEAD' }))
  expect(s.status === 'findings' && s.findings.some((f) => f.file === 'src/pages/Screen.tsx' && f.name === 'Tag'), `3: dna similar in diff mode finds the staged rebuild of Tag in the package (got ${s.status}: ${JSON.stringify(s.findings?.map((f) => `${f.file}→${f.name}`))})`) // generic-ok: test fixture path
}

// ── 4. identity staleness is counted from the package ─────────────────────────────────────
{
  const { top, pkg } = await monorepo('dna-mr-stale-', { config: { tokenSources: ['src/**/*.css', 'tokens/*.css', '/abs/x.css'] } }) // generic-ok: test fixture path
  write(pkg, 'tokens/t.css', ':root{--x:#123456}\n'); git(top, ['add', '-A']); commit(top, 'token file') // counted: a token source
  write(top, 'other/x.css', '.x{padding:12px}\n'); git(top, ['add', '-A']); commit(top, 'outside') // not counted
  write(top, 'tokens/t.css', ':root{--y:#654321}\n'); git(top, ['add', '-A']); commit(top, 'top tokens') // not counted: the top's tokens/, not the package's
  write(pkg, 'src/a.css', '.a{padding:12px}\n'); git(top, ['add', '-A']); commit(top, 'source') // counted // generic-ok: test fixture path
  const { result: r } = await quiet(() => runLint({ root: pkg, audit: true }))
  expect(r.staleness?.commitsSinceExtraction === 2 && r.staleness.message.includes('2 commit(s) have touched checked source or the files the identity is read from (token sources) since'), `4: staleness counts the package's source and token-source commits, not the ones outside it (got ${r.staleness?.commitsSinceExtraction}: ${r.staleness?.message?.slice(0, 160)})`)
  expect(JSON.stringify(r.stalenessNotCounted) === JSON.stringify([{ pattern: '/abs/x.css', reason: 'not a pattern dna reads: an absolute path' }]), `4: a token source staleness cannot count is named in the package (got ${JSON.stringify(r.stalenessNotCounted)})`)
  const d = byId(doctorJson(pkg), 'identity')
  expect(d.status === 'warn' && d.detail.includes('2 commit(s) have touched') && d.detail.includes('not counted for staleness: tokenSources "/abs/x.css"'), `4: doctor's identity line gives the same count (got ${d.status}: ${d.detail.slice(0, 160)})`)
}

// ── 5. .dna/identity.yaml tracking is asked from the package ──────────────────────────────
{
  const top = mk('dna-mr-track-')
  git(top, ['init', '-q']); git(top, ['config', 'maintenance.auto', 'false']); git(top, ['config', 'gc.auto', '0'])
  const pkg = path.join(top, 'pkg', 'web')
  write(pkg, 'src/a.css', OK) // generic-ok: test fixture path
  await quiet(() => runStart({ root: pkg, yes: true })); pinOldConfig(pkg) // #694: the hook runs dna with no flag
  const { result: r, out } = await quiet(() => runLint({ root: pkg, audit: true }))
  expect(r.identityTrackingWarning === '.dna/identity.yaml is untracked — add it (git add .dna/identity.yaml) so CI and every other machine check the same record.' && out.includes('⚠ .dna/identity.yaml is untracked'), `5: dna check in the package says the identity is untracked (got ${r.identityTrackingWarning})`)
  const it = byId(doctorJson(pkg), 'identity-tracked')
  expect(it.status === 'missing' && it.fix === 'git add .dna/identity.yaml', `5: doctor's identity-tracked is missing, fix git add (got ${it.status}: ${it.detail})`)
  git(pkg, ['add', '.dna/identity.yaml'])
  const ok = byId(doctorJson(pkg), 'identity-tracked')
  expect(ok.status === 'ok' && ok.detail === '.dna/identity.yaml is tracked', `5: once added (from the package), identity-tracked is ok (got ${ok.status}: ${ok.detail})`)
  const { result: r2 } = await quiet(() => runLint({ root: pkg, audit: true }))
  expect(!r2.identityTrackingWarning, '5: …and dna check says nothing')
  git(pkg, ['rm', '-q', '--cached', '.dna/identity.yaml'])
  write(top, '.gitignore', '.dna/\n')
  const ig = byId(doctorJson(pkg), 'identity-tracked')
  expect(ig.status === 'missing' && ig.detail === '.dna/identity.yaml is git-ignored by the rule ".dna/" (../../.gitignore, line 1). identity.yaml is meant to be committed so CI and every other machine check the same record.' && ig.fix.startsWith('remove the ".dna/" catch-all (../../.gitignore, line 1), keep only the two lines dna itself manages'), `5: a .dna/ catch-all in the top's .gitignore: the rule git names, its file and line, and the catch-all fix (got ${ig.status}: ${ig.detail} / ${ig.fix})`)
  // the package's own .gitignore: named from the package
  write(top, '.gitignore', 'node_modules\n'); write(pkg, '.gitignore', '# ledger\n.dna/*\n')
  const own = byId(doctorJson(pkg), 'identity-tracked')
  expect(own.detail.startsWith('.dna/identity.yaml is git-ignored by the rule ".dna/*" (.gitignore, line 2).') && own.fix.startsWith('remove the ".dna/*" catch-all (.gitignore, line 2)'), `5: the package's own .gitignore is named from the package (got ${own.detail} / ${own.fix})`)
  fs.rmSync(path.join(pkg, '.gitignore'))
  // #416 review — the top's .gitignore ignores the whole package directory: that rule is named
  write(top, '.gitignore', 'node_modules\npkg/\n')
  const { result: rp, out: outP } = await quiet(() => runLint({ root: pkg, audit: true }))
  const want = '.dna/identity.yaml is git-ignored by the rule "pkg/" (../../.gitignore, line 2). identity.yaml is meant to be committed so CI and every other machine check the same record.'
  expect(rp.identityTrackingWarning === want && outP.includes(`⚠ ${want}`), `5: the top ignores pkg/: dna check names that rule (got ${rp.identityTrackingWarning})`)
  const igp = byId(doctorJson(pkg), 'identity-tracked')
  expect(igp.status === 'missing' && igp.detail === want && igp.fix.startsWith('change the rule "pkg/" (../../.gitignore, line 2) so it no longer covers .dna/identity.yaml') && !igp.fix.includes('catch-all'), `5: …and doctor's fix says to change that rule, not a .dna/ catch-all (got ${igp.fix})`)
}

// ── 6. no repository: nothing new; git that does not answer is named ──────────────────────
{
  const root = mk('dna-mr-nogit-')
  write(root, 'src/a.css', OK) // generic-ok: test fixture path
  await quiet(() => runStart({ root, yes: true })); pinOldConfig(root) // #694: the hook runs dna with no flag
  const { result: r } = await quiet(() => runLint({ root, audit: true }))
  expect(!r.staleness && !r.stalenessNotChecked && !r.identityTrackingWarning && !(r.stalenessNotCounted?.length), `6: in no repository, no staleness and no tracking line, as before (got ${JSON.stringify([r.staleness, r.stalenessNotChecked, r.identityTrackingWarning])})`)
  if (!WIN) {
    // no git installed at all: still nothing (only node on PATH)
    const bin = mk('dna-mr-nogitbin-')
    fs.symlinkSync(process.execPath, path.join(bin, 'node'))
    const c = runDna(root, ['check', '--audit', '--only=lint'], { ...process.env, PATH: bin })
    expect(c.code === 0 && !/could not ask git|staleness not checked|git is not installed/.test(c.stdout + c.stderr), `6: with no git installed, dna check --audit says nothing about git (got ${c.code}: ${JSON.stringify((c.stdout + c.stderr).split('\n').filter((l) => /git/.test(l)))})`)
    // git that does not answer whether there is a repository: named, never silence
    const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim()
    const slow = mk('dna-mr-slowgit-')
    fs.writeFileSync(path.join(slow, 'git'), `#!/bin/sh\nfor a in "$@"; do\n  if [ "$a" = --show-toplevel ]; then exec sleep 30; fi\ndone\nexec "${realGit}" "$@"\n`, { mode: 0o755 })
    const s = runDna(root, ['check', '--audit', '--only=lint'], { ...process.env, PATH: `${slow}${path.delimiter}${process.env.PATH}`, DNA_GIT_TIMEOUT_MS: '300' })
    expect(s.stdout.includes('⚠ identity staleness not checked — git did not answer within 300 ms (git rev-parse)') && s.stdout.includes('⚠ could not ask git whether .dna/identity.yaml is tracked: git did not answer within 300 ms (git rev-parse)'), `6: git that does not answer is named for staleness and tracking (got ${JSON.stringify(s.stdout.split('\n').filter((l) => /git/.test(l)))})`)
  }
}

// ── 7. the printed hook line, for two packages, with REAL commits ─────────────────────────
if (!WIN) {
  const { top, pkg } = await monorepo('dna-mr-hook-', { extra: ['pkg/my app'], legacy: true })
  const pkg2 = path.join(top, 'pkg', 'my app')
  const lines = []
  for (const p of [pkg, pkg2]) {
    // the version under test, as the package's own install
    write(p, 'node_modules/.bin/dna', `#!/bin/sh\nexec "${process.execPath}" "${BIN}" "$@"\n`)
    fs.chmodSync(path.join(p, 'node_modules/.bin/dna'), 0o755)
    const r = runDna(p, ['hook', 'install'])
    const line = r.stderr.split('\n').find((l) => l.startsWith('    (cd '))?.slice(4)
    expect(r.code === 1 && !!line, `7: dna hook install in ${path.relative(top, p)} prints the line and writes nothing, exit 1`)
    lines.push(line)
  }
  expect(lines[0]?.startsWith("(cd 'pkg/web' && unset GIT_DIR GIT_WORK_TREE && ") && lines[1]?.startsWith("(cd 'pkg/my app' && unset GIT_DIR GIT_WORK_TREE && ") && lines.every((l) => l?.endsWith(') || exit 1')), `7: each package's line runs dna in that package, with git's hook variables unset (got ${JSON.stringify(lines)})`)
  const hook = path.join(top, '.git', 'hooks', 'pre-commit')
  fs.mkdirSync(path.dirname(hook), { recursive: true })
  fs.writeFileSync(hook, `#!/bin/sh\n${lines.join('\n')}\n`, { mode: 0o755 })
  const tryCommit = (cwd, msg) => { const before = head(cwd); const c = commit(cwd, msg); return { code: c.status, landed: head(cwd) !== before } }
  write(pkg2, 'src/b.css', OFF('b')); git(top, ['add', '-A']) // generic-ok: test fixture path
  const bad2 = tryCommit(top, 'violation in my app')
  expect(bad2.code !== 0 && !bad2.landed, `7: a commit with a violation in the second package is refused (exit ${bad2.code})`)
  write(pkg2, 'src/b.css', '.b{padding:12px}\n'); git(top, ['add', '-A']) // generic-ok: test fixture path
  const good = tryCommit(top, 'clean')
  expect(good.code === 0 && good.landed, `7: the same commit made clean goes through (exit ${good.code})`)
  write(pkg, 'src/c.css', OFF('c')); git(top, ['add', '-A']) // generic-ok: test fixture path
  const bad1 = tryCommit(top, 'violation in web')
  expect(bad1.code !== 0 && !bad1.landed, `7: a commit with a violation in the first package is refused (exit ${bad1.code})`)
  git(top, ['reset', '-q', '--hard'])
  write(top, 'other/z.css', OFF('z')); git(top, ['add', '-A'])
  const outside = tryCommit(top, 'outside')
  expect(outside.code === 0 && outside.landed, `7: a violation outside both packages is not theirs to refuse (exit ${outside.code})`)
  // a linked worktree runs the same file, at its own top
  const wt = path.join(mk('dna-mr-wt-'), 'wt')
  git(top, ['worktree', 'add', '-q', wt])
  const wpkg = path.join(wt, 'pkg', 'web')
  write(wpkg, 'node_modules/.bin/dna', `#!/bin/sh\nexec "${process.execPath}" "${BIN}" "$@"\n`)
  fs.chmodSync(path.join(wpkg, 'node_modules/.bin/dna'), 0o755)
  write(path.join(wt, 'pkg', 'my app'), 'node_modules/.bin/dna', `#!/bin/sh\nexec "${process.execPath}" "${BIN}" "$@"\n`)
  fs.chmodSync(path.join(wt, 'pkg', 'my app', 'node_modules/.bin/dna'), 0o755)
  // #416 review — git runs the hook there with GIT_DIR=<repo>/.git/worktrees/<name>: without the
  // unset, the committed legacy violation read as untracked and refused every clean commit
  write(wpkg, 'src/c2.css', OK); git(wt, ['add', '-A']) // generic-ok: test fixture path
  const wfirst = tryCommit(wt, 'clean first commit in a worktree')
  expect(wfirst.code === 0 && wfirst.landed, `7: in a linked worktree, a clean commit goes through despite the committed old violation (exit ${wfirst.code})`)
  write(wpkg, 'src/c3.css', OK); write(wpkg, 'src/c4.css', OFF('c4')); git(wt, ['add', '-A']) // generic-ok: test fixture path
  // #557 — the hook judges what the commit holds (git's temporary index for `git commit -- <file>`):
  // a partial commit of the violation is refused; one of the clean file alone, the violation staged
  // beside it but not committed, goes through with that file only
  const before = head(wt); const partialBad = spawnSync('git', [...GITC, 'commit', '-q', '-m', 'partial', '--', 'pkg/web/src/c4.css'], { cwd: wt, encoding: 'utf8' }) // generic-ok: test fixture path
  expect(partialBad.status !== 0 && head(wt) === before, `7: a partial commit (git commit -- <file>) in the worktree is still checked: the violation it commits fails it, as at the top (exit ${partialBad.status})`)
  const partial = spawnSync('git', [...GITC, 'commit', '-q', '-m', 'partial', '--', 'pkg/web/src/c3.css'], { cwd: wt, encoding: 'utf8' }) // generic-ok: test fixture path
  const landed = git(wt, ['show', '--name-only', '--format=', 'HEAD']).trim()
  expect(partial.status === 0 && head(wt) !== before && landed === 'pkg/web/src/c3.css', `7: …and one of the clean file alone goes through: the violation staged beside it is not in that commit (#557) (exit ${partial.status}, committed ${JSON.stringify(landed)})`)
  git(wt, ['reset', '-q', '--hard'])
  write(wpkg, 'src/d.css', OFF('d')); git(wt, ['add', '-A']) // generic-ok: test fixture path
  const wbad = tryCommit(wt, 'violation in a worktree')
  expect(wbad.code !== 0 && !wbad.landed, `7: in a linked worktree, a violation in the package is refused too (exit ${wbad.code})`)
  write(wpkg, 'src/d.css', '.d{padding:16px}\n'); git(wt, ['add', '-A']) // generic-ok: test fixture path
  const wgood = tryCommit(wt, 'clean in a worktree')
  expect(wgood.code === 0 && wgood.landed, `7: …and a clean one goes through (exit ${wgood.code})`)
}

// ── 8. git settings that change what a diff prints (#416 review) ──────────────────────────
// `diff.relative` named a package's changes from the package, read as outside it; an external
// diff, custom prefixes, forced colour or a textconv driver hid changed lines at the top too
if (!WIN) {
  const tools = mk('dna-mr-difftools-')
  const silentDiff = path.join(tools, 'silent-diff'); fs.writeFileSync(silentDiff, '#!/bin/sh\nexit 0\n', { mode: 0o755 })
  const shiftConv = path.join(tools, 'shift'); fs.writeFileSync(shiftConv, '#!/bin/sh\necho\ncat "$1"\n', { mode: 0o755 })
  const settings = [
    ['diff.relative=true', [['diff.relative', 'true']]],
    ['diff.external', [['diff.external', silentDiff]]],
    ['GIT_EXTERNAL_DIFF', [], { GIT_EXTERNAL_DIFF: silentDiff }],
    ['diff.srcPrefix / diff.dstPrefix', [['diff.srcPrefix', 'old/'], ['diff.dstPrefix', 'new/']]],
    ['color.ui=always', [['color.ui', 'always']]],
    ['a textconv driver', [['diff.shift.textconv', shiftConv]], {}, '*.css diff=shift\n'],
  ]
  for (const [label, config, env = {}, attributes] of settings) {
    const { top, pkg } = await monorepo('dna-mr-cfg-', { config: { inventory: { dirs: ['src/components'] } } }) // generic-ok: test fixture path
    write(top, 'ds-lint.config.json', JSON.stringify({ engine: 'old', includePaths: ['src'] }))
    if (attributes) write(top, '.gitattributes', attributes)
    git(top, ['add', '-A']); commit(top, 'top config')
    for (const [k, v] of config) git(top, ['config', k, v])
    // a line added to a tracked file (a new file's lines are all changed, whatever git prints)
    write(pkg, 'src/a.css', `${OK}${OFF('a2')}`); write(top, 'src/top.css', `${OK}${OFF('t2')}`) // generic-ok: test fixture path
    write(pkg, 'src/pages/P.tsx', 'export const P = () => <i className="x">p</i>\n') // generic-ok: test fixture path
    git(top, ['add', '-A'])
    const saved = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]))
    Object.assign(process.env, env)
    try {
      const { result: rp } = await quiet(() => runLint({ root: pkg, audit: false, base: 'HEAD' }))
      expect(files(rp) === 'src/a.css:2' && !rp.outsideProject, `8 (${label}): in the package, the staged line is checked where it is (got ${files(rp)} / ${JSON.stringify(rp.outsideProject)})`) // generic-ok: test fixture path
      const { result: rt } = await quiet(() => runLint({ root: top, audit: false, base: 'HEAD' }))
      expect(files(rt) === 'src/top.css:2', `8 (${label}): at the top too (got ${files(rt)})`) // generic-ok: test fixture path
      const { result: s } = await quiet(() => runSimilar({ root: pkg, audit: false, base: 'HEAD' }))
      expect(!s.outsideProject && s.status !== 'error', `8 (${label}): dna similar reads the package's changed files as its own (got ${s.status} / ${JSON.stringify(s.outsideProject)})`)
    } finally {
      for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v }
    }
  }
}

// ── 9. git is asked once per run where the project is (#416 review) ───────────────────────
if (!WIN) {
  const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim()
  const counting = (act = '') => {
    const bin = mk('dna-mr-countgit-')
    const log = path.join(bin, 'calls')
    fs.writeFileSync(log, '')
    fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\nfor a in "$@"; do\n  if [ "$a" = --show-toplevel ]; then echo x >> "${log}"; ${act || ':'}; fi\ndone\nexec "${realGit}" "$@"\n`, { mode: 0o755 })
    return { env: { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}` }, calls: () => fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).length, reset: () => fs.writeFileSync(log, '') }
  }
  const nogit = mk('dna-mr-count-nogit-')
  write(nogit, 'src/a.css', OK) // generic-ok: test fixture path
  await quiet(() => runStart({ root: nogit, yes: true })); pinOldConfig(nogit) // #694: the hook runs dna with no flag
  const { pkg } = await monorepo('dna-mr-count-pkg-')
  for (const [where, root] of [['no repository', nogit], ['a package', pkg]]) {
    const c = counting()
    runDna(root, ['check', '--audit', '--only=lint'], c.env)
    const check = c.calls(); c.reset()
    runDna(root, ['doctor'], c.env)
    const doctor = c.calls()
    expect(check === 1 && doctor === 1, `9 (${where}): dna check and dna doctor each ask git once where the project is (got check ${check}, doctor ${doctor})`)
  }
  const slow = counting('exec sleep 30')
  const t0 = Date.now()
  runDna(nogit, ['doctor'], { ...slow.env, DNA_GIT_TIMEOUT_MS: '1500' })
  const ms = Date.now() - t0
  expect(slow.calls() === 1 && ms < 4000, `9: a git that hangs costs dna doctor one timeout, not one per line (asked ${slow.calls()} time(s), ${ms} ms with a 1500 ms limit)`)
}

// ── 10. outsideProject in the MCP payloads ───────────────────────────────────────────────
{
  const { checkToolGroup } = await import('../mcp/tools/check-tools.mjs')
  const { similarToolGroup } = await import('../mcp/tools/similar-tools.mjs')
  const fakeServer = () => { const tools = {}; return { tools, tool: (name, _d, _s, handler) => { tools[name] = handler } } }
  const { top, pkg } = await monorepo('dna-mr-mcp-', { config: { includePaths: [], inventory: { dirs: ['src'] } } })
  write(top, 'other/y.css', OFF('y')); git(top, ['add', '-A']) // generic-ok: test fixture path
  const server = fakeServer()
  checkToolGroup.register(server, async () => ({ root: pkg }))
  similarToolGroup.register(server, async () => ({ root: pkg }))
  const c = JSON.parse((await server.tools.dna_check({ audit: false, cwd: pkg, only: ['lint'] })).content[0].text)
  expect(JSON.stringify(c.outsideProject) === JSON.stringify(['other/y.css']), `10: dna_check carries outsideProject (got ${JSON.stringify(c.outsideProject)})`)
  const s = JSON.parse((await server.tools.dna_similar({ audit: false, cwd: pkg })).content[0].text)
  expect(JSON.stringify(s.outsideProject) === JSON.stringify(['other/y.css']), `10: dna_similar carries outsideProject (got ${JSON.stringify(s.outsideProject)})`)
  const top2 = await monorepo('dna-mr-mcp2-')
  const server2 = fakeServer()
  checkToolGroup.register(server2, async () => ({ root: top2.pkg }))
  write(top2.pkg, 'src/b.css', OFF('b')); git(top2.top, ['add', '-A']) // generic-ok: test fixture path
  const c2 = JSON.parse((await server2.tools.dna_check({ audit: false, cwd: top2.pkg, only: ['lint'] })).content[0].text)
  expect(!('outsideProject' in c2) && c2.status === 'fail', `10: absent when nothing is outside (got ${JSON.stringify(Object.keys(c2))})`)
}
} finally {
  for (const d of tmps) fs.rmSync(d, { recursive: true, force: true })
}

console.log(failures ? `\n${failures} failure(s)\n` : '\nall monorepo-diff checks passed\n')
process.exit(failures ? 1 : 0)
