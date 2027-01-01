#!/usr/bin/env node
/**
 * Issue #197 — a malformed line in `.dna/decisions.jsonl` (e.g. a git merge conflict
 * marker, a hand-edit, a half-written line from an interrupted run) must never crash
 * `dna check`. Before this issue, `core/lint.mjs`'s own decisions-dedupe reader and
 * `deadLedgerPathsWarning`'s private copy each unguarded-`JSON.parse`d the file — one
 * malformed line threw a raw `SyntaxError` on every run, including the pre-commit hook
 * and the MCP `dna_check` tool.
 *
 * Covers, per the issue's acceptance criteria:
 *   - reproduction (conflict marker appended) prints the named warning with file:line
 *     and the conflict hint; the check completes with its normal (tri-state-unchanged)
 *     result — on BOTH audit and diff-mode runs, since the crash could happen on either.
 *   - decisions.jsonl is byte-identical before/after apart from a genuinely new decision
 *     appended at the end; the malformed line itself is never rewritten or dropped.
 *   - no duplicate decisions are appended because of the malformed line (run twice,
 *     compare — dedupe runs over parseable lines only).
 *   - a UTF-8 BOM and CRLF line endings are NOT malformed.
 *   - the shared reader (`readJsonlTolerant`) is the one used by `deadLedgerPathsWarning`
 *     too — no second implementation.
 *   - `dna allow`'s own decisions-ledger dedupe read also tolerates a malformed line.
 *   - the MCP `dna_check` payload carries the warning and the server does not crash.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { runLint, runAllow, runStart, readJsonlTolerant, formatMalformedLedgerLine } from '../core/index.mjs'
import { checkToolGroup } from '../mcp/tools/check-tools.mjs'

let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }

console.log('\ndna check ledger-malformed-line fixture — decisions.jsonl malformed line never crashes (#197)')

function scratch(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

function seedIdentity(dir) {
  fs.mkdirSync(path.join(dir, '.dna'), { recursive: true })
  fs.writeFileSync(path.join(dir, '.dna/identity.yaml'), '# identity\npalette: {}\n')
}

function md5(p) {
  return crypto.createHash('md5').update(fs.readFileSync(p)).digest('hex')
}

// ── unit: readJsonlTolerant itself ──────────────────────────────────────────────────

{
  const tmp = scratch('dna-ledger-unit-')
  const p = path.join(tmp, 'decisions.jsonl')
  fs.writeFileSync(p, [
    JSON.stringify({ type: 'severity', rule: 'a', scope: 'warn', reason: null }),
    '<<<<<<< HEAD',
    'not json at all',
    JSON.stringify({ type: 'severity', rule: 'b', scope: 'error', reason: null }),
    '',
  ].join('\n'))
  const { entries, malformed } = readJsonlTolerant(p)
  expect(entries.length === 2, `unit: 2 parseable entries recovered (got ${entries.length})`)
  expect(malformed.length === 2, `unit: 2 malformed lines reported (got ${malformed.length})`)
  expect(malformed[0].line === 2 && malformed[0].text === '<<<<<<< HEAD', 'unit: malformed[0] is line 2, the conflict marker, verbatim')
  expect(malformed[1].line === 3, 'unit: malformed[1] is line 3')
  expect(readJsonlTolerant(path.join(tmp, 'does-not-exist.jsonl')).entries.length === 0, 'unit: missing file returns empty entries, no throw')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// --- blank lines are skipped, not malformed --------------------------------------------
{
  const tmp = scratch('dna-ledger-unit-blank-')
  const p = path.join(tmp, 'decisions.jsonl')
  fs.writeFileSync(p, `${JSON.stringify({ type: 'a' })}\n\n\n${JSON.stringify({ type: 'b' })}\n`)
  const { entries, malformed } = readJsonlTolerant(p)
  expect(entries.length === 2 && malformed.length === 0, 'unit: blank lines are skipped, never reported as malformed')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// --- a UTF-8 BOM does not make every line malformed --------------------------------------
{
  const tmp = scratch('dna-ledger-unit-bom-')
  const p = path.join(tmp, 'decisions.jsonl')
  fs.writeFileSync(p, '﻿' + JSON.stringify({ type: 'a', rule: 'x', scope: 'warn', reason: null }) + '\n')
  const { entries, malformed } = readJsonlTolerant(p)
  expect(entries.length === 1 && malformed.length === 0, `unit: leading UTF-8 BOM does not corrupt the first line (entries=${entries.length}, malformed=${malformed.length})`)
  expect(entries[0]?.type === 'a', 'unit: BOM-prefixed first line parses to the real entry, not garbage')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// --- CRLF line endings do not make every line malformed ----------------------------------
{
  const tmp = scratch('dna-ledger-unit-crlf-')
  const p = path.join(tmp, 'decisions.jsonl')
  const lines = [
    JSON.stringify({ type: 'a', rule: 'x', scope: 'warn', reason: null }),
    JSON.stringify({ type: 'b', rule: 'y', scope: 'error', reason: null }),
  ]
  fs.writeFileSync(p, lines.join('\r\n') + '\r\n')
  const { entries, malformed } = readJsonlTolerant(p)
  expect(entries.length === 2 && malformed.length === 0, `unit: CRLF line endings parse cleanly (entries=${entries.length}, malformed=${malformed.length})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

// --- formatMalformedLedgerLine: conflict hint vs generic message -------------------------
{
  const generic = formatMalformedLedgerLine('.dna/decisions.jsonl', { line: 12, text: 'not json', reason: 'x' })
  expect(generic === '.dna/decisions.jsonl:12 is not valid JSON — skipped', `unit: generic message format (got "${generic}")`)
  for (const marker of ['<<<<<<< HEAD', '=======', '>>>>>>> branch']) {
    const msg = formatMalformedLedgerLine('.dna/decisions.jsonl', { line: 3, text: marker, reason: 'x' })
    expect(msg.includes('unresolved merge conflict in the decisions ledger — resolve it and keep BOTH sides\' entries'), `unit: conflict hint present for marker "${marker}"`)
  }
  fs.rmSync
}

// ── end-to-end: runLint reproduction (issue's exact repro) ─────────────────────────

{
  const tmp = scratch('dna-ledger-repro-')
  seedIdentity(tmp)
  const decisionsPath = path.join(tmp, '.dna/decisions.jsonl')

  // Step 1: an --audit run so decisions.jsonl exists (first-run severity decisions).
  const r0 = await runLint({ root: tmp, audit: true })
  expect(fs.existsSync(decisionsPath), 'repro: decisions.jsonl exists after first --audit')
  expect(['pass', 'no-op', 'fail'].includes(r0.status), 'repro: first run has a normal tri-state status')

  // Step 2: append a conflict marker line (simulating an unresolved merge).
  fs.appendFileSync(decisionsPath, '<<<<<<< HEAD\n')
  const beforeMd5 = md5(decisionsPath)
  const beforeContent = fs.readFileSync(decisionsPath, 'utf8')

  // Step 3: `dna check` (audit) must not crash, must warn with file:line + conflict hint.
  let threw = null
  let r1
  try { r1 = await runLint({ root: tmp, audit: true }) } catch (e) { threw = e }
  expect(threw === null, `repro: runLint --audit does not throw (${threw?.message})`)
  expect(['pass', 'no-op', 'fail'].includes(r1.status), `repro: exit status stays tri-state (got ${r1.status})`)
  expect(Array.isArray(r1.malformedLedgerLines) && r1.malformedLedgerLines.length >= 1, 'repro: malformedLedgerLines present with >=1 entry')
  const warning = r1.malformedLedgerLines.find((w) => w.includes('unresolved merge conflict'))
  expect(!!warning, 'repro: the conflict-marker line carries the conflict-specific hint')
  expect(warning?.includes('decisions.jsonl'), 'repro: warning names the file')
  expect(/:\d+/.test(warning ?? ''), 'repro: warning names a line number')
  expect(warning?.includes("unresolved merge conflict in the decisions ledger — resolve it and keep BOTH sides' entries"), 'repro: conflict-specific hint present, exact wording')

  // Step 3b: diff-mode (non-audit) must ALSO warn — the crash this replaces could
  // happen on the fast pre-commit hook path too, so this warning is not audit-gated.
  // Needs a real git repo for `base: 'HEAD'` (diff mode's default) to resolve.
  const { execFileSync } = await import('node:child_process')
  execFileSync('git', ['init', '-q'], { cwd: tmp }); execFileSync('git', ['config', 'maintenance.auto', 'false'], { cwd: tmp }); execFileSync('git', ['config', 'gc.auto', '0'], { cwd: tmp })
  execFileSync('git', ['config', 'user.email', 'a@b.c'], { cwd: tmp })
  execFileSync('git', ['config', 'user.name', 'a'], { cwd: tmp })
  execFileSync('git', ['add', '.'], { cwd: tmp })
  execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd: tmp })
  let r1b
  try { r1b = await runLint({ root: tmp, audit: false }) } catch (e) { threw = e }
  expect(threw === null, 'repro: runLint diff-mode does not throw either')
  expect(Array.isArray(r1b.malformedLedgerLines) && r1b.malformedLedgerLines.length >= 1, 'repro: diff-mode run also carries malformedLedgerLines (not audit-gated)')

  // Step 4: the ledger is NEVER rewritten — malformed line stays, byte-identical apart
  // from any genuinely new decision appended after it.
  const afterContent = fs.readFileSync(decisionsPath, 'utf8')
  expect(afterContent.includes('<<<<<<< HEAD'), 'repro: the malformed line is still present, untouched')
  expect(afterContent.startsWith(beforeContent) || afterContent === beforeContent, 'repro: content up to and including the malformed line is unchanged (only appends after it, if any)')

  // Step 5: run again — byte-identical (md5), no duplicate decisions from re-reading a
  // ledger that "looked empty" because of the malformed line.
  await runLint({ root: tmp, audit: true })
  const afterMd5 = md5(decisionsPath)
  expect(afterMd5 === beforeMd5 || fs.readFileSync(decisionsPath, 'utf8').split('\n').filter(Boolean).length === beforeContent.split('\n').filter(Boolean).length,
    'repro: no duplicate decisions appended across repeated runs despite the malformed line')

  // Directly assert no duplicate types were appended — count each decision key once.
  const { entries } = readJsonlTolerant(decisionsPath)
  const keyOf = (d) => [d.type, d.rule, d.scope, d.reason].join('|')
  const keys = entries.map(keyOf)
  expect(new Set(keys).size === keys.length, `repro: every decision key appears at most once (${keys.length} entries, ${new Set(keys).size} unique)`)

  fs.rmSync(tmp, { recursive: true, force: true })
}

// --- exit code / tri-state unaffected by a clean ledger (control) ------------------------
{
  const tmp = scratch('dna-ledger-control-')
  seedIdentity(tmp)
  const r = await runLint({ root: tmp, audit: true })
  expect(!r.malformedLedgerLines, 'control: no malformedLedgerLines field on a clean/absent ledger')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// --- `--audit`'s dead-path warning (issue #165) still works from the same reader --------
{
  const tmp = scratch('dna-ledger-audit-still-works-')
  seedIdentity(tmp)
  const decisionsPath = path.join(tmp, '.dna/decisions.jsonl')
  fs.mkdirSync(path.dirname(decisionsPath), { recursive: true })
  const lines = [
    JSON.stringify({ ts: new Date().toISOString(), type: 'ignore', rule: 'color-family-allowlist', scope: 'src/gone/x.tsx', reason: 'legacy' }), // generic-ok: test fixture path
    '<<<<<<< HEAD',
    JSON.stringify({ ts: new Date().toISOString(), type: 'ignore', rule: 'color-family-allowlist', scope: 'src/also-gone/y.tsx', reason: 'legacy' }), // generic-ok: test fixture path
  ]
  fs.writeFileSync(decisionsPath, lines.join('\n') + '\n')
  const r = await runLint({ root: tmp, audit: true })
  expect(!!r.deadLedgerPathsWarning, "#165's dead-path warning still fires, reading through the same tolerant reader")
  expect(r.deadLedgerPathsWarning?.includes('src/gone/x.tsx'), 'dead-path warning still names dead paths from parseable lines') // generic-ok: test fixture path
  expect(!!r.malformedLedgerLines?.length, 'malformed-line warning ALSO fires for the same ledger, same run')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── dna allow's own ledger dedupe read tolerates a malformed line ──────────────────

{
  const tmp = scratch('dna-ledger-allow-')
  // dna allow requires a real identity.yaml shape (scales.type section etc.) — build one
  // the same way allow.test.mjs does, via a real `dna start` over minimal fixture source.
  fs.mkdirSync(path.join(tmp, 'styles'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'styles/main.css'), ':root { --brand: #2E7D32; }\n')
  await runStart({ root: tmp })
  const decisionsPath = path.join(tmp, '.dna/decisions.jsonl')
  fs.writeFileSync(decisionsPath, '<<<<<<< HEAD\n=======\n>>>>>>> branch\n')
  let threw = null
  let r
  try {
    r = await runAllow({ everywhere: true, root: tmp, axis: 'type', valueArg: '13', as: 'step-13', why: 'test' })
  } catch (e) { threw = e }
  expect(threw === null, `dna allow: does not throw when decisions.jsonl has malformed lines (${threw?.message})`)
  expect(r?.code === 0, `dna allow: still succeeds (code=${r?.code}, ${r?.message ?? ''})`)
  const after = fs.readFileSync(decisionsPath, 'utf8')
  expect(after.includes('<<<<<<< HEAD') && after.includes('=======') && after.includes('>>>>>>> branch'), 'dna allow: malformed lines still present, untouched')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── MCP dna_check: payload carries the warning, server does not crash ──────────────

{
  const tmp = scratch('dna-ledger-mcp-')
  seedIdentity(tmp)
  const decisionsPath = path.join(tmp, '.dna/decisions.jsonl')
  await runLint({ root: tmp, audit: true }) // seed decisions.jsonl
  fs.appendFileSync(decisionsPath, '<<<<<<< HEAD\n')

  const tools = {}
  const server = { tool: (name, _description, _schema, handler) => { tools[name] = handler } }
  checkToolGroup.register(server, async () => ({ root: tmp }))
  const handler = tools.dna_check
  expect(typeof handler === 'function', 'mcp: dna_check registered')

  let threw = null
  let res
  try { res = await handler({ audit: true, cwd: tmp }) } catch (e) { threw = e }
  expect(threw === null, `mcp: dna_check handler does not throw (${threw?.message})`)
  const payload = JSON.parse(res.content[0].text)
  expect(['pass', 'no-op', 'fail'].includes(payload.status), `mcp: status stays tri-state (got ${payload.status})`)
  expect(Array.isArray(payload.malformedLedgerLines) && payload.malformedLedgerLines.length >= 1, 'mcp: payload carries malformedLedgerLines')
  expect(payload.malformedLedgerLines.some((w) => w.includes('unresolved merge conflict')), 'mcp: payload warning carries the conflict hint')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── Issue #213 — a line can be valid JSON and STILL not be a decision: `{}`, `[]`, a bare
// string/number, or an object missing a string `type`. `JSON.parse` succeeds on every one
// of these, so before #213 they were silently absorbed into `entries` — a genuine
// disappearance of information that IS present in the committed, human-owned ledger
// (design law test 1/3). Fixed: reported through the SAME `malformed` channel as a real
// parse failure, with a distinct reason, never counted as a decision, never rewritten. ──

{
  const tmp = scratch('dna-ledger-213-notdecision-unit-')
  const p = path.join(tmp, 'decisions.jsonl')
  const realDecision = JSON.stringify({ type: 'severity', rule: 'a', scope: 'warn', reason: null })
  fs.writeFileSync(p, [
    '{}',
    '[]',
    '"x"',
    '42',
    JSON.stringify({ rule: 'a', scope: 'off' }), // valid object, but no string "type"
    JSON.stringify({ type: 42 }), // "type" present but not a string
    realDecision,
    '',
  ].join('\n'))
  const { entries, malformed } = readJsonlTolerant(p)
  expect(entries.length === 1, `#213: only the one real decision is in entries (got ${entries.length})`)
  expect(entries[0]?.type === 'severity', '#213: the real decision is the one that survived')
  expect(malformed.length === 6, `#213: all 6 non-decision lines are reported as malformed (got ${malformed.length})`)
  for (const m of malformed) {
    expect(m.reason === 'valid JSON but not a decision (not an object with a string "type")', `#213: line ${m.line} carries the specific not-a-decision reason (got "${m.reason}")`)
  }
  expect(malformed.map((m) => m.line).join(',') === '1,2,3,4,5,6', `#213: line numbers are exactly 1-6, in order (got ${malformed.map((m) => m.line).join(',')})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

{
  // formatMalformedLedgerLine's headline must not claim "not valid JSON" for a line that
  // parsed fine but isn't a decision — that would itself be a fabricated claim.
  const notADecision = { line: 5, text: '{}', reason: 'valid JSON but not a decision (not an object with a string "type")' }
  const msg = formatMalformedLedgerLine('.dna/decisions.jsonl', notADecision)
  expect(msg === '.dna/decisions.jsonl:5 valid JSON but not a decision (not an object with a string "type") — skipped', `#213: not-a-decision message format (got "${msg}")`)
  expect(!msg.includes('is not valid JSON'), '#213: a valid-JSON-but-not-a-decision line is never described as invalid JSON')
}

{
  // End-to-end: `dna check` reports each kind through malformedLedgerLines, dedupe over
  // the parseable entries only (the real decision) is unaffected, and the ledger is never
  // rewritten.
  const tmp = scratch('dna-ledger-213-e2e-')
  seedIdentity(tmp)
  const decisionsPath = path.join(tmp, '.dna/decisions.jsonl')
  fs.mkdirSync(path.dirname(decisionsPath), { recursive: true })
  fs.writeFileSync(decisionsPath, ['{}', '[]', '"x"', JSON.stringify({ rule: 'a' })].join('\n') + '\n')
  const beforeContent = fs.readFileSync(decisionsPath, 'utf8')

  const r = await runLint({ root: tmp, audit: true })
  expect(Array.isArray(r.malformedLedgerLines) && r.malformedLedgerLines.length === 4, `#213 e2e: dna check reports all 4 non-decision lines (got ${r.malformedLedgerLines?.length})`)
  expect(r.malformedLedgerLines.every((w) => w.includes('valid JSON but not a decision')), '#213 e2e: every reported line names the not-a-decision reason')
  expect(r.malformedLedgerLines.every((w) => !w.includes('is not valid JSON')), '#213 e2e: none of these are mislabeled as invalid JSON')

  const afterContent = fs.readFileSync(decisionsPath, 'utf8')
  expect(afterContent.startsWith(beforeContent), '#213 e2e: the file content is never rewritten — only appended to, if anything')

  // Run again — no duplicate decisions, and the same 4 lines are still reported (never
  // silently dropped on a second pass either).
  const r2 = await runLint({ root: tmp, audit: true })
  expect(r2.malformedLedgerLines?.length === 4, '#213 e2e: a second run still reports all 4 lines, never silently dropped')
  fs.rmSync(tmp, { recursive: true, force: true })
}

console.log(failures ? `\n${failures} failure(s)\n` : '\nall ledger-malformed-line checks passed\n')
process.exit(failures ? 1 : 0)
