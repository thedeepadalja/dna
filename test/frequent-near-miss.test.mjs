#!/usr/bin/env node
/**
 * Issue #643 (ADR-0006 §2, "Frequent near misses") and #697 (`raw-value` off by default).
 *
 *   [unit]     the threshold (7 uses in 3 files), the recorded counts, the block policy's verdict
 *   [audit]    a near miss of a declared value used often (recorded) is a warning naming the counts
 *              and the declared value; below the threshold on uses or on files it blocks; --json
 *   [recorded] the counts are the RECORDED ones: an audit never makes its own new near miss frequent;
 *              no `.dna/usage.json`, nothing is held
 *   [diff]     a change that sprays a near miss across many files still blocks; a frequent value
 *              reused in the change warns
 *   [hook]     the same, staged
 *   [all]      "block": "all" blocks a frequent near miss again
 *   [nearer]   #702: a declared value in range holds it even when a convention is nearer (the
 *              "did you mean" names the convention, the warning the declared value); a near miss
 *              with only a convention in range still blocks
 *   [old]      the old engine is unchanged
 *   [raw]      #697: `raw-value` is off by default; "raw-value": "warn" restores it exactly
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { runLint } from '../core/index.mjs'
import { LEARNED_RULES } from '../core/lint.mjs'
import { nearMissPolicy, blockNote, FREQUENT, NOT_CONFIDENT } from '../core/block-policy.mjs'
import { learnedTiers, FREQUENT_NEAR_MISS } from '../core/learn-tiers.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const BIN = path.join(HERE, '..', 'bin', 'dna.mjs')
let failures = 0
const expect = (cond, msg, detail) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`); if (detail) console.log(`      ${String(detail).split('\n').join('\n      ')}`) } else console.log(`  ✓ ${msg}`) }
console.log('\nfrequent near misses (issue #643), raw-value off by default (issue #697)')

const w = (root, f, c) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), c) }
const git = (root, ...args) => spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { cwd: root, encoding: 'utf8' })
const commit = (root, msg) => { git(root, 'add', '-A'); return git(root, 'commit', '-qm', msg) }
const dna = (root, ...args) => spawnSync(process.execPath, [BIN, ...args], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
async function lint(opts) {
  const log = console.log, err = console.error
  const out = []
  console.log = (...a) => out.push(a.join(' ')); console.error = (...a) => out.push(a.join(' '))
  try { const r = await runLint(opts); r.printed = out.join('\n'); return r } finally { console.log = log; console.error = err }
}
const of = (list, file, line) => list.filter((e) => e.file === file && (line == null || e.line === line))
const show = (r) => JSON.stringify({ code: r.code, errors: r.errors.map((f) => `${f.file}:${f.line} ${f.rule}${f.blockPolicy ? ` ${f.blockPolicy}` : ''}`), warnings: r.warnings.map((f) => `${f.file}:${f.line} ${f.rule}${f.blockPolicy ? ` ${f.blockPolicy}` : ''}`), blockPolicy: r.blockPolicy }, null, 1)

// ── unit ─────────────────────────────────────────────────────────────────────────────────────
{
  expect(FREQUENT_NEAR_MISS.uses === 7 && FREQUENT_NEAR_MISS.files === 3 && Object.isFrozen(FREQUENT_NEAR_MISS), '[unit] the threshold is 7 uses in 3 files (ADR-0006 §2)')
  const cls = { source: 'class', prop: 'text' }
  const d = { kind: 'fontSize', isLiteral: true, file: 'a.tsx' }
  const f = { uses: 9, files: 4, near: '12px' }
  expect(nearMissPolicy(d, cls, 'confident', f) === FREQUENT && nearMissPolicy(d, cls, 'confident', null) === null, '[unit] a confident near miss used often is "frequent"; not used often, it blocks')
  expect(nearMissPolicy(d, cls, 'all', f) === null && nearMissPolicy(d, cls, 'none', f) === NOT_CONFIDENT && nearMissPolicy({ kind: 'spacing', file: 'a.tsx' }, { source: 'inline' }, 'confident', f) === NOT_CONFIDENT, '[unit] "all" blocks it, "none" and a not-confident near miss stay not-confident')
  expect(blockNote(FREQUENT, 'confident', f) === 'warning: used 9× in 4 files; near the declared 12px — consider the token', '[unit] the note names the counts and the declared value', blockNote(FREQUENT, 'confident', f))
  // recorded counts, grouped on the axis (11px and 0.6875rem are one value); never the tiers' own counts when they differ
  const entry = (kind, prop, value, uses, files) => [`${kind}\u0000${prop}\u0000${value}`, { kind, prop, value, uses, files: new Set(files) }]
  const usage = (list) => ({ entries: new Map(list), styleBearingFiles: 20, uses: 200 })
  const recorded = usage([entry('fontSize', 'text', '11px', 4, ['a', 'b']), entry('fontSize', 'font-size', '0.6875rem', 3, ['c'])])
  const now = usage([entry('fontSize', 'text', '11px', 40, ['a', 'b', 'c', 'd', 'e'])])
  const t = learnedTiers(now, null, { recorded })
  expect(JSON.stringify(t.recordedOf('fontSize', '11px')) === '{"uses":7,"files":3}' && JSON.stringify(t.recordedOf('fontSize', '13px')) === '{"uses":0,"files":0}', '[unit] recordedOf reads the recorded counts, grouped as the tiers group them', JSON.stringify(t.recordedOf('fontSize', '11px')))
  expect(learnedTiers(now, null, { recorded: null }).recordedOf('fontSize', '11px') === null && learnedTiers(now, null, {}).recordedOf('fontSize', '11px').uses === 40, '[unit] no recorded usage: null; not given: the tiers\' own counts (a diff run)')
  expect(!Object.keys(t).includes('recordedOf'), '[unit] the lookup is not data (not enumerable)')
}

// ── fixtures ─────────────────────────────────────────────────────────────────────────────────
const CONFIG = ['ds-lint', 'config', 'json'].join('.')
const TW = ['tailwind', 'config', 'js'].join('.')
const THEME = "module.exports = { content: ['web/**/*.tsx'], theme: { spacing: { 0: '0px', 1: '4px', 2: '8px', 3: '12px', 4: '16px', 8: '32px' }, fontSize: { xs: '12px', sm: '14px', base: '16px', lg: '18px' } } }\n"
const line = (cls) => `  <div className="${cls}">x</div>\n`
const comp = (name, classes) => `export const ${name} = () => (\n <>\n${classes.map(line).join('')} </>\n)\n`
// text-[11px]: 7 uses in 3 files (frequent); text-[13px]: 6 uses in 3 files; text-[10px]: 8 uses in 2 files
const FILES = {
  'web/A.tsx': comp('A', ['text-[11px]', 'text-[11px]', 'text-[11px]', 'text-[13px]', 'text-[13px]', 'text-[10px]', 'text-[10px]', 'text-[10px]', 'text-[10px]']),
  'web/B.tsx': comp('B', ['text-[11px]', 'text-[11px]', 'text-[13px]', 'text-[13px]', 'text-[10px]', 'text-[10px]', 'text-[10px]', 'text-[10px]']),
  'web/C.tsx': comp('C', ['text-[11px]', 'text-[11px]', 'text-[13px]', 'text-[13px]']),
}
async function project({ config = {}, files = FILES, theme = THEME } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-643-'))
  w(root, TW, theme)
  for (let i = 0; i < 12; i++) w(root, `web/p${i}.tsx`, `export const P${i} = () => <div className="p-4 px-2 py-1 text-sm gap-2 m-1">x</div>\n`)
  for (const [f, c] of Object.entries(files)) w(root, f, c)
  w(root, CONFIG, JSON.stringify({ engine: 'learned', includePaths: ['web'], tokenSources: [TW], ...config }))
  git(root, 'init', '-q', '-b', 'main')
  const s = dna(root, 'start', '--yes')
  if (s.status !== 0) console.log(s.stdout, s.stderr)
  commit(root, 'init')
  return root
}
const setConfig = (root, patch) => { const p = path.join(root, CONFIG); const c = JSON.parse(fs.readFileSync(p, 'utf8')); fs.writeFileSync(p, JSON.stringify({ ...c, ...patch, rules: { ...(c.rules ?? {}), ...(patch.rules ?? {}) } })) }
const nmAt = (list, file, re) => of(list, file).filter((e) => e.rule === 'off-system-near-miss' && re.test(e.value))

