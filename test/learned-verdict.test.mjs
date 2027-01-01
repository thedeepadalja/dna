#!/usr/bin/env node
/**
 * Issue #540 (M3, ADR-0006 §3) — the learned engine's ONE verdict function (core/judge.mjs), and
 * the rule changes that come with it. The old engine is the default and unchanged.
 *
 *   [verdict]  declared, adopted, convention, on the inferred grid, an exception → legal; a near
 *              miss of a declared or a convention value → `off-system-near-miss` (error, "did you
 *              mean X" beside the value, never in it); anything else → `unusual-value` (warn), an
 *              error only through the config; colour, type, radius, font family alike
 *   [form]     a legal value still gets the form checks (prefer-token-class, prefer-token)
 *   [rules]    builtin-type-size, off-grid-spacing, color-family-allowlist and ghost-tokens do not
 *              run on the learned engine (the verdict judges those values; the unused tokens are
 *              `dna doctor`'s information line); the learned rule table; an old rule the config
 *              turns on closes its axis (#721, test/closed-systems.test.mjs), its options still read
 *   [source]   a diff run judges with the RECORDED system (.dna/usage.json), an --audit with this
 *              run's counts; the ignore account of an audit agrees with its findings
 *   [old]      the old engine raises its own rules, never the verdict's
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { runLint, loadConfig, DEFAULT_CONFIG } from '../core/index.mjs'
import { runDoctor } from '../core/doctor.mjs'
import { SHOWN_VALUE } from '../core/rules.mjs'
import { NEAR_MISS, UNUSUAL } from '../core/judge.mjs'
import { LEARNED_RULES, OLD_ENGINE_RULES } from '../core/lint.mjs'
import { readClosedAxes } from '../core/closed-axes.mjs' // #721
// #658 — this file tests another mechanism on near misses that block: the pre-0.2.40 block policy ("block": "all")
const pre658 = (c) => (c?.engine === 'learned' && !c.rules?.['off-system-near-miss'] ? { ...c, rules: { ...(c.rules ?? {}), 'off-system-near-miss': { block: 'all' } } } : c)

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'dna.mjs')
let failures = 0
const expect = (cond, msg, detail) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`); if (detail) console.log(`      ${String(detail).split('\n').join('\n      ')}`) } else console.log(`  ✓ ${msg}`) }
console.log('\nlearned verdict: one verdict for every axis, and the rule changes (issue #540)')

const w = (root, f, c) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), c) }
const git = (root, ...args) => spawnSync('git', args, { cwd: root, encoding: 'utf8' })
const dna = (root, ...args) => spawnSync(process.execPath, [BIN, ...args], { cwd: root, encoding: 'utf8' })
async function lint(opts) {
  const log = console.log, err = console.error
  console.log = () => {}; console.error = () => {}
  try { return await runLint(opts) } finally { console.log = log; console.error = err }
}
const all = (r) => [...r.errors.map((f) => ({ ...f, severity: 'error' })), ...r.warnings.map((f) => ({ ...f, severity: 'warn' }))]
const about = (r, text) => all(r).filter((f) => f.value.startsWith(text))
const one = (r, text) => { const f = about(r, text); return f.length === 1 ? f[0] : null }

const IDENTITY = `palette:
  brand: { value: "#0055aa", from: code }
scales:
  spacing: 8
  type:
    small: { value: "12", from: code }
    body: { value: "14", from: code }
    large: { value: "20", from: code }
families:
  allowed: []
`
/** A plain-CSS project big enough for a convention tier (10 style-bearing files, 60 uses): the
 *  declared values (8/16/24px, #0055aa, 14px of a 12/14/20px type scale — three steps, so no sparse
 *  axis (#617) —, a 4px radius) in every file, and conventions
 *  (36px, #ff00aa) in three. `extra` → more files. */
