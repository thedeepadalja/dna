#!/usr/bin/env node
/**
 * Issue #589 (ADR-0006 "Vendored copies (#589)") — learned engine: a file of the `components.json`
 * `aliases.ui` directory that matches a component of the bundled shadcn registry fingerprint is a
 * registry copy; a finding on one of that component's own lines is a library value (listed, never
 * blocking; its uses still count as usage, Lead decision K). Every other line, and every file that
 * does not match, is the project's code and judged as usual. No git history is read.
 *
 * The fixtures in test/fixtures/shadcn-registry/ are unchanged copies of the shadcn registry's
 * new-york components (https://github.com/shadcn-ui/ui, MIT, `apps/www/registry/new-york/ui` at
 * 84bd724d97005f98b54d064aed5883b79aac1fd3).
 *
 *   [unit]       the normalization: quotes, class order, prefix, imports and directives
 *   [data]       the bundled data file is well-formed and records its source commit and date
 *   [copy]       an unchanged registry file is library: nothing blocks, the values are listed
 *   [added]      a registry file with one drifting line added: that line blocks, the rest is library
 *   [edited]     a registry line whose class value is edited: the edit blocks (diff, hook, audit)
 *   [agent]      an agent-written new file in ui/ with drift blocks: alone, with an index.ts, with a
 *                second new file
 *   [small]      a 2-file ui dir with 1 file edited: the edit blocks
 *   [below]      a file matching below the threshold is the project's code: every finding blocks, named
 *   [prefix]     a Tailwind prefix from components.json
 *   [alias]      an import-alias difference
 *   [format]     formatting differences (quotes, semicolons, class order, line wrapping)
 *   [cssvars]    `"cssVariables": false` is not matched, and named
 *   [off]        `"vendored": false` turns it all off; `vendored.exclude`
 *   [nogit]      no git: the same answer
 *   [convention] library uses still count as conventions (K)
 *   [old]        the old engine: nothing of this runs, no `vendored` key
 *   [offline]    the matching code imports no git, process or network module
 *   [review]     aliases leaving the project; tsconfig loops; an unresolved alias; a --base that
 *                looks like an option
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { runLint } from '../core/index.mjs'
import { NEAR_MISS } from '../core/judge.mjs'
import { parseJsonc, readVendoredConfig, findVendored } from '../core/vendored.mjs'
import { lineEntries, stripPrefix, componentKey, loadFingerprint, matchFile, DATA_FILE, NORMALIZATION, SCHEMA, MATCH_SHARE, entryHash } from '../core/shadcn-fingerprint.mjs'
// #658 — this file tests another mechanism on near misses that block: the pre-0.2.40 block policy ("block": "all")
const pre658 = (c) => (c?.engine === 'learned' && !c.rules?.['off-system-near-miss'] ? { ...c, rules: { ...(c.rules ?? {}), 'off-system-near-miss': { block: 'all' } } } : c)

const HERE = path.dirname(fileURLToPath(import.meta.url))
const BIN = path.join(HERE, '..', 'bin', 'dna.mjs')
const FIX = path.join(HERE, 'fixtures', 'shadcn-registry')
const reg = (name) => fs.readFileSync(path.join(FIX, `${name}.tsx`), 'utf8')
let failures = 0
const expect = (cond, msg, detail) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`); if (detail) console.log(`      ${String(detail).split('\n').join('\n      ')}`) } else console.log(`  ✓ ${msg}`) }
console.log('\nvendored copies: registry lines are library code, every other line is judged (issue #589)')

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
const show = (r) => JSON.stringify({ code: r.code, errors: r.errors.map((f) => `${f.file}:${f.line} ${f.value}`), library: r.vendored?.library?.map((f) => `${f.file}:${f.line}`), own: r.vendored?.own, problem: r.vendored?.problem })
const errIn = (r, file, line) => r.errors.some((e) => e.file === file && (line == null || e.line === line))
const libIn = (r, file, line) => !!r.vendored?.library?.some((e) => e.file === file && (line == null || e.line === line))

const CONFIG = ['ds-lint', 'config', 'json'].join('.')
const TW = ['tailwind', 'config', 'js'].join('.')
// a theme with no 6px or 10px spacing step: the registry's `px-2.5` / `py-1.5` are near misses
const THEME = "module.exports = { content: ['app/**/*.tsx', 'components/**/*.tsx'], theme: { spacing: { 0: '0px', 1: '4px', 2: '8px', 3: '12px', 4: '16px', 8: '32px', 9: '36px', 10: '40px' }, fontSize: { xs: '12px', sm: '14px', base: '16px' } } }\n"
const COMPONENTS_JSON = { style: 'new-york', tailwind: { config: TW, css: 'app/globals.css', cssVariables: true, prefix: '' }, aliases: { ui: '@/components/ui', components: '@/components', utils: '@/lib/utils' } }
/** A Tailwind project on the learned engine with a shadcn `components.json` whose `aliases.ui`
 *  resolves (tsconfig `paths`) to `components/ui`, holding the registry files `ui` (name → text),
 *  `dna start` run and everything committed (`gitRepo: false`: no repository). */
