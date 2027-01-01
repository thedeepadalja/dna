#!/usr/bin/env node
/**
 * Issue #570 (ADR-0006 §1, a "later" source) — the learned engine reads a TypeScript / JavaScript
 * theme object as a declared system source, statically (core/ts-theme.mjs, core/source-ts-theme.mjs).
 *
 *   [declared]   a TS theme's values are declared: a use of one elsewhere is legal; the theme is
 *                named on the closing lines and in `--json`
 *   [definitions] the theme's own definitions are not linted as usage, and are named as such —
 *                the theme object, and the local tables it is read or computed from
 *   [near]       a use elsewhere that is a near miss of a theme value is off-system-near-miss
 *                against that value
 *   [not-theme]  a config, a data table, i18n strings with px-like text, a default export in a
 *                file not named theme: not read as a theme, still linted as usage
 *   [unclear]    a computed value, a spread of an import, a template with substitutions, a theme
 *                made by a call: named (file:line and why), never declared
 *   [tailwind]   a Tailwind-style `{ theme: { extend } }` object of literals and local references
 *                (the shape of a react-email template theme): read; its plugins named
 *   [diff]       a commit that adds a theme file and its uses does not block on the theme's own
 *                definitions (the replay case); #618: a value legal only through the new theme warns
 *   [token-source] a JS/TS token source with no theme is named
 *   [static]     nothing in the theme file is run
 *   [old]        the old engine reads nothing of it: its model, reader settings and findings are
 *                what they were
 *   [bounded]    (#570 review) fan-out, cycles, long const chains, deep member chains and files too
 *                deep to parse: bounded, named, never a crash
 *   definitions are no wider than the theme (#570 review): other keys, shared and exported consts,
 *                and a Tailwind-shaped object's non-theme keys are linted as before
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { runLint, buildModel, loadConfig } from '../core/index.mjs'
import { readerOpts } from '../core/resolvers.mjs'
import { NEAR_MISS } from '../core/judge.mjs'
import { loadSystemSources } from '../core/system-sources.mjs'
import { THEME_READ_LIMIT, readTsThemes } from '../core/ts-theme.mjs'
// #658 — this file tests another mechanism on near misses that block: the pre-0.2.40 block policy ("block": "all")
const pre658 = (c) => (c?.engine === 'learned' && !c.rules?.['off-system-near-miss'] ? { ...c, rules: { ...(c.rules ?? {}), 'off-system-near-miss': { block: 'all' } } } : c)

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'dna.mjs')
let failures = 0
const expect = (cond, msg, detail) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`); if (detail) console.log(`      ${String(detail).split('\n').join('\n      ')}`) } else console.log(`  ✓ ${msg}`) }
console.log('\nTS theme source: a TypeScript/JavaScript theme object is a declared system source (issue #570)')

const w = (root, f, c) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), c) }
const git = (root, ...args) => spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { cwd: root, encoding: 'utf8' })
const commit = (root, msg) => { git(root, 'add', '-A'); return git(root, 'commit', '-qm', msg) }
const dna = (root, ...args) => spawnSync(process.execPath, [BIN, ...args], { cwd: root, encoding: 'utf8' })
async function lint(opts) {
  const log = console.log, err = console.error
  const out = []
  console.log = (...a) => out.push(a.join(' ')); console.error = (...a) => out.push(a.join(' '))
  try { const r = await runLint(opts); r.printed = out.join('\n'); return r } finally { console.log = log; console.error = err }
}
const all = (r) => [...r.errors, ...r.warnings]
const inFile = (r, f) => all(r).filter((x) => x.file === f)
const J = JSON.stringify

const CONFIG = ['ds-lint', 'config', 'json'].join('.')
const TW_CONFIG = ['tailwind', 'config', 'ts'].join('.')
const IDENTITY = `palette:
  ink: { value: "#222222", from: code }
scales:
  spacing: 4
families:
  allowed: []
`
/** A small project (no convention tier: only declared values are legal) with a TS theme. */
function project(files, config = { engine: 'learned' }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-570-'))
  w(root, '.dna/identity.yaml', IDENTITY)
  w(root, 'app/tokens.css', ':root { --ink: #222222; --space-1: 4px; --space-2: 8px; }\n')
  for (const [f, c] of Object.entries(files)) w(root, f, c)
  w(root, CONFIG, JSON.stringify(pre658({ includePaths: ['app'], tokenSources: ['app/tokens.css'], ...config })))
  return root
}