function cssProject(config = { engine: 'learned' }, extra = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-540-'))
  w(root, '.dna/identity.yaml', IDENTITY)
  w(root, 'app/tokens.css', ':root { --brand: #0055aa; --spacing-1: 8px; --spacing-2: 16px; --spacing-3: 24px; --font-size-small: 12px; --font-size-body: 14px; --font-size-large: 20px; --radius-sm: 4px; --unused-x: #abcdef; }\n')
  for (let i = 0; i < 10; i++) w(root, `app/f${i}.css`, `.f { padding: 16px; margin: 8px; gap: 24px; color: #0055aa; font-size: 14px; border-radius: 4px;${i < 3 ? ' padding-top: 36px; background: #ff00aa;' : ''} }\n`)
  for (const [f, c] of Object.entries(extra)) w(root, f, c)
  if (config) w(root, CONFIG, JSON.stringify(pre658({ includePaths: ['app'], tokenSources: ['app/**/*.css'], ...config })))
  return root
}
const PROBE = 'app/probe.css'
const CONFIG = ['ds-lint', 'config', 'json'].join('.') // the fixture's dna config file name
const TW = ['tailwind', 'config', 'js'].join('.') // the fixture's theme config file name
const PROBE_CSS = [
  '.p1 { padding: 17px; }',          // near miss of the declared 16px
  '.p2 { padding: 37px; }',          // near miss of the convention 36px
  '.p3 { padding: 50px; }',          // unusual: off the 8px grid, near nothing
  '.p4 { padding: 48px; }',          // on the inferred grid: legal
  '.p5 { padding: 1px; }',           // an exception (0, 1, 2): legal
  '.p6 { color: #0055ab; }',         // near miss of the declared #0055aa
  '.p7 { color: #00ff00; }',         // unusual colour
  '.p8 { font-size: 15px; }',        // near miss of the declared 14px
  '.p9 { border-radius: 10px; }',    // unusual radius
  '.pa { color: #ff00aa; }',         // a convention: legal (36px is checked in the files that hold it)
].join('\n') + '\n'

