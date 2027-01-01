#!/usr/bin/env node
/**
 * Issue #244 — the scale axes stop re-listing values an adopted entry already holds, an
 * observed value whose auto-name an adopted entry already uses is renamed instead of
 * dropped, and a header that moved only its date says so.
 *
 * Covers:
 *   1. spacingObserved: after `dna allow spacing 12 --as gutter`, `--force` does not write
 *      `spacing-12` beside the adopted `gutter` (#250: `--as` is honoured on the spacing
 *      axis; this file used to pin the `step-12` it was silently replaced with). Counted
 *      on the summary line and in
 *      `structured.spacingObservedCovered`; the adopted entry stays still-observed; the
 *      diff names the removal. Control: nothing adopted → unchanged output.
 *   2. radius: a hand-recorded `card-r: 7` covers an observed 7 the same way, and
 *      `dna check`'s token suggestion now names `card-r`.
 *   3. Name collisions — an observed value whose auto-name an adopted entry holds with a
 *      DIFFERENT value — on type (`step-20`) and radius (`radius-8`): the observed value
 *      is written under the next free suffix, named in the diff, and `dna check` accepts
 *      it. A taken suffix is skipped too. spacing has no such collision (its adopted
 *      entries live in a separate block) and the palette is already safe after #229;
 *      both are pinned here.
 *   4. A `--force` whose header changed only in its "generated on" date reports that
 *      date move, not "header text updated to the current dna wording".
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runStart, runLint, runAllow, computeIdentity, ADOPTED_NOTE } from '../core/index.mjs'

let failures = 0
// The `(got …)` tail is evidence for a failure; a pass prints the claim alone.
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg.replace(/ \(got[\s\S]*$/, '')}`) }
async function capture(fn) {
  const orig = console.log
  let out = ''
  console.log = (...a) => { out += a.join(' ') + '\n' }
  let ret
  try { ret = await fn() } finally { console.log = orig }
  return { out, ret }
}
console.log('\nscale-covered-values (issue #244) — covered scale values, auto-name collisions, header date')

function mktmp(name) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `dna-244-${name}-`))
  fs.mkdirSync(path.join(tmp, 'styles'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), JSON.stringify({ includePaths: ['styles'], tokenSources: ['styles/**/*.css'] }))
  return tmp
}
const idOf = (tmp) => path.join(tmp, '.dna/identity.yaml')
const read = (tmp) => fs.readFileSync(idOf(tmp), 'utf8')
// Entry lines of one 4-space-indented block under `scales:`.
function block(text, key) {
  const lines = text.split('\n')
  const i = lines.findIndex((l) => l.startsWith(`  ${key}:`))
  if (i === -1) return []
  const out = []
  for (let j = i + 1; j < lines.length && /^ {4}\S/.test(lines[j]); j++) if (!lines[j].trimStart().startsWith('#')) out.push(lines[j].trim())
  return out
}
const names = (text, key) => block(text, key).map((l) => l.slice(0, l.indexOf(':')))
const lineOf = (text, key, name) => block(text, key).find((l) => l.startsWith(name + ':')) ?? ''
// Insert entry lines right after a block's key line (creating the block under `scales:`
// when it does not exist yet).
function addEntries(tmp, key, lines) {
  const all = read(tmp).split('\n')
  let i = all.findIndex((l) => l.startsWith(`  ${key}:`))
  if (i === -1) { i = all.findIndex((l) => l === 'scales:'); all.splice(i + 1, 0, `  ${key}:`); i++ }
  all.splice(i + 1, 0, ...lines.map((l) => `    ${l}`))
  fs.writeFileSync(idOf(tmp), all.join('\n'))
}
const today = new Date().toISOString().slice(0, 10)

