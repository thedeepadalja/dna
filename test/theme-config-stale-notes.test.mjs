#!/usr/bin/env node
/**
 * Issue #261 (item 5) — the review notes `dna start --force` writes while a theme config
 * cannot be loaded.
 *
 * #253 keeps what only the theme can declare: a type step the run could not re-derive is
 * carried, and an adopted entry keeps the "not seen by the static scan" state the previous
 * run recorded (the theme is half of what answers "still observed"). Two notes were left
 * saying something this run did not find:
 *
 *   1. a carried step kept `# seen once — REVIEW: …` in the present tense, beside a
 *      sibling that correctly read `# seen 2× (prior scan)`;
 *   2. an adopted entry's note — present or absent — is the previous run's, and nothing
 *      said so.
 *
 * Decision. (1) is made accurate in the file: `seen once (prior scan) — REVIEW: …`. A step
 * is only ever carried when the scan stopped reproducing it, so that file is already
 * changing. (2) conflicts with #253's guarantee — a failing run that changes nothing else
 * leaves identity.yaml byte-identical — so the file keeps the note and the OUTPUT names the
 * entries (`⚠ notes not re-evaluated: …`, `notesNotReevaluated`).
 *
 * Covers:
 *   A. the carried `seen once` step is marked, counted in the diff's bookkeeping line,
 *      still recognised as a generated note (a second failing run is byte-identical, a
 *      later scan that sees the size replaces it, a loading config removes the step);
 *   B. adopted entries: the file is byte-identical, each is named on a ⚠ line with whether
 *      its note is present, and carried in the draft / `dna_start_preview` / `runStart`;
 *   C. an adopted entry the scan DID see is not listed, and its note is re-evaluated;
 *   D. the #253 guarantee: only the config breaks → identity.yaml byte-identical;
 *   E. a config that loads: no such line, no such key, and `seen once` is never marked.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { computeIdentity, runStart, isGeneratedAnnotation } from '../core/index.mjs'
import { startToolGroup } from '../mcp/tools/start-tools.mjs'

const DNA_BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'dna.mjs')
let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
console.log('\ntheme-config-stale-notes (issue #261) — with the theme config unread, no note claims a finding the run did not make')

// declares spacing and colours but no fontSize: the type scale comes from the usage scan
const THEME = `export default { theme: { extend: { spacing: { gutter: '12px', wide: '28px' }, colors: { brand: '#123456' } } } }\n`
const BROKEN = `import plugin from 'not-installed-plugin'\n` + THEME
const CSS_BEFORE = ':root { --ink: #111111; }\n.a { color: var(--ink); font-size: 16px; padding: 12px; }\n.b { font-size: 20px; }\n.c { font-size: 20px; }\n'
const CSS_AFTER = ':root { --ink: #111111; }\n.a { color: var(--ink); padding: 12px; }\n.z { font-size: 13px; }\n'

function mktmp(name, css = CSS_BEFORE) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `dna-stalenotes-${name}-`)))
  fs.mkdirSync(path.join(tmp, 'styles'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'styles', 'app.css'), css)
  fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), JSON.stringify({ includePaths: ['styles'], tokenSources: ['styles/app.css', 'tailwind.config.*'] }))
  fs.writeFileSync(path.join(tmp, 'tailwind.config.mjs'), THEME)
  return tmp
}
const dna = (tmp, args) => {
  const r = spawnSync(process.execPath, [DNA_BIN, ...args], { cwd: tmp, encoding: 'utf8' })
  return { out: r.stdout, err: r.stderr, code: r.status }
}
const identity = (tmp) => fs.readFileSync(path.join(tmp, '.dna/identity.yaml'), 'utf8')
const lineOf = (tmp, key) => identity(tmp).split('\n').find((l) => l.trim().startsWith(`${key}:`)) ?? ''
async function quiet(fn) {
  const o = console.log, e = console.error
  console.log = () => {}; console.error = () => {}
  try { return await fn() } finally { console.log = o; console.error = e }
}
const ONCE = 'seen once — REVIEW: delete if outlier, keep if real step'
const ONCE_PRIOR = 'seen once (prior scan) — REVIEW: delete if outlier, keep if real step'
const NOT_SEEN = 'adopted; not seen by the static scan (may be used from data or dynamically) — delete only if obsolete'

/** A project with a usage-scanned type scale (16 once, 20 twice) and two adopted entries:
 *  type `hero` 44px (in no source: noted "not seen") and spacing `wide` 28px (which only
 *  the theme declares: observed, no note). */
function prepared(name) {
  const tmp = mktmp(name)
  dna(tmp, ['start'])
  dna(tmp, ['allow', '--everywhere', 'type', '44', '--as', 'hero', '--why', 'from the design file'])
  dna(tmp, ['allow', '--everywhere', 'spacing', '28', '--as', 'wide', '--why', 'the theme\'s wide step'])
  dna(tmp, ['start', '--force'])
  return tmp
}