// ── verdict ─────────────────────────────────────────────────────────────────────────────────
{
  const root = cssProject(undefined, { [PROBE]: PROBE_CSS })
  const r = await lint({ root, audit: true })
  const ls = r.learnedSystem
  expect(ls?.conventionTier === true && ls.grid?.px === 8, '[verdict] the project has a convention tier and an inferred 8px grid', JSON.stringify(ls))
  const near17 = one(r, 'padding: 17px')
  expect(near17?.rule === NEAR_MISS && near17.severity === 'error' && near17.nearMatch === 'did you mean 16px? 1px from the declared value 16px', '[verdict] a near miss of a declared value is off-system-near-miss (error), "did you mean" the declared value', JSON.stringify(near17))
  expect(near17 && !near17.value.includes('16px') && near17.value.includes('to keep it: dna allow spacing 17') && near17[SHOWN_VALUE].endsWith('(did you mean 16px? 1px from the declared value 16px)'), '[verdict] ...the value it is near rides beside `value` (data), on the printed line', JSON.stringify(near17))
  const near37 = one(r, 'padding: 37px')
  expect(near37?.rule === NEAR_MISS && /from the convention value 36px/.test(near37.nearMatch), '[verdict] a near miss of a CONVENTION value is one too, naming the convention', JSON.stringify(near37))
  const odd = one(r, 'padding: 50px')
  expect(odd?.rule === UNUSUAL && odd.severity === 'warn' && /neither declared nor a convention: 1 use in 1 file; a convention needs 3 uses in 2 files; off the 8px grid\)$/.test(odd[SHOWN_VALUE]) && !/use in|grid/.test(odd.value), '[verdict] anything else is unusual-value (warn), the counts and the grid on the printed line only', JSON.stringify({ ...odd, shown: odd?.[SHOWN_VALUE] }))
  expect(!about(r, 'padding: 48px').length && !about(r, 'padding: 1px').length, '[verdict] a multiple of the inferred grid, and an exception, are legal')
  expect(!about(r, 'padding-top: 36px').length && !about(r, 'color: #ff00aa').length && !about(r, 'padding: 16px').length, '[verdict] a convention and a declared value are legal')
  expect(one(r, 'color: #0055ab')?.rule === NEAR_MISS && /did you mean #0055aa\? ΔE 0\.\d from the declared value #0055aa/.test(one(r, 'color: #0055ab').nearMatch), '[verdict] colour: a near miss names the declared colour and the ΔE', JSON.stringify(one(r, 'color: #0055ab')))
  expect(one(r, 'color: #00ff00')?.rule === UNUSUAL && /dna allow color #00ff00 --as <name>/.test(one(r, 'color: #00ff00').value), '[verdict] colour: unusual, with the command that keeps it')
  expect(one(r, 'font-size: 15px')?.rule === NEAR_MISS && /did you mean 14px\?/.test(one(r, 'font-size: 15px').nearMatch) && /dna allow type 15/.test(one(r, 'font-size: 15px').value), '[verdict] type: a near miss of a declared size')
  expect(one(r, 'border-radius: 10px')?.rule === UNUSUAL && /dna allow radius 10 --as <name>/.test(one(r, 'border-radius: 10px').value), '[verdict] radius: unusual')
  expect(!all(r).some((f) => ['off-grid-spacing', 'arbitrary-values', 'color-family-allowlist', 'builtin-type-size', 'ghost-tokens', 'prefer-scale-step'].includes(f.rule)), '[rules] none of the old value rules, nor ghost-tokens, runs on the learned engine', all(r).map((f) => f.rule).join(', '))

  // adopted → legal
  const a = dna(root, 'allow', 'spacing', '50', '--why', 'hero spacing', '--yes')
  const r2 = await lint({ root, audit: true })
  expect(a.status === 0 && !about(r2, 'padding: 50px').length && about(r2, 'padding: 17px').length === 1, '[verdict] a value adopted with `dna allow spacing` is legal', a.stdout + a.stderr)

  // an error only through the config
  w(root, CONFIG, JSON.stringify(pre658({ includePaths: ['app'], tokenSources: ['app/**/*.css'], engine: 'learned', rules: { [UNUSUAL]: { severity: 'error' } } })))
  const r3 = await lint({ root, audit: true })
  expect(r3.errors.some((f) => f.rule === UNUSUAL && f.value.startsWith('color: #00ff00')), '[verdict] "unusual-value": { "severity": "error" } makes it an error')
}

// ── a small repo: no convention tier, declared values only ──────────────────────────────────
{
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-540-small-'))
  w(root, '.dna/identity.yaml', IDENTITY)
  w(root, 'app/tokens.css', ':root { --spacing-2: 16px; }\n')
  w(root, 'app/a.css', '.a { padding: 16px; margin: 40px; } .b { margin: 40px; } .c { margin: 40px; }\n')
  w(root, 'app/b.css', '.a { margin: 40px; }\n')
  w(root, CONFIG, JSON.stringify(pre658({ includePaths: ['app'], tokenSources: ['app/**/*.css'], engine: 'learned', learn: { grid: 16 } })))
  const r = await lint({ root, audit: true })
  const f = about(r, 'margin: 40px')
  expect(f.length === 4 && f.every((x) => x.rule === UNUSUAL && /there is no convention tier \(a small repo\): only declared values are legal; off the 16px grid\)$/.test(x[SHOWN_VALUE])), '[verdict] below K files / U uses a frequent value is no convention: unusual, and the line says why', JSON.stringify(f.map((x) => x[SHOWN_VALUE])))
}

// ── form checks on a legal value ─────────────────────────────────────────────────────────────
{
  const root = cssProject({ engine: 'learned', rules: { 'prefer-token': { severity: 'warn' } } }, { 'app/form.css': '.x { color: #0055aa; }\n' })
  const r = await lint({ root, audit: true })
  const f = about(r, 'color: #0055aa')
  expect(f.length >= 1 && f.every((x) => x.rule === 'prefer-token'), '[form] a declared colour written as a literal gets prefer-token (a form check), no verdict finding', JSON.stringify(f))
}

