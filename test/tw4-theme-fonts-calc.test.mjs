#!/usr/bin/env node
/**
 * Issue #3: the standard shadcn + Tailwind 4 `@theme` block. `--font-inter: 'Inter', sans-serif` is a
 * declared font family and `--radius-sm: calc(var(--radius) - 4px)` a declared 6px radius; before
 * it `dna start` named each one as `unclassified-value`. And what stays unread: every `calc()` whose
 * px depends on something the token sources do not say.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { declaredLengthReader, isCalc } from '../core/calc-length.mjs'
import { buildModel } from '../core/model.mjs'
import { declaredSystem } from '../core/system-declared.mjs'

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'dna.mjs')
const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dna-tw4-theme-')))
process.on('exit', () => fs.rmSync(tmp, { recursive: true, force: true }))
let failures = 0
const check = async (name, fn) => {
  try { await fn(); console.log(`  ✓ ${name}`) } catch (e) { failures++; console.log(`  ✗ ${name}\n      ${String(e.message).split('\n').slice(0, 30).join('\n      ')}`) }
}
let n = 0
const CONFIG = { includePaths: ['app'], tokenSources: ['app/**/*.css'] }
const project = (css, more = {}) => {
  const dir = path.join(tmp, `p${n++}`)
  const files = { 'ds-lint.config.json': JSON.stringify(CONFIG), 'app/theme.css': css, 'app/A.tsx': 'export const A = () => <div className="p-4">x</div>\n', ...more }
  for (const [f, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text) }
  return dir
}
const dna = (cwd, ...args) => { const r = spawnSync(process.execPath, [BIN, ...args], { cwd, encoding: 'utf8' }); return { code: r.status, out: r.stdout + r.stderr } }

console.log('\nTailwind 4 @theme fonts and constant calc() (#3)')

