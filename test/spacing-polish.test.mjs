#!/usr/bin/env node
/**
 * Issue #291 (polish batch A) — nine small corrections on the spacing / radius / type
 * axes, one section each:
 *
 *   1. one rounding for px: the converter (`toPx`) rounds to at most 2 decimals, so the
 *      identity key, the finding and the `dna allow` hint carry one number (`5pt` → 6.67)
 *   2. a malformed `off-grid-spacing.exceptions` is named by `dna check` and `dna doctor`;
 *      its valid members still apply
 *   3. a multi-value `border-radius` is checked per value, split as `dna start` splits it
 *   4. `dna resolve` looks a negative length up on the spacing axis by magnitude
 *   5. a stylesheet finding names the property as written; a style-object key is kept
 *   6. an arbitrary zero names the plain utility without its minus sign, and a class
 *      keeps its variants in the label and in the suggestion
 *   7. an identity value typed with a unit is read through the converter, never with
 *      `parseFloat`: no `radius 50px` from `50%`
 *   8. `dna allow --why "…"` (the placeholder) is refused
 *   9. `prefer-scale-step` names the nearest step for a negative declaration
 *  10. an identity written before the rounding (long decimals: `6.666666666666666`) is
 *      read with the same rounding on every axis — nothing is re-flagged or re-adopted
 *  11. a hand-recorded value with no px is named by `dna check` and `dna doctor`, and
 *      `dna start --force` keeps it without calling it an adopted step
 *  12. `border-radius: 0` is legal, alone and in a multi-value declaration
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runStart, runLint, runResolve, runDoctor, toPx } from '../core/index.mjs'
import { runAllow } from '../core/allow.mjs'
import { parseIdentityText, ADOPTED_NOTE, UNREAD_VALUE_NOTE } from '../core/identity.mjs'
import { entriesOf } from '../core/backlog.mjs'
import { radiusValues, classifyCssDecl } from '../core/resolvers.mjs'
import { spacingExceptionProblems } from '../core/lint.mjs'
import { setEngine } from '../core/engine.mjs'
// #694: learned is the default engine now; this test is about the old engine's behaviour, so it pins it
setEngine('old')

async function capture(fn) {
  const orig = console.log, origErr = console.error
  let out = ''
  console.log = console.error = (...a) => { out += a.join(' ') + '\n' }
  let ret
  try { ret = await fn() } finally { console.log = orig; console.error = origErr }
  return { out, ret }
}
const stripAllow = (t) => t.replace(/ \(or dna allow [^\n]*? --why "<reason>"\)/g, '').replace(/; or dna allow [^\n]*? --why "<reason>"\)/g, ')') // #666: the closing option is asserted in test/spec-value-path.test.mjs
let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
console.log('\nspacing-polish (issue #291) — rounding, exceptions, multi-value radius, labels, identity units')

const tmps = []
function mkProject(files, rules) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-spacing-polish-'))
  tmps.push(tmp)
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(tmp, rel)), { recursive: true })
    fs.writeFileSync(path.join(tmp, rel), text)
  }
  setRules(tmp, rules)
  return tmp
}
const setRules = (tmp, rules) => fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), JSON.stringify({ includePaths: ['ui'], tokenSources: [], ...(rules ? { rules } : {}) }))
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const J = JSON.stringify
// every finding line of an audit, as `SEVERITY rule file:line value`
const audit = async (tmp) => (await capture(() => runLint({ root: tmp, audit: true }))).out.split('\n').filter((l) => /^\s+(ERROR|warn)\s/.test(l)).map((l) => stripAllow(l.trim().replace(/\s+/g, ' ')))
const identityOf = (tmp) => fs.readFileSync(path.join(tmp, '.dna/identity.yaml'), 'utf8')
const keysOf = (text, block) => { const m = new RegExp(`^  ${block}:.*\\n((?:    .*\\n)*)`, 'm').exec(text); return m ? m[1].split('\n').filter(Boolean).map((l) => l.trim().split(':')[0]) : [] }
const BASE = { 'ui/base.css': '.base { padding: 8px; font-size: 16px; border-radius: 8px }\n' }
const keep = (n) => `→ not a multiple of 4; to keep it: dna allow spacing ${n} --why "…"`

// 1. One rounding for px.
{
  expect(same(['5pt', '-5pt', '0.35rem', '10pt', '0.1rem', '1.3333rem'].map(toPx), [6.67, -6.67, 5.6, 13.33, 1.6, 21.33]), `[toPx] a converted length has at most 2 decimals, and a negative is the negative of its magnitude (got ${J(['5pt', '-5pt', '0.35rem', '10pt', '0.1rem', '1.3333rem'].map(toPx))})`)
  expect(same(['13px', '12.25px', '0.5', '-3px', '0.8125rem', '-0.3125rem', '9pt', '4', '0', '.5px'].map(toPx), [13, 12.25, 0.5, -3, 13, -5, 12, 4, 0, 0.5]), '[toPx] a value at 2 decimals or fewer is what it was')
  const tmp = mkProject({ ...BASE, 'ui/a.css': '.a { margin: 5pt -5pt; padding: 0.35rem }\n', 'ui/a.tsx': 'export const A = () => <div className="p-[5pt] rounded-[5pt]" />\n' })
  await capture(() => runStart({ root: tmp }))
  const id = identityOf(tmp)
  expect(same(keysOf(id, 'spacingObserved'), ['spacing-5.6', 'spacing-6.67', 'spacing-8']) && /spacing-6\.67: \{ value: "6\.67"/.test(id) && keysOf(id, 'radius').includes('radius-6.67'), `[start] the identity key and value are the rounded number (got ${J(keysOf(id, 'spacingObserved'))} / ${J(keysOf(id, 'radius'))})`)
  const got = await audit(tmp)
  expect(same(got, [
    `ERROR off-grid-spacing ui/a.css:1 margin: 5pt -5pt (5pt) ${keep(6.67)}`,
    `ERROR off-grid-spacing ui/a.css:1 margin: 5pt -5pt (-5pt) ${keep(6.67)}`,
    `ERROR off-grid-spacing ui/a.css:1 padding: 0.35rem ${keep(5.6)}`,
    'warn prefer-token-class ui/a.tsx:1 p-[5pt] → use your 6.67px spacing step instead of the arbitrary class',
    'warn prefer-token-class ui/a.tsx:1 rounded-[5pt] → use the "radius-6.67" radius token instead of the arbitrary class',
  ]), `[check] the finding, the step it names and the dna allow hint carry that number (got ${J(got, null, 1)})`)
  const { ret: doctor } = await capture(() => runDoctor({ root: tmp }))
  const backlog = doctor.checks.find((c) => c.id === 'unreviewed-values')?.unreviewedValues?.values ?? []
  expect(backlog.some((v) => v.axis === 'spacing' && v.value === 6.67 && v.keep === 'dna allow spacing 6.67 --why "…"'), `[doctor] the unreviewed-values backlog names the same number (got ${J(backlog.map((v) => v.keep))})`)
  const allowed = await runAllow({ everywhere: true, root: tmp, axis: 'spacing', valueArg: '6.67', why: 'print stylesheet step' })
  const after = await audit(tmp)
  expect(allowed.code === 0 && !after.some((l) => /6\.67 --why/.test(l)) && after.some((l) => l.includes(keep(5.6))), `[allow] the value the hint names is the value that settles the finding (got ${J(after, null, 1)})`)
}

// 2. A malformed `exceptions`.
{
  const def = J([0, 1, 2])
  expect(same(spacingExceptionProblems({ 'off-grid-spacing': { severity: 'error', exceptions: [0, 1, 2.5] } }), []) && same(spacingExceptionProblems({ 'off-grid-spacing': { severity: 'error', exceptions: [] } }), []) && same(spacingExceptionProblems({ 'off-grid-spacing': 'warn' }), []) && same(spacingExceptionProblems({}), []), '[exceptions] a list of px numbers of 0 or more, an empty list, and an entry without the option are no problem')
  const tmp = mkProject({ ...BASE, 'ui/x.css': '.x { padding: 5px 3px 2px 1px }\n' })
  await capture(() => runStart({ root: tmp }))
  const run = async (exceptions) => {
    setRules(tmp, { 'off-grid-spacing': { severity: 'error', exceptions } })
    const { out, ret } = await capture(() => runLint({ root: tmp, audit: true }))
    const { ret: doctor } = await capture(() => runDoctor({ root: tmp }))
    return { flagged: ret.errors.map((f) => /\((\d+)px\)/.exec(f.value)?.[1]).join(','), warned: out.split('\n').filter((l) => /⚠ config rule/.test(l)).map((l) => l.trim()), ruleWarnings: ret.ruleWarnings ?? [], rules: doctor.checks.find((c) => c.id === 'rules') }
  }
  for (const bad of ['nope', null, 3, { 0: 1 }]) {
    const r = await run(bad)
    const text = `"off-grid-spacing" option "exceptions" is not a list (got ${J(bad)}) — it does nothing, and the default ${def} applies`
    expect(r.flagged === '5,3' && same(r.warned, [`⚠ config rule ${text}`]) && same(r.ruleWarnings, [`config rule ${text}`]) && r.rules.status === 'warn' && r.rules.detail.endsWith(text) && /"exceptions" as a list/.test(r.rules.fix),
      `[exceptions: ${J(bad)}] not a list: named by dna check and on doctor's rules line, the default applies (got ${r.flagged} / ${J(r.warned)} / ${r.rules.status})`)
  }
  const mixed = await run([0, 1, '2', -3, 5, null])
  const text = '"off-grid-spacing" option "exceptions" holds 3 members that are not a px number of 0 or more: "2", -3, null — left out; the other members apply'
  expect(mixed.flagged === '3,2' && same(mixed.ruleWarnings, [`config rule ${text}`]) && mixed.rules.status === 'warn' && mixed.rules.detail.endsWith(text),
    `[exceptions: mixed] the invalid members are named and left out (a negative is not read as its magnitude); 0, 1 and 5 still apply (got ${mixed.flagged} / ${J(mixed.ruleWarnings)})`)
  const one = await run([-1])
  expect(/holds a member that is not a px number of 0 or more: -1 — left out/.test(one.ruleWarnings[0] ?? '') && one.flagged === '5,3,2,1', `[exceptions: [-1]] one member, singular wording (got ${J(one.ruleWarnings)} / ${one.flagged})`)
  const fine = await run([0, 1, 2])
  expect(fine.flagged === '5,3' && fine.warned.length === 0 && fine.ruleWarnings.length === 0 && fine.rules.status === 'ok', `[exceptions: valid] control: nothing is said, and the rules line is ok (got ${J(fine.warned)} / ${fine.rules.status})`)
  // a problem of both kinds: the unknown rule key and the option, each in its own words
  fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), J({ includePaths: ['ui'], tokenSources: [], rules: { 'off-grid-spacin': { severity: 'error' }, 'off-grid-spacing': { severity: 'error', exceptions: 'x' } } }))
  const { ret: both } = await capture(() => runDoctor({ root: tmp }))
  const rules = both.checks.find((c) => c.id === 'rules')
  expect(/1 config "rules" entry does nothing: off-grid-spacin \(matches no known rule\) "off-grid-spacing" option "exceptions" is not a list/.test(rules.detail) && /; and write "exceptions"/.test(rules.fix), `[exceptions] beside an unknown rule key, both are named and both fixes given (got ${rules.detail.slice(-220)})`)
}

// 3. Multi-value border-radius.
{
  const split = (v) => { const r = radiusValues(v); return [r.tokens, r.values.map((x) => x.px ?? `${x.pct}%`)] }
  expect(same([split('4px 13px'), split('4px/13px'), split('4px 8px / 50% 2rem'), split('calc( 4px + 2px ) 8px'), split('var(--r) 13px'), split('50%'), split('0.3em 7px')], [[2, [4, 13]], [2, [4, 13]], [4, [4, 8, '50%', 32]], [2, [8]], [2, [13]], [1, ['50%']], [2, [7]]]), '[radiusValues] whitespace and `/` separate values; a function is one token whose contents are not read; em and var() hold no value')
  expect(same([split('$r / 2'), split('$r * 2'), split('4px + 2')], [[2, []], [3, []], [3, []]]), '[radiusValues] a preprocessor expression is read as nothing')
  const sheet = [
    '.a { border-radius: 8px 13px }',
    '.b { border-radius: 4px 8px / 13px 50% }',
    '.c { border-radius: 8px 8px 0 0 }',
    '.d { border-radius: var(--r) 7px }',
    '.e { border-radius: 13px 13px 8px 13px }',
    '.f { border-radius: calc( 3px + 2px ) 8px; border-radius: 50% 8px }',
    '.g { border-radius: 13px }',
  ].join('\n') + '\n'
  const tmp = mkProject(BASE)
  await capture(() => runStart({ root: tmp }))
  fs.writeFileSync(path.join(tmp, 'ui/r.css'), sheet)
  fs.writeFileSync(path.join(tmp, 'ui/R.tsx'), "export const R = () => <div style={{ borderRadius: '8px 13px' }} />\n")
  const got = await audit(tmp)
  const want = [
    'ERROR arbitrary-values ui/R.tsx:1 borderRadius: 8px 13px (13px)',
    'ERROR arbitrary-values ui/r.css:1 border-radius: 8px 13px (13px)',
    'ERROR arbitrary-values ui/r.css:2 border-radius: 4px 8px / 13px 50% (4px)',
    'ERROR arbitrary-values ui/r.css:2 border-radius: 4px 8px / 13px 50% (13px)',
    'ERROR arbitrary-values ui/r.css:4 border-radius: var(--r) 7px (7px)',
    'ERROR arbitrary-values ui/r.css:5 border-radius: 13px 13px 8px 13px (13px)',
    'ERROR arbitrary-values ui/r.css:7 border-radius: 13px',
  ]
  expect(same([...got].sort(), [...want].sort()), `[check] each px value off the radius scale is a finding naming the declaration and the value, once per value; the 8px step, a percentage, a zero and a function are none; a single value reads as before (got ${J(got, null, 1)})`)
  // agreement: what `dna start` records from that sheet is what `dna check` then accepts
  await capture(() => runStart({ root: tmp, force: true }))
  expect(same(keysOf(identityOf(tmp), 'radius'), ['radius-4', 'radius-7', 'radius-8', 'radius-13']), `[start] the same split: every px value of the sheet is a radius step, and nothing from inside calc() (got ${J(keysOf(identityOf(tmp), 'radius'))})`)
  const settled = await audit(tmp)
  expect(settled.length === 0, `[agreement] after dna start --force, dna check has no radius finding left (got ${J(settled, null, 1)})`)
}

// 4. dna resolve with a negative length.
{
  const tmp = mkProject({ ...BASE, 'ui/a.css': '.a { margin: 13px }\n' })
  await capture(() => runStart({ root: tmp }))
  await runAllow({ everywhere: true, root: tmp, axis: 'spacing', valueArg: '13', as: 'gutter', why: 'the card gutter' })
  const pos = await runResolve({ root: tmp, value: '13px' })
  const neg = await runResolve({ root: tmp, value: '-13px' })
  expect(pos.status === 'resolved' && neg.status === 'resolved' && same(neg.matches, pos.matches) && same(neg.matches, [{ axis: 'spacing', token: 'gutter' }]) && neg.normalized === '-13px', `[resolve] -13px answers on the spacing axis as 13px does (got ${J(neg)})`)
  const type = await runResolve({ root: tmp, value: '-16px' })
  const radius = await runResolve({ root: tmp, value: '-8px' })
  expect(type.status === 'not-a-token' && radius.status === 'not-a-token' && (await runResolve({ root: tmp, value: '16px' })).status === 'resolved', `[resolve] type and radius are looked up as written: -16px and -8px are no token (got ${type.status} / ${radius.status})`)
}

// 5. The property as written. 6. Zero and variants.
{
  const raws = (prop, value) => classifyCssDecl(prop, value, { colorTokens: new Set(), fontTokens: new Map() }, {}).map((it) => it.raw)
  expect(same([raws('padding-inline', '13px'), raws('$card-padding', '13px 15px'), raws('border-top-color', '#abcdef'), raws('background-image', 'linear-gradient(#abcdef, #fedcba)')],
    [['padding-inline: 13px'], ['$card-padding: 13px 15px (13px)', '$card-padding: 13px 15px (15px)'], ['border-top-color: #abcdef'], ['background-image: linear-gradient(#abcdef, #fedcba) (gradient stop #abcdef)', 'background-image: linear-gradient(#abcdef, #fedcba) (gradient stop #fedcba)']]), '[label] a stylesheet declaration is named by its property as written, in every label form')
  const tmp = mkProject(BASE)
  await capture(() => runStart({ root: tmp }))
  fs.writeFileSync(path.join(tmp, 'ui/p.scss'), '$card-padding: 13px;\n.p { padding-inline: 13px; margin-block-start: -13px; font-size: 15px; scroll-padding: 8px }\n')
  fs.writeFileSync(path.join(tmp, 'ui/P.tsx'), "export const P = () => <div style={{ paddingInline: '13px', 'margin-left': '13px' }} className=\"-m-[0px] md:p-[0px] md:hover:-mt-[0px] gap-[0rem] md:p-[13px] lg:text-[15px] hover:rounded-[7px] p-[8px]\" />\n")
  const got = await audit(tmp)
  const NEAR16 = ' (nearest type step: 16px (step-16))'
  const want = [
    `ERROR off-grid-spacing ui/p.scss:1 $card-padding: 13px ${keep(13)}`,
    `ERROR off-grid-spacing ui/p.scss:2 padding-inline: 13px ${keep(13)}`,
    `ERROR off-grid-spacing ui/p.scss:2 margin-block-start: -13px ${keep(13)}`,
    `ERROR arbitrary-values ui/p.scss:2 font-size: 15px${NEAR16}`, // #367 — within 2px of the 16px type token
    'ERROR arbitrary-values ui/P.tsx:1 md:p-[13px]',
    `ERROR arbitrary-values ui/P.tsx:1 lg:text-[15px]${NEAR16}`,
    'ERROR arbitrary-values ui/P.tsx:1 hover:rounded-[7px]',
    'warn prefer-token-class ui/P.tsx:1 -m-[0px] → use the plain zero utility (m-0) instead of the arbitrary class',
    'warn prefer-token-class ui/P.tsx:1 md:p-[0px] → use the plain zero utility (md:p-0) instead of the arbitrary class',
    'warn prefer-token-class ui/P.tsx:1 md:hover:-mt-[0px] → use the plain zero utility (md:hover:mt-0) instead of the arbitrary class',
    'warn prefer-token-class ui/P.tsx:1 gap-[0rem] → use the plain zero utility (gap-0) instead of the arbitrary class',
    'warn prefer-token-class ui/P.tsx:1 p-[8px] → use your 8px spacing step instead of the arbitrary class',
  ]
  expect(same([...got].sort(), [...want].sort()), `[label] stylesheet properties as written (logical, SCSS variable); a class keeps its variants; the zero utility drops the minus sign and keeps the variants (got ${J(got, null, 1)})`)
  expect(!got.some((l) => /paddingInline|marginLeft|margin-left: 13px/.test(l)), '[label] a JS/TS longhand style key is still not read (no finding for paddingInline or a quoted margin-left)')
  fs.writeFileSync(path.join(tmp, 'ui/P.tsx'), "export const P = () => <div style={{ backgroundColor: '#abcdef', fontSize: '15px', 'border-radius': '7px' }} />\n")
  const js = (await audit(tmp)).filter((l) => l.includes('ui/P.tsx'))
  expect(same([...js].sort(), [`ERROR arbitrary-values ui/P.tsx:1 fontSize: 15px${NEAR16}`, 'ERROR color-family-allowlist ui/P.tsx:1 backgroundColor: #abcdef']), `[label] a style-object key is printed as the source writes it: camelCase stays camelCase (got ${J(js)})`)
}

// 7. Identity values typed with a unit.
{
  const text = [
    'palette:',
    'scales:',
    '  type:',
    '    body: { value: 16 }',
    '    cap: { value: "12.5" }',
    '    lead: { value: "1.25rem" }',
    '    huge: { value: "2em" }',
    '    fluid: { value: "4vw" }',
    '  spacing: { value: "4" }',
    '  spacingObserved:',
    '    spacing-6: { value: "0.375rem" }',
    '    spacing-13: { value: "13" }',
    '    half: { value: "50%" }',
    '  fontSizeObserved:',
    '    size-15: { value: "15px" }',
    '    size-em: { value: "1.5em" }',
    '  radius:',
    '    sm: { value: "0.375rem" }',
    '    md: { value: 8 }',
    '    pill: { value: "50%" }',
    '    soft: { value: "0.3em" }',
    'families:',
    '  allowed: []',
    '',
  ].join('\n')
  const p = parseIdentityText(text)
  expect(same(p.type, { body: 16, cap: 12.5, lead: 20 }) && same(p.radius, { sm: 6, md: 8 }) && same(p.spacingObserved, [6, 13]) && same(p.fontSizeObserved, [15]),
    `[identity] a plain number is read as before, a rem value is its px, and a value with no px is no step — no radius 50 from "50%" (got ${J([p.type, p.radius, p.spacingObserved, p.fontSizeObserved])})`)
  const named = p.fragments.filter((f) => f.kind === 'value-not-px').map((f) => `${f.line} ${f.rule} ${f.text}`)
  expect(same(named, ['7 scales.type.huge 2em', '8 scales.type.fluid 4vw', '13 scales.spacingObserved.half 50%', '16 scales.fontSizeObserved.size-em 1.5em', '20 scales.radius.pill 50%', '21 scales.radius.soft 0.3em']), `[identity] each skipped value is recorded with its line and entry (got ${J(named)})`)
  expect(same(entriesOf(p, 'scales.radius.').map((e) => [e.name, e.px]), [['sm', 6], ['md', 8]]) && same(entriesOf(p, 'scales.type.').map((e) => e.px), [16, 12.5, 20]), `[backlog] the backlog and health reader takes the same values (got ${J(entriesOf(p, 'scales.radius.').map((e) => [e.name, e.px]))})`)

  // end to end: `dna check` does not accept 50px, and `--force` names what it drops
  const tmp = mkProject({ ...BASE, 'ui/a.css': '.a { border-radius: 50px; font-size: 2px }\n.b { border-radius: 6px }\n' })
  await capture(() => runStart({ root: tmp }))
  const idPath = path.join(tmp, '.dna/identity.yaml')
  const seeded = identityOf(tmp).split('\n').filter((l) => !/^\s+radius-(50|6):|^\s+step-2:/.test(l)).join('\n')
    .replace(/^  radius:\n/m, '  radius:\n    pill: { value: "50%" }\n    sm: { value: "0.375rem" }\n    kept: { value: "50%", from: "design", at: 2026-01-01 }\n')
    .replace(/^  type:\n/m, '  type:\n    huge: { value: "2em" }\n')
  fs.writeFileSync(idPath, seeded)
  const got = await audit(tmp)
  expect(same(got, ['ERROR arbitrary-values ui/a.css:1 border-radius: 50px', 'ERROR arbitrary-values ui/a.css:1 font-size: 2px']), `[check] "50%" does not make 50px a radius step and "2em" does not make 2px a type step; "0.375rem" makes 6px one (got ${J(got, null, 1)})`)
  const { out } = await capture(() => runStart({ root: tmp, force: true }))
  const dropped = out.split('\n').filter((l) => /a value dna does not read as px/.test(l)).map((l) => l.trim())
  expect(same(dropped.map((l) => l.replace(/^- line \d+ /, '')), ['(scales.type.huge): a value dna does not read as px: "2em"', '(scales.radius.pill): a value dna does not read as px: "50%"']),
    `[force] each dropped value is named in the not-carried-forward list (got ${J(dropped)})`)
  expect(/^    kept: \{ value: "50%", from: "design"/m.test(identityOf(tmp)) && !dropped.some((l) => l.includes('scales.radius.kept')), '[force] a hand-recorded entry that is written back is not named as dropped')
}

// 8. The --why placeholder.
{
  const tmp = mkProject({ ...BASE, 'ui/a.css': '.a { margin: 13px }\n' })
  await capture(() => runStart({ root: tmp }))
  const before = identityOf(tmp)
  for (const why of ['…', '...', ' … ', '"…"', '', '   ']) {
    const r = await runAllow({ everywhere: true, root: tmp, axis: 'spacing', valueArg: '13', why })
    expect(r.code === 1 && r.message.split('\n').length <= 2 && /--why/.test(r.message) && identityOf(tmp) === before, `[allow] --why ${J(why)} is refused, nothing written (got ${r.code}: ${r.message.split('\n')[0]})`)
  }
  const placeholder = await runAllow({ everywhere: true, root: tmp, axis: 'spacing', valueArg: '13', why: '…' })
  expect(placeholder.message === '✗ dna allow spacing 13: --why "…" is the placeholder, not a reason — say why this value is intentional.', `[allow] the placeholder gets a one-line message of its own (got ${placeholder.message})`)
  const real = await runAllow({ everywhere: true, root: tmp, axis: 'spacing', valueArg: '13', why: 'card gutter… for now' })
  expect(real.code === 0 && /reason: "card gutter… for now"/.test(identityOf(tmp)), `[allow] a reason that merely contains an ellipsis is accepted (got ${real.code})`)
}

// 9. prefer-scale-step's nearest for a negative declaration.
{
  const tmp = mkProject({ ...BASE, 'ui/n.css': '.n { margin: -20px 36px; margin-top: -28px }\n' })
  await capture(() => runStart({ root: tmp }))
  setRules(tmp, { 'off-grid-spacing': { severity: 'error', mode: 'scale', scale: [4, 8, 16, 32] } })
  const got = await audit(tmp)
  expect(same(got, [
    'warn prefer-scale-step ui/n.css:1 margin: -20px 36px (-20px) → on-grid but not a reviewed scale step (nearest: 16px)',
    'warn prefer-scale-step ui/n.css:1 margin: -20px 36px (36px) → on-grid but not a reviewed scale step (nearest: 32px)',
    'warn prefer-scale-step ui/n.css:1 margin-top: -28px → on-grid but not a reviewed scale step (nearest: 32px)',
  ]), `[nearest] a negative declaration names the step nearest its magnitude, as a positive one does (got ${J(got, null, 1)})`)
}

// 10. An identity that holds long decimals, as a version before the rounding wrote them.
{
  const old = parseIdentityText([
    'scales:',
    '  type:',
    '    step-13.3328: { value: "13.3328", from: "dna allow", at: 2026-01-01, reason: "x" }',
    '  spacing: { value: "4" }',
    '  spacingScale: [6.666666666666666, 12.004]',
    '  spacingScaleAdopted:',
    '    step-6.666666666666666: { value: "6.666666666666666", from: "dna allow", at: 2026-01-01, reason: "x" }',
    '  spacingObserved:',
    '    spacing-6.666666666666666: { value: "6.666666666666666" }',
    '  fontSizeObserved:',
    '    size-13: { value: "13.333333333333332" }',
    '  radius:',
    '    radius-3.3328: { value: "3.3328" }',
    '',
  ].join('\n'))
  expect(same([old.type, old.spacingScale, old.spacingObserved, old.fontSizeObserved, old.radius], [{ 'step-13.3328': 13.33 }, [6.67, 12], [6.67], [13.33], { 'radius-3.3328': 3.33 }]) && same(entriesOf(old, 'scales.radius.').map((e) => e.px), [3.33]),
    `[loader] every recorded px is read at 2 decimals: type, spacingScale, the observed blocks, radius, and the backlog reader (got ${J([old.type, old.spacingScale, old.spacingObserved, old.fontSizeObserved, old.radius])})`)

  const tmp = mkProject({ ...BASE, 'ui/a.css': '.a { margin: 5pt; font-size: 0.8333rem; border-radius: 0.2083rem }\n', 'ui/A.tsx': 'export const A = () => <div className="-mt-[5pt]" />\n' })
  await capture(() => runStart({ root: tmp }))
  const idPath = path.join(tmp, '.dna/identity.yaml')
  const fresh = identityOf(tmp)
  expect(/^    step-13\.33: /m.test(fresh) && /^    spacing-6\.67: /m.test(fresh) && /^    radius-3\.33: /m.test(fresh), '[fixture] this version records 13.33 / 6.67 / 3.33 for those three declarations')
  // the same identity as the earlier version left it: unrounded values, two of them adopted
  const TYPE = '    step-13.3328: { value: "13.3328", from: "dna allow", at: 2026-01-01, reason: "print uses rem" }'
  const ADOPTED = '    step-6.666666666666666: { value: "6.666666666666666", from: "dna allow", at: 2026-01-01, reason: "print uses pt" }'
  const RADIUS = '    soft: { value: "3.3328", from: "dna allow", at: 2026-01-01, reason: "print uses rem" }'
  const ARRAY = '  spacingScale: [6.666666666666666]'
  fs.writeFileSync(idPath, fresh.split('\n').map((l) => (
    /^    step-13\.33: /.test(l) ? TYPE
      : /^    spacing-6\.67: /.test(l) ? '    spacing-6.666666666666666: { value: "6.666666666666666", from: code, at: 2026-01-01 }   # seen 2×'
        : /^    radius-3\.33: /.test(l) ? RADIUS
          : /^  spacing: /.test(l) ? `${l}\n${ARRAY}\n  spacingScaleAdopted:\n${ADOPTED}` : l)).join('\n'))
  const { out, ret } = await capture(() => runLint({ root: tmp, audit: true }))
  const findings = [...ret.errors, ...ret.warnings].map((f) => `${f.rule} ${f.value}`)
  expect(ret.code === 0 && same(findings, ['prefer-token-class -mt-[5pt] → use your 6.67px spacing step instead of the arbitrary class']), `[check] the adopted long-decimal values still settle their usage: exit 0, no error, and the class is matched to the step (got ${ret.code} ${J(findings)})`)
  expect(!/⚠ identity value/.test(out), '[check] a long decimal is a px value: nothing is named as unread')
  const { ret: doctor } = await capture(() => runDoctor({ root: tmp }))
  const backlog = doctor.checks.find((c) => c.id === 'unreviewed-values')?.unreviewedValues?.values ?? []
  expect(!backlog.some((v) => [6.67, 13.33, 3.33].includes(v.value)) && !J(doctor.checks.filter((c) => c.id !== 'allow-scope')).includes('6.666666666666666') /* #692: allow-scope names the entries with no `in` by value */, `[doctor] none of them is listed as unreviewed or as not found in the scanned files (got ${J(backlog.map((v) => `${v.axis} ${v.value}`))})`)
  const res = async (value) => { const r = await runResolve({ root: tmp, value }); return `${r.status} ${r.matches.map((m) => `${m.axis}:${m.token}`).join(',')}` }
  expect(same([await res('0.8333rem'), await res('5pt'), await res('-5pt'), await res('0.2083rem')], ['resolved type:step-13.3328', 'resolved spacing:null', 'resolved spacing:null', 'resolved radius:soft']), `[resolve] a source length finds the entry recorded with the long decimal, and the generated step label is not offered as a name (got ${J([await res('0.8333rem'), await res('5pt'), await res('-5pt'), await res('0.2083rem')])})`)
  const before = identityOf(tmp)
  // #334 (item 3) — these entries were hand-written `from: "dna allow"` with no ledger
  // decision, so the first re-run of each records the missing decision (identity.yaml
  // untouched); the other spacing spelling then finds it and writes nothing
  const ledgerPath = path.join(tmp, '.dna/decisions.jsonl')
  const ledgerText = () => (fs.existsSync(ledgerPath) ? fs.readFileSync(ledgerPath, 'utf8') : '')
  const ledgerBefore = ledgerText()
  const again = [await runAllow({ everywhere: true, root: tmp, axis: 'spacing', valueArg: '6.666666666666666', why: 'again' }), await runAllow({ everywhere: true, root: tmp, axis: 'spacing', valueArg: '6.67', why: 'again' }), await runAllow({ everywhere: true, root: tmp, axis: 'type', valueArg: '13.33', why: 'again' }), await runAllow({ everywhere: true, root: tmp, axis: 'radius', valueArg: '3.33', as: 'other', why: 'again' })]
  expect(same(again.map((r) => r.status), ['pass', 'no-op', 'pass', 'pass']) && identityOf(tmp) === before, `[allow] the value is already adopted, under either spelling: identity.yaml unchanged; each entry's missing decision recorded once, the second spacing spelling writes nothing (got ${J(again.map((r) => r.status))})`)
  const appended = ledgerText().slice(ledgerBefore.length).split('\n').filter(Boolean).map((l) => JSON.parse(l)).map((d) => [d.type, d.rule, d.scope, d.reason, d.adoptedAt])
  expect(ledgerText().startsWith(ledgerBefore) && same(appended, [['allow', 'scales.spacingScale', '6.67', 'print uses pt', '2026-01-01'], ['allow', 'scales.type.step-13.3328', '13.33', 'print uses rem', '2026-01-01'], ['allow', 'scales.radius.soft', '3.33', 'print uses rem', '2026-01-01']]), `[allow] #334: one allow decision per entry, with the reason and \`at\` identity.yaml holds (got ${J(appended)})`)
  const { out: force1 } = await capture(() => runStart({ root: tmp, force: true }))
  const after = identityOf(tmp)
  const lineOf = (text, start) => text.split('\n').find((l) => l.startsWith(start))
  expect([TYPE, ADOPTED, RADIUS, ARRAY].every((l) => lineOf(after, l.split(': ')[0] + ':') === l), `[force] the adopted entries and the array are written back as they were spelled, and each is seen by the scan — no "${ADOPTED_NOTE.slice(0, 30)}…" note (got ${J([TYPE, ADOPTED, RADIUS, ARRAY].map((l) => lineOf(after, l.split(': ')[0] + ':')))})`)
  expect(/- spacing-6\.666666666666666: /.test(force1) && !/^    spacing-6\.67: /m.test(after) && !/neither the entry diff above nor this accounting explains/.test(force1), '[force] the observed long-decimal entry is removed and named (its value is covered by the adopted entry); no line is left unexplained')
  const { out: force2 } = await capture(() => runStart({ root: tmp, force: true }))
  expect(/identity unchanged/.test(force2) && identityOf(tmp) === after, '[force] a second run changes nothing')
  expect((await capture(() => runLint({ root: tmp, audit: true }))).ret.code === 0, '[check] and the check is still clean after it')
  const fromArg = await runAllow({ everywhere: true, root: tmp, axis: 'spacing', valueArg: '9.333333333333334', why: 'the 7pt step' })
  expect(fromArg.code === 0 && /^    step-9\.33: \{ value: "9\.33"/m.test(identityOf(tmp)), `[allow] a long decimal given on the command line is recorded as the px a source length is read as (got ${fromArg.message.split('\n')[0]})`)
}

