#!/usr/bin/env node
/**
 * Issue #240 — `dna start --force` re-derives `scales.type` from source.
 *
 * `buildModel` folds the identity's own `scales.type` into `model.fontTokens` (that is how
 * `dna check` sees the scale). `dna start` used the same folded map as its starting type
 * scale, so on `--force` it was never empty: the CSS font-size usage scan never ran, a step
 * from deleted CSS stayed forever, a new size was never added, and the diff said
 * `type: unchanged`. Every other axis already re-derived its `from: code` entries.
 *
 * Covers:
 *   1. The issue's repro: `16px + 99px` → `16px + 20px` gives `step-16`, `step-20`, no
 *      `step-99`, and the diff names `+ step-20` and `- step-99`.
 *   2. Adopted provenance survives while unobserved — `dna allow` and a hand-written
 *      `from: figma`. A seed-governed step is re-derived like palette and radius: kept
 *      with the LIVE seed's provenance while source uses it, removed (and named in the
 *      diff) once it does not.
 *   3. Theme-sourced type — a Tailwind `theme.fontSize` and routed `--font-size-*` custom
 *      properties — on a fresh start and on `--force`.
 *   4. `at` stability: a step whose value did not change keeps its date across a
 *      re-derivation that changes its siblings.
 *   5. `dna check` still sees the identity's type scale (the fold-in), including the
 *      preserved steps source no longer uses, and stops accepting a removed step.
 *   6. #229's palette rule on the type axis: a size observed in CSS usage that an adopted
 *      entry already holds is not listed again, is counted on the summary line and in
 *      `structured.typeObservedCovered`, and leaves the adopted entry still-observed.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { runStart, runLint, runAllow, computeIdentity, ADOPTED_NOTE } from '../core/index.mjs'
import { setEngine } from '../core/engine.mjs'
// #694: learned is the default engine now; this test is about the old engine's behaviour, so it pins it
setEngine('old')

const DNA_BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'dna.mjs')
let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
async function capture(fn) {
  const orig = console.log
  let out = ''
  console.log = (...a) => { out += a.join(' ') + '\n' }
  let ret
  try { ret = await fn() } finally { console.log = orig }
  return { out, ret }
}
console.log('\nforce-rederives-type (issue #240) — `dna start --force` re-derives scales.type; non-code provenance survives')

function mktmp(name, extraConfig = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `dna-type-${name}-`))
  fs.mkdirSync(path.join(tmp, 'styles'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), JSON.stringify({
    includePaths: ['styles'],
    tokenSources: ['styles/**/*.css'],
    ...extraConfig,
  }))
  return tmp
}
const read = (tmp) => fs.readFileSync(path.join(tmp, '.dna/identity.yaml'), 'utf8')
// The `scales.type` block's entry lines only.
function typeBlock(text) {
  const lines = text.split('\n')
  const i = lines.findIndex((l) => l === '  type:')
  const out = []
  for (let j = i + 1; j < lines.length && /^ {4}\S/.test(lines[j]); j++) if (!lines[j].trimStart().startsWith('#')) out.push(lines[j].trim())
  return out
}
const typeNames = (text) => typeBlock(text).map((l) => l.slice(0, l.indexOf(':')))
const lineOf = (text, name) => typeBlock(text).find((l) => l.startsWith(name + ':')) ?? ''
const cli = (cwd, ...args) => spawnSync(process.execPath, [DNA_BIN, ...args], { cwd, encoding: 'utf8' })

