#!/usr/bin/env node
/**
 * Issue #640 (ADR-0006 "Generated files (#640)") — learned engine: a file whose first 5 lines, or
 * first comment block, hold a generated-code marker is library code: its findings are library
 * values (listed, never blocking), its uses still count. In a diff or the hook run the marker must
 * already be in the base version; a marker the change brings is judged as the project's code.
 *
 *   [unit]     the marker list; first 5 lines vs the first comment block; CR / U+2028 line ends
 *   [bound]    a huge first line, a marker past the prefix, a big blob: bounded and fast
 *   [audit]    a generated file is library; the same file without the header blocks
 *   [diff]     a header already at the base: library; a header added in the change, a new file with a
 *              header, a header the change removed, a renamed generated file
 *   [hook]     the same, staged
 *   [lines]    the closing lines name every generated file, and why a marker was not believed
 *   [old]      the old engine reads nothing of this
 *   [source]   the matching code reads the base through the bounded `cat-file blob`, with no regex
 *              that has adjacent whitespace runs
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { runLint } from '../core/index.mjs'
import { generatedMarker, readBlobPrefix, PREFIX_CHARS } from '../core/generated.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const BIN = path.join(HERE, '..', 'bin', 'dna.mjs')
let failures = 0
const expect = (cond, msg, detail) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`); if (detail) console.log(`      ${String(detail).split('\n').join('\n      ')}`) } else console.log(`  ✓ ${msg}`) }
console.log('\ngenerated files: a "do not edit" header makes a file library code (issue #640)')

const w = (root, f, c) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), c) }
const git = (root, ...args) => spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { cwd: root, encoding: 'utf8' })
const commit = (root, msg) => { git(root, 'add', '-A'); return git(root, 'commit', '-qm', msg) }
const dna = (root, ...args) => spawnSync(process.execPath, [BIN, ...args], { cwd: root, encoding: 'utf8' })
async function lint(opts) {
  const log = console.log, err = console.error
  const out = []
  console.log = (...a) => out.push(a.join(' ')); console.error = () => {}
  try { const r = await runLint(opts); r.printed = out.join('\n'); return r } finally { console.log = log; console.error = err }
}
const show = (r) => JSON.stringify({ code: r.code, errors: r.errors.map((f) => `${f.file}:${f.line} ${f.value}`), generated: r.generated })
const errIn = (r, file) => r.errors.some((e) => e.file === file)
const genIn = (r, file) => !!r.generated?.library?.some((e) => e.file === file)
const ownIn = (r, file) => r.generated?.own?.find((e) => e.file === file)

// ── stub tailwindcss 3 and tailwind-merge packages (copied from utility-classes.test.mjs; offline) ──
const STUB_CLASSES = `
exports.CLASSES = {
  'text-heading': 'font-size: 24px', 'text-sm': 'font-size: 14px; line-height: 20px', 'text-lg': 'font-size: 18px; line-height: 28px',
  'text-primary': 'color: #123456', 'text-bold': 'font-weight: 700', 'bg-primary': 'background-color: #123456',
  'bg-none': 'background-image: none', 'bg-noise': 'background-image: url(n.png)',
  'p-2': 'padding: 8px', 'p-4': 'padding: 16px', 'px-2': 'padding-left: 8px; padding-right: 8px', 'mt-2': 'margin-top: 8px',
  'rounded-lg': 'border-radius: 8px', 'flex': 'display: flex', 'block': 'display: block', 'text-sm/6': 'font-size: 14px; line-height: 24px',
  'pl-4': 'padding-left: 16px',
  'shadow-sm': '@property --tw-shadow { syntax: "*"; inherits: false; initial-value: 0 } .x { --tw-shadow: 0 1px; box-shadow: var(--tw-shadow) }',
  'shadow-lg': '@property --tw-shadow { syntax: "*"; inherits: false; initial-value: 0 } .x { --tw-shadow: 0 9px; box-shadow: var(--tw-shadow) }',
}
const VARIANTS = new Set(['hover', 'md', 'focus', 'dark'])
exports.cssOf = (c, all) => {
  const parts = c.split(':'); let b = parts.pop()
  if (!parts.every((v) => VARIANTS.has(v))) return null
  b = b.replace(/^!/, '').replace(/!$/, '')
  if (all[b]) return all[b]
  const m = /^p-\\[(.+)\\]$/.exec(b); if (m) return 'padding: ' + m[1]
  const o = /^(.+)\\/(\\d+)$/.exec(b); if (o && all[o[1]]) return all[o[1]]
  return null
}
exports.order = (c, all) => { const keys = Object.keys(all); const b = c.split(':').pop().replace(/^!/, ''); const i = keys.indexOf(b); return BigInt(i < 0 ? keys.length : i) }
`
const TW3_STUB = (version = '3.4.0') => ({
  'node_modules/tailwindcss/package.json': JSON.stringify({ name: 'tailwindcss', version }),
  'node_modules/tailwindcss/stub-classes.js': STUB_CLASSES,
  'node_modules/tailwindcss/resolveConfig.js': 'module.exports = (c) => c\n',
  'node_modules/tailwindcss/lib/lib/load-config.js': 'exports.loadConfig = (p) => require(p)\n',
  'node_modules/tailwindcss/lib/lib/setupContextUtils.js': `const { CLASSES, order } = require('../../stub-classes.js')
exports.createContext = (config) => {
  if (config.pidFile) require('fs').writeFileSync(config.pidFile, String(process.pid))
  if (config.hang) for (;;) {}
  const all = { ...CLASSES, ...(config.extraClasses || {}) }
  return { all, getClassList: () => Object.keys(all), getClassOrder: (cs) => cs.map((c) => [c, order(c, all)]) }
}
`,
  'node_modules/tailwindcss/lib/lib/generateRules.js': `const { cssOf } = require('../../stub-classes.js')
exports.generateRules = (set, ctx) => { const out = []; for (const c of set) { const css = cssOf(c, ctx.all); if (css) out.push([{}, { toString: () => (css.startsWith('@') ? css : '.x { ' + css + ' }') }]) } return out }
`,
})
const MERGE_STUB = {
  'node_modules/tailwind-merge/package.json': JSON.stringify({ name: 'tailwind-merge', version: '2.6.0', main: 'index.js' }),
  'node_modules/tailwind-merge/index.js': `const GROUP = (b) => /^p-/.test(b) ? 'p' : /^p[xl]-/.test(b) ? 'px' : /^shadow-/.test(b) ? 'shadow' : /^text-(sm|lg)$/.test(b) ? 'fs' : /^text-/.test(b) ? 'tc' : /^bg-/.test(b) ? 'bg' : b === 'flex' || b === 'block' ? 'display' : /^mt-/.test(b) ? 'mt' : null
exports.twMerge = (s) => {
  const toks = String(s).split(/\\s+/).filter(Boolean), seen = new Set(), keep = []
  for (let i = toks.length - 1; i >= 0; i--) {
    const parts = toks[i].split(':'); const b = parts.pop(); const imp = b.startsWith('!'); const g = GROUP(b.replace(/^!/, ''))
    const key = parts.join(':') + '|' + imp + '|' + g
    if (g && seen.has(key)) continue
    seen.add(key); keep.unshift(toks[i])
  }
  return keep.join(' ')
}
`,
}
const PKG = JSON.stringify({ name: 'fixture', private: true, devDependencies: { tailwindcss: '*' } })
const CONFIG = ['ds-lint', 'config', 'json'].join('.')
const TW = ['tailwind', 'config', 'js'].join('.')
const THEME = "module.exports = { content: ['app/**/*.tsx'], theme: { spacing: { 0: '0px', 1: '4px', 2: '8px', 3: '12px', 4: '16px', 8: '32px' }, fontSize: { xs: '12px', sm: '14px', base: '16px' } } }\n"
const DRIFT = 'export const M = () => (\n  <div>\n    <div className="p-[13px] mt-[7px]">a</div>\n    <div className="gap-[11px] pt-[19px]">b</div>\n  </div>\n)\n'
const DRIFT2 = DRIFT.replace(/13px/g, '23px').replace(/7px/g, '9px').replace(/11px/g, '21px').replace(/19px/g, '29px')
const HEADER = '// DO NOT EDIT. This file is generated by the registry build.\n'
async function project({ config = { engine: 'learned' }, files = {} } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-640-'))
  w(root, TW, THEME)
  for (let i = 0; i < 6; i++) w(root, `app/p${i}.tsx`, `export const P${i} = () => <div className="p-4 px-2 py-1 text-sm gap-2">x</div>\n`)
  for (const [f, c] of Object.entries(files)) w(root, f, c)
  w(root, CONFIG, JSON.stringify({ includePaths: ['app'], tokenSources: [TW], ...config }))
  git(root, 'init', '-q', '-b', 'main')
  dna(root, 'start', '--yes')
  commit(root, 'init')
  return root
}

