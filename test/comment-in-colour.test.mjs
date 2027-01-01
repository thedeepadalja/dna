#!/usr/bin/env node
/**
 * Issue #320 — a CSS comment inside a colour function in a stylesheet used to hide the
 * value from `dna check` and `dna start` with no finding and no skip:
 * `rgb(/*a*\/from #a1b2c3 r g b)` was neither `relative-color-syntax` nor anything else.
 * It is now classified exactly like the comment-free value, in .css, .scss and .less —
 * `dna resolve` has done so since #275.
 *
 *   1. twins — for every colour form and every comment position (after `(`, after `from`,
 *      between channels, inside a nested call, inside a gradient, between arguments), the
 *      commented declaration and its comment-free twin produce the same IR items;
 *   2. the text — the label and the value a finding prints keep the author's comment (strip
 *      for classification, never for display), and a spacing / radius value is untouched;
 *   3. end to end — `dna start` + `dna check` over .css/.scss/.less: the commented value is
 *      reported as the comment-free one is, from the line it sits on.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { computeIdentity, runStart, runLint, runAllow, runDoctor } from '../core/index.mjs'
import { classifyCssDecl, resolverFor } from '../core/resolvers.mjs'
import { stripCssComments } from '../core/color-forms.mjs'
import { loadDefaultTypescript } from '../core/ts-capability.mjs'
import { setEngine } from '../core/engine.mjs'
// #694: learned is the default engine now; this test is about the old engine's behaviour, so it pins it
setEngine('old')
await loadDefaultTypescript()

let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg.replace(/ \(got[\s\S]*$/, '')}`) }
async function capture(fn) {
  const orig = console.log
  let out = ''
  console.log = (...a) => { out += a.join(' ') + '\n' }
  let ret
  try { ret = await fn() } finally { console.log = orig }
  return { out, ret }
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
console.log('\ncomment-in-colour (issue #320) — a comment inside a colour function is ignored when classifying a stylesheet value')

const model = { colorTokens: new Set(), varDefs: new Set(), fontTokens: new Map() }
// what a rule can see of an item — not the text, which legitimately differs by the comment
const shape = (it) => ({ kind: it.kind, hex: it.hex?.replace(/\s+/g, ''), token: it.token, computed: it.computed, px: it.px, isLiteral: it.isLiteral, argumentOf: it.argumentOf ? it.argumentOf.replace(/\/\*.*?\*\//g, '').replace(/\s+/g, '') : undefined, args: it.args?.length })
const items = (prop, value) => classifyCssDecl(prop, value, model, {}).map(shape)

// ── 1. twins ──
{
  // [commented, comment-free twin]; `color` unless a property is given
  const TWINS = [
    // relative colour: after `(`, after `from`, between channels, in a nested call
    ['rgb(/*a*/from #a1b2c3 r g b)', 'rgb(from #a1b2c3 r g b)'],
    ['rgb(/*a*/ from #a1b2c3 r g b)', 'rgb(from #a1b2c3 r g b)'],
    ['rgb( /* a */ from #a1b2c3 r g b)', 'rgb(from #a1b2c3 r g b)'],
    ['rgb(from/*a*/#a1b2c3 r g b)', 'rgb(from #a1b2c3 r g b)'],
    ['rgb(from /*a*/ #a1b2c3 r g b)', 'rgb(from #a1b2c3 r g b)'],
    ['rgb(from #a1b2c3/*a*/ r g b)', 'rgb(from #a1b2c3 r g b)'],
    ['rgb(from #a1b2c3 r/*a*/ g b)', 'rgb(from #a1b2c3 r g b)'],
    ['rgb(from #a1b2c3 r g /*a*/ b)', 'rgb(from #a1b2c3 r g b)'],
    ['rgb(from #a1b2c3 r g b /*a*/ / 50%)', 'rgb(from #a1b2c3 r g b / 50%)'],
    ['rgb(from #a1b2c3 r g b / /*a*/ 50%)', 'rgb(from #a1b2c3 r g b / 50%)'],
    ['rgb(from #a1b2c3 r g b)/*a*/', 'rgb(from #a1b2c3 r g b)'],
    ['/*a*/ rgb(from #a1b2c3 r g b)', 'rgb(from #a1b2c3 r g b)'],
    ['rgb(from rgb(/*n*/from #444444 r g b) r g b)', 'rgb(from rgb(from #444444 r g b) r g b)'],
    ['rgb(from rgb(from /*n*/ #444444 r g b) r g b)', 'rgb(from rgb(from #444444 r g b) r g b)'],
    ['rgb(from rgb(from #444444 r g b)/*n*/ r g b)', 'rgb(from rgb(from #444444 r g b) r g b)'],
    ['rgb(from var(/*n*/--ink) r g b)', 'rgb(from var(--ink) r g b)'],
    ['rgb(from hsl(from oklch(/*n*/from #8a0002 l c h) h s l) r g b / 50%)', 'rgb(from hsl(from oklch(from #8a0002 l c h) h s l) r g b / 50%)'],
    ['rgb(from rgb(1 2 /*n*/ 3) r g b)', 'rgb(from rgb(1 2 3) r g b)'],
    ['hsl(/*x*/from red h s l)', 'hsl(from red h s l)'],
    ['oklch(/*x*/from var(--ink) l c h / .5)', 'oklch(from var(--ink) l c h / .5)'],
    ['color(/*x*/from #123456 srgb r g b)', 'color(from #123456 srgb r g b)'],
    ['rgb(/*a*/from nonsense garbage)', 'rgb(from nonsense garbage)'], // malformed: still the one reading `dna check` gives any fn(from …)
    // the other colour forms
    ['hsl(/*x*/ 120 50% 50%)', 'hsl(120 50% 50%)'],
    ['hsl(120 /*x*/ 50% 50%)', 'hsl(120 50% 50%)'],
    ['hsla(120, 50%, 50%, /*x*/ .5)', 'hsla(120, 50%, 50%, .5)'],
    ['oklch(/*x*/ 0.7 0.1 150)', 'oklch(0.7 0.1 150)'],
    ['oklch(0.7 /*x*/ 0.1 150 / 50%)', 'oklch(0.7 0.1 150 / 50%)'],
    ['oklab(/*x*/ 0.7 0.1 0.1)', 'oklab(0.7 0.1 0.1)'],
    ['lab(/*x*/ 50% 20 20)', 'lab(50% 20 20)'],
    ['lch(50% /*x*/ 30 150)', 'lch(50% 30 150)'],
    ['hwb(/*x*/ 120 10% 10%)', 'hwb(120 10% 10%)'],
    ['color(/*x*/ srgb 1 0 0)', 'color(srgb 1 0 0)'],
    ['color(display-p3 /*x*/ 1 0 0 / .5)', 'color(display-p3 1 0 0 / .5)'],
    ['rgb(/*x*/ 1, 2, 3)', 'rgb(1, 2, 3)'],
    ['rgb(1, /*x*/ 2, 3)', 'rgb(1, 2, 3)'],
    ['rgb(1,2,3/*x*/)', 'rgb(1,2,3)'],
    ['rgba(1, 2, 3, /*x*/ .5)', 'rgba(1, 2, 3, .5)'],
    ['rgb(/*x*/ 1 2 3 / 50%)', 'rgb(1 2 3 / 50%)'],
    ['rgba(/*x*/ #abc, .5)', 'rgba(#abc, .5)'],
    ['rgba(#abc, /*x*/ .5)', 'rgba(#abc, .5)'],
    ['/*x*/ #a1b2c3', '#a1b2c3'],
    ['#a1b2c3 /*x*/', '#a1b2c3'],
    // not a colour at all: a comment must not make one
    ['rgb(/*x*/ 1, 2)', 'rgb(1, 2)'],
    ['transparent /*x*/', 'transparent'],
    // a var() reference: a comment touching the name is not part of it
    ['var(/*x*/--ink)', 'var(--ink)'],
    ['var(--ink/*x*/)', 'var(--ink)'],
  ]
  for (const [c, p] of TWINS) {
    const got = items('color', c)
    expect(same(got, items('color', p)), `[twin] color: ${c} — as ${p} (got ${JSON.stringify(got)}, plain ${JSON.stringify(items('color', p))})`)
  }
  // a comment-free value must come out as these, so a twin of two nothings cannot pass
  const want = {
    'rgb(from #a1b2c3 r g b)': ['relative-color-syntax'],
    'rgb(from rgb(from #444444 r g b) r g b)': ['relative-color-syntax'],
    'hsl(120 50% 50%)': ['color'], 'oklch(0.7 0.1 150)': ['color'], 'color(srgb 1 0 0)': ['color'], 'rgb(1, 2, 3)': ['color'], '#a1b2c3': ['color'],
  }
  for (const [v, kinds] of Object.entries(want)) {
    const k = items('color', v).map((it) => it.computed ?? it.kind)
    expect(same(k, kinds), `[control] color: ${v} is ${JSON.stringify(kinds)} (got ${JSON.stringify(k)})`)
  }

  // properties: shorthands, a gradient (a comment anywhere in it), a var() fallback, layered backgrounds
  const PROPS = [
    ['border', '1px solid rgb(/*a*/from #123456 r g b)', '1px solid rgb(from #123456 r g b)'],
    ['border', '1px /*a*/ solid #123456', '1px solid #123456'],
    ['box-shadow', '0 0 1px rgb(/*a*/ 1, 2, 3), inset 0 0 2px rgb(/*b*/from #123456 r g b)', '0 0 1px rgb(1, 2, 3), inset 0 0 2px rgb(from #123456 r g b)'],
    ['text-shadow', '0 1px 0 rgb(/*a*/from red r g b)', '0 1px 0 rgb(from red r g b)'],
    ['outline', '1px solid hsl(/*a*/ 120 50% 50%)', '1px solid hsl(120 50% 50%)'],
    ['filter', 'drop-shadow(0 0 2px rgb(/*a*/from #123456 r g b))', 'drop-shadow(0 0 2px rgb(from #123456 r g b))'],
    ['color', 'var(--missing, rgb(/*a*/from #123456 r g b))', 'var(--missing, rgb(from #123456 r g b))'],
    ['background', 'linear-gradient(/*a*/ 90deg, #111111, #222222)', 'linear-gradient(90deg, #111111, #222222)'],
    ['background', 'linear-gradient(90deg, /*a*/ #111111, #222222)', 'linear-gradient(90deg, #111111, #222222)'],
    ['background', 'linear-gradient(90deg, #111111 /*a*/ 10%, #222222)', 'linear-gradient(90deg, #111111 10%, #222222)'],
    ['background', 'linear-gradient(90deg, rgb(/*a*/ 1, 2, 3), #222222)', 'linear-gradient(90deg, rgb(1, 2, 3), #222222)'],
    ['background', 'linear-gradient(90deg, rgb(/*a*/from #123456 r g b), transparent 50%)', 'linear-gradient(90deg, rgb(from #123456 r g b), transparent 50%)'],
    ['background', 'linear-gradient(90deg, hsl(1 2% 3%)/*a*/, transparent)', 'linear-gradient(90deg, hsl(1 2% 3%), transparent)'],
    ['background', 'radial-gradient(circle /*a*/ at center, oklch(0.7 0.1 150), #222222)', 'radial-gradient(circle at center, oklch(0.7 0.1 150), #222222)'],
    ['background', 'url(x.png) /*a*/ #010101', 'url(x.png) #010101'],
    ['background', 'url(x.png), rgb(/*a*/ 1, 2, 3)', 'url(x.png), rgb(1, 2, 3)'],
    ['mask-image', 'linear-gradient(rgb(/*a*/from #123456 r g b), transparent)', 'linear-gradient(rgb(from #123456 r g b), transparent)'],
    ['color', 'color-mix(in srgb, rgb(/*a*/ 1, 2, 3) 40%, white)', 'color-mix(in srgb, rgb(1, 2, 3) 40%, white)'],
    ['fill', 'rgb(/*a*/from #123456 r g b)', 'rgb(from #123456 r g b)'],
    ['background-color', 'rgb(/*a*/from var(--ink) r g b)', 'rgb(from var(--ink) r g b)'],
    // a value with no colour in it is judged as it always was
    ['padding', '13px /*a*/ 15px', '13px /*a*/ 15px'],
    ['border-radius', '4px /*a*/ 13px', '4px /*a*/ 13px'],
  ]
  for (const [prop, c, p] of PROPS) {
    const got = items(prop, c), plain = items(prop, p)
    expect(same(got, plain), `[twin] ${prop}: ${c} — as ${p} (got ${JSON.stringify(got)}, plain ${JSON.stringify(plain)})`)
    expect(plain.length > 0 || prop === 'color', `[control] ${prop}: ${p} yields something (a pair of nothings proves nothing)`)
  }
}

