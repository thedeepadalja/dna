#!/usr/bin/env node
/**
 * Issue #575 — the guarded hook line from before 0.2.31 (no `DNA_HOOK=1`), pasted by hand into a
 * pre-commit file dna does not own. Since #557 a commit through it judges the working tree, not the
 * staged content, yet doctor said "current" and `dna hook install --force` said "nothing written".
 * Through the REAL binary and real `git commit`s in scratch repositories:
 *   [old]     doctor: outdated, with the exact current guarded line to paste in its place
 *   [current] the guarded line with DNA_HOOK=1: doctor says current
 *   [install] `dna hook install` and `--force` on the old line in a file dna does not write (outside the
 *             project, or one git ignores): the replacement and the reason printed, exit 1, the file's
 *             bytes unchanged
 *   [project] in a project hook file dna writes, the old line is an outdated line like any other:
 *             without --force exit 1 with the reason and nothing written; --force replaces it with
 *             dna's block (DNA_HOOK=1), as it does a 0.2.30 line — never "already has … nothing written"
 *   [top]     the same at the top of a monorepo (git's hooks directory holding a package's block)
 *   [legacy]  doctor on the 0.2.30 line in a core.hooksPath file reports it outdated (it threw on
 *             `spec.name` before), and outside the project names the line to paste, not --force
 *   [real]    a real `git commit` through the pasted current line judges the staged content
 * Without the fix: [old] (doctor said current), [install]/[project]/[top] (nothing written, "already
 * has"), and [legacy] (doctor threw) fail; [current] and [real] with the current line already held.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const BIN = path.join(__dirname, '../bin/dna.mjs')
let failures = 0
const expect = (cond, msg, detail) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`); if (detail) console.log(`      ${String(detail).split('\n').join('\n      ')}`) } else console.log(`  ✓ ${msg}`) }

const tmps = []
const emptyGlobal = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dna-575-gitcfg-')), 'gitconfig')
fs.writeFileSync(emptyGlobal, '')
const ENV = { ...process.env, GIT_CONFIG_GLOBAL: emptyGlobal, GIT_CONFIG_NOSYSTEM: '1' }
delete ENV.DNA_HOOK
const w = (root, f, c) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), c) }
const git = (root, ...args) => spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { cwd: root, encoding: 'utf8', env: ENV })
const dna = (root, ...args) => { const r = spawnSync('node', [BIN, ...args], { cwd: root, encoding: 'utf8', env: ENV }); return { code: r.status, out: `${r.stdout}${r.stderr}` } }

const OLD = 'if [ -x ./node_modules/.bin/dna ]; then ./node_modules/.bin/dna check --only=lint,cn || exit 1; fi'
const NEW = 'if [ -x ./node_modules/.bin/dna ]; then DNA_HOOK=1 DNA_HOOK_SIMILAR=1 ./node_modules/.bin/dna check --only=lint,cn || exit 1; fi' // #662: the similar step
const GOOD = '.a { padding: 8px; }\n'
const DRIFT = '.c { padding: 17px; }\n'
const IDENTITY = `palette:\n  brand: { value: "#0055aa", from: code }\nscales:\n  spacing: 8\n  type:\n    body: { value: "14", from: code }\nfamilies:\n  allowed: []\n`

// a project whose pre-commit lives in .githooks (core.hooksPath), holding `line`; `outside` puts the file in a directory beside the project
function project(line, { outside = false, ignored = false, gitDir = false } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dna-575-'))); tmps.push(root)
  w(root, '.dna/identity.yaml', IDENTITY)
  w(root, 'app/tokens.css', ':root { --brand: #0055aa; --spacing-1: 8px; --spacing-2: 16px; }\n')
  w(root, 'ds-lint.config.json', JSON.stringify({ engine: 'old', includePaths: ['app'], tokenSources: ['app/tokens.css'] }))
  w(root, 'app/a.css', GOOD)
  w(root, 'node_modules/.bin/dna', `#!/bin/sh\nexec "${process.execPath}" "${BIN}" "$@"\n`); fs.chmodSync(path.join(root, 'node_modules/.bin/dna'), 0o755)
  w(root, '.gitignore', ignored ? 'node_modules\n.githooks/\n' : 'node_modules\n')
  git(root, 'init', '-q', '-b', 'main')
  let hooks = path.join(root, gitDir ? '.git/hooks' : '.githooks')
  if (outside) { hooks = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dna-575-hooks-'))); tmps.push(hooks) }
  const file = path.join(hooks, 'pre-commit')
  w(hooks, 'pre-commit', `#!/bin/sh\n# the team's hook\n${line}\n`); fs.chmodSync(file, 0o755)
  if (!gitDir) git(root, 'config', 'core.hooksPath', hooks)
  git(root, 'add', '-A'); git(root, 'commit', '-qm', 'init', '--no-verify')
  return { root, file }
}
const bytes = (f) => fs.readFileSync(f)
// doctor's hook row with its fix line
const hookRow = (out) => { const ls = out.split('\n'); const i = ls.findIndex((l) => /^\s*\S+ hook:/.test(l)); return i < 0 ? '' : ls.slice(i, /^\s*fix:/.test(ls[i + 1] ?? '') ? i + 2 : i + 1).join('\n') }

try {
  console.log('\nthe pre-0.2.31 guarded hook line is outdated (issue #575)')
  {
    const { root } = project(OLD)
    const d = dna(root, 'doctor')
    const row = d.out.split('\n').filter((l) => /hook/.test(l)).join('\n')
    expect(/outdated/.test(row) && !/guarded line[^\n]*, current/.test(row), '[old] doctor reports dna\'s guarded line as outdated', row)
    expect(/DNA_HOOK=1/.test(d.out) && d.out.includes(NEW), '[old] doctor prints the exact current guarded line to paste in its place', d.out)
  }
  {
    const { root } = project(NEW)
    const d = dna(root, 'doctor')
    const row = d.out.split('\n').filter((l) => /hook/.test(l)).join('\n')
    expect(/guarded line/.test(row) && /current/.test(row) && !/outdated/.test(row), '[current] a guarded line with DNA_HOOK=1 reads as current', row)
  }
  for (const where of ['outside', 'ignored']) {
    for (const args of [['hook', 'install'], ['hook', 'install', '--force']]) {
      const { root, file } = project(OLD, { [where]: true })
      const before = bytes(file)
      const r = dna(root, ...args)
      const tag = `[install] ${args.slice(2).join(' ') || 'plain'} (${where === 'outside' ? 'file outside the project' : 'a file git ignores'})`
      expect(r.code === 1 && r.out.includes(NEW), `${tag}: prints the replacement line`, r.out)
      expect(/outdated/.test(r.out) && /DNA_HOOK=1/.test(r.out) && /staged/.test(r.out), `${tag}: says why`, r.out)
      expect(!/nothing to do|already has/.test(r.out) && /nothing written/.test(r.out) && /--force or not/.test(r.out), `${tag}: writes nothing, --force or not, and does not call the line current`, r.out)
      expect(Buffer.compare(bytes(file), before) === 0, `${tag}: the file's bytes are unchanged`)
      const d = hookRow(dna(root, 'doctor').out)
      expect(/outdated/.test(d) && d.includes(NEW) && !/hook install --force/.test(d), `${tag}: doctor gives the line to paste, not --force (dna does not write that file)`, d)
    }
  }
  // [project] / [top] — a file dna writes: refused (exit 1) with the reason, replaced with --force
  const PKG = `# >>> dna hook install (pkg) >>>\n(cd 'pkg' && unset GIT_DIR GIT_WORK_TREE && PATH="$PWD/../node_modules/.bin:$PATH" && if [ -x ./node_modules/.bin/dna ]; then DNA_HOOK=1 DNA_HOOK_SIMILAR=1 ./node_modules/.bin/dna check --only=lint,cn || exit 1; elif command -v dna >/dev/null 2>&1; then DNA_HOOK=1 DNA_HOOK_SIMILAR=1 dna check --only=lint,cn || exit 1; else echo "dna: not installed (run npm install) — commit not checked" >&2; fi) || exit 1\n# <<< dna hook install (pkg) <<<`
  for (const [tagBase, line, opts] of [['[project]', OLD, {}], ['[top]', `${OLD}\n${PKG}`, { gitDir: true }]]) {
    {
      const { root, file } = project(line, opts)
      const before = bytes(file)
      const r = dna(root, 'hook', 'install')
      expect(r.code === 1 && /outdated/.test(r.out) && /staged/.test(r.out) && /nothing written/.test(r.out) && !/already has/.test(r.out), `${tagBase} plain: exit 1, the reason, nothing written`, r.out)
      expect(Buffer.compare(bytes(file), before) === 0, `${tagBase} plain: the file's bytes are unchanged`)
      const d = hookRow(dna(root, 'doctor').out)
      expect(/outdated/.test(d) && /staged/.test(d) && /hook install --force/.test(d) && (tagBase === '[top]' || d.includes(NEW)), `${tagBase} doctor: outdated, --force replaces it${tagBase === '[top]' ? '' : ' (or the line to paste)'}`, d)
    }
    {
      const { root, file } = project(line, opts)
      const r = dna(root, 'hook', 'install', '--force')
      const after = fs.readFileSync(file, 'utf8')
      expect(r.code === 0 && /replaced by dna's block/.test(r.out) && !after.split('\n').includes(OLD) && /DNA_HOOK=1 DNA_HOOK_SIMILAR=1 \.\/node_modules/.test(after), `${tagBase} --force: replaced by dna's block, which sets DNA_HOOK=1`, `${r.out}\n${after}`)
      if (tagBase === '[top]') expect(after.includes(PKG), '[top] --force: the package\'s block is kept', after)
    }
  }
  // [legacy] — the 0.2.30 line (no guard): doctor reports it, never throws
  const LEGACY = 'if [ -x ./node_modules/.bin/dna ]; then ./node_modules/.bin/dna check --only=lint,cn || exit 1; else dna check --only=lint,cn || exit 1; fi'
  for (const outside of [false, true]) {
    const { root } = project(LEGACY, { outside })
    const d = dna(root, 'doctor')
    const row = hookRow(d.out)
    const tag = `[legacy] doctor${outside ? ' (file outside the project)' : ''}`
    expect(d.code === 0 && !/TypeError/.test(d.out) && /outdated/.test(row), `${tag}: reports the 0.2.30 line as outdated, without throwing`, d.out)
    expect(outside ? row.includes(NEW) && !/hook install --force/.test(row) : /hook install --force — replaces it with dna's block/.test(row), `${tag}: ${outside ? 'the guarded line to paste' : '--force replaces it with dna\'s block'}`, row)
  }
  {
    // [real] the pasted current line, through a real git commit: staged content is judged
    const { root } = project(NEW)
    const A = 'app/a.css'
    const head = () => git(root, 'rev-parse', 'HEAD').stdout.trim()
    const commit = () => { const b = head(); const r = git(root, 'commit', '-q', '-m', 'c'); return { code: r.status, landed: head() !== b, out: `${r.stdout}${r.stderr}` } }
    w(root, A, GOOD + '.b { padding: 8px; }\n'); git(root, 'add', A); w(root, A, GOOD + '.b { padding: 8px; }\n' + DRIFT)
    const c1 = commit()
    expect(c1.code === 0 && c1.landed, '[real] drift only in the unstaged part does not block a commit through the pasted current line', c1.out)
    git(root, 'checkout', '-q', '--', A)
    w(root, A, GOOD + DRIFT); git(root, 'add', A); w(root, A, GOOD)
    const c2 = commit()
    expect(c2.code !== 0 && !c2.landed && /app\/a\.css:2/.test(c2.out) && /staged vs HEAD/.test(c2.out), '[real] drift staged but removed from the working tree blocks, headline "staged vs HEAD"', c2.out)
  }
} finally {
  for (const d of tmps) fs.rmSync(d, { recursive: true, force: true })
}
if (failures) { console.log(`\n${failures} failure(s)`); process.exit(1) }
console.log('\nall hook-guarded-line checks passed')
