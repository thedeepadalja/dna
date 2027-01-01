#!/usr/bin/env node
/**
 * `npm test` — runs every `check:*` script of package.json, several at a time (issue #376),
 * each under a watchdog (issue #263).
 *
 * `npm test` used to be one long `npm run check:a && npm run check:b && …` line. That has
 * no notion of time: on a CI run a test script printed "all checks passed" and then hung
 * inside its own `process.exit(0)`, and the job sat silent for 25 minutes with nothing to
 * say which of the ~100 scripts it was in. Here every script gets a time limit; one that
 * does not exit within it is KILLED and NAMED, and the run fails.
 *
 * What every run guarantees:
 *   - the scripts are the `check:*` entries of package.json's "scripts" (so adding a test is
 *     one line in one place, and a script that is defined cannot be left out of the run);
 *   - exit 0 only when every script exited 0 and printed its final line;
 *   - a script killed by the watchdog is named, and the runner exits 124 (the `timeout(1)`
 *     convention);
 *   - exit 0 is not enough (issue #280): a script that dies quietly (an exception swallowed by
 *     a handler it installed, an `await` that never settles and a loop that drains) can exit 0
 *     without having reached its end. Every script ends with a summary line, so a script whose
 *     last non-empty line of stdout is not one fails the run, named, with exit 1 (FINAL_LINE);
 *   - a script that cannot be started at all (issue #279: the command too long for the system,
 *     the temp output file not creatable, the working directory gone) is named — `✗ <name> could
 *     not be started (<error>)` — and the run fails with exit 1, never with a stack trace;
 *   - a script that is not run, or is stopped before its end, is named.
 *
 * How many at a time (issue #376). DNA_CHECK_JOBS=<n> (a whole number, 1 or more); the default
 * is max(1, min(6, available CPUs - 1)).
 *   - DNA_CHECK_JOBS=1 is the run as it was before #376, exactly: one script after another in
 *     package.json order, each one's stdout forwarded while it runs, its stderr going straight
 *     to the terminal; stop at the first failure, with that script's own exit code.
 *   - More than 1: up to N scripts run at once, in package.json order, except those on the
 *     SERIAL list below, which run alone, one by one (output forwarded live, as with 1), after
 *     all the others have passed. A script run alongside others has its stdout and its stderr
 *     captured, and printed as one block (`> name`, `> command`, its stdout, then its stderr)
 *     when it ends, so lines of two scripts never interleave.
 *     On the first failure no new script is started. The scripts still running are given
 *     GRACE_MS to end on their own (their result counts: one that fails is a failure too);
 *     any still running then is killed and named as stopped (not a failure of its own). The
 *     end of the run names every failure, every stopped script and every script never
 *     started, and the runner exits with the code of the FIRST failure (the first to be
 *     detected, in time), so with a single failure that is its own code, as before.
 *
 *   node scripts/run-checks.mjs
 *   DNA_CHECK_JOBS=1 node scripts/run-checks.mjs              # one at a time (as before #376)
 *   DNA_CHECK_TIMEOUT_MS=300000 node scripts/run-checks.mjs   # a slower machine (the SLOW
 *                                                             # scripts below get a multiple of it)
 *   DNA_CHECKS_PACKAGE_DIR=<dir> node scripts/run-checks.mjs  # another package.json (the
 *                                                             # runner's own tests)
 *   DNA_CHECKS_SERIAL=check:a,check:b                         # replaces the SERIAL list (the
 *                                                             # runner's own tests)
 *   DNA_CHECK_GRACE_MS=<ms>                                   # the grace period after a failure
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const PKG_DIR = process.env.DNA_CHECKS_PACKAGE_DIR || path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
// Two minutes: most scripts take seconds on a laptop and well under a minute on a CI runner, but
// a few take 79–128 s on the ubuntu-26.04 runner — those are listed in SLOW below and get a
// multiple of this. Generous on purpose — this catches a hang, not a slow test.
const DEFAULT_TIMEOUT_MS = 120_000
const envLimit = Number(process.env.DNA_CHECK_TIMEOUT_MS)
const TIMEOUT_MS = Number.isFinite(envLimit) && envLimit > 0 ? envLimit : DEFAULT_TIMEOUT_MS
const HANG_EXIT_CODE = 124
// After the first failure (more than one job): how long the scripts already running may take
// to end on their own before they are killed.
const envGrace = Number(process.env.DNA_CHECK_GRACE_MS)
const GRACE_MS = Number.isFinite(envGrace) && envGrace >= 0 ? envGrace : 15_000
// The final line of a script that ran to its end, in the three forms the ~130 scripts use:
// `✓ <name>: all checks passed`, `all <name> checks passed` / `all passed`, and a bare `ok`.
// It starts in column 0: the per-assertion lines (`  ✓ …`, `  • NOT EXERCISED …`) are
// indented, so a script that stops after its fifth assertion does not satisfy this.
// KNOWN LIMIT (accepted, not fixed here): 37 scripts also print column-0 `✓ …` lines in the
// middle of a run (the output of the CLI they call in-process), so for those a quiet death right
// after such a line still passes. The rule catches the common case, not every one.
const FINAL_LINE = /^(✓|all |ok$)/

// Scripts that must not run alongside others (issue #376 audit): they run alone, one by one,
// after the parallel batch. Each with the shared resource that is the reason.
const SERIAL = {
  'check:rendered-spawn-failure': 'plants and removes a stub node_modules/puppeteer-core in this package (test/fixtures/puppeteer-stub.mjs)',
  'check:rendered-foreign-server': 'plants and removes a stub node_modules/puppeteer-core in this package; binds the fixed ports 5874 and 5875',
  'check:rendered-routes-shape': 'plants and removes a stub node_modules/puppeteer-core in this package; binds the fixed ports 5885 and 5886',
  'check:rendered-chrome-lookup': 'plants and removes a stub node_modules/puppeteer-core in this package, and its puppeteer-core-missing cases need none installed, so no other test may plant one meanwhile',
  'check:puppeteer-stub': 'runs the three planting tests above and asserts node_modules/puppeteer-core is as it found it',
  'check:git-no-shell': 'timing-sensitive: fake gits that block until a 300/400 ms timeout kills them; flaked and hit the watchdog under load',
  'check:config-import-unfollowed': 'timing-sensitive: a known flake under load (issue #376)',
}

// Scripts measured to need more than the limit on a CI runner — slow, not hung: each gets its
// `factor` times the limit (DNA_CHECK_TIMEOUT_MS or the default), so the watchdog still catches a
// hang in them, only later. Keep the list short and each entry measured; raising the limit for
// everyone would let a hang anywhere sit longer.
const SLOW = {
  'check:monorepo-hook-blocks': { factor: 2, reason: 'some 60 real commits through the hook (3 dna runs each) and ~90 dna runs: 99.5s on the ubuntu-26.04 runner with Node 26 (run 48119331358), killed at 120s with Node 18.17, which runs it 1.15–1.3x slower; ~40s on a laptop' },
  'check:allow-scope': { factor: 2, reason: '79s on the ubuntu-26.04 runner with Node 26, 96s with Node 18.17 (run 48119331358)' },
  'check:check-json': { factor: 2, reason: '83s on the ubuntu-26.04 runner with Node 26 (run 48119331358); Node 18.17 runs dna 1.15–1.3x slower' },
}
const limitOf = (name) => TIMEOUT_MS * (SLOW[name]?.factor ?? 1)

const fail = (msg) => { console.error(`✗ run-checks: ${msg}`); process.exit(1) }

const manifest = JSON.parse(fs.readFileSync(path.join(PKG_DIR, 'package.json'), 'utf8'))
const scripts = manifest.scripts || {}
const checks = Object.keys(scripts).filter((name) => name.startsWith('check:'))
if (!checks.length) fail(`no check:* script in ${path.join(PKG_DIR, 'package.json')} — nothing was run`)

const jobsEnv = process.env.DNA_CHECK_JOBS
if (jobsEnv != null && jobsEnv !== '' && !/^[1-9]\d*$/.test(jobsEnv.trim())) fail(`DNA_CHECK_JOBS=${JSON.stringify(jobsEnv)} is not a whole number of 1 or more — nothing was run. Set DNA_CHECK_JOBS=1 to run the scripts one at a time, or unset it for the default.`)
const cpus = typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length // Node 18.17 has no availableParallelism
const JOBS = jobsEnv != null && jobsEnv.trim() !== '' ? Number(jobsEnv.trim()) : Math.max(1, Math.min(6, cpus - 1))

// Optional CI sharding: DNA_CHECK_SHARD=<i>/<total> (1-indexed). Unset runs every script.
// Parallel scripts are partitioned round-robin (index % total === i - 1); the SERIAL scripts
// run on the final shard (i === total) so they never race across concurrent CI runners.
const shardEnv = (process.env.DNA_CHECK_SHARD || '').trim()
let SHARD = null
if (shardEnv) {
  const m = /^([1-9]\d*)\/([1-9]\d*)$/.exec(shardEnv)
  if (!m || Number(m[1]) > Number(m[2])) fail(`DNA_CHECK_SHARD=${JSON.stringify(shardEnv)} must be <i>/<total> with 1 <= i <= total — nothing was run.`)
  SHARD = { index: Number(m[1]), total: Number(m[2]) }
}

// The serial list: DNA_CHECKS_SERIAL replaces it. A name on it that is not a check script is an
// error (a renamed script would otherwise silently start running alongside the others) —
// checked for the built-in list only on this package (by its name), since another package
// (a test fixture) has its own scripts.
const serialFromEnv = process.env.DNA_CHECKS_SERIAL != null
const serialNames = serialFromEnv ? process.env.DNA_CHECKS_SERIAL.split(',').map((s) => s.trim()).filter(Boolean) : Object.keys(SERIAL)
if (serialFromEnv || manifest.name === '@calibrate-ds/dna') {
  const unknown = serialNames.filter((n) => !checks.includes(n))
  if (unknown.length) fail(`the serial list (${serialFromEnv ? 'DNA_CHECKS_SERIAL' : 'SERIAL in scripts/run-checks.mjs'}) names ${unknown.map((n) => JSON.stringify(n)).join(', ')}, which ${unknown.length === 1 ? 'is not a check:* script' : 'are not check:* scripts'} in ${path.join(PKG_DIR, 'package.json')} — nothing was run. Rename or remove the entry.`)
}
const serial = new Set(serialNames)
if (manifest.name === '@calibrate-ds/dna') {
  const unknown = Object.keys(SLOW).filter((n) => !checks.includes(n))
  if (unknown.length) fail(`the slow list (SLOW in scripts/run-checks.mjs) names ${unknown.map((n) => JSON.stringify(n)).join(', ')}, which ${unknown.length === 1 ? 'is not a check:* script' : 'are not check:* scripts'} in ${path.join(PKG_DIR, 'package.json')} — nothing was run. Rename or remove the entry.`)
}

// Each child is the leader of its own process group where the platform has them, so a hung
// script is killed together with anything it started (a dev server, a browser).
const GROUPS = process.platform !== 'win32'
const running = new Set() // { child, cleanup, name, stopped }
const kill = (rec) => {
  const c = rec.child
  if (!c || c.exitCode != null || c.signalCode != null) return
  try { if (GROUPS) process.kill(-c.pid, 'SIGKILL'); else c.kill('SIGKILL') } catch { /* already gone */ }
}
// In its own group the child no longer receives the terminal's Ctrl-C: pass it on.
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { for (const r of running) { kill(r); r.cleanup() } process.exit(130) })
process.on('exit', () => { for (const r of running) r.cleanup() })

