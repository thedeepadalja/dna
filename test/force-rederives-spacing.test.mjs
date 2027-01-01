#!/usr/bin/env node
/**
 * Issue #258 — `dna start --force` re-derives `scales.spacingScale` from a loaded theme.
 *
 * `buildModel` hands back the identity's own `scales.spacingScale` array as
 * `model.spacingScale` whenever an identity exists (that is how `dna check` sees the
 * scale). `dna start` used that same array as its starting spacing scale, so on `--force`
 * a changed `theme.spacing` was never read: 28px → 36px still printed
 * `spacing scale: [12, 28]` and `spacing: unchanged`. The spacing-axis analogue of #240.
 *
 * Covers:
 *   1. The issue's repro: `{ a: 12px, b: 28px }` → `b: 36px` gives `[12, 36]`, the diff
 *      names `+ scale-36` and `- scale-28`, and a second `--force` is a fixed point.
 *   2. Adopted values (`dna allow spacing`, with and without `--as`) survive verbatim and
 *      stay in the array — while the theme changes around them, when the theme comes to
 *      declare the same value, and when it stops again. `at` stays what it was, on the
 *      adopted entries and on the base grid entry.
 *   3. A config that does not load: #253's carry-forward, unchanged — the array is kept,
 *      flagged and counted, adopted values excluded from the count; once the config loads
 *      again the array follows it.
 *   4. No theme spacing scale: nothing changes. No array stays no array; an adopted-only
 *      array, and a hand-authored one (with no config, and under a loaded config that
 *      declares no `spacing`), are reproduced byte for byte.
 *   5. Where a theme scale IS declared it is the source of the whole array: a previous
 *      value neither the theme nor an adopted entry holds is removed, and named.
 *   6. `dna check` still enforces the identity's array (the fold-in): a changed theme
 *      changes nothing until `--force` rewrites the identity, and then the findings move
 *      with it. The base grid (`scales.spacing`) is untouched throughout.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { computeIdentity } from '../core/index.mjs'
import { setEngine } from '../core/engine.mjs'
// #694: learned is the default engine now; this test is about the old engine's behaviour, so it pins it
setEngine('old')

const DNA_BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'dna.mjs')
let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
console.log('\nforce-rederives-spacing (issue #258) — `dna start --force` re-derives scales.spacingScale from a loaded theme; adopted values survive')

const theme = (spacing) => `export default { theme: { extend: { ${spacing ? `spacing: ${JSON.stringify(spacing)}, ` : ''}colors: { brand: '#123456' } } } }\n`
const BROKEN = (spacing) => `import plugin from 'not-installed-plugin'\n` + theme(spacing)
const CSS = ':root { --ink: #111111; }\n.a { color: var(--ink); padding: 28px; }\n.b { margin: 36px; }\n'

function mktmp(name, { config = null, css = CSS, rules } = {}) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `dna-spacing-${name}-`)))
  fs.mkdirSync(path.join(tmp, 'styles'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'styles', 'app.css'), css)
  fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), JSON.stringify({ engine: 'old', includePaths: ['styles'], tokenSources: ['styles/app.css', 'tailwind.config.*'], ...(rules ? { rules } : {}) }))
  if (config != null) fs.writeFileSync(path.join(tmp, 'tailwind.config.mjs'), config)
  return tmp
}
const setTheme = (tmp, text) => fs.writeFileSync(path.join(tmp, 'tailwind.config.mjs'), text)
const dna = (tmp, ...args) => {
  const r = spawnSync(process.execPath, [DNA_BIN, ...args], { cwd: tmp, encoding: 'utf8' })
  return { out: r.stdout, err: r.stderr, code: r.status }
}
const idPath = (tmp) => path.join(tmp, '.dna/identity.yaml')
const identity = (tmp) => fs.readFileSync(idPath(tmp), 'utf8')
const arrayLine = (text) => text.split('\n').find((l) => l.startsWith('  spacingScale:')) ?? null
const gridLine = (text) => text.split('\n').find((l) => l.startsWith('  spacing: ')) ?? null
const adoptedLine = (text, name) => text.split('\n').find((l) => l.startsWith(`    ${name}: `)) ?? null
const edit = (tmp, fn) => fs.writeFileSync(idPath(tmp), fn(identity(tmp)))
async function quiet(fn) {
  const o = console.log, e = console.error
  console.log = () => {}; console.error = () => {}
  try { return await fn() } finally { console.log = o; console.error = e }
}

// ── 1. the issue's reproduction ─────────────────────────────────────────────────
{
  const tmp = mktmp('repro', { config: theme({ a: '12px', b: '28px' }) })
  dna(tmp, 'start')
  expect(arrayLine(identity(tmp)) === '  spacingScale: [12, 28]', `[repro] setup: the first start records the theme's two steps (got ${arrayLine(identity(tmp))})`)

  setTheme(tmp, theme({ a: '12px', b: '36px' }))
  const { out, code } = dna(tmp, 'start', '--force')
  expect(code === 0, '[repro] --force exits 0')
  expect(arrayLine(identity(tmp)) === '  spacingScale: [12, 36]', `[repro] the array follows the theme: [12, 36] (got ${arrayLine(identity(tmp))})`)
  expect(/spacing scale: \[12, 36\]/.test(out) && !/spacing scale: \[12, 28\]/.test(out), '[repro] the summary line prints [12, 36]')
  expect(/^ {4}spacing: 1 added, 1 removed, /m.test(out) && !/^ {4}spacing: unchanged$/m.test(out), `[repro] the diff reports the spacing axis as changed (got:\n${out})`)
  expect(/^ {6}\+ scale-36: 36$/m.test(out), '[repro] the diff names the added value: + scale-36: 36')
  expect(/^ {6}- scale-28: 28 — line \d+ on disk$/m.test(out), '[repro] the diff names the removed value: - scale-28: 28 (and, since #259, the line the array was on)')
  expect(!/carried forward/.test(out), '[repro] nothing is reported as carried forward — the config loaded')

  const draft = await quiet(() => computeIdentity({ root: tmp, force: true }))
  expect(JSON.stringify(draft.structured?.spacing?.scale) === '[12,36]' && !draft.carriedForward, '[repro] the structured draft (dna_start_preview) carries the same array, nothing carried')

  const again = dna(tmp, 'start', '--force')
  expect(/identity unchanged/.test(again.out), `[repro] a second --force is a fixed point (got:\n${again.out})`)

  // A step added and a step removed, no value in common with the change above.
  setTheme(tmp, theme({ a: '12px', c: '20px', d: '44px' }))
  const third = dna(tmp, 'start', '--force')
  expect(arrayLine(identity(tmp)) === '  spacingScale: [12, 20, 44]' && /\+ scale-20: 20/.test(third.out) && /\+ scale-44: 44/.test(third.out) && /- scale-36: 36/.test(third.out),
    `[repro] several steps added and one removed in one run are each named (got ${arrayLine(identity(tmp))})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── 2. adopted values survive; `at` is stable ───────────────────────────────────
{
  const tmp = mktmp('adopted', { config: theme({ a: '12px', b: '28px' }) })
  dna(tmp, 'start')
  dna(tmp, 'allow', '--everywhere', 'spacing', '20', '--as', 'gutter', '--why', 'card gutter')
  dna(tmp, 'allow', '--everywhere', 'spacing', '44', '--why', 'tap target')
  // Neither value is used in source, so the first --force after the adoption appends the
  // adopted-but-unobserved note to both entries. Settle that first: everything below is
  // then about the theme alone.
  dna(tmp, 'start', '--force')
  // Dates no run today could produce, so "kept" cannot be confused with "re-stamped".
  edit(tmp, (t) => t.replace(/^( {4}gutter: .*at: )\d{4}-\d{2}-\d{2}/m, '$12024-01-02').replace(/^( {4}step-44: .*at: )\d{4}-\d{2}-\d{2}/m, '$12024-03-04').replace(/^( {2}spacing: .*at: )\d{4}-\d{2}-\d{2}/m, '$12023-05-06'))
  const before = identity(tmp)
  expect(arrayLine(before) === '  spacingScale: [12, 20, 28, 44]', `[adopted] setup: theme steps and adopted values share the array (got ${arrayLine(before)})`)
  expect(/at: 2024-01-02/.test(adoptedLine(before, 'gutter')) && /at: 2024-03-04/.test(adoptedLine(before, 'step-44')) && /at: 2023-05-06/.test(gridLine(before)), '[adopted] setup: the three dates are in place')

  const same = dna(tmp, 'start', '--force')
  expect(identity(tmp) === before && /identity unchanged/.test(same.out), `[adopted] an unchanged theme reproduces the file byte for byte (got:\n${same.out})`)

  setTheme(tmp, theme({ a: '12px', b: '36px' }))
  const { out } = dna(tmp, 'start', '--force')
  const after = identity(tmp)
  expect(arrayLine(after) === '  spacingScale: [12, 20, 36, 44]', `[adopted] the theme step moves and the adopted values stay in the array (got ${arrayLine(after)})`)
  expect(adoptedLine(after, 'gutter') === adoptedLine(before, 'gutter'), `[adopted] the --as entry is verbatim, date included (got ${adoptedLine(after, 'gutter')})`)
  expect(adoptedLine(after, 'step-44') === adoptedLine(before, 'step-44'), `[adopted] the un-named entry is verbatim, date included (got ${adoptedLine(after, 'step-44')})`)
  expect(gridLine(after) === gridLine(before), `[at] the base grid entry is untouched, date included (got ${gridLine(after)})`)
  expect(/\+ scale-36: 36/.test(out) && /- scale-28: 28/.test(out) && !/[+-] scale-20\b/.test(out) && !/[+-] scale-44\b/.test(out) && !/[+-~] gutter\b/.test(out) && !/[+-~] step-44\b/.test(out),
    `[adopted] the diff names only the theme's change (got:\n${out})`)

  // The theme comes to declare a value an adopted entry already holds…
  setTheme(tmp, theme({ a: '12px', b: '36px', g: '20px' }))
  dna(tmp, 'start', '--force')
  const both = identity(tmp)
  const entryOf = (line) => line?.slice(0, line.indexOf('}') + 1)
  expect(arrayLine(both) === '  spacingScale: [12, 20, 36, 44]', `[adopted] a value both adopted and declared by the theme is listed once (got ${arrayLine(both)})`)
  // The declared scale now holds 20, so the entry is no longer "not seen by the scan":
  // the generated note goes, the recorded entry itself does not move.
  expect(entryOf(adoptedLine(both, 'gutter')) === entryOf(adoptedLine(before, 'gutter')) && !/not seen by the static scan/.test(adoptedLine(both, 'gutter')) && adoptedLine(both, 'step-44') === adoptedLine(before, 'step-44'),
    `[adopted] ...and its adopted entry is kept verbatim beside it (got ${adoptedLine(both, 'gutter')})`)
  // …and stops again: the adoption is what keeps it.
  setTheme(tmp, theme({ a: '12px' }))
  const dropped = dna(tmp, 'start', '--force')
  const last = identity(tmp)
  expect(arrayLine(last) === '  spacingScale: [12, 20, 44]' && /- scale-36: 36/.test(dropped.out) && !/- scale-20\b/.test(dropped.out),
    `[adopted] when the theme drops both, 36 goes and the adopted 20 stays (got ${arrayLine(last)})`)
  expect(adoptedLine(last, 'gutter') === adoptedLine(before, 'gutter') && adoptedLine(last, 'step-44') === adoptedLine(before, 'step-44') && gridLine(last) === gridLine(before),
    '[at] after three re-derivations the adopted entries and the grid entry still carry their original lines')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── 3. a config that does not load: #253's carry-forward, unchanged ─────────────
{
  const tmp = mktmp('unloadable', { config: theme({ a: '12px', b: '28px' }) })
  dna(tmp, 'start')
  dna(tmp, 'allow', '--everywhere', 'spacing', '20', '--why', 'card gutter')
  const before = identity(tmp)
  // Broken AND changed: the change must not be read out of a config that did not load.
  setTheme(tmp, BROKEN({ a: '12px', b: '36px' }))
  const { out, code } = dna(tmp, 'start', '--force')
  expect(code === 0 && identity(tmp) === before, `[carry] identity.yaml is byte-identical (got ${arrayLine(identity(tmp))})`)
  expect(/spacing scale: \[12, 20, 28\] \(2 carried forward, not re-verified — tailwind\.config\.mjs not loaded\)/.test(out), `[carry] the summary counts the two non-adopted values as carried (got:\n${out})`)
  // (#663: the theme's colour `brand` is an identity entry now, carried with them)
  expect(/⚠ carried forward, not re-verified: 2 scales\.spacingScale values \(12, 28\) and 1 palette entry \(brand\) — tailwind\.config\.mjs could not be loaded/.test(out), '[carry] each carried value is named on a ⚠ line; the adopted 20 is not among them')
  expect(/^⚠ identity re-extracted/m.test(out) && /⚠ config-load-error: tailwind\.config\.mjs/.test(out), '[carry] the headline is ⚠ and the load error is named')
  const draft = await quiet(() => computeIdentity({ root: tmp, force: true }))
  expect(JSON.stringify(draft.carriedForward) === JSON.stringify([{ rule: 'scales.spacingScale', axis: 'spacing', name: null, value: 12 }, { rule: 'scales.spacingScale', axis: 'spacing', name: null, value: 28 }, { rule: 'palette.brand', axis: 'palette', name: 'brand', value: '#123456' }]),
    `[carry] structured carriedForward is the same two values (got ${JSON.stringify(draft.carriedForward)})`)

  setTheme(tmp, theme({ a: '12px', b: '36px' }))
  const fixed = dna(tmp, 'start', '--force')
  expect(arrayLine(identity(tmp)) === '  spacingScale: [12, 20, 36]' && /\+ scale-36: 36/.test(fixed.out) && /- scale-28: 28/.test(fixed.out) && !/carried forward/.test(fixed.out),
    `[carry] once the config loads the array follows it and nothing is carried (got ${arrayLine(identity(tmp))})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── 4. no theme spacing scale: unaffected ───────────────────────────────────────
{
  // a. no config, nothing adopted — no array, before or after.
  const plain = mktmp('none')
  dna(plain, 'start')
  const p0 = identity(plain)
  const pr = dna(plain, 'start', '--force')
  expect(arrayLine(p0) === null && identity(plain) === p0 && /identity unchanged/.test(pr.out), '[no-theme] no config, nothing adopted: no spacingScale line, --force changes nothing')

  // b. no config, adopted values only.
  dna(plain, 'allow', '--everywhere', 'spacing', '20', '--as', 'gutter', '--why', 'card gutter')
  dna(plain, 'start', '--force') // settles the adopted-but-unobserved note, as in 2
  const p1 = identity(plain)
  const pr2 = dna(plain, 'start', '--force')
  expect(arrayLine(p1) === '  spacingScale: [20]' && identity(plain) === p1 && /identity unchanged/.test(pr2.out), `[no-theme] an adopted-only array is reproduced byte for byte (got ${arrayLine(identity(plain))})`)

  // c. no config, a hand-authored array beside the adopted value.
  edit(plain, (t) => t.replace('  spacingScale: [20]', '  spacingScale: [8, 16, 20]'))
  const p2 = identity(plain)
  const pr3 = dna(plain, 'start', '--force')
  expect(identity(plain) === p2 && /identity unchanged/.test(pr3.out), `[no-theme] a hand-authored array with no config is kept (got ${arrayLine(identity(plain))})`)
  fs.rmSync(plain, { recursive: true, force: true })

  // d. a config that LOADS and declares no spacing: the hand-authored array is kept too.
  const noSpacing = mktmp('loaded-no-spacing', { config: theme(null) })
  dna(noSpacing, 'start')
  expect(arrayLine(identity(noSpacing)) === null, '[no-theme] a loaded theme without `spacing` writes no array')
  edit(noSpacing, (t) => t.replace(/^( {2}spacing: .*)$/m, '$1\n  spacingScale: [8, 16]'))
  const n0 = identity(noSpacing)
  const nr = dna(noSpacing, 'start', '--force')
  expect(identity(noSpacing) === n0 && /identity unchanged/.test(nr.out) && !/carried forward/.test(nr.out), `[no-theme] under a loaded theme that declares no spacing, a hand-authored array is kept, not carried (got ${arrayLine(identity(noSpacing))})`)
  fs.rmSync(noSpacing, { recursive: true, force: true })
}

// ── 5. a declared theme scale is the source of the whole array ──────────────────
{
  const tmp = mktmp('hand-value', { config: theme({ a: '12px', b: '28px' }) })
  dna(tmp, 'start')
  edit(tmp, (t) => t.replace('  spacingScale: [12, 28]', '  spacingScale: [12, 28, 52]'))
  const { out } = dna(tmp, 'start', '--force')
  expect(arrayLine(identity(tmp)) === '  spacingScale: [12, 28]' && /^ {6}- scale-52: 52 — line \d+ on disk$/m.test(out), `[theme-source] a value neither the theme nor an adoption holds is removed and named (got ${arrayLine(identity(tmp))})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── 6. `dna check` enforces the identity's array, before and after ──────────────
{
  const tmp = mktmp('check', { config: theme({ a: '12px', b: '28px' }), rules: { 'off-grid-spacing': { severity: 'error', mode: 'scale' } }, css: CSS + '.c { gap: 44px; }\n.d { gap: 14px; }\n' })
  dna(tmp, 'start')
  dna(tmp, 'allow', '--everywhere', 'spacing', '44', '--why', 'tap target')
  const check = () => dna(tmp, 'check', '--only=lint', '--audit').out
  const c0 = check()
  expect(!/prefer-scale-step.*padding: 28px/.test(c0) && /prefer-scale-step.*margin: 36px/.test(c0), `[check] before: 28px is a step, 36px is on-grid but not a step (got:\n${c0})`)
  expect(/off-grid-spacing.*\b14px/.test(c0) && !/gap: 44px/.test(c0), '[check] before: 14px is off-grid; the adopted 44px, which the theme never declared, is a step')

  setTheme(tmp, theme({ a: '12px', b: '36px' }))
  const c1 = check()
  expect(!/prefer-scale-step.*padding: 28px/.test(c1) && /prefer-scale-step.*margin: 36px/.test(c1), '[check] theme changed, identity not yet rewritten: check still enforces the identity\'s array')

  const g0 = gridLine(identity(tmp))
  dna(tmp, 'start', '--force')
  const c2 = check()
  expect(/prefer-scale-step.*padding: 28px/.test(c2) && !/prefer-scale-step.*margin: 36px/.test(c2), `[check] after --force: 36px is a step and 28px no longer is (got:\n${c2})`)
  expect(/off-grid-spacing.*\b14px/.test(c2) && !/gap: 44px/.test(c2), '[check] after --force: 14px still off-grid; the adopted 44px still a step')
  expect(gridLine(identity(tmp)) === g0 && /value: "4"/.test(g0), `[grid] the base grid entry (scales.spacing) is unchanged by the re-derivation (got ${gridLine(identity(tmp))})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

if (failures) { console.log(`\n✗ force-rederives-spacing: ${failures} failure(s).`); process.exit(1) }
console.log('\n✓ force-rederives-spacing: --force re-derives scales.spacingScale from a loaded theme; adopted values, the carry-forward and no-theme projects are unchanged; check sees the scale.')
