#!/usr/bin/env node
/**
 * Issue #247 — `dna check` lints a colour literal in every position `dna start` observes
 * one.
 *
 * Before this, `dna check` read colours only from a fixed set of properties (`color`,
 * `background`, `border`, `box-shadow`, anything named `*color*`) and only in the shapes
 * those paths split out, while `dna start` recorded a hex from any property and any
 * position. Drift added later in `outline`, a per-side border, `text-shadow`, a
 * `drop-shadow()`, a vendor gradient, a `var()` fallback … was never flagged.
 *
 *   1. acceptance — each position: an off-palette literal is a `color-family-allowlist`
 *      finding; a palette value and a `var()` reference are not (stylesheet and JS/TS
 *      inline style alike);
 *   2. the finding's text names the literal and where it sat;
 *   3. the agreement test — on a fixture covering every position in `.css`, `.scss`,
 *      `.less` and a JS/TS style object, the set `dna start` observes EQUALS the set `dna check`
 *      classifies, and equals the literals the fixture writes. The README's "start
 *      records, check does not read" remainder is empty, and that is what is asserted;
 *   4. what neither tool reads stays unread by both (expressions, quoted text, `url()`
 *      bodies, the non-colour properties, a non-style JS key);
 *   5. controls — the positions `dna check` already read produce exactly the items they
 *      did, and a project whose literals are all palette values has no finding.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { computeIdentity, runStart, runLint, normColor } from '../core/index.mjs'
import { classifyCssDecl, resolverFor, RESOLVERS } from '../core/resolvers.mjs'
import { colorLiteralOccurrences } from '../core/color-forms.mjs'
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
console.log('\ncheck-colour-coverage (issue #247) — dna check lints a colour literal wherever dna start observes one')

function project(name, files, config) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `dna-colour-coverage-${name}-`))
  if (config) fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), JSON.stringify(config))
  for (const [f, c] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(tmp, f)), { recursive: true })
    fs.writeFileSync(path.join(tmp, f), c)
  }
  return tmp
}
const model = { colorTokens: new Set(), varDefs: new Set(), fontTokens: new Map() }
const itemsOf = (prop, value) => classifyCssDecl(prop, value, model, {})
const colorsOf = (prop, value) => itemsOf(prop, value).filter((it) => it.kind === 'color').map((it) => it.hex)
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const observedValues = (r) => new Set((r.structured?.palette || []).filter((p) => !p.declared).map((p) => String(p.value)))
const skipsOf = (r, reason) => (r.skipped?.files || []).filter((s) => s.reason === reason)
const hasTs = !!RESOLVERS.jsts

// Every position of the issue: [label, property, value with `@@` where the colour goes].
const CSS_POSITIONS = [
  ['outline', 'outline', '1px solid @@'],
  ['outline-color', 'outline-color', '@@'],
  ['border-top', 'border-top', '1px solid @@'],
  ['border-right', 'border-right', '1px solid @@'],
  ['border-bottom', 'border-bottom', '1px solid @@'],
  ['border-left', 'border-left', '1px solid @@'],
  ['border-block', 'border-block', '1px solid @@'],
  ['border-block-start', 'border-block-start', '1px solid @@'],
  ['border-block-end', 'border-block-end', '1px solid @@'],
  ['border-inline', 'border-inline', '1px solid @@'],
  ['border-inline-start', 'border-inline-start', '1px solid @@'],
  ['border-inline-end', 'border-inline-end', '1px solid @@'],
  ['border-top-color', 'border-top-color', '@@'],
  ['border-inline-start-color', 'border-inline-start-color', '@@'],
  ['text-shadow (first layer)', 'text-shadow', '0 0 2px @@, 1px 1px 0 var(--ink)'],
  ['text-shadow (second layer)', 'text-shadow', '0 0 2px var(--ink), 1px 1px 0 @@'],
  ['filter: drop-shadow()', 'filter', 'drop-shadow(0 0 2px @@)'],
  ['mask-image', 'mask-image', 'linear-gradient(@@, transparent)'],
  ['-webkit-mask-image', '-webkit-mask-image', 'linear-gradient(@@, transparent)'],
  ['column-rule', 'column-rule', '1px solid @@'],
  ['border-color, second colour', 'border-color', 'var(--ink) @@'],
  ['fill beside a url()', 'fill', 'url(#g) @@'],
  ['var() fallback', 'color', 'var(--missing, @@)'],
  ['color-mix() argument', 'color', 'color-mix(in srgb, @@ 40%, transparent)'],
  ['light-dark() argument', 'color', 'light-dark(@@, var(--ink))'],
  ['-webkit-linear-gradient stop', 'background', '-webkit-linear-gradient(top, @@, transparent)'],
  ['-moz-linear-gradient stop', 'background', '-moz-linear-gradient(top, @@, transparent)'],
  ['-webkit-radial-gradient stop', 'background-image', '-webkit-radial-gradient(center, @@, transparent)'],
  ['-moz-radial-gradient stop', 'background-image', '-moz-radial-gradient(center, @@, transparent)'],
  ['-webkit-gradient from()', 'background', '-webkit-gradient(linear, left top, left bottom, from(@@), to(transparent))'],
  ['-webkit-gradient to()', 'background', '-webkit-gradient(linear, left top, left bottom, from(transparent), to(@@))'],
  ['-webkit-gradient color-stop()', 'background', '-webkit-gradient(linear, left top, left bottom, color-stop(0.5, @@))'],
  ['IE progid: filter', 'filter', 'progid:DXImageTransform.Microsoft.gradient(startColorstr=@@, endColorstr=@@)'],
]
const JS_POSITIONS = [
  ['outline', 'outline', '1px solid @@'],
  ['outlineColor', 'outlineColor', '@@'],
  ['textShadow', 'textShadow', '0 0 2px @@'],
  ['borderTop', 'borderTop', '1px solid @@'],
  ['borderLeft', 'borderLeft', '1px solid @@'],
  ['borderInlineStart', 'borderInlineStart', '1px solid @@'],
  ['borderBottomColor', 'borderBottomColor', '@@'],
  ['filter', 'filter', 'drop-shadow(0 0 2px @@)'],
  ['maskImage', 'maskImage', 'linear-gradient(@@, transparent)'],
  ['WebkitMaskImage', 'WebkitMaskImage', 'linear-gradient(@@, transparent)'],
  ['columnRule', 'columnRule', '1px solid @@'],
  ['borderColor, second colour', 'borderColor', 'var(--ink) @@'],
  ['fill beside a url()', 'fill', 'url(#g) @@'],
  ['var() fallback', 'color', 'var(--missing, @@)'],
  ['vendor gradient', 'background', '-webkit-linear-gradient(top, @@, transparent)'],
  ["quoted kebab key 'text-shadow'", "'text-shadow'", '0 0 2px @@'],
]
const cssFile = (positions, colour) => positions.map(([, prop, value], i) => `.p${i} { ${prop}: ${value.replaceAll('@@', colour)}; }`).join('\n') + '\n'
const jsFile = (positions, colour) => positions.map(([, prop, value], i) => `export const s${i} = { ${prop}: ${JSON.stringify(value.replaceAll('@@', colour))} }`).join('\n') + '\n'

// ── 1. acceptance: every position, three ways ──
{
  const base = {
    'styles/tokens.css': ':root { --ink: #111111; }\n',
    'styles/base.css': '.z { color: var(--ink); }\n',
  }
  const tmp = project('accept', base, { includePaths: ['styles', 'ui'], tokenSources: ['styles/tokens.css'] })
  await capture(() => runStart({ root: tmp }))
  const write = (f, c) => { fs.mkdirSync(path.dirname(path.join(tmp, f)), { recursive: true }); fs.writeFileSync(path.join(tmp, f), c) }
  write('styles/off.css', cssFile(CSS_POSITIONS, '#abcdef'))
  write('styles/on.css', cssFile(CSS_POSITIONS, '#111111'))
  write('styles/ref.css', cssFile(CSS_POSITIONS, 'var(--ink)'))
  if (hasTs) {
    write('ui/off.ts', jsFile(JS_POSITIONS, '#abcdef'))
    write('ui/on.ts', jsFile(JS_POSITIONS, '#111111'))
    write('ui/ref.ts', jsFile(JS_POSITIONS, 'var(--ink)'))
  }
  const { ret } = await capture(() => runLint({ root: tmp, audit: true }))
  const findings = [...ret.errors, ...ret.warnings].filter((f) => f.rule !== 'ghost-tokens')
  const at = (file, line) => findings.filter((f) => f.file === file && f.line === line)
  CSS_POSITIONS.forEach(([label], i) => {
    const off = at('styles/off.css', i + 1)
    expect(off.length >= 1 && off.every((f) => f.rule === 'color-family-allowlist' && /#abcdef/.test(f.value)), `[css] ${label}: an off-palette literal is a color-family-allowlist finding (got ${JSON.stringify(off.map((f) => `${f.rule} ${f.value}`))})`)
    expect(at('styles/on.css', i + 1).length === 0, `[css] ${label}: a palette value is not a finding (got ${JSON.stringify(at('styles/on.css', i + 1).map((f) => f.value))})`)
    expect(at('styles/ref.css', i + 1).length === 0, `[css] ${label}: a var() reference is not a finding (got ${JSON.stringify(at('styles/ref.css', i + 1).map((f) => f.value))})`)
  })
  if (hasTs) JS_POSITIONS.forEach(([label], i) => {
    const off = at('ui/off.ts', i + 1)
    expect(off.length === 1 && off[0].rule === 'color-family-allowlist' && /#abcdef/.test(off[0].value), `[js] ${label}: an off-palette literal is a color-family-allowlist finding (got ${JSON.stringify(off.map((f) => `${f.rule} ${f.value}`))})`)
    expect(at('ui/on.ts', i + 1).length === 0, `[js] ${label}: a palette value is not a finding`)
    expect(at('ui/ref.ts', i + 1).length === 0, `[js] ${label}: a var() reference is not a finding`)
  })
  expect(ret.code === 1, '[accept] off-palette literals in these positions fail the check')
  // a hex argument of a colour function: the whole call is the literal (`rgba(#111111, .5)`
  // is not the palette's `#111111`); the hex inside it is read too, and — issue #263 —
  // reported WITH its call, in one finding that names it when it is off-palette as well
  write('styles/off.css', '.a { outline-color: rgba(#abcdef, .5); }\n.b { outline-color: rgba(#111111, .5); }\n')
  const { ret: arg } = await capture(() => runLint({ root: tmp, audit: true }))
  const argValues = arg.errors.filter((f) => f.file === 'styles/off.css').map((f) => `${f.line} ${f.value}`)
  expect(same(argValues, ['1 outline-color: rgba(#abcdef, .5) (argument #abcdef is not in the palette either)', '2 outline-color: rgba(#111111, .5)']), `[css] hex argument of a colour function: ONE finding per literal — the call, naming an off-palette hex inside it; a palette hex is not named (got ${JSON.stringify(argValues)})`)
  // the issue's own reproduction: four positions on one line, all flagged now
  write('styles/off.css', '.y{outline:1px solid #abcdef;border-top:1px solid #abcdef;text-shadow:0 0 2px #abcdef;background:-webkit-linear-gradient(top,#abcdef,#fedcba)}\n.z{color:#abcdef}\n')
  const { ret: repro } = await capture(() => runLint({ root: tmp, audit: true }))
  const reproFindings = repro.errors.filter((f) => f.file === 'styles/off.css')
  expect(reproFindings.filter((f) => f.line === 1).length === 5 && reproFindings.filter((f) => f.line === 2).length === 1, `[accept] the issue's reproduction: .y's five literals and .z are all flagged (got ${JSON.stringify(reproFindings.map((f) => `${f.line} ${f.value}`))})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── 2. the finding names the literal and its position ──
{
  const raws = (prop, value) => itemsOf(prop, value).filter((it) => it.kind === 'color').map((it) => it.raw)
  for (const [prop, value, want] of [
    ['outline', '1px solid #abcdef', ['outline: 1px solid #abcdef']],
    ['border-top', '1px solid #abcdef', ['border-top: 1px solid #abcdef']],
    ['text-shadow', '0 0 2px #abcdef, 1px 1px 0 #fedcba', ['text-shadow: 0 0 2px #abcdef, 1px 1px 0 #fedcba (colour #abcdef)', 'text-shadow: 0 0 2px #abcdef, 1px 1px 0 #fedcba (colour #fedcba)']],
    ['border-color', '#a1a1a1 #b2b2b2', ['border-color: #a1a1a1 #b2b2b2 (colour #a1a1a1)', 'border-color: #a1a1a1 #b2b2b2 (colour #b2b2b2)']],
    ['color', 'var(--x, #fff)', ['color: var(--x, #fff) (var() fallback #fff)']],
    ['filter', 'drop-shadow(0 0 2px #abcdef)', ['filter: drop-shadow(0 0 2px #abcdef) (drop-shadow() argument #abcdef)']],
    ['color', 'color-mix(in srgb, #aaaaaa 40%, white)', ['color: color-mix(in srgb, #aaaaaa 40%, white) (color-mix() argument #aaaaaa)']],
    ['mask-image', 'linear-gradient(#abcdef, transparent)', ['mask-image: linear-gradient(#abcdef, transparent) (gradient stop #abcdef)']],
    ['background', '-webkit-linear-gradient(top, #abcdef, #fedcba)', ['background: -webkit-linear-gradient(top, #abcdef, #fedcba) (gradient stop #abcdef)', 'background: -webkit-linear-gradient(top, #abcdef, #fedcba) (gradient stop #fedcba)']],
    ['background', '-webkit-gradient(linear, 0 0, 0 100%, from(#abcdef), to(#fedcba))', ['background: -webkit-gradient(linear, 0 0, 0 100%, from(#abcdef), to(#fedcba)) (gradient stop #abcdef)', 'background: -webkit-gradient(linear, 0 0, 0 100%, from(#abcdef), to(#fedcba)) (gradient stop #fedcba)']],
    // the whole call was already an item; its hex argument is now one too
    ['color', 'rgba(#fff, .5)', ['color: rgba(#fff, .5)', 'color: rgba(#fff, .5) (rgba() argument #fff)']],
  ]) expect(same(raws(prop, value), want), `[raw] ${prop}: ${value} → ${JSON.stringify(want)} (got ${JSON.stringify(raws(prop, value))})`)
  expect(same(colorsOf('text-shadow', '0 0 2px rgba(0, 0, 0, .5), 1px 1px 0 hsl(10 50% 40%)'), [normColor('rgba(0, 0, 0, .5)'), '#994433']), '[raw] a non-hex literal in a new position is read like a hex')
  expect(same(colorsOf('color', 'contrast-color(#fff)'), ['#ffffff']), `[raw] the color( at the end of contrast-color( is not a color() call (got ${JSON.stringify(colorsOf('color', 'contrast-color(#fff)'))})`)
}

// ── 2b. issue #263 — one labelling rule: the literal's INNERMOST enclosing construct ──
{
  const raws = (prop, value) => itemsOf(prop, value).filter((it) => it.kind === 'color').map((it) => it.raw)
  // (#291: a stylesheet label names the property as written)
  const label = (prop, value) => raws(prop, value).map((r) => (r.startsWith(`${prop}: ${value}`) ? r.slice(prop.length + 2 + value.length).trim() : `?? ${r}`))
  for (const [prop, value, want] of [
    // a literal inside another construct inside a gradient is named by the INNER construct
    // (each was "(gradient stop …)" before: a gradient anywhere above it won)
    ['background', 'linear-gradient(var(--a, #7c7c7c), #7b7b7b)', ['(gradient stop #7b7b7b)', '(var() fallback #7c7c7c)']],
    ['background', 'linear-gradient(color-mix(in srgb, #abcdef 40%, white), #fedcba)', ['(gradient stop #fedcba)', '(color-mix() argument #abcdef)']],
    ['mask-image', 'linear-gradient(light-dark(#abcdef, #fedcba), transparent)', ['(light-dark() argument #abcdef)', '(light-dark() argument #fedcba)']],
    ['background', 'linear-gradient(rgba(#abcdef, .5), #fedcba)', ['(gradient stop rgba(#abcdef, .5))', '(gradient stop #fedcba)', '(rgba() argument #abcdef)']],
    ['mask-image', 'linear-gradient(rgba(#abcdef, .5), transparent)', ['(gradient stop rgba(#abcdef, .5))', '(rgba() argument #abcdef)']],
    // a direct stop is still a gradient stop — standard, vendor, and the legacy helpers
    ['mask-image', 'linear-gradient(#abcdef, transparent)', ['(gradient stop #abcdef)']],
    ['background', '-webkit-gradient(linear, 0 0, 0 100%, from(#abcdef), color-stop(0.5, #fedcba))', ['(gradient stop #abcdef)', '(gradient stop #fedcba)']],
    // …but from()/to() are only that inside -webkit-gradient(); a bare group is looked through
    ['color', 'to(#abcdef)', ['(to() argument #abcdef)']],
    ['color', 'var(--x, (#abcdef))', ['(var() fallback #abcdef)']],
    // the issue's pair: a colour call at the top level is labelled the same whether or not
    // it holds a hex — one literal at the top level, so no label on either
    ['text-shadow', '0 1px 0 rgba(0, 0, 0, .6)', ['']],
    ['text-shadow', '0 1px 0 rgba(#fff, .6)', ['', '(rgba() argument #fff)']],
    ['outline', '1px solid rgba(#fff, .6)', ['', '(rgba() argument #fff)']],
    // two independent literals at the top level are each named, with or without a hex inside
    ['text-shadow', '0 1px 0 rgba(#fff, .6), 0 0 2px #abcdef', ['(colour rgba(#fff, .6))', '(rgba() argument #fff)', '(colour #abcdef)']],
    ['text-shadow', '0 1px 0 rgba(0, 0, 0, .6), 0 0 2px #abcdef', ['(colour rgba(0, 0, 0, .6))', '(colour #abcdef)']],
  ]) expect(same(label(prop, value), want), `[label] ${prop}: ${value} → ${JSON.stringify(want)} (got ${JSON.stringify(label(prop, value))})`)
}

// ── 2c. issue #263 — one finding per literal: a colour call and the hex inside it ──
{
  // the IR still carries BOTH (dna start observes the hex, and the two tools read one set);
  // the hex is marked as the call's argument and the call lists it
  const items = itemsOf('color', 'rgba(#abcdef, .5)')
  expect(items.length === 2 && items[0].hex === normColor('rgba(#abcdef, .5)') && items[1].hex === '#abcdef', `[one finding] the call and its hex argument are both IR items (got ${JSON.stringify(items.map((i) => i.hex))})`)
  expect(items[1].argumentOf === 'rgba(#abcdef, .5)' && same(items[0].args, [{ text: '#abcdef', hex: '#abcdef' }]) && items[0].argumentOf == null, `[one finding] the hex is marked argumentOf its call; the call lists it (got ${JSON.stringify([items[0].args, items[1].argumentOf])})`)
  const plain = itemsOf('color', '#abcdef')
  expect(plain.length === 1 && !('argumentOf' in plain[0]) && !('args' in plain[0]), '[one finding] a literal that is neither carries neither field')
  // in every position a call can sit: whole value, shorthand, box-shadow layer, gradient stop, background layer
  for (const [prop, value] of [['color', 'rgba(#abcdef, .5)'], ['border', '1px solid rgba(#abcdef, .5)'], ['box-shadow', '0 0 1px rgba(#abcdef, .5), 0 0 2px rgba(#fedcba, .5)'], ['background', 'linear-gradient(rgba(#abcdef, .5), transparent)'], ['background', 'url(x.png) rgba(#abcdef, .5)'], ['text-shadow', '0 0 1px rgba(#abcdef, .5)']]) {
    const its = itemsOf(prop, value).filter((it) => it.kind === 'color')
    const calls = its.filter((it) => !it.argumentOf), args = its.filter((it) => it.argumentOf)
    expect(calls.length >= 1 && calls.length === args.length && calls.every((c) => c.args?.length === 1) && args.every((a) => calls.some((c) => c.hex === normColor(a.argumentOf) && c.args[0].hex === a.hex)), `[one finding] ${prop}: ${value} — every call item lists exactly its own hex argument (got ${JSON.stringify(its.map((i) => [i.hex, i.argumentOf ?? null, i.args ?? null]))})`)
  }

  const base = { 'styles/tokens.css': ':root { --ink: #111111; }\n', 'styles/base.css': '.z { color: var(--ink); }\n' }
  const tmp = project('one-finding', base, { includePaths: ['styles', 'ui'], tokenSources: ['styles/tokens.css'], rules: { 'prefer-token': { severity: 'warn' } } })
  await capture(() => runStart({ root: tmp }))
  const write = (f, c) => { fs.mkdirSync(path.dirname(path.join(tmp, f)), { recursive: true }); fs.writeFileSync(path.join(tmp, f), c) }
  const lintOf = async () => {
    const { ret } = await capture(() => runLint({ root: tmp, audit: true }))
    return [...ret.errors.map((f) => ({ ...f, sev: 'error' })), ...ret.warnings.map((f) => ({ ...f, sev: 'warn' }))].filter((f) => f.file === 'styles/off.css' || f.file === 'ui/off.ts').map((f) => `${f.file.split('/')[1]}:${f.line} ${f.sev} ${f.rule} ${f.value}`)
  }
  write('styles/off.css', [
    '.a { color: rgba(#abcdef, .5); }',                                   // call off, hex off  → ONE error, naming the hex
    '.b { color: rgba(#111111, .5); }',                                   // call off, hex on   → one error, no naming
    '.c { text-shadow: 0 1px 0 rgba(#abcdef, .6); }',
    '.d { background: linear-gradient(rgba(#abcdef, .5), rgba(#111111, .5)); }',
    '.e { box-shadow: 0 0 1px rgba(#abcdef, .5), 0 0 2px rgba(#fedcba, .5); }',
    '.f { border: 1px solid rgba(#abcdef, .5); }',
    '',
  ].join('\n'))
  if (hasTs) write('ui/off.ts', "export const s = { color: 'rgba(#abcdef, .5)', textShadow: '0 1px 0 rgba(#abcdef, .6)' }\n")
  const got = await lintOf()
  const want = [
    'off.css:1 error color-family-allowlist color: rgba(#abcdef, .5) (argument #abcdef is not in the palette either)',
    'off.css:2 error color-family-allowlist color: rgba(#111111, .5)',
    'off.css:3 error color-family-allowlist text-shadow: 0 1px 0 rgba(#abcdef, .6) (argument #abcdef is not in the palette either)',
    'off.css:4 error color-family-allowlist background: linear-gradient(rgba(#abcdef, .5), rgba(#111111, .5)) (gradient stop rgba(#abcdef, .5)) (argument #abcdef is not in the palette either)',
    'off.css:4 error color-family-allowlist background: linear-gradient(rgba(#abcdef, .5), rgba(#111111, .5)) (gradient stop rgba(#111111, .5))',
    'off.css:5 error color-family-allowlist box-shadow: 0 0 1px rgba(#abcdef, .5), 0 0 2px rgba(#fedcba, .5) (argument #abcdef is not in the palette either)',
    'off.css:5 error color-family-allowlist box-shadow: 0 0 1px rgba(#abcdef, .5), 0 0 2px rgba(#fedcba, .5) (argument #fedcba is not in the palette either)',
    'off.css:6 error color-family-allowlist border: 1px solid rgba(#abcdef, .5) (argument #abcdef is not in the palette either)',
    ...(hasTs ? [
      'off.ts:1 error color-family-allowlist color: rgba(#abcdef, .5) (argument #abcdef is not in the palette either)',
      'off.ts:1 error color-family-allowlist textShadow: 0 1px 0 rgba(#abcdef, .6) (argument #abcdef is not in the palette either)',
    ] : []),
  ]
  expect(same([...got].sort(), [...want].sort()), `[one finding] each literal is one finding, on the call, naming an off-palette hex inside it (got ${JSON.stringify(got)})`)

  // one `dna allow` settles one literal: adopt the call, and nothing about it is flagged —
  // before, the hex inside it was a second error that needed a second adoption
  const { runAllow } = await import('../core/index.mjs')
  write('styles/off.css', '.a { color: rgba(#abcdef, .5); }\n')
  if (hasTs) fs.rmSync(path.join(tmp, 'ui'), { recursive: true, force: true })
  expect((await lintOf()).length === 1, '[one finding] before adoption: one error')
  const allowed = await runAllow({ root: tmp, axis: 'color', valueArg: 'rgba(#abcdef, .5)', as: 'veil', why: 'overlay' })
  const after = await lintOf()
  expect(allowed.code === 0 && same(after, ['off.css:1 warn prefer-token color: rgba(#abcdef, .5)']), `[one finding] after ONE dna allow of the call: no error left — only the opt-in prefer-token nudge, once (got ${JSON.stringify(after)})`)
  fs.rmSync(tmp, { recursive: true, force: true })

  // dna start still observes the hex exactly as before: it is named in the palette, the call is the unnamable skip
  const tmp2 = project('one-finding-start', { 'styles/a.css': '.a { color: rgba(#3050d0, .5); }\n' }, { includePaths: ['styles'] })
  const r = await computeIdentity({ root: tmp2 })
  expect(same([...observedValues(r)], ['#3050d0']) && same(skipsOf(r, 'unnamable-observed-color').map((s) => s.file), ['rgba(#3050d0, .5)']), `[one finding] dna start: the hex is observed and the call is the named unnamable skip, as before (got ${JSON.stringify([[...observedValues(r)], skipsOf(r, 'unnamable-observed-color').map((s) => s.file)])})`)
  fs.rmSync(tmp2, { recursive: true, force: true })
}

// ── 3. the agreement test ──
{
  // one distinct colour per position per file, so a position lost by either tool shows up by name
  const hexOf = (fileNo, i) => `#${fileNo}${String(i).padStart(2, '0')}a5c`
  const fixtureCss = (fileNo, positions) => positions.map(([, prop, value], i) => `.p${i} { ${prop}: ${value.replaceAll('@@', hexOf(fileNo, i))}; }`).join('\n') + '\n'
  const extraCss = [
    '.n1 { text-shadow: 0 0 2px rgba(1, 2, 3, .5); }',     // non-hex, unnamable: start skips it by name, check flags it
    '.n2 { outline: 1px solid hsl(10 50% 40%); }',          // hsl → #994433
    '.n3 { color: #7e7e7e / 2; }',                          // #256: a colour operand of `/` is division — read by neither tool
    '.n4 { color: oklch(from #7d7d7d l c h); }',            // #275: a relative colour's origin is read by neither tool
    '.n5 { background: linear-gradient(var(--a, #7c7c7c), #7b7b7b); }',
    '.n6 { outline-color: rgba(#7a7a7a, .5); }',               // the call (unnamable) and the hex inside it
  ].join('\n') + '\n'
  const extraExpected = [normColor('rgba(1, 2, 3, .5)'), '#994433', '#7c7c7c', '#7b7b7b', normColor('rgba(#7a7a7a, .5)'), '#7a7a7a']
  const scssOnly = '$brand: #5c5c5c;\n$map: (primary: #5d5d5d, nested: (deep: #5e5e5e));\n.s { border: { top: 1px solid #5f5f5f; } }\n'
  const scssExpected = ['#5c5c5c', '#5d5d5d', '#5e5e5e', '#5f5f5f']
  // LESS: a `@var: value;` definition is not a declaration (read by neither tool); an
  // entry of a detached ruleset is one, and both tools read it
  const lessOnly = '@brand: #6a6a6a;\n@map: { a: #6b6b6b; }\n.l { .mixin(#6c6c6c); border-left: 1px solid #6d6d6d; }\n'
  const lessExpected = ['#6b6b6b', '#6d6d6d']
  const files = {
    'styles/a.css': fixtureCss(1, CSS_POSITIONS) + extraCss,
    'styles/b.scss': fixtureCss(2, CSS_POSITIONS) + scssOnly,
    'styles/d.less': fixtureCss(4, CSS_POSITIONS) + lessOnly,
    ...(hasTs ? { 'ui/c.tsx': JS_POSITIONS.map(([, prop, value], i) => `export const s${i} = { ${prop}: ${JSON.stringify(value.replaceAll('@@', hexOf(3, i)))} }`).join('\n') + '\n' } : {}),
  }
  const expected = new Set([
    ...CSS_POSITIONS.flatMap((_, i) => [hexOf(1, i), hexOf(2, i), hexOf(4, i)]),
    ...(hasTs ? JS_POSITIONS.map((_, i) => hexOf(3, i)) : []),
    ...extraExpected, ...scssExpected, ...lessExpected,
  ])
  const tmp = project('agree', files, { includePaths: ['styles', 'ui'] })
  const r = await computeIdentity({ root: tmp })
  const startSet = new Set([...observedValues(r), ...skipsOf(r, 'unnamable-observed-color').map((s) => normColor(s.file))])
  const checkSet = new Set()
  for (const [f, src] of Object.entries(files))
    for (const it of resolverFor(f, { resolvers: 'auto' }).resolve(f, src, model)) if (it.kind === 'color' && it.hex) checkSet.add(it.hex)
  const onlyStart = [...startSet].filter((v) => !checkSet.has(v))
  const onlyCheck = [...checkSet].filter((v) => !startSet.has(v))
  // the README's "dna start records, dna check does not read" remainder: empty
  expect(onlyStart.length === 0, `[agreement] nothing dna start observes is unread by dna check — the remainder is empty (start-only: ${JSON.stringify(onlyStart)})`)
  expect(onlyCheck.length === 0, `[agreement] nothing dna check classifies is unobserved by dna start (check-only: ${JSON.stringify(onlyCheck)})`)
  const missing = [...expected].filter((v) => !checkSet.has(v))
  const extra = [...checkSet].filter((v) => !expected.has(v))
  expect(missing.length === 0 && extra.length === 0, `[agreement] the set is exactly the fixture's literals — every position, in .css, .scss, .less and a JS/TS style object (missing: ${JSON.stringify(missing)}, extra: ${JSON.stringify(extra)})`)
  expect(skipsOf(r, 'parse-error').length === 0, `[agreement] every fixture file parses (got ${JSON.stringify(skipsOf(r, 'parse-error'))})`)

  // end to end: straight after dna start, dna check flags only what start named as unnamable
  const { ret: started } = await capture(() => runStart({ root: tmp }))
  const { ret: checked } = await capture(() => runLint({ root: tmp, audit: true }))
  const unnamable = skipsOf(started, 'unnamable-observed-color').map((s) => s.file)
  const findings = [...checked.errors, ...checked.warnings].filter((f) => f.rule !== 'ghost-tokens')
  expect(same(unnamable, ['rgba(1, 2, 3, .5)', 'rgba(#7a7a7a, .5)']), `[agreement] dna start names the two unnamable literals (got ${JSON.stringify(unnamable)})`)
  expect(same(findings.map((f) => `${f.file}:${f.line} ${f.value}`), ['styles/a.css:34 text-shadow: 0 0 2px rgba(1, 2, 3, .5)', 'styles/a.css:39 outline-color: rgba(#7a7a7a, .5)']), `[agreement] after dna start, dna check flags those two literals and nothing else (got ${JSON.stringify(findings.map((f) => `${f.file}:${f.line} ${f.value}`))})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── 3b. dna start names observed colours in SOURCE order ──
// `dna start`'s hex pass routes a declaration's hex literals in the order they are
// written, ahead of the classifier's items (which come property-specific path first:
// a gradient's stops before a `var()` fallback inside it). The order decides which
// same-hue colour is `blue` and which `blue-2`, so it must not move.
{
  const tmp = project('order', { 'styles/a.css': '.a { background: linear-gradient(var(--a, #2040c0), #2848c8); }\n.b { color: rgba(#3050d0, .5); border-color: #3858d8 #4060e0; }\n' }, { includePaths: ['styles'] })
  const r = await computeIdentity({ root: tmp })
  const named = (r.structured?.palette || []).filter((p) => !p.declared).map((p) => `${p.name}=${p.value}`)
  expect(same(named, ['blue=#2040c0', 'blue-2=#2848c8', 'blue-3=#3050d0', 'blue-4=#3858d8', 'blue-5=#4060e0']), `[order] observed entries are named in source order (got ${JSON.stringify(named)})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── 3c. issue #275 — a relative colour, in every position, is one computed value to both tools ──
// A relative colour (`rgb(from #123456 r g b)`) used to be a plain literal in a `border` /
// `box-shadow` (and `unnamable-observed-color` to dna start), nothing at all in
// `text-shadow` / `outline` / a `var()` fallback / a `$var` over a named origin, and its
// origin hex was a second literal beside it. Now, in every position and file type: no
// colour item and no observed colour (the origin included), one `relative-color-syntax`
// item per relative colour, and dna start and dna check agree on all of it.
{
  // [label, property, value with `@@` where the relative colour goes]
  const REL_CSS = [
    ['color', 'color', '@@'],
    ['background', 'background', '@@'],
    ['background-color', 'background-color', '@@'],
    ['border', 'border', '1px solid @@'],
    ['border-top', 'border-top', '1px solid @@'],
    ['border-left', 'border-left', '2px dashed @@'],
    ['border-block-start', 'border-block-start', '1px solid @@'],
    ['border-color', 'border-color', 'var(--ink) @@'],
    ['box-shadow', 'box-shadow', '0 0 2px @@'],
    ['box-shadow, second layer', 'box-shadow', '0 0 2px var(--ink), inset 0 1px 0 @@'],
    ['text-shadow', 'text-shadow', '0 1px 0 @@'],
    ['outline', 'outline', '1px solid @@'],
    ['outline-color', 'outline-color', '@@'],
    ['filter: drop-shadow()', 'filter', 'drop-shadow(0 0 2px @@)'],
    ['mask', 'mask', 'linear-gradient(@@, transparent)'],
    ['mask-image', 'mask-image', 'linear-gradient(@@, transparent)'],
    ['var() fallback', 'color', 'var(--missing, @@)'],
    ['gradient stop', 'background', 'linear-gradient(90deg, @@, transparent 50%)'],
    ['column-rule', 'column-rule', '1px solid @@'],
  ]
  const REL_JS = [
    ['color', 'color', '@@'], ['border', 'border', '1px solid @@'], ['borderTop', 'borderTop', '1px solid @@'],
    ['boxShadow', 'boxShadow', '0 0 2px @@'], ['textShadow', 'textShadow', '0 1px 0 @@'], ['outline', 'outline', '1px solid @@'],
    ['filter', 'filter', 'drop-shadow(0 0 2px @@)'], ['maskImage', 'maskImage', 'linear-gradient(@@, transparent)'],
    ['background gradient stop', 'background', 'linear-gradient(@@, transparent)'], ['var() fallback', 'color', 'var(--missing, @@)'],
  ]
  const REL_CLASSES = ['bg', 'text', 'border', 'ring', 'from', 'fill']
  // three origins: a hex (which used to be observed), a named colour and a var() (which never were)
  const hexRel = (f, i) => `rgb(from #8${f}${String(i).padStart(2, '0')}c0 r g b / 50%)`
  const namedRel = () => 'hsl(from red h s calc(l - 10%))'
  const varRel = () => 'oklch(from var(--ink) l c h / .5)'
  const CONTROL = '.ctl { color: #c0ffee; }\n' // a real literal, so a scan that reads nothing cannot pass
  // a relative colour nested in another, two and three levels deep: still ONE item, and its
  // innermost origin is named by dna start like any other held literal
  const NESTED_2 = 'rgb(from rgb(from #8a0001 r g b) r g b)'
  const NESTED_3 = 'rgb(from hsl(from oklch(from #8a0002 l c h) h s l) r g b / 50%)'
  const NESTED = `.n2 { box-shadow: 0 0 1px ${NESTED_2}; }\n.n3 { border: 1px solid ${NESTED_3}; }\n`
  const css = (f, rel) => REL_CSS.map(([, p, v], i) => `.p${i} { ${p}: ${v.replaceAll('@@', rel(f, i))}; }`).join('\n') + '\n'
  const files = {
    'styles/hex.css': css(1, hexRel) + NESTED + CONTROL,
    'styles/named.css': css(2, namedRel) + CONTROL,
    'styles/var.css': css(3, varRel) + CONTROL,
    'styles/hex.scss': css(4, hexRel) + `$rel: ${hexRel(4, 99)};\n$named: ${namedRel()};\n` + CONTROL,
    'styles/hex.less': css(5, hexRel) + CONTROL,
    ...(hasTs ? {
      'ui/rel.tsx': REL_JS.map(([, k, v], i) => `export const s${i} = { ${k}: ${JSON.stringify(v.replaceAll('@@', hexRel(6, i)))} }`).join('\n') + '\n'
        + REL_CLASSES.map((p, i) => `export const C${i} = () => <div className="${p}-[${hexRel(7, i).replaceAll(' ', '_')}]" />`).join('\n') + '\n'
        + "export const ctl = { color: '#c0ffee' }\n",
    } : {}),
  }
  const relCount = (f) => (f.endsWith('.tsx') ? REL_JS.length + REL_CLASSES.length : REL_CSS.length + (f.endsWith('.scss') || f === 'styles/hex.css' ? 2 : 0))
  const tmp = project('relative', { 'styles/tokens.css': ':root { --ink: #111111; }\n', ...files }, { includePaths: ['styles', 'ui'], tokenSources: ['styles/tokens.css'] })

  // dna check's resolver: per line, exactly one computed item and no colour
  for (const [f, src] of Object.entries(files)) {
    const items = resolverFor(f, { resolvers: 'auto' }).resolve(f, src, model)
    const lines = src.split('\n').length - 2 // the control line is last
    const wrong = []
    for (let line = 1; line <= lines; line++) {
      const at = items.filter((it) => it.line === line)
      const rel = at.filter((it) => it.computed === 'relative-color-syntax')
      if (rel.length !== 1 || at.some((it) => it.kind === 'color')) wrong.push(`${line}: ${JSON.stringify(at.map((it) => it.computed ?? it.hex ?? it.token))}`)
    }
    expect(wrong.length === 0 && lines === relCount(f), `[relative] ${f}: every one of ${relCount(f)} positions is ONE relative-color-syntax item and no colour (wrong: ${JSON.stringify(wrong)})`)
    const varLines = items.filter((it) => it.computed && /from var\(--ink\)/.test(it.value))
    expect(varLines.every((it) => it.token === 'ink'), `[relative] ${f}: a var() origin is still counted as a use of the token (#218)`)
  }

  // the agreement: the colours start observes EQUAL the colours check classifies — the control only
  const r = await computeIdentity({ root: tmp })
  const startSet = new Set([...observedValues(r), ...skipsOf(r, 'unnamable-observed-color').map((s) => normColor(s.file))])
  const checkSet = new Set()
  for (const [f, src] of Object.entries(files))
    for (const it of resolverFor(f, { resolvers: 'auto' }).resolve(f, src, model)) if (it.kind === 'color' && it.hex) checkSet.add(it.hex)
  expect(same([...startSet].sort(), ['#c0ffee']) && same([...checkSet].sort(), ['#c0ffee']), `[relative agreement] dna start observes and dna check classifies the same colours — the control alone, no relative colour and no origin (start: ${JSON.stringify([...startSet])}, check: ${JSON.stringify([...checkSet])})`)
  // what start no longer observes is named: each relative colour holding a literal, once
  const named = skipsOf(r, 'relative-color-syntax').map((s) => s.file).sort()
  const wantNamed = [
    ...[1, 4, 5].flatMap((f) => REL_CSS.map((_, i) => hexRel(f, i))), hexRel(4, 99), NESTED_2, NESTED_3,
    ...(hasTs ? [...REL_JS.map((_, i) => hexRel(6, i)), ...REL_CLASSES.map((_, i) => hexRel(7, i))] : []),
  ].sort()
  expect(same(named, wantNamed), `[relative agreement] dna start names each relative colour holding a literal — its origin is not observed — and none over a named or var() origin (missing: ${JSON.stringify(wantNamed.filter((t) => !named.includes(t)))}, extra: ${JSON.stringify(named.filter((t) => !wantNamed.includes(t)))})`)
  expect(skipsOf(r, 'relative-color-syntax').every((s) => /seen in usage \(.+:\d+\)/.test(s.detail) && /is not an observed colour either/.test(s.detail)), '[relative agreement] …each with where it was seen and why')

  // end to end: after dna start, dna check flags nothing and accounts for every relative colour
  await capture(() => runStart({ root: tmp }))
  const { ret, out } = await capture(() => runLint({ root: tmp, audit: true }))
  const findings = [...ret.errors, ...ret.warnings].filter((f) => f.rule !== 'ghost-tokens')
  const total = Object.keys(files).reduce((n, f) => n + relCount(f), 0)
  expect(findings.length === 0, `[relative end-to-end] after dna start, dna check has no finding (got ${JSON.stringify(findings.map((f) => `${f.file}:${f.line} ${f.rule} ${f.value}`))})`)
  expect(ret.skipped?.valuesByReason?.['relative-color-syntax'] === total, `[relative end-to-end] …and reports all ${total} relative colours under relative-color-syntax (got ${ret.skipped?.valuesByReason?.['relative-color-syntax']})`)
  expect(new RegExp(`value\\(s\\) not resolved \\(${total} relative-color-syntax\\)`).test(out), '[relative end-to-end] …on the headline')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── 3b. a CSS comment inside a relative colour (#320) ──
// `rgb(/*a*/from #8a1001 r g b)` was neither a colour nor `relative-color-syntax` — it
// vanished from dna check and dna start. Now each commented position is ONE
// relative-color-syntax item, no colour, no observed origin, and the two tools agree.
{
  const COMMENTED = [
    ['color', 'color', 'rgb(/*a*/from #8a1001 r g b)'],
    ['after from', 'color', 'rgb(from /*a*/ #8a1002 r g b)'],
    ['between channels', 'background-color', 'rgb(from #8a1003 r /*a*/ g b)'],
    ['nested call', 'border', '1px solid rgb(from rgb(/*a*/from #8a1004 r g b) r g b)'],
    ['box-shadow', 'box-shadow', '0 0 2px oklch(/*a*/from #8a1005 l c h / .5)'],
    ['gradient stop', 'background', 'linear-gradient(90deg, hsl(/*a*/from #8a1006 h s l), transparent 50%)'],
    ['var() fallback', 'color', 'var(--missing, rgb(/*a*/from #8a1007 r g b))'],
  ]
  const css = COMMENTED.map(([, p, v], i) => `.q${i} { ${p}: ${v}; }`).join('\n') + '\n.ctl { color: #c0ffee; }\n'
  const files = { 'styles/c.css': css, 'styles/c.scss': css + '$rel: rgb(/*a*/from #8a1008 r g b);\n', 'styles/c.less': css }
  const tmp = project('commented', { 'styles/tokens.css': ':root { --ink: #111111; }\n', ...files }, { includePaths: ['styles'], tokenSources: ['styles/tokens.css'] })
  for (const [f, src] of Object.entries(files)) {
    const items = resolverFor(f, { resolvers: 'auto' }).resolve(f, src, model)
    const want = COMMENTED.length
    const wrong = []
    for (let line = 1; line <= want; line++) {
      const at = items.filter((it) => it.line === line)
      if (at.filter((it) => it.computed === 'relative-color-syntax').length !== 1 || at.some((it) => it.kind === 'color')) wrong.push(`${line}: ${JSON.stringify(at.map((it) => it.computed ?? it.hex ?? it.token))}`)
    }
    expect(wrong.length === 0, `[commented relative] ${f}: every one of ${want} positions is ONE relative-color-syntax item and no colour (wrong: ${JSON.stringify(wrong)})`)
  }
  const r = await computeIdentity({ root: tmp })
  const startSet = new Set([...observedValues(r), ...skipsOf(r, 'unnamable-observed-color').map((s) => normColor(s.file))])
  const checkSet = new Set()
  for (const [f, src] of Object.entries(files))
    for (const it of resolverFor(f, { resolvers: 'auto' }).resolve(f, src, model)) if (it.kind === 'color' && it.hex) checkSet.add(it.hex)
  expect(same([...startSet].sort(), ['#c0ffee']) && same([...checkSet].sort(), ['#c0ffee']), `[commented agreement] dna start observes and dna check classifies the same colours — the control alone (start: ${JSON.stringify([...startSet])}, check: ${JSON.stringify([...checkSet])})`)
  const named = skipsOf(r, 'relative-color-syntax').map((s) => s.file).sort()
  // postcss itself drops a comment set off by spaces from the declaration value (those two are
  // named without it); a comment touching a paren or a token is kept
  const wantNamed = ['rgb(/*a*/from #8a1001 r g b)', 'rgb(from  #8a1002 r g b)', 'rgb(from #8a1003 r  g b)', 'rgb(from rgb(/*a*/from #8a1004 r g b) r g b)', 'oklch(/*a*/from #8a1005 l c h / .5)', 'hsl(/*a*/from #8a1006 h s l)', 'rgb(/*a*/from #8a1007 r g b)', 'rgb(/*a*/from #8a1008 r g b)'].sort()
  expect(same(named, wantNamed), `[commented agreement] dna start names each commented relative colour holding a literal, as written (missing: ${JSON.stringify(wantNamed.filter((t) => !named.includes(t)))}, extra: ${JSON.stringify(named.filter((t) => !wantNamed.includes(t)))})`)
  await capture(() => runStart({ root: tmp }))
  const { ret } = await capture(() => runLint({ root: tmp, audit: true }))
  const findings = [...ret.errors, ...ret.warnings].filter((f) => f.rule !== 'ghost-tokens')
  const total = COMMENTED.length * 3 + 1
  expect(findings.length === 0 && ret.skipped?.valuesByReason?.['relative-color-syntax'] === total, `[commented end-to-end] after dna start, dna check has no finding and reports all ${total} commented relative colours (got ${JSON.stringify(findings.map((f) => `${f.file}:${f.line} ${f.rule}`))}, ${ret.skipped?.valuesByReason?.['relative-color-syntax']})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── 4. what neither tool reads ──
{
  const unread = [
    ['outline', '1px solid darken(#123456, 10%)'],          // #242: an argument of a preprocessor function
    ['text-shadow', '0 0 2px (#abcdef + #111)'],            // #242: colour arithmetic
    ['border-top', '1px solid rgba($c, .5)'],               // #242: a colour function over a variable
    ['border-top', '1px solid rgba(#fff, $alpha)'],
    ['filter', "progid:DXImageTransform.Microsoft.gradient(startColorstr='#80abcdef', endColorstr=\"#abcdef\")"], // quoted text
    ['mask-image', 'url(#abc)'], ['fill', 'url(sprite.svg#abcdef)'], // a url() body is not a colour
    ['content', '"x" #abcdef'], ['font-family', '#abcdef'], ['grid-template-areas', '"a" #abcdef'], // the non-colour properties
    ['--brand', '#abcdef'],                                 // a custom property is a definition, not usage
    ['outline', '1px solid #12345'],                        // not a hex length
  ]
  for (const [prop, value] of unread) expect(colorsOf(prop, value).length === 0, `[unread] check reads no colour from ${prop}: ${value} (got ${JSON.stringify(colorsOf(prop, value))})`)
  const tmp = project('unread', { 'styles/a.css': unread.filter(([p]) => p !== '--brand').map(([p, v], i) => `.u${i} { ${p}: ${v}; }`).join('\n') + '\n' }, { includePaths: ['styles'] })
  const r = await computeIdentity({ root: tmp })
  const seen = [...observedValues(r), ...skipsOf(r, 'unnamable-observed-color').map((s) => s.file)]
  expect(seen.length === 0, `[unread] …and dna start observes none of them either (got ${JSON.stringify(seen)})`)
  fs.rmSync(tmp, { recursive: true, force: true })
  // an unclosed call (only a JS string can hold one) is not read; a stray `)` hides nothing
  expect(colorLiteralOccurrences('linear-gradient(#abcdef, #fedcba').length === 0, '[unread] a value that leaves a call open yields no literal')
  expect(same(colorsOf('color', '#abcdef)'), ['#abcdef']), '[unread] a stray closing paren does not hide a literal')
  if (hasTs) {
    const js = "export const link = { href: '#fade', id: '#abcdef', title: '#abc', content: '#abcdef', mask: '(999) 999-9999', padding: '4px' }\n"
    const items = RESOLVERS.jsts.resolve('a.ts', js, model).filter((it) => it.kind === 'color')
    expect(items.length === 0, `[unread] a JS key that is not a colour-bearing CSS property is not read as a style (got ${JSON.stringify(items.map((i) => i.raw))})`)
    // a PascalCase key is a column or record name, not a CSS property — only a real vendor
    // prefix (`WebkitMaskImage`, `MozBoxShadow`, `msFilter`) is stripped and lower-cased
    const rows = "export const rows = [{ Name: 'Crimson', Color: '#abcdef', Background: '#abcdef', Border: '1px solid #abcdef', Filter: '#abcdef', Fill: '#abcdef', Stroke: '#abcdef', Outline: '#abcdef', Mask: '#abcdef' }]\n"
    const rowItems = RESOLVERS.jsts.resolve('rows.ts', rows, model).filter((it) => it.kind === 'color')
    expect(rowItems.length === 0, `[unread] a PascalCase data key (Color, Background, Filter, Fill, …) is not a CSS property (got ${JSON.stringify(rowItems.map((i) => i.raw))})`)
    const prefixed = "export const s = { WebkitMaskImage: 'linear-gradient(#a1b2c3, transparent)', MozBoxShadow: '0 0 1px #a2b3c4', msFilter: 'drop-shadow(0 0 1px #a3b4c5)', webkitTextStrokeColor: '#a4b5c6' }\n"
    const prefixedHex = RESOLVERS.jsts.resolve('p.ts', prefixed, model).filter((it) => it.kind === 'color').map((it) => it.hex)
    expect(same(prefixedHex, ['#a1b2c3', '#a2b3c4', '#a3b4c5', '#a4b5c6']), `[unread] …while a vendor-prefixed key is still read (got ${JSON.stringify(prefixedHex)})`)
  }
}

// ── 5. controls: positions already read are unchanged ──
{
  const shape = (prop, value) => itemsOf(prop, value).map((it) => `${it.kind}|${it.hex ?? it.token ?? it.px}|${it.raw}`)
  for (const [prop, value, want] of [
    ['color', '#fff', ['color|#ffffff|color: #fff']],
    ['background-color', 'rgba(0, 0, 0, .5)', ['color|rgba(0, 0, 0, .5)|background-color: rgba(0, 0, 0, .5)']],
    ['border', '1px solid #e0e0e0', ['color|#e0e0e0|border: 1px solid #e0e0e0']],
    ['box-shadow', '0 1px 2px rgba(0,0,0,.1), inset 0 0 0 1px #ddd', ['color|rgba(0,0,0,.1)|box-shadow: 0 1px 2px rgba(0,0,0,.1), inset 0 0 0 1px #ddd', 'color|#dddddd|box-shadow: 0 1px 2px rgba(0,0,0,.1), inset 0 0 0 1px #ddd']],
    ['background', 'linear-gradient(160deg, #3a3e3b, #181b19 50%)', ['color|#3a3e3b|background: linear-gradient(160deg, #3a3e3b, #181b19 50%) (gradient stop #3a3e3b)', 'color|#181b19|background: linear-gradient(160deg, #3a3e3b, #181b19 50%) (gradient stop #181b19)']],
    ['background', 'url(x.png) #010101', ['color|#010101|background: url(x.png) #010101 (colour layer #010101)']],
    ['background', 'linear-gradient(var(--a), #3a3e3b), var(--b)', ['ref|a|background: linear-gradient(var(--a), #3a3e3b), var(--b)', 'color|#3a3e3b|background: linear-gradient(var(--a), #3a3e3b), var(--b) (gradient stop #3a3e3b)', 'ref|b|background: linear-gradient(var(--a), #3a3e3b), var(--b)']],
    ['color', 'var(--ink)', ['ref|ink|color: var(--ink)']],
    ['outline', '1px solid var(--ink)', []],
    ['padding', '8px', ['spacing|8|padding: 8px']],
    ['border-radius', '4px', ['radius|4|border-radius: 4px']],
    ['width', '100px', []],
  ]) expect(same(shape(prop, value), want), `[control] ${prop}: ${value} → ${JSON.stringify(want)} (got ${JSON.stringify(shape(prop, value))})`)

  // a project whose literals in the new positions are all palette values: no finding
  const tmp = project('palette-only', {
    'styles/tokens.css': ':root { --ink: #111111; --edge: #222222; }\n',
    'styles/app.css': cssFile(CSS_POSITIONS, '#111111') + '.q { outline: 1px solid var(--edge); text-shadow: 0 1px 0 #222222; }\n',
    ...(hasTs ? { 'ui/a.ts': jsFile(JS_POSITIONS, '#222222') } : {}),
  }, { includePaths: ['styles', 'ui'], tokenSources: ['styles/tokens.css'] })
  await capture(() => runStart({ root: tmp }))
  const { ret } = await capture(() => runLint({ root: tmp, audit: true }))
  expect(ret.errors.length === 0 && ret.warnings.length === 0 && ret.code === 0, `[control] palette values in every position: no finding (got ${JSON.stringify([...ret.errors, ...ret.warnings].map((f) => `${f.file}:${f.line} ${f.rule} ${f.value}`))})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

console.log(failures ? `\n✗ check-colour-coverage: ${failures} failure(s)\n` : '\n✓ check-colour-coverage: all checks passed\n')
process.exit(failures ? 1 : 0)
