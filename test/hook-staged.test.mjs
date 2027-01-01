#!/usr/bin/env node
/**
 * Issue #557 (M4, ADR-0006 §4) — the hook judges what is STAGED against HEAD, and nothing else.
 * "The hook" is `dna check` run with `DNA_HOOK=1` (what `dna hook install` writes), through the
 * REAL binary in real scratch repositories, on both engines.
 *
 *   [partial]   a file staged in part is judged by its staged blob: drift only in the unstaged part
 *               does not block; drift in the staged part blocks even when the working tree removed it
 *   [untracked] an untracked file with drift is never read: it does not block (and is not "examined")
 *   [first]     the first commit (no HEAD): one line says there is no base, every staged value is new
 *               (old engine: every staged line is in scope; learned: the count rose from nothing)
 *   [base]      HEAD with history is a base like any other: a value already at HEAD is `existing`
 *               (learned) and a staged value that is new blocks
 *   [link]      a link in the index is never followed into the working tree (named, not read)
 *   [path]      a file name that looks like a pathspec is a path
 *   [control]   outside the hook (`dna check` by hand) diff mode is as it was: the working tree and
 *               untracked files are read
 *
 * Review additions: [never-read] (the pass over every file reads the index only), [real] (a real
 * `git commit` through the installed hook: plain, `-a`, `-- <path>`, the first commit), [orphan],
 * [json] (`--json` in a hook run), [fix] (`--fix` plans from the working tree it writes), [sizes].
 *
 * Which of these already held on dev (4fa7e835): the hook read the working tree and untracked files and
 * the first commit stopped with "cannot resolve base ref 'HEAD'", so every [partial], [first] and
 * [link] case failed there, [untracked]'s "does not block" case too, and [base]'s last case (a staged
 * blob judged against a working tree that removed the use). Already true on dev: [untracked] staged
 * blocks, [first] with a HEAD, [path], [base]'s first two cases, every [control].
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
// #658 — this file tests another mechanism on near misses that block: the pre-0.2.40 block policy ("block": "all")
const pre658 = (c) => (c?.engine === 'learned' && !c.rules?.['off-system-near-miss'] ? { ...c, rules: { ...(c.rules ?? {}), 'off-system-near-miss': { block: 'all' } } } : c)

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const BIN = path.join(__dirname, '../bin/dna.mjs')

let failures = 0
const expect = (cond, msg, detail) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`); if (detail) console.log(`      ${String(detail).split('\n').join('\n      ')}`) } else console.log(`  ✓ ${msg}`) }
console.log('\nthe hook judges staged content against HEAD (issue #557)')

const tmps = []
const emptyGlobal = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dna-557-gitcfg-')), 'gitconfig')
fs.writeFileSync(emptyGlobal, '')
const ENV = { ...process.env, GIT_CONFIG_GLOBAL: emptyGlobal, GIT_CONFIG_NOSYSTEM: '1' }
delete ENV.DNA_HOOK
const w = (root, f, c) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), c) }
const git = (root, ...args) => spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { cwd: root, encoding: 'utf8', env: ENV })
const dna = (root, hook) => { const r = spawnSync('node', [BIN, 'check', '--only=lint'], { cwd: root, encoding: 'utf8', env: hook ? { ...ENV, DNA_HOOK: '1' } : ENV }); return { code: r.status, out: `${r.stdout}${r.stderr}` } }
const CONFIG = ['ds-lint', 'config', 'json'].join('.')
const IDENTITY = `palette:
  brand: { value: "#0055aa", from: code }
scales:
  spacing: 8
  type:
    body: { value: "14", from: code }
families:
  allowed: []
`
const A = 'app/a.css'
const GOOD = '.a { padding: 8px; }\n'
const DRIFT = '.c { padding: 17px; }\n'
function project(engine, files = { [A]: GOOD }, { commit = true } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dna-557-'))); tmps.push(root)
  w(root, '.dna/identity.yaml', IDENTITY)
  w(root, 'app/tokens.css', ':root { --brand: #0055aa; --spacing-1: 8px; --spacing-2: 16px; --spacing-3: 24px; }\n') // three spacing steps: no sparse axis (#617), so 17px is a near miss of 16px
  w(root, CONFIG, JSON.stringify(pre658({ includePaths: ['app'], tokenSources: ['app/tokens.css'], engine })))
  for (const [f, c] of Object.entries(files)) w(root, f, c)
  git(root, 'init', '-q', '-b', 'main')
  if (commit) { git(root, 'add', '-A'); git(root, 'commit', '-qm', 'init') }
  return root
}
const stage = (root, ...f) => git(root, 'add', '--', ...f)
const blocked = (r) => r.code === 1 && /ERROR /.test(r.out)
const clean = (r) => r.code === 0 && !/ERROR /.test(r.out)

try {
for (const engine of ['old', 'learned']) {
  console.log(`\n── engine: ${engine} ──`)

  // ── [partial] ──────────────────────────────────────────────────────────────────────────────
  {
    const root = project(engine)
    w(root, A, GOOD + '.b { padding: 8px; }\n'); stage(root, A) // staged: clean
    w(root, A, GOOD + '.b { padding: 8px; }\n' + DRIFT) // unstaged only: drift
    const r = dna(root, true)
    expect(clean(r), `[partial] drift only in the unstaged part does not block (${engine})`, r.out)
  }
  {
    const root = project(engine)
    w(root, A, GOOD + DRIFT); stage(root, A) // staged: drift
    w(root, A, GOOD) // the working tree removed it again
    const r = dna(root, true)
    expect(blocked(r) && /app\/a\.css:2/.test(r.out), `[partial] drift in the staged part blocks even though the working tree removed it (${engine})`, r.out)
  }
  {
    // the staged line is judged at its staged line number, not the working tree's
    const root = project(engine)
    w(root, A, GOOD + DRIFT); stage(root, A)
    w(root, A, '/* a longer working tree */\n/* with extra lines */\n' + GOOD + DRIFT)
    const r = dna(root, true)
    expect(blocked(r) && /app\/a\.css:2\b/.test(r.out), `[partial] the finding is at the staged line number (${engine})`, r.out)
  }

  // ── [untracked] ────────────────────────────────────────────────────────────────────────────
  {
    const root = project(engine)
    w(root, 'app/u.css', DRIFT)
    const r = dna(root, true)
    expect(clean(r) && !/u\.css/.test(r.out), `[untracked] an untracked file with drift does not block and is not named (${engine})`, r.out)
    // staged, the same file is judged
    stage(root, 'app/u.css')
    const r2 = dna(root, true)
    expect(blocked(r2) && /app\/u\.css:1/.test(r2.out), `[untracked] …staged, the same file blocks (${engine})`, r2.out)
  }

  // ── [first] ────────────────────────────────────────────────────────────────────────────────
  {
    const root = project(engine, { [A]: GOOD + DRIFT }, { commit: false }); stage(root, A)
    const r = dna(root, true)
    const lines = r.out.split('\n').filter((l) => /no base/.test(l))
    expect(blocked(r) && /app\/a\.css:2/.test(r.out) && lines.length === 1 && /first commit/.test(lines[0]) && !/cannot resolve base/.test(r.out), `[first] the first commit says once there is no base and judges the staged value as new (${engine})`, r.out)
    if (engine === 'learned') expect(/· 1 new · 0 existing/.test(r.out) && !/not compared/.test(r.out), '[first] learned: the staged value is counted as new against nothing, not named as not compared (review)', r.out)
  }
  {
    const root = project(engine, { [A]: GOOD }, { commit: false }); stage(root, A)
    w(root, 'app/u.css', DRIFT) // untracked, on the first commit too
    const r = dna(root, true)
    expect(clean(r) && r.out.split('\n').filter((l) => /no base/.test(l)).length === 1, `[first] a clean first commit passes, with the one line; an untracked file is not read (${engine})`, r.out)
  }
  {
    // the line is the first commit's alone: with a HEAD it is not printed
    const root = project(engine)
    w(root, A, GOOD + '.b { padding: 8px; }\n'); stage(root, A)
    expect(!/no base/.test(dna(root, true).out), `[first] with a HEAD there is no "no base" line (${engine})`)
  }

  // ── [link] ─────────────────────────────────────────────────────────────────────────────────
  if (process.platform !== 'win32') {
    const root = project(engine)
    fs.writeFileSync(path.join(root, 'app/t.css'), DRIFT) // the file the link points at: in scope, untracked, with drift
    fs.symlinkSync('t.css', path.join(root, 'app/l.css'))
    stage(root, 'app/l.css')
    const r = dna(root, true)
    expect(clean(r) && !/ERROR /.test(r.out), `[link] a link in the index is not followed into the file it points at (${engine})`, r.out)
    expect(/app\/l\.css — it is a link in the index/.test(r.out), `[link] …and it is named, not read as the text of the link (review) (${engine})`, r.out)
  }

  // ── [path] ─────────────────────────────────────────────────────────────────────────────────
  {
    const root = project(engine)
    w(root, 'app/[x] *.css', DRIFT); w(root, 'app/x a.css', GOOD)
    stage(root, 'app/[x] *.css')
    const r = dna(root, true)
    expect(blocked(r) && /app\/\[x\] \*\.css:1/.test(r.out), `[path] a name that looks like a pathspec is read as the path it is (${engine})`, r.out)
  }
}

