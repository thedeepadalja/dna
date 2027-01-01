#!/usr/bin/env node
/**
 * Issue #401 — run from a subdirectory of a git repository, `dna hook install` said
 * `✗ not a git repository — nothing to hook` and doctor's `hook` (and `identity-tracked`) line
 * `unknown — not a git repository`: `isGitRepo` only looked for `.git` in the directory itself.
 * Git is now asked (`git rev-parse --show-toplevel`, core/hook.mjs `repoPlace`), through the
 * REAL binary in real scratch repositories:
 *   1. a plain subdirectory (the issue's repro): the named line, exit 1, nothing written;
 *      doctor `unknown` with the same text; a deeper one, and one reached through `lnk/..`
 *      (named as the system reaches it, never as text normalization does);
 *   2. a dna project of its own in a subdirectory (a monorepo package): #416: the line that runs
 *      dna in the package from the top's hook, with the CI commands (with `--config`); #418: in a
 *      block marked with the package's directory, printed without --force (nothing written),
 *      written into the top's file with it; the full scan does find an off-grid value there; a
 *      directory name with a space and a quote too; doctor's `hook` checks that block, its
 *      `identity-tracked` is answered from the package (#416); `dna start` there gives no hook tip
 *      (the full journey, with real commits: monorepo-hook-blocks.test.mjs);
 *   3. outside any repository: today's text (doctor's `identity-tracked` too);
 *   4. a linked worktree, a submodule and a repository nested in another: the top named is
 *      the one git names; at the top of each, install works as before;
 *   5. git that does not answer (`DNA_GIT_TIMEOUT_MS`) or fails another way: named in git's
 *      words, never "not a git repository" (both locales);
 *   6. #387 / #348 from a subdirectory: a link to an outside file, a core.hooksPath file —
 *      nothing written, `--force` or not;
 *   7. GIT_DIR / GIT_WORK_TREE naming a top that does not hold the directory: today's text.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync, execFileSync } from 'node:child_process'
import { runDoctor, runStart } from '../core/index.mjs'
import { setEngine } from '../core/engine.mjs'
// #694: learned is the default engine now; this test is about the old engine's behaviour, so it pins it
setEngine('old')
import { oldEngine } from './fixtures/old-engine.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const BIN = path.join(__dirname, '../bin/dna.mjs')

let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
console.log('\nhook-subdirectory (issue #401) — below the top of a repository is not "not a git repository"')

const tmps = []
const mk = (prefix) => { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix))); tmps.push(d); return d }
const emptyGlobal = path.join(mk('dna-sd-gitcfg-'), 'gitconfig')
fs.writeFileSync(emptyGlobal, '')
process.env.GIT_CONFIG_GLOBAL = emptyGlobal
process.env.GIT_CONFIG_NOSYSTEM = '1'

const GITC = ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', '-c', 'protocol.file.allow=always']
const git = (cwd, args) => execFileSync('git', [...GITC, ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
const runDna = (cwd, args, env = process.env) => { const r = spawnSync('node', [BIN, ...oldEngine(args)], { cwd, encoding: 'utf8', env }); return { code: r.status, stdout: r.stdout, stderr: r.stderr } }
const doctorJson = (cwd, env) => JSON.parse(runDna(cwd, ['doctor', '--json'], env).stdout)
const byId = (result, id) => result.checks.find((c) => c.id === id)
const WIN = process.platform === 'win32'
const quiet = async (fn) => { const orig = console.log; const lines = []; console.log = (...a) => lines.push(a.join(' ')); try { await fn() } finally { console.log = orig } return lines.join('\n') }
// every file under a directory, with its bytes: "nothing written" is checked, not assumed
const snapshot = (dir) => {
  const out = []
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else out.push(`${p}\0${e.isSymbolicLink() ? `->${fs.readlinkSync(p)}` : fs.readFileSync(p, 'latin1')}`) } }
  walk(dir)
  return out.sort().join('\n')
}
// #401 review — git translates "not a git repository"; every case that reads git's words also runs
// under a German locale. Where that locale (or git's translations) is missing, git stays in English.
const DE = { LC_ALL: 'de_DE.UTF-8', LANGUAGE: 'de' }
const LOCALES = [['', {}], [' (LC_ALL=de_DE.UTF-8)', DE]]
{
  const probe = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd: os.tmpdir(), env: { ...process.env, ...DE }, encoding: 'utf8' })
  console.log(`  (git under ${DE.LC_ALL}: ${/not a git repository/i.test(probe.stderr) ? 'English — the de cases check nothing extra here' : `translated: ${probe.stderr.trim().slice(0, 60)}`})`)
}
const repo = (prefix) => { const root = mk(prefix); git(root, ['init', '-q']); git(root, ['config', 'maintenance.auto', 'false']); git(root, ['config', 'gc.auto', '0']); return root }
const plainLine = (here, top) => `${here} is inside the git repository at ${top}, not at its top — run dna from ${top}`

try {
// ── 1. a plain subdirectory ─────────────────────────────────────────────────────────────
{
  const top = repo('dna-sd-plain-')
  fs.mkdirSync(path.join(top, 'src')); fs.mkdirSync(path.join(top, 'sub/deep/deeper'), { recursive: true })
  fs.writeFileSync(path.join(top, 'src/a.css'), '.a{padding:8px}\n') // generic-ok: test fixture path, this package's DEFAULT_CONFIG.includePaths
  await quiet(() => runStart({ root: top, yes: true }))
  const sub = path.join(top, 'sub')
  const before = snapshot(top)
  for (const force of [[], ['--force']]) {
    const r = runDna(sub, ['hook', 'install', ...force])
    expect(r.code === 1 && r.stderr === `✗ ${plainLine(sub, top)}\n` && r.stdout === '', `1: install${force.map((f) => ` ${f}`).join('')} from a subdirectory names the top, exit 1 (got ${r.code}: ${JSON.stringify(r.stderr)})`)
  }
  expect(snapshot(top) === before, '1: …and nothing is written anywhere in the repository')
  const d = doctorJson(sub)
  expect(byId(d, 'hook').status === 'unknown' && byId(d, 'hook').detail === `unknown — ${plainLine(sub, top)}` && byId(d, 'hook').fix === null, `1: doctor's hook line says the same, unknown (got ${byId(d, 'hook').detail})`)
  expect(byId(d, 'identity-tracked').status === 'missing' && byId(d, 'identity-tracked').detail === 'no .dna/identity.yaml to track', '1: identity-tracked with no identity here: as before')
  const deep = path.join(sub, 'deep')
  const r2 = runDna(deep, ['hook', 'install'])
  expect(r2.code === 1 && r2.stderr === `✗ ${plainLine(deep, top)}\n`, '1: two levels down, the same')
  // `lnk/..` is the parent of where `lnk` points (sub/deep), not `sub`: named as the system reaches it
  if (!WIN) {
    fs.symlinkSync(path.join(deep, 'deeper'), path.join(sub, 'lnk'))
    const h = (await runDoctor({ root: `${sub}${path.sep}lnk${path.sep}..` })).checks.find((c) => c.id === 'hook')
    expect(h.detail === `unknown — ${plainLine(deep, top)}`, `1: a root of lnk/.. is the directory the system reaches (got ${h.detail})`)
  }
}

// ── 2. a dna project of its own in a subdirectory (a monorepo package) ─────────────────
for (const [label, rel] of [['pkg/web', 'pkg/web'], ["a space and a quote", "pkg/it's here"]]) {
  const top = repo('dna-sd-mono-')
  const pkg = path.join(top, ...rel.split('/'))
  fs.mkdirSync(path.join(pkg, 'src'), { recursive: true })
  fs.writeFileSync(path.join(pkg, 'src/a.css'), '.a{padding:8px}\n') // generic-ok: test fixture path
  const startOut = await quiet(() => runStart({ root: pkg, yes: true }))
  expect(!startOut.includes('dna hook install'), `2 (${label}): dna start in the package gives no hook tip, as before`)
  fs.writeFileSync(path.join(top, '.gitignore'), 'node_modules\n')
  git(top, ['add', '-A']); git(top, ['commit', '-q', '-m', 'base'])
  const before = snapshot(top)
  const r = runDna(pkg, ['hook', 'install'])
  const head = `${pkg} is inside the git repository at ${top}, not at its top`
  // #416 — `dna check` in the package checks the lines changed there. #418 — the line that runs it
  // from the top's hook goes in a block marked with the package's directory; without --force (and
  // no terminal to ask in) it is printed, not written, with the CI commands
  const q = (s) => `'${s.replace(/'/g, `'\\''`)}'`
  const above = (rel) => `PATH="${rel.split('/').map((_, i) => `$PWD/${'../'.repeat(i + 1)}node_modules/.bin`).join(':')}:$PATH" && ` // #687: the directories above the package
  const line = (cfgFlag = '') => `(cd ${q(rel)} && unset GIT_DIR GIT_WORK_TREE && ${above(rel)}if [ -x ./node_modules/.bin/dna ]; then DNA_HOOK=1 DNA_HOOK_SIMILAR=1 ./node_modules/.bin/dna check --only=lint,cn${cfgFlag} || exit 1; elif command -v dna >/dev/null 2>&1; then DNA_HOOK=1 DNA_HOOK_SIMILAR=1 dna check --only=lint,cn${cfgFlag} || exit 1; else echo "dna: not installed (run npm install) — commit not checked" >&2; fi) || exit 1`
  const hookFile = path.join(top, '.git', 'hooks', 'pre-commit')
  const block = (cfgFlag = '') => `# >>> dna hook install (${rel}) >>> added by dna; delete from this line through the <<< line to remove it\n${line(cfgFlag)}\n# <<< dna hook install (${rel}) <<<\n`
  const intro = `${head}; it holds a dna project of its own (.dna/ and ds-lint.config.json), and git runs the pre-commit hook in the top directory, so dna checks it from a block marked (${rel}) in ${hookFile}.`
  const want = [
    `✗ ${hookFile} does not exist — nothing written.`,
    `  ${intro}`,
    `  Run \`dna hook install --force\` to have dna create it (executable) with dna's block for this project (${rel}), or create it yourself with:`,
    '    #!/bin/sh',
    ...block().split('\n').slice(0, -1).map((l) => `    ${l}`),
    '  In CI, run `dna check --base=<base ref>` here (the changed lines), or `dna check --audit` (a full scan).',
    '',
  ].join('\n')
  expect(r.code === 1 && r.stderr === want && r.stdout === '', `2 (${label}): install without --force names the top's file, prints the block that checks this project and the CI commands, exit 1 (got ${JSON.stringify(r.stderr)})`)
  expect(snapshot(top) === before, `2 (${label}): …and writes nothing`)
  const rc = runDna(pkg, ['hook', 'install', `--config=${rel.includes("'") ? "it's.json" : 'ds-lint.config.json'}`])
  const qc = rel.includes("'") ? "'it'\\''s.json'" : "'ds-lint.config.json'"
  expect(rc.code === 1 && rc.stderr.includes(`\`dna check --audit --config=${qc}\` (a full scan)`) && rc.stderr.includes(`\`dna check --base=<base ref> --config=${qc}\` here`) && rc.stderr.includes(`    ${line(` --config=${qc}`)}\n`), `2 (${label}): --config is carried into the line and the commands named, quoted (got ${JSON.stringify(rc.stderr)})`)
  const dm = byId(doctorJson(pkg), 'hook')
  expect(dm.status === 'missing' && dm.detail === `${hookFile} does not exist — ${intro}` && dm.fix === `dna hook install --force (run here) — creates ${hookFile} with dna's block for this project (${rel}) (without --force it prints the block to add)`, `2 (${label}): doctor's hook line, before the block: missing, the top's file named, the fix run here (got ${dm.status}: ${dm.detail} / ${dm.fix})`)
  const rf = runDna(pkg, ['hook', 'install', '--force'])
  expect(rf.code === 0 && fs.readFileSync(hookFile, 'utf8') === `#!/bin/sh\n${block()}` && (fs.statSync(hookFile).mode & 0o111) !== 0, `2 (${label}): --force creates the top's pre-commit file, executable, holding the package's block (got ${rf.code}: ${rf.stderr})`)
  const d = doctorJson(pkg)
  const h = byId(d, 'hook')
  expect(h.status === 'ok' && h.detail === `dna's block for this project (${rel}) in ${hookFile} (lines 2–4), current (no --config) — ${intro}` && h.fix === null, `2 (${label}): doctor's hook line checks the package's own block: ok (got ${h.status}: ${h.detail} / ${h.fix})`)
  // #416 — identity-tracked is asked of git from the package (it is committed here)
  const it = byId(d, 'identity-tracked')
  expect(it.status === 'ok' && it.detail === '.dna/identity.yaml is tracked', `2 (${label}): identity-tracked is answered from the package, never "not a git repository" (got ${it.status}: ${it.detail})`)
  // the command named does check the package: an off-grid value there fails it
  fs.writeFileSync(path.join(pkg, 'src/b.css'), '.b{padding:13px}\n') // generic-ok: test fixture path
  git(top, ['add', '-A'])
  const audit = runDna(pkg, ['check', '--audit', '--only=lint'])
  expect(audit.code !== 0 && audit.stdout.includes('src/b.css:1'), `2 (${label}): \`dna check --audit\` run in the package finds the off-grid value (exit ${audit.code})`) // generic-ok: test fixture path
  // a dna project marked by its config file alone counts too
  fs.rmSync(path.join(pkg, '.dna'), { recursive: true })
  const r3 = runDna(pkg, ['hook', 'install'])
  expect(r3.code === 0 && r3.stdout.includes('it holds a dna project of its own (ds-lint.config.json)') && r3.stdout.includes('— nothing written'), `2 (${label}): a ds-lint.config.json alone marks a project too (its block already there: nothing written, exit 0)`)
}

// ── 3. outside any repository: today's text (in a translated git too) ──────────────────
for (const [loc, lenv] of LOCALES) {
  const env = { ...process.env, ...lenv }
  const root = mk('dna-sd-nogit-')
  fs.mkdirSync(path.join(root, 'src'))
  fs.writeFileSync(path.join(root, 'src/a.css'), '.a{padding:8px}\n') // generic-ok: test fixture path
  await quiet(() => runStart({ root, yes: true }))
  const before = snapshot(root)
  const r = runDna(root, ['hook', 'install', '--force'], env)
  expect(r.code === 1 && r.stderr === '✗ not a git repository — nothing to hook\n' && snapshot(root) === before, `3${loc}: no repository — today's message, nothing written (got ${JSON.stringify(r.stderr)})`)
  const d = doctorJson(root, env)
  expect(byId(d, 'hook').detail === 'unknown — not a git repository' && byId(d, 'identity-tracked').detail === 'unknown — not a git repository', `3${loc}: doctor's hook and identity-tracked as before (got ${byId(d, 'hook').detail} / ${byId(d, 'identity-tracked').detail})`)
}

// ── 4. a linked worktree, a submodule, a repository nested in another ───────────────────
{
  const main = repo('dna-sd-wt-')
  fs.writeFileSync(path.join(main, 'f'), 'x\n'); git(main, ['add', '-A']); git(main, ['commit', '-q', '-m', 'base'])
  const wt = path.join(mk('dna-sd-wt-dir-'), 'wt')
  git(main, ['worktree', 'add', '-q', wt, '-b', 'wt'])
  fs.mkdirSync(path.join(wt, 'sub'))
  const r = runDna(path.join(wt, 'sub'), ['hook', 'install'])
  expect(r.code === 1 && r.stderr === `✗ ${plainLine(path.join(wt, 'sub'), wt)}\n` && !fs.existsSync(path.join(main, '.git/hooks/pre-commit')), `4: a worktree's subdirectory names the worktree as the top, nothing written (got ${JSON.stringify(r.stderr)})`)
  const rt = runDna(wt, ['hook', 'install'])
  expect(rt.code === 0 && fs.existsSync(path.join(main, '.git/hooks/pre-commit')), '4: at the worktree\'s top, install works as before')

  const smSrc = repo('dna-sd-smsrc-')
  fs.writeFileSync(path.join(smSrc, 'f'), 'x\n'); git(smSrc, ['add', '-A']); git(smSrc, ['commit', '-q', '-m', 'base'])
  const sup = repo('dna-sd-super-')
  git(sup, ['submodule', 'add', '-q', smSrc, 'sm'])
  const sm = path.join(sup, 'sm')
  fs.mkdirSync(path.join(sm, 'sub'))
  const rs = runDna(path.join(sm, 'sub'), ['hook', 'install'])
  expect(rs.code === 1 && rs.stderr === `✗ ${plainLine(path.join(sm, 'sub'), sm)}\n`, `4: a submodule's subdirectory names the submodule as the top (got ${JSON.stringify(rs.stderr)})`)
  const rst = runDna(sm, ['hook', 'install'])
  expect(rst.code === 0 && fs.existsSync(path.join(sup, '.git/modules/sm/hooks/pre-commit')), '4: at the submodule\'s top, install works as before')

  const outer = repo('dna-sd-outer-')
  const nested = path.join(outer, 'nested')
  fs.mkdirSync(nested); git(nested, ['init', '-q']); git(nested, ['config', 'maintenance.auto', 'false']); git(nested, ['config', 'gc.auto', '0'])
  fs.mkdirSync(path.join(nested, 'sub'))
  const rn = runDna(path.join(nested, 'sub'), ['hook', 'install'])
  expect(rn.code === 1 && rn.stderr === `✗ ${plainLine(path.join(nested, 'sub'), nested)}\n`, '4: inside a nested repository, the nested one is the top')
  const rnt = runDna(nested, ['hook', 'install'])
  expect(rnt.code === 0 && fs.existsSync(path.join(nested, '.git/hooks/pre-commit')) && !fs.existsSync(path.join(outer, '.git/hooks/pre-commit')), '4: at the nested repository\'s top, it is hooked, not the outer one')
}

// ── 5. git that does not answer, or fails another way ───────────────────────────────────
if (!WIN) {
  const top = repo('dna-sd-gitfail-')
  const pkg = path.join(top, 'pkg')
  fs.mkdirSync(path.join(pkg, 'src'), { recursive: true })
  fs.writeFileSync(path.join(pkg, 'src/a.css'), '.a{padding:8px}\n') // generic-ok: test fixture path
  await quiet(() => runStart({ root: pkg, yes: true }))
  const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim()
  for (const [loc, lenv] of LOCALES) for (const [label, act, ms, want] of [
    ['does not answer', 'exec sleep 30', '400', 'git did not answer within 400 ms (git rev-parse)'],
    ['fails another way', 'echo "fatal: detected dubious ownership in repository at \'/x\'" >&2; exit 128', '600000', "git rev-parse failed: fatal: detected dubious ownership in repository at '/x'"],
  ]) {
    const bin = mk('dna-sd-fakegit-')
    fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\nfor a in "$@"; do\n  if [ "$a" = --show-toplevel ]; then ${act}; fi\ndone\nexec "${realGit}" "$@"\n`, { mode: 0o755 })
    const env = { ...process.env, ...lenv, PATH: `${bin}${path.delimiter}${process.env.PATH}`, DNA_GIT_TIMEOUT_MS: ms }
    const before = snapshot(top)
    const r = runDna(pkg, ['hook', 'install', '--force'], env)
    expect(r.code === 1 && r.stderr.startsWith(`✗ could not ask git where it runs hooks from — nothing written: ${want}\n`) && !r.stderr.includes('not a git repository') && snapshot(top) === before, `5 (${label})${loc}: install names it in git's words, nothing written (got ${JSON.stringify(r.stderr)})`)
    const d = doctorJson(pkg, env)
    const h = byId(d, 'hook'), it = byId(d, 'identity-tracked')
    expect(h.status === 'unknown' && h.detail === `unknown — could not ask git where it runs hooks from: ${want}`, `5 (${label})${loc}: doctor's hook line names it (got ${h.detail})`)
    expect(it.status === 'unknown' && it.detail === `unknown — could not ask git whether this directory is in a git repository: ${want}`, `5 (${label})${loc}: identity-tracked names it, never "not a git repository" (got ${it.detail})`)
  }
}

// ── 6. #387 / #348 from a subdirectory: never written ───────────────────────────────────
if (!WIN) {
  const top = repo('dna-sd-link-')
  const outside = mk('dna-sd-outside-')
  fs.writeFileSync(path.join(outside, 'pre-commit'), '#!/bin/sh\necho theirs\n', { mode: 0o755 })
  fs.symlinkSync(path.join(outside, 'pre-commit'), path.join(top, '.git/hooks/pre-commit'))
  fs.mkdirSync(path.join(top, 'sub/.dna'), { recursive: true })
  const before = snapshot(top) + snapshot(outside)
  for (const cwd of [path.join(top, 'sub'), path.join(top, 'sub/.dna')]) {
    const r = runDna(cwd, ['hook', 'install', '--force'])
    expect(r.code === 1 && r.stderr.includes('not at its top') && snapshot(top) + snapshot(outside) === before, `6: a link to an outside file, from ${path.relative(top, cwd)}: nothing written through it`)
  }
  const top2 = repo('dna-sd-hp-')
  fs.mkdirSync(path.join(top2, '.husky')); fs.mkdirSync(path.join(top2, 'sub'))
  fs.writeFileSync(path.join(top2, '.husky/pre-commit'), '#!/bin/sh\necho mine\n', { mode: 0o755 })
  git(top2, ['config', 'core.hooksPath', '.husky'])
  const before2 = snapshot(top2)
  const r2 = runDna(path.join(top2, 'sub'), ['hook', 'install', '--force'])
  expect(r2.code === 1 && r2.stderr === `✗ ${plainLine(path.join(top2, 'sub'), top2)}\n` && snapshot(top2) === before2, '6: core.hooksPath, from a subdirectory with --force: nothing written')
}

// ── 7. GIT_DIR / GIT_WORK_TREE naming a top that does not hold the directory ────────────
{
  const top = repo('dna-sd-gitdir-')
  const elsewhere = mk('dna-sd-elsewhere-')
  const env = { ...process.env, GIT_DIR: path.join(top, '.git'), GIT_WORK_TREE: top }
  const r = runDna(elsewhere, ['hook', 'install'], env)
  expect(r.code === 1 && r.stderr === '✗ not a git repository — nothing to hook\n' && fs.readdirSync(elsewhere).length === 0, `7: a top that does not hold the directory is not called its repository: today's text (got ${JSON.stringify(r.stderr)})`)
}
} finally {
  for (const d of tmps) fs.rmSync(d, { recursive: true, force: true })
}

console.log(failures ? `\n${failures} failure(s)\n` : '\nall hook-subdirectory checks passed\n')
process.exit(failures ? 1 : 0)
