#!/usr/bin/env node
/**
 * Issue #456 — oklch(), oklab(), lch(), lab(), hwb(), color(srgb …) and color(display-p3 …)
 * are converted to CIE XYZ (D65) FOR COMPARISON ONLY, so near matches (#367) and declared-
 * pair contrast (#285) work for them. Stored, printed and exact-match values never change.
 *
 *   1. Reference values: the CSS Color 4 spec's own worked examples (§2, §7, §8, §10.9,
 *      §11.1), each with the tolerance stated where it is checked. The spec prints its
 *      examples rounded (2–5 significant digits), so "the same colour" is checked as
 *      ΔE2000 ≤ 0.5 between the spellings (well under the 2.0 a hint uses), XYZ within
 *      0.0005, and an sRGB channel within 0.5 of the 8-bit value.
 *   2. Component reading: percentages by the spec's reference ranges, L and C clamping,
 *      hue units, alpha.
 *   3. Not compared, each with its reason: `none`, relative colour syntax, color-mix(),
 *      light-dark(), color() spaces other than srgb / display-p3, commas, a bad component.
 *   4. An all-oklch shadcn-style palette: `dna resolve` near matches, the
 *      color-family-allowlist hint in `dna check`, and declared-pair contrast in doctor.
 *   5. Out of sRGB gamut: ΔE and luminance from XYZ; compositing that needs sRGB is named
 *      "out of sRGB gamut" and not checked.
 *   6. Stored values: the identity keeps the oklch() strings, no hex is written, and an
 *      oklch() token is still not an exact match for its hex twin.
 * (The 34 Sharma CIEDE2000 pairs stay pinned in test/near-match.test.mjs.)
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { convertForComparison, xyzToLab } from '../core/color-space.mjs'
import { parseConvertible, readContrast } from '../core/contrast.mjs'
import { deltaE2000, srgbToLab } from '../core/near-match.mjs'
import { parseIdentityText } from '../core/identity.mjs'
import { runResolve, formatResolve, runLint, runDoctor, formatDoctor } from '../core/index.mjs'
import { runStart } from '../core/start.mjs'
import { setEngine } from '../core/engine.mjs'
// #694: learned is the default engine now; this test is about the old engine's behaviour, so it pins it
setEngine('old')

let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
const J = JSON.stringify
const w = (root, f, c) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), c) }
async function quiet(fn) {
  const orig = console.log
  let out = ''
  console.log = (...a) => { out += a.join(' ') + '\n' }
  try { return { ret: await fn(), out } } finally { console.log = orig }
}
console.log('\ncolor-compare (issue #456) — CSS Color 4 forms converted to XYZ for comparison only')

/** Lab (D65) of any value dna compares, by the path near matching takes. */
const lab = (v) => { const c = parseConvertible(v); return c.why ? null : c.xyz ? xyzToLab(c.xyz) : srgbToLab(c.rgb) }
const dE = (a, b) => { const x = lab(a), y = lab(b); return x && y ? deltaE2000(x, y) : Infinity } // not compared: never "near"
const hexRgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16))

