#!/usr/bin/env node
/**
 * Issue #461 — a package's hook line pasted by hand after dna's whole-file hook at the top of a
 * monorepo. Through the REAL git binary, with REAL commits, in real scratch repositories:
 *   1. a package install over its pasted line, after dna's EXACT whole-file body: present (exit 0)
 *      with the risk named; --force (or a yes) turns both into blocks in one write — byte for byte
 *      what a fresh #418 install writes; the package's check runs on every commit after every top
 *      install (this dna, 0.2.27, 0.2.26), none of which drops it;
 *   2. the replaced line is named by its line in the ORIGINAL file (another --config);
 *   3. a body that is not exactly dna's: every byte kept, #418's ⚠, no conversion; a top install
 *      then refuses (--force or not) and names the package's line;
 *   4. a top install over an exact body with the package's line pasted after it (what 0.2.27 left):
 *      the (.) block, never the whole file; the package's check still runs; 0.2.27 and 0.2.26 at
 *      the top afterwards refuse or keep, never drop;
 *   5. a top install over a body that is not exactly dna's, with a package's BLOCK after it: refused,
 *      the team's lines and the block kept;
 *   6. byte identity with dev (9d846483), apart from the #499 text, for a top install when the file holds no package line.
 * Older dna versions are read with `git archive` when this checkout has their commits.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync, execFileSync } from 'node:child_process'
import { runStart, runHookInstall, hookContent, hookLine, hookBlock } from '../core/index.mjs'
import { legacyHookContent, legacyHookLine } from '../core/hook.mjs'
import { setEngine } from '../core/engine.mjs'
// #694: learned is the default engine now; this test is about the old engine's behaviour, so it pins it
setEngine('old')
import { pinOldConfig } from './fixtures/old-engine.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const BIN = path.join(__dirname, '../bin/dna.mjs')

// Issue #543 (u) — the sections below are independent (each builds its own scratch repositories) and
// together took about 65 s run one after another, most of it real `git commit`s through the hook.
// With no argument this file starts PARTS as child processes at once and reports them together
// (wall time = the slowest part); `--parts=1,2` runs just those sections, which is what each child
// does. Every section is in exactly one part, so nothing is left out.
const PARTS = ['1,2', '4,5', '3,7', '8,6']
const partsArg = process.argv.find((a) => a.startsWith('--parts='))
if (!partsArg) {
  const { spawn } = await import('node:child_process')
  // Review of #543 — what the parts share with `npm test`'s runner (scripts/run-checks.mjs):
  //  - the children are NOT detached: they and everything they start stay in this process's group,
  //    so the runner's watchdog (one per script: this whole file) kills them all — no orphan;
  //  - a part passes only when it exits 0 AND its last line is its pass line (#280: a quiet death
  //    with exit 0 is not a pass);
  //  - each part's output is held and printed as one block, so a hang would show nothing: at
  //    NOTE_AT (three quarters of the runner's limit) every part still running is named, with its
  //    output so far, BEFORE the runner kills the group. Nothing is killed here.
  const limit = Number(process.env.DNA_CHECK_TIMEOUT_MS) > 0 ? Number(process.env.DNA_CHECK_TIMEOUT_MS) : 120_000
  const NOTE_AT = Math.round(limit * 0.75)
  const PASS = 'all pasted-hook-line checks passed'
  const t0 = Date.now()
  const running = new Map()
  const results = await Promise.all(PARTS.map((parts) => new Promise((resolve) => {
    const rec = { out: '' }
    running.set(parts, rec)
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), `--parts=${parts}`], { stdio: ['ignore', 'pipe', 'pipe'] })
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8') // a ✓ split across two chunks stays whole
    child.stdout.on('data', (d) => { rec.out += d }); child.stderr.on('data', (d) => { rec.out += d })
    child.on('error', (e) => { running.delete(parts); resolve({ parts, code: 1, out: `could not start: ${e.message}\n` }) })
    child.on('close', (code, signal) => { running.delete(parts); resolve({ parts, code, signal, out: rec.out, ms: Date.now() - t0 }) })
  })).concat(new Promise((resolve) => {
    const note = setTimeout(() => {
      for (const [parts, rec] of running) {
        console.log(`\n⏱ sections ${parts} still running after ${Math.round(NOTE_AT / 1000)} s — the runner's watchdog stops this whole file at ${Math.round(limit / 1000)} s; their output so far:`)
        process.stdout.write(rec.out.split('\n').slice(-15).map((l) => `    ${l}`).join('\n') + '\n')
      }
    }, NOTE_AT)
    note.unref()
    resolve(null)
  })))
  let bad = 0
  for (const r of results) {
    if (!r) continue
    const lines = r.out.trimEnd().split('\n')
    const passed = r.code === 0 && lines[lines.length - 1] === PASS
    console.log(`\n── sections ${r.parts}${r.ms != null ? ` (${(r.ms / 1000).toFixed(1)} s)` : ''} ──`)
    process.stdout.write(passed ? `${lines.slice(0, -1).join('\n')}\n` : r.out)
    if (!passed) {
      bad++
      console.log(`  ✗ sections ${r.parts} failed (${r.signal ? `killed by ${r.signal}` : `exit ${r.code}`}${r.code === 0 ? ', but its last line is not its pass line' : ''})`)
    }
  }
  console.log(bad ? `\n${bad} part(s) failed\n` : `\n${PASS}\n`)
  process.exit(bad ? 1 : 0)
}
const WANT = new Set(partsArg.slice('--parts='.length).split(','))
const want = (n) => WANT.has(String(n))

let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg.split('\n')[0].slice(0, 300)}`) }
console.log('\npasted-hook-line (issue #461) — a package\'s pasted line after dna\'s whole-file hook is never dropped')

const tmps = []
const mk = (prefix) => { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix))); tmps.push(d); return d }
const emptyGlobal = path.join(mk('dna-ph-gitcfg-'), 'gitconfig')
fs.writeFileSync(emptyGlobal, '')
process.env.GIT_CONFIG_GLOBAL = emptyGlobal
process.env.GIT_CONFIG_NOSYSTEM = '1'

const GITC = ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false']
const git = (cwd, args) => execFileSync('git', [...GITC, ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
const head = (cwd) => git(cwd, ['rev-parse', 'HEAD']).trim()
const tryCommit = (cwd, msg) => { const before = head(cwd); const c = spawnSync('git', [...GITC, 'commit', '-q', '-m', msg], { cwd, encoding: 'utf8' }); return { code: c.status, landed: head(cwd) !== before, out: c.stdout + c.stderr } }
const runBin = (bin, cwd, args) => { const r = spawnSync(process.execPath, [bin, ...args], { cwd, encoding: 'utf8' }); return { code: r.status, stdout: r.stdout, stderr: r.stderr } }
const runDna = (cwd, args) => runBin(BIN, cwd, args)
const write = (root, rel, text) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), text) }
const read = (p) => fs.readFileSync(p, 'utf8')
const WIN = process.platform === 'win32'
const quiet = async (fn) => { const orig = console.log; console.log = () => {}; try { return await fn() } finally { console.log = orig } }
const OK = '.a{padding:8px}\n'
const OFF = (cls) => `.${cls}{padding:13px}\n` // off the 4px grid: an off-grid-spacing error
const q = (s) => `'${s.replace(/'/g, `'\\''`)}'`
const above = (rel) => `PATH="${rel.split('/').map((_, i) => `$PWD/${'../'.repeat(i + 1)}node_modules/.bin`).join(':')}:$PATH" && ` // #687: the directories above the package
const pkgLine = (rel, cfg = '') => `(cd ${q(rel)} && unset GIT_DIR GIT_WORK_TREE && ${above(rel)}if [ -x ./node_modules/.bin/dna ]; then DNA_HOOK=1 DNA_HOOK_SIMILAR=1 ./node_modules/.bin/dna check --only=lint,cn${cfg} || exit 1; elif command -v dna >/dev/null 2>&1; then DNA_HOOK=1 DNA_HOOK_SIMILAR=1 dna check --only=lint,cn${cfg} || exit 1; else echo "dna: not installed (run npm install) — commit not checked" >&2; fi) || exit 1`
const pkgBlock = (rel, cfg = '') => hookBlock(undefined, { label: rel, line: pkgLine(rel, cfg) })
const topBlock = (cp) => hookBlock(cp, { label: '.', line: hookLine(cp) })
const TOP = "dna's block for the top of the repository (.)"
const hookOf = (cwd) => JSON.parse(runDna(cwd, ['doctor', '--json']).stdout).checks.find((c) => c.id === 'hook')
const localDna = (dir) => { write(dir, 'node_modules/.bin/dna', `#!/bin/sh\nexec "${process.execPath}" "${BIN}" "$@"\n`); fs.chmodSync(path.join(dir, 'node_modules/.bin/dna'), 0o755) }

/** A repository whose top is a dna project and whose packages are dna projects too. */
async function monorepo(prefix, packages = ['pkg/web']) {
  const root = mk(prefix)
  git(root, ['init', '-q']); git(root, ['config', 'maintenance.auto', 'false']); git(root, ['config', 'gc.auto', '0'])
  write(root, '.gitignore', 'node_modules\n')
  write(root, 'src/top.css', OK) // generic-ok: test fixture path, the top's own source
  await quiet(() => runStart({ root, yes: true })); pinOldConfig(root) // #694: the hook runs dna with no flag
  write(root, 'ds-lint.config.json', JSON.stringify({ engine: 'old', includePaths: ['src'] }))
  localDna(root)
  for (const rel of packages) {
    const pkg = path.join(root, ...rel.split('/'))
    write(pkg, 'src/a.css', OK) // generic-ok: test fixture path, this package's DEFAULT_CONFIG.includePaths
    await quiet(() => runStart({ root: pkg, yes: true })); pinOldConfig(pkg) // #694: the hook runs dna with no flag
    localDna(pkg)
  }
  git(root, ['add', '-A']); git(root, ['commit', '-q', '-m', 'base'])
  return { root, hook: path.join(root, '.git', 'hooks', 'pre-commit'), pkg: (rel) => path.join(root, ...rel.split('/')) }
}