// ---------------------------------------------------------------------------
// 1. The issue's reproduction.
// ---------------------------------------------------------------------------
{
  const tmp = mktmp('repro')
  fs.writeFileSync(path.join(tmp, 'styles/a.css'), '.a{font-size:16px}.b{font-size:99px}')
  await capture(() => runStart({ root: tmp }))
  expect(JSON.stringify(typeNames(read(tmp))) === '["step-16","step-99"]', `[repro] setup: first start gives step-16 and step-99 (got ${typeNames(read(tmp))})`)

  fs.writeFileSync(path.join(tmp, 'styles/a.css'), '.a{font-size:16px}.c{font-size:20px}')
  const { out } = await capture(() => runStart({ root: tmp, force: true }))
  expect(JSON.stringify(typeNames(read(tmp))) === '["step-16","step-20"]', `[repro] --force re-derives the scale: step-16 and step-20, no step-99 (got ${typeNames(read(tmp))})`)
  expect(/^ {6}\+ step-20: 20\b/m.test(out), `[repro] the diff names the added step "+ step-20" (got:\n${out})`)
  expect(/^ {6}- step-99: 99\b/m.test(out), '[repro] the diff names the removed step "- step-99"')
  expect(!/type: unchanged/.test(out), '[repro] the diff no longer says "type: unchanged"')
  expect(/type: 1 added, 1 removed/.test(out), '[repro] the type axis summary counts both')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ---------------------------------------------------------------------------
// 2. Adopted provenance survives `--force` while source no longer uses it; a `from: code`
//    step and a seed-governed step that source no longer uses are removed in the same run.
// ---------------------------------------------------------------------------
{
  const tmp = mktmp('provenance', { provenanceSeed: 'seed.jsonl' })
  const seedV = (at, reason) => fs.writeFileSync(path.join(tmp, 'seed.jsonl'), ['step-14', 'step-16'].map((n) => JSON.stringify({ rule: `scales.type.${n}`, from: 'design', at, reason })).join('\n') + '\n')
  seedV('2026-01-02', 'seed v1')
  fs.writeFileSync(path.join(tmp, 'styles/a.css'), '.a{font-size:16px}.b{font-size:99px}.c{font-size:14px}')
  await capture(() => runStart({ root: tmp }))
  expect(/step-14: \{ value: "14", from: design, at: 2026-01-02, reason: "seed v1" \}/.test(read(tmp)) && /step-16: \{ value: "16", from: design, at: 2026-01-02, reason: "seed v1" \}/.test(read(tmp)),
    '[provenance] setup: the seed stamps step-14 and step-16')

  const allowed = await capture(() => runAllow({ everywhere: true, root: tmp, axis: 'type', valueArg: '27', why: 'marketing hero size' }))
  expect(allowed.ret.code === 0, `[provenance] setup: \`dna allow type 27\` succeeded (got ${allowed.ret.message})`)
  const figmaLine = '    brand-31: { value: "31", from: figma, at: 2026-02-01, reason: "type ramp in the design file" }'
  fs.writeFileSync(path.join(tmp, '.dna/identity.yaml'), read(tmp).replace('  type:\n', `  type:\n${figmaLine}\n`))

  // None of 14, 27, 31 or 99 is used any more; 16 still is. The seed file is edited too: a
  // seed-governed step must keep tracking it, not be frozen.
  seedV('2026-03-03', 'seed v2')
  fs.writeFileSync(path.join(tmp, 'styles/a.css'), '.a{font-size:16px}.d{font-size:18px}')
  const { out } = await capture(() => runStart({ root: tmp, force: true }))
  const after = read(tmp)
  expect(/^step-27: \{ value: "27", from: "dna allow", at: \d{4}-\d{2}-\d{2}, reason: "marketing hero size", in: "\*" \}/m.test(lineOf(after, 'step-27')),
    `[provenance] a \`dna allow\` step survives unobserved, verbatim (got: ${lineOf(after, 'step-27')})`)
  expect(lineOf(after, 'step-27').includes(ADOPTED_NOTE), '[provenance] ...annotated as not seen by the static scan')
  expect(lineOf(after, 'brand-31').startsWith('brand-31: { value: "31", from: "figma", at: 2026-02-01, reason: "type ramp in the design file" }'),
    `[provenance] a hand-written \`from: figma\` step survives unobserved, verbatim (got: ${lineOf(after, 'brand-31')})`)
  expect(lineOf(after, 'brand-31').includes(ADOPTED_NOTE), '[provenance] ...annotated as not seen by the static scan')
  expect(lineOf(after, 'step-16').startsWith('step-16: { value: "16", from: design, at: 2026-03-03, reason: "seed v2" }'),
    `[provenance] an OBSERVED seed-governed step carries the LIVE seed's provenance (got: ${lineOf(after, 'step-16')})`)
  expect(!typeNames(after).includes('step-14'), `[provenance] an UNOBSERVED seed-governed step is re-derived to nothing, as on palette and radius (got ${typeNames(after)})`)
  expect(/^ {6}- step-14: 14\b/m.test(out), `[provenance] ...and the diff names it as removed (got:\n${out})`)
  expect(!typeNames(after).includes('step-99'), '[provenance] the unobserved `from: code` step-99 is removed in the same run')
  expect(typeNames(after).includes('step-18'), '[provenance] the observed steps are re-derived (step-18 added)')
  expect(/^ {6}- step-99: 99\b/m.test(out) && /^ {6}\+ step-18: 18\b/m.test(out), '[provenance] the diff names both')
  expect(!/^ {6}- (step-27|brand-31):/m.test(out), '[provenance] no adopted step is reported removed')
  expect(JSON.stringify(typeNames(after)) === '["step-16","step-18","brand-31","step-27"]',
    `[provenance] CSS-derived steps in size order, adopted steps after them (got ${typeNames(after)})`)

  // A second --force changes nothing.
  const settled = read(tmp)
  const { out: out2 } = await capture(() => runStart({ root: tmp, force: true }))
  expect(read(tmp) === settled && /identity unchanged/.test(out2), '[provenance] the next --force is byte-identical and says "identity unchanged"')

  // ---------------------------------------------------------------------------
  // 5. `dna check` still sees the identity's type scale — the fold-in is untouched.
  // ---------------------------------------------------------------------------
  fs.writeFileSync(path.join(tmp, 'styles/b.css'), '.x{font-size:14px}.y{font-size:27px}.z{font-size:31px}.w{font-size:20px}')
  const check1 = await capture(() => runLint({ root: tmp, audit: true }))
  for (const px of [27, 31]) {
    expect(!new RegExp(`arbitrary-values\\s+.*\\b${px}px`).test(check1.out), `[check] an adopted step that source no longer uses (${px}px) is still legal`)
  }
  expect(/arbitrary-values\s+.*\b20px/.test(check1.out), `[check] a size outside the scale (20px) is still flagged (got:\n${check1.out})`)
  expect(/arbitrary-values\s+.*\b14px/.test(check1.out), '[check] the removed seed-governed step-14 is no longer legal')
  fs.writeFileSync(path.join(tmp, 'styles/b.css'), '.v{font-size:99px}')
  const check2 = await capture(() => runLint({ root: tmp, audit: true }))
  expect(/arbitrary-values\s+.*\b99px/.test(check2.out), `[check] the removed step-99 is no longer legal (got:\n${check2.out})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ---------------------------------------------------------------------------
// 6. A size observed in CSS usage that an adopted entry already holds is covered, not
//    re-listed (#229's palette rule, on the type axis).
// ---------------------------------------------------------------------------
{
  const tmp = mktmp('covered')
  fs.writeFileSync(path.join(tmp, 'styles/a.css'), '.a{font-size:16px}')
  await capture(() => runStart({ root: tmp }))
  const fresh = await computeIdentity({ root: tmp, force: true })
  expect(!('typeObservedCovered' in fresh.structured) && !/already covered by type entries/.test(fresh.summaryLine ?? ''),
    '[covered] control: nothing adopted → no typeObservedCovered key and no summary clause')
  const allowed = await capture(() => runAllow({ everywhere: true, root: tmp, axis: 'type', valueArg: '48', as: 'hero', why: 'campaign headline' }))
  expect(allowed.ret.code === 0, `[covered] setup: \`dna allow type 48 --as hero\` succeeded (got ${allowed.ret.message})`)

  fs.writeFileSync(path.join(tmp, 'styles/a.css'), '.a{font-size:16px}.h{font-size:48px}.h2{font-size:3rem}')
  const draft = await computeIdentity({ root: tmp, force: true })
  expect(typeof draft.summaryLine === 'string' && /already covered by type entries/.test(draft.summaryLine), '[covered] summaryLine carries the clause')
  expect(JSON.stringify(draft.structured.typeObservedCovered) === '[{"value":48,"coveredBy":"adopted","name":"hero"}]',
    `[covered] structured.typeObservedCovered names the covered size and the entry that covers it (got ${JSON.stringify(draft.structured.typeObservedCovered)})`)
  const { out } = await capture(() => runStart({ root: tmp, force: true }))
  const after = read(tmp)
  expect(JSON.stringify(typeNames(after)) === '["step-16","hero"]', `[covered] the observed 48px is not listed again as step-48 (got ${typeNames(after)})`)
  expect(/type scale: 1 step\(s\) \(1 observed value\(s\) already covered by type entries — 1 adopted — not re-listed\)/.test(out),
    `[covered] ...and is counted on the summary line, never silently skipped (got:\n${out})`)
  expect(lineOf(after, 'hero').startsWith('hero: { value: "48", from: "dna allow"') && !lineOf(after, 'hero').includes(ADOPTED_NOTE),
    `[covered] the adopted entry stays still-observed — no "not seen" note (got: ${lineOf(after, 'hero')})`)
  expect(draft.structured.typeScale.find((t) => t.name === 'hero')?.stillObserved === true, '[covered] ...and structured.typeScale says stillObserved: true')
  expect(!/^ {6}[+-] /m.test(out), `[covered] the diff adds and removes nothing (got:\n${out})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ---------------------------------------------------------------------------
// 3a. Theme-sourced type: a Tailwind `theme.fontSize`. Run through the CLI so each run
//     imports the config afresh (an in-process `import()` is cached per path).
// ---------------------------------------------------------------------------
{
  const tmp = mktmp('tailwind', { tokenSources: ['styles/**/*.css', 'tailwind.config.mjs'] })
  fs.writeFileSync(path.join(tmp, 'styles/a.css'), '.a{font-size:13px}')
  const tw = (sizes) => fs.writeFileSync(path.join(tmp, 'tailwind.config.mjs'), `export default { theme: { extend: { fontSize: ${JSON.stringify(sizes)} } } }\n`)
  tw({ sm: '14px', base: '16px' })
  const r1 = cli(tmp, 'start')
  expect(r1.status === 0 && JSON.stringify(typeNames(read(tmp))) === '["sm","base"]',
    `[tailwind] fresh start takes the scale from theme.fontSize, not from CSS usage (got ${typeNames(read(tmp))}; ${r1.stderr})`)

  tw({ sm: '14px', lg: '20px' })
  const r2 = cli(tmp, 'start', '--force')
  expect(JSON.stringify(typeNames(read(tmp))) === '["sm","lg"]', `[tailwind] --force follows the theme: lg added, base removed (got ${typeNames(read(tmp))})`)
  expect(/^ {6}\+ lg: 20\b/m.test(r2.stdout) && /^ {6}- base: 16\b/m.test(r2.stdout), `[tailwind] ...and the diff names both (got:\n${r2.stdout})`)
  expect(!typeNames(read(tmp)).includes('step-13'), '[tailwind] CSS usage still does not enter a theme-sourced scale on --force')

  tw({ sm: '15px', lg: '20px' })
  const r3 = cli(tmp, 'start', '--force')
  expect(/sm: \{ value: "15", from: code/.test(read(tmp)) && /~ sm: value 14 → 15/.test(r3.stdout),
    `[tailwind] a re-valued theme step takes the theme's value, and the diff says so (got: ${lineOf(read(tmp), 'sm')}\n${r3.stdout})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ---------------------------------------------------------------------------
// 3b. Theme-sourced type: routed `--font-size-*` custom properties.
// ---------------------------------------------------------------------------
{
  const tmp = mktmp('routed')
  fs.writeFileSync(path.join(tmp, 'styles/tokens.css'), ':root { --scale400: 16px; --font-size-body: var(--scale400); --font-size-old: 99px; }\n.a{font-size:13px}')
  await capture(() => runStart({ root: tmp }))
  expect(JSON.stringify(typeNames(read(tmp))) === '["font-size-body","font-size-old"]',
    `[routed] fresh start routes --font-size-* into scales.type (got ${typeNames(read(tmp))})`)

  fs.writeFileSync(path.join(tmp, 'styles/tokens.css'), ':root { --scale400: 16px; --font-size-body: var(--scale400); --font-size-lg: 20px; }\n.a{font-size:13px}')
  const { out } = await capture(() => runStart({ root: tmp, force: true }))
  expect(JSON.stringify(typeNames(read(tmp))) === '["font-size-body","font-size-lg"]',
    `[routed] --force re-derives the routed steps: font-size-lg added, font-size-old removed (got ${typeNames(read(tmp))})`)
  expect(/^ {6}\+ font-size-lg: 20\b/m.test(out) && /^ {6}- font-size-old: 99\b/m.test(out), `[routed] ...and the diff names both (got:\n${out})`)

  // A declared (routed) step is never "covered" by an adopted entry of the same size —
  // only a size observed in usage is (#240's coverage rule follows #229's palette one).
  const figmaLine = '    brand-20: { value: "20", from: figma, at: 2026-02-01, reason: "ramp" }'
  fs.writeFileSync(path.join(tmp, '.dna/identity.yaml'), read(tmp).replace('  type:\n', `  type:\n${figmaLine}\n`))
  const { out: out2 } = await capture(() => runStart({ root: tmp, force: true }))
  expect(JSON.stringify(typeNames(read(tmp))) === '["font-size-body","font-size-lg","brand-20"]' && !/already covered by type entries/.test(out2),
    `[routed] a routed step with the same size as an adopted entry stays listed and is not counted as covered (got ${typeNames(read(tmp))})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ---------------------------------------------------------------------------
// 4. `at` stability: an unchanged step keeps its date while its siblings are re-derived.
// ---------------------------------------------------------------------------
{
  const tmp = mktmp('at-stable')
  fs.writeFileSync(path.join(tmp, 'styles/a.css'), '.a{font-size:16px}.a2{font-size:16px}.b{font-size:99px}')
  await capture(() => runStart({ root: tmp }))
  fs.writeFileSync(path.join(tmp, '.dna/identity.yaml'), read(tmp).replace(/at: \d{4}-\d{2}-\d{2}/g, 'at: 2026-01-05'))

  // step-16's count drops from 2 to 1 and its siblings change; its value does not.
  fs.writeFileSync(path.join(tmp, 'styles/a.css'), '.a{font-size:16px}.c{font-size:20px}')
  const { out } = await capture(() => runStart({ root: tmp, force: true }))
  const after = read(tmp)
  expect(lineOf(after, 'step-16').startsWith('step-16: { value: "16", from: code, at: 2026-01-05 }'),
    `[at-stable] the unchanged step keeps its recorded date (got: ${lineOf(after, 'step-16')})`)
  expect(/seen once — REVIEW/.test(lineOf(after, 'step-16')), '[at-stable] ...while its review count is this scan\'s own')
  expect(!/at: 2026-01-05/.test(lineOf(after, 'step-20')), `[at-stable] the new step is stamped with today, not the old date (got: ${lineOf(after, 'step-20')})`)
  expect(/^ {6}~ step-16: REVIEW note added \(a size used once\)/m.test(out) && !/step-16: (value|from)/.test(out), `[at-stable] the unchanged step is named only for its REVIEW note (#411), not for its value or date (got ${out.split('\n').filter((l) => /step-16/.test(l)).join(' | ')})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ---------------------------------------------------------------------------
// 7. An identity whose type steps carry no review count (written by a dna that could not
//    re-derive one) gains its counts on the first --force. That is a generated note being
//    ADDED, and the run must say so — never that a note "may have been dropped".
// ---------------------------------------------------------------------------
{
  const tmp = mktmp('count-added')
  fs.writeFileSync(path.join(tmp, 'styles/a.css'), '.a{font-size:16px}.b{font-size:16px}.c{font-size:20px}')
  await capture(() => runStart({ root: tmp }))
  const stripped = read(tmp).split('\n').map((l) => /^ {4}step-\d+: \{/.test(l) ? l.replace(/\s+#.*$/, '') : l).join('\n')
  fs.writeFileSync(path.join(tmp, '.dna/identity.yaml'), stripped)
  expect(!/step-16:.*#/.test(stripped), '[count-added] setup: the type steps carry no review count')
  const { out } = await capture(() => runStart({ root: tmp, force: true }))
  expect(/step-16: \{[^}]*\}\s+# seen 2×$/m.test(read(tmp)), `[count-added] the count is re-derived onto the step (got: ${lineOf(read(tmp), 'step-16')})`)
  expect(/^ {6}~ step-20: REVIEW note added \(a size used once\)/m.test(out) && /1 review count re-derived/.test(out) && !/may have been dropped/.test(out) && !/lines? differ/.test(out),
    `[count-added] the REVIEW note is named and the count is a re-derived count, not as a possibly dropped note (got:\n${out})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

if (failures) { console.log(`\n✗ force-rederives-type: ${failures} failure(s).`); process.exit(1) }
console.log('\n✓ force-rederives-type: --force re-derives scales.type; non-code provenance survives; check sees the scale.')