// ── 1. CSS Color 4 reference values ──────────────────────────────────────────────────
{
  // §10.9: "#7654CD = rgb(46.27% 32.94% 80.39%) = lab(44.36% 36.05 -58.99) = color(xyz-d65 0.21661 0.14602 0.59452)"
  const c = convertForComparison('lab(44.36% 36.05 -58.99)')
  const want = [0.21661, 0.14602, 0.59452]
  expect(c.xyz.every((v, i) => Math.abs(v - want[i]) <= 0.0005), `[spec §10.9] lab(44.36% 36.05 -58.99) → XYZ D65 ${J(want)} within 0.0005 (D50 Lab, Bradford to D65) (got ${J(c.xyz)})`)
  expect(c.rgb.every((v, i) => Math.abs(v - hexRgb('#7654cd')[i]) <= 0.5) && c.outOfGamut === false, `[spec §10.9] ...which is #7654CD, each channel within 0.5 (got ${J(c.rgb)})`)
  // §10.9: white is color(xyz-d65 0.9505 1 1.089)
  const white = convertForComparison('oklch(1 0 0)')
  expect([0.9505, 1, 1.089].every((v, i) => Math.abs(white.xyz[i] - v) <= 0.0005) && J(xyzToLab(white.xyz).map((v) => +v.toFixed(6) || 0)) === J([100, 0, 0]), `[spec §10.9] oklch(1 0 0) is the D65 white, Lab (100, 0, 0) (got ${J(white.xyz)})`)
  expect(dE('oklch(1 0 0)', '#ffffff') < 0.01 && dE('lab(100 0 0)', '#ffffff') < 0.01, '[white] oklch(1 0 0) and lab(100 0 0) are ΔE < 0.01 from #ffffff')

  // §11.1: "all the same color" — in gamut
  const same = ['oklch(65% 0.15 270)', 'lab(57.9% 11.4 -53.7)', 'color(display-p3 0.445 0.529 0.891)', '#6c88ea']
  const worst = Math.max(...same.flatMap((a) => same.map((b) => dE(a, b))))
  expect(worst <= 0.5, `[spec §11.1] oklch(65% 0.15 270), lab(57.9% 11.4 -53.7), color(display-p3 0.445 0.529 0.891) and #6c88ea are one colour: every pair ΔE ≤ 0.5 (worst ${worst.toFixed(3)})`)
  expect(same.slice(0, 3).every((v) => convertForComparison(v).outOfGamut === false), '[spec §11.1] ...and each is inside sRGB')

  // §11.1: the same colour, outside sRGB
  const out = ['oklch(65% 0.25 270)', 'lab(56.03% 32.3 -88.58)', 'color(display-p3 0.3731 0.4673 1.105)', 'color(srgb 0.3475 0.4707 1.146)']
  const ow = Math.max(...out.flatMap((a) => out.map((b) => dE(a, b))))
  expect(ow <= 0.5, `[spec §11.1] the out-of-gamut example is one colour in all four spellings, ΔE ≤ 0.5 (worst ${ow.toFixed(3)})`)
  expect(out.every((v) => { const c = convertForComparison(v); return c.outOfGamut === true && !('rgb' in c) && c.xyz }), '[gamut] each is out of sRGB gamut: XYZ, and no sRGB value at all (never a clipped one)')

  // §2: the leaf colour
  expect(dE('lch(51.2345% 21.2 130)', 'lab(51.2345% -13.6271 16.2401)') <= 0.01, '[spec §2] lch(51.2345% 21.2 130) is lab(51.2345% -13.6271 16.2401), ΔE ≤ 0.01')
  const leaf = ['lab(51.2345% -13.6271 16.2401)', 'color(srgb 0.41587 0.503670 0.36664)', 'color(display-p3 0.43313 0.50108 0.37950)']
  const lw = Math.max(...leaf.flatMap((a) => leaf.map((b) => dE(a, b))))
  expect(lw <= 0.1, `[spec §2] ...and color(sRGB 0.41587 0.503670 0.36664) and color(display-p3 0.43313 0.50108 0.37950), ΔE ≤ 0.1 (worst ${lw.toFixed(3)})`)

  // §7: hsl blue and yellow, in OkLCh
  expect(dE('oklch(0.452 0.313 264.1)', '#0000ff') <= 0.5 && dE('oklch(0.968 0.211 109.8)', '#ffff00') <= 0.5, `[spec §7] oklch(0.452 0.313 264.1) is blue and oklch(0.968 0.211 109.8) yellow, ΔE ≤ 0.5 (got ${dE('oklch(0.452 0.313 264.1)', '#0000ff').toFixed(3)}, ${dE('oklch(0.968 0.211 109.8)', '#ffff00').toFixed(3)})`)

  // §8: hwb is exact sRGB
  const h = convertForComparison('hwb(150 20% 10%)')
  expect(J(h.rgb.map((v) => +(v / 2.55).toFixed(6))) === J([20, 90, 55]) && !('xyz' in h), `[spec §8] hwb(150 20% 10%) is rgb(20% 90% 55%) exactly, on the sRGB path (got ${J(h)})`)
  const g = convertForComparison('hwb(45 40% 80%)')
  expect(g.rgb.every((v) => Math.abs(v / 255 - 1 / 3) < 1e-12), `[spec §8] hwb(45 40% 80%) is the grey 40 / (40 + 80) = 33.33% (got ${J(g.rgb)})`)
  expect(dE('hwb(0 0% 0%)', '#ff0000') === 0 && dE('color(srgb 1 0 0)', '#ff0000') === 0, '[sRGB] hwb(0 0% 0%) and color(srgb 1 0 0) are ΔE 0 from #ff0000: measured exactly as a hex is')

  // the README's twin example: a hex and its oklch() written to three decimals are near, not ΔE 0
  const twin = dE('#fb2c36', 'oklch(0.637 0.237 25.331)')
  expect(twin > 0.1 && twin < 0.2 && (Math.round(twin * 10) / 10).toFixed(1) === '0.1', `[README] #fb2c36 is ΔE 0.15 from oklch(0.637 0.237 25.331), printed 0.1 (got ${twin})`)

  // a dark Lab colour: L below κε (8), and f0³ / f2³ below ε — the linear branches of Lab → XYZ, and κ itself
  const dark = convertForComparison('lab(5 2 -3)')
  const darkWant = [18.56, 15.81, 21.59]
  expect(dark.rgb && dark.rgb.every((v, i) => Math.abs(v - darkWant[i]) <= 0.01), `[Lab] lab(5 2 -3) → rgb (18.56, 15.81, 21.59) within 0.01: the dark range of CIE Lab (got ${J(dark.rgb)})`)
  // ...and its XYZ pinned to 1e-8, so κ = 24389/27 exactly (not the rounded 903 or 903.3): in this
  // range the D50 Y is L / κ, and a κ off by 0.03% moves the XYZ by about 2e-6. Computed with the CSS Color 4 formulas
  // (the rgb above checks them independently to 0.01).
  const darkXyz = [0.005834863199177208, 0.005554672690971954, 0.008148800020361138]
  expect(dark.xyz.every((v, i) => Math.abs(v - darkXyz[i]) <= 1e-8), `[Lab] lab(5 2 -3) → XYZ D65 ${J(darkXyz)} within 1e-8 (got ${J(dark.xyz)})`)

  // the sRGB transfer function is sign-preserving: -0.1 linearises to -((0.1 + 0.055) / 1.055)^2.4, not -0.1 / 12.92
  const signed = convertForComparison('color(srgb 1.1 -0.1 0.5)')
  const signedWant = [0.5475533376, 0.2725455516, 0.2262820844]
  expect(signed.outOfGamut && signed.xyz.every((v, i) => Math.abs(v - signedWant[i]) <= 1e-6), `[sRGB] color(srgb 1.1 -0.1 0.5) → XYZ ${J(signedWant)} within 1e-6, out of gamut (got ${J(signed.xyz)})`)

  // display-p3 red is the first column of the CSS Color 4 P3 → XYZ D65 matrix
  const p3 = convertForComparison('color(display-p3 1 0 0)')
  const p3Want = [0.4865709486, 0.2289745641, 0]
  expect(p3.outOfGamut && p3.xyz.every((v, i) => Math.abs(v - p3Want[i]) <= 1e-6), `[P3] color(display-p3 1 0 0) → XYZ ${J(p3Want)} within 1e-6, outside sRGB (got ${J(p3.xyz)})`)

  // the gamut edge: half an 8-bit step past 1 (1 + 0.5/255 = 1.00196…) is still in, just past it is out
  const inside = convertForComparison('color(srgb 1.0019 0.5 0.5)'), outside = convertForComparison('color(srgb 1.0021 0.5 0.5)')
  expect(inside.outOfGamut === false && inside.rgb && outside.outOfGamut === true && !('rgb' in outside), `[gamut] color(srgb 1.0019 …) is inside sRGB (within half an 8-bit step), color(srgb 1.0021 …) is out (got ${J([inside.outOfGamut, outside.outOfGamut])})`)
}