// 11. A hand-recorded value with no px is named, and kept without reading as a step.
{
  const tmp = mkProject({ ...BASE, 'ui/a.css': '.a { border-radius: 50px; font-size: 1.5px }\n' })
  await capture(() => runStart({ root: tmp }))
  const idPath = path.join(tmp, '.dna/identity.yaml')
  const ROUND = '    round: { value: "50%", from: "human", at: 2026-01-01, reason: "avatars" }'
  const BIG = '    big: { value: "1.5em", from: "human", at: 2026-01-01 }'
  fs.writeFileSync(idPath, identityOf(tmp).split('\n').filter((l) => !/^\s+radius-50:|^\s+step-1\.5:/.test(l)).join('\n').replace(/^  radius:\n/m, `  radius:\n${ROUND}\n`).replace(/^  type:\n/m, `  type:\n${BIG}\n`))
  const at = (name) => identityOf(tmp).split('\n').findIndex((l) => l.startsWith(`    ${name}:`)) + 1
  const sentences = [`scales.type.big: "1.5em" (line ${at('big')}) is not read as px — the entry legalises nothing`, `scales.radius.round: "50%" (line ${at('round')}) is not read as px — the entry legalises nothing`]
  const { out, ret } = await capture(() => runLint({ root: tmp, audit: true }))
  const named = out.split('\n').filter((l) => /⚠ identity value/.test(l)).map((l) => l.trim())
  expect(same(named, sentences.map((t) => `⚠ identity value ${t}`)) && same(ret.identityUnreadValues, [{ rule: 'scales.type.big', value: '1.5em', line: at('big') }, { rule: 'scales.radius.round', value: '50%', line: at('round') }]), `[check] each entry is named — rule, value, line, and that it legalises nothing — and carried on the result (got ${J(named)})`)
  expect(same(ret.errors.map((f) => f.value), ['border-radius: 50px', 'font-size: 1.5px']), `[check] and indeed they legalise nothing: 50px and 1.5px are findings (got ${J(ret.errors.map((f) => f.value))})`)
  const { ret: doctor } = await capture(() => runDoctor({ root: tmp }))
  const idCheck = doctor.checks.find((c) => c.id === 'identity')
  expect(idCheck.status === 'warn' && idCheck.detail === `present, but 2 values not read as px — ${sentences.join('; ')}` && same(idCheck.unreadValues, ret.identityUnreadValues) && /px number or a px \/ rem length/.test(idCheck.fix) && JSON.parse(J(doctor)).checks.find((c) => c.id === 'identity').unreadValues.length === 2,
    `[doctor] the identity line is warn and names both, with unreadValues for --json (got ${idCheck.status}: ${idCheck.detail})`)
  const { out: force1 } = await capture(() => runStart({ root: tmp, force: true }))
  const after = identityOf(tmp)
  expect(after.includes(`${ROUND}   # ${UNREAD_VALUE_NOTE}`) && after.includes(`${BIG}   # ${UNREAD_VALUE_NOTE}`) && !after.split('\n').some((l) => /^    (round|big):/.test(l) && l.includes(ADOPTED_NOTE)), `[force] the entries are kept, value and provenance, with a note saying they are not read — never the adopted-entry note (got ${J(after.split('\n').filter((l) => /^    (round|big):/.test(l)))})`)
  expect(!/a value dna does not read as px/.test(force1), '[force] an entry that is written back is not listed as not carried forward')
  const { out: force2 } = await capture(() => runStart({ root: tmp, force: true }))
  const still = await capture(() => runLint({ root: tmp, audit: true }))
  expect(/identity unchanged/.test(force2) && identityOf(tmp) === after && still.ret.identityUnreadValues.length === 2, '[force] a second run changes nothing (the note is recognised as generated), and dna check goes on naming both')
  // control: a well-formed identity says nothing
  const clean = mkProject(BASE)
  await capture(() => runStart({ root: clean }))
  const c = await capture(() => runLint({ root: clean, audit: true }))
  const cd = (await capture(() => runDoctor({ root: clean }))).ret.checks.find((x) => x.id === 'identity')
  expect(!('identityUnreadValues' in c.ret) && !/identity value/.test(c.out) && cd.status === 'ok' && !('unreadValues' in cd), '[control] an identity whose values all have a px: no line, no field, identity ok')
}