async function project({ ui = { badge: reg('badge'), toggle: reg('toggle') }, config = { engine: 'learned' }, componentsJson = COMPONENTS_JSON, appFiles = 1, gitRepo = true, extra = {} } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-589-'))
  w(root, TW, THEME)
  for (let i = 0; i < appFiles; i++) w(root, `app/p${i}.tsx`, `export const P${i} = () => <div className="p-4 px-2 py-1 text-sm gap-2">x</div>\n`)
  for (const [name, text] of Object.entries(ui)) w(root, `components/ui/${name}.tsx`, text)
  w(root, 'components.json', JSON.stringify(componentsJson, null, 2))
  w(root, 'tsconfig.json', '{\n  // the alias shadcn writes\n  "compilerOptions": { "paths": { "@/*": ["./*"], }, },\n}\n')
  w(root, CONFIG, JSON.stringify(pre658({ includePaths: ['app', 'components'], tokenSources: [TW], ...config })))
  for (const [f, c] of Object.entries(extra)) w(root, f, c)
  if (gitRepo) git(root, 'init', '-q', '-b', 'main')
  dna(root, 'start', '--yes')
  if (gitRepo) commit(root, 'init')
  return root
}
const edit = (text, line, fn) => text.split('\n').map((l, i) => (i === line - 1 ? fn(l) : l)).join('\n')

