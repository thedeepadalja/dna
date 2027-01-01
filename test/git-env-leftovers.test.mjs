#!/usr/bin/env node
/**
 * Issue #429 — #402 review leftovers.
 *
 *   1. `identityTracking` under GIT_GLOB_PATHSPECS / GIT_ICASE_PATHSPECS (and the other two)
 *      gives the same answer as without them: tracked, untracked, ignored by a named rule.
 *   2. Diff-mode `dna check` (the `--unified=0` diff) and `dna similar` (the `--name-only -z`
 *      diff), and the untracked listing, under the same variables: the same output as without.
 *   3. An `unscannedStyles.acknowledge` path with an unclosed `[` or a `\` at the end is named as
 *      a pattern dna cannot read (#402's words), never as an entry whose file is gone.
 *   4. A branch ref holding garbage: staleness is "not checked", with what to fix — never a
 *      silent ✓; a repository with no commit yet stays silent.
 *   5. `dna_check`'s `stalenessNotChecked` comes with `stalenessNotCheckedFix`, the fix
 *      `dna doctor`'s identity line gives.
 *   6. `stalenessNotCounted` names each distinct entry once.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execSync, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { runLint, stalenessNotCounted, stalenessNotCountedLine, stalenessNotCheckedFix, loadConfig } from '../core/index.mjs'
import { identityTracking } from '../core/lint.mjs'
import { readUnscannedStyles } from '../core/unscanned.mjs'
import { checkToolGroup } from '../mcp/tools/check-tools.mjs'
import { runRendered } from '../render/rendered.mjs'
import { plantPuppeteerStub } from './fixtures/puppeteer-stub.mjs'
import { setEngine } from '../core/engine.mjs'
// #694: learned is the default engine now; this test is about the old engine's behaviour, so it pins it
setEngine('old')
import { oldEngine } from './fixtures/old-engine.mjs'

let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
const DNA_BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'dna.mjs')

async function quietly(fn) { const orig = console.log; console.log = () => {}; try { return await fn() } finally { console.log = orig } }
const git = (cmd, cwd) => execSync(cmd, { cwd, stdio: 'pipe' })
const mk = (tag) => fs.mkdtempSync(path.join(os.tmpdir(), `dna-429-${tag}-`))
const write = (root, rel, text) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), text) }
const VARS = ['GIT_GLOB_PATHSPECS', 'GIT_ICASE_PATHSPECS', 'GIT_LITERAL_PATHSPECS', 'GIT_NOGLOB_PATHSPECS']
const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !VARS.includes(k)))
const dna = (cwd, args, env = clean) => {
  const r = spawnSync(process.execPath, [DNA_BIN, ...oldEngine(args)], { cwd, encoding: 'utf8', env, maxBuffer: 1 << 26 })
  return { code: r.status, stdout: r.stdout, stderr: r.stderr, all: r.stdout + r.stderr }
}
const setConfig = (root, edit) => {
  const file = path.join(root, 'ds-lint.config.json')
  const cfg = JSON.parse(fs.readFileSync(file, 'utf8'))
  edit(cfg)
  fs.writeFileSync(file, JSON.stringify(cfg, null, 2))
}
// `fn` with `name=1` in this process's environment, restored after
const withVar = (name, fn) => {
  const had = Object.prototype.hasOwnProperty.call(process.env, name)
  const was = process.env[name]
  process.env[name] = '1'
  try { return fn() } finally { if (had) process.env[name] = was; else delete process.env[name] }
}
for (const v of VARS) delete process.env[v]

// a token file, a checked stylesheet, the identity and starter config committed
function repo(tag) {
  const root = mk(tag)
  git('git init -q && git config maintenance.auto false && git config gc.auto 0', root)
  git('git config user.email a@b && git config user.name a', root)
  write(root, 'styles/tokens.css', ':root{--ink:#111111}\n')
  write(root, 'src/a.css', '.a{color: var(--ink); padding:8px}\n') // generic-ok: test fixture path
  const s = dna(root, ['start', '--yes'])
  if (s.code !== 0) throw new Error(`dna start failed in the fixture: ${s.all}`)
  git('git add -A && git commit -qm one', root)
  return root
}
const stalenessLine = (text) => text.split('\n').map((l) => l.trim()).find((l) => /staleness/.test(l)) ?? ''
const identityCheck = (root, env) => JSON.parse(dna(root, ['doctor', '--json'], env).stdout).checks.find((x) => x.id === 'identity')

console.log('\ngit-env-leftovers — #429: GIT_*_PATHSPECS, unreadable acknowledge paths, a broken branch ref, staleness payloads')

// ── 1. identityTracking: the same answer with and without each variable ────────────────────
{
  const tracked = repo('tracked')
  const untracked = mk('untracked')
  git('git init -q && git config maintenance.auto false && git config gc.auto 0', untracked)
  write(untracked, '.dna/identity.yaml', 'palette: {}\n')
  const ignored = mk('ignored')
  git('git init -q && git config maintenance.auto false && git config gc.auto 0', ignored)
  write(ignored, '.dna/identity.yaml', 'palette: {}\n')
  write(ignored, '.gitignore', 'node_modules\n.dna/\n')
  const cases = [['tracked', tracked], ['untracked', untracked], ['ignored', ignored]]
  const base = Object.fromEntries(cases.map(([k, root]) => [k, JSON.stringify(identityTracking(root))]))
  expect(base.tracked === 'null' && /is untracked — add it/.test(base.untracked) && /"ignoredBy":\{"source":".gitignore","line":2,"pattern":".dna\/"\}/.test(base.ignored), `without the variables: tracked silent, untracked and ignored named (${JSON.stringify(base)})`)
  for (const v of VARS) {
    for (const [k, root] of cases) {
      const got = JSON.stringify(withVar(v, () => identityTracking(root)))
      expect(got === base[k], `${v}=1: identityTracking of the ${k} identity is the same (${got})`)
    }
    const line = (root, env) => JSON.parse(dna(root, ['doctor', '--json'], env).stdout).checks.find((x) => x.id === 'identity-tracked')
    const a = JSON.stringify(line(ignored, clean))
    const b = JSON.stringify(line(ignored, { ...clean, [v]: '1' }))
    expect(a === b && !/could not ask git/.test(b), `${v}=1: dna doctor's identity-tracked line is the same (${b})`)
  }
}

// ── 2. diff mode: the same output with and without each variable ───────────────────────────
{
  const root = repo('diff')
  setConfig(root, (c) => { c.inventory = { ...(c.inventory ?? {}), dirs: ['src'] } }) // generic-ok: test fixture path
  git('git add -A && git commit -qm config', root)
  write(root, 'src/a.css', '.a{color: #123456; padding:13px}\n') // generic-ok: test fixture path — a tracked change
  write(root, 'src/b.css', '.b{margin:7px}\n') // generic-ok: test fixture path — an untracked file
  write(root, 'src/Card.jsx', 'export const Card = () => <div style={{ padding: 13 }}>x</div>\n') // generic-ok: test fixture path
  // warm: the first run records trust decisions, the runs compared below record none
  dna(root, ['check', '--base=HEAD', '--only=lint'])
  dna(root, ['similar', '--base=HEAD'])
  const check = dna(root, ['check', '--base=HEAD', '--only=lint'])
  const similar = dna(root, ['similar', '--base=HEAD'])
  expect(check.code === 1 && /src\/a\.css:1/.test(check.stdout) && /src\/b\.css:1/.test(check.stdout) && !/git diff failed|git ls-files failed/.test(check.all), `without the variables: dna check reads the tracked change and the untracked file (exit ${check.code})`)
  expect(!/git diff failed|git ls-files failed/.test(similar.all), `without the variables: dna similar reads the diff (exit ${similar.code}; ${similar.stderr.trim()})`)
  for (const v of VARS) {
    const env = { ...clean, [v]: '1' }
    const c = dna(root, ['check', '--base=HEAD', '--only=lint'], env)
    expect(c.code === check.code && c.stdout === check.stdout && c.stderr === check.stderr, `${v}=1: diff-mode dna check prints the same, exit the same (exit ${c.code}; ${JSON.stringify(c.stderr.trim() || c.stdout.split('\n').find((l) => /✗/.test(l)))})`)
    const s = dna(root, ['similar', '--base=HEAD'], env)
    expect(s.code === similar.code && s.stdout === similar.stdout && s.stderr === similar.stderr, `${v}=1: diff-mode dna similar (--name-only) prints the same (exit ${s.code}; ${JSON.stringify(s.stderr.trim())})`)
  }
}

// ── 2b. dna hook install into a core.hooksPath directory (check-ignore -q) ─────────────────
{
  const install = (env) => {
    const root = mk('hookspath')
    git('git init -q && git config maintenance.auto false && git config gc.auto 0 && git config core.hooksPath .githooks', root)
    const r = dna(root, ['hook', 'install', '--force'], env)
    const hook = path.join(root, '.githooks', 'pre-commit')
    return { code: r.code, all: r.all.split(root).join('<root>'), hook: fs.existsSync(hook) ? fs.readFileSync(hook, 'utf8') : null }
  }
  const base = install(clean)
  expect(base.code === 0 && base.hook !== null && !/could not ask git/.test(base.all), `without the variables: dna hook install --force writes .githooks/pre-commit (exit ${base.code})`)
  for (const v of VARS) {
    const got = install({ ...clean, [v]: '1' })
    expect(got.code === base.code && got.all === base.all && got.hook === base.hook, `${v}=1: dna hook install into core.hooksPath gives the same result (exit ${got.code}; ${JSON.stringify(got.all.split('\n')[0])})`)
  }
}

// ── 2c. check:rendered's diff gate (git's own pathspec reading, for `scopePaths` globs) ────
{
  const removeStub = plantPuppeteerStub('launch() is not reached in this test')
  try {
    const root = repo('rendered')
    write(root, 'app/pages/home.tsx', 'export default () => null\n')
    fs.writeFileSync(path.join(root, 'check-rendered.config.json'), JSON.stringify({ scopePaths: ['app/**/*.tsx'], port: 1, routes: [{ path: '/' }] }))
    git('git add -A && git commit -qm rendered', root)
    write(root, 'app/pages/home.tsx', 'export default () => 1\n')
    const gate = async () => { const r = await quietly(() => runRendered({ root })); return r.reason }
    const base = await gate()
    expect(base !== 'no-changes', `without the variables: a changed app/pages/home.tsx passes the scopePaths glob (reason ${base})`)
    for (const v of VARS) {
      const got = process.env[v] = '1'
      let reason
      try { reason = await gate() } finally { delete process.env[v] }
      expect(got && reason === base, `${v}=1: check:rendered's diff gate gives the same answer (reason ${reason})`)
    }
  } finally { removeStub() }
}

