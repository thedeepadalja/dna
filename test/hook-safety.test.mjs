#!/usr/bin/env node
/**
 * Issue #499 — the pre-commit hook `dna hook install` writes:
 *   1. with dna installed nowhere it printed a 127 and `|| exit 1` blocked every commit; now it
 *      says `dna: not installed (run npm install) — commit not checked` and lets the commit through;
 *   2. `dna hook install --strict` keeps the block;
 *   3. `--force` over a hook dna did not write copies it to `pre-commit.dna-backup-<timestamp>`
 *      (byte for byte), prints the path, and only then writes — never past a refusal;
 *   4. a commit checked by the hook leaves `git status` clean (the hook's run, `DNA_HOOK=1`, appends
 *      nothing to decisions.jsonl and does not advance state.json); an explicit `dna check` still
 *      records the decisions;
 *   5. a hook run warns, never blocking, when package.json pins another dna version;
 *   plus: hooks written before this change (0.2.30 and earlier) are still dna's own and are replaced
 *   by `--force`, in a whole-file hook and in a block.
 * Every check runs the REAL binary and REAL git commits in scratch repositories.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync, execFileSync } from 'node:child_process'
import { runStart, runHookInstall } from '../core/index.mjs'
import { MISSING_NOTICE, MISSING_BLOCKED, legacyHookContent, legacyHookLine, hookBlock, hookLine, satisfiesPin, hookVersionNotice } from '../core/hook.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const BIN = path.join(__dirname, '../bin/dna.mjs')
const VERSION = JSON.parse(fs.readFileSync(path.join(__dirname, '../package.json'), 'utf8')).version

let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg.split('\n')[0].slice(0, 300)}`) }
console.log('\nhook-safety (issue #499) — a missing dna does not block, --force keeps a backup, the hook leaves git clean')

const tmps = []
const mk = (prefix) => { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix))); tmps.push(d); return d }
const emptyGlobal = path.join(mk('dna-hs-gitcfg-'), 'gitconfig')
fs.writeFileSync(emptyGlobal, '')
process.env.GIT_CONFIG_GLOBAL = emptyGlobal
process.env.GIT_CONFIG_NOSYSTEM = '1'

const GITC = ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false']
const git = (cwd, args) => execFileSync('git', [...GITC, ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
const head = (cwd) => git(cwd, ['rev-parse', 'HEAD']).trim()
const status = (cwd) => git(cwd, ['status', '--porcelain'])
const write = (root, rel, text) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), text) }
const read = (p) => fs.readFileSync(p, 'utf8')
const WIN = process.platform === 'win32'
const runDna = (cwd, args, env = {}) => { const r = spawnSync(process.execPath, [BIN, ...args], { cwd, encoding: 'utf8', env: { ...process.env, ...env } }); return { code: r.status, stdout: r.stdout, stderr: r.stderr } }
const quiet = async (fn) => { const orig = console.log; console.log = () => {}; try { return await fn() } finally { console.log = orig } }
const realGit = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim()

// a PATH with git and nothing else: no dna anywhere
const bareBin = mk('dna-hs-bin-')
if (!WIN) fs.symlinkSync(realGit, path.join(bareBin, 'git'))
const NO_DNA = { PATH: bareBin }
function commit(cwd, msg, env = {}) {
  const before = head(cwd)
  const c = spawnSync('git', [...GITC, 'commit', '-q', '-m', msg], { cwd, encoding: 'utf8', env: { ...process.env, ...env } })
  return { code: c.status, landed: head(cwd) !== before, out: (c.stdout ?? '') + (c.stderr ?? '') }
}
function plainRepo(prefix) {
  const root = mk(prefix)
  git(root, ['init', '-q']); git(root, ['config', 'maintenance.auto', 'false']); git(root, ['config', 'gc.auto', '0'])
  write(root, 'a.txt', 'a\n')
  git(root, ['add', '-A']); git(root, ['commit', '-q', '-m', 'base'])
  write(root, 'a.txt', 'b\n'); git(root, ['add', '-A'])
  return root
}
const hookOf = (root) => path.join(root, '.git', 'hooks', 'pre-commit')
const backupsOf = (root) => fs.readdirSync(path.dirname(hookOf(root))).filter((n) => n.startsWith('pre-commit.dna-backup-'))

if (!WIN) {
  // ── 1. dna installed nowhere: the commit goes through, with the notice ─────────────────────
  {
    const root = plainRepo('dna-hs-missing-')
    const i = runDna(root, ['hook', 'install'])
    expect(i.code === 0 && i.stdout.includes(MISSING_NOTICE) && i.stdout.includes('--strict'), `1: install says what the hook does when dna is missing and names --strict (got ${i.stdout})`)
    const c = commit(root, 'no dna', NO_DNA)
    expect(c.code === 0 && c.landed, `1: with no dna anywhere the commit lands (exit ${c.code}: ${c.out})`)
    expect(c.out.includes(MISSING_NOTICE), `1: …and the hook says the commit was not checked (got ${JSON.stringify(c.out)})`)
  }
  // ── 2. --strict keeps blocking ────────────────────────────────────────────────────────────
  {
    const root = plainRepo('dna-hs-strict-')
    const i = runDna(root, ['hook', 'install', '--strict'])
    expect(i.code === 0 && i.stdout.includes('--strict: when dna is not installed, a commit is blocked'), `2: install --strict says it blocks (got ${i.stdout})`)
    expect(read(hookOf(root)).includes(MISSING_BLOCKED) && read(hookOf(root)).includes('exit 1\nfi'), '2: the hook file is the strict form')
    const c = commit(root, 'no dna', NO_DNA)
    expect(c.code !== 0 && !c.landed && c.out.includes(MISSING_BLOCKED), `2: with no dna anywhere the commit is blocked, with the reason (exit ${c.code}: ${c.out})`)
    // a re-install without --strict is a rewrite of dna's own file: the default form again, said
    const j = runDna(root, ['hook', 'install'])
    expect(j.code === 0 && !read(hookOf(root)).includes(MISSING_BLOCKED) && j.stdout.includes(MISSING_NOTICE), '2: install without --strict writes the default form again, and says so')
    // doctor reads either form as current
    const strictAgain = runDna(root, ['hook', 'install', '--strict'])
    const doc = JSON.parse(runDna(root, ['doctor', '--json']).stdout).checks.find((x) => x.id === 'hook')
    expect(strictAgain.code === 0 && doc.status === 'ok', `2: doctor reads the strict hook as current (got ${doc.status}: ${doc.detail})`)
  }
  // a block under core.hooksPath: strict and default forms
  {
    const root = plainRepo('dna-hs-block-')
    git(root, ['config', '--local', 'core.hooksPath', '.githooks'])
    write(root, '.githooks/pre-commit', '#!/bin/sh\necho team\n'); fs.chmodSync(path.join(root, '.githooks/pre-commit'), 0o755)
    const f = runDna(root, ['hook', 'install', '--force', '--strict'])
    const text = read(path.join(root, '.githooks/pre-commit'))
    expect(f.code === 0 && text.startsWith('#!/bin/sh\necho team\n') && text.includes(MISSING_BLOCKED) && text.includes('; exit 1; fi'), `3b: --force --strict appends the strict block, the team's lines kept (got ${f.stderr}${text})`)
    const again = runDna(root, ['hook', 'install', '--strict'])
    expect(again.code === 0 && again.stdout.includes('already has'), `3b: the same install again is present, nothing written (got ${again.stdout}${again.stderr})`)
    const plain = runDna(root, ['hook', 'install'])
    expect(plain.code === 1 && read(path.join(root, '.githooks/pre-commit')) === text, `3b: install without --strict over a strict block writes nothing (it is not the line dna would write now) (got ${plain.code}: ${plain.stderr})`)
    const back = runDna(root, ['hook', 'install', '--force'])
    expect(back.code === 0 && !read(path.join(root, '.githooks/pre-commit')).includes(MISSING_BLOCKED) && read(path.join(root, '.githooks/pre-commit')).startsWith('#!/bin/sh\necho team\n'), '3b: --force replaces only dna\'s block with the default form')
  }

  // ── 1b. the missing-dna branch falls through: lines after it still run ────────────────
  {
    // A: a line the team appended after dna's whole-file hook
    const root = plainRepo('dna-hs-fall-a-')
    runDna(root, ['hook', 'install'])
    fs.appendFileSync(hookOf(root), 'echo "team line ran" >&2\nexit 1\n')
    const a = commit(root, 'team line after fi', NO_DNA)
    expect(a.code !== 0 && !a.landed && a.out.includes(MISSING_NOTICE) && a.out.includes('team line ran'), `1b: with no dna the team's line after the hook body still runs and blocks (exit ${a.code}: ${a.out})`)
    // B: dna's whole-file hook at the top, a package's pasted line after it, dna only in the package (and failing)
    const b = plainRepo('dna-hs-fall-b-')
    write(b, 'pkg/node_modules/.bin/dna', '#!/bin/sh\necho "package check ran" >&2\nexit 1\n'); fs.chmodSync(path.join(b, 'pkg/node_modules/.bin/dna'), 0o755)
    runDna(b, ['hook', 'install'])
    fs.appendFileSync(hookOf(b), `(cd 'pkg' && unset GIT_DIR GIT_WORK_TREE && ${hookLine()}) || exit 1\n`)
    const r = commit(b, 'package line after the body', NO_DNA)
    expect(r.code !== 0 && !r.landed && r.out.includes('package check ran'), `1b: with no dna at the top the pasted package line still runs and blocks (exit ${r.code}: ${r.out})`)
    // and with nothing after it the commit still goes through
    const c = plainRepo('dna-hs-fall-c-')
    runDna(c, ['hook', 'install'])
    const ok = commit(c, 'nothing after', NO_DNA)
    expect(ok.code === 0 && ok.landed, `1b: nothing after the body: the commit lands (exit ${ok.code}: ${ok.out})`)
  }

  // ── 3. --force keeps the original ────────────────────────────────────────────────────────
  {
    const root = plainRepo('dna-hs-backup-')
    const hook = hookOf(root)
    const original = Buffer.concat([Buffer.from('#!/bin/sh\necho "mine — ü"\r\n'), Buffer.from([0, 1, 2, 255, 254]), Buffer.from('\nexit 0')])
    fs.mkdirSync(path.dirname(hook), { recursive: true })
    fs.writeFileSync(hook, original); fs.chmodSync(hook, 0o755)
    const r = runDna(root, ['hook', 'install', '--force'])
    const backups = backupsOf(root)
    expect(r.code === 0 && backups.length === 1, `3: --force writes one backup beside the hook (got ${r.code}, ${JSON.stringify(backups)}${r.stderr})`)
    const bpath = path.join(path.dirname(hook), backups[0] ?? 'none')
    expect(backups.length === 1 && Buffer.compare(fs.readFileSync(bpath), original) === 0, '3: …byte for byte the original hook')
    expect(backups.length === 1 && /^pre-commit\.dna-backup-\d{4}-\d\d-\d\dT[\d-]+Z$/.test(backups[0]), `3: …named pre-commit.dna-backup-<timestamp> (got ${backups[0]})`)
    expect(r.stdout.includes(backups[0] ?? 'none') && r.stdout.indexOf('backed up') < r.stdout.indexOf('✓ pre-commit hook installed'), `3: …its path is printed, before the install line (got ${r.stdout})`)
    expect(read(hook).includes('# installed by `dna hook install`') && (fs.statSync(hook).mode & 0o111) !== 0, '3: …and the hook is dna\'s now, executable')
    // re-installing dna's own hook is not a replacement of someone's hook: no second backup
    const r2 = runDna(root, ['hook', 'install', '--force'])
    expect(r2.code === 0 && backupsOf(root).length === 1 && !r2.stdout.includes('backed up'), '3: a re-install over dna\'s own hook makes no backup')
    // a hook that is not there: nothing to back up
    const fresh = plainRepo('dna-hs-nobackup-')
    runDna(fresh, ['hook', 'install', '--force'])
    expect(backupsOf(fresh).length === 0, '3: no hook before, no backup')
  }
  // without --force the foreign hook is refused as before, and says where the backup goes
  {
    const root = plainRepo('dna-hs-refuse-')
    const hook = hookOf(root)
    fs.mkdirSync(path.dirname(hook), { recursive: true }); fs.writeFileSync(hook, '#!/bin/sh\necho mine\n')
    const r = runDna(root, ['hook', 'install'])
    expect(r.code === 1 && read(hook) === '#!/bin/sh\necho mine\n' && backupsOf(root).length === 0 && r.stderr.includes('pre-commit.dna-backup-<timestamp>'), `3: without --force: refused, nothing written, no backup (got ${r.stderr})`)
  }
  // a link that dna will not write through: --force is refused and no backup is made either
  {
    const root = plainRepo('dna-hs-link-')
    const outside = path.join(mk('dna-hs-outside-'), 'shared-pre-commit')
    fs.writeFileSync(outside, '#!/bin/sh\necho shared\n')
    const hook = hookOf(root)
    fs.mkdirSync(path.dirname(hook), { recursive: true }); fs.symlinkSync(outside, hook)
    const r = runDna(root, ['hook', 'install', '--force'])
    expect(r.code === 1 && read(outside) === '#!/bin/sh\necho shared\n' && backupsOf(root).length === 0 && fs.lstatSync(hook).isSymbolicLink(), `3: a hook that is a link leaving the project: refused, --force or not, and no backup is written (got ${r.code}: ${r.stderr})`)
  }
  // a link inside the project is backed up (its target's bytes) and written through as before
  {
    const root = plainRepo('dna-hs-linkin-')
    write(root, 'tools/pc', '#!/bin/sh\necho inside\n')
    const hook = hookOf(root)
    fs.mkdirSync(path.dirname(hook), { recursive: true }); fs.symlinkSync(path.join(root, 'tools/pc'), hook)
    const r = runDna(root, ['hook', 'install', '--force'])
    const backups = backupsOf(root)
    expect(r.code === 0 && backups.length === 1 && read(path.join(path.dirname(hook), backups[0])) === '#!/bin/sh\necho inside\n', `3: a link inside the project: its target's bytes are backed up before the write (got ${r.code}: ${r.stderr}${JSON.stringify(backups)})`)
  }

  // a backup name that exists is never overwritten, a link planted under it never written through
  for (const kind of ['file', 'link']) {
    const root = plainRepo(`dna-hs-excl-${kind}-`)
    const hook = hookOf(root)
    fs.mkdirSync(path.dirname(hook), { recursive: true })
    const foreign = '#!/bin/sh\necho foreign\n'
    fs.writeFileSync(hook, foreign); fs.chmodSync(hook, 0o755)
    const realToISO = Date.prototype.toISOString
    Date.prototype.toISOString = () => '2026-01-01T00:00:00.000Z' // the clock frozen: the first name is known
    const taken = `${hook}.dna-backup-2026-01-01T00-00-00-000Z`
    const outside = path.join(mk('dna-hs-excl-out-'), 'target')
    try {
      if (kind === 'file') fs.writeFileSync(taken, 'someone else\n')
      else fs.symlinkSync(outside, taken) // dangling: a write through it would create `outside`
      const out = []
      const code = runHookInstall({ root, force: true, log: (l) => out.push(l), error: (l) => out.push(l) })
      const next = `${taken}-1`
      expect(code === 0 && fs.existsSync(next) && read(next) === foreign, `1c (${kind}): the backup took the next free name, byte for byte (got ${code}: ${out.join(' | ')})`)
      if (kind === 'file') expect(read(taken) === 'someone else\n', '1c (file): an existing backup name is not overwritten')
      else expect(!fs.existsSync(outside) && fs.lstatSync(taken).isSymbolicLink(), '1c (link): a link planted under the name is not written through')
    } finally { Date.prototype.toISOString = realToISO }
  }

  // forms only the legacy matchers can identify (no marker line to go by)
  {
    // a bare 0.2.30 line outside any block, in a hooks-path file
    const root = plainRepo('dna-hs-legacyline-')
    git(root, ['config', '--local', 'core.hooksPath', '.githooks'])
    write(root, '.githooks/pre-commit', `#!/bin/sh\n${legacyHookLine()}\n`); fs.chmodSync(path.join(root, '.githooks/pre-commit'), 0o755)
    const r = runDna(root, ['hook', 'install'])
    expect(r.code === 1 && r.stderr.includes("dna's line in .githooks/pre-commit (line 2) is not the one dna would write now"), `legacy: a bare 0.2.30 line is dna's own, not the one written now (got ${r.code}: ${r.stderr})`)
    // a top block whose middle is the 0.2.30 body (no marker): dna's own, replaced by --force
    const t = plainRepo('dna-hs-legacytop-')
    const dir = path.join(t, '.git', 'hooks'); fs.mkdirSync(dir, { recursive: true })
    const tail = legacyHookContent().split('\n').slice(2).join('\n')
    const top = `# >>> dna hook install (.) >>> added by dna; delete from this line through the <<< line to remove it\n${tail}# <<< dna hook install (.) <<<\n`
    const pkg = hookBlock(undefined, { label: 'pkg/web', line: 'echo package' })
    fs.writeFileSync(hookOf(t), `#!/bin/sh\n${top}${pkg}`); fs.chmodSync(hookOf(t), 0o755)
    const f = runDna(t, ['hook', 'install', '--force'])
    expect(f.code === 0 && read(hookOf(t)) === `#!/bin/sh\n${hookBlock(undefined, { label: '.', line: hookLine() })}${pkg}`, `legacy: a (.) block holding the 0.2.30 body is dna's own and --force replaces it (got ${f.code}: ${f.stderr}${JSON.stringify(read(hookOf(t)))})`)
  }

  // ── hooks written before #499 are dna's own ──────────────────────────────────────────────
  {
    const root = plainRepo('dna-hs-legacy-')
    const hook = hookOf(root)
    fs.mkdirSync(path.dirname(hook), { recursive: true }); fs.writeFileSync(hook, legacyHookContent()); fs.chmodSync(hook, 0o755)
    const doc = JSON.parse(runDna(root, ['doctor', '--json']).stdout).checks.find((x) => x.id === 'hook')
    expect(doc.status === 'warn' && doc.detail.includes('outdated') && doc.fix === 'dna hook install', `legacy: doctor calls the 0.2.30 hook outdated (got ${doc.status}: ${doc.detail})`)
    const r = runDna(root, ['hook', 'install'])
    expect(r.code === 0 && read(hook).includes('DNA_HOOK=1') && backupsOf(root).length === 0, 'legacy: install replaces dna\'s own old hook without --force and without a backup')
    // a block with the 0.2.30 line
    const b = plainRepo('dna-hs-legacyblock-')
    git(b, ['config', '--local', 'core.hooksPath', '.githooks'])
    write(b, '.githooks/pre-commit', `#!/bin/sh\necho team\n${hookBlock(undefined, { line: legacyHookLine() })}`)
    fs.chmodSync(path.join(b, '.githooks/pre-commit'), 0o755)
    const n = runDna(b, ['hook', 'install'])
    expect(n.code === 1 && n.stderr.includes('is not the one dna would write now'), `legacy: a block with the 0.2.30 line is dna's, and not the one written now (got ${n.code}: ${n.stderr})`)
    const f = runDna(b, ['hook', 'install', '--force'])
    expect(f.code === 0 && read(path.join(b, '.githooks/pre-commit')) === `#!/bin/sh\necho team\n${hookBlock()}`, `legacy: --force replaces the block, the team's lines kept (got ${f.code} ${JSON.stringify(read(path.join(b, '.githooks/pre-commit')))})`)
  }

  // ── 4. a hook-checked commit leaves git status clean ──────────────────────────────────────
  {
    const root = mk('dna-hs-clean-')
    git(root, ['init', '-q']); git(root, ['config', 'maintenance.auto', 'false']); git(root, ['config', 'gc.auto', '0'])
    write(root, '.gitignore', 'node_modules\n')
    write(root, 'src/top.css', '.a{padding:8px}\n') // generic-ok: test fixture path
    await quiet(() => runStart({ root, yes: true }))
    write(root, 'ds-lint.config.json', JSON.stringify({ includePaths: ['src'] }))
    write(root, 'node_modules/.bin/dna', `#!/bin/sh\nexec "${process.execPath}" "${BIN}" "$@"\n`); fs.chmodSync(path.join(root, 'node_modules/.bin/dna'), 0o755)
    // the baseline: the severities and the ledger are recorded and committed, state.json exists
    runDna(root, ['check', '--record', '--only=lint', '--audit'])
    git(root, ['add', '-A']); git(root, ['commit', '-q', '-m', 'base'])
    expect(status(root) === '', `4: (setup: a clean tree before the hook is installed, got ${JSON.stringify(status(root))})`)
    const ledger = path.join(root, '.dna', 'decisions.jsonl')
    const statePath = path.join(root, '.dna', 'state.json')
    const ledgerBefore = read(ledger)
    expect(fs.existsSync(statePath), '4: (setup: state.json exists)')
    runDna(root, ['hook', 'install'])
    // an ignored finding is a decision the ledger records
    write(root, 'src/new.css', '.b{padding:13px} /* ds-lint-ignore-line off-grid-spacing — kept for the test */\n') // generic-ok: test fixture path
    git(root, ['add', '-A'])
    const c = commit(root, 'checked by the hook')
    expect(c.code === 0 && c.landed, `4: the commit lands through the hook (exit ${c.code}: ${c.out})`)
    expect(status(root) === '', `4: …and git status is clean afterwards (got ${JSON.stringify(status(root))})`)
    expect(read(ledger) === ledgerBefore, '4: …decisions.jsonl is byte for byte what it was')
    const said = /(\d+) new trust-decision\(s\) not recorded in .*`([^`]+)` records them/.exec(c.out)
    expect(!!said && said[1] === '1', `4: …the hook run says how many decisions it did not record, decisions only (got ${JSON.stringify(c.out)})`)
    // a plain `dna check` diffs against HEAD, where the committed line already is: it records nothing
    const plainCheck = runDna(root, ['check', '--only=lint'])
    expect(!/new trust-decision/.test(plainCheck.stdout) && status(root) === '', `4: (why the message names --audit) a plain dna check records nothing (got ${status(root)})`)
    // exactly the command the message names records the decision
    const cmd = said ? said[2].split(' ').slice(1) : ['check', '--record', '--audit']
    expect(cmd.includes('--audit'), `4: the message names dna check --audit (got ${said?.[2]})`)
    const explicit = runDna(root, cmd)
    expect(/new trust-decision\(s\)/.test(explicit.stdout) && status(root).includes('decisions.jsonl') && read(ledger).length > ledgerBefore.length && read(ledger).includes('new.css'), `4: that command records it (got ${status(root)} / ${explicit.stdout.slice(-300)})`)
    git(root, ['add', '-A']); git(root, ['commit', '-q', '-n', '-m', 'ledger'])
    // state.json: a hook run does not write it (the sentinel would change if it did)
    const st = JSON.parse(read(statePath)); const rule = Object.keys(st.severities)[0]
    st.severities[rule] = st.severities[rule] === 'warn' ? 'error' : 'warn'
    fs.writeFileSync(statePath, JSON.stringify(st))
    const stateBefore = read(statePath), ledger2 = read(ledger)
    write(root, 'src/new3.css', '.d{padding:8px}\n'); git(root, ['add', '-A']) // generic-ok: test fixture path
    const c2 = commit(root, 'second hook run')
    expect(c2.code === 0 && c2.landed && read(statePath) === stateBefore && read(ledger) === ledger2, `4: state.json and the ledger are byte for byte unchanged after a hook run (exit ${c2.code}: ${c2.out})`)
    // control: the same check without the hook's variable does write state.json
    runDna(root, ['check', '--only=lint'])
    expect(JSON.stringify(JSON.parse(read(statePath)).severities) === JSON.stringify(JSON.parse(stateBefore).severities) && read(ledger) === ledger2, '4: (control, #665) without DNA_HOOK=1 a plain check keeps state.json (severities as they were) and writes no ledger line')
    runDna(root, ['check', '--record', '--only=lint'])
    expect(read(statePath) !== stateBefore, '4: (control) with --record the same check writes state.json')
  }

  // the count is of decisions, not of ledger lines: a first run also owes the rules-merge marker line
  {
    const root = mk('dna-hs-count-')
    git(root, ['init', '-q']); git(root, ['config', 'maintenance.auto', 'false']); git(root, ['config', 'gc.auto', '0'])
    write(root, '.gitignore', 'node_modules\n')
    write(root, 'src/top.css', '.a{padding:8px}\n') // generic-ok: test fixture path
    await quiet(() => runStart({ root, yes: true }))
    write(root, 'ds-lint.config.json', JSON.stringify({ includePaths: ['src'] }))
    write(root, 'node_modules/.bin/dna', `#!/bin/sh\nexec "${process.execPath}" "${BIN}" "$@"\n`); fs.chmodSync(path.join(root, 'node_modules/.bin/dna'), 0o755)
    fs.rmSync(path.join(root, '.dna', 'decisions.jsonl'), { force: true }); fs.rmSync(path.join(root, '.dna', 'state.json'), { force: true })
    git(root, ['add', '-A']); git(root, ['commit', '-q', '-n', '-m', 'base'])
    runDna(root, ['hook', 'install'])
    write(root, 'src/new.css', '.b{padding:13px} /* ds-lint-ignore-line off-grid-spacing — kept for the test */\n') // generic-ok: test fixture path
    git(root, ['add', '-A'])
    const c = commit(root, 'first run through the hook')
    const hookN = /(\d+) new trust-decision\(s\) not recorded/.exec(c.out)?.[1]
    const recorded = /(\d+) new trust-decision\(s\) →/.exec(runDna(root, ['check', '--record', '--only=lint', '--audit']).stdout)?.[1]
    // #665: the first run's default-severity baseline is recorded too, but not counted as "not recorded"
    expect(!!hookN && hookN === '1' && Number(recorded) > Number(hookN), `4: the hook run counts the decisions only; an explicit --record then records them and the default-severity baseline (hook ${hookN}, recorded ${recorded})`)
  }

  // ── 5. the version pin ───────────────────────────────────────────────────────────────────
  {
    const root = plainRepo('dna-hs-pin-')
    write(root, 'node_modules/.bin/dna', `#!/bin/sh\nexec "${process.execPath}" "${BIN}" "$@"\n`); fs.chmodSync(path.join(root, 'node_modules/.bin/dna'), 0o755)
    write(root, '.gitignore', 'node_modules\n')
    write(root, 'package.json', JSON.stringify({ devDependencies: { '@calibrate-ds/dna': '0.0.1' } }))
    git(root, ['add', '-A'])
    runDna(root, ['hook', 'install'])
    const c = commit(root, 'pinned elsewhere')
    expect(c.code === 0 && c.landed && c.out.includes(`dna ${VERSION} is running, but package.json pins @calibrate-ds/dna 0.0.1`), `5: a mismatch is warned about and the commit still lands (exit ${c.code}: ${c.out})`)
    write(root, 'package.json', JSON.stringify({ dependencies: { '@calibrate-ds/dna': VERSION } }))
    write(root, 'a.txt', 'c\n'); git(root, ['add', '-A'])
    const ok = commit(root, 'pinned here')
    expect(ok.code === 0 && ok.landed && !ok.out.includes('package.json pins'), `5: the pinned version running: no warning (got ${JSON.stringify(ok.out)})`)
    // a plain `dna check` (no hook) never prints it
    write(root, 'package.json', JSON.stringify({ dependencies: { '@calibrate-ds/dna': '0.0.1' } }))
    const plain = runDna(root, ['check', '--only=lint'])
    expect(!(plain.stdout + plain.stderr).includes('package.json pins'), '5: outside the hook, dna check does not print it')
  }
}

