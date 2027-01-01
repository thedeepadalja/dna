#!/usr/bin/env node
/**
 * Issue #303 — dna never hands a config or CLI value to a shell.
 *
 * Every git call goes through core/git.mjs (an argument array, no shell, a timeout,
 * `-c core.fsmonitor=false`). Pinned here:
 *   1. an include path with a space works in diff mode, in a real git checkout;
 *   2. include paths holding `;`, backticks or `$(…)` run no command — `dna check` and
 *      `dna similar` in diff mode, and nothing is created;
 *   3. `--base` beginning with `-` is refused with a named message, git never sees it; an
 *      ordinary branch and a sha still work;
 *   4. a git that never answers times out and falls back to '' (the old failure contract),
 *      and a run with no timeout trouble returns its output;
 * Nothing here races the wall clock (#316): a git meant to time out BLOCKS until it is killed
 * (it never answers late), only the cases about a timeout set a short one, and when a REAL git
 * call in such a case is slower than that bound on a loaded machine, the line must still be the
 * named timeout — of that call, which is then the one that did not answer.
 *   5. no source under core/ or render/ builds a git (or lsof/ps) command string.
 * Issue #301:
 *   9. an include entry that is pathspec magic to git (`:!app`, `:(exclude)app`, `a*`) is a
 *      literal path: it cannot empty a diff-mode check;
 *  10. a changed file whose name holds a double quote, a tab, a backslash or a newline is
 *      linted in diff mode, tracked or untracked (`gitUnquote`, `-z` listings);
 *  11. `DNA_GIT_TIMEOUT_MS` takes an integer of 1 or more, and nothing else;
 *  12. a `rev-parse` that fails for a reason other than an unknown ref prints git's line;
 *  13. a git that fails without a stderr line is `exit <code>`, never Node's command line,
 *      and for `rev-parse` it is the unknown-ref sentence (`HEAD@{99}`).
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync, execFileSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { runStart, runLint, identityStaleness } from '../core/index.mjs'
import { gitOut, gitRun, gitTry, gitUnquote, GIT_TIMEOUT_MS } from '../core/git.mjs'
import { setEngine } from '../core/engine.mjs'
// #694: learned is the default engine now; this test is about the old engine's behaviour, so it pins it
setEngine('old')

const PKG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const DNA_BIN = path.join(PKG, 'bin', 'dna.mjs')
let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
async function quiet(fn) {
  const orig = [console.log, console.error]
  let out = ''
  console.log = console.error = (...a) => { out += a.join(' ') + '\n' }
  let ret
  try { ret = await fn() } finally { [console.log, console.error] = orig }
  return { out, ret }
}
console.log('\ngit-no-shell (issue #303) — config and CLI values never reach a shell')

const tmps = []
const sh = (cwd, args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })

// A committed git checkout whose source dir is `dir`; the committed file is on the 4px grid,
// then rewritten off-grid (not committed) so diff mode has something to lint.
async function checkout(dir, { jsx = false, name, includePaths = [dir] } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dna-gitns-')))
  tmps.push(root)
  fs.writeFileSync(path.join(root, 'ds-lint.config.json'), JSON.stringify({ includePaths, scale: 4, ...(jsx ? { inventory: { dirs: ['lib'] } } : {}) }))
  fs.mkdirSync(path.join(root, dir), { recursive: true })
  if (jsx) { fs.mkdirSync(path.join(root, 'lib')); fs.writeFileSync(path.join(root, 'lib/Card.jsx'), 'export function Card() { return <div className="rounded p-4"><h2>t</h2><p>b</p></div> }\n') }
  const file = path.join(dir, name ?? (jsx ? 'a.jsx' : 'a.css'))
  const body = (n) => jsx ? `export const A = () => <div className="p-[${n}px]"><span>x</span></div>\n` : `.a { padding: ${n}px; }\n`
  fs.writeFileSync(path.join(root, file), body(8))
  sh(root, ['init', '-q', '-b', 'main']); sh(root, ['config', 'maintenance.auto', 'false']); sh(root, ['config', 'gc.auto', '0'])
  await quiet(() => runStart({ root, force: true }))
  fs.writeFileSync(path.join(root, '.gitignore'), '.dna/log.jsonl\n')
  sh(root, ['add', '-A']); sh(root, ['commit', '-q', '-m', 'init'])
  fs.writeFileSync(path.join(root, file), body(37))
  return { root, file }
}
const unix = (f) => f.split(path.sep).join('/')
const J = JSON.stringify
const linted = (ret) => [...new Set([...ret.errors, ...ret.warnings].map((e) => e.file).filter(Boolean))]
const noStray = (root) => !fs.existsSync(path.join(root, 'INJECTED')) && !fs.existsSync(path.join(root, 'INJECTED2')) && !fs.existsSync(path.join(root, 'INJECTED3'))

try {
// ── 1. a space in an include path ──────────────────────────────────────────────────────
{
  const { root, file } = await checkout('my app')
  const { ret } = await quiet(() => runLint({ root, audit: false, base: 'HEAD' }))
  expect(ret.status !== 'error' && linted(ret).includes(file.split(path.sep).join('/')), `[space] a changed file under an include path with a space is linted in diff mode (${JSON.stringify(linted(ret))})`)
}

// ── 2. metacharacters in an include path run nothing ───────────────────────────────────
for (const [label, dir] of [['semicolon', 'app; touch INJECTED'], ['backtick', 'app`touch INJECTED2`'], ['substitution', 'app$(touch INJECTED3)']]) {
  const { root } = await checkout(dir)
  const check = spawnSync(process.execPath, [DNA_BIN, 'check', '--only=lint'], { cwd: root, encoding: 'utf8' })
  expect(noStray(root), `[${label}] dna check in diff mode created no file`)
  expect(/padding|spacing|off the/i.test(check.stdout + check.stderr) || check.status === 1, `[${label}] ...and still linted the changed file (exit ${check.status})`)
  const sim = await checkout(dir, { jsx: true })
  const similar = spawnSync(process.execPath, [DNA_BIN, 'similar'], { cwd: sim.root, encoding: 'utf8' })
  expect(noStray(sim.root) && similar.status !== null, `[${label}] dna similar in diff mode created no file (exit ${similar.status})`)
  expect(!/no JSX files changed|no inventory/.test(similar.stdout), `[${label}] ...and listed the changed file (it was examined)`)
}

// ── 3. --base ──────────────────────────────────────────────────────────────────────────
{
  const { root } = await checkout('app')
  sh(root, ['branch', 'feature-x'])
  const sha = sh(root, ['rev-parse', 'HEAD']).trim()
  for (const base of ['feature-x', sha, 'HEAD']) {
    const { ret } = await quiet(() => runLint({ root, audit: false, base }))
    expect(ret.status !== 'error' && linted(ret).length === 1, `[base] '${base === sha ? 'a sha' : base}' still works`)
  }
  for (const base of ['--output=INJECTED', '-1', '--help']) {
    const { out, ret } = await quiet(() => runLint({ root, audit: false, base }))
    expect(ret.status === 'error' && ret.code === 1 && /begins with '-'/.test(out), `[base] '${base}' is refused with a named message`)
    expect(noStray(root), `[base] '${base}' created no file`)
  }
  const cli = spawnSync(process.execPath, [DNA_BIN, 'check', '--only=lint', '--base=--output=INJECTED'], { cwd: root, encoding: 'utf8' })
  expect(cli.status === 1 && /begins with '-'/.test(cli.stdout + cli.stderr) && noStray(root), `[base] dna check --base=--output=… exits 1 with the named message and no file`)
}

// ── 4. a git that never answers ────────────────────────────────────────────────────────
{
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-gitns-bin-'))
  tmps.push(bin)
  // #316 — blocks until killed: only the timeout can end it, however fast or slow the machine
  fs.writeFileSync(path.join(bin, 'git'), '#!/bin/sh\nexec tail -f /dev/null\n', { mode: 0o755 })
  const realPath = process.env.PATH
  let out, threw = null, tried = null
  process.env.PATH = bin + path.delimiter + realPath
  try { out = gitOut(['status'], bin, { timeoutMs: 300 }); try { gitRun(['status'], bin, { timeoutMs: 300 }) } catch (e) { threw = e }; tried = gitTry(['diff'], bin, { timeoutMs: 300 }) } finally { process.env.PATH = realPath }
  expect(out === '', `[timeout] a git that never answers is cut off and gitOut falls back to ''`)
  expect(threw?.code === 'ETIMEDOUT', `[timeout] gitRun reports ETIMEDOUT (${threw?.code})`)
  expect(tried && !tried.ok && tried.timedOut && tried.message === 'git did not answer within 300 ms (git diff)', `[timeout] gitTry names the timeout and the git command that did not answer (${tried?.message})`)
  // #316 — a git that EXITS 0 as the timer fires (here: on the kill signal itself) is still a
  // timeout, with no exit code; under load a real git did this and a timed-out `--base` check
  // read as "cannot resolve base ref … is the history shallow?"
  fs.writeFileSync(path.join(bin, 'git'), "#!/bin/sh\ntrap 'exit 0' TERM\nwhile :; do sleep 0.05; done\n", { mode: 0o755 })
  let late, baseLine
  process.env.PATH = bin + path.delimiter + realPath
  try { late = gitTry(['rev-parse'], bin, { timeoutMs: 300 }) } finally { process.env.PATH = realPath }
  expect(late && late.timedOut && late.status === null && late.message === 'git did not answer within 300 ms (git rev-parse)', `[timeout] a git that exits 0 on the timeout's kill signal is a timeout with no status (${J(late)})`)
  {
    const { root } = await checkout('app')
    const env = { ...process.env, PATH: bin + path.delimiter + process.env.PATH, DNA_GIT_TIMEOUT_MS: '300' }
    const r = spawnSync(process.execPath, [DNA_BIN, 'check', '--only=lint'], { cwd: root, encoding: 'utf8', env })
    baseLine = r.stderr.split('\n').find((l) => l.startsWith('✗')) ?? ''
    expect(r.status === 1 && /^✗ git did not answer within 300 ms \(git rev-parse\)$/.test(baseLine), `[timeout] ...so dna check names the --base check's timeout, never the unknown-ref sentence (${baseLine})`)
  }
  expect(Number.isFinite(GIT_TIMEOUT_MS) && GIT_TIMEOUT_MS > 0 && GIT_TIMEOUT_MS <= 60000, `[timeout] the default is a bounded constant (${GIT_TIMEOUT_MS} ms)`)
  // a fake git that records its argv: fsmonitor is disabled on every call, args arrive unsplit
  const rec = path.join(bin, 'argv.txt')
  fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\nfor a in "$@"; do printf '%s\\n' "$a"; done > "${rec}"\n`, { mode: 0o755 })
  process.env.PATH = bin + path.delimiter + realPath
  try { gitOut(['diff', '--name-only', 'HEAD', '--', 'a b', 'x; touch INJECTED'], bin) } finally { process.env.PATH = realPath }
  const argv = fs.readFileSync(rec, 'utf8').split('\n').filter(Boolean)
  expect(argv.slice(0, 2).join(' ') === '-c core.fsmonitor=false', `[hardening] every call starts with -c core.fsmonitor=false`)
  expect(argv.indexOf('--literal-pathspecs') !== -1 && argv.indexOf('--literal-pathspecs') < argv.indexOf('diff'), `[hardening] ...and reads its pathspecs literally (--literal-pathspecs before the command)`)
  expect(argv.includes('a b') && argv.includes('x; touch INJECTED') && argv.indexOf('--') < argv.indexOf('a b'), `[args] pathspecs arrive as single arguments after '--'`)
}

// ── 5. no command string reaches a shell ───────────────────────────────────────────────
{
  const files = []
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.mjs$/.test(e.name)) files.push(p) } }
  for (const d of ['core', 'render', 'bin', 'mcp', 'figma']) if (fs.existsSync(path.join(PKG, d))) walk(path.join(PKG, d))
  const bad = []
  for (const f of files) {
    const src = fs.readFileSync(f, 'utf8')
    const lines = src.split('\n')
    lines.forEach((l, i) => {
      if (/^\s*(?:\/\/|\/?\*)/.test(l)) return // a comment line
      if (/(?<![.\w])(?:execSync|exec)\s*\(/.test(l)) bad.push(`${path.relative(PKG, f)}:${i + 1} (execSync/exec)`)
      if (/\bshell\s*:\s*true/.test(l)) bad.push(`${path.relative(PKG, f)}:${i + 1} (shell: true)`)
      if (/execFileSync\(\s*`|spawnSync\(\s*`|spawn\(\s*`/.test(l)) bad.push(`${path.relative(PKG, f)}:${i + 1} (template command)`)
      if (/['"`]git (?:diff|ls-files|log|status|rev-parse|check-ignore)/.test(l)) bad.push(`${path.relative(PKG, f)}:${i + 1} (git command string)`)
    })
  }
  expect(bad.length === 0, `[static] no execSync/exec(…), shell:true, template command or git command string under core/, render/, bin/, mcp/ (${bad.join(', ') || 'none'})`)
}


// ── 6. file names and git settings that used to hide a changed file ────────────────────
{
  const { root, file } = await checkout('app', { name: 'café.css' })
  const { ret } = await quiet(() => runLint({ root, audit: false, base: 'HEAD' }))
  expect(ret.status !== 'error' && linted(ret).includes(unix(file)), `[non-ASCII] a changed café.css is linted in diff mode (${JSON.stringify(linted(ret))})`)
  const np = await checkout('app')
  sh(np.root, ['config', 'diff.noprefix', 'true']); sh(np.root, ['config', 'diff.mnemonicPrefix', 'true'])
  const r2 = await quiet(() => runLint({ root: np.root, audit: false, base: 'HEAD' }))
  expect(linted(r2.ret).includes(unix(np.file)), `[diff config] a repo with diff.noprefix / diff.mnemonicPrefix set still lints its changed file`)
  const dash = await checkout('-x')
  const r3 = await quiet(() => runLint({ root: dash.root, audit: false, base: 'HEAD' }))
  expect(r3.ret.status !== 'error' && linted(r3.ret).includes('-x/a.css'), `[--] an include path named -x is a pathspec, not an option: its changed file is linted (${JSON.stringify(linted(r3.ret))})`)
  const dashSim = await checkout('-x', { jsx: true })
  const sim = spawnSync(process.execPath, [DNA_BIN, 'similar'], { cwd: dashSim.root, encoding: 'utf8' })
  expect(sim.status === 0 && !/no JSX files changed|git .* failed/.test(sim.stdout + sim.stderr), `[--] dna similar with an include path named -x examines the changed file (exit ${sim.status})`)
}

// ── 7. a git that does not answer or fails is never "nothing changed" ──────────────────
{
  const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim()
  // #316 — the fake git answers every other call with the real git. A case about a failure sets
  // a bound no real call reaches; a case about a timeout sets 400 ms, and its target BLOCKS until
  // killed after leaving a marker file, so the test knows whether the target was reached.
  const BLOCK = (bin) => `: > "${path.join(bin, 'reached')}"; exec tail -f /dev/null`
  const fake = (name, rules) => {
    const bin = fs.mkdtempSync(path.join(os.tmpdir(), `dna-gitns-${name}-`))
    tmps.push(bin)
    const cases = Object.entries(rules).map(([sub, act]) => `    ${sub}) ${act === SLEEP ? BLOCK(bin) : act} ;;`).join('\n')
    fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\nfor a in "$@"; do\n  case "$a" in\n${cases}\n  esac\ndone\nexec "${realGit}" "$@"\n`, { mode: 0o755 })
    const blocks = Object.values(rules).includes(SLEEP)
    const env = { ...process.env, PATH: bin + path.delimiter + process.env.PATH, DNA_GIT_TIMEOUT_MS: blocks ? '400' : '600000' }
    return Object.defineProperty(env, 'reached', { value: () => fs.existsSync(path.join(bin, 'reached')), enumerable: false })
  }
  const SLEEP = Symbol('blocks until killed'), FAIL = 'echo "fatal: boom on purpose" >&2; exit 2'
  // A timeout case passes when the line is the named timeout of the target — or, when a real git
  // call before the target was slower than 400 ms and the target was never reached, of that call.
  // Either way it is never "nothing to check".
  const TIMED_OUT = /^✗ git did not answer within 400 ms \(git ([\w-]+)\)$/m
  const run = (cmd, root, env) => spawnSync(process.execPath, [DNA_BIN, ...cmd], { cwd: root, encoding: 'utf8', env })
  const { root } = await checkout('app')
  const sim = await checkout('app', { jsx: true })
  const cases = [
    ['check: diff times out', ['check', '--only=lint'], root, { diff: SLEEP }, /git did not answer within 400 ms \(git diff\)/],
    ['check: diff fails', ['check', '--only=lint'], root, { diff: FAIL }, /git diff failed: fatal: boom on purpose/],
    ['check: untracked listing fails', ['check', '--only=lint'], root, { 'ls-files': FAIL }, /git ls-files failed: fatal: boom on purpose/],
    ['check: rev-parse times out', ['check', '--only=lint'], root, { 'rev-parse': SLEEP }, /git did not answer within 400 ms \(git rev-parse\)/],
    ['similar: diff times out', ['similar'], sim.root, { diff: SLEEP }, /git did not answer within 400 ms \(git diff\)/],
    ['similar: untracked listing fails', ['similar'], sim.root, { 'ls-files': FAIL }, /git ls-files failed: fatal: boom on purpose/],
  ]
  for (const [label, cmd, cwd, rules, re] of cases) {
    const env = fake(label.replace(/\W+/g, ''), rules)
    const r = run(cmd, cwd, env)
    const text = r.stdout + r.stderr
    const target = Object.keys(rules).find((k) => rules[k] === SLEEP)
    const named = TIMED_OUT.exec(text)?.[1]
    const ok = target
      ? (env.reached() ? named === target && re.test(text) : named !== undefined)
      : re.test(text)
    expect(r.status === 1 && ok && !/nothing to check|history shallow/.test(text), `[git failure] ${label}: exit 1 with the named error (exit ${r.status}${target ? `, target ${env.reached() ? 'reached' : `not reached: an earlier real git call timed out (git ${named})`}` : ''}: ${text.split('\n').find((l) => l.startsWith('✗')) ?? text.slice(0, 120)})`)
  }
  // outside a git checkout the message is the one origin/dev printed
  const plain = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dna-gitns-plain-')))
  tmps.push(plain)
  fs.mkdirSync(path.join(plain, 'app')); fs.writeFileSync(path.join(plain, 'app/a.css'), '.a { padding: 8px; }\n')
  fs.writeFileSync(path.join(plain, 'ds-lint.config.json'), JSON.stringify({ includePaths: ['app'], scale: 4 }))
  await quiet(() => runStart({ root: plain, force: true }))
  const np = run(['check', '--only=lint'], plain, { ...process.env })
  // #301 — not an unknown ref: git's own line, not the shallow-history sentence
  expect(np.status === 1 && /^✗ git rev-parse failed: fatal: not a git repository/m.test(np.stderr) && !/history shallow|nothing to check/.test(np.stdout + np.stderr), `[not a checkout] diff mode outside a git repository says so in git's words (exit ${np.status}: ${np.stderr.trim()})`)
  // doctor and the staleness line: git that did not answer is said, not misreported
  const doc = run(['doctor', '--json'], root, fake('doctor', { 'ls-files': SLEEP }))
  let tracked = null
  try { tracked = JSON.parse(doc.stdout).checks.find((c) => c.id === 'identity-tracked') } catch { /* reported below */ }
  expect(tracked?.status === 'unknown' && /^could not ask git whether \.dna\/identity\.yaml is tracked: git did not answer within 400 ms \(git ls-files\)/.test(tracked.detail) && !/untracked/.test(tracked.detail), `[doctor] identity-tracked says git did not answer, not "untracked" (${JSON.stringify(tracked)})`)
}

