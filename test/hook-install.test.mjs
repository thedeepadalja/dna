#!/usr/bin/env node
/**
 * Issue #121 — `dna hook install` used to write `.git/hooks/pre-commit` unconditionally,
 * silently destroying any existing hook (lint-staged, commit-message checks, anything)
 * with zero warning, no `--force` gate, and no backup.
 *
 * (#499 later added the backup: `--force` copies a foreign hook to pre-commit.dna-backup-<timestamp>
 * first — see hook-safety.test.mjs. The reasoning below is #121's original choice.)
 *
 * Chosen fix: refuse-by-default (approach a from the issue), not automatic backup.
 * Rationale: this is the more conservative default and matches how git itself and tools
 * like husky handle a pre-existing hook — they don't silently rename/move a foreign file
 * out of the way, they stop and make the user decide. A backup-file approach adds a second
 * piece of persistent on-disk state (the backup itself) that has its own lifecycle bugs
 * (repeat installs clobbering the backup, naming collisions) — the issue's own text flags
 * this as the riskier option. Refusing is a pure decision with no new failure mode, and
 * it costs the user nothing extra: their original hook is untouched in place, and `--force`
 * is one flag away for the person who genuinely wants to replace it. Detection of "is this
 * dna's own hook" is done by looking for the literal marker comment
 * `# installed by \`dna hook install\`` that every hook this command writes includes — so
 * a re-install/upgrade of dna's own hook is recognized and proceeds without ceremony
 * (matching `dna start --force`'s "re-running our own artifacts is fine" convention),
 * while a foreign hook without that marker is protected.
 *
 * These fixtures run the REAL `bin/dna.mjs hook install` binary as a child process against
 * real scratch git repositories, not just the internal function.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import { runStart } from '../core/index.mjs'

// #720 — isolated from the developer's own git config: a global core.hooksPath (or any other
// global setting) would move the hooks this test installs and reads. Every git call — in this
// process and in each child, which inherits the environment — reads an empty global config.
const NO_GLOBAL_GIT_CONFIG = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dna-no-global-git-')), 'gitconfig')
fs.writeFileSync(NO_GLOBAL_GIT_CONFIG, '')
process.env.GIT_CONFIG_GLOBAL = NO_GLOBAL_GIT_CONFIG

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const BIN = path.join(__dirname, '../bin/dna.mjs')

let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }

console.log('\nhook-install fixture — dna hook install must not silently destroy an existing hook')

function scratchRepo(prefix) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  execFileSync('git', ['init', '-q'], { cwd: tmp }); execFileSync('git', ['config', 'maintenance.auto', 'false'], { cwd: tmp }); execFileSync('git', ['config', 'gc.auto', '0'], { cwd: tmp })
  return tmp
}

// runs the real binary, never throws on non-zero exit — returns { code, stdout, stderr }
function runDna(cwd, args) {
  try {
    const stdout = execFileSync('node', [BIN, ...args], { cwd, encoding: 'utf8' })
    return { code: 0, stdout, stderr: '' }
  } catch (e) {
    return { code: e.status ?? 1, stdout: e.stdout?.toString() ?? '', stderr: e.stderr?.toString() ?? '' }
  }
}

const hookPathOf = (repo) => path.join(repo, '.git', 'hooks', 'pre-commit')

// --- Fixture 1: no existing pre-commit hook → installs cleanly, unchanged behavior --------
{
  const repo = scratchRepo('dna-hook-fresh-')
  const r = runDna(repo, ['hook', 'install'])
  expect(r.code === 0, 'fixture 1: exit 0')
  const hookPath = hookPathOf(repo)
  expect(fs.existsSync(hookPath), 'fixture 1: pre-commit hook written')
  const content = fs.readFileSync(hookPath, 'utf8')
  expect(content.includes('# installed by `dna hook install`'), 'fixture 1: content includes dna marker')
  expect(content.includes('check --only=lint,cn'), 'fixture 1: content runs dna check')
  expect((fs.statSync(hookPath).mode & 0o111) !== 0, 'fixture 1: hook is executable')
  expect(r.stdout.includes('✓ pre-commit hook installed'), 'fixture 1: success message printed')

  // #161 — the hook body itself: static gate only (lint+cn, not render/manifest),
  // project-local binary preferred with a PATH fallback, plain POSIX sh, no npx/network.
  expect(content.includes('check --only=lint,cn'), 'fixture 1: hook runs the static gate only (--only=lint,cn)')
  expect(!content.includes('render'), 'fixture 1: hook does not run render')
  expect(!content.includes('manifest'), 'fixture 1: hook does not run manifest')
  expect(content.includes('./node_modules/.bin/dna'), 'fixture 1: prefers the project-local binary')
  expect(content.includes('DNA=dna'), 'fixture 1: falls back to `dna` on PATH')
  expect(!content.includes('npx'), 'fixture 1: no npx (no network fallback)')
  expect(content.startsWith('#!/bin/sh'), 'fixture 1: plain POSIX sh shebang')
  expect(r.stdout.includes('--only=lint,cn'), 'fixture 1: success message names the static gate')
  fs.rmSync(repo, { recursive: true, force: true })
}

// --- Fixture 2: existing foreign pre-commit hook → refused, original preserved ------------
{
  const repo = scratchRepo('dna-hook-foreign-')
  const hookPath = hookPathOf(repo)
  const foreignContent = '#!/bin/sh\necho "MY CUSTOM PRE-EXISTING HOOK"\nexit 0\n'
  fs.mkdirSync(path.dirname(hookPath), { recursive: true })
  fs.writeFileSync(hookPath, foreignContent)
  fs.chmodSync(hookPath, 0o755)

  const r = runDna(repo, ['hook', 'install'])
  expect(r.code === 1, 'fixture 2: exit 1 (refused)')
  expect(r.stderr.includes('refusing to overwrite'), 'fixture 2: clear refusal message printed')
  expect(r.stderr.includes('--force'), 'fixture 2: message points at --force')
  const contentAfter = fs.readFileSync(hookPath, 'utf8')
  expect(contentAfter === foreignContent, 'fixture 2: original foreign hook content fully intact, byte-for-byte')
  expect(contentAfter.includes('MY CUSTOM PRE-EXISTING HOOK'), 'fixture 2: original content genuinely readable/recoverable')

  // and --force does let it through, replacing the foreign hook
  const r2 = runDna(repo, ['hook', 'install', '--force'])
  expect(r2.code === 0, 'fixture 2b: --force succeeds')
  const contentForced = fs.readFileSync(hookPath, 'utf8')
  expect(contentForced.includes('# installed by `dna hook install`'), 'fixture 2b: --force actually replaces it with dna\'s hook')
  fs.rmSync(repo, { recursive: true, force: true })
}

// --- Fixture 3: existing hook that IS dna's own (re-install/upgrade) → overwritten cleanly, no ceremony ---
{
  const repo = scratchRepo('dna-hook-reinstall-')
  const r1 = runDna(repo, ['hook', 'install'])
  expect(r1.code === 0, 'fixture 3: first install succeeds')
  const hookPath = hookPathOf(repo)
  const firstContent = fs.readFileSync(hookPath, 'utf8')

  // second install, no --force needed since it's dna's own hook already in place
  const r2 = runDna(repo, ['hook', 'install'])
  expect(r2.code === 0, 'fixture 3: re-install succeeds without --force')
  expect(!r2.stderr.includes('refusing'), 'fixture 3: no refusal ceremony for dna\'s own hook')
  const secondContent = fs.readFileSync(hookPath, 'utf8')
  expect(secondContent === firstContent, 'fixture 3: re-install produces byte-identical content')
  // #348 (ADR-0002's rule for an unchanged file) — a byte-identical re-install is reported
  // `already up to date` and not rewritten; it used to print "replaced". There is no
  // hand-edit to lose: the file IS what dna would write. A file that differs (a hand-edit)
  // is still replaced with the notice — fixture 3b.
  expect(r2.stdout.includes('already up to date') && !r2.stdout.includes('replaced'), 'fixture 3: a byte-identical re-install says `already up to date`, not "replaced"')
  fs.appendFileSync(hookPath, 'echo hand-edit\n')
  const r3 = runDna(repo, ['hook', 'install'])
  expect(r3.code === 0 && r3.stdout.includes('previous dna-installed pre-commit hook replaced') && fs.readFileSync(hookPath, 'utf8') === firstContent, 'fixture 3b: a hand-edited dna hook is replaced, and the notice says so (#161)')
  fs.rmSync(repo, { recursive: true, force: true })
}

// --- Fixture 6: hook body actually prefers the project-local binary and runs --only=lint,cn (#161) ---
// The shim writes proof of its own invocation (binary + args) to a file rather than
// stdout — a nested git-hook subprocess's stdout isn't reliably captured through
// execFileSync's pipe across `node -> git commit -> sh hook -> shim` in every
// environment, but a file write is unambiguous.
{
  const repo = scratchRepo('dna-hook-localbin-')
  runDna(repo, ['hook', 'install'])
  const binDir = path.join(repo, 'node_modules', '.bin')
  fs.mkdirSync(binDir, { recursive: true })
  const shimPath = path.join(binDir, 'dna')
  const proofPath = path.join(repo, 'shim-ran.txt')
  fs.writeFileSync(shimPath, `#!/bin/sh\necho "local:$@" > "${proofPath}"\nexit 0\n`)
  fs.chmodSync(shimPath, 0o755)
  fs.writeFileSync(path.join(repo, 'a.txt'), 'x')
  execFileSync('git', ['add', '.'], { cwd: repo })
  execFileSync('git', ['-c', 'user.email=t@t.com', '-c', 'user.name=t', 'commit', '-m', 'x'], { cwd: repo })
  expect(fs.existsSync(proofPath), 'fixture 6: pre-commit ran the project-local shim')
  expect(fs.readFileSync(proofPath, 'utf8').trim() === 'local:check --only=lint,cn', 'fixture 6: shim invoked with check --only=lint,cn')

  // remove the local shim → hook must fall back to `dna` on PATH
  fs.rmSync(proofPath, { force: true })
  fs.rmSync(shimPath, { force: true })
  fs.writeFileSync(path.join(repo, 'b.txt'), 'y')
  execFileSync('git', ['add', '.'], { cwd: repo })
  const pathShimDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-path-shim-'))
  const pathShim = path.join(pathShimDir, 'dna')
  fs.writeFileSync(pathShim, `#!/bin/sh\necho "path:$@" > "${proofPath}"\nexit 0\n`)
  fs.chmodSync(pathShim, 0o755)
  execFileSync('git', ['-c', 'user.email=t@t.com', '-c', 'user.name=t', 'commit', '-m', 'y'], { cwd: repo, env: { ...process.env, PATH: `${pathShimDir}:${process.env.PATH}` } })
  expect(fs.existsSync(proofPath), 'fixture 6b: pre-commit fell back to PATH dna when no local binary exists')
  expect(fs.readFileSync(proofPath, 'utf8').trim() === 'path:check --only=lint,cn', 'fixture 6b: PATH dna invoked with check --only=lint,cn')
  fs.rmSync(pathShimDir, { recursive: true, force: true })
  fs.rmSync(repo, { recursive: true, force: true })
}

// --- Fixture 7: `dna start` hints at `dna hook install` when git repo + no hook, and stays silent otherwise (#161) ---
{
  const repo = scratchRepo('dna-start-hookhint-')
  fs.mkdirSync(path.join(repo, 'src'), { recursive: true })
  fs.writeFileSync(path.join(repo, 'src/app.css'), ':root{--ink:#14141a}\n.a{color:var(--ink)}\n') // generic-ok: test fixture path, matches this package's own DEFAULT_CONFIG.includePaths ('src')
  const capture = async (fn) => {
    const orig = console.log
    let out = ''
    console.log = (...a) => { out += a.join(' ') + '\n' }
    try { await fn() } finally { console.log = orig }
    return out
  }
  const out1 = await capture(() => runStart({ yes: true, root: repo }))
  expect(out1.includes('dna hook install'), 'fixture 7: git repo + no hook → dna start hints at dna hook install')

  execFileSync('node', [BIN, 'hook', 'install'], { cwd: repo })
  const out2 = await capture(() => runStart({ yes: true, root: repo, force: true }))
  expect(!out2.includes('dna hook install'), 'fixture 7: hook already installed → no hint')
  fs.rmSync(repo, { recursive: true, force: true })
}

// --- Fixture 8: non-git directory → `dna start` never hints at the hook (regression) ---
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-start-nogit-'))
  fs.mkdirSync(path.join(tmp, 'src'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'src/app.css'), ':root{--ink:#14141a}\n.a{color:var(--ink)}\n') // generic-ok: test fixture path, matches this package's own DEFAULT_CONFIG.includePaths ('src')
  const orig = console.log
  let out = ''
  console.log = (...a) => { out += a.join(' ') + '\n' }
  try { await runStart({ yes: true, root: tmp }) } finally { console.log = orig }
  expect(!out.includes('dna hook install'), 'fixture 8: non-git directory → no hook hint')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// --- Fixture 4: .git/hooks/ directory missing entirely → still handled correctly (regression) ---
{
  const repo = scratchRepo('dna-hook-nodir-')
  fs.rmSync(path.join(repo, '.git', 'hooks'), { recursive: true, force: true })
  expect(!fs.existsSync(path.join(repo, '.git', 'hooks')), 'fixture 4: hooks dir genuinely absent before install')
  const r = runDna(repo, ['hook', 'install'])
  expect(r.code === 0, 'fixture 4: exit 0 even though hooks/ dir was missing')
  expect(fs.existsSync(hookPathOf(repo)), 'fixture 4: hook written, dir created along the way')
  fs.rmSync(repo, { recursive: true, force: true })
}

// --- Fixture 5: .git missing entirely (not a git repo) → still errors clearly (regression) ---
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-hook-nogit-'))
  const r = runDna(tmp, ['hook', 'install'])
  expect(r.code === 1, 'fixture 5: exit 1, not a git repo')
  expect(r.stderr.includes('not a git repository'), 'fixture 5: clear error message')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// --- Fixture 9: `--config=<path>` threads into the hook body's own `check` call (#215) ---
{
  const repo = scratchRepo('dna-hook-config-')
  const r = runDna(repo, ['hook', 'install', '--config=custom.ds-lint.json'])
  expect(r.code === 0, 'fixture 9: exit 0')
  const hookPath = hookPathOf(repo)
  const content = fs.readFileSync(hookPath, 'utf8')
  // single-quoted in the body (post-review fix) — a bare/unquoted path would break at
  // commit time for any path containing a space or other shell-special character.
  expect(content.includes(`check --only=lint,cn --config='custom.ds-lint.json' ||`), `fixture 9: hook body carries --config, single-quoted (got: ${content})`)
  expect(r.stdout.includes('--config=custom.ds-lint.json'), 'fixture 9: success message names the --config path')

  // omitted --config on a re-install over dna's own hook → body reverts to the plain
  // (no-config) form, byte-identical to fixture 1's — --config is this INSTALL's own
  // flag, never something the hook remembers on its own between installs.
  const r2 = runDna(repo, ['hook', 'install'])
  expect(r2.code === 0, 'fixture 9b: re-install without --config succeeds')
  const content2 = fs.readFileSync(hookPath, 'utf8')
  expect(!content2.includes('--config'), `fixture 9b: omitting --config reverts to the plain hook body (got: ${content2})`)
  expect(content2.includes('check --only=lint,cn ||'), 'fixture 9b: plain body unchanged otherwise')
  expect(r2.stdout.includes('replaced'), 'fixture 9b: re-install still reports the previous hook was replaced')
  fs.rmSync(repo, { recursive: true, force: true })
}

// --- Fixture 10: hook body with --config is executable and actually runs with that flag ---
{
  const repo = scratchRepo('dna-hook-config-run-')
  runDna(repo, ['hook', 'install', '--config=custom.ds-lint.json'])
  const binDir = path.join(repo, 'node_modules', '.bin')
  fs.mkdirSync(binDir, { recursive: true })
  const shimPath = path.join(binDir, 'dna')
  const proofPath = path.join(repo, 'shim-ran.txt')
  fs.writeFileSync(shimPath, `#!/bin/sh\necho "local:$@" > "${proofPath}"\nexit 0\n`)
  fs.chmodSync(shimPath, 0o755)
  fs.writeFileSync(path.join(repo, 'a.txt'), 'x')
  execFileSync('git', ['add', '.'], { cwd: repo })
  execFileSync('git', ['-c', 'user.email=t@t.com', '-c', 'user.name=t', 'commit', '-m', 'x'], { cwd: repo })
  expect(fs.existsSync(proofPath), 'fixture 10: pre-commit ran the project-local shim')
  expect(fs.readFileSync(proofPath, 'utf8').trim() === 'local:check --only=lint,cn --config=custom.ds-lint.json', 'fixture 10: shim invoked with --config threaded through')
  fs.rmSync(repo, { recursive: true, force: true })
}

// --- Fixture 11 (post-review): --config path containing a SPACE must survive both the
// hook body's own shell parsing (a bare/unquoted word would split into two arguments at
// commit time) and a real `git commit` through the local shim. ------------------------
{
  const repo = scratchRepo('dna-hook-config-space-')
  const r = runDna(repo, ['hook', 'install', '--config=my configs/custom.json'])
  expect(r.code === 0, 'fixture 11: exit 0 installing with a spaced --config path')
  const hookPath = hookPathOf(repo)
  const content = fs.readFileSync(hookPath, 'utf8')
  expect(content.includes(`--config='my configs/custom.json' ||`), `fixture 11: body single-quotes the spaced path (got: ${content})`)

  const binDir = path.join(repo, 'node_modules', '.bin')
  fs.mkdirSync(binDir, { recursive: true })
  const shimPath = path.join(binDir, 'dna')
  const proofPath = path.join(repo, 'shim-ran.txt')
  // record argv as one line per arg (not `$@` joined by a single echo) so a
  // space-containing argument's presence as ONE word is unambiguous in the proof file.
  fs.writeFileSync(shimPath, `#!/bin/sh\nfor a in "$@"; do echo "$a" >> "${proofPath}"; done\nexit 0\n`)
  fs.chmodSync(shimPath, 0o755)
  fs.writeFileSync(path.join(repo, 'a.txt'), 'x')
  execFileSync('git', ['add', '.'], { cwd: repo })
  execFileSync('git', ['-c', 'user.email=t@t.com', '-c', 'user.name=t', 'commit', '-m', 'x'], { cwd: repo })
  const argv = fs.existsSync(proofPath) ? fs.readFileSync(proofPath, 'utf8').split('\n').filter(Boolean) : []
  expect(argv.length === 3, `fixture 11: the shim received exactly 3 arguments, the spaced path as ONE (got ${JSON.stringify(argv)})`)
  expect(argv[2] === '--config=my configs/custom.json', `fixture 11: the third argument is the full, unsplit --config=<spaced path> (got ${JSON.stringify(argv[2])})`)
  fs.rmSync(repo, { recursive: true, force: true })
}

console.log(failures ? `\n${failures} failure(s)\n` : '\nall hook-install checks passed\n')
process.exit(failures ? 1 : 0)
