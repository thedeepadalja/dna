#!/usr/bin/env node
/**
 * Issue #256 — a call is a colour form only when its ARGUMENTS are that colour function's.
 *
 * Before this, any call carrying a colour function's name was a colour literal, whatever
 * sat between the parens: `color(primary)` in a codebase with an SCSS `color()` helper was
 * a `color-family-allowlist` error under `dna check`, and `dna start` printed
 * `unnamable-observed-color: color(primary)` with a `dna allow color` suggestion for it.
 *
 *   1. every valid form is still a colour form — legacy and modern syntax, every function,
 *      percentages, angles, `none`, `/ alpha`, `color()` with predefined and custom
 *      spaces, uppercase — and is still read where it was read (relative colour syntax is
 *      read as a `fn(from …)` call, and since #275 is no colour form: it is computed);
 *   2. a call whose arguments are not a colour's is not a colour form, and neither tool
 *      reads a colour out of it in any position (whole value, shorthand, gradient stop,
 *      background layer, arbitrary class, JS/TS inline style);
 *   3. the issue's reproduction, end to end: no check finding, no start entry, no
 *      `unnamable-observed-color` skip, no `dna allow` suggestion; `dna allow color` and
 *      `dna resolve` refuse such a call with exit 1 and write nothing;
 *   4. a colour next to a `/` is an operand of division (`#888 / 2`), read by neither
 *      tool; every CSS `/` separator still leaves the colours around it read;
 *   5. a hex inside a call that has a colour function's name but not its arguments is that
 *      call's argument, not a colour used; a nested `var()` / `calc()` is read as before
 *      (issue #275: a relative colour's origin is not — the call is one computed value);
 *   6. start/check agreement on a fixture holding all of the above.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { computeIdentity, runStart, runLint, classifyClass, normColor } from '../core/index.mjs'
import { classifyCssDecl, resolverFor, RESOLVERS } from '../core/resolvers.mjs'
import { isColorForm, isRelativeColorSyntax, isWellFormedRelativeColor, isStringColorFn, normalizeColorFn, colorLiteralOccurrences, isNamedColor, NAMED_COLOR_COUNT } from '../core/color-forms.mjs'
import { loadDefaultTypescript } from '../core/ts-capability.mjs'
import { setEngine } from '../core/engine.mjs'
// #694: learned is the default engine now; this test is about the old engine's behaviour, so it pins it
setEngine('old')
// #330 — the readers this file calls directly (outside a command) use the typescript found from here
await loadDefaultTypescript()

const BIN = fileURLToPath(new URL('../bin/dna.mjs', import.meta.url))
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
console.log('\ncolour-fn-arguments (issue #256) — a colour function is a colour form only with a colour function\'s arguments')

function project(name, files, config) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `dna-colour-fn-args-${name}-`))
  if (config) fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), JSON.stringify(config))
  for (const [f, c] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(tmp, f)), { recursive: true })
    fs.writeFileSync(path.join(tmp, f), c)
  }
  return tmp
}
const model = { colorTokens: new Set(), varDefs: new Set(), fontTokens: new Map() }
const colorsOf = (prop, value) => classifyCssDecl(prop, value, model, {}).filter((it) => it.kind === 'color').map((it) => it.hex)
const observedValues = (r) => new Set((r.structured?.palette || []).filter((p) => !p.declared).map((p) => String(p.value)))
const skipsOf = (r, reason) => (r.skipped?.files || []).filter((s) => s.reason === reason)
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const hasTs = !!RESOLVERS.jsts

// Every valid shape of every function. Not relative colour syntax (that table is below).
const VALID = [
  // rgb() / rgba() — legacy comma syntax, modern space syntax, alpha, percentages, none
  'rgb(255, 0, 0)', 'rgb(255,0,0)', 'rgb( 255 , 0 , 0 )', 'rgb(100%, 0%, 0%)', 'rgb(255, 0, 0, 0.5)', 'rgb(255, 0, 0, 50%)',
  'rgb(255 0 0)', 'rgb(255 0 0 / 0.5)', 'rgb(255 0 0 / 50%)', 'rgb(255 0 0/50%)', 'rgb(100% 0% 0% / .5)', 'rgb(none 0 0)',
  'rgb(1e2 0 0)', 'rgb(-10 300 0.5)', 'rgb(+255 0. .5)', 'RGB(255 0 0)',
  'rgba(0, 0, 0, .5)', 'rgba(0,0,0,0)', 'rgba(0, 0, 0)', 'rgba(0 0 0 / 50%)', 'rgba(255, 255, 255, 1e-1)', 'RGBA(0, 0, 0, 0.5)',
  // Sass: a hex or a CSS named colour, and an alpha
  'rgba(#fff, .5)', 'rgba(#1a2b3c, 50%)', 'rgb(#ffffff, 0.25)',
  'rgba(black, .5)', 'rgba(white, .2)', 'rgba(black,0.08)', 'rgb(rebeccapurple, 50%)', 'RGBA(Black, 0.5)', 'rgba(darkslategrey, .5)',
  // …including the names that could pass for a map key: they are CSS colours
  'rgba(tan, .5)', 'rgba(linen, .5)', 'rgba(snow, .5)', 'rgba(gold, .5)', 'rgba(navy, .5)',
  // hsl() / hsla() — a bare hue, every angle unit
  'hsl(120, 100%, 50%)', 'hsl(120 100% 50%)', 'hsl(120deg 100% 50%)', 'hsl(0.5turn 100% 50%)', 'hsl(2.1rad 100% 50%)',
  'hsl(133grad 100% 50%)', 'hsl(120 100% 50% / .5)', 'hsl(none 100% 50%)', 'hsl(120deg, 100%, 50%, 0.5)', 'HSL(120DEG 100% 50%)',
  'hsla(120, 100%, 50%, 0.3)', 'hsla(120 100% 50% / 30%)',
  // hwb()
  'hwb(120 0% 0%)', 'hwb(120deg 10% 20% / .5)', 'hwb(none 10% 20%)', 'hwb(0.25turn 10% 20%)',
  // lab() / lch() / oklab() / oklch()
  'lab(50% 40 59.5)', 'lab(50 -40 59.5 / 0.5)', 'lab(none none none)', 'LAB(50% 40 59.5)',
  'lch(52.2% 72.2 50)', 'lch(52.2 72.2 50deg / 50%)', 'lch(52.2% 72.2 none)',
  'oklab(59% 0.1 0.1)', 'oklab(0.59 -0.1 .1 / 0.5)', 'oklab(0.59 none none)',
  'oklch(0.7 0.1 150)', 'oklch(70% 0.1 150deg)', 'oklch(60% 0.15 50 / none)', 'OKLCH( 0.70  0.10 150 / 50% )', 'oklch(0.7 0.1 none)',
  'oklch(.7 +.1 1.5e2)', 'oklch(70% 40% 0.4turn)',
  // color() — every predefined colour space, a custom one
  'color(srgb 1 0 0)', 'color(srgb-linear 0.5 0.5 0.5)', 'color(display-p3 1 0 0)', 'color(display-p3 1 0 0 / .5)',
  'color(a98-rgb 1 0 0)', 'color(prophoto-rgb 1 0 0)', 'color(rec2020 1 0 0)', 'color(xyz 0.4 0.2 0.1)',
  'color(xyz-d50 0.4 0.2 0.1)', 'color(xyz-d65 0.4 0.2 0.1 / 50%)', 'color(display-p3 100% 0% none)', 'COLOR(Display-P3 1 0 0)',
  'color(rec2100-pq 0.5 0.5 0.5)', 'color(rec2100-hlg 0.5 0.5 0.5)', 'color(rec2100-linear 0.5 0.5 0.5 / .5)', 'color(display-p3-linear 1 0 0)', 'color(--my-space 0.1 0.2 0.3 0.4)', 'color(--cmyk 0 1 1 0 / .5)',
]
// Relative colour syntax: well-formed, named `relative-color-syntax` by every reader, and —
// issue #275 — no colour form: it is computed, never a value.
const RELATIVE = [
  'oklch(from #123456 l c h)', 'rgb(from red r g b / 50%)', 'hsl(from #abc h s 50%)', 'lab(from currentColor l a b / alpha)',
  'color(from #123456 display-p3 r g b)', 'OKLCH(FROM #123456 L C H)', 'hwb(from #123456 h w b / .5)',
]
// #275 — a custom colour space has no channel keywords in relative syntax: relative colour
// syntax still (check reports it), but not well-formed for `dna resolve`
const RELATIVE_CUSTOM_SPACE = 'color(from #fff --custom a b c d)'
// A colour function's name, not its arguments.
const NOT_COLOURS = [
  // the issue's four, and the helper shapes around them
  'color(primary)', 'rgb(a)', 'lab(foo)', 'hsl(brand)',
  'color(line)', 'color(brand, 500)', 'color(brand 500)', 'color(primary-dark)', 'color(gray-500)', 'COLOR(Primary)',
  'rgb(red, green, blue)', 'hsl(h, s, l)', 'oklch(l c h)', 'hwb(a b c)', 'lch(primary)', 'oklab(x)', 'hsla(brand, .5)',
  // color() without a colour space, or with the wrong component count
  'color(display-p3)', 'color(srgb 1 0)', 'color(srgb 1 0 0 0)', 'color(1 0 0)', 'color(--x)', 'color(srgb, 1, 0, 0)', 'color(nope 1 0 0)',
  // the wrong number of components
  'rgb(1)', 'rgb(1 2)', 'rgb(1 2 3 4)', 'rgb(1, 2)', 'rgb(1, 2, 3, 4, 5)', 'hsl(120 50%)', 'oklch(0.7)',
  // separators in the wrong place
  'rgb(1,,2,3)', 'rgb(0,0,0,)', 'rgb(,0,0,0)', 'rgb(1 2 3 /)', 'rgb(/ 1 2 3)', 'rgb(1 2 3 / 4 / 5)', 'rgb(1, 2, 3 / .5)', 'rgb(1 2, 3)',
  // not a number, a percentage, an angle or none
  'rgb(1px 2px 3px)', 'rgb(1 2 3 / a)', 'rgb(0x10 0 0)', 'rgb(1-2 3 4)', 'hsl(120em 50% 50%)', 'lab(50% 40 auto)',
  // a hex where only Sass's rgb(#hex, alpha) takes one
  'rgb(#fff)', 'rgba(#fff, half)', 'rgba(#ff, .5)', 'hsl(#fff, .5)', 'rgba(#fff .5)', 'color(#fff)',
  'rgb(from)', 'rgb(from brand)', 'rgb(from 5 r g b)', 'oklch(from 0.5 l c h)',
  // Sass's two-argument form over something that is not a CSS named colour
  'rgba(brand, .5)', 'rgba(primary, .5)', 'rgba(ink, .5)', 'rgba(blackish, .5)', 'rgba(dark-gray, .5)', 'rgba(text-black, .5)',
  'rgba(transparent, .5)', 'rgba(currentcolor, .5)', 'rgba(canvas, .5)', 'rgba(buttonface, .5)',
  // …or a named colour outside that form
  'rgb(black)', 'rgba(black .5)', 'rgba(black, half)', 'rgba(black, .5, .5)', 'hsla(black, .5)', 'hsl(black, .5)', 'oklch(black, .5)', 'rgb(black 0 0)',
  // already refused before this issue: empty, unterminated, preprocessor variables
  'rgb()', 'rgb( )', 'rgb(1 2 3', 'rgba($c, .5)', 'rgba(@c, .5)',
]

// Relative colour syntax with too few channels or no colour space: not a colour form. Kept
// apart from the table above because it is still a `from <colour>` call — never taken for a
// helper — and so, issue #275, reported as relative colour syntax like a well-formed one,
// with nothing inside it (its origin included) read as a literal.
const MALFORMED_RELATIVE = ['rgb(from #123)', 'oklch(from #123 l c)', 'color(from #123 nope r g b)', 'rgb(from #123, r, g, b)']

// ── 1. every valid form is still a colour form, and still read ──
{
  expect(VALID.length >= 40, `[valid] the table holds at least 40 forms (${VALID.length})`)
  const lost = VALID.filter((v) => !isColorForm(v))
  expect(lost.length === 0, `[valid] every one of the ${VALID.length} valid forms is a colour form (lost: ${JSON.stringify(lost)})`)
  const padded = VALID.filter((v) => !isColorForm(`  ${v}\n`))
  expect(padded.length === 0, `[valid] …with surrounding whitespace too (lost: ${JSON.stringify(padded)})`)
  // read in every position the checker reads a literal from — the call itself is always
  // among the colours (a Sass `rgba(#fff, .5)` also yields the hex inside it, as before)
  const positions = [
    ['color', (v) => v], ['border', (v) => `1px solid ${v}`], ['border-top', (v) => `1px solid ${v}`],
    ['box-shadow', (v) => `0 0 0 1px ${v}`], ['text-shadow', (v) => `0 1px 0 ${v}`],
    ['background', (v) => `linear-gradient(90deg, ${v}, transparent)`], ['background', (v) => `url(x.png) ${v}`],
    ['outline-color', (v) => `var(--x, ${v})`],
  ]
  for (const [prop, wrap] of positions) {
    const unread = VALID.filter((v) => !colorsOf(prop, wrap(v)).includes(normColor(v)))
    expect(unread.length === 0, `[valid] dna check reads every valid form in ${prop}: ${wrap('<colour>')} (unread: ${JSON.stringify(unread)})`)
  }
  const unscanned = VALID.filter((v) => !colorLiteralOccurrences(`1px solid ${v}`).some((o) => o.text === v))
  expect(unscanned.length === 0, `[valid] the shared literal scan finds every valid form (lost: ${JSON.stringify(unscanned)})`)
  // the string-canonicalized functions keep their one normalisation
  expect(normalizeColorFn('OKLCH( 0.70  0.10 150 / 50% )') === 'oklch(0.70 0.10 150 / 50%)' && isStringColorFn('color(display-p3 1 0 0)') && !isStringColorFn('rgb(0 0 0)'), '[valid] normalisation of the modern functions is unchanged')
  expect(normalizeColorFn('color(primary)') === null && !isStringColorFn('lab(foo)'), '[valid] …and a non-colour call is not normalised into a colour string')
  // Tailwind arbitrary values (the `_` space encoding)
  for (const cls of ['bg-[oklch(0.7_0.1_150)]', 'text-[rgb(0_0_0)]', 'border-[color(display-p3_1_0_0_/_.5)]', 'bg-[rgba(0,0,0,.5)]', 'bg-[hsl(120deg_100%_50%)]'])
    expect(classifyClass(cls, model, {})?.kind === 'color', `[valid] ${cls} is still a colour literal`)

  const notRel = RELATIVE.filter((v) => !isRelativeColorSyntax(v) || !isWellFormedRelativeColor(v) || isColorForm(v))
  expect(notRel.length === 0, `[relative] relative colour syntax is recognized, well-formed, and (#275) no colour form (wrong: ${JSON.stringify(notRel)})`)
  expect(isRelativeColorSyntax(RELATIVE_CUSTOM_SPACE) && !isColorForm(RELATIVE_CUSTOM_SPACE) && !isWellFormedRelativeColor(RELATIVE_CUSTOM_SPACE), '[relative] a custom colour space: relative colour syntax, not well-formed')
  const rel = classifyCssDecl('color', 'oklch(from var(--b) l c h)', model, {})
  expect(rel.length === 1 && rel[0].kind === 'ref' && rel[0].computed === 'relative-color-syntax' && rel[0].token === 'b', `[relative] a relative colour over a var() is still the computed reference (got ${JSON.stringify(rel)})`)
  const relHex = classifyCssDecl('color', 'oklch(from #123456 l c h / .5)', model, {})
  expect(relHex.length === 1 && relHex[0].computed === 'relative-color-syntax', `[relative] #275: a literal origin is not read beside it — one computed item (got ${JSON.stringify(relHex.map((i) => i.kind + ':' + (i.hex || i.computed)))})`)
  const relStop = colorsOf('background', 'linear-gradient(oklch(from #123456 l c h), #fafafa)').sort()
  expect(same(relStop, ['#fafafa']), `[relative] a relative colour as a gradient stop: the other stop is read, its origin is not (got ${JSON.stringify(relStop)})`)
}

// ── 2. a call without a colour function's arguments is not a colour form ──
{
  const accepted = NOT_COLOURS.filter((v) => isColorForm(v))
  expect(accepted.length === 0, `[reject] none of the ${NOT_COLOURS.length} non-colour calls is a colour form (accepted: ${JSON.stringify(accepted)})`)
  const malformed = MALFORMED_RELATIVE.filter((v) => isColorForm(v))
  expect(malformed.length === 0, `[reject] malformed relative colour syntax is not a colour form (accepted: ${JSON.stringify(malformed)})`)
  expect(MALFORMED_RELATIVE.every((v) => colorLiteralOccurrences(v).length === 0), '[reject] …and (#275) its origin is not read as a literal, like a well-formed one\'s')
  for (const [prop, wrap] of [
    ['color', (v) => v], ['border', (v) => `1px solid ${v}`], ['border-top', (v) => `1px solid ${v}`], ['outline', (v) => `1px solid ${v}`],
    ['box-shadow', (v) => `0 0 0 1px ${v}`], ['box-shadow', (v) => `0 0 0 1px ${v}, 0 0 2px ${v}`], ['text-shadow', (v) => `0 1px 0 ${v}`],
    ['background', (v) => `linear-gradient(90deg, ${v}, transparent)`], ['background', (v) => `url(x.png) ${v}`],
    ['$brand', (v) => v],
  ]) {
    const read = NOT_COLOURS.filter((v) => colorsOf(prop, wrap(v)).length)
    expect(read.length === 0, `[reject] dna check reads no colour from ${prop}: ${wrap('<call>')} (read: ${JSON.stringify(read.map((v) => `${v} → ${colorsOf(prop, wrap(v))}`))})`)
  }
  // a malformed relative colour in a shorthand: no colour item at all — not the call, not
  // its origin (#275) — and one computed item per call, the same answer `color:` gives
  const computedOf = (prop, value) => classifyCssDecl(prop, value, model, {}).filter((it) => it.computed === 'relative-color-syntax').length
  for (const [prop, wrap, n] of [
    ['border', (v) => `1px solid ${v}`, 1], ['box-shadow', (v) => `0 0 0 1px ${v}`, 1], ['box-shadow', (v) => `0 0 0 1px ${v}, inset 0 0 2px ${v}`, 2], ['color', (v) => v, 1],
  ]) {
    const wrong = MALFORMED_RELATIVE.filter((v) => colorsOf(prop, wrap(v)).length || computedOf(prop, wrap(v)) !== n)
    expect(wrong.length === 0, `[reject] ${prop}: ${wrap('<malformed relative>')} yields no colour and ${n} relative-color-syntax item(s) (wrong: ${JSON.stringify(wrong.map((v) => `${v} → ${colorsOf(prop, wrap(v))} / ${computedOf(prop, wrap(v))}`))})`)
  }
  expect(colorsOf('border', '1px solid oklch(from #123456 l c h)').length === 0 && computedOf('border', '1px solid oklch(from #123456 l c h)') === 1, `[reject control] #275: a well-formed relative colour in a shorthand is one computed item, no colour (got ${JSON.stringify(colorsOf('border', '1px solid oklch(from #123456 l c h)'))})`)
  // a hex-like run of the wrong length in a shorthand holds no colour, as in `color:`
  for (const [prop, value] of [['border', '1px solid #1234567'], ['border', '1px solid #12345'], ['box-shadow', '0 0 1px #12345'], ['box-shadow', '0 0 1px #1234567, 0 0 2px #12'], ['color', '#12345']])
    expect(colorsOf(prop, value).length === 0, `[reject] ${prop}: ${value} holds no colour (got ${JSON.stringify(colorsOf(prop, value))})`)
  expect(same(colorsOf('border', '1px solid #12345 #abcdef'), ['#abcdef']) && same(colorsOf('box-shadow', '0 0 1px #12345, 0 0 2px #abcdef'), ['#abcdef']), '[reject control] …and a real hex beside it is still the shorthand\'s colour')
  // the CSS named colours: read as the first argument of Sass rgb()/rgba(), and nowhere else
  expect(NAMED_COLOR_COUNT === 148 && ['black', 'White', 'REBECCAPURPLE', 'grey', 'gray', 'tan', 'linen', 'snow', 'gold', 'navy'].every(isNamedColor), `[named] the list is the 148 CSS named colours, matched in any case (${NAMED_COLOR_COUNT})`)
  expect(!['transparent', 'currentcolor', 'canvas', 'buttonface', 'brand', 'primary', 'inherit', 'none', ''].some(isNamedColor), '[named] transparent, currentcolor, the system colours and project names are not on it')
  for (const [prop, value] of [['color', 'red'], ['color', 'black'], ['border', '1px solid black'], ['box-shadow', '0 0 2px black'], ['background', 'linear-gradient(red, blue)'], ['$ink', 'black']])
    expect(colorsOf(prop, value).length === 0, `[named] a bare named colour is still not read — ${prop}: ${value} (got ${JSON.stringify(colorsOf(prop, value))})`)
  expect(same(colorsOf('box-shadow', '0 0 2px RGBA(Black, .5)'), ['rgba(black, .5)']) && normColor('rgba(black, .5)') === 'rgba(black, .5)', '[named] rgba(<named>, alpha) is a non-hex literal, compared as its lower-cased text')
  // everything AROUND such a call is still read
  expect(same(colorsOf('border', '1px solid color(line) #abcdef'), ['#abcdef']), `[reject] a literal beside the call is still the border's colour (got ${JSON.stringify(colorsOf('border', '1px solid color(line) #abcdef'))})`)
  expect(same(colorsOf('box-shadow', '0 0 0 1px color(line), 0 0 2px #abcdef'), ['#abcdef']), '[reject] …and a literal in the next shadow')
  expect(same(colorsOf('background', 'linear-gradient(color(a), #abcdef 50%, rgb(b))'), ['#abcdef']), '[reject] …and a literal stop between two such calls')
  expect(same(colorsOf('background', 'color(surface) url(x.png), #abcdef'), ['#abcdef']), '[reject] …and a literal background layer')
  for (const cls of ['bg-[color(primary)]', 'text-[rgb(a)]', 'border-[hsl(brand)]', 'bg-[lab(foo)]', 'bg-[color(brand_500)]'])
    expect(classifyClass(cls, model, {}) === null, `[reject] ${cls} is not a colour literal`)
  if (hasTs) {
    const src = "export const A = () => <div style={{ color: 'color(primary)', borderTop: '1px solid color(line)', background: 'rgb(a)', boxShadow: '0 0 2px hsl(brand)', outlineColor: '#abcdef' }} className=\"bg-[color(primary)] text-[#fedcba]\" />\n"
    const got = resolverFor('a.tsx', { resolvers: 'auto' }).resolve('a.tsx', src, model).filter((it) => it.kind === 'color').map((it) => it.hex)
    expect(same(got.sort(), ['#abcdef', '#fedcba']), `[reject] a JS/TS inline style and arbitrary class: only the real literals are read (got ${JSON.stringify(got)})`)
    const jsOf = (style) => resolverFor('a.tsx', { resolvers: 'auto' }).resolve('a.tsx', `export const A = () => <div style=${style} />\n`, model).filter((it) => it.kind === 'color').map((it) => it.hex)
    for (const v of [...MALFORMED_RELATIVE, 'rgb(from brand)', 'rgb(from b2)']) {
      const want = [] // #275: neither the call nor its origin
      const js = jsOf(`{{ border: ${JSON.stringify(`1px solid ${v}`)}, boxShadow: ${JSON.stringify(`0 0 1px ${v}`)} }}`)
      expect(same(js, want), `[reject] JS/TS border / boxShadow over ${v}: ${JSON.stringify(want)} (got ${JSON.stringify(js)})`)
    }
    expect(jsOf("{{ border: '1px solid #1234567', boxShadow: '0 0 1px #12345' }}").length === 0, '[reject] JS/TS border / boxShadow over a hex of the wrong length: no colour')
    expect(same(jsOf("{{ boxShadow: '0 0 2px rgba(black, .5)', border: '1px solid rgba(brand, .5)', color: 'black' }}"), ['rgba(black, .5)']), '[named] JS/TS: rgba(black, .5) is read, rgba(brand, .5) and a bare keyword are not')
  }
}

// ── 3. the issue's reproduction, end to end ──
{
  const files = {
    'styles/a.scss': '@function color($k){ @return red; }\n.b { color: color(primary); border-top: 1px solid color(line); }\n.c { color: #888 / 2; }\n.d { color: rgb(a); background: lab(foo); outline-color: hsl(brand); box-shadow: 0 0 2px rgba(black, .5); text-shadow: 0 0 2px rgba(brand, .5); }\n.e { color: #123456; outline-color: oklch(0.7 0.1 150); }\n',
    'styles/b.less': '.b { color: color(primary); border-top: 1px solid color(line); background: linear-gradient(color(a), color(b)); }\n',
    'styles/c.css': '.b { color: color(primary); border-left: 1px solid rgb(a); }\n',
    'styles/tokens.css': ':root { --helper: color(primary); --wide: color(display-p3 1 0 0); --ink: #101010; }\n',
    ...(hasTs ? { 'styles/d.tsx': "export const A = () => <div style={{ color: 'color(primary)', borderTop: '1px solid hsl(brand)' }} className=\"bg-[lab(foo)]\" />\n" } : {}),
  }
  const config = { includePaths: ['styles'], tokenSources: ['styles/tokens.css'] }
  const tmp = project('repro', files, config)
  const { out: startOut, ret: started } = await capture(() => runStart({ root: tmp }))
  const r = await computeIdentity({ root: tmp, force: true })
  const unnamable = skipsOf(started, 'unnamable-observed-color').map((s) => s.file)
  expect(same(unnamable, ['rgba(black, .5)', 'oklch(0.7 0.1 150)']), `[repro] dna start lists exactly the two real unnamable literals — none of the non-colour calls (got ${JSON.stringify(unnamable)})`)
  const suggested = [...startOut.matchAll(/dna allow color ("(?:[^"\\]|\\.)*")/g)].map((m) => JSON.parse(m[1]))
  expect(same(suggested, ['rgba(black, .5)', 'oklch(0.7 0.1 150)']), `[repro] …and suggests \`dna allow color\` for those two only (got ${JSON.stringify(suggested)})`)
  expect(same([...observedValues(r)], ['#123456']), `[repro] the observed palette holds the one real hex — not #888888, the operand of a division (got ${JSON.stringify([...observedValues(r)])})`)
  expect(skipsOf(r, 'unclassified-value').some((s) => s.file === '--helper') && !(r.structured?.palette || []).some((p) => p.name === 'helper'), '[repro] a custom property holding such a call is an unclassified-value skip, never a palette value')
  expect((r.structured?.palette || []).some((p) => p.name === 'wide' && p.value === 'color(display-p3 1 0 0)'), '[repro] …while a real color() token still enters the palette')
  const { ret: checked } = await capture(() => runLint({ root: tmp, audit: true }))
  const findings = [...checked.errors, ...checked.warnings].filter((f) => f.rule !== 'ghost-tokens').map((f) => `${f.file}:${f.line} ${f.rule} ${f.value}`)
  expect(same(findings, ['styles/a.scss:4 color-family-allowlist box-shadow: 0 0 2px rgba(black, .5)', 'styles/a.scss:5 color-family-allowlist outline-color: oklch(0.7 0.1 150)']), `[repro] dna check --audit flags the two real off-palette literals (rgba(black, .5) as 0.2.19 did) and nothing else (got ${JSON.stringify(findings)})`)

  // dna allow color / dna resolve refuse a non-colour call: exit 1, nothing written
  const identityPath = path.join(tmp, '.dna', 'identity.yaml')
  const before = fs.readFileSync(identityPath, 'utf8')
  const run = (...args) => spawnSync('node', [BIN, ...args], { cwd: tmp, encoding: 'utf8' })
  for (const v of ['color(primary)', 'rgb(a)', 'lab(foo)', 'hsl(brand)', 'rgba(brand, .5)', 'rgb(from b2)', 'rgb(from #125, r, g, b)']) {
    const a = run('allow', '--everywhere', 'color', v, '--as', 'helper', '--why', 'test')
    // #275: a `from …` call is refused by its own name, relative colour syntax
    const why = /\(from /.test(v) ? /is relative colour syntax \(relative-color-syntax\)/ : /not a recognized color form/
    expect(a.status === 1 && why.test(a.stderr + a.stdout), `[repro] dna allow color '${v}' exits 1 and says why (status ${a.status}: ${(a.stderr + a.stdout).trim().slice(0, 80)})`)
    // #275: `dna resolve` refuses a MALFORMED `from …` call too (it used to answer any one
    // as relative colour syntax, exit 0, on its prefix)
    const s = run('resolve', v)
    expect(s.status === 1, `[repro] dna resolve '${v}' exits 1 (status ${s.status}: ${(s.stderr + s.stdout).trim().slice(0, 80)})`)
  }
  expect(fs.readFileSync(identityPath, 'utf8') === before, '[repro] …and the identity is byte-for-byte what it was')
  // controls: the exit-code contract for real values is where it was
  expect(run('resolve', 'color(display-p3 1 0 0)').status === 0 && /wide/.test(run('resolve', 'COLOR(Display-P3  1 0 0)').stdout), '[repro control] dna resolve still resolves a real color() value, in any case and spacing')
  expect(run('resolve', 'rgb(1 2 3 / 50%)').status === 0, '[repro control] a real colour that is not a token is still "not a token", exit 0')
  expect(run('resolve', 'hsl(var(--primary))').status === 0, '[repro control] a colour function over a var() is still well-formed input, exit 0 (#147)')
  expect(run('resolve', 'oklch(from #123456 l c h)').status === 0, '[repro control] relative colour syntax is still answered, exit 0 (#218)')
  expect(run('resolve', 'rgba(black, .5)').status === 0, '[repro control] dna resolve answers for Sass rgba(<named colour>, alpha), exit 0')
  const named = run('allow', '--everywhere', 'color', 'rgba(black, .5)', '--as', 'scrim', '--why', 'test')
  expect(named.status === 0 && /scrim/.test(run('resolve', 'RGBA(Black, .5)').stdout), `[repro control] dna allow color adopts it, and it then resolves in any case (status ${named.status})`)
  const ok = run('allow', '--everywhere', 'color', 'oklch(0.7 0.1 150)', '--as', 'accent', '--why', 'test')
  expect(ok.status === 0 && /accent/.test(fs.readFileSync(identityPath, 'utf8')), `[repro control] dna allow color still adopts a real colour (status ${ok.status})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── 4. a colour next to `/` is an operand of division ──
{
  for (const [prop, value] of [
    ['color', '#888 / 2'], ['color', '#888/2'], ['color', '2 / #888'], ['color', '#888888 / 2'], ['color', 'rgb(1, 2, 3) / 2'], ['color', '2 / rgb(1, 2, 3)'],
    ['border', '1px solid #888 / 2'], ['box-shadow', '0 0 2px #888 / 2'], ['background', 'linear-gradient(#888 / 2, transparent)'], ['$half', '#888 / 2'],
  ]) expect(colorsOf(prop, value).length === 0, `[division] ${prop}: ${value} holds no colour literal (got ${JSON.stringify(colorsOf(prop, value))})`)
  // every `/` that CSS itself writes leaves the colours around it read
  for (const [prop, value, want] of [
    ['background', '#abcdef url(x.png) center / cover', ['#abcdef']],
    ['background', 'url(x.png) center / cover no-repeat #abcdef', ['#abcdef']],
    ['background', 'url(x.png) 0 0 / 10px 10px #abcdef', ['#abcdef']],
    ['background', 'center / cover linear-gradient(#abcdef, #fedcba)', ['#abcdef', '#fedcba']],
    ['color', 'rgb(0 0 0 / .5)', [normColor('rgb(0 0 0 / .5)')]],
    ['border', '1px solid rgb(0 0 0 / 50%)', [normColor('rgb(0 0 0 / 50%)')]],
    ['color', 'color(display-p3 1 0 0 / .5)', ['color(display-p3 1 0 0 / .5)']],
    ['box-shadow', '0 0 2px #abcdef, 0 0 4px #888 / 2', ['#abcdef']],
    ['mask', 'linear-gradient(#abcdef, transparent) center / contain', ['#abcdef']],
    ['border-image', 'linear-gradient(#abcdef, #fedcba) 30 / 10px', ['#abcdef', '#fedcba']],
  ]) expect(same(colorsOf(prop, value), want), `[division control] ${prop}: ${value} → ${JSON.stringify(want)} (got ${JSON.stringify(colorsOf(prop, value))})`)
  // a url() or a string between the colour and the `/` keeps them apart, for every reader
  for (const [prop, value] of [['border-image', '#c3c3c3 url(b.png) / 10px'], ['background', '#c3c3c3 url(x.png) / cover'], ['background', '#c3c3c3 url("x.png") / cover'], ['mask', '#c3c3c3 "a" / 2'], ['background', 'url(x.png) / cover, #c3c3c3'], ['fill', 'url(#abc) / 2 #c3c3c3']])
    expect(same(colorsOf(prop, value), ['#c3c3c3']), `[division control] ${prop}: ${value} → ["#c3c3c3"] (got ${JSON.stringify(colorsOf(prop, value))})`)
  expect(colorLiteralOccurrences('oklch(from #123456 l c h / .5)').length === 0 && same(colorsOf('outline', '1px solid oklch(from #123456 l c h / .5), #abcdef'), ['#abcdef']), '[division control] #275: nothing inside a relative colour is a literal, its alpha `/` included; a colour after it is read')
}

// ── 5. a hex inside a call that is not the colour function ──
{
  for (const [prop, value, want] of [
    ['color', 'color(#abcdef)', []],
    ['color', 'color(brand, #abcdef)', []],
    ['color', 'rgb(#abcdef)', []],
    ['border', '1px solid rgba(#abcdef, half)', []],
    ['background', 'linear-gradient(color(#abcdef), #fedcba)', ['#fedcba']],
    // the CSS function with something dna cannot evaluate inside it: read as before
    ['color', 'rgb(var(--c, #abcdef))', ['#abcdef']],
    ['color', 'rgba(var(--c, #abcdef), .5)', ['#abcdef']],
    ['color', 'rgb(calc(1 * 2) 2 3)', []],
    ['border', '1px solid rgb(calc(1 * 2) 2 3) #abcdef', ['#abcdef']],
    ['color', 'oklch(from #abcdef calc(l + .1) c h)', []], // #275: a relative colour's origin is not a literal
    // Sass's own hex form: the call and the hex inside it, as before
    ['color', 'rgba(#abcdef, .5)', [normColor('rgba(#abcdef, .5)'), '#abcdef']],
  ]) expect(same(colorsOf(prop, value), want), `[inner hex] ${prop}: ${value} → ${JSON.stringify(want)} (got ${JSON.stringify(colorsOf(prop, value))})`)
}

// ── 6. start and check agree on all of it ──
{
  const body = [
    ...NOT_COLOURS.filter((v) => !/[$@]/.test(v) && v !== 'rgb(1 2 3').map((v, i) => `.r${i} { color: ${v}; border-top: 1px solid ${v}; background: linear-gradient(${v}, transparent); }`),
    '.d1 { color: #a1a1a1 / 2; }', '.d2 { border: 1px solid #a2a2a2 / 2; }', '.d3 { color: 2 / #a3a3a3; }',
    '.h1 { color: color(#a4a4a4); }', '.h2 { color: rgb(#a5a5a5); }',
    ...[...MALFORMED_RELATIVE, 'rgb(from brand)', 'rgb(from b2)'].map((v, i) => `.m${i} { color: ${v}; border: 1px solid ${v}; box-shadow: 0 0 1px ${v}, 0 0 2px ${v}; }`),
    '.x1 { border: 1px solid #1234567; box-shadow: 0 0 1px #12345; }', '.x2 { border-image: #b7b7b7 url(b.png) / 10px; background: #b8b8b8 url(x.png) / cover; }',
    '.n1 { box-shadow: 0 0 2px rgba(black, .5); border: 1px solid rgba(brand, .5); color: black; }',
    '.k1 { color: #b1b1b1; }', '.k2 { background: #b2b2b2 url(x.png) center / cover; }', '.k3 { color: rgb(var(--c, #b3b3b3)); }',
    '.k4 { color: oklch(from #b4b4b4 l c h / .5); }', '.k5 { border-top: 1px solid color(line) #b5b5b5; }', '.k6 { color: hsl(10 50% 40%); }',
    '.k7 { outline-color: color(display-p3 1 0 0 / .5); }', '.k8 { outline-color: rgba(#b6b6b6, .5); }',
  ].join('\n') + '\n'
  const files = { 'styles/a.css': body, 'styles/b.scss': body, 'styles/c.less': body }
  const tmp = project('agree', files, { includePaths: ['styles'] })
  const r = await computeIdentity({ root: tmp })
  const startSet = new Set([...observedValues(r), ...skipsOf(r, 'unnamable-observed-color').map((s) => normColor(s.file))])
  const checkSet = new Set()
  for (const [f, src] of Object.entries(files))
    for (const it of resolverFor(f, { resolvers: 'auto' }).resolve(f, src, model)) if (it.kind === 'color' && it.hex) checkSet.add(it.hex)
  // #275: neither `#b4b4b4` (the origin of `.k4`'s relative colour) nor `#112233` (the origin
  // of the malformed ones in `.m*`) is a literal, for either tool
  const expected = ['#b1b1b1', '#b2b2b2', '#b3b3b3', '#b5b5b5', '#994433', 'color(display-p3 1 0 0 / .5)', normColor('rgba(#b6b6b6, .5)'), '#b6b6b6', '#b7b7b7', '#b8b8b8', 'rgba(black, .5)'].sort()
  expect(same([...checkSet].sort(), expected), `[agreement] dna check classifies exactly the fixture's real literals (got ${JSON.stringify([...checkSet].sort())})`)
  expect(same([...startSet].sort(), expected), `[agreement] dna start observes exactly the same set (got ${JSON.stringify([...startSet].sort())})`)
  expect(skipsOf(r, 'parse-error').length === 0, `[agreement] every fixture file parses (got ${JSON.stringify(skipsOf(r, 'parse-error'))})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

console.log(failures ? `\n✗ colour-fn-arguments: ${failures} failure(s)\n` : '\n✓ colour-fn-arguments: all checks passed\n')
process.exit(failures ? 1 : 0)
