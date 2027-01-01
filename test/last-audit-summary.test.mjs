#!/usr/bin/env node
/**
 * Issue #157 — an empty diff must not read as a pass.
 *
 * `dna check` / `dna similar` on a clean tree correctly report `status: 'no-op'`, exit 0
 * — but printed nothing about the debt a full audit already found, so both a human and a
 * coding agent read "nothing to check" as "we're fine". The fix: an `--audit` run records
 * a dated summary in `<ledgerDir>/state.json` under `lastAudit.{lint,similar}`, and a
 * diff-mode no-op prints that summary (or says explicitly that none has been recorded).
 *
 * Every case below is about honesty rather than counts:
 *   1. An `--audit` run with findings records `lastAudit.lint` (date + real counts) and
 *      keeps `severities` — exit code and status unchanged.
 *   2. A clean-tree diff run prints the dated last-audit line, stays `no-op`/exit 0, and
 *      CARRIES `lastAudit` FORWARD — `state.json` was previously rewritten wholesale as
 *      `{ severities }`, which would have erased the very record being reported.
 *   3. No record at all (fresh clone / CI — `.dna/state.json` is gitignored, #93) → the
 *      explicit "no full audit recorded yet" wording, never silence.
 *   4. An older `state.json` with `severities` but no `lastAudit` reads without error.
 *   5. The recorded scope is reported when it differs from the current `includePaths` —
 *      a stale summary presented as current would be fabrication.
 *   6. `dna similar` does the equivalent, into its OWN key: the two commands share one
 *      file and neither clobbers the other's keys (read-modify-write of distinct keys).
 *   7. No identity → ZERO writes, still (the isolation guarantee): `dna similar` becoming
 *      a state writer must not create anything in a bare directory.
 *   8. `dna_check`'s MCP payload forwards `lastAudit` with the same conditional-inclusion
 *      convention as `staleness`/`skipped` — present when there is one, absent entirely
 *      (never null) when there is not.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execSync } from 'node:child_process'
import { runStart, runLint } from '../core/index.mjs'
import { runSimilar } from '../core/similar.mjs'
import { checkToolGroup } from '../mcp/tools/check-tools.mjs'
import { setEngine } from '../core/engine.mjs'
// #694: learned is the default engine now; this test is about the old engine's behaviour, so it pins it
setEngine('old')

let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }

function fakeServer() {
  const tools = {}
  return { tools, tool: (name, _d, _s, handler) => { tools[name] = handler } }
}
const parsePayload = (res) => JSON.parse(res.content[0].text)

const git = (cmd, cwd) => execSync(cmd, { cwd, stdio: 'pipe' })
function initGitRepo(root) {
  git('git init -q && git config maintenance.auto false && git config gc.auto 0', root)
  git('git config user.email test@example.com', root)
  git('git config user.name "Test"', root)
}
// `src` is this package's OWN DEFAULT_CONFIG.includePaths value, used here to build
// throwaway fixture paths — not a consumer-specific path baked into tooling logic.
const SRC = 'src' // generic-ok: this package's own DEFAULT_CONFIG.includePaths value
const readState = (root) => JSON.parse(fs.readFileSync(path.join(root, '.dna/state.json'), 'utf8'))

// Capture stdout so the printed no-op line itself can be asserted — the line is the whole
// point of this issue, so asserting only the return value would miss the actual fix.
async function capturedAsync(fn) {
  const lines = []
  const orig = console.log
  console.log = (...a) => lines.push(a.join(' '))
  try { return { ret: await fn(), lines } } finally { console.log = orig }
}
const joined = (lines) => lines.join('\n')

/** A project with an identity and one deliberate off-grid violation. */
function project(root) {
  fs.mkdirSync(path.join(root, SRC), { recursive: true })
  fs.writeFileSync(path.join(root, SRC, 'app.css'), `
:root {
  --ink: #14141a;
  --paper: #fbfbf9;
}
.page { color: var(--ink); background: var(--paper); padding: 16px; }
.odd { padding: 13px; }
`)
}

console.log('\nlast-audit summary — an empty diff never reads as a pass (issue #157)')

