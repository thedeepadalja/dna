#!/usr/bin/env node
/**
 * Issue #721 — closed design systems on the learned engine (core/closed-axes.mjs).
 *
 *   [closed]     a React + Tailwind 3 project whose config turns on the old engine's value rules
 *                (color-family-allowlist with allowedFamilies, arbitrary-values, builtin-type-size,
 *                typography-role at error): the learned engine (the default) reports at error every
 *                violation those rules judged, without a config edit; with off-grid-spacing named
 *                too, as many as the old engine
 *   [open]       the starter config, no config at all, and the whole rule table `dna start` wrote up
 *                to 0.2.17: nothing is turned on, and the learned verdicts are 0.2.43's, finding for
 *                finding; an edited copy is the project's own config
 *   [scope]      a turned-on rule is never stricter than it was: off-grid-spacing reaches off-grid
 *                spacing only, arbitrary-values arbitrary literals only
 *   [learn]      "learn.closed" per axis: true, a list, an object with levels; written, it is the
 *                whole answer; a bad value is named and read as not written
 *   [convention] on a closed axis a framework default used often enough for a convention is still a
 *                finding; a raw value used that often is a convention, legal
 *   [literal-convention] a raw arbitrary literal used often enough is a convention, legal, under
 *                arbitrary-values and on a closed spacing axis — a framework step of the same value
 *                does not take that away
 *   [grid]       a closed spacing axis with no spacing tokens of its own judges by the grid the
 *                identity records: an on-grid framework step is legal, an off-grid one is not
 *   [primitives] a built-in size in typography-role's allowFiles is legal on a closed type axis
 *   [not-run]    a rule the config turns on that "learn.closed" leaves open: the headline is ⚠, never
 *                ✓, names the rule, and --json lists it in rulesNotRun; the exit code stays 0
 *   [not-read]   a learn.closed value dna cannot read: ⚠ headline, rulesNotRun
 *   [opened]     an axis learn.closed names as open: the turned-on rule's ℹ line, the headline ✓
 *   [family]     on an open palette "to keep it" names one colour, and dna allow family says it
 *                closes the palette
 *   [ghost]      ghost-tokens turned on runs on the learned engine (--audit), as on the old engine
 *   [other]      not Tailwind 3's config: a Tailwind 4 CSS-first project (defaults read from the CSS
 *                import) closes its palette the same way; a plain-CSS project (no framework defaults)
 *                takes the same config, its own tokens and conventions legal, its findings raised to
 *                the closed level
 *   [starter]    the entry dna's starter config writes is the placeholder that turns nothing on
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { runLint, loadConfig, DEFAULT_CONFIG } from '../core/index.mjs'
import { readClosedAxes, oldRulesTurnedOn, isStarterPlaceholder, isBuiltInTableCopy, BUILT_IN_TABLES, BUILT_IN_SEVERITY, ENGINE_NOT_RUN, CLOSED_NOT_READ } from '../core/closed-axes.mjs'
import { readLearnConfig } from '../core/learn.mjs'
import { starterConfigFor } from '../core/start.mjs'
import { SHOWN_VALUE } from '../core/rules.mjs'

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'dna.mjs')
let failures = 0
const expect = (cond, msg, detail) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`); if (detail !== undefined) console.log(`      ${String(detail).split('\n').join('\n      ')}`) } else console.log(`  ✓ ${msg}`) }
console.log('\nclosed design systems on the learned engine (issue #721)')

const CONFIG = ['ds-lint', 'config', 'json'].join('.') // the fixture's dna config file name
const TW = ['tailwind', 'config', 'js'].join('.') // the fixture's theme config file name
const tmps = []
const w = (root, f, c) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), c) }
const dna = (cwd, ...args) => { const r = spawnSync(process.execPath, [BIN, ...args], { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }); return { code: r.status, out: r.stdout, err: r.stderr } }
async function lint(root, opts = {}) {
  const log = console.log, err = console.error, write = process.stderr.write
  console.log = () => {}; console.error = () => {}; process.stderr.write = () => true
  try { return await runLint({ root, audit: true, ...opts }) } finally { console.log = log; console.error = err; process.stderr.write = write }
}
const all = (r) => [...r.errors.map((f) => ({ ...f, severity: 'error' })), ...r.warnings.map((f) => ({ ...f, severity: 'warn' }))]
const inFile = (r, file) => all(r).filter((f) => f.file === file)
const shown = (fs_) => fs_.map((f) => `${f.severity} ${f.rule} ${f.file}:${f.line} ${f[SHOWN_VALUE] ?? f.value}`).join('\n')
const startsWithAny = (fs_, raw) => fs_.filter((f) => f.value.startsWith(raw))

// ── the React + Tailwind 3 project of the field report ────────────────────────────────────────
const PROBE = 'app/components/Probe.tsx'
const PROBE_TSX = `export function Probe() {
  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-foreground">builtin size A</p>
      <p className="text-xl text-foreground">builtin size B</p>
      <p className="text-[13px] text-foreground">arbitrary size</p>
      <div className="p-[14px] mt-[18px] rounded-[7px]">arbitrary spacing radius</div>
      <div className="bg-violet-500 text-slate-400">palette family</div>
      <div className="bg-[#2E7D33]">arbitrary hex</div>
      <div className="bg-[#e8f1ea]">near-miss of a brand token</div>
      <h1 className="text-display-lg">type scale on a screen</h1>
      <div style={{ color: '#ff5a1f', padding: 13 }}>inline style</div>
    </div>
  )
}
`
/** Each violation of the probe, by the raw value that starts its finding (the inline style is two). */
const PROBE_VIOLATIONS = ['text-sm', 'text-xl', 'text-[13px]', 'p-[14px]', 'mt-[18px]', 'rounded-[7px]', 'bg-violet-500', 'text-slate-400', 'bg-[#2E7D33]', 'bg-[#e8f1ea]', 'text-display-lg', 'color: #ff5a1f', 'padding: 13']
const TW3_IDENTITY = `palette:
  background: { value: "#ffffff", from: code }
  brand: { value: "#e8f1eb", from: code }
  brand-dark: { value: "#1f5130", from: code }
  foreground: { value: "#111111", from: code }
scales:
  type:
    display-lg: { value: "48", from: code }
    body: { value: "15", from: code }
  spacing: { value: "4", from: code }
families:
  allowed: []
`
const TW3_FILES = {
  'package.json': JSON.stringify({ name: 'probe-app', private: true, dependencies: { react: '18.3.1', tailwindcss: '3.4.17' } }),
  [TW]: `module.exports = {
  content: ['./app/**/*.{ts,tsx}'],
  theme: { extend: {
    colors: { foreground: 'var(--foreground)', background: 'var(--background)', brand: { DEFAULT: '#e8f1eb', dark: '#1f5130' } },
    fontSize: { 'display-lg': ['48px', { lineHeight: '56px' }], body: ['15px', { lineHeight: '22px' }] },
  } },
}
`,
  'app/styles/globals.css': '@tailwind base;\n@tailwind components;\n@tailwind utilities;\n:root { --foreground: #111111; --background: #ffffff; }\n',
  'app/components/Header.tsx': 'export function Header() {\n  return <header className="bg-brand-dark text-white px-4 py-2 rounded-md text-display-lg">Title</header>\n}\n',
  'app/components/Note.tsx': 'export function Note() {\n  return <p className="bg-brand text-black p-2 m-4 text-body rounded-lg">Note</p>\n}\n',
  [PROBE]: PROBE_TSX,
  '.dna/identity.yaml': TW3_IDENTITY,
}
const BASE_CONFIG = { includePaths: ['app'], excludePaths: [], tokenSources: ['app/styles/globals.css', 'tailwind.config.*'], scale: 4, resolvers: 'auto', inventory: { dirs: ['app/components'] } }
/** The field report's config: the old engine's value rules turned on, a closed palette. */
const STRICT_RULES = {
  'color-family-allowlist': { severity: 'error', allowedFamilies: ['white', 'black'] },
  'arbitrary-values': { severity: 'error' },
  'builtin-type-size': { severity: 'error' },
  'typography-role': { severity: 'error', allowFiles: ['app/components/Header.tsx', 'app/components/Note.tsx'] },
}
/** What `dna start` writes into a new project's config (core/start.mjs `starterConfigFor`). */
const STARTER_RULES = starterConfigFor({ ...structuredClone(DEFAULT_CONFIG), includePaths: ['app'] }, []).rules
// the utility-class rules ask an installed Tailwind, which these fixtures do not have: off, so no
// "did not run" line stands in for the one this file is about
const UTIL_OFF = { 'unknown-utility': { severity: 'off' }, 'contradicting-utilities': { severity: 'off' } }
// `dir`: the folder the fixture's `app/` files are written to (the no-config case writes them where
// dna's built-in includePaths look)
function project(tag, { config, files = {}, base = TW3_FILES, dir = 'app' } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), `dna-721-${tag}-`))
  tmps.push(root)
  for (const [f, c] of Object.entries({ ...base, ...files })) if (c != null) w(root, f.startsWith('app/') ? `${dir}/${f.slice(4)}` : f, c)
  if (config) w(root, CONFIG, JSON.stringify(config, null, 2))
  return root
}