// How a script's output is captured (issue #280): through a temp FILE, not a pipe.
//  - a file write is synchronous on every platform, so a script that writes a lot and then calls
//    `process.exit()` loses nothing (a pipe write can be cut short at exit);
//  - nothing waits on the other end of a pipe, so a process the script leaves holding its stdout
//    cannot keep this runner alive;
//  - the bytes are copied as raw Buffers, and the last line is read from complete bytes at the
//    end, so a multi-byte `✓` is never cut in the middle.
// LIVE (one at a time): the stdout file is forwarded as it grows (polled); stdin and stderr
// stay the terminal's. BUFFERED (alongside others): stderr goes to a second file, and both are
// printed when the script ends. stdin stays the terminal's.
const POLL_MS = 50
const TAIL_BYTES = 64 * 1024
let seq = 0

// Issue #279 (item 7) — a script that cannot be STARTED (the temp file cannot be created, the
// command is too long for the system, the shell or the working directory is gone) ends the
// run with one named line and exit 1, like a failed script — never a stack trace from this
// runner. Synchronous failures (opening the temp file, `spawn` throwing E2BIG) and the
// child's asynchronous `error` event (ENOENT) take the same path.
const startFailure = (e) => [e?.code, String(e?.message ?? e).split('\n')[0]].filter(Boolean).join(': ').replace(/^(\w+): \1\b/, '$1')
  // a missing working directory is reported by the system as the PROGRAM not being found
  + (e?.code === 'ENOENT' && !fs.existsSync(PKG_DIR) ? `; the working directory ${PKG_DIR} no longer exists` : '')

