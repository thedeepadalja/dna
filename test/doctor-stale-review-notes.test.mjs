#!/usr/bin/env node
/**
 * Issue #413 — after an upgrade the identity's `# … REVIEW` notes still follow the old rule
 * until `dna start --force`, while `dna doctor`, `dna check`'s count and MCP use the current
 * one, and nothing said so. Now `dna doctor` (and `dna_doctor`) carries a `review-notes` line
 * when an entry carries REVIEW the rule would not give, or lacks the one it would give.
 *
 *   [fresh]   an identity written by this dna: no line (byte-identical doctor output)
 *   [axes]    the old rule's notes put back on every axis that carries REVIEW (spacingObserved,
 *             radius, type, fontSizeObserved, palette, families, fonts): doctor flags exactly
 *             the entries the next `dna start --force` names as `REVIEW note added/removed`
 *   [fixed]   after that --force the line is gone, and a second --force changes nothing
 *   [hand]    a hand-written note beside the generated one changes nothing
 *   [decided] a value seen only under ignores is not recorded (#692); an older entry for it with
 *             REVIEW is flagged, and --force removes it
 *   [mcp]     dna_doctor carries the same line; dna check is unchanged
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { runDoctor, formatDoctor } from '../core/index.mjs'
import { doctorToolGroup } from '../mcp/tools/doctor-tools.mjs'

const DNA_BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'dna.mjs')
let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
const J = (v) => JSON.stringify(v)
console.log('\ndoctor-stale-review-notes (issue #413) — doctor says when the identity\'s REVIEW notes follow another rule')

const tmps = []
const w = (root, rel, text) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), text) }
function project(name, files) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `dna-stale-review-${name}-`)))
  tmps.push(root)
  w(root, 'ds-lint.config.json', J({ includePaths: ['ui'], tokenSources: ['ui/tokens.css'] }))
  for (const [f, c] of Object.entries(files)) w(root, f, c)
  return root
}
const dna = (root, args) => {
  const r = spawnSync(process.execPath, [DNA_BIN, ...args], { cwd: root, encoding: 'utf8' })
  return { out: r.stdout + r.stderr, code: r.status }
}
const idPath = (root) => path.join(root, '.dna/identity.yaml')
const idText = (root) => fs.readFileSync(idPath(root), 'utf8')
const reviewLine = (result) => result.checks.find((c) => c.id === 'review-notes')
// the entry names `dna start --force` reports a REVIEW note change on (#411's `~` lines: added, removed, or replaced by a
// decision's reason), whole: a name keeps its dots (`spacing-4.8`). Doctor's names are compared the same whole, and its
// `rule` must be the axis block + that name.
const forceNamed = (out) => out.split('\n').filter((l) => /^ {6}~ \S+: (REVIEW note (added|removed)|no REVIEW → REVIEW|REVIEW → no REVIEW|REVIEW → decided|decided by a ds-lint-ignore → REVIEW)/.test(l)).map((l) => /^ {6}~ (\S+):/.exec(l)[1]).sort()
const doctorNamed = (line) => [...line.reviewNotesStale.extra, ...line.reviewNotesStale.missing].map((x) => x.name).sort()
const ruleIsPrefixPlusName = (line) => [...line.reviewNotesStale.extra, ...line.reviewNotesStale.missing].every((x) => x.rule.endsWith(`.${x.name}`) && /^(palette|fonts|families\.allowed|scales\.(type|radius|spacingObserved|fontSizeObserved|radiusIdioms))\.[^]+$/.test(x.rule))

// One project with an entry on every axis that carries a REVIEW note, some questioned and some not.
const FILES = {
  'ui/tokens.css': ':root{--ink:#111111;--font-sans: Inter, sans-serif}\n',
  'ui/a.css': [
    '.a{padding:13px;margin:13px;border-radius:5px;font-size:15px;color:#0c2b16;font-family:Roboto,sans-serif}',
    '.b{padding:13px;border-radius:5px;color:#0c2b16;font-family:Inter,sans-serif}',
    '.c{padding:13px;margin:16px;border-radius:5px;color:#0c2b16}',
    '.d{margin:20px;font-size:19px;border-radius:12px;padding:4.8px}',
    '.d2{margin:4.8px}',
    '.e{margin:20px;margin-top:20px;border-radius:12px;font-family:Roboto,sans-serif}',
    '',
  ].join('\n'),
  'ui/A.tsx': 'export const A = () => <div className="bg-slate-100 text-white bg-blue-200 p-[13px] p-[20px]" />\n',
}

// ── [fresh] ───────────────────────────────────────────────────────────────────────────────
const root = project('axes', FILES)
dna(root, ['start', '--yes'])
const fresh = await runDoctor({ root })
expect(!reviewLine(fresh), '[fresh] an identity written under the current rule has no review-notes line')
const freshText = formatDoctor(fresh)
expect(!/review-notes|REVIEW notes are stale/.test(freshText), '[fresh] and the text report does not mention it')

// ── [axes] the notes of "the old rule": every REVIEW note flipped ─────────────────────────
const lines = idText(root).split('\n')
const reviewed = lines.filter((l) => / — REVIEW: /.test(l))
const plainSeen = lines.filter((l) => /#\s*seen /.test(l) && !/ — REVIEW: /.test(l))
const axisOf = (l) => {
  const i = lines.indexOf(l)
  for (let k = i; k >= 0; k--) { const m = /^( {0,2})(palette|fonts|families|scales|spacing):|^ {2}(type|radius|spacingObserved|fontSizeObserved|radiusIdioms|allowed):/.exec(lines[k]); if (m && lines[k].search(/\S/) <= 2) return (m[3] ?? m[2]) }
  return null
}
const axesWithReview = new Set(reviewed.map(axisOf))
for (const a of ['palette', 'fonts', 'spacingObserved', 'radius', 'type', 'allowed']) expect(axesWithReview.has(a), `[axes] setup: the fresh identity carries a REVIEW note on ${a === 'allowed' ? 'families' : a} (has ${J([...axesWithReview])})`)
expect(plainSeen.length > 0, '[axes] setup: it also has counted entries without REVIEW')

// the old rule: REVIEW taken off every questioned entry, and put on every other counted observation
const old = lines.map((l) => {
  if (/ — REVIEW: /.test(l)) return l.replace(/ — REVIEW: [^·]*$/, '').replace(/ — REVIEW: .*?( {2,}|$)/, '$1')
  return l
})
let flipped = old.join('\n')
// put a REVIEW note on every plain counted step / radius / spacing / type entry (the old "seen once", "seen 3x" rules)
const addOn = []
flipped = flipped.split('\n').map((l) => {
  const m = /^(\s+)(\S+): \{.*\}\s+# (seen (?:once|\d+×))$/.exec(l)
  if (m && /^( {4}|\s{4})/.test(l) && !addOn.includes(m[2]) && /scales|\{ value: "?-?\d/.test(l)) { addOn.push(m[2]); return `${l} — REVIEW: delete if outlier, keep if real step` }
  return l
}).join('\n')
// the decimal-valued step lacks the REVIEW the rule gives it (its name has a dot)
flipped = flipped.replace(/(spacing-4\.8: [^\n]*?) — REVIEW: [^\n]*/, '$1')
fs.writeFileSync(idPath(root), flipped)

