#!/usr/bin/env node
/**
 * Issue #658 (ADR-0006 "Block policy (0.2.40)") — learned engine: which findings block.
 *
 *   [unit]     the config value; which near misses are confident blocks
 *   [audit]    an arbitrary class and a stylesheet font-size block; a style object, a stylesheet margin
 *              and a colour declaration warn; "block": "all" / "none" / a wrong value; --json `blockPolicy`
 *   [diff]     a value already in the file at the base warns; a new value, a new file, and the change's
 *              own repeated additions still block
 *   [hook]     the same, staged
 *   [old]      the old engine is unchanged
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { runLint } from '../core/index.mjs'
import { readBlockPolicy, confidentNearMiss, nearMissPolicy, NOT_CONFIDENT } from '../core/block-policy.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const BIN = path.join(HERE, '..', 'bin', 'dna.mjs')
let failures = 0
const expect = (cond, msg, detail) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`); if (detail) console.log(`      ${String(detail).split('\n').join('\n      ')}`) } else console.log(`  ✓ ${msg}`) }
console.log('\nblock policy (issue #658)')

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
const at = (list, file, line) => list.find((e) => e.file === file && (line == null || e.line === line))
const show = (r) => JSON.stringify({ code: r.code, errors: r.errors.map((f) => `${f.file}:${f.line} ${f.rule}${f.blockPolicy ? ` ${f.blockPolicy}` : ''}`), warnings: r.warnings.map((f) => `${f.file}:${f.line} ${f.rule}${f.blockPolicy ? ` ${f.blockPolicy}` : ''}`), blockPolicy: r.blockPolicy })

// ── unit ─────────────────────────────────────────────────────────────────────────────────────
{
  const rp = (entry) => readBlockPolicy({ 'off-system-near-miss': entry })
  expect(readBlockPolicy(undefined).block === 'confident' && rp({ severity: 'error' }).block === 'confident' && !rp({}).problem, '[unit] the default is "confident", with no problem')
  expect(rp({ block: 'all' }).block === 'all' && rp({ block: 'none' }).block === 'none' && rp({ block: 'confident' }).block === 'confident', '[unit] the three values are read')
  const bad = [rp({ block: 'ALL' }), rp({ block: true }), rp({ block: null }), rp({ block: ['all'] })]
  expect(bad.every((b) => b.block === 'confident' && /not one of "confident", "all", "none"/.test(b.problem)), '[unit] any other value is named and the default is used', JSON.stringify(bad))
  const cls = { source: 'class', prop: 'p' }, css = { source: 'css', prop: 'font-size' }
  expect(confidentNearMiss({ kind: 'spacing', isLiteral: true, file: 'a.tsx' }, cls) && confidentNearMiss({ kind: 'color', isLiteral: true, hex: '#3b82f5', file: 'a.tsx' }, cls) && confidentNearMiss({ kind: 'radius', isLiteral: true, file: 'a.tsx' }, cls) && confidentNearMiss({ kind: 'fontSize', isLiteral: true, file: 'a.tsx' }, cls), '[unit] an arbitrary class is a confident block on every axis')
  expect(!confidentNearMiss({ kind: 'color', isLiteral: true, family: 'red', file: 'a.tsx' }, cls) && !confidentNearMiss({ kind: 'spacing', isLiteral: false, token: 'p-3', file: 'a.tsx' }, cls), '[unit] a framework colour class or a scale class is not')
  expect(confidentNearMiss({ kind: 'fontSize', file: 'web/a.css' }, css) && confidentNearMiss({ kind: 'fontSize', file: 'web/a.scss' }, { source: 'css', prop: 'FONT-SIZE' }), '[unit] a font-size declaration in a stylesheet is a confident block')
  expect(!confidentNearMiss({ kind: 'spacing', file: 'web/a.css' }, { source: 'css', prop: 'margin' }) && !confidentNearMiss({ kind: 'fontSize', file: 'web/a.css' }, { source: 'css', prop: 'font' }) && !confidentNearMiss({ kind: 'fontSize', file: 'web/a.tsx' }, { source: 'inline', prop: 'fontSize' }) && !confidentNearMiss({ kind: 'fontSize', file: 'web/a.vue' }, css) && !confidentNearMiss({ kind: 'spacing' }, undefined), '[unit] another stylesheet property, the font shorthand, a style object, a non-stylesheet file and a fact with no reading are not')
  expect(nearMissPolicy({ kind: 'spacing', file: 'a.tsx' }, { source: 'inline' }, 'all') === null && nearMissPolicy({ kind: 'spacing', isLiteral: true, file: 'a.tsx' }, cls, 'none') === NOT_CONFIDENT && nearMissPolicy({ kind: 'spacing', file: 'a.tsx' }, { source: 'inline' }, 'confident') === NOT_CONFIDENT, '[unit] "all" blocks every near miss, "none" none')
}

// ── fixtures ─────────────────────────────────────────────────────────────────────────────────
const CONFIG = ['ds-lint', 'config', 'json'].join('.')
const TW = ['tailwind', 'config', 'js'].join('.')
const THEME = "module.exports = { content: ['web/**/*.tsx'], theme: { spacing: { 0: '0px', 1: '4px', 2: '8px', 3: '12px', 4: '16px', 8: '32px' }, fontSize: { xs: '12px', sm: '14px', base: '16px' } } }\n"
const FILES = {
  'web/Arbitrary.tsx': 'export const A = () => <div className="p-[13px]">a</div>\n',
  'web/Inline.tsx': 'export const B = () => <div style={{ padding: 13 }}>b</div>\n',
  'web/sheet.css': '.x {\n  margin: 13px;\n  font-size: 15px;\n}\n',
}
async function project({ config = {}, files = FILES } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-658-'))
  w(root, TW, THEME)
  for (let i = 0; i < 6; i++) w(root, `web/p${i}.tsx`, `export const P${i} = () => <div className="p-4 px-2 py-1 text-sm gap-2">x</div>\n`)
  for (const [f, c] of Object.entries(files)) w(root, f, c)
  w(root, CONFIG, JSON.stringify({ engine: 'learned', includePaths: ['web'], tokenSources: [TW], ...config }))
  git(root, 'init', '-q', '-b', 'main')
  dna(root, 'start', '--yes')
  commit(root, 'init')
  return root
}
const setRules = (root, rules) => { const p = path.join(root, CONFIG); const c = JSON.parse(fs.readFileSync(p, 'utf8')); c.rules = { ...(c.rules ?? {}), ...rules }; fs.writeFileSync(p, JSON.stringify(c)) }