// ── [closed] the field report's config, unchanged ─────────────────────────────────────────────
{
  const config = { ...BASE_CONFIG, rules: { ...STRICT_RULES, ...UTIL_OFF } }
  const root = project('closed', { config })
  const learned = await lint(root)
  const probe = inFile(learned, PROBE)
  // `padding: 13` is off-grid-spacing's (on by default on the old engine): this config does not
  // name that rule, so the learned engine judges it as before — a warning, said so below
  const ERRORS = PROBE_VIOLATIONS.filter((v) => v !== 'padding: 13')
  const missing = ERRORS.filter((v) => !startsWithAny(probe, v).some((f) => f.severity === 'error'))
  expect(!missing.length && probe.filter((f) => f.severity === 'error').length === ERRORS.length, `[closed] the learned engine (the default, no "engine" key) reports ${ERRORS.length} of the probe's violations at error: every one a rule the config turns on judged`, `missing: ${missing.join(', ')}\n${shown(probe)}`)
  const pad = startsWithAny(probe, 'padding: 13')
  expect(pad.length === 1 && pad[0].severity === 'warn', '[closed] ...and `padding: 13` (off-grid-spacing, which the config does not name) is the learned verdict\'s warning, as on 0.2.43', shown(pad))
  const oldRoot = project('closed-old', { config: { ...config, engine: 'old' } })
  const oldProbe = inFile(await lint(oldRoot), PROBE)
  expect(oldProbe.length === PROBE_VIOLATIONS.length && oldProbe.every((f) => f.severity === 'error'), `[closed] the old engine reports ${PROBE_VIOLATIONS.length} errors (its off-grid-spacing is on by default)`, shown(oldProbe))
  // the config names off-grid-spacing too: all 13
  const grid = project('closed-grid', { config: { ...BASE_CONFIG, rules: { ...STRICT_RULES, 'off-grid-spacing': { severity: 'error' }, ...UTIL_OFF } } })
  const g = inFile(await lint(grid), PROBE)
  expect(g.length === PROBE_VIOLATIONS.length && g.every((f) => f.severity === 'error') && PROBE_VIOLATIONS.every((v) => startsWithAny(g, v).length), `[closed] with off-grid-spacing named as well, all ${PROBE_VIOLATIONS.length} are errors, as on the old engine`, shown(g))
  expect(inFile(learned, 'app/components/Header.tsx').length === 0 && inFile(learned, 'app/components/Note.tsx').length === 0, '[closed] the project\'s own tokens, white and black (allowedFamilies) and the framework\'s spacing classes stay legal', shown(all(learned)))
  const textSm = startsWithAny(probe, 'text-sm')[0]
  expect(/a framework default, which the config does not take as the project's own here .*: legal only when the project declares or adopts it/.test(textSm?.[SHOWN_VALUE] ?? ''), '[closed] a framework default says why it is a finding', textSm?.[SHOWN_VALUE])
  const near = startsWithAny(probe, 'bg-[#e8f1ea]')[0]
  expect(near?.rule === 'off-system-near-miss' && /did you mean #e8f1eb\?/.test(near.nearMatch ?? ''), '[closed] a near miss of the project\'s own token still says "did you mean" it', JSON.stringify(near))
  const c = readClosedAxes(loadConfig(root))
  expect(JSON.stringify([...c.axes].map(([a, v]) => [a, v.level])) === JSON.stringify([['color', 'error'], ['fontSize', 'error']]) && JSON.stringify([...c.literal]) === JSON.stringify([['spacing', 'error'], ['fontSize', 'error'], ['radius', 'error']]) && !c.notHonoured.length && !c.written, '[closed] the rules that judged framework-named values close colour and type size; arbitrary-values only reaches arbitrary literals', JSON.stringify({ axes: [...c.axes], literal: [...c.literal] }))
  const out = dna(root, 'check', '--audit')
  expect(out.code === 1 && /ℹ closed system: colour \(error\), type size \(error\) — .*from the old-engine rules the config turns on \(color-family-allowlist: error, builtin-type-size: error\)/.test(out.out) && /ℹ old-engine rules the config turns on: arbitrary-values \(error\): an arbitrary literal on spacing, type size, radius is not made legal by a framework default/.test(out.out) && !/is not run by the learned engine/.test(out.out), '[closed] check says what each turned-on rule does, and never "not run"', out.out)
  // the short string form turns a rule on as the object form does
  const short = project('closed-short', { config: { ...BASE_CONFIG, rules: { ...STRICT_RULES, 'arbitrary-values': 'error', 'builtin-type-size': 'error', ...UTIL_OFF } } })
  const s = inFile(await lint(short), PROBE)
  expect(s.filter((f) => f.severity === 'error').length === ERRORS.length, '[closed] the short form ("arbitrary-values": "error") turns a rule on too', shown(s))
}

// ── [scope] an old rule turned on is never stricter than the rule was ──────────────────────────
{
  const files = { [PROBE]: 'export const S = () => <div className="text-sm bg-violet-500 p-3.5 p-[16px] m-[20px]" style={{ margin: 20, padding: 13 }}>s</div>\n' }
  const offGrid = inFile(await lint(project('scope-grid', { files, config: { ...BASE_CONFIG, rules: { ...STARTER_RULES, 'off-grid-spacing': { severity: 'error' }, ...UTIL_OFF } } })), PROBE)
  expect(!startsWithAny(offGrid, 'margin: 20').length && !startsWithAny(offGrid, 'text-sm').length && !startsWithAny(offGrid, 'bg-violet-500').length && startsWithAny(offGrid, 'padding: 13')[0]?.severity === 'error' && startsWithAny(offGrid, 'p-3.5')[0]?.severity === 'error', '[scope] off-grid-spacing: an off-grid value (padding: 13, p-3.5 = 14px) is an error; an on-grid margin: 20px, text-sm and bg-violet-500 stay legal', shown(offGrid))
  const arb = inFile(await lint(project('scope-arb', { files, config: { ...BASE_CONFIG, rules: { ...STARTER_RULES, 'arbitrary-values': { severity: 'error' }, ...UTIL_OFF } } })), PROBE)
  expect(startsWithAny(arb, 'p-[16px]')[0]?.severity === 'error' && startsWithAny(arb, 'm-[20px]')[0]?.severity === 'error' && !startsWithAny(arb, 'text-sm').length && !startsWithAny(arb, 'bg-violet-500').length && !startsWithAny(arb, 'p-3.5').length && !startsWithAny(arb, 'margin: 20').length, '[scope] arbitrary-values: an arbitrary literal the project does not hold is an error (a framework step\'s value does not keep it, as on the old engine); framework classes and stylesheet spacing are untouched', shown(arb))
}

// ── [open] the starter config and no config: 0.2.43's verdicts ─────────────────────────────────
{
  // the learned engine's findings on the probe before #721 (0.2.43), each `<severity> <rule> <value>`
  // (recorded with origin/dev at 0.2.43 on this same fixture, for the starter config and for no config)
  const OPEN_0243 = [
    'error off-system-near-miss bg-[#e8f1ea]',
    'error off-system-near-miss text-[13px]',
    'warn off-system-near-miss padding: 13',
    'warn unusual-value bg-[#2E7D33]',
    'warn unusual-value color: #ff5a1f',
    'warn unusual-value rounded-[7px]',
  ]
  const key = (f) => `${f.severity} ${f.rule} ${f.value.split(' → ')[0]}`
  // a config `dna start` wrote up to 0.2.17 holds the whole built-in rule table (`BUILT_IN_TABLES`)
  const preStarter = (t) => ({ ...BASE_CONFIG, rules: { ...structuredClone(t.rules), ...UTIL_OFF } })
  for (const [tag, config] of [['starter', { ...BASE_CONFIG, rules: { ...STARTER_RULES, ...UTIL_OFF } }], ['no-config', null], ['closed-false', { ...BASE_CONFIG, rules: { ...STARTER_RULES, ...UTIL_OFF }, learn: { closed: false } }], ...BUILT_IN_TABLES.map((t) => [`starter ${t.versions}`, preStarter(t)])]) {
    const dir = config ? 'app' : DEFAULT_CONFIG.includePaths[0]
    const root = project(`open-${tag.replace(/[^\w.-]/g, '_')}`, { config, dir })
    const r = await lint(root)
    const got = inFile(r, `${dir}/${PROBE.slice(4)}`).map(key).sort()
    expect(JSON.stringify(got) === JSON.stringify([...OPEN_0243].sort()), `[open] ${tag}: the probe's learned findings are 0.2.43's, finding for finding (text-sm, bg-violet-500 and p-[14px] are declared framework values)`, got.join('\n'))
    const cfg = config ? loadConfig(root) : null
    if (cfg) expect(readClosedAxes(cfg).axes.size === 0 && !readClosedAxes(cfg).notHonoured.length, `[open] ${tag}: no axis is closed, nothing named as not run`, JSON.stringify(readClosedAxes(cfg)))
    const out = dna(root, 'check', '--audit')
    expect(!/closed system/.test(out.out) && !/did not run \(learned engine\)/.test(out.out), `[open] ${tag}: check prints no closed-system line`, out.out)
  }
  expect(oldRulesTurnedOn({}).length === 0 && oldRulesTurnedOn(STARTER_RULES).length === 0 && BUILT_IN_TABLES.every((t) => isBuiltInTableCopy(t.rules) && oldRulesTurnedOn(t.rules).length === 0), '[open] no rules, the starter, and every table dna start wrote up to 0.2.17 turn nothing on')
  const edited = { ...structuredClone(BUILT_IN_TABLES[2].rules), 'arbitrary-values': { severity: 'warn' } }
  expect(!isBuiltInTableCopy(edited) && JSON.stringify(oldRulesTurnedOn(edited)) === JSON.stringify([{ rule: 'arbitrary-values', severity: 'warn' }, { rule: 'ghost-tokens', severity: 'warn' }, { rule: 'off-grid-spacing', severity: 'error' }, { rule: 'prefer-scale-step', severity: 'warn' }]), '[open] an edited copy is the project\'s own config: every severity it states turns its rule on (the placeholder excepted)', JSON.stringify(oldRulesTurnedOn(edited)))
  expect(JSON.stringify(oldRulesTurnedOn({ ...structuredClone(BUILT_IN_TABLES[0].rules), 'builtin-type-size': { severity: 'error' } })) === JSON.stringify([{ rule: 'builtin-type-size', severity: 'error' }]), '[open] in a copy, only a severity other than the built-in one turns a rule on')
  expect(Object.entries(BUILT_IN_SEVERITY).every(([r, v]) => DEFAULT_CONFIG.rules[r]?.severity === v), '[open] BUILT_IN_SEVERITY is the built-in table\'s')
}

// ── [learn] "learn.closed" ─────────────────────────────────────────────────────────────────────
{
  const rd = (closed) => readLearnConfig({ learn: { closed } })
  expect(rd(true).closed.size === 5 && [...rd(true).closed.values()].every((l) => l === 'error') && rd(false).closed.size === 0, '[learn] true closes every axis at error, false none')
  expect(JSON.stringify([...rd(['color', 'fontSize']).closed]) === JSON.stringify([['color', 'error'], ['fontSize', 'error']]), '[learn] a list closes those axes at error')
  expect(JSON.stringify([...rd({ color: 'warn', spacing: true, radius: false, fontSize: 'off' }).closed]) === JSON.stringify([['color', 'warn'], ['spacing', 'error']]), '[learn] an object sets a level per axis; false and "off" leave one open')
  for (const bad of [['colour'], { color: 'loud' }, 'yes', null, 3]) {
    const r = rd(bad)
    expect(r.closed === null && r.problems.length === 1 && /config "learn\.closed" .* — it is read as not written/.test(r.problems[0]), `[learn] ${JSON.stringify(bad)} is named, and read as not written`, r.problems.join('\n'))
  }
  // written, it is the whole answer: only colour closed, though the config turns other rules on
  const root = project('learn-list', { config: { ...BASE_CONFIG, rules: { 'color-family-allowlist': { severity: 'error', allowedFamilies: ['white', 'black'] }, ...UTIL_OFF }, learn: { closed: ['color'] } } })
  const p = inFile(await lint(root), PROBE)
  expect(startsWithAny(p, 'bg-violet-500')[0]?.severity === 'error' && startsWithAny(p, 'text-slate-400')[0]?.severity === 'error' && !startsWithAny(p, 'text-sm').length && !startsWithAny(p, 'p-[14px]').length, '[learn] ["color"]: the palette is closed, the type and spacing scales open', shown(p))
  const warnRoot = project('learn-warn', { config: { ...BASE_CONFIG, rules: { ...STARTER_RULES, ...UTIL_OFF }, learn: { closed: { fontSize: 'warn' } } } })
  const q = inFile(await lint(warnRoot), PROBE)
  expect(startsWithAny(q, 'text-sm')[0]?.severity === 'warn' && startsWithAny(q, 'text-xl')[0]?.severity === 'warn' && startsWithAny(q, 'text-[13px]')[0]?.severity === 'warn' && !startsWithAny(q, 'bg-violet-500').length, '[learn] { "fontSize": "warn" }: the type scale is closed at warn', shown(q))
}

// ── [convention] a framework default used often is still not the project's ─────────────────────
{
  const files = {}
  for (let i = 0; i < 10; i++) files[`app/components/C${i}.tsx`] = `export const C${i} = () => (<>\n${'  <p className="text-sm bg-violet-500 bg-[#123456] p-4">x</p>\n'.repeat(3)}</>)\n`
  for (const [tag, closed, expectFlagged] of [['conv-open', undefined, false], ['conv-closed', ['color', 'fontSize'], true]]) {
    const root = project(tag, { files: { ...files, [PROBE]: null }, config: { ...BASE_CONFIG, rules: { ...STARTER_RULES, ...UTIL_OFF }, ...(closed ? { learn: { closed } } : {}) } })
    const r = await lint(root)
    const fw = all(r).filter((f) => /^(text-sm|bg-violet-500)/.test(f.value))
    const raw = all(r).filter((f) => f.value.startsWith('bg-[#123456]') && f.rule !== 'prefer-token-class')
    expect(r.learnedSystem?.conventionTier === true, `[convention] ${tag}: the project has a convention tier`, JSON.stringify(r.learnedSystem?.counts))
    if (expectFlagged) expect(fw.length === 60 && fw.every((f) => f.severity === 'error' && /never by use alone; 30 uses in 10 files/.test(f[SHOWN_VALUE] ?? '')) && !raw.length, '[convention] closed: text-sm and bg-violet-500, 30 uses each, are errors; a raw colour used as often is a convention, legal', shown(fw.slice(0, 2)) + '\n' + shown(raw))
    else expect(!fw.length && !raw.length, '[convention] open: neither is a finding', shown([...fw, ...raw]))
  }
}

// ── [literal-convention] a raw literal the project uses as a convention is its own ─────────────
{
  // 12 files, 6 of them using p-[14px] (14px is also a framework step, p-3.5) and 6 m-[70px]
  const files = { [PROBE]: null }
  for (let i = 0; i < 12; i++) files[`app/components/L${i}.tsx`] = `export const L${i} = () => <div className="bg-brand text-foreground p-4 m-2 gap-3 text-body ${i < 6 ? 'p-[14px]' : 'm-[70px]'}">l</div>\n`
  files['app/components/Once.tsx'] = 'export const O = () => <div className="p-[23px]">o</div>\n'
  const verdicts = (r) => all(r).filter((f) => /^(p-\[14px\]|m-\[70px\]|p-\[23px\])/.test(f.value) && f.rule !== 'prefer-token-class')
  for (const [tag, extra] of [['arbitrary', { rules: { ...STARTER_RULES, 'arbitrary-values': 'error', ...UTIL_OFF } }], ['closed-spacing', { rules: { ...STARTER_RULES, ...UTIL_OFF }, learn: { closed: { spacing: 'error' } } }]]) {
    const r = await lint(project(`litconv-${tag}`, { files, config: { ...BASE_CONFIG, ...extra } }))
    const v = verdicts(r)
    expect(r.learnedSystem?.conventionTier === true, `[literal-convention] ${tag}: the project has a convention tier`, JSON.stringify(r.learnedSystem?.counts))
    expect(!v.some((f) => /^(p-\[14px\]|m-\[70px\])/.test(f.value)) && v.filter((f) => f.value.startsWith('p-[23px]')).every((f) => f.severity === 'error') && v.some((f) => f.value.startsWith('p-[23px]')), `[literal-convention] ${tag}: p-[14px] (also a framework step) and m-[70px], each 6 uses in 6 files, are conventions, legal; p-[23px], used once, is an error`, shown(v))
  }
}

// ── [grid] closed spacing with no spacing tokens of its own ───────────────────────────────────
{
  const root = project('grid', { files: { [PROBE]: 'export const G = () => <div className="gap-4 p-3 p-3.5 m-[20px]">g</div>\n' }, config: { ...BASE_CONFIG, rules: { ...STARTER_RULES, ...UTIL_OFF }, learn: { closed: ['spacing'] } } })
  const r = await lint(root)
  const p = inFile(r, PROBE)
  expect(!startsWithAny(p, 'gap-4').length && !startsWithAny(p, 'p-3 ').length && !startsWithAny(p, 'm-[20px]').length && startsWithAny(p, 'p-3.5')[0]?.severity === 'error', '[grid] on the identity\'s 4px grid: gap-4, p-3 and m-[20px] are legal, p-3.5 (14px) is an error', shown(p))
  const out = dna(root, 'check', '--audit')
  expect(/ℹ grid: 4px — the grid the identity records \("scales\.spacing"\), because spacing is a closed axis and none is inferred/.test(out.out), '[grid] the grid line says where the grid came from', out.out)
}

// ── [primitives] typography-role's allowFiles ──────────────────────────────────────────────────
{
  const root = project('prim', { files: { 'app/ui/Text.tsx': 'export const T = () => <span className="text-sm">t</span>\n' }, config: { ...BASE_CONFIG, rules: { ...STRICT_RULES, 'typography-role': { severity: 'error', allowFiles: ['app/ui'] }, ...UTIL_OFF } } })
  const r = await lint(root)
  expect(!inFile(r, 'app/ui/Text.tsx').length && startsWithAny(inFile(r, PROBE), 'text-sm')[0]?.severity === 'error', '[primitives] text-sm in a type primitive (allowFiles) is legal; elsewhere it is an error', shown(all(r)))
}

// ── [not-run] a turned-on rule "learn.closed" leaves open: never ✓ ────────────────────────────
{
  const clean = 'export const K = () => <p className="text-body text-foreground bg-brand p-4">k</p>\n'
  const root = project('notrun', { files: { [PROBE]: clean }, config: { ...BASE_CONFIG, rules: { 'color-family-allowlist': { severity: 'error', allowedFamilies: ['white', 'black'] }, 'builtin-type-size': { severity: 'error' }, ...UTIL_OFF }, learn: { closed: ['color'] } } })
  const out = dna(root, 'check', '--audit')
  const head = out.out.split('\n').find((l) => /ds-lint/.test(l)) ?? ''
  expect(out.code === 0 && /^⚠ ds-lint clean/.test(head) && /builtin-type-size not run/.test(head), '[not-run] the headline is ⚠ (not ✓), names the rule, and the exit code stays 0', out.out)
  expect(/⚠ builtin-type-size did not run \(learned engine\) — the config turns it on \(error\), and "learn\.closed" leaves its axis "fontSize" open or below error/.test(out.out), '[not-run] ...one line says why and what to write', out.out)
  const json = JSON.parse(dna(root, 'check', '--audit', '--json').out)
  const nr = (json.rulesNotRun ?? []).find((n) => n.rule === 'builtin-type-size')
  expect(nr?.reason === ENGINE_NOT_RUN && JSON.stringify(nr.open) === JSON.stringify(['fontSize']), '[not-run] --json lists it in rulesNotRun', JSON.stringify(json.rulesNotRun))
  const doc = JSON.parse(dna(root, 'doctor', '--json').out).checks.find((c) => c.id === 'rules')
  expect(doc?.status === 'warn' && /builtin-type-size is turned on and does not run/.test(doc.detail) && /learn\.closed/.test(doc.fix ?? ''), '[not-run] doctor warns on its rules line', JSON.stringify(doc))
}

// ── [not-read] a learn.closed value dna cannot read: never ✓ ─────────────────────────────────
{
  const clean = 'export const K = () => <p className="text-body text-foreground bg-brand p-4">k</p>\n'
  const root = project('notread', { files: { [PROBE]: clean }, config: { ...BASE_CONFIG, rules: { ...STARTER_RULES, ...UTIL_OFF }, learn: { closed: 'yes' } } })
  const out = dna(root, 'check', '--audit')
  const head = out.out.split('\n').find((l) => /ds-lint/.test(l)) ?? ''
  expect(out.code === 0 && /^⚠ ds-lint clean/.test(head) && /learn\.closed not run/.test(head) && /⚠ "learn\.closed" was not read — config "learn\.closed" is "yes"/.test(out.out), '[not-read] a bad "learn.closed" makes the headline ⚠ and is named on its own line; the exit code stays 0', out.out)
  const json = JSON.parse(dna(root, 'check', '--audit', '--json').out)
  expect((json.rulesNotRun ?? []).some((n) => n.rule === 'learn.closed' && n.reason === CLOSED_NOT_READ), '[not-read] --json lists it in rulesNotRun', JSON.stringify(json.rulesNotRun))
}

// ── [opened] a turned-on rule on an axis learn.closed names as open: said, not ⚠ ──────────────
{
  const clean = 'export const K = () => <p className="text-body text-sm text-foreground bg-brand p-4">k</p>\n'
  const root = project('opened', { files: { [PROBE]: clean }, config: { ...BASE_CONFIG, rules: { ...STARTER_RULES, 'builtin-type-size': { severity: 'error' }, ...UTIL_OFF }, learn: { closed: { fontSize: false } } } })
  const out = dna(root, 'check', '--audit')
  const head = out.out.split('\n').find((l) => /ds-lint/.test(l)) ?? ''
  expect(out.code === 0 && /^✓ ds-lint clean/.test(head) && /ℹ builtin-type-size is turned on \(error\), and "learn\.closed" opens its axis "fontSize": it does not run there/.test(out.out), '[opened] { "fontSize": false } is the project\'s decision: text-sm is legal, one ℹ line says the rule does not run there, the headline stays ✓', out.out)
}

// ── [family] the colour family on an open palette, and dna allow family ───────────────────────
{
  // the palette replaced: a stock family's class is a finding on an open axis too
  const files = { [TW]: TW3_FILES[TW].replace('theme: { extend: {', "theme: { colors: { brand: '#e8f1eb', white: '#ffffff' }, extend: {"), [PROBE]: 'export const F = () => <div className="bg-violet-500">f</div>\n' }
  const root = project('family', { files, config: { ...BASE_CONFIG, rules: { ...STARTER_RULES, ...UTIL_OFF } } })
  const f = startsWithAny(inFile(await lint(root), PROBE), 'bg-violet-500')[0]
  expect(f && /to keep it: dna allow color <value> --as violet-500/.test(f.value) && !/allow family/.test(f.value), '[family] on an open palette, "to keep it" names the one colour, never `dna allow family` (which would close the palette)', f?.value)
  w(root, '.dna/decisions.jsonl', '')
  const a = dna(root, 'allow', 'family', 'violet', '--why', 'campaign', '--yes')
  expect(a.code === 0 && /⚠ this closes the colour axis \(learned engine\).*"learn": \{ "closed": \{ "color": false \} \}/.test(a.out), '[family] dna allow family on an open palette says it closes the colour axis, and how to keep it open', a.out + a.err)
  const b = dna(root, 'allow', 'family', 'slate', '--why', 'campaign', '--yes')
  expect(b.code === 0 && !/closes the colour axis/.test(b.out), '[family] ...and says nothing once the palette is closed', b.out + b.err)
}

// ── [ghost] ghost-tokens turned on runs on the learned engine ─────────────────────────────────
{
  const files = { 'app/styles/globals.css': '@tailwind base;\n:root { --foreground: #111111; --background: #ffffff; --unused-x: #abcdef; }\n' }
  const on = await lint(project('ghost-on', { files, config: { ...BASE_CONFIG, rules: { ...STARTER_RULES, 'ghost-tokens': { severity: 'warn' }, ...UTIL_OFF } } }))
  const off = await lint(project('ghost-off', { files, config: { ...BASE_CONFIG, rules: { ...STARTER_RULES, ...UTIL_OFF } } }))
  expect(all(on).some((f) => f.rule === 'ghost-tokens' && f.value === '--unused-x') && !all(off).some((f) => f.rule === 'ghost-tokens'), '[ghost] turned on, --unused-x is reported (--audit); not named, it is dna doctor\'s line as before', shown(all(on).filter((f) => f.rule === 'ghost-tokens')))
}

// ── [other] not Tailwind 3's config ───────────────────────────────────────────────────────────
{
  // Tailwind 4, CSS-first: the defaults come from the CSS import, not from a JS config
  const tw4 = {
    'package.json': JSON.stringify({ name: 'tw4-app', private: true, dependencies: { tailwindcss: '4.1.0' } }),
    'app/styles/app.css': '@import "tailwindcss";\n@theme { --color-brand: #e8f1eb; --text-body: 15px; }\n',
    'app/components/A.tsx': 'export const A = () => <div className="bg-brand text-body bg-violet-500 text-sm p-4">a</div>\n',
    '.dna/identity.yaml': 'palette:\n  brand: { value: "#e8f1eb", from: code }\nscales:\n  spacing: 4\nfamilies:\n  allowed: []\n',
  }
  const cfg = { includePaths: ['app'], tokenSources: ['app/styles/app.css'] }
  const open = inFile(await lint(project('tw4-open', { base: tw4, config: { ...cfg, rules: { ...UTIL_OFF } } })), 'app/components/A.tsx')
  const closed = inFile(await lint(project('tw4-closed', { base: tw4, config: { ...cfg, rules: { 'color-family-allowlist': { severity: 'error', allowedFamilies: ['white'] }, 'builtin-type-size': { severity: 'error' }, ...UTIL_OFF } } })), 'app/components/A.tsx')
  expect(!open.length, '[other] Tailwind 4 open: bg-violet-500 and text-sm are declared defaults', shown(open))
  expect(startsWithAny(closed, 'bg-violet-500')[0]?.severity === 'error' && startsWithAny(closed, 'text-sm')[0]?.severity === 'error' && !startsWithAny(closed, 'bg-brand').length && !startsWithAny(closed, 'text-body').length && !startsWithAny(closed, 'p-4').length, '[other] Tailwind 4 closed by the same rules: its defaults are errors, its own @theme tokens legal', shown(closed))

  // plain CSS: no framework defaults at all; the same config is read the same way
  const css = { '.dna/identity.yaml': 'palette:\n  brand: { value: "#0055aa", from: code }\nscales:\n  spacing: 8\nfamilies:\n  allowed: []\n', 'app/tokens.css': ':root { --brand: #0055aa; --space-1: 8px; --space-2: 16px; --space-3: 24px; }\n' }
  for (let i = 0; i < 10; i++) css[`app/f${i}.css`] = `.f { padding: 16px; margin: 8px; gap: 24px; color: #0055aa; padding-top: 16px; margin-top: 8px;${i < 3 ? ' background: #ff00aa;' : ''} }\n`
  css['app/probe.css'] = '.p { padding: 50px; color: #00ff00; background: #ff00aa; }\n'
  const plainCfg = { includePaths: ['app'], tokenSources: ['app/tokens.css'] }
  const openCss = inFile(await lint(project('css-open', { base: css, config: plainCfg })), 'app/probe.css')
  const closedCss = inFile(await lint(project('css-closed', { base: css, config: { ...plainCfg, rules: { 'off-grid-spacing': { severity: 'error' }, 'color-family-allowlist': { severity: 'error', allowedFamilies: ['white'] } } } })), 'app/probe.css')
  expect(openCss.length === 2 && openCss.every((f) => f.severity === 'warn' && f.rule === 'unusual-value'), '[other] plain CSS open: an unusual spacing and colour are warnings', shown(openCss))
  expect(closedCss.length === 2 && closedCss.every((f) => f.severity === 'error' && f.rule === 'unusual-value') && !startsWithAny(closedCss, 'background: #ff00aa').length, '[other] plain CSS closed: the same two are errors, the project\'s convention (#ff00aa) stays legal', shown(closedCss))
}

// ── [starter] the placeholder ──────────────────────────────────────────────────────────────────
{
  const starter = starterConfigFor({ ...structuredClone(DEFAULT_CONFIG), includePaths: ['app'] }, [])
  expect(isStarterPlaceholder('color-family-allowlist', starter.rules['color-family-allowlist']) && oldRulesTurnedOn(starter.rules).length === 0, '[starter] the entry dna start writes is the placeholder: it turns nothing on', JSON.stringify(starter.rules))
  expect(!isStarterPlaceholder('color-family-allowlist', { severity: 'error', allowedFamilies: ['white'] }) && !isStarterPlaceholder('color-family-allowlist', { severity: 'warn' }) && !isStarterPlaceholder('arbitrary-values', { severity: 'error' }), '[starter] a family listed, another severity, or another rule is a choice')
}

for (const t of tmps) fs.rmSync(t, { recursive: true, force: true })
if (failures) { console.log(`\n✗ ${failures} failure(s)`); process.exit(1) }
console.log('\n✓ all closed-systems checks passed')