// ── 2. reading the components ────────────────────────────────────────────────────────
{
  const eq = (a, b) => J(convertForComparison(a)) === J(convertForComparison(b))
  expect(eq('oklch(100% 0 0)', 'oklch(1 0 0)') && eq('oklab(50% 100% -50%)', 'oklab(0.5 0.4 -0.2)'), '[%] oklab/oklch: L 100% = 1, a/b 100% = 0.4')
  expect(eq('oklch(50% 50% 120)', 'oklch(0.5 0.2 120)'), '[%] oklch: C 100% = 0.4')
  expect(eq('lab(50% 100% -100%)', 'lab(50 125 -125)') && eq('lch(50% 100% 30)', 'lch(50 150 30)'), '[%] lab: a/b 100% = 125; lch: C 100% = 150')
  expect(eq('oklch(1.4 0 0)', 'oklch(1 0 0)') && eq('lab(120 0 0)', 'lab(100 0 0)') && eq('oklch(-0.2 0 0)', 'oklch(0 0 0)'), '[clamp] L is clamped to its range at parse time')
  expect(eq('lch(50 -10 30)', 'lch(50 0 30)') && eq('oklch(0.5 -0.1 30)', 'oklch(0.5 0 30)'), '[clamp] a negative chroma is 0')
  expect(eq('oklch(0.6 0.1 0.5turn)', 'oklch(0.6 0.1 180)') && eq('oklch(0.6 0.1 200grad)', 'oklch(0.6 0.1 180deg)') && dE('oklch(0.6 0.1 3.14159265rad)', 'oklch(0.6 0.1 180)') < 1e-6, '[hue] a number is degrees; deg, grad, rad and turn read as angles')
  expect(convertForComparison('oklch(0.6 0.1 180 / 50%)').alpha === 0.5 && convertForComparison('lab(50 0 0 / .25)').alpha === 0.25 && convertForComparison('oklch(0.6 0.1 180 / 2)').alpha === 1, '[alpha] a number or a percentage, clamped to 0–1')
}