// ── 1 + 2 + 5. audit records; diff-mode no-op reports it and carries it forward ──
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-lastaudit-lint-'))
  initGitRepo(tmp)
  project(tmp)
  await runStart({ root: tmp })
  git('git add -A && git commit -q -m init', tmp)

  const auditRun = await capturedAsync(() => runLint({ root: tmp, audit: true }))
  expect(auditRun.ret.status === 'fail' && auditRun.ret.code === 1, 'audit run with a real violation still fails (exit 1) — unchanged')
  const state = readState(tmp)
  expect(!!state.severities, 'state.json keeps `severities` exactly as before')
  const rec = state.lastAudit?.lint
  expect(!!rec, 'an --audit run records lastAudit.lint')
  expect(rec.errors === auditRun.ret.errors.length && rec.warnings === auditRun.ret.warnings.length,
    'recorded counts are the run\'s real counts, not a guess')
  expect(typeof rec.at === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(rec.at), 'the record is dated (ISO timestamp)')
  expect(Array.isArray(rec.scope?.includePaths), 'the record stores the scope it was produced under')
  expect(!('lastAudit' in auditRun.ret), 'an --audit run does not report a "last audit" — it IS the audit')

  // clean tree → diff-mode no-op
  const diffRun = await capturedAsync(() => runLint({ root: tmp, audit: false, base: 'HEAD' }))
  expect(diffRun.ret.status === 'no-op' && diffRun.ret.code === 0, 'clean-tree diff run is still status no-op, exit 0 (hook stays fast, no new failures on old debt)')
  const out = joined(diffRun.lines)
  expect(/last full audit \d{4}-\d{2}-\d{2}: \d+ error\(s\), \d+ warning\(s\)/.test(out),
    'the no-op prints the dated last-audit line with the real counts')
  expect(new RegExp(`last full audit .*: ${rec.errors} error\\(s\\)`).test(out), 'the printed error count is the recorded one')
  expect(/run with --audit to re-check/.test(out), 'the line always names --audit as the way to get a current answer')
  expect(diffRun.ret.lastAudit?.errors === rec.errors, 'the diff-mode result object carries lastAudit')
  expect(readState(tmp).lastAudit?.lint?.at === rec.at, 'the diff-mode run CARRIED lastAudit FORWARD — it did not erase it')
  expect(!!readState(tmp).severities, 'and still wrote severities')

  // 5. scope change is stated, never silently implied
  fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), JSON.stringify({ includePaths: [`${SRC}/nested`] }))
  fs.mkdirSync(path.join(tmp, SRC, 'nested'), { recursive: true })
  const scoped = await capturedAsync(() => runLint({ root: tmp, audit: false, base: 'HEAD' }))
  expect(/recorded over a different scope/.test(joined(scoped.lines)),
    'a summary recorded under a different includePaths scope says so rather than passing as current')
  fs.rmSync(path.join(tmp, 'ds-lint.config.json'))

  // 4. an older state.json (severities only, no lastAudit) reads without error
  fs.writeFileSync(path.join(tmp, '.dna/state.json'), JSON.stringify({ severities: { 'arbitrary-values': 'error' } }, null, 2))
  const legacy = await capturedAsync(() => runLint({ root: tmp, audit: false, base: 'HEAD' }))
  expect(legacy.ret.status === 'no-op', 'a pre-#157 state.json with no lastAudit reads without error')
  expect(/no full audit recorded yet — run with --audit/.test(joined(legacy.lines)),
    'and reports honestly that there is no record, rather than inventing one')

  // 3. no state.json at all (fresh clone / CI — it is gitignored local state, #93)
  fs.rmSync(path.join(tmp, '.dna/state.json'))
  const fresh = await capturedAsync(() => runLint({ root: tmp, audit: false, base: 'HEAD' }))
  expect(/no full audit recorded yet — run with --audit/.test(joined(fresh.lines)),
    'a fresh clone with no recorded audit says so explicitly, never prints nothing')
  expect(!('lastAudit' in fresh.ret), 'no record → the result object omits lastAudit entirely (never null)')

  // 8. MCP forwarding, next to the existing staleness/skipped forwarding convention
  await runLint({ root: tmp, audit: true })
  const server = fakeServer()
  checkToolGroup.register(server, async () => ({ root: tmp }))
  const noOpPayload = parsePayload(await server.tools.dna_check({ cwd: tmp, audit: false }))
  expect(!!noOpPayload.lastAudit && typeof noOpPayload.lastAudit.at === 'string',
    'dna_check MCP payload includes lastAudit when a client passes audit:false and a record exists')
  const auditPayload = parsePayload(await server.tools.dna_check({ cwd: tmp }))
  expect(!('lastAudit' in auditPayload), 'the default audit:true payload has no lastAudit key at all (it IS the audit)')
}