// copy the bytes of `fd` from `from` to its end onto `stream`; returns the new offset
function copyOut(fd, from, stream) {
  try {
    const size = fs.fstatSync(fd).size
    while (from < size) {
      const buf = Buffer.allocUnsafe(Math.min(size - from, 1 << 20))
      const n = fs.readSync(fd, buf, 0, buf.length, from)
      if (n <= 0) break
      from += n
      stream.write(buf.subarray(0, n))
    }
  } catch { /* the file is gone or unreadable: nothing more to copy */ }
  return from
}
// One ordered output path for everything printed while scripts run alongside others (review of
// #376): stdout and stderr are often ONE pipe (`npm test 2>&1 | tee log`), and two async writes
// to it — one per stream — can land in either order, even mid-line. So each piece is written
// only once the one before it has been handed to the system (its write callback), stdout or
// stderr alike. The one-at-a-time run (DNA_CHECK_JOBS=1) does not use it: unchanged.
let outChain = Promise.resolve()
const emit = (stream, data) => (outChain = outChain.then(() => new Promise((done) => {
  if (!data.length) return done()
  try { stream.write(data, () => done()) } catch { done() }
})))
const say = (line) => emit(process.stderr, `${line}\n`) // console.error, in order
// the whole of a file, from the start
const take = (fd) => { const parts = []; copyOut(fd, 0, { write: (b) => parts.push(Buffer.from(b)) }); return Buffer.concat(parts) }
const header = (name, command = scripts[name]) => `\n> ${name}\n> ${command}\n`