// ── 8. an empty include entry no longer silences git ───────────────────────────────────
{
  const sim = await checkout('app', { jsx: true, includePaths: ['app', ''] })
  const r = spawnSync(process.execPath, [DNA_BIN, 'similar'], { cwd: sim.root, encoding: 'utf8' })
  expect(r.status === 0 && !/no JSX files changed|failed/.test(r.stdout + r.stderr), `[empty entry] dna similar in diff mode with includePaths ["app", ""] examines the changed file (exit ${r.status})`)
  const st = await checkout('app', { includePaths: ['app', ''] })
  fs.writeFileSync(path.join(st.root, st.file), '.a { padding: 8px; }\n')
  fs.writeFileSync(path.join(st.root, 'app/b.css'), '.b { padding: 8px; }\n')
  sh(st.root, ['add', '-A'])
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'later'], { cwd: st.root, env: { ...process.env, GIT_COMMITTER_DATE: new Date(Date.now() + 86400000).toISOString() } })
  const stale = identityStaleness(st.root, { includePaths: ['app', ''] })
  expect(stale && stale.commitsSinceExtraction >= 1, `[empty entry] the identity-staleness warning still counts commits with includePaths ["app", ""] (${JSON.stringify(stale?.commitsSinceExtraction)})`)
}

// ── 9. #301 — include entries are literal pathspecs ────────────────────────────────────
for (const magic of [':!app', ':(exclude)app', ':/', 'a*', '*.css']) {
  const { root, file } = await checkout('app', { includePaths: ['app', magic] })
  const { ret } = await quiet(() => runLint({ root, audit: false, base: 'HEAD' }))
  expect(ret.status !== 'error' && J(linted(ret)) === J([unix(file)]), `[literal] includePaths ["app", ${J(magic)}] still lints the changed file in diff mode, and only it (${ret.status}: ${J(linted(ret))})`)
}
{
  // a directory named like pathspec magic is a directory: everything beneath it matches
  const { root, file } = await checkout(':!app')
  const { ret } = await quiet(() => runLint({ root, audit: false, base: 'HEAD' }))
  expect(ret.status !== 'error' && linted(ret).includes(unix(file)), `[literal] an include directory named ":!app" is read as that directory (${ret.status}: ${J(linted(ret))})`)
  const nested = await checkout('app/deep/er')
  fs.writeFileSync(path.join(nested.root, 'ds-lint.config.json'), JSON.stringify({ includePaths: ['app'], scale: 4 }))
  const r2 = await quiet(() => runLint({ root: nested.root, audit: false, base: 'HEAD' }))
  expect(linted(r2.ret).includes('app/deep/er/a.css'), `[literal] a literal directory pathspec still matches files below it (${J(linted(r2.ret))})`)
  const sim = await checkout('app', { jsx: true, includePaths: ['app', ':!app'] })
  const r3 = spawnSync(process.execPath, [DNA_BIN, 'similar'], { cwd: sim.root, encoding: 'utf8' })
  expect(r3.status === 0 && !/no JSX files changed|failed/.test(r3.stdout + r3.stderr), `[literal] dna similar in diff mode with includePaths ["app", ":!app"] examines the changed file (exit ${r3.status})`)
  const stale = await checkout('app', { includePaths: ['app', ':!app'] })
  fs.mkdirSync(path.join(stale.root, ':!app')) // the entry exists, so it reaches git log as a pathspec
  fs.writeFileSync(path.join(stale.root, 'app/b.css'), '.b { padding: 8px; }\n')
  sh(stale.root, ['add', '-A'])
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'later'], { cwd: stale.root, env: { ...process.env, GIT_COMMITTER_DATE: new Date(Date.now() + 86400000).toISOString() } })
  const st = identityStaleness(stale.root, { includePaths: ['app', ':!app'] })
  expect(st && st.commitsSinceExtraction >= 1, `[literal] the identity-staleness count is not emptied by an include directory named ":!app" (${J(st?.commitsSinceExtraction)})`)
}