// ── 3. not compared, with the reason ─────────────────────────────────────────────────
{
  const why = (v) => parseConvertible(v).why
  const cases = [
    ['oklch(none 0.1 250)', 'oklch() has a "none" channel (a missing component), which dna does not compare'],
    ['lab(50 20 30 / none)', 'lab() has a "none" channel (a missing component), which dna does not compare'],
    ['oklch(from #123456 l c h)', 'oklch() is relative colour syntax — a colour computed from another one, which dna does not compare'],
    ['color(rec2020 0.5 0.5 0.5)', 'color(rec2020 …) is in a colour space dna does not convert (it converts color(srgb …) and color(display-p3 …))'],
    ['color(xyz-d65 0.2 0.3 0.4)', 'color(xyz-d65 …) is in a colour space dna does not convert (it converts color(srgb …) and color(display-p3 …))'],
    ['color(--brand 0.5)', 'color(--brand …) is in a colour space dna does not convert (it converts color(srgb …) and color(display-p3 …))'],
    ['oklch(0.5, 0.1, 250)', 'oklch() is written with commas, which oklch() does not take — not a form dna converts'],
    ['oklch(50% 0.1 25%)', 'oklch() is written as a colour, but not in a form dna converts'],
    ['hwb(0 120% 0%)', 'hwb() has a whiteness or blackness outside 0–100%, which dna does not compare'],
    ['oklch(0.1 0.4 0)', 'oklch() is outside the colours anyone sees (its luminance is below 0), so dna does not compare it'],
    ['color-mix(in oklch, red, blue)', 'color-mix() is not a colour value dna reads'],
    ['light-dark(#fff, #000)', 'light-dark() is not a colour value dna reads'],
  ]
  const bad = cases.filter(([v, want]) => why(v) !== want).map(([v]) => `${v} → ${J(why(v))}`)
  expect(bad.length === 0, `[not compared] each named with its reason (none, relative, other color() spaces, commas, a bad component, color-mix(), light-dark())${bad.length ? ` — ${bad.join('; ')}` : ''}`)
  expect(cases.every(([v]) => !('xyz' in parseConvertible(v)) && !('rgb' in parseConvertible(v))), '[not compared] ...and none carries a value to measure')
}

// ── 4–6. an all-oklch shadcn-style palette ───────────────────────────────────────────
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-color-compare-'))
w(root, 'ds-lint.config.json', J({ includePaths: ['ui'], tokenSources: ['ui/tokens.css'] }))
w(root, 'ui/tokens.css', [':root {',
  '  --background: oklch(1 0 0);',
  '  --foreground: oklch(0.145 0 0);',
  '  --primary: oklch(0.205 0 0);',
  '  --primary-foreground: oklch(0.985 0 0);',
  '  --muted-foreground: oklch(0.556 0 0);',
  '  --destructive: oklch(0.577 0.245 27.325);',
  '  --chart-2: oklch(0.6 0.118 184.704);',
  '  --overlay: oklch(0 0 0 / 50%);',
  '  --vivid: oklch(0.7 0.35 150);',
  '  --gapped: oklch(none 0.1 250);',
  '}', ''].join('\n'))
