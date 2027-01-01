#!/usr/bin/env node
/**
 * Issue #263 — `npm test` runs every `check:*` script under a watchdog
 * (scripts/run-checks.mjs).
 *
 * On a CI run one test script printed "all checks passed" and then hung inside its own
 * `process.exit(0)`; the job sat silent for 25 minutes with nothing to say which of the
 * ~100 scripts it was in. The runner gives every script a time limit, kills and NAMES
 * one that does not exit within it, and otherwise behaves like the `&&` chain it
 * replaces: the scripts in package.json order, stop at the first failure with that
 * script's exit code, 0 only when all exit 0.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn, spawnSync } from 'node:child_process'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const PKG = path.join(__dirname, '..')
const RUNNER = path.join(PKG, 'scripts/run-checks.mjs')
// the runner's own settings, if set in the shell, must not reach the runner under test: each case
// sets what it needs (issue #376 review — DNA_CHECKS_SERIAL=bogus in the shell failed these)
const cleanEnv = { ...process.env }
for (const k of ['DNA_CHECK_JOBS', 'DNA_CHECKS_SERIAL', 'DNA_CHECK_GRACE_MS', 'DNA_CHECK_TIMEOUT_MS']) delete cleanEnv[k]
let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
console.log('\nrun-checks-watchdog (issue #263) — a hung test script is killed and named; npm test keeps its order and exit codes')

/** A throwaway package: `scripts` as given, plus the files they run. */
function pkg(scripts, files = {}) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-run-checks-'))
  fs.writeFileSync(path.join(d, 'package.json'), JSON.stringify({ name: 'fixture', type: 'module', scripts }))
  for (const [f, c] of Object.entries(files)) fs.writeFileSync(path.join(d, f), c)
  return d
}
// One at a time (DNA_CHECK_JOBS=1): this file pins the run as it was before issue #376, which
// that setting keeps exactly; test/run-checks-parallel.test.mjs covers several at a time.
const run = (dir, env = {}) => {
  const t0 = Date.now()
  const r = spawnSync(process.execPath, [RUNNER], { encoding: 'utf8', timeout: 60000, env: { ...cleanEnv, DNA_CHECK_JOBS: '1', DNA_CHECKS_PACKAGE_DIR: dir, ...env } })
  return { ...r, ms: Date.now() - t0, all: r.stdout + r.stderr }
}
const mark = (name) => `import fs from 'node:fs'; fs.appendFileSync(new URL('./ran.log', import.meta.url), '${name}\\n'); console.log('ran ${name}'); console.log('✓ ${name}: all checks passed')\n`
const ranOf = (d) => (fs.existsSync(path.join(d, 'ran.log')) ? fs.readFileSync(path.join(d, 'ran.log'), 'utf8').trim().split('\n') : [])