// ---------------------------------------------------------------------------
// 1. spacingObserved — the issue's reproduction.
// ---------------------------------------------------------------------------
{
  const tmp = mktmp('spacing')
  fs.writeFileSync(path.join(tmp, 'styles/a.css'), '.a{padding:12px}.b{margin:16px}')
  const first = await capture(() => runStart({ root: tmp }))
  expect(JSON.stringify(names(read(tmp), 'spacingObserved')) === '["spacing-12","spacing-16"]', `[spacing] setup: first start lists spacing-12 and spacing-16 (got ${names(read(tmp), 'spacingObserved')})`)
  const control = await computeIdentity({ root: tmp, force: true })
  expect(!('spacingObservedCovered' in control.structured) && !/already covered by spacing entries/.test(control.summaryLine ?? '') && /spacing observed: 2 candidate step\(s\) from CSS declarations \+ JS\/TS usage, merged \(review-annotated\) ·/.test(first.out),
    '[spacing] control: nothing adopted → no spacingObservedCovered key, no clause, the segment exactly as before')

  // #692: an allow for every file covers the observed step (a scoped one does not)
  const allowed = await capture(() => runAllow({ everywhere: true, root: tmp, axis: 'spacing', valueArg: '12', as: 'gutter', why: 'x' }))
  expect(allowed.ret.code === 0, `[spacing] setup: \`dna allow spacing 12 --as gutter\` succeeded (got ${allowed.ret.message})`)
  const draft = await computeIdentity({ root: tmp, force: true })
  expect(JSON.stringify(draft.structured.spacingObservedCovered) === '[{"value":12,"coveredBy":"adopted","name":"gutter"}]',
    `[spacing] structured.spacingObservedCovered names the covered px and the entry covering it (got ${JSON.stringify(draft.structured.spacingObservedCovered)})`)
  expect(JSON.stringify(draft.structured.spacingObserved.map((s) => s.name)) === '["spacing-16"]', '[spacing] structured.spacingObserved no longer carries spacing-12')
  expect(draft.structured.spacing.adopted.find((s) => s.name === 'gutter')?.stillObserved === true, '[spacing] structured.spacing.adopted: gutter is still observed')

  const { out } = await capture(() => runStart({ root: tmp, force: true }))
  const after = read(tmp)
  expect(JSON.stringify(names(after, 'spacingObserved')) === '["spacing-16"]', `[spacing] spacing-12 is not re-listed beside the adopted gutter (got ${names(after, 'spacingObserved')})`)
  expect(/spacing observed: 1 candidate step\(s\) from CSS declarations \+ JS\/TS usage, merged \(review-annotated\) \(1 observed value\(s\) already covered by spacing entries — 1 adopted — not re-listed\)/.test(out),
    `[spacing] ...counted on the summary line in #229/#240's wording (got:\n${out})`)
  expect(lineOf(after, 'spacingScaleAdopted', 'gutter').startsWith('gutter: { value: "12", from: "dna allow"') && !lineOf(after, 'spacingScaleAdopted', 'gutter').includes(ADOPTED_NOTE),
    `[spacing] the adopted gutter keeps its still-observed signal (got: ${lineOf(after, 'spacingScaleAdopted', 'gutter')})`)
  expect(/^ {4}spacingObserved: 0 added, 1 removed/m.test(out) && /^ {6}- spacing-12: 12\b/m.test(out), `[spacing] the diff names the removal (got:\n${out})`)

  // every observed value covered → the block goes, the count stays on the line
  fs.writeFileSync(path.join(tmp, 'styles/a.css'), '.a{padding:12px}')
  const all = await capture(() => runStart({ root: tmp, force: true }))
  expect(!/spacingObserved:/.test(read(tmp)) && /spacing observed: 0 candidate step\(s\) [^·]*\(1 observed value\(s\) already covered by spacing entries — 1 adopted — not re-listed\)/.test(all.out),
    `[spacing] all observed values covered → no empty block, and the count still reaches the summary line (got:\n${all.out})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ---------------------------------------------------------------------------
// 2. radius — a value adopted under another name before it was observed.
// ---------------------------------------------------------------------------
{
  const tmp = mktmp('radius')
  fs.writeFileSync(path.join(tmp, 'styles/a.css'), '.a{border-radius:4px}')
  const first = await capture(() => runStart({ root: tmp }))
  const control = await computeIdentity({ root: tmp, force: true })
  expect(!('radiusObservedCovered' in control.structured) && /radius scale: 1 step\(s\) from CSS declarations \+ JS\/TS usage, merged \(review-annotated\) ·/.test(first.out),
    '[radius] control: nothing adopted → no radiusObservedCovered key, the segment exactly as before')
  addEntries(tmp, 'radius', ['card-r: { value: "7", from: figma, at: 2026-01-01 }'])
  fs.writeFileSync(path.join(tmp, 'styles/a.css'), '.a{border-radius:4px}.c{border-radius:7px}')
  const draft = await computeIdentity({ root: tmp, force: true })
  expect(JSON.stringify(draft.structured.radiusObservedCovered) === '[{"value":7,"coveredBy":"adopted","name":"card-r"}]',
    `[radius] structured.radiusObservedCovered names the covered px and the entry covering it (got ${JSON.stringify(draft.structured.radiusObservedCovered)})`)
  expect(draft.structured.radiusScale.find((r) => r.name === 'card-r')?.stillObserved === true, '[radius] structured.radiusScale: card-r is still observed')
  const { out } = await capture(() => runStart({ root: tmp, force: true }))
  const after = read(tmp)
  expect(JSON.stringify(names(after, 'radius')) === '["radius-4","card-r"]', `[radius] the observed 7 is not re-listed as radius-7 (got ${names(after, 'radius')})`)
  expect(/radius scale: 1 step\(s\) from CSS declarations \+ JS\/TS usage, merged \(review-annotated\) \(1 observed value\(s\) already covered by radius entries — 1 adopted — not re-listed\)/.test(out),
    `[radius] ...counted on the summary line (got:\n${out})`)
  expect(!lineOf(after, 'radius', 'card-r').includes(ADOPTED_NOTE), `[radius] card-r keeps its still-observed signal (got: ${lineOf(after, 'radius', 'card-r')})`)
  const onlyCovered = await (async () => {
    fs.writeFileSync(path.join(tmp, 'styles/a.css'), '.c{border-radius:7px}')
    const d = await computeIdentity({ root: tmp, force: true })
    fs.writeFileSync(path.join(tmp, 'styles/a.css'), '.a{border-radius:4px}.c{border-radius:7px}')
    return d.summaryLine ?? ''
  })()
  expect(/radius scale: 0 step\(s\) [^·]*\(1 observed value\(s\) already covered by radius entries — 1 adopted — not re-listed\)/.test(onlyCovered),
    `[radius] every observed step covered → the count still reaches the summary line (got: ${onlyCovered})`)
  // `dna check` still accepts 7px, and the arbitrary-class suggestion names the adopted
  // entry rather than a tool-synthesised `radius-7`.
  fs.mkdirSync(path.join(tmp, 'styles/c'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'styles/c/X.tsx'), 'export const X = () => <div className="rounded-[7px]" />\n')
  const check = await capture(() => runLint({ root: tmp, audit: true }))
  expect(/prefer-token-class[^\n]*the "card-r" radius token/.test(check.out) && !/arbitrary-values[^\n]*7px/.test(check.out),
    `[radius] dna check: 7px is legal and the suggestion names card-r (got:\n${check.out})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ---------------------------------------------------------------------------
// 3. Auto-name collisions with an adopted entry holding a different value.
// ---------------------------------------------------------------------------
{
  const tmp = mktmp('collide')
  fs.writeFileSync(path.join(tmp, 'styles/a.css'), '.a{font-size:16px;border-radius:4px;padding:12px}')
  await capture(() => runStart({ root: tmp }))
  addEntries(tmp, 'type', ['step-20: { value: "21", from: figma, at: 2026-01-01 }', 'step-20-2: { value: "22", from: figma, at: 2026-01-01 }'])
  addEntries(tmp, 'radius', ['radius-8: { value: "9", from: figma, at: 2026-01-01 }'])
  addEntries(tmp, 'spacingScaleAdopted', ['spacing-13: { value: "14", from: figma, at: 2026-01-01 }'])
  fs.writeFileSync(path.join(tmp, 'styles/a.css'), '.a{font-size:16px;border-radius:4px;padding:12px}.b{font-size:20px;border-radius:8px;padding:13px}')
  const draft = await computeIdentity({ root: tmp, force: true })
  expect(draft.status === 'draft', `[collide] the draft is written, not refused as a duplicate key (got ${draft.status}: ${draft.message ?? ''})`)
  const { out } = await capture(() => runStart({ root: tmp, force: true }))
  const after = read(tmp)
  expect(lineOf(after, 'type', 'step-20-3').startsWith('step-20-3: { value: "20", from: code'),
    `[collide] type: the observed 20px is written as step-20-3 — step-20 and step-20-2 are taken (got ${names(after, 'type')})`)
  expect(lineOf(after, 'type', 'step-20').includes('value: "21"') && lineOf(after, 'type', 'step-20-2').includes('value: "22"'), '[collide] type: both adopted entries are untouched')
  expect(/type scale: 2 step\(s\)/.test(out) && /^ {6}\+ step-20-3: 20\b/m.test(out), `[collide] type: counted as a step and named in the diff (got:\n${out})`)
  expect(lineOf(after, 'radius', 'radius-8-2').startsWith('radius-8-2: { value: "8", from: code') && lineOf(after, 'radius', 'radius-8').includes('value: "9"'),
    `[collide] radius: the observed 8px is written as radius-8-2 beside the adopted radius-8 (got ${names(after, 'radius')})`)
  expect(/^ {6}\+ radius-8-2: 8\b/m.test(out), `[collide] radius: named in the diff (got:\n${out})`)
  expect(lineOf(after, 'spacingObserved', 'spacing-13').includes('value: "13"') && lineOf(after, 'spacingScaleAdopted', 'spacing-13').includes('value: "14"'),
    '[collide] spacing: no collision to resolve — the observed spacing-13 and the adopted spacing-13 live in separate blocks, both written')
  const check = await capture(() => runLint({ root: tmp, audit: true }))
  expect(!/arbitrary-values[^\n]*\b20px/.test(check.out) && !/arbitrary-values[^\n]*\b8px/.test(check.out),
    `[collide] dna check accepts the renamed 20px and 8px (got:\n${check.out})`)
  const settled = read(tmp)
  const again = await capture(() => runStart({ root: tmp, force: true }))
  expect(read(tmp) === settled && /identity unchanged/.test(again.out), '[collide] the next --force is byte-identical')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// Palette: an observed colour whose hue name an adopted entry holds with a different value
// already takes a suffix (#229). Pinned here so the scale fix cannot regress it.
{
  const tmp = mktmp('palette')
  fs.writeFileSync(path.join(tmp, 'styles/a.css'), '.a{color:#ff0000}')
  await capture(() => runStart({ root: tmp }))
  const all = read(tmp).split('\n')
  all.splice(all.findIndex((l) => l === 'palette:') + 1, 0, '  red: { value: "#cc0000", from: figma, at: 2026-01-01 }')
  fs.writeFileSync(idOf(tmp), all.join('\n').replace(/^ {2}red: \{ value: "#ff0000"[^\n]*\n/m, ''))
  await capture(() => runStart({ root: tmp, force: true }))
  const after = read(tmp)
  expect(/^ {2}red-2: \{ value: "#ff0000", from: code/m.test(after) && /^ {2}red: \{ value: "#cc0000", from: "figma"/m.test(after),
    `[collide] palette: the observed #ff0000 is red-2 beside the adopted red (already safe after #229)`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ---------------------------------------------------------------------------
// 4. A header whose only change is the "generated on" date.
// ---------------------------------------------------------------------------
{
  const tmp = mktmp('header-date')
  fs.writeFileSync(path.join(tmp, 'styles/a.css'), '.a{padding:12px;padding:12px}')
  await capture(() => runStart({ root: tmp }))
  fs.writeFileSync(idOf(tmp), read(tmp).replace(/generated by `dna start` on \d{4}-\d{2}-\d{2}/, 'generated by `dna start` on 2020-01-01'))
  fs.appendFileSync(path.join(tmp, 'styles/a.css'), '.b{padding:12px}') // seen 2× → 3×: count churn only
  const { out } = await capture(() => runStart({ root: tmp, force: true }))
  expect(new RegExp(`identity unchanged \\(header "generated on" date moved from 2020-01-01 to ${today}; 1 review count re-derived\\)`).test(out),
    `[header-date] a date-only header change is reported as the date move (got:\n${out})`)
  expect(!/header text updated to the current dna wording/.test(out), '[header-date] ...not as a wording update that did not happen')
  fs.rmSync(tmp, { recursive: true, force: true })
}

if (failures) { console.log(`\n✗ scale-covered-values: ${failures} failure(s).`); process.exit(1) }
console.log('\n✓ scale-covered-values: all checks pass.')
