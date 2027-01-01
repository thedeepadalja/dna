#!/usr/bin/env node
/**
 * Issue #410 — a glob seed rule that newly claims a `from: code` entry carrying a hand-written
 * `reason` keeps that reason; the reason is no part of a glob's stamp (ADR-0005's "exact
 * stamp" test, refined: under a glob an entry is seed-governed while its `from` is the glob's;
 * under an exact rule `from`, `at` and `reason` must all hold).
 *
 *   [repro]        the issue's repro: `from: design` glob over `ink` (`reason: "hand note"`): the
 *                  glob's from and the date are stamped, the reason is kept, the diff shows only
 *                  the provenance change; the 2nd and 3rd `--force` say `identity unchanged`.
 *   [code-glob]    the same with a glob with no `from`: the reason is no longer dropped.
 *   [governed]     the claimed entry is seed-governed, not a hand fix: a value changed in the
 *                  code is re-derived (reason kept), and check / doctor name nothing pinned.
 *   [edit-reason]  editing the kept reason by hand keeps it seed-governed: no hand fix, the new
 *                  reason kept, a later code value still followed; start and check agree.
 *   [remove-glob]  removing the glob rule leaves the entry as recorded, reason included.
 *   [from-fix]     a changed `from` under the glob is still a hand fix (kept, named).
 *   [exact]        an exact rule's reason still replaces the recorded one, the diff naming
 *                  both — on a `from: code` entry and on one a glob claimed; a reason edited
 *                  on an exact rule's entry is still a hand fix.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { computeIdentity, runLint, runDoctor } from '../core/index.mjs'

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '../bin/dna.mjs')
let failures = 0
const expect = (cond, msg, got) => { if (!cond) { failures++; console.log(`  ✗ ${msg}${got ? `\n      got: ${got()}` : ''}`) } else console.log(`  ✓ ${msg}`) }
console.log('\nglob-keeps-hand-reason (issue #410) — a glob claiming a from: code entry keeps its hand-written reason')

const TODAY = new Date().toISOString().slice(0, 10)
const scratch = []
const mk = (tag) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), `dna-410-${tag}-`)); scratch.push(d); return d }
const write = (root, files) => { for (const [f, t] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), t) } }
const ID = '.dna/identity.yaml'
const read = (root, f = ID) => fs.readFileSync(path.join(root, f), 'utf8')
const cli = (root, ...args) => { const r = spawnSync(process.execPath, [BIN, ...args], { cwd: root, encoding: 'utf8', timeout: 120_000 }); return { code: r.status, out: (r.stdout || '') + (r.stderr || '') } }
const line = (text, name) => text.split('\n').find((l) => l.startsWith(`  ${name}:`)) ?? null
const editLine = (root, name, to) => write(root, { [ID]: read(root).split('\n').map((l) => (l.startsWith(`  ${name}:`) ? `  ${name}: ${to}` : l)).join('\n') })
async function quiet(fn) { const log = console.log; console.log = () => {}; try { return await fn() } finally { console.log = log } }
const pinnedIn = async (root) => {
  const lint = await quiet(() => runLint({ root, audit: true }))
  const doc = (await runDoctor({ root })).checks.find((c) => c.id === 'pinned-values')
  const draft = await quiet(() => computeIdentity({ root, force: true }))
  return {
    check: (lint.pinnedValues?.pinned ?? []).map((p) => p.rule).join(),
    doctor: (doc?.pinnedValues?.pinned ?? []).map((p) => p.rule).join(),
    start: (draft.declaredShadowed ?? []).filter((d) => !d.sameValue).map((d) => d.rule).join(),
  }
}

const CFG = JSON.stringify({ includePaths: ['ui', 'styles'], tokenSources: ['styles/**/*.css'], provenanceSeed: 'design/seed.jsonl' })
// the issue's repro: `ink` recorded `from: code` with a hand-written reason, then the glob line
const project = (tag, seed) => {
  const root = mk(tag)
  write(root, { 'styles/tokens.css': ':root{--ink:#111111}\n', 'ui/a.css': '.a{color: var(--ink); padding:8px}\n', 'ds-lint.config.json': CFG })
  cli(root, 'start', '--yes')
  write(root, { [ID]: read(root).replace(/^( {2}ink: \{ value: "#111111", from: code, at: [\d-]+) \}/m, '$1, reason: "hand note" }') })
  const at = line(read(root), 'ink').match(/at: ([\d-]+)/)[1]
  if (seed != null) write(root, { 'design/seed.jsonl': seed })
  return { root, at }
}
const GLOB = '{"rule":"palette.*","from":"design"}\n'

