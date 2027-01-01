#!/usr/bin/env node
/**
 * Issue #351 — `dna allow` names every file it writes, the provenance seed included.
 *
 * With `provenanceSeed` configured, `dna allow` appends one line to the seed file. The output
 * used to name only the decision ledger, then say the entry survives `--force` "independent
 * of whether `provenanceSeed` is configured" right after writing to that very file.
 *   A. every axis (type, radius, color, font, spacing): `seed line appended → <seed>` sits
 *      directly under `decision recorded → <ledger>`, the seed has exactly that one new line.
 *   A2. spacing, value already in a hand-typed `spacingScale`: the "recorded as adopted" message names it too.
 *   B. the label is relative to the project, and the seed's real path when it is outside it (#444).
 *   C. the `--force` note no longer says "independent of whether provenanceSeed is configured"
 *      on a run that wrote the seed.
 *   D. no `provenanceSeed`: nothing about a seed in the output, and the note keeps its wording.
 *   E. the decision could not be recorded but the seed line was written: the error names the
 *      seed line too (a write the user was not told about is the sharpest silent case).
 *   F. a failed seed write keeps its named failure, exit 1, and says nothing was appended.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runStart, runAllow } from '../core/index.mjs'

let failures = 0
const expect = (cond, msg, detail) => { if (!cond) { failures++; console.log(`  ✗ ${msg}${detail ? `\n      got: ${detail()}` : ''}`) } else console.log(`  ✓ ${msg}`) }
console.log('\nallow-names-seed (issue #351) — dna allow names the seed file it appends to')

const WHY = 'deliberate, design review 7'
const AXES = [['type', '13', undefined], ['radius', '13', 'r13'], ['color', '#123456', 'brandx'], ['font', 'Foo Sans', undefined], ['spacing', '13', undefined]]
const SEED_TEXT = '{"rule":"palette.ink","from":"design","at":"2026-01-01","reason":"brand book"}\n'
const scratch = []
async function project(name, { seed } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `dna-allow-seed-${name}-`))
  scratch.push(root)
  fs.mkdirSync(path.join(root, 'styles'))
  fs.writeFileSync(path.join(root, 'ds-lint.config.json'), JSON.stringify({ includePaths: ['styles'], tokenSources: ['styles/tokens.css'], ...(seed ? { provenanceSeed: seed } : {}) }))
  if (seed) { fs.mkdirSync(path.dirname(path.resolve(root, seed)), { recursive: true }); fs.writeFileSync(path.resolve(root, seed), SEED_TEXT) }
  fs.writeFileSync(path.join(root, 'styles', 'tokens.css'), ':root { --ink: #111111; }\n.a { font-size: 16px; font-family: Inter; }\n')
  const log = console.log
  console.log = () => {}
  try { await runStart({ root }) } finally { console.log = log }
  return root
}
const allow = (root, [axis, value, as]) => runAllow({ root, axis, valueArg: value, as, why: WHY, everywhere: true })
const SEEDED_NOTE = /does not depend on the seed line just appended/
const OLD_NOTE = /independent of whether `provenanceSeed` is configured/
const failAppendTo = (file) => {
  const origOpen = fs.openSync, origAppend = fs.appendFileSync
  const full = () => Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' })
  fs.openSync = (p, ...rest) => { if (p === file && (rest[0] === 'a' || (typeof rest[0] === 'number' && (rest[0] & fs.constants.O_APPEND)))) throw full(); return origOpen(p, ...rest) }
  fs.appendFileSync = (t, ...rest) => { if (t === file) throw full(); return origAppend(t, ...rest) }
  return () => { fs.openSync = origOpen; fs.appendFileSync = origAppend }
}

for (const axisCase of AXES) {
  const [axis] = axisCase
  // ── A. every axis names the seed append, under the ledger line ──
  const root = await project(`${axis}-a`, { seed: 'docs/seed.jsonl' })
  const r = await allow(root, axisCase)
  const lines = r.message.split('\n')
  const at = lines.findIndex((l) => /^ {2}decision recorded → /.test(l))
  expect(r.code === 0 && at >= 0 && lines[at + 1] === '  seed line appended → docs/seed.jsonl', `[${axis}] exit 0; "seed line appended → docs/seed.jsonl" is the line under "decision recorded →"`, () => r.message)
  const seedNow = fs.readFileSync(path.join(root, 'docs/seed.jsonl'), 'utf8')
  const added = seedNow.slice(SEED_TEXT.length).split('\n').filter(Boolean)
  expect(seedNow.startsWith(SEED_TEXT) && added.length === 1 && JSON.parse(added[0]).from === 'dna allow', `[${axis}] the seed has exactly the one line the output names`)
  expect(r.message.split('seed line appended').length - 1 === 1, `[${axis}] "seed line appended" is printed exactly once`, () => r.message)
  // ── C. the --force note is true on this run ──
  expect(SEEDED_NOTE.test(r.message) && !OLD_NOTE.test(r.message), `[${axis}] the --force note does not claim independence from a seed it just wrote`, () => r.message)
  // ── D. no seed configured: nothing about a seed ──
  const root2 = await project(`${axis}-d`)
  const r2 = await allow(root2, axisCase)
  expect(r2.code === 0 && !/seed/i.test(r2.message.replace(OLD_NOTE, '')) && OLD_NOTE.test(r2.message), `[${axis}] without provenanceSeed: no seed line, the note keeps its wording`, () => r2.message)
}

// ── A2. spacing: the value is already in a hand-typed scale (the "recorded as adopted" message) ──
{
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-allow-seed-onscale-'))
  scratch.push(root)
  fs.mkdirSync(path.join(root, 'styles')); fs.mkdirSync(path.join(root, 'docs'))
  fs.writeFileSync(path.join(root, 'ds-lint.config.json'), JSON.stringify({ includePaths: ['styles'], tokenSources: ['styles/tokens.css'], provenanceSeed: 'docs/seed.jsonl' }))
  fs.writeFileSync(path.join(root, 'docs/seed.jsonl'), '')
  fs.writeFileSync(path.join(root, 'styles', 'tokens.css'), '.a { padding: 12px; }\n')
  const log = console.log
  console.log = () => {}
  try { await runStart({ root }) } finally { console.log = log }
  const idPath = path.join(root, '.dna', 'identity.yaml')
  const idLines = fs.readFileSync(idPath, 'utf8').split('\n')
  const at = idLines.findIndex((l) => /^ {2}spacing: \{ value: "4"/.test(l))
  expect(at >= 0, '[spacing, on the scale] fixture: identity.yaml has the spacing grid line', () => idLines.join('\n').slice(0, 600))
  idLines.splice(at + 1, 0, '  spacingScale: [8, 16]')
  fs.writeFileSync(idPath, idLines.join('\n'))
  const r = await allow(root, ['spacing', '8'])
  const lines = r.message.split('\n')
  const d = lines.findIndex((l) => /^ {2}decision recorded → /.test(l))
  expect(r.code === 0 && r.message.startsWith('✓ recorded as adopted — scales.spacingScaleAdopted.step-8'), '[spacing, on the scale] the "recorded as adopted" message', () => r.message)
  expect(d >= 0 && lines[d + 1] === '  seed line appended → docs/seed.jsonl' && r.message.split('seed line appended').length - 1 === 1, '[spacing, on the scale] "seed line appended → docs/seed.jsonl" is the line under "decision recorded →", once', () => r.message)
  expect(fs.readFileSync(path.join(root, 'docs/seed.jsonl'), 'utf8').split('\n').filter(Boolean).length === 1, '[spacing, on the scale] the seed has exactly one line')
}

// ── B. the seed outside the project prints as its own path ──
{
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-allow-seed-outside-'))
  scratch.push(outside)
  const seedAbs = path.join(outside, 'shared-seed.jsonl')
  fs.writeFileSync(seedAbs, SEED_TEXT)
  const root = await project('outside')
  fs.writeFileSync(path.join(root, 'ds-lint.config.json'), JSON.stringify({ includePaths: ['styles'], tokenSources: ['styles/tokens.css'], provenanceSeed: seedAbs }))
  const r = await allow(root, ['color', '#123456', 'brandx'])
  // #444 — by its real path (symlinks followed: macOS's tmpdir is one), and said to be outside the project;
  // #653 — and not appended to: a path in the config cannot send dna's writes outside the repository
  expect(r.code === 1 && r.message.includes(`is outside the project (${fs.realpathSync(seedAbs)}) — dna will not append to it`) && fs.readFileSync(seedAbs, 'utf8') === SEED_TEXT, 'an absolute seed outside the project is named by its real path, as outside the project, and not written (#653)', () => r.message)
}

// ── E. seed written, decision not recorded: the error names the seed line ──
{
  const root = await project('decision-fails', { seed: 'seed.jsonl' })
  const ledger = path.join(root, '.dna', 'decisions.jsonl')
  fs.writeFileSync(ledger, '')
  const restore = failAppendTo(ledger)
  let r
  try { r = await allow(root, ['color', '#123456', 'brandx']) } finally { restore() }
  expect(r?.code === 1 && /could not be recorded/.test(r.message) && r.message.endsWith('\n  seed line appended → seed.jsonl') && !/decision recorded →/.test(r.message), 'decision fails after the seed was written: the error names the seed line', () => r?.message)
}

// ── F. a failed seed write: named failure, exit 1, no "appended" claim ──
{
  const root = await project('seed-fails', { seed: 'seed.jsonl' })
  const restore = failAppendTo(path.join(root, 'seed.jsonl'))
  let r
  try { r = await allow(root, ['spacing', '13']) } finally { restore() }
  expect(r?.code === 1 && /but the provenance seed seed\.jsonl could not be written \(ENOSPC/.test(r.message) && !/seed line appended/.test(r.message) && OLD_NOTE.test(r.message), 'a failed seed write keeps its named failure (exit 1) and claims no append', () => r?.message)
}

for (const d of scratch) fs.rmSync(d, { recursive: true, force: true })
if (failures) { console.log(`\n✗ allow-names-seed: ${failures} check(s) failed`); process.exit(1) }
console.log('\n✓ allow-names-seed: all checks passed')
