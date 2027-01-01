#!/usr/bin/env node
/**
 * Issue #402 — a `tokenSources` entry dna cannot read, and a git that cannot answer the
 * staleness question.
 *
 *   1. An entry that is not a string (`42`), holds a NUL character, or has a file-name part
 *      dna cannot turn into a regular expression (`styles/[ab.css`, an unclosed `[`) is named
 *      once by `dna start`, `dna check` and `dna doctor` (`scan-paths`), with no stack trace;
 *      the other entries are still read, and the entry is listed as not counted for staleness.
 *      Every reader of `tokenSources` asks the one check (`tokenSourceEntryProblem`):
 *      `expandGlobs`, `globMatches`, `tokenSourcePathspecProblem`, `startSourceFiles`.
 *   2. A staleness git call that fails (not a timeout or the output limit) is `notChecked` with
 *      git's reason — `dna check`'s line, `dna doctor`'s identity line (`unknown`, never ✓) and
 *      `dna_check`'s `stalenessNotChecked` — and says what to fix. No `.git` stays silent
 *      (#160), and so does a repository with no commit yet (git's answer: nothing to count).
 *   3. The earlier staleness calls run without the GIT_*_PATHSPECS variables too, so each of
 *      the four gives the same count as none.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execSync, execFileSync, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { runLint, stalenessNotCountedLine } from '../core/index.mjs'
import { expandGlobs, globMatches, tokenSourcePathspecProblem, tokenSourceEntryProblem, TOKEN_SOURCE_ENTRY_FIX, TOKEN_SOURCE_OUTSIDE_FIX } from '../core/model.mjs'
import { startSourceFiles } from '../core/start-sources.mjs'
import { checkToolGroup } from '../mcp/tools/check-tools.mjs'
import { fullCall } from './mcp-full-document.mjs'

let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
const DNA_BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'dna.mjs')
const POSIX = process.platform !== 'win32'

async function quietly(fn) { const orig = console.log; console.log = () => {}; try { return await fn() } finally { console.log = orig } }
const git = (cmd, cwd) => execSync(cmd, { cwd, stdio: 'pipe' })
const mk = (tag) => fs.mkdtempSync(path.join(os.tmpdir(), `dna-402-${tag}-`))
const write = (root, rel, text) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), text) }
const dna = (cwd, args, env = process.env) => {
  const r = spawnSync(process.execPath, [DNA_BIN, ...args], { cwd, encoding: 'utf8', env, maxBuffer: 1 << 26 })
  return { code: r.status, stdout: r.stdout, stderr: r.stderr, all: r.stdout + r.stderr }
}
const setTokenSources = (root, list) => {
  const file = path.join(root, 'ds-lint.config.json')
  const cfg = JSON.parse(fs.readFileSync(file, 'utf8'))
  cfg.tokenSources = list
  fs.writeFileSync(file, JSON.stringify(cfg, null, 2))
}
const STACK = /\n\s+at .+:\d+:\d+\)?\n|TypeError|SyntaxError|Invalid regular expression/
const staleCount = (text) => Number(/(\d+) commit\(s\) have touched/.exec(text)?.[1] ?? 0)

// The issue's repository: a token file, a checked stylesheet, the identity and starter config
// committed, then one commit to checked source.
function repo(tag) {
  const root = mk(tag)
  git('git init -q && git config maintenance.auto false && git config gc.auto 0', root)
  git('git config user.email a@b && git config user.name a', root)
  write(root, 'styles/tokens.css', ':root{--ink:#111111}\n')
  write(root, 'src/a.css', '.a{color: var(--ink); padding:8px}\n') // generic-ok: test fixture path
  const s = dna(root, ['start', '--yes'])
  if (s.code !== 0) throw new Error(`dna start failed in the fixture: ${s.all}`)
  git('git add -A && git commit -qm one', root)
  write(root, 'src/a.css', '.a{color: var(--ink); padding:12px}\n') // generic-ok: test fixture path
  git('git commit -qam two', root)
  return root
}

console.log('\ntoken-source-entries — #402: unreadable tokenSources entries, git failures, pathspec variables')

// ── 1. the one entry check, asked by every reader ──────────────────────────────────────────
{
  const root = mk('readers')
  write(root, 'styles/tokens.css', ':root{--ink:#111111}\n')
  const good = 'styles/*.css'
  const bad = [42, 'styles/[ab.css', 'sty\0les/tokens.css', 'x/[a/b/..']
  for (const p of bad) {
    let threw = null
    let files = null
    try { files = expandGlobs([p, good], root).map((f) => path.relative(root, f)) } catch (e) { threw = e }
    expect(!threw && JSON.stringify(files) === JSON.stringify(['styles/tokens.css']), `expandGlobs skips ${JSON.stringify(p)} and reads the other entry (${threw?.message ?? JSON.stringify(files)})`)
    threw = null
    let m
    try { m = globMatches(p, 'styles/tokens.css') } catch (e) { threw = e }
    expect(!threw && m === false, `globMatches(${JSON.stringify(p)}) matches nothing, no throw (${threw?.message ?? m})`)
    threw = null
    let s
    try { s = [...startSourceFiles(root, { tokenSources: [p, good], includePaths: [] })] } catch (e) { threw = e }
    expect(!threw && JSON.stringify(s) === JSON.stringify(['styles/tokens.css']), `startSourceFiles skips ${JSON.stringify(p)}, reads the other entry (${threw?.message ?? JSON.stringify(s)})`)
  }
  const reasons = bad.map(tokenSourcePathspecProblem)
  expect(JSON.stringify(reasons) === JSON.stringify(['not a string', 'not a pattern dna reads: unclosed "["', 'not a pattern dna reads: a NUL character', 'not a pattern dna reads: unclosed "["']), `tokenSourcePathspecProblem names each (${JSON.stringify(reasons)})`)
  // a valid entry is untouched by the check
  const valid = ['styles/*.css', 'src/**/*.css', 'tailwind.config.*', 'a/[ab].css', 'a/b?.css', '', '../x/*.css'] // generic-ok: test fixture patterns
  expect(valid.every((p) => tokenSourceEntryProblem(p) === null), 'valid patterns (a closed "[", empty, outside) are not entries dna cannot read — #350 keeps their own reasons (#403: an absolute one is, test/staleness-agreement.test.mjs)')
}

// ── 2. start, check and doctor: one named line, no stack, the other entry still read ────────
for (const [label, entry, line] of [
  ['not a string', 42, '⚠ tokenSources 42 is not a string — not read'],
  ['an unclosed "["', 'styles/[ab.css', '⚠ tokenSources "styles/[ab.css" is not a pattern dna reads (unclosed "[") — not read'],
  ['a NUL character', 'sty\0les/tokens.css', '⚠ tokenSources "sty\\u0000les/tokens.css" is not a pattern dna reads (a NUL character) — not read'],
  ['a backslash at the end', 'styles/a\\', '⚠ tokenSources "styles/a\\\\" is not a pattern dna reads (a "\\" at the end) — not read'],
]) {
  const root = repo(`entry-${label.replace(/\W+/g, '')}`)
  setTokenSources(root, [entry, 'styles/*.css'])
  const reason = label === 'not a string' ? 'not a string' : `not a pattern dna reads: ${label === 'a NUL character' ? 'a NUL character' : label === 'a backslash at the end' ? 'a "\\" at the end' : 'unclosed "["'}`
  const uncounted = `not counted for staleness: tokenSources ${JSON.stringify(entry)} (${reason})`

  const check = dna(root, ['check', '--audit', '--only=lint'])
  const checkLines = check.stdout.split('\n').map((l) => l.trim())
  expect(!STACK.test(check.all) && (check.code === 0 || check.code === 1) && checkLines.filter((l) => l === line).length === 1, `${label}: dna check names the entry once, no stack trace (exit ${check.code}; ${JSON.stringify(checkLines.filter((l) => /tokenSources|Error/.test(l)))})`)
  expect(checkLines.some((l) => l.startsWith(`⚠ ${uncounted}`)), `${label}: dna check lists it as not counted for staleness`)
  expect(staleCount(check.stdout) === 1, `${label}: the commit to checked source still counts (${staleCount(check.stdout)})`)

  const doc = dna(root, ['doctor', '--json'])
  let checks = []
  try { checks = JSON.parse(doc.stdout).checks } catch { /* named below */ }
  const scan = checks.find((c) => c.id === 'scan-paths')
  const id = checks.find((c) => c.id === 'identity')
  expect(!STACK.test(doc.stderr) && scan?.status === 'warn' && JSON.stringify(scan.scanPathProblems) === JSON.stringify([line.slice(2)]) && /in "tokenSources", write each such entry as a string/.test(scan.fix) && !/includePaths/.test(scan.fix) && scan.fix.includes(TOKEN_SOURCE_ENTRY_FIX) && scan.fix.includes('every "[" closed by a "]", no "\\" at the end)'), `${label}: dna doctor's scan-paths line names it, with a tokenSources fix (${JSON.stringify(scan)})`)
  expect(id?.status === 'warn' && id.detail.includes(uncounted) && id.stalenessNotCounted?.length === 1 && staleCount(id.detail) === 1, `${label}: dna doctor's identity line lists it as not counted and still counts the commit (${id?.status}: ${id?.detail?.slice(0, 120)})`)
  const text = dna(root, ['doctor'])
  expect(text.stdout.split('\n').filter((l) => l.trim() === `⚠ scan-paths: ${line.slice(2)}`).length === 1 && !STACK.test(text.all), `${label}: dna doctor (text) prints the scan-paths line once`)

  // last: `--force` rewrites the identity (the counts above read it as committed)
  fs.rmSync(path.join(root, '.dna/identity.yaml'))
  const start = dna(root, ['start', '--yes'])
  expect(start.code === 0 && !STACK.test(start.all) && start.stdout.split('\n').filter((l) => l.trim() === line).length === 1, `${label}: dna start names the entry once, no stack trace (exit ${start.code}; ${JSON.stringify(start.all.split('\n').filter((l) => /tokenSources|Error/.test(l)))})`)
  const force = dna(root, ['start', '--force'])
  expect(force.code === 0 && !STACK.test(force.all) && force.stdout.split('\n').filter((l) => l.trim() === line).length === 1, `${label}: dna start --force names it once too (exit ${force.code})`)
  const identity = fs.readFileSync(path.join(root, '.dna/identity.yaml'), 'utf8')
  expect(/\bink\b/.test(identity) && /#111111/.test(identity), `${label}: the other token source is still read (--ink recorded)`)
}
{
  // the library and dna_check: pathWarnings carries the sentence
  const root = repo('entry-lib')
  setTokenSources(root, ['styles/[ab.css', 42, 42, 'styles/*.css'])
  const r = await quietly(() => runLint({ root, audit: true }))
  expect(JSON.stringify(r.pathWarnings) === JSON.stringify(['tokenSources "styles/[ab.css" is not a pattern dna reads (unclosed "[") — not read', 'tokenSources 42 is not a string — not read']), `runLint pathWarnings names each bad entry once (${JSON.stringify(r.pathWarnings)})`)
  const tools = {}
  checkToolGroup.register({ tool: (name, _d, _s, h) => { tools[name] = h } }, async () => ({ root }))
  const payload = JSON.parse((await quietly(() => fullCall(tools.dna_check)({ cwd: root }))).content[0].text)
  expect(JSON.stringify(payload.stalenessNotCounted?.map((x) => x.reason)) === JSON.stringify(['not a pattern dna reads: unclosed "["', 'not a string']) && payload.staleness?.commitsSinceExtraction === 1, `dna_check lists them in stalenessNotCounted, each once (#429), and still counts (${JSON.stringify(payload.stalenessNotCounted)})`)
}

