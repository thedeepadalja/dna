#!/usr/bin/env node
/**
 * Issue #694 — the learned engine is the default; bundled files and theme definitions are not drift;
 * `raw-value` keeps the drift only the old engine caught.
 *
 *   [default]   no "engine" → learned; "old" still selects the old engine; doctor names the default
 *   [bundled]   bundledReason: *.min.*, minified (long dense lines), a source map, a public/ or static/
 *               script; a hand-written stylesheet, a data-URI line, a .tsx, a short file are not bundled
 *   [skip]      both engines: a bundled file is not linted, named on the headline, the ℹ line and
 *               --json `bundledFiles`; not counted in .dna/usage.json; "bundledFiles": false / include
 *   [defs]      learned: a global stylesheet's root background, a theme stylesheet and a createTheme
 *               call's typography are definitions, named on one line; a `.card` rule, a `body .x`
 *               rule, a CSS Module's :root, a component stylesheet's usage beside its `$local`, and a
 *               createTheme call's `components` are still judged
 *   [raw]       learned: `raw-value` (warn, opted in: off by default since #697) on a convention length in a CSS Module with a token scale
 *               and on a declared colour written translucent; not without a token scale, not outside
 *               a CSS Module, not once adopted
 *   [drift]     the real-drift shapes of the blind grade (G004, G011, G024, G036, G044, G048, G049,
 *               G073), rebuilt as fixtures, are each still reported (an error or a warning)
 *   [old]       the old engine: no definitions line, no raw-value, its own rules
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { currentEngine, loadConfig, DEFAULT_ENGINE } from '../core/index.mjs'
import { bundledReason, looksMinified, readBundledConfig } from '../core/generated.mjs'
import { isThemeStylesheet } from '../core/reader-stylesheet.mjs'
import { translucentBaseKey } from '../core/token-lookup.mjs'

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'dna.mjs')
let failures = 0
const expect = (cond, msg, detail) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`); if (detail !== undefined) console.log(`      ${String(detail).split('\n').join('\n      ')}`) } else console.log(`  ✓ ${msg}`) }
console.log('\nlearned default, bundled files, theme definitions, raw-value (issue #694)')

const w = (root, f, c) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), c) }
const dna = (cwd, args) => { const r = spawnSync(process.execPath, [BIN, ...args], { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 }); return { code: r.status, out: r.stdout, err: r.stderr } }
const git = (cwd, ...a) => spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...a], { cwd, encoding: 'utf8' })
const tmp = (tag) => fs.mkdtempSync(path.join(os.tmpdir(), `dna-694-${tag}-`))
const json = (r) => { try { return JSON.parse(r.out) } catch { return null } }
const findingsOf = (r) => { const j = json(r); return j ? [...(j.findings ?? [])] : [] }
const J = JSON.stringify

// a minified stylesheet: 400 rules on one line, then a source map comment
const MINIFIED = Array.from({ length: 400 }, (_, i) => `.v${i}{padding:${(i % 13) + 1}px ${(i % 7) + 3}px;font-size:${(i % 9) + 9}px;color:#${((i * 7919) % 0xffffff).toString(16).padStart(6, '0')}}`).join('')
const MINIFIED_JS = `!function(e,t){'object'==typeof exports?t(exports):t(e.lib={})}(this,function(e){${Array.from({ length: 120 }, (_, i) => `var a${i}=document.createElement('div');a${i}.style.fontSize='${(i % 9) + 9}px';`).join('')}});`
const PRETTY = Array.from({ length: 80 }, (_, i) => `.p${i} {\n  font-size: ${(i % 9) + 9}px;\n  padding: ${(i % 13) + 1}px;\n}`).join('\n')

// ── default ─────────────────────────────────────────────────────────────────────────────────
{
  const none = tmp('none'), old = tmp('old')
  for (const r of [none, old]) w(r, '.dna/identity.yaml', 'palette:\n  ink: { value: "#111111" }\n')
  w(old, 'ds-lint.config.json', J({ engine: 'old' }))
  expect(DEFAULT_ENGINE === 'learned' && currentEngine(loadConfig(none)) === 'learned', '[default] no "engine" → learned')
  expect(currentEngine(loadConfig(old)) === 'old', '[default] "engine": "old" still selects the old engine')
  const rules = (root, ...a) => json(dna(root, ['doctor', '--json', ...a]))?.checks.find((c) => c.id === 'rules')?.detail ?? ''
  expect(/engine: learned \(the default\);/.test(rules(none)), '[default] doctor names the default engine when none was chosen', rules(none))
  expect(/engine: old;/.test(rules(old)) && !/the default/.test(rules(old)), '[default] ...and the chosen one, without "(the default)"', rules(old))
  expect(/default "learned"/.test(dna(none, ['--help']).out), '[default] --help says the default is learned')
}

// ── bundledReason ───────────────────────────────────────────────────────────────────────────
{
  expect(bundledReason('styles/graph.min.css', PRETTY) === '*.min.*', '[bundled] a *.min.* name, even pretty-printed')
  expect(bundledReason('vendor/select.css', MINIFIED) === 'minified' && looksMinified(MINIFIED), '[bundled] long dense lines are minified')
  expect(bundledReason('lib/editor.js', `${PRETTY}\n//# sourceMappingURL=editor.js.map\n`) === 'source map', '[bundled] a sourceMappingURL comment at the end')
  expect(bundledReason('public/umd.js', MINIFIED_JS) === 'minified', '[bundled] a minified script is minified')
  expect(bundledReason('public/umd.js', 'var a = 1;\n') === null && bundledReason('app/static/js/menu.js', 'var a = 1;\n') === null, '[bundled] a hand-written script under public/ or static/ is read (review: no folder rule)')
  // review probes: long lines that are not code are not minified
  const icons = `${Array.from({ length: 3 }, (_, i) => `.i${i} { background: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24'%3E%3Cpath d='${'M12 2 L22 12 L12 22 L2 12 Z '.repeat(24)}'/%3E%3C/svg%3E"); }`).join('\n')}\n`
  expect(icons.length > 2000 && bundledReason('styles/icons.css', icons) === null, '[bundled] a hand-written icons.css of SVG data URIs is not minified')
  const classJs = `export const cls = '${Array.from({ length: 160 }, (_, i) => `p-${i % 12} text-sm`).join(' ')}'\nexport const x = 1\n`
  expect(bundledReason('lib/classes.js', classJs) === null, '[bundled] a .js holding one long class string is not minified')
  const pathJs = `export const icon = '${'M12 2 L22 12 L12 22 L2 12 Z '.repeat(80)}'\n`
  expect(bundledReason('lib/icons.js', pathJs) === null, '[bundled] an icons .js holding an SVG path string is not minified')
  expect(bundledReason('public/site.css', PRETTY) === null, '[bundled] a hand-written stylesheet under public/ is read')
  expect(bundledReason('styles/app.css', PRETTY) === null, '[bundled] a hand-written stylesheet is read')
  const dataUri = `${PRETTY}\n.icon { background: url("data:image/svg+xml;base64,${'A'.repeat(1500)}"); }\n`
  expect(bundledReason('styles/icons.css', dataUri) === null, '[bundled] one long data-URI line in a hand-written file is not minified')
  expect(bundledReason('components/Big.tsx', MINIFIED) === null && bundledReason('components/x.min.tsx', '') === null, '[bundled] a .tsx is never bundled')
  expect(bundledReason('a.css', '.a{padding:1px}') === null, '[bundled] a short one-line file is not minified')
  expect(bundledReason('styles/minimal.css', PRETTY) === null && bundledReason('styles/admin.css', PRETTY) === null, '[bundled] "min" inside a word is no *.min.* part')
  const bad = readBundledConfig({ bundledFiles: 'no' })
  expect(bad.on && bad.problems.length === 1 && /config "bundledFiles" is "no"/.test(bad.problems[0]), '[bundled] a wrong "bundledFiles" is named, the default applies', bad.problems[0])
}

// ── the false-block shapes: bundled files and theme definitions ──────────────────────────────
function falseBlockProject() {
  const root = tmp('fb')
  w(root, 'package.json', J({ name: 'fb', dependencies: { react: '19.0.0' } }))
  w(root, 'ds-lint.config.json', J({ includePaths: ['app', 'public'], tokenSources: ['app/styles/tokens.css'] }))
  w(root, 'app/styles/tokens.css', ':root {\n  --font-size-sm: 12px;\n  --font-size-md: 14px;\n  --font-size-lg: 16px;\n  --spacing-1: 4px;\n  --spacing-2: 8px;\n  --spacing-3: 12px;\n  --color-ink: #111111;\n}\n')
  w(root, 'app/styles/globals.css', [
    '@layer base {',
    '  :root {',
    '    color-scheme: light;',
    '    @apply bg-[#fcfcfc];',
    '  }',
    '  @media (prefers-color-scheme: dark) {',
    '    :root {',
    '      @apply bg-[#1c1c1c];',
    '    }',
    '  }',
    '}',
    'html, body {',
    '  background-color: #f4f1ea;',
    '}',
    '.card {',
    '  background-color: #f4f1eb;',
    '}',
    'body .panel {',
    '  background-color: #f4f1ec;',
    '}',
    '',
  ].join('\n'))
  w(root, 'app/styles/page.module.css', ':root {\n  background-color: #f4f1ed;\n}\n')
  w(root, 'app/styles/_variables.scss', '$color-deep-red: #ff261f;\n$gap-tight: 7px;\n')
  w(root, 'app/themes/dark/theme.scss', 'html {\n  background: #10131a;\n  color: #e6e6e6;\n}\n.alphaPickerButton {\n  color: rgba(255, 255, 255, 0.5);\n  padding: 7px;\n}\n.promo { padding: 13px; color: #ff00aa; font-size: 15px; }\n')
  w(root, 'app/static/js/menu.js', "export const Menu = () => React.createElement('div', { style: { padding: '13px' } })\n")
  w(root, 'app/components/panel.scss', '$local-gap: 7px;\n.panel {\n  padding: 13px;\n  gap: $local-gap;\n}\n')
  w(root, 'app/ThemeProvider.tsx', [
    "import { createTheme } from '@mui/material/styles'",
    'export const appTheme = createTheme({',
    '  typography: {',
    '    h1: { fontSize: 30, fontWeight: 500 },',
    '    subtitle1: { fontSize: 17, fontWeight: 400 },',
    '  },',
    '  components: {',
    '    MuiButton: { styleOverrides: { root: { padding: 13 } } },',
    '  },',
    '})',
    '',
  ].join('\n'))
  w(root, 'app/static/vendor/select.css', `${MINIFIED}\n/*# sourceMappingURL=select.css.map*/\n`)
  w(root, 'public/editor/editor.main.css', `/*!-----\n * Copyright (c) Example\n * Released under the MIT license\n *-----*/${MINIFIED}\n`)
  w(root, 'app/styles/graph.min.css', `${PRETTY}\n`)
  w(root, 'public/umd.js', `${MINIFIED_JS}\n`)
  w(root, '.dna/identity.yaml', 'palette:\n  ink: { value: "#111111" }\nscales:\n  spacingScale: [4, 8, 12]\n')
  git(root, 'init', '-q'); git(root, 'add', '-A'); git(root, 'commit', '-qm', 'init')
  return root
}
const BUNDLED = ['app/static/vendor/select.css', 'app/styles/graph.min.css', 'public/editor/editor.main.css', 'public/umd.js']
const DEF_FILES = ['app/ThemeProvider.tsx', 'app/styles/globals.css', 'app/themes/dark/theme.scss']
{
  const root = falseBlockProject()
  const text = dna(root, ['check', '--audit', '--record'])
  const r = dna(root, ['check', '--audit', '--json'])
  const fs1 = findingsOf(r)
  const where = fs1.map((f) => `${f.file}:${f.line} ${f.rule}`)
  expect(!fs1.some((f) => BUNDLED.includes(f.file)), '[skip] learned: no finding in a bundled file', where.join('\n'))
  expect(J(json(r)?.bundledFiles?.files) === J([
    { file: 'app/static/vendor/select.css', why: 'minified' },
    { file: 'app/styles/graph.min.css', why: '*.min.*' },
    { file: 'public/editor/editor.main.css', why: 'minified' },
    { file: 'public/umd.js', why: 'minified' },
  ]) && json(r)?.bundledFiles?.count === 4, '[skip] --json bundledFiles names each with why', J(json(r)?.bundledFiles))
  expect(/· 4 bundled file\(s\) not read/.test(text.out) && /ℹ bundled files \(#694\): 4 file\(s\) not linted, and not counted as usage .*\(3 minified, 1 \*\.min\.\*\)/.test(text.out), '[skip] the headline and the ℹ line say so', text.out.split('\n').filter((l) => /bundled|ds-lint/.test(l)).join('\n'))
  const usage = JSON.parse(fs.readFileSync(path.join(root, '.dna/usage.json'), 'utf8'))
  expect(!J(usage).includes('select.css') && !J(usage).includes('editor.main.css') && !J(usage).includes('graph.min.css'), '[skip] .dna/usage.json counts no bundled file')

  // definitions
  const at = (file, line) => fs1.some((f) => f.file === file && f.line === line)
  expect(![4, 8, 13].some((l) => at('app/styles/globals.css', l)), '[defs] the root backgrounds (:root @apply, inside @media, html, body) are not judged', where.join('\n'))
  expect(at('app/styles/globals.css', 16) && at('app/styles/globals.css', 19), '[defs] a `.card` rule and a `body .panel` rule are still judged', where.join('\n'))
  expect(at('app/styles/page.module.css', 2), '[defs] a CSS Module\'s :root background is still judged', where.join('\n'))
  expect(!fs1.some((f) => f.file === 'app/styles/_variables.scss'), '[defs] a _variables stylesheet of $variables is not judged', where.join('\n'))
  const theme = fs1.filter((f) => f.file === 'app/themes/dark/theme.scss')
  expect(!theme.some((f) => f.line <= 4) && theme.some((f) => f.line === 9) && theme.every((f) => f.severity === 'warn'), '[defs] a theme stylesheet: its root rule is a definition; its other rules (an appended .promo) are judged, at warn only', theme.map((f) => `${f.severity} ${f.rule} ${f.line}`).join('\n'))
  expect(json(r)?.summary?.errors === undefined || !fs1.some((f) => f.file === 'app/themes/dark/theme.scss' && f.severity === 'error'), '[defs] ...never blocking')
  expect(/ℹ theme stylesheets \(#694\): \d+ finding\(s\) in 1 file\(s\) .* judged at warn only.*app\/themes\/dark\/theme\.scss/.test(text.out), '[defs] ...counted on one line', text.out.split('\n').filter((l) => /theme stylesheets/.test(l)).join('\n'))
  expect(fs1.some((f) => f.file === 'app/static/js/menu.js'), '[skip] a hand-written static/js script is judged', where.join('\n'))
  expect(at('app/components/panel.scss', 3), '[defs] a component stylesheet\'s usage beside its `$local` is still judged', where.join('\n'))
  expect(![4, 5].some((l) => at('app/ThemeProvider.tsx', l)) && at('app/ThemeProvider.tsx', 8), '[defs] a createTheme call\'s typography is not judged, its components are', where.join('\n'))
  const defLine = text.out.split('\n').find((l) => /theme definitions? in \d+ files? \(a global stylesheet's root background/.test(l)) ?? ''
  expect(DEF_FILES.every((f) => defLine.includes(f)), '[defs] one ℹ line names the files', defLine)
  expect(!fs1.some((f) => f.severity === 'error' && (BUNDLED.includes(f.file) || DEF_FILES.includes(f.file) || f.file === 'app/styles/_variables.scss')), '[defs] none of the false-block shapes blocks')

  // the old engine: bundled files skipped too, definitions judged as before
  const o = dna(root, ['check', '--audit', '--json', '--engine=old'])
  const of1 = findingsOf(o)
  expect(!of1.some((f) => BUNDLED.includes(f.file)) && json(o)?.bundledFiles?.count === 4, '[old] the old engine skips the bundled files as well', J(json(o)?.bundledFiles))
  expect(of1.some((f) => f.file === 'app/styles/globals.css' && f.line === 13) && !of1.some((f) => f.rule === 'raw-value'), '[old] ...judges a root background as before, and raises no raw-value')
  const oText = dna(root, ['check', '--audit', '--engine=old']).out
  expect(/ℹ bundled files \(#694\): 4 file\(s\) not linted — /.test(oText) && !/theme definitions? in \d+ files? \(a global/.test(oText), '[old] ...its line does not speak of usage, and it prints no definitions line', oText.split('\n').filter((l) => /bundled|definition/.test(l)).join('\n'))

  // the switch
  w(root, 'ds-lint.config.json', J({ includePaths: ['app', 'public'], tokenSources: ['app/styles/tokens.css'], bundledFiles: { include: ['public/umd.js'] } }))
  const inc = json(dna(root, ['check', '--audit', '--json']))
  expect(inc?.bundledFiles?.count === 3 && !inc.bundledFiles.files.some((f) => f.file === 'public/umd.js'), '[skip] "bundledFiles": { "include" } reads that path', J(inc?.bundledFiles))
  w(root, 'ds-lint.config.json', J({ includePaths: ['app', 'public'], tokenSources: ['app/styles/tokens.css'], bundledFiles: false }))
  const off = dna(root, ['check', '--audit', '--json'])
  expect(json(off)?.bundledFiles === undefined && findingsOf(off).some((f) => f.file === 'app/static/vendor/select.css'), '[skip] "bundledFiles": false reads them as before')
  w(root, 'ds-lint.config.json', J({ includePaths: ['app', 'public'], tokenSources: ['app/styles/tokens.css'], bundledFiles: 7 }))
  const wrong = dna(root, ['check', '--audit'])
  expect(/⚠ config "bundledFiles" is 7, not false or an object/.test(wrong.out) && /4 bundled file\(s\) not read/.test(wrong.out), '[skip] a wrong value is named, and the default applies', wrong.out.split('\n').filter((l) => /bundled/.test(l)).join('\n'))
}

// ── raw-value and the real-drift shapes ─────────────────────────────────────────────────────
// A project with token scales and a convention tier (at least 10 style-bearing files, 50 uses).
function driftProject({ tokens = true } = {}) {
  const root = tmp('drift')
  w(root, 'package.json', J({ name: 'drift', dependencies: { react: '19.0.0' } }))
  // #697 — raw-value is off by default: this fixture opts in, which is the behaviour these checks pin
  w(root, 'ds-lint.config.json', J({ includePaths: ['app'], tokenSources: ['app/styles/tokens.css'], rules: { 'raw-value': 'warn' } }))
  w(root, 'app/styles/tokens.css', tokens
    ? ':root {\n  --font-size-sm: 13px;\n  --font-size-md: 15px;\n  --font-size-lg: 16px;\n  --font-size-xl: 18px;\n  --space-1: 4px;\n  --spacing-2: 8px;\n  --spacing-3: 12px;\n  --spacing-4: 16px;\n  --spacing-5: 20px;\n  --spacing-6: 24px;\n  --radius-xs: 2.67px;\n  --radius-sm: 5.33px;\n  --radius-md: 8px;\n  --color-neon-pink: #ff37c7;\n  --color-ink: #111111;\n}\n'
    : ':root {\n  --color-ink: #111111;\n}\n')
  for (let i = 1; i <= 12; i++) {
    w(root, `app/components/c${i}/c${i}.module.css`, `.row {\n  display: flex;\n  gap: 0.2rem;\n  padding: 8px;\n  margin-top: 12px;\n  padding-bottom: 16px;\n}\n.cell {\n  gap: 0.2rem;\n  padding: 4px 8px;\n}\n`)
  }
  w(root, 'app/components/glow/Glow.tsx', "export const Glow = () => <div style={{ color: 'rgba(255, 55, 199, 0.4)' }} />\n")
  // review: neutral translucent colours (black/white bases, alpha 0) used as conventions are no raw-value
  for (let i = 1; i <= 3; i++) w(root, `app/components/shade/Shade${i}.tsx`, "export const S = () => <div style={{ boxShadow: '0 1px 2px rgba(0, 0, 0, 0.1)', color: 'rgba(255, 255, 255, 0.8)', background: 'rgba(0, 0, 0, 0)' }} />\n")
  w(root, 'app/components/glow/Halo.tsx', "export const Halo = () => <div style={{ color: 'rgba(255, 55, 199, 0.4)' }}><span style={{ color: 'rgba(255, 55, 199, 0.4)' }} /></div>\n")
  w(root, 'app/plain.css', '.plain {\n  gap: 0.2rem;\n}\n')
  // the graded shapes
  w(root, 'app/components/Nav/KeyboardShortcutsDialog.tsx', 'export const Hint = () => <p className="text-text-secondary/80 text-[11.5px]">hint</p>\n') // G004
  w(root, 'app/routes/locales/active-locales-section.tsx', 'export const Row = () => <div className="border-r flex items-center gap-x-4 px-[19px] py-2">x</div>\n') // G011
  w(root, 'app/components/board/advanced-focus.module.css', '.holdIndicatorLabel {\n  position: relative;\n  font-size: 17px;\n  font-weight: 700;\n}\n') // G024
  w(root, 'app/layout/Popups/UpsellToast.tsx', [ // G036
    'export const Toast = () => (',
    '  <Flex',
    '    position="absolute"',
    '    $platform-web={{',
    "      background: 'linear-gradient(90deg, rgba(255, 55, 199, 0.10) 0%, rgba(255, 55, 199, 0) 100%)',",
    '    }}',
    '  />',
    ')',
    '',
  ].join('\n'))
  w(root, 'app/components/assistant/assistant-panel.module.css', '.messageActions {\n  display: flex;\n  gap: 0.2rem;\n  margin-top: 8px;\n}\n.providerQuotaTrigger {\n  display: inline-flex;\n  gap: 4px;\n  padding-inline: 0.38rem;\n}\n') // G044, G073
  w(root, 'app/components/grid/ExportDialog.tsx', 'export const Cmd = () => <CodeBlock className="[&_code]:text-[12px] [&_code]:text-foreground" />\n') // G048
  w(root, 'app/components/schemas/SchemaTableNode.tsx', "export const Node = () => <div className={cn('border-[0.5px] overflow-hidden rounded-[4px] shadow-xs')} />\n") // G049
  git(root, 'init', '-q'); git(root, 'add', '-A'); git(root, 'commit', '-qm', 'init')
  const s = dna(root, ['start', '--yes'])
  if (s.code !== 0) console.log(s.out, s.err)
  return root
}
{
  const root = driftProject()
  const r = dna(root, ['check', '--audit', '--json'])
  const all = findingsOf(r)
  const show = all.map((f) => `${f.severity} ${f.rule} ${f.file}:${f.line} ${f.value}`).join('\n')
  const hit = (file, line, pred = () => true) => all.filter((f) => f.file === file && f.line === line && pred(f))
  const rawAt = (file, line) => hit(file, line, (f) => f.rule === 'raw-value' && f.severity === 'warn').length > 0
  expect(json(r)?.learnedSystem?.conventionTier !== false, '[drift] the fixture has a convention tier', J(json(r)?.learnedSystem))
  expect(rawAt('app/components/c1/c1.module.css', 3) && rawAt('app/components/c1/c1.module.css', 9), '[raw] a convention length in a CSS Module with a token scale is a raw-value warning', show)
  expect(!hit('app/plain.css', 2).length, '[raw] ...not in a stylesheet that is not a CSS Module', show)
  expect(!hit('app/components/c1/c1.module.css', 4).length, '[raw] ...not a declared step', show)
  expect(rawAt('app/components/glow/Glow.tsx', 1) && rawAt('app/components/glow/Halo.tsx', 1), '[raw] a declared colour written translucent (a convention) is a raw-value warning', show)
  expect(!all.some((f) => f.rule === 'raw-value' && f.file.includes('/shade/')), '[raw] no raw-value for a neutral (black or white base) or fully transparent colour', show)
  const graded = {
    G004: hit('app/components/Nav/KeyboardShortcutsDialog.tsx', 1),
    G011: hit('app/routes/locales/active-locales-section.tsx', 1),
    G024: hit('app/components/board/advanced-focus.module.css', 3),
    G036: hit('app/layout/Popups/UpsellToast.tsx', 5),
    G044: hit('app/components/assistant/assistant-panel.module.css', 3),
    G048: hit('app/components/grid/ExportDialog.tsx', 1),
    G049: hit('app/components/schemas/SchemaTableNode.tsx', 1),
    G073: hit('app/components/assistant/assistant-panel.module.css', 9),
  }
  for (const [id, f] of Object.entries(graded)) expect(f.length > 0, `[drift] ${id} is still reported (${f.map((x) => `${x.severity} ${x.rule}`).join(', ') || 'nothing'})`, show)
  for (const id of ['G004', 'G011', 'G048', 'G049']) expect(graded[id].some((f) => f.severity === 'error'), `[drift] ${id} still blocks`)
  expect(graded.G044.some((f) => f.rule === 'raw-value'), '[drift] G044 is a raw-value warning')

  // adopted: no longer raised
  const a = dna(root, ['allow', 'spacing', '3.2', '--why', 'the dense list gap', '--yes'])
  const after = findingsOf(dna(root, ['check', '--audit', '--json']))
  expect(a.code === 0 && !after.some((f) => f.rule === 'raw-value' && /0\.2rem/.test(f.value)), '[raw] `dna allow spacing 3.2` makes it declared: no raw-value', a.out + a.err)

  // old engine: its own rules, no raw-value
  const o = findingsOf(dna(root, ['check', '--audit', '--json', '--engine=old']))
  expect(!o.some((f) => f.rule === 'raw-value') && o.some((f) => f.rule === 'off-grid-spacing' || f.rule === 'arbitrary-values'), '[old] the old engine raises its own rules, never raw-value')
}
{
  const root = driftProject({ tokens: false })
  const all = findingsOf(dna(root, ['check', '--audit', '--json']))
  expect(!all.some((f) => f.rule === 'raw-value' && f.file.endsWith('.module.css')), '[raw] no raw-value in a CSS Module without a token scale', all.filter((f) => f.rule === 'raw-value').map((f) => `${f.file}:${f.line}`).join('\n'))
}


// ── the guard: a file that became bundled in the change is judged (review of #694) ──────────
function guardProject() {
  const root = tmp('guard')
  w(root, 'package.json', J({ name: 'guard' }))
  w(root, 'ds-lint.config.json', J({ includePaths: ['app'], tokenSources: ['app/tokens.css'] }))
  w(root, 'app/tokens.css', ':root {\n  --font-size-sm: 12px;\n  --font-size-md: 14px;\n  --font-size-lg: 16px;\n}\n')
  w(root, 'app/hand.css', '.a {\n  font-size: 12px;\n}\n')
  w(root, 'app/vendor/lib.css', `${MINIFIED}\n`)
  git(root, 'init', '-q'); git(root, 'add', '-A'); git(root, 'commit', '-qm', 'base')
  dna(root, ['start', '--yes'])
  git(root, 'add', '-A'); git(root, 'commit', '-qm', 'identity')
  return root
}
{
  const root = guardProject()
  const DRIFT = '.x { font-size: 13px; }\n'
  const shapes = [
    ['A', 'a new *.min.* file', () => w(root, 'app/ai.min.css', DRIFT), 'app/ai.min.css', '*.min.*'],
    ['B', 'a new file ending with a sourceMappingURL comment', () => w(root, 'app/b.css', `${DRIFT}/*# sourceMappingURL=b.css.map */\n`), 'app/b.css', 'source map'],
    ['C', 'a new file of rules minified onto one line', () => w(root, 'app/c.css', `${MINIFIED}\n`), 'app/c.css', 'minified'],
    ['D', 'drift plus a sourceMappingURL comment appended to a hand-written file', () => fs.appendFileSync(path.join(root, 'app/hand.css'), `${DRIFT}/*# sourceMappingURL=hand.css.map */\n`), 'app/hand.css', 'source map'],
  ]
  for (const [id, what, make, file, why] of shapes) {
    make(); git(root, 'add', '-A')
    const r = dna(root, ['check', '--json'])
    const j = json(r)
    const judged = j?.bundledFiles?.judged ?? []
    expect(findingsOf(r).some((f) => f.file === file) && judged.some((x) => x.file === file && x.why === why) && !(j?.bundledFiles?.files ?? []).some((x) => x.file === file), `[guard ${id}] ${what}: judged as the project's code in a diff, and named`, J({ judged, files: j?.bundledFiles?.files, findings: findingsOf(r).map((f) => `${f.file}:${f.line}`) }))
    const text = dna(root, ['check']).out
    expect(new RegExp(`⚠ bundled files \\(#694\\): \\d+ file\\(s\\) look bundled but were not at the base.*${file.replace(/[.*]/g, '\\$&')}`).test(text), `[guard ${id}] ...on a ⚠ line`, text.split('\n').filter((l) => /bundled/.test(l)).join('\n'))
    git(root, 'reset', '-q', '--hard'); git(root, 'clean', '-qfd')
  }
  // a file bundled at the base and still bundled is skipped in a diff as well
  fs.appendFileSync(path.join(root, 'app/vendor/lib.css'), `${MINIFIED.slice(0, 600)}\n`); git(root, 'add', '-A')
  const kept = json(dna(root, ['check', '--json']))
  expect((kept?.bundledFiles?.files ?? []).some((x) => x.file === 'app/vendor/lib.css') && !(kept?.bundledFiles?.judged ?? []).length, '[guard] a file bundled at the base too is skipped in a diff', J(kept?.bundledFiles))
  git(root, 'reset', '-q', '--hard')
  // an audit decides by the working tree
  w(root, 'app/ai.min.css', DRIFT)
  const au = json(dna(root, ['check', '--audit', '--json']))
  expect((au?.bundledFiles?.files ?? []).some((x) => x.file === 'app/ai.min.css') && !au?.bundledFiles?.judged, '[guard] an audit has no base: the working tree decides', J(au?.bundledFiles))
}