// ── [base] ────────────────────────────────────────────────────────────────────────────────────
{
  // learned: a value already at HEAD in the file is existing; one more use of it is new
  const root = project('learned', { [A]: GOOD + DRIFT })
  w(root, A, GOOD + '.c { padding: 17px; margin: 8px; }\n'); stage(root, A)
  const r = dna(root, true)
  expect(clean(r) && /exists /.test(r.out), '[base] learned: a value already at HEAD is existing, not blocking', r.out)
  w(root, A, GOOD + DRIFT + '.d { padding: 17px; }\n'); stage(root, A)
  const r2 = dna(root, true)
  expect(blocked(r2) && /app\/a\.css:3/.test(r2.out), '[base] learned: one more staged use of it blocks, on the added line', r2.out)
  // …judged by the staged blob: the extra use removed from the working tree changes nothing
  w(root, A, GOOD + DRIFT)
  expect(blocked(dna(root, true)), '[base] learned: …and the working tree removing it again changes nothing')
}

// ── review additions (#557 review) ─────────────────────────────────────────────────────────────
const dnaArgs = (root, args, hook = true) => { const r = spawnSync('node', [BIN, ...args], { cwd: root, encoding: 'utf8', env: hook ? { ...ENV, DNA_HOOK: '1' } : ENV }); return { code: r.status, out: `${r.stdout}${r.stderr}`, stdout: r.stdout } }
const examined = (r) => /examined (\d+) · skipped (\d+)/.exec(r.out)?.slice(1).map(Number)