// ── the rule table ──────────────────────────────────────────────────────────────────────────
{
  const learned = loadConfig(cssProject({ engine: 'learned', rules: { 'off-grid-spacing': { severity: 'warn', exceptions: [0, 1, 2, 17] }, 'ghost-tokens': { severity: 'off' }, 'color-family-allowlist': { severity: 'error', allowedFamilies: [] } } }))
  const names = Object.keys(learned.rules).filter((n) => !learned.rulesMerge.oldEngineEntries.includes(n)) // an old rule's entry is carried for its options
  expect(names.includes(NEAR_MISS) && names.includes(UNUSUAL) && !['builtin-type-size', 'arbitrary-values', 'color-family-allowlist', 'prefer-scale-step', 'font-family-allowlist'].some((n) => names.includes(n)), '[rules] the learned table has the verdict\'s two rules and none of the old value rules', names.join(', '))
  expect(learned.rules[NEAR_MISS].severity === 'error' && learned.rules[UNUSUAL].severity === 'warn' && learned.rules['raw-value'].severity === 'off' && JSON.stringify(Object.keys(LEARNED_RULES)) === JSON.stringify([NEAR_MISS, UNUSUAL, 'raw-value']), '[rules] off-system-near-miss is an error, unusual-value a warning, and raw-value (#694) off by default (#697)')
  // #721 — an old rule the config turns on (off-grid-spacing: warn) is honoured in its own scope
  // (core/closed-axes.mjs: a spacing value off the grid), and is no longer "not run"; one set off
  // (ghost-tokens) is still said; the starter's placeholder entry (color-family-allowlist, no families) turns nothing on
  const closedSpacing = readClosedAxes(learned)
  expect(JSON.stringify(learned.rulesMerge.notOnEngine) === JSON.stringify(['ghost-tokens']) && !learned.rulesMerge.unknown.length && learned.rulesMerge.oldEngineEntries.length === 3 && JSON.stringify(closedSpacing.honoured) === JSON.stringify([{ rule: 'off-grid-spacing', severity: 'warn', axes: ['spacing'], scope: 'offGrid' }]) && closedSpacing.axes.size === 0 && closedSpacing.offGrid === 'warn', '[rules] an old rule the config turns on is honoured in its scope (#721), never unknown; one set off is said; the starter\'s placeholder entry turns nothing on', JSON.stringify({ merge: learned.rulesMerge, closed: closedSpacing }))
  const old = loadConfig(cssProject({ engine: 'old' }))
  expect(JSON.stringify(Object.keys(old.rules)) === JSON.stringify(Object.keys(DEFAULT_CONFIG.rules).filter((r) => !['font-family-allowlist', 'unknown-utility', 'contradicting-utilities'].includes(r))), '[old] the old engine\'s table is the built-in one, unchanged (less the rules gated on a fonts block and a Tailwind setup)', Object.keys(old.rules).join(', '))
  expect(Object.keys(OLD_ENGINE_RULES).every((r) => Object.hasOwn(DEFAULT_CONFIG.rules, r)), '[rules] every rule the learned engine does not run is an old-engine rule')

  const quiet = cssProject({ engine: 'learned', rules: { 'off-grid-spacing': { exceptions: [0, 1, 2, 17] } } }, { [PROBE]: PROBE_CSS })
  const q = await lint({ root: quiet, audit: true })
  const qd = (await runDoctor({ root: quiet })).checks.find((c) => c.id === 'rules')
  expect(!/not run by the learned engine/.test(dna(quiet, 'check', '--audit').stdout) && qd.status === 'ok' && !/off-grid-spacing/.test(qd.detail) && !about(q, 'padding: 17px').length, '[rules] an options-only entry is not said, is no rule on doctor\'s line, and its options are read (17px kept)', JSON.stringify(qd))
  const root = cssProject({ engine: 'learned', rules: { 'off-grid-spacing': { severity: 'warn', exceptions: [0, 1, 2, 17] } } }, { [PROBE]: PROBE_CSS })
  const out = dna(root, 'check', '--audit').stdout
  expect(!/not run by the learned engine/.test(out) && /ℹ old-engine rules the config turns on: off-grid-spacing \(warn\): a spacing value off the grid is not made legal by a framework default/.test(out), '[rules] check names the old rule in one line: what it does (#721)', out)
  const r = await lint({ root, audit: true })
  expect(!about(r, 'padding: 17px').length && about(r, 'padding: 37px').length === 1, '[rules] ...and its exceptions option is still read (17px kept)')
  const doc = (await runDoctor({ root })).checks.find((c) => c.id === 'rules')
  expect(doc.status === 'ok' && /old-engine rules the config turns on: off-grid-spacing \(warn\)/.test(doc.detail) && !/not run by the learned engine/.test(doc.detail) && !/do nothing/.test(doc.detail), '[rules] doctor names it on the rules line (what it does, #721), not as an entry that does nothing', JSON.stringify(doc))
}