// ── the upgrade path: an identity from before the learned default, no usage.json ───────────
{
  const root = tmp('upgrade')
  w(root, 'ds-lint.config.json', J({ includePaths: ['app'], tokenSources: ['app/tokens.css'] }))
  w(root, 'app/tokens.css', ':root {\n  --spacing-1: 4px;\n  --spacing-2: 8px;\n}\n')
  w(root, 'app/a.css', '.a {\n  padding: 8px;\n}\n')
  git(root, 'init', '-q')
  dna(root, ['start', '--yes', '--engine=old']) // as 0.2.41 left it: no .dna/usage.json
  git(root, 'add', '-A'); git(root, 'commit', '-qm', 'base')
  expect(!fs.existsSync(path.join(root, '.dna/usage.json')), '[upgrade] the old engine\'s start wrote no usage.json')
  fs.appendFileSync(path.join(root, 'app/a.css'), '.b {\n  padding: 13px;\n}\n')
  const before = dna(root, ['check'])
  expect(/⚠ no usage counts \(\.dna\/usage\.json\) — run `dna check --audit --record` once \(it writes the file\) and commit \.dna\/usage\.json/.test(before.out), '[upgrade] the first diff after upgrading warns, with the command that writes usage.json', before.out.split('\n').filter((l) => /usage/.test(l)).join('\n'))
  dna(root, ['check', '--audit'])
  expect(!fs.existsSync(path.join(root, '.dna/usage.json')), '[upgrade] a plain --audit writes no tracked file (#665), so the hint does not name it')
  const held = dna(root, ['check', '--audit', '--record'])
  expect(!fs.existsSync(path.join(root, '.dna/usage.json')) && /usage counts not written — 1 file whose values the counts hold is not committed: app\/a\.css/.test(held.out + held.err), '[upgrade] with the change not committed, `--record` writes no counts and names the file (#723)', held.out.split('\n').filter((l) => /usage/.test(l)).join('\n'))
  git(root, 'add', '-A'); git(root, 'commit', '-qm', 'b')
  dna(root, ['check', '--audit', '--record'])
  expect(fs.existsSync(path.join(root, '.dna/usage.json')), '[upgrade] `dna check --audit --record` writes it')
  const after = dna(root, ['check'])
  expect(!/no usage counts/.test(after.out), '[upgrade] ...and the line is gone', after.out)
}