// ── [repro] ────────────────────────────────────────────────────────────────────────────────
{
  const { root, at } = project('repro', GLOB)
  expect(line(read(root), 'ink') === `  ink: { value: "#111111", from: code, at: ${at}, reason: "hand note" }   # declared`, '[repro] setup: ink is from: code with a hand-written reason', () => line(read(root), 'ink'))
  const f1 = cli(root, 'start', '--force')
  expect(line(read(root), 'ink') === `  ink: { value: "#111111", from: design, at: ${TODAY}, reason: "hand note" }   # declared`, '[repro] the glob stamps its from and the date, and the hand-written reason is kept', () => line(read(root), 'ink'))
  expect(f1.out.includes(`~ ink: from: code, at: ${at}, reason: hand note → from: design, at: ${TODAY}, reason: hand note`) && !/~ ink: reason/.test(f1.out) && !/replaced by provenance-seed rule/.test(f1.out),
    '[repro] the diff shows only the provenance change — no "reason → (none)" line, no "replaced" line', () => f1.out)
  expect(f1.out.includes(`palette.ink: glob "palette.*" (design/seed.jsonl line 1) → from: design, at: ${TODAY}, reason: "hand note" (the entry's own, kept)`) && f1.out.includes('a reason written on the entry is kept):'),
    '[repro] the newly-matched line says the reason is the entry\'s own, kept', () => f1.out)
  const after = read(root)
  for (const n of [2, 3]) {
    const f = cli(root, 'start', '--force')
    expect(read(root) === after && /identity unchanged/.test(f.out) && !f.out.includes('hand fix kept') && !f.out.includes('newly matched'), `[repro] --force #${n}: identity unchanged — the entry is the glob's, not a hand fix`, () => f.out)
  }
  const draft = await quiet(() => computeIdentity({ root: project('repro-draft', GLOB).root, force: true }))
  const g = draft.globNewlyMatched?.[0]
  const s = draft.structured.palette.find((e) => e.name === 'ink')
  expect(g?.reason === 'hand note' && g.kind === 'claimed' && s?.provenance?.reason === 'hand note' && s.provenance.from === 'design', '[repro] globNewlyMatched and the structured provenance (dna_start_preview) carry the kept reason', () => JSON.stringify({ g, p: s?.provenance }))
}

// ── [code-glob] ────────────────────────────────────────────────────────────────────────────
{
  const { root, at } = project('code-glob', '{"rule":"palette.*"}\n')
  const f1 = cli(root, 'start', '--force')
  expect(line(read(root), 'ink') === `  ink: { value: "#111111", from: code, at: ${at}, reason: "hand note" }   # declared` && !/~ ink: reason|replaced by provenance-seed rule/.test(f1.out),
    '[code-glob] a glob with no from keeps the reason too (it used to drop it as "replaced … → (none)")', () => `${line(read(root), 'ink')}\n${f1.out}`)
  const after = read(root)
  const f2 = cli(root, 'start', '--force'), f3 = cli(root, 'start', '--force')
  expect(read(root) === after && [f2, f3].every((f) => /identity unchanged/.test(f.out) && !f.out.includes('newly matched')), '[code-glob] --force #2 and #3: identity unchanged', () => f3.out)
}

