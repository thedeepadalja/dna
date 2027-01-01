#!/usr/bin/env node
/**
 * Issue #160 — `dna agent-block`: a cheap, standalone way to restore the agent-
 * instruction block (issue #61) in CLAUDE.md/AGENTS.md without re-running `dna start`
 * (no identity re-extraction, no other writes). Reuses `withAgentInstructions` /
 * `agentInstructionsBlock` from `core/agent-instructions.mjs` unchanged — the block's
 * own wording is never touched by this command.
 *
 * Also covers `dna check`'s two new non-failing lint warnings that this issue adds:
 *   1. identity exists AND neither CLAUDE.md nor AGENTS.md carries the block →
 *      `agentBlockWarning`, naming `dna agent-block` as the fix. Silent when present in
 *      either file.
 *   2. project is a git repo AND `.dna/identity.yaml` is untracked or ignored →
 *      `identityTrackingWarning`, saying which case. Silent when tracked, and silent
 *      when there is no git repo at all (isolation guarantee — never a fabricated claim
 *      without git).
 * Both run through the real `bin/dna.mjs` binary as a child process against real
 * scratch projects, mirroring hook-install.test.mjs's approach.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import { runAgentBlock, MARKER_START, MARKER_END, agentInstructionsBlock } from '../core/agent-instructions.mjs'
import { runLint } from '../core/index.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const BIN = path.join(__dirname, '../bin/dna.mjs')

let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }

console.log('\ndna agent-block fixture — restore the agent-instruction block standalone, plus the two dna check warnings')

function runDna(cwd, args) {
  try {
    const stdout = execFileSync('node', [BIN, ...args], { cwd, encoding: 'utf8' })
    return { code: 0, stdout, stderr: '' }
  } catch (e) {
    return { code: e.status ?? 1, stdout: e.stdout?.toString() ?? '', stderr: e.stderr?.toString() ?? '' }
  }
}

function scratch(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

function seedIdentity(dir) {
  fs.mkdirSync(path.join(dir, '.dna'), { recursive: true })
  fs.writeFileSync(path.join(dir, '.dna/identity.yaml'), '# identity\npalette: {}\n')
}

// --- Case 1: no convention file → CLAUDE.md created with just the block ---------------
{
  const tmp = scratch('dna-agent-block-fresh-')
  const r = runDna(tmp, ['agent-block'])
  expect(r.code === 0, 'case 1: exit 0')
  const claudePath = path.join(tmp, 'CLAUDE.md')
  expect(fs.existsSync(claudePath), 'case 1: CLAUDE.md created')
  expect(!fs.existsSync(path.join(tmp, 'AGENTS.md')), 'case 1: AGENTS.md NOT created')
  const content = fs.readFileSync(claudePath, 'utf8')
  expect(content === agentInstructionsBlock() + '\n', 'case 1: file is exactly the block')
  expect(r.stdout.includes('CLAUDE.md'), 'case 1: stdout names the file written')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// --- Case 2: existing CLAUDE.md without the block → appended, prior bytes intact ------
{
  const tmp = scratch('dna-agent-block-append-')
  const claudePath = path.join(tmp, 'CLAUDE.md')
  const original = '# Project Notes\n\nHand-written guidance.\n'
  fs.writeFileSync(claudePath, original)
  const r = runDna(tmp, ['agent-block'])
  expect(r.code === 0, 'case 2: exit 0')
  const content = fs.readFileSync(claudePath, 'utf8')
  expect(content.startsWith(original), 'case 2: all prior bytes intact, at the start')
  expect(content.includes(MARKER_START) && content.includes(MARKER_END), 'case 2: block appended with delimiters')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// --- Case 3: block present but stale → only the delimited region replaced -------------
{
  const tmp = scratch('dna-agent-block-replace-')
  const claudePath = path.join(tmp, 'CLAUDE.md')
  const before = '# Project Notes\n\nIntro.\n\n'
  const after = '\n## Trailer\n\nMore hand-written text.\n'
  const stale = before + MARKER_START + '\nSTALE CONTENT\n' + MARKER_END + after
  fs.writeFileSync(claudePath, stale)
  const r = runDna(tmp, ['agent-block'])
  expect(r.code === 0, 'case 3: exit 0')
  const content = fs.readFileSync(claudePath, 'utf8')
  expect(content.startsWith(before), 'case 3: bytes before the block untouched')
  expect(content.endsWith(after), 'case 3: bytes after the block untouched')
  expect(!content.includes('STALE CONTENT'), 'case 3: stale delimited content replaced')
  expect(content.split(MARKER_START).length - 1 === 1, 'case 3: block appears exactly once')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// --- Case 4: run again → writes nothing, reports already up to date -------------------
{
  const tmp = scratch('dna-agent-block-idempotent-')
  runDna(tmp, ['agent-block'])
  const claudePath = path.join(tmp, 'CLAUDE.md')
  const before = fs.readFileSync(claudePath, 'utf8')
  const mtimeBefore = fs.statSync(claudePath).mtimeMs
  // ensure any mtime change would be observable
  await new Promise((res) => setTimeout(res, 15))
  const r2 = runDna(tmp, ['agent-block'])
  expect(r2.code === 0, 'case 4: second run exit 0')
  expect(r2.stdout.toLowerCase().includes('already up to date'), 'case 4: reports already up to date')
  const after = fs.readFileSync(claudePath, 'utf8')
  expect(after === before, 'case 4: bytes unchanged')
  expect(fs.statSync(claudePath).mtimeMs === mtimeBefore, 'case 4: mtime unchanged (no write happened)')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// --- Case 5: END marker appears before START (malformed) → treated as "no block", -----
// appended, never reported as "replaced" (a false claim about what was written) --------
{
  const tmp = scratch('dna-agent-block-malformed-')
  const claudePath = path.join(tmp, 'CLAUDE.md')
  const original = `# Notes\n\n${MARKER_END}\nleftover text\n${MARKER_START}\nmore text\n`
  fs.writeFileSync(claudePath, original)
  const r = runDna(tmp, ['agent-block'])
  expect(r.code === 0, 'case 5: exit 0')
  expect(r.stdout.toLowerCase().includes('inserted') && !r.stdout.toLowerCase().includes('replaced'), `case 5: message says inserted, not replaced (got: ${r.stdout.trim()})`)
  const content = fs.readFileSync(claudePath, 'utf8')
  expect(content.startsWith(original), 'case 5: original (malformed) bytes preserved as a prefix, untouched')
  expect(content.includes(MARKER_END + '\nleftover text\n' + MARKER_START), 'case 5: the malformed marker order is left exactly as it was, not "fixed"')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// --- Unit: runAgentBlock itself reports 'inserted' (never 'replaced') for END-before-START ---
{
  const tmp = scratch('dna-agent-block-malformed-unit2-')
  const claudePath = path.join(tmp, 'CLAUDE.md')
  const original = `${MARKER_END}\n${MARKER_START}\n`
  fs.writeFileSync(claudePath, original)
  const r = runAgentBlock({ root: tmp })
  expect(r.status === 'inserted', `unit: END-before-START reports status 'inserted', not 'replaced' (got ${r.status})`)
  const content = fs.readFileSync(claudePath, 'utf8')
  expect(content.startsWith(original), 'unit: malformed original preserved as a prefix')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// --- Unit: runAgentBlock reports insert/replace/up-to-date correctly, no identity needed ---
{
  const tmp = scratch('dna-agent-block-unit-')
  const r1 = runAgentBlock({ root: tmp })
  expect(r1.status === 'inserted' && r1.code === 0, 'unit: first call reports inserted')
  const r2 = runAgentBlock({ root: tmp })
  expect(r2.status === 'up-to-date' && r2.code === 0, 'unit: second call reports up-to-date')
  fs.writeFileSync(path.join(tmp, 'CLAUDE.md'), fs.readFileSync(path.join(tmp, 'CLAUDE.md'), 'utf8').replace('dna_inventory', 'dna_inventory_OLD'))
  const r3 = runAgentBlock({ root: tmp })
  expect(r3.status === 'replaced' && r3.code === 0, 'unit: call after stale edit reports replaced')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// --- dna check warning 1: missing block, identity present -----------------------------
{
  const tmp = scratch('dna-agent-block-warn1-missing-')
  seedIdentity(tmp)
  const r = await runLint({ root: tmp, audit: true })
  expect(!!r.agentBlockWarning, 'warning 1: agentBlockWarning present when identity exists and block is missing')
  expect(r.agentBlockWarning?.includes('dna agent-block'), 'warning 1: names dna agent-block as the fix')
  expect(r.status !== undefined, 'warning 1: status still a valid tri-state value')
  expect(['pass', 'no-op', 'fail'].includes(r.status), 'warning 1: warning never turns status into something outside the tri-state')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// --- dna check warning 1: silent when the block IS present (in AGENTS.md) -------------
{
  const tmp = scratch('dna-agent-block-warn1-present-')
  seedIdentity(tmp)
  fs.writeFileSync(path.join(tmp, 'AGENTS.md'), agentInstructionsBlock() + '\n')
  const r = await runLint({ root: tmp, audit: true })
  expect(!r.agentBlockWarning, 'warning 1: silent when block present in AGENTS.md (not just CLAUDE.md)')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// --- dna check warning 1: silent when no identity --------------------------------------
{
  const tmp = scratch('dna-agent-block-warn1-noidentity-')
  const r = await runLint({ root: tmp, audit: true })
  expect(r.status === 'no-identity', 'warning 1 (no identity): status is no-identity')
  expect(!r.agentBlockWarning, 'warning 1: silent with no identity — no fabricated claim')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// --- dna check warning 2: identity.yaml ignored via broad .dna/ rule ------------------
{
  const tmp = scratch('dna-agent-block-warn2-ignored-')
  execFileSync('git', ['init', '-q'], { cwd: tmp }); execFileSync('git', ['config', 'maintenance.auto', 'false'], { cwd: tmp }); execFileSync('git', ['config', 'gc.auto', '0'], { cwd: tmp })
  execFileSync('git', ['config', 'user.email', 'a@b.c'], { cwd: tmp })
  execFileSync('git', ['config', 'user.name', 'a'], { cwd: tmp })
  fs.writeFileSync(path.join(tmp, '.gitignore'), '.dna/\n')
  seedIdentity(tmp)
  const r = await runLint({ root: tmp, audit: true })
  expect(!!r.identityTrackingWarning, 'warning 2: identityTrackingWarning present when ignored')
  expect(r.identityTrackingWarning?.includes('ignored'), 'warning 2: says ignored')
  expect(r.identityTrackingWarning?.includes('.dna'), 'warning 2: names the broad .dna/ ignore rule as the usual cause')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// --- dna check warning 2: identity.yaml untracked (no ignore rule) --------------------
{
  const tmp = scratch('dna-agent-block-warn2-untracked-')
  execFileSync('git', ['init', '-q'], { cwd: tmp }); execFileSync('git', ['config', 'maintenance.auto', 'false'], { cwd: tmp }); execFileSync('git', ['config', 'gc.auto', '0'], { cwd: tmp })
  execFileSync('git', ['config', 'user.email', 'a@b.c'], { cwd: tmp })
  execFileSync('git', ['config', 'user.name', 'a'], { cwd: tmp })
  seedIdentity(tmp)
  const r = await runLint({ root: tmp, audit: true })
  expect(!!r.identityTrackingWarning, 'warning 2: identityTrackingWarning present when untracked')
  expect(r.identityTrackingWarning?.includes('untracked'), 'warning 2: says untracked')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// --- dna check warning 2: silent once tracked ------------------------------------------
{
  const tmp = scratch('dna-agent-block-warn2-tracked-')
  execFileSync('git', ['init', '-q'], { cwd: tmp }); execFileSync('git', ['config', 'maintenance.auto', 'false'], { cwd: tmp }); execFileSync('git', ['config', 'gc.auto', '0'], { cwd: tmp })
  execFileSync('git', ['config', 'user.email', 'a@b.c'], { cwd: tmp })
  execFileSync('git', ['config', 'user.name', 'a'], { cwd: tmp })
  seedIdentity(tmp)
  execFileSync('git', ['add', '.dna/identity.yaml'], { cwd: tmp })
  const r = await runLint({ root: tmp, audit: true })
  expect(!r.identityTrackingWarning, 'warning 2: silent once identity.yaml is tracked')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// --- dna check warning 2: silent when no git repo at all -------------------------------
{
  const tmp = scratch('dna-agent-block-warn2-nogit-')
  seedIdentity(tmp)
  const r = await runLint({ root: tmp, audit: true })
  expect(!r.identityTrackingWarning, 'warning 2: silent with no git repo — isolation guarantee, never a fabricated claim')
  fs.rmSync(tmp, { recursive: true, force: true })
}

console.log(failures ? `\n${failures} failure(s)\n` : '\nall dna agent-block checks passed\n')
process.exit(failures ? 1 : 0)