// ── 3. an acknowledge path dna cannot read is named as such ────────────────────────────────
{
  const fix = 'write "path" as a file or a glob relative to the project root (no leading "/", no NUL character, every "[" closed by a "]", no "\\" at the end)'
  for (const [label, p, why] of [['an unclosed "["', 'public/[p.html', 'unclosed "["'], ['a "\\" at the end', 'public/p\\', 'a "\\" at the end']]) {
    const u = readUnscannedStyles({ unscannedStyles: { acknowledge: [{ path: p, reason: 'off the system' }, { path: 'emails/*', reason: 'mail' }] } })
    const want = `"unscannedStyles.acknowledge[0]" (${JSON.stringify(p)}) is not a pattern dna reads (${why}) — it acknowledges nothing; ${fix}`
    expect(JSON.stringify(u.problems) === JSON.stringify([want]) && JSON.stringify(u.acknowledge) === JSON.stringify([{ path: 'emails/*', reason: 'mail' }]), `${label}: readUnscannedStyles names it, the other entry still acknowledges (${JSON.stringify(u.problems)})`)
    // dna doctor: one named row, no "the file is gone"
    const root = repo(`ack-${why.replace(/\W+/g, '')}`)
    write(root, 'public/index.html', '<div style="color:#ff0000;padding:13px">x</div>\n')
    setConfig(root, (c) => { c.unscannedStyles = { acknowledge: [{ path: p, reason: 'off the system' }] } })
    const d = JSON.parse(dna(root, ['doctor', '--json']).stdout).checks.find((x) => x.id === 'unscanned-styles')
    const problems = d?.unscannedStyles?.problems ?? []
    expect(d?.status === 'warn' && JSON.stringify(problems) === JSON.stringify([want]) && !/the file is gone/.test(JSON.stringify(d)), `${label}: dna doctor's unscanned-styles line names it, never "the file is gone" (${d?.status}: ${JSON.stringify(problems)})`)
    const text = dna(root, ['doctor']).stdout.replace(/\s+/g, ' ') // the row is wrapped
    expect(text.includes(`is not a pattern dna reads (${why}) — it acknowledges nothing`) && !/the file is gone/.test(text), `${label}: dna doctor (text) prints it`)
  }
  // no reason AND a path dna cannot read: both are named, so adding the reason is not all it needs
  {
    const both = readUnscannedStyles({ unscannedStyles: { acknowledge: [{ path: 'public/[p.html' }, { path: 'ok.html' }] } })
    const want = [
      '"unscannedStyles.acknowledge[0]" ("public/[p.html") has no reason — it acknowledges nothing, and the files stay listed; add "reason"',
      `"unscannedStyles.acknowledge[0]" ("public/[p.html") is not a pattern dna reads (unclosed "[") — it acknowledges nothing; ${fix}`,
      '"unscannedStyles.acknowledge[1]" ("ok.html") has no reason — it acknowledges nothing, and the files stay listed; add "reason"',
    ]
    expect(JSON.stringify(both.problems) === JSON.stringify(want) && both.acknowledge.length === 0, `no reason and an unclosed "[": both named; a readable path with no reason only the reason (${JSON.stringify(both.problems)})`)
  }
  // a path dna reads is unchanged: a stale one still gets the stale sentence
  const u = readUnscannedStyles({ unscannedStyles: { acknowledge: [{ path: 'public/[ab].html', reason: 'r' }] } })
  expect(u.problems.length === 0 && u.acknowledge.length === 1, 'a closed "[" is a pattern dna reads, acknowledged as before')
}

