#!/usr/bin/env node
/**
 * Issue #376 — `npm test` (scripts/run-checks.mjs) runs the check scripts several at a time,
 * with every guarantee of the one-at-a-time run (#263, #279, #280):
 *   - every check:* script runs, and the output of two scripts never interleaves;
 *   - a failure stops new scripts from starting; the ones running may end on their own, and
 *     are stopped (killed, named) after a grace period; every failure is named; the exit
 *     code is the first failure's;
 *   - a hang is killed and named, exit 124;
 *   - a missing final line fails, named;
 *   - the serial list runs alone, one by one, after the others, and only when they passed;
 *   - DNA_CHECK_JOBS chooses how many; a bad value is refused; the default is
 *     max(1, min(6, CPUs - 1)).
 * (A script that cannot be started, run two at a time: test/run-checks-start-failure.test.mjs.
 * The one-at-a-time run: test/run-checks-watchdog.test.mjs.)
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn, spawnSync } from 'node:child_process'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const RUNNER = path.join(__dirname, '..', 'scripts', 'run-checks.mjs')
let failures = 0
const expect = (cond, msg, detail) => { if (!cond) { failures++; console.log(`  ✗ ${msg}${detail ? `\n      got: ${detail()}` : ''}`) } else console.log(`  ✓ ${msg}`) }
console.log('\nrun-checks-parallel (issue #376) — several check scripts at a time, the same guarantees')

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-run-checks-par-'))
const tmp = path.join(scratch, 'tmp') // the runner's temp files land here, to be counted
fs.mkdirSync(tmp)
const tmpEnv = { TMPDIR: tmp, TEMP: tmp, TMP: tmp }
const leftovers = () => fs.readdirSync(tmp).filter((f) => f.startsWith('dna-run-checks-'))
let n = 0
/** A throwaway package: `scripts` as given, plus the files they run. */
function pkg(scripts, files = {}, extra = {}) {
  const d = path.join(scratch, `p${n++}`)
  fs.mkdirSync(d)
  fs.writeFileSync(path.join(d, 'package.json'), JSON.stringify({ name: 'fixture', type: 'module', ...extra, scripts }))
  for (const [f, c] of Object.entries(files)) fs.writeFileSync(path.join(d, f), c)
  return d
}
const run = (dir, env = {}) => {
  const t0 = Date.now()
  const base = { ...process.env }
  for (const k of ['DNA_CHECK_JOBS', 'DNA_CHECKS_SERIAL', 'DNA_CHECK_GRACE_MS', 'DNA_CHECK_TIMEOUT_MS']) delete base[k]
  const r = spawnSync(process.execPath, [RUNNER], { encoding: 'utf8', timeout: 90000, env: { ...base, ...tmpEnv, DNA_CHECKS_PACKAGE_DIR: dir, ...env } })
  return { ...r, ms: Date.now() - t0, all: `${r.stdout}${r.stderr}` }
}
/**
 * A script that logs its start and end (ms since the epoch) to ran.log, prints `lines` lines
 * with a pause between them (so two scripts running together WOULD interleave if their output
 * were passed through), writes one line to stderr, then `tail` (default: its summary line).
 */
const script = (name, { ms = 400, lines = 4, tail = `console.log('✓ ${name}: all checks passed')` } = {}) => `import fs from 'node:fs'
const log = (what) => fs.appendFileSync(new URL('./ran.log', import.meta.url), '${name} ' + what + ' ' + Date.now() + '\\n')
log('start')
for (let i = 0; i < ${lines}; i++) { console.log('${name} line ' + i); console.error('${name} err ' + i); await new Promise((r) => setTimeout(r, ${Math.round(ms / Math.max(lines, 1))})) }
console.error('${name} on stderr')
log('end')
${tail}
`
const ranOf = (d) => {
  const f = path.join(d, 'ran.log')
  const rows = fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\n').map((l) => l.split(' ')) : []
  const at = {}
  for (const [name, what, t] of rows) (at[name] ??= {})[what] = Number(t)
  // #404 — the most scripts running at once, counted from the ORDER of the events in the log, not
  // from their clocks: every script appends `start` when it begins and `end` when it is done (one
  // `appendFileSync` each, so the file lists them in the order they happened), and the count is
  // replayed from that order (+1 at a start, -1 at an end). A script is alive from before its
  // `start` to after its `end`, so this can undercount a real overlap by a few milliseconds,
  // never invent one: a runner that holds to its limit always passes, whatever the load.
  // (It replaces a count of the scripts whose [start, end] spans overlapped each one's: with three
  // at a time, d starting as a ends and c ending a moment later puts d inside c's span while c's
  // span also holds a and b — five "at once", never more than three alive.)
  let live = 0, peak = 0
  for (const [, what] of rows) { live += what === 'start' ? 1 : -1; peak = Math.max(peak, live) }
  return { names: [...new Set(rows.map((r) => r[0]))], starts: rows.filter((r) => r[1] === 'start').map((r) => r[0]), at, peak }
}
const readLog = (d) => (fs.existsSync(path.join(d, 'ran.log')) ? fs.readFileSync(path.join(d, 'ran.log'), 'utf8') : '')
const overlap = (a, b) => a && b && a.start < b.end && b.start < a.end
// a script's block: its header, then exactly its own lines, in order, with nothing between
const contiguous = (out, name, lines) => out.includes(`\n> check:${name}\n> node ${name}.mjs\n\n${Array.from({ length: lines }, (_, i) => `${name} line ${i}\n`).join('')}✓ ${name}: all checks passed\n`)