// ── an ignore comment naming an old rule: never silent in `dna check` (review of #540) ──────
{
  const IGN = '/* ds-lint-ignore-next-line off-grid-spacing -- legacy */\n.i { padding: 17px; }\n.j { padding: 50px; } /* ds-lint-ignore-line arbitrary-values, unusual-value -- hero */\n.k { padding: 51px; } /* ds-lint-ignore-line -- every rule */\n'
  const root = cssProject(undefined, { 'app/ign.css': IGN })
  const out = dna(root, 'check', '--audit').stdout
  expect(/⚠ 2 ignore comments name rules the learned engine does not run \(off-grid-spacing ×1, arbitrary-values ×1\) — honoured as an alias: the old name also suppresses off-system-near-miss \/ unusual-value on the same axis; write the new rule name in its place to stop seeing this; `dna doctor` lists each \(learned engine\)/.test(out), '[rules] check says in one line how many ignore comments name an old rule, and which (an ALL ignore is not one)', out)
  const r = await lint({ root, audit: true })
  expect(JSON.stringify(r.learnedSystem.ignoresNamingOldRules) === JSON.stringify([{ file: 'app/ign.css', line: 1, rules: ['off-grid-spacing'] }, { file: 'app/ign.css', line: 3, rules: ['arbitrary-values'] }]), '[rules] ...and the result names each (learnedSystem.ignoresNamingOldRules)', JSON.stringify(r.learnedSystem.ignoresNamingOldRules))
  expect(!about(r, 'padding: 17px').length && !about(r, 'padding: 50px').length && !about(r, 'padding: 51px').length, '[rules] ...the old name is honoured as an alias on its axis (#558); a verdict rule named beside it, or ALL, still suppresses')
  w(root, 'app/ign.css', '/* ds-lint-ignore-next-line unusual-value -- hero */\n.j { padding: 50px; }\n')
  expect(!/ignore comment/.test(dna(root, 'check', '--audit').stdout), '[rules] no such ignore, no line')
  const old = dna(cssProject({ engine: 'old' }, { 'app/ign.css': IGN }), 'check', '--audit').stdout
  expect(!/the learned engine does not run/.test(old), '[old] the old engine prints no such line', old)
}

// ── builtin-type-size: removed on the learned engine ────────────────────────────────────────
{
  const tw = (config, theme) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-540-tw-'))
    w(root, '.dna/identity.yaml', IDENTITY)
    w(root, TW, `module.exports = { content: ['app/**/*.tsx'], theme: ${theme} }\n`)
    w(root, 'app/A.tsx', 'export const A = () => <div className="text-sm md:text-lg bg-red-500 p-4">a</div>\n')
    w(root, CONFIG, JSON.stringify(pre658({ includePaths: ['app'], tokenSources: [TW], ...config })))
    return root
  }
  const oldR = await lint({ root: tw({ engine: 'old' }, '{ extend: {} }'), audit: true })
  expect(all(oldR).filter((f) => f.rule === 'builtin-type-size').length === 2 && /Tailwind default 14px/.test(one(oldR, 'text-sm').value), '[old] the old engine still raises builtin-type-size, in its words', JSON.stringify(all(oldR)))
  const kept = await lint({ root: tw({ engine: 'learned' }, '{ extend: {} }'), audit: true })
  expect(!all(kept).length, '[rules] learned, the framework\'s sizes and colours kept: text-sm, md:text-lg and bg-red-500 are declared, nothing is said', JSON.stringify(all(kept)))
  const replaced = await lint({ root: tw({ engine: 'learned' }, "{ fontSize: { body: '14px' }, colors: { brand: '#0055aa' } }"), audit: true })
  const lg = one(replaced, 'md:text-lg (18px)'), sm = about(replaced, 'text-sm')
  expect(lg?.rule === UNUSUAL && !/Tailwind/.test(lg[SHOWN_VALUE]) && !sm.length, '[rules] learned, the sizes replaced: md:text-lg is judged as the 18px it is (unusual), text-sm as 14px (declared); no "Tailwind default"', JSON.stringify(all(replaced).map((f) => f[SHOWN_VALUE] ?? f.value)))
  const red = one(replaced, 'bg-red-500')
  expect(red?.rule === UNUSUAL && /dna allow color <value> --as red-500/.test(red.value) && !/allow family/.test(red.value), '[rules] color-family-allowlist through the verdict: a framework colour the system does not declare is unusual, kept with `dna allow color` (#721: allowing the family would close the palette)', JSON.stringify(red))
  const allowedRoot = tw({ engine: 'learned' }, "{ colors: { brand: '#0055aa' } }")
  w(allowedRoot, '.dna/identity.yaml', IDENTITY.replace('allowed: []', 'allowed: [red]'))
  expect(!about(await lint({ root: allowedRoot, audit: true }), 'bg-red-500').length, '[rules] ...and an allowed family is legal')
}