// ── normalization and the data file ──────────────────────────────────────────────────────────
{
  const a = lineEntries('    "inline-flex items-center px-2.5",')
  const b = lineEntries("  'px-2.5 inline-flex items-center';")
  expect(JSON.stringify(a) === JSON.stringify(b) && a.length === 1, '[unit] quotes, indentation, a trailing comma or semicolon and the class order do not change a line\'s entry', JSON.stringify([a, b]))
  expect(JSON.stringify(lineEntries('"px-2.5 py-1"')) !== JSON.stringify(lineEntries('"px-[11px] py-1"')), '[unit] an edited class changes the entry')
  expect(lineEntries('import { cn } from "@/lib/utils"') === null && lineEntries('} from "../../lib/utils"') === null && lineEntries('"use client"') === null && lineEntries('// "px-2"') === null && lineEntries('return (') === null, '[unit] imports, directives, comments and lines with no string or number have no entry')
  expect(stripPrefix('hover:tw-bg-muted', 'tw-') === 'hover:bg-muted' && stripPrefix('-tw-mt-2', 'tw-') === '-mt-2' && stripPrefix('tw:hover:bg-muted', 'tw') === 'hover:bg-muted' && stripPrefix('data-[a=b]:tw-p-1', 'tw-') === 'data-[a=b]:p-1' && stripPrefix('bg-muted', 'tw-') === 'bg-muted', '[unit] the Tailwind prefix is taken off (Tailwind 3 and 4 forms)')
  // #606 (a #589 known gap): a prefix with no trailing `-` is taken off only as a Tailwind 4 first variant
  expect(stripPrefix('text-sm', 't') === 'text-sm' && stripPrefix('hover:text-sm', 't') === 'hover:text-sm' && stripPrefix('-translate-x-1', 't') === '-translate-x-1' && stripPrefix('twelve', 'tw') === 'twelve' && stripPrefix('t:text-sm', 't') === 'text-sm' && stripPrefix('tw:hover:bg-muted', 'tw:') === 'hover:bg-muted' && stripPrefix('hover:tw-bg-muted', 'tw-') === 'hover:bg-muted', '[unit] #606: a prefix without a trailing `-` (`t`, `tw`) never strips the start of a utility; `t:` and `tw-` forms still do')
  expect(componentKey('components/ui/input-otp.tsx') === 'inputotp' && componentKey('InputOTP.jsx') === 'inputotp', '[unit] a component key ignores case, dashes and the extension')
  expect(entryHash('L a') === entryHash('L a') && entryHash('L a') !== entryHash('L b'), '[unit] the hash is deterministic')
  const fp = loadFingerprint()
  const raw = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'))
  const okHashes = Object.values(raw.components).every((c) => typeof c.hashes === 'string' && Buffer.from(c.hashes, 'base64').length === c.lines * 4)
  expect(!fp.problem && raw.schema === SCHEMA && raw.normalization === NORMALIZATION && /^[0-9a-f]{40}$/.test(raw.source?.commit ?? '') && !Number.isNaN(Date.parse(raw.source?.date)) && raw.source.repo === 'https://github.com/shadcn-ui/ui' && okHashes, '[data] the data file is well-formed (schema, normalization, 4 bytes per line) and records its source commit and date', JSON.stringify(raw.source))
  expect(['button', 'badge', 'toggle', 'dropdownmenu', 'inputgroup', 'sidebar'].every((k) => fp.components?.get(k)?.size > 0), '[data] it holds the registry components, the v4-era ones too', [...(fp.components?.keys() ?? [])].join(','))
  for (const name of ['badge', 'toggle', 'dropdown-menu', 'select', 'tooltip']) {
    const m = matchFile(fp, `components/ui/${name}.tsx`, reg(name))
    expect(m.libraryLines && m.share === 1, `[data] the fixture registry ${name}.tsx matches 100%`, JSON.stringify({ share: m.share, reason: m.reason }))
  }
  const bad = path.join(os.tmpdir(), `dna-589-fp-${process.pid}.json`)
  fs.writeFileSync(bad, JSON.stringify({ schema: SCHEMA, normalization: NORMALIZATION + 1, components: {} }))
  expect(/normalization/.test(loadFingerprint(bad).problem ?? ''), '[data] a data file built for another normalization is refused, and named')
}