// ── 3. GIT_*_PATHSPECS: the same count as without ─────────────────────────────────────────
{
  const root = repo('pathspec-env')
  // a second counted commit, to a token source outside includePaths (the `:(glob)` pathspec); it
  // declares nothing new (a comment), so the identity is not out of date (#664: that line would
  // take the place of the commit-count one this section reads)
  write(root, 'styles/tokens.css', '/* ink */\n:root{--ink:#111111}\n')
  git('git commit -qam three', root)
  const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_\w+_PATHSPECS$/.test(k)))
  const base = { check: staleCount(dna(root, ['check', '--audit', '--only=lint'], clean).stdout), doctor: staleCount(dna(root, ['doctor'], clean).stdout) }
  expect(base.check === 2 && base.doctor === 2, `without the variables both commits count (check ${base.check}, doctor ${base.doctor})`)
  for (const v of ['GIT_GLOB_PATHSPECS', 'GIT_ICASE_PATHSPECS', 'GIT_LITERAL_PATHSPECS', 'GIT_NOGLOB_PATHSPECS']) {
    const env = { ...clean, [v]: '1' }
    const c = dna(root, ['check', '--audit', '--only=lint'], env)
    const d = dna(root, ['doctor'], env)
    expect(staleCount(c.stdout) === 2 && staleCount(d.stdout) === 2 && !/staleness not checked/.test(c.stdout + d.stdout), `${v}=1: the same count (check ${staleCount(c.stdout)}, doctor ${staleCount(d.stdout)})`)
  }
  if (POSIX) {
    // every staleness call is run without the variables — also those today's git happens to
    // accept them on (`rev-parse --git-path`): a git that refuses any call that sees one
    const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim()
    const bin = mk('envgit')
    fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\nif [ -n "$GIT_GLOB_PATHSPECS" ]; then echo "fatal: GIT_GLOB_PATHSPECS reached git" >&2; exit 128; fi\nexec "${realGit}" "$@"\n`, { mode: 0o755 })
    const env = { ...clean, GIT_GLOB_PATHSPECS: '1', PATH: bin + path.delimiter + process.env.PATH }
    const c = dna(root, ['check', '--audit', '--only=lint'], env)
    expect(staleCount(c.stdout) === 2 && !/staleness not checked/.test(c.stdout), `no staleness git call sees GIT_GLOB_PATHSPECS (count ${staleCount(c.stdout)}; ${JSON.stringify(c.stdout.split('\n').filter((l) => /staleness not checked/.test(l)))})`)
  }
}

// ── 4. a git that fails: "not checked", with git's reason and what to fix; never ✓ ──────────
if (POSIX) {
  const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim()
  // a git that fails on the one call where `first` (and, when given, `second` right after it) appear
  const fakeGit = (first, second, act) => {
    const bin = mk('fakegit')
    fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\nprev=""\nfor a in "$@"; do\n  if [ "$prev" = "${first}" ] && [ "$a" = "${second}" ]; then ${act}; fi\n  if [ -z "${second}" ] && [ "$a" = "${first}" ]; then ${act}; fi\n  prev="$a"\ndone\nexec "${realGit}" "$@"\n`, { mode: 0o755 })
    return { ...process.env, PATH: bin + path.delimiter + process.env.PATH }
  }
  const root = repo('gitfail')
  const FIX = 'dna counts staleness with git: fix what git reports (running git status in the project shows most such problems in full), then run'
  for (const [label, first, second, call] of [
    ['the counting git log', '--name-only', '', 'log'],
    ["the identity's ls-files", 'ls-files', '--', 'ls-files'],
    ['the shallow probe', '--git-path', 'shallow', 'rev-parse'],
  ]) {
    const env = fakeGit(first, second, 'echo "fatal: bad object" >&2; exit 128')
    const reason = `git ${call} failed: fatal: bad object`
    const c = dna(root, ['check', '--audit', '--only=lint'], env)
    const line = c.stdout.split('\n').map((l) => l.trim()).find((l) => /staleness/.test(l)) ?? ''
    expect(line === `⚠ identity staleness not checked — ${reason}; ${FIX} dna again`, `${label} fails: dna check says staleness was not checked, why, and what to fix (${line || 'no line'})`)
    const id = JSON.parse(dna(root, ['doctor', '--json'], env).stdout).checks.find((x) => x.id === 'identity')
    expect(id.status === 'unknown' && id.detail === `present; staleness not checked — ${reason}` && id.fix === `${FIX} \`dna doctor\` again`, `${label} fails: dna doctor's identity line is unknown, never ✓, with the fix (${id.status}: ${id.detail} | ${id.fix})`)
    const text = dna(root, ['doctor'], env).stdout
    expect(!/✓ identity:/.test(text) && /• identity: present; staleness not checked — /.test(text), `${label} fails: no ✓ on the text identity line`)
  }
  {
    // dna_check's staleness payload, in this process
    const env = fakeGit('--name-only', '', 'echo "fatal: bad object" >&2; exit 128')
    const P = process.env.PATH
    process.env.PATH = env.PATH
    let payload, ret
    try {
      ret = await quietly(() => runLint({ root, audit: true }))
      const tools = {}
      checkToolGroup.register({ tool: (name, _d, _s, h) => { tools[name] = h } }, async () => ({ root }))
      payload = JSON.parse((await quietly(() => fullCall(tools.dna_check)({ cwd: root }))).content[0].text)
    } finally { process.env.PATH = P }
    expect(ret.staleness === null && ret.stalenessNotChecked === 'git log failed: fatal: bad object', `runLint: stalenessNotChecked carries git's reason (${ret.stalenessNotChecked})`)
    expect(!('staleness' in payload) && payload.stalenessNotChecked === 'git log failed: fatal: bad object', `dna_check: stalenessNotChecked, no staleness (${payload.stalenessNotChecked})`)
  }
  {
    // a repository another user owns: the fix is git's own safe.directory command
    const env = fakeGit('--name-only', '', `echo "fatal: detected dubious ownership in repository at '${root}'" >&2; exit 128`)
    const id = JSON.parse(dna(root, ['doctor', '--json'], env).stdout).checks.find((x) => x.id === 'identity')
    expect(id.status === 'unknown' && id.fix.includes(`git config --global --add safe.directory '${root}'`), `dubious ownership: the fix is the safe.directory command (${id.fix})`)
  }
  {
    // no .git at the root, and git fails to say whether a repository holds it (not "not a git
    // repository"): said, as the tracking line says it
    const pkg = mk('gitfail-place')
    write(pkg, 'styles/tokens.css', ':root{--ink:#111111}\n')
    write(pkg, 'src/a.css', '.a{color: var(--ink); padding:8px}\n') // generic-ok: test fixture path
    dna(pkg, ['start', '--yes'])
    const env = fakeGit('--show-toplevel', '', `echo "fatal: detected dubious ownership in repository at '${pkg}'" >&2; exit 128`)
    const line = dna(pkg, ['check', '--audit', '--only=lint'], env).stdout.split('\n').map((l) => l.trim()).find((l) => /staleness/.test(l)) ?? ''
    expect(line === `⚠ identity staleness not checked — git rev-parse failed: fatal: detected dubious ownership in repository at '${pkg}'; git refuses a repository another user owns: if you trust it, run \`git config --global --add safe.directory '${pkg}'\`, then run dna again`, `git failing to place the project: staleness not checked, with git's safe.directory fix (${line || 'no line'})`)
  }
  {
    // git missing beside a .git: said, not silent
    const bin = mk('nogitbin')
    fs.symlinkSync(process.execPath, path.join(bin, 'node'))
    const c = dna(root, ['check', '--audit', '--only=lint'], { ...process.env, PATH: bin })
    expect(c.stdout.includes('⚠ identity staleness not checked — git ls-files failed: git is not installed; install git (or put it on PATH), then run dna again'), `no git installed beside a .git: named (${JSON.stringify(c.stdout.split('\n').filter((l) => /staleness/.test(l)))})`)
  }
  {
    // #160 — no .git: silent, even with a failing git on PATH
    const bare = mk('nogit')
    write(bare, 'styles/tokens.css', ':root{--ink:#111111}\n')
    write(bare, 'src/a.css', '.a{color: var(--ink); padding:8px}\n') // generic-ok: test fixture path
    dna(bare, ['start', '--yes'])
    const env = fakeGit('--name-only', '', 'echo "fatal: bad object" >&2; exit 128')
    const c = dna(bare, ['check', '--audit', '--only=lint'], env)
    const id = JSON.parse(dna(bare, ['doctor', '--json'], env).stdout).checks.find((x) => x.id === 'identity')
    expect(!/staleness/.test(c.stdout) && id.status === 'ok' && id.detail === 'present', `#160 no .git: no staleness line, identity ok (${id.status}: ${id.detail})`)
  }
  {
    // a repository with no commit yet: git's answer is "nothing to count" — silent, as before
    const fresh = mk('unborn')
    git('git init -q && git config maintenance.auto false && git config gc.auto 0', fresh)
    write(fresh, 'styles/tokens.css', ':root{--ink:#111111}\n')
    write(fresh, 'src/a.css', '.a{color: var(--ink); padding:8px}\n') // generic-ok: test fixture path
    dna(fresh, ['start', '--yes'])
    const c = dna(fresh, ['check', '--audit', '--only=lint'])
    const id = JSON.parse(dna(fresh, ['doctor', '--json']).stdout).checks.find((x) => x.id === 'identity')
    expect(!/staleness/.test(c.stdout) && id.status === 'ok' && id.detail === 'present', `no commit yet: no staleness line, identity ok (${id.status}: ${id.detail})`)
  }
}