// ── 2. the text printed back is the author's ──
{
  const text = (prop, value) => classifyCssDecl(prop, value, model, {}).map((it) => [it.raw, it.value])
  const [[raw, value]] = text('color', 'rgb(/*a*/from #a1b2c3 r g b)')
  expect(raw === 'color: rgb(/*a*/from #a1b2c3 r g b)' && value === 'rgb(/*a*/from #a1b2c3 r g b)', `[text] the label and the value keep the comment (got ${JSON.stringify([raw, value])})`)
  const r2 = text('box-shadow', '0 0 1px #111111, inset 0 0 2px rgb(/*a*/from #123456 r g b)')
  expect(r2.some(([, v]) => v === 'rgb(/*a*/from #123456 r g b)'), `[text] a relative colour inside a shorthand is printed with its comment, not blanked (got ${JSON.stringify(r2)})`)
  const r3 = text('background', 'linear-gradient(90deg, rgb(/*a*/from #123456 r g b), #abcdef)')
  expect(r3.some(([, v]) => v === 'rgb(/*a*/from #123456 r g b)') && r3.some(([r]) => /gradient stop #abcdef\)$/.test(r)), `[text] …and in a gradient stop (got ${JSON.stringify(r3)})`)
  const r4 = text('background', 'linear-gradient(90deg, rgb(/*a*/ 1, 2, 3), #abcdef)')
  expect(r4.some(([r]) => r.endsWith('(gradient stop rgb(/*a*/ 1, 2, 3))')), `[text] a literal's label names it as the author wrote it (got ${JSON.stringify(r4)})`)
  const r5 = text('border-color', 'rgb(/*a*/ 1, 2, 3) #abcdef')
  expect(r5.some(([r]) => r.endsWith('(colour rgb(/*a*/ 1, 2, 3))')) && r5.some(([r]) => r.endsWith('(colour #abcdef)')), `[text] …and a literal beside others is labelled as the author wrote it (got ${JSON.stringify(r5)})`)
  // a spacing / radius value is read as it always was: the comment stays in its label
  expect(same(text('padding', '13px /*a*/ 15px').map(([r]) => r), ['padding: 13px /*a*/ 15px (13px)', 'padding: 13px /*a*/ 15px (15px)']) && same(text('border-radius', '4px /*a*/ 13px').map(([r]) => r), ['border-radius: 4px /*a*/ 13px (4px)', 'border-radius: 4px /*a*/ 13px (13px)']), '[text] a spacing / radius value with a comment is untouched')
  expect(!r4.some(([r, v]) => /  {2,}/.test(`${r} ${v}`)), '[text] no blanked run of spaces reaches a label')
  expect(stripCssComments('a/*c*/b') === 'a b' && stripCssComments('a/*c*/b', { keepLength: true }) === 'a     b', '[strip] stripCssComments: one space by default, spaces of its own length with keepLength')
}

// ── 3. end to end, in .css .scss .less ──
{
  // the same four lines of the issue, per file type
  const body = (c) => [
    ':root { --ink: #111111; }',
    `.a { color: rgb(${c}from #a1b2c3 r g b); }`,
    `.b { color: rgb(${c} 1, 2, 3); }`,
    '.c { color: #a1b2c3; }',
  ].join('\n') + '\n'
  const files = (c) => ({ 'styles/app.css': body(c), 'styles/app.scss': body(c), 'styles/app.less': body(c) })
  const run = async (c, allow = false) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-comment-colour-'))
    fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), JSON.stringify({ includePaths: ['styles'], tokenSources: ['styles/app.css'] }))
    for (const [f, src] of Object.entries(files(c))) { fs.mkdirSync(path.dirname(path.join(tmp, f)), { recursive: true }); fs.writeFileSync(path.join(tmp, f), src) }
    const r = await computeIdentity({ root: tmp })
    await capture(() => runStart({ root: tmp }))
    if (allow) await runAllow({ root: tmp, axis: 'color', valueArg: 'rgb(1, 2, 3)', as: 'triple', why: 'test' }) // the comment-free spelling
    const { ret } = await capture(() => runLint({ root: tmp, audit: true }))
    const skipped = (ret.skipped?.values || []).filter((v) => v.reason === 'relative-color-syntax')
    const result = {
      findings: [...ret.errors, ...ret.warnings].filter((f) => f.rule !== 'ghost-tokens').map((f) => `${f.file}:${f.line} ${f.rule}`),
      relative: skipped.map((v) => `${v.file}:${v.line}`),
      observed: (r.structured?.palette || []).filter((p) => !p.declared).map((p) => p.value).sort(),
      byReason: ret.skipped?.valuesByReason?.['relative-color-syntax'],
    }
    const named = (r.skipped?.files ?? []).filter((s) => s.reason === 'relative-color-syntax').map((s) => s.file).sort()
    fs.rmSync(tmp, { recursive: true, force: true })
    return { ...result, named }
  }
  const plain = await run('')
  const commented = await run('/*c*/')
  expect(plain.relative.length === 3 && plain.byReason === 3, `[e2e] the comment-free control reports its relative colour in all three file types (got ${JSON.stringify(plain)})`)
  expect(same(commented.relative, plain.relative), `[e2e] dna check: the commented relative colour is reported at the same lines as the comment-free one (got ${JSON.stringify(commented.relative)}, plain ${JSON.stringify(plain.relative)})`)
  expect(same(commented.findings, plain.findings), `[e2e] dna check: the same findings, at the same lines (got ${JSON.stringify(commented.findings)}, plain ${JSON.stringify(plain.findings)})`)
  expect(same(plain.named, ['rgb(from #a1b2c3 r g b)']), `[e2e] the control: dna start names the comment-free relative colour (once: one text, three file types) (got ${JSON.stringify(plain.named)})`)
  expect(same(commented.observed, plain.observed) && same(commented.named, ['rgb(/*c*/from #a1b2c3 r g b)']), `[e2e] dna start: observes the same colours and names the relative colour, as the author wrote it (got ${JSON.stringify([commented.observed, commented.named])}, plain ${JSON.stringify([plain.observed, plain.named])})`)
  // a comment inside a value is no part of the colour: allowing `rgb(1, 2, 3)` legalises `rgb(/*c*/ 1, 2, 3)`
  const allowedPlain = await run('', true), allowedCommented = await run('/*c*/', true)
  expect(same(allowedCommented.findings, allowedPlain.findings) && !allowedCommented.findings.some((f) => /:3 /.test(f)), `[e2e] an adopted rgb(1, 2, 3) legalises the commented spelling on line 3 (got ${JSON.stringify(allowedCommented.findings)}, plain ${JSON.stringify(allowedPlain.findings)})`)
  expect(commented.findings.some((f) => /app\.css:3 /.test(f)), '[e2e] …and the comment-free `rgb(1, 2, 3)` on line 3 is still flagged (the control: a run that reports nothing proves nothing)')
}