// ── a built-in size class the system does not declare: by its name, never a near miss by its guessed px (review of #540) ──
{
  // a preset's theme is not read, so no default is declared: `text-sm` (12 files) and `text-lg` (1)
  // are judged by name; 13px and 17px are conventions a guessed 14px / 18px must not be "near"
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-540-preset-'))
  w(root, '.dna/identity.yaml', 'palette:\n  brand: { value: "#0055aa", from: code }\n')
  w(root, TW, "module.exports = { content: ['app/**/*.tsx'], presets: [{ theme: {} }] }\n")
  for (let i = 0; i < 12; i++) w(root, `app/S${i}.tsx`, `export const S${i} = () => <p className="text-sm${i < 3 ? ' text-[13px] text-[17px]' : ''}">s</p>\n`)
  w(root, 'app/L.tsx', 'export const L = () => <p className="text-lg">l</p>\n')
  w(root, CONFIG, JSON.stringify(pre658({ includePaths: ['app'], tokenSources: [TW], engine: 'learned', learn: { smallRepoUses: 10 } })))
  const r = await lint({ root, audit: true })
  expect(r.learnedSystem?.conventionTier === true && !about(r, 'text-sm').length, '[verdict] a built-in size class used as a convention by its name (text-sm, 12 files) is legal — never "did you mean 13px" by its guessed 14px', JSON.stringify(all(r).map((f) => f[SHOWN_VALUE] ?? f.value)))
  const lg = one(r, 'text-lg (18px)')
  expect(lg?.rule === UNUSUAL && !lg.nearMatch && /1 use in 1 file/.test(lg[SHOWN_VALUE]), '[verdict] a rare one is unusual-value, counted by its name — not a near miss of the 17px convention', JSON.stringify({ ...lg, shown: lg?.[SHOWN_VALUE] }))
  expect(!about(r, 'text-[13px]').length && !about(r, 'text-[17px]').length, '[verdict] ...and the conventions themselves are legal')
}

// ── ghost-tokens: dna doctor's information on the learned engine ────────────────────────────
{
  const learned = cssProject()
  const l = await lint({ root: learned, audit: true })
  const ld = (await runDoctor({ root: learned })).checks.find((c) => c.id === 'unused-tokens')
  expect(!all(l).some((f) => f.rule === 'ghost-tokens'), '[rules] learned: check --audit reports no ghost-tokens')
  expect(ld?.status === 'ok' && ld.fix == null && JSON.stringify(ld.unusedTokens.unused) === JSON.stringify(['--brand', '--font-size-body', '--font-size-large', '--font-size-small', '--radius-sm', '--spacing-1', '--spacing-2', '--spacing-3', '--unused-x']) && /information only \(learned engine\)/.test(ld.detail), '[rules] learned: doctor lists the unused custom properties as information (ok, no fix)', JSON.stringify(ld))
  // review of #540 — a theme config that was not read qualifies the list (the theme-config line says why)
  const broken = cssProject({ engine: 'learned', tokenSources: ['app/**/*.css', TW] }, { [TW]: "import x from 'not-installed-plugin'\nexport default { theme: {} }\n" })
  const bd = (await runDoctor({ root: broken })).checks.find((c) => c.id === 'unused-tokens')
  expect(bd?.status === 'ok' && bd.unusedTokens.themeConfigNotRead === true && /the theme config was not read \(the theme-config line says why\), so a token only it uses is listed as unused/.test(bd.detail), '[rules] learned: a theme config not read is said on the unused-tokens line', JSON.stringify(bd))
  expect(ld.unusedTokens.themeConfigNotRead === undefined, '[rules] ...and only then')
  const old = cssProject({ engine: 'old' })
  const o = await lint({ root: old, audit: true })
  expect(o.warnings.some((f) => f.rule === 'ghost-tokens' && f.value === '--unused-x') && !(await runDoctor({ root: old })).checks.some((c) => c.id === 'unused-tokens'), '[old] old: ghost-tokens in check, no unused-tokens line in doctor')
}