const stale = await runDoctor({ root })
const line = reviewLine(stale)
expect(!!line && line.status === 'warn', `[axes] doctor has a review-notes line, warn (got ${J(line && line.status)})`)
expect(line && /dna start --force/.test(line.fix), '[axes] it gives `dna start --force` as the fix')
expect(line && line.reviewNotesStale.extra.length > 0 && line.reviewNotesStale.missing.length > 0, `[axes] both directions are found (extra ${line && line.reviewNotesStale.extra.length}, missing ${line && line.reviewNotesStale.missing.length})`)
expect(line && new RegExp(`${line.reviewNotesStale.total} entr`).test(line.detail), '[axes] it names the count')
expect(line && ruleIsPrefixPlusName(line), '[axes] every flagged rule is its block + its whole name')
expect(line && [...line.reviewNotesStale.extra, ...line.reviewNotesStale.missing].some((x) => x.rule === 'scales.spacingObserved.spacing-4.8' && x.name === 'spacing-4.8'), '[axes] a name with a dot keeps it (spacing-4.8, not "8")')
expect(line && line.detail.includes(line.reviewNotesStale.extra[0].name), '[axes] and some names')
const doctorSays = line ? doctorNamed(line) : []
const forced = dna(root, ['start', '--force'])
const startSays = forceNamed(forced.out)
expect(J(doctorSays) === J(startSays), `[axes] doctor flags exactly the entries (whole names, dots kept) the next --force names (doctor ${J(doctorSays)}, start ${J(startSays)})`)
expect(!reviewLine(await runDoctor({ root })), '[fixed] after that --force the line is gone')
expect(/identity unchanged/.test(dna(root, ['start', '--force']).out), '[fixed] a second --force changes nothing')

