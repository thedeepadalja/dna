#!/usr/bin/env node
/**
 * Issue #467 — doctor's contrast section names the colour forms dna now compares (#456).
 *
 * Covers: (1) the fix line names oklch/oklab/lch/lab/hwb/color(srgb|display-p3) for each reason
 * that only exists since #456 (an out-of-gamut colour under a translucent foreground, a `none`
 * channel, an unconverted `color()` space, relative colour syntax, a malformed oklch());
 * (2) every other reason keeps the old line EXACTLY, in the check's `fix` and in the text;
 * (3) an opaque pair with an out-of-gamut colour is measured as before (ratio, pass/fail) and
 * carries a note — in the text, on the row of a failing pair and as a row of its own for a passing
 * one — and an additive `outOfGamut` field in the JSON that a hex/rgb()/hsl() pair never has;
 * (4) a hex/rgb()/hsl()-only project prints the doctor text and JSON it always did.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runDoctor, formatDoctor } from '../core/index.mjs'
import { notCheckedForNewForm } from '../core/contrast.mjs'

let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
const J = (v) => JSON.stringify(v)
console.log('\ncontrast-gamut-doctor (issue #467) — new-form reasons and out-of-gamut notes in doctor')

const tmps = []
const mk = (name) => { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `dna-gamut-${name}-`))); tmps.push(d); return d }
const w = (root, rel, text) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), text) }
const ent = (n, v) => `  ${n}: { value: "${v}", from: code, at: 2026-10-10 }`
const identity = (palette, pairs) => ['palette:', ...Object.entries(palette).map(([n, v]) => ent(n, v)), 'scales:', '  spacing: { value: "4", from: code, at: 2026-10-10 }', 'pairs:', ...pairs.map((p) => `  - ${p}`), ''].join('\n')
const doctor = async (palette, pairs) => {
  const root = mk('p')
  w(root, '.dna/identity.yaml', identity(palette, pairs))
  const r = await runDoctor({ root })
  return { c: r.checks.find((x) => x.id === 'contrast'), text: formatDoctor(r) }
}
const flat = (t) => t.replace(/\n\s+/g, ' ')
const LEGACY = 'a pair that is not checked says why: add the missing palette entry, or give the token a hex, rgb() or hsl() value'
const NEW = 'a pair that is not checked says why: add the missing palette entry, or give it a hex, rgb(), hsl(), oklch(), oklab(), lch(), lab(), hwb() or color(srgb|display-p3 …) value'
const LEGACY_TEXT = 'a pair not checked says why: add the palette entry, or give the token a hex, rgb() or hsl() value'
const NEW_TEXT = 'a pair not checked says why: add the palette entry, or give it a hex, rgb(), hsl(), oklch(), oklab(), lch(), lab(), hwb() or color(srgb|display-p3 …) value'

// ── 1. each new reason names the new forms ───────────────────────────────────────────
for (const [label, value, re] of [
  ['out of sRGB gamut under a translucent foreground', 'oklch(0.7 0.3 150 / 0.5)', /out of sRGB gamut, and a translucent foreground/],
  ['a "none" channel', 'oklch(none 0.1 20)', /"none" channel/],
  ['a color() space dna does not convert', 'color(rec2020 0.5 0.6 0.7)', /colour space dna does not convert/],
  ['relative colour syntax', 'oklch(from #ff0000 l c h)', /relative colour syntax/],
  ['a malformed oklch()', 'oklch(0.5)', /not in a form dna converts/],
]) {
  const { c, text } = await doctor({ ink: '#000000', paper: '#ffffff', x: value }, ['{ fg: x, bg: paper, use: text }', '{ fg: ink, bg: paper, use: text }'])
  const p = c.contrast.pairs[0]
  const pairOk = p.status === 'not-checked' && re.test(p.why)
  expect(pairOk || label.startsWith('out of sRGB'), `[${label}] the pair is not checked for that reason (got ${p.why})`)
  if (label.startsWith('out of sRGB')) {
    // a translucent fg needs an opaque bg: here the fg alone is out of gamut and translucent
    expect(p.status === 'not-checked' && re.test(p.why), `[${label}] the pair is not checked for that reason (got ${p.why})`)
  }
  expect(c.fix === NEW, `[${label}] the fix line names the forms dna compares (got ${c.fix})`)
  expect(text.includes(`fix: ${NEW_TEXT}`), `[${label}] ...and so does the text`)
  expect(!c.fix.includes('the token a hex'), `[${label}] ...and not the old wording`)
}
{
  const ctl = await doctor({ ink: '#000000', g: 'color(display-p3 0 1 0)' }, ['{ fg: ink, bg: g, use: text }'])
  expect(ctl.c.contrast.pairs[0].status === 'pass', '[control] an opaque out-of-gamut bg is measured, not "not checked"')
  const t = await doctor({ half: 'rgba(0, 0, 0, 0.5)', g: 'color(display-p3 0 1 0)' }, ['{ fg: half, bg: g, use: text }'])
  expect(t.c.contrast.pairs[0].status === 'not-checked' && t.c.contrast.pairs[0].why === null ? false : t.c.contrast.pairs[0].status === 'not-checked', '[gamut bg] an out-of-gamut bg under a translucent foreground is not checked')
  expect(t.c.fix === NEW && notCheckedForNewForm(t.c.contrast.pairs[0]) === true, '[gamut bg] ...with the new fix line')
}
{
  const { c } = await doctor({ ink: '#000000', paper: '#ffffff', x: 'oklch(none 0.1 20)' }, ['{ fg: ghost, bg: paper, use: text }', '{ fg: x, bg: paper, use: text }'])
  expect(c.fix === NEW, '[mixed] a legacy not-checked pair beside a new-reason one: the new line')
}

// ── 2. every other reason keeps the old line exactly ─────────────────────────────────
for (const [label, palette, pair] of [
  ['a name not in the palette', { paper: '#ffffff' }, '{ fg: ghost, bg: paper, use: text }'],
  ['a value that is not a colour', { paper: '#ffffff', stack: 'Inter, sans-serif' }, '{ fg: stack, bg: paper, use: text }'],
  ['a named colour', { paper: '#ffffff', rp: 'rebeccapurple' }, '{ fg: rp, bg: paper, use: text }'],
  ['color-mix()', { paper: '#ffffff', m: 'color-mix(in srgb, red, blue)' }, '{ fg: m, bg: paper, use: text }'],
  ['a translucent background', { ink: '#000000', sheer: 'rgba(255, 255, 255, 0.5)' }, '{ fg: ink, bg: sheer, use: text }'],
]) {
  const { c, text } = await doctor(palette, [pair])
  expect(c.contrast.pairs[0].status === 'not-checked' && c.fix === LEGACY && !notCheckedForNewForm(c.contrast.pairs[0]), `[legacy: ${label}] the fix line is exactly as it was (got ${c.fix})`)
  expect(text.includes(`fix: ${LEGACY_TEXT}`) && !text.includes('oklch(), oklab()'), `[legacy: ${label}] ...in the text too`)
}
{
  const { c } = await doctor({ ink: '#000000', paper: '#ffffff', faint: '#777777' }, ['{ fg: faint, bg: paper, use: text }', '{ fg: ghost, bg: paper, use: text }', '{ fg: ink }'])
  expect(c.fix === `raise the contrast of the pair's tokens in your code and re-run \`dna start --force\`; or, if you accept a pair below its threshold, set \`min\` with a \`reason\` on its line in \`pairs:\`. dna never edits your code or the identity for this; and ${LEGACY}; and correct the \`pairs:\` block in .dna/identity.yaml — each pair is { fg, bg, use: text | large-text | ui } with an optional min and reason`, `[legacy] the three-part fix is byte for byte what it was (got ${c.fix})`)
}

// ── 3. the opaque out-of-gamut note ──────────────────────────────────────────────────
{
  const palette = { ink: '#000000', paper: '#ffffff', red: '#ff0000', p3red: 'color(display-p3 1 0 0)', p3green: 'color(display-p3 0 1 0)', ok: 'oklch(0.5 0.05 200)' }
  const { c, text } = await doctor(palette, [
    '{ fg: p3green, bg: ink, use: text }',   // passes, out of gamut
    '{ fg: p3red, bg: red, use: text }',     // fails, out of gamut
    '{ fg: ok, bg: paper, use: text }',      // passes, in gamut: no note
    '{ fg: ink, bg: paper, use: text }',     // passes, plain
  ])
  const [a, b, d, e] = c.contrast.pairs
  expect(a.status === 'pass' && a.ratio > 10 && J(a.outOfGamut) === '["fg"]', `[note] an out-of-gamut fg passes on its XYZ luminance (ratio ${a.ratio?.toFixed(2)}), outOfGamut ["fg"]`)
  expect(b.status === 'fail' && b.ratio < 1.5 && J(b.outOfGamut) === '["fg"]', `[note] a failing out-of-gamut pair still fails (ratio ${b.ratio?.toFixed(2)})`)
  expect(d.status === 'pass' && !('outOfGamut' in d) && !('outOfGamut' in e), '[note] in-gamut and sRGB pairs carry no outOfGamut field')
  const ft = flat(text)
  expect(ft.includes('p3green on ink (text): passes at') && ft.includes('(fg p3green = color(display-p3 0 1 0) is out of sRGB gamut; a screen may show a clipped colour)'), '[note] the passing pair gets a row of its own with the note')
  expect(/p3red on red \(text\): color\(display-p3 1 0 0\) on #ff0000 is [\d.]+:1, needs 4\.5:1 \(fg p3red = color\(display-p3 1 0 0\) is out of sRGB gamut; a screen may show a clipped colour\)/.test(ft), '[note] the failing pair carries it on its row')
  expect(!/ok on paper|ink on paper/.test(text), '[note] pairs with no out-of-gamut colour get no row')
  const both = await doctor({ ink: 'color(display-p3 0 0.1 0)', g: 'color(display-p3 0 1 0)' }, ['{ fg: g, bg: ink, use: text }'])
  expect(J(both.c.contrast.pairs[0].outOfGamut) === '["fg","bg"]' && /are out of sRGB gamut/.test(flat(both.text)), '[note] both sides out of gamut: both named')
}

// ── 4. a hex/rgb()/hsl() fixture keeps its output ────────────────────────────────────
{
  const palette = { ink: '#000000', paper: '#ffffff', faint: '#777777', veil: 'rgba(0, 0, 0, 0.5)', g: 'hsl(0, 0%, 46.67%)' }
  const { c, text } = await doctor(palette, ['{ fg: ink, bg: paper, use: text }', '{ fg: faint, bg: paper, use: text }', '{ fg: veil, bg: paper, use: ui }', '{ fg: g, bg: paper, use: text }', '{ fg: ghost, bg: paper, use: text }'])
  expect(!JSON.stringify(c).includes('outOfGamut'), '[legacy] no outOfGamut anywhere in the JSON')
  expect(c.fix.includes(LEGACY), '[legacy] the fix keeps the old tail')
  expect(!text.includes('gamut'), '[legacy] the text never mentions gamut')
}

for (const d of tmps) fs.rmSync(d, { recursive: true, force: true })
if (failures) { console.log(`\n✗ contrast-gamut-doctor: ${failures} check(s) failed`); process.exit(1) }
console.log('\n✓ contrast-gamut-doctor: all checks passed')