// ── audit ────────────────────────────────────────────────────────────────────────────────────
{
  const root = await project()
  const a = await lint({ root, audit: true })
  const w11 = nmAt(a.warnings, 'web/A.tsx', /11px/)
  expect(w11.length === 3 && w11.every((e) => e.blockPolicy === 'frequent') && !a.errors.some((e) => /11px/.test(e.value)), '[audit] text-[11px], 7 recorded uses in 3 files near the declared 12px: a warning, blockPolicy "frequent"', show(a))
  expect(w11[0]?.frequentUse?.uses === 7 && w11[0].frequentUse.files === 3 && w11[0].frequentUse.near === '12px', '[audit] the finding carries the recorded counts and the declared value', JSON.stringify(w11[0]?.frequentUse))
  expect(/text-\[11px\] → off-system near-miss.*\(did you mean 12px\? 1px from the declared value 12px\) \(warning: used 7× in 3 files; near the declared 12px — consider the token\)/.test(a.printed), '[audit] the printed line names the counts and the declared value', a.printed.split('\n').filter((l) => /11px/.test(l)).join('\n'))
  expect(nmAt(a.errors, 'web/A.tsx', /13px/).length === 2 && nmAt(a.errors, 'web/C.tsx', /13px/).length === 2, '[audit] text-[13px], 6 uses in 3 files (one use short): still blocks', show(a))
  expect(nmAt(a.errors, 'web/A.tsx', /10px/).length === 4 && nmAt(a.errors, 'web/B.tsx', /10px/).length === 4, '[audit] text-[10px], 8 uses in 2 files (one file short): still blocks', show(a))
  expect(a.blockPolicy?.frequent === 7 && /block policy \(#658\): 7 near miss\(es\) at warn, used often \(at least 7 uses in 3 files in the recorded \.dna\/usage\.json\) next to a declared value/.test(a.printed), '[audit] counted on the ℹ line and on the result', a.printed.split('\n').filter((l) => /#658/.test(l)).join('\n'))
  expect(a.code === 1, '[audit] the run still blocks on the rest', show(a))
  const j = dna(root, 'check', '--only=lint', '--audit', '--json')
  let jd = null
  try { jd = JSON.parse(j.stdout) } catch { /* named below */ }
  const jf = (jd?.findings ?? []).find((f) => f.file === 'web/A.tsx' && /11px/.test(f.value))
  expect(jf?.severity === 'warn' && jf.blockPolicy === 'frequent' && JSON.stringify(jf.frequentUse) === '{"uses":7,"files":3,"near":"12px"}' && jd?.blockPolicy?.frequent === 7, '[audit] `dna check --json` carries blockPolicy "frequent" and frequentUse', j.stdout.slice(0, 800))

  // "block": "all" is the switch back: every near miss blocks
  setConfig(root, { rules: { 'off-system-near-miss': { block: 'all' } } })
  const all = await lint({ root, audit: true })
  expect(nmAt(all.errors, 'web/A.tsx', /11px/).length === 3 && !all.blockPolicy, '[all] "block": "all" blocks a frequent near miss again', show(all))
  setConfig(root, { rules: { 'off-system-near-miss': { block: 'none' } } })
  const none = await lint({ root, audit: true })
  expect(nmAt(none.warnings, 'web/A.tsx', /11px/).every((e) => e.blockPolicy === 'not-confident') && !none.errors.some((e) => e.rule === 'off-system-near-miss'), '[all] "block": "none": every near miss warns, as before', show(none))
}

// ── the counts are the recorded ones ─────────────────────────────────────────────────────────
{
  const root = await project()
  // an agent sprays a new near miss (15px, 1px from the declared 14px and 16px) across 4 new files
  for (let i = 0; i < 4; i++) w(root, `web/S${i}.tsx`, comp(`S${i}`, ['text-[15px]', 'text-[15px]']))
  commit(root, 'spray') // #723: an audit records .dna/usage.json only from committed code
  const a = await lint({ root, audit: true })
  expect(a.errors.filter((e) => /15px/.test(e.value)).length === 8 && !a.warnings.some((e) => /15px/.test(e.value)), '[recorded] an audit never makes its own new near miss frequent: 8 uses in 4 files, not in .dna/usage.json — all block', show(a))
  // that audit recorded the counts (`dna check --audit` writes .dna/usage.json); the next run reads them
  const again = await lint({ root, audit: true })
  expect(again.warnings.filter((e) => /15px/.test(e.value) && e.blockPolicy === 'frequent').length === 8, '[recorded] once recorded in .dna/usage.json, the next run reads them', show(again))
  // no recorded usage: nothing is held, and the run says the counts are missing
  fs.rmSync(path.join(root, '.dna', 'usage.json'))
  const bare = await lint({ root, base: 'HEAD~1' }) // (the spray is the last commit, #723)
  expect(!bare.warnings.some((e) => e.blockPolicy === 'frequent') && bare.errors.some((e) => /15px/.test(e.value)) && /no usage counts \(\.dna\/usage\.json\)/.test(bare.printed), '[recorded] no .dna/usage.json: no near miss is held as frequent', show(bare))
  expect(/no near miss is held as used often \(#643\) until the counts are recorded \(`dna check --audit --record`\)/.test(bare.printed), '[recorded] the no-usage warning says the used-often hold is off', bare.printed)
  // an --audit with no recorded usage and a near miss of a declared value: one line says the hold needs the counts
  const LINE = /used-often hold for near misses of a declared value \(#643\) needs recorded counts/
  const bareAudit = await lint({ root, audit: true, ledger: false })
  expect(bareAudit.errors.some((e) => /15px/.test(e.value)) && /used-often hold for near misses of a declared value \(#643\) needs recorded counts.*dna check --audit --record/.test(bareAudit.printed), '[recorded] --audit with no .dna/usage.json and a declared-value near miss says the used-often hold is off', bareAudit.printed)
  expect(!fs.existsSync(path.join(root, '.dna', 'usage.json')), '[recorded] an audit that writes nothing leaves no .dna/usage.json')
  const writing = await lint({ root, audit: true })
  expect(fs.existsSync(path.join(root, '.dna', 'usage.json')) && !LINE.test(writing.printed), '[recorded] the audit that writes .dna/usage.json does not say it is missing', writing.printed)
  const existing = await lint({ root, audit: true })
  expect(!LINE.test(existing.printed), '[recorded] a run where .dna/usage.json exists does not say it is missing', existing.printed)
}

// ── diff and hook: spraying in one change ────────────────────────────────────────────────────
{
  const root = await project()
  for (let i = 0; i < 4; i++) w(root, `web/S${i}.tsx`, comp(`S${i}`, ['text-[15px]', 'text-[15px]']))
  w(root, 'web/N.tsx', comp('N', ['text-[11px]']))
  const check = (r, label) => {
    expect(r.errors.filter((e) => /15px/.test(e.value)).length === 8 && !r.warnings.some((e) => /15px/.test(e.value)), `[${label}] a near miss sprayed across 4 files in one change still blocks: its counts are the recorded ones`, show(r))
    expect(nmAt(r.warnings, 'web/N.tsx', /11px/)[0]?.blockPolicy === 'frequent' && !of(r.errors, 'web/N.tsx').length, `[${label}] a frequent value used in a new file is a warning`, show(r))
    expect(r.code === 1 && r.blockPolicy?.frequent === 1, `[${label}] the run blocks on the sprayed value`, show(r))
  }
  check(await lint({ root, base: 'HEAD' }), 'diff')
  git(root, 'add', '-A')
  check(await lint({ root, base: 'HEAD', staged: true }), 'hook')
}

// ── #702: a convention nearer than the declared value ───────────────────────────────────────
{
  // declared 13px (no 12px): text-[11px] is 2px from it and 1px from the convention 10px (used more often)
  const theme = "module.exports = { content: ['web/**/*.tsx'], theme: { spacing: { 0: '0px', 1: '4px', 2: '8px', 3: '12px', 4: '16px', 8: '32px' }, fontSize: { sm: '13px', base: '16px', lg: '18px' } } }\n"
  const rep = (cls, n) => Array(n).fill(cls)
  // text-[11px]: 7 uses in 3 files; text-[10px]: 12 uses in 3 files; text-[9px]: 7 uses in 3 files
  const files = {
    'web/A.tsx': comp('A', [...rep('text-[11px]', 3), ...rep('text-[10px]', 4), ...rep('text-[9px]', 3)]),
    'web/B.tsx': comp('B', [...rep('text-[11px]', 2), ...rep('text-[10px]', 4), ...rep('text-[9px]', 2)]),
    'web/C.tsx': comp('C', [...rep('text-[11px]', 2), ...rep('text-[10px]', 4), ...rep('text-[9px]', 2)]),
  }
  const root = await project({ theme, files })
  const a = await lint({ root, audit: true })
  const w11 = nmAt(a.warnings, 'web/A.tsx', /11px/)
  expect(w11.length === 3 && w11.every((e) => e.blockPolicy === 'frequent') && !a.errors.some((e) => /11px/.test(e.value)), '[nearer] text-[11px], 7 recorded uses in 3 files, 1px from the convention 10px and 2px from the declared 13px: a warning, blockPolicy "frequent"', show(a))
  expect(JSON.stringify(w11[0]?.frequentUse) === '{"uses":7,"files":3,"near":"13px"}', '[nearer] frequentUse names the declared 13px, not the convention', JSON.stringify(w11[0]?.frequentUse))
  expect(/text-\[11px\] → off-system near-miss.*\(did you mean 10px\? 1px from the convention value 10px\) \(warning: used 7× in 3 files; near the declared 13px — consider the token\)/.test(a.printed), '[nearer] the "did you mean" names the convention; the warning names the declared value', a.printed.split('\n').filter((l) => /11px/.test(l)).join('\n'))
  expect(!a.errors.some((e) => /10px|9px/.test(e.value)) && !a.warnings.some((e) => e.rule === 'off-system-near-miss' && /10px|9px/.test(e.value)), '[nearer] text-[10px] and text-[9px] are conventions (default limits): no near miss', show(a))
  // a convention-only near miss: text-[9px] (7 uses in 3 files) kept out of the tier only by
  // "learn.conventionMinUses": 8; 1px from the convention 10px, 4px from the declared 13px
  setConfig(root, { learn: { conventionMinUses: 8 } })
  const only = await lint({ root, audit: true })
  const e9 = nmAt(only.errors, 'web/A.tsx', /9px/)
  expect(e9.length === 3 && e9.every((e) => !e.blockPolicy && !e.frequentUse && /did you mean 10px\? 1px from the convention value 10px/.test(e.nearMatch ?? '')) && !only.warnings.some((e) => /9px/.test(e.value)), '[nearer] text-[9px], 7 uses in 3 files near only the convention 10px: still an error', show(only))
  expect(nmAt(only.warnings, 'web/A.tsx', /11px/).every((e) => e.blockPolicy === 'frequent') && nmAt(only.warnings, 'web/A.tsx', /11px/).length === 3, '[nearer] with the higher limit, text-[11px] is still held by the declared 13px', show(only))
}

// ── old engine ───────────────────────────────────────────────────────────────────────────────
{
  const root = await project({ config: { engine: 'old' } })
  const a = await lint({ root, audit: true })
  expect(!a.blockPolicy && !a.warnings.concat(a.errors).some((e) => e.blockPolicy || e.frequentUse), '[old] the old engine reads none of this', show(a))
}

// ── #697: raw-value is off by default ────────────────────────────────────────────────────────
{
  expect(LEARNED_RULES['raw-value'].severity === 'off' && /"raw-value": "warn"/.test(LEARNED_RULES['raw-value'].severityReason), '[raw] the rule table has raw-value off, and says how to opt in')
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-697-'))
  w(root, 'package.json', JSON.stringify({ name: 'raw' }))
  w(root, 'app/styles/tokens.css', ':root {\n  --space-1: 4px;\n  --spacing-2: 8px;\n  --spacing-3: 12px;\n  --spacing-4: 16px;\n  --color-neon-pink: #ff37c7;\n  --color-ink: #111111;\n}\n')
  for (let i = 1; i <= 12; i++) w(root, `app/c${i}/c${i}.module.css`, '.row {\n  gap: 0.2rem;\n  padding: 8px;\n  margin-top: 12px;\n}\n.cell {\n  gap: 0.2rem;\n  padding: 4px 8px;\n}\n')
  for (let i = 1; i <= 3; i++) w(root, `app/glow/G${i}.tsx`, "export const G = () => <div style={{ color: 'rgba(255, 55, 199, 0.4)' }} />\n")
  w(root, CONFIG, JSON.stringify({ includePaths: ['app'], tokenSources: ['app/styles/tokens.css'] }))
  git(root, 'init', '-q', '-b', 'main')
  dna(root, 'start', '--yes')
  commit(root, 'init')
  const run = () => { const r = dna(root, 'check', '--only=lint', '--audit', '--json'); try { return JSON.parse(r.stdout) } catch { return { findings: [], raw: r.stdout + r.stderr } } }
  const key = (f) => `${f.severity} ${f.rule} ${f.file}:${f.line} ${f.message}`
  const def = run()
  expect(!(def.findings ?? []).some((f) => f.rule === 'raw-value'), '[raw] the default output has no raw-value', JSON.stringify(def).slice(0, 600))
  setConfig(root, { rules: { 'raw-value': 'warn' } })
  const on = run()
  const raws = (on.findings ?? []).filter((f) => f.rule === 'raw-value')
  expect(raws.length === 27 && raws.every((f) => f.severity === 'warn') && raws.some((f) => /gap: 0\.2rem → raw value in a CSS Module/.test(f.value)) && raws.some((f) => /declared colour #ff37c7 written as a literal with an alpha/.test(f.value)), '[raw] "raw-value": "warn" opts in: the CSS Module length and the translucent brand colour, as warnings', `${raws.length}\n${raws.slice(0, 3).map(key).join('\n')}`)
  expect(JSON.stringify((on.findings ?? []).filter((f) => f.rule !== 'raw-value').map(key)) === JSON.stringify((def.findings ?? []).map(key)), '[raw] opting in changes nothing else: the default is the opt-in output without raw-value', `${(def.findings ?? []).length} vs ${(on.findings ?? []).length}`)
  setConfig(root, { rules: { 'raw-value': { severity: 'error' } } })
  const err = run()
  expect((err.findings ?? []).filter((f) => f.rule === 'raw-value' && f.severity === 'error').length === 27, '[raw] { "severity": "error" } makes them errors, as before')
}

console.log(failures ? `\n${failures} failure(s)` : '\nall passed')
process.exit(failures ? 1 : 0)