// ── unit ─────────────────────────────────────────────────────────────────────────────────────
{
  const m = (t) => generatedMarker(t)
  expect(m('// @generated\nx') === '@generated' && m('/* AUTO-GENERATED */\nx') === 'auto-generated' && m('// DO NOT EDIT\n') === 'do not edit' && m('// do not edit\n') === 'do not edit' && m('// This file was generated by x\n') === 'this file was generated', '[unit] the four markers, in any case')
  expect(m('const a = 1\nconst b = 2\nconst c = 3\nconst d = 4\n// do not edit\nx') === 'do not edit' && m('1\n2\n3\n4\n5\n// do not edit\n') === null, '[unit] the first 5 lines count; the sixth does not')
  expect(m('/*\n * License text\n *\n *\n *\n *\n *\n * This file was generated by tool\n */\nx') === 'this file was generated' && m('/* a\n b */\n1\n2\n3\n4\n/* do not edit */\n') === null, '[unit] the first comment block counts past line 5; a second block does not')
  expect(m('#!/usr/bin/env node\n\n// a\n// b\n// c\n// d\n// e\n// f\n// do not edit\n') === 'do not edit' && m('﻿// @generated\n') === '@generated', '[unit] a #! line, blank lines and a BOM before the header')
  expect(m('') === null && m(null) === null && m('export const x = 1\n') === null && m('// edit this\n') === null, '[unit] no marker, empty, not a string')
  // CR and U+2028 / U+2029 are line ends: a header cannot hide in "line 1" by the separator
  expect(m('a\rb\rc\rd\re\rdo not edit') === null && m('a b c d e do not edit') === null && m('a b c d e do not edit') === null && m('a\rb\rdo not edit') === 'do not edit' && m('a b do not edit') === 'do not edit', '[unit] CR, U+2028 and U+2029 count as line ends (the 6th is out, the 3rd is in)')
  expect(m('// a\r// b\r// do not edit\rx') === 'do not edit' && m('/*\r * x\r * @generated\r */\r') === '@generated', '[unit] a comment block split by CR')
  expect(m('a do  not\t edit b') === 'do not edit' && m('do not\nedit') === null, '[unit] spaces and tabs between the words; not across a line end')
}

