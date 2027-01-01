#!/usr/bin/env node
/**
 * Issue #724 — the render probe read a colour token's custom property from the token's NAME:
 * `colorNames` was `model.colorTokens` ∩ `model.varDefs`, so a Tailwind theme colour whose key is
 * not its variable (`'text-semantic': { error: 'hsl(var(--text-error))' }`, `'on-dark': { DEFAULT:
 * 'var(--on-dark-fg)' }`) was "no declared custom property — not render-checkable" and never
 * checked, and every custom property was a colour token, so `--radius` and two lengths were listed
 * as "colour token(s) not verifiable by the render probe".
 *
 * `renderColorPlan` (render/rendered.mjs) now takes each theme colour's value as written and reads
 * the variables in it; a custom property is a colour only by the identity's palette or a colour
 * value. `resolveColorExpr` is the in-page resolution of such a value. No browser: the plan is built
 * from a real `buildModel` of a fixture project, and `inspectInPage` (the exact function
 * `page.evaluate` receives) runs against a stub DOM, as in rendered-prototype-names.test.mjs.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runStart, buildModel, loadConfig } from '../core/index.mjs'
import { renderColorPlan, resolveColorExpr, colorUndeclaredNotice, colorNotProbedLine, colorUnresolvedLine, inspectInPage } from '../render/rendered.mjs'

async function quiet(fn) { const o = console.log, e = console.error; console.log = () => {}; console.error = () => {}; try { return await fn() } finally { console.log = o; console.error = e } }
let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
console.log('\nrender-probe-vars-724 — the render probe reads each colour\'s variable from its value; non-colour tokens are not colours')

// ── the project ──────────────────────────────────────────────────────────────────────────
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-render-vars-724-'))
fs.mkdirSync(path.join(tmp, 'styles')); fs.mkdirSync(path.join(tmp, 'components'))
fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), JSON.stringify({ includePaths: ['components'], tokenSources: ['styles/*.css', 'tailwind.config.cjs'] }))
fs.writeFileSync(path.join(tmp, 'styles/tokens.css'), `:root {
  --text-error: 0 84% 60%;
  --text-alert: 38 92% 50%;
  --border-error: 0 72% 51%;
  --on-dark-fg: #fafafa;
  --brand: var(--ocean);
  --ocean: #0077cc;
  --mix-a: #ff0000;
  --mix-b: #0000ff;
  --ink: #101010;
  --radius: 0.5rem;
  --shell-header-height: 56px;
  --shell-nav-height: 3rem;
}
`)
fs.writeFileSync(path.join(tmp, 'tailwind.config.cjs'), `module.exports = {
  content: ['./components/**/*.tsx'],
  theme: { extend: {
    colors: {
      'text-semantic': { error: 'hsl(var(--text-error))', alert: 'hsl(var(--text-alert))' },
      'border-semantic': { error: 'hsl(var(--border-error))' },
      'on-dark': { DEFAULT: 'var(--on-dark-fg)', muted: 'var(--on-dark-muted, #cccccc)' },
      surface: { raised: { DEFAULT: 'rgb(var(--surface-raised) / <alpha-value>)' } },
      primary: 'var(--brand)',
      mixed: 'color-mix(in srgb, var(--mix-a) 50%, var(--mix-b))',
      plain: '#123456',
      ghost: 'currentColor',
    },
    borderRadius: { lg: 'var(--radius)' },
  } },
}
`)
fs.writeFileSync(path.join(tmp, 'components/a.tsx'), 'export const A = () => <p className="text-text-semantic-error bg-on-dark rounded-lg">a</p>\n')
await quiet(() => runStart({ root: tmp }))
const cfg = loadConfig(tmp)
const model = await quiet(() => buildModel(cfg, tmp))
expect(model.tokenConfig?.loaded === true, `[setup] the theme config loaded (got ${JSON.stringify(model.tokenConfig)})`)
const plan = renderColorPlan(model, cfg)
const byName = new Map(plan.colors.map((c) => [c.name, c]))
const show = (n) => JSON.stringify(byName.get(n) ?? null)

// ── 1. key ≠ variable: the variable comes from the value, wrapped or bare ────────────────
{
  const e = byName.get('text-semantic-error')
  expect(e?.expr === 'hsl(var(--text-error))' && JSON.stringify(e.vars) === '["text-error"]', `wrapped var(): text-semantic-error is checked from hsl(var(--text-error)) (got ${show('text-semantic-error')})`)
  expect(byName.get('text-semantic-alert')?.vars?.[0] === 'text-alert', `text-semantic-alert reads --text-alert (got ${show('text-semantic-alert')})`)
  expect(byName.get('border-semantic-error')?.vars?.[0] === 'border-error', `border-semantic-error reads --border-error (got ${show('border-semantic-error')})`)
  const d = byName.get('on-dark')
  expect(d?.expr === 'var(--on-dark-fg)' && JSON.stringify(d.vars) === '["on-dark-fg"]', `DEFAULT + bare var(): on-dark is checked from var(--on-dark-fg) (got ${show('on-dark')})`)
  const names = plan.colors.flatMap((c) => [c.prop, ...(c.vars ?? [])]).filter(Boolean)
  expect(!names.includes('text-semantic-error') && !names.includes('on-dark') && !names.includes('border-semantic-error'), `no variable is built from a token key (variables read: ${JSON.stringify(names)})`)
}

// ── 2. nested keys, a fallback, <alpha-value>, an alias, two vars, a literal ─────────────
{
  expect(byName.get('on-dark-muted')?.expr === 'var(--on-dark-muted, #cccccc)' && JSON.stringify(byName.get('on-dark-muted').vars) === '["on-dark-muted"]', `var() with a fallback keeps the fallback in the value (got ${show('on-dark-muted')})`)
  expect(byName.get('surface-raised')?.expr === 'rgb(var(--surface-raised) / 1)', `three-level nesting with DEFAULT, <alpha-value> read as 1 (got ${show('surface-raised')})`)
  expect(JSON.stringify(byName.get('primary')?.vars) === '["brand"]', `an alias: primary reads --brand (which the page resolves through --ocean) (got ${show('primary')})`)
  expect(JSON.stringify(byName.get('mixed')?.vars) === '["mix-a","mix-b"]', `color-mix() of two variables reads both (got ${show('mixed')})`)
  const p = byName.get('plain')
  expect(p?.expr === '#123456' && p.vars.length === 0, `a literal colour is checked as written, with no variable (got ${show('plain')})`)
  expect(plan.notProbed.length === 1 && plan.notProbed[0].name === 'ghost' && /depends on the element/.test(plan.notProbed[0].reason), `currentColor is named as not render-checkable, with why (got ${JSON.stringify(plan.notProbed)})`)
  const line = colorNotProbedLine(plan.notProbed)
  expect(line?.startsWith('⚠ 1 colour token(s) not render-checkable: ghost (its theme value "currentColor" depends on the element it is used on)'), `the not-probed line names it (got ${JSON.stringify(line)})`)
}

// ── 3. custom properties: colours by the identity's axis, never a radius or a length ─────
{
  for (const n of ['text-error', 'on-dark-fg', 'ink', 'ocean', 'brand']) expect(byName.get(n)?.prop === n, `colour custom property --${n} is checked under its own name (got ${show(n)})`)
  for (const n of ['radius', 'shell-header-height', 'shell-nav-height']) {
    expect(!byName.has(n), `--${n} is not in the colour list`)
    expect(plan.nonColour.includes(n), `--${n} is classified as not a colour`)
  }
  const undeclared = colorUndeclaredNotice(model.colorTokens, plan.covered)
  const listed = undeclared?.list ?? []
  expect(!listed.some((n) => ['radius', 'shell-header-height', 'shell-nav-height', 'text-semantic-error', 'on-dark', 'primary'].includes(n)), `no theme colour and no length is "no declared custom property" (got ${JSON.stringify(listed)})`)
  // the identity's axis decides: a custom property the palette holds is a colour whatever its value says
  const withPalette = renderColorPlan(model, { ...cfg, identity: { ...cfg.identity, palette: { ...cfg.identity.palette, radius: { value: '#000000' } } } })
  expect(withPalette.colors.some((c) => c.name === 'radius' && c.prop === 'radius'), 'a palette entry is a colour by the identity, even with a non-colour value')
  // with no identity (a JSON config alone), the value decides
  const noIdentity = renderColorPlan(model, { ...cfg, identity: null })
  expect(!noIdentity.colors.some((c) => c.name === 'radius') && noIdentity.colors.some((c) => c.name === 'ink'), 'without an identity a custom property is a colour by its value')
}

// ── 4. resolveColorExpr: the page-side resolution ────────────────────────────────────────
{
  const vals = { 'text-error': '0 84% 60%', 'on-dark-fg': '#fafafa', brand: '#0077cc', 'mix-a': '#ff0000', 'mix-b': '#0000ff' }
  const lookup = (n) => vals[n] ?? ''
  const supports = (prop, v) => prop === 'color' && !/var\(/i.test(v) && (/^#[0-9a-f]{6}$/i.test(v) || /^(hsl|rgb|color-mix)\(.*\)$/i.test(v)) && !/^hsl\(#/.test(v)
  const r = (e) => resolveColorExpr(e, lookup, supports)
  expect(r('hsl(var(--text-error))').value === 'hsl(0 84% 60%)', `wrapped: hsl(var(--text-error)) → hsl(0 84% 60%) (got ${JSON.stringify(r('hsl(var(--text-error))'))})`)
  expect(r('var(--on-dark-fg)').value === '#fafafa', 'bare: var(--on-dark-fg) → #fafafa')
  expect(r('var(--on-dark-muted, #cccccc)').value === '#cccccc', 'unset with a fallback → the fallback')
  expect(r('var(--on-dark-fg, #cccccc)').value === '#fafafa', 'set with a fallback → the value')
  expect(r('var(--nope, var(--brand))').value === '#0077cc', 'a nested var() in the fallback is resolved')
  expect(r('color-mix(in srgb, var(--mix-a) 50%, var(--mix-b))').value === 'color-mix(in srgb, #ff0000 50%, #0000ff)', 'two variables in color-mix() are both resolved')
  expect(r('#123456').value === '#123456', 'a literal is its own value')
  const miss = r('rgb(var(--surface-raised) / 1)')
  expect(miss.value == null && miss.why === '--surface-raised is not set on the page', `an unset variable with no fallback is named (got ${JSON.stringify(miss)})`)
  const two = r('color-mix(in srgb, var(--x1), var(--x2))')
  expect(two.why === '--x1, --x2 are not set on the page', `every unset variable is named (got ${JSON.stringify(two)})`)
  const bad = resolveColorExpr('hsl(var(--on-dark-fg))', lookup, supports)
  expect(bad.value == null && /not a colour/.test(bad.why), `a value that does not come to a colour says what it came to (got ${JSON.stringify(bad)})`)
  expect(r('hsl(var(--text-error').why === 'its var() is not closed', 'an unclosed var() is named, never read')
  expect(/not a colour/.test(r('hsl(var(--text-error)').why), 'an unclosed colour function around a closed var() is not a colour')
}

// ── 5. in the page: inspectInPage checks the classes the theme declares ──────────────────
{
  const VALS = { 'text-error': '0 84% 60%', 'text-alert': '38 92% 50%', 'border-error': '0 72% 51%', 'on-dark-fg': '#fafafa', brand: '#0077cc', ocean: '#0077cc', 'mix-a': '#ff0000', 'mix-b': '#0000ff', ink: '#101010', radius: '0.5rem', 'shell-header-height': '56px', 'shell-nav-height': '3rem' }
  const supports = (prop, v) => prop === 'color' && !/var\(/i.test(v) && (/^#[0-9a-f]{6}$/i.test(v) || /^(hsl|rgb|color-mix)\(.*\)$/i.test(v))
  const subst = (v) => v.replace(/hsl\(var\(--([\w-]+)\)\)/g, (_, n) => `hsl(${VALS[n]})`).replace(/var\(--([\w-]+)\)/g, (_, n) => VALS[n] ?? '')
  const els = [
    { classes: ['text-text-semantic-error'], color: 'hsl(0 84% 60%)' }, // right
    { classes: ['bg-on-dark'], backgroundColor: '#000000' }, // wrong: on-dark is #fafafa
    { classes: ['text-plain'], color: '#123456' },
    { classes: ['text-ink'], color: '#101010' },
  ].map(({ classes, color = 'rgb(0, 0, 0)', backgroundColor = 'rgba(0, 0, 0, 0)' }) => ({ tagName: 'P', id: '', textContent: classes.join(' '), classList: classes, getAttribute: () => null, computed: { fontSize: '16px', color, backgroundColor } }))
  const root = { isRoot: true, appendChild() {}, querySelectorAll: (sel) => (sel === '[data-ds-size]' ? [] : els) }
  const probe = { isProbe: true, style: { color: '' }, remove() {} }
  const stub = {
    document: { querySelector: () => root, body: root, createElement: () => probe },
    getComputedStyle: (e) => {
      if (e.isRoot) return { getPropertyValue: (p) => VALS[p.slice(2)] ?? '' }
      if (e.isProbe) return { color: subst(e.style.color) }
      return e.computed
    },
    CSS: { supports },
  }
  const saved = { document: globalThis.document, getComputedStyle: globalThis.getComputedStyle, CSS: globalThis.CSS }
  Object.assign(globalThis, stub)
  let res
  try { res = inspectInPage({ fontMap: {}, colors: JSON.parse(JSON.stringify(plan.colors)), rootSelector: 'body' }) }
  finally { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete globalThis[k]; else globalThis[k] = v } }
  const v = res.violations.map((x) => `${x.cls} ${x.prop}: expected ${x.expected}, got ${x.got}`)
  expect(res.checked === 4, `every theme and custom-property colour class on the page is checked (checked ${res.checked})`)
  expect(v.length === 1 && v[0] === 'bg-on-dark background: expected #fafafa, got #000000', `only the wrong on-dark background is a violation (got ${JSON.stringify(v)})`)
  expect(res.colorUnverifiable.length === 0, `no colour custom property is unverifiable — no radius or length among them (got ${JSON.stringify(res.colorUnverifiable)})`)
  const unresolved = res.colorUnresolved.map((u) => u.name)
  expect(JSON.stringify(unresolved) === '["surface-raised"]', `only surface-raised (--surface-raised is set nowhere) did not resolve (got ${JSON.stringify(res.colorUnresolved)})`)
  const line = colorUnresolvedLine(res.colorUnresolved)
  expect(line === '⚠ 1 colour token(s) not verifiable by the render probe (the theme value did not resolve to a colour on the page): surface-raised — rgb(var(--surface-raised) / 1): --surface-raised is not set on the page', `the unresolved line names the token, its value and why (got ${JSON.stringify(line)})`)
  // the older argument shape still works (each name its own custom property)
  Object.assign(globalThis, stub)
  try { res = inspectInPage({ fontMap: {}, colorNames: ['ink'], rootSelector: 'body' }) }
  finally { for (const [k, v2] of Object.entries(saved)) { if (v2 === undefined) delete globalThis[k]; else globalThis[k] = v2 } }
  expect(res.checked === 1 && res.violations.length === 0, `colorNames still reads each name as its own custom property (checked ${res.checked})`)
}

// ── 6. wiring: runRendered builds the probe's list from the plan ─────────────────────────
{
  const src = fs.readFileSync(new URL('../render/rendered.mjs', import.meta.url), 'utf8')
  expect(/const colorPlan = renderColorPlan\(model, dsCfg\)/.test(src), 'runRendered builds the colour plan from the model and the loaded config')
  expect(/evaluateArgs: \{ fontMap, colors, rootSelector \}/.test(src), 'the page receives the plan\'s colours')
  expect(!/colorTokens\]\.filter\(\(n\) => model\.varDefs\.has\(n\)\)/.test(src), 'the name-equals-variable filter is gone')
  expect(/notices\.push\(unresolvedLine\)/.test(src) && /notices\.push\(notProbedLine\)/.test(src), 'the unresolved and not-probed lines reach `notices`')
}

// a small project of its own: token sources written, `dna start` run, the plan built
async function planFor(files, tokenSources) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-render-vars-724-'))
  fs.mkdirSync(path.join(dir, 'components'))
  fs.writeFileSync(path.join(dir, 'components/a.tsx'), 'export const A = () => <p className="bg-primary">a</p>\n')
  fs.writeFileSync(path.join(dir, 'ds-lint.config.json'), JSON.stringify({ includePaths: ['components'], tokenSources }))
  for (const [f, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true }); fs.writeFileSync(path.join(dir, f), text) }
  await quiet(() => runStart({ root: dir }))
  const c = loadConfig(dir)
  const m = await quiet(() => buildModel(c, dir))
  fs.rmSync(dir, { recursive: true, force: true })
  const p = renderColorPlan(m, c)
  return { plan: p, by: new Map(p.colors.map((x) => [x.name, x])) }
}

// ── 7. Tailwind 4 `@theme inline` bridges (shadcn v4): the class is checked against the bridged
//    property, which stays checked under its own name too (review round 1, M1) ─────────────
{
  const { plan: p, by } = await planFor({ 'styles/app.css': `@theme inline {
  --color-primary: var(--primary);
  --color-muted: var(--muted);
  --color-accent: var(--color-primary);
}
:root {
  --primary: oklch(0.6 0.2 250);
  --muted: #eeeeee;
}
` }, ['styles/*.css'])
  const sh = (n) => JSON.stringify(by.get(n) ?? null)
  expect(by.get('primary')?.expr === 'var(--color-primary, var(--primary))' && JSON.stringify(by.get('primary').vars) === '["color-primary","primary"]', `bg-primary is checked against var(--color-primary, var(--primary)) (got ${sh('primary')})`)
  expect(by.get('muted')?.expr === 'var(--color-muted, var(--muted))', `bg-muted is checked against var(--color-muted, var(--muted)) (got ${sh('muted')})`)
  expect(by.get('accent')?.expr === 'var(--color-accent, var(--primary))', `an @theme colour that is var() of another @theme colour is followed to that colour's value in the fallback (got ${sh('accent')})`)
  const oklch = resolveColorExpr(by.get('primary').expr, (n) => ({ primary: 'oklch(0.6 0.2 250)' })[n] ?? '', (prop, v) => prop === 'color' && /^oklch\(/.test(v))
  expect(oklch.value === 'oklch(0.6 0.2 250)', `under @theme inline (no --color-primary on the page) the class still resolves (got ${JSON.stringify(oklch)})`)
  expect(!p.nonColour.includes('primary') && !p.nonColour.includes('muted'), `the bridged properties are never "not a colour" (nonColour ${JSON.stringify(p.nonColour)})`)
}

