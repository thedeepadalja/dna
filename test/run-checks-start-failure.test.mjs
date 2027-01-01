#!/usr/bin/env node
/**
 * Issue #279 (item 7) — `npm test` (scripts/run-checks.mjs) names a check script it cannot
 * START, instead of ending in a stack trace of its own.
 *
 * Three ways a script cannot be started, each a different place in the runner:
 *   A. the command is longer than the system takes (`spawn` throws E2BIG, synchronously);
 *   B. the temp file that captures the script's stdout cannot be created (TMPDIR missing);
 *   C. the working directory is gone (a script before it removed it): `spawn` emits an
 *      `error` event later instead of throwing.
 * Each: exit 1, one `✗ <name> could not be started (<error>)` line naming the script and
 * how many were not run, no stack trace, and the scripts before it ran normally.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const RUNNER = path.join(__dirname, '..', 'scripts', 'run-checks.mjs')
// the runner's own settings, if set in the shell, must not reach the runner under test: each case
// sets what it needs (issue #376 review — DNA_CHECKS_SERIAL=bogus in the shell failed these)
const cleanEnv = { ...process.env }
for (const k of ['DNA_CHECK_JOBS', 'DNA_CHECKS_SERIAL', 'DNA_CHECK_GRACE_MS', 'DNA_CHECK_TIMEOUT_MS']) delete cleanEnv[k]
let failures = 0
const expect = (cond, msg, detail) => { if (!cond) { failures++; console.log(`  ✗ ${msg}${detail ? `\n      got: ${detail()}` : ''}`) } else console.log(`  ✓ ${msg}`) }
console.log('\nrun-checks-start-failure (issue #279) — a check script that cannot be started is named, with exit 1, never a stack trace')

const scratch = []
function pkg(scripts) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-run-checks-start-'))
  scratch.push(d)
  fs.writeFileSync(path.join(d, 'package.json'), JSON.stringify({ name: 'fixture', scripts }))
  return d
}
// one at a time unless a case says otherwise (DNA_CHECK_JOBS, issue #376): A and B run both one and two at a time
const run = (dir, env = {}) => {
  // maxBuffer: one at a time, the runner announces each script with its whole command — 3 MB for
  // check:big, past spawnSync's 1 MB default, which then SIGTERMs the runner (exit 130) whenever
  // it reads that much before the runner has exited (seen under load, issue #376)
  const r = spawnSync(process.execPath, [RUNNER], { encoding: 'utf8', timeout: 60000, maxBuffer: 64 * 1024 * 1024, env: { ...cleanEnv, DNA_CHECK_JOBS: '1', DNA_CHECKS_PACKAGE_DIR: dir, ...env } })
  return { ...r, all: `${r.stdout}${r.stderr}` }
}
const PASS = `node -e "console.log('ok')"`
const noStack = (r) => !/^\s+at .*(run-checks\.mjs|node:internal)/m.test(r.all) && !/^Error: /m.test(r.stderr)

for (const jobs of ['1', '2']) {
const J = jobs === '1' ? '' : ' (2 at a time)'
// ── A. a command too long for the system: spawn throws ──
{
  // ~3 MB of arguments: past macOS's 1 MB and Linux's 2 MB argument limit (E2BIG), and
  // Windows' 32 K command line (its own code) — the line is checked for a code, not one code.
  const big = `node ${Array.from({ length: 400000 }, (_, i) => `x${i}`).join(' ')}`
  const r = run(pkg({ 'check:first': PASS, 'check:big': big, 'check:after': PASS }), { DNA_CHECK_JOBS: jobs })
  expect(r.status === 1, `[E2BIG]${J} exit 1 (got ${r.status})`, () => r.all.slice(-400))
  if (jobs === '1') {
    expect(/✗ check:big could not be started \([A-Z0-9_]+[^)]*\) — not a failed assertion: the script never ran/.test(r.stderr) && /1 script\(s\) after it were not run/.test(r.stderr), '[E2BIG] the script is named, with the error, and how many were not run', () => r.stderr.slice(0, 400))
    expect(/> check:first[\s\S]*\nok\n/.test(r.stdout) && !/> check:after/.test(r.stdout), '[E2BIG] the script before it ran; the one after did not')
  } else {
    // two at a time: check:first and check:big start together; check:after is never started, and is named
    expect(/✗ check:big could not be started \([A-Z0-9_]+[^)]*\) — not a failed assertion: the script never ran/.test(r.stderr) && /1 not run, because of the failure: check:after\./.test(r.stderr) && /Exit 1: the code of check:big/.test(r.stderr), `[E2BIG]${J} the script is named, with the error, and the script not run is named`, () => r.stderr.slice(0, 600))
    expect(/> check:big\n> node x0 x1 [^\n]*… \(\d+ characters\)\n/.test(r.stdout) && r.stdout.length < 3000 && !/> check:after/.test(r.stdout), `[E2BIG]${J} its name and command (cut short, not 3 MB) are printed as a block; the one after never started`, () => `${r.stdout.length} chars: ${r.stdout.slice(0, 300)}`)
  }
  expect(/\(\d+ characters\)/.test(r.stderr) && r.stderr.length < 2000, `[E2BIG]${J} ...and the 3 MB command is cut short in the message, not printed whole`, () => `${r.stderr.length} chars`)
  expect(noStack(r), `[E2BIG]${J} no stack trace`, () => r.all.slice(0, 600))
}

// ── B. the output file cannot be created ──
{
  const missing = path.join(os.tmpdir(), `dna-run-checks-no-such-dir-${process.pid}`)
  const r = run(pkg({ 'check:only': PASS }), { TMPDIR: missing, TMP: missing, TEMP: missing, DNA_CHECK_JOBS: jobs })
  expect(r.status === 1, `[temp file]${J} exit 1 (got ${r.status})`, () => r.all.slice(-400))
  expect(/✗ check:only could not be started \(its output file .* could not be created \(ENOENT/.test(r.stderr), `[temp file]${J} the script is named, with the file that could not be created and why`, () => r.stderr.slice(0, 400))
  expect(noStack(r), `[temp file]${J} no stack trace`, () => r.all.slice(0, 600))
}
}

// ── C. the working directory is gone: an asynchronous `error` event ──
// (Windows does not let a process remove its own working directory, so the case cannot be
// set up there.)
if (process.platform === 'win32') console.log('  • NOT EXERCISED on win32: [cwd gone] (a process cannot remove its own working directory there)')
else {
  const d = pkg({})
  fs.writeFileSync(path.join(d, 'package.json'), JSON.stringify({ name: 'fixture', scripts: { 'check:remover': `node -e "require('fs').rmSync(process.cwd(),{recursive:true,force:true});console.log('ok')"`, 'check:next': PASS, 'check:last': PASS } }))
  const r = run(d)
  expect(r.status === 1, `[cwd gone] exit 1 (got ${r.status})`, () => r.all.slice(-400))
  expect(/✗ check:next could not be started \(ENOENT[^\n]*the working directory .* no longer exists\)/.test(r.stderr) && /1 script\(s\) after it were not run/.test(r.stderr), '[cwd gone] the next script is named, and the missing directory is said to be the cause', () => r.stderr.slice(0, 400))
  expect(noStack(r), '[cwd gone] no stack trace', () => r.all.slice(0, 600))
}

for (const d of scratch) fs.rmSync(d, { recursive: true, force: true })
if (failures) { console.log(`\n✗ run-checks-start-failure: ${failures} check(s) failed`); process.exit(1) }
console.log('\n✓ run-checks-start-failure: all checks passed')