// [never-read] the pass over every scanned file reads only what the index holds: an untracked or a
// git-ignored file is not examined, and a tracked file is read as staged (its working tree unparseable)
{
  const root = project('old', { [A]: GOOD, 'app/b.css': GOOD })
  w(root, A, GOOD + '.b { padding: 8px; }\n'); stage(root, A)
  const before = examined(dna(root, true))
  w(root, 'app/u.css', DRIFT) // untracked
  w(root, '.gitignore', 'app/ign.css\n'); w(root, 'app/ign.css', DRIFT) // ignored
  const r = dna(root, true)
  expect(clean(r) && JSON.stringify(examined(r)) === JSON.stringify(before), `[never-read] an untracked and a git-ignored file are not examined in a hook run (examined/skipped ${before} → ${examined(r)})`, r.out)
  const hand = dna(root, false)
  expect(examined(hand)?.[0] === before[0] + 2, `[never-read] …while dna check by hand still reads both (examined ${examined(hand)?.[0]})`, hand.out)
  w(root, 'app/b.css', '.b { padding: 8px;\n') // unparseable in the working tree, unchanged in the index
  const r2 = dna(root, true)
  expect(clean(r2) && examined(r2)?.[1] === 0, `[never-read] a tracked file is read as the index holds it: its unparseable working tree is not a skip (skipped ${examined(r2)?.[1]})`, r2.out)
}

