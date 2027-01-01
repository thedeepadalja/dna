#!/usr/bin/env node
/**
 * Issue #277 (item 1) — a theme section written as a function.
 *
 * `spacing: ({ theme }) => ({ … })` (and the same for `fontSize`, `colors`, `fontFamily`,
 * base or `extend`) was read as `Object.values(fn)`: nothing, and nothing said so. It is
 * now evaluated the way Tailwind 3's `resolveConfig` evaluates it wherever that answer is
 * reachable without Tailwind's default theme, presets or plugins (core/theme-sections.mjs),
 * and every other case is named `theme-section-not-read` by every command.
 *
 * The expected values below were taken from tailwindcss 3.4.17's own `resolveConfig` on the
 * same configs. Set `DNA_TAILWIND_ORACLE` to a directory holding a `tailwindcss` 3.x package
 * (`…/node_modules/tailwindcss`) and the test also asks that `resolveConfig` live, case by
 * case; without it the hand-written values are the oracle (dna takes no dependency on
 * Tailwind).
 *
 * Covers:
 *   A. evaluated: base and extend functions, `theme()` lookups (dotted, bracketed, array
 *      path, default value, a function-valued key looked up, a chain of function keys, an
 *      object lookup), the `colors` helper destructured but unused, the lookup passed as
 *      the first argument, `presets: []`; the four sections; matched against Tailwind;
 *   B. named, never guessed: a lookup Tailwind answers from its default theme, `colors` /
 *      `negative` / `breakpoints` used, an opacity-modifier lookup, a self lookup (Tailwind
 *      overflows its stack too), a throw, a non-object result, `presets`, a plugin with a
 *      config, a plugin with options; the section contributes nothing, its plain part
 *      included, and the other sections are still read;
 *   C. a function that never returns is stopped and named, and the verdict is kept for the
 *      process (one stop, not one per model build); an async function is never called
 *      (review F1: its body ran later, on dna's thread, where no timeout reaches) — the CLI
 *      and `dna mcp` finish under a hard deadline;
 *   D. a theme of plain values is exactly `mergeThemeExtend(theme)`, and a function in a key
 *      dna does not read is called once and changes nothing dna reads (until #324 it was
 *      never called; see test/theme-section-leftovers.test.mjs);
 *   E. end to end: `dna start` reads an evaluated section; `dna check`, `dna resolve` and
 *      `dna doctor` name an unread one; `dna start --force` carries the spacing axis
 *      forward instead of removing what the unread section may declare.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { buildModel, mergeThemeExtend, themeConfigSkips, THEME_SECTION_NOT_READ } from '../core/model.mjs'
import { resolveThemeSections, SECTION_TIMEOUT_MS } from '../core/theme-sections.mjs'

const DNA_BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'dna.mjs')
let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg.replace(/ \(got[\s\S]*$/, '')}`) }
const J = JSON.stringify
console.log('\ntheme-function-sections (issue #277) — a function-valued theme section is evaluated as Tailwind does, or named')

// Optional live oracle: Tailwind's own resolveConfig.
let twResolve = null
if (process.env.DNA_TAILWIND_ORACLE) {
  try { twResolve = createRequire(path.join(process.env.DNA_TAILWIND_ORACLE, 'x.js'))(path.join(process.env.DNA_TAILWIND_ORACLE, 'resolveConfig.js')) }
  catch (e) { failures++; console.log(`  ✗ DNA_TAILWIND_ORACLE is set but resolveConfig could not be loaded from it (${e.message})`) }
}
console.log(twResolve ? '  (live oracle: tailwindcss resolveConfig)' : '  (oracle: values recorded from tailwindcss 3.4.17 resolveConfig; set DNA_TAILWIND_ORACLE to ask it live)')

const evaluate = (config) => resolveThemeSections(config, mergeThemeExtend)

// ── A. evaluated, matching Tailwind ─────────────────────────────────────────────
// [name, config, section, expected — Tailwind's resolved theme[section]]
const EXACT = [
  ['base function with a lookup', { theme: { spacing: ({ theme }) => ({ a: '8px', b: theme('width.4') }), width: { 4: '16px' } } }, 'spacing', { a: '8px', b: '16px' }],
  ['base function + plain extend', { theme: { spacing: () => ({ a: '8px', b: '16px' }), extend: { spacing: { c: '28px', b: '20px' } } } }, 'spacing', { a: '8px', b: '20px', c: '28px' }],
  ['a lookup that misses a declared key takes its default', { theme: { width: { 4: '16px' }, spacing: ({ theme }) => ({ a: theme('width.9', '3px') }) } }, 'spacing', { a: '3px' }],
  ['presets: [] — no default theme, so an undeclared key misses', { presets: [], theme: { extend: { spacing: ({ theme }) => ({ a: theme('width.4', '5px'), b: '2rem' }) } } }, 'spacing', { a: '5px', b: '2rem' }],
  ['presets: [] — plain base + extend function', { presets: [], theme: { spacing: { z: '1px' }, extend: { spacing: () => ({ a: '4px' }) } } }, 'spacing', { z: '1px', a: '4px' }],
  ['a chain of function keys', { theme: { height: ({ theme }) => ({ bar: theme('width.4') }), width: { 4: '12px' }, spacing: ({ theme }) => ({ bar: theme('height.bar') }) } }, 'spacing', { bar: '12px' }],
  ['a function value inside a looked-up key is called', { theme: { sizes: { big: () => '40px' }, spacing: ({ theme }) => ({ big: theme('sizes.big') }) } }, 'spacing', { big: '40px' }],
  ['an object lookup, spread', { theme: { space: { a: '4px', b: '8px' }, spacing: ({ theme }) => ({ ...theme('space') }) } }, 'spacing', { a: '4px', b: '8px' }],
  // eslint-disable-next-line no-unused-vars -- #454: `theme` is destructured on purpose (the case is about reading `colors` next to it); removing it would change what the fixture does
  ['`colors` destructured and not used',{ theme: { spacing: ({ theme, colors }) => ({ a: '4px', n: typeof colors }) } }, 'spacing', { a: '4px', n: 'object' }],
  ['a bracketed path', { theme: { width: { '2.5': '10px' }, spacing: ({ theme }) => ({ a: theme('width[2.5]') }) } }, 'spacing', { a: '10px' }],
  ['an array path', { theme: { width: { '2.5': '10px' }, spacing: ({ theme }) => ({ a: theme(['width', '2.5']) }) } }, 'spacing', { a: '10px' }],
  ['the lookup is also the first argument', { theme: { width: { 4: '16px' }, spacing: (theme) => ({ a: theme('width.4') }) } }, 'spacing', { a: '16px' }],
  ['fontSize, with a tuple and a lookup', { theme: { fontSize: ({ theme }) => ({ body: ['16px', { lineHeight: '24px' }], h: theme('spacing.x') }), spacing: { x: '30px' } } }, 'fontSize', { body: ['16px', { lineHeight: '24px' }], h: '30px' }],
  ['colors, a family with DEFAULT from a lookup', { theme: { colors: ({ theme }) => ({ ink: '#111', brand: { DEFAULT: theme('accent'), 600: '#345678' } }), accent: '#123456' } }, 'colors', { ink: '#111', brand: { 600: '#345678', DEFAULT: '#123456' } }],
  ['colors, an extend function adds a shade', { theme: { colors: { ink: '#111', brand: { 500: '#222' } }, extend: { colors: () => ({ brand: { 600: '#333' } }) } } }, 'colors', { ink: '#111', brand: { 500: '#222', 600: '#333' } }],
  ['fontFamily', { theme: { fontFamily: () => ({ sans: ['Inter', 'sans-serif'] }) } }, 'fontFamily', { sans: ['Inter', 'sans-serif'] }],
]
for (const [name, config, section, want] of EXACT) {
  const got = evaluate(config)
  expect(J(got.theme[section]) === J(want) && got.unread.length === 0, `[A] ${name}: ${section} is ${J(want)} (got ${J(got.theme[section])} ${J(got.unread)})`)
  if (twResolve) {
    const live = twResolve(config).theme[section]
    expect(J(live) === J(got.theme[section]), `[A] ${name}: ...and Tailwind's resolveConfig agrees (got tailwind ${J(live)})`)
  }
}

// ── B. named, never guessed ─────────────────────────────────────────────────────
// [name, config, section, what the detail must say, Tailwind's answer (for the record)]
const NAMED = [
  ['a lookup Tailwind answers from its default theme', { theme: { extend: { spacing: ({ theme }) => ({ a: theme('borderRadius.lg') }) } } }, 'spacing', /looks up theme\('borderRadius\.lg'\), and this config does not declare theme\.borderRadius at its base: Tailwind answers that from its default theme, which dna does not load/],
  ["Tailwind's `colors` palette used", { theme: { colors: ({ colors }) => ({ gray: colors.neutral[500] }) } }, 'colors', /reads Tailwind's `colors` palette, which dna does not load/],
  ['`colors` spread', { theme: { colors: ({ colors }) => ({ ...colors }) } }, 'colors', /reads Tailwind's `colors` palette/],
  ['`negative` used', { theme: { spacing: ({ negative }) => negative({ a: '4px' }) } }, 'spacing', /calls Tailwind's `negative` helper/],
  ['`breakpoints` used', { theme: { screens: { md: '768px' }, spacing: ({ theme, breakpoints }) => breakpoints(theme('screens')) } }, 'spacing', /calls Tailwind's `breakpoints` helper/],
  ['an opacity-modifier lookup', { theme: { colors: { red: { 500: '#ff0000' } }, fontSize: ({ theme }) => ({ x: theme('colors.red.500 / 50%') }) } }, 'fontSize', /a colour with an opacity modifier, which Tailwind computes and dna does not/],
  ['a section that looks itself up (Tailwind overflows its stack)', { theme: { spacing: ({ theme }) => ({ a: theme('spacing.b') }) } }, 'spacing', /looks up theme\.spacing while theme\.spacing is being evaluated: an endless recursion, which Tailwind cannot resolve either/],
  ['an extend function that looks up its own key', { theme: { spacing: { a: '8px' }, extend: { spacing: ({ theme }) => ({ c: theme('spacing.a') }) } } }, 'spacing', /endless recursion.*nothing theme\.spacing or theme\.extend\.spacing declares is read/],
  ['a throw', { theme: { spacing: () => { throw new Error('boom') } } }, 'spacing', /it threw \(boom\)/],
  ['a non-object result', { theme: { spacing: () => ['4px'] } }, 'spacing', /returned an array, not an object of named values/],
  ['a Promise result from a plain function', { theme: { spacing: () => Promise.resolve({ a: '4px' }) } }, 'spacing', /returned an object that is not a plain one/],
  ['presets: [] with a `future` flag: an undeclared key may come from a flag-added theme', { presets: [], future: { hoverOnlyWhenSupported: true }, theme: { extend: { spacing: ({ theme }) => ({ a: theme('width.4', '5px') }) } } }, 'spacing', /looks up theme\('width\.4'\), and this config does not declare theme\.width at its base/],
  ['an async function (review F1)', { theme: { spacing: async () => ({ a: '4px' }) } }, 'spacing', /theme\.spacing is a function — it is an async function, which dna does not call: Tailwind would take the Promise it returns as the value, which is not an object of named values/],
  ['an async generator function', { theme: { spacing: async function* () { yield { a: '4px' } } } }, 'spacing', /it is an async function, which dna does not call/],
  ['an async extend function beside a plain one', { theme: { spacing: () => ({ a: '4px' }), extend: { spacing: async () => ({ b: '8px' }) } } }, 'spacing', /theme\.extend\.spacing is an async function, which dna does not call/],
  ['a looked-up value that is an async function', { theme: { sizes: { big: async () => '40px' }, spacing: ({ theme }) => ({ big: theme('sizes.big') }) } }, 'spacing', /the value it looks up at theme\('sizes\.big'\) is an async function, which dna does not call/],
  ['presets', { presets: [{ theme: {} }], theme: { spacing: () => ({ a: '4px' }) } }, 'spacing', /this config lists `presets`: Tailwind evaluates the function against their themes too, and dna does not load presets/],
  ['a plugin with a config', { plugins: [{ handler() {}, config: { theme: { extend: { spacing: { z: '1px' } } } } }], theme: { spacing: () => ({ a: '4px' }) } }, 'spacing', /plugins\[0\] carries a config of its own/],
  ['a plugin with options', { plugins: [Object.assign(() => ({}), { __isOptionsFunction: true })], theme: { spacing: () => ({ a: '4px' }) } }, 'spacing', /plugins\[0\] is a plugin with options/],
]
for (const [name, config, section, re] of NAMED) {
  const got = evaluate(config)
  const rec = got.unread.find((u) => u.section === `theme.${section}`)
  expect(rec && re.test(rec.detail) && !(section in got.theme) && got.unread.length === 1, `[B] ${name}: theme.${section} is named and contributes nothing (got ${J(got.unread)} ${J(got.theme[section])})`)
}
{
  // a plain-object plugin config with no theme does not block; a plain plugin function neither
  const ok = evaluate({ plugins: [() => {}, { handler() {}, config: { corePlugins: {} } }], theme: { spacing: () => ({ a: '4px' }) } })
  expect(J(ok.theme.spacing) === '{"a":"4px"}' && !ok.unread.length, `[B] a plugin without a config, or with one that has no theme, does not stop evaluation (got ${J(ok)})`)
  // the rest of the theme is read beside an unread section
  const rest = evaluate({ theme: { spacing: () => { throw new Error('x') }, fontSize: () => ({ body: '16px' }), colors: { ink: '#111' } } })
  expect(!('spacing' in rest.theme) && J(rest.theme.fontSize) === '{"body":"16px"}' && J(rest.theme.colors) === '{"ink":"#111"}', '[B] the other sections are read beside an unread one')
  // the user catching dna's refusal does not make the answer exact
  const caught = evaluate({ theme: { spacing: ({ theme }) => { let a; try { a = theme('borderRadius.lg') } catch { a = '2px' } return { a } } } })
  expect(!('spacing' in caught.theme) && caught.unread.length === 1, '[B] a function that catches the refusal and returns anyway is still named, not read')
  if (twResolve) {
    expect(twResolve({ theme: { extend: { spacing: ({ theme }) => ({ a: theme('borderRadius.lg') }) } } }).theme.spacing.a === '0.5rem', "[B] (oracle) Tailwind's answer there comes from its default theme")
    let threw = false
    try { twResolve({ theme: { spacing: ({ theme }) => ({ a: theme('spacing.b') }) } }) } catch (e) { threw = e instanceof RangeError }
    expect(threw, '[B] (oracle) Tailwind cannot resolve a self lookup either')
  }
}

{
  // review F1 — an async function is never called: its body (up to the first await) would
  // run at once, so a flag set there proves it
  let called = 0
  evaluate({ theme: { spacing: async () => { called++ }, fontSize: { body: '16px' } } })
  evaluate({ theme: { sizes: { big: async () => { called++ } }, spacing: ({ theme }) => ({ big: theme('sizes.big') }) } })
  expect(called === 0, `[B] an async function is never called, as a section or as a looked-up value (got ${called} call(s))`)
}
{
  // review F2 — a section that mutates what it looked up changes its own copy: Tailwind calls
  // a function-valued key again for each lookup
  const config = { theme: { fontSize: () => ({ sm: ['14px', { lineHeight: '20px' }] }), spacing: ({ theme }) => { const a = theme('fontSize.sm'); a[0] = '99px'; a[1].lineHeight = '1px'; return { a: a[0] } } } }
  const got = evaluate(config)
  expect(J(got.theme.fontSize) === J({ sm: ['14px', { lineHeight: '20px' }] }) && J(got.theme.spacing) === J({ a: '99px' }), `[A] a lookup of a function-valued key is a copy: mutating it leaves fontSize.sm as declared (got ${J(got.theme.fontSize)} ${J(got.theme.spacing)})`)
  const nested = evaluate({ theme: { sizes: { pair: () => ['4px', '8px'] }, spacing: ({ theme }) => { const p = theme('sizes.pair'); p.push('12px'); return { a: theme('sizes.pair').length } } } })
  expect(J(nested.theme.spacing) === '{"a":2}', `[A] ...and a function value reached inside a key is called again per lookup (got ${J(nested.theme.spacing)})`)
  // ...but what it returns is returned as Tailwind returns it: a shared array is NOT copied
  const shared = ['4px']
  const sharedConfig = { theme: { sizes: { pair: () => shared }, spacing: ({ theme }) => { theme('sizes.pair').push('8px'); return { a: String(theme('sizes.pair').length) } } } }
  const sharedGot = evaluate(sharedConfig)
  expect(J(sharedGot.theme.spacing) === '{"a":"2"}', `[A] ...and an array such a function returns is handed back as is, not copied, as Tailwind does (got ${J(sharedGot.theme.spacing)})`)
  // a plain (non-function) key: an object it holds is copied per lookup, as Tailwind copies it
  const plainConfig = { theme: { space: { a: '4px' }, spacing: ({ theme }) => { const o = theme('space'); o.a = '99px'; return { a: theme('space.a') } } } }
  const plainGot = evaluate(plainConfig)
  expect(J(plainGot.theme.spacing) === '{"a":"4px"}', `[A] an object looked up under a plain key is a copy: mutating it changes nothing (got ${J(plainGot.theme.spacing)})`)
  if (twResolve) {
    const live = twResolve(config).theme
    expect(J(live.fontSize) === J(got.theme.fontSize) && J(live.spacing) === J(got.theme.spacing), `[A] ...and Tailwind's resolveConfig agrees (got tailwind ${J(live.fontSize)} ${J(live.spacing)})`)
    const liveNested = twResolve({ theme: { sizes: { pair: () => ['4px', '8px'] }, spacing: ({ theme }) => { const p = theme('sizes.pair'); p.push('12px'); return { a: theme('sizes.pair').length } } } }).theme.spacing
    expect(J(liveNested) === J(nested.theme.spacing), `[A] ...for the nested value too (got tailwind ${J(liveNested)})`)
    shared.length = 1
    const liveShared = twResolve(sharedConfig).theme.spacing
    expect(J(liveShared) === J(sharedGot.theme.spacing), `[A] ...for the shared array too (got tailwind ${J(liveShared)})`)
    const livePlain = twResolve(plainConfig).theme.spacing
    expect(J(livePlain) === J(plainGot.theme.spacing), `[A] ...and for the plain key (got tailwind ${J(livePlain)})`)
  }
}

// ── C. a function that never returns ────────────────────────────────────────────
{
  const config = { theme: { spacing: () => { for (;;) { /* never returns */ } }, fontSize: () => ({ body: '16px' }) } }
  const t0 = Date.now()
  const got = evaluate(config)
  const ms = Date.now() - t0
  const rec = got.unread.find((u) => u.section === 'theme.spacing')
  expect(rec && /did not return within 2 s and was stopped/.test(rec.detail) && J(got.theme.fontSize) === '{"body":"16px"}', `[C] a section that never returns is stopped, named, and the rest is read (got ${J(got.unread)})`)
  expect(ms >= SECTION_TIMEOUT_MS - 50 && ms < SECTION_TIMEOUT_MS + 3000, `[C] ...after the timeout (got ${ms} ms)`)
  const t1 = Date.now()
  const again = evaluate(config)
  expect(again === got && Date.now() - t1 < 200, '[C] the verdict is kept for the config object: a second model build does not wait again')
  // a nested lookup into a section that never returns stops the outer one too, once
  const nested = evaluate({ theme: { width: () => { for (;;) { /* never */ } }, spacing: ({ theme }) => ({ a: theme('width.4') }), fontSize: ({ theme }) => ({ b: theme('width.4') }) } })
  expect(nested.unread.length === 2 && nested.unread.every((u) => /did not return/.test(u.detail)), `[C] a section that looks up one that never returns is stopped and named, and the next one is not stopped again (got ${J(nested.unread)})`)
}