// ── the calc() reader ────────────────────────────────────────────────────────
const define = (o) => new Map(Object.entries(o).map(([k, v]) => [k, [].concat(v).map((d) => (typeof d === 'string' ? { value: d, segments: [':root'] } : d))]))
const px = (value, props = {}, name = 'x') => declaredLengthReader(define(props))(name, value)
await check('[calc] a constant expression is its px, by the CSS rules', () => {
  const props = { radius: '0.625rem', two: '2', alias: 'var(--radius)', sm: 'calc(var(--radius) - 4px)', spacing: '0.25rem', zero: '0px', neg: '-8px' }
  for (const [value, want] of [
    ['calc(var(--radius) - 4px)', 6], ['calc(var(--radius) + 4px)', 14], ['calc(var(--alias) - 2px)', 8], ['calc(var(--sm) * 2)', 12], ['calc(var(--spacing) * 4)', 16], ['calc(2*var(--spacing))', 8],
    ['calc(1rem / 2)', 8], ['calc((1rem + 4px) / var(--two))', 10], ['calc(1px + 2px * 3)', 7], ['calc(10px - 2px - 3px)', 5], ['calc(calc(1rem) + (2px))', 18], ['CALC( 1REM + 1PX )', 17], ['calc(10px + -2px)', 8],
    ['calc(1rem /* a */ + 1px)', 17], ['calc(1rem/**/ +/**/ /**/1px/**/)', 17], ['calc(4px/**//2)', 2], ['calc(var(--radius, 99px) - 4px)', 6], ['calc(var(--radius, var(--y, (1))) - 4px)', 6], ['calc(1px / 3)', 0.33], ['calc(3pt)', 4], ['calc(.5rem)', 8], ['calc(var(--neg) * -1)', 8], ['var(--sm)', 6], ['var( --alias , 1px)', 10], ['12px', 12], ['0.5rem', 8],
  ]) assert.equal(px(value, props), want, value)
})
await check('[calc] what the token sources do not settle has no px', () => {
  const props = { radius: '0.625rem', a: 'calc(var(--a) + 2px)', b: 'calc(var(--c) + 2px)', c: 'var(--b)', w: '100%', e: '1em', bad: 'red', list: '1px 2px', inter: { value: '#{$x}', interpolated: true, segments: [':root'] } }
  for (const value of [
    'calc(100% - 16px)', 'calc(100vw - 2rem)', 'calc(1em + 2px)', 'calc(var(--a) + 2px)', 'calc(var(--b) + 2px)', 'calc(var(--w) - 1px)', 'calc(var(--e) + 1px)', 'calc(var(--bad) + 1px)', 'calc(var(--list) + 1px)', 'calc(var(--inter) + 1px)',
    'calc(var(--none) + 2px)', 'calc(var(--none, 4px) + 2px)', 'calc(10px + 2)', 'calc(2 + 2)', 'calc(2px * 2px)', 'calc(2 / 1px)', 'calc(1px / 0)', 'calc(1px / (1 / 0))', 'calc(10px -2px)', 'calc(10px- 2px)', 'calc(10px +2px)', 'calc(10px 2px)', 'calc()', 'calc(', 'calc(1px', 'calc(1px))', 'calc(1px) 2px',
    'calc(1e3px + 1px)', 'calc(min(1px, 2px) + 1px)', 'min(1px, 2px)', 'clamp(1px, 2px, 3px)', '-calc(1px)', 'calc(-(1px))', 'calc(1px + )', 'calc(* 2px)', 'calc(var(--radius)', 'calc(var(radius) + 1px)', 'calc(var() + 1px)', 'calc(1.px + 1px)',
  ]) assert.equal(px(value, props), null, value)
  // the property asked about has no value inside its own, whatever another rule gives it
  for (const value of ['calc(var(--radius) * 2)', 'var(--radius)', 'calc(var(--back) + 1px)']) assert.equal(px(value, { radius: '4px', back: 'calc(var(--radius) + 1px)' }, 'radius'), null, value)
  for (const value of ['calc(1/**/0px)', 'calc(1px/**/+ 2px)', 'calc(1px /* + 2px)']) assert.equal(px(value), null, value)
  for (const name of ['radius-sm', 'text-sm', 'font-size-sm']) assert.equal(px('calc(2px - 4px)', {}, name), null, `${name} is never below 0`)
  assert.equal(px('calc(2px - 4px)', {}, 'spacing-x'), -2)
  assert.ok(isCalc(' calc(1px)') && !isCalc('calculate(1px)') && !isCalc('var(--calc)'))
})
await check('[calc] hostile expressions end at once', () => {
  const t0 = Date.now()
  const chain = Object.fromEntries(Array.from({ length: 3000 }, (_, i) => [`a${i}`, i === 2999 ? '1px' : `calc(var(--a${i + 1}) + var(--a${i + 1}))`]))
  for (const value of [`calc(${'('.repeat(1e6)}`, `calc(${'('.repeat(400)}1px${')'.repeat(400)})`, `calc(${'1px + '.repeat(2e5)}1px)`, `calc(${' '.repeat(1e6)}1px)`, `calc(var(--${'a'.repeat(1e6)}) + 1px)`, `calc(1px${' +'.repeat(5e5)})`, 'calc(var(--a0) + 1px)']) assert.equal(px(value, chain), null, value.slice(0, 30))
  assert.ok(Date.now() - t0 < 3000, `${Date.now() - t0} ms`)
  const doubled = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`a${i}`, i === 39 ? '1px' : `calc(var(--a${i + 1}) + var(--a${i + 1}))`]))
  assert.equal(px('calc(var(--a30) + 0px)', doubled), 2 ** 9)
  // what the limit stops is not remembered: each property within it is read, whichever is asked first
  const long = Object.fromEntries(Array.from({ length: 71 }, (_, i) => [`h${i}`, i === 70 ? '1px' : `calc(var(--h${i + 1}) + 1px)`]))
  for (const order of [0, 1]) {
    const read = declaredLengthReader(define(long)), names = Object.keys(long)
    const got = Object.fromEntries((order ? names.reverse() : names).map((h) => [h, read(h, long[h])]))
    assert.deepEqual([got.h70, got.h7, got.h20], [1, 64, 51])
  }
})
await check('[calc] a reference reads the definition dna reads: the last outside the dark theme', () => {
  const definitions = define({ radius: ['8px', { value: '10px', segments: [':root'] }, { value: '2px', segments: ['.dark'] }] })
  assert.equal(declaredLengthReader(definitions)('radius-sm', 'calc(var(--radius) - 4px)'), 6)
})

