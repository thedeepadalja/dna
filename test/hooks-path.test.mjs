#!/usr/bin/env node
/**
 * Issue #348 — with `core.hooksPath` set (a hook manager, or a team by hand), git runs hooks
 * from that directory and never reads `.git/hooks`. `dna hook install` wrote
 * `.git/hooks/pre-commit` anyway, so violations committed freely, and `dna doctor` checked
 * the same hard-coded path and said `✓ hook`. In a linked worktree (`.git` is a file)
 * `dna hook install` crashed with ENOTDIR.
 *
 * The hooks directory is now asked of git (`git rev-parse --git-path hooks`, core/hook.mjs
 * `hookTarget`) by install, doctor and `dna start`'s tip alike. Pinned here, every case
 * through the REAL binary in real scratch repositories, and every "the hook runs / does not
 * run" claim through a real `git commit`:
 *   1. plain `.git/hooks`: install output, hook bytes and doctor text exactly as before;
 *      a byte-identical re-install is `already up to date` and the file is not rewritten;
 *   2. relative `core.hooksPath` with a foreign pre-commit: without --force nothing is
 *      written and the directory, the reason and the exact line are printed (exit 1); with
 *      --force dna's block is appended after the original bytes and the bad commit is
 *      blocked; a re-run is byte-identical; doctor ✗ then ✓ naming the file; a dna hook
 *      left in .git/hooks is named as not running;
 *   3. absolute `core.hooksPath` to a directory with no pre-commit: created only with --force;
 *   4. `core.hooksPath` to a directory that does not exist;
 *   5. a directory of generated stubs that run `../pre-commit` (both shipped spellings):
 *      dna's line goes in the file the stub runs, the stub is untouched, the commit is blocked;
 *   6. a git-ignored (generated) hooks directory dna does not recognise: never written;
 *   7. a hooks directory outside the project: never written;
 *   8. a linked worktree: installs into the hooks directory git names, no crash, doctor agrees;
 *   9. no git: today's message;
 *  10. --config threads into the block; a different --config replaces only dna's block;
 *      a hand-pasted dna line is recognised and nothing is added;
 *  11. unpaired block lines: never edited;
 *  12. a file that would not run dna's line (not executable, `exit` before it): named;
 *  13. `dna start`'s tip follows the hooks directory git runs;
 *  14. git that cannot be asked: named, nothing written, doctor `unknown`.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync, execFileSync } from 'node:child_process'
import { runDoctor, formatDoctor, runStart, hookContent, hookLine, hookLineGuarded, hookBlock, BLOCK_BEGIN } from '../core/index.mjs'
import { doctorToolGroup } from '../mcp/tools/doctor-tools.mjs'
import { setEngine } from '../core/engine.mjs'
// #694: learned is the default engine now; this test is about the old engine's behaviour, so it pins it
setEngine('old')
import { oldEngine, pinOldConfig } from './fixtures/old-engine.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const BIN = path.join(__dirname, '../bin/dna.mjs')

let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
console.log('\nhooks-path (issue #348) — dna hooks the directory git actually runs hooks from')

// No user or system git config can move the hooks directory under the tests.
const tmps = []
const mk = (prefix) => { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix))); tmps.push(d); return d }
const emptyGlobal = path.join(mk('dna-hp-gitcfg-'), 'gitconfig')
fs.writeFileSync(emptyGlobal, '')
process.env.GIT_CONFIG_GLOBAL = emptyGlobal
process.env.GIT_CONFIG_NOSYSTEM = '1'

const git = (cwd, args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
const commit = (cwd, msg) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', msg], { cwd, encoding: 'utf8' })
function runDna(cwd, args, env = process.env) {
  const r = spawnSync('node', [BIN, ...oldEngine(args)], { cwd, encoding: 'utf8', env })
  // #662 — the line about a dna on PATH without the similar step depends on this machine's PATH
  const noProbe = (t) => (t ?? '').split('\n').filter((l) => !l.startsWith('  ℹ the dna this hook runs (dna on PATH')).join('\n')
  return { code: r.status, stdout: noProbe(r.stdout), stderr: r.stderr }
}
const read = (p) => fs.readFileSync(p, 'utf8')
const byId = (result, id) => result.checks.find((c) => c.id === id)
const hookCheck = async (root) => byId(await runDoctor({ root }), 'hook')
const executable = (p) => { try { fs.accessSync(p, fs.constants.X_OK); return true } catch { return false } }
const WIN = process.platform === 'win32'
const count = (text, needle) => text.split(needle).length - 1

function repo(prefix) {
  const root = mk(prefix)
  git(root, ['init', '-q']); git(root, ['config', 'maintenance.auto', 'false']); git(root, ['config', 'gc.auto', '0'])
  return root
}
// A repo with an identity, committed, whose pre-commit can run the real dna binary through
// `./node_modules/.bin/dna`, and an off-grid value staged — a commit the dna gate must refuse.
async function gatedRepo(prefix) {
  const root = repo(prefix)
  fs.mkdirSync(path.join(root, 'src'))
  fs.writeFileSync(path.join(root, 'src/a.css'), '.a { padding: 8px; }\n') // generic-ok: test fixture path, this package's DEFAULT_CONFIG.includePaths
  const orig = console.log
  console.log = () => {}
  try { await runStart({ root, yes: true }) } finally { console.log = orig }
  pinOldConfig(root) // #694: the hook runs dna with no flag
  fs.appendFileSync(path.join(root, '.gitignore'), 'node_modules\n')
  git(root, ['add', '-A']); git(root, ['commit', '-q', '-m', 'base'])
  fs.mkdirSync(path.join(root, 'node_modules/.bin'), { recursive: true })
  fs.writeFileSync(path.join(root, 'node_modules/.bin/dna'), `#!/bin/sh\nexec node "${BIN}" "$@"\n`, { mode: 0o755 })
  return root
}
const stageOffGrid = (root) => { fs.writeFileSync(path.join(root, 'src/b.css'), '.b { padding: 13px; }\n'); git(root, ['add', '-A']) } // generic-ok: test fixture path
const headCount = (root) => Number(git(root, ['rev-list', '--count', 'HEAD']).trim())

try {
// ── 1. plain .git/hooks: unchanged ─────────────────────────────────────────────────────
{
  const root = repo('dna-hp-plain-')
  const hook = path.join(root, '.git/hooks/pre-commit')
  expect((await hookCheck(root)).detail === 'no .git/hooks/pre-commit', '1: doctor before install — `no .git/hooks/pre-commit`, as before')
  const r = runDna(root, ['hook', 'install'])
  expect(r.code === 0 && r.stderr === '', '1: install exit 0, nothing on stderr')
  expect(r.stdout === '✓ pre-commit hook installed → .git/hooks/pre-commit (runs `dna check --only=lint,cn` with similar (DNA_HOOK_SIMILAR=1) — render/manifest belong in CI, not every commit)\n  When dna is not installed, a commit goes through with `dna: not installed (run npm install) — commit not checked`; `dna hook install --strict` blocks it instead.\n  Session-start habit: `dna inventory` — check what exists before building anything new.\n✓ pre-merge-commit hook installed → .git/hooks/pre-merge-commit (runs the pre-commit check on a merge commit too)\n', `1: install stdout is the one before #348 plus the #499 line on a missing dna, and (#662) the pre-merge-commit line (got ${JSON.stringify(r.stdout)})`)
  expect(read(hook) === hookContent(), '1: hook file is the hook body dna has always written')
  const h = await hookCheck(root)
  expect(h.status === 'ok' && h.detail === 'dna-marked pre-commit hook present, current body (no --config)', `1: doctor ok, detail as before (got ${h.detail})`)
  const before = fs.statSync(hook)
  const r2 = runDna(root, ['hook', 'install'])
  expect(r2.code === 0 && r2.stdout.startsWith('✓ pre-commit hook already up to date → .git/hooks/pre-commit (runs `dna check --only=lint,cn` with similar (DNA_HOOK_SIMILAR=1)') && r2.stdout.includes('— nothing written'), `1: byte-identical re-install is "already up to date" (got ${JSON.stringify(r2.stdout)})`)
  expect(!r2.stdout.includes('replaced'), '1: …and does not claim it replaced anything')
  const after = fs.statSync(hook)
  expect(after.ino === before.ino && after.mtimeMs === before.mtimeMs, '1: …and the file is not rewritten')
  // a changed body is still replaced, with the notice
  const r3 = runDna(root, ['hook', 'install', '--config=x.json'])
  expect(r3.code === 0 && r3.stdout.includes('previous dna-installed pre-commit hook replaced'), '1: a different body is replaced, with the notice, as before')
  // byte-identical but NOT executable (git would skip it): rewritten at 0755, never "up to date"
  if (!WIN) {
    runDna(root, ['hook', 'install'])
    fs.chmodSync(hook, 0o644)
    const r5 = runDna(root, ['hook', 'install'])
    expect(r5.code === 0 && !r5.stdout.includes('already up to date') && r5.stdout.includes('✓ pre-commit hook installed') && (fs.statSync(hook).mode & 0o777) === 0o755, `1: a byte-identical hook without the execute bit is rewritten at 0755 (got mode ${(fs.statSync(hook).mode & 0o777).toString(8)}, ${JSON.stringify(r5.stdout)})`)
  }
  // a foreign hook: refused, exactly as before
  fs.writeFileSync(hook, '#!/bin/sh\necho mine\n')
  const r4 = runDna(root, ['hook', 'install'])
  expect(r4.code === 1 && r4.stderr === "✗ .git/hooks/pre-commit already exists and wasn't installed by `dna hook install` — refusing to overwrite it.\n  Re-run with `dna hook install --force` to replace it (the original is first copied to `pre-commit.dna-backup-<timestamp>` beside it, and the path of the copy printed).\n", `1: foreign-hook refusal (#499: names the backup) (got ${JSON.stringify(r4.stderr)})`)
  const h4 = await hookCheck(root)
  expect(h4.status === 'missing' && h4.detail === '.git/hooks/pre-commit exists but is not dna-marked (foreign hook)' && h4.fix === 'dna hook install --force', '1: doctor foreign-hook line as before')
}

// ── 2. relative core.hooksPath with a foreign pre-commit ───────────────────────────────
{
  const root = await gatedRepo('dna-hp-rel-')
  runDna(root, ['hook', 'install']) // the old install: a dna hook in .git/hooks
  fs.mkdirSync(path.join(root, '.husky'))
  const file = path.join(root, '.husky/pre-commit')
  const original = '#!/bin/sh\necho "the team hook"\n'
  fs.writeFileSync(file, original, { mode: 0o755 })
  git(root, ['config', 'core.hooksPath', '.husky'])

  const d1 = await hookCheck(root)
  expect(d1.status === 'missing', `2: doctor ✗ (missing) while dna's line is not in .husky/pre-commit (got ${d1.status}: ${d1.detail})`)
  expect(d1.detail.includes('git runs hooks from .husky (core.hooksPath)') && d1.detail.includes('a pre-commit hook in .git/hooks would not run'), '2: …naming the directory git runs and that .git/hooks is not run')
  expect(d1.detail.includes('The dna hook in .git/hooks/pre-commit is not run'), '2: …and naming the dna hook left in .git/hooks as not running')
  expect(d1.fix.startsWith('dna hook install --force'), `2: …fix is the install that works (got ${d1.fix})`)
  const mcp = {}
  doctorToolGroup.register({ tool: (name, _d, _s, handler) => { mcp[name] = handler } }, () => ({ root }))
  const payload = JSON.parse((await mcp.dna_doctor({})).content[0].text)
  expect(byId(payload, 'hook').status === 'missing' && byId(payload, 'hook').detail.includes('.husky'), '2: dna_doctor agrees (missing, naming .husky)')

  const r = runDna(root, ['hook', 'install'])
  expect(r.code === 1, '2: install without --force exits 1')
  expect(read(file) === original, '2: …and .husky/pre-commit is byte-identical')
  expect(r.stderr.includes('git runs hooks from .husky (core.hooksPath), not .git/hooks, so a pre-commit hook in .git/hooks would not run'), '2: …names the directory and the reason')
  expect(r.stderr.includes(`    ${hookLine()}\n`), '2: …prints the exact line to add')
  expect(r.stderr.includes('dna hook install --force'), '2: …and the command that adds it')

  stageOffGrid(root)
  const c0 = commit(root, 'bad before')
  expect(c0.status === 0, '2: (the bug) before --force the off-grid commit goes through')
  git(root, ['reset', '-q', '--soft', 'HEAD~1'])

  const f = runDna(root, ['hook', 'install', '--force'])
  const text = read(file)
  expect(f.code === 0, `2: --force exits 0 (stderr ${f.stderr})`)
  expect(text === original + hookBlock(), '2: --force appends exactly dna\'s block after the original bytes')
  expect(f.stdout.includes('appended to .husky/pre-commit, lines 3–5') && f.stdout.includes(`The ${Buffer.byteLength(original)} bytes that were in the file are unchanged; to undo, delete lines 3–5.`), '2: …and says where and how to undo it')
  const n = headCount(root)
  const c1 = commit(root, 'bad')
  expect(c1.status !== 0 && headCount(root) === n, `2: the off-grid commit is now blocked (exit ${c1.status})`)
  expect(/the team hook/.test(c1.stdout + c1.stderr), '2: …and the team\'s own hook still ran first')

  const again = runDna(root, ['hook', 'install', '--force'])
  expect(again.code === 0 && read(file) === text && again.stdout.includes('already has dna\'s block, lines 3–5') && again.stdout.includes('nothing written'), '2: re-running --force adds nothing; the file is byte-identical')
  expect(count(read(file), BLOCK_BEGIN) === 1, '2: …one block, never two')
  const d2 = await hookCheck(root)
  expect(d2.status === 'ok' && d2.detail.startsWith("dna's block in .husky/pre-commit (lines 3–5), current (no --config)"), `2: doctor ✓ naming the file (got ${d2.detail})`)
}

// ── 3. absolute core.hooksPath to a directory with no pre-commit ───────────────────────
{
  const root = await gatedRepo('dna-hp-abs-')
  const dir = path.join(root, 'hooks-abs')
  fs.mkdirSync(dir)
  git(root, ['config', 'core.hooksPath', dir])
  const file = path.join(dir, 'pre-commit')
  const r = runDna(root, ['hook', 'install'])
  expect(r.code === 1 && !fs.existsSync(file), '3: without --force nothing is created, exit 1')
  expect(r.stderr.includes('hooks-abs/pre-commit does not exist') && r.stderr.includes(hookLine()), '3: …names the file and prints the line')
  expect((await hookCheck(root)).status === 'missing', '3: doctor ✗ before')
  const f = runDna(root, ['hook', 'install', '--force'])
  expect(f.code === 0 && read(file) === `#!/bin/sh\n${hookBlock()}`, '3: --force creates it with dna\'s block')
  expect(WIN || executable(file), '3: …executable')
  expect(f.stdout.includes('hooks-abs/pre-commit created') && f.stdout.includes('To undo, delete hooks-abs/pre-commit.'), '3: …and says so')
  stageOffGrid(root)
  const n = headCount(root)
  expect(commit(root, 'bad').status !== 0 && headCount(root) === n, '3: the off-grid commit is blocked')
  expect((await hookCheck(root)).status === 'ok', '3: doctor ✓ after')
}

// ── 4. core.hooksPath to a directory that does not exist ────────────────────────────────
{
  const root = repo('dna-hp-nodir-')
  git(root, ['config', 'core.hooksPath', '.githooks'])
  const d = await hookCheck(root)
  expect(d.status === 'missing' && d.detail.startsWith('.githooks does not exist, so no pre-commit hook runs'), `4: doctor names the missing directory (got ${d.detail})`)
  const r = runDna(root, ['hook', 'install'])
  expect(r.code === 1 && !fs.existsSync(path.join(root, '.githooks')) && r.stderr.includes('nor does .githooks'), '4: without --force nothing is created, the directory is named')
  const f = runDna(root, ['hook', 'install', '--force'])
  expect(f.code === 0 && read(path.join(root, '.githooks/pre-commit')) === `#!/bin/sh\n${hookBlock()}`, '4: --force creates the directory and the file')
}

// ── 5. a directory of generated stubs that run ../pre-commit ────────────────────────────
// The layout a hook manager generates (husky v9): `core.hooksPath=.husky/_`, a stub per hook
// sourcing `h`, and `h` running `.husky/<hook>` with `sh -e`. Both stub spellings shipped.
const RUNNER = '#!/usr/bin/env sh\nn=$(basename "$0")\ns=$(dirname "$(dirname "$0")")/$n\n\n[ ! -f "$s" ] && exit 0\n\nexport PATH="node_modules/.bin:$PATH"\nsh -e "$s" "$@"\nc=$?\n\n[ $c != 0 ] && echo "hook manager - $n script failed (code $c)"\nexit $c\n'
const RUNNER_OLD = '#!/usr/bin/env sh\nh="${0##*/}"\ns="${0%/*/*}/$h"\n\n[ ! -f "$s" ] && exit 0\n\nsh -e "$s" "$@"\nc=$?\nexit $c\n'
for (const [label, stub, runner] of [['$(dirname "$0")', '#!/usr/bin/env sh\n. "$(dirname "$0")/h"', RUNNER], ['${0%/*}', '#!/usr/bin/env sh\n. "${0%/*}/h"', RUNNER_OLD]]) {
  const root = await gatedRepo('dna-hp-stub-')
  const gen = path.join(root, '.husky/_')
  fs.mkdirSync(gen, { recursive: true })
  fs.writeFileSync(path.join(gen, '.gitignore'), '*')
  fs.writeFileSync(path.join(gen, 'h'), runner, { mode: 0o755 })
  fs.writeFileSync(path.join(gen, 'pre-commit'), stub, { mode: 0o755 })
  const user = path.join(root, '.husky/pre-commit')
  fs.writeFileSync(user, 'echo user-hook\n')
  git(root, ['config', 'core.hooksPath', '.husky/_'])
  const d = await hookCheck(root)
  expect(d.status === 'missing' && d.detail.startsWith('.husky/pre-commit has no dna line') && d.detail.includes('Its pre-commit is a generated stub that runs .husky/pre-commit'), `5 (${label}): doctor names the file the stub runs (got ${d.detail})`)
  const r = runDna(root, ['hook', 'install'])
  expect(r.code === 1 && r.stderr.includes('git runs hooks from .husky/_ (core.hooksPath)') && r.stderr.includes('generated stub that runs .husky/pre-commit'), `5 (${label}): without --force: refused, the stub and the file it runs named`)
  const f = runDna(root, ['hook', 'install', '--force'])
  expect(f.code === 0 && read(user) === `echo user-hook\n${hookBlock()}`, `5 (${label}): --force appends to .husky/pre-commit`)
  expect(read(path.join(gen, 'pre-commit')) === stub, `5 (${label}): the generated stub is untouched`)
  stageOffGrid(root)
  const n = headCount(root)
  const c = commit(root, 'bad')
  expect(c.status !== 0 && headCount(root) === n, `5 (${label}): the off-grid commit is blocked through the stub`)
  expect((await hookCheck(root)).status === 'ok', `5 (${label}): doctor ✓`)
}
{
  // the stub layout with no .husky/pre-commit yet: created there, never in the stub directory
  const root = repo('dna-hp-stub-new-')
  const gen = path.join(root, '.husky/_')
  fs.mkdirSync(gen, { recursive: true })
  fs.writeFileSync(path.join(gen, '.gitignore'), '*')
  fs.writeFileSync(path.join(gen, 'h'), RUNNER, { mode: 0o755 })
  fs.writeFileSync(path.join(gen, 'pre-commit'), '#!/usr/bin/env sh\n. "$(dirname "$0")/h"', { mode: 0o755 })
  git(root, ['config', 'core.hooksPath', '.husky/_'])
  const f = runDna(root, ['hook', 'install', '--force'])
  expect(f.code === 0 && read(path.join(root, '.husky/pre-commit')) === `#!/bin/sh\n${hookBlock()}`, '5: stub layout without .husky/pre-commit — --force creates .husky/pre-commit')
}

// ── 6. a git-ignored (generated) hooks directory dna does not recognise ─────────────────
{
  const root = repo('dna-hp-ignored-')
  fs.mkdirSync(path.join(root, 'gen'))
  fs.writeFileSync(path.join(root, 'gen/.gitignore'), '*\n')
  const file = path.join(root, 'gen/pre-commit')
  fs.writeFileSync(file, '#!/bin/sh\nexit 0\n', { mode: 0o755 })
  git(root, ['config', 'core.hooksPath', 'gen'])
  const f = runDna(root, ['hook', 'install', '--force'])
  expect(f.code === 1 && read(file) === '#!/bin/sh\nexit 0\n', '6: an ignored pre-commit is not written, --force or not')
  expect(f.stderr.includes('git ignores gen/pre-commit (it may be generated, or personal: .git/info/exclude); dna will not write it') && f.stderr.includes(hookLine()), '6: …named without claiming a tool generates it, with the line to add')
  const d = await hookCheck(root)
  expect(d.status === 'missing' && d.detail.includes('git ignores gen/pre-commit (it may be generated, or personal: .git/info/exclude)'), `6: doctor names it (got ${d.detail})`)
  // dna's line already in an ignored file, where it runs (M29): ✓ with a note, and install
  // says it is there (exit 0) instead of refusing forever
  fs.writeFileSync(file, `#!/bin/sh\n${hookLine()}\n`, { mode: 0o755 })
  const d2 = await hookCheck(root)
  expect(d2.status === 'ok' && d2.detail.includes('so the line is not shared with the team'), `6: dna's line in an ignored file: doctor ✓ with the not-shared note (got ${d2.status}: ${d2.detail})`)
  const again = runDna(root, ['hook', 'install', '--force'])
  expect(again.code === 0 && again.stdout.includes("already has dna's line, line 2") && again.stdout.includes('not shared with the team') && read(file) === `#!/bin/sh\n${hookLine()}\n`, '6: …and install says it is already there, exit 0, nothing written')
  // a personal ignore (.git/info/exclude) is the same rule
  const root2 = repo('dna-hp-exclude-')
  fs.mkdirSync(path.join(root2, '.mine'))
  fs.writeFileSync(path.join(root2, '.mine/pre-commit'), '#!/bin/sh\n', { mode: 0o755 })
  fs.appendFileSync(path.join(root2, '.git/info/exclude'), '.mine/\n')
  git(root2, ['config', 'core.hooksPath', '.mine'])
  const p = runDna(root2, ['hook', 'install', '--force'])
  expect(p.code === 1 && read(path.join(root2, '.mine/pre-commit')) === '#!/bin/sh\n' && p.stderr.includes('git ignores .mine/pre-commit'), '6: a file ignored through .git/info/exclude is not written either, and named')
}

// ── 7. a hooks directory outside the project ────────────────────────────────────────────
{
  const root = repo('dna-hp-outside-')
  const outside = mk('dna-hp-outside-hooks-')
  git(root, ['config', 'core.hooksPath', outside])
  const f = runDna(root, ['hook', 'install', '--force', '--config=c.json'])
  expect(f.code === 1 && fs.readdirSync(outside).length === 0, '7: a hooks directory outside the project is never written, --force or not')
  expect(f.stderr.includes(`${path.join(outside, 'pre-commit')} is outside this project`), '7: …named by its full path')
  expect(f.stderr.includes(`in every repository whose core.hooksPath points at ${outside}`), '7: …saying it runs in every repository using that directory')
  expect(f.stderr.includes(`    ${hookLineGuarded('c.json')}\n`) && !f.stderr.includes(hookLine('c.json')), '7: …printing the GUARDED line (with --config), never the line that needs dna on PATH')
  expect(f.stderr.includes('git config --local core.hooksPath'), '7: …and the per-repository alternative')
  const d = await hookCheck(root)
  expect(d.status === 'missing' && d.fix.includes('every repository') && d.fix.includes(hookLineGuarded()) && d.fix.includes('git config --local core.hooksPath'), `7: doctor's fix says the same (got ${d.fix})`)
  const mcp = {}
  doctorToolGroup.register({ tool: (name, _d, _s, handler) => { mcp[name] = handler } }, () => ({ root }))
  const payload = JSON.parse((await mcp.dna_doctor({})).content[0].text)
  expect(byId(payload, 'hook').fix.includes(hookLineGuarded()), '7: …and so does dna_doctor\'s fix')
  // the guarded line, pasted there, is dna's line — and runs where dna is installed locally
  fs.writeFileSync(path.join(outside, 'pre-commit'), `#!/bin/sh\n${hookLineGuarded()}\n`, { mode: 0o755 })
  const noLocal = await hookCheck(root)
  expect(noLocal.status === 'warn' && noLocal.detail.includes('guarded form, which runs only ./node_modules/.bin/dna'), `7: guarded line with no local dna: warn, it does nothing here (got ${noLocal.status}: ${noLocal.detail})`)
  fs.mkdirSync(path.join(root, 'node_modules/.bin'), { recursive: true })
  fs.writeFileSync(path.join(root, 'node_modules/.bin/dna'), `#!/bin/sh\nexec node "${BIN}" "$@"\n`, { mode: 0o755 })
  const withLocal = await hookCheck(root)
  expect(withLocal.status === 'ok' && withLocal.detail.includes("dna's guarded line in"), `7: guarded line with a local dna: doctor ✓ (got ${withLocal.status}: ${withLocal.detail})`)
  const r2 = runDna(root, ['hook', 'install', '--force'])
  expect(r2.code === 0 && r2.stdout.includes("already has dna's guarded line"), '7: …and install says it is already there')
}

// ── 8. a linked worktree ────────────────────────────────────────────────────────────────
{
  const main = await gatedRepo('dna-hp-wt-')
  const wt = path.join(mk('dna-hp-wt-dir-'), 'wt')
  git(main, ['worktree', 'add', '-q', wt, '-b', 'wt'])
  expect(fs.statSync(path.join(wt, '.git')).isFile(), '8: the worktree\'s .git is a file')
  fs.mkdirSync(path.join(wt, 'node_modules/.bin'), { recursive: true })
  fs.copyFileSync(path.join(main, 'node_modules/.bin/dna'), path.join(wt, 'node_modules/.bin/dna'))
  fs.chmodSync(path.join(wt, 'node_modules/.bin/dna'), 0o755)
  const shared = path.join(main, '.git/hooks/pre-commit')
  const d0 = await hookCheck(wt)
  expect(d0.status === 'missing' && d0.detail === `no ${shared}` && d0.fix === 'dna hook install', `8: doctor names the shared hooks file and a fix that works (got ${d0.detail})`)
  const r = runDna(wt, ['hook', 'install'])
  expect(r.code === 0 && !r.stderr.includes('ENOTDIR'), `8: install in a linked worktree does not crash (stderr ${r.stderr})`)
  expect(read(shared) === hookContent(), '8: …it writes the hooks directory git names (the shared one)')
  expect((await hookCheck(wt)).status === 'ok' && (await hookCheck(main)).status === 'ok', '8: doctor agrees, in the worktree and the main checkout')
  stageOffGrid(wt)
  const n = headCount(wt)
  expect(commit(wt, 'bad').status !== 0 && headCount(wt) === n, '8: the off-grid commit in the worktree is blocked')
}

// ── 9. no git ───────────────────────────────────────────────────────────────────────────
{
  const root = mk('dna-hp-nogit-')
  const r = runDna(root, ['hook', 'install', '--force'])
  expect(r.code === 1 && r.stderr === '✗ not a git repository — nothing to hook\n' && fs.readdirSync(root).length === 0, '9: no git — today\'s message, nothing written')
  const d = await hookCheck(root)
  expect(d.status === 'unknown' && d.detail === 'unknown — not a git repository', '9: doctor as before')
}

// ── 10. --config; a different --config; a hand-pasted line ─────────────────────────────
{
  const root = repo('dna-hp-config-')
  fs.mkdirSync(path.join(root, '.husky'))
  const file = path.join(root, '.husky/pre-commit')
  const original = '#!/bin/sh\necho mine' // no trailing newline
  fs.writeFileSync(file, original, { mode: 0o755 })
  git(root, ['config', 'core.hooksPath', '.husky'])
  const r = runDna(root, ['hook', 'install', '--force', '--config=my cfg.json'])
  expect(r.code === 0 && read(file) === `${original}\n${hookBlock('my cfg.json')}`, '10: --config is threaded into the block; a newline is added after a last line that had none')
  expect(r.stdout.includes('(a newline was added after its last line)'), '10: …and that newline is named')
  const d = await hookCheck(root)
  expect(d.status === 'ok' && d.detail.includes('passes --config=my cfg.json'), `10: doctor reads the block's own --config (got ${d.detail})`)
  const noForce = runDna(root, ['hook', 'install'])
  expect(noForce.code === 1 && read(file) === `${original}\n${hookBlock('my cfg.json')}`, '10: a different --config without --force writes nothing')
  const r2 = runDna(root, ['hook', 'install', '--force'])
  expect(r2.code === 0 && read(file) === `${original}\n${hookBlock()}` && r2.stdout.includes("dna's block in .husky/pre-commit replaced, lines 3–5"), '10: with --force only dna\'s block is replaced, in place')
  expect(count(read(file), BLOCK_BEGIN) === 1, '10: …never duplicated')
  // an older block (a hand-edit inside it): doctor warn, with a fix that can be pasted
  fs.writeFileSync(file, `${original}\n${hookBlock('my cfg.json').replace('|| exit 1;', '|| true;')}`)
  const old = await hookCheck(root)
  expect(old.status === 'warn' && old.detail.includes('is outdated (passes --config=my cfg.json)') && old.fix === "dna hook install --force --config='my cfg.json' — replaces only dna's block", `10: an outdated block is warn, the fix quotes the --config path (got ${old.status}: ${old.fix})`)
  const fixed = runDna(root, ['hook', 'install', '--force', '--config=my cfg.json'])
  expect(fixed.code === 0 && read(file) === `${original}\n${hookBlock('my cfg.json')}`, '10: …and that command restores the block in place')

  // a dna line pasted by hand (what the refusal prints): recognised, nothing added
  const root2 = repo('dna-hp-pasted-')
  fs.mkdirSync(path.join(root2, '.husky'))
  const file2 = path.join(root2, '.husky/pre-commit')
  const pasted = `#!/bin/sh\necho mine\n  ${hookLine()}\r\n`
  fs.writeFileSync(file2, pasted, { mode: 0o755 })
  git(root2, ['config', 'core.hooksPath', '.husky'])
  const p = runDna(root2, ['hook', 'install', '--force'])
  expect(p.code === 0 && read(file2) === pasted && p.stdout.includes("already has dna's line, line 3"), '10: a hand-pasted line (indented, CRLF) is recognised — nothing added')
  expect((await hookCheck(root2)).status === 'ok', '10: …doctor ✓')
}

// ── 11. unpaired block lines ────────────────────────────────────────────────────────────
{
  const root = repo('dna-hp-malformed-')
  fs.mkdirSync(path.join(root, '.husky'))
  const file = path.join(root, '.husky/pre-commit')
  const broken = `#!/bin/sh\n${BLOCK_BEGIN}\necho half a block\n`
  fs.writeFileSync(file, broken, { mode: 0o755 })
  git(root, ['config', 'core.hooksPath', '.husky'])
  const r = runDna(root, ['hook', 'install', '--force'])
  expect(r.code === 1 && read(file) === broken && r.stderr.includes('unpaired dna block lines') && r.stderr.includes('on line 2'), '11: unpaired block lines are never edited; named with their line')
  expect((await hookCheck(root)).status === 'warn', '11: doctor warn')
}

// ── 12. dna's line would not run ────────────────────────────────────────────────────────
{
  const root = repo('dna-hp-wontrun-')
  fs.mkdirSync(path.join(root, '.gh'))
  const file = path.join(root, '.gh/pre-commit')
  fs.writeFileSync(file, '#!/bin/sh\necho hi\nexit 0\n', { mode: 0o644 })
  git(root, ['config', 'core.hooksPath', '.gh'])
  const r = runDna(root, ['hook', 'install', '--force'])
  expect(r.code === 1 && read(file) === `#!/bin/sh\necho hi\nexit 0\n${hookBlock()}`, '12: appended, but exit 1 because it would not run')
  expect(r.stderr.includes('has `exit 0` in column 0 on line 3, which may end the script before dna\'s line'), '12: …the `exit` before dna\'s line is named, as a "may end"')
  if (!WIN) expect(r.stderr.includes('is not executable') && r.stderr.includes('chmod +x .gh/pre-commit') && !executable(file), '12: …the missing execute bit is named, and dna does not change the mode')
  const d = await hookCheck(root)
  expect(d.status === 'warn' && d.detail.includes('does not run'), `12: doctor warn, never ✓ (got ${d.status}: ${d.detail})`)
}

// ── 13. `dna start`'s tip follows the hooks directory git runs ──────────────────────────
{
  const root = repo('dna-hp-tip-')
  fs.mkdirSync(path.join(root, 'src'))
  fs.writeFileSync(path.join(root, 'src/a.css'), '.a { padding: 8px; }\n') // generic-ok: test fixture path
  runDna(root, ['hook', 'install']) // a dna hook in .git/hooks …
  fs.mkdirSync(path.join(root, '.husky'))
  fs.writeFileSync(path.join(root, '.husky/pre-commit'), '#!/bin/sh\n', { mode: 0o755 })
  git(root, ['config', 'core.hooksPath', '.husky']) // … that git no longer runs
  const tip = async () => { const orig = console.log; let out = ''; console.log = (...a) => { out += a.join(' ') + '\n' }; try { await runStart({ root, yes: true, force: true }) } finally { console.log = orig } return out.includes('tip: `dna hook install`') }
  expect(await tip(), '13: with the dna hook only in .git/hooks, `dna start` still gives the hook tip')
  runDna(root, ['hook', 'install', '--force'])
  expect(!(await tip()), '13: once dna\'s line is where git runs it, no tip')
}

// ── 14. git that cannot be asked ────────────────────────────────────────────────────────
if (!WIN) {
  const root = repo('dna-hp-gitfail-')
  const bin = mk('dna-hp-fakegit-')
  fs.writeFileSync(path.join(bin, 'git'), '#!/bin/sh\necho "fatal: not today" >&2\nexit 128\n', { mode: 0o755 })
  const env = { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}` }
  const r = runDna(root, ['hook', 'install', '--force'], env)
  expect(r.code === 1 && r.stderr.includes('could not ask git where it runs hooks from — nothing written: git rev-parse failed: fatal: not today'), `14: a git that fails is named (got ${JSON.stringify(r.stderr)})`)
  expect(!fs.existsSync(path.join(root, '.git/hooks/pre-commit')), '14: …and nothing is written')
  const d = JSON.parse(runDna(root, ['doctor', '--json'], env).stdout)
  expect(byId(d, 'hook').status === 'unknown' && byId(d, 'hook').detail.includes('could not ask git'), '14: doctor `unknown`, never a guessed ✗ or ✓')
}

// ── 16. git runs no hooks: an empty core.hooksPath, /dev/null, a regular file ───────────
for (const [label, value, setup] of [['empty', '', null], ['/dev/null', '/dev/null', null], ['a regular file', 'afile', (root) => fs.writeFileSync(path.join(root, 'afile'), 'x\n')]]) {
  if (WIN && value === '/dev/null') continue
  const root = repo('dna-hp-nohooks-')
  setup?.(root)
  git(root, ['config', 'core.hooksPath', value])
  const before = fs.readdirSync(root).sort().join()
  const r = runDna(root, ['hook', 'install', '--force'])
  expect(r.code === 1 && r.stderr.startsWith(`✗ git runs no hooks: core.hooksPath is ${JSON.stringify(value)}`) && r.stderr.includes('git config --show-origin core.hooksPath'), `16 (${label}): install names "git runs no hooks" and where to look (got ${JSON.stringify(r.stderr)})`)
  expect(fs.readdirSync(root).sort().join() === before && !fs.existsSync(path.join(root, 'pre-commit')), `16 (${label}): …and writes nothing (no ./pre-commit at the root)`)
  const d = await hookCheck(root)
  expect(d.status === 'missing' && d.detail.startsWith(`git runs no hooks: core.hooksPath is ${JSON.stringify(value)}`) && d.fix.includes('git config --show-origin core.hooksPath'), `16 (${label}): doctor ✗ "git runs no hooks" with the fix (got ${d.detail} / ${d.fix})`)
}

// ── 17. a pre-commit file run by a program that is not a shell ──────────────────────────
{
  const root = repo('dna-hp-node-')
  fs.mkdirSync(path.join(root, '.githooks'))
  const file = path.join(root, '.githooks/pre-commit')
  const js = '#!/usr/bin/env node\nconsole.log("node hook")\n'
  fs.writeFileSync(file, js, { mode: 0o755 })
  git(root, ['config', 'core.hooksPath', '.githooks'])
  const r = runDna(root, ['hook', 'install', '--force'])
  expect(r.code === 1 && read(file) === js, '17: a node hook is never appended to, --force or not')
  expect(r.stderr.includes('is a node script (`#!/usr/bin/env node`)') && r.stderr.includes('child_process') && r.stderr.includes(hookLine()), '17: …the interpreter is named, with how to call dna from it and the line')
  const d = await hookCheck(root)
  expect(d.status === 'missing' && d.detail.includes('node script') && d.fix.includes('child_process'), `17: doctor names it (got ${d.detail})`)
  fs.writeFileSync(file, `${js}${hookLine()}\n`)
  const d2 = await hookCheck(root)
  expect(d2.status === 'warn' && d2.detail.includes('is a node script') && d2.detail.includes('does not run'), `17: dna's line pasted into a node script: doctor warns (got ${d2.status}: ${d2.detail})`)
  for (const sb of ['#!/usr/bin/env bash', '#!/bin/zsh', '#!/usr/bin/env -S bash -e', '#!/bin/dash', '#!/bin/sh -e']) {
    fs.writeFileSync(file, `${sb}\necho hi\n`, { mode: 0o755 })
    const f = runDna(root, ['hook', 'install', '--force'])
    expect(f.code === 0 && read(file) === `${sb}\necho hi\n${hookBlock()}`, `17: \`${sb}\` is a shell: dna's block appended`)
  }
  fs.writeFileSync(file, '#!/usr/bin/python3\nprint(1)\n', { mode: 0o755 })
  const py = runDna(root, ['hook', 'install', '--force'])
  expect(py.code === 1 && read(file) === '#!/usr/bin/python3\nprint(1)\n' && py.stderr.includes('is a python3 script'), '17: a python3 hook is refused too')
}

// ── 18. `exec` that only redirects does not end the script ──────────────────────────────
{
  const root = repo('dna-hp-exec-')
  fs.mkdirSync(path.join(root, '.gh'))
  const file = path.join(root, '.gh/pre-commit')
  fs.writeFileSync(file, '#!/bin/sh\nexec 1>&2\nexec < /dev/tty\necho checking\n', { mode: 0o755 })
  git(root, ['config', 'core.hooksPath', '.gh'])
  const r = runDna(root, ['hook', 'install', '--force'])
  expect(r.code === 0 && !r.stderr.includes('may end the script'), `18: \`exec 1>&2\` and \`exec < /dev/tty\` only redirect: not named, exit 0 (stderr ${r.stderr})`)
  expect((await hookCheck(root)).status === 'ok', '18: …doctor ✓')
  // git's own pre-commit.sample: `exec 1>&2` early, `exec git diff-index …` (which ends it) last
  const sample = read(path.join(root, '.git/hooks/pre-commit.sample'))
  const lines = sample.split('\n')
  const redirect = lines.indexOf('exec 1>&2') + 1
  const ends = lines.findIndex((l) => l.startsWith('exec git ')) + 1
  expect(redirect > 0 && ends > redirect, `18: (git's pre-commit.sample has both lines: ${redirect}, ${ends})`)
  fs.writeFileSync(file, sample, { mode: 0o755 })
  const s = runDna(root, ['hook', 'install', '--force'])
  expect(s.code === 1 && s.stderr.includes(`in column 0 on line ${ends}, which may end the script before dna's line`) && !s.stderr.includes(`on line ${redirect},`), `18: in git's pre-commit.sample the \`exec git …\` line (${ends}) is named and \`exec 1>&2\` (${redirect}) is not`)
}

// ── 19. symlinks: judged by where a write lands ─────────────────────────────────────────
if (!WIN) {
  const root = repo('dna-hp-link-')
  const outsideDir = mk('dna-hp-link-target-')
  const target = path.join(outsideDir, 'shared-pre-commit')
  fs.writeFileSync(target, '#!/bin/sh\necho shared\n', { mode: 0o755 })
  fs.mkdirSync(path.join(root, '.githooks'))
  const link = path.join(root, '.githooks/pre-commit')
  fs.symlinkSync(target, link)
  git(root, ['config', 'core.hooksPath', '.githooks'])
  const r = runDna(root, ['hook', 'install', '--force'])
  expect(r.code === 1 && read(target) === '#!/bin/sh\necho shared\n', '19: a link to a file outside the project is never written through')
  expect(r.stderr.includes(`.githooks/pre-commit (a link to ${target})`) && r.stderr.includes(hookLineGuarded()), `19: …the link and its target are both named, with the guarded line (got ${r.stderr})`)
  const d = await hookCheck(root)
  expect(d.status === 'missing' && d.detail.includes(`a link to ${target}`), `19: doctor names the link and its target (got ${d.detail})`)
  fs.rmSync(link)
  const gone = path.join(outsideDir, 'not-yet')
  fs.symlinkSync(gone, link)
  expect(runDna(root, ['hook', 'install', '--force']).code === 1 && !fs.existsSync(gone), '19: a dangling link to outside: nothing is created at its target')
  fs.rmSync(link)
  fs.mkdirSync(path.join(root, 'private'))
  fs.writeFileSync(path.join(root, '.gitignore'), 'private/\n')
  fs.writeFileSync(path.join(root, 'private/pc'), '#!/bin/sh\n', { mode: 0o755 })
  fs.symlinkSync(path.join(root, 'private/pc'), link)
  const r3 = runDna(root, ['hook', 'install', '--force'])
  expect(r3.code === 1 && read(path.join(root, 'private/pc')) === '#!/bin/sh\n' && r3.stderr.includes('git ignores private/pc') && r3.stderr.includes('.githooks/pre-commit is a link to it'), `19: a link to an ignored file inside the project is not written through (got ${r3.stderr})`)
  fs.rmSync(link)
  fs.writeFileSync(path.join(root, 'hooks-src.sh'), '#!/bin/sh\necho team\n', { mode: 0o755 })
  fs.symlinkSync('../hooks-src.sh', link)
  const r4 = runDna(root, ['hook', 'install', '--force'])
  expect(r4.code === 0 && read(path.join(root, 'hooks-src.sh')) === `#!/bin/sh\necho team\n${hookBlock()}` && fs.lstatSync(link).isSymbolicLink() && r4.stdout.includes('.githooks/pre-commit (a link to hooks-src.sh)'), `19: a link to a tracked-side file inside the project is written through, the link kept, both named (got ${r4.stdout})`)
}

// ── 20. a copy of dna's whole hook body in the file git runs ────────────────────────────
{
  const root = await gatedRepo('dna-hp-copied-')
  fs.mkdirSync(path.join(root, '.husky'))
  const file = path.join(root, '.husky/pre-commit')
  fs.writeFileSync(file, hookContent(), { mode: 0o755 })
  git(root, ['config', 'core.hooksPath', '.husky'])
  const d = await hookCheck(root)
  expect(d.status === 'ok' && d.detail.includes("a copy of dna's hook body in .husky/pre-commit"), `20: a copied dna hook is dna's line: doctor ✓ (got ${d.status}: ${d.detail})`)
  const r = runDna(root, ['hook', 'install', '--force'])
  expect(r.code === 0 && read(file) === hookContent(), '20: --force adds no second check')
  const r2 = runDna(root, ['hook', 'install', '--force', '--config=other.json'])
  expect(r2.code === 1 && read(file) === hookContent() && r2.stderr.includes('dna does not add a second check'), '20: with another --config it is named, still never a second check')
  stageOffGrid(root)
  const n = headCount(root)
  expect(commit(root, 'bad').status !== 0 && headCount(root) === n, '20: the copied hook blocks the bad commit')
}

// ── 21. a CRLF dna block is recognised and replaced in place (M24) ──────────────────────
{
  const root = repo('dna-hp-crlf-')
  fs.mkdirSync(path.join(root, '.husky'))
  const file = path.join(root, '.husky/pre-commit')
  const head = '#!/bin/sh\necho mine\n', after = 'echo after\n'
  fs.writeFileSync(file, head + hookBlock('old.json').replace(/\n/g, '\r\n') + after, { mode: 0o755 })
  git(root, ['config', 'core.hooksPath', '.husky'])
  const d = await hookCheck(root)
  expect(d.status === 'ok' && d.detail.includes('passes --config=old.json'), `21: a CRLF dna block is dna's block (got ${d.status}: ${d.detail})`)
  const r = runDna(root, ['hook', 'install', '--force'])
  expect(r.code === 0 && read(file) === head + hookBlock() + after, '21: --force replaces it in place; the lines around it are byte-identical')
}

// ── 22. a hand-pasted line with another --config is replaced by --force (M26) ──────────
{
  const root = repo('dna-hp-pasted-cfg-')
  fs.mkdirSync(path.join(root, '.husky'))
  const file = path.join(root, '.husky/pre-commit')
  fs.writeFileSync(file, `#!/bin/sh\n${hookLine('a.json')}\necho after\n`, { mode: 0o755 })
  git(root, ['config', 'core.hooksPath', '.husky'])
  const noForce = runDna(root, ['hook', 'install'])
  expect(noForce.code === 1 && read(file) === `#!/bin/sh\n${hookLine('a.json')}\necho after\n`, '22: without --force the pasted line is left alone')
  const r = runDna(root, ['hook', 'install', '--force'])
  expect(r.code === 0 && read(file) === `#!/bin/sh\n${hookBlock()}echo after\n` && r.stdout.includes("dna's line in .husky/pre-commit (line 2) replaced by dna's block"), '22: --force replaces the pasted line with dna\'s block, in place')
}

// ── 23. git cannot say whether it ignores the file (M28) ────────────────────────────────
if (!WIN) {
  const root = repo('dna-hp-ignorefail-')
  fs.mkdirSync(path.join(root, '.husky'))
  fs.writeFileSync(path.join(root, '.husky/pre-commit'), '#!/bin/sh\n', { mode: 0o755 })
  git(root, ['config', 'core.hooksPath', '.husky'])
  const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim()
  const bin = mk('dna-hp-fakegit2-')
  fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\nfor a in "$@"; do\n  case "$a" in\n    check-ignore) echo "fatal: ignore check broke" >&2; exit 128 ;;\n  esac\ndone\nexec "${realGit}" "$@"\n`, { mode: 0o755 })
  const env = { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}` }
  const d = byId(JSON.parse(runDna(root, ['doctor', '--json'], env).stdout), 'hook')
  expect(d.status === 'unknown' && d.detail.includes('could not ask git whether it ignores .husky/pre-commit') && d.detail.includes('ignore check broke'), `23: a failing check-ignore gives doctor \`unknown\` (got ${d.status}: ${d.detail})`)
  const r = runDna(root, ['hook', 'install', '--force'], env)
  expect(r.code === 1 && read(path.join(root, '.husky/pre-commit')) === '#!/bin/sh\n' && r.stderr.includes('could not ask git whether it ignores'), '23: …and install writes nothing, named')
}

// ── 24. a whole-file CRLF hook (a CR after the shebang): git cannot start it ────────────
{
  const root = repo('dna-hp-crshebang-')
  fs.mkdirSync(path.join(root, '.gh'))
  fs.writeFileSync(path.join(root, '.gh/pre-commit'), `#!/bin/sh\necho hi\n${hookBlock()}`.replace(/\n/g, '\r\n'), { mode: 0o755 })
  git(root, ['config', 'core.hooksPath', '.gh'])
  const d = await hookCheck(root)
  expect(d.status === 'warn' && d.detail.includes('Windows line endings') && d.fix.includes('LF line endings'), `24: a CR after the shebang is named, warn (got ${d.status}: ${d.detail})`)
}

// formatDoctor shows the hooks-path line and its fix like any other line
{
  const root = repo('dna-hp-format-')
  git(root, ['config', 'core.hooksPath', '.husky'])
  const text = formatDoctor(await runDoctor({ root }))
  expect(/✗ hook: \.husky does not exist/.test(text) && text.includes('fix: dna hook install --force'), '15: dna doctor prints the ✗ line with its fix')
}
} finally {
  for (const d of tmps) fs.rmSync(d, { recursive: true, force: true })
}

console.log(failures ? `\n${failures} failure(s)\n` : '\nall hooks-path checks passed\n')
process.exit(failures ? 1 : 0)