// ── 4. a broken branch ref: not checked, with a fix; no commit yet stays silent ────────────
const FIX = 'dna counts staleness with git: fix what git reports (running git status in the project shows most such problems in full), then run'
{
  const root = repo('broken-ref')
  write(root, 'src/a.css', '.a{color: var(--ink); padding:12px}\n') // generic-ok: test fixture path
  git('git commit -qam two', root)
  const ref = execSync('git symbolic-ref HEAD', { cwd: root, encoding: 'utf8' }).trim()
  const refFile = path.join(root, '.git', ...ref.split('/'))
  const healthy = dna(root, ['check', '--audit', '--only=lint']).stdout
  fs.writeFileSync(refFile, 'garbage\n')
  const c = dna(root, ['check', '--audit', '--only=lint'])
  const line = stalenessLine(c.stdout)
  expect(/ℹ identity: 1 commit\(s\) have touched checked source since; its declared values match the code — nothing to refresh/.test(healthy) && /^⚠ identity staleness not checked — git \w+ failed: .+; /.test(line) && line.endsWith(`${FIX} dna again`), `dna check says staleness was not checked, why, and what to fix (${line || 'no line'})`)
  const id = identityCheck(root)
  expect(id.status === 'unknown' && /^present; staleness not checked — git \w+ failed: /.test(id.detail) && id.fix === `${FIX} \`dna doctor\` again`, `dna doctor's identity line is unknown, with the fix (${id.status}: ${id.detail} | ${id.fix})`)
  const text = dna(root, ['doctor']).stdout
  expect(!/✓ identity:/.test(text) && /• identity: present; staleness not checked — /.test(text), 'no ✓ on the text identity line')

  // 5. dna_check: stalenessNotChecked comes with the fix doctor gives
  const ret = await quietly(() => runLint({ root, audit: true }))
  const tools = {}
  checkToolGroup.register({ tool: (name, _d, _s, h) => { tools[name] = h } }, async () => ({ root }))
  const payload = JSON.parse((await quietly(() => tools.dna_check({ cwd: root }))).content[0].text)
  const want = id.fix.replace('run `dna doctor` again', 'run dna again')
  expect(ret.stalenessNotChecked && ret.stalenessNotCheckedFix === want, `runLint: stalenessNotCheckedFix is doctor's fix (${ret.stalenessNotCheckedFix})`)
  expect(payload.stalenessNotChecked === ret.stalenessNotChecked && payload.stalenessNotCheckedFix === want && line.endsWith(`; ${want}`), `dna_check: stalenessNotChecked with stalenessNotCheckedFix, the fix dna check and dna doctor give (${payload.stalenessNotCheckedFix})`)
}
{
  // a branch ref naming a commit that is not there: not checked too
  const root = repo('missing-object')
  write(root, 'src/a.css', '.a{color: var(--ink); padding:12px}\n') // generic-ok: test fixture path
  git('git commit -qam two', root)
  const ref = execSync('git symbolic-ref HEAD', { cwd: root, encoding: 'utf8' }).trim()
  fs.writeFileSync(path.join(root, '.git', ...ref.split('/')), `${'0123456789'.repeat(4)}\n`)
  const line = stalenessLine(dna(root, ['check', '--audit', '--only=lint']).stdout)
  expect(/^⚠ identity staleness not checked — git \w+ failed: /.test(line), `a branch ref naming a missing commit: not checked (${line || 'no line'})`)
}
{
  // no commit yet: git's answer is "nothing to count" — silent, as before
  const fresh = mk('unborn')
  git('git init -q && git config maintenance.auto false && git config gc.auto 0', fresh)
  write(fresh, 'styles/tokens.css', ':root{--ink:#111111}\n')
  write(fresh, 'src/a.css', '.a{color: var(--ink); padding:8px}\n') // generic-ok: test fixture path
  dna(fresh, ['start', '--yes'])
  const c = dna(fresh, ['check', '--audit', '--only=lint'])
  const id = identityCheck(fresh)
  const ret = await quietly(() => runLint({ root: fresh, audit: true }))
  expect(!/staleness/.test(c.stdout) && id.status === 'ok' && id.detail === 'present' && !('stalenessNotChecked' in ret) && !('stalenessNotCheckedFix' in ret), `no commit yet: no staleness line, identity ok, no stalenessNotChecked (${id.status}: ${id.detail})`)
  // and one on a branch other than the default, from a package below the top
  const deep = mk('unborn-sub')
  git('git init -q && git config maintenance.auto false && git config gc.auto 0 && git symbolic-ref HEAD refs/heads/feature/x', deep)
  write(deep, 'pkg/web/styles/tokens.css', ':root{--ink:#111111}\n')
  write(deep, 'pkg/web/src/a.css', '.a{color: var(--ink); padding:8px}\n') // generic-ok: test fixture path
  const pkg = path.join(deep, 'pkg/web')
  dna(pkg, ['start', '--yes'])
  const s = dna(pkg, ['check', '--audit', '--only=lint'])
  expect(!/staleness/.test(s.stdout), `no commit yet, on refs/heads/feature/x, below the top: silent (${stalenessLine(s.stdout) || 'no line'})`)
}