// ── a parallel pass ──
{
  const names = ['a', 'b', 'c', 'd', 'e']
  const d = pkg({ ...Object.fromEntries(names.map((x) => [`check:${x}`, `node ${x}.mjs`])), build: 'node never.mjs', test: 'node never.mjs' },
    { ...Object.fromEntries(names.map((x) => [`${x}.mjs`, script(x, { ms: 800 })])), 'never.mjs': script('NEVER') })
  const r = run(d, { DNA_CHECK_JOBS: '3' })
  const { names: ran, at } = ranOf(d)
  expect(r.status === 0, `[pass] exit 0 when every script passes, 3 at a time (got ${r.status})`, () => r.all.slice(-400))
  expect(JSON.stringify([...ran].sort()) === JSON.stringify(names), '[pass] every check:* script ran, and nothing else ("test", "build")', () => JSON.stringify(ran))
  expect(overlap(at.a, at.b) && overlap(at.a, at.c) && overlap(at.b, at.c), '[pass] the first three ran at the same time', () => JSON.stringify(at))
  // KILLS (#404): the limit raised by one (`active < JOBS` → `active < JOBS + 1` in scripts/run-checks.mjs)
  const most = ranOf(d).peak
  expect(most <= 3, `[pass] never more than 3 at once (at most ${most}, counted from the order of the start and end events)`, () => readLog(d))
  expect(names.every((x) => contiguous(r.stdout, x, 4)), "[pass] each script's output is one block: its name and command, then only its own lines (never interleaved)", () => r.stdout)
  expect(names.every((x) => r.stderr.includes(`${Array.from({ length: 4 }, (_, i) => `${x} err ${i}\n`).join('')}${x} on stderr\n`)), "[pass] each script's stderr is printed too, as one block of its own lines (never interleaved)", () => r.stderr)
  expect(names.every((x) => r.stdout.split(`${x} line 0\n`).length === 2 && r.stderr.split(`${x} err 0\n`).length === 2), '[pass] ...and printed once, when the script ends (not also passed through while it runs)', () => r.stdout)
  expect(/^> run-checks: 5 check script\(s\): 5 up to 3 at a time\. DNA_CHECK_JOBS=1 runs them all one at a time\.$/m.test(r.stdout), '[pass] the plan is stated: how many, how many at a time', () => r.stdout.slice(0, 200))
  expect(/\n✓ 5 check script\(s\) passed\n$/.test(r.stdout), '[pass] the final total, unchanged in form, is the last line', () => r.stdout.slice(-100))
  expect(leftovers().length === 0, '[pass] no temp file is left', () => JSON.stringify(leftovers()))

  // the default: max(1, min(6, CPUs - 1))
  const cpus = typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length
  const def = Math.max(1, Math.min(6, cpus - 1))
  fs.rmSync(path.join(d, 'ran.log'))
  const r2 = run(d)
  expect(r2.status === 0 && (def === 1 ? /\n✓ 5 check script\(s\) passed\n$/.test(r2.stdout) && !/run-checks: 5 check/.test(r2.stdout) : new RegExp(`5 up to ${Math.min(def, 99)} at a time`).test(r2.stdout)), `[default] with DNA_CHECK_JOBS unset, ${def} at a time (${cpus} CPUs)`, () => r2.stdout.slice(0, 200))
  // one at a time: the run as before — in order, no plan line, live, no overlap
  fs.rmSync(path.join(d, 'ran.log'))
  const r3 = run(d, { DNA_CHECK_JOBS: '1' })
  const o3 = ranOf(d)
  expect(r3.status === 0 && JSON.stringify(o3.starts) === JSON.stringify(names) && names.every((x, i) => i === 0 || o3.at[names[i - 1]].end <= o3.at[x].start), '[jobs=1] one at a time, in package.json order, none overlapping', () => JSON.stringify(o3.at))
  expect(!/run-checks:/.test(r3.stdout) && r3.stdout.startsWith('\n> check:a\n> node a.mjs\n\n') && /\n✓ 5 check script\(s\) passed\n$/.test(r3.stdout), '[jobs=1] the output is as before #376: no plan line, each script announced as it starts', () => r3.stdout.slice(0, 200))
  for (const bad of ['0', 'abc', '-2', '1.5', ' ', '\t']) {
    fs.rmSync(path.join(d, 'ran.log'), { force: true })
    const rb = run(d, { DNA_CHECK_JOBS: bad })
    expect(rb.status === 1 && rb.stderr.includes(`DNA_CHECK_JOBS=${JSON.stringify(bad)} is not a whole number of 1 or more — nothing was run`) && ranOf(d).names.length === 0, `[jobs] DNA_CHECK_JOBS=${bad} is refused, named, and nothing runs (exit ${rb.status})`, () => rb.stderr)
  }
}