// ── D. plain themes are untouched; nothing else is called ───────────────────────
{
  const plain = { spacing: { a: '8px' }, fontSize: { body: ['16px', { lineHeight: '24px' }] }, colors: { brand: { 500: '#123456' } }, fontFamily: { sans: ['Inter'] }, extend: { spacing: { b: '12px' } } }
  const got = evaluate({ theme: plain })
  expect(J(got.theme) === J(mergeThemeExtend(plain)) && !got.unread.length, '[D] a theme of plain values is exactly mergeThemeExtend(theme)')
  // #324 (item 2) changed this: a function in a key dna does not read is now called once,
  // as Tailwind's build calls it, to see whether the build fails on it; its value is unused
  let called = 0
  const lazy = evaluate({ theme: { padding: () => { called++; return {} }, maxWidth: () => { called++; return {} }, spacing: () => ({ a: '4px' }) } })
  expect(called === 2 && J(lazy.theme.spacing) === '{"a":"4px"}' && !lazy.failing.length, `[D] a function in a key dna does not read is called once (#324), and what dna reads is unchanged (got ${called} call(s))`)
  let looked = 0
  evaluate({ theme: { width: () => { looked++; return { 4: '16px' } }, spacing: ({ theme }) => ({ a: theme('width.4'), b: theme('width.4') }) } })
  expect(looked >= 1, '[D] ...and one that a read section looks up is called, as Tailwind calls it')
  expect(J(evaluate({ theme: undefined }).theme) === '{}' && J(evaluate(undefined).theme) === '{}', '[D] no theme, or no config, reads as before')
}