function run(name, { buffered }) {
  return new Promise((resolve) => {
    const command = scripts[name]
    if (!buffered) console.log(header(name))
    const started = Date.now()
    const base = path.join(os.tmpdir(), `dna-run-checks-${process.pid}-${seq++}`)
    const files = buffered ? [`${base}.out`, `${base}.err`] : [`${base}.out`]
    const fds = []
    // a start failure while BUFFERED still shows the script's name and command, as a block (the
    // command cut short, as in the ✗ line: it may be the megabytes that made it fail)
    const startError = (msg) => { if (buffered) emit(process.stdout, `${header(name, shown(name))}\n`); resolve({ name, startError: msg }) }
    try {
      for (const f of files) { fds.push(fs.openSync(f, 'w')); fds.push(fs.openSync(f, 'r')) }
    } catch (e) {
      const file = files[Math.floor(fds.length / 2)]
      for (const fd of fds) { try { fs.closeSync(fd) } catch { /* closed */ } }
      for (const f of files) { try { fs.unlinkSync(f) } catch { /* never created */ } }
      startError(`its output file ${file} could not be created (${startFailure(e)})`)
      return
    }
    const [outFd, outRead, errFd, errRead] = fds
    let forwarded = 0
    // the last non-empty line, from the last TAIL_BYTES of the stdout file, decoded whole
    const lastLineOf = () => {
      try {
        const size = fs.fstatSync(outRead).size
        const start = Math.max(0, size - TAIL_BYTES)
        const buf = Buffer.alloc(size - start)
        fs.readSync(outRead, buf, 0, buf.length, start)
        const lines = buf.toString('utf8').split('\n')
        if (start > 0) lines.shift() // may begin mid-line, even mid-character
        for (let i = lines.length - 1; i >= 0; i--) if (lines[i].trim()) return lines[i]
      } catch { /* unreadable */ }
      return null
    }
    const poll = buffered ? null : setInterval(() => { forwarded = copyOut(outRead, forwarded, process.stdout) }, POLL_MS)
    const rec = { name, child: null, stopped: false, cleanup: null }
    let cleaned = false
    rec.cleanup = () => {
      if (cleaned) return
      cleaned = true
      if (poll) clearInterval(poll)
      running.delete(rec)
      for (const fd of fds) { try { fs.closeSync(fd) } catch { /* closed */ } }
      for (const f of files) { try { fs.unlinkSync(f) } catch { /* gone, or (Windows) still held by a leaked process */ } }
    }
    // the captured output, as one block (BUFFERED), or the rest of it (LIVE)
    const flush = () => {
      if (buffered) {
        // read now (the files are removed next), written in order: the block, then its stderr
        emit(process.stdout, Buffer.concat([Buffer.from(`${header(name)}\n`), take(outRead)]))
        emit(process.stderr, take(errRead))
      } else forwarded = copyOut(outRead, forwarded, process.stdout)
    }
    // `node <file> [flags]` — every check script today — is started directly with the
    // node running this file; anything else goes through the shell, as `npm run` does.
    const direct = /^node(\s+[\w./:=-]+)+$/.test(command) ? command.split(/\s+/).slice(1) : null
    const stdio = ['inherit', outFd, buffered ? errFd : 'inherit']
    // Never leak outer CI sharding into child check scripts (such as run-checks-* self-tests).
    const childEnv = { ...process.env }
    delete childEnv.DNA_CHECK_SHARD
    try {
      rec.child = direct
        ? spawn(process.execPath, direct, { cwd: PKG_DIR, stdio, detached: GROUPS, env: childEnv })
        : spawn(command, { cwd: PKG_DIR, stdio, shell: true, detached: GROUPS, env: childEnv })
    } catch (e) {
      rec.cleanup()
      startError(startFailure(e))
      return
    }
    running.add(rec)
    const child = rec.child
    let hung = false, settled = false
    const timer = setTimeout(() => { hung = true; kill(rec) }, limitOf(name))
    rec.stop = () => { if (!hung) rec.stopped = true; kill(rec) }
    // `error` is emitted when the process could not be spawned — it then has no pid, and no
    // `exit` follows — and, rarely, when a running one could not be signalled (its `exit`
    // still comes, and decides).
    child.on('error', (e) => {
      if (settled || child.pid !== undefined) return
      settled = true
      clearTimeout(timer)
      rec.cleanup()
      startError(startFailure(e))
    })
    child.on('exit', (code, signal) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      flush()
      const lastLine = lastLineOf()
      rec.cleanup()
      resolve({ name, code, signal, hung, stopped: rec.stopped && !hung, ms: Date.now() - started, lastLine })
    })
  })
}