// 12. Zero radius.
{
  const tmp = mkProject(BASE)
  await capture(() => runStart({ root: tmp }))
  fs.writeFileSync(path.join(tmp, 'ui/z.scss'), '.a { border-radius: 0 }\n.b { border-radius: 0px }\n.c { border-radius: 8px 8px 0 0 }\n.d { border-radius: 0rem; border-radius: 0 0 / 0 }\n.e { border-radius: 13px 0 }\n.f { border-radius: 13px }\n')
  fs.writeFileSync(path.join(tmp, 'ui/Z.tsx'), "export const Z = () => <div className=\"rounded-[0px] md:rounded-t-[0rem]\" style={{ borderRadius: 0 }} />\nexport const s = { borderRadius: '0', a: { borderRadius: '0px 8px' } }\n")
  const got = await audit(tmp)
  expect(same(got, [
    'ERROR arbitrary-values ui/z.scss:5 border-radius: 13px 0 (13px)',
    'ERROR arbitrary-values ui/z.scss:6 border-radius: 13px',
    'warn prefer-token-class ui/Z.tsx:1 rounded-[0px] → use the plain zero utility (rounded-none) instead of the arbitrary class',
    'warn prefer-token-class ui/Z.tsx:1 md:rounded-t-[0rem] → use the plain zero utility (md:rounded-t-none) instead of the arbitrary class',
  ]), `[zero radius] 0 is legal alone and inside a multi-value declaration, in a stylesheet and in a style object; a non-zero off-scale value beside it is still a finding; the arbitrary class rounded-[0px] is a prefer-token-class warning naming rounded-none, never an error (#298) (got ${J(got, null, 1)})`)
}

for (const tmp of tmps) fs.rmSync(tmp, { recursive: true, force: true })
console.log(failures ? `\n✗ spacing-polish: ${failures} failure(s)\n` : '\n✓ spacing-polish: all checks passed\n')
process.exit(failures ? 1 : 0)