// REAL commits through the hook: a violation in the package, and at the top, is refused; a clean one lands
let n = 0
function checksRun(m, label, { top = true } = {}) {
  const web = m.pkg('pkg/web')
  const f = `src/v${++n}.css` // generic-ok: test fixture path
  write(web, f, OFF(`v${n}`)); git(m.root, ['add', '-A'])
  const bad = tryCommit(m.root, 'violation in pkg/web')
  expect(bad.code !== 0 && !bad.landed && /off-grid-spacing/.test(bad.out), `${label}: a real commit with a violation in pkg/web is refused — the package's check runs (exit ${bad.code})`)
  git(m.root, ['reset', '-q', '--hard']); fs.rmSync(path.join(web, f), { force: true })
  if (top) {
    write(m.root, f, OFF(`t${n}`)); git(m.root, ['add', '-A'])
    const tb = tryCommit(m.root, 'violation at the top')
    expect(tb.code !== 0 && !tb.landed, `${label}: …a violation at the top is refused too (exit ${tb.code})`)
    git(m.root, ['reset', '-q', '--hard']); fs.rmSync(path.join(m.root, f), { force: true })
  }
  write(m.root, `notes-${n}.txt`, 'x\n'); git(m.root, ['add', '-A'])
  const good = tryCommit(m.root, 'clean')
  expect(good.code === 0 && good.landed, `${label}: …a clean commit goes through (exit ${good.code}: ${good.out.slice(0, 200)})`)
}