// ── an unchanged registry file ───────────────────────────────────────────────────────────────
{
  const root = await project()
  const r = await lint({ root, audit: true })
  expect(r.code === 0 && !r.errors.some((e) => e.file.startsWith('components/ui/')) && libIn(r, 'components/ui/badge.tsx', 7) && libIn(r, 'components/ui/toggle.tsx', 20) && r.vendored.library.every((f) => f.rule === NEAR_MISS), '[copy] an audit: the unchanged registry files are library, their near misses listed, nothing blocks', show(r))
  expect(/ · \d+ library value\(s\) \(vendored\)/.test(r.printed) && /ℹ vendored copies \(#589\): components\/ui \(components\.json\) — \d+ library value\(s\) in 2 file\(s\) .*snapshot \d{4}-\d\d-\d\d.*2 file\(s\) matched/.test(r.printed), '[copy] the headline and the ℹ line say it, with the fingerprint\'s snapshot date', r.printed)
  expect(r.vendored.matched.length === 2 && r.vendored.matched.every((m) => m.share === 1) && r.vendored.registry?.date && !r.vendored.own.length, '[copy] `vendored.matched` names each file, its component and share', JSON.stringify(r.vendored))
  const d = dna(root, 'doctor', '--json')
  let doc = null
  try { doc = JSON.parse(d.stdout).checks.find((c) => c.id === 'vendored') } catch { /* named below */ }
  expect(doc?.status === 'ok' && doc.vendored.matched.length === 2 && /2 matched to the bundled shadcn registry \(snapshot/.test(doc.detail), '[copy] doctor: the vendored line names the matched files', JSON.stringify(doc))
  const j = dna(root, 'check', '--only=lint', '--audit', '--json')
  let jd = null
  try { jd = JSON.parse(j.stdout) } catch { /* named below */ }
  expect(j.status === 0 && jd?.vendored?.libraryCount > 0 && jd.vendored.matched.length === 2, '[copy] `dna check --json` carries `vendored`', j.stdout.slice(0, 400))
  // a fresh registry add in a diff run and in the hook: library too, no history needed
  w(root, 'components/ui/tooltip.tsx', reg('tooltip'))
  const df = await lint({ root, base: 'HEAD' })
  expect(df.code === 0 && libIn(df, 'components/ui/tooltip.tsx', 23), '[copy] a diff run: a newly added registry file is library', show(df))
  git(root, 'add', '-A')
  const h = await lint({ root, base: 'HEAD', staged: true })
  expect(h.code === 0 && libIn(h, 'components/ui/tooltip.tsx', 23), '[copy] the hook (staged): library too', show(h))
}

// ── a drifting line added to a registry file ─────────────────────────────────────────────────
{
  const root = await project()
  w(root, 'components/ui/badge.tsx', edit(reg('badge'), 17, (l) => `${l}\n        huge: "px-2.5 py-[7px]",`))
  const r = await lint({ root, base: 'HEAD' })
  expect(r.code === 1 && errIn(r, 'components/ui/badge.tsx', 18) && !errIn(r, 'components/ui/badge.tsx', 7), '[added] diff: the added line blocks (its px-2.5 too: the line is not a registry line); the rest is library', show(r))
  const a = await lint({ root, audit: true })
  expect(errIn(a, 'components/ui/badge.tsx', 18) && libIn(a, 'components/ui/badge.tsx', 7) && !errIn(a, 'components/ui/badge.tsx', 7), '[added] audit: the added line is a finding, the registry line 7 is library', show(a))
}

// ── a registry line with an edited class value ───────────────────────────────────────────────
{
  const root = await project()
  w(root, 'components/ui/badge.tsx', edit(reg('badge'), 7, (l) => l.replace('px-2.5', 'px-[11px]')))
  const r = await lint({ root, base: 'HEAD' })
  expect(r.code === 1 && errIn(r, 'components/ui/badge.tsx', 7), '[edited] diff: the edited line blocks', show(r))
  git(root, 'add', '-A')
  const h = await lint({ root, base: 'HEAD', staged: true })
  expect(h.code === 1 && errIn(h, 'components/ui/badge.tsx', 7), '[edited] the hook (staged): it blocks', show(h))
  commit(root, 'edit')
  const a = await lint({ root, audit: true })
  expect(errIn(a, 'components/ui/badge.tsx', 7) && !libIn(a, 'components/ui/badge.tsx', 7), '[edited] a later audit still reports it', show(a))
}

// ── an agent-written new file in ui/ ─────────────────────────────────────────────────────────
{
  const AGENT = 'export function FancyCard() {\n  return <div className="rounded-md border px-2.5 py-[7px] text-sm">x</div>\n}\n'
  for (const [label, more] of [['alone', {}], ['with an index.ts', { 'components/ui/index.ts': 'export * from "./fancy-card"\n' }], ['with a second new file', { 'components/ui/other-card.tsx': 'export const O = () => <div className="px-1.5">o</div>\n' }]]) {
    const root = await project()
    w(root, 'components/ui/fancy-card.tsx', AGENT)
    for (const [f, c] of Object.entries(more)) w(root, f, c)
    const r = await lint({ root, base: 'HEAD' })
    expect(r.code === 1 && errIn(r, 'components/ui/fancy-card.tsx', 2) && !libIn(r, 'components/ui/fancy-card.tsx') && r.vendored.own.some((o) => o.file === 'components/ui/fancy-card.tsx' && /no registry component is named "fancycard"/.test(o.reason)), `[agent] ${label}: the new file blocks, named as not matched`, show(r))
    git(root, 'add', '-A')
    const h = await lint({ root, base: 'HEAD', staged: true })
    expect(h.code === 1 && errIn(h, 'components/ui/fancy-card.tsx', 2), `[agent] ${label}: the hook (staged) blocks`, show(h))
    commit(root, 'agent')
    const a = await lint({ root, audit: true })
    expect(errIn(a, 'components/ui/fancy-card.tsx', 2), `[agent] ${label}: a later audit reports it`, show(a))
  }
  // an agent writing a registry-named file from scratch, with drift: the drift blocks
  const root = await project({ ui: { toggle: reg('toggle') } })
  w(root, 'components/ui/badge.tsx', 'export const Badge = () => <span className="px-[9px] py-[3px]">b</span>\n')
  const r = await lint({ root, base: 'HEAD' })
  expect(r.code === 1 && errIn(r, 'components/ui/badge.tsx', 1) && r.vendored.own.some((o) => o.file === 'components/ui/badge.tsx' && /0% of its 1 line/.test(o.reason)), '[agent] a new file with a registry name but none of its lines blocks, named below the threshold', show(r))
}

// ── a 2-file ui dir with 1 file edited ───────────────────────────────────────────────────────
{
  const root = await project()
  w(root, 'components/ui/toggle.tsx', edit(reg('toggle'), 21, (l) => l.replace('h-10 px-2.5', 'h-10 px-[13px]')))
  const r = await lint({ root, base: 'HEAD' })
  expect(r.code === 1 && errIn(r, 'components/ui/toggle.tsx', 21), '[small] 2 files in components/ui, 1 edited: the edit blocks', show(r))
}

// ── below the threshold ──────────────────────────────────────────────────────────────────────
{
  const root = await project()
  // a badge rewritten by the project: its variant lines changed, only a few registry lines left
  const own = reg('badge').split('\n').map((l, i) => (i >= 10 && i <= 22 && /"/.test(l) ? l.replace(/"([^"]+)"/, '"$1 px-1"') : l)).join('\n')
  w(root, 'components/ui/badge.tsx', own)
  commit(root, 'own badge')
  const a = await lint({ root, audit: true })
  const o = a.vendored.own.find((x) => x.file === 'components/ui/badge.tsx')
  expect(errIn(a, 'components/ui/badge.tsx', 7) && !libIn(a, 'components/ui/badge.tsx') && /% of its \d+ line\(s\) are lines of the registry's badge \(60% needed\)/.test(o?.reason ?? ''), '[below] a file below the threshold is the project\'s: even its registry line blocks, and the reason is named', show(a))
  expect(MATCH_SHARE === 0.6, '[below] the threshold is 60%')
}

// ── a Tailwind prefix, an import alias, formatting ───────────────────────────────────────────
{
  const pre = (t) => t.replace(/"([^"]*)"/g, (all, body) => (/^[a-z[]/.test(body) && /[- ]/.test(body) && !/^use /.test(body) && !/^[a-z-]+$/.test(body) ? `"${body.split(' ').map((c) => { const k = c.lastIndexOf(':'); return k < 0 ? `tw-${c}` : `${c.slice(0, k + 1)}tw-${c.slice(k + 1)}` }).join(' ')}"` : all))
  const root = await project({ ui: { badge: pre(reg('badge')), toggle: pre(reg('toggle')) }, componentsJson: { ...COMPONENTS_JSON, tailwind: { ...COMPONENTS_JSON.tailwind, prefix: 'tw-' } } })
  const m = matchFile(loadFingerprint(), 'components/ui/badge.tsx', pre(reg('badge')), { prefix: 'tw-' })
  const un = matchFile(loadFingerprint(), 'components/ui/badge.tsx', pre(reg('badge')))
  expect(m.share === 1 && !un.libraryLines && /tw-px-2\.5/.test(pre(reg('badge'))), '[prefix] a copy with the components.json prefix "tw-" matches 100% (and would not without the prefix)', JSON.stringify([m.share, un.share]))
  const a = await lint({ root, audit: true })
  expect(a.vendored.matched.length === 2, '[prefix] dna reads the prefix from components.json', show(a))
}
{
  const aliased = reg('badge').replace('from "@/lib/utils"', 'from "~/lib/utils"').replace('from "class-variance-authority"', "from 'class-variance-authority'")
  const rel = reg('toggle').replace('from "@/lib/utils"', 'from "../../lib/utils"').replace('"use client"\n', '')
  const fp = loadFingerprint()
  expect(matchFile(fp, 'components/ui/badge.tsx', aliased).share === 1 && matchFile(fp, 'components/ui/toggle.tsx', rel).share === 1, '[alias] another import alias, a relative import and no "use client": still a 100% match')
}
{
  // single quotes, semicolons, class order, a literal moved onto its key's line
  const fmt = reg('badge')
    .replace(/"/g, "'")
    .replace("'inline-flex items-center rounded-md border px-2.5 py-0.5 text-xs font-semibold transition-colors focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2',", "'px-2.5 py-0.5 inline-flex items-center rounded-md border text-xs font-semibold transition-colors focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2',")
    .replace("  }\n)\n", "  }\n);\n")
    .replace("import * as React from 'react'", "import * as React from 'react';")
    .replace("        secondary:\n          'border-transparent", "        secondary: 'border-transparent")
  const root = await project({ ui: { badge: fmt, toggle: reg('toggle') } })
  const m = matchFile(loadFingerprint(), 'components/ui/badge.tsx', fmt)
  const a = await lint({ root, audit: true })
  expect(m.share === 1 && /'px-2\.5 py-0\.5 inline-flex/.test(fmt) && libIn(a, 'components/ui/badge.tsx', 7) && !errIn(a, 'components/ui/badge.tsx'), '[format] quotes, semicolons, class order and line wrapping: still a 100% match, still library', JSON.stringify(m.share) + show(a))
}

// ── cssVariables false, vendored false, no git ───────────────────────────────────────────────
{
  const root = await project({ componentsJson: { ...COMPONENTS_JSON, tailwind: { ...COMPONENTS_JSON.tailwind, cssVariables: false } } })
  const a = await lint({ root, audit: true })
  expect(errIn(a, 'components/ui/badge.tsx', 7) && !a.vendored.libraryCount && a.vendored.own.length === 2 && a.vendored.own.every((o) => /cssVariables": false/.test(o.reason)), '[cssvars] under "cssVariables": false nothing is matched, every file named, its findings judged', show(a))
}
{
  const root = await project({ config: { engine: 'learned', vendored: false } })
  const a = await lint({ root, audit: true })
  expect(a.code === 1 && errIn(a, 'components/ui/badge.tsx', 7) && !a.vendored, '[off] "vendored": false: the registry values are judged as the project\'s', show(a))
  const d = JSON.parse(dna(root, 'doctor', '--json').stdout).checks.find((c) => c.id === 'vendored')
  expect(d?.status === 'ok' && /off \("vendored": false\)/.test(d.detail), '[off] doctor says it is off', JSON.stringify(d))
  const ex = await project({ config: { engine: 'learned', vendored: { exclude: ['components/ui/badge.tsx'] } } })
  const e = await lint({ root: ex, audit: true })
  expect(errIn(e, 'components/ui/badge.tsx', 7) && libIn(e, 'components/ui/toggle.tsx'), '[off] "vendored.exclude": the excluded file is the project\'s, the other still library', show(e))
}
{
  const root = await project({ gitRepo: false })
  const a = await lint({ root, audit: true })
  expect(!fs.existsSync(path.join(root, '.git')) && a.code === 0 && libIn(a, 'components/ui/badge.tsx', 7) && !a.vendored.problem, '[nogit] no git repository: the same answer, library values listed', show(a))
}

// ── K: library uses still count as conventions ───────────────────────────────────────────────
{
  // 12 project files (not a small repo) and a theme whose spacing steps are all far from 6px:
  // py-1.5 (6px) is used only by the registry copies (8 uses in 3 files), so it is a convention
  const ui = { 'dropdown-menu': reg('dropdown-menu'), select: reg('select'), tooltip: reg('tooltip') }
  const extra = { 'app/uses.tsx': 'export const U = () => <div className="py-1.5">u</div>\n', [TW]: "module.exports = { content: ['app/**/*.tsx', 'components/**/*.tsx'], theme: { spacing: { 0: '0px', 8: '32px', 9: '36px', 10: '40px', 12: '48px' } } }\n" }
  const root = await project({ ui, appFiles: 12, extra })
  const usage = JSON.parse(fs.readFileSync(path.join(root, '.dna', 'usage.json'), 'utf8'))
  const lib = usage.entries.filter((e) => (e.files ?? []).some((f) => f.startsWith('components/ui/')))
  const a = await lint({ root, audit: true })
  const alone = await project({ ui: {}, appFiles: 12, extra })
  const aa = await lint({ root: alone, audit: true })
  expect(aa.warnings.some((x) => x.file === 'app/uses.tsx') || aa.errors.some((x) => x.file === 'app/uses.tsx'), '[convention] (control) without the copies, the project\'s one py-1.5 is a finding', show(aa))
  expect(lib.length > 0 && !errIn(a, 'app/uses.tsx') && !a.warnings.some((x) => x.file === 'app/uses.tsx') && a.vendored.matched.length === 3, '[convention] library uses count in usage.json: py-1.5 is a convention, the project\'s own use of it is no finding', show(a))
  const off = await project({ ui, appFiles: 12, extra, config: { engine: 'learned', vendored: false } })
  const ao = await lint({ root: off, audit: true })
  expect(!errIn(ao, 'app/uses.tsx'), '[convention] the same with "vendored": false (usage never depended on it)', show(ao))
}

// ── the old engine ───────────────────────────────────────────────────────────────────────────
{
  const root = await project({ config: { engine: 'old' } }) // #694: learned is the default, so the old engine is pinned
  const a = await lint({ root, audit: true })
  expect(a.vendored === undefined && !/vendored copies/.test(a.printed), '[old] the old engine: no `vendored` key, no line', show(a))
  const d = JSON.parse(dna(root, 'doctor', '--json').stdout).checks.find((c) => c.id === 'vendored')
  expect(d === undefined, '[old] doctor has no vendored line')
}

// ── offline ──────────────────────────────────────────────────────────────────────────────────
{
  const core = path.join(HERE, '..', 'core')
  const src = ['vendored.mjs', 'shadcn-fingerprint.mjs'].map((f) => fs.readFileSync(path.join(core, f), 'utf8')).join('\n')
  const imports = [...src.matchAll(/^import .* from '([^']+)'/gm)].map((m) => m[1])
  expect(imports.length && !imports.some((m) => /child_process|node:net|node:http|node:https|node:dns|git\.mjs/.test(m)) && !/\bfetch\(|\bspawn|\bexecFile/.test(src), '[offline] the matching code imports no git, process or network module', imports.join(', '))
}

// ── review probes ────────────────────────────────────────────────────────────────────────────
{
  expect(parseJsonc('{ "a": "//x", /* c */ "b": [1, 2,], // end\n }')?.a === '//x' && parseJsonc('{ "a": "//x", /* c */ "b": [1, 2,], }').b.length === 2, '[review] JSONC: comments and trailing commas read, `//` inside a string kept')
  expect(readVendoredConfig({ vendored: false }).on === false && readVendoredConfig({}).on && readVendoredConfig({ vendored: 3 }).problems.length === 1 && readVendoredConfig({ vendored: { exclude: 'x' } }).problems.length === 1 && readVendoredConfig({ vendored: { dir: [] } }).problems.length === 1, '[review] "vendored": false is off; a wrong value or key is named')
  // an alias that leaves the project, by `..`, by `paths` to an absolute folder, or through a linked
  // directory: nothing vendored, each named
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-589-outside-'))
  fs.mkdirSync(path.join(outside, 'ui'))
  const cases = [
    [{ aliases: { ui: '../../../../../../../../../tmp' } }, null, null],
    [{ aliases: { ui: '@x/ui' } }, JSON.stringify({ compilerOptions: { paths: { '@x/*': [`${outside}/*`] } } }), null],
    [{ aliases: { ui: './components/ui' } }, null, 'link'],
  ]
  for (const [cj, ts, link] of cases) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-589-esc-'))
    w(root, 'components.json', JSON.stringify(cj))
    if (ts) w(root, 'tsconfig.json', ts)
    if (link) { fs.mkdirSync(path.join(root, 'components')); fs.symlinkSync(path.join(outside, 'ui'), path.join(root, 'components/ui')) }
    const v = findVendored(root, {})
    expect(!v.dirs.length && v.unresolved.length === 1 && /outside this project/.test(v.unresolved[0].reason), `[review] an alias leaving the project (${link ? 'a linked directory' : ts ? 'paths to an absolute folder' : 'a relative ..'}) is not vendored, and named`, JSON.stringify(v))
  }
  // tsconfig `extends` cycles and `references` loops end, and the alias is named as not resolved
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-589-loop-'))
  w(root, 'components.json', JSON.stringify({ aliases: { ui: '@/components/ui' } }))
  fs.mkdirSync(path.join(root, 'components/ui'), { recursive: true })
  w(root, 'tsconfig.json', JSON.stringify({ extends: './a.json', references: [{ path: '.' }, { path: './tsconfig.json' }] }))
  w(root, 'a.json', JSON.stringify({ extends: './b.json' }))
  w(root, 'b.json', JSON.stringify({ extends: ['./a.json', './tsconfig.json'], references: [{ path: './b.json' }] }))
  const v = findVendored(root, {})
  expect(!v.dirs.length && /declares "compilerOptions.paths"/.test(v.unresolved[0]?.reason ?? ''), '[review] tsconfig extends cycles and references loops end, and the alias is named as not resolved', JSON.stringify(v))
  // an alias that resolves to nothing here is named on a ⚠ line, nothing under it is vendored
  const un = await project({ componentsJson: { ...COMPONENTS_JSON, aliases: { ui: '@nowhere/ui' } } })
  const u = await lint({ root: un, audit: true })
  expect(u.vendored?.unresolved?.length === 1 && /vendored director(y|ies) not resolved/.test(u.printed) && errIn(u, 'components/ui/badge.tsx', 7), '[review] an alias that does not resolve: named, nothing vendored', show(u))
}
{
  // a `--base` that looks like an option never reaches git as one (`git diff --output=<file>` writes)
  const root = await project()
  w(root, 'components/ui/badge.tsx', edit(reg('badge'), 7, (l) => l.replace('px-2.5', 'px-[11px]')))
  const target = path.join(os.tmpdir(), `dna-589-injected-${process.pid}`)
  const r = dna(root, 'check', '--only=lint', '--json', `--base=--output=${target}`)
  expect(r.status === 1 && !fs.existsSync(target), '[review] a --base beginning with "-" is refused: no file written', r.stdout.slice(0, 300) + r.stderr)
}

{
  // #589 review — a registry line only vouches for the classes written in its own strings. Line 37 of
  // dropdown-menu.tsx is `<ChevronRight className="ml-auto" />`; each change below keeps that string
  // whole, so the line still matches, and puts drift where the line match does not look.
  const DM = reg('dropdown-menu')
  const at37 = (text) => edit(DM, 37, () => text)
  for (const [label, text, value] of [
    ['a number outside the strings', '    <ChevronRight className="ml-auto" style={{ padding: 13 }} />', 'padding: 13'],
    ['a style object going on below the line', '    <ChevronRight className="ml-auto" style={{ padding:\n      13 }} />', 'padding: 13'],
    ['a JSX string going on below the line', '    <ChevronRight className="ml-auto\n      p-[13px]" />', 'p-[13px]'],
    ['a template literal going on below the line', '    <ChevronRight className={`ml-auto\n      p-[13px]`} />', 'p-[13px]'],
  ]) {
    const root = await project({ ui: { 'dropdown-menu': DM } })
    w(root, 'components/ui/dropdown-menu.tsx', at37(text))
    const blocks = (r) => r.code === 1 && r.errors.some((e) => e.file === 'components/ui/dropdown-menu.tsx' && e.line === 37 && e.value.startsWith(value)) && !r.vendored?.library?.some((e) => e.line === 37)
    const r = await lint({ root, base: 'HEAD' })
    git(root, 'add', '-A')
    const h = await lint({ root, base: 'HEAD', staged: true })
    commit(root, 'agent')
    const a = await lint({ root, audit: true })
    expect(blocks(r) && blocks(h) && a.errors.some((e) => e.line === 37 && e.value.startsWith(value)) && libIn(a, 'components/ui/dropdown-menu.tsx', 30), `[review] ${label} on a registry line blocks (diff, hook, audit); the file's registry lines stay library`, show(r) + '\n' + show(h) + '\n' + show(a))
  }
}

if (failures) { console.log(`\n${failures} check(s) failed`); process.exit(1) }
console.log('\nall vendored-copy checks passed')