// [real] the hook dna hook install writes, through a real `git commit`: git's own index for the
// commit (a temporary one for `commit -a` and `commit -- <path>`) is what is judged
{
  const root = project('old', { [A]: GOOD, 'app/b.css': GOOD })
  w(root, 'node_modules/.bin/dna', `#!/bin/sh\nexec "${process.execPath}" "${BIN}" "$@"\n`); fs.chmodSync(path.join(root, 'node_modules/.bin/dna'), 0o755)
  w(root, '.gitignore', 'node_modules\n'); git(root, 'add', '.gitignore'); git(root, 'commit', '-qm', 'ignore')
  const inst = dnaArgs(root, ['hook', 'install'], false)
  const head = () => git(root, 'rev-parse', 'HEAD').stdout.trim()
  const commit = (...args) => { const before = head(); const r = git(root, 'commit', '-q', '-m', 'c', ...args); return { code: r.status, landed: head() !== before, out: `${r.stdout}${r.stderr}` } }
  expect(inst.code === 0, '[real] dna hook install writes the hook', inst.out)
  w(root, A, GOOD + '.b { padding: 8px; }\n'); stage(root, A); w(root, A, GOOD + '.b { padding: 8px; }\n' + DRIFT)
  const c1 = commit()
  expect(c1.code === 0 && c1.landed, '[real] git commit: drift only in the unstaged part does not block', c1.out)
  const c2 = commit('-a')
  expect(c2.code !== 0 && !c2.landed && /app\/a\.css:3/.test(c2.out), '[real] git commit -a: the same drift, now committed, blocks', c2.out)
  const c3 = commit('--', A)
  expect(c3.code !== 0 && !c3.landed, '[real] git commit -- <file>: the working tree of the file named is committed, so its drift blocks', c3.out)
  git(root, 'checkout', '-q', '--', A)
  w(root, A, GOOD + DRIFT); stage(root, A); w(root, 'app/b.css', GOOD + '.e { padding: 8px; }\n')
  const c4 = commit('--', 'app/b.css')
  const landed = git(root, 'show', '--name-only', '--format=', 'HEAD').stdout.trim()
  expect(c4.code === 0 && c4.landed && landed === 'app/b.css', `[real] git commit -- <other file>: drift staged beside it is not in the commit and does not block (committed ${JSON.stringify(landed)})`, c4.out)
  const c5 = commit()
  expect(c5.code !== 0 && !c5.landed && /app\/a\.css:2/.test(c5.out) && /staged vs HEAD/.test(c5.out), '[real] …the next commit holds it, and blocks; the headline says "staged vs HEAD"', c5.out)
}
{
  // the first commit of a repository, through the real hook
  const root = project('old', { [A]: GOOD + DRIFT }, { commit: false })
  w(root, 'node_modules/.bin/dna', `#!/bin/sh\nexec "${process.execPath}" "${BIN}" "$@"\n`); fs.chmodSync(path.join(root, 'node_modules/.bin/dna'), 0o755)
  w(root, '.gitignore', 'node_modules\n')
  dnaArgs(root, ['hook', 'install'], false)
  git(root, 'add', '-A')
  const bad = git(root, 'commit', '-q', '-m', 'first')
  const out = `${bad.stdout}${bad.stderr}`
  expect(bad.status !== 0 && /app\/a\.css:2/.test(out) && /staged, first commit \(no HEAD\)/.test(out) && !/cannot resolve base/.test(out), '[real] a first commit with drift is refused for the drift, not for the missing HEAD', out)
  w(root, A, GOOD); git(root, 'add', '-A')
  const good = git(root, 'commit', '-q', '-m', 'first')
  expect(good.status === 0 && git(root, 'rev-parse', '-q', '--verify', 'HEAD').status === 0, '[real] …and a clean first commit lands', `${good.stdout}${good.stderr}`)
}