// a named theme of literal scale maps; `stroke` and `fontSize` are keys the JS/TS reader reads as
// style values, so before #570 the theme's own lines were judged as usage
const THEME = [
  'export const theme = {',                       // 1
  "  colors: { brand: '#3366ff', stroke: '#e8e9e9' },", // 2
  "  spacing: { sm: '6px', md: '12px', lg: '24px' },", // 3: three steps on each length axis it judges by near miss — no sparse axis (#617)
  "  fontSize: { body: '15px', small: '11px', large: '20px' },", // 4
  "  radius: { card: '10px' },",                  // 5
  "  fontFamily: { sans: ['Inter', 'Arial', 'sans-serif'] },", // 6
  "  zIndex: { modal: 50 }, typography: { caption: { fontSize: '11px' } },", // 7
  '} as const',                                   // 8
  '',
  "export const tableRow = { padding: '9px' }",  // 10: not the theme: linted
].join('\n') + '\n'
const USES = [
  'export const A = () => (',
  "  <div style={{ padding: '6px', margin: '12px', fontSize: '15px', color: '#3366ff', borderRadius: '10px', fontFamily: 'Inter, Arial, sans-serif' }} />",
  ')',
].join('\n') + '\n'
const NEAR = [
  'export const B = () => (',
  "  <div style={{ padding: '13px', color: '#3366fe', fontSize: '16px', stroke: '#e8e8e8' }} />",
  ')',
].join('\n') + '\n'