{
  // #429 review — a directory at the ref path (an orphan branch whose name is a directory of
  // refs) holds no ref: no commit yet, silent as before
  const root = repo('orphan-dir')
  git('git checkout -q --orphan feature', root)
  fs.mkdirSync(path.join(root, '.git', 'refs', 'heads', 'feature'), { recursive: true })
  const c = dna(root, ['check', '--audit', '--only=lint'])
  const id = identityCheck(root)
  expect(!/staleness/.test(c.stdout) && id.status === 'ok' && id.detail === 'present', `an orphan branch with a directory at its ref path: silent, as before (${stalenessLine(c.stdout) || 'no line'}; ${id.status}: ${id.detail})`)
}
// #429 review — a broken PACKED ref: `symbolic-ref` answers, so `show-ref` / `for-each-ref` are
// what tell it from no commit yet. The identity is untracked (so the counting `git log` is the
// first call to fail), with two commits, then `git pack-refs --all`.
for (const [label, hash, gitSays] of [
  ['a packed ref naming a missing commit', 'ab'.repeat(20), 'show-ref: bad ref'],
  ['a packed-refs line git cannot read', 'ab'.repeat(40), 'for-each-ref: unexpected line'],
]) {
  const root = mk('packed')
  git('git init -q && git config maintenance.auto false && git config gc.auto 0 && git config user.email a@b && git config user.name a', root)
  fs.appendFileSync(path.join(root, '.git', 'info', 'exclude'), '\n.dna/identity.yaml\n')
  write(root, 'styles/tokens.css', ':root{--ink:#111111}\n')
  write(root, 'src/a.css', '.a{color: var(--ink); padding:8px}\n') // generic-ok: test fixture path
  dna(root, ['start', '--yes'])
  git('git add -A && git commit -qm one', root)
  write(root, 'src/a.css', '.a{color: var(--ink); padding:12px}\n') // generic-ok: test fixture path
  git('git commit -qam two && git pack-refs --all', root)
  const ref = execSync('git symbolic-ref HEAD', { cwd: root, encoding: 'utf8' }).trim()
  const packed = path.join(root, '.git', 'packed-refs')
  const text = fs.readFileSync(packed, 'utf8')
  const edited = text.split('\n').map((l) => (l.endsWith(` ${ref}`) ? `${hash} ${ref}` : l)).join('\n')
  fs.writeFileSync(packed, edited)
  const line = stalenessLine(dna(root, ['check', '--audit', '--only=lint']).stdout)
  const id = identityCheck(root)
  expect(edited !== text && !fs.existsSync(path.join(root, '.git', ...ref.split('/'))) && /^⚠ identity staleness not checked — git \w+ failed: /.test(line) && line.endsWith(`${FIX} dna again`) && id.status !== 'ok', `${label} (${gitSays}): not checked, never silent (${line || 'no line'}; doctor ${id.status})`)
}
if (process.platform !== 'win32') {
  // #429 review — the ref-file fallback, for a git whose `symbolic-ref` does not read the ref it
  // points to (today's git fails there on a garbage loose ref): a fake git answers it
  const root = repo('fallback')
  write(root, 'src/a.css', '.a{color: var(--ink); padding:12px}\n') // generic-ok: test fixture path
  git('git commit -qam two', root)
  const ref = execSync('git symbolic-ref HEAD', { cwd: root, encoding: 'utf8' }).trim()
  fs.writeFileSync(path.join(root, '.git', ...ref.split('/')), 'garbage\n')
  const realGit = execSync('command -v git', { encoding: 'utf8', shell: '/bin/sh' }).trim()
  const bin = mk('symref-git')
  fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\nfor a in "$@"; do if [ "$a" = "symbolic-ref" ]; then echo "${ref}"; exit 0; fi; done\nexec "${realGit}" "$@"\n`, { mode: 0o755 })
  const line = stalenessLine(dna(root, ['check', '--audit', '--only=lint'], { ...clean, PATH: bin + path.delimiter + process.env.PATH }).stdout)
  expect(/^⚠ identity staleness not checked — git \w+ failed: /.test(line), `a garbage loose ref past symbolic-ref: the ref file is a regular file, so not checked (${line || 'no line'})`)
}

// ── 5. the fix text: one for doctor and dna_check, also for a timeout ──────────────────────
{
  const timeout = { notChecked: true, reason: 'git did not answer within 5 ms (git log)', message: 'identity staleness not checked — git did not answer within 5 ms (git log)' }
  expect(stalenessNotCheckedFix(timeout, '`dna doctor`') === 'run `dna doctor` again; if it happens again, check what is slowing git (a lock, fsmonitor, a network mount) or, for an output-limit failure, how much history follows the commit that recorded the identity', 'a timeout: doctor\'s fix, word for word')
  expect(stalenessNotCheckedFix(timeout).startsWith('run dna again; if it happens again, check what is slowing git'), 'a timeout: dna_check\'s fix names dna')
}

{
  // #429 review — dna_check's description names the three staleness fields
  const descriptions = {}
  checkToolGroup.register({ tool: (name, d) => { descriptions[name] = d } }, async () => ({}))
  const d = String(descriptions.dna_check ?? '')
  expect(['"stalenessNotChecked"', '"stalenessNotCheckedFix"', '"stalenessNotCounted"'].every((f) => d.includes(f)), 'the dna_check description names stalenessNotChecked, stalenessNotCheckedFix and stalenessNotCounted')
}

// ── 6. stalenessNotCounted: each distinct entry once ───────────────────────────────────────
{
  const root = repo('dupes')
  setConfig(root, (c) => { c.tokenSources = ['styles/[ab.css', 42, 42, 'styles/[ab.css', '../x/*.css', '../x/*.css', 'styles/*.css'] })
  const cfg = loadConfig(root)
  const list = stalenessNotCounted(root, cfg)
  expect(JSON.stringify(list.map((x) => x.pattern)) === JSON.stringify(['styles/[ab.css', 42, '../x/*.css']), `stalenessNotCounted names each distinct entry once (${JSON.stringify(list)})`)
  const line = stalenessNotCountedLine(list)
  const c = dna(root, ['check', '--audit', '--only=lint'])
  expect(c.stdout.includes(`⚠ ${line}`) && (c.stdout.match(/tokenSources 42 \(/g) ?? []).length === 1, 'dna check\'s not-counted line names 42 once')
  const id = identityCheck(root)
  expect(JSON.stringify(id.stalenessNotCounted) === JSON.stringify(list), `dna doctor's stalenessNotCounted is the same list (${JSON.stringify(id.stalenessNotCounted)})`)
  const tools = {}
  checkToolGroup.register({ tool: (name, _d, _s, h) => { tools[name] = h } }, async () => ({ root }))
  const payload = JSON.parse((await quietly(() => tools.dna_check({ cwd: root }))).content[0].text)
  expect(JSON.stringify(payload.stalenessNotCounted) === JSON.stringify(list), `dna_check's stalenessNotCounted is the same list (${JSON.stringify(payload.stalenessNotCounted)})`)
}

console.log(failures ? `\n${failures} failure(s)\n` : '\nall passed\n')
process.exit(failures ? 1 : 0)