// the pin reader itself
const sat = [['0.2.31', '0.2.31', true], ['0.2.31', '0.2.30', false], ['^0.2.30', '0.2.31', true], ['^0.2.30', '0.3.0', false], ['^0.2.30', '0.2.29', false], ['~0.2.30', '0.2.31', true], ['~0.2.30', '0.3.0', false], ['^1.2.3', '1.9.0', true], ['^1.2.3', '2.0.0', false], ['=0.2.31', '0.2.31', true], ['latest', '0.2.31', null], ['workspace:*', '0.2.31', null], ['>=0.2.0', '0.2.31', null], ['file:../dna', '0.2.31', null]]
for (const [spec, running, want] of sat) expect(satisfiesPin(spec, running) === want, `5: satisfiesPin(${spec}, ${running}) is ${want}`)
{
  const root = mk('dna-hs-pinunit-')
  expect(hookVersionNotice(root, '0.2.31') === null, '5: no package.json: no notice')
  write(root, 'package.json', '{ not json')
  expect(hookVersionNotice(root, '0.2.31') === null, '5: a package.json that is not JSON: no notice, no throw')
  write(root, 'package.json', JSON.stringify({ dependencies: { '@calibrate-ds/dna': 'latest' } }))
  expect(hookVersionNotice(root, '0.2.31') === null, '5: a tag cannot be compared: no notice')
}

for (const d of tmps) fs.rmSync(d, { recursive: true, force: true })
console.log(failures ? `\n${failures} failure(s)\n` : '\nall hook-safety checks passed\n')
process.exit(failures ? 1 : 0)