// ── 10. #301 — names git quotes ────────────────────────────────────────────────────────
{
  const cases = [['"a\\"b.css"', 'a"b.css'], ['"a\\tb.css"', 'a\tb.css'], ['"a\\nb.css"', 'a\nb.css'], ['"a\\\\b.css"', 'a\\b.css'], ['"caf\\303\\251.css"', 'café.css'], ['"b/é \\"x\\".css"', 'b/é "x".css'], ['plain name.css', 'plain name.css'], ['back\\slash.css', 'back\\slash.css']]
  expect(cases.every(([q, name]) => gitUnquote(q) === name), `[unquote] git's C-quoted names decode to the file name; an unquoted one is unchanged (${J(cases.filter(([q, n]) => gitUnquote(q) !== n).map(([q]) => q))})`)
  expect(gitUnquote('"open') === null && gitUnquote('"bad\\q"') === null && gitUnquote('"a"b"') === null, `[unquote] text that opens with a quote and is not a quoted name is null`)
  for (const [label, name] of [['double quote', 'q"t.css'], ['tab', 't\tb.css'], ['backslash', 'b\\s.css'], ['newline', 'n\nl.css'], ['quote and space', 's p"q.css']]) {
    const { root, file } = await checkout('app', { name })
    fs.writeFileSync(path.join(root, 'app', 'new' + name), '.n { padding: 37px; }\n') // untracked
    const { ret } = await quiet(() => runLint({ root, audit: false, base: 'HEAD' }))
    expect(ret.status !== 'error' && J(linted(ret).sort()) === J([unix(file), 'app/new' + name].sort()), `[awkward name] a changed and an untracked file with a ${label} in the name are linted in diff mode (${ret.status}: ${J(linted(ret))})`)
    const lines = ret.errors.filter((e) => e.file === unix(file)).map((e) => e.line)
    expect(J(lines) === J([1]), `[awkward name] ...the changed one on its changed line (${J(lines)})`)
  }
  const sim = await checkout('app', { jsx: true, name: 'q"t.jsx' })
  const r = spawnSync(process.execPath, [DNA_BIN, 'similar'], { cwd: sim.root, encoding: 'utf8' })
  expect(r.status === 0 && !/no JSX files changed|failed/.test(r.stdout + r.stderr), `[awkward name] dna similar in diff mode examines a changed file with a double quote in its name (exit ${r.status})`)
}

