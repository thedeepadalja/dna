#!/usr/bin/env node
/**
 * Issue #409 — seed lines that were false on every `dna start --force`.
 *
 *   [not-text]   a seed line whose `reason` (or `rule`, `from`, `at`) is not text — `42`, `true`,
 *                an object, a list — is named as invalid and not applied: `seed line 1: "reason"
 *                is a number, not text — line not applied; …`. Before, `42` was recorded as
 *                `reason: "42"` and every later `--force` printed a false "recorded reason "42"
 *                replaced … → "42"". The run reaches a fixed point; a valid line beside it still
 *                applies; the summary counts it with the malformed lines.
 *   [not-object] a line that is no JSON object (`42`, `"x"`, `[…]`, `null`) is named the same way
 *                (a number or a string used to stop `dna start` with a TypeError, `null` was
 *                dropped without a word).
 *   [agree]      `dna check` reads the seed through the same reader: an entry an earlier dna
 *                stamped from the numeric-reason line is pinned in check exactly when `--force`
 *                keeps it (#247).
 *   [mcp]        `dna_start_preview` carries `seedInvalidLines`; absent when there is none.
 *   [glob-code]  a glob with no `from` (or `from: code`) names a `from: code` token as newly matched
 *                only on the run the glob begins to govern it; the second and later `--force`
 *                print nothing and say `identity unchanged`. A token added later is named once.
 *   [heading]    the heading says what happened: "new on this run" (a first `dna start`, a token
 *                added) or "recorded `from: code` before, now governed by the glob" (an existing
 *                token), each with its own rows; one run can print both.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { computeIdentity, runLint } from '../core/index.mjs'
import { loadSeed } from '../core/seed.mjs'
import { startToolGroup } from '../mcp/tools/start-tools.mjs'

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '../bin/dna.mjs')
let failures = 0
const expect = (cond, msg, got) => { if (!cond) { failures++; console.log(`  ✗ ${msg}${got ? `\n      got: ${got()}` : ''}`) } else console.log(`  ✓ ${msg}`) }
console.log('\nseed-lines-not-text (issue #409) — a seed line that is not text is named and not applied; "newly matched" only when the glob changes the entry')

const TODAY = new Date().toISOString().slice(0, 10)
const scratch = []
const mk = (tag) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), `dna-409-${tag}-`)); scratch.push(d); return d }
const write = (root, files) => { for (const [f, t] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), t) } }
const ID = '.dna/identity.yaml'
const read = (root, f = ID) => fs.readFileSync(path.join(root, f), 'utf8')
const cli = (root, ...args) => { const r = spawnSync(process.execPath, [BIN, ...args], { cwd: root, encoding: 'utf8', timeout: 120_000 }); return { code: r.status, out: (r.stdout || '') + (r.stderr || '') } }
const line = (text, name) => text.split('\n').find((l) => l.startsWith(`  ${name}:`)) ?? null
async function quiet(fn) { const log = console.log; console.log = () => {}; try { return await fn() } finally { console.log = log } }

const CFG = JSON.stringify({ includePaths: ['ui', 'styles'], tokenSources: ['styles/**/*.css'], provenanceSeed: 'design/seed.jsonl' })
// the issue's repro: one declared token, a first `dna start` with no seed, then the seed line
const project = (tag, css = ':root{--ink:#111111}\n') => {
  const root = mk(tag)
  write(root, { 'styles/tokens.css': css, 'ui/a.css': '.a{color: var(--ink); padding:8px}\n', 'ds-lint.config.json': CFG })
  cli(root, 'start', '--yes')
  return root
}
const INK = (root) => line(read(root), 'ink')