// ── 5. #402 review round 1 ────────────────────────────────────────────────────────────────
// 5a — the not-counted advice follows the kind of entry
{
  // #403 — the advice for a pattern outside the project is what clears the line (an absolute
  // one is now an entry dna cannot read, test/staleness-agreement.test.mjs)
  const OLD = TOKEN_SOURCE_OUTSIDE_FIX
  const out = stalenessNotCountedLine([{ pattern: '../x/*.css', reason: 'outside the project' }])
  expect(out === `not counted for staleness: tokenSources "../x/*.css" (outside the project) — a commit to it does not mark the identity stale; ${OLD}`, `a pattern outside the project gets the outside fix, word for word (${out})`)
  const bad = stalenessNotCountedLine([{ pattern: 42, reason: 'not a string' }, { pattern: 'a/[b.css', reason: 'not a pattern dna reads: unclosed "["' }])
  expect(bad.endsWith(`does not mark the identity stale; ${TOKEN_SOURCE_ENTRY_FIX}`) && !bad.includes(OLD), `entries dna cannot read get the tokenSources entry fix, not "inside the project" (${bad})`)
  const both = stalenessNotCountedLine([{ pattern: '../x/*.css', reason: 'outside the project' }, { pattern: 'a\0b', reason: 'not a pattern dna reads: a NUL character' }])
  expect(both.endsWith(`; ${OLD}; and for the ones dna cannot read, ${TOKEN_SOURCE_ENTRY_FIX}`), `both kinds: both fixes (${both})`)
  // doctor's identity line, nothing stale: its fix is the entry fix
  const root = mk('uncounted-fix')
  git('git init -q && git config maintenance.auto false && git config gc.auto 0 && git config user.email a@b && git config user.name a', root)
  write(root, 'styles/tokens.css', ':root{--ink:#111111}\n')
  write(root, 'src/a.css', '.a{color: var(--ink); padding:8px}\n') // generic-ok: test fixture path
  dna(root, ['start', '--yes'])
  git('git add -A && git commit -qm one', root)
  setTokenSources(root, [42, 'styles/*.css']) // not committed: no commit counts
  const id = JSON.parse(dna(root, ['doctor', '--json']).stdout).checks.find((x) => x.id === 'identity')
  expect(id.status === 'warn' && id.fix === TOKEN_SOURCE_ENTRY_FIX && /does not mark the identity stale; in "tokenSources", write each such entry/.test(id.detail), `doctor's not-counted identity line gives the entry fix (${id.status}: ${id.fix})`)
}
if (POSIX) {
  const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim()
  // 5b — #160 with no git installed and no `.git`: silent in check and doctor
  {
    const bare = mk('nogit-nobin')
    write(bare, 'styles/tokens.css', ':root{--ink:#111111}\n')
    write(bare, 'src/a.css', '.a{color: var(--ink); padding:8px}\n') // generic-ok: test fixture path
    dna(bare, ['start', '--yes'])
    const bin = mk('onlynode')
    fs.symlinkSync(process.execPath, path.join(bin, 'node'))
    const env = { ...process.env, PATH: bin }
    const c = dna(bare, ['check', '--audit', '--only=lint'], env)
    const d = dna(bare, ['doctor'], env)
    const id = JSON.parse(dna(bare, ['doctor', '--json'], env).stdout).checks.find((x) => x.id === 'identity')
    expect(!/staleness/.test(c.stdout + d.stdout) && /✓ identity: present\n/.test(d.stdout) && id.status === 'ok' && id.detail === 'present', `#160 no git and no .git: no staleness line in check or doctor (${JSON.stringify((c.stdout + d.stdout).split('\n').filter((l) => /staleness/.test(l)))})`)
  }
  // a real git refusing the repository (GIT_TEST_ASSUME_DIFFERENT_OWNER, git 2.35.2 and later)
  const owner = mk('owner')
  const ownerRoot = path.join(owner, "it's here")
  fs.mkdirSync(ownerRoot)
  git('git init -q && git config maintenance.auto false && git config gc.auto 0 && git config user.email a@b && git config user.name a', ownerRoot)
  write(ownerRoot, 'styles/tokens.css', ':root{--ink:#111111}\n')
  write(ownerRoot, 'src/a.css', '.a{color: var(--ink); padding:8px}\n') // generic-ok: test fixture path
  dna(ownerRoot, ['start', '--yes'])
  git('git add -A && git commit -qm one', ownerRoot)
  const refuses = (env) => spawnSync(realGit, ['ls-files'], { cwd: ownerRoot, encoding: 'utf8', env: { ...process.env, GIT_TEST_ASSUME_DIFFERENT_OWNER: '1', ...env } })
  if (refuses({ LC_ALL: 'C' }).status === 0) console.log('  - skipped: this git does not honour GIT_TEST_ASSUME_DIFFERENT_OWNER (older than 2.35.2)')
  else {
    const ownerEnv = { ...process.env, GIT_TEST_ASSUME_DIFFERENT_OWNER: '1' }
    // 5c — the safe.directory command is shell-quoted: the `'` in the name survives `sh`
    const fixCommand = (text) => /run `(git config --global --add safe\.directory .*)`, then run/.exec(text)?.[1] ?? ''
    const line = dna(ownerRoot, ['check', '--audit', '--only=lint'], ownerEnv).stdout.split('\n').find((l) => /staleness/.test(l)) ?? ''
    const cmd = fixCommand(line)
    const sh = cmd ? spawnSync('sh', ['-c', `for a in ${cmd.replace(/^git /, '')}; do printf '%s\\n' "$a"; done`], { encoding: 'utf8' }) : null
    const argv = sh?.status === 0 ? sh.stdout.split('\n').filter(Boolean) : [`sh: ${sh?.stderr?.trim()}`]
    const real = fs.realpathSync(ownerRoot)
    expect(JSON.stringify(argv) === JSON.stringify(['config', '--global', '--add', 'safe.directory', real]), `a folder named with a "'": the safe.directory command reads, in sh, as exactly that folder (${cmd || line || 'no line'})`)
    // 5d — a translated git still gets git's fix, and the reason shown is readable (C locale)
    const translated = refuses({ LC_ALL: 'de_DE.UTF-8', LANG: 'de_DE.UTF-8', LANGUAGE: 'de' }).stderr
    if (/^fatal: detected dubious ownership/.test(translated)) console.log('  - skipped: this git prints no translated messages (no de locale)')
    else {
      const de = dna(ownerRoot, ['check', '--audit', '--only=lint'], { ...ownerEnv, LC_ALL: 'de_DE.UTF-8', LANG: 'de_DE.UTF-8', LANGUAGE: 'de' }).stdout.split('\n').find((l) => /staleness/.test(l)) ?? ''
      expect(de.includes('git ls-files failed: fatal: detected dubious ownership in repository at ') && fixCommand(de) === cmd, `a git that translates its messages: the reason is git's English text and the fix is git's command (${de})`)
    }
    // 5e — an identity that already has a problem, and git refusing: both fixes, joined
    const idPath = path.join(ownerRoot, '.dna/identity.yaml')
    const text = fs.readFileSync(idPath, 'utf8')
    const inkLine = text.split('\n').find((l) => /^ {2}ink: \{/.test(l))
    fs.writeFileSync(idPath, text.replace(inkLine, `${inkLine}\n${inkLine.replace('#111111', '#202020')}`)) // a key written twice
    const id = JSON.parse(dna(ownerRoot, ['doctor', '--json'], ownerEnv).stdout).checks.find((x) => x.id === 'identity')
    expect(id.status === 'warn' && /^present, but 1 duplicated key — .*; staleness not checked — git ls-files failed: fatal: detected dubious ownership/.test(id.detail) && /^rename or delete the extra line\(s\) in \.dna\/identity\.yaml.*; and git refuses a repository another user owns: if you trust it, run `git config --global --add safe\.directory .*`, then run `dna doctor` again$/.test(id.fix), `a duplicated key and git refusing: warn, both fixes joined by "; and" (${id.status}: ${id.fix})`)
  }
}

console.log(failures ? `\n${failures} failure(s)\n` : '\nall passed\n')
process.exit(failures ? 1 : 0)
