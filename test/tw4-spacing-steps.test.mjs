#!/usr/bin/env node
/**
 * Issue #598 (ADR-0006, "Tailwind 4 spacing") — on Tailwind 4 with the default `--spacing`, the
 * learned engine declares only the spacing steps Tailwind NAMES: Tailwind 3's names (`0.5` to `3.5`
 * among them) and every whole number. Any other quarter step (`3.25`, `5.5`, `9.5`) is only
 * PERMITTED: not declared, so it — and an arbitrary `[Npx]` of the same length — is judged against
 * the named steps, as on Tailwind 3. Usage or a declaration can still make it legal.
 *
 *   [arb]         agent-style arbitrary px (`p-[13px]`, `mt-[7px]`, `gap-[22px]`, `p-[0.8125rem]`)
 *                 is an `off-system-near-miss` ERROR on Tailwind 4, as on Tailwind 3
 *   [quarter]     an unnamed quarter step class (`p-3.25`, `px-5.5`, `pl-9.5`) is the same error
 *   [named]       the named steps stay declared: `gap-1.5`, `px-3.5`, `p-0.5`, `p-13`, `py-18`, and
 *                 `mt-0.25` (1px, the rule's default exception) — no finding
 *   [convention]  a permitted step used N times in M files is a convention, legal, although it is
 *                 within 2px of a declared step; a value that is not a permitted step (13.5px), and
 *                 the same 38px on Tailwind 3, stay near misses (declared outranks usage)
 *   [allow]       `dna allow spacing 13` makes `p-3.25` legal
 *   [model]       `declaredValues` holds the named steps only; `permittedValues` the others; the
 *                 old engine's model has neither
 *   [old]         the old engine reads Tailwind 4 exactly as before
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { runLint, buildModel, loadConfig } from '../core/index.mjs'
// #658 — this file tests another mechanism on near misses that block: the pre-0.2.40 block policy ("block": "all")
const pre658 = (c) => (c?.engine === 'learned' && !c.rules?.['off-system-near-miss'] ? { ...c, rules: { ...(c.rules ?? {}), 'off-system-near-miss': { block: 'all' } } } : c)

let failures = 0
const expect = (cond, msg, detail) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`); if (detail) console.log(`      ${String(detail).split('\n').join('\n      ')}`) } else console.log(`  ✓ ${msg}`) }
console.log('\nTailwind 4 spacing: named steps declared, other quarter steps judged (issue #598)')

const tmps = []
const TW = ['tailwind', 'config', 'js'].join('.')
const TW4_CSS = '@import "tailwindcss";\n'
function project({ engine = 'learned', tw = 4, files = {}, learn }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-598-'))
  tmps.push(root)
  const all = {
    ...(tw === 4 ? { 'app/app.css': TW4_CSS } : { [TW]: 'module.exports = { content: [], theme: { extend: {} } }\n' }),
    'ds-lint.config.json': JSON.stringify(pre658({ engine, includePaths: ['app'], tokenSources: [tw === 4 ? 'app/app.css' : TW], ...(learn ? { learn } : {}) })),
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
    const line = (f) => `${f.rule} ${f.value.split(' → ')[0]}`
    return { r, out, errors: r.errors.filter((f) => f.rule !== 'ghost-tokens').map(line), all: [...r.errors, ...r.warnings].filter((f) => f.rule !== 'ghost-tokens').map(line) }
  } finally { console.log = log; console.error = err; process.stderr.write = write }
}
const screen = (classes) => `export const A = () => <div className="${classes}">x</div>\n`

const ARB = ['p-[13px]', 'mt-[7px]', 'gap-[22px]', 'p-[0.8125rem]']
const QUARTER = ['p-3.25', 'px-5.5', 'pl-9.5']
const NAMED = ['gap-1.5', 'px-3.5', 'p-0.5', 'p-13', 'py-18', 'mt-0.25']
const nearMiss = (list, cls) => list.some((f) => f.startsWith(`off-system-near-miss ${cls}`))

// ── arb / quarter / named ────────────────────────────────────────────────────────────────────
{
  const files = { 'app/A.tsx': screen([...ARB, ...QUARTER, ...NAMED].join(' ')) }
  const tw4 = await lint(project({ files }))
  const tw3 = await lint(project({ tw: 3, files }))
  for (const c of ARB) {
    expect(nearMiss(tw4.errors, c), `[arb] Tailwind 4: ${c} is an off-system-near-miss error`, tw4.all.join('\n'))
    expect(nearMiss(tw3.errors, c), `[arb] Tailwind 3: ${c} is the same error`, tw3.all.join('\n'))
  }
  expect(tw4.r.errors.find((f) => f.value.startsWith('p-[13px]'))?.nearMatch === 'did you mean 12px? 1px from the declared value 12px', '[arb] p-[13px] names the named step 12px', JSON.stringify(tw4.r.errors[0]))
  for (const c of QUARTER) expect(nearMiss(tw4.errors, c), `[quarter] Tailwind 4: ${c} is an off-system-near-miss error`, tw4.all.join('\n'))
  for (const c of NAMED) expect(!tw4.all.some((f) => f.includes(` ${c} `) || f.endsWith(` ${c}`)), `[named] Tailwind 4: ${c} is declared, no finding`, tw4.all.join('\n'))
  expect(tw4.errors.length === ARB.length + QUARTER.length && tw4.all.length === tw4.errors.length, `[named] Tailwind 4: only the ${ARB.length + QUARTER.length} judged classes are findings`, tw4.all.join('\n'))
}

// ── convention ───────────────────────────────────────────────────────────────────────────────
{
  // 38px (`pl-9.5`) 3 times in 2 files; 13.5px (not a Tailwind step) the same; the small-repo floor off
  const files = {
    'app/A.tsx': screen('pl-9.5 pl-9.5 p-[13.5px] p-[13.5px] px-5.5'),
    'app/B.tsx': screen('pl-9.5 p-[13.5px]'),
  }
  const learn = { smallRepoFiles: 0, smallRepoUses: 0 }
  const tw4 = await lint(project({ files, learn }))
  expect(!tw4.all.some((f) => /pl-9\.5/.test(f)), '[convention] Tailwind 4: pl-9.5 used 3 times in 2 files is a convention (legal), though 2px from 36px', tw4.all.join('\n'))
  expect(tw4.all.filter((f) => f.startsWith('off-system-near-miss p-[13.5px]')).length === 3, '[convention] Tailwind 4: 13.5px, not a Tailwind step, stays a near miss (declared outranks usage)', tw4.all.join('\n'))
  expect(nearMiss(tw4.errors, 'px-5.5'), '[convention] Tailwind 4: px-5.5, used once, is still a near miss', tw4.all.join('\n'))
  expect(/learned system: .*convention/.test(tw4.out), '[convention] the tier line is printed', tw4.out)
  const tw3 = await lint(project({ tw: 3, files, learn }))
  expect(tw3.errors.filter((f) => f.startsWith('off-system-near-miss pl-9.5')).length === 3, '[convention] Tailwind 3: the same pl-9.5 stays a near miss (no such step there)', tw3.all.join('\n'))
}

// ── allow ────────────────────────────────────────────────────────────────────────────────────
{
  const root = project({ files: { 'app/A.tsx': screen('p-3.25 px-5.5') } })
  const bin = new URL('../bin/dna.mjs', import.meta.url).pathname
  const start = spawnSync(process.execPath, [bin, 'start', '--yes'], { cwd: root, encoding: 'utf8' })
  const allow = spawnSync(process.execPath, [bin, 'allow', 'spacing', '13', '--why', 'a deliberate 13px inset'], { cwd: root, encoding: 'utf8' })
  expect(start.status === 0 && allow.status === 0, '[allow] dna start and dna allow spacing 13 succeed', `${start.stderr}\n${allow.stdout}\n${allow.stderr}`)
  const after = await lint(root)
  expect(!after.all.some((f) => /p-3\.25/.test(f)) && nearMiss(after.errors, 'px-5.5'), '[allow] p-3.25 is legal once 13px is adopted; px-5.5 still a near miss', after.all.join('\n'))
}

// ── gaming ───────────────────────────────────────────────────────────────────────────────────
// Reviewer (#598): an agent cannot make its own arbitrary px legal by repeating it. A diff (or
// hook) run judges with the RECORDED counts (`.dna/usage.json`), so a permitted length the change
// uses N times in M files is still a near miss. Only an --audit counts the change's own uses (as for
// every convention): there a whole px (every one is a Tailwind 4 quarter step, `p-[21px]` = `p-5.25`)
// used N times in M files is a convention, but a fractional px (no Tailwind step) never becomes one.
{
  const learn = { smallRepoFiles: 0, smallRepoUses: 0 }
  const root = project({ files: { 'app/Base.tsx': screen('p-4 gap-2 px-6 mt-8') }, learn })
  const g = (...a) => spawnSync('git', a, { cwd: root, encoding: 'utf8' })
  const bin = new URL('../bin/dna.mjs', import.meta.url).pathname
  const start = spawnSync(process.execPath, [bin, 'start', '--yes'], { cwd: root, encoding: 'utf8' })
  g('init', '-q'); g('add', '-A'); g('-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-qm', 'base')
  expect(start.status === 0 && fs.existsSync(path.join(root, '.dna', 'usage.json')), '[gaming] dna start records the usage counts', start.stderr)
  // the agent's change: each length three times, in each of three new files
  const AGENT = ['p-[22px]', 'gap-[13px]', 'mt-[1.375rem]', 'px-5.5', 'p-[21px]', 'p-[13.5px]']
  for (let i = 0; i < 3; i++) fs.writeFileSync(path.join(root, `app/Agent${i}.tsx`), screen(AGENT.join(' ')))
  const log = console.log, err = console.error
  console.log = () => {}; console.error = () => {}
  let diff, audit
  try { diff = await runLint({ root, base: 'HEAD' }); audit = await runLint({ root, audit: true }) } finally { console.log = log; console.error = err }
  const errs = (r) => r.errors.filter((f) => f.rule === 'off-system-near-miss').map((f) => f.value.split(' → ')[0])
  const shown = (r) => JSON.stringify([...r.errors, ...r.warnings].map((f) => `${f.rule} ${f.value}`))
  for (const c of AGENT) expect(errs(diff).filter((v) => v.startsWith(c)).length === 3, `[gaming] a diff run: ${c}, repeated 3x in 3 files by the change, is still 3 off-system-near-miss errors`, shown(diff))
  expect(diff.learnedSystem?.counts === '.dna/usage.json', '[gaming] the diff run judged with the recorded counts', JSON.stringify(diff.learnedSystem))
  expect(errs(audit).filter((v) => v.startsWith('p-[13.5px]')).length === 3 && errs(audit).length === 3, '[gaming] an --audit that counts the change: p-[13.5px] (no Tailwind step) stays a near miss; the whole px are conventions', shown(audit))
}

// ── model ────────────────────────────────────────────────────────────────────────────────────
{
  const r4 = project({})
  const m4 = await buildModel(loadConfig(r4), r4)
  const sp = m4.declaredValues.get('spacing')
  const pm = m4.permittedValues?.get('spacing')
  expect(['px', '0', '0.5', '1.5', '3.5', '13', '18', '96'].every((n) => sp.has(n)), '[model] declared: Tailwind 3 names and whole numbers', [...sp.keys()].join(' '))
  expect(!['0.25', '0.75', '3.25', '4.5', '9.5', '95.75'].some((n) => sp.has(n)), '[model] declared: no unnamed quarter step')
  expect(pm?.get('3.25')?.px === 13 && pm.get('3.25').source === 'tailwind-default' && pm.has('9.5') && !pm.has('3.5') && !pm.has('13') && pm.size === 96 * 4 + 1 - 97 - 4, '[model] permittedValues: every other quarter step, by name, with its px', JSON.stringify({ size: pm?.size, q: pm?.get('3.25') }))
  const r3 = project({ tw: 3 })
  const m3 = await buildModel(loadConfig(r3), r3)
  expect(m3.permittedValues?.get('spacing')?.size === 0 && !m3.declaredValues.get('spacing').has('13'), '[model] Tailwind 3: nothing permitted, its names only')
  const ro = project({ engine: 'old' })
  const mo = await buildModel(loadConfig(ro), ro)
  expect(!('permittedValues' in mo) && !('declaredValues' in mo), '[model] the old engine\'s model has neither')
}

// ── old ──────────────────────────────────────────────────────────────────────────────────────
{
  const old = await lint(project({ engine: 'old', files: { 'app/A.tsx': screen([...ARB, ...QUARTER, 'gap-1.5', 'p-13'].join(' ')) } }))
  const want = ['arbitrary-values p-[13px]', 'arbitrary-values mt-[7px]', 'arbitrary-values gap-[22px]', 'arbitrary-values p-[0.8125rem]', 'off-grid-spacing p-3.25 (13px)', 'off-grid-spacing px-5.5 (22px)', 'off-grid-spacing pl-9.5 (38px)', 'off-grid-spacing gap-1.5 (6px)']
  expect(JSON.stringify(old.all) === JSON.stringify(want), '[old] Tailwind 4 on the old engine: the findings it always gave', old.all.join('\n'))
}

for (const t of tmps) fs.rmSync(t, { recursive: true, force: true })
if (failures) { console.log(`\n${failures} failure(s)`); process.exit(1) }
console.log('\nall tw4-spacing-steps checks passed')