// leave once what this runner wrote to its own stdout has been taken (it may be a pipe)
const leave = (code) => new Promise(() => process.stdout.write('', () => process.stderr.write('', () => process.exit(code)))) // never settles
const limitText = (name) => { const ms = limitOf(name); return ms % 1000 ? `${ms} ms` : `${ms / 1000}s` }
const shown = (name) => (scripts[name].length > 200 ? `${scripts[name].slice(0, 200)}… (${scripts[name].length} characters)` : scripts[name])

/**
 * The verdict on one result: null for a pass, else { code, line } — `line` is the `✗` line,
 * with `after` (what was not run because of it, in the one-at-a-time run) where it belongs.
 */
function verdict(r, after) {
  const { name } = r
  if (r.startError) return { code: 1, kind: 'could not be started', line: `✗ ${name} could not be started (${r.startError}) — not a failed assertion: the script never ran (\`${shown(name)}\`).${after ? ` ${after}.` : ''}` }
  if (r.hung) return { code: HANG_EXIT_CODE, kind: `did not exit within ${limitText(name)}, killed (a hang)`, line: `✗ ${name} did not exit within ${limitText(name)} and was killed — a HANG, not a failed assertion (its output, if any, is above; \`${scripts[name]}\`).${after ? ` ${after}.` : ''} Set DNA_CHECK_TIMEOUT_MS to change the limit${SLOW[name] ? ` (this script gets ${SLOW[name].factor}x it: SLOW in scripts/run-checks.mjs)` : ''}.` }
  if (r.code !== 0) {
    const how = r.signal ? `killed by ${r.signal}` : `exit ${r.code}`
    return { code: r.code || 1, kind: how, line: `✗ ${name} failed (${how})${after ? ` — ${after}` : ''}` }
  }
  if (!FINAL_LINE.test(r.lastLine ?? '')) return { code: 1, kind: 'exited 0 without its final pass line', line: `✗ ${name} exited 0 but did not print its final pass line — the last line of its stdout was ${r.lastLine == null ? 'nothing at all' : JSON.stringify(r.lastLine.slice(0, 160))}. A script that ends without its summary may have died quietly (an error swallowed, a promise that never settled), so this is a failure, not a pass (\`${scripts[name]}\`).${after ? ` ${after}.` : ''}` }
  return null
}