w(root, 'ui/a.css', '.a { color: oklch(0.15 0 0); border-color: oklch(0.58 0.24 27); background: oklch(0.3 0.2 300); }\n')
w(root, 'ui/B.tsx', 'export const B = () => <div className="bg-[oklch(0.6_0.12_185)]" />\n')
await quiet(() => runStart({ root, force: true }))
const idPath = path.join(root, '.dna/identity.yaml')
const before = fs.readFileSync(idPath, 'utf8')
fs.writeFileSync(idPath, `${before}pairs:\n  - { fg: foreground, bg: background, use: text }\n  - { fg: muted-foreground, bg: background, use: text }\n  - { fg: primary-foreground, bg: primary, use: text }\n  - { fg: overlay, bg: background, use: ui }\n  - { fg: vivid, bg: background, use: ui }\n  - { fg: overlay, bg: vivid, use: ui }\n  - { fg: gapped, bg: background, use: text }\n`)

// 6. stored values never change
{
  const id = parseIdentityText(fs.readFileSync(idPath, 'utf8'))
  expect(id.palette.background.value === 'oklch(1 0 0)' && id.palette.destructive.value === 'oklch(0.577 0.245 27.325)' && id.palette.vivid.value === 'oklch(0.7 0.35 150)', `[stored] the identity keeps each oklch() value as written (got ${J(Object.fromEntries(Object.entries(id.palette).map(([k, v]) => [k, v.value])))})`)
  expect(!/value: "#/.test(before), '[stored] no hex is written for any of them')
  const r = await runResolve({ root, value: '#ffffff' })
  expect(r.status === 'not-a-token' && r.matches.length === 0, `[exact] #ffffff is still not a token beside background: oklch(1 0 0) — no cross-space equality (got ${r.status})`)
  const e = await runResolve({ root, value: 'oklch(1 0 0)' })
  expect(e.status === 'resolved' && J(e.matches) === J([{ axis: 'color', token: 'background', value: 'oklch(1 0 0)' }]) && !('near' in e), `[exact] oklch(1 0 0) resolves exactly, as before (got ${J(e)})`)
}

// 4. resolve near matches
{
  const r = await runResolve({ root, value: '#ffffff' })
  const c = r.near.color
  expect(c.compared && c.comparedCount === 8 && J(c.matches.map((m) => [m.token, m.deltaE, m.value])) === J([['background', 0, 'oklch(1 0 0)'], ['primary-foreground', 1, 'oklch(0.985 0 0)']]), `[resolve] #ffffff → background ΔE 0.0 and primary-foreground, by their own oklch() values (got ${J(c.matches.map((m) => [m.token, m.deltaE, m.value]))})`)
  expect(J(c.notCompared) === J([{ token: 'gapped', value: 'oklch(none 0.1 250)', reason: 'oklch() has a "none" channel (a missing component), which dna does not compare' }, { token: 'overlay', value: 'oklch(0 0 0 / 50%)', reason: 'has alpha' }]), `[resolve] what is not compared is named with its reason (got ${J(c.notCompared)})`)
  const text = formatResolve(r).split('\n').filter((l) => !/^  (closest |prefer a token above|nothing close in the identity)|^    dna allow /.test(l)).join('\n') // #666: asserted in test/spec-value-path.test.mjs
  expect(text.includes('    background  ΔE 0.0  (oklch(1 0 0)) — declared as the background of foreground (text), 19.') && !/#[0-9a-f]{6}/.test(text.replace("'#ffffff'", '')), `[resolve] printed with the token's own value and its declared roles; no hex invented (got ${text})`)
  const q = await runResolve({ root, value: 'oklch(0.58 0.24 27)' })
  expect(J(q.near?.color?.matches?.map((m) => [m.token, m.deltaE])) === J([['destructive', 1.3]]), `[resolve] an oklch() query is compared too (got ${J(q.near.color)})`)
  // two colours outside sRGB: the ΔE is the one between their XYZ, never between clipped sRGB values
  const g = await runResolve({ root, value: 'oklch(0.7 0.34 150)' })
  const xd = Math.round(deltaE2000(xyzToLab(convertForComparison('oklch(0.7 0.34 150)').xyz), xyzToLab(convertForComparison('oklch(0.7 0.35 150)').xyz)) * 10) / 10
  expect(convertForComparison('oklch(0.7 0.34 150)').outOfGamut && J(g.near?.color?.matches?.map((m) => [m.token, m.deltaE])) === J([['vivid', xd]]) && xd > 0.5, `[gamut] oklch(0.7 0.34 150) → vivid at ΔE ${xd}, measured from XYZ (got ${J(g.near?.color?.matches)})`)
}

// 4. the color-family-allowlist hint
{
  const { ret } = await quiet(() => runLint({ root, audit: true }))
  const all = [...ret.errors, ...ret.warnings]
  const f = (v) => all.find((x) => x.rule === 'color-family-allowlist' && x.value === v)
  expect(f('color: oklch(0.15 0 0)')?.nearMatch === 'nearest token: foreground, ΔE 0.2', `[check] an oklch() literal names the oklch() token it is near (got ${J(f('color: oklch(0.15 0 0)'))})`)
  expect(f('border-color: oklch(0.58 0.24 27)')?.nearMatch === 'nearest token: destructive, ΔE 1.3' && f('bg-[oklch(0.6_0.12_185)]')?.nearMatch === 'nearest token: chart-2, ΔE 0.3', '[check] ...in a declaration and in an arbitrary class')
  const far = f('background: oklch(0.3 0.2 300)')
  expect(far && !('nearMatch' in far) && ret.errors.includes(far), '[check] nothing near → the finding as it was, still an error')
}

// 4–5. declared-pair contrast
{
  const c = readContrast(parseIdentityText(fs.readFileSync(idPath, 'utf8')))
  const by = Object.fromEntries(c.pairs.map((p) => [`${p.fg}/${p.bg}`, p]))
  const Y = (v) => convertForComparison(v).xyz[1]
  const want = (Y('oklch(1 0 0)') + 0.05) / (Y('oklch(0.145 0 0)') + 0.05)
  expect(by['foreground/background'].status === 'pass' && by['foreground/background'].ratio === want, `[contrast] foreground on background is measured from XYZ Y: ${want} (got ${J(by['foreground/background'])})`)
  expect(by['muted-foreground/background'].status === 'pass' && by['primary-foreground/primary'].status === 'pass', '[contrast] the shadcn pairs are measured')
  const lin = (v) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4 }
  const ov = by['overlay/background']
  expect(ov.composited && ov.status === 'pass' && Math.abs(ov.ratio - 1.05 / (lin(127.5) + 0.05)) < 1e-6, `[contrast] a translucent oklch() foreground over an in-gamut background is composited in sRGB (got ${J(ov)})`)
  const v = by['vivid/background']
  expect(convertForComparison('oklch(0.7 0.35 150)').outOfGamut && v.status === 'fail' && v.ratio === (Y('oklch(1 0 0)') + 0.05) / (Y('oklch(0.7 0.35 150)') + 0.05), `[gamut] an opaque out-of-gamut colour is measured from its XYZ Y, never clipped (got ${J(v)})`)
  const o = by['overlay/vivid']
  expect(o.status === 'not-checked' && o.why === 'bg "vivid" (oklch(0.7 0.35 150)) is out of sRGB gamut, and a translucent foreground is composited in sRGB — the colour shown is not known', `[gamut] compositing over an out-of-gamut colour needs an sRGB value: named "out of sRGB gamut", not checked (got ${J(o.why)})`)
  expect(by['gapped/background'].status === 'not-checked' && /"none" channel/.test(by['gapped/background'].why), '[contrast] a none channel is not checked, with its reason')
  const { ret: doc } = await quiet(() => runDoctor({ root }))
  const d = doc.checks.find((x) => x.id === 'contrast')
  const text = formatDoctor(doc)
  expect(J(d.contrast.counts) === J({ total: 7, pass: 4, fail: 1, 'not-checked': 2 }) && text.includes('vivid on background (ui): oklch(0.7 0.35 150) on oklch(1 0 0) is 2.34:1, needs 3:1'), `[doctor] the contrast check counts and prints them, values as written (got ${J(d.contrast.counts)})`)
}

fs.rmSync(root, { recursive: true, force: true })
console.log(failures ? `\n✗ color-compare: ${failures} failure(s)\n` : '\n✓ color-compare: all checks passed\n')
process.exit(failures ? 1 : 0)