// ── one failure among parallel scripts ──
{
  const d = pkg({ 'check:fail': 'node fail.mjs', 'check:slow': 'node slow.mjs', 'check:x': 'node x.mjs', 'check:y': 'node y.mjs' },
    { 'fail.mjs': script('fail', { ms: 200, lines: 2, tail: "console.log('  ✗ an assertion'); process.exit(3)" }), 'slow.mjs': script('slow', { ms: 1500 }), 'x.mjs': script('x'), 'y.mjs': script('y') })
  const r = run(d, { DNA_CHECK_JOBS: '2' })
  const { names: ran } = ranOf(d)
  expect(r.status === 3, `[fail] exit with the failing script's own code (got ${r.status})`, () => r.all.slice(-400))
  expect(JSON.stringify([...ran].sort()) === JSON.stringify(['fail', 'slow']), '[fail] no new script starts after the failure', () => JSON.stringify(ran))
  expect(/✗ check:fail failed \(exit 3\)\n/.test(r.stderr) && r.stdout.includes('\n> check:fail\n> node fail.mjs\n\nfail line 0\nfail line 1\n  ✗ an assertion\n'), "[fail] the failing script is named, and its output printed", () => r.all)
  expect(contiguous(r.stdout, 'slow', 4), '[fail] the script already running ends on its own (within the grace period), and its output is printed', () => r.stdout)
  expect(/✗ run-checks: 1 of 4 check script\(s\) failed: check:fail \(exit 3\)\./.test(r.stderr) && /2 not run, because of the failure: check:x, check:y\./.test(r.stderr) && /Exit 3: the code of check:fail, the first to fail/.test(r.stderr), '[fail] the end names the failure and every script not run', () => r.stderr)
  expect(!/check script\(s\) passed/.test(r.stdout), '[fail] no "passed" total')
  expect(leftovers().length === 0, '[fail] no temp file is left', () => JSON.stringify(leftovers()))
}
// ── two failures: both named, the exit code is the first's ──
{
  const d = pkg({ 'check:late': 'node late.mjs', 'check:early': 'node early.mjs', 'check:z': 'node z.mjs' },
    { 'late.mjs': script('late', { ms: 900, tail: 'process.exit(5)' }), 'early.mjs': script('early', { ms: 200, tail: 'process.exit(3)' }), 'z.mjs': script('z') })
  const r = run(d, { DNA_CHECK_JOBS: '2' })
  expect(r.status === 3, `[fail x2] the exit code is the FIRST failure's (early, exit 3), not the first in package.json (late, 5) (got ${r.status})`, () => r.all.slice(-300))
  expect(/✗ run-checks: 2 of 3 check script\(s\) failed: check:early \(exit 3\); check:late \(exit 5\)\./.test(r.stderr) && /1 not run, because of the failure: check:z\./.test(r.stderr), '[fail x2] both failures are named, in the order they happened, and the one not run', () => r.stderr)
}
// ── a missing final line among parallel scripts ──
{
  for (const [what, tail, said] of [['prints no summary', "console.log('ran q')", /"ran q"/], ['prints its summary to stderr only', "console.error('✓ q: all checks passed')", /"q line 1"/]]) {
    const d = pkg({ 'check:q': 'node q.mjs', 'check:ok': 'node ok.mjs', 'check:after': 'node after.mjs' }, { 'q.mjs': script('q', { ms: 100, lines: 2, tail }), 'ok.mjs': script('ok', { ms: 600 }), 'after.mjs': script('after') })
    const r = run(d, { DNA_CHECK_JOBS: '2' })
    expect(r.status === 1 && /✗ check:q exited 0 but did not print its final pass line/.test(r.stderr) && said.test(r.stderr) && /1 not run, because of the failure: check:after\./.test(r.stderr) && !ranOf(d).names.includes('after'), `[quiet] a script that exits 0 and ${what} fails the run, named (exit ${r.status})`, () => r.stderr)
  }
}
// ── a hang among parallel scripts: killed, named, 124 ──
{
  const hang = script('hang', { ms: 100, lines: 1, tail: "console.log('✓ all checks passed')\nsetInterval(() => {}, 1000) // printed its verdict, never exits" })
  const d = pkg({ 'check:a': 'node a.mjs', 'check:hang': 'node hang.mjs', 'check:b': 'node b.mjs', 'check:c': 'node c.mjs' }, { 'a.mjs': script('a'), 'hang.mjs': hang, 'b.mjs': script('b'), 'c.mjs': script('c') })
  const r = run(d, { DNA_CHECK_JOBS: '3', DNA_CHECK_TIMEOUT_MS: '2500' })
  expect(r.status === 124, `[hang] exit 124 (got ${r.status}, after ${r.ms} ms)`, () => r.all.slice(-400))
  expect(r.ms < 20000, `[hang] the run ends shortly after the limit (${r.ms} ms with a 2,500 ms limit)`)
  expect(/✗ check:hang did not exit within 2500 ms and was killed — a HANG/.test(r.stderr) && /1 of 4 check script\(s\) failed: check:hang \(did not exit within 2500 ms, killed \(a hang\)\)/.test(r.stderr) && /Exit 124: the code of check:hang/.test(r.stderr), '[hang] the script that hung is named, at the time and at the end', () => r.stderr)
  expect(r.stdout.includes('\n> check:hang\n> node hang.mjs\n\nhang line 0\n✓ all checks passed\n'), '[hang] what it printed before hanging is kept, as its block', () => r.stdout)
  expect(['a', 'b', 'c'].every((x) => contiguous(r.stdout, x, 4)), '[hang] the scripts beside it ran and passed, their output whole', () => r.stdout)
}
// ── after a failure, a script still running past the grace period is stopped, named, with what it started ──
if (process.platform !== 'win32') {
  const long = "import { spawn } from 'node:child_process'; import fs from 'node:fs'\nconst c = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })\nfs.writeFileSync(new URL('./child.pid', import.meta.url), String(c.pid))\nconsole.log('long started')\nsetInterval(() => {}, 1000)\n"
  const d = pkg({ 'check:long': 'node long.mjs', 'check:fail': 'node fail.mjs', 'check:never': 'node never.mjs' },
    { 'long.mjs': long, 'fail.mjs': script('fail', { ms: 600, lines: 1, tail: 'process.exit(4)' }), 'never.mjs': script('never') })
  const r = run(d, { DNA_CHECK_JOBS: '2', DNA_CHECK_GRACE_MS: '700' })
  const pid = Number(fs.readFileSync(path.join(d, 'child.pid'), 'utf8'))
  const alive = () => { try { process.kill(pid, 0); return true } catch { return false } }
  for (let i = 0; i < 50 && alive(); i++) spawnSync(process.execPath, ['-e', 'setTimeout(() => {}, 100)'])
  expect(r.status === 4 && r.ms < 20000, `[grace] exit 4, the failure's code — not 124, and not a wait for the 120 s watchdog (exit ${r.status} after ${r.ms} ms)`, () => r.all.slice(-400))
  expect(/✗ check:long was stopped after 700 ms because check:fail had failed — killed before its end, not a failure of its own/.test(r.stderr) && /1 stopped after the first failure, before their end \(not failures of their own\): check:long\./.test(r.stderr) && /1 of 3 check script\(s\) failed: check:fail \(exit 4\)/.test(r.stderr) && /1 not run, because of the failure: check:never\./.test(r.stderr), '[grace] the stopped script is named as stopped, the failure as the failure, the rest as not run', () => r.stderr)
  expect(r.stdout.includes('\n> check:long\n> node long.mjs\n\nlong started\n'), "[grace] the stopped script's output is printed", () => r.stdout)
  expect(!alive(), `[grace] a process the stopped script started is killed with it (child ${pid})`)
  if (alive()) try { process.kill(pid, 'SIGKILL') } catch { /* gone */ }
  expect(leftovers().length === 0, '[grace] no temp file is left', () => JSON.stringify(leftovers()))
}
// ── the serial list: alone, one by one, after the others, only when they passed ──
{
  const names = ['p1', 's1', 'p2', 's2', 'p3']
  const files = Object.fromEntries(names.map((x) => [`${x}.mjs`, script(x, { ms: 500 })]))
  const scripts = Object.fromEntries(names.map((x) => [`check:${x}`, `node ${x}.mjs`]))
  const d = pkg(scripts, files)
  const r = run(d, { DNA_CHECK_JOBS: '3', DNA_CHECKS_SERIAL: 'check:s2, check:s1' })
  const { starts, at } = ranOf(d)
  expect(r.status === 0, `[serial] exit 0 (got ${r.status})`, () => r.all.slice(-400))
  const lastParallelEnd = Math.max(at.p1.end, at.p2.end, at.p3.end)
  expect(at.s1.start >= lastParallelEnd && at.s2.start >= at.s1.end, '[serial] the serial scripts start after every other script ended, one after the other', () => JSON.stringify(at))
  expect(JSON.stringify(starts.slice(3)) === JSON.stringify(['s1', 's2']), '[serial] ...in package.json order, not the order of the list', () => JSON.stringify(starts))
  expect(/5 check script\(s\): 3 up to 3 at a time, then 2 alone, one by one \(the serial list: check:s1, check:s2\)/.test(r.stdout), '[serial] the plan names them', () => r.stdout.slice(0, 300))
  expect(/\n> check:s1\n> node s1\.mjs\n\ns1 line 0\n/.test(r.stdout) && /s1 on stderr/.test(r.stderr), '[serial] a serial script is announced and its output passes through as with one job', () => r.stdout)

  // jobs=1: the serial list changes nothing — package.json order
  fs.rmSync(path.join(d, 'ran.log'))
  const r1 = run(d, { DNA_CHECK_JOBS: '1', DNA_CHECKS_SERIAL: 'check:s1,check:s2' })
  expect(r1.status === 0 && JSON.stringify(ranOf(d).starts) === JSON.stringify(names), '[serial] with DNA_CHECK_JOBS=1 every script runs in package.json order', () => JSON.stringify(ranOf(d).starts))

  // a failure in the parallel batch: the serial scripts are not run, and are named
  const df = pkg({ ...scripts, 'check:p2': 'node bad.mjs' }, { ...files, 'bad.mjs': script('p2', { ms: 100, tail: 'process.exit(2)' }) })
  const rf = run(df, { DNA_CHECK_JOBS: '3', DNA_CHECKS_SERIAL: 'check:s1,check:s2' })
  expect(rf.status === 2 && !ranOf(df).names.includes('s1') && !ranOf(df).names.includes('s2') && /2 not run, because of the failure: check:s1, check:s2\./.test(rf.stderr), '[serial] after a failure in the parallel batch the serial scripts do not run, and are named', () => rf.stderr)

  // a failure in a serial script: the ones after it are not run, and are named
  const ds = pkg(scripts, { ...files, 's1.mjs': script('s1', { ms: 100, tail: 'process.exit(6)' }) })
  const rs = run(ds, { DNA_CHECK_JOBS: '3', DNA_CHECKS_SERIAL: 'check:s1,check:s2' })
  expect(rs.status === 6 && !ranOf(ds).names.includes('s2') && /✗ check:s1 failed \(exit 6\)/.test(rs.stderr) && /1 not run, because of the failure: check:s2\./.test(rs.stderr), '[serial] a serial script that fails stops the run there, and the one after it is named', () => rs.stderr)

  // a name on the list that is no script: refused before anything runs
  const dn = pkg(scripts, files)
  const rn = run(dn, { DNA_CHECK_JOBS: '3', DNA_CHECKS_SERIAL: 'check:s1,check:gone' })
  expect(rn.status === 1 && /the serial list \(DNA_CHECKS_SERIAL\) names "check:gone", which is not a check:\* script/.test(rn.stderr) && ranOf(dn).names.length === 0, '[serial] a name on the serial list that is not a check script is refused, named, and nothing runs', () => rn.stderr)
  // the built-in list is checked the same way on this package (recognised by its name)
  const dp = pkg(scripts, files, { name: '@calibrate-ds/dna' })
  const rp = run(dp, { DNA_CHECK_JOBS: '3' })
  expect(rp.status === 1 && /the serial list \(SERIAL in scripts\/run-checks\.mjs\) names "check:/.test(rp.stderr) && ranOf(dp).names.length === 0, "[serial] the runner's own SERIAL list is checked against this package's scripts", () => rp.stderr)
}
// ── stdout and stderr in ONE pipe (`npm test 2>&1 | tee log`): every block stays whole (review of #376) ──
// Two writes to one pipe, one per stream, can otherwise land in either order, even mid-line.
if (process.platform === 'win32') console.log('  • NOT EXERCISED on win32: [one pipe] (needs a POSIX shell for 2>&1)')
else {
  const names = Array.from({ length: 8 }, (_, i) => `big${i}`)
  const LINES = 2500 // ~250 KB of stdout each
  const pad = 'x'.repeat(90)
  const body = (name) => `import fs from 'node:fs'
for (let i = 0; i < ${LINES}; i++) {
  fs.writeSync(1, '${name} out ' + i + ' ${pad}\\n')
  if (i % 250 === 0) { fs.writeSync(2, '${name} err ' + i + '\\n'); await new Promise((r) => setTimeout(r, 5)) }
}
fs.writeSync(1, '✓ ${name}: all checks passed\\n')
`
  const d = pkg(Object.fromEntries(names.map((x) => [`check:${x}`, `node ${x}.mjs`])), Object.fromEntries(names.map((x) => [`${x}.mjs`, body(x)])))
  const base = { ...process.env }
  for (const k of ['DNA_CHECK_JOBS', 'DNA_CHECKS_SERIAL', 'DNA_CHECK_GRACE_MS', 'DNA_CHECK_TIMEOUT_MS']) delete base[k]
  const r = spawnSync('/bin/sh', ['-c', `"${process.execPath}" "${RUNNER}" 2>&1`], { encoding: 'utf8', timeout: 90000, maxBuffer: 256 * 1024 * 1024, env: { ...base, ...tmpEnv, DNA_CHECKS_PACKAGE_DIR: d, DNA_CHECK_JOBS: '4' } })
  const block = (x) => {
    let out = `\n> check:${x}\n> node ${x}.mjs\n\n`
    for (let i = 0; i < LINES; i++) out += `${x} out ${i} ${pad}\n`
    out += `✓ ${x}: all checks passed\n`
    for (let i = 0; i < LINES; i += 250) out += `${x} err ${i}\n`
    return out
  }
  const broken = names.filter((x) => !r.stdout.includes(block(x)))
  expect(r.status === 0 && broken.length === 0, `[one pipe] 8 scripts of ~250 KB, 4 at a time, stdout and stderr into one pipe: every block is whole — its stdout, then its stderr, nothing between (exit ${r.status}; broken: ${JSON.stringify(broken)})`, () => r.stdout.slice(-300))
  expect(/\n✓ 8 check script\(s\) passed\n$/.test(r.stdout), '[one pipe] ...and the total is the last line', () => r.stdout.slice(-200))
}

// ── #404. the three small lines that go through the ordered output chain, in ONE pipe ──
// `npm test 2>&1 | tee log`: the `✗` verdict line of a script (`say` in `settle`), the wait
// before the serial phase (`await outChain`) and the final total must each come AFTER the large
// blocks queued before them. Nothing here depends on how fast anything runs, because the
// harness is the pipe's reader and does not read until the runner has nothing left to queue:
//   - each block is ~3 MB, far over a pipe's capacity, so when the small line is queued the
//     block is still (mostly) waiting in the runner — it CANNOT have been flushed yet;
//   - only then does the harness read. A runner that orders its output prints the same bytes
//     however late the reader comes; one that lets a small line past the queue prints it
//     within the first chunk of the waiting block.
// (How long the harness waits only decides whether a broken runner is CAUGHT, never whether a
// correct one passes: it waits until the scripts' own `.done` files exist, then 800 ms more,
// or, for a runner that already started the serial script, 100 ms after that.)
// KILLS (each applied once to scripts/run-checks.mjs, see the issue):
//   V1  `say` in `settle` writes with `console.error` instead of through the chain  → [ordered verdict]
//   S1  `await outChain` before the serial loop removed                              → [serial]
//   S2  S1 plus the final total written with `console.log`                           → [serial]
// (The total alone, as `console.log`, is an equivalent mutant: the chain is already drained when
// it is written. `await emit(…)` there only waits for the write.)
if (process.platform === 'win32') console.log('  • NOT EXERCISED on win32: [ordered] (needs a POSIX shell for 2>&1)')
else {
  const LINES = 30000 // ~3 MB per block
  const pad = 'x'.repeat(90)
  const blockOf = (name) => Array.from({ length: LINES }, (_, i) => `${name} out ${i} ${pad}\n`).join('')
  // prints its block, marks itself done, then ends as `exit` says (null: with its summary line)
  const bigScript = (name, exit = null) => `import fs from 'node:fs'
const pad = '${pad}'
let s = ''
for (let i = 0; i < ${LINES}; i++) s += '${name} out ' + i + ' ' + pad + '\\n'
fs.writeSync(1, s)
${exit == null ? `fs.writeSync(1, '✓ ${name}: all checks passed\\n')` : ''}
fs.writeFileSync(new URL('./${name}.done', import.meta.url), '')
${exit == null ? '' : `process.exit(${exit})`}
`
  const serialScript = `import fs from 'node:fs'
fs.writeFileSync(new URL('./s1.started', import.meta.url), '')
console.log('s1 line 0')
console.log('✓ s1: all checks passed')
`
  /** The runner with stdout and stderr in one pipe, read by this process only once it has queued everything. */
  const inOnePipe = (dir, env, { done, started }) => new Promise((resolve) => {
    const base = { ...process.env }
    for (const k of ['DNA_CHECK_JOBS', 'DNA_CHECKS_SERIAL', 'DNA_CHECK_GRACE_MS', 'DNA_CHECK_TIMEOUT_MS']) delete base[k]
    const c = spawn('/bin/sh', ['-c', `"${process.execPath}" "${RUNNER}" 2>&1`], { stdio: ['ignore', 'pipe', 'inherit'], env: { ...base, ...tmpEnv, DNA_CHECKS_PACKAGE_DIR: dir, ...env } })
    const chunks = []
    const has = (f) => fs.existsSync(path.join(dir, f))
    const t0 = Date.now()
    let allDoneAt = null, startedAt = null, reading = false, startedBeforeReading = false
    const timer = setTimeout(() => c.kill('SIGKILL'), 120000)
    const tick = setInterval(() => {
      if (allDoneAt == null && done.every(has)) allDoneAt = Date.now()
      if (startedAt == null && started && has(started)) startedAt = Date.now()
      const go = (allDoneAt != null && Date.now() - allDoneAt >= 800) || (startedAt != null && Date.now() - startedAt >= 100) || Date.now() - t0 >= 30000
      if (go && !reading) { reading = true; startedBeforeReading = startedAt != null; clearInterval(tick); c.stdout.on('data', (b) => chunks.push(b)) }
    }, 20)
    c.on('close', (status) => { clearTimeout(timer); clearInterval(tick); resolve({ status, out: Buffer.concat(chunks).toString('utf8'), startedBeforeReading }) })
  })
  const at = (out, s) => out.indexOf(s)

  // [ordered verdict] a failing script's block, then its `✗` line, then the end summary; a passing one's block whole
  {
    const d = pkg({ 'check:ok': 'node ok.mjs', 'check:bad': 'node bad.mjs' }, { 'ok.mjs': bigScript('ok'), 'bad.mjs': bigScript('bad', 3) })
    const r = await inOnePipe(d, { DNA_CHECK_JOBS: '2' }, { done: ['ok.done', 'bad.done'] })
    const header = (x) => `\n> check:${x}\n> node ${x}.mjs\n\n`
    const verdict = at(r.out, '✗ check:bad failed (exit 3)')
    const summary = at(r.out, '✗ run-checks: 1 of 2 check script(s) failed')
    expect(r.status === 3, `[ordered verdict] exit 3, the failing script's code (got ${r.status})`, () => r.out.slice(-300))
    expect(r.out.includes(`${header('bad')}${blockOf('bad')}`) && r.out.includes(`${header('ok')}${blockOf('ok')}✓ ok: all checks passed\n`), '[ordered verdict] each ~3 MB block is whole in the pipe: its header, then only its own lines')
    expect(verdict > at(r.out, `bad out ${LINES - 1} `), `[ordered verdict] the ✗ line comes after the end of the failing script's own ~3 MB block, which was queued just before it (verdict at ${verdict}, block ends at ${at(r.out, `bad out ${LINES - 1} `)})`)
    expect(summary > verdict && /\n$/.test(r.out) && r.out.trimEnd().endsWith('the first to fail. DNA_CHECK_JOBS=1 runs the scripts one at a time.'), '[ordered verdict] the end summary comes after the ✗ line and is the last thing printed')
    expect(leftovers().length === 0, '[ordered verdict] no temp file is left', () => JSON.stringify(leftovers()))
  }
  // [serial] two ~3 MB blocks, then a serial script, then the total: in that order
  {
    const d = pkg({ 'check:p1': 'node p1.mjs', 'check:p2': 'node p2.mjs', 'check:s1': 'node s1.mjs' }, { 'p1.mjs': bigScript('p1'), 'p2.mjs': bigScript('p2'), 's1.mjs': serialScript })
    const r = await inOnePipe(d, { DNA_CHECK_JOBS: '2', DNA_CHECKS_SERIAL: 'check:s1' }, { done: ['p1.done', 'p2.done'], started: 's1.started' })
    const serialAt = at(r.out, '\n> check:s1\n> node s1.mjs\n')
    const total = at(r.out, '\n✓ 3 check script(s) passed\n')
    expect(r.status === 0, `[ordered serial] exit 0 (got ${r.status})`, () => r.out.slice(-300))
    expect(!r.startedBeforeReading, '[ordered serial] the serial script did not start while the blocks were still waiting to be printed (the runner waits for its output chain)')
    expect(['p1', 'p2'].every((x) => r.out.includes(`\n> check:${x}\n> node ${x}.mjs\n\n${blockOf(x)}✓ ${x}: all checks passed\n`)), '[ordered serial] both ~3 MB blocks are whole in the pipe')
    expect(serialAt > at(r.out, '✓ p1: all checks passed') && serialAt > at(r.out, '✓ p2: all checks passed'), `[ordered serial] the serial script is announced after the end of both blocks (at ${serialAt}; blocks end at ${at(r.out, '✓ p1: all checks passed')} and ${at(r.out, '✓ p2: all checks passed')})`)
    expect(total > at(r.out, '✓ s1: all checks passed') && r.out.endsWith('\n✓ 3 check script(s) passed\n'), '[ordered serial] the final total comes after the serial script output and is the last line')
    expect(leftovers().length === 0, '[ordered serial] no temp file is left', () => JSON.stringify(leftovers()))
  }
}

// ── the runner's own settings set in the shell do not leak into its tests (review of #376) ──
{
  const env = { ...process.env, DNA_CHECKS_SERIAL: 'bogus', DNA_CHECK_GRACE_MS: '1', DNA_CHECK_JOBS: '3', DNA_CHECK_TIMEOUT_MS: '1' }
  const runs = await Promise.all(['run-checks-watchdog', 'run-checks-start-failure'].map((t) => new Promise((resolve) => {
    const c = spawn(process.execPath, [path.join(__dirname, `${t}.test.mjs`)], { env, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = ''
    c.stdout.on('data', (b) => { out += b }); c.stderr.on('data', (b) => { out += b })
    const timer = setTimeout(() => c.kill('SIGKILL'), 240000)
    c.on('exit', (code) => { clearTimeout(timer); resolve({ t, code, out }) })
  })))
  for (const { t, code, out } of runs) expect(code === 0 && out.includes(`✓ ${t}: all checks passed`), `[env] ${t} passes with DNA_CHECKS_SERIAL=bogus, DNA_CHECK_GRACE_MS, DNA_CHECK_JOBS and DNA_CHECK_TIMEOUT_MS set in the shell (exit ${code})`, () => out.split('\n').filter((l) => l.startsWith('  ✗')).slice(0, 3).join(' | ') || out.slice(-300))
}

// ── this package: every built-in serial entry is a real check script (the check above, on the real package.json) ──
{
  const real = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'))
  const src = fs.readFileSync(RUNNER, 'utf8')
  const block = /const SERIAL = \{\n([\s\S]*?)\n\}/.exec(src)?.[1] ?? ''
  const entries = [...block.matchAll(/^ {2}'(check:[\w:-]+)': '((?:[^'\\]|\\.)+)',$/gm)]
  const lines = block.split('\n').filter((l) => l.trim())
  expect(entries.length > 0 && entries.length === lines.length, `[package] every SERIAL entry is one line, a script name and a reason (${entries.length} of ${lines.length} lines)`)
  const unknown = entries.map((e) => e[1]).filter((k) => !(k in real.scripts))
  expect(unknown.length === 0, `[package] every SERIAL entry is a check script of this package (unknown: ${JSON.stringify(unknown)})`)
}

fs.rmSync(scratch, { recursive: true, force: true })
console.log(failures ? `\n✗ run-checks-parallel: ${failures} failure(s)\n` : '\n✓ run-checks-parallel: all checks passed\n')
process.exit(failures ? 1 : 0)
