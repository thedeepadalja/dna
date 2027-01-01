#!/usr/bin/env node
/**
 * Issue #617 (ADR-0006 §2, founder-approved 2026-11-14) — a length axis the project declares with
 * fewer than 3 distinct steps (`SPARSE_AXIS_STEPS`) keeps those steps legal, but none is ever a
 * "did you mean" target: usage decides around them as it did before they were declared. Learned
 * engine only; framework defaults are neither counted nor affected.
 *
 *   [two]       two declared font sizes (BookStack's `$fs-s`/`$fs-m` shape): 12px and 14px stay
 *               legal; 13px is no "did you mean 12px" (an `unusual-value` warning), and the 16px
 *               body text the project uses everywhere is a convention, not "probably 14px". One
 *               ℹ line names the axis and its steps; `learnedSystem.sparseAxes` holds them
 *   [three]     three declared steps: every one is a target again (13px → "did you mean 12px")
 *   [radius]    the rule is per axis: one declared radius is no target, while a 3-step spacing
 *               scale in the same file still is
 *   [defaults]  a framework's default scale is never counted nor marked: Tailwind's `text-[13px]`
 *               is still a near miss of its default 12px, and a default at the same px as a sparse
 *               project step keeps that px a target
 *   [allow]     `dna allow type 16` adopts 16px without counting toward the axis: 12px/14px stay
 *               sparse (13px still no near miss), and 15px is a near miss of the adopted 16px, as
 *               an adopted value always was
 *   [gaming]    a change that deletes a declared step (3 → 2) to escape a near miss does not make
 *               its value legal: a diff run judges with the recorded counts, so the change's own
 *               13px uses are still findings; and (#618) a change that removes declared steps is
 *               judged against the base's declared axis, so they stay near-miss errors and the
 *               diff run exits 1, as the control does.
 *               An --audit that counts the change's own uses is the boundary every convention
 *               has (#598)
 *   [old]       the old engine is unchanged
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { runLint } from '../core/index.mjs'
import { NEAR_MISS } from '../core/judge.mjs'
import { declaredSystem, SPARSE_AXIS_STEPS } from '../core/system-declared.mjs'
import { learnedTiers } from '../core/learn-tiers.mjs'
import { TAILWIND_DEFAULT } from '../core/source-tailwind-defaults.mjs'

let failures = 0
const expect = (cond, msg, detail) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`); if (detail) console.log(`      ${String(detail).split('\n').join('\n      ')}`) } else console.log(`  ✓ ${msg}`) }
console.log('\nSparse declared axis: fewer than 3 declared steps are never a "did you mean" target (issue #617)')

const tmps = []
const J = JSON.stringify
const CONFIG = ['ds-lint', 'config', 'json'].join('.')
const BIN = new URL('../bin/dna.mjs', import.meta.url).pathname
const w = (root, f, c) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), c) }
function project(files, config = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-617-'))
  tmps.push(root)
  for (const [f, c] of Object.entries(files)) w(root, f, c)
  w(root, CONFIG, JSON.stringify({ engine: 'learned', includePaths: ['sass'], tokenSources: [], ...config }))
  return root
}
async function lint(opts) {
  const log = console.log, err = console.error, write = process.stderr.write
  const out = []
  console.log = (...a) => out.push(a.join(' ')); console.error = (...a) => out.push(a.join(' '))
  process.stderr.write = (c) => { out.push(String(c)); return true }
  try { const r = await runLint(opts); r.printed = out.join('\n'); return r } finally { console.log = log; console.error = err; process.stderr.write = write }
}
const all = (r) => [...r.errors, ...r.warnings]
const at = (r, file) => all(r).filter((f) => f.file === file)
const shown = (r) => all(r).map((f) => `${f.file}:${f.line} ${f.rule} ${f.value}${f.nearMatch ? ` (${f.nearMatch})` : ''}`).join('\n')

// twelve style files and over 50 uses (a convention tier: K=10, U=50): 12px and 16px twice in
// each, 20px in four
const parts = {}
for (let i = 0; i < 12; i++) parts[`sass/_part${i}.scss`] = `.p${i} { font-size: 12px; }\n.q${i} { font-size: 16px; }\n${i < 4 ? `.r${i} { font-size: 20px; }\n` : ''}.s${i} { font-size: 16px; }\n.t${i} { font-size: 12px; }\n`
parts['sass/_odd.scss'] = '.o { font-size: 13px; }\n'
const TWO = '$fs-s: 12px;\n$fs-m: 14px;\n'
const THREE = `${TWO}$fs-l: 20px;\n`

// ── [two] / [three] ──────────────────────────────────────────────────────────────────────────
{
  expect(SPARSE_AXIS_STEPS === 3, '[two] the threshold is 3 distinct steps')
  const two = await lint({ root: project({ 'sass/_vars.scss': TWO, ...parts }), audit: true })
  const odd = at(two, 'sass/_odd.scss')
  expect(odd.length === 1 && odd[0].rule === 'unusual-value' && !odd[0].nearMatch, '[two] 13px is no "did you mean 12px": an unusual-value warning, as before the declaration', shown(two))
  expect(!all(two).some((f) => f.rule === NEAR_MISS), '[two] no near miss at all', shown(two))
  expect(!all(two).some((f) => /\b(16|20)px\b/.test(String(f.value))) && two.learnedSystem?.conventionTier === true, '[two] the 16px body text (24 uses) and 20px are conventions by usage: not "probably 14px"', shown(two))
  expect(!all(two).some((f) => /\b1[24]px\b/.test(String(f.value))), '[two] 12px and 14px stay declared: no finding', shown(two))
  expect(J(two.learnedSystem?.sparseAxes) === J({ fontSize: [12, 14] }), '[two] learnedSystem.sparseAxes names the axis and its steps', J(two.learnedSystem?.sparseAxes))
  expect(/ℹ font size: the project declares only 2 steps \(12px, 14px\) — legal, but too few to say what a near value meant: never a "did you mean" target; usage decides around them \(learned engine\)/.test(two.printed), '[two] an ℹ line names the sparse axis', two.printed)

  const three = await lint({ root: project({ 'sass/_vars.scss': THREE, ...parts }), audit: true })
  const odd3 = at(three, 'sass/_odd.scss')
  expect(odd3.length === 1 && odd3[0].rule === NEAR_MISS && odd3[0].nearMatch === 'did you mean 12px? 1px from the declared value 12px', '[three] with 3 declared steps, 13px is "did you mean 12px" again', shown(three))
  expect(all(three).filter((f) => f.rule === NEAR_MISS && /16px/.test(String(f.value))).length === 24, '[three] and the 16px uses are near misses of the declared 14px (declared outranks usage)', shown(three))
  expect(three.learnedSystem?.sparseAxes === undefined && !/the project declares only/.test(three.printed), '[three] no sparse axis is named', J(three.learnedSystem?.sparseAxes))
}

// ── [radius] one axis sparse, another not ───────────────────────────────────────────────────
{
  const files = { 'sass/_vars.scss': '$radius-sm: 4px;\n$spacing-s: 8px;\n$spacing-m: 16px;\n$spacing-l: 24px;\n' }
  for (let i = 0; i < 12; i++) files[`sass/_p${i}.scss`] = `.p${i} { padding: 8px; margin: 16px; gap: 24px; border-radius: 4px; }\n`
  files['sass/_x.scss'] = '.x { border-radius: 5px; padding: 7px; }\n'
  const r = await lint({ root: project(files), audit: true })
  const x = at(r, 'sass/_x.scss')
  expect(!x.some((f) => f.rule === NEAR_MISS && /5px/.test(String(f.value))), '[radius] one declared radius (4px) is no target: 5px is not "did you mean 4px"', shown(r))
  expect(x.some((f) => f.rule === NEAR_MISS && /7px/.test(String(f.value)) && /did you mean 8px/.test(f.nearMatch ?? '')), '[radius] the 3-step spacing scale still is: 7px is "did you mean 8px"', shown(r))
  expect(J(r.learnedSystem?.sparseAxes) === J({ radius: [4] }), '[radius] only the radius axis is sparse', J(r.learnedSystem?.sparseAxes))
}

// ── [defaults] ───────────────────────────────────────────────────────────────────────────────
{
  const TW = ['tailwind', 'config', 'js'].join('.')
  const root = project({ [TW]: 'module.exports = { content: [], theme: { extend: {} } }\n', 'app/A.tsx': 'export const A = () => <div className="text-[13px] rounded-[5px]">x</div>\n' }, { includePaths: ['app'], tokenSources: [TW] })
  const r = await lint({ root, audit: true })
  expect(r.errors.some((f) => f.rule === NEAR_MISS && /text-\[13px\]/.test(f.value)), '[defaults] Tailwind\'s default type scale is untouched: text-[13px] is still a near miss', shown(r))
  expect(r.learnedSystem?.sparseAxes === undefined, '[defaults] framework defaults are never counted as a sparse axis', J(r.learnedSystem?.sparseAxes))

  // plain data: a default at the same px as a sparse project step keeps that px a target
  const ds = declaredSystem({ declaredValues: new Map([['fontSize', new Map([['sm', { px: 14, source: TAILWIND_DEFAULT }]])]]), styleVariables: { declared: [{ kind: 'fontSize', px: 14 }, { kind: 'fontSize', px: 18 }] } }, {})
  expect(J(ds.sparse) === J({ fontSize: [14, 18] }) && ds.fontSize.filter((d) => d.sparse).length === 2 && !ds.fontSize.find((d) => d.origin === 'default').sparse, '[defaults] the project\'s own steps are marked sparse, the default is not', J(ds.fontSize))
  const t = learnedTiers(null, ds, {})
  expect(t.verdictOf('fontSize', '13px').near?.value === '14px', '[defaults] 13px still names 14px: the default declares it too', J(t.verdictOf('fontSize', '13px')))
  expect(!t.verdictOf('fontSize', '17px').near, '[defaults] 17px names nothing: 18px is only a sparse project step', J(t.verdictOf('fontSize', '17px')))
  expect(t.verdictOf('fontSize', '18px').tier === 'declared', '[defaults] a sparse step is still declared', J(t.verdictOf('fontSize', '18px')))
  const zero = declaredSystem({ styleVariables: { declared: [{ kind: 'spacing', px: 0 }, { kind: 'spacing', px: 8 }, { kind: 'spacing', px: 16 }, { kind: 'spacing', px: -16 }] } }, {})
  expect(J(zero.sparse) === J({ spacing: [8, 16] }), '[defaults] distinct steps: zero is not one, and a negative spacing is its length', J(zero.sparse))
}

// ── [allow] ──────────────────────────────────────────────────────────────────────────────────
{
  const root = project({ 'sass/_vars.scss': TWO, ...parts, 'sass/_fifteen.scss': '.f { font-size: 15px; }\n' })
  const st = spawnSync(process.execPath, [BIN, 'start', '--yes'], { cwd: root, encoding: 'utf8' })
  expect(st.status === 0, '[allow] dna start', st.stderr)
  const allow = spawnSync(process.execPath, [BIN, 'allow', '--everywhere', 'type', '16', '--why', 'body text'], { cwd: root, encoding: 'utf8' })
  expect(allow.status === 0, '[allow] dna allow type 16 adopts 16px', allow.stderr + allow.stdout)
  const r = await lint({ root, audit: true })
  expect(J(r.learnedSystem?.sparseAxes) === J({ fontSize: [12, 14] }), '[allow] an adopted value does not count toward the axis: 12px and 14px stay sparse', J(r.learnedSystem?.sparseAxes))
  expect(!at(r, 'sass/_odd.scss').some((f) => f.rule === NEAR_MISS), '[allow] so 13px is still no "did you mean 12px"', shown(r))
  const f15 = at(r, 'sass/_fifteen.scss')
  expect(f15.length === 1 && f15[0].rule === NEAR_MISS && /did you mean 16px\? 1px from the declared value 16px/.test(f15[0].nearMatch ?? ''), '[allow] 15px is a near miss of the adopted 16px, as an adopted value always was', shown(r))
}

// ── [gaming] ─────────────────────────────────────────────────────────────────────────────────
{
  const git = (root, ...args) => spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { cwd: root, encoding: 'utf8' })
  const agent = {}
  for (let i = 0; i < 3; i++) agent[`sass/_agent${i}.scss`] = '.a { font-size: 13px; }\n.b { font-size: 13px; }\n.c { font-size: 13px; }\n'
  const run = async (change) => {
    const root = project({ 'sass/_vars.scss': THREE, ...parts })
    git(root, 'init', '-q', '-b', 'main')
    const st = spawnSync(process.execPath, [BIN, 'start', '--yes'], { cwd: root, encoding: 'utf8' })
    git(root, 'add', '-A'); git(root, 'commit', '-qm', 'base')
    for (const [f, c] of Object.entries(change)) w(root, f, c)
    return { st, root, diff: await lint({ root, base: 'HEAD' }), audit: await lint({ root, audit: true }) }
  }
  const control = await run(agent)
  expect(control.st.status === 0 && fs.existsSync(path.join(control.root, '.dna', 'usage.json')), '[gaming] dna start records the usage counts', control.st.stderr)
  const agentFindings = (r) => all(r).filter((f) => /^sass\/_agent/.test(f.file))
  expect(agentFindings(control.diff).length === 9 && agentFindings(control.diff).every((f) => f.rule === NEAR_MISS), '[gaming] control: the agent\'s 13px (3 uses in each of 3 files) is 9 near-miss errors', shown(control.diff))
  const gamed = await run({ ...agent, 'sass/_vars.scss': TWO })
  expect(gamed.diff.learnedSystem?.counts === '.dna/usage.json' && J(gamed.diff.learnedSystem?.sparseAxes) === J({ fontSize: [12, 14] }), '[gaming] deleting $fs-l makes the axis sparse in the diff run, which judges with the recorded counts', J(gamed.diff.learnedSystem))
  const g = agentFindings(gamed.diff)
  expect(g.length === 9 && g.every((f) => f.rule === NEAR_MISS && f.judgedAgainstBase?.removed?.length === 1), '[gaming] #618: the change\'s own 13px is judged against the base\'s declared axis (3 steps): 9 near-miss errors, each naming the step the change removes', shown(gamed.diff))
  expect(control.diff.code === 1 && gamed.diff.code === 1, '[gaming] #618: deleting a declared step does not turn the near misses into warnings: the diff run exits 1, as the control does', `control ${control.diff.code}, deleted step ${gamed.diff.code}`)
  expect(agentFindings(gamed.audit).length === 0, '[gaming] boundary: an --audit counting the change\'s own uses makes the repeated 13px a convention, as for any value with no target (#598)', shown(gamed.audit))
}

// ── [old] ────────────────────────────────────────────────────────────────────────────────────
{
  const r = await lint({ root: project({ 'sass/_vars.scss': TWO, ...parts }, { engine: 'old' }), audit: true })
  expect(r.learnedSystem === undefined && !/the project declares only/.test(r.printed), '[old] the old engine has no learned system and names no sparse axis', J(r.learnedSystem))
}

for (const t of tmps) fs.rmSync(t, { recursive: true, force: true })
if (failures) { console.log(`\n✗ ${failures} failure(s)`); process.exit(1) }
console.log('\n✓ sparse declared axis — legal, never a "did you mean" target; defaults and adoptions unaffected.')