const activeChecks = SHARD
  ? [
      ...checks.filter((n) => !serial.has(n)).filter((_, i) => i % SHARD.total === SHARD.index - 1),
      ...(SHARD.index === SHARD.total ? checks.filter((n) => serial.has(n)) : []),
    ]
  : checks

if (JOBS === 1) {
  // ── one at a time: the run as it was before #376 ──
  for (const name of activeChecks) {
    const r = await run(name, { buffered: false })
    const v = verdict(r, `${activeChecks.length - activeChecks.indexOf(name) - 1} script(s) after it were not run`)
    if (v) { console.error(`\n${v.line}`); await leave(v.code) }
  }
  console.log(`\n✓ ${activeChecks.length} check script(s) passed${SHARD ? ` (shard ${SHARD.index}/${SHARD.total})` : ''}`)
} else {
  // ── several at a time, then the serial list alone ──
  const parallel = activeChecks.filter((n) => !serial.has(n))
  const alone = activeChecks.filter((n) => serial.has(n))
  emit(process.stdout, `> run-checks${SHARD ? ` [shard ${SHARD.index}/${SHARD.total}]` : ''}: ${activeChecks.length} check script(s): ${parallel.length} up to ${JOBS} at a time${alone.length ? `, then ${alone.length} alone, one by one (the serial list: ${alone.join(', ')})` : ''}. DNA_CHECK_JOBS=1 runs them all one at a time.\n`)
  const failures = [] // { name, code, kind } in the order they were detected
  const stopped = []
  const started = new Set()
  let graceTimer = null
  const settle = (r) => {
    started.add(r.name)
    if (r.stopped) {
      stopped.push(r.name)
      say(`\n✗ ${r.name} was stopped after ${GRACE_MS % 1000 ? `${GRACE_MS} ms` : `${GRACE_MS / 1000}s`} because ${failures[0].name} had failed — killed before its end, not a failure of its own (its output, if any, is above; \`${scripts[r.name]}\`)`)
      return
    }
    const v = verdict(r, '')
    if (!v) return
    say(`\n${v.line}`)
    failures.push({ name: r.name, code: v.code, kind: v.kind })
    if (failures.length === 1 && running.size) {
      graceTimer = setTimeout(() => { for (const rec of running) rec.stop() }, GRACE_MS)
    }
  }
  await new Promise((done) => {
    let next = 0, active = 0 // `active`, not `running.size`: a script that could not start is never in `running`
    const pump = () => {
      while (!failures.length && active < JOBS && next < parallel.length) {
        const name = parallel[next++]
        started.add(name)
        active++
        run(name, { buffered: true }).then((r) => { active--; settle(r); pump() })
      }
      if (!active && (failures.length || next >= parallel.length)) done()
    }
    pump()
  })
  if (graceTimer) clearTimeout(graceTimer)
  await outChain // every block printed before a serial script prints live
  if (!failures.length) {
    for (const name of alone) {
      started.add(name)
      settle(await run(name, { buffered: false }))
      if (failures.length) break
    }
  }
  if (failures.length) {
    const neverStarted = activeChecks.filter((n) => !started.has(n))
    const list = (names) => names.join(', ')
    say([
      `\n✗ run-checks: ${failures.length} of ${activeChecks.length} check script(s) failed: ${failures.map((f) => `${f.name} (${f.kind})`).join('; ')}.`,
      stopped.length ? `  ${stopped.length} stopped after the first failure, before their end (not failures of their own): ${list(stopped)}.` : null,
      neverStarted.length ? `  ${neverStarted.length} not run, because of the failure: ${list(neverStarted)}.` : null,
      `  Exit ${failures[0].code}: the code of ${failures[0].name}, the first to fail. DNA_CHECK_JOBS=1 runs the scripts one at a time.`,
    ].filter(Boolean).join('\n'))
    await outChain
    await leave(failures[0].code)
  }
  await emit(process.stdout, `\n✓ ${activeChecks.length} check script(s) passed${SHARD ? ` (shard ${SHARD.index}/${SHARD.total})` : ''}\n`)
}