// an older dna, read from git at `ref` (`git archive`), its dependencies the ones beside this package
const repoTop = spawnSync('git', ['rev-parse', '--show-toplevel'], { cwd: __dirname, encoding: 'utf8' }).stdout.trim()
const deps = path.join(__dirname, '../node_modules')
function dnaAt(ref) {
  if (spawnSync('git', ['cat-file', '-e', `${ref}^{commit}`], { cwd: __dirname }).status !== 0) return { why: `commit ${ref} is not in this checkout (a shallow clone)` }
  if (!fs.existsSync(deps)) return { why: 'no node_modules beside the package' }
  const dir = mk('dna-ph-old-')
  const tar = spawnSync('git', ['archive', ref, 'packages/dna'], { cwd: repoTop, maxBuffer: 1 << 28 })
  spawnSync('tar', ['-x', '-f', '-', '-C', dir], { input: tar.stdout })
  const bin = path.join(dir, 'packages/dna/bin/dna.mjs')
  if (!fs.existsSync(bin)) return { why: `git archive ${ref} could not be extracted` }
  fs.symlinkSync(deps, path.join(dir, 'packages/dna/node_modules'))
  return { bin }
}
const V26 = 'b581fae6', V27 = '19250625', DEV = '9d846483'
const skipped = { why: 'not needed by the sections of this part' }
const old26 = want(1) || want(4) ? dnaAt(V26) : skipped, old27 = want(1) || want(4) || want(7) ? dnaAt(V27) : skipped, dev = want(6) ? dnaAt(DEV) : skipped
for (const [ref, o, used] of [[V26, old26, want(1) || want(4)], [V27, old27, want(1) || want(4) || want(7)], [DEV, dev, want(6)]]) if (used && !o.bin) console.log(`  - dna at ${ref} not run: ${o.why}`)

// what a fresh #418 install writes: dna's whole-file hook at the top, then the package's install --force
let fresh = null