// ── [hand] ────────────────────────────────────────────────────────────────────────────────
{
  const r = project('hand', FILES)
  dna(r, ['start', '--yes'])
  // hand text beside the generated note, on a questioned entry and on a plain one
  const handed = idText(r).split('\n').map((l) => (/#\s*seen /.test(l) ? `${l} · hand note — REVIEW: later` : l)).join('\n')
  fs.writeFileSync(idPath(r), handed)
  expect(!reviewLine(await runDoctor({ root: r })), '[hand] a hand-written note (even one saying REVIEW) beside the generated one is not a stale note')
}

// ── [adopted] ─────────────────────────────────────────────────────────────────────────────
// A re-attributed entry (from: design) keeps the REVIEW note it had: neither the rule nor `dna start` questions it,
// and --force removes the note — on palette, type, radius, fonts. (spacingObserved / fontSizeObserved, #444: always
// `from: code` — the rule reads them as observations whatever `from` says, --force turns the `from` back and keeps
// the note, and the line agrees: it does not flag them. test/seed-outside-observed-from.test.mjs covers both blocks.)
{
  const r = project('adopted', FILES)
  dna(r, ['start', '--yes'])
  let block = null
  const text = idText(r).split('\n').map((l) => {
    const h = /^ {0,2}(\S+):\s*(#.*)?$/.exec(l)
    if (h && l.search(/\S/) <= 2) block = h[1]
    const h4 = /^ {2}(spacingObserved|fontSizeObserved|type|radius|radiusIdioms|spacingScale\w*):/.exec(l)
    if (h4) block = h4[1]
    return /^ {2,4}\S+: \{.*from: code/.test(l) && !/^(spacingObserved|fontSizeObserved)$/.test(block) ? l.replace('from: code', 'from: design') : l
  }).join('\n')
  // and the observation blocks too, each keeping its REVIEW note
  const withObs = text.replace(/^( +spacing-[^:]+: \{[^\n]*?)from: code/gm, '$1from: design')
  expect(withObs !== text && /spacing-[^:]+: \{[^\n]*from: design[^\n]*REVIEW/.test(withObs), '[adopted] setup: a spacingObserved entry is from: design and carries REVIEW')
  fs.writeFileSync(idPath(r), withObs)
  const l = reviewLine(await runDoctor({ root: r }))
  const said = dna(r, ['start', '--force']).out
  const rules = l ? doctorNamed(l) : []
  expect(rules.length > 0 && J(rules) === J(forceNamed(said)), `[adopted] from: design entries with a stale REVIEW note are flagged as --force says (doctor ${J(rules)}, start ${J(forceNamed(said))})`)
  const adoptedRules = l ? [...l.reviewNotesStale.extra, ...l.reviewNotesStale.missing].map((x) => x.rule) : []
  expect(['palette.', 'scales.type.', 'scales.radius.', 'fonts.'].every((x) => adoptedRules.some((y) => y.startsWith(x))), `[adopted] on palette, type, radius and fonts (${J(adoptedRules)})`)
  expect(!adoptedRules.some((x) => /spacingObserved|fontSizeObserved/.test(x)), '[adopted] and not on the observation blocks: they are observations whatever `from` says, and --force keeps the note (#444)')
}

// ── [decided] ─────────────────────────────────────────────────────────────────────────────
{
  const r = project('decided', {
    'ui/tokens.css': ':root{--ink:#111111}\n',
    'ui/a.css': '/* ds-lint-ignore-next-line off-grid-spacing — legacy widget */\n.a{padding:13px}\n.b{/* ds-lint-ignore-next-line off-grid-spacing — legacy widget */\npadding:13px}\n',
  })
  dna(r, ['start', '--yes'])
  const dec = idText(r)
  expect(/spacing-13: .*decided by ds-lint-ignore/.test(dec) || /decided by ds-lint-ignore/.test(dec) || !/spacing-13: .*REVIEW/.test(dec), '[decided] setup: the value is not asked to carry REVIEW')
  expect(!reviewLine(await runDoctor({ root: r })), '[decided] a decided entry (no REVIEW) agrees with the rule')
  // #692 (E6): this dna does not record a value seen only under ignores; an older dna did. Its entry,
  // with the REVIEW an older rule put on it, is flagged by doctor, and the next --force removes it (named)
  expect(!/spacing-13:/.test(dec), '[decided] #692: the value seen only under ignores is not recorded')
  const obs = '    spacing-13: { value: "13", from: code, at: 2026-01-01 }   # seen 2× — REVIEW: delete if outlier, keep if real step'
  const older = /^ {2}spacingObserved:/m.test(dec) ? dec.replace(/^( {2}spacingObserved:.*)$/m, `$1\n${obs}`) : dec.replace(/^(scales:.*)$/m, `$1\n  spacingObserved:\n${obs}`)
  expect(older !== dec, '[decided] setup: an older identity holding it with REVIEW')
  fs.writeFileSync(idPath(r), older)
  const l2 = reviewLine(await runDoctor({ root: r }))
  const said = dna(r, ['start', '--force']).out
  expect(!!l2 && J(doctorNamed(l2)) === J(['spacing-13']) && /^ {6}- spacing-13/m.test(said) && /ignored-only-usage: 13px/.test(said) && !/spacing-13:/.test(idText(r)) && !reviewLine(await runDoctor({ root: r })), `[decided] REVIEW on an entry whose uses are all ignored is flagged, and --force removes the entry, named (doctor ${J(l2 && doctorNamed(l2))}, start ${J(said.split('\n').filter((l) => /spacing-13|13px/.test(l)))})`)
}

// ── [count] ───────────────────────────────────────────────────────────────────────────────
// "would be dropped" is the entry's recorded count, as --force reads it: a value routed through a custom property
// (`--spacing-xs: var(--scale13)`) has no usage site now and a count of 1 — it IS annotated.
{
  const r = project('count', { 'ui/tokens.css': ':root{--scale13:13px;--spacing-xs: var(--scale13)}\n', 'ui/a.css': '.a{padding:4.8px;margin:4.8px}\n' })
  dna(r, ['start', '--yes'])
  expect(/spacing-13: .*# seen once — REVIEW/.test(idText(r)), '[count] setup: spacing-13 has count 1 and no usage site')
  fs.writeFileSync(idPath(r), idText(r).replace(/ — REVIEW: [^\n]*/g, ''))
  const l = reviewLine(await runDoctor({ root: r }))
  const said = dna(r, ['start', '--force']).out
  expect(!!l && l.reviewNotesStale.missing.some((x) => x.rule === 'scales.spacingObserved.spacing-13') && J(doctorNamed(l)) === J(forceNamed(said)), `[count] a value with a count and no usage site is flagged, as --force says (doctor ${J(l && doctorNamed(l))}, start ${J(forceNamed(said))})`)
  // a recorded count of 0 is an entry nothing counts: not flagged
  fs.writeFileSync(idPath(r), idText(r).replace(/(spacing-13: [^\n]*# )seen once( — REVIEW: [^\n]*)?/, '$1seen 0×'))
  const l0 = reviewLine(await runDoctor({ root: r }))
  expect(!l0 || !l0.reviewNotesStale.missing.some((x) => x.rule === 'scales.spacingObserved.spacing-13'), '[count] an entry whose recorded count is 0 is not flagged')
}

// ── [cap] ─────────────────────────────────────────────────────────────────────────────────
{
  const css = Array.from({ length: 10 }, (_, n) => `.s${n}{padding:${n * 4 + 13}px}`).join('\n') + '\n'
  const r = project('cap', { 'ui/tokens.css': ':root{--ink:#111111}\n', 'ui/a.css': css })
  dna(r, ['start', '--yes'])
  fs.writeFileSync(idPath(r), idText(r).replace(/ — REVIEW: [^\n]*/g, ''))
  const l = reviewLine(await runDoctor({ root: r }))
  const names = l ? l.detail.match(/spacing-\d+/g) : []
  expect(!!l && l.reviewNotesStale.missing.length === 10 && names.length === 8 && /… and 2 more/.test(l.detail), `[cap] 10 entries: 8 names then "… and 2 more", all 10 in the data (names ${names && names.length}, data ${l && l.reviewNotesStale.missing.length})`)
  expect(/1 entry disagrees|10 entries disagree/.test(l.detail) && l.reviewNotesStale.total === 10, '[cap] the count is the whole 10')
}

// ── [theme] ───────────────────────────────────────────────────────────────────────────────
{
  const r = project('theme', { 'ui/tokens.css': ':root{--ink:#111111}\n', 'ui/a.css': '.a{padding:13px}\n', 'tailwind.config.js': 'throw new Error("boom")\n' }) // generic-ok: fixture for the theme-config line
  w(r, 'ds-lint.config.json', J({ includePaths: ['ui'], tokenSources: ['ui/tokens.css', 'tailwind.config.js'] })) // generic-ok: fixture for the theme-config line
  dna(r, ['start', '--yes'])
  fs.writeFileSync(idPath(r), idText(r).replace(/ — REVIEW: [^\n]*/g, ''))
  const l = reviewLine(await runDoctor({ root: r }))
  expect(!!l && l.detail.endsWith(' (counted without the theme config named on the theme-config line)'), `[theme] with an unread theme config the line says it was counted without it (got ${J(l && l.detail.slice(-90))})`)
  const plain = project('theme-plain', { 'ui/tokens.css': ':root{--ink:#111111}\n', 'ui/a.css': '.a{padding:13px}\n' })
  dna(plain, ['start', '--yes'])
  fs.writeFileSync(idPath(plain), idText(plain).replace(/ — REVIEW: [^\n]*/g, ''))
  expect(!/theme config/.test(reviewLine(await runDoctor({ root: plain }))?.detail ?? 'x'), '[theme] and without one it does not')
}

// ── [mcp] ─────────────────────────────────────────────────────────────────────────────────
{
  const r = project('mcp', FILES)
  dna(r, ['start', '--yes'])
  fs.writeFileSync(idPath(r), idText(r).replace(/ — REVIEW: [^\n]*/, ''))
  const tools = {}
  doctorToolGroup.register({ tool: (name, _d, _s, handler) => { tools[name] = handler } }, async () => ({ root: r }))
  const res = await tools.dna_doctor({ cwd: r })
  const text = res.content?.[0]?.text ?? ''
  let parsed = null
  try { parsed = JSON.parse(text) } catch { /* reported below */ }
  const mc = parsed?.checks?.find((c) => c.id === 'review-notes')
  expect(!!mc && mc.status === 'warn' && mc.reviewNotesStale?.missing?.length === 1, `[mcp] dna_doctor carries the review-notes line (${J(mc && mc.status)})`)
  const check = dna(r, ['check'])
  expect(!/review-notes|REVIEW notes are stale/.test(check.out), '[mcp] dna check says nothing about it')
}

for (const d of tmps) fs.rmSync(d, { recursive: true, force: true })
console.log(failures ? `\n✗ doctor-stale-review-notes: ${failures} failure(s).` : '\n✓ doctor-stale-review-notes: all checks pass.')
process.exit(failures ? 1 : 0)