await check('[calc] elsewhere: the px where another context sets a property it refers to', () => {
  const at = (context, value) => ({ value, segments: [context] })
  const read = declaredLengthReader(define({ radius: [at(':root', '10px'), at('.compact', '4px'), at('.dark', '20px')], gap: [at('@theme', '1px'), at('.wide', '2px')], one: '3px' }))
  assert.deepEqual(read.elsewhere('radius-sm', 'calc(var(--radius) + 1px)').sort(), [11, 21]) // 5 is the one read
  assert.equal(read('radius-sm', 'calc(var(--radius) + 1px)'), 5)
  assert.deepEqual(read.elsewhere('x', 'calc(var(--radius) + var(--gap))').sort((a, b) => a - b), [5, 11, 12, 21])
  // the base value of another property is the plain :root one, which wins over @theme
  const layered = declaredLengthReader(define({ r: [at('.a', '4px'), at(':root', '10px')], g: [at(':root', '1px'), at('@theme', '5px')] }))
  assert.deepEqual(layered.elsewhere('x', 'calc(var(--r) + var(--g))').sort((a, b) => a - b), [5, 11])
  assert.deepEqual([read.elsewhere('x', '8px'), read.elsewhere('x', 'var(--one)'), read.elsewhere('x', 'red')], [[], [], []])
})

await check('[calc] elsewhere on a hostile stylesheet ends at once, within its limits', () => {
  const t0 = Date.now()
  const many = { r: Array.from({ length: 5000 }, (_, i) => ({ value: `${i + 1}px`, segments: [`.c${i}`] })), refs: 'var(--r) '.repeat(3e5), loopA: Array.from({ length: 3000 }, (_, i) => ({ value: 'var(--loopB)', segments: [`.a${i}`] })), loopB: Array.from({ length: 3000 }, (_, i) => ({ value: 'var(--loopA)', segments: [`.a${i}`] })) }
  const read = declaredLengthReader(define(many))
  for (let i = 0; i < 3000; i++) { assert.ok(read.elsewhere(`x${i}`, `calc(var(--r) + ${i}px)`).length <= 64); read.elsewhere(`y${i}`, 'calc(var(--loopA) + 1px)') }
  assert.deepEqual(read.elsewhere('z', 'calc(var(--refs) + 1px)'), [])
  assert.ok(Date.now() - t0 < 5000, `${Date.now() - t0} ms`)
})