// ── 6. dna similar: same behaviour, its own key, no clobbering ──
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-lastaudit-similar-'))
  initGitRepo(tmp)
  project(tmp)
  fs.mkdirSync(path.join(tmp, SRC, 'ui'), { recursive: true })
  fs.writeFileSync(path.join(tmp, SRC, 'ui/Pill.tsx'),
    'export function Pill({ children }: any) { return <span className="inline-flex items-center rounded-full px-2 py-1 text-xs font-medium">{children}</span> }\n')
  fs.writeFileSync(path.join(tmp, SRC, 'Screen.tsx'),
    'export function Screen() { return <div><span className="inline-flex items-center rounded-full px-2 py-1 text-xs font-medium">hi</span></div> }\n')
  fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), JSON.stringify({ includePaths: [SRC], inventory: { dirs: [`${SRC}/ui`] } }, null, 2))
  await runStart({ root: tmp })
  await runLint({ root: tmp, audit: true })       // so severities + lastAudit.lint exist first
  git('git add -A && git commit -q -m init', tmp)

  const lintRecord = readState(tmp).lastAudit?.lint
  const auditRun = await capturedAsync(() => runSimilar({ root: tmp, audit: true }))
  expect(auditRun.ret.code === 0, 'similar --audit stays advisory (exit 0) — unchanged')
  const sRec = readState(tmp).lastAudit?.similar
  expect(!!sRec && typeof sRec.at === 'string', 'similar --audit records lastAudit.similar')
  expect(typeof sRec.rebuilds === 'number' && typeof sRec.cloneClusters === 'number', 'the record carries rebuild and clone-cluster counts')
  expect(readState(tmp).lastAudit?.lint?.at === lintRecord?.at && !!readState(tmp).severities,
    'similar wrote its own key WITHOUT clobbering dna check\'s severities / lastAudit.lint')

  const diffRun = await capturedAsync(() => runSimilar({ root: tmp, audit: false, base: 'HEAD' }))
  expect(diffRun.ret.status === 'no-op' && diffRun.ret.code === 0, 'clean-tree similar diff run is still no-op, exit 0')
  expect(/last full audit \d{4}-\d{2}-\d{2}: \d+ rebuild\(s\), \d+ clone cluster\(s\)/.test(joined(diffRun.lines)),
    'the similar no-op prints its own dated last-audit line')
  expect(readState(tmp).lastAudit?.similar?.at === sRec.at, 'a diff-mode similar run carries its record forward (writes nothing over it)')

  fs.rmSync(path.join(tmp, '.dna/state.json'))
  const noRecord = await capturedAsync(() => runSimilar({ root: tmp, audit: false, base: 'HEAD' }))
  expect(/no full audit recorded yet — run with --audit/.test(joined(noRecord.lines)),
    'similar with no record says so explicitly too')
  expect(!fs.existsSync(path.join(tmp, '.dna/state.json')), 'a diff-mode similar run with no record writes no state file')
}

// ── 7. isolation: no identity → ZERO writes ──
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-lastaudit-bare-'))
  fs.mkdirSync(path.join(tmp, SRC), { recursive: true })
  fs.writeFileSync(path.join(tmp, SRC, 'a.css'), '.x { padding: 13px; }\n')
  const before = fs.readdirSync(tmp).sort().join(',')
  await capturedAsync(() => runSimilar({ root: tmp, audit: true }))
  await capturedAsync(() => runSimilar({ root: tmp, audit: false, base: 'HEAD' }))
  await capturedAsync(() => runLint({ root: tmp, audit: true }))
  const after = fs.readdirSync(tmp).sort().join(',')
  expect(before === after, 'no identity: neither dna check nor dna similar writes anything (isolation guarantee holds)')
  expect(!fs.existsSync(path.join(tmp, '.dna')), 'no .dna/ directory is created in a bare project')
}

console.log(failures ? `\n${failures} failure(s)\n` : '\nall passed\n')
process.exit(failures ? 1 : 0)