// ── source: a diff judges with the recorded system, an audit with this run's counts ─────────
{
  const root = cssProject()
  git(root, 'init', '-q'); git(root, 'add', '-A'); git(root, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'init')
  const first = await lint({ root, audit: true }) // writes .dna/usage.json: 44px is not in it
  expect(first.learnedUsage?.written === true && first.learnedSystem.counts === 'this run', '[source] an audit judges with this run\'s counts (and records them)', JSON.stringify(first.learnedSystem))
  // a change that uses 44px in three new files: three uses in three files — a convention by THIS run's counts
  for (let i = 0; i < 3; i++) w(root, `app/new${i}.css`, '.n { margin: 44px; }\n')
  const diff = await lint({ root, base: 'HEAD' })
  const d44 = about(diff, 'margin: 44px')
  expect(diff.learnedSystem.counts === '.dna/usage.json' && d44.length === 3 && d44.every((f) => f.rule === UNUSUAL && /not in the counts/.test(f[SHOWN_VALUE])), '[source] a diff run judges with the RECORDED system: the commit\'s own 44px is not made a convention by its own uses', JSON.stringify(d44.map((f) => f[SHOWN_VALUE])))
  expect(diff.learnedUsage?.conventionTier === true && diff.learnedSystem.conventionTier === true, '[source] ...learnedUsage describes this run\'s counts, learnedSystem the system the verdict used')
  const audit = await lint({ root, audit: true })
  expect(audit.learnedSystem.counts === 'this run' && !about(audit, 'margin: 44px').length, '[source] an --audit counts them: 44px (3 uses in 3 files) is a convention, legal', JSON.stringify(about(audit, 'margin: 44px')))
}

// ── the ignore account of an audit judges with this run's counts too ────────────────────────
{
  // no usage.json yet: a system from the recorded counts would have no convention tier, and the
  // reasonless ignore below would suppress an unusual-value on 36px; this run's counts make 36px
  // a convention, so it suppresses nothing — as the findings say
  const root = cssProject(undefined, { 'app/ign.css': '/* ds-lint-ignore-next-line unusual-value */\n.i { padding-top: 36px; }\n/* ds-lint-ignore-next-line unusual-value */\n.j { padding: 50px; }\n' })
  const r = await lint({ root, audit: true })
  const ui = r.unreasonedIgnores ?? []
  expect(ui.length === 1 && ui[0].line === 3 && ui[0].suppressed === 1, '[source] an audit\'s ignore account agrees with its findings: only the ignore over the unusual 50px suppresses', JSON.stringify(ui))
}

// ── old engine: never the verdict's rules ───────────────────────────────────────────────────
{
  const r = await lint({ root: cssProject({ engine: 'old' }, { [PROBE]: PROBE_CSS }), audit: true })
  expect(!all(r).some((f) => f.rule === NEAR_MISS || f.rule === UNUSUAL) && one(r, 'padding: 17px')?.rule === 'off-grid-spacing' && r.learnedSystem === undefined, '[old] the old engine raises off-grid-spacing, never off-system-near-miss / unusual-value, and learns nothing', JSON.stringify(all(r).map((f) => f.rule)))
}

if (failures) { console.log(`\n✗ learned verdict — ${failures} failure(s).`); process.exit(1) }
console.log('\n✓ learned verdict — one verdict for every axis; the old value rules, builtin-type-size and ghost-tokens are off the learned engine; the old engine is unchanged.')
