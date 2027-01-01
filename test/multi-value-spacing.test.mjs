#!/usr/bin/env node
/**
 * Issue #281 — `dna check` read a spacing declaration only when its whole value was one
 * length, so `padding: 13px 15px` produced no IR item and `off-grid-spacing` /
 * `prefer-scale-step` never saw it, while `dna start` observed both numbers (design-law
 * test 4, the spacing twin of #247). Every length in a spacing value is now checked on its
 * own, through the one splitter both tools use (`spacingLengths`, resolvers.mjs).
 *
 * Covers the issue's acceptance criteria:
 *   - the issue's fixture: one finding per off-grid value of a multi-value declaration,
 *     each naming the declaration and the value; `0`, `1px`, `2px` (and `-1px`, `-2px`)
 *     produce none, single- or multi-value
 *   - `exceptions: []` makes `1px` / `2px` errors again; an option that sets only
 *     `severity` keeps the default exceptions
 *   - `auto`, `%`, `var()`, `calc()` / `min()` / `max()` / `clamp()`, `!important`, a
 *     multi-line value and a preprocessor expression neither crash nor invent a value
 *   - every finding names the step that keeps the value (`dna allow spacing <n>`), and a
 *     value adopted that way is legal inside a multi-value declaration, negative included
 *   - `mode: "scale"`: the exceptions are legal in addition to the scale array, and each
 *     value of a multi-value declaration gets its own `prefer-scale-step`
 *   - agreement: the spacing set `dna start` observes equals the set `dna check`
 *     classifies, over .css / .scss / .less and a JS/TS style object, every position
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runStart, runLint, runAllow, computeIdentity, resolverFor } from '../core/index.mjs'
import { spacingLengths, isSpacingProp } from '../core/resolvers.mjs'
import { loadDefaultTypescript } from '../core/ts-capability.mjs'
import { setEngine } from '../core/engine.mjs'
// #694: learned is the default engine now; this test is about the old engine's behaviour, so it pins it
setEngine('old')
// #330 — the readers this file calls directly (outside a command) use the typescript found from here
await loadDefaultTypescript()

async function capture(fn) {
  const orig = console.log
  let out = ''
  console.log = (...a) => { out += a.join(' ') + '\n' }
  let ret
  try { ret = await fn() } finally { console.log = orig }
  return { out, ret }
}
let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
console.log('\nmulti-value spacing (issue #281) — every length of a spacing declaration is checked on its own')

function mkProject(files, rules) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-multi-spacing-'))
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(tmp, rel)), { recursive: true })
    fs.writeFileSync(path.join(tmp, rel), text)
  }
  fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), JSON.stringify({ includePaths: ['ui'], tokenSources: [], ...(rules ? { rules } : {}) }))
  return tmp
}
// the `off-grid-spacing` / `prefer-scale-step` finding lines of an audit, as `line  value`
async function findings(tmp, rule = 'off-grid-spacing') {
  const { out, ret } = await capture(() => runLint({ root: tmp, audit: true }))
  const lines = out.split('\n').filter((l) => l.includes(` ${rule} `)).map((l) => l.replace(/^.*?:(\d+)\s+/, '$1  '))
  return { lines, out, ret }
}
const hint = (n) => ` → not a multiple of 4; to keep it: dna allow spacing ${n} --why "…"`
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)

// 1. The issue's fixture, grid 4.
const FIXTURE = [
  '.one   { padding: 13px }',
  '.neg   { margin: -3px }',
  '.two   { padding: 13px 15px }',
  '.three { margin: 7px 8px 7px 14px }',
  '.gap   { gap: 5px 11px }',
  '.legal { padding: 0 1px 2px 0.125rem; margin: -1px -2px; gap: 1px; inset: 0; border-width: 3px }',
  '.grid  { padding: 4px 8px 12px 16px; margin: -4px auto }',
].join('\n') + '\n'
{
  const tmp = mkProject({ 'ui/a.css': FIXTURE })
  await runStart({ root: tmp })
  const { lines, ret } = await findings(tmp)
  const want = [
    `1  padding: 13px${hint(13)}`,
    `2  margin: -3px${hint(3)}`,
    `3  padding: 13px 15px (13px)${hint(13)}`,
    `3  padding: 13px 15px (15px)${hint(15)}`,
    `4  margin: 7px 8px 7px 14px (7px)${hint(7)}`,
    `4  margin: 7px 8px 7px 14px (14px)${hint(14)}`,
    `5  gap: 5px 11px (5px)${hint(5)}`,
    `5  gap: 5px 11px (11px)${hint(11)}`,
  ]
  expect(same(lines, want), `[fixture] one finding per off-grid value, naming declaration, value and the step that keeps it; 0 / 1px / 2px / -1px / -2px and on-grid values produce none (got ${JSON.stringify(lines, null, 1)})`)
  expect(ret.code === 1, '[fixture] off-grid values in a multi-value declaration gate (exit 1)')

  // 1b. A value adopted with the command the finding names is legal — in a multi-value
  // declaration, in grid mode, and for its negative.
  fs.appendFileSync(path.join(tmp, 'ui/a.css'), '.adopted { margin: -13px 0 13px }\n')
  const allow = await runAllow({ everywhere: true, root: tmp, axis: 'spacing', valueArg: '13', why: 'optical alignment of the card header' })
  expect(allow.code === 0, `[adopt] dna allow spacing 13 succeeds (got ${allow.message})`)
  expect(!/still be checked against pure grid-divisibility/.test(allow.message) && /legal to off-grid-spacing, in a CSS declaration/.test(allow.message), '[adopt] the command says the value is now legal in a CSS declaration (it no longer says the opposite)')
  const after = await findings(tmp)
  // #367 — and 13px is now a scale step: an off-grid value within 2px of it names it as a hint
  // #472: the on-grid value is named for 15px (16) and 11px (12) too, though nearer than 13px
  const near13 = (l) => (/\((15|14|11)px\)/.test(l) ? `${l} (nearest spacing step: 13px; nearest on-grid: ${l.includes("(15px)") ? 16 : 12}px)` : l)
  expect(same(after.lines, want.filter((l) => !l.includes('(13px)') && !l.startsWith('1 ')).map(near13)), `[adopt] 13px is legal everywhere after the adoption — single value, inside "13px 15px", and as -13px; every other finding stays (got ${JSON.stringify(after.lines, null, 1)})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

// 2. `exceptions: []` restores strict divisibility; a rule entry without the option keeps
// the default.
{
  const css = '.a { padding: 1px }\n.b { margin: 2px 4px -1px 0 }\n'
  const strict = mkProject({ 'ui/a.css': css }, { 'off-grid-spacing': { severity: 'error', exceptions: [] } })
  await runStart({ root: strict })
  const s = await findings(strict)
  expect(same(s.lines, [`1  padding: 1px${hint(1)}`, `2  margin: 2px 4px -1px 0 (2px)${hint(2)}`, `2  margin: 2px 4px -1px 0 (-1px)${hint(1)}`]),
    `[exceptions: []] 1px and 2px are errors again, single- and multi-value; 0 and 4px are not (got ${JSON.stringify(s.lines, null, 1)})`)
  fs.rmSync(strict, { recursive: true, force: true })

  const dflt = mkProject({ 'ui/a.css': css }, { 'off-grid-spacing': { severity: 'error' } })
  await runStart({ root: dflt })
  const d = await findings(dflt)
  expect(d.lines.length === 0 && d.ret.code === 0, `[exceptions default] a rule entry that sets only severity keeps [0, 1, 2] (got ${JSON.stringify(d.lines)})`)
  fs.rmSync(dflt, { recursive: true, force: true })

  const custom = mkProject({ 'ui/a.css': '.a { padding: 1px 2px 6px 10px }\n' }, { 'off-grid-spacing': { severity: 'error', exceptions: [6] } })
  await runStart({ root: custom })
  const c = await findings(custom)
  expect(same(c.lines.map((l) => l.replace(/ → .*/, '')), ['1  padding: 1px 2px 6px 10px (1px)', '1  padding: 1px 2px 6px 10px (2px)', '1  padding: 1px 2px 6px 10px (10px)']),
    `[exceptions: [6]] the option replaces the default list: 6px legal, 1px / 2px / 10px not (got ${JSON.stringify(c.lines, null, 1)})`)
  fs.rmSync(custom, { recursive: true, force: true })
}