// ── audit ────────────────────────────────────────────────────────────────────────────────────
{
  const root = await project()
  const a = await lint({ root, audit: true })
  const nm = (list, file, line) => { const e = at(list, file, line); return e?.rule === 'off-system-near-miss' ? e : null }
  expect(nm(a.errors, 'web/Arbitrary.tsx') && nm(a.errors, 'web/sheet.css', 3) && !at(a.errors, 'web/Arbitrary.tsx').blockPolicy, '[audit] an arbitrary class and a stylesheet font-size near miss are errors', show(a))
  expect(nm(a.warnings, 'web/Inline.tsx')?.blockPolicy === 'not-confident' && nm(a.warnings, 'web/sheet.css', 2)?.blockPolicy === 'not-confident' && !at(a.errors, 'web/Inline.tsx') && !at(a.errors, 'web/sheet.css', 2), '[audit] a style object and a stylesheet margin near miss are warnings, marked not-confident', show(a))
  expect(/\(warning: not a confident block\)/.test(a.printed) && /block policy \(#658\): 2 near miss\(es\) at warn, not a confident block/.test(a.printed) && a.blockPolicy?.notConfident === 2 && a.blockPolicy.block === 'confident' && !a.blockPolicy.problem, '[audit] the reason is on the line, on one ℹ line and on the result', a.printed.split('\n').filter((l) => /confident|#658/.test(l)).join('\n'))
  const j = dna(root, 'check', '--only=lint', '--audit', '--json')
  let jd = null
  try { jd = JSON.parse(j.stdout) } catch { /* named below */ }
  const jf = jd?.findings ?? []
  expect(jf.find((f) => f.file === 'web/Inline.tsx')?.blockPolicy === 'not-confident' && jf.find((f) => f.file === 'web/Inline.tsx')?.severity === 'warn' && !('blockPolicy' in (jf.find((f) => f.file === 'web/Arbitrary.tsx') ?? { blockPolicy: 1 })) && jd?.blockPolicy?.notConfident === 2, '[audit] `dna check --json` carries blockPolicy on the finding and on the run', j.stdout.slice(0, 600))

  setRules(root, { 'off-system-near-miss': { block: 'all' } })
  const all = await lint({ root, audit: true })
  expect(nm(all.errors, 'web/Inline.tsx') && nm(all.errors, 'web/sheet.css', 2) && !all.blockPolicy && !/#658/.test(all.printed), '[audit] "block": "all" blocks every near miss, as before 0.2.40', show(all))
  setRules(root, { 'off-system-near-miss': { block: 'none' } })
  const none = await lint({ root, audit: true })
  expect(!none.errors.some((e) => e.rule === 'off-system-near-miss') && nm(none.warnings, 'web/Arbitrary.tsx')?.blockPolicy === 'not-confident' && /near misses do not block/.test(none.printed), '[audit] "block": "none" makes every near miss a warning', show(none))
  setRules(root, { 'off-system-near-miss': { block: 'sometimes' } })
  const bad = await lint({ root, audit: true })
  expect(nm(bad.errors, 'web/Arbitrary.tsx') && nm(bad.warnings, 'web/Inline.tsx') && /⚠ config "rules"\."off-system-near-miss"\."block" is "sometimes"/.test(bad.printed) && (bad.printed.match(/"sometimes"/g) ?? []).length === 1 && /"sometimes"/.test(bad.blockPolicy?.problem ?? ''), '[audit] a wrong value is named once and the default is used', show(bad))
  setRules(root, { 'off-system-near-miss': { severity: 'warn' } })
  const sw = await lint({ root, audit: true })
  expect(!sw.errors.length && !at(sw.warnings, 'web/Inline.tsx').blockPolicy && !sw.blockPolicy, '[audit] a near miss set to warn is not marked (nothing was held)', show(sw))
}

// ── diff and hook: already in the file at the base ───────────────────────────────────────────
{
  const root = await project()
  // the base holds p-[13px] in web/Arbitrary.tsx; the change adds another, a new value, and a new file
  w(root, 'web/Arbitrary.tsx', 'export const A = () => <div className="p-[13px]">a</div>\nexport const A2 = () => <div className="m-[13px]">b</div>\nexport const A3 = () => <div className="p-[13px] pt-[11px]">c</div>\nexport const A4 = () => <div className="mt-[11px]">d</div>\nexport const A5 = () => <div className="text-[13px]">e</div>\n')
  w(root, 'web/New.tsx', 'export const N = () => <div className="p-[13px]">n</div>\n')
  w(root, 'web/sheet.css', '.x {\n  margin: 13px;\n  font-size: 15px;\n}\n.y { font-size: 15px; }\n.z { font-size: 17px; }\n')
  const check = (r, label) => {
    const p3 = at(r.warnings, 'web/Arbitrary.tsx', 3)
    expect(p3?.blockPolicy === 'present-at-base' && !at(r.errors, 'web/Arbitrary.tsx', 3)?.value?.includes('p-[13px]'), `[${label}] a new use of a value already in the file at the base is a warning, present-at-base`, show(r))
    expect(at(r.warnings, 'web/Arbitrary.tsx', 2)?.blockPolicy === 'present-at-base', `[${label}] the same value on another property (m-[13px]) is the same value: a warning`, show(r))
    expect(r.errors.filter((e) => e.file === 'web/Arbitrary.tsx' && /11px/.test(e.value)).length === 2 && at(r.errors, 'web/Arbitrary.tsx', 5), `[${label}] a new value added twice (pt-[11px], mt-[11px]) still blocks: the change's own additions never count; 13px on another axis (text-[13px]) is another value`, show(r))
    expect(at(r.errors, 'web/New.tsx') && !at(r.warnings, 'web/New.tsx'), `[${label}] a new file is never affected (its value is in another file at the base)`, show(r))
    expect(at(r.warnings, 'web/sheet.css', 5)?.blockPolicy === 'present-at-base' && at(r.errors, 'web/sheet.css', 6) && !at(r.errors, 'web/sheet.css', 6).blockPolicy, `[${label}] a stylesheet font-size already in the file warns; a new one blocks`, show(r))
    expect(r.blockPolicy?.presentAtBase === 3 && /already in this file before the change/.test(r.printed) && /3 finding\(s\) at warn, already in their file before the change/.test(r.printed), `[${label}] named on the line, the ℹ line and the result`, r.printed.split('\n').filter((l) => /#658|already in/.test(l)).join('\n'))
    expect(r.code === 1, `[${label}] the run still blocks on the rest`, show(r))
  }
  check(await lint({ root, base: 'HEAD' }), 'diff')
  git(root, 'add', '-A')
  check(await lint({ root, base: 'HEAD', staged: true }), 'hook')
  const j = dna(root, 'check', '--only=lint', '--json')
  let jd = null
  try { jd = JSON.parse(j.stdout) } catch { /* named below */ }
  expect((jd?.findings ?? []).some((f) => f.file === 'web/Arbitrary.tsx' && f.line === 3 && f.blockPolicy === 'present-at-base' && f.severity === 'warn'), '[diff] `dna check --json` carries blockPolicy: "present-at-base"', j.stdout.slice(0, 600))
  // "block": "all" is the behaviour before 0.2.40: both rules off
  setRules(root, { 'off-system-near-miss': { block: 'all' } })
  const pre = await lint({ root, base: 'HEAD' })
  expect(at(pre.errors, 'web/Arbitrary.tsx', 3) && at(pre.errors, 'web/sheet.css', 5) && !pre.blockPolicy, '[diff] "block": "all": a value already in the file blocks again, as before 0.2.40', show(pre))
  setRules(root, { 'off-system-near-miss': {} })
  // a value only the change wrote, committed and then used again: in the base now, so it warns
  commit(root, 'second')
  w(root, 'web/New.tsx', 'export const N = () => <div className="p-[13px]">n</div>\nexport const N2 = () => <div className="p-[13px]">n</div>\n')
  const later = await lint({ root, base: 'HEAD' })
  expect(at(later.warnings, 'web/New.tsx', 2)?.blockPolicy === 'present-at-base' && !later.errors.length, '[diff] once committed, the file holds the value at the base', show(later))
  // --audit has no base: an existing value still blocks there
  const a = await lint({ root, audit: true })
  expect(at(a.errors, 'web/New.tsx', 2) && !a.blockPolicy?.presentAtBase, '[audit] present-at-base never applies to a full check', show(a))
}

// ── old engine ───────────────────────────────────────────────────────────────────────────────
{
  const root = await project({ config: { engine: 'old', rules: { 'off-system-near-miss': { block: 'sometimes' } } } })
  w(root, 'web/Arbitrary.tsx', 'export const A = () => <div className="p-[13px]">a</div>\nexport const A3 = () => <div className="p-[13px]">c</div>\n')
  const d = await lint({ root, base: 'HEAD' })
  expect(!d.blockPolicy && !/#658|"sometimes"/.test(d.printed) && !d.errors.concat(d.warnings).some((e) => e.blockPolicy), '[old] the old engine reads none of this', show(d))
}

console.log(failures ? `\n${failures} failure(s)` : '\nall passed')
process.exit(failures ? 1 : 0)