// ── all pass: every check:* script, in the order written, exit 0 ──
{
  const d = pkg({ 'check:b': 'node b.mjs', 'check:a': 'node a.mjs --flag', build: 'node never.mjs', 'check:c': 'node c.mjs', test: 'node never.mjs', prepublishOnly: 'node never.mjs' },
    { 'a.mjs': mark('a'), 'b.mjs': mark('b'), 'c.mjs': mark('c'), 'never.mjs': mark('NEVER') })
  const r = run(d)
  expect(r.status === 0, `[pass] exit 0 when every script exits 0 (got ${r.status}${r.status === 0 ? '' : `: ${r.all.slice(-200)}`})`)
  expect(JSON.stringify(ranOf(d)) === JSON.stringify(['b', 'a', 'c']), `[pass] exactly the check:* scripts ran, in package.json order — not "test", "build" or "prepublishOnly" (got ${JSON.stringify(ranOf(d))})`)
  expect(/> check:b\n> node b\.mjs/.test(r.stdout) && /ran a/.test(r.stdout) && /✓ 3 check script\(s\) passed/.test(r.stdout), '[pass] each script is announced by name and command, its output passes through, and the total is stated')
  fs.rmSync(d, { recursive: true, force: true })
}
// ── a failure: stop there, with that script's exit code ──
{
  const d = pkg({ 'check:a': 'node a.mjs', 'check:fail': 'node fail.mjs', 'check:c': 'node c.mjs' },
    { 'a.mjs': mark('a'), 'fail.mjs': mark('fail') + "console.log('  ✗ an assertion'); process.exit(3)\n", 'c.mjs': mark('c') })
  const r = run(d)
  expect(r.status === 3, `[fail] the runner exits with the failing script's own code (got ${r.status})`)
  expect(JSON.stringify(ranOf(d)) === JSON.stringify(['a', 'fail']), `[fail] nothing after the failure runs (got ${JSON.stringify(ranOf(d))})`)
  expect(/✗ check:fail failed \(exit 3\)/.test(r.stderr) && /1 script\(s\) after it were not run/.test(r.stderr) && !/passed/.test(r.stdout.split('\n').slice(-2).join('')), `[fail] the failing script is named, and no "passed" line is printed (stderr ${JSON.stringify(r.stderr)})`)
  fs.rmSync(d, { recursive: true, force: true })
}
// ── a hang: killed, named, the run fails — the PR #267 shape: all output printed, then no exit ──
{
  const hang = mark('hang') + "console.log('✓ all checks passed')\nsetInterval(() => {}, 1000) // printed its verdict, never exits\n"
  const d = pkg({ 'check:a': 'node a.mjs', 'check:hang': 'node hang.mjs', 'check:c': 'node c.mjs' }, { 'a.mjs': mark('a'), 'hang.mjs': hang, 'c.mjs': mark('c') })
  const r = run(d, { DNA_CHECK_TIMEOUT_MS: '1500' })
  expect(r.status === 124, `[hang] exit 124, not 0 and not a wait for ever (got ${r.status}, after ${r.ms} ms)`)
  expect(r.ms < 20000, `[hang] the run ends shortly after the limit (took ${r.ms} ms with a 1,500 ms limit)`)
  expect(/✗ check:hang did not exit within 1500 ms and was killed/.test(r.stderr) && /HANG/.test(r.stderr) && r.stderr.includes('node hang.mjs'), `[hang] the script that hung is NAMED, with its command (stderr ${JSON.stringify(r.stderr)})`)
  expect(/✓ all checks passed/.test(r.stdout), '[hang] what the script printed before hanging is kept')
  const whole = run(d, { DNA_CHECK_TIMEOUT_MS: '2000' })
  expect(/did not exit within 2s and was killed/.test(whole.stderr), `[hang] the limit printed is the real one: 2000 ms reads "2s", 1500 ms reads "1500 ms" (stderr ${JSON.stringify(whole.stderr.slice(0, 80))})`)
  fs.rmSync(path.join(d, 'ran.log'), { force: true }); run(d, { DNA_CHECK_TIMEOUT_MS: '1500' })
  expect(JSON.stringify(ranOf(d)) === JSON.stringify(['a', 'hang']) && /1 script\(s\) after it were not run/.test(r.stderr), `[hang] the scripts after it do not run, and that is said (got ${JSON.stringify(ranOf(d))})`)
  fs.rmSync(d, { recursive: true, force: true })
}
// ── #720: a script in SLOW (scripts/run-checks.mjs) gets its factor times the limit; any other gets the limit ──
{
  const slowish = "await new Promise((r) => setTimeout(r, 2600))\nconsole.log('✓ s: all checks passed')\n" // more than the limit, less than twice it
  const hang = "console.log('✓ s: all checks passed')\nsetInterval(() => {}, 1000)\n"
  const limit = { DNA_CHECK_TIMEOUT_MS: '2000' }
  const slow = pkg({ 'check:allow-scope': 'node s.mjs' }, { 's.mjs': slowish }) // check:allow-scope is in SLOW, factor 2
  const a = run(slow, limit)
  expect(a.status === 0, `[slow] a SLOW script that takes 2.6 s under a 2 s limit passes: it gets 2x the limit (exit ${a.status}, ${a.ms} ms: ${a.stderr.slice(0, 160)})`)
  fs.rmSync(slow, { recursive: true, force: true })
  const plain = pkg({ 'check:not-slow': 'node s.mjs' }, { 's.mjs': slowish })
  const b = run(plain, limit)
  expect(b.status === 124 && /✗ check:not-slow did not exit within 2s and was killed/.test(b.stderr) && !/SLOW in scripts\/run-checks\.mjs/.test(b.stderr), `[slow] the same script under any other name is killed at the limit itself (exit ${b.status}: ${b.stderr.slice(0, 160)})`)
  fs.rmSync(plain, { recursive: true, force: true })
  const hung = pkg({ 'check:allow-scope': 'node h.mjs' }, { 'h.mjs': hang })
  const c = run(hung, limit)
  expect(c.status === 124 && /✗ check:allow-scope did not exit within 4s and was killed/.test(c.stderr) && /this script gets 2x it: SLOW in scripts\/run-checks\.mjs/.test(c.stderr), `[slow] a SLOW script that hangs is still killed, at 2x the limit, and the line says why (exit ${c.status}: ${c.stderr.slice(0, 240)})`)
  fs.rmSync(hung, { recursive: true, force: true })
}
// ── a hang that leaves a child behind: the child is killed with it ──
if (process.platform !== 'win32') {
  const parent = "import { spawn } from 'node:child_process'; import fs from 'node:fs'\nconst c = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })\nfs.writeFileSync(new URL('./child.pid', import.meta.url), String(c.pid))\nsetInterval(() => {}, 1000)\n"
  const d = pkg({ 'check:spawns': 'node parent.mjs' }, { 'parent.mjs': parent })
  const r = run(d, { DNA_CHECK_TIMEOUT_MS: '1500' })
  const pid = Number(fs.readFileSync(path.join(d, 'child.pid'), 'utf8'))
  const alive = () => { try { process.kill(pid, 0); return true } catch { return false } }
  for (let i = 0; i < 50 && alive(); i++) spawnSync(process.execPath, ['-e', 'setTimeout(() => {}, 100)'])
  expect(r.status === 124 && !alive(), `[hang] a process the hung script started is killed with it (runner exit ${r.status}, child ${pid} alive: ${alive()})`)
  if (alive()) try { process.kill(pid, 'SIGKILL') } catch { /* gone */ }
  fs.rmSync(d, { recursive: true, force: true })
}
// ── exit 0 is not a pass without the script's final line (issue #280) ──
{
  const quiet = (body) => mark('q') .replace("console.log('✓ q: all checks passed')", '') + body
  const cases = {
    'prints nothing at all': [null, /last line of its stdout was nothing at all/],
    'prints progress and no summary': ['', /last line of its stdout was "ran q"/],
    'stops after an assertion line': ["console.log('  ✓ [guard] the fifth assertion')\n", /\[guard\] the fifth assertion/],
    'ends on a heading, not a summary': ["console.log('\\nsome-check (issue #1) — what it covers')\n", /some-check \(issue #1\)/],
    'prints its summary to stderr only': ["console.error('✓ q: all checks passed')\n", /ran q/],
  }
  for (const [what, [body, said]] of Object.entries(cases)) {
    const d = pkg({ 'check:q': 'node q.mjs', 'check:after': 'node after.mjs' }, { 'q.mjs': body === null ? '' : quiet(body), 'after.mjs': mark('after') })
    const r = run(d)
    expect(r.status === 1 && /✗ check:q exited 0 but did not print its final pass line/.test(r.stderr) && said.test(r.stderr), `[quiet] a script that exits 0 and ${what} fails the run, named (exit ${r.status}; stderr ${JSON.stringify(r.stderr.slice(0, 200))})`)
    expect((body === null || JSON.stringify(ranOf(d)) === JSON.stringify(['q'])) && !ranOf(d).includes('after') && /1 script\(s\) after it were not run/.test(r.stderr) && !/check script\(s\) passed/.test(r.stdout), `[quiet] ...nothing after it runs, and no "passed" total is printed (${what})`)
    fs.rmSync(d, { recursive: true, force: true })
  }
  for (const [what, line] of Object.entries({ 'a "✓ name: …" line': '✓ name: all checks passed', 'an "all …" line': 'all dna check drift-warnings checks passed', 'an "all passed" line': 'all passed', 'a bare "ok"': 'ok' })) {
    const d = pkg({ 'check:q': 'node q.mjs' }, { 'q.mjs': `console.log(${JSON.stringify(line)})\n` })
    const r = run(d)
    expect(r.status === 0, `[final line] ${what} is accepted (exit ${r.status}: ${r.stderr.slice(0, 120)})`)
    fs.rmSync(d, { recursive: true, force: true })
  }
  {
    // the summary, written without a newline, as the last thing before exit
    const d = pkg({ 'check:q': 'node q.mjs' }, { 'q.mjs': "process.stdout.write('  ✓ one\\n✓ q: all checks passed')\n" })
    expect(run(d).status === 0, '[final line] a summary with no trailing newline is read')
    fs.rmSync(d, { recursive: true, force: true })
  }
  {
    // a trailing blank line after the summary does not hide it
    const d = pkg({ 'check:q': 'node q.mjs' }, { 'q.mjs': "console.log('✓ q: all checks passed\\n\\n')\n" })
    expect(run(d).status === 0, '[final line] blank lines after the summary do not hide it')
    fs.rmSync(d, { recursive: true, force: true })
  }
}
// ── how the output is captured (issue #280): through a temp file, read as raw bytes ──
{
  const scratchTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-run-checks-tmp-'))
  const tmpEnv = { TMPDIR: scratchTmp, TEMP: scratchTmp, TMP: scratchTmp }
  const leftovers = () => fs.readdirSync(scratchTmp).filter((f) => f.startsWith('dna-run-checks-'))
  const one = (body, env = {}) => { const d = pkg({ 'check:q': 'node q.mjs' }, { 'q.mjs': body }); const r = run(d, { ...tmpEnv, ...env }); fs.rmSync(d, { recursive: true, force: true }); return r }

  // 1. the 3 bytes of "✓" arrive in two writes: the line is still read as a whole
  {
    const r = one("import fs from 'node:fs'\nfs.writeSync(1, Buffer.from([0xE2]))\nawait new Promise((r) => setTimeout(r, 300))\nfs.writeSync(1, Buffer.concat([Buffer.from([0x9C, 0x93]), Buffer.from(' q: all checks passed\\n')]))\n")
    expect(r.status === 0, `[bytes] a "✓" written in two pieces (0xE2, then 0x9C 0x93) is read as one character: the script passes (exit ${r.status}: ${r.stderr.slice(0, 160)})`)
    expect(r.stdout.includes('✓ q: all checks passed'), '[bytes] ...and is forwarded byte for byte')
  }
  // 2. a large write, then process.exit: nothing is lost, pass or fail
  {
    const big = "process.stdout.write('x'.repeat(200000) + '\\n')\n"
    const pass = one(big + "process.stdout.write('✓ q: all checks passed\\n')\nprocess.exit(0)\n")
    expect(pass.status === 0 && pass.stdout.includes('✓ q: all checks passed') && pass.stdout.includes('x'.repeat(200000)), `[large] 200 KB then the pass line then process.exit(0): passes, and all of it reaches the runner's output (exit ${pass.status}, ${pass.stdout.length} bytes)`)
    const fail = one(big + "process.stdout.write('✗ q: the failure summary\\n')\nprocess.exit(1)\n")
    expect(fail.status === 1 && fail.stdout.includes('✗ q: the failure summary') && fail.stdout.trimEnd().split('\n').some((l) => l.includes('the failure summary')), `[large] 200 KB then a failure line then process.exit(1): the runner exits 1 and its output shows that last line (exit ${fail.status})`)
  }
  // 3. a process the script leaves holding its stdout does not hold the runner
  if (process.platform !== 'win32') {
    const leak = "import { spawn } from 'node:child_process'; import fs from 'node:fs'\nconst c = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 20000)'], { stdio: ['ignore', 1, 'ignore'], detached: true })\nc.unref()\nfs.writeFileSync(new URL('./leak.pid', import.meta.url), String(c.pid))\nconsole.log('✓ q: all checks passed')\n"
    const d = pkg({ 'check:q': 'node q.mjs' }, { 'q.mjs': leak })
    const r = run(d, tmpEnv)
    const pid = Number(fs.readFileSync(path.join(d, 'leak.pid'), 'utf8'))
    expect(r.status === 0 && r.ms < 8000, `[leak] a script that leaves a detached child holding its stdout for 20 s: the runner is done in ${r.ms} ms, exit ${r.status}`)
    try { process.kill(pid, 'SIGKILL') } catch { /* gone */ }
    fs.rmSync(d, { recursive: true, force: true })
  }
  // 4. the LAST line decides: a pass line followed by anything else is not a pass
  {
    const r = one("console.log('✓ q: all checks passed')\nconsole.log('something else, printed after it')\n")
    expect(r.status === 1 && /something else, printed after it/.test(r.stderr), `[last line] a pass line followed by another non-empty line fails, naming that line (exit ${r.status}: ${r.stderr.slice(0, 160)})`)
  }
  // 5. output is forwarded while the script runs, not when it ends
  {
    const d = pkg({ 'check:q': 'node q.mjs' }, { 'q.mjs': "console.log('first line, early')\nawait new Promise((r) => setTimeout(r, 2000))\nconsole.log('✓ q: all checks passed')\n" })
    const times = await new Promise((resolve) => {
      const t0 = Date.now(); let firstAt = null
      const child = spawn(process.execPath, [RUNNER], { env: { ...cleanEnv, ...tmpEnv, DNA_CHECK_JOBS: '1', DNA_CHECKS_PACKAGE_DIR: d }, stdio: ['ignore', 'pipe', 'inherit'] })
      child.stdout.on('data', (b) => { if (firstAt == null && b.toString().includes('first line, early')) firstAt = Date.now() - t0 })
      child.on('exit', () => resolve({ firstAt, endAt: Date.now() - t0 }))
    })
    expect(times.firstAt != null && times.endAt - times.firstAt > 1000, `[live] the first line reaches the runner's stdout while the script is still running (at ${times.firstAt} ms; run ended at ${times.endAt} ms)`)
    fs.rmSync(d, { recursive: true, force: true })
  }
  // 6. the temp file is gone after a pass, a failure, a kill by the watchdog, a signal-killed script
  {
    one("console.log('✓ q: all checks passed')\n")
    expect(leftovers().length === 0, `[temp file] none left after a pass (${JSON.stringify(leftovers())})`)
    one("console.log('  ✗ an assertion'); process.exit(3)\n")
    expect(leftovers().length === 0, `[temp file] none left after a failure (${JSON.stringify(leftovers())})`)
    const hung = one("console.log('✓ q: all checks passed')\nsetInterval(() => {}, 1000)\n", { DNA_CHECK_TIMEOUT_MS: '1000' })
    expect(hung.status === 124 && leftovers().length === 0, `[temp file] none left after the watchdog killed the script (exit ${hung.status}; ${JSON.stringify(leftovers())})`)
    const killed = one("console.log('partial')\nprocess.kill(process.pid, 'SIGKILL')\n")
    expect(killed.status === 1 && /✗ check:q failed \(killed by SIGKILL\)/.test(killed.stderr) && leftovers().length === 0, `[temp file] a script killed by a signal is named, and nothing is left (exit ${killed.status}; ${killed.stderr.trim().slice(0, 100)})`)
  }
  fs.rmSync(scratchTmp, { recursive: true, force: true })
}
// ── nothing to run is an error, never a green run of zero scripts ──
{
  const d = pkg({ test: 'node x.mjs' })
  const r = run(d)
  expect(r.status === 1 && /no check:\* script/.test(r.stderr), `[empty] a package with no check:* script fails, saying nothing was run (got ${r.status}: ${r.stderr.trim()})`)
  fs.rmSync(d, { recursive: true, force: true })
}
// ── this package: `npm test` IS the runner, and every test file is one of its scripts ──
{
  const scripts = JSON.parse(fs.readFileSync(path.join(PKG, 'package.json'), 'utf8')).scripts
  expect(scripts.test === 'node scripts/run-checks.mjs', `[package] "test" runs the watchdog runner (got ${JSON.stringify(scripts.test)})`)
  const commands = Object.entries(scripts).filter(([k]) => k.startsWith('check:')).map(([, v]) => v)
  const unregistered = fs.readdirSync(__dirname).filter((f) => f.endsWith('.test.mjs') && !commands.includes(`node test/${f}`))
  expect(unregistered.length === 0, `[package] every test/*.test.mjs is a check:* script, so \`npm test\` runs it (not registered: ${JSON.stringify(unregistered)})`)
  const missing = commands.map((c) => c.split(/\s+/)[1]).filter((f) => !fs.existsSync(path.join(PKG, f)))
  expect(missing.length === 0, `[package] every check:* script points at a file that exists (missing: ${JSON.stringify(missing)})`)
  expect(/^(node scripts\/pack-manifest\.mjs check && )?node scripts\/license-gate\.mjs && node scripts\/deps-gate\.mjs && npm test$/.test(scripts.prepublishOnly), '[package] prepublishOnly still gates on the licence and `npm test` (and, since #280, on the installed dependencies)')
  // the CI job has its own limit, as the backstop (only checked from inside the monorepo).
  // History: #503 first allowed up to 40, when the suite took 13–22 minutes one script at a time
  // on the 2-vCPU runner (run time varies a lot between runners). That is no longer the ceiling: in
  // Dec 2026 the suite takes a little over 30 minutes on Node 26 and about 40–45 on Node 18.17 on
  // ubuntu-26.04, so the job limit is 75 (#715), and this test accepts 5 to 90 — 90 still rules
  // out GitHub's six-hour default.
  const wf = path.join(PKG, '../../.github/workflows/dna-ci.yml')
  if (fs.existsSync(wf)) {
    // #720 — anchored to the `test:` job: a line of any other job (test-windows' own limit) never answers for it
    const JOB_LIMIT = /^ {2}test:\n(?:(?! {2}\S).*\n)*? {4}timeout-minutes: (\d+)$/m
    const m = JOB_LIMIT.exec(fs.readFileSync(wf, 'utf8'))
    expect(m != null && Number(m[1]) >= 5 && Number(m[1]) <= 90, `[ci] the dna CI job has a timeout-minutes of its own, 5 to 90, never GitHub's six-hour default (got ${m?.[1] ?? 'none'})`)
    const without = 'jobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - run: npm test\n  test-windows:\n    runs-on: windows-latest\n    timeout-minutes: 45\n'
    expect(JOB_LIMIT.exec(without) === null, "[ci] a `test` job with no timeout-minutes is not read as having test-windows' 45 (the negative case)")
    expect(JOB_LIMIT.exec(without.replace('    steps:', '    timeout-minutes: 75\n    steps:'))?.[1] === '75', "[ci] ...and with one, its own value is read")
  } else console.log('  – [ci] no workflow file beside this package (a standalone copy): the job timeout is not checked here')
}

console.log(failures ? `\n✗ run-checks-watchdog: ${failures} failure(s)\n` : '\n✓ run-checks-watchdog: all checks passed\n')
process.exit(failures ? 1 : 0)
