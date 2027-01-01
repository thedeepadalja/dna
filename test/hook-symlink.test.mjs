#!/usr/bin/env node
/**
 * Issue #387 — without `core.hooksPath` (plain `.git/hooks`), `dna hook install --force`
 * replaced `.git/hooks/pre-commit` even when that file is a symlink to a file outside the
 * project, so the outside file was overwritten. #348 added "never write through a link to
 * an outside or git-ignored file" for the `core.hooksPath` layout only; the plain layout
 * now applies the same rule (core/hook.mjs `linkRefusal`, built on `walkPath` and #348's
 * its check-ignore). Every case runs the REAL binary in a real scratch repository:
 *   1. a link to a file outside the project: the file is never written, --force or not; the
 *      link and its target are named with what to do; doctor names them too (text and --json);
 *   2. a dangling link to outside: nothing is created at its target;
 *   3. a link to an outside file that already holds dna's current hook: reported up to date,
 *      nothing written; one that holds an OUTDATED dna hook: refused;
 *   4. a link to a non-ignored file inside the project: written through, the link kept, both named;
 *      a dangling one inside the project: the target (and its directory) created through it;
 *   5. a link to a git-ignored file inside the project: never written, named, doctor agrees;
 *   6. git that cannot say whether the target is ignored: nothing written, doctor `unknown`;
 *   7. a regular `.git/hooks/pre-commit`, and none: the text dna has always printed;
 *   8. a linked worktree's shared hooks directory (outside its root, not a link) is not judged;
 *   9-13. chains and loops (capped at 32, macOS's limit), linked worktrees, `.git/hooks` itself a link, a
 *      directory in place of the file, a non-executable target;
 *  14. (round 3) a `..` after a linked directory, in a link's target and in core.hooksPath, in
 *      both layouts, dangling and existing; `..` as the last name; `..` under a directory that
 *      does not exist; a path through a regular file; a name ending in `/`;
 *  15. a loop's fix names only the link;  16. a submodule is "outside this submodule";
 *  17. a case-insensitive disk (skipped, named, on a case-sensitive one);
 *  18. a stub directory that is a link: the file the runner really runs;
 *  19. `walkPath` against the system on random trees (DNA_HOOK_FUZZ_TREES, DNA_HOOK_FUZZ_SEED).
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync, execFileSync } from 'node:child_process'
import { runDoctor, formatDoctor, hookContent, hookLineGuarded, runHookInstall } from '../core/index.mjs'
import { walkPath } from '../core/hook.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const BIN = path.join(__dirname, '../bin/dna.mjs')

let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
console.log('\nhook-symlink (issue #387) — dna never writes through .git/hooks/pre-commit into an outside or ignored file')

const tmps = []
const mk = (prefix) => { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix))); tmps.push(d); return d }
const emptyGlobal = path.join(mk('dna-hs-gitcfg-'), 'gitconfig')
fs.writeFileSync(emptyGlobal, '')
process.env.GIT_CONFIG_GLOBAL = emptyGlobal
process.env.GIT_CONFIG_NOSYSTEM = '1'

const git = (cwd, args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
const runDna = (cwd, args, env = process.env) => { const r = spawnSync('node', [BIN, ...args], { cwd, encoding: 'utf8', env }); return { code: r.status, stdout: r.stdout, stderr: r.stderr } }
const read = (p) => fs.readFileSync(p, 'utf8')
const hookCheck = async (root) => (await runDoctor({ root })).checks.find((c) => c.id === 'hook')
const doctorJson = (root, env) => JSON.parse(runDna(root, ['doctor', '--json'], env).stdout).checks.find((c) => c.id === 'hook')
const repo = (prefix) => { const root = mk(prefix); git(root, ['init', '-q']); git(root, ['config', 'maintenance.auto', 'false']); git(root, ['config', 'gc.auto', '0']); return root }
const WIN = process.platform === 'win32'
const SHARED = '#!/bin/sh\necho shared\n'
// a shared hook file outside the project, and a repository whose .git/hooks/pre-commit links to it
function linked(prefix, body = SHARED) {
  const root = repo(prefix)
  const outsideDir = mk(`${prefix}out-`)
  const target = path.join(outsideDir, 'pre-commit')
  fs.writeFileSync(target, body, { mode: 0o755 })
  const link = path.join(root, '.git/hooks/pre-commit')
  fs.mkdirSync(path.dirname(link), { recursive: true })
  fs.symlinkSync(target, link)
  return { root, outsideDir, target, link }
}

try {
if (!WIN) {
  // ── 1. a link to a file outside the project ────────────────────────────────────────────
  {
    const { root, target, link } = linked('dna-hs-outside-')
    for (const args of [['hook', 'install', '--force'], ['hook', 'install']]) {
      const r = runDna(root, args)
      const f = args.includes('--force') ? '--force' : 'no --force'
      expect(r.code === 1 && read(target) === SHARED && r.stdout === '', `1: ${f}: exit 1, the outside file is untouched, nothing on stdout (got ${r.code}, ${JSON.stringify(read(target))})`)
      expect(fs.lstatSync(link).isSymbolicLink() && fs.readlinkSync(link) === target, `1: ${f}: the link is still the link`)
      expect(r.stderr.includes(`.git/hooks/pre-commit is a link to ${target}, outside this project`) && r.stderr.includes('--force or not; nothing written'), `1: ${f}: the link and its target are both named, with why (got ${JSON.stringify(r.stderr)})`)
      expect(r.stderr.includes('replace the link with a regular file') && r.stderr.includes('delete .git/hooks/pre-commit') && r.stderr.includes(`if ${target} belongs to another repository, run \`dna hook install\` there`), `1: ${f}: it says to replace the link with a regular file, or to install in the repository the target belongs to`)
      expect(r.stderr.includes(`Every repository whose hooks use ${target} runs it`), `1: ${f}: it says who else runs the file`)
      expect(!r.stderr.includes('Re-run with'), `1: ${f}: it does not offer --force as the fix`)
    }
    const d = await hookCheck(root)
    expect(d.status === 'missing' && d.detail.includes(`.git/hooks/pre-commit is a link to ${target}, outside this project`), `1: doctor names the link and its target (got ${d.status}: ${d.detail})`)
    expect(d.fix.includes('replace the link with a regular file') && !d.fix.endsWith('dna hook install --force'), `1: …and its fix is not --force (got ${d.fix})`)
    const j = doctorJson(root)
    expect(j.status === d.status && j.detail === d.detail && j.fix === d.fix, '1: doctor --json agrees with the text')
    expect(formatDoctor(await runDoctor({ root })).includes(`is a link to ${target}`), '1: formatDoctor prints it')

    // after the fix the issue names — a regular file in place of the link — install works
    fs.rmSync(link)
    const fixed = runDna(root, ['hook', 'install'])
    expect(fixed.code === 0 && read(link) === hookContent() && read(target) === SHARED, '1: after the link is replaced by nothing, install writes a regular file and the outside file stays')
  }

  // ── 2. a dangling link to outside ──────────────────────────────────────────────────────
  {
    const { root, outsideDir, link } = linked('dna-hs-dangling-')
    const gone = path.join(outsideDir, 'not-yet')
    fs.rmSync(link)
    fs.symlinkSync(gone, link)
    const r = runDna(root, ['hook', 'install', '--force'])
    expect(r.code === 1 && !fs.existsSync(gone) && r.stderr.includes(`is a link to ${gone}, outside this project`), `2: a dangling link to outside: nothing is created at its target, both named (got ${r.stderr})`)
    const d = await hookCheck(root)
    expect(d.status === 'missing' && d.detail.includes(`no pre-commit hook runs — .git/hooks/pre-commit is a link to ${gone}, outside this project, and nothing exists there`) && d.fix.includes('replace the link'), `2: doctor names it (got ${d.detail})`)
    // a dangling link into a directory that does not exist outside: not created either
    fs.rmSync(link)
    const deep = path.join(outsideDir, 'no-such-dir', 'pre-commit')
    fs.symlinkSync(deep, link)
    expect(runDna(root, ['hook', 'install', '--force']).code === 1 && !fs.existsSync(path.dirname(deep)), '2: …nor its directory')
  }

  // ── 3. an outside file that already holds a dna hook ───────────────────────────────────
  {
    const { root, target } = linked('dna-hs-ownout-', hookContent())
    const before = fs.statSync(target)
    const r = runDna(root, ['hook', 'install', '--force'])
    const after = fs.statSync(target)
    expect(r.code === 0 && r.stdout.includes('already up to date') && r.stdout.includes(`(a link to ${target})`) && r.stdout.includes('nothing written') && after.ino === before.ino && after.mtimeMs === before.mtimeMs, `3: current dna hook behind an outside link: up to date, not rewritten, both named (got ${JSON.stringify(r.stdout)})`)
    const d = await hookCheck(root)
    expect(d.status === 'ok' && d.fix === null && d.detail.includes(`is a link to ${target}, outside this project`), `3: doctor ok, still names the link (got ${d.status}: ${d.detail})`)
    // an OUTDATED dna hook behind the link is the shared file: not rewritten
    const old = `${hookContent()}echo extra\n`
    fs.writeFileSync(target, old)
    const r2 = runDna(root, ['hook', 'install', '--force'])
    expect(r2.code === 1 && read(target) === old && r2.stderr.includes('--force or not'), '3: an outdated dna hook behind an outside link is not rewritten either')
    const d2 = await hookCheck(root)
    expect(d2.status === 'warn' && d2.detail.includes('outdated') && d2.detail.includes('is a link to') && d2.fix.includes('replace the link'), `3: doctor warns it is outdated and says what to do instead of "dna hook install" (got ${d2.fix})`)
  }

  // ── 4. a link to a non-ignored file inside the project ─────────────────────────────────
  {
    const root = repo('dna-hs-inside-')
    fs.mkdirSync(path.join(root, 'hooks'))
    const src = path.join(root, 'hooks/pre-commit.sh')
    fs.writeFileSync(src, '#!/bin/sh\necho team\n', { mode: 0o755 })
    const link = path.join(root, '.git/hooks/pre-commit')
    fs.mkdirSync(path.dirname(link), { recursive: true })
    fs.symlinkSync('../../hooks/pre-commit.sh', link)
    const noForce = runDna(root, ['hook', 'install'])
    expect(noForce.code === 1 && noForce.stderr.includes('.git/hooks/pre-commit (a link to hooks/pre-commit.sh) already exists') && read(src) === '#!/bin/sh\necho team\n', `4: a foreign file behind an inside link: refused without --force, both named (got ${noForce.stderr})`)
    const r = runDna(root, ['hook', 'install', '--force'])
    expect(r.code === 0 && read(src) === hookContent() && fs.lstatSync(link).isSymbolicLink(), `4: --force writes through an inside link to a non-ignored file; the link is kept (got ${r.code} ${r.stderr})`)
    expect(r.stdout.includes('→ .git/hooks/pre-commit (a link to hooks/pre-commit.sh)'), `4: …and names both (got ${JSON.stringify(r.stdout)})`)
    const d = await hookCheck(root)
    expect(d.status === 'ok' && d.detail === 'dna-marked pre-commit hook present, current body (no --config)', `4: doctor ok, as for a regular file (got ${d.detail})`)
    const r2 = runDna(root, ['hook', 'install'])
    expect(r2.code === 0 && r2.stdout.includes('already up to date → .git/hooks/pre-commit (a link to hooks/pre-commit.sh)'), '4: a re-install is up to date')
    // a dangling link inside the project: created through it, the directory too
    fs.rmSync(link)
    fs.symlinkSync('../../shared-hooks/pre-commit', link)
    const r3 = runDna(root, ['hook', 'install', '--force'])
    expect(r3.code === 0 && read(path.join(root, 'shared-hooks/pre-commit')) === hookContent() && fs.lstatSync(link).isSymbolicLink(), `4: a dangling link inside the project is written through (got ${r3.code} ${r3.stderr})`)
  }

  // ── 5. a link to a git-ignored file inside the project ─────────────────────────────────
  {
    const root = repo('dna-hs-ignored-')
    fs.mkdirSync(path.join(root, 'private'))
    fs.writeFileSync(path.join(root, '.gitignore'), 'private/\n')
    const src = path.join(root, 'private/pc')
    fs.writeFileSync(src, '#!/bin/sh\necho mine\n', { mode: 0o755 })
    const link = path.join(root, '.git/hooks/pre-commit')
    fs.mkdirSync(path.dirname(link), { recursive: true })
    fs.symlinkSync('../../private/pc', link)
    const r = runDna(root, ['hook', 'install', '--force'])
    expect(r.code === 1 && read(src) === '#!/bin/sh\necho mine\n', '5: a link to an ignored file inside the project is not written through')
    expect(r.stderr.includes('git ignores private/pc') && r.stderr.includes('.git/hooks/pre-commit is a link to it') && r.stderr.includes('--force or not') && r.stderr.includes('replace the link with a regular file'), `5: …the ignored file and the link are named with what to do (got ${r.stderr})`)
    expect(!r.stderr.includes('another repository') && !r.stderr.includes('owns'), `5: …and offers only "replace the link": the other suggestion would loop back to the same refusal (got ${r.stderr})`)
    const d = await hookCheck(root)
    expect(d.status === 'missing' && d.detail.includes('git ignores private/pc') && d.detail.includes('is a link to it') && d.fix.includes('replace the link'), `5: doctor agrees (got ${d.status}: ${d.detail} / ${d.fix})`)
  }

  // ── 6. git cannot say whether the target is ignored ────────────────────────────────────
  {
    const root = repo('dna-hs-ignorefail-')
    fs.writeFileSync(path.join(root, 'pc'), '#!/bin/sh\necho mine\n', { mode: 0o755 })
    const link = path.join(root, '.git/hooks/pre-commit')
    fs.mkdirSync(path.dirname(link), { recursive: true })
    fs.symlinkSync('../../pc', link)
    const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim()
    const bin = mk('dna-hs-fakegit-')
    fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\nfor a in "$@"; do\n  case "$a" in\n    check-ignore) echo "fatal: ignore check broke" >&2; exit 128 ;;\n  esac\ndone\nexec "${realGit}" "$@"\n`, { mode: 0o755 })
    const env = { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}` }
    const r = runDna(root, ['hook', 'install', '--force'], env)
    expect(r.code === 1 && read(path.join(root, 'pc')) === '#!/bin/sh\necho mine\n' && r.stderr.includes('could not ask git whether it ignores pc') && r.stderr.includes('ignore check broke'), `6: nothing written, named (got ${r.stderr})`)
    expect(r.stderr.includes('Fix what git reports above, then run `dna hook install` again. Or replace the link with a regular file') && !r.stderr.includes('another repository'), `6: …it leads with fixing what git reports, then offers only "replace the link" (got ${r.stderr})`)
    const d = doctorJson(root, env)
    expect(d.status === 'unknown' && d.detail.includes('could not ask git whether it ignores pc') && d.fix === null, `6: doctor is unknown (got ${d.status}: ${d.detail})`)
  }
}

// ── 7. a regular file, and none: the text dna has always printed ─────────────────────────
{
  const root = repo('dna-hs-regular-')
  const hook = path.join(root, '.git/hooks/pre-commit')
  expect((await hookCheck(root)).detail === 'no .git/hooks/pre-commit', '7: no hook: doctor as before')
  const r = runDna(root, ['hook', 'install'])
  expect(r.code === 0 && r.stdout.startsWith('✓ pre-commit hook installed → .git/hooks/pre-commit (runs') && !r.stdout.includes('link'), `7: install as before (got ${JSON.stringify(r.stdout)})`)
  expect(read(hook) === hookContent(), '7: the hook file is dna\'s body')
  fs.writeFileSync(hook, '#!/bin/sh\necho mine\n')
  const f = runDna(root, ['hook', 'install'])
  expect(f.code === 1 && f.stderr.startsWith("✗ .git/hooks/pre-commit already exists and wasn't installed by `dna hook install`"), '7: a foreign regular file is refused as before')
  const f2 = runDna(root, ['hook', 'install', '--force'])
  expect(f2.code === 0 && read(hook) === hookContent(), '7: --force replaces a foreign regular file as before')
  const d = await hookCheck(root)
  expect(d.status === 'ok' && d.detail === 'dna-marked pre-commit hook present, current body (no --config)', '7: doctor as before')
}

// ── 8. a linked worktree: the shared hooks directory lies outside the worktree's root, and is no link ──
if (!WIN) {
  const main = repo('dna-hs-main-')
  fs.writeFileSync(path.join(main, 'a'), 'a\n')
  git(main, ['add', '-A']); git(main, ['commit', '-q', '-m', 'base'])
  const wt = path.join(mk('dna-hs-wt-'), 'wt')
  git(main, ['worktree', 'add', '-q', wt])
  const r = runDna(wt, ['hook', 'install'])
  expect(r.code === 0 && read(path.join(main, '.git/hooks/pre-commit')) === hookContent() && !r.stdout.includes('link') && !r.stderr.includes('link'), `8: a regular file in a linked worktree's shared hooks directory is installed, not judged a link (got ${r.code} ${r.stderr})`)
  const d = await hookCheck(wt)
  expect(d.status === 'ok' && !d.detail.includes('link'), `8: …and doctor is ok (got ${d.detail})`)
}

if (!WIN) {
  // ── 9. a chain of links that ends nowhere: followed to its end, not one hop ──────────────
  {
    const root = repo('dna-hs-chain-')
    const outsideDir = mk('dna-hs-chain-out-')
    const pc = path.join(outsideDir, 'pc')
    fs.symlinkSync(pc, path.join(root, 'mid'))
    const link = path.join(root, '.git/hooks/pre-commit')
    fs.mkdirSync(path.dirname(link), { recursive: true })
    fs.symlinkSync('../../mid', link)
    for (const args of [['hook', 'install'], ['hook', 'install', '--force']]) {
      const r = runDna(root, args)
      expect(r.code === 1 && !fs.existsSync(pc) && r.stderr.includes(`is a link to ${pc}, outside this project`), `9: a dangling chain ending outside is refused, nothing created at its end (${args.join(' ')}; got ${r.code} ${r.stderr})`)
    }
    const d = await hookCheck(root)
    expect(d.status === 'missing' && d.detail.includes(`link to ${pc}, outside this project`), `9: doctor follows the chain too (got ${d.detail})`)
    // a chain longer than the cap, and a loop: refused and named, never written
    fs.rmSync(link)
    for (let i = 0; i < 45; i++) fs.symlinkSync(i === 44 ? pc : `l${i + 1}`, path.join(root, `l${i}`))
    fs.symlinkSync('../../l0', link)
    const r2 = runDna(root, ['hook', 'install', '--force'])
    expect(r2.code === 1 && !fs.existsSync(pc) && r2.stderr.includes('is a chain of more than 32 links, or a loop'), `9: a chain of more than 32 links is refused and named (got ${r2.code} ${r2.stderr})`)
    const d2 = await hookCheck(root)
    expect(d2.detail.includes('more than 32 links') && d2.fix.includes('replace the link'), `9: …and so is doctor (got ${d2.detail})`)
    fs.rmSync(link)
    fs.symlinkSync('loop-b', path.join(root, 'loop-a')); fs.symlinkSync('loop-a', path.join(root, 'loop-b'))
    fs.symlinkSync('../../loop-a', link)
    const r3 = runDna(root, ['hook', 'install', '--force'])
    expect(r3.code === 1 && r3.stderr.includes('or a loop') && !r3.stderr.includes('at '), `9: a loop of links is refused and named (got ${r3.stderr})`)
  }
  // the cap's edge: 32 links in all (the most macOS follows) is written through; 33 is refused by
  // name — never a raw ELOOP stack, and doctor is `missing` (its fix, too, never crashes)
  for (const layout of ['git-dir', 'hooks-path']) {
    for (const total of [32, 33]) {
      const root = repo(`dna-hs-cap-${layout}-${total}-`)
      fs.mkdirSync(path.join(root, 'c'))
      let prev = 'end'
      for (let i = 1; i < total; i++) { fs.symlinkSync(prev, path.join(root, `c/l${i}`)); prev = `l${i}` }
      let link
      if (layout === 'git-dir') { link = '.git/hooks/pre-commit'; fs.symlinkSync(`../../c/${prev}`, path.join(root, link)) }
      else { link = '.hk/pre-commit'; git(root, ['config', 'core.hooksPath', '.hk']); fs.mkdirSync(path.join(root, '.hk')); fs.symlinkSync(`../c/${prev}`, path.join(root, link)) }
      const end = path.join(root, 'c/end')
      const r = runDna(root, ['hook', 'install', '--force'])
      const what = `9: ${layout}, exactly ${total} links in all`
      if (total === 32) {
        expect(r.code === 0 && read(end).includes(layout === 'git-dir' ? '# installed by `dna hook install`' : '# >>> dna hook install >>>') && !r.stderr.includes('    at '), `${what}: written through to c/end (got ${r.code} ${r.stderr})`)
      } else {
        expect(r.code === 1 && !fs.existsSync(end) && !r.stderr.includes('    at ') && (layout === 'git-dir' ? r.stderr.includes('is a chain of more than 32 links, or a loop') && !r.stderr.includes('ELOOP') : r.stderr.includes('✗ cannot read .hk/pre-commit') && r.stderr.includes('(ELOOP) — nothing written.')), `${what}: refused by name, nothing created, no stack (got ${r.code} ${r.stderr})`)
        const d = await hookCheck(root)
        expect(layout === 'git-dir' ? d.status === 'missing' && d.detail.includes('more than 32 links') && d.fix.includes(`delete ${link}, then run`) : d.status !== 'ok', `${what}: doctor ${layout === 'git-dir' ? 'is missing, with a fix that works' : 'is not ok'} (got ${d.status}: ${d.detail} / ${d.fix})`)
        if (layout === 'git-dir') {
          // the fix doctor gives works: delete the link, install
          fs.rmSync(path.join(root, link))
          const f = runDna(root, ['hook', 'install'])
          expect(f.code === 0 && read(path.join(root, link)) === hookContent(), `${what}: after doctor's fix, install works (got ${f.code} ${f.stderr})`)
        }
      }
    }
  }
  // the same chain under core.hooksPath (#348's layout)
  {
    const root = repo('dna-hs-chain-hp-')
    const outsideDir = mk('dna-hs-chain-hp-out-')
    const pc = path.join(outsideDir, 'pc')
    git(root, ['config', 'core.hooksPath', '.hk'])
    fs.mkdirSync(path.join(root, '.hk'))
    fs.symlinkSync(pc, path.join(root, 'hooks-real'))
    fs.symlinkSync('../hooks-real', path.join(root, '.hk/pre-commit'))
    const r = runDna(root, ['hook', 'install', '--force'])
    expect(r.code === 1 && !fs.existsSync(pc) && r.stderr.includes(`a link to ${pc}`) && r.stderr.includes('outside this project'), `9: core.hooksPath: a dangling chain ending outside is refused too (got ${r.code} ${r.stderr})`)
    const d = await hookCheck(root)
    expect(d.status === 'missing' && d.detail.includes(`a link to ${pc}`), `9: …and doctor names it (got ${d.detail})`)
  }

  // ── 10. a linked worktree: the git directory is not "outside"; the main working tree is ────
  {
    const main = repo('dna-hs-wtlink-')
    fs.writeFileSync(path.join(main, 'tracked-hook'), '#!/bin/sh\necho team\n', { mode: 0o755 })
    git(main, ['add', '-A']); git(main, ['commit', '-q', '-m', 'base'])
    const wt = path.join(mk('dna-hs-wtlink-wt-'), 'wt')
    git(main, ['worktree', 'add', '-q', wt, '-b', 'wt'])
    fs.writeFileSync(path.join(main, '.git/hooks/pre-commit.real'), '#!/bin/sh\n', { mode: 0o755 })
    const link = path.join(main, '.git/hooks/pre-commit')
    fs.symlinkSync('pre-commit.real', link)
    const r = runDna(wt, ['hook', 'install', '--force'])
    expect(r.code === 0 && read(path.join(main, '.git/hooks/pre-commit.real')) === hookContent() && r.stdout.includes('pre-commit.real)'), `10: from a linked worktree, a link to a file in the git directory is written through (got ${r.code} ${r.stderr})`)
    expect((await hookCheck(wt)).status === 'ok', '10: …and doctor is ok')
    fs.rmSync(link)
    fs.symlinkSync('../../tracked-hook', link)
    const r2 = runDna(wt, ['hook', 'install', '--force'])
    expect(r2.code === 1 && read(path.join(main, 'tracked-hook')) === '#!/bin/sh\necho team\n' && r2.stderr.includes('outside this worktree') && !r2.stderr.includes('outside this project'), `10: a link into the main checkout's working tree is refused, "outside this worktree" (got ${r2.code} ${r2.stderr})`)
    const r3 = runDna(main, ['hook', 'install', '--force'])
    expect(r3.code === 0 && read(path.join(main, 'tracked-hook')) === hookContent(), `10: the same link from the main checkout is inside the project: written through (got ${r3.code} ${r3.stderr})`)
  }

  // ── 11. .git/hooks itself a link to a directory outside the project ───────────────────────
  {
    const root = repo('dna-hs-hooksdir-')
    const outsideDir = mk('dna-hs-hooksdir-out-')
    fs.writeFileSync(path.join(outsideDir, 'pre-commit'), SHARED, { mode: 0o755 })
    fs.rmSync(path.join(root, '.git/hooks'), { recursive: true, force: true })
    fs.symlinkSync(outsideDir, path.join(root, '.git/hooks'))
    for (const args of [['hook', 'install', '--force'], ['hook', 'install']]) {
      const r = runDna(root, args)
      expect(r.code === 1 && read(path.join(outsideDir, 'pre-commit')) === SHARED && r.stdout === '', `11: ${args.join(' ')}: the shared hook is not written (got ${r.code})`)
      expect(r.stderr.includes(`.git/hooks is a link to ${outsideDir}, outside this project`) && r.stderr.includes('--force or not; nothing written'), `11: …the link and the directory are named (got ${r.stderr})`)
      expect(r.stderr.includes(`Every repository whose hooks use ${outsideDir} runs ${path.join(outsideDir, 'pre-commit')}`) && r.stderr.includes(hookLineGuarded()) && r.stderr.includes('git config --local core.hooksPath .githooks'), `11: …who else runs it, the guarded line and the per-repository alternative (got ${r.stderr})`)
    }
    const d = await hookCheck(root)
    expect(d.status === 'ok' ? false : d.detail.includes(`.git/hooks is a link to ${outsideDir}, outside this project`) && d.fix.includes(hookLineGuarded()), `11: doctor agrees (got ${d.status}: ${d.detail})`)
    fs.rmSync(path.join(outsideDir, 'pre-commit'))
    const r2 = runDna(root, ['hook', 'install', '--force'])
    expect(r2.code === 1 && !fs.existsSync(path.join(outsideDir, 'pre-commit')), '11: nothing is created in the outside directory either')
    // a hooks directory that is a link to a directory INSIDE the project is written through, as before
    fs.rmSync(path.join(root, '.git/hooks'))
    fs.mkdirSync(path.join(root, 'team-hooks'))
    fs.symlinkSync('../team-hooks', path.join(root, '.git/hooks'))
    const r3 = runDna(root, ['hook', 'install'])
    expect(r3.code === 0 && read(path.join(root, 'team-hooks/pre-commit')) === hookContent(), `11: a linked hooks directory inside the project is written, as before (got ${r3.code} ${r3.stderr})`)
  }

  // ── 12. pre-commit is a directory, or a link to one ───────────────────────────────────────
  {
    const root = repo('dna-hs-dir-')
    const hook = path.join(root, '.git/hooks/pre-commit')
    fs.mkdirSync(hook, { recursive: true })
    const r = runDna(root, ['hook', 'install', '--force'])
    expect(r.code === 1 && r.stderr.startsWith('✗ .git/hooks/pre-commit is not a file — nothing written.') && !r.stderr.includes('EISDIR') && !r.stderr.includes('    at '), `12: a directory: named, no stack (got ${r.stderr})`)
    const d = await hookCheck(root)
    expect(d.status === 'unknown' && d.detail === 'unknown — cannot read .git/hooks/pre-commit (not a file)' && d.fix === null, `12: doctor is unknown (got ${d.status}: ${d.detail})`)
    fs.rmdirSync(hook)
    if (process.getuid && process.getuid() !== 0) {
      fs.writeFileSync(hook, '#!/bin/sh\necho mine\n', { mode: 0 })
      const ru = runDna(root, ['hook', 'install', '--force'])
      expect(ru.code === 1 && ru.stderr.includes('✗ cannot read .git/hooks/pre-commit (EACCES) — nothing written.') && !ru.stderr.includes('    at '), `12: an unreadable file: named, no stack (got ${ru.stderr})`)
      fs.rmSync(hook)
    }
    fs.mkdirSync(path.join(root, 'hooks-dir'))
    fs.symlinkSync('../../hooks-dir', hook)
    const r2 = runDna(root, ['hook', 'install', '--force'])
    expect(r2.code === 1 && r2.stderr.includes('.git/hooks/pre-commit (a link to hooks-dir) is not a file — nothing written.') && !r2.stderr.includes('EISDIR'), `12: a link to a directory inside the project: named (got ${r2.stderr})`)
    expect((await hookCheck(root)).status === 'unknown', '12: …doctor is unknown')
    fs.rmSync(hook)
    const outDir = mk('dna-hs-dir-out-')
    fs.symlinkSync(outDir, hook)
    const r3 = runDna(root, ['hook', 'install', '--force'])
    expect(r3.code === 1 && r3.stderr.includes(`is a link to ${outDir}, outside this project`) && !r3.stderr.includes('EISDIR') && fs.readdirSync(outDir).length === 0, `12: a link to a directory outside: refused as outside, nothing written (got ${r3.stderr})`)
  }

  // ── 13. an outside link whose target holds dna's hook but is not executable ───────────────
  {
    const { root, target } = linked('dna-hs-nonexec-', hookContent())
    fs.chmodSync(target, 0o644)
    const r = runDna(root, ['hook', 'install', '--force'])
    expect(r.code === 1 && fs.statSync(target).mode % 512 === 0o644 % 512 && r.stderr.includes('is not executable, so git skips it') && r.stderr.includes('chmod +x'), `13: install refuses and names the missing execute bit (got ${r.code} ${r.stderr})`)
    const d = await hookCheck(root)
    expect(d.status === 'warn' && d.detail.includes('is not executable, so git skips it') && d.fix.includes(`chmod +x ${target}`), `13: doctor warns, naming it (got ${d.status}: ${d.detail} / ${d.fix})`)
  }

  // ── 14. a `..` after a linked directory, in a link's target or in core.hooksPath ──────────
  // The system follows `lnk` before it takes the `..`, so `lnk/../pc` is a file next to the
  // directory `lnk` points to — not `pc` beside `lnk`, which is what text normalization says.
  for (const layout of ['git-dir', 'hooks-path']) {
    for (const existing of [false, true]) {
      const root = repo(`dna-hs-dotdot-${layout}-`)
      const outsideDir = mk('dna-hs-dotdot-out-')
      fs.mkdirSync(path.join(outsideDir, 'real/x'), { recursive: true })
      const pc = path.join(outsideDir, 'real/pc')
      if (existing) fs.writeFileSync(pc, SHARED, { mode: 0o755 })
      fs.symlinkSync(path.join(outsideDir, 'real/x'), path.join(root, 'lnk'))
      let link
      if (layout === 'git-dir') { link = '.git/hooks/pre-commit'; fs.symlinkSync('../../lnk/../pc', path.join(root, link)) }
      else { link = '.hk/pre-commit'; git(root, ['config', 'core.hooksPath', '.hk']); fs.mkdirSync(path.join(root, '.hk')); fs.symlinkSync('../lnk/../pc', path.join(root, link)) }
      const what = `${layout}, ${existing ? 'an existing' : 'a dangling'} target`
      for (const args of [['hook', 'install'], ['hook', 'install', '--force']]) {
        const r = runDna(root, args)
        expect(r.code === 1 && (existing ? read(pc) === SHARED : !fs.existsSync(pc)) && !fs.existsSync(path.join(root, 'pc')) && r.stdout === '', `14: ${what}, ${args.join(' ')}: exit 1, nothing written at ${pc} nor beside the link (got ${r.code} ${r.stdout}${r.stderr})`)
        expect(r.stderr.includes(`a link to ${pc}`) && r.stderr.includes('outside this project'), `14: ${what}, ${args.join(' ')}: the target named is where the system goes (got ${r.stderr})`)
      }
      const d = await hookCheck(root)
      expect(d.status !== 'ok' && d.detail.includes(`a link to ${pc}`) && `${d.detail} ${d.fix}`.includes('outside this project') && !`${d.fix}`.endsWith('dna hook install --force'), `14: ${what}: doctor names the same target, outside (got ${d.status}: ${d.detail} / ${d.fix})`)
    }
  }
  // core.hooksPath itself holding `lnk/../hk`: git runs the pre-commit under the directory lnk points to's parent
  {
    const root = repo('dna-hs-dotdot-hpvalue-')
    const outsideDir = mk('dna-hs-dotdot-hpvalue-out-')
    fs.mkdirSync(path.join(outsideDir, 'real/x'), { recursive: true })
    fs.mkdirSync(path.join(outsideDir, 'real/hk'))
    const pc = path.join(outsideDir, 'real/hk/pre-commit')
    fs.writeFileSync(pc, SHARED, { mode: 0o755 })
    fs.symlinkSync(path.join(outsideDir, 'real/x'), path.join(root, 'lnk'))
    git(root, ['config', 'core.hooksPath', 'lnk/../hk'])
    const r = runDna(root, ['hook', 'install', '--force'])
    expect(r.code === 1 && read(pc) === SHARED && !fs.existsSync(path.join(root, 'hk')) && r.stderr.includes(`git runs hooks from ${path.join(outsideDir, 'real/hk')} (core.hooksPath)`) && r.stderr.includes('is outside this project'), `14: core.hooksPath lnk/../hk: the hooks directory is the one git uses, outside; nothing written there nor at hk/ (got ${r.code} ${r.stderr})`)
    const d = await hookCheck(root)
    expect(d.detail.includes(`git runs hooks from ${path.join(outsideDir, 'real/hk')}`), `14: …doctor names the same directory (got ${d.detail})`)
  }
  // inside the project: written where the system goes, never beside the link
  {
    const root = repo('dna-hs-dotdot-inside-')
    fs.mkdirSync(path.join(root, 'a/b'), { recursive: true })
    fs.symlinkSync(path.join(root, 'a/b'), path.join(root, 'lnk'))
    fs.symlinkSync('../../lnk/../pc', path.join(root, '.git/hooks/pre-commit'))
    const r = runDna(root, ['hook', 'install'])
    expect(r.code === 0 && read(path.join(root, 'a/pc')) === hookContent() && !fs.existsSync(path.join(root, 'pc')) && r.stdout.includes('(a link to a/pc)'), `14: inside the project, lnk/../pc is written at a/pc, not at pc (got ${r.code} ${r.stdout}${r.stderr})`)
  }
  // `..` as the LAST name: a directory, never a file
  {
    const root = repo('dna-hs-dotdot-last-')
    const outsideDir = mk('dna-hs-dotdot-last-out-')
    fs.mkdirSync(path.join(outsideDir, 'real/x'), { recursive: true })
    fs.symlinkSync(path.join(outsideDir, 'real/x'), path.join(root, 'lnk'))
    fs.symlinkSync('../../lnk/..', path.join(root, '.git/hooks/pre-commit'))
    const r = runDna(root, ['hook', 'install', '--force'])
    expect(r.code === 1 && fs.readdirSync(path.join(outsideDir, 'real')).join() === 'x' && r.stderr.includes(`a link to ${path.join(outsideDir, 'real')}, outside this project`), `14: git-dir, ../../lnk/..: the directory lnk's target sits in, outside: refused (got ${r.stderr})`)
    fs.rmSync(path.join(root, '.git/hooks/pre-commit'))
    fs.mkdirSync(path.join(root, 'sub/inner'), { recursive: true })
    fs.symlinkSync(path.join(root, 'sub/inner'), path.join(root, 'lnk2'))
    fs.symlinkSync('../../lnk2/..', path.join(root, '.git/hooks/pre-commit'))
    const r2 = runDna(root, ['hook', 'install', '--force'])
    expect(r2.code === 1 && r2.stderr.startsWith('✗ .git/hooks/pre-commit (a link to sub) is not a file — nothing written.'), `14: git-dir, ../../lnk2/.. inside: named as the directory sub, not a file (got ${r2.stderr})`)
    const hp = repo('dna-hs-dotdot-last-hp-')
    git(hp, ['config', 'core.hooksPath', '.hk']); fs.mkdirSync(path.join(hp, '.hk'))
    fs.symlinkSync(path.join(outsideDir, 'real/x'), path.join(hp, 'lnk'))
    fs.symlinkSync('../lnk/..', path.join(hp, '.hk/pre-commit'))
    const r3 = runDna(hp, ['hook', 'install', '--force'])
    expect(r3.code === 1 && fs.readdirSync(path.join(outsideDir, 'real')).join() === 'x' && r3.stderr.includes(`a link to ${path.join(outsideDir, 'real')}`), `14: core.hooksPath, ../lnk/..: refused, nothing written (got ${r3.stderr})`)
  }
  // `..` under a directory that does not exist: where it leads is not known — refused, nothing created
  for (const layout of ['git-dir', 'hooks-path']) {
    const root = repo(`dna-hs-dotdot-missing-${layout}-`)
    let link
    if (layout === 'git-dir') { link = '.git/hooks/pre-commit'; fs.symlinkSync('../../missing/../pc', path.join(root, link)) }
    else { link = '.hk/pre-commit'; git(root, ['config', 'core.hooksPath', '.hk']); fs.mkdirSync(path.join(root, '.hk')); fs.symlinkSync('../missing/../pc', path.join(root, link)) }
    for (const args of [['hook', 'install'], ['hook', 'install', '--force']]) {
      const r = runDna(root, args)
      expect(r.code === 1 && !fs.existsSync(path.join(root, 'missing')) && !fs.existsSync(path.join(root, 'pc')) && r.stderr.includes('a `..` comes after missing, which does not exist') && r.stderr.includes('--force or not') && !r.stderr.includes('    at '), `14: ${layout}, missing/../pc, ${args.join(' ')}: refused and named, nothing created (got ${r.stderr})`)
    }
    if (layout === 'hooks-path') {
      const r = runDna(root, ['hook', 'install'])
      expect(r.stderr.includes(`.hk/pre-commit (a link to ${path.join(root, 'missing')}${path.sep}..${path.sep}pc)`), `14: hooks-path, missing/../pc: the target is shown with its \`..\`, never made relative to name another file (got ${r.stderr})`)
    }
    if (layout === 'git-dir') {
      const r = runDna(root, ['hook', 'install'])
      expect(r.stderr.includes('delete .git/hooks/pre-commit, then run') && !r.stderr.includes('is kept'), `14: git-dir, missing/../pc: the fix names only the link (got ${r.stderr})`)
    }
    const d = await hookCheck(root)
    expect(d.status === 'missing' && d.detail.includes('no pre-commit hook runs') && d.detail.includes('a `..` comes after missing, which does not exist') && d.fix && !d.fix.endsWith('--force'), `14: ${layout}, missing/../pc: doctor names it (got ${d.status}: ${d.detail} / ${d.fix})`)
    // `..` after a dangling directory as the last name, too
    fs.rmSync(path.join(root, link))
    fs.symlinkSync(layout === 'git-dir' ? '../../gone/..' : '../gone/..', path.join(root, link))
    const r2 = runDna(root, ['hook', 'install', '--force'])
    expect(r2.code === 1 && !fs.existsSync(path.join(root, 'gone')) && r2.stderr.includes('a `..` comes after gone, which does not exist'), `14: ${layout}, gone/.. (the last name): refused, nothing created (got ${r2.stderr})`)
  }
  // core.hooksPath itself `missing/../hk`: git can run nothing there; dna creates nothing for it
  {
    const root = repo('dna-hs-dotdot-hpmissing-')
    git(root, ['config', 'core.hooksPath', 'missing/../hk'])
    const r = runDna(root, ['hook', 'install', '--force'])
    expect(r.code === 1 && !fs.existsSync(path.join(root, 'hk')) && !fs.existsSync(path.join(root, 'missing')) && r.stderr.includes('a `..` comes after missing, which does not exist'), `14: core.hooksPath missing/../hk: refused and named, nothing created (got ${r.code} ${r.stderr})`)
    const d = await hookCheck(root)
    expect(d.status === 'missing' && d.detail.includes('cannot be followed to a file'), `14: …doctor names it (got ${d.status}: ${d.detail})`)
  }
  // a root given as `lnk/..` (an MCP `cwd`): the repository git runs in, not the one text names
  {
    const root = repo('dna-hs-dotdot-root-')
    fs.mkdirSync(path.join(root, 'inner'))
    const elsewhere = mk('dna-hs-dotdot-root-via-')
    fs.symlinkSync(path.join(root, 'inner'), path.join(elsewhere, 'lnk'))
    const via = `${elsewhere}${path.sep}lnk${path.sep}..`
    const d = await hookCheck(via)
    expect(d.status === 'missing' && d.detail === 'no .git/hooks/pre-commit', `14: root ${'<elsewhere>/lnk/..'}: doctor reads the repository the link leads to (got ${d.status}: ${d.detail})`)
    expect(runHookInstall({ root: via, log: () => {}, error: () => {} }) === 0 && fs.existsSync(path.join(root, '.git/hooks/pre-commit')) && read(path.join(root, '.git/hooks/pre-commit')) === hookContent() && !fs.existsSync(path.join(elsewhere, '.git')), '14: …and install writes that repository\'s hook, nothing beside the link')
  }
  // through a regular file, and a name ending in `/` that does not exist: named, never a stack
  {
    const root = repo('dna-hs-notdir-')
    fs.writeFileSync(path.join(root, 'afile'), 'x\n')
    const link = path.join(root, '.git/hooks/pre-commit')
    fs.symlinkSync('../../afile/pc', link)
    const r = runDna(root, ['hook', 'install', '--force'])
    expect(r.code === 1 && r.stderr.includes('it goes on through afile, which is not a directory') && !r.stderr.includes('    at ') && read(path.join(root, 'afile')) === 'x\n', `14: through a regular file: named (got ${r.stderr})`)
    fs.rmSync(link)
    fs.symlinkSync('../../newdir/', link)
    const r2 = runDna(root, ['hook', 'install', '--force'])
    expect(r2.code === 1 && r2.stderr.includes('it ends in `/` or `.` after newdir, which does not exist') && !fs.existsSync(path.join(root, 'newdir')), `14: a name ending in / that does not exist: named, nothing created (got ${r2.stderr})`)
  }

  // ── 15. a loop names only the link: there is no target file to keep ──────────────────────
  {
    const root = repo('dna-hs-loopword-')
    fs.symlinkSync('loop-b', path.join(root, 'loop-a')); fs.symlinkSync('loop-a', path.join(root, 'loop-b'))
    fs.symlinkSync('../../loop-a', path.join(root, '.git/hooks/pre-commit'))
    const r = runDna(root, ['hook', 'install'])
    expect(r.code === 1 && r.stderr.includes('To fix this, replace the link with a regular file (delete .git/hooks/pre-commit, then run `dna hook install`).') && !r.stderr.includes('is kept'), `15: a loop: the fix deletes the link and keeps no "target" (got ${r.stderr})`)
    const d = await hookCheck(root)
    expect(d.fix.includes('delete .git/hooks/pre-commit, then run') && !d.fix.includes('is kept'), `15: …doctor too (got ${d.fix})`)
  }

  // ── 16. a submodule: "outside this submodule", not "this worktree" ───────────────────────
  {
    const sub = repo('dna-hs-submod-src-')
    git(sub, ['commit', '-q', '--allow-empty', '-m', 'a'])
    const sup = repo('dna-hs-submod-')
    git(sup, ['-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', sub, 'm'])
    fs.writeFileSync(path.join(sup, 'shared-pc'), SHARED, { mode: 0o755 })
    const m = path.join(sup, 'm')
    const hooks = path.join(sup, '.git/modules/m/hooks')
    fs.mkdirSync(hooks, { recursive: true })
    fs.symlinkSync(path.join(sup, 'shared-pc'), path.join(hooks, 'pre-commit'))
    const r = runDna(m, ['hook', 'install', '--force'])
    expect(r.code === 1 && read(path.join(sup, 'shared-pc')) === SHARED && r.stderr.includes(`is a link to ${path.join(sup, 'shared-pc')}, outside this submodule`) && !r.stderr.includes('this worktree'), `16: a submodule's hook linked into the superproject: "outside this submodule" (got ${r.stderr})`)
    // and a file inside the submodule's own checkout is written through, as in any project
    fs.rmSync(path.join(hooks, 'pre-commit'))
    fs.symlinkSync(path.join(m, 'team-pc'), path.join(hooks, 'pre-commit'))
    const r2 = runDna(m, ['hook', 'install', '--force'])
    expect(r2.code === 0 && read(path.join(m, 'team-pc')) === hookContent(), `16: …a link into the submodule's own checkout is written through (got ${r2.code} ${r2.stderr})`)
  }

  // ── 17. a case-insensitive disk: a link spelled in another case is the same file ──────────
  // Only `fs.realpathSync.native` gives the real spelling there; a link to the project's own
  // file spelled in upper case must not read as "outside" (nor the reverse).
  {
    const probeDir = mk('dna-hs-caseprobe-')
    fs.writeFileSync(path.join(probeDir, 'Probe'), '')
    if (!fs.existsSync(path.join(probeDir, 'pROBE'))) console.log('  - 17: NOT EXERCISED — the temp filesystem is case-sensitive')
    else {
      const root = repo('dna-hs-case-')
      fs.mkdirSync(path.join(root, 'team'))
      fs.symlinkSync(path.join(root.toUpperCase(), 'TEAM', 'pc'), path.join(root, '.git/hooks/pre-commit'))
      const r = runDna(root, ['hook', 'install', '--force'])
      expect(r.code === 0 && read(path.join(root, 'team/pc')) === hookContent() && r.stdout.includes('(a link to team/pc)'), `17: a link to the project's own file, spelled in upper case: inside, written through, named in its real spelling (got ${r.code} ${r.stdout}${r.stderr})`)
      const outsideDir = mk('dna-hs-case-out-')
      fs.writeFileSync(path.join(outsideDir, 'pc'), SHARED, { mode: 0o755 })
      fs.rmSync(path.join(root, '.git/hooks/pre-commit'))
      fs.symlinkSync(path.join(outsideDir.toUpperCase(), 'PC'), path.join(root, '.git/hooks/pre-commit'))
      const r2 = runDna(root, ['hook', 'install', '--force'])
      expect(r2.code === 1 && read(path.join(outsideDir, 'pc')) === SHARED && r2.stderr.includes(`a link to ${path.join(outsideDir, 'pc')}, outside this project`), `17: an outside file spelled in upper case: refused, named in its real spelling (got ${r2.stderr})`)
    }
  }

  // ── 18. a stub directory that is a link: the runner takes `dirname` of git's path as text ──
  // (core.hooksPath `.husky/_`, with `.husky/_` a link to `gen/_`): git runs gen/_/pre-commit,
  // whose runner runs `$(dirname "$(dirname "$0")")/pre-commit` = .husky/pre-commit — not the
  // real stub directory's parent, gen/pre-commit. A real commit shows which one runs.
  {
    const RUNNER = '#!/usr/bin/env sh\nn=$(basename "$0")\ns=$(dirname "$(dirname "$0")")/$n\n\n[ ! -f "$s" ] && exit 0\n\nsh -e "$s" "$@"\nc=$?\nexit $c\n'
    const root = repo('dna-hs-stublink-')
    fs.mkdirSync(path.join(root, 'gen/_'), { recursive: true })
    fs.writeFileSync(path.join(root, 'gen/_/pre-commit'), '#!/usr/bin/env sh\n. "$(dirname "$0")/h"\n', { mode: 0o755 })
    fs.writeFileSync(path.join(root, 'gen/_/h'), RUNNER, { mode: 0o755 })
    fs.writeFileSync(path.join(root, 'gen/pre-commit'), 'echo ran > ran-gen\n')
    fs.mkdirSync(path.join(root, '.husky'))
    fs.writeFileSync(path.join(root, '.husky/pre-commit'), 'echo ran > ran-husky\n')
    fs.symlinkSync('../gen/_', path.join(root, '.husky/_'))
    git(root, ['config', 'core.hooksPath', '.husky/_'])
    git(root, ['commit', '-q', '--allow-empty', '-m', 'x'])
    expect(fs.existsSync(path.join(root, 'ran-husky')) && !fs.existsSync(path.join(root, 'ran-gen')), '18: (the system) a commit runs .husky/pre-commit, not gen/pre-commit')
    const d = await hookCheck(root)
    expect(d.detail.startsWith('.husky/pre-commit has no dna line') && d.detail.includes('generated stub that runs .husky/pre-commit'), `18: doctor names the file the runner really runs (got ${d.detail})`)
    const f = runDna(root, ['hook', 'install', '--force'])
    expect(f.code === 0 && read(path.join(root, '.husky/pre-commit')).includes('# >>> dna hook install >>>') && read(path.join(root, 'gen/pre-commit')) === 'echo ran > ran-gen\n', `18: --force appends to .husky/pre-commit, gen/pre-commit untouched (got ${f.code} ${f.stderr})`)
  }

  // ── 19. walkPath against the system: random trees of directories, files, links, `..`, `.`,
  // dangling links and loops; each path's predicted landing place is compared with where
  // fs.writeFileSync really writes (after creating only the predicted file's missing
  // directories, as dna does for a dangling link inside the project). Every tree sits under a
  // deep stack of directories, so no `..` reaches out of the scratch directory.
  {
    const TREES = Number(process.env.DNA_HOOK_FUZZ_TREES) || 300
    let seed = Number(process.env.DNA_HOOK_FUZZ_SEED) || 387
    const rand = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648 }
    const pick = (a) => a[Math.floor(rand() * a.length)]
    const NAMES = ['a', 'b', 'c']
    const base = mk('dna-hs-fuzz-')
    let pad = base
    for (let i = 0; i < 170; i++) pad = path.join(pad, 'n')
    fs.mkdirSync(pad, { recursive: true })
    const T = path.join(pad, 'T')
    const MARK = 'dna-fuzz-mark'
    const segs = (n) => Array.from({ length: n }, () => pick([...NAMES, ...NAMES, '..', '..', '.']))
    const linkTarget = () => {
      const s = segs(1 + Math.floor(rand() * 4))
      if (rand() < 0.1) s.push('')
      return rand() < 0.15 ? [T, ...s].join('/') : s.join('/')
    }
    const build = (dir, depth) => {
      for (const n of NAMES) {
        const p = path.join(dir, n), x = rand()
        if (x < 0.25) continue
        if (x < 0.5 && depth < 3) { fs.mkdirSync(p); build(p, depth + 1) }
        else if (x < 0.62) fs.writeFileSync(p, 'old')
        else fs.symlinkSync(linkTarget(), p)
      }
    }
    const marked = (dir, out = []) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name)
        if (e.isDirectory()) marked(p, out)
        else if (e.isFile() && fs.readFileSync(p, 'utf8') === MARK) out.push(p)
      }
      return out
    }
    const kernelWrite = (p) => { try { fs.writeFileSync(p, MARK); return null } catch (e) { return e.code } }
    const tally = { written: 0, createdDirs: 0, refusedStuck: 0, isDir: 0, loop: 0, stricterLoop: 0 }
    const mismatches = []
    // everything a tree's `..` reached in the stack is removed before the next tree
    const clean = () => {
      let dir = base
      for (;;) {
        for (const e of fs.readdirSync(dir)) if (e !== 'n') fs.rmSync(path.join(dir, e), { recursive: true, force: true })
        if (dir === pad) break
        dir = path.join(dir, 'n')
      }
    }
    for (let i = 0; i < TREES && mismatches.length < 5; i++) {
      clean()
      fs.mkdirSync(T)
      build(T, 0)
      const start = [T, ...segs(1 + Math.floor(rand() * 3)), pick(NAMES)].join('/')
      const w = walkPath(start)
      const code = kernelWrite(start)
      const landed = () => marked(base).map((p) => fs.realpathSync.native(p))
      const bad = (why) => mismatches.push(`${why}: ${start} → predicted ${JSON.stringify(w)}, system ${code ?? 'wrote'} ${JSON.stringify(landed())}`)
      if (code === null) {
        const l = landed()
        if (w.stuck || w.tooDeep || l.length !== 1 || l[0] !== w.path) bad('written elsewhere')
        else tally.written++
      } else if (code === 'ENOENT') {
        if (w.stuck) { if (w.stuck.kind === 'dotdot' || w.stuck.kind === 'dir-name') tally.refusedStuck++; else bad('ENOENT, stuck kind') }
        else if (w.tooDeep) bad('ENOENT, tooDeep')
        else {
          fs.mkdirSync(path.dirname(w.path), { recursive: true })
          const again = kernelWrite(start)
          const l = landed()
          if (again !== null || l.length !== 1 || l[0] !== w.path) bad(`after creating ${path.dirname(w.path)}: ${again ?? 'wrote'}`)
          else tally.createdDirs++
        }
      } else if (code === 'EISDIR') {
        let isDir = false
        try { isDir = fs.statSync(w.path).isDirectory() } catch { /* absent */ }
        if (w.stuck || w.tooDeep || !isDir) bad('EISDIR'); else tally.isDir++
      } else if (code === 'ENOTDIR') {
        if (w.stuck?.kind !== 'not-dir') bad('ENOTDIR'); else tally.refusedStuck++
      } else if (code === 'ELOOP') {
        // dna's cap is 32 links; Linux follows 40 (macOS stops at 32): the system refusing where dna would follow is safe
        if (w.tooDeep) tally.loop++; else tally.stricterLoop++
      } else bad(`unexpected ${code}`)
    }
    expect(mismatches.length === 0, `19: walkPath agrees with the system on ${TREES} random trees (${JSON.stringify(tally)})${mismatches.length ? `\n      ${mismatches.join('\n      ')}` : ''}`)
  }
}
} finally {
  for (const d of tmps) fs.rmSync(d, { recursive: true, force: true })
}

console.log(failures ? `\n${failures} failure(s)\n` : '\nall hook-symlink checks passed\n')
process.exit(failures ? 1 : 0)