// 3. Nothing is invented, nothing crashes: only a bare top-level length is a value.
{
  const css = [
    '.a { margin: 0 auto; padding: 10% 50%; gap: var(--gap) var(--gap-lg) }',                        // 1
    '.b { padding: calc(100% - 13px) min(5px, 2vw) max(7px, 1em) clamp(9px, 2vw, 21px) }',           // 2
    '.c { margin: var(--m, 13px) inherit; padding: unset }',                                         // 3
    '.d { padding: 13px 16px !important }',                                                          // 4
    '.e { margin:',                                                                                  // 5
    '       9px',
    '       8px',
    '       auto; }',
    '.f { padding: var(--x) 5px 10% calc(1px + 2px) }',                                              // 9
  ].join('\n') + '\n'
  const scss = '$gutter: 6px;\n.h { margin: $gutter * 2 13px; padding: $gutter 7px; gap: 13px + 2 }\n'
  const tmp = mkProject({ 'ui/a.css': css, 'ui/b.scss': scss })
  await runStart({ root: tmp })
  let r
  try { r = await findings(tmp) } catch (err) { r = { lines: [`threw: ${err.message}`] } }
  expect(same(r.lines.map((l) => l.replace(/ → .*/, '')), [
    '4  padding: 13px 16px (13px)',
    '5  margin: 9px 8px auto (9px)',
    '9  padding: var(--x) 5px 10% calc(1px + 2px) (5px)',
    '2  padding: $gutter 7px (7px)',
  ]), `[no invention] auto / % / var() / keywords / calc() min() max() clamp() contents / a preprocessor expression yield nothing; !important and a multi-line value are read (got ${JSON.stringify(r.lines, null, 1)})`)
  expect(same(spacingLengths('calc(100% - 13px) 4px').lengths.map((l) => l.px), [4]), '[no invention] a length inside calc() is not read; the one beside it is')
  expect(spacingLengths('calc(13px 15px').lengths.length === 0, '[no invention] an unterminated function is one unreadable token, not two lengths')
  expect(spacingLengths('$gutter * 2 13px').lengths.length === 0, '[no invention] a value holding a bare operator is an expression: no length is read from it')
  const important = spacingLengths('13px!important')
  expect(same(spacingLengths('13px 15px !important').lengths.map((l) => l.text), ['13px', '15px']) && important.tokens === 1 && same(important.lengths.map((l) => l.px), [13]), '[no invention] a trailing !important is not a token, spaced or not')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// 4. JS/TS inline style objects, and a scale class.
{
  const tsx = `
export const Card = () => (
  <div style={{ padding: '13px 16px', margin: '0 auto 2px', gap: 6, inset: '1px -3px' }} className="p-0.5 m-2.5" />
)
`
  const tmp = mkProject({ 'ui/Card.tsx': tsx })
  await runStart({ root: tmp })
  const { lines } = await findings(tmp)
  expect(same(lines, [
    `3  padding: 13px 16px (13px)${hint(13)}`,
    `3  gap: 6${hint(6)}`,
    `3  inset: 1px -3px (-3px)${hint(3)}`,
    `3  m-2.5 (10px)${hint(10)}`,
  ]), `[js/ts] a style object's multi-value string is checked per value; 2px (p-0.5, "0 auto 2px") is legal; an off-grid scale class names the same step (got ${JSON.stringify(lines, null, 1)})`)
  fs.rmSync(tmp, { recursive: true, force: true })

  const strict = mkProject({ 'ui/Card.tsx': tsx }, { 'off-grid-spacing': { severity: 'error', exceptions: [] } })
  await runStart({ root: strict })
  const s = await findings(strict)
  expect(s.lines.some((l) => l.startsWith('3  p-0.5 (2px)')) && s.lines.some((l) => l.startsWith('3  margin: 0 auto 2px (2px)')), `[js/ts] exceptions: [] — the 2px class and the 2px style value are errors again (got ${JSON.stringify(s.lines, null, 1)})`)
  fs.rmSync(strict, { recursive: true, force: true })
}

// 5. mode: "scale" — exceptions are legal in addition to the scale array.
{
  const css = '.a { padding: 1px 2px 8px 20px }\n.b { margin: 0 12px 13px }\n'
  const tsx = 'export const B = () => <div className="p-0.5 p-2 p-3" />\n'
  const tmp = mkProject({ 'ui/a.css': css, 'ui/B.tsx': tsx }, { 'off-grid-spacing': { severity: 'error', mode: 'scale', scale: [8, 16] } })
  await runStart({ root: tmp })
  const off = await findings(tmp)
  expect(same(off.lines, ['1  p-3 (12px) → not a reviewed scale step; to keep it: dna allow spacing 12 --why "…"', `2  margin: 0 12px 13px (13px)${hint(13)}`]), `[scale mode] the off-grid declaration value and the off-scale class are off-grid-spacing errors; the 2px class (p-0.5) and the on-scale one are not (got ${JSON.stringify(off.lines, null, 1)})`)
  const step = await findings(tmp, 'prefer-scale-step')
  expect(same(step.lines.map((l) => l.replace(/ → .*/, '')), ['1  padding: 1px 2px 8px 20px (20px)', '2  margin: 0 12px 13px (12px)']),
    `[scale mode] 0 / 1px / 2px are legal beside the scale; each on-grid, off-scale value gets its own prefer-scale-step (got ${JSON.stringify(step.lines, null, 1)})`)
  // the step the class finding names does settle it
  await runAllow({ everywhere: true, root: tmp, axis: 'spacing', valueArg: '12', why: 'the compact row step' })
  const settled = await findings(tmp)
  // #367 — 12px is now a step, so the 13px finding names it as a hint
  expect(same(settled.lines, [`2  margin: 0 12px 13px (13px)${hint(13)} (nearest spacing step: 12px; nearest on-scale: 16px)`]), `[scale mode] after dna allow spacing 12 the p-3 class is legal (got ${JSON.stringify(settled.lines, null, 1)})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

// 6. Agreement (the #247 shape, on the spacing axis): the MAGNITUDES of every non-zero
// length `dna check` classifies are exactly the spacing values `dna start` observes —
// every position, every stylesheet type, a JS/TS style object, a class, shorthand /
// longhand / logical properties. Negatives and zeros sit in a stylesheet and in a style
// object: a negative is observed as its magnitude, a zero never, in every file type.
{
  const files = {
    'ui/a.css': [
      '.p1 { padding: 3px }',
      '.p2 { padding: 5px 6px }',
      '.p3 { margin: 7px 9px 10px }',
      '.p4 { margin: 11px 13px 14px 15px }',
      '.g  { gap: 17px 18px; row-gap: 19px; column-gap: 21px }',
      '.i  { inset: 22px 23px; inset-inline: 25px 26px; inset-block-start: 27px }',
      '.l  { padding-top: 29px; margin-inline: 30px 31px; padding-block: 33px; scroll-margin-top: 34px }',
      '.n  { padding: auto 10% var(--x) calc(100% - 35px); margin: 1rem 37px !important }',
      '.x  { border-width: 38px; top: 39px; width: 41px; --card-padding: 42px }',
      '.z  { margin: -59px 0 -61px 0px; padding: 0 }',
    ].join('\n') + '\n',
    'ui/b.scss': '.s { padding: 43px 45px; .t { margin: 46px auto 47px; } .v { margin: -62px 0; } }\n',
    'ui/c.less': '.u { padding: 49px 50px; gap: 51px; margin: 0 -63px; }\n',
    'ui/D.tsx': 'export const D = () => <div style={{ padding: \'53px 54px\', margin: 55, gap: \'57px 58px\', inset: \'0 -65px\' }} className="-mt-[66px] p-0 m-[0px]" />\n',
  }
  const tmp = mkProject(files)
  const startResult = await computeIdentity({ root: tmp })
  const startObserved = new Set(startResult.structured.spacingObserved.map((s) => s.px))
  const checkClassified = new Set()
  const checkSigned = new Set()
  for (const [rel, src] of Object.entries(files)) {
    for (const it of resolverFor(rel, { resolvers: 'auto' }).resolve(path.join(tmp, rel), src, { colorTokens: new Set(), varDefs: new Set() }))
      if (it.kind === 'spacing' && it.px != null) { checkSigned.add(it.px); if (it.px !== 0) checkClassified.add(Math.abs(it.px)) }
  }
  expect([-59, -61, -62, -63, -65, -66, 0].every((px) => checkSigned.has(px)), `[agreement] the fixture's negatives and zeros are classified by dna check, in a stylesheet, a style object and a class (got ${JSON.stringify([...checkSigned].filter((px) => px <= 0))})`)
  const sorted = (set) => [...set].sort((a, b) => a - b)
  const want = [3, 5, 6, 7, 9, 10, 11, 13, 14, 15, 16, 17, 18, 19, 21, 22, 23, 25, 26, 27, 29, 30, 31, 33, 34, 37, 43, 45, 46, 47, 49, 50, 51, 53, 54, 55, 57, 58, 59, 61, 62, 63, 65, 66]
  expect(same(sorted(checkClassified), want), `[agreement] dna check classifies every length, in every position and file type, and nothing from calc() / a custom property / a non-spacing property (got ${JSON.stringify(sorted(checkClassified))})`)
  expect(same(sorted(startObserved), sorted(checkClassified)), `[agreement] dna start observes exactly the set dna check classifies (start ${JSON.stringify(sorted(startObserved))} · check ${JSON.stringify(sorted(checkClassified))})`)
  expect(startResult.structured.spacingObserved.every((e) => e.px > 0 && e.name === `spacing-${e.px}`), `[agreement] no negative and no zero step is written (got ${JSON.stringify(startResult.structured.spacingObserved.filter((e) => !(e.px > 0)))})`)
  expect(isSpacingProp('padding-inline-start') && isSpacingProp('inset') && isSpacingProp('row-gap') && !isSpacingProp('border-width') && !isSpacingProp('top'), '[agreement] one property test for both tools')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// 7. The review's reproduction: a negative in a stylesheet is flagged by its magnitude and
// observed by its magnitude.
{
  const tmp = mkProject({ 'ui/a.scss': '.a { margin: -3px 4px }\n' })
  await runStart({ root: tmp })
  const id = fs.readFileSync(path.join(tmp, '.dna/identity.yaml'), 'utf8')
  expect(/^    spacing-3: /m.test(id) && /^    spacing-4: /m.test(id) && !/spacing--/.test(id), '[negative] dna start observes 3 and 4 from "margin: -3px 4px", and writes no negative step')
  const { lines } = await findings(tmp)
  expect(same(lines, [`1  margin: -3px 4px (-3px)${hint(3)}`]), `[negative] dna check flags it and names dna allow spacing 3 (got ${JSON.stringify(lines)})`)

  // 7b. An identity written before this — a negative and a zero observed step — still
  // loads; check reads the negative as its magnitude; `dna start --force` replaces both.
  fs.writeFileSync(path.join(tmp, 'ui/B.tsx'), 'export const B = () => <div className="-mt-[10px] p-0" />\n')
  fs.writeFileSync(path.join(tmp, '.dna/identity.yaml'), id.replace(/^    spacing-3: .*$/m, (l) => `    spacing--10: { value: "-10", from: code, at: 2026-01-01 }\n    spacing-0: { value: "0", from: code, at: 2026-01-01 }\n${l}`))
  let legacy
  try { legacy = await capture(() => runLint({ root: tmp, audit: true })) } catch (err) { legacy = { out: `threw: ${err.message}` } }
  expect(/prefer-token-class.*-mt-\[10px\]/.test(legacy.out) && !/arbitrary-values/.test(legacy.out), `[legacy] an identity holding spacing--10 and spacing-0 loads, and -mt-[10px] is still matched to the observed step (got ${legacy.out.split('\n').filter((l) => /ERROR|WARN|threw/.test(l)).join(' | ')})`)
  await runStart({ root: tmp, force: true })
  const forced = fs.readFileSync(path.join(tmp, '.dna/identity.yaml'), 'utf8')
  expect(!/spacing--10|spacing-0:/.test(forced) && /^    spacing-10: /m.test(forced), '[legacy] dna start --force replaces the negative step with its magnitude and drops the zero')
  const after = await capture(() => runLint({ root: tmp, audit: true }))
  expect(/prefer-token-class.*-mt-\[10px\]/.test(after.out), '[legacy] -mt-[10px] is matched to the 10 step after the rewrite too')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// 8. A legacy negative step's hand-written text is not lost: `dna start --force` folds the
// entry into its magnitude entry and carries the note there.
{
  const mk = async (edit, moreCss = '') => {
    const tmp = mkProject({ 'ui/a.css': '.a { margin: -8px 12px }\n.b { padding: 20px 0 }\n' })
    await runStart({ root: tmp })
    const file = path.join(tmp, '.dna/identity.yaml')
    fs.writeFileSync(file, edit(fs.readFileSync(file, 'utf8')))
    if (moreCss) fs.appendFileSync(path.join(tmp, 'ui/a.css'), moreCss)
    const first = await capture(() => runStart({ root: tmp, force: true }))
    return { tmp, file, out: first.out, text: fs.readFileSync(file, 'utf8') }
  }
  const legacy = (extra = '') => `    spacing--8: { value: "-8", from: code, at: 2026-01-01${extra} }   # tucks the hint under the field\n`
  const line = (text, name) => text.split('\n').find((l) => l.startsWith(`    ${name}: `)) ?? ''

  // note carried — the magnitude entry had no note of its own
  const a = await mk((id) => id.replace(/^    spacing-8: /m, (m) => legacy() + m))
  // (#359 — 8 is on the grid: its note is the plain count, no REVIEW)
  expect(/# \(from spacing--8\) tucks the hint under the field · seen once$/.test(line(a.text, 'spacing-8')) && line(a.text, 'spacing--8') === '', `[fold] the legacy note is carried to spacing-8, attributed (got ${line(a.text, 'spacing-8')})`)
  expect(/- spacing--8: -8 .*— folded into spacing-8 \(spacing is observed by magnitude\)  \(its hand-written note is carried there: "tucks the hint under the field"\)/.test(a.out) && !/had a hand-written note/.test(a.out), `[fold] the diff says the entry was folded into spacing-8 and its note carried (got ${a.out.split('\n').filter((l) => /spacing--8/.test(l)).join(' | ')})`)
  expect(a.out.split('\n').filter((l) => /spacing-8: comment/.test(l)).length === 1 && /~ spacing-8: comment \(none\) → "\(from spacing--8\) tucks the hint under the field"/.test(a.out), `[fold] the note's arrival on spacing-8 is reported once, against the comment that was on disk (got ${a.out.split('\n').filter((l) => /spacing-8: comment/.test(l)).join(' | ')})`)
  // idempotent — a second --force changes nothing
  const again = await capture(() => runStart({ root: a.tmp, force: true }))
  expect(fs.readFileSync(a.file, 'utf8') === a.text, `[fold] a second --force leaves the file byte-identical (got ${line(fs.readFileSync(a.file, 'utf8'), 'spacing-8')})`)
  expect(!/spacing--8|folded/.test(again.out), '[fold] ...and reports no fold')
  // the same legacy line turning up again (a merge, a restored file) does not repeat the note
  fs.writeFileSync(a.file, a.text.replace(/^    spacing-8: /m, (m) => legacy() + m))
  await capture(() => runStart({ root: a.tmp, force: true }))
  expect(fs.readFileSync(a.file, 'utf8') === a.text, `[fold] folding the same note twice writes it once (got ${line(fs.readFileSync(a.file, 'utf8'), 'spacing-8')})`)
  fs.rmSync(a.tmp, { recursive: true, force: true })

  // ...also when the entry's count moves in the same run (its generated note is re-composed)
  const n = await mk((id) => id.replace(/^    spacing-8: /m, (m) => legacy() + m), '.c { gap: 8px }\n')
  const nLines = n.out.split('\n').filter((l) => /spacing-8: comment/.test(l))
  expect(/\(from spacing--8\) tucks the hint under the field · seen 2×/.test(line(n.text, 'spacing-8')) && nLines.length === 1 && /comment \(none\) →/.test(nLines[0]), `[fold] with the count moving too, the change is still reported once and never against a comment that was not on disk (got ${nLines.join(' | ')})`)
  fs.rmSync(n.tmp, { recursive: true, force: true })

  // both notes kept — the magnitude entry's own note first, never overwritten
  const b = await mk((id) => id.replace(/^(    spacing-8: \{[^}]*\})\s+# (.*)$/m, (m, entry, gen) => `${legacy()}${entry}   # the row step · ${gen}`))
  expect(/# the row step · \(from spacing--8\) tucks the hint under the field · seen once/.test(line(b.text, 'spacing-8')), `[fold] both notes are kept, the entry's own first (got ${line(b.text, 'spacing-8')})`)
  fs.rmSync(b.tmp, { recursive: true, force: true })

  // a hand-written reason is carried when the entry has none; an attributed note when it has
  const c = await mk((id) => id.replace(/^    spacing-8: /m, (m) => legacy(', reason: "optical tuck"') + m))
  expect(/, reason: "?optical tuck"? \}/.test(line(c.text, 'spacing-8')) && !/\(from spacing--8\) reason/.test(line(c.text, 'spacing-8')), `[fold] the legacy entry's reason is carried to an entry that has none (got ${line(c.text, 'spacing-8')})`)
  fs.rmSync(c.tmp, { recursive: true, force: true })
  const d = await mk((id) => id.replace(/^    spacing-8: \{ value: "8", from: code, at: ([\d-]+) \}/m, (m, at) => `${legacy(', reason: "optical tuck"')}    spacing-8: { value: "8", from: code, at: ${at}, reason: "base row" }`))
  expect(/reason: "?base row"?/.test(line(d.text, 'spacing-8')) && /\(from spacing--8\) reason: optical tuck/.test(line(d.text, 'spacing-8')), `[fold] with a reason on both, the entry's own stays and the legacy one becomes an attributed note (got ${line(d.text, 'spacing-8')})`)
  fs.rmSync(d.tmp, { recursive: true, force: true })

  // a legacy zero has no successor: removed, and the diff names its note
  const z = await mk((id) => id.replace(/^    spacing-8: /m, (m) => `    spacing-0: { value: "0", from: code, at: 2026-01-01 }   # reset, keep\n` + m))
  expect(!/spacing-0:/.test(z.text) && /- spacing-0: 0 .*\(had a hand-written note: "reset, keep"\)/.test(z.out) && !/folded/.test(z.out), `[fold] a legacy spacing-0 is removed and its note named in the diff (got ${z.out.split('\n').filter((l) => /spacing-0/.test(l)).join(' | ')})`)
  fs.rmSync(z.tmp, { recursive: true, force: true })

  // no magnitude entry written (source no longer uses the value): a plain removal, note named
  const g = await mk((id) => id.replace(/^    spacing-8: /m, (m) => `    spacing--30: { value: "-30", from: code, at: 2026-01-01 }   # old offset\n` + m))
  expect(/- spacing--30: -30 .*\(had a hand-written note: "old offset"\)/.test(g.out) && !/spacing-30/.test(g.out) && !/spacing-30/.test(g.text), '[fold] a negative step whose magnitude is not observed is a plain removal, its note named')
  fs.rmSync(g.tmp, { recursive: true, force: true })
}

// 9. Arbitrary classes: a step is its magnitude on every identity source, so adopting a
// value never turns its negative arbitrary class from a warning into an error.
{
  const audit = async (tmp) => (await capture(() => runLint({ root: tmp, audit: true }))).out.split('\n').filter((l) => /^\s+(ERROR|warn)\s/.test(l)).map((l) => l.replace(/^\s+(\S+)\s+(\S+)\s+\S+\s+/, (m, sev, rule) => `${sev.toUpperCase()} ${rule} `))
  const force = (tmp) => capture(() => runStart({ root: tmp, force: true }))
  const NEG13 = 'WARN prefer-token-class -m-[13px] → use your 13px spacing step instead of the arbitrary class'
  const NEG14 = 'WARN prefer-token-class -mt-[14px] → use your 14px spacing step instead of the arbitrary class'
  const NEG14_NAMED = 'WARN prefer-token-class -mt-[14px] → use your "gutter" spacing step (14px) instead of the arbitrary class'

  // fresh identity — every step of the sequence
  const tmp = mkProject({ 'ui/D.tsx': 'export const D = () => <div className="-m-[13px] -mt-[14px]" />\n' })
  await runStart({ root: tmp })
  expect(same(await audit(tmp), [NEG13, NEG14]), `[neg class] observed only: a prefer-token-class warning naming the magnitude step (got ${JSON.stringify(await audit(tmp))})`)
  await runAllow({ everywhere: true, root: tmp, axis: 'spacing', valueArg: '13', why: 'x' })
  expect(same(await audit(tmp), [NEG13, NEG14]), `[neg class] after dna allow spacing 13: still a warning (got ${JSON.stringify(await audit(tmp))})`)
  await runAllow({ everywhere: true, root: tmp, axis: 'spacing', valueArg: '14', as: 'gutter', why: 'g' })
  expect(same(await audit(tmp), [NEG13, NEG14_NAMED]), `[neg class] after dna allow spacing 14 --as gutter: a warning naming the adopted entry (got ${JSON.stringify(await audit(tmp))})`)
  await force(tmp)
  expect(same(await audit(tmp), [NEG13, NEG14_NAMED]), `[neg class] after --force (13 and 14 now held by the adopted entries alone): still warnings (got ${JSON.stringify(await audit(tmp))})`)

  // legacy identity — `spacing--13` beside an adopted `step-13`, with a hand note (MUST FIX 3)
  const file = path.join(tmp, '.dna/identity.yaml')
  const fresh = fs.readFileSync(file, 'utf8')
  const legacyText = fresh.replace(/^  spacingScaleAdopted:.*$/m, (l) => `  spacingObserved:\n    spacing--13: { value: "-13", from: code, at: 2026-01-01, reason: "pull-up" }   # neg thirteen note\n${l}`)
  expect(legacyText !== fresh, '[neg class] setup: a legacy spacing--13 entry is written beside the adopted step-13')
  fs.writeFileSync(file, legacyText)
  expect(same(await audit(tmp), [NEG13, NEG14_NAMED]), `[neg class] legacy identity (spacing--13 + adopted step-13), before --force: warnings (got ${JSON.stringify(await audit(tmp))})`)
  const f = await force(tmp)
  const text = fs.readFileSync(file, 'utf8')
  const step13 = text.split('\n').find((l) => l.startsWith('    step-13: ')) ?? ''
  expect(same(await audit(tmp), [NEG13, NEG14_NAMED]), `[neg class] legacy identity, after --force: warnings (got ${JSON.stringify(await audit(tmp))})`)
  expect(/reason: "?x"?, in: "\*" \}\s+# \(from spacing--13\) neg thirteen note · \(from spacing--13\) reason: pull-up/.test(step13) && !/^    spacing--13:/m.test(text), `[fold adopted] the legacy note and reason are carried to the adopted entry, attributed; its own reason is untouched (got ${step13})`)
  expect(/- spacing--13: -13 .*— folded into scales\.spacingScaleAdopted\.step-13 \(spacing is observed by magnitude\)  \(its hand-written note is carried there: "neg thirteen note"\)/.test(f.out), `[fold adopted] the diff says where the entry and its note went (got ${f.out.split('\n').filter((l) => /spacing--13/.test(l)).join(' | ')})`)
  await force(tmp)
  expect(fs.readFileSync(file, 'utf8') === text, '[fold adopted] a second --force leaves the file byte-identical')

  // an adopted entry with a note of its own keeps it first
  fs.writeFileSync(file, text
    .replace(/^(    gutter: \{[^}]*)(, reason: "?g"?)(, in: "\*" \}).*$/m, (m, e, r, close) => `${e}${close}   # page gutter`)
    .replace(/^  spacingScaleAdopted:.*$/m, (l) => `  spacingObserved:\n    spacing--14: { value: "-14", from: code, at: 2026-01-01, reason: "r14" }   # tuck\n${l}`))
  await force(tmp)
  const gutter = fs.readFileSync(file, 'utf8').split('\n').find((l) => l.startsWith('    gutter: ')) ?? ''
  expect(/at: [\d-]+, in: "\*" \}\s+# page gutter · \(from spacing--14\) tuck · \(from spacing--14\) reason: r14/.test(gutter), `[fold adopted] the adopted entry's own note is kept, the legacy note appended, and the legacy reason is a note even when the adopted entry has no reason (got ${gutter})`)
  fs.rmSync(tmp, { recursive: true, force: true })

  // a step held only as a declared custom-property length is matched by magnitude too
  const dec = mkProject({ 'ui/t.css': ':root { --unit-9: 9px }\n', 'ui/E.tsx': 'export const E = () => <div className="-m-[9px]" />\n' })
  fs.writeFileSync(path.join(dec, 'ds-lint.config.json'), JSON.stringify({ includePaths: ['ui'], tokenSources: ['ui/**/*.css'] }))
  await runStart({ root: dec })
  const decFile = path.join(dec, '.dna/identity.yaml')
  const decText = fs.readFileSync(decFile, 'utf8')
  expect(/^  declaredScale:/m.test(decText) && /^    spacing-9: /m.test(decText), '[neg class] setup: 9px is a declared length and an observed step')
  fs.writeFileSync(decFile, decText.replace(/^    spacing-9: .*\n/m, '').replace(/^  spacingObserved:.*\n(?!    )/m, ''))
  expect(same((await audit(dec)).filter((l) => !/ghost-tokens/.test(l)), ['WARN prefer-token-class -m-[9px] → use your 9px spacing step instead of the arbitrary class']), `[neg class] held only in declaredScale: still a warning (got ${JSON.stringify(await audit(dec))})`)
  fs.rmSync(dec, { recursive: true, force: true })

  // scale mode: a negative of a scale step is on the scale, in a declaration and as a class
  const sc = mkProject({ 'ui/a.css': '.a { margin: -8px 0 }\n', 'ui/B.tsx': 'export const B = () => <div className="-mt-2 -mt-3" />\n' }, { 'off-grid-spacing': { severity: 'error', mode: 'scale', scale: [8, 16] } })
  await runStart({ root: sc })
  expect(same(await audit(sc), ['ERROR off-grid-spacing -mt-3 (-12px) → not a reviewed scale step; to keep it: dna allow spacing 12 --why "…"']), `[scale mode] -8px and -mt-2 are the 8 step; only the off-scale -mt-3 is a finding (got ${JSON.stringify(await audit(sc))})`)
  fs.rmSync(sc, { recursive: true, force: true })
}

// 10. An arbitrary zero class stays a prefer-token-class warning, with or without a zero
// step in the identity, and never claims a step the identity does not hold.
{
  const audit = async (tmp) => (await capture(() => runLint({ root: tmp, audit: true }))).out.split('\n').filter((l) => /^\s+(ERROR|warn)\s/.test(l)).map((l) => l.replace(/^\s+(\S+)\s+(\S+)\s+\S+\s+/, (m, sev, rule) => `${sev.toUpperCase()} ${rule} `))
  const tmp = mkProject({ 'ui/Z.tsx': 'export const Z = () => <div className="m-[0px] gap-[0px] p-[0px] p-4" />\n' })
  await runStart({ root: tmp })
  const file = path.join(tmp, '.dna/identity.yaml')
  const fresh = fs.readFileSync(file, 'utf8')
  const plain = ['m-[0px] → use the plain zero utility (m-0)', 'gap-[0px] → use the plain zero utility (gap-0)', 'p-[0px] → use the plain zero utility (p-0)'].map((t) => `WARN prefer-token-class ${t} instead of the arbitrary class`)
  expect(!/spacing-0:/.test(fresh) && same(await audit(tmp), plain), `[zero class] fresh identity (no zero step): a warning pointing at the plain zero utility (got ${JSON.stringify(await audit(tmp))})`)
  // legacy identity holding a zero step
  fs.writeFileSync(file, fresh.replace(/^  spacingObserved:.*$/m, (l) => `${l}\n    spacing-0: { value: "0", from: code, at: 2026-01-01 }`))
  const legacy = await audit(tmp)
  expect(legacy.length === 3 && legacy.every((l) => /^WARN prefer-token-class .* → use your 0px spacing step instead of the arbitrary class$/.test(l)), `[zero class] legacy identity holding spacing-0: the same warning, naming the recorded step (got ${JSON.stringify(legacy)})`)
  await capture(() => runStart({ root: tmp, force: true }))
  expect(same(await audit(tmp), plain), `[zero class] after --force (zero step gone): still warnings (got ${JSON.stringify(await audit(tmp))})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

console.log(failures ? `\n✗ multi-value-spacing: ${failures} failure(s)\n` : '\n✓ multi-value-spacing: all checks passed\n')
process.exit(failures ? 1 : 0)
