#!/usr/bin/env node
/**
 * Issue #263 — the rendered check's in-page assertion (`inspect`, render/rendered.mjs)
 * with tokens NAMED like members of Object.prototype.
 *
 * `inspect` looked token names up in plain objects: `fontMap[name]` and
 * `colorExpected[name]`. So on a correctly rendered page `text-constructor` "expected" a
 * font-size of `function Object() { [native code] }px` and `bg-__proto__` a background of
 * `{}` — false violations, whether or not a token of that name exists (`text-valueOf`,
 * `data-ds-size="hasOwnProperty"`) — and a real `--__proto__` colour was never verified.
 *
 * No browser is needed: `inspectInPage` is the exact function `page.evaluate` receives
 * (`pickColorForm` + `inspect`, stitched), run here against a stub DOM. Its arguments are
 * built the way `runRendered` builds them, from the real `buildModel` of a project that
 * declares the four names.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runStart, runAllow, buildModel, loadConfig } from '../core/index.mjs'
import { inspectInPage, pickColorForm } from '../render/rendered.mjs'

async function quiet(fn) { const o = console.log; console.log = () => {}; try { return await fn() } finally { console.log = o } }
let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
console.log('\nrendered-prototype-names (issue #263) — the in-page assertion with tokens named constructor / toString / hasOwnProperty / __proto__')

// ── the project: four colour tokens and four type steps under those names ──
const COLOURS = [['constructor', '#112233', 'rgb(17, 34, 51)'], ['toString', '#223344', 'rgb(34, 51, 68)'], ['hasOwnProperty', '#334455', 'rgb(51, 68, 85)'], ['__proto__', '#445566', 'rgb(68, 85, 102)'], ['ink', '#101010', 'rgb(16, 16, 16)']]
const SIZES = [['constructor', 18], ['toString', 19], ['hasOwnProperty', 21], ['__proto__', 22], ['body', 16]]
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-rendered-proto-'))
fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), JSON.stringify({ includePaths: ['components'], tokenSources: ['styles/*.css'] }))
fs.mkdirSync(path.join(tmp, 'styles')); fs.mkdirSync(path.join(tmp, 'components'))
fs.writeFileSync(path.join(tmp, 'styles/tokens.css'), `:root { ${COLOURS.map(([n, v]) => `--${n}: ${v};`).join(' ')} --valueOf: 12px; }\n`)
fs.writeFileSync(path.join(tmp, 'components/a.css'), `.a { ${COLOURS.map(([n]) => `color: var(--${n});`).join(' ')} }\n`)
await quiet(() => runStart({ root: tmp }))
for (const [n, px] of SIZES) await quiet(() => runAllow({ everywhere: true, root: tmp, axis: 'type', valueArg: String(px), as: n, why: 'type step' }))
const model = await buildModel(loadConfig(tmp), tmp)
// exactly what runRendered passes into the page
const fontMap = JSON.parse(JSON.stringify(Object.fromEntries(model.fontTokens))) // …after crossing into the page as JSON
const colorNames = [...model.colorTokens].filter((n) => model.varDefs.has(n))
expect(SIZES.every(([n, px]) => model.fontTokens.get(n) === px) && COLOURS.every(([n]) => colorNames.includes(n)), `[setup] the model holds the four names as type steps and as probed colours (font ${JSON.stringify([...model.fontTokens])}, colours ${JSON.stringify(colorNames)})`)
expect(Object.keys(fontMap).includes('__proto__') && fontMap.constructor === 18, '[setup] the font map that reaches the page has all four as own keys')

// ── a stub page ──
const RGB = Object.fromEntries(COLOURS.map(([n, , rgb]) => [n, rgb]))
function page(elements, { declared = COLOURS.map(([n]) => n) } = {}) {
  const el = ({ tag = 'p', classes = [], size, fontSize = '16px', color = 'rgb(0, 0, 0)', backgroundColor = 'rgba(0, 0, 0, 0)' }) => ({
    tagName: tag.toUpperCase(), id: '', textContent: classes.join(' ') || `size ${size}`, classList: classes,
    getAttribute: (a) => (a === 'data-ds-size' ? size ?? null : null), computed: { fontSize, color, backgroundColor },
  })
  const els = elements.map(el)
  const root = {
    isRoot: true, appendChild() {},
    querySelectorAll: (sel) => (sel === '[data-ds-size]' ? els.filter((e) => e.getAttribute('data-ds-size') != null) : els),
  }
  const probe = { isProbe: true, style: { color: '' }, remove() {} }
  return {
    document: { querySelector: () => root, body: root, createElement: () => probe },
    getComputedStyle: (e) => {
      if (e.isRoot) return { getPropertyValue: (p) => { const n = p.slice(2); return declared.includes(n) ? COLOURS.find(([c]) => c === n)[1] : '' } }
      if (e.isProbe) { const n = /^var\(--(.+)\)$/.exec(e.style.color)?.[1]; return { color: n && Object.hasOwn(RGB, n) ? RGB[n] : 'rgba(0, 0, 0, 0)' } }
      return e.computed
    },
    CSS: { supports: (prop, value) => prop === 'color' && /^#[0-9a-f]{6}$/.test(value) },
  }
}
function inspectOn(stub, args = {}) {
  const saved = { document: globalThis.document, getComputedStyle: globalThis.getComputedStyle, CSS: globalThis.CSS }
  Object.assign(globalThis, stub)
  try { return inspectInPage({ fontMap, colorNames, rootSelector: 'body', ...args }) }
  finally { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete globalThis[k]; else globalThis[k] = v } }
}
const brief = (r) => r.violations.map((v) => `${v.cls} ${v.prop}: expected ${v.expected}, got ${v.got}`)

// ── a CORRECT page: every token class and role renders its own value ──
{
  const correct = [
    ...SIZES.map(([n, px]) => ({ classes: [`text-${n}`], fontSize: `${px}px`, ...(RGB[n] ? { color: RGB[n] } : {}) })),
    ...SIZES.map(([n, px]) => ({ size: n, fontSize: `${px}px` })),
    ...COLOURS.map(([n, , rgb]) => ({ classes: [`bg-${n}`], backgroundColor: rgb })),
    ...COLOURS.filter(([n]) => !SIZES.some(([s]) => s === n)).map(([n, , rgb]) => ({ classes: [`text-${n}`], color: rgb })),
  ]
  const r = inspectOn(page(correct))
  expect(r.violations.length === 0, `[correct] a correctly rendered page has no violation (got ${JSON.stringify(brief(r))})`)
  expect(JSON.stringify(r.colorUnverifiable) === '["valueOf"]', `[correct] every declared colour token was verified, --__proto__ included; only the LENGTH token --valueOf is listed as unverifiable (unverifiable: ${JSON.stringify(r.colorUnverifiable)})`)
  // 5 text-size + 4 text-colour on the same elements + 5 roles + 5 backgrounds + 1 text-ink
  expect(r.checked === 20, `[correct] every one of them was actually checked — nothing skipped (checked ${r.checked}, expected 20)`)
}
// ── a WRONG page: each of the four names reports its real violation, with real expected values ──
{
  const wrong = [
    ...SIZES.slice(0, 4).map(([n]) => ({ classes: [`text-${n}`], fontSize: '99px', color: 'rgb(9, 9, 9)' })),
    ...SIZES.slice(0, 4).map(([n]) => ({ size: n, fontSize: '99px' })),
    ...COLOURS.slice(0, 4).map(([n]) => ({ classes: [`bg-${n}`], backgroundColor: 'rgb(9, 9, 9)' })),
  ]
  const got = brief(inspectOn(page(wrong)))
  const want = [
    ...SIZES.slice(0, 4).map(([n, px]) => `data-ds-size="${n}" role-size: expected ${px}px, got 99px`),
    ...SIZES.slice(0, 4).flatMap(([n, px]) => [`text-${n} font-size: expected ${px}px, got 99px`, `text-${n} color: expected ${RGB[n]}, got rgb(9, 9, 9)`]),
    ...COLOURS.slice(0, 4).map(([n, , rgb]) => `bg-${n} background: expected ${rgb}, got rgb(9, 9, 9)`),
  ]
  expect(JSON.stringify([...got].sort()) === JSON.stringify([...want].sort()), `[wrong] each name reports its real violations — size, role, text colour and background — with the token's own value as "expected" (got ${JSON.stringify(got)})`)
  expect(!got.some((l) => /function|\[object|native code|undefined|\{\}/.test(l)), '[wrong] no "expected" value is a stringified Object.prototype member')
}
// ── names that are NOT tokens: nothing to check, so nothing is reported ──
{
  const strangers = ['valueOf', 'isPrototypeOf', 'toLocaleString', 'propertyIsEnumerable', '__defineGetter__', '__lookupSetter__']
  const els = [...strangers.flatMap((n) => [{ classes: [`text-${n}`] }, { classes: [`bg-${n}`] }, { size: n }])]
  const r = inspectOn(page(els))
  expect(r.violations.length === 0 && r.checked === 0, `[strangers] text-/bg-/data-ds-size naming an Object.prototype member that is no token: not checked, no violation (checked ${r.checked}, got ${JSON.stringify(brief(r))})`)
  // …and with NO tokens of those names in the project at all, the four are strangers too
  const none = inspectOn(page([...COLOURS.slice(0, 4).flatMap(([n]) => [{ classes: [`text-${n}`] }, { classes: [`bg-${n}`] }, { size: n }])]), { fontMap: { body: 16 }, colorNames: ['ink'] })
  expect(none.violations.length === 0 && none.checked === 0, `[strangers] in a project without such tokens, text-constructor / bg-__proto__ / data-ds-size="toString" are not checked either (checked ${none.checked}, got ${JSON.stringify(brief(none))})`)
}
// ── a token whose value the probe cannot resolve is LISTED, never silently skipped ──
{
  const r = inspectOn(page([{ classes: ['bg-__proto__'], backgroundColor: 'rgb(1, 2, 3)' }, { classes: ['bg-constructor'], backgroundColor: 'rgb(1, 2, 3)' }], { declared: ['toString', 'hasOwnProperty', 'ink'] }))
  expect(r.colorUnverifiable.includes('__proto__') && r.colorUnverifiable.includes('constructor') && r.colorUnverifiable.length === 3, `[unverifiable] --__proto__ and --constructor, undeclared on the page, are listed as unverifiable (got ${JSON.stringify(r.colorUnverifiable)})`)
  expect(r.violations.length === 0 && r.checked === 0, `[unverifiable] …and classes naming them are not judged against an invented value (got ${JSON.stringify(brief(r))})`)
  for (const [n] of COLOURS.slice(0, 4)) expect(pickColorForm(n, '#112233', (p, v) => /^#/.test(v)) === `var(--${n})` && pickColorForm(n, '', () => true) === null, `[unverifiable] pickColorForm(${n}) picks var(--${n}) for a full colour and null for an undeclared one`)
}
fs.rmSync(tmp, { recursive: true, force: true })

console.log(failures ? `\n✗ rendered-prototype-names: ${failures} failure(s)\n` : '\n✓ rendered-prototype-names: all checks passed\n')
process.exit(failures ? 1 : 0)
