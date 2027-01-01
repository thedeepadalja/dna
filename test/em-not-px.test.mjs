#!/usr/bin/env node
/**
 * Issue #291 (the `em` item) — dna converted an `em` length to px at 16px per em. An em
 * is relative to the font size of the element it is written on, which dna does not know,
 * so the px value was invented: `padding: 0.15em 0.4em` was flagged with
 * `dna allow spacing 2.4` / `6.4`, and `margin-left: -0.04em` was recorded as
 * `spacing-0.64`. `em` is no longer a unit of the one converter (`toPx`, model.mjs), so
 * neither `dna start` nor `dna check` reads an em value on any axis.
 *
 * Covers:
 *   - the converter: `em` is null in every spelling; `rem`, `px`, `pt` and a bare number
 *     are what they were
 *   - `dna check`: em on the spacing, type and radius axes — in .css / .scss / .less, a
 *     JS/TS style object and an arbitrary class — produces no finding; the rem and px
 *     values beside it produce the findings they always did, and the px value of a mixed
 *     declaration (`padding: 0.5em 9px`) is still checked
 *   - `dna start`: the identity of that project is the identity of the same project with
 *     its em values taken out; a custom property declared in em is an `unclassified-value`
 *     skip, never a declared step or a routed type / spacing / radius value
 *   - agreement: the spacing set `dna start` observes is the set `dna check` classifies
 *   - a theme `fontSize` / `spacing` written in em declares nothing
 *   - a legacy identity holding em-derived entries loads and is left alone by `dna check`;
 *     `dna start --force` drops each one and names it, a hand-written note included, and
 *     does not call the old `# 24px` readout hand-written
 *   - `dna resolve 1.5em` is not a recognizable value; `0.5rem` still resolves
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runStart, runLint, runResolve, computeIdentity, resolverFor, readIdentity, toPx } from '../core/index.mjs'
import { spacingLengths } from '../core/resolvers.mjs'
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
console.log('\nem-not-px (issue #291) — an em length is not converted to px, on any axis, by dna start or dna check')

function mkProject(files, config = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-em-not-px-'))
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(tmp, rel)), { recursive: true })
    fs.writeFileSync(path.join(tmp, rel), text)
  }
  fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), JSON.stringify({ includePaths: ['ui'], tokenSources: [], ...config }))
  return tmp
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
// every finding line of an audit, as `SEVERITY rule file:line value`
// #666 — the closing `or dna allow …` option of an off-system line is asserted in test/spec-value-path.test.mjs, not here
const audit = async (tmp) => (await capture(() => runLint({ root: tmp, audit: true }))).out.split('\n').filter((l) => /^\s+(ERROR|warn)\s/.test(l)).map((l) => l.trim().replace(/\s+/g, ' ').replace(/ \(or dna allow [^)]*\)$/, '').replace(/; or dna allow [^)]*\)$/, ')'))
const identityOf = (tmp) => fs.readFileSync(path.join(tmp, '.dna/identity.yaml'), 'utf8')
const keysOf = (text, block) => { const m = new RegExp(`^  ${block}:.*\\n((?:    .*\\n)*)`, 'm').exec(text); return m ? m[1].split('\n').filter(Boolean).map((l) => l.trim().split(':')[0]) : [] }

// 1. The converter.
{
  const em = ['0.5em', '1em', '.5em', '-0.04em', '1.5EM', '1e2em', ' 2em ', '0em']
  expect(em.every((v) => toPx(v) === null), `[toPx] em is not a unit, in any spelling (got ${JSON.stringify(em.map((v) => toPx(v)))})`)
  expect(same(['0.5rem', '1rem', '.25rem', '-0.25rem', '13px', '-3px', '9pt', '4', '0'].map((v) => toPx(v)), [8, 16, 4, -4, 13, -3, 12, 4, 0]), '[toPx] rem (16px), px, pt and a bare number convert as before')
  const mixed = spacingLengths('0.5em 13px -0.25em 0.5rem')
  expect(mixed.tokens === 4 && same(mixed.lengths, [{ text: '13px', px: 13 }, { text: '0.5rem', px: 8 }]), `[spacingLengths] a mixed value holds its px and rem lengths only (got ${JSON.stringify(mixed)})`)
}

// The fixture: every em form beside rem and px controls. The same text is a valid .css,
// .scss and .less file.
const SHEET = [
  '.em     { padding: 0.15em 0.4em; margin-left: -0.04em; gap: 1.5EM; inset: 1e2em; margin-top: calc(1em + 3px) }',
  '.emtype { font-size: 1.2em }',
  '.emrad  { border-radius: 0.3em }',
  '.rem    { padding: 0.8125rem; margin-left: -0.3125rem; font-size: 0.9375rem; border-radius: 0.4375rem }',
  '.px     { padding: 13px; font-size: 15px; border-radius: 7px }',
  '.mixed  { padding: 0.5em 9px; margin: 11px -0.25em 0.6875rem }',
].join('\n') + '\n'
// the same sheet with every em value taken out (line numbers kept)
const SHEET_NO_EM = [
  '.em     { color: inherit }',
  '.emtype { color: inherit }',
  '.emrad  { color: inherit }',
  '.rem    { padding: 0.8125rem; margin-left: -0.3125rem; font-size: 0.9375rem; border-radius: 0.4375rem }',
  '.px     { padding: 13px; font-size: 15px; border-radius: 7px }',
  '.mixed  { padding: 9px; margin: 11px 0.6875rem }',
].join('\n') + '\n'
const TSX = 'export const A = () => <div className="p-[0.5em] -m-[0.25em] text-[1.3em] rounded-[0.2em] p-[0.8125rem] text-[0.9375rem] rounded-[0.4375rem] m-[5px]" style={{ padding: \'0.7em 9px\', margin: \'-0.04em\', fontSize: \'1.4em\', borderRadius: \'0.6em\', gap: \'0.8125rem\' }} />\n'
const TSX_NO_EM = 'export const A = () => <div className="p-[0.8125rem] text-[0.9375rem] rounded-[0.4375rem] m-[5px]" style={{ padding: \'9px\', gap: \'0.8125rem\' }} />\n'
const BASE = { 'ui/base.css': '.base { padding: 8px; font-size: 16px; border-radius: 8px }\n' }
const withEm = { 'ui/a.css': SHEET, 'ui/b.scss': SHEET, 'ui/c.less': SHEET, 'ui/D.tsx': TSX }
const noEm = { 'ui/a.css': SHEET_NO_EM, 'ui/b.scss': SHEET_NO_EM, 'ui/c.less': SHEET_NO_EM, 'ui/D.tsx': TSX_NO_EM }
const write = (tmp, files) => { for (const [rel, text] of Object.entries(files)) fs.writeFileSync(path.join(tmp, rel), text) }

// 2. dna check — the identity holds only the base file's 8 / 16 / 8, so every rem and px
// value of the fixture is a finding, and no em value is.
{
  const tmp = mkProject(BASE)
  await capture(() => runStart({ root: tmp }))
  write(tmp, withEm)
  const keep = (n) => `→ not a multiple of 4; to keep it: dna allow spacing ${n} --why "…"`
  const near16 = ' (nearest type step: 16px (step-16))' // #367 — 15px is within 2px of the 16px type token
  const sheet = (f) => [
    `ERROR off-grid-spacing ${f}:4 padding: 0.8125rem ${keep(13)}`,
    `ERROR off-grid-spacing ${f}:4 margin-left: -0.3125rem ${keep(5)}`,
    `ERROR arbitrary-values ${f}:4 font-size: 0.9375rem${near16}`,
    `ERROR arbitrary-values ${f}:4 border-radius: 0.4375rem`,
    `ERROR off-grid-spacing ${f}:5 padding: 13px ${keep(13)}`,
    `ERROR arbitrary-values ${f}:5 font-size: 15px${near16}`,
    `ERROR arbitrary-values ${f}:5 border-radius: 7px`,
    `ERROR off-grid-spacing ${f}:6 padding: 0.5em 9px (9px) ${keep(9)}`,
    `ERROR off-grid-spacing ${f}:6 margin: 11px -0.25em 0.6875rem (11px) ${keep(11)}`,
  ]
  const tsx = [
    `ERROR off-grid-spacing ui/D.tsx:1 padding: 0.7em 9px (9px) ${keep(9)}`,
    `ERROR off-grid-spacing ui/D.tsx:1 gap: 0.8125rem ${keep(13)}`,
    'ERROR arbitrary-values ui/D.tsx:1 p-[0.8125rem]',
    `ERROR arbitrary-values ui/D.tsx:1 text-[0.9375rem]${near16}`,
    'ERROR arbitrary-values ui/D.tsx:1 rounded-[0.4375rem]',
    'ERROR arbitrary-values ui/D.tsx:1 m-[5px]',
  ]
  const got = await audit(tmp)
  const want = [...sheet('ui/a.css'), ...sheet('ui/b.scss'), ...sheet('ui/c.less'), ...tsx]
  expect(same([...got].sort(), [...want].sort()), `[check] em on the spacing, type and radius axes — stylesheets, a style object, arbitrary classes — is no finding; rem and px beside it are, and so is the px of a mixed declaration (got ${JSON.stringify(got, null, 1)})`)
  expect(!got.some((l) => /\dem\b/i.test(l.replace(/\(\d+px\)/, '').replace(/^.*?:\d+ (padding: 0\.5em 9px|padding: 0\.7em 9px|margin: 11px -0\.25em 0\.6875rem) /, '')) || /allow spacing \d*\.\d/.test(l)), '[check] no finding is for an em value, and no hint names a fractional px')

  // the em values taken out: the findings are the same ones (the mixed declarations are
  // named by their shorter text)
  write(tmp, noEm)
  const strip = (l) => l.replace('padding: 0.5em 9px (9px)', 'padding: 9px').replace('padding: 0.7em 9px (9px)', 'padding: 9px').replace('margin: 11px -0.25em 0.6875rem (11px)', 'margin: 11px 0.6875rem (11px)')
  const gotNoEm = await audit(tmp)
  expect(same([...gotNoEm].sort(), want.map(strip).sort()), `[check] the project without its em values has the same findings (got ${JSON.stringify(gotNoEm, null, 1)})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

// 3. dna start — no identity entry comes from an em value.
{
  const a = mkProject({ ...BASE, ...withEm })
  const b = mkProject({ ...BASE, ...noEm })
  await capture(() => runStart({ root: a }))
  await capture(() => runStart({ root: b }))
  const text = identityOf(a)
  expect(same(keysOf(text, 'spacingObserved'), ['spacing-5', 'spacing-8', 'spacing-9', 'spacing-11', 'spacing-13']), `[start] spacingObserved holds the px and rem steps only (got ${JSON.stringify(keysOf(text, 'spacingObserved'))})`)
  expect(same(keysOf(text, 'type'), ['step-15', 'step-16']), `[start] the type scale holds 15 (px and rem) and 16, not 19.2 (got ${JSON.stringify(keysOf(text, 'type'))})`)
  expect(same(keysOf(text, 'fontSizeObserved'), ['js-fontSize-15']) && same(keysOf(text, 'radius'), ['radius-7', 'radius-8']), `[start] no observed class font size and no radius step from em (got ${JSON.stringify([keysOf(text, 'fontSizeObserved'), keysOf(text, 'radius')])})`)
  expect(text === identityOf(b), '[start] the identity is byte-identical to that of the project without its em values (counts included)')

  // agreement: what check classifies on the spacing axis is what start observes
  const startObserved = (await computeIdentity({ root: a, force: true })).structured.spacingObserved.map((s) => s.px).sort((x, y) => x - y)
  const classified = new Set()
  const kinds = new Map()
  for (const [rel, src] of Object.entries({ ...BASE, ...withEm })) {
    for (const it of resolverFor(rel, { resolvers: 'auto' }).resolve(path.join(a, rel), src, { colorTokens: new Set(), varDefs: new Set(), fontTokens: new Map() }))
      if (it.px != null) { kinds.set(it.kind, (kinds.get(it.kind) ?? new Set()).add(it.px)); if (it.kind === 'spacing' && it.px !== 0) classified.add(Math.abs(it.px)) }
  }
  const sorted = (set) => [...(set ?? [])].sort((x, y) => x - y)
  expect(same(sorted(classified), [5, 8, 9, 11, 13]) && same(startObserved, sorted(classified)), `[agreement] dna start observes exactly the spacing set dna check classifies (start ${JSON.stringify(startObserved)} · check ${JSON.stringify(sorted(classified))})`)
  expect(same(sorted(kinds.get('fontSize')), [15, 16]) && same(sorted(kinds.get('radius')), [7, 8]), `[agreement] dna check classifies no em font size and no em radius (got ${JSON.stringify([sorted(kinds.get('fontSize')), sorted(kinds.get('radius'))])})`)
  fs.rmSync(a, { recursive: true, force: true })
  fs.rmSync(b, { recursive: true, force: true })
}

// 4. A custom property declared in em is not a declared step, whatever its name routes
// it to; the rem ones beside it are what they were.
{
  const css = ':root { --gap-x: 1.5em; --spacing-y: 0.75em; --radius-z: 0.25em; --font-size-q: 1.1em; --thing: -0.02em; --spacing-r: 0.75rem; --radius-r: 0.375rem; --font-size-r: 1.125rem; --unit-r: 2rem }\n.u { padding: var(--spacing-r); gap: var(--gap-x) }\n'
  const tmp = mkProject({ 'ui/t.css': css }, { tokenSources: ['ui/t.css'] })
  const { out } = await capture(() => runStart({ root: tmp }))
  const text = identityOf(tmp)
  const skipped = ['gap-x', 'spacing-y', 'radius-z', 'font-size-q', 'thing'].filter((n) => out.includes(`unclassified-value: --${n} `))
  expect(skipped.length === 5 && /5 unclassified-value/.test(out), `[declared] each custom property declared in em is an unclassified-value skip, named (got ${JSON.stringify(skipped)})`)
  expect(same(keysOf(text, 'declaredScale'), ['unit-r']) && /unit-r: \{ value: "2rem".*# 32px/.test(text), `[declared] declaredScale holds the rem length only (got ${JSON.stringify(keysOf(text, 'declaredScale'))})`)
  expect(same(keysOf(text, 'type'), ['font-size-r']) && /font-size-r: \{ value: "18"/.test(text) && same(keysOf(text, 'radius'), ['radius-6']) && same(keysOf(text, 'spacingObserved'), ['spacing-12']), `[declared] the rem custom properties are routed as before — type 18, radius 6, spacing 12 — and no em one is (got ${JSON.stringify([keysOf(text, 'type'), keysOf(text, 'radius'), keysOf(text, 'spacingObserved')])})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

// 5. A theme config: a `fontSize` / `spacing` value in em declares nothing.
{
  const tmp = mkProject({
    'tailwind.config.cjs': 'module.exports = { theme: { fontSize: { lead: \'1.25em\', body: \'1rem\', tuple: [\'1.5em\', { lineHeight: \'1.2em\' }] }, spacing: { a: \'0.75em\', b: \'0.5rem\' } } }\n',
    'ui/E.tsx': 'export const E = () => <div className="text-lead text-body text-tuple p-[8px] p-[0.5rem]" />\n',
  }, { tokenSources: ['tailwind.config.cjs'] })
  const { ret } = await capture(() => computeIdentity({ root: tmp }))
  const s = ret.structured
  expect(same(s.typeScale.map((t) => [t.name, t.px]), [['body', 16]]), `[theme] an em fontSize is not a type step; the rem one is (got ${JSON.stringify(s.typeScale)})`)
  expect(same(s.spacing.scale, [8]), `[theme] an em spacing value is not a scale step; the rem one is (got ${JSON.stringify(s.spacing.scale)})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

// 6. A legacy identity: entries an earlier version derived from em values.
{
  const tmp = mkProject({ ...BASE, 'ui/a.css': '.a { padding: 0.4em 12px; margin-left: -0.04em; font-size: 1.2em; border-radius: 0.3em }\n:root { --gap-x: 1.5em }\n', 'ui/D.tsx': 'export const D = () => <div className="text-[1.3em]" />\n' }, { tokenSources: ['ui/a.css'] })
  await capture(() => runStart({ root: tmp }))
  const file = path.join(tmp, '.dna/identity.yaml')
  const fresh = fs.readFileSync(file, 'utf8')
  expect(same(keysOf(fresh, 'spacingObserved'), ['spacing-8', 'spacing-12']) && same(keysOf(fresh, 'type'), ['step-16']) && same(keysOf(fresh, 'radius'), ['radius-8']) && !/^ {2}(declaredScale|fontSizeObserved):/m.test(fresh), '[legacy] setup: the fresh identity holds no em-derived entry')
  const entry = (name, value, note) => `    ${name}: { value: "${value}", from: code, at: 2026-01-01 }${note ? `   # ${note}` : ''}\n`
  const legacy = fresh
    .replace(/^(    step-16: .*\n)/m, (m) => m + entry('step-19.2', '19.2', 'seen once — REVIEW: delete if outlier, keep if real step'))
    .replace(/^(  spacingObserved:.*\n)/m, (m) => m + entry('spacing-0.64', '0.64', 'optical nudge · seen once — REVIEW: delete if outlier, keep if real step') + entry('spacing-6.4', '6.4', 'seen once — REVIEW: delete if outlier, keep if real step'))
    .replace(/^(  radius:.*\n)/m, (m) => `  fontSizeObserved:\n${entry('js-fontSize-20.8', '20.8', 'seen once — REVIEW: delete if outlier, keep if real step')}  declaredScale:\n${entry('gap-x', '1.5em', '24px')}${m}${entry('radius-4.8', '4.8', 'seen once — REVIEW: delete if outlier, keep if real step')}`)
  expect(['step-19.2', 'spacing-0.64', 'spacing-6.4', 'js-fontSize-20.8', 'gap-x', 'radius-4.8'].every((k) => legacy.includes(`    ${k}: `)), '[legacy] setup: six em-derived entries are written, as an earlier version wrote them')
  fs.writeFileSync(file, legacy)

  expect(same(readIdentity(tmp).declaredScale, []) && same(readIdentity(tmp).spacingObserved, [0.64, 6.4, 8, 12]), `[legacy] an em declaredScale entry is not read as a 24px step; the numeric entries are read as they were (got ${JSON.stringify([readIdentity(tmp).declaredScale, readIdentity(tmp).spacingObserved])})`)
  const before = await audit(tmp)
  expect(before.every((l) => / ghost-tokens /.test(l)) && fs.readFileSync(file, 'utf8') === legacy, `[legacy] the identity loads; dna check reports no em finding and leaves the file as it is (got ${JSON.stringify(before)})`)

  const { out } = await capture(() => runStart({ root: tmp, force: true }))
  const after = fs.readFileSync(file, 'utf8')
  const dropped = ['step-19.2: 19.2', 'spacing-0.64: 0.64', 'spacing-6.4: 6.4', 'js-fontSize-20.8: 20.8', 'gap-x: 1.5em', 'radius-4.8: 4.8'].filter((d) => out.split('\n').some((l) => l.trim().startsWith(`- ${d} `)))
  expect(dropped.length === 6, `[legacy] --force names each dropped entry in the diff (got ${JSON.stringify(dropped)})`)
  expect(after.replace(/at: [\d-]+/g, 'at: D') === fresh.replace(/at: [\d-]+/g, 'at: D'), '[legacy] ...and the identity is the fresh one again')
  const line = (d) => out.split('\n').find((l) => l.trim().startsWith(`- ${d} `)) ?? ''
  expect(/\(had a hand-written note: "optical nudge"\)/.test(line('spacing-0.64: 0.64')), `[legacy] a hand-written note on a dropped entry is named (got ${line('spacing-0.64: 0.64').trim()})`)
  expect(!/hand-written/.test(line('gap-x: 1.5em')) && !/hand-written/.test(line('spacing-6.4: 6.4')), `[legacy] the old "# 24px" readout of an em declaredScale entry is not called hand-written (got ${line('gap-x: 1.5em').trim()})`)
  await capture(() => runStart({ root: tmp, force: true }))
  expect(fs.readFileSync(file, 'utf8') === after, '[legacy] a second --force leaves the file byte-identical')

  // a real hand note on the em declaredScale entry is still named
  fs.writeFileSync(file, legacy.replace('# 24px', '# 24px · the wide gutter'))
  const again = await capture(() => runStart({ root: tmp, force: true }))
  const gapLine = again.out.split('\n').find((l) => l.trim().startsWith('- gap-x: 1.5em ')) ?? ''
  expect(/\(had a hand-written note: "the wide gutter"\)/.test(gapLine), `[legacy] a hand-written note beside that readout is named, alone (got ${gapLine.trim()})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

// 7. dna resolve.
{
  const tmp = mkProject({ ...BASE })
  await capture(() => runStart({ root: tmp }))
  const em = await runResolve({ root: tmp, value: '0.5em' })
  const rem = await runResolve({ root: tmp, value: '0.5rem' })
  expect(em.status === 'invalid' && rem.status === 'resolved' && rem.normalized === '8px', `[resolve] 0.5em is not a recognizable value; 0.5rem resolves as 8px (got ${em.status} / ${rem.status} ${rem.normalized})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

console.log(failures ? `\n✗ em-not-px: ${failures} failure(s)\n` : '\n✓ em-not-px: all checks passed\n')
process.exit(failures ? 1 : 0)
