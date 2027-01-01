#!/usr/bin/env node
/**
 * Issue #537 (M3, ADR-0006 §1/§3) — under the learned engine, Tailwind's default spacing, font
 * sizes and palette are DECLARED values from the Tailwind system sources, and variable
 * definitions are not linted as usage. The old engine is unchanged.
 *
 *   [tw3]       a Tailwind 3 config (theme.extend only): `p-0.5`, `p-1.5`, `text-sm`,
 *               `bg-slate-500` are declared under learned (no finding), flagged under old
 *   [tw3-over]  theme.spacing / theme.fontSize / theme.colors set (not extend) replace the
 *               default: the same classes are flagged under learned too (#540: by the verdict —
 *               off-system-near-miss / unusual-value; text-sm is legal as the 14px it is); `presets: []` drops
 *               every default; presets given → none declared, with a note
 *   [tw4]       `@import "tailwindcss"`: declared under learned, flagged under old
 *   [tw4-reset] `--color-*: initial`, `--spacing-*: initial`, `--text-*: initial` remove the
 *               defaults; a `--text-x` of `@theme` is declared as the project's own
 *   [model]     each declared value records its source; the old engine's model has none
 *   [defs]      SCSS `$x:` definitions in a token source: findings under old, none under learned,
 *               and the definitions are named, never dropped silently
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runLint, DEFAULT_CONFIG, buildModel, loadConfig } from '../core/index.mjs'
import { OLD_ENGINE_RULES } from '../core/lint.mjs'

let failures = 0
const expect = (cond, msg, detail) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`); if (detail) console.log(`      ${String(detail).split('\n').join('\n      ')}`) } else console.log(`  ✓ ${msg}`) }
console.log('\nframework defaults are declared values; definitions are not usage (issue #537)')

const tmps = []
const TW = ['tailwind', 'config', 'js'].join('.') // the fixture's theme config file name
const IDENTITY = `palette:
  primary: { value: "#0F172A", from: code }
scales:
  type:
    body: { value: "14", from: code }
  spacing: 4
families:
  allowed: []
`
const SCREEN = `export function Screen() {
  return <div className="p-0.5 p-1.5 text-sm bg-slate-500 md:bg-white">Screen</div>
}
`
function project({ engine = 'old', files = {}, tokenSources }) { // #694: no engine given = the old engine, pinned (learned is the default); null = no engine key
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-537-'))
  tmps.push(root)
  const all = {
    '.dna/identity.yaml': IDENTITY,
    'app/Screen.tsx': SCREEN,
    'ds-lint.config.json': JSON.stringify({
      ...(engine ? { engine } : {}),
      includePaths: ['app'],
      tokenSources,
      // #721 — the old engine's value rules are turned on for the old engine only: on the learned
      // engine a config that turns them on closes their axes (core/closed-axes.mjs, test/closed-systems.test.mjs),
      // and these cases are about the open default
      rules: engine === 'old'
        ? { ...DEFAULT_CONFIG.rules, 'off-grid-spacing': { severity: 'error', exceptions: [] }, 'unknown-utility': { severity: 'off' }, 'contradicting-utilities': { severity: 'off' } }
        : { ...Object.fromEntries(Object.entries(DEFAULT_CONFIG.rules).filter(([r]) => !Object.hasOwn(OLD_ENGINE_RULES, r))), 'off-grid-spacing': { exceptions: [] }, 'unknown-utility': { severity: 'off' }, 'contradicting-utilities': { severity: 'off' } },
    }),
    ...files,
  }
  for (const [f, c] of Object.entries(all)) { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), c) }
  return root
}
async function lint(root) {
  const log = console.log, err = console.error, write = process.stderr.write
  let out = ''
  console.log = (...a) => { out += a.join(' ') + '\n' }
  console.error = (...a) => { out += a.join(' ') + '\n' }
  process.stderr.write = (c) => { out += String(c); return true }
  try {
    const r = await runLint({ root, audit: true })
    // ghost-tokens (an unused custom property of a fixture) is not what these cases are about
    return { r, out, findings: [...r.errors, ...r.warnings].filter((f) => f.rule !== 'ghost-tokens').map((f) => `${f.rule} ${f.value}`) }
  } finally { console.log = log; console.error = err; process.stderr.write = write }
}
const has = (fs_, re) => fs_.some((f) => re.test(f))
// the four classes and how the old engine reads them
const OLD = [
  [/^off-grid-spacing p-0\.5 /, 'p-0.5 off-grid'],
  [/^off-grid-spacing p-1\.5 /, 'p-1.5 off-grid'],
  [/^builtin-type-size text-sm /, 'text-sm builtin-type-size'],
  [/^color-family-allowlist bg-slate-500$/, 'bg-slate-500 color-family-allowlist'],
  [/^color-family-allowlist md:bg-white$/, 'md:bg-white color-family-allowlist'],
]
// #540 — the same classes on the learned engine, where the defaults are NOT declared: judged by the
// one verdict (a near miss or an unusual value); text-sm is the 14px it is, which the identity's
// `body` declares, so it is legal (builtin-type-size is removed from the learned engine)
const LEARNED = [
  [/^(off-system-near-miss|unusual-value) p-0\.5 /, 'p-0.5 judged by the verdict'],
  [/^(off-system-near-miss|unusual-value) p-1\.5 /, 'p-1.5 judged by the verdict'],
  [/^unusual-value bg-slate-500 /, 'bg-slate-500 unusual-value'],
  [/^unusual-value md:bg-white /, 'md:bg-white unusual-value'],
]
const learnedFlags = (label, findings) => {
  for (const [re, what] of LEARNED) expect(has(findings, re), `${label} ${what}`, findings.join('\n'))
  expect(!has(findings, /text-sm/), `${label} text-sm is judged as the 14px it is (declared by the identity): no builtin-type-size`, findings.join('\n'))
}
async function both(label, opts) {
  const none = await lint(project({ ...opts, engine: null }))
  const old = await lint(project({ ...opts, engine: 'old' }))
  const learned = await lint(project({ ...opts, engine: 'learned' }))
  expect(none.out === learned.out && JSON.stringify(none.findings) === JSON.stringify(learned.findings), `[${label}] no engine key = "learned" (#694: the default)`)
  for (const [re, what] of OLD) expect(has(old.findings, re), `[${label}] old: ${what}`, old.findings.join('\n'))
  return { old, learned }
}

// ── tw3 ──────────────────────────────────────────────────────────────────────────────────────
{
  const files = { [TW]: 'module.exports = { content: [], theme: { extend: { colors: { brand: "#123456" } } } }\n' }
  const { learned } = await both('tw3', { files, tokenSources: [TW] })
  for (const [re, what] of OLD) expect(!has(learned.findings, re), `[tw3] learned: no ${what}`, learned.findings.join('\n'))
  expect(learned.findings.length === 0, `[tw3] learned: no finding at all (${learned.findings.length})`, learned.findings.join('\n'))
}

// ── tw3-over: an override in config removes the default ─────────────────────────────────────
{
  const files = { [TW]: 'module.exports = { content: [], theme: { spacing: { 1: "4px", 2: "8px" }, fontSize: { body: "14px" }, colors: { brand: "#123456" } } }\n' }
  const { learned } = await both('tw3-over', { files, tokenSources: [TW] })
  learnedFlags('[tw3-over] learned (the axis is replaced):', learned.findings)
  const only = await lint(project({ engine: 'learned', tokenSources: [TW], files: { [TW]: 'module.exports = { content: [], theme: { colors: { brand: "#123456" } } }\n' } }))
  expect(has(only.findings, /^unusual-value bg-slate-500 /) && !has(only.findings, /p-0\.5/) && !has(only.findings, /text-sm/), '[tw3-over] theme.colors alone replaces only the palette', only.findings.join('\n'))
  const none = await lint(project({ engine: 'learned', tokenSources: [TW], files: { [TW]: 'module.exports = { content: [], presets: [] }\n' } }))
  learnedFlags('[tw3-over] presets: [] →', none.findings)
  const pre = project({ engine: 'learned', tokenSources: [TW], files: { [TW]: 'module.exports = { content: [], presets: [{ theme: {} }] }\n' } })
  const preLint = await lint(pre)
  learnedFlags('[tw3-over] presets given (a preset\'s theme is not read) →', preLint.findings)
  const { TAILWIND_CONFIG, DEFAULTS_NOT_DECLARED } = await import('../core/source-tailwind-config.mjs')
  const src = await TAILWIND_CONFIG.load(pre, { configs: [path.join(pre, TW)], defaults: true })
  expect(src.notes.some((n) => n.reason === DEFAULTS_NOT_DECLARED && /presets/.test(n.detail)), '[tw3-over] ...and the source says so (a note)')
}

// ── tw4 ──────────────────────────────────────────────────────────────────────────────────────
{
  const files = { 'app/app.css': '@import "tailwindcss";\n@theme { --color-brand: #123456; }\n' }
  const { learned } = await both('tw4', { files, tokenSources: ['app/app.css'] })
  for (const [re, what] of OLD) expect(!has(learned.findings, re), `[tw4] learned: no ${what}`, learned.findings.join('\n'))
  const bare = await lint(project({ engine: 'learned', tokenSources: ['app/app.css'], files: { 'app/app.css': '@import "tailwindcss";\n' } }))
  expect(bare.findings.length === 0, '[tw4] learned, `@import "tailwindcss"` with no @theme: declared too', bare.findings.join('\n'))
  const noTw = await lint(project({ engine: 'learned', tokenSources: ['app/app.css'], files: { 'app/app.css': ':root { --x: 1px; }\n' } }))
  learnedFlags('[tw4] learned, no Tailwind at all:', noTw.findings)
}

// ── tw4-reset ────────────────────────────────────────────────────────────────────────────────
{
  const css = '@import "tailwindcss";\n@theme {\n  --color-*: initial;\n  --color-brand: #123456;\n  --spacing-*: initial;\n  --text-*: initial;\n  --text-body: 14px;\n}\n'
  const { learned } = await both('tw4-reset', { files: { 'app/app.css': css }, tokenSources: ['app/app.css'] })
  learnedFlags('[tw4-reset] learned (namespace reset):', learned.findings)
  const all = await lint(project({ engine: 'learned', tokenSources: ['app/app.css'], files: { 'app/app.css': '@import "tailwindcss";\n@theme { --*: initial; }\n' } }))
  learnedFlags('[tw4-reset] --*: initial →', all.findings)
  const base = await lint(project({ engine: 'learned', tokenSources: ['app/app.css'], files: { 'app/app.css': '@import "tailwindcss";\n@theme { --spacing: 0.3rem; }\n' } }))
  expect(has(base.findings, /^(off-system-near-miss|unusual-value) p-1\.5 /) && !has(base.findings, /bg-slate-500/), '[tw4-reset] another --spacing base: spacing defaults not declared, the palette still is', base.findings.join('\n'))
  const own = await lint(project({ engine: 'learned', tokenSources: ['app/app.css'], files: { 'app/app.css': '@import "tailwindcss";\n@theme { --text-*: initial; --text-sm: 13px; }\n' } }))
  expect(!has(own.findings, /text-sm/), '[tw4-reset] a --text-sm of @theme is the project\'s own declared size', own.findings.join('\n'))
  const fam = await lint(project({ engine: 'learned', tokenSources: ['app/app.css'], files: { 'app/app.css': '@import "tailwindcss";\n@theme { --color-slate-*: initial; --color-brand: #123456; }\n' } }))
  expect(has(fam.findings, /^unusual-value bg-slate-500 /) && !has(fam.findings, /md:bg-white/) && !has(fam.findings, /p-0\.5|text-sm/), '[tw4-reset] --color-slate-*: initial drops only the slate defaults', fam.findings.join('\n'))
  const red = await lint(project({ engine: 'learned', tokenSources: ['app/app.css'], files: { 'app/app.css': '@import "tailwindcss";\n@theme { --color-*: initial; --color-slate-500: #64748b; --color-white: #fff; }\n' } }))
 expect(!has(red.findings, /^(color-family-allowlist|unusual-value|off-system-near-miss) (bg-slate-500|md:bg-white)/), '[tw4-reset] a colour @theme declares under a family name is declared (the project\'s own)', red.findings.join('\n'))
}

// ── model: each declared value says where it came from ──────────────────────────────────────
{
  const root = project({ engine: 'learned', tokenSources: [TW], files: { [TW]: 'module.exports = { content: [], theme: { extend: { spacing: { 13: "52px" } } } }\n' } })
  const m = await buildModel(loadConfig(root), root)
  const sp = m.declaredValues?.get('spacing')
  expect(sp?.get('0.5')?.source === 'tailwind-default' && sp.get('0.5').px === 2, '[model] spacing 0.5 is declared, 2px, source tailwind-default', JSON.stringify(sp?.get('0.5')))
  expect(sp?.get('13')?.source === 'tailwind-config' && sp.get('13').px === 52, '[model] a name the config extends with is the config\'s own (source tailwind-config)', JSON.stringify(sp?.get('13')))
  expect(m.declaredValues.get('fontSize').get('sm')?.px === 14 && m.declaredValues.get('color').get('slate-500')?.source === 'tailwind-default', '[model] text sm 14px and slate-500 declared, by source')
  expect(!m.fontTokens.has('sm') && !m.colorTokens.has('slate-500') && !m.declaredColorNames.has('slate-500') && !m.spacingScale?.has(2), '[model] the defaults are read into declaredValues only (the token maps are as before)')
  const old = project({ tokenSources: [TW], files: { [TW]: 'module.exports = { content: [], theme: { extend: {} } }\n' } })
  const mo = await buildModel(loadConfig(old), old)
  expect(!('declaredValues' in mo), '[model] the old engine\'s model has no declaredValues')
  const r4 = project({ engine: 'learned', tokenSources: ['app/app.css'], files: { 'app/app.css': '@import "tailwindcss";\n@theme { --text-sm: 13px; --color-brand: #123456; }\n' } })
  const m4 = await buildModel(loadConfig(r4), r4)
  expect(m4.declaredValues.get('fontSize').get('sm')?.source === 'tailwind-theme' && m4.declaredValues.get('fontSize').get('sm').px === 13, '[model] tw4 --text-sm: source tailwind-theme, 13px')
  // #598 — a named step (`0.5`, a whole number) is declared; an unnamed quarter step only permitted
  expect(m4.declaredValues.get('spacing').get('0.5')?.px === 2 && m4.declaredValues.get('spacing').get('13')?.px === 52 && !m4.declaredValues.get('spacing').has('0.25') && m4.permittedValues.get('spacing').get('0.25')?.px === 1 && m4.declaredValues.get('color').get('brand')?.source === 'tailwind-theme', '[model] tw4: the named steps are declared, an unnamed quarter step only permitted (#598); an @theme colour by its stem')
}

// ── defs: variable definitions are not usage ─────────────────────────────────────────────────
{
  const files = { 'app/tokens.scss': '$brand: #123456;\n$gap: 13px;\n:root { --x: #abcdef; }\n', 'app/Screen.tsx': 'export const S = () => <div />\n' }
  const opts = { files, tokenSources: ['app/tokens.scss'] }
  const old = await lint(project(opts))
  const learned = await lint(project({ ...opts, engine: 'learned' }))
  expect(old.r.errors.some((f) => f.file === 'app/tokens.scss' && f.line === 1) && old.r.errors.some((f) => f.file === 'app/tokens.scss' && f.line === 2), '[defs] old: the $x: definitions are linted (as before)', old.findings.join('\n'))
  expect(learned.findings.length === 0, '[defs] learned: a token-source file of definitions produces no usage finding', learned.findings.join('\n'))
  expect(/2 variable definitions \(\$x: \/ @x:\) in 1 file read as token definitions, not linted as usage \(learned engine\): app\/tokens\.scss/.test(learned.out), '[defs] learned: the definitions are named on a closing line', learned.out)
  expect(learned.r.definitionsNotLinted?.count === 2 && learned.r.definitionsNotLinted.files[0].file === 'app/tokens.scss', '[defs] ...and on the result')
  expect(old.r.definitionsNotLinted === undefined && !/variable definition/.test(old.out), '[defs] old: no such line or field')
  // #599: a `$gap: 13px` is now a declared spacing step (SCSS variables are a system source), which
  // would make the use legal; a name that says no axis is not declared, so the use is still judged
  const mixed = await lint(project({ engine: 'learned', tokenSources: ['app/tokens.scss'], files: { 'app/tokens.scss': '$header-height: 13px;\n.a { padding: 13px; }\n', 'app/Screen.tsx': 'export const S = () => <div />\n' } }))
  const mixedAll = [...mixed.r.errors, ...mixed.r.warnings] // #540: an unusual value is a warning
  expect(mixedAll.some((f) => f.file === 'app/tokens.scss' && f.line === 2) && !mixedAll.some((f) => f.line === 1), '[defs] learned: a rule\'s usage in the same file is still linted', mixed.findings.join('\n'))
}

// ── review: the old engine reads the config's top level as before; start records no default ──
{
  // the config's own theme keys are read for the learned engine only: no extra read of a project
  // getter (`theme`, `presets`) on the old engine
  const reads = (root) => { try { return fs.readFileSync(path.join(root, 'reads'), 'utf8').length } catch { return 0 } }
  const getter = 'const fs = require("fs"); module.exports = { content: [], get theme() { fs.appendFileSync(__dirname + "/reads", "t"); return { extend: {} } } }\n'
  const o = project({ tokenSources: [TW], files: { [TW]: getter } })
  const mo = await buildModel(loadConfig(o), o)
  const l = project({ engine: 'learned', tokenSources: [TW], files: { [TW]: getter } })
  const ml = await buildModel(loadConfig(l), l)
  const [readsOld, readsLearned] = [reads(o), reads(l)]
  expect(mo.tokenConfig?.loaded && ml.tokenConfig?.loaded, '[review] the getter config loads on both engines')
  const { TAILWIND_CONFIG: TC } = await import('../core/source-tailwind-config.mjs')
  const plain = await TC.load(o, { configs: [path.join(o, TW)] })
  const withDefaults = await TC.load(o, { configs: [path.join(o, TW)], defaults: true })
  expect(!('themeOwn' in plain.outcome) && withDefaults.outcome.themeOwn?.keys?.length === 0, '[review] the config\'s own theme keys are read only when the defaults are asked for', JSON.stringify({ plain: plain.outcome.themeOwn, withDefaults: withDefaults.outcome.themeOwn }))
  expect(readsOld + 1 === readsLearned, `[review] old engine: the theme getter runs no extra time (old ${readsOld}, learned ${readsLearned})`)
  // `dna start` under learned records a kept default type size as it always did: a built-in size,
  // never a project-observed step (start/check agreement)
  const { spawnSync } = await import('node:child_process')
  const bin = new URL('../bin/dna.mjs', import.meta.url).pathname
  const ids = {}
  for (const engine of ['old', 'learned']) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-537-start-'))
    tmps.push(root)
    fs.mkdirSync(path.join(root, 'app'))
    fs.writeFileSync(path.join(root, TW), 'module.exports = { content: [], theme: { extend: { colors: { brand: "#123456" } } } }\n')
    fs.writeFileSync(path.join(root, 'app/A.tsx'), 'export const A = () => <div className="text-sm text-lg p-4 bg-slate-500">x</div>\n')
    fs.writeFileSync(path.join(root, 'ds-lint.config.json'), JSON.stringify({ engine, includePaths: ['app'], tokenSources: [TW] }))
    const r = spawnSync(process.execPath, [bin, 'start'], { cwd: root, encoding: 'utf8' })
    ids[engine] = r.status === 0 ? fs.readFileSync(path.join(root, '.dna/identity.yaml'), 'utf8') : `exit ${r.status}: ${r.stderr}`
  }
  expect(ids.old === ids.learned && !/fontSize-1[48]/.test(ids.learned), '[review] learned start: text-sm / text-lg are not recorded as observed type steps (identity as the old engine\'s)', ids.learned)
}

for (const t of tmps) fs.rmSync(t, { recursive: true, force: true })
if (failures) { console.log(`\n${failures} failure(s)`); process.exit(1) }
console.log('\nall framework-defaults checks passed')