// ── bounded: a huge first line, a marker past the prefix, a big blob ─────────────────────────
{
  const t0 = Date.now()
  const huge = 'x'.repeat(5_000_000)
  expect(generatedMarker(`${huge} do not edit\n`) === null && generatedMarker(`// ${huge} do not edit\n`) === null, '[bound] a 5 MB first line: the marker after it is not seen')
  expect(generatedMarker(`${'x'.repeat(300)}do not edit\n`) === 'do not edit' && generatedMarker(`${'x'.repeat(500)}do not edit\n`) === null, '[bound] a line is read only to 400 characters')
  expect(generatedMarker(`${'\n'.repeat(PREFIX_CHARS)}// do not edit\n`) === null && generatedMarker(`// ${'a'.repeat(100)}\n`.repeat(60) + '// do not edit\n') === null, '[bound] a marker past the prefix, or past 60 comment lines, is not seen')
  expect(generatedMarker(`${' \t'.repeat(1_000_000)}do not edit`) === null && generatedMarker(`do${' '.repeat(2_000_000)}not edit`) === null, '[bound] a million-character whitespace run does not hang the match')
  expect(Date.now() - t0 < 1000, '[bound] all of that in under a second', `${Date.now() - t0} ms`)
}
{
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-640-blob-'))
  git(root, 'init', '-q', '-b', 'main')
  w(root, 'big.ts', `// @generated\n${'x'.repeat(6_000_000)}\n`)
  w(root, 'late.ts', `${'x'.repeat(PREFIX_CHARS + 10)}\n// @generated\n`)
  commit(root, 'big')
  const sha = (f) => git(root, 'rev-parse', `HEAD:${f}`).stdout.trim()
  const t0 = Date.now()
  const big = readBlobPrefix(root, sha('big.ts')), late = readBlobPrefix(root, sha('late.ts'))
  expect(big.text?.length === PREFIX_CHARS && generatedMarker(big.text) === '@generated', '[bound] a 6 MB base blob: only the first prefix is read, and the header is seen', `${big.text?.length} ${big.problem}`)
  expect(late.text?.length === PREFIX_CHARS && generatedMarker(late.text) === null, '[bound] a marker past the prefix of a base blob is not seen')
  // a multibyte block: the marker is past byte 4096 but within 4096 characters, as it is at the head
  const cjk = `/*\n${`${'漢'.repeat(100)}\n`.repeat(15)} * do not edit\n */\nexport const a = 1\n`
  w(root, 'cjk.ts', cjk)
  commit(root, 'cjk')
  const cj = readBlobPrefix(root, sha('cjk.ts'))
  expect(Buffer.byteLength(cjk.split('do not edit')[0]) > PREFIX_CHARS && generatedMarker(cjk) === 'do not edit' && generatedMarker(cj.text) === 'do not edit', '[bound] a CJK block with the marker past byte 4096 but within 4096 characters is believed, at the head and at the base', `${cj.text?.length} ${cj.problem}`)
  expect(readBlobPrefix(root, 'abc').problem && readBlobPrefix(root, '0'.repeat(40)).problem, '[bound] a bad or missing blob id is a named problem')
  expect(Date.now() - t0 < 3000, '[bound] read in under 3 seconds', `${Date.now() - t0} ms`)
}