try {
// the fresh install's bytes, for sections 2 and 8 (section 1 also asserts them)
if (!WIN && (want(2) || want(8)) && !want(1)) {
  const f = await monorepo('dna-ph-fresh-')
  runDna(f.root, ['hook', 'install'])
  runDna(f.pkg('pkg/web'), ['hook', 'install', '--force'])
  fresh = read(f.hook)
}
// ── 1. the package's install over its own pasted line, after dna's exact body ───────────────
if (!WIN && want(1)) {
  const f = await monorepo('dna-ph-fresh-')
  runDna(f.root, ['hook', 'install'])
  runDna(f.pkg('pkg/web'), ['hook', 'install', '--force'])
  fresh = read(f.hook)
  expect(fresh === `#!/bin/sh\n${topBlock()}${pkgBlock('pkg/web')}`, '1: (the fresh #418 install: the (.) block, then the package\'s block)')

  const m = await monorepo('dna-ph-pkg-')
  const web = m.pkg('pkg/web')
  expect(runDna(m.root, ['hook', 'install']).code === 0 && read(m.hook) === hookContent(), '1: the top install writes dna\'s whole file')
  const pasted = `${hookContent()}${pkgLine('pkg/web')}\n`
  fs.writeFileSync(m.hook, pasted)
  checksRun(m, '1: the line pasted by hand')
  // doctor in the package agrees with the install: warn (the check runs), the same risk, the converting fix
  const d1 = hookOf(web)
  const risk1 = `${m.hook} starts with dna's whole-file hook (lines 1–12), and dna's line for this project (pkg/web) was pasted after it (line 13): the file still carries dna's whole-file marker (line 2: \`# installed by \`dna hook install\`\`), so an older dna's \`dna hook install\` at the top would replace the whole file and drop that line.`
  expect(d1.status === 'warn' && d1.detail.includes(risk1) && d1.detail.includes('current (no --config)') && d1.fix.startsWith('dna hook install --force (run here) — turns dna\'s hook body into'), `1: doctor in the package: warn, the install's risk sentence, fix \`dna hook install --force (run here)\` (got ${d1.status}: ${d1.detail} / ${d1.fix})`)
  expect(runDna(web, ['hook', 'install']).stderr.includes(`⚠ ${risk1} Run \`dna hook install --force\` here`), '1: …the install\'s ⚠ is that same sentence')
  const p0 = runDna(web, ['hook', 'install'])
  expect(p0.code === 0 && read(m.hook) === pasted && p0.stdout.includes("already has dna's line for this project (pkg/web), line 13"), `1: without --force (no terminal): present, nothing written (got ${p0.code}: ${p0.stdout}${p0.stderr})`)
  expect(p0.stderr.includes('⚠ ') && p0.stderr.includes('starts with dna\'s whole-file hook (lines 1–12), and dna\'s line for this project (pkg/web) was pasted after it (line 13)') && p0.stderr.includes('(line 2: `# installed by `dna hook install``)') && p0.stderr.includes('would replace the whole file and drop that line') && p0.stderr.includes('Run `dna hook install --force` here'), `1: …and the risk is named, with the command that removes it (got ${p0.stderr})`)
  // a terminal: the change is shown and asked; no writes nothing
  const asked = []
  const noOut = [], noErr = []
  const no = await quiet(() => runHookInstall({ root: web, ask: async (qq) => { asked.push(qq); return 'n' }, log: (l) => noOut.push(l), error: (l) => noErr.push(l) }))
  expect(no === 0 && asked.length === 1 && read(m.hook) === pasted, `1: a terminal is asked; a no writes nothing and, as without --force, exits 0: the line is present and runs (got ${no}, asked ${asked.length})`)
  expect(noOut.some((l) => l.includes("already has dna's line for this project (pkg/web), line 13")) && noErr.some((l) => l.startsWith('⚠ ') && l.includes('was pasted after it (line 13)') && l.includes('Run `dna hook install --force` here to have dna turn both into blocks')) && !noErr.some((l) => l.includes('not a yes') || l.includes('add these lines yourself')), `1: …it says what the run without --force says: present, the ⚠ with what removes the risk — no hand fix that would add a second copy (got ${JSON.stringify([...noOut, ...noErr])})`)
  const yes = await quiet(() => runHookInstall({ root: web, ask: async () => 'y', log: () => {}, error: () => {} }))
  expect(yes === 0 && read(m.hook) === fresh, `1: …yes converts both, byte for byte the fresh install (got ${yes}: ${JSON.stringify(read(m.hook))})`)
  fs.writeFileSync(m.hook, pasted)
  const p1 = runDna(web, ['hook', 'install', '--force'])
  expect(p1.code === 0 && read(m.hook) === fresh, `1: --force: the body becomes the (.) block and the pasted line the package's block — exactly what a fresh #418 install writes (got ${p1.code}: ${JSON.stringify(read(m.hook))})`)
  expect(p1.stdout.includes(`dna's line for this project (pkg/web) in ${m.hook} (line 13) replaced by dna's block for this project (pkg/web), lines 5–7`) && p1.stdout.includes(`(lines 1–12) became ${TOP}, lines 2–4`), `1: …the output names both changes, the line by its place in the original file (got ${p1.stdout})`)
  checksRun(m, '1: after the conversion')
  const d1b = hookOf(web)
  expect(d1b.status === 'ok' && d1b.fix === null, `1: …after the conversion doctor in the package says ok (got ${d1b.status}: ${d1b.detail})`)
  const again = runDna(web, ['hook', 'install', '--force'])
  expect(again.code === 0 && read(m.hook) === fresh && again.stdout.includes('already has'), '1: …a re-run is a fixed point')
  for (const [who, bin, args] of [['this dna', BIN, []], ['this dna', BIN, ['--force']], ['0.2.27', old27.bin, []], ['0.2.27', old27.bin, ['--force']], ['0.2.26', old26.bin, []]]) {
    if (!bin) continue
    const r = runBin(bin, m.root, ['hook', 'install', ...args])
    expect(read(m.hook) === fresh, `1: ${who}'s top install${args.length ? ' --force' : ''} after the conversion keeps the file (exit ${r.code}: ${r.stdout}${r.stderr})`)
    if (who === '0.2.26') expect(r.code === 1 && r.stderr.includes("wasn't installed by `dna hook install` — refusing to overwrite it"), '1: …0.2.26 refuses it')
    checksRun(m, `1: after ${who}'s top install${args.length ? ' --force' : ''}`)
  }
}

// ── 2. line numbers of the original file ─────────────────────────────────────────────────────
if (!WIN && want(2)) {
  const m = await monorepo('dna-ph-lines-')
  const web = m.pkg('pkg/web')
  fs.writeFileSync(m.hook, `${hookContent()}${pkgLine('pkg/web', " --config='old.json'")}\n`, { mode: 0o755 })
  const r = runDna(web, ['hook', 'install', '--force'])
  expect(r.code === 0 && read(m.hook) === fresh, `2: a pasted line with another --config after the exact body: converted, the fresh install's bytes (got ${JSON.stringify(read(m.hook))})`)
  expect(r.stdout.includes('(line 13) replaced by') && !r.stdout.includes('(line 5) replaced by'), `2: …the replaced line is named by its line in the original file, 10, not 5 (got ${r.stdout})`)
  checksRun(m, '2')
}

// ── 3. a body that is not exactly dna's: kept, ⚠, no conversion; the top then refuses ─────────
if (!WIN && want(3)) {
  const m = await monorepo('dna-ph-edited-')
  const web = m.pkg('pkg/web')
  const body = hookContent().split('\n')
  const edited = [...body.slice(0, 3), 'export MY_TEAM_VAR=1', ...body.slice(3, -1), pkgLine('pkg/web'), ''].join('\n')
  fs.writeFileSync(m.hook, edited, { mode: 0o755 })
  for (const args of [[], ['--force']]) {
    const r = runDna(web, ['hook', 'install', ...args])
    expect(r.code === 0 && read(m.hook) === edited && r.stdout.includes("already has dna's line for this project (pkg/web), line 14") && r.stderr.includes('⚠ ') && r.stderr.includes('it is not byte for byte the hook dna writes') && r.stderr.includes("dna's line for this project (pkg/web) on line 14 included") && r.stderr.includes('To remove that risk, replace line 2 with'), `3: package install${args.length ? ' --force' : ''}: every byte kept, not converted, #418's ⚠ (got ${r.code}: ${r.stdout}${r.stderr})`)
  }
  for (const [who, bin, args] of [['this dna', BIN, []], ['this dna', BIN, ['--force']], ['this dna', BIN, ['--config=ds-lint.config.json']]]) {
    const r = runBin(bin, m.root, ['hook', 'install', ...args])
    expect(r.code === 1 && read(m.hook) === edited && r.stderr.includes('which is not byte for byte the hook dna writes') && r.stderr.includes("holds dna's line for pkg/web (line 14)") && r.stderr.includes('--force or not — nothing written') && r.stderr.includes('replace line 2 (`# installed by `dna hook install``) with'), `3: ${who}'s top install ${args.join(' ')}: refused, the package's line named, every byte kept (got ${r.code}: ${r.stdout}${r.stderr})`)
  }
  const d3p = hookOf(web)
  const ins3 = runDna(web, ['hook', 'install']).stderr
  const risk3 = /⚠ (.*included\.) To remove that risk, (.*)\.\n/.exec(ins3)
  expect(!!risk3 && d3p.status === 'warn' && d3p.detail.includes(risk3[1]) && d3p.fix === `${risk3[2]} — an edit by hand: dna does not rewrite lines it did not write`, `3: doctor in the package agrees with the install's ⚠: warn, the same risk sentence, the same edit by hand as its fix (got ${d3p.status}: ${d3p.detail} / ${d3p.fix} — install: ${ins3})`)
  const d3 = hookOf(m.root)
  expect(d3.status === 'warn' && d3.detail.includes('is not byte for byte the hook dna writes') && d3.fix.startsWith('replace line 2 (') && d3.fix.includes('an edit by hand') && d3.detail.includes("holds dna's line for pkg/web (line 14)"), `3: doctor at the top agrees: warn, the fix the same edit by hand, not \`dna hook install\` (got ${d3.status}: ${d3.detail} / ${d3.fix})`)
  checksRun(m, '3: after the refused top installs')
  // follow the refusal's edit: the top's install then keeps the block as its own
  const r = runDna(m.root, ['hook', 'install'])
  const edit = /replace line (\d+) \(`[^`]*`[^)]*\) with `([^`]*)` and add `([^`]*)` as a new line right after dna's check line \(`[^`]*`, line (\d+)\)/.exec(r.stderr)
  if (!edit) expect(false, `3: the refusal gives an edit to follow (got ${r.stderr})`)
  else {
    const ls = read(m.hook).split('\n')
    ls.splice(Number(edit[4]), 0, edit[3])
    ls[Number(edit[1]) - 1] = edit[2]
    fs.writeFileSync(m.hook, ls.join('\n'))
    const w = runDna(m.root, ['hook', 'install'])
    expect(w.code === 0 && read(m.hook) === ls.join('\n') && w.stdout.includes(`already has ${TOP}`), `3: …after that edit the top's install reports its block, nothing written (got ${w.code}: ${w.stdout}${w.stderr})`)
    checksRun(m, '3: after the edit')
  }
}

// ── 4. a top install over the exact body with the package's line pasted after it ─────────────
if (!WIN && want(4)) {
  const m = await monorepo('dna-ph-top-')
  const pasted = `${hookContent()}${pkgLine('pkg/web')}\n`
  const want = `#!/bin/sh\n${topBlock()}${pkgLine('pkg/web')}\n`
  // older dna first: 0.2.27 and 0.2.26 replace the whole file here (the bug), so only this dna is run on it
  fs.writeFileSync(m.hook, pasted, { mode: 0o755 })
  const d4 = hookOf(m.root)
  expect(d4.status === 'warn' && d4.fix.startsWith('dna hook install — replaces it with') && d4.detail.includes("holds dna's line for pkg/web (line 13)") && d4.detail.startsWith("dna's whole-file hook in .git/hooks/pre-commit (lines 1–12), exact (no --config), with dna's line for pkg/web pasted after it (line 13); an older dna's `dna hook install` at the top would replace the whole file and drop that line") && !d4.detail.includes('outdated'), `4: doctor at the top: the fix is \`dna hook install\`, which keeps the package's line (got ${d4.status}: ${d4.detail} / ${d4.fix})`)
  const r = runDna(m.root, ['hook', 'install'])
  expect(r.code === 0 && read(m.hook) === want && r.stdout.includes(`dna's hook body in .git/hooks/pre-commit (lines 1–12) replaced by ${TOP}, lines 2–4`) && r.stdout.includes("holds dna's line for pkg/web (line 5)"), `4: this dna's top install writes the (.) block, the pasted line kept (got ${r.code}: ${JSON.stringify(read(m.hook))} / ${r.stdout}${r.stderr})`)
  checksRun(m, '4: after this dna\'s top install')
  for (const [who, bin, args] of [['this dna', BIN, []], ['this dna', BIN, ['--force']], ['0.2.27', old27.bin, []], ['0.2.27', old27.bin, ['--force']], ['0.2.26', old26.bin, []]]) {
    if (!bin) continue
    const o = runBin(bin, m.root, ['hook', 'install', ...args])
    expect(read(m.hook) === want && (who !== '0.2.26' || (o.code === 1 && o.stderr.includes('refusing to overwrite it'))), `4: ${who}'s top install${args.length ? ' --force' : ''} afterwards keeps the package's line (exit ${o.code}: ${o.stdout}${o.stderr})`)
    checksRun(m, `4: after ${who}'s top install${args.length ? ' --force' : ''}`)
  }
  fs.writeFileSync(m.hook, pasted, { mode: 0o755 })
  const f = runDna(m.root, ['hook', 'install', '--force'])
  expect(f.code === 0 && read(m.hook) === want, `4: --force: the same, never the whole file (got ${JSON.stringify(read(m.hook))})`)
  fs.writeFileSync(m.hook, pasted, { mode: 0o755 })
  const c = runDna(m.root, ['hook', 'install', '--config=ds-lint.config.json'])
  expect(c.code === 0 && read(m.hook) === `#!/bin/sh\n${topBlock('ds-lint.config.json')}${pkgLine('pkg/web')}\n`, `4: another --config: the (.) block with it, the pasted line kept (got ${JSON.stringify(read(m.hook))})`)
  checksRun(m, '4: after another --config')
  // a hook of the team's own holding the pasted line: refused without --force, --force appends the (.) block
  const own = `#!/bin/sh\necho team\n${pkgLine('pkg/web')}\n`
  fs.writeFileSync(m.hook, own, { mode: 0o755 })
  const o0 = runDna(m.root, ['hook', 'install'])
  expect(o0.code === 1 && read(m.hook) === own && o0.stderr.includes("holds dna's line for pkg/web (line 3)"), `4: the team's own hook with the pasted line: nothing written without --force (got ${o0.code}: ${o0.stderr})`)
  const o1 = runDna(m.root, ['hook', 'install', '--force'])
  expect(o1.code === 0 && read(m.hook) === `${own}${topBlock()}`, `4: …--force appends the (.) block and keeps the file, never replaces it (got ${JSON.stringify(read(m.hook))})`)
  checksRun(m, '4: the team\'s hook')
}

// ── 5. a body that is not exactly dna's with a package's block after it: the top refuses ──────
if (!WIN && want(5)) {
  const m = await monorepo('dna-ph-block-')
  const body = hookContent().split('\n')
  const edited = [...body.slice(0, 3), 'export MY_TEAM_VAR=1', ...body.slice(3)].join('\n') + pkgBlock('pkg/web')
  fs.writeFileSync(m.hook, edited, { mode: 0o755 })
  for (const args of [[], ['--force']]) {
    const r = runDna(m.root, ['hook', 'install', ...args])
    expect(r.code === 1 && read(m.hook) === edited && r.stderr.includes("holds dna's blocks for pkg/web") && r.stderr.includes('which is not byte for byte the hook dna writes'), `5: top install${args.length ? ' --force' : ''}: refused, the team's line and the package's block kept (got ${r.code}: ${r.stdout}${r.stderr})`)
  }
  checksRun(m, '5')
}

// ── 7. a body that is not exactly dna's, the package's line pasted: doctor warns as install does ─
if (!WIN && want(7)) {
  const body = hookContent().split('\n')
  const cases = [
    ['a team line after `fi`', [...body.slice(0, 11), 'echo team', ...body.slice(11, -1), pkgLine('pkg/web'), ''].join('\n'), 14],
    ['the line pasted inside the body', [...body.slice(0, 3), pkgLine('pkg/web'), ...body.slice(3)].join('\n'), 4],
  ]
  for (const [what, text, at] of cases) {
    const m = await monorepo('dna-ph-warn-')
    const web = m.pkg('pkg/web')
    fs.writeFileSync(m.hook, text, { mode: 0o755 })
    const ins = runDna(web, ['hook', 'install'])
    const w = /⚠ (.*included\.) To remove that risk, (.*)\.\n/.exec(ins.stderr)
    const d = hookOf(web)
    expect(ins.code === 0 && read(m.hook) === text && !!w && w[1].includes(`dna's line for this project (pkg/web) on line ${at} included`), `7: ${what}: install says present, keeps every byte, prints the ⚠ (got ${ins.code}: ${ins.stderr})`)
    expect(!!w && d.status === 'warn' && d.detail.includes(w[1]) && d.fix === `${w[2]} — an edit by hand: dna does not rewrite lines it did not write`, `7: ${what}: doctor in the package says warn, with the install's sentence and edit (got ${d.status}: ${d.detail} / ${d.fix})`)
    checksRun(m, `7: ${what}`)
    // the risk is real: 0.2.27's top install replaces the whole file, and the package's check is gone
    if (old27.bin) {
      runBin(old27.bin, m.root, ['hook', 'install'])
      write(web, 'src/z.css', OFF('z')); git(m.root, ['add', '-A']) // generic-ok: test fixture path
      const gone = tryCommit(m.root, 'violation in pkg/web after 0.2.27')
      expect(read(m.hook) === legacyHookContent() && gone.landed, `7: ${what}: …the risk is real — after 0.2.27's top install a violation in pkg/web is committed (landed ${gone.landed})`)
    }
  }
}

// ── 8. #416's first form of the package's line, pasted after dna's exact body ─────────────────
if (!WIN && want(8)) {
  const m = await monorepo('dna-ph-oldform-')
  const web = m.pkg('pkg/web')
  const oldLine = pkgLine('pkg/web').replace(` && unset GIT_DIR GIT_WORK_TREE && ${above('pkg/web')}`, ' && ')
  const text = `${hookContent()}${oldLine}\n`
  fs.writeFileSync(m.hook, text, { mode: 0o755 })
  checksRun(m, '8: #416\'s first form pasted')
  const dp = hookOf(web), dt = hookOf(m.root)
  expect(dp.status === 'warn' && dp.detail.includes('is outdated (no --config) — the line is in an older form') && dp.detail.includes('was pasted after it (line 13)') && dp.fix.startsWith('dna hook install --force (run here) — turns dna\'s hook body into'), `8: doctor in the package: the older form is outdated, the fix --force (got ${dp.status}: ${dp.detail} / ${dp.fix})`)
  expect(dt.status === 'warn' && dt.detail.includes("with dna's line for pkg/web pasted after it (line 13)"), `8: doctor at the top reads the same line (got ${dt.status}: ${dt.detail})`)
  const n0 = runDna(web, ['hook', 'install'])
  expect(n0.code === 1 && read(m.hook) === text && n0.stderr.includes('(line 13) is not the one dna would write now') && n0.stderr.includes(`also becomes ${TOP}`), `8: package install without --force: names the older line, nothing written (got ${n0.code}: ${n0.stderr})`)
  const f = runDna(web, ['hook', 'install', '--force'])
  const checks = (s) => s.split('check --only=lint,cn').length - 1
  expect(f.code === 0 && read(m.hook) === fresh && checks(read(m.hook)) === checks(fresh) && f.stdout.includes('(line 13) replaced by'), `8: --force replaces the older line by the block and converts the body: one check per directory, the fresh install's bytes (got ${JSON.stringify(read(m.hook))})`)
  expect(hookOf(web).status === 'ok' && hookOf(m.root).status === 'ok', '8: …doctor ok on both sides')
  checksRun(m, '8: after --force')
}

// ── 6. byte identity with dev when the file holds no package line ────────────────────────────
if (!WIN && want(6) && dev.bin) {
  const body = hookContent().split('\n')
  const cases = [
    ['no file', null],
    ['dna\'s file', hookContent()],
    ['dna\'s file, another --config', hookContent('x.json')],
    ['dna\'s file, edited', [...body.slice(0, 3), 'echo team', ...body.slice(3)].join('\n')],
    ['a foreign file', '#!/bin/sh\necho mine\n'],
    ['a foreign file with dna\'s line', `#!/bin/sh\n${hookLine()}\n`],
    ['a line like a package\'s, not dna\'s', `${hookContent()}(cd 'pkg/web' && make lint) || exit 1\n`],
  ]
  // #499 changed the text dna writes (the missing-dna branch, DNA_HOOK=1), one note line on a write, the
  // backup line and the refusal's wording. "Dev's bytes" therefore means: dev's input is the legacy form
  // of the case, and this dna's output is read back to the legacy form before comparing — everything
  // else (which file is written, its mode, the exit code, every other line) must be identical.
  const CPS = [undefined, 'x.json', 'ds-lint.config.json']
  const toLegacy = (t) => {
    if (t == null) return t
    let o = t
    for (const cp of CPS) o = o.split(hookContent(cp)).join(legacyHookContent(cp))
    for (const cp of CPS) o = o.split(hookLine(cp)).join(legacyHookLine(cp))
    return o
  }
  const dropNew = (t) => t.split('\n').filter((l) => !l.startsWith('  When dna is not installed, a commit goes through') && !l.startsWith('  previous hook backed up → ') && !l.startsWith('✓ pre-merge-commit hook installed → ')).join('\n') // #662: the merge hook
    .replace('(the original is first copied to `pre-commit.dna-backup-<timestamp>` beside it, and the path of the copy printed).', '(the original will be lost — back it up first if you need it).')
  for (const [what, text] of cases) {
    for (const args of [[], ['--force'], ['--config=ds-lint.config.json']]) {
      const out = {}
      for (const [who, bin] of [['dev', dev.bin], ['this', BIN]]) {
        const m = await monorepo('dna-ph-same-', [])
        if (text != null) fs.writeFileSync(m.hook, who === 'dev' ? toLegacy(text) : text, { mode: 0o755 })
        const r = runBin(bin, m.root, ['hook', 'install', ...args])
        const fix = (t) => (who === 'this' ? toLegacy(dropNew(t)).split(' with similar (DNA_HOOK_SIMILAR=1)').join('') : t) // #662: the similar step
        out[who] = { code: r.code, stdout: fix(r.stdout.split(m.root).join('<root>')), stderr: fix(r.stderr.split(m.root).join('<root>')), file: fs.existsSync(m.hook) ? fix(read(m.hook)) : null, mode: fs.existsSync(m.hook) ? fs.statSync(m.hook).mode : null }
      }
      expect(JSON.stringify(out.dev) === JSON.stringify(out.this), `6: ${what}, top install ${args.join(' ') || '(no flag)'}: the file, its mode, the output and the exit code are dev's byte for byte${JSON.stringify(out.dev) === JSON.stringify(out.this) ? '' : ` (dev ${JSON.stringify(out.dev)} / this ${JSON.stringify(out.this)})`}`)
    }
  }
}
} finally {
  for (const d of tmps) fs.rmSync(d, { recursive: true, force: true })
}

console.log(failures ? `\n${failures} failure(s)\n` : '\nall pasted-hook-line checks passed\n')
process.exit(failures ? 1 : 0)