// ── [governed] ─────────────────────────────────────────────────────────────────────────────
{
  const { root } = project('governed', GLOB)
  cli(root, 'start', '--force')
  write(root, { 'styles/tokens.css': ':root{--ink:#222222}\n', 'ui/a.css': '.a{color: var(--ink); padding:8px}\n' })
  const p = await pinnedIn(root)
  expect(!p.check && !p.doctor && !p.start, '[governed] with the code changed, check, doctor and start name nothing pinned — the claimed entry is seed-governed', () => JSON.stringify(p))
  const f = cli(root, 'start', '--force')
  expect(line(read(root), 'ink') === `  ink: { value: "#222222", from: design, at: ${TODAY}, reason: "hand note" }   # declared` && !f.out.includes('hand fix kept'), '[governed] --force re-derives its value from the code and keeps the reason', () => `${line(read(root), 'ink')}\n${f.out}`)
  const g = cli(root, 'start', '--force')
  expect(/identity unchanged/.test(g.out), '[governed] ...then a fixed point', () => g.out)
}

// ── [edit-reason] ──────────────────────────────────────────────────────────────────────────
{
  const { root } = project('edit-reason', GLOB)
  cli(root, 'start', '--force')
  editLine(root, 'ink', '{ value: "#111111", from: design, at: 2026-09-01, reason: "hand note, edited" }   # declared')
  const before = read(root)
  const f1 = cli(root, 'start', '--force')
  expect(read(root) === before && /identity unchanged/.test(f1.out) && !f1.out.includes('hand fix kept') && !f1.out.includes('newly matched'), '[edit-reason] an edited reason (and at) under the glob: still the glob\'s — identity unchanged, no hand fix named', () => f1.out)
  write(root, { 'styles/tokens.css': ':root{--ink:#333333}\n' })
  const p = await pinnedIn(root)
  expect(!p.check && !p.doctor && !p.start, '[edit-reason] ...not a value-changing hand fix: nothing pinned in check, doctor or start', () => JSON.stringify(p))
  const f2 = cli(root, 'start', '--force')
  expect(line(read(root), 'ink') === `  ink: { value: "#333333", from: design, at: ${TODAY}, reason: "hand note, edited" }   # declared`, '[edit-reason] ...the code\'s new value is followed, the edited reason kept', () => line(read(root), 'ink'))
  const f3 = cli(root, 'start', '--force')
  expect(/identity unchanged/.test(f3.out) && !f2.out.includes('hand fix kept'), '[edit-reason] ...then a fixed point', () => f3.out)
}

// ── [remove-glob] ──────────────────────────────────────────────────────────────────────────
{
  const { root } = project('remove', GLOB)
  cli(root, 'start', '--force')
  const claimed = line(read(root), 'ink')
  write(root, { 'design/seed.jsonl': '' })
  const f1 = cli(root, 'start', '--force')
  expect(line(read(root), 'ink') === `  ink: { value: "#111111", from: "design", at: ${TODAY}, reason: "hand note" }` && claimed.startsWith(`  ink: { value: "#111111", from: design, at: ${TODAY}, reason: "hand note" }`) && !/~ ink:|- ink:/.test(f1.out),
    '[remove-glob] with the glob rule removed, the entry is kept as recorded — value, from, at and the reason (written as a preserved entry is)', () => `${claimed}\n${line(read(root), 'ink')}\n${f1.out}`)
  const after = read(root)
  const f2 = cli(root, 'start', '--force'), f3 = cli(root, 'start', '--force')
  expect(read(root) === after && [f2, f3].every((f) => /identity unchanged/.test(f.out)), '[remove-glob] --force #2 and #3: identity unchanged', () => f3.out)
  write(root, { 'styles/tokens.css': ':root{--ink:#444444}\n' })
  expect((await pinnedIn(root)).check === 'palette.ink', '[remove-glob] ...and it is now pinned (no rule governs it): check names it')
}