// ── E. end to end ───────────────────────────────────────────────────────────────
function project(name, config) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `dna-277-fn-${name}-`)))
  fs.mkdirSync(path.join(tmp, 'styles'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'styles', 'a.css'), ':root { --ink: #111111; }\n.a { color: var(--ink); padding: 8px; }\n')
  fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), JSON.stringify({ includePaths: ['styles'], tokenSources: ['styles/**/*.css', 'tailwind.config.*'] }))
  fs.writeFileSync(path.join(tmp, 'tailwind.config.mjs'), config)
  return tmp
}
const run = (tmp, ...args) => { const r = spawnSync(process.execPath, [DNA_BIN, ...args], { cwd: tmp, encoding: 'utf8' }); return { code: r.status, out: r.stdout + r.stderr, stdout: r.stdout } } // #502: stdout alone for JSON — stderr now carries the config-execution line
const idOf = (tmp) => fs.readFileSync(path.join(tmp, '.dna', 'identity.yaml'), 'utf8')
{
  const tmp = project('read', "export default { theme: { width: { 4: '16px' }, spacing: ({ theme }) => ({ a: '8px', b: theme('width.4') }), extend: { fontSize: () => ({ body: '18px' }) } } }\n")
  const m = await buildModel({ tokenSources: ['tailwind.config.*'] }, tmp, {})
  expect(J([...m.spacingScale].sort((a, b) => a - b)) === '[8,16]' && m.fontTokens.get('body') === 18 && !themeConfigSkips(m).length, `[E] buildModel reads an evaluated spacing and fontSize (got ${J([...(m.spacingScale ?? [])])} ${J([...m.fontTokens])})`)
  const s = run(tmp, 'start')
  expect(/^ {2}spacingScale: \[8, 16\]$/m.test(idOf(tmp)) && /^ {4}body: /m.test(idOf(tmp)) && !/theme-section-not-read/.test(s.out), `[E] dna start writes the evaluated values, and names nothing (got:\n${s.out})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}
{
  const tmp = project('unread', "export default { theme: { spacing: { a: '12px', b: '28px' }, fontSize: { body: '16px' } } }\n")
  run(tmp, 'start')
  expect(/^ {2}spacingScale: \[12, 28\]$/m.test(idOf(tmp)), '[E] setup: a plain theme gives [12, 28]')
  // the spacing block becomes a function dna cannot evaluate exactly
  fs.writeFileSync(path.join(tmp, 'tailwind.config.mjs'), "export default { theme: { spacing: ({ colors }) => ({ a: '12px', b: colors.neutral[500] }), fontSize: { body: '16px', lead: '20px' } } }\n")
  const before = idOf(tmp)
  const f = run(tmp, 'start', '--force')
  const after = idOf(tmp)
  expect(/⚠ theme-section-not-read: tailwind\.config\.mjs theme\.spacing — theme\.spacing is a function — it reads Tailwind's `colors` palette, which dna does not load; nothing it declares is read/.test(f.out), `[E] dna start names the unread section (got:\n${f.out})`)
  expect(/^ {2}spacingScale: \[12, 28\]$/m.test(after) && /carried forward, not re-verified: 2 scales\.spacingScale values \(12, 28\) — tailwind\.config\.mjs theme\.spacing could not be read \(theme-section-not-read, above\)/.test(f.out), '[E] --force carries the spacing array forward, flagged, instead of removing it')
  expect(/^ {4}lead: /m.test(after) && /\+ lead: 20/.test(f.out), '[E] ...while the fontSize section, which was read, is re-derived as usual')
  expect(/1 theme section\(s\) skipped/.test(f.out) && /spacing scale: \[12, 28\] \(2 carried forward, not re-verified — tailwind\.config\.mjs theme\.spacing not read\)/.test(f.out), `[E] ...counted on the summary line (got:\n${f.out})`)
  expect(before !== after, '[E] (the identity was rewritten for the new step)')
  const c = run(tmp, 'check', '--audit')
  expect(/1 theme section\(s\) not read/.test(c.out) && /⚠ theme-section-not-read: tailwind\.config\.mjs theme\.spacing — .*\(theme config: a class that relies on a name only this section declares was not recognised as a token\)/.test(c.out) && !/✓ ds-lint clean/.test(c.out), `[E] dna check names it, and is not a bare ✓ (got:\n${c.out})`)
  const r = run(tmp, 'resolve', '12px')
  expect(/⚠ theme-section-not-read: tailwind\.config\.mjs theme\.spacing — .*\(theme config: a value only this section declares does not resolve here\)/.test(r.out), `[E] dna resolve names it (got:\n${r.out})`)
  const d = run(tmp, 'doctor', '--json')
  let theme = null
  try { theme = JSON.parse(d.stdout).checks.find((x) => x.id === 'theme-config') } catch { /* reported below */ }
  expect(theme?.status === 'warn' && /tailwind\.config\.mjs theme\.spacing was not read \(theme-section-not-read\)/.test(theme.detail) && theme.themeSectionsNotRead?.[0]?.section === 'theme.spacing', `[E] dna doctor warns, naming the section (got ${J(theme)})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}
{
  // a theme of plain values: doctor has no theme-config line, check nothing extra
  const tmp = project('plain', "export default { theme: { spacing: { a: '8px' } } }\n")
  run(tmp, 'start')
  const d = run(tmp, 'doctor', '--json')
  let theme
  try { theme = JSON.parse(d.stdout).checks.find((x) => x.id === 'theme-config') } catch { theme = 'unparsed' }
  expect(theme === undefined && !/theme section/.test(run(tmp, 'check', '--audit').out), '[E] a plain theme: no theme-config doctor line, nothing named by dna check')
  fs.rmSync(tmp, { recursive: true, force: true })
}
{
  // review F1 — an async section that loops after its first await hung every command and
  // wedged `dna mcp`. Each run below has a hard deadline: a hang fails, it cannot stall the suite.
  const DEADLINE = 20000
  const tmp = project('async', "export default { theme: { spacing: async () => { await null; while (true) {} }, fontSize: { body: '16px' } } }\n")
  const timed = (...args) => { const r = spawnSync(process.execPath, [DNA_BIN, ...args], { cwd: tmp, encoding: 'utf8', timeout: DEADLINE }); return { hung: r.error?.code === 'ETIMEDOUT', code: r.status, out: (r.stdout ?? '') + (r.stderr ?? '') } }
  const NAMED_ASYNC = /theme-section-not-read: tailwind\.config\.mjs theme\.spacing — theme\.spacing is a function — it is an async function, which dna does not call/
  const s = timed('start')
  expect(!s.hung && s.code === 0 && NAMED_ASYNC.test(s.out) && /^ {4}body: /m.test(idOf(tmp)), `[E] dna start finishes and names the async section (got hung=${s.hung}:\n${s.out})`)
  for (const args of [['start', '--force'], ['check', '--audit'], ['resolve', '8px']]) {
    const r = timed(...args)
    expect(!r.hung && NAMED_ASYNC.test(r.out), `[E] dna ${args.join(' ')} finishes and names it (hung: ${r.hung})`)
  }
  const d = timed('doctor', '--json')
  expect(!d.hung && /it is an async function/.test(d.out), `[E] dna doctor --json finishes and names it (hung: ${d.hung})`)
  const requests = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 't', version: '0' } } },
    { jsonrpc: '2.0', method: 'notifications/initialized', params: {} },
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'dna_resolve', arguments: { cwd: tmp, value: '8px' } } },
    { jsonrpc: '2.0', id: 3, method: 'tools/list', params: {} },
  ].map((m) => J(m)).join('\n') + '\n'
  const m = spawnSync(process.execPath, [DNA_BIN, 'mcp', `--cwd=${tmp}`], { cwd: tmp, input: requests, encoding: 'utf8', timeout: DEADLINE })
  const answers = (m.stdout ?? '').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l) } catch { return null } })
  const resolveAnswer = answers.find((x) => x?.id === 2)
  expect(m.error?.code !== 'ETIMEDOUT' && /it is an async function/.test(J(resolveAnswer)) && answers.some((x) => x?.id === 3 && x.result?.tools?.length), `[E] dna mcp answers dna_resolve, naming the async section, and then tools/list (hung: ${m.error?.code === 'ETIMEDOUT'}; ids ${J(answers.map((x) => x?.id))})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}
expect(THEME_SECTION_NOT_READ === 'theme-section-not-read', '[E] the reason name')

if (failures) { console.log(`\n✗ theme-function-sections: ${failures} failure(s).`); process.exit(1) }
console.log('\n✓ theme-function-sections: function-valued theme sections are evaluated as Tailwind does where that is exact, and named everywhere else.')