// ── 7b. a plain (non-inline) `@theme` colour: the page's live --color-x is read, so an override
//    (`.dark` on <html>, a `:root` override outside @theme) is the expected colour (review round 2, N1)
{
  const { by } = await planFor({ 'styles/app.css': `@theme {
  --color-brand: #00aa00;
}
.dark {
  --color-brand: #0000ff;
}
` }, ['styles/*.css'])
  const e = by.get('brand')
  expect(e?.expr === 'var(--color-brand, #00aa00)', `bg-brand is checked against var(--color-brand, #00aa00) (got ${JSON.stringify(e ?? null)})`)
  const supports = (prop, v) => prop === 'color' && /^#[0-9a-f]{6}$/i.test(v)
  const run = (pageVals, rendered) => {
    const els = [{ tagName: 'P', id: '', textContent: 'bg-brand', classList: ['bg-brand'], getAttribute: () => null, computed: { fontSize: '16px', color: 'rgb(0, 0, 0)', backgroundColor: rendered } }]
    const root = { isRoot: true, appendChild() {}, querySelectorAll: (sel) => (sel === '[data-ds-size]' ? [] : els) }
    const probe = { isProbe: true, style: { color: '' }, remove() {} }
    const stub = {
      document: { querySelector: () => root, body: root, createElement: () => probe },
      getComputedStyle: (el) => (el.isRoot ? { getPropertyValue: (prop) => pageVals[prop.slice(2)] ?? '' } : el.isProbe ? { color: el.style.color } : el.computed),
      CSS: { supports },
    }
    const saved = { document: globalThis.document, getComputedStyle: globalThis.getComputedStyle, CSS: globalThis.CSS }
    Object.assign(globalThis, stub)
    try { return inspectInPage({ fontMap: {}, colors: [e], rootSelector: 'body' }) }
    finally { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete globalThis[k]; else globalThis[k] = v } }
  }
  const dark = run({ 'color-brand': '#0000ff' }, '#0000ff')
  expect(dark.checked === 1 && dark.violations.length === 0, `.dark override on the page: blue is the expected colour, no violation (got ${JSON.stringify(dark.violations)})`)
  const wrong = run({ 'color-brand': '#0000ff' }, '#00aa00')
  expect(wrong.violations.length === 1 && wrong.violations[0].expected === '#0000ff', `under the override, a class still showing the @theme green fails (got ${JSON.stringify(wrong.violations)})`)
  const rootOverride = run({ 'color-brand': '#ff0000' }, '#ff0000')
  expect(rootOverride.violations.length === 0, `a :root override outside @theme is the expected colour (got ${JSON.stringify(rootOverride.violations)})`)
  const inline = run({}, '#00aa00')
  expect(inline.checked === 1 && inline.violations.length === 0, 'with no --color-brand on the page (as under @theme inline) the @theme value is expected')
}