// ── declared, definitions, near miss ────────────────────────────────────────────────────────
{
  const root = project({ 'app/theme.ts': THEME, 'app/a.tsx': USES, 'app/b.tsx': NEAR })
  const r = await lint({ root, audit: true })
  const t = r.learnedSystem?.tsThemes
  expect(t?.themes?.length === 1 && t.themes[0].file === 'app/theme.ts' && t.themes[0].name === 'theme' && t.themes[0].line === 1 && J(t.themes[0].declared) === J({ color: 2, spacing: 3, fontSize: 3, radius: 1, fontFamily: 1 }) && J(t.themes[0].keysNotRead) === J(['zIndex', 'typography']), '[declared] the theme is read: 2 colours, 3 spacing steps, 3 font sizes, 1 radius, 1 font list; zIndex and typography named as not read', J(t))
  expect(!inFile(r, 'app/a.tsx').length, '[declared] uses of the theme\'s values elsewhere are legal (spacing, font size, colour, radius, font family)', J(inFile(r, 'app/a.tsx')))
  const themeFindings = inFile(r, 'app/theme.ts')
  expect(themeFindings.length === 1 && /padding: 9px/.test(themeFindings[0].value) && themeFindings[0].line === 10, '[definitions] the theme\'s own definitions are no findings; an object beside it that is not the theme still is', J(themeFindings))
  // the scale sections are definitions (line 2's `stroke`); `typography` (line 7) is not a scale the
  // theme declares, so its `fontSize: '11px'` is linted as usage (#570 review) — legal, 11px is declared
  expect(J(r.themeDefinitionsNotLinted) === J({ count: 1, files: [{ file: 'app/theme.ts', count: 1 }] }) && /ℹ 1 theme definition in 1 TS\/JS theme file read as a declared system source, not linted as usage \(learned engine\): app\/theme\.ts/.test(r.printed), '[definitions] the definitions not linted are counted and named (result and closing line)', J(r.themeDefinitionsNotLinted) + '\n' + r.printed)
  expect(/ℹ 1 TS\/JS theme object read as a declared system source \(statically: no code run\): app\/theme\.ts:1 theme \(2 colours, 3 spacing steps, 3 font sizes, 1 radius, 1 font list\) \(learned engine\)/.test(r.printed), '[declared] the closing line names the theme and what it declares', r.printed)
  const near = (text) => inFile(r, 'app/b.tsx').find((x) => x.value.startsWith(text))
  expect(near('padding: 13px')?.rule === NEAR_MISS && /did you mean 12px\? 1px from the declared value 12px/.test(near('padding: 13px').nearMatch), '[near] a near miss of a theme spacing step is off-system-near-miss against it', J(near('padding: 13px')))
  expect(near('color: #3366fe')?.rule === NEAR_MISS && /did you mean #3366ff\?.*declared value #3366ff/i.test(near('color: #3366fe').nearMatch), '[near] ...of a theme colour', J(near('color: #3366fe')))
  expect(near('fontSize: 16px')?.rule === NEAR_MISS && /did you mean 15px\?/.test(near('fontSize: 16px').nearMatch), '[near] ...of a theme font size', J(near('fontSize: 16px')))
  expect(near('stroke: #e8e8e8')?.rule === NEAR_MISS && /did you mean #e8e9e9\?/i.test(near('stroke: #e8e8e8').nearMatch), '[near] ...of a theme colour defined under a style key (`stroke`), as in the react-email theme', J(near('stroke: #e8e8e8')))
  // the same through the CLI (`learnedSystem` is not in `check --json` yet, a known gap of #540)
  const c = dna(root, 'check', '--only=lint', '--audit')
  expect(c.status === 1 && /app\/theme\.ts:1 theme \(2 colours/.test(c.stdout + c.stderr) && /1 theme definition in 1 TS\/JS theme file/.test(c.stdout + c.stderr), '[declared] `dna check` prints the theme and its definitions not linted', c.stdout + c.stderr)
}

// ── not a theme ─────────────────────────────────────────────────────────────────────────────
{
  const root = project({
    'app/config.ts': "export const config = { spacing: { sm: '6px' }, padding: '7px' }\n",
    'app/data.ts': "// rows for the theme picker\nexport default { colors: { a: '#123456' }, spacing: { x: '5px' }, padding: '7px' }\n",
    'app/i18n.ts': "export const strings = { theme: 'Dark theme', width: '12px wide', label: 'Size 12px' }\nexport const sizes = { fontSize: { sm: '13px' }, padding: '7px' }\n",
    'app/rows.tsx': "export const themeRows = [{ padding: '7px' }]\nexport const userTheme = { mode: 'dark', padding: '7px' }\n",
  })
  const r = await lint({ root, audit: true })
  const t = r.learnedSystem?.tsThemes
  expect(!t?.themes?.length, '[not-theme] a config, a data table, i18n strings, an array and a default export in a file not named theme are not themes', J(t))
  for (const f of ['app/config.ts', 'app/data.ts', 'app/i18n.ts', 'app/rows.tsx']) expect(inFile(r, f).some((x) => /padding: 7px/.test(x.value)), `[not-theme] ${f}: its style values are linted as usage, as before`, J(inFile(r, f)))
  expect(!r.themeDefinitionsNotLinted, '[not-theme] no definition is skipped', J(r.themeDefinitionsNotLinted))
  // a binding named like a theme with no scale map is named, not read
  const c = (t?.notRead ?? []).filter((n) => n.reason === 'theme-not-read')
  expect(c.length === 1 && c[0].file === 'app/rows.tsx' && c[0].name === 'userTheme' && /holds no scale map/.test(c[0].detail), '[not-theme] an export named like a theme without a scale map is named (theme-not-read), not read', J(t))
}

// ── unclear or dynamic: named, never guessed ────────────────────────────────────────────────
{
  const DYN = [
    "import { base } from './base'",                                          // 1
    "import { createTheme } from 'some-theme-lib'",                           // 2
    'const scale = 2',                                                        // 3
    'export const theme = {',                                                 // 4
    '  colors: {',                                                            // 5
    '    ...base.colors,',                                                    // 6
    "    brand: pick('#3366ff'),",                                            // 7
    "    ink: '#111111',",                                                    // 8
    '  },',                                                                   // 9
    '  spacing: { sm: `${scale * 4}px`, md: base.md },',                     // 10
    '  fontSize: (t) => t.base,',                                             // 11
    '}',                                                                      // 12
    "export const darkTheme = createTheme({ palette: { primary: '#000000' } })", // 13
  ].join('\n') + '\n'
  const root = project({ 'app/theme.ts': DYN, 'app/base.ts': "export const base = { colors: { x: '#aaaaaa' }, md: '12px' }\n", 'app/u.tsx': "export const U = () => <div style={{ color: '#3366ff', padding: '12px' }} />\n" })
  const r = await lint({ root, audit: true })
  const t = r.learnedSystem?.tsThemes
  const notes = t?.notRead ?? []
  const at = (line) => notes.find((n) => n.file === 'app/theme.ts' && n.line === line)
  expect(J(t?.themes?.[0]?.declared) === J({ color: 1 }), '[unclear] only the literal value (ink #111111) is declared', J(t?.themes))
  expect(at(6)?.reason === 'theme-value-not-read' && /a spread of the imported name base \(dna reads no other file\)/.test(at(6).detail), '[unclear] a spread of an import is named', J(at(6)))
  expect(at(7)?.reason === 'theme-value-not-read' && /computed by a call, pick\(…\)/.test(at(7).detail) && at(7).section === 'colors.brand', '[unclear] a computed value is named, with its section', J(at(7)))
  expect(notes.filter((n) => n.line === 10).length === 2 && notes.some((n) => n.line === 10 && /template with substitutions/.test(n.detail)) && notes.some((n) => n.line === 10 && /imported name base/.test(n.detail)), '[unclear] a template with substitutions and a member of an import are named', J(notes.filter((n) => n.line === 10)))
  expect(at(11)?.section === 'fontSize' && /a function/.test(at(11).detail), '[unclear] a function section is named', J(at(11)))
  expect(at(13)?.reason === 'theme-not-read' && at(13).name === 'darkTheme' && /computed by a call, createTheme\(…\)/.test(at(13).detail), '[unclear] a theme made by a call is named, never read', J(at(13)))
  const u = inFile(r, 'app/u.tsx')
  expect(u.some((x) => /color: #3366ff/.test(x.value)) && u.some((x) => /padding: 12px/.test(x.value)), '[unclear] a value the theme computes is not declared: its use elsewhere is judged as before', J(u))
  expect(/⚠ 5 theme values not read, so not declared: app\/theme\.ts:6 colors — a spread of the imported name base/.test(r.printed) && /⚠ 1 export named or shaped like a theme not read: app\/theme\.ts:13 darkTheme — looks like a theme, but its value is computed by a call, createTheme\(…\)/.test(r.printed), '[unclear] the closing lines name what was not read, and why', r.printed)
}

// ── a Tailwind-style theme object (the react-email template shape) ──────────────────────────
const TW_THEME = [
  "import type { TailwindConfig } from 'react-email';",
  "import plugin from 'tailwindcss/plugin';",
  '',
  'export const techTheme = {',
  "  bg: '#DCE1E4',",
  "  stroke: '#F0F0F0',",
  "  buttonBorder: '#E8E9E9',",
  '} as const;',
  '',
  'const fontTokens = {',
  "  11: { fontSize: '11px', lineHeight: '1.5' },",
  "  18: { fontSize: '18px', lineHeight: '1.5' },",
  '} as const;',
  '',
  'const fontSizeThemeFromTokens = Object.fromEntries(',
  '  Object.entries(fontTokens).map(([step, t]) => [step, [t.fontSize, { lineHeight: t.lineHeight }]]),',
  ');',
  '',
  'export const techTailwindConfig: TailwindConfig = {',
  '  theme: {',
  '    extend: {',
  '      fontSize: fontSizeThemeFromTokens,',
  '      colors: { bg: techTheme.bg, stroke: techTheme.stroke, \'button-border\': techTheme.buttonBorder },',
  "      fontFamily: { sans: ['Inter', 'Arial', 'sans-serif'] },",
  '    },',
  '  },',
  "  plugins: [plugin(({ addVariant }) => { addVariant('mobile', '@media (max-width: 600px)') })],",
  '};',
].join('\n') + '\n'
// the same shape where the font table is read only by a plugin (react-email's skin template): the
// whole config is definitions, its plugins included
const TW_THEME_PLUGIN_ONLY = [
  "import plugin from 'tailwindcss/plugin';",
  'const fontTokens = {',
  "  11: { fontSize: '11px', lineHeight: '1.5' },",
  '} as const;',
  "const base = { stroke: '#3D151D', fill: '#123123' } as const;",
  'export const skinTheme = { stroke: base.stroke } as const;',
  'export const skinTailwindConfig = {',
  '  theme: { extend: { colors: { stroke: skinTheme.stroke } } },',
  '  plugins: [plugin(({ addUtilities }) => { addUtilities(Object.fromEntries(Object.entries(fontTokens).map(([s, t]) => [`.font-${s}`, t]))) })],',
  '};',
].join('\n') + '\n'
const TW_USE = "export const P = () => <div className=\"bg-[#E8E8E8] text-11\" style={{ color: '#F0F0F0' }} />\n"
{
  const root = project({ 'app/emails/tech/theme.ts': TW_THEME, 'app/emails/tech/promo.tsx': TW_USE, 'app/emails/skin/theme.ts': TW_THEME_PLUGIN_ONLY })
  const r = await lint({ root, audit: true })
  const t = r.learnedSystem?.tsThemes
  // #570 review: the config's `theme` and `plugins` define, and so does a local table only they use
  // (`fontTokens`); `skinTheme` is exported (other files may use it), so neither it nor the `base`
  // table behind it is a definition: `fill: #123123`, which the theme does not declare, is judged
  const skin = inFile(r, 'app/emails/skin/theme.ts')
  expect(skin.length === 1 && /fill: #123123/.test(skin[0].value) && skin[0].line === 5 && t?.themes?.some((x) => x.name === 'skinTailwindConfig' && x.file === 'app/emails/skin/theme.ts'), '[tailwind] a font table only a plugin reads is a definition too (fontSize: 11px no finding); a table behind an exported table is not (fill: #123123 is judged)', J(skin))
  t.themes = t?.themes?.filter((x) => x.file === 'app/emails/tech/theme.ts')
  expect(t?.themes?.length === 1 && t.themes[0].name === 'techTailwindConfig' && t.themes[0].shape === 'tailwind' && J(t.themes[0].declared) === J({ color: 3, fontFamily: 1 }), '[tailwind] a { theme: { extend } } object is a theme; colours through local references are read', J(t))
  expect(!inFile(r, 'app/emails/tech/theme.ts').length, '[tailwind] none of its definitions is a finding (stroke: #F0F0F0, fontSize: 11px, 18px) — the colour table and the font table the theme reads from are its data', J(inFile(r, 'app/emails/tech/theme.ts')))
  const notes = t?.notRead ?? []
  expect(notes.some((n) => n.section === 'theme.extend.fontSize' && /computed by a call, Object\.fromEntries\(…\)/.test(n.detail)) && notes.some((n) => n.section === 'plugins' && /plugins are code/.test(n.detail)), '[tailwind] the computed font sizes and the plugins are named as not read', J(notes))
  const p = inFile(r, 'app/emails/tech/promo.tsx')
  const st = dna(root, 'start', '--force', '--yes')
  expect(st.status === 0 && /ℹ 2 TS\/JS theme objects read as a declared system source \(statically: no code run\): .*app\/emails\/tech\/theme\.ts:19 techTailwindConfig \(3 colours, 1 font list\)/.test(st.stdout) && /⚠ 3 theme values not read, so not declared: .*app\/emails\/tech\/theme\.ts:22 theme\.extend\.fontSize/.test(st.stdout), '[tailwind] `dna start` names the theme and what it did not read, as `dna check` does', st.stdout + st.stderr)
  expect(p.some((x) => x.rule === NEAR_MISS && /#E8E8E8/i.test(x.value) && /did you mean #e8e9e9\?/i.test(x.nearMatch ?? '')) && !p.some((x) => /#F0F0F0/i.test(x.value)), '[tailwind] a use elsewhere: #F0F0F0 is declared; #E8E8E8 is a near miss of the theme\'s #E8E9E9', J(p))
}

// ── diff: a commit adding a theme and its uses does not block on the theme's own definitions ─
{
  const root = project({ 'app/a.css': '.a { padding: 8px; }\n' })
  git(root, 'init', '-q', '-b', 'main')
  await lint({ root, audit: true })
  commit(root, 'base')
  w(root, 'app/emails/tech/theme.ts', TW_THEME)
  w(root, 'app/emails/tech/welcome.tsx', "export const W = () => <div style={{ color: '#DCE1E4' }} />\n")
  commit(root, 'a new template with its theme')
  const r = await lint({ root, base: 'HEAD~1' })
  // #618: the theme is new in this change, so a value legal only through it is a warning naming it (never an error)
  expect(r.code === 0 && !r.errors.length && r.warnings.length === 2 && r.warnings.every((x) => x.declaredInChange?.at?.[0]?.file === 'app/emails/tech/theme.ts'), '[diff] adding a theme file and a use of its colour blocks on nothing (the theme\'s definitions are not usage); #618: the values legal only through the new theme (its exported table, the template\'s colour) warn, naming the theme', J({ code: r.code, errors: r.errors, warnings: r.warnings.map((x) => `${x.file}:${x.line} ${x.value}`) }))
}

// ── a JS/TS token source with no theme is named ─────────────────────────────────────────────
{
  const root = project({ 'app/tokens.ts': "export const tokens = { brand: '#3366ff' }\n" }, { engine: 'learned', tokenSources: ['app/tokens.css', 'app/tokens.ts'] })
  const r = await lint({ root, audit: true })
  const n = (r.learnedSystem?.tsThemes?.notRead ?? []).find((x) => x.file === 'app/tokens.ts')
  expect(n?.reason === 'no-theme-found' && /⚠ 1 JS\/TS token source with no theme read: app\/tokens\.ts \(no-theme-found\)/.test(r.printed), '[token-source] a JS/TS token source with no theme dna reads is named', J(n) + '\n' + r.printed)
}

// ── nothing is run ──────────────────────────────────────────────────────────────────────────
{
  const marker = path.join(os.tmpdir(), `dna-570-ran-${process.pid}`)
  try { fs.rmSync(marker) } catch { /* not there */ }
  const root = project({ 'app/theme.js': `require('node:fs').writeFileSync(${J(marker)}, 'ran')\nexport const theme = { colors: { brand: '#3366ff' } }\nexport default (() => { require('node:fs').writeFileSync(${J(marker)}, 'ran'); return { colors: {} } })()\n` })
  const r = await lint({ root, audit: true })
  expect(!fs.existsSync(marker) && r.learnedSystem?.tsThemes?.themes?.length === 1, '[static] the theme file is read, never run', J(r.learnedSystem?.tsThemes))
}

// ── #570 review: definitions are no wider than the theme ────────────────────────────────────
{
  const FILE = [
    "const shared = { color: '#3366ff', padding: '9px' }",                  // 1: the theme reads it, a component uses it: not a definition
    "const tokens = { body: { fontSize: '17px' } }",                        // 2: only the theme's computed section uses it: a definition
    'export const theme = {',                                               // 3
    '  colors: { brand: shared.color },',                                   // 4
    '  fontSize: Object.fromEntries(Object.entries(tokens)),',              // 5
    "  components: { Button: { padding: '13px' } },",                       // 6: not a scale: linted as before
    '}',                                                                    // 7
    'export const Box = () => <div style={shared} />',                      // 8
    "export const fixture = {",                                             // 9: a Tailwind-shaped object
    "  theme: { colors: { ink: '#101010' } },",                             // 10
    "  user: { padding: '11px' },",                                         // 11: not its theme: linted
    '}',                                                                    // 12
  ].join('\n') + '\n'
  const root = project({ 'app/theme.tsx': FILE })
  const r = await lint({ root, audit: true })
  const f = inFile(r, 'app/theme.tsx')
  const at = (line, text) => f.some((x) => x.line === line && x.value.startsWith(text))
  expect(at(6, 'padding: 13px'), '[definitions] a key of the theme that is not a scale it declares (components) is linted as usage, as before', J(f))
  expect(at(1, 'padding: 9px') && !at(1, 'color: #3366ff'), '[definitions] a const the theme reads that component code also uses is not a definition: its other values are judged (padding: 9px); the value the theme declares is legal', J(f))
  expect(!at(2, 'fontSize: 17px'), '[definitions] a table only the theme\'s computed section uses is a definition (fontSize: 17px no finding)', J(f))
  expect(at(11, 'padding: 11px') && !f.some((x) => x.line === 10), '[definitions] a Tailwind-shaped object\'s other keys are not its theme: linted (padding: 11px); its theme is a definition', J(f))
  expect(J(r.learnedSystem?.tsThemes?.themes?.map((x) => [x.name, x.declared])) === J([['theme', { color: 1 }], ['fixture', { color: 1 }]]), '[definitions] both themes are read', J(r.learnedSystem?.tsThemes))
}

// ── #570 review: reading is bounded and never crashes a run ─────────────────────────────────
{
  // references that fan out: 8 keys × 9 levels name 134 million values in 10 lines
  let fan = "const c0 = { a: '#111111' }\n"
  for (let i = 1; i <= 9; i++) fan += `const c${i} = { ${Array.from({ length: 8 }, (_, j) => `k${j}: c${i - 1}`).join(', ')} }\n`
  fan += 'export const theme = { colors: c9 }\n'
  const cycle = "const a = { ...b, x: '#111111' }\nconst b = { ...a, y: '#222222' }\nexport const theme = { colors: { ...a } }\n"
  const root = project({ 'app/fan/theme.ts': fan, 'app/cycle/theme.ts': cycle })
  const t0 = Date.now()
  const r = await lint({ root, audit: true })
  const notes = r.learnedSystem?.tsThemes?.notRead ?? []
  const fanNotes = notes.filter((n) => n.file === 'app/fan/theme.ts')
  expect(Date.now() - t0 < 30000 && fanNotes.length > 0 && fanNotes.length <= THEME_READ_LIMIT + 1 && fanNotes.some((n) => /dna stopped reading the theme here/.test(n.detail)), `[bounded] a theme whose references fan out is read up to ${THEME_READ_LIMIT} values, and that is named (no out-of-memory)`, `${Date.now() - t0} ms, ${fanNotes.length} notes`)
  const cyc = r.learnedSystem?.tsThemes?.themes?.find((x) => x.file === 'app/cycle/theme.ts')
  expect(J(cyc?.declared) === J({ color: 2 }) && notes.some((n) => n.file === 'app/cycle/theme.ts' && /reference cycle/.test(n.detail)), '[bounded] a reference cycle is read once (2 colours, not one per lap) and named', J({ cyc, notes: notes.filter((n) => n.file === 'app/cycle/theme.ts') }))
}
{
  // a valid file with a long chain of consts, a member chain thousands deep, and a file nested so
  // deep the TypeScript parser itself runs out of stack: the run finishes and names what it could not read
  const chain = Array.from({ length: 60000 }, (_, i) => `const c${i} = { v: '#111111', n: c${Math.max(0, i - 1)} }`).join('\n') + '\nexport const theme = { colors: { a: c59999.v }, spacing: { x: f(c59999) } }\n'
  const member = `const a = {}\nexport const theme = { colors: { a: a${'.x'.repeat(3000)} } }\n`
  const deep = `export const theme = { colors: ${'{ a: '.repeat(10000)}'#111111'${' }'.repeat(10000)} }\n`
  const root = project({ 'app/chain/theme.ts': chain, 'app/member/theme.ts': member, 'app/deep/theme.ts': deep })
  const c = dna(root, 'check', '--only=lint', '--audit', '--json')
  let doc = null
  try { doc = JSON.parse(c.stdout) } catch { /* below */ }
  expect([0, 1, 2].includes(c.status) && doc && !/^RangeError|\n    at /m.test(c.stderr), '[bounded] a long const chain, a deep member chain and a file too deep to parse do not crash `dna check`', `exit ${c.status}\n${c.stderr.slice(0, 600)}`)
  const skipped = JSON.stringify(doc?.skipped ?? '')
  expect(doc && !/chain\/theme\.ts/.test(skipped) && /deep\/theme\.ts/.test(skipped), '[bounded] the const-chain file is read (not skipped); the file too deep to parse is named as a parse error, as before', skipped)
  expect(/app\/chain\/theme\.ts:60001 theme \(1 colour\)/.test(c.stderr), '[bounded] the theme at the end of the const chain is read (walked without recursion)', c.stderr.slice(0, 1500))
}

{
  // a member chain is followed a bounded number of steps, then named (no deep recursion)
  const ts = (await import('typescript')).default
  const src = `const a = { x: {} }\nexport const theme = { colors: { a: a${'.x'.repeat(500)} } }\n`
  const r = readTsThemes(ts, ts.createSourceFile('theme.ts', src, ts.ScriptTarget.Latest, true), 'theme.ts')
  expect(/a reference that goes on too long/.test(r.themes[0]?.notRead?.[0]?.detail ?? ''), '[bounded] a member chain hundreds deep is followed a bounded number of steps, then named', J(r.themes[0]?.notRead))
}

{
  // (review: pins three behaviours no check caught) a Tailwind config is the Tailwind source's, never
  // read here; colour keywords are neither declared nor named; a token source that says "theme" but
  // holds none is named
  const root = project({
    [TW_CONFIG]: "export default { theme: { extend: { colors: { cfg: '#abcdef' } } } }\n",
    'app/kw/theme.ts': "export const theme = { colors: { transparent: 'transparent', current: 'currentColor', brand: '#123456' } }\n",
    'app/theme-tokens.ts': "// tokens for the theme picker\nexport const tokens = { a: 1 }\n",
  }, { engine: 'learned', tokenSources: ['app/tokens.css', TW_CONFIG, 'app/theme-tokens.ts'] })
  const r = await lint({ root, audit: true, noExecConfig: true })
  const t = r.learnedSystem?.tsThemes
  expect(!(t?.themes ?? []).some((x) => /tailwind\.config/.test(x.file)) && !(t?.notRead ?? []).some((n) => /tailwind\.config/.test(n.file)), '[token-source] a Tailwind config among the token sources is not read as a TS theme (it is the Tailwind source\'s)', J(t))
  const kw = (t?.themes ?? []).find((x) => x.file === 'app/kw/theme.ts')
  expect(J(kw?.declared) === J({ color: 1 }) && !(t?.notRead ?? []).some((n) => n.file === 'app/kw/theme.ts'), '[declared] colour keywords (transparent, currentColor) are neither declared nor named', J({ kw, notes: t?.notRead }))
  expect((t?.notRead ?? []).some((n) => n.file === 'app/theme-tokens.ts' && n.reason === 'no-theme-found'), '[token-source] a JS/TS token source that mentions a theme but holds none is named', J(t?.notRead))
}

// ── #570 review: what is not a theme is not named as one ───────────────────────────────────
{
  const HOOKS = [
    "import { createContext, useContext } from 'react'",
    "import { z } from 'zod'",
    "import { createTheme } from 'some-theme-lib'",
    'export const useTheme = () => useContext(Ctx)',                                   // a hook
    'export const toggleTheme = function () { return 1 }',                             // a function
    "export const defaultTheme = 'dark'",                                              // a plain value
    "export const NavContext = createContext({ theme: 'light' })",                     // a context
    'export const zBannerTheme = z.object({ a: z.string() })',                         // a schema
    "export const ScopedTheme = { args: { label: 'x' }, render: () => null }",         // a story
    "export const editorTheme = { paragraph: 'editor-paragraph', rtl: 'editor-rtl' }", // class names
    "export const muiTheme = createTheme({ palette: { primary: { main: '#1976d2' } } })", // a theme made by a call
  ].join('\n') + '\n'
  const root = project({ 'app/hooks.tsx': HOOKS })
  const r = await lint({ root, audit: true })
  const c = (r.learnedSystem?.tsThemes?.notRead ?? []).filter((n) => n.reason === 'theme-not-read')
  expect(J(c.map((n) => n.name)) === J(['muiTheme']), '[not-theme] a hook, a function, a plain value, a context, a schema, a story and a class-name map are not named as themes; a theme made by a call with style data is', J(c))
}

// ── the old engine ──────────────────────────────────────────────────────────────────────────
{
  const root = project({ 'app/theme.ts': THEME, 'app/a.tsx': USES }, { engine: 'old' }) // #694: pinned
  const cfg = loadConfig(root)
  const model = await buildModel(cfg, root)
  const sources = await loadSystemSources(root, { cfg, files: [] })
  expect(model.tsThemes === undefined && J(Object.keys(readerOpts(model)).sort()) === J(['classHelpers', 'fonts', 'variantModules']) && sources.get('ts-theme') === null, '[old] the old engine\'s model has no TS themes, its reader settings are the three they were, the source does not detect', J({ tsThemes: model.tsThemes, opts: Object.keys(readerOpts(model)), src: sources.get('ts-theme') }))
  const r = await lint({ root, audit: true })
  expect(!r.learnedSystem && !r.themeDefinitionsNotLinted && !/theme object|theme definition/.test(r.printed) && inFile(r, 'app/theme.ts').some((x) => /fontSize: 11px/.test(x.value)), '[old] the old engine judges the theme file\'s values as before, and prints nothing new', J(inFile(r, 'app/theme.ts').map((x) => x.value)) + '\n' + r.printed)
}

console.log(failures ? `\n✗ ${failures} failure(s)` : '\n✓ TS theme source')
process.exit(failures ? 1 : 0)