// ── [from-fix] ─────────────────────────────────────────────────────────────────────────────
{
  const { root } = project('from-fix', GLOB)
  cli(root, 'start', '--force')
  editLine(root, 'ink', '{ value: "#111111", from: "ink team", at: 2026-09-01, reason: "hand note" }   # declared')
  const f = cli(root, 'start', '--force')
  expect(f.out.includes('1 hand fix kept — a seed rule governs an entry only while its from, its at (where the rule stamped one) and its reason are what the rule stamps (under a glob rule, only its from: a glob stamps no at or reason of its own);') &&
    f.out.includes('palette.ink: kept your hand fix (from: ink team, at: 2026-09-01, reason: "hand note")') && /^ {2}ink: \{ value: "#111111", from: "ink team", at: 2026-09-01, reason: "hand note" \}/m.test(read(root)),
  '[from-fix] a from changed by hand under the glob is a hand fix: kept, named, the heading says what a glob\'s stamp is', () => f.out)
  const g = cli(root, 'start', '--force')
  expect(/identity unchanged/.test(g.out) && g.out.includes('kept your hand fix'), '[from-fix] ...then a fixed point that still names it', () => g.out)
}

// ── [exact] ────────────────────────────────────────────────────────────────────────────────
{
  const EXACT = '{"rule":"palette.ink","from":"design","at":"2026-01-01","reason":"seed reason"}\n'
  const { root } = project('exact', EXACT)
  const f1 = cli(root, 'start', '--force')
  expect(line(read(root), 'ink') === '  ink: { value: "#111111", from: design, at: 2026-01-01, reason: "seed reason" }   # declared' &&
    /! palette\.ink: recorded reason "hand note" replaced by provenance-seed rule "palette\.ink" → "seed reason" \(the seed file is authoritative for entries it governs\) — line \d+ on disk/.test(f1.out),
  '[exact] an exact rule\'s reason still replaces the hand-written one, the diff naming both', () => f1.out)
  const f2 = cli(root, 'start', '--force')
  expect(/identity unchanged/.test(f2.out), '[exact] ...then a fixed point', () => f2.out)
  editLine(root, 'ink', '{ value: "#111111", from: design, at: 2026-01-01, reason: "mine now" }   # declared')
  const f3 = cli(root, 'start', '--force')
  expect(f3.out.includes('palette.ink: kept your hand fix (from: design, at: 2026-01-01, reason: "mine now")') && !f3.out.includes('under a glob rule'), '[exact] a reason edited on an exact rule\'s entry is still a hand fix (ADR-0005), and the heading is the exact-rule one', () => f3.out)
}
{
  // an exact rule added over a token a glob claimed with a kept reason
  const { root } = project('exact-over-glob', GLOB)
  cli(root, 'start', '--force')
  write(root, { 'design/seed.jsonl': GLOB + '{"rule":"palette.ink","from":"design","at":"2026-02-02","reason":"decided"}\n' })
  const f = cli(root, 'start', '--force')
  expect(line(read(root), 'ink') === '  ink: { value: "#111111", from: design, at: 2026-02-02, reason: "decided" }   # declared' && /! palette\.ink: recorded reason "hand note" replaced by provenance-seed rule "palette\.ink" → "decided"/.test(f.out),
    '[exact] an exact rule added for a glob-claimed token stamps its own reason, naming the kept one it replaces', () => f.out)
  const g = cli(root, 'start', '--force')
  expect(/identity unchanged/.test(g.out), '[exact] ...then a fixed point', () => g.out)
}

for (const d of scratch) fs.rmSync(d, { recursive: true, force: true })
console.log(failures ? `✗ glob-keeps-hand-reason: ${failures} failure(s)` : '✓ glob-keeps-hand-reason: all checks passed')
process.exit(failures ? 1 : 0)