// ── 11. #301 — DNA_GIT_TIMEOUT_MS ──────────────────────────────────────────────────────
{
  const read = (v) => spawnSync(process.execPath, ['--input-type=module', '-e', `import { GIT_TIMEOUT_MS } from ${J(pathToFileURL(path.join(PKG, 'core/git.mjs')).href)}; console.log(GIT_TIMEOUT_MS)`], { encoding: 'utf8', env: { ...process.env, DNA_GIT_TIMEOUT_MS: v } }).stdout.trim()
  const got = Object.fromEntries(['400', '1', '0', '-5', '1.5', '0.5', '1e3', '0x10', 'abc', '', ' 400', '400ms', 'Infinity'].map((v) => [v, read(v)]))
  expect(J(got) === J({ 400: '400', 1: '1', 0: '10000', '-5': '10000', 1.5: '10000', 0.5: '10000', '1e3': '10000', '0x10': '10000', abc: '10000', '': '10000', ' 400': '10000', '400ms': '10000', Infinity: '10000' }), `[timeout env] DNA_GIT_TIMEOUT_MS is taken only as an integer of 1 or more; anything else is the default (${J(got)})`)
}

// ── 12. #301 — rev-parse failing for another reason is not "is the history shallow?" ───
{
  const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim()
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-gitns-revparse-'))
  tmps.push(bin)
  fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\nfor a in "$@"; do\n  case "$a" in\n    rev-parse) echo "fatal: detected dubious ownership in repository" >&2; exit 128 ;;\n  esac\ndone\nexec "${realGit}" "$@"\n`, { mode: 0o755 })
  const { root } = await checkout('app')
  const env = { ...process.env, PATH: bin + path.delimiter + process.env.PATH }
  const sim = await checkout('app', { jsx: true })
  for (const [cmd, cwd] of [[['check', '--only=lint'], root], [['similar'], sim.root]]) {
    const r = spawnSync(process.execPath, [DNA_BIN, ...cmd], { cwd, encoding: 'utf8', env })
    expect(r.status === 1 && r.stderr.includes('✗ git rev-parse failed: fatal: detected dubious ownership in repository') && !/history shallow|nothing to check/.test(r.stdout + r.stderr), `[rev-parse] dna ${cmd[0]}: a rev-parse that fails for another reason prints git's first error line (exit ${r.status}: ${r.stderr.trim().split('\n')[0]})`)
  }
  for (const base of ['no-such-ref', 'HEAD~500', 'a..b', 'HEAD@{99}', 'main@{50}']) { // a reflog selector past the end: git exits 128 and says nothing
    const { out, ret } = await quiet(() => runLint({ root, audit: false, base }))
    expect(ret.status === 'error' && out.trim() === `✗ cannot resolve base ref '${base}' — is the history shallow? (actions/checkout needs fetch-depth: 0)`, `[rev-parse] an unknown ref '${base}' keeps its wording (${out.trim()})`)
  }
}