// ── A + B. the scan stops reproducing two steps while the config is broken ────────
{
  const tmp = prepared('main')
  expect(lineOf(tmp, 'step-16').endsWith(`# ${ONCE}`) && lineOf(tmp, 'step-20').endsWith('# seen 2×'), `[setup] the usage scan wrote step-16 (seen once) and step-20 (seen 2×)`)
  expect(lineOf(tmp, 'hero').endsWith(`# ${NOT_SEEN}`) && !lineOf(tmp, 'wide').includes('#'), '[setup] adopted hero carries the "not seen" note; adopted wide (declared by the theme) carries none')
  const heroBefore = lineOf(tmp, 'hero'), wideBefore = lineOf(tmp, 'wide')

  fs.writeFileSync(path.join(tmp, 'tailwind.config.mjs'), BROKEN)
  fs.writeFileSync(path.join(tmp, 'styles', 'app.css'), CSS_AFTER)
  const { out, code } = dna(tmp, ['start', '--force'])
  expect(code === 0 && /⚠ carried forward, not re-verified: 2 scales\.type steps \(step-16, step-20\)/.test(out), `[carried] step-16 and step-20 are carried (the scan no longer sees them; the unread config may declare them)`)
  expect(lineOf(tmp, 'step-16').endsWith(`# ${ONCE_PRIOR}`), `[carried] the carried step's note says which scan saw it once (got: ${lineOf(tmp, 'step-16').split('#')[1]?.trim()})`)
  expect(lineOf(tmp, 'step-20').endsWith('# seen 2× (prior scan)'), '[carried] ...the same mark its sibling\'s count gets')
  expect(lineOf(tmp, 'step-13').endsWith(`# ${ONCE}`), '[carried] a step this run DID see once keeps the unmarked note')
  expect(/also rewritten, not an entry change: 2 review counts marked as carried forward from the prior scan/.test(out), `[carried] both marks are accounted for under the diff (got: ${out.split('\n').find((l) => l.includes('also rewritten'))?.trim()})`)
  expect(isGeneratedAnnotation(ONCE_PRIOR, { rule: 'scales.type.step-16' }), '[carried] the marked note is still one of the tool\'s own (not promoted to a hand-written note)')

  // adopted entries: the file keeps them, the output names them
  expect(lineOf(tmp, 'hero') === heroBefore && lineOf(tmp, 'wide') === wideBefore, '[adopted] both adopted lines are byte-identical in the file')
  const noteLine = out.split('\n').find((l) => l.includes('notes not re-evaluated')) ?? ''
  expect(/^ {2}⚠ notes not re-evaluated: 2 adopted entries this run's scan did not see — scales\.type\.hero \(44px\) keeps the note "adopted; not seen by the static scan"; scales\.spacingScaleAdopted\.wide \(28px\) stays without it\. /.test(noteLine), `[adopted] a ⚠ line names each entry and whether its note is there (got: ${noteLine.trim().slice(0, 220)})`)
  expect(/partly answered by tailwind\.config\.mjs, which could not be loaded, so those are the previous run's finding, left exactly as recorded — not this run's\./.test(noteLine), '[adopted] ...and says whose finding the notes are')
  expect(out.indexOf('notes not re-evaluated') > out.indexOf('carried forward, not re-verified:'), '[adopted] printed with the carried entries, under the diff')

  const draft = await quiet(() => computeIdentity({ root: tmp, force: true }))
  const want = JSON.stringify([
    { rule: 'scales.type.hero', axis: 'type', name: 'hero', value: 44, note: 'present' },
    { rule: 'scales.spacingScaleAdopted.wide', axis: 'spacing', name: 'wide', value: 28, note: 'absent' },
  ])
  expect(JSON.stringify(draft.notesNotReevaluated) === want && JSON.stringify(draft.structured.notesNotReevaluated) === want, `[adopted] the draft and its structured view carry notesNotReevaluated, one record per entry (got ${JSON.stringify(draft.notesNotReevaluated)})`)
  const tools = {}
  startToolGroup.register({ tool: (name, _d, _s, handler) => { tools[name] = handler } }, async () => ({ root: tmp }))
  const preview = JSON.parse((await quiet(() => tools.dna_start_preview({ cwd: tmp, force: true }))).content[0].text)
  expect(JSON.stringify(preview.notesNotReevaluated) === want, `[adopted] MCP dna_start_preview carries it (got ${JSON.stringify(preview.notesNotReevaluated)})`)

  // a second failing run: nothing left to mark, the file does not move
  const before = identity(tmp)
  const again = dna(tmp, ['start', '--force'])
  expect(identity(tmp) === before, '[carried] a second failing run is byte-identical — the mark does not accumulate')
  expect(/notes not re-evaluated: 2 adopted entries/.test(again.out) && /identity unchanged/.test(again.out), '[adopted] ...and still names the adopted entries, under "identity unchanged"')
  const result = await quiet(() => runStart({ root: tmp, force: true }))
  expect(JSON.stringify(result.notesNotReevaluated) === want, '[adopted] runStart\'s result object carries it too')

  // the scan sees 16px again (config still broken): this run's note replaces the marked one
  fs.appendFileSync(path.join(tmp, 'styles', 'app.css'), '.q { font-size: 16px; }\n')
  dna(tmp, ['start', '--force'])
  expect(lineOf(tmp, 'step-16').endsWith(`# ${ONCE}`), `[carried] once the scan sees the size again the note is this run's (got: ${lineOf(tmp, 'step-16').split('#')[1]?.trim()})`)

  // the config loads again: the stale step goes, as on any run, and nothing is flagged
  fs.writeFileSync(path.join(tmp, 'tailwind.config.mjs'), THEME)
  const ok = dna(tmp, ['start', '--force'])
  expect(!/step-20/.test(identity(tmp)) && !/notes not re-evaluated|carried forward/.test(ok.out), '[carried] with the config loading the unused step-20 is removed and no ⚠ line remains')
  expect(!lineOf(tmp, 'wide').includes('#') && lineOf(tmp, 'hero').endsWith(`# ${NOT_SEEN}`), '[adopted] ...and the adopted notes are re-evaluated for real: wide is observed (the theme declares 28px), hero is not')
}

// ── C. an adopted entry the scan DID see ─────────────────────────────────────────
{
  const tmp = prepared('seen')
  fs.writeFileSync(path.join(tmp, 'tailwind.config.mjs'), BROKEN)
  // 44px now appears in source: the scan can answer for hero on its own
  fs.appendFileSync(path.join(tmp, 'styles', 'app.css'), '.h { font-size: 44px; }\n')
  const { out } = dna(tmp, ['start', '--force'])
  expect(!lineOf(tmp, 'hero').includes('#'), `[seen] hero is seen by this run's scan, so its "not seen" note is removed — re-evaluated, not carried (got: ${lineOf(tmp, 'hero').trim()})`)
  const noteLine = out.split('\n').find((l) => l.includes('notes not re-evaluated')) ?? ''
  expect(/notes not re-evaluated: 1 adopted entry this run's scan did not see — scales\.spacingScaleAdopted\.wide \(28px\) stays without it\. Whether it is still declared/.test(noteLine) && !/hero/.test(noteLine), `[seen] only the entry the scan could not answer for is listed (got: ${noteLine.trim().slice(0, 200)})`)
}

// ── D. #253's guarantee: only the config breaks ──────────────────────────────────
{
  const tmp = prepared('identical')
  const before = identity(tmp)
  fs.writeFileSync(path.join(tmp, 'tailwind.config.mjs'), BROKEN)
  const { out } = dna(tmp, ['start', '--force'])
  expect(identity(tmp) === before, '[identical] nothing but the config changed: identity.yaml is byte-identical')
  expect(lineOf(tmp, 'step-16').endsWith(`# ${ONCE}`) && lineOf(tmp, 'step-20').endsWith('# seen 2×'), '[identical] the usage scan still sees both steps, so their notes are this run\'s and unmarked')
  expect(/notes not re-evaluated: 2 adopted entries/.test(out), '[identical] the adopted entries are still named in the output')
}

// ── E. a config that loads ───────────────────────────────────────────────────────
{
  const tmp = prepared('loads')
  const before = identity(tmp)
  const { out } = dna(tmp, ['start', '--force'])
  expect(identity(tmp) === before && !/notes not re-evaluated|prior scan/.test(out + identity(tmp)), '[loads] no ⚠ line, no mark, file unchanged')
  const draft = await quiet(() => computeIdentity({ root: tmp, force: true }))
  expect(!('notesNotReevaluated' in draft) && !('notesNotReevaluated' in draft.structured), '[loads] no notesNotReevaluated key anywhere')
}
{
  // The one other way a step has no count of its own: a LOADED theme now declares a step
  // the usage scan used to supply. That is not a carried step, and this change must not
  // reach it — a project whose config loads gets byte-for-byte what it got before #261.
  const tmp = prepared('loads-theme-step')
  fs.writeFileSync(path.join(tmp, 'tailwind.config.mjs'), `export default { theme: { extend: { fontSize: { 'step-16': '16px', 'step-20': '20px' }, spacing: { gutter: '12px', wide: '28px' } } } }\n`)
  const { out } = dna(tmp, ['start', '--force'])
  expect(lineOf(tmp, 'step-16').endsWith(`# ${ONCE}`) && !/notes not re-evaluated|carried forward, not re-verified/.test(out), `[loads] a theme-declared step that kept a usage note is not a carried step: "seen once" is left exactly as before (got: ${lineOf(tmp, 'step-16').split('#')[1]?.trim()})`)
}

if (failures) { console.log(`\n✗ theme-config-stale-notes: ${failures} check(s) failed`); process.exit(1) }
console.log('\n✓ theme-config-stale-notes: all checks passed')