// ── the learned rules' old "(experimental)" reasons are read as today's (a ledger is not rewritten twice) ──
{
  const { currentSeverityReason, LEARNED_RULES, LEGACY_LEARNED_REASONS } = await import('../core/lint.mjs')
  const ok = Object.entries(LEGACY_LEARNED_REASONS).every(([rule, reason]) => /\(experimental\)/.test(reason) && currentSeverityReason({ type: 'severity', rule, reason }) === LEARNED_RULES[rule].severityReason && !/experimental/.test(LEARNED_RULES[rule].severityReason))
  expect(ok, '[default] the learned rules\' reasons drop "(experimental)", and a ledger line holding the old one reads as the current reason')
}

// ── the helpers ─────────────────────────────────────────────────────────────────────────────
expect(translucentBaseKey('rgba(255, 55, 199, 0.10)') === '#ff37c7' && translucentBaseKey('rgb(255 55 199 / 10%)') === '#ff37c7' && translucentBaseKey('#ff37c71a') === '#ff37c7', '[raw] translucentBaseKey reads rgba(), rgb( / a) and an 8-digit hex')
expect(translucentBaseKey('#ff37c7') === null && translucentBaseKey('rgba(255, 55, 199, 1)') === null && translucentBaseKey('red') === null, '[raw] ...null for an opaque colour or another form')
expect(isThemeStylesheet('a/_variables.scss') && isThemeStylesheet('themes/dark/theme.scss') && isThemeStylesheet('palette.less') && !isThemeStylesheet('theme.module.css') && !isThemeStylesheet('theme.tsx') && !isThemeStylesheet('dark-theme.scss'), '[defs] isThemeStylesheet: _variables, _palette, theme, nothing else')

if (failures) { console.log(`\n✗ ${failures} failure(s)`); process.exit(1) }
console.log('\n✓ all learned-default checks passed')