// ── 13. #301 — a git that fails and says nothing is never Node's "Command failed: git -c …" ──
{
  const realGit = execFileSync('which', ['git'], { encoding: 'utf8' }).trim()
  const silent = (sub) => {
    const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-gitns-silent-'))
    tmps.push(bin)
    fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\nfor a in "$@"; do\n  case "$a" in\n    ${sub}) exit 7 ;;\n  esac\ndone\nexec "${realGit}" "$@"\n`, { mode: 0o755 })
    return { ...process.env, PATH: bin + path.delimiter + process.env.PATH }
  }
  const { root } = await checkout('app')
  const sim = await checkout('app', { jsx: true })
  const t = (() => { const P = process.env.PATH; process.env.PATH = silent('status').PATH; try { return gitTry(['status'], root) } finally { process.env.PATH = P } })()
  expect(!t.ok && t.status === 7 && t.stderr === '' && t.message === 'git status failed: exit 7', `[silent failure] gitTry names an exit with no stderr line by its code (${t.message})`)
  for (const [label, cmd, cwd, sub, want] of [
    ['check: diff', ['check', '--only=lint'], root, 'diff', '✗ git diff failed: exit 7'],
    ['check: ls-files', ['check', '--only=lint'], root, 'ls-files', '✗ git ls-files failed: exit 7'],
    ['check: rev-parse', ['check', '--only=lint'], root, 'rev-parse', "✗ cannot resolve base ref 'HEAD' — is the history shallow? (actions/checkout needs fetch-depth: 0)"],
    ['similar: diff', ['similar'], sim.root, 'diff', '✗ git diff failed: exit 7'],
    ['similar --base=HEAD@{99}', ['similar', '--base=HEAD@{99}'], sim.root, 'no-such-subcommand', "✗ cannot resolve base ref 'HEAD@{99}' — is the history shallow? (actions/checkout needs fetch-depth: 0)"],
    ['check --base=HEAD@{99}', ['check', '--only=lint', '--base=HEAD@{99}'], root, 'no-such-subcommand', "✗ cannot resolve base ref 'HEAD@{99}' — is the history shallow? (actions/checkout needs fetch-depth: 0)"],
    ['doctor', ['doctor'], root, 'ls-files', null],
  ]) {
    const r = spawnSync(process.execPath, [DNA_BIN, ...cmd], { cwd, encoding: 'utf8', env: silent(sub) })
    const text = r.stdout + r.stderr
    expect(!/Command failed|core\.fsmonitor/.test(text) && (want === null || (r.status === 1 && r.stderr.split('\n').includes(want))), `[silent failure] ${label}: no "Command failed: git -c …" text${want ? `, and the line is ${want}` : ''} (exit ${r.status}: ${r.stderr.trim().split('\n')[0]})`)
  }
  const doc = spawnSync(process.execPath, [DNA_BIN, 'doctor', '--json'], { cwd: root, encoding: 'utf8', env: silent('ls-files') })
  expect(!/Command failed|core\.fsmonitor/.test(doc.stdout + doc.stderr), `[silent failure] doctor --json: no check carries Node's command line`)
  expect(!/e\??\.message/.test(fs.readFileSync(path.join(PKG, 'core/git.mjs'), 'utf8')), `[silent failure] core/git.mjs never puts a git error's own message (Node's command line) into a sentence`)
}

} finally {
for (const t of tmps) { try { fs.rmSync(t, { recursive: true, force: true }) } catch { /* best effort */ } }
}
console.log(failures ? `\n✗ ${failures} failed` : '\n✓ all passed')
process.exit(failures ? 1 : 0)