// ── audit ────────────────────────────────────────────────────────────────────────────────────
{
  const root = await project({ files: { 'app/manifest.tsx': HEADER + DRIFT, 'app/plain.tsx': DRIFT } })
  const a = await lint({ root, audit: true })
  expect(errIn(a, 'app/plain.tsx') && !errIn(a, 'app/manifest.tsx') && genIn(a, 'app/manifest.tsx') && a.generated.files.some((f) => f.file === 'app/manifest.tsx' && f.marker === 'do not edit'), '[audit] the generated file is library, the same code without a header blocks', show(a))
  expect(a.generated.libraryCount >= 4 && /library value\(s\) \(generated: 1 file\(s\)\)/.test(a.printed) && /generated files \(#640\): 1 file\(s\)/.test(a.printed) && a.printed.includes('app/manifest.tsx ("do not edit")'), '[lines] the closing line and the ℹ line name the generated file', a.printed.split('\n').slice(-6).join('\n'))
  const j = dna(root, 'check', '--only=lint', '--audit', '--json')
  let jd = null
  try { jd = JSON.parse(j.stdout) } catch { /* named below */ }
  expect(jd?.generated?.files?.[0]?.file === 'app/manifest.tsx' && jd.generated.libraryCount > 0, '[audit] `dna check --json` carries `generated`', j.stdout.slice(0, 300))
}

// ── diff and hook: the base guard ────────────────────────────────────────────────────────────
{
  const root = await project({ files: { 'app/manifest.tsx': HEADER + 'export const base = 1\n', 'app/plain.tsx': 'export const plain = 1\n' } })
  // 1. the header is at the base; the change adds drifting values: library
  w(root, 'app/manifest.tsx', HEADER + 'export const base = 1\n' + DRIFT)
  const d1 = await lint({ root, base: 'HEAD' })
  expect(d1.code === 0 && genIn(d1, 'app/manifest.tsx') && !errIn(d1, 'app/manifest.tsx'), '[diff] a header already at the base: the values the change adds are library', show(d1))
  git(root, 'add', '-A')
  const h1 = await lint({ root, base: 'HEAD', staged: true })
  expect(h1.code === 0 && genIn(h1, 'app/manifest.tsx'), '[hook] the same, staged', show(h1))
  commit(root, 'regen')
  // 2. a marker the change adds to a file that had none: judged normally, and why
  w(root, 'app/plain.tsx', HEADER + DRIFT)
  const d2 = await lint({ root, base: 'HEAD' })
  expect(d2.code === 1 && errIn(d2, 'app/plain.tsx') && /marker was added in this change/.test(ownIn(d2, 'app/plain.tsx')?.reason ?? '') && !d2.generated.files.length, '[diff] a marker added in the change: judged normally, the line says why', show(d2))
  expect(/judged as the project's own code: app\/plain\.tsx \(the base version has no such marker/.test(d2.printed), '[lines] the ℹ line names the file and why', d2.printed.split('\n').slice(-5).join('\n'))
  git(root, 'add', '-A')
  const h2 = await lint({ root, base: 'HEAD', staged: true })
  expect(h2.code === 1 && errIn(h2, 'app/plain.tsx') && ownIn(h2, 'app/plain.tsx'), '[hook] a marker added in the staged change: judged normally', show(h2))
  git(root, 'reset', '-q', '--hard')
  // 3. a new file with a marker
  w(root, 'app/new-manifest.tsx', HEADER + DRIFT)
  const d3 = await lint({ root, base: 'HEAD' })
  expect(d3.code === 1 && errIn(d3, 'app/new-manifest.tsx') && /not in the base, so the marker is new/.test(ownIn(d3, 'app/new-manifest.tsx')?.reason ?? ''), '[diff] a new file with a marker: judged normally, and why', show(d3))
  git(root, 'add', '-A')
  const h3 = await lint({ root, base: 'HEAD', staged: true })
  expect(h3.code === 1 && errIn(h3, 'app/new-manifest.tsx'), '[hook] a new staged file with a marker: judged normally', show(h3))
  git(root, 'reset', '-q', '--hard'); git(root, 'clean', '-fdq')
  // 4. the change removes the marker (the head has none): judged normally
  w(root, 'app/manifest.tsx', DRIFT2)
  const d4 = await lint({ root, base: 'HEAD' })
  expect(d4.code === 1 && errIn(d4, 'app/manifest.tsx') && !d4.generated, '[diff] a marker the change removes: the file is judged normally', show(d4))
  git(root, 'reset', '-q', '--hard')
  // 5. a renamed generated file keeps its status
  git(root, 'mv', 'app/manifest.tsx', 'app/registry.tsx')
  w(root, 'app/registry.tsx', HEADER + 'export const base = 1\n' + DRIFT2)
  git(root, 'add', '-A')
  const h5 = await lint({ root, base: 'HEAD', staged: true })
  expect(h5.code === 0 && genIn(h5, 'app/registry.tsx'), '[hook] a renamed generated file keeps its status (the base path is read)', show(h5))
  git(root, 'reset', '-q', '--hard')
  // 6. a base that cannot be read: judged normally, named
  w(root, 'app/manifest.tsx', HEADER + DRIFT2)
  const d6 = await lint({ root, audit: true })
  expect(d6.code === 0 && genIn(d6, 'app/manifest.tsx') && !errIn(d6, 'app/manifest.tsx'), '[audit] after a regeneration: the generated file is still library', show(d6))
}

// ── ignore comments, audit without a base marker, utility rules ──────────────────────────────
{
  const root = await project({ files: { 'app/manifest.tsx': HEADER + 'export const base = 1\n' } })
  w(root, 'app/manifest.tsx', HEADER + 'export const base = 1\n' + DRIFT.replace('    <div className="p-[13px] mt-[7px]">a</div>', '    {/* ds-lint-ignore-next-line off-system-near-miss -- kept */}\n    <div className="p-[13px] mt-[7px]">a</div>'))
  const d = await lint({ root, base: 'HEAD' })
  let log = []
  try { log = fs.readFileSync(path.join(root, '.dna/log.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)) } catch { /* no log: the check below fails */ }
  const ignored = log.filter((e) => e.type === 'ignored' && e.file === 'app/manifest.tsx')
  expect(d.code === 0 && ignored.length >= 1 && genIn(d, 'app/manifest.tsx') && log.some((e) => e.type === 'library' && e.generated && e.file === 'app/manifest.tsx'), '[diff] an ignore comment in a generated file logs "ignored"; its other lines stay library', `${show(d)}\n${ignored.length} ignored`)
  expect(d.generated.library.every((f) => !ignored.some((i) => i.line === f.line && i.rule === f.rule)), '[diff] an ignored finding is not also counted as library')
}
{
  const root = await project({ files: { 'app/manifest.tsx': 'export const base = 1\n', 'app/other.tsx': 'export const o = 1\n' } })
  w(root, 'app/manifest.tsx', HEADER + DRIFT)
  const d = await lint({ root, base: 'HEAD' })
  const a = await lint({ root, audit: true })
  expect(d.code === 1 && errIn(d, 'app/manifest.tsx') && ownIn(d, 'app/manifest.tsx') && a.code === 0 && genIn(a, 'app/manifest.tsx') && !errIn(a, 'app/manifest.tsx'), '[audit] a marker that is not in the base still counts in --audit (and not in the diff run)', `${show(d)}\n${show(a)}`)
}
{
  // a utility rule raised to error: a generated file does not block, a plain file does
  const css = 'export const U = () => <div className="p-2 p-4">x</div>\n'
  const root = await project({ config: { engine: 'learned', rules: { 'contradicting-utilities': { severity: 'error' } } }, files: { 'package.json': PKG, ...TW3_STUB(), ...MERGE_STUB, 'app/manifest.tsx': HEADER + css, 'app/plain.tsx': css } })
  const a = await lint({ root, audit: true })
  expect(errIn(a, 'app/plain.tsx') && !errIn(a, 'app/manifest.tsx') && a.generated?.library?.some((f) => f.file === 'app/manifest.tsx' && f.rule === 'contradicting-utilities' && f.severity === 'error'), '[audit] a utility-class finding (contradicting-utilities as error) in a generated file is library, in a plain file it blocks', show(a))
}

// ── the base text is a spoof of the base: a header in the base commit's later line ──────────
{
  const root = await project({ files: { 'app/manifest.tsx': `${'export const a = 1\n'.repeat(8)}// do not edit\n`, 'app/crlf.tsx': 'export const c = 1\r\n' } })
  w(root, 'app/manifest.tsx', `${'export const a = 1\n'.repeat(8)}// do not edit\n${DRIFT}`)
  const d = await lint({ root, base: 'HEAD' })
  expect(d.code === 1 && errIn(d, 'app/manifest.tsx') && !d.generated?.files?.length, '[bound] a marker on the 9th line at the head and the base is not a header', show(d))
  // the spoof by a huge header-less first line at the base, the marker added at the head
  const root2 = await project({ files: { 'app/manifest.tsx': `export const a = "${'x'.repeat(200_000)}"\n// do not edit\n` } })
  w(root2, 'app/manifest.tsx', `// do not edit\nexport const a = 1\n${DRIFT}`)
  const d2 = await lint({ root: root2, base: 'HEAD' })
  expect(d2.code === 1 && errIn(d2, 'app/manifest.tsx') && ownIn(d2, 'app/manifest.tsx'), '[diff] a marker past a huge first line at the base does not make the base a generated file', show(d2))
  // CR line ends at the base: the "line 6" marker is not in the first 5 lines
  const root3 = await project({ files: { 'app/manifest.tsx': 'a\rb\rc\rd\re\r// do not edit\rexport const z = 1\r' } })
  w(root3, 'app/manifest.tsx', `// do not edit\r${DRIFT.replace(/\n/g, '\r')}`)
  const d3 = await lint({ root: root3, base: 'HEAD' })
  expect(!d3.generated?.files?.length && ownIn(d3, 'app/manifest.tsx'), '[diff] a marker on the 6th CR-separated line at the base is not a header; the one the change adds is judged normally', show(d3))
}

// ── the old engine ───────────────────────────────────────────────────────────────────────────
{
  const root = await project({ config: { engine: 'old' }, files: { 'app/manifest.tsx': HEADER + DRIFT } })
  const a = await lint({ root, audit: true })
  expect(!('generated' in a) && !/generated files \(#640\)|\(generated:/.test(a.printed) && [...a.errors, ...a.warnings].some((e) => e.file === 'app/manifest.tsx'), '[old] the old engine reads no marker: the file is judged, no `generated` key', show(a))
}

// ── source ───────────────────────────────────────────────────────────────────────────────────
{
  const src = fs.readFileSync(path.join(HERE, '..', 'core', 'generated.mjs'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
  const regexes = src.match(/\/(?![/*])(?:\\.|\[[^\]]*\]|[^/\n\\])+\/[a-z]*/g) ?? []
  expect(!/readFileSync|openSync|readSync/.test(src) && /'cat-file', 'blob'/.test(src) && !/'cat-file', '--batch'/.test(src), '[source] the base is read by a limited `cat-file blob`; no file is read whole')
  expect(!regexes.some((r) => /\\s[*+]\\s[*+]|\\s[*+][^\n]*\\s[*+]|\.\*|\.\+/.test(r)), '[source] no regex has adjacent whitespace runs or an unbounded `.*`', regexes.join('  '))
}

if (failures) { console.log(`\n${failures} check(s) failed`); process.exit(1) }
console.log('\nall generated-file checks passed')