// ── the shadcn theme ─────────────────────────────────────────────────────────
const SHADCN = `@import "tailwindcss";
:root { --radius: 0.625rem; --brand: #2f79da; }
@theme inline {
  --font-inter: 'Inter', 'sans-serif';
  --font-manrope: 'Manrope', 'sans-serif';
  --font-code: ui-monospace, monospace;
  --radius-sm: calc(var(--radius) - 4px);
  --radius-md: calc(var(--radius) - 2px);
  --radius-lg: var(--radius);
  --radius-xl: calc(var(--radius) + 4px);
  --spacing-gutter: calc(var(--radius) + 1rem);
  --text-tiny: calc(1rem - 5px);
}
`
await check('[start] the standard theme: no unclassified-value, the fonts and the radii declared', () => {
  const dir = project(SHADCN)
  const r = dna(dir, 'start', '--yes')
  assert.equal(r.code, 0, r.out)
  assert.doesNotMatch(r.out, /unclassified-value/)
  const id = fs.readFileSync(path.join(dir, '.dna/identity.yaml'), 'utf8')
  for (const re of [/^ {2}inter: \{ value: "Inter".*# declared$/m, /^ {2}manrope: \{ value: "Manrope".*# declared$/m, /^ {4}sm: \{ value: "6".*@theme --radius-sm/m, /^ {4}md: \{ value: "8".*@theme --radius-md/m, /^ {4}xl: \{ value: "14".*@theme --radius-xl/m]) assert.match(id, re)
  assert.match(dna(dir, 'resolve', 'Inter').out, /font\s+inter/)
  assert.match(dna(dir, 'resolve', '6px').out, /radius\s+sm/)
  // what was just recorded is not out of date, and a changed base says which steps moved
  const outdated = () => dna(dir, 'doctor').out.split('\n').filter((l) => /out of date/.test(l)).join('\n')
  assert.equal(outdated(), '')
  fs.writeFileSync(path.join(dir, 'app/theme.css'), SHADCN.replace('0.625rem', '0.75rem'))
  assert.match(outdated(), /scales\.radius\.sm.*6px.*8px/)
})
await check('[start] what is not constant is still named, and no px is made up for it', () => {
  const dir = project(`:root { --loop: calc(var(--loop) + 2px); --full: calc(100% - 16px); --fade: linear-gradient(red, blue); --size: calc(100vw - 2rem); }\n@theme { --radius-odd: calc(1em + 2px); --font-weight-heavy: bolder; --font-sans--font-feature-settings: "cv11"; --font-bad: $x; --font-sans--alt: Alt; }\n`)
  const r = dna(dir, 'start', '--yes')
  for (const name of ['loop', 'full', 'fade', 'size', 'radius-odd', 'font-weight-heavy', 'font-sans--font-feature-settings', 'font-sans--alt', 'font-bad']) assert.ok(r.out.includes(`unclassified-value: --${name} `), `${name} is named\n${r.out}`)
  const id = fs.readFileSync(path.join(dir, '.dna/identity.yaml'), 'utf8').replace(/^#.*\n/gm, '')
  assert.doesNotMatch(id, /loop|full|fade|cv11|bolder|odd/)
})
await check('[check] a resolved step is declared on both engines: its px is no finding, its neighbour is', () => {
  for (const engine of ['learned', 'old']) {
    const dir = project(SHADCN, { 'ds-lint.config.json': JSON.stringify({ ...CONFIG, engine }) })
    dna(dir, 'start', '--yes')
    fs.writeFileSync(path.join(dir, 'app/B.tsx'), 'export const B = () => <div className="rounded-[14px]">\n  <i className="rounded-[13px]">x</i>\n</div>\n')
    const found = JSON.parse(spawnSync(process.execPath, [BIN, 'check', '--audit', '--json', '--only=lint'], { cwd: dir, encoding: 'utf8' }).stdout).findings.filter((f) => f.file === 'app/B.tsx' && f.rule !== 'prefer-token-class')
    assert.deepEqual([...new Set(found.map((f) => f.line))], [2], `${engine}: ${JSON.stringify(found.map((f) => [f.line, f.rule, f.value]))}`)
  }
})
const findings = (dir, text) => {
  fs.writeFileSync(path.join(dir, 'app/B.tsx'), text)
  return JSON.parse(spawnSync(process.execPath, [BIN, 'check', '--audit', '--json', '--only=lint'], { cwd: dir, encoding: 'utf8' }).stdout).findings.filter((f) => f.file === 'app/B.tsx' && f.rule !== 'prefer-token-class').map((f) => `${f.severity} ${f.value.split(' ')[0]}`)
}
await check('[check] every radius the theme makes is declared: the var() step, and the steps another context makes', () => {
  const pages = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`app/P${i}.tsx`, `export const P${i} = () => <div className="p-4 rounded-lg flex"><b className="m-2 text-sm">x</b></div>\n`]))
  const classes = (...list) => `export const B = () => <div>${list.map((c) => `<i className="${c}">x</i>`).join('')}</div>\n`
  const steps = ['rounded-[6px]', 'rounded-[8px]', 'rounded-[10px]', 'rounded-[14px]']
  for (const engine of ['learned', 'old']) {
    const dir = project(SHADCN, { ...pages, 'ds-lint.config.json': JSON.stringify({ ...CONFIG, engine }) })
    dna(dir, 'start', '--yes')
    assert.deepEqual(findings(dir, classes(...steps)), [], engine)
  }
  for (const more of ['.scaled { @media (min-width: 64rem) { --radius: 0.6rem; } }', '@media (min-width: 40em) { :root { --radius: 1rem; } }', '.compact { --radius: .25rem; }']) {
    const dir = project(`${SHADCN}${more}\n`, pages)
    dna(dir, 'start', '--yes')
    assert.deepEqual(findings(dir, classes(...steps)), [], more)
    assert.deepEqual(findings(dir, classes('rounded-[7px]')).length, 1)
  }
})
await check('[check] every type size the theme makes is declared as one: a var(), and what another context makes', () => {
  const pages = Object.fromEntries(Array.from({ length: 14 }, (_, i) => [`app/P${i}.tsx`, `export const P${i} = () => <div className="p-4 flex"><b className="m-2">x</b></div>\n`]))
  const text = (...px) => `export const B = () => <div>${px.map((n) => `<i className="text-[${n}px]">x</i>`).join('')}</div>\n`
  for (const [css, sizes, off] of [
    [':root { --fs-body: 15px; }\n@theme inline { --text-small: calc(1rem - 3px); --text-tiny: calc(1rem - 5px); --text-head: calc(1rem + 1px); --text-body: var(--fs-body); }\n', [11, 13, 15, 17], 12],
    [':root { --base: 1rem; }\n.compact { --base: 15px; }\n@theme inline { --text-body: calc(var(--base) + 1px); --text-head: calc(var(--base) + 3px); --text-hero: calc(var(--base) + 25px); }\n', [16, 17, 18, 19, 40, 41], 42],
    ['@theme { --text-body: calc(1rem + 1px); --text-b: calc(1rem * 1.5); --text-c: calc(1rem * 2); }\n.compact { --text-body: 15px; }\n.wide { --text-b: calc(1rem + 10px); }\n', [15, 17, 24, 26, 32], 33],
  ]) {
    const dir = project(css, pages)
    dna(dir, 'start', '--yes')
    assert.deepEqual(findings(dir, text(...sizes)), [])
    assert.equal(findings(dir, text(off)).length, 1)
    assert.equal(findings(dir, '.b { padding: 41px; }').length + findings(dir, 'export const B = () => <i className="p-[41px]">x</i>\n').length, 1, 'a type size is no spacing step')
  }
})
await check('[check] a value near one only a var() holds is no near miss', () => {
  const dir = project(':root { --a: 10px; --b: 20px; --c: 40px; --d: 60px; }\n@theme { --radius-a: var(--a); --radius-b: var(--b); --radius-c: var(--c); --radius-d: var(--d); }\n')
  dna(dir, 'start', '--yes')
  const got = findings(dir, 'export const B = () => <div className="rounded-[20px]"><i className="rounded-[19px]">x</i></div>\n')
  assert.deepEqual(got, ['warn rounded-[19px]'])
})
await check('[check] a step only another context makes is never a "did you mean", and --text-* outside @theme is no type size', () => {
  const dir = project(':root { --base: 10px; --text-note: calc(1rem + 44px); }\n.big { --base: 40px; }\n@theme { --radius-a: calc(var(--base) + 1px); --radius-b: calc(var(--base) + 20px); --radius-c: calc(var(--base) + 50px); --radius-d: calc(var(--base) + 70px); }\n')
  dna(dir, 'start', '--yes')
  assert.deepEqual(findings(dir, 'export const B = () => <div className="rounded-[11px]"><i className="rounded-[13px] text-[60px]">x</i></div>\n'), ['warn rounded-[13px]', 'warn text-[60px]'])
  assert.deepEqual(findings(dir, 'export const B = () => <div className="rounded-[42px]">x</div>\n'), ['error rounded-[42px]'])
})
await check('[start] a --font-* that holds another font property is no family, and its warning stays', () => {
  const others = { 'feature-settings': '"cv11"', 'variation-settings': '"wght"', bold: 'bold', 'heading-weight': 'bolder', style: 'italic', variant: 'small-caps', smoothing: 'antialiased', none: 'none', body: 'normal' }
  const dir = project(`@theme { ${Object.entries(others).map(([k, v]) => `--font-${k}: ${v};`).join(' ')} --font-features: "ss01"; --font-display: "Satoshi", "sans-serif"; --font-heading-display: Gilroy; --font-serif: Medium, serif; }\n`)
  const r = dna(dir, 'start', '--yes')
  for (const k of [...Object.keys(others), 'features']) assert.ok(r.out.includes(`unclassified-value: --font-${k} `), `${k}\n${r.out}`)
  const fonts = fs.readFileSync(path.join(dir, '.dna/identity.yaml'), 'utf8').split(/^fonts:\n/m)[1].split(/^\S/m)[0]
  assert.deepEqual([...fonts.matchAll(/^ {2}([\w-]+):/gm)].map((m) => m[1]).sort(), ['gilroy', 'medium', 'satoshi'])
})
await check('[start] outside @theme too: a step by its name, another length as its px, and a changed base is named', () => {
  const css = ':root { --base: 1rem; --radius-card: calc(var(--base) - 4px); --font-size-note: calc(var(--base) - 5px); --header: calc(var(--base) + 2px); }\n'
  const dir = project(css, { 'app/c.css': '.c { border-radius: var(--radius-card); font-size: var(--font-size-note); height: var(--header); }\n' })
  assert.doesNotMatch(dna(dir, 'start', '--yes').out, /unclassified-value/)
  const id = fs.readFileSync(path.join(dir, '.dna/identity.yaml'), 'utf8')
  assert.match(id, /header: \{ value: "18px"/)
  // an identity that names the radius by its property, as older ones do
  fs.writeFileSync(path.join(dir, '.dna/identity.yaml'), id.replace('radius-12:', 'radius-card:'))
  fs.writeFileSync(path.join(dir, 'app/theme.css'), css.replace('1rem', '2rem'))
  const out = dna(dir, 'doctor').out
  assert.match(out, /radius-card.*12px.*28px/)
  assert.match(out, /font-size-note.*11px.*27px/)
})
await check('[start] a theme font another rule redefines is still declared', () => {
  const dir = project('@theme { --font-sans: "Inter", sans-serif; }\n.legacy { --font-sans: "Comic"; }\n')
  dna(dir, 'start', '--yes')
  assert.match(dna(dir, 'resolve', 'Inter').out, /font\s+inter/)
})
await check('[check] a theme font an older identity does not hold is no new finding', () => {
  const dir = project(SHADCN.replace(/.*--font-.*\n/g, ''), { 'app/f.css': ".x { font-family: 'Alpha'; }\n" })
  dna(dir, 'start', '--yes')
  fs.writeFileSync(path.join(dir, 'app/theme.css'), SHADCN)
  assert.doesNotMatch(dna(dir, 'check', '--audit', '--only=lint').out, /font-family-allowlist|Manrope/)
})
await check('[model] only a top-level @theme declares a font, and its class name is known', async () => {
  const model = await buildModel(CONFIG, project(`${SHADCN}@layer base { @theme { --font-nested: 'Nested'; } }\n:root { --font-plain: 'Plain'; }\n`))
  assert.deepEqual(model.theme4Fonts.map((f) => f.name), ['inter', 'manrope', 'code'])
  assert.deepEqual([...model.theme4Lengths.values()].map((d) => [d.name, d.px]), [['sm', 6], ['md', 8], ['xl', 14], ['tiny', 11]])
  const d = declaredSystem(model, { ...CONFIG })
  assert.ok(d.names.has('inter'))
  assert.ok(d.spacing.some((s) => s.px === 26 && !s.guessed))
})

console.log(failures ? `\n✗ tw4-theme-fonts-calc: ${failures} check(s) failed` : '\n✓ tw4-theme-fonts-calc: all checks passed')
process.exit(failures ? 1 : 0)