// ── 4. custom-property definitions and var() consumption (#320) ──
{
  // a var() in a property no classifier reads is a ref by the resolver's leftover pass
  for (const c of ['/*x*/', '']) {
    const refs = resolverFor('a.css', { resolvers: 'auto' }).resolve('a.css', `.a { transition: var(${c}--ink); }\n`, model).filter((it) => it.kind === 'ref').map((it) => it.token)
    expect(same(refs, ['ink']), `[defs] transition: var(${c}--ink) is one ref to ink (got ${JSON.stringify(refs)})`)
  }
  const defs = (c) => [
    `:root { --a: rgb(${c}from #123456 r g b); --b: rgb(${c} 1, 2, 3); --c: #abcdef; --d: var(${c}--c); --used: #010203; --unused: #040506; --e: var(${c}--external); --text-main: #123456; --sp: 8px; --gap: var(${c}--sp); --sp2: 16px; --sp3: 24px; }`,
    `.x { color: var(${c}--used); transition: var(${c}--used); }`,
    `.y { color: var(${c}--text-main); }`,
    '.z { color: #abcdef; }',
  ].join('\n') + '\n'
  const run = async (c) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-comment-defs-'))
    fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), JSON.stringify({ includePaths: ['styles'], tokenSources: ['styles/tokens.css'] }))
    fs.mkdirSync(path.join(tmp, 'styles'))
    fs.writeFileSync(path.join(tmp, 'styles', 'tokens.css'), defs(c))
    const r = await computeIdentity({ root: tmp })
    await capture(() => runStart({ root: tmp }))
    const { ret } = await capture(() => runLint({ root: tmp, audit: true }))
    const out = {
      identity: fs.readFileSync(path.join(tmp, '.dna', 'identity.yaml'), 'utf8').replace(/\/\*c\*\//g, '').replace(/at: \S+/g, ''),
      palette: (r.structured?.palette || []).map((p) => `${p.name}=${p.value}`.replace(/\/\*c\*\//g, '')).sort(),
      skips: (r.skipped?.files || []).map((s) => `${s.file} ${s.reason} ${s.detail}`.replace(/\/\*c\*\//g, '')).sort(),
      findings: [...ret.errors, ...ret.warnings].map((f) => `${f.file}:${f.line} ${f.rule} ${f.value ?? ''}`.replace(/\/\*c\*\//g, '')).sort(),
    }
    fs.rmSync(tmp, { recursive: true, force: true })
    return out
  }
  const plain = await run(''), commented = await run('/*c*/')
  expect(plain.skips.some((s) => /^--a unclassified-value relative colour syntax/.test(s)), `[defs] the control: the plain relative-colour token is skipped as "relative colour syntax" (got ${JSON.stringify(plain.skips)})`)
  expect(same(commented.skips.map((s) => s.replace(/ {2,}/g, ' ')), plain.skips), `[defs] start: the commented definitions get the same skips, same reason and text (got ${JSON.stringify(commented.skips)}, plain ${JSON.stringify(plain.skips)})`)
  expect(commented.identity === plain.identity, '[defs] start: the identity record is the same')
  expect(same(commented.palette, plain.palette) && plain.palette.length >= 3, `[defs] start: the same palette (got ${JSON.stringify(commented.palette)}, plain ${JSON.stringify(plain.palette)})`)
  expect(same(commented.findings, plain.findings) && plain.findings.some((f) => /--unused|unused/.test(f)) && !plain.findings.some((f) => /--used\b/.test(f)), `[defs] check: var(/*c*/--used) consumes the token as var(--used) does — the same findings (got ${JSON.stringify(commented.findings)}, plain ${JSON.stringify(plain.findings)})`)
}

// ── 5. `/*` inside a string or url() is no comment (#320 review) ──
{
  // the modes the classifier uses leave a string and a url() alone; the default (dna resolve) is unchanged
  expect(stripCssComments('url("a/*.png") #f00 url("b/*/c.png")', { keepLength: true }) === 'url("a/*.png") #f00 url("b/*/c.png")', '[strings] keepLength: a /* in a quoted url() is kept')
  expect(stripCssComments('url(/img/*.png) #0f0 url(/img/x*/y.png)', { remove: true }) === 'url(/img/*.png) #0f0 url(/img/x*/y.png)', '[strings] remove: a /* in an unquoted url() is kept')
  expect(stripCssComments('"/* x" /*c*/ \'*/\' a', { remove: true }) === '"/* x"  \'*/\' a', '[strings] remove: strings kept, the real comment gone')
  expect(stripCssComments('"/* x" /*c*/ "*/"', { keepLength: true }) === '"/* x"       "*/"', '[strings] keepLength: strings kept, the real comment blanked to its length')
  expect(stripCssComments('a /* don\'t */ b "x"', { remove: true }) === 'a  b "x"', '[strings] an apostrophe inside a real comment is part of the comment')
  expect(stripCssComments('a/*c*/b') === 'a b' && stripCssComments('"/*" a "*/"') === '" "' , '[strings] the default mode is dna resolve\'s, unchanged: a plain regex')

  const STRADDLE = [
    ['background', 'url("a/*.png") #ff0000, url("b/*/c.png")', ['#ff0000']],
    ['background', 'url(/img/*.png) #00ff00, url(/img/x*/y.png)', ['#00ff00']],
    ['background', 'url("x/*") #fafafa url("*/")', ['#fafafa']],
    ['content', '"/* #123456 */"', []],
    ['background', "image-set('a/*.png' 1x) #ff0000, image-set('*/b.png' 2x)", ['#ff0000']], // single quotes, outside url()
    ['background', 'URL(a/*.png) #ff0000, URL(b*/c.png)', ['#ff0000']], // upper case URL()
    ['background', 'image-set("a\\"/*" 1x) #ff0000, image-set("*/" 2x)', ['#ff0000']], // an escaped quote inside a string
  ]
  const model2 = { colorTokens: new Set(), varDefs: new Set(), fontTokens: new Map() }
  const OK = '.ok { color: var(--ink); margin: var(--sp); }\n:root { --ink: #111111; --sp: 8px; }\n'
  for (const ext of ['css', 'scss']) {
    const src = OK + STRADDLE.map(([p, v], i) => `.c${i} { ${p}: ${v}; }`).join('\n') + '\n.m { margin: url("x/*") var(--sp) url("*/"); transition: url(/a/*.png) var(--ink) url(/b*/c.png); }\n'
    const f = `a.${ext}`
    const items = resolverFor(f, { resolvers: 'auto' }).resolve(f, src, model2)
    for (const [i, [p, v, want]] of STRADDLE.entries()) {
      const got = items.filter((it) => it.line === 3 + i && it.kind === 'color').map((it) => it.hex)
      expect(same(got, want), `[straddle .${ext}] ${p}: ${v} → ${JSON.stringify(want)} (got ${JSON.stringify(got)})`)
    }
    const refs = items.filter((it) => it.line === 3 + STRADDLE.length && it.kind === 'ref').map((it) => it.token).sort()
    expect(refs.includes('sp') && refs.includes('ink'), `[straddle .${ext}] a var() beside a /* in a url() is still a ref (got ${JSON.stringify(refs)})`)
  }

  // start/check agree on `#fafafa` (design law test 4), and the ghost-token pass counts the use
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-comment-straddle-'))
  fs.mkdirSync(path.join(tmp, 'styles'))
  fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), JSON.stringify({ includePaths: ['styles'], tokenSources: ['styles/tokens.css'] }))
  fs.writeFileSync(path.join(tmp, 'styles', 'tokens.css'), ':root { --ink: #111111; --sp: 8px; }\n')
  const body = '.ok { color: var(--ink); }\n.f { background: url("x/*") #fafafa url("*/"); }\n.m { margin: url("x/*") var(--sp) url("*/"); }\n.g { background: url(/img/*.png) #00ff00, url(/img/x*/y.png); }\n'
  fs.writeFileSync(path.join(tmp, 'styles', 'a.css'), body)
  const id = await computeIdentity({ root: tmp })
  const startHex = new Set(id.structured.palette.filter((p) => !p.declared).map((p) => p.value))
  const checkHex = new Set(resolverFor('a.css', { resolvers: 'auto' }).resolve('a.css', body, model2).filter((it) => it.kind === 'color' && it.hex).map((it) => it.hex))
  expect(startHex.has('#fafafa') && startHex.has('#00ff00') && checkHex.has('#fafafa') && checkHex.has('#00ff00'), `[straddle agreement] start observes and check classifies #fafafa and #00ff00 alike (start ${JSON.stringify([...startHex])}, check ${JSON.stringify([...checkHex])})`)
  await capture(() => runStart({ root: tmp }))
  const { ret } = await capture(() => runLint({ root: tmp, audit: true }))
  const found = [...ret.errors, ...ret.warnings]
  expect(!found.some((f) => f.rule === 'ghost-tokens' && /sp\b/.test(String(f.value ?? f.token ?? f.message ?? ''))), `[straddle e2e] --sp used beside a /* in a url() is not a ghost token (got ${JSON.stringify(found.filter((f) => f.rule === 'ghost-tokens').map((f) => f.value ?? f.message))})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── 6. an alias written with a comment still conflicts with a DTCG token (#320 review) ──
{
  const run = async (c) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-comment-dtcg-'))
    fs.mkdirSync(path.join(tmp, 'web'))
    fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), JSON.stringify({ includePaths: ['web'], tokenSources: ['web/tokens.css', 'web/tokens.json'] }))
    fs.writeFileSync(path.join(tmp, 'web', 'tokens.json'), JSON.stringify({ brand: { $type: 'color', $value: '#999999' }, same: { $type: 'color', $value: '#222222' }, gone: { $type: 'color', $value: '#333333' } }))
    fs.writeFileSync(path.join(tmp, 'web', 'tokens.css'), `:root { --base: #222222; --brand: var(${c}--base); --same: var(${c}--base); --gone: var(${c}--missing); }\n.x { color: var(--brand); background: var(--same); border-color: var(--gone); }\n`)
    const strip = (t) => String(t).replace(/\/\*c\*\//g, '').replace(/at: \S+/g, '').replace(/\d{4}-\d\d-\d\d/g, '').split(tmp).join('<tmp>')
    const s = await capture(() => runStart({ root: tmp }))
    const l = await capture(() => runLint({ root: tmp, audit: true, only: 'lint' }))
    const d = await runDoctor({ root: tmp })
    const out = {
      start: strip(s.out),
      identity: strip(fs.readFileSync(path.join(tmp, '.dna', 'identity.yaml'), 'utf8')),
      check: strip(l.out),
      doctor: strip(JSON.stringify(d.checks.map((k) => [k.id, k.status, k.detail ?? k.message ?? k.summary]))),
    }
    fs.rmSync(tmp, { recursive: true, force: true })
    return out
  }
  const plain = await run(''), commented = await run('/*c*/')
  expect(/conflicting-token-value|conflict/i.test(plain.start + plain.doctor), `[dtcg] the control: the plain alias conflicts with the DTCG token`)
  for (const k of ['start', 'identity', 'check', 'doctor'])
    expect(commented[k] === plain[k], `[dtcg] the commented alias gives the same ${k} as the plain one (differing lines: ${JSON.stringify(commented[k].split('\n').map((l, i) => [l, plain[k].split('\n')[i]]).filter(([a, b]) => a !== b).slice(0, 4))})`)
}

console.log(failures ? `\n✗ comment-in-colour: ${failures} failure(s)\n` : '\n✓ comment-in-colour: all checks passed\n')
process.exit(failures ? 1 : 0)