// ── [not-text] ─────────────────────────────────────────────────────────────────────────────
{
  const root = project('reason-42')
  const ink0 = INK(root)
  write(root, { 'design/seed.jsonl': '{"rule":"palette.ink","from":"design","at":"2026-01-01","reason":42}\n' })
  const f1 = cli(root, 'start', '--force')
  expect(f1.code === 0 && f1.out.includes('  ⚠ seed line 1: "reason" is a number, not text — line not applied; write it as text: "reason":"42"'),
    '[not-text] the issue\'s repro: the numeric reason is named — seed line 1, the field, what it is, not applied, and how to write it', () => f1.out)
  expect(INK(root) === ink0 && !/replaced by provenance-seed rule/.test(f1.out), '[not-text] ...and the line is not applied: ink keeps its from: code entry, nothing is "replaced"', () => `${INK(root)}\n${f1.out}`)
  expect(f1.out.includes(' · 1 malformed seed line(s) — see warnings') && !f1.out.includes('provenance seed: 1 inherited'), '[not-text] the summary counts it with the malformed seed lines, and not as an inherited entry', () => f1.out)
  expect(!read(root).includes('"reason":42'), '[not-text] a line not applied is not written into history: either', () => read(root))
  const after = read(root)
  for (const n of [2, 3]) {
    const f = cli(root, 'start', '--force')
    expect(read(root) === after && /identity unchanged/.test(f.out) && !/replaced by provenance-seed rule/.test(f.out) && f.out.includes('seed line 1: "reason" is a number, not text'),
      `[not-text] --force #${n}: identity unchanged, no false "replaced" line, the line still named`, () => f.out)
  }
}
{
  // every field and kind of value; a valid line beside the invalid ones still applies
  const root = project('fields', ':root{--ink:#111111;--paper:#fafafa}\n')
  write(root, {
    'design/seed.jsonl': [
      '{"rule":"palette.ink","from":"design","at":"2026-01-01","reason":true}',
      '{"rule":"palette.ink","from":"design","at":"2026-01-01","reason":{"note":"x"}}',
      '{"rule":"palette.ink","from":"design","at":"2026-01-01","reason":["a","b"]}',
      '{"rule":"palette.ink","from":7,"at":20260101}',
      '{"rule":42,"from":"design"}',
      '{"rule":"palette.paper","from":"design","at":"2026-02-02","reason":"kept as text","value":12}',
      '{"rule":"palette.ink","from":"design","at":null,"reason":null}',
    ].join('\n') + '\n',
  })
  const f = cli(root, 'start', '--force')
  const want = [
    '⚠ seed line 1: "reason" is a boolean, not text — line not applied; write it as text: "reason":"true"',
    '⚠ seed line 2: "reason" is an object, not text — line not applied; write it as text: "reason":"…"',
    '⚠ seed line 3: "reason" is a list, not text — line not applied; write it as text: "reason":"…"',
    '⚠ seed line 4: "from" is a number, "at" is a number, not text — line not applied; write them as text: "from":"7","at":"20260101"',
    '⚠ seed line 5: "rule" is a number, not text — line not applied; write it as text: "rule":"42"',
  ]
  expect(want.every((w) => f.out.includes(w)), '[not-text] true, an object, a list, a numeric from and at, a numeric rule: each named with its line and fields', () => f.out)
  expect(f.out.includes(' · 5 malformed seed line(s) — see warnings') && !/seed line [67]:/.test(f.out), '[not-text] ...counted; a string reason beside them (with a numeric `value`, which is never read) and null fields (the same as leaving them out) are valid', () => f.out)
  expect(line(read(root), 'paper') === '  paper: { value: "#fafafa", from: design, at: 2026-02-02, reason: "kept as text" }   # declared', '[not-text] the valid line beside them is applied', () => line(read(root), 'paper'))
  expect(/^ {2}ink: \{ value: "#111111", from: design, at: \d{4}-\d{2}-\d{2} \}/m.test(read(root)), '[not-text] ...and so is the line whose at and reason are null', () => INK(root))
  const g = cli(root, 'start', '--force')
  expect(/identity unchanged/.test(g.out), '[not-text] the next --force is a fixed point', () => g.out)
  const draft = await quiet(() => computeIdentity({ root, force: true }))
  expect(draft.seedInvalidLines?.map((x) => x.line).join() === '1,2,3,4,5' && draft.seedInvalidLines[0].problem === '"reason" is a boolean, not text' && !draft.seedMalformedLines, '[not-text] the draft carries seedInvalidLines ({ line, problem, fix }), apart from the lines that are not JSON', () => JSON.stringify(draft.seedInvalidLines))
}

// ── [not-object] ───────────────────────────────────────────────────────────────────────────
{
  const root = project('not-object')
  write(root, { 'design/seed.jsonl': '42\n"palette.ink"\n[{"rule":"palette.ink"}]\nnull\nfalse\n{not json\n{"rule":"palette.ink","from":"design","at":"2026-03-03","reason":"real"}\n' })
  const f = cli(root, 'start', '--force')
  expect(f.code === 0 && !/TypeError|at file:/.test(f.out), '[not-object] a number or a string on a seed line no longer stops dna start with a TypeError', () => f.out)
  const want = ['seed line 1: the line is a number, not a seed rule', 'seed line 2: the line is a string, not a seed rule', 'seed line 3: the line is a list, not a seed rule', 'seed line 4: the line is null, not a seed rule', 'seed line 5: the line is a boolean, not a seed rule']
  expect(want.every((w) => f.out.includes(`  ⚠ ${w} — line not applied; write one JSON object per line ({"rule":"palette.ink","from":"design"})`)) && f.out.includes('⚠ malformed seed line (line 6): not valid JSON — skipped'),
    '[not-object] each is named with its line (null and false too, which were dropped without a word); the line that is not JSON keeps its own message', () => f.out)
  expect(f.out.includes(' · 6 malformed seed line(s) — see warnings') && INK(root) === '  ink: { value: "#111111", from: design, at: 2026-03-03, reason: "real" }   # declared', '[not-object] counted together; the real line after them applies', () => `${INK(root)}\n${f.out}`)
  const r = loadSeed(root, 'design/seed.jsonl')
  expect(r.entries.length === 1 && r.malformed.join() === '6' && r.invalid.map((x) => x.line).join() === '1,2,3,4,5', '[not-object] loadSeed: entries, malformed (not JSON) and invalid (no seed rule) apart', () => JSON.stringify(r))
}