// ── 8. a custom property leaves the colour list only on positive evidence (review round 1, M2) ─
{
  const { plan: p, by } = await planFor({ 'styles/t.scss': `$brand: #0077cc;
:root {
  --brand: #{$brand};
  --surf: 10 20 30;
  --dup: var(--a, #fff);
  --ink: #101010;
  --radius: 0.5rem;
  --header-h: 56px;
  --gap: var(--header-h);
  --z: 10;
  --ease: cubic-bezier(0.2, 0, 0, 1);
  --w: calc(100% - 2rem);
  --t: 150ms;
}
` }, ['styles/*.scss'])
  for (const n of ['brand', 'surf', 'dup', 'ink']) expect(by.get(n)?.prop === n, `--${n} (unreadable, bare channels, a fallback, a colour) stays probed under its own name (got ${JSON.stringify(by.get(n) ?? null)})`)
  for (const n of ['radius', 'header-h', 'gap', 'z', 'ease', 'w', 't']) expect(!by.has(n) && p.nonColour.includes(n), `--${n} is positively not a colour (nonColour ${JSON.stringify(p.nonColour)})`)
}

fs.rmSync(tmp, { recursive: true, force: true })
console.log(failures ? `\n${failures} failure(s)` : '\nall render-probe-vars-724 checks passed')
process.exit(failures ? 1 : 0)