// [orphan] an orphan branch has no HEAD either: the same no-base line (every staged value is new)
{
  const root = project('old')
  git(root, 'checkout', '-q', '--orphan', 'other')
  const r = dna(root, true)
  expect(/no base: this is the first commit/.test(r.out) && !/cannot resolve base/.test(r.out), '[orphan] an orphan branch is a first commit: no base, said once', r.out)
}

// [broken-head] a branch ref naming an object that is not there is not a first commit: the base is named
{
  const root = project('old')
  w(root, A, GOOD + '.b { padding: 8px; }\n'); stage(root, A)
  fs.writeFileSync(path.join(root, '.git/refs/heads/main'), '1234567890123456789012345678901234567890\n')
  const r = dna(root, true)
  expect(r.code === 1 && !/no base/.test(r.out) && /cannot resolve base/.test(r.out), '[broken-head] a HEAD whose commit is missing fails as before, never "no base"', r.out)
}

// [json] `DNA_HOOK=1 dna check --json` judges the index too
{
  const root = project('old')
  w(root, A, GOOD + '.b { padding: 8px; }\n'); stage(root, A); w(root, A, GOOD + '.b { padding: 8px; }\n' + DRIFT)
  const r = dnaArgs(root, ['check', '--only=lint', '--json'])
  let doc = null; try { doc = JSON.parse(r.stdout) } catch {}
  expect(r.code === 0 && doc?.mode === 'staged vs HEAD' && doc?.findings?.length === 0, `[json] the hook's --json document judges the staged blob (mode ${JSON.stringify(doc?.mode)})`, r.out)
}

// [fix] `--fix` rewrites the working tree, so it plans from it: staged or not, as before
{
  const root = project('old')
  fs.writeFileSync(path.join(root, CONFIG), JSON.stringify({ includePaths: ['app'], tokenSources: ['app/tokens.css'], rules: { 'prefer-token': { severity: 'warn' } } }))
  git(root, 'add', '-A'); git(root, 'commit', '-qm', 'cfg')
  w(root, A, GOOD + '.x { color: #0055aa; }\n'); stage(root, A); w(root, A, GOOD + '.x { color: #0055aa; }\n/* unstaged */\n')
  const r = dnaArgs(root, ['check', '--only=lint', '--fix', '--yes'])
  const now = fs.readFileSync(path.join(root, A), 'utf8')
  expect(now === GOOD + '.x { color: var(--brand); }\n/* unstaged */\n' && !/changed since dna read it/.test(r.out), '[fix] DNA_HOOK=1 dna check --fix --yes rewrites the working tree it read, unstaged edits kept', r.out)
}

// [sizes] the index's blobs carry their sizes, so their reads are batched like the base's
{
  const { stagedBlobs } = await import('../core/count-rose.mjs')
  const root = project('old')
  w(root, 'app/big.css', '.a { padding: 8px; }\n'.repeat(1000)); stage(root, 'app/big.css')
  const b = stagedBlobs(root, ['app/big.css', A]).blobs
  expect(b?.get('app/big.css')?.size === 21000 && b?.get(A)?.size === GOOD.length, `[sizes] stagedBlobs gives each blob's size (got ${b?.get('app/big.css')?.size}, ${b?.get(A)?.size})`)
}

// ── [control] ─────────────────────────────────────────────────────────────────────────────────
for (const engine of ['old', 'learned']) {
  const root = project(engine)
  w(root, A, GOOD + DRIFT) // unstaged
  const r = dna(root, false)
  expect(blocked(r) && /app\/a\.css:2/.test(r.out), `[control] outside the hook, diff mode still reads the working tree (${engine})`, r.out)
  const root2 = project(engine)
  w(root2, 'app/u.css', DRIFT)
  const r2 = dna(root2, false)
  expect(blocked(r2) && /app\/u\.css:1/.test(r2.out), `[control] outside the hook, an untracked file is still read (${engine})`, r2.out)
}
} finally {
  for (const d of tmps) fs.rmSync(d, { recursive: true, force: true })
}

if (failures) { console.log(`\n${failures} failure(s)`); process.exit(1) }
console.log('\nall passed')