// ── [agree] (#247) — check reads the seed through the same reader ────────────────────────────
{
  const root = project('agree')
  // an earlier dna applied the numeric-reason line: the entry holds its stamp, reason as text
  write(root, { [ID]: read(root).replace(/^ {2}ink: \{.*$/m, '  ink: { value: "#111111", from: design, at: 2026-01-01, reason: "42" }   # declared') + '  - {"rule":"palette.ink","from":"design","at":"2026-01-01","reason":42}\n'.replace(/^/, read(root).includes('\nhistory:') ? '' : 'history:\n') })
  write(root, { 'design/seed.jsonl': '{"rule":"palette.ink","from":"design","at":"2026-01-01","reason":42}\n', 'styles/tokens.css': ':root{--ink:#222222}\n' })
  const draft = await quiet(() => computeIdentity({ root, force: true }))
  const lint = await quiet(() => runLint({ root, audit: true }))
  const fromStart = (draft.declaredShadowed ?? []).filter((d) => !d.sameValue).map((d) => d.rule).join()
  const fromCheck = (lint.pinnedValues?.pinned ?? []).map((p) => p.rule).join()
  expect(fromStart === 'palette.ink' && fromCheck === 'palette.ink', '[agree] the line not applied governs nothing in start or in check: both keep the recorded entry as pinned (#247)', () => JSON.stringify({ fromStart, fromCheck }))
  expect(/^ {2}ink: \{ value: "#111111", from: "design", at: 2026-01-01, reason: "42" \}/m.test(draft.identityContent), '[agree] --force keeps the recorded entry as recorded', () => line(draft.identityContent, 'ink'))
}

// ── [mcp] ──────────────────────────────────────────────────────────────────────────────────
{
  const tools = {}
  const server = { tool: (name, _d, _s, handler) => { tools[name] = handler } }
  const root = project('mcp')
  write(root, { 'design/seed.jsonl': '{"rule":"palette.ink","reason":42}\n' })
  startToolGroup.register(server, async () => ({ root }))
  const payload = JSON.parse((await tools.dna_start_preview({ force: true })).content[0].text)
  expect(payload.seedInvalidLines?.length === 1 && payload.seedInvalidLines[0].line === 1 && payload.seedInvalidLines[0].problem === '"reason" is a number, not text' && payload.seedInvalidLines[0].fix === 'write it as text: "reason":"42"', '[mcp] dna_start_preview carries seedInvalidLines', () => JSON.stringify(payload.seedInvalidLines))
  write(root, { 'design/seed.jsonl': '{"rule":"palette.ink","reason":"42"}\n' })
  const p2 = JSON.parse((await tools.dna_start_preview({ force: true })).content[0].text)
  expect(!('seedInvalidLines' in p2), '[mcp] ...and has no seedInvalidLines key when every line is a seed rule')
}

// ── [glob-code] ────────────────────────────────────────────────────────────────────────────
for (const seedLine of ['{"rule":"palette.*"}', '{"rule":"palette.*","from":"code"}']) {
  const tag = seedLine.includes('code') ? 'from-code' : 'no-from'
  const root = project(`glob-${tag}`)
  const ink0 = INK(root)
  write(root, { 'design/seed.jsonl': seedLine + '\n' })
  const f1 = cli(root, 'start', '--force')
  expect(f1.out.includes('  1 token newly matched by a glob seed rule — recorded `from: code` before, now governed by the glob: given the rule\'s from and none of its at or reason (the date moves to today only when the from changes; a reason written on the entry is kept):') &&
    f1.out.includes(`      palette.ink: glob "palette.*" (design/seed.jsonl line 1) → from: code, at: ${ink0.match(/at: ([\d-]+)/)[1]}`) && !f1.out.includes('a token that is new on this run'),
  `[glob-code] ${tag}: the first --force names ink, under the heading for an existing from: code token (its date kept), not "new on this run"`, () => f1.out)
  const after = read(root)
  for (const n of [2, 3]) {
    const f = cli(root, 'start', '--force')
    expect(read(root) === after && /identity unchanged/.test(f.out) && !f.out.includes('newly matched'), `[glob-code] ${tag}: --force #${n} is a fixed point — identity unchanged, nothing newly matched`, () => f.out)
  }
  // a token added later is new on that run, and named that once
  write(root, { 'styles/tokens.css': ':root{--ink:#111111;--paper:#fafafa}\n' })
  const g = cli(root, 'start', '--force')
  expect(g.out.includes("  1 token newly matched by a glob seed rule — recorded with the rule's from, today's date and no reason (a glob rule never back-dates a token that is new on this run):") && g.out.includes(`palette.paper: glob "palette.*" (design/seed.jsonl line 1) → from: code, at: ${TODAY}`) && !g.out.includes('palette.ink: glob'),
    `[glob-code] ${tag}: a token added later is named once, as new on this run`, () => g.out)
  const h = cli(root, 'start', '--force')
  expect(/identity unchanged/.test(h.out) && !h.out.includes('newly matched'), `[glob-code] ${tag}: ...and not again`, () => h.out)
}
{
  // a first `dna start` with the glob: every token is new on this run; the next --force says nothing
  const root = mk('glob-first')
  write(root, { 'styles/tokens.css': ':root{--ink:#111111}\n', 'ui/a.css': '.a{color: var(--ink)}\n', 'ds-lint.config.json': CFG, 'design/seed.jsonl': '{"rule":"palette.*"}\n' })
  const s = cli(root, 'start', '--yes')
  expect(s.out.includes("1 token newly matched by a glob seed rule — recorded with the rule's from, today's date and no reason (a glob rule never back-dates a token that is new on this run):"), '[glob-code] a first dna start names the token as new on this run', () => s.out)
  const f = cli(root, 'start', '--force')
  expect(/identity unchanged/.test(f.out) && !f.out.includes('newly matched'), '[glob-code] ...and the next --force does not name it again', () => f.out)
}

// ── [heading] ──────────────────────────────────────────────────────────────────────────────
{
  // a glob with its own from claims an existing token and a new one in the same run
  const root = project('heading')
  write(root, { 'design/seed.jsonl': '{"rule":"palette.*","from":"design","at":"2026-01-01","reason":"ramp"}\n', 'styles/tokens.css': ':root{--ink:#111111;--paper:#fafafa}\n' })
  const f = cli(root, 'start', '--force')
  const out = f.out.split('\n')
  const iNew = out.findIndex((l) => l.startsWith('  1 token newly matched by a glob seed rule — recorded with the rule\'s from, today\'s date'))
  const iOld = out.findIndex((l) => l.startsWith('  1 token newly matched by a glob seed rule — recorded `from: code` before, now governed by the glob'))
  expect(iNew >= 0 && iOld > iNew && out[iNew + 1] === `      palette.paper: glob "palette.*" (design/seed.jsonl line 1) → from: design, at: ${TODAY} (not the rule's at: 2026-01-01, reason: "ramp")` &&
    out[iOld + 1] === `      palette.ink: glob "palette.*" (design/seed.jsonl line 1) → from: design, at: ${TODAY} (not the rule's at: 2026-01-01, reason: "ramp")`,
  '[heading] one run, two headings: paper under "new on this run", ink under "recorded from: code before, now governed by the glob" — each with its own row', () => f.out)
  const draft = await quiet(() => computeIdentity({ root: project('heading-draft', ':root{--ink:#111111;--paper:#fafafa}\n'), force: true }))
  expect(!draft.globNewlyMatched, '[heading] (control) no seed: no globNewlyMatched')
  write(root, { [ID]: read(root).replace(/^ {2}ink: \{ value: "#111111", from: design/m, '  ink: { value: "#111111", from: code') })
  const d2 = await quiet(() => computeIdentity({ root, force: true }))
  expect(d2.globNewlyMatched?.map((g) => `${g.rule}:${g.kind}`).join() === 'palette.ink:claimed' && d2.structured.globNewlyMatched?.[0]?.kind === 'claimed', '[heading] globNewlyMatched carries kind (claimed / new), in structured too', () => JSON.stringify(d2.globNewlyMatched))
  const g = cli(root, 'start', '--force')
  const h = cli(root, 'start', '--force')
  expect(g.out.includes('palette.ink: glob') && /identity unchanged/.test(h.out) && !h.out.includes('newly matched'), '[heading] handed back with from: code, the glob claims it again once; then a fixed point', () => `${g.out}\n${h.out}`)
}

for (const d of scratch) fs.rmSync(d, { recursive: true, force: true })
console.log(failures ? `✗ seed-lines-not-text: ${failures} failure(s)` : '✓ seed-lines-not-text: all checks passed')
process.exit(failures ? 1 : 0)
