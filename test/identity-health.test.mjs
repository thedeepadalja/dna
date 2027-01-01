#!/usr/bin/env node
/**
 * Issue #283 — the identity health section of `dna doctor`.
 *
 * `dna start` turns the current state into the standard; nothing commented on the SHAPE
 * of the identity it wrote. One reading (`identityHealth`, core/health.mjs) now gives
 * three kinds of advisory note — type scale shape, small text, alpha clusters — listed by
 * `dna doctor`, `--json` and `dna_doctor`, and counted in one pointer line by `dna start`.
 *
 * Covers: each note with its numbers, and its absence at the threshold; the thresholds
 * overridden; acknowledging (with a reason, without one, a stale id, a repeat); the
 * pointer line; text, `--json` and MCP agreeing; a clean identity saying nothing at all;
 * `dna check` saying nothing; no overlap with `unreviewed-values`; a malformed config key;
 * and that nothing is written.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { runDoctor, formatDoctor } from '../core/index.mjs'
import { identityHealth, colorLevel, TYPE_STEP_GAP_PX, MAX_TYPE_STEPS, MIN_TEXT_PX, MAX_ALPHA_LEVELS, ALPHA_GAP } from '../core/health.mjs'
import { parseIdentityText } from '../core/identity.mjs'
import { doctorToolGroup } from '../mcp/tools/doctor-tools.mjs'

const DNA_BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'dna.mjs')
let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
const J = (v) => JSON.stringify(v)
console.log('\nidentity-health (issue #283) — dna doctor comments on the shape of the recorded identity; dna start points at it')

const tmps = []
const mk = (name) => { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `dna-health-${name}-`))); tmps.push(d); return d }
const w = (root, rel, text) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), text) }
const dnaIn = (root) => (args) => {
  const r = spawnSync(process.execPath, [DNA_BIN, ...args], { cwd: root, encoding: 'utf8' })
  return { out: r.stdout, err: r.stderr, code: r.status }
}
const POINTER = (n) => `  ℹ ${n} identity health note${n === 1 ? '' : 's'} — run \`dna doctor\``
const healthCheck = async (root) => (await runDoctor({ root })).checks.find((c) => c.id === 'identity-health')
// The identity-health line of the doctor text and the lines under it (up to the next check).
const section = (out) => {
  const lines = out.split('\n')
  const i = lines.findIndex((l) => /^ {2}. identity-health: /.test(l))
  if (i === -1) return []
  let j = i + 1
  while (j < lines.length && /^ {6}/.test(lines[j])) j++
  return lines.slice(i, j)
}
// a wrapped row read as one: the lines of a section, each trimmed, joined with a space (#298)
const flatten = (lines) => lines.map((l) => l.trim()).join(' ')
const repeat = (n, f) => Array.from({ length: n }, (_, i) => f(i)).join('\n')

// ── 1. a real project, through `dna start` ───────────────────────────────────────────
const tmp = mk('main')
const dna = dnaIn(tmp)
w(tmp, 'ui/tokens.css', [
  ':root {',
  '  --ink: #112233;',
  '  --ink-50: rgba(17, 34, 51, 0.5);',  // the same colour at four translucent levels, in four spellings
  '  --ink-35: hsla(210, 50%, 13.33%, 0.35);',
  '  --ink-20: rgb(17 34 51 / 20%);',
  '  --ink-08: #11223314;',
  '  --paper: #ffffff;',
  '  --paper-50: rgba(255, 255, 255, 0.5);', // three translucent levels, well apart: at the threshold, not over it
  '  --paper-30: rgba(255, 255, 255, 0.3);',
  '  --paper-10: rgba(255, 255, 255, 0.1);',
  '}',
  '',
].join('\n'))
w(tmp, 'ui/a.css', [
  repeat(3, (i) => `.s10-${i} { font-size: 10px; color: var(--ink); }`),
  repeat(5, (i) => `.s11-${i} { font-size: 11px; }`),
  repeat(2, (i) => `.s12-${i} { font-size: 12px; }`),
  repeat(2, (i) => `.s16-${i} { font-size: 16px; }`),
  repeat(2, (i) => `.s24-${i} { font-size: 24px; }`),
  '.m { margin: 13px; }',          // off the 4px grid: `unreviewed-values`'s, not a health note
  '.m2 { margin: 13px 8px; }',
  '.r { border-radius: 26px; }',
  '',
].join('\n'))
const started = dna(['start', '--yes'])
const identityPath = path.join(tmp, '.dna/identity.yaml')
const identity0 = fs.readFileSync(identityPath, 'utf8')
const STEP = (px, n) => `${px}px seen ${n}×`
// #298 — a short headline, compact rows (what a note is about, its values, its id), two short fix lines
const SECTION = [
  '  ⚠ identity-health: 3 identity health notes (type scale 1, small text 1, alpha clusters 1) — advisory',
  '      type scale: 5 steps; 3 within 1px of another',
  `          near-duplicates: ${STEP(10, 3)} · ${STEP(11, 5)} · ${STEP(12, 2)}`,
  '          suggested scale, 4 steps: 10, 12, 16, 24',
  '          folds: 11 → 12',
  '          kept in each run, in order: at least 12px · declared or adopted · most used · larger; a step only',
  '              folds into one within 1px', // why 10px, which the small-text note lists, can stay: 12px is 2px away
  '          id: type-scale:10,11,12,16,24',
  `      small text: 2 steps under 12px — ${STEP(10, 3)} · ${STEP(11, 5)}`,
  '          id: small-text:10,11',
  '      alpha: #112233 has 4 translucent levels, more than 3 — name at most 3 levels',
  '          levels: 0.5 (ink-50) · 0.35 (ink-35) · 0.2 (ink-20) · 0.08 (ink-08)',
  '          not counted: 1 (ink)',
  '          id: alpha-cluster:#112233:0.08,0.2,0.35,0.5',
  '      fix: to act on a note, change the code and run `dna start --force` (dna never applies a suggestion)',
  '           to keep one, add { "id": "<its id>", "reason": "…" } to "identityHealth.acknowledge"',
]
{
  const text = dna(['doctor'])
  const got = section(text.out)
  expect(J(got) === J(SECTION), `[doctor] the section: each note with its values, counts, suggestion and id (got ${J(got)})`)
  expect(text.code === 0, '[doctor] exit 0 — advisory')
  // #298 — the properties of the text: no row over 120 characters, nothing explained twice, at most two fix lines
  expect(got.every((l) => l.length <= 120), `[doctor] no line of the section is over 120 characters (got ${J(got.map((l) => l.length))})`)
  expect(got.filter((l) => /^ {6}(fix: | {5})\S/.test(l)).length === 2 && got.filter((l) => l.startsWith('      fix: ')).length === 1, '[doctor] the fix is two short lines')
  expect(got.filter((l) => /kept in each run/.test(l)).length === 1 && got.filter((l) => /dna start --force/.test(l)).length === 1 && !got.some((l) => /advisory, never an error|about the shape of the recorded identity/.test(l)), '[doctor] the rule behind the suggestion and the way out are each said once, and the definition of the check is not printed')
  expect((await healthCheck(tmp)).detail === '3 identity health notes (type scale 1, small text 1, alpha clusters 1) — about the shape of the recorded identity: advisory, never an error, and dna changes nothing', '[doctor] ...it is still the detail of the check, in --json and the MCP tool')
  const c = await healthCheck(tmp)
  expect(c.status === 'warn' && c.identityHealth.notes.length === 3, '[doctor] one check, status warn, three notes')
  const [scale, small, alpha] = c.identityHealth.notes
  expect(scale.kind === 'type-scale' && scale.stepCount === 5 && scale.tooMany === false && J(scale.clusters) === J([[10, 11, 12]]) && J(scale.suggestion) === J({ scale: [10, 12, 16, 24], folds: [{ into: 12, from: [11] }], stillTooMany: false }), `[type] cluster 10–12: the step at the text floor is kept before the most used one under it (#298), and 10px, not within 1px of it, stays (got ${J(scale.suggestion)})`)
  expect(J(scale.steps.map((s) => [s.px, s.origin, s.count])) === J([[10, 'observed', 3], [11, 'observed', 5], [12, 'observed', 2], [16, 'observed', 2], [24, 'observed', 2]]), '[type] every step carries its origin and the count dna start recorded')
  expect(small.kind === 'small-text' && J(small.steps.map((s) => s.px)) === J([10, 11]) && small.minTextSize === 12, '[small] the steps under 12px — 12 itself is not one')
  expect(alpha.kind === 'alpha-cluster' && alpha.color === '#112233' && J(alpha.levels) === J([{ alpha: 0.5, names: ['ink-50'] }, { alpha: 0.35, names: ['ink-35'] }, { alpha: 0.2, names: ['ink-20'] }, { alpha: 0.08, names: ['ink-08'] }]) && J(alpha.notCounted) === J([{ alpha: 1, names: ['ink'] }]) && alpha.tooMany === true && J(alpha.near) === J([]), `[alpha] hex, rgba(), hsla(), rgb( / %) and 8-digit hex of one colour are one group; the opaque one is not a level (got ${J(alpha.levels)})`)
  expect(!c.identityHealth.notes.some((n) => n.color === '#ffffff'), '[alpha] a colour at exactly 3 translucent levels, well apart, raises nothing — with its opaque form beside them')
  expect(c.identityHealth.alphaSkipped === 0 && !/not compared for alpha/.test(c.detail), '[alpha] nothing skipped, and the line does not say so')

  // text, --json, runDoctor and MCP are one result
  const json = JSON.parse(dna(['doctor', '--json']).out).checks.find((x) => x.id === 'identity-health')
  const tools = {}
  doctorToolGroup.register({ tool: (name, _d, _s, handler) => { tools[name] = handler } }, async () => ({ root: tmp }))
  const mcp = JSON.parse((await tools.dna_doctor({ cwd: tmp })).content[0].text).checks.find((x) => x.id === 'identity-health')
  expect(J(json) === J(c) && J(mcp) === J(c), '[json] --json and dna_doctor carry the same check as runDoctor')
  expect(formatDoctor(await runDoctor({ root: tmp })) + '\n' === text.out, '[doctor] the CLI text is formatDoctor of that same result')
  expect(SECTION.filter((l) => /id: /.test(l)).length === json.identityHealth.notes.length && json.identityHealth.notes.every((n) => SECTION.includes(`          id: ${n.id}`)), '[json] every id in the text is a note in the data, and the reverse')

  expect(fs.readFileSync(identityPath, 'utf8') === identity0, '[write] doctor (text, --json, MCP) left the identity as dna start wrote it')

  // the pointer, and silence everywhere else
  const pointers = started.out.split('\n').filter((l) => /health/.test(l))
  expect(J(pointers) === J([POINTER(3)]), `[start] one pointer line with the same count (got ${J(pointers)})`)
  expect(J(dna(['start', '--yes', '--force']).out.split('\n').filter((l) => /health/.test(l))) === J([POINTER(3)]), '[start] --force prints it too')
  const check = dna(['check', '--audit'])
  expect(!/health/.test(check.out + check.err), '[check] dna check says nothing about health')

  // no overlap with unreviewed-values: its values are spacing and radius, ours are not
  const unreviewed = (await runDoctor({ root: tmp })).checks.find((x) => x.id === 'unreviewed-values')
  expect(J(unreviewed.unreviewedValues.values.map((v) => `${v.axis}:${v.value}`)) === J(['spacing:13', 'radius:26']), '[overlap] unreviewed-values still lists the off-grid spacing and radius')
  expect(!SECTION.some((l) => /\b(13|26)px|spacing|radius/.test(l)), '[overlap] ...and the health section mentions neither')
}

// ── 2. acknowledging, thresholds, a malformed key — in the config ─────────────────────
const config = (identityHealthKey) => w(tmp, 'ds-lint.config.json', J({ includePaths: ['ui'], tokenSources: ['ui/tokens.css'], ...(identityHealthKey === undefined ? {} : { identityHealth: identityHealthKey }) }))
{
  config({ acknowledge: [{ id: 'small-text:10,11', reason: 'captions on the data table only' }] })
  let c = await healthCheck(tmp)
  expect(c.status === 'warn' && J(c.identityHealth.notes.map((n) => n.kind)) === J(['type-scale', 'alpha-cluster']), '[ack] an acknowledged note is not listed')
  expect(J(c.identityHealth.acknowledged) === J([{ id: 'small-text:10,11', kind: 'small-text', reason: 'captions on the data table only' }]) && /^2 identity health notes \(type scale 1, alpha clusters 1\) .*; 1 acknowledged in the config, not listed \(small-text:10,11\)$/.test(c.detail), `[ack] ...it is counted on the line and carried with its reason (got: ${c.detail})`)
  expect(!section(dnaIn(tmp)(['doctor']).out).some((l) => /small text —/.test(l)), '[ack] ...and its lines are gone from the text')
  expect(dna(['start', '--yes', '--force']).out.includes(POINTER(2)), '[ack] the pointer counts only what is left')

  config({ acknowledge: [{ id: 'small-text:10,11' }, { id: 'type-scale:10,11,12,16,24', reason: '  ' }] })
  c = await healthCheck(tmp)
  expect(c.identityHealth.notes.length === 3 && c.identityHealth.acknowledged.length === 0, '[ack] an entry without a reason acknowledges nothing')
  expect(c.identityHealth.problems.length === 2 && c.detail.includes('"identityHealth.acknowledge[0]" ("small-text:10,11") has no reason') && c.detail.includes('"identityHealth.acknowledge[1]" ("type-scale:10,11,12,16,24") has no reason'), `[ack] ...and each is named (got ${J(c.identityHealth.problems)})`)

  config({ acknowledge: [{ id: 'small-text:10', reason: 'was true once' }, { id: 'small-text:10,11', reason: 'a' }, { id: 'small-text:10,11', reason: 'b' }] })
  c = await healthCheck(tmp)
  expect(c.identityHealth.problems.some((p) => p.includes('entry "small-text:10" matches no current note')) && c.identityHealth.problems.some((p) => p.includes('"identityHealth.acknowledge[2]" repeats "small-text:10,11"')), `[ack] an id that matches no note, and a repeat, are named (got ${J(c.identityHealth.problems)})`)
  expect(c.identityHealth.acknowledged[0].reason === 'a' && c.fix.includes('correct "identityHealth"'), '[ack] ...the first of a repeat is the one in effect, and the fix says what to correct')

  // every note acknowledged: nothing left to do → ok, still said, no pointer
  config({ acknowledge: [{ id: 'small-text:10,11', reason: 'r1' }, { id: 'type-scale:10,11,12,16,24', reason: 'r2' }, { id: 'alpha-cluster:#112233:0.08,0.2,0.35,0.5', reason: 'r3' }] })
  c = await healthCheck(tmp)
  expect(c.status === 'ok' && c.fix === null && c.detail === 'no identity health notes; 3 acknowledged in the config, not listed (type-scale:10,11,12,16,24; small-text:10,11; alpha-cluster:#112233:0.08,0.2,0.35,0.5)', `[ack] all acknowledged → ok, and the line still names them (got: ${c.detail})`)
  expect(!/health/.test(dna(['start', '--yes', '--force']).out), '[ack] ...and dna start prints no pointer')

  // the id is the values: a usage count moving keeps the acknowledgement, a new step ends it
  fs.appendFileSync(path.join(tmp, 'ui/a.css'), '.more { font-size: 11px; }\n')
  dna(['start', '--yes', '--force'])
  c = await healthCheck(tmp)
  expect(c.status === 'ok' && /step-11: .*seen 6×/.test(fs.readFileSync(identityPath, 'utf8')), '[id] a count that moved (11px: 5 → 6) changes no id')
  fs.appendFileSync(path.join(tmp, 'ui/a.css'), '.new { font-size: 9px; }\n')
  dna(['start', '--yes', '--force'])
  c = await healthCheck(tmp)
  expect(J(c.identityHealth.notes.map((n) => n.id)) === J(['type-scale:9,10,11,12,16,24', 'small-text:9,10,11']) && c.identityHealth.problems.filter((p) => /matches no current note/.test(p)).length === 2 && c.identityHealth.acknowledged.length === 1, `[id] a new member (9px) makes both type notes new ones: listed again, the old acknowledgements named (got ${J(c.identityHealth.notes.map((n) => n.id))})`)

  // thresholds
  config({ typeStepGap: 0.5, minTextSize: 9, maxAlphaLevels: 4, alphaGap: 0.01 })
  c = await healthCheck(tmp)
  expect(c.status === 'ok' && c.detail === 'no identity health notes; thresholds from the config: typeStepGap 0.5 (default 1), minTextSize 9 (default 12), maxAlphaLevels 4 (default 3), alphaGap 0.01 (default 0.02)', `[thresholds] raised past every note → ok, and the line says which differ (got: ${c.detail})`)
  config({ maxTypeSteps: 5, typeStepGap: 0.5, minTextSize: 9, maxAlphaLevels: 4 })
  c = await healthCheck(tmp)
  expect(c.identityHealth.notes.length === 1 && c.identityHealth.notes[0].tooMany && c.identityHealth.notes[0].suggestion === null && section(dnaIn(tmp)(['doctor']).out).includes('      type scale: 6 steps, more than 5') && section(dnaIn(tmp)(['doctor']).out).includes('          no step is within 0.5px of another, so no fold is suggested: which to drop is a design decision'), '[thresholds] maxTypeSteps 5 on six steps none of them near another: noted, with no fold invented')
  config({ maxTypeSteps: 8, typeStepGap: 1, minTextSize: 12, maxAlphaLevels: 3, alphaGap: 0.02 })
  c = await healthCheck(tmp)
  expect(c.identityHealth.notes.length === 3 && c.identityHealth.overridden.length === 0 && !/thresholds from the config/.test(c.detail), '[thresholds] the defaults written out are not "from the config"')

  // malformed
  config({ maxTypeSteps: '5', minTextSize: -1, maxAlphaLevels: 2.5, typeStepGap: null, alphaGap: -0.01, smallText: 10, acknowledge: 'small-text:9,10,11' })
  c = await healthCheck(tmp)
  const probs = c.identityHealth.problems
  expect(c.status === 'warn' && probs.length === 7 && J(c.identityHealth.thresholds) === J({ typeStepGap: 1, maxTypeSteps: 8, minTextSize: 12, maxAlphaLevels: 3, alphaGap: 0.02 }), `[malformed] seven problems, every default kept (got ${J(probs)})`)
  expect(probs.includes('"identityHealth.maxTypeSteps" ("5") is not a whole number of 1 or more — the default 8 is used') && probs.includes('"identityHealth.minTextSize" (-1) is not a number of 0 or more — the default 12 is used') && probs.includes('"identityHealth.maxAlphaLevels" (2.5) is not a whole number of 1 or more — the default 3 is used') && probs.includes('"identityHealth.typeStepGap" (null) is not a number of 0 or more — the default 1 is used'), '[malformed] each bad threshold is named with the value and the default used')
  expect(probs.includes('"identityHealth.alphaGap" (-0.01) is not a number of 0 or more — the default 0.02 is used'), '[malformed] ...alphaGap too')
  expect(probs.some((p) => p.startsWith('"identityHealth.smallText" is not a known key')) && probs.some((p) => p.startsWith('"identityHealth.acknowledge" is not an array')), '[malformed] an unknown key and a non-array acknowledge are named')
  expect(probs.every((p) => c.detail.includes(p)), '[malformed] ...all of it on the doctor line')
  config({ maxTypeSteps: 5.5 })
  c = await healthCheck(tmp)
  expect(J(c.identityHealth.problems) === J(['"identityHealth.maxTypeSteps" (5.5) is not a whole number of 1 or more — the default 8 is used']), '[malformed] a step count that is not a whole number')
  config({ acknowledge: ['small-text:9,10,11', { reason: 'no id' }, { id: 'small-text:9,10,11', reason: 'ok', why: 'x' }] })
  c = await healthCheck(tmp)
  expect(c.identityHealth.problems.length === 3 && c.identityHealth.problems[0].startsWith('"identityHealth.acknowledge[0]" ("small-text:9,10,11") is not { "id", "reason" }') && c.identityHealth.problems[2] === '"identityHealth.acknowledge[2]".why is not a known key — it does nothing (an entry is { "id", "reason" })' && c.identityHealth.acknowledged.length === 1, `[malformed] an entry that is not { id, reason }, and an unknown key inside one (got ${J(c.identityHealth.problems)})`)
  for (const bad of [[], 'on', null, 3]) {
    config(bad)
    c = await healthCheck(tmp)
    expect(c.status === 'warn' && c.identityHealth.notes.length === 3 && c.identityHealth.problems[0].startsWith('"identityHealth" is not an object — it does nothing'), `[malformed] identityHealth: ${J(bad)} is named, and the notes stand`)
  }
  config(undefined)
}

// ── 3. the reading itself, over hand-written identities ──────────────────────────────
const E = (name, value, note, from = 'code') => `    ${name}: { value: "${value}", from: ${from === 'code' ? 'code' : `"${from}"`}, at: 2026-01-01${from === 'code' ? '' : ', reason: "r"'} }${note ? `   # ${note}` : ''}\n`
const P = (name, value, note = 'declared') => E(name, value, note).slice(2)
const ONCE = 'seen once — REVIEW: delete if outlier, keep if real step'
const read = (palette, type, extra = '', cfg = {}) => identityHealth(parseIdentityText(`palette:\n${palette}scales:\n  type:\n${type}  spacing: { value: "4", from: code, at: 2026-01-01 }\n${extra}families:\n  allowed: []\n`), cfg)
const noteOf = (h, kind) => h.notes.find((n) => n.kind === kind)
{
  expect(TYPE_STEP_GAP_PX === 1 && MAX_TYPE_STEPS === 8 && MIN_TEXT_PX === 12 && MAX_ALPHA_LEVELS === 3 && ALPHA_GAP === 0.02, '[defaults] gap 1px, 8 steps, 12px, 3 alpha levels, alpha gap 0.02')

  // a clean scale: 8 steps, none within 1px, none under 12
  const clean = [12, 14, 16, 20, 24, 32, 40, 48].map((px) => E(`step-${px}`, px, 'seen 4×')).join('')
  let h = read(P('ink', '#112233'), clean)
  expect(h.notes.length === 0 && h.problems.length === 0 && h.configured === false, '[type] 8 steps, 2px apart or more, none under 12 → no note')
  h = read('', clean + E('step-56', 56, 'seen 2×'))
  expect(h.notes.length === 1 && noteOf(h, 'type-scale').tooMany && noteOf(h, 'type-scale').stepCount === 9 && noteOf(h, 'type-scale').suggestion === null && noteOf(h, 'type-scale').clusters.length === 0, '[type] a ninth step → the scale is noted as long, with no cluster and no fold')
  h = read('', E('step-12', 12, 'seen 4×') + E('step-13.01', 13.01, 'seen 4×'))
  expect(h.notes.length === 0, '[type] 1.01px apart is not within 1px')
  h = read('', E('step-11.2', 11.2, 'seen 4×') + E('step-12', 12, 'seen 4×') + E('step-13', 13, 'seen 9×') + E('step-15', 15, ONCE) + E('step-16', 16, 'seen 2×'))
  let n = noteOf(h, 'type-scale')
  expect(J(n.clusters) === J([[11.2, 12, 13], [15, 16]]) && J(n.suggestion) === J({ scale: [11.2, 13, 16], folds: [{ into: 13, from: [12] }, { into: 16, from: [15] }], stillTooMany: false }), `[type] a cluster is a chain (11.2–12–13); a fold never moves a step further than 1px, so 11.2 stays (got ${J(n.suggestion)})`)
  expect(n.steps.find((s) => s.px === 15).count === 1, '[type] "seen once" is a count of 1')

  // declared, adopted, observed — and what each does to the suggestion
  h = read('', E('xs', 12) + E('step-13', 13, 'seen 40×') + E('sm', 14) + E('caption', 11, undefined, 'dna allow') + E('step-10', 10, 'seen 7×') + E('old', 20, 'seen 3× (prior scan)'))
  n = noteOf(h, 'type-scale')
  expect(J(n.steps.map((s) => [s.px, s.origin, s.names, s.count])) === J([[10, 'observed', ['step-10'], 7], [11, 'adopted', ['caption'], null], [12, 'declared', ['xs'], null], [13, 'observed', ['step-13'], 40], [14, 'declared', ['sm'], null], [20, 'declared', ['old'], 3]]), `[origin] adopted = a provenance other than code; declared = from code with no count of this run's; observed otherwise (got ${J(n.steps.map((s) => [s.px, s.origin]))})`)
  expect(J(n.suggestion.folds) === J([{ into: 12, from: [11] }, { into: 14, from: [13] }]) && J(n.suggestion.scale) === J([10, 12, 14, 20]), `[origin] a declared or adopted step is kept before an observed one, however often that is used (13px, seen 40×, folds into the declared 14); 10 is 2px from 12 and stays (got ${J(n.suggestion)})`)
  const lines = formatDoctor({ checks: [{ id: 'identity-health', status: 'warn', detail: 'd', fix: null, identityHealth: h }], summary: { ok: 0, warn: 1, missing: 0, unknown: 0 } }).split('\n')
  expect(flatten(lines).includes('near-duplicates: 10px seen 7× · 11px adopted as caption, no usage count · 12px declared as xs, no usage count · 13px seen 40× · 14px declared as sm, no usage count') && lines.every((l) => l.length <= 120), `[origin] the text says which is which: a declared or adopted step by name, an observed one by its count alone (got ${J(lines.filter((l) => /near-duplicates|^ {27}/.test(l)))})`)
  // #298 — a count carried from a prior scan keeps its mark, in the data and in the text
  h = read('', E('step-13', 13, 'seen 40×') + E('old', 14, 'seen 3× (prior scan)') + E('once', 15, 'seen once (prior scan) — REVIEW: delete if outlier, keep if real step'))
  n = noteOf(h, 'type-scale')
  expect(J(n.steps) === J([{ px: 13, origin: 'observed', names: ['step-13'], count: 40 }, { px: 14, origin: 'declared', names: ['old'], count: 3, prior: true }, { px: 15, origin: 'declared', names: ['once'], count: 1, prior: true }]), `[prior] a step whose count is a prior scan's carries prior: true; another step has no such key (got ${J(n.steps)})`)
  expect(flatten(formatDoctor({ checks: [{ id: 'identity-health', status: 'warn', detail: 'd', fix: null, identityHealth: h }], summary: { ok: 0, warn: 1, missing: 0, unknown: 0 } }).split('\n')).includes('near-duplicates: 13px seen 40× · 14px declared as old, seen 3× (prior scan) · 15px declared as once, seen once (prior scan)'), '[prior] ...and the text keeps the (prior scan) mark')
  // one size held by several entries is one step; counts add up; a hand note changes nothing
  h = read('', E('step-13', 13, 'ours · seen 2×') + E('sm', 14) + '  fontSizeObserved:\n' + E('js-fontSize-13', 13, 'seen 3×') + E('js-fontSize-14', 14, ONCE) + E('js-fontSize-30', 30, 'seen 2×'))
  n = noteOf(h, 'type-scale')
  expect(J(n.steps.map((s) => [s.px, s.origin, s.count])) === J([[13, 'observed', 5], [14, 'declared', 1], [30, 'observed', 2]]) && n.id === 'type-scale:13,14,30', `[type] scales.type and scales.fontSizeObserved are read together, one step per size (got ${J(n.steps.map((s) => [s.px, s.origin, s.count]))})`)
  h = read('', E('step-13', 13, 'seen 2×') + E('body', 13, undefined, 'dna allow'))
  expect(h.notes.length === 0 && J(read('', E('step-11', 11, 'seen 2×') + E('caption', 11, undefined, 'dna allow')).notes[0].steps) === J([{ px: 11, origin: 'adopted', names: ['caption'], count: 2 }]), '[origin] a size both observed and adopted is one adopted step, under the adopted name, with the observed count')
  // still long after folding: said, and nothing further invented
  h = read('', [11, 12, 20, 24, 28, 32, 36, 40, 44, 48].map((px) => E(`s${px}`, px)).join(''))
  n = noteOf(h, 'type-scale')
  // #298 — a run none of whose steps has a usage count: the near-duplicates are listed, and no fold is suggested
  expect(n.tooMany && J(n.clusters) === J([[11, 12]]) && n.suggestion === null, `[type] a run with no usage counts gets no fold suggestion (got ${J(n.suggestion)})`)
  const uncounted = formatDoctor({ checks: [{ id: 'identity-health', status: 'warn', detail: 'd', fix: null, identityHealth: h }], summary: { ok: 0, warn: 1, missing: 0, unknown: 0 } }).split('\n')
  expect(uncounted.includes('          near-duplicates: 11px declared as s11, no usage count · 12px declared as s12, no usage count') && uncounted.includes('          no fold is suggested: these steps have no usage count to choose by') && !uncounted.some((l) => /suggested scale|folds:/.test(l)), `[type] ...the text lists the run and says why there is no fold (got ${J(uncounted.slice(1, 6))})`)
  // one counted step in the run is enough to choose by; a second run without counts is left alone
  h = read('', E('s11', 11) + E('step-12', 12, 'seen 4×') + E('s20', 20) + E('s21', 21))
  n = noteOf(h, 'type-scale')
  expect(J(n.clusters) === J([[11, 12], [20, 21]]) && J(n.suggestion) === J({ scale: [12, 20, 21], folds: [{ into: 12, from: [11] }], stillTooMany: false }), `[type] a run with a count is folded, a run without is kept whole (got ${J(n.suggestion)})`)
  // #298 — the suggestion and the small-text note do not pull against each other
  h = read('', E('step-11', 11, 'seen 92×') + E('step-12', 12, 'seen 63×') + E('step-13', 13, 'seen 35×'))
  n = noteOf(h, 'type-scale')
  expect(J(n.suggestion) === J({ scale: [12], folds: [{ into: 12, from: [11, 13] }], stillTooMany: false }) && J(noteOf(h, 'small-text').steps.map((s) => s.px)) === J([11]), `[type] 12px (at the text floor) is kept before the more used 11px the small-text note lists (got ${J(n.suggestion)})`)
  // #298 — one step is "1 step", one level "1 level"
  const one = formatDoctor({ checks: [{ id: 'identity-health', status: 'warn', detail: 'd', fix: null, identityHealth: read(P('a', 'rgba(1, 2, 3, 0.5)') + P('b', 'rgba(1, 2, 3, 0.2)'), E('step-11', 11, 'seen 92×') + E('step-12', 12, 'seen 63×') + E('step-13', 13, 'seen 35×'), '', { identityHealth: { maxAlphaLevels: 1 } }) }], summary: { ok: 0, warn: 1, missing: 0, unknown: 0 } })
  expect(one.includes('          suggested scale, 1 step: 12\n') && one.includes('      small text: 1 step under 12px — 11px seen 92×\n') && one.includes('more than 1 — name at most 1 level\n') && !/\b1 (steps|levels)\b/.test(one), `[grammar] 1 step, 1 level (got ${J(one.split('\n').filter((l) => /\b1 (step|level)/.test(l)))})`)
  h = read('', E('step-11', 11, 'seen 92×') + E('step-12', 12, 'seen 63×') + E('step-13', 13, 'seen 35×'), '', { identityHealth: { minTextSize: 10 } })
  expect(J(noteOf(h, 'type-scale').suggestion.folds) === J([{ into: 11, from: [12] }]), '[type] ...and with the floor at 10px the most used step is the one kept, as before')
  h = read('', E('caption', 11, undefined, 'dna allow') + E('step-12', 12, 'seen 63×'))
  expect(J(noteOf(h, 'type-scale').suggestion.folds) === J([{ into: 12, from: [11] }]), '[type] the text floor comes before provenance: an adopted 11px folds into an observed 12px')
  h = read('', [11, 12, 20, 24, 28, 32, 36, 40, 44, 48].map((px) => E(`s${px}`, px)).join(''))
  expect(J(noteOf(h, 'small-text').steps.map((s) => s.px)) === J([11]) && noteOf(h, 'small-text').id === 'small-text:11', '[small] a declared step under 12px is listed too')
}
{
  // alpha: what is one colour, what is a level, what is skipped
  const levels = (v) => J(colorLevel(v))
  expect(levels('#ABC') === J({ color: '#aabbcc', alpha: 1 }) && levels('#abc8') === J({ color: '#aabbcc', alpha: 0.53 }) && levels('#aabbcc80') === J({ color: '#aabbcc', alpha: 0.5 }) && levels('#aabbccff') === J({ color: '#aabbcc', alpha: 1 }), '[alpha] hex in 3, 4, 6 and 8 digits')
  expect(levels('rgb(170, 187, 204)') === J({ color: '#aabbcc', alpha: 1 }) && levels('RGBA(170,187,204,.25)') === J({ color: '#aabbcc', alpha: 0.25 }) && levels('rgb(170 187 204 / 12.5%)') === J({ color: '#aabbcc', alpha: 0.125 }) && levels('rgba(#abc, 0.4)') === J({ color: '#aabbcc', alpha: 0.4 }), '[alpha] rgb()/rgba(): comma, modern slash, percentage alpha, Sass hex form')
  expect(levels('hsl(210 50% 40%)') === J({ color: '#336699', alpha: 1 }) && levels('hsla(210, 50%, 40%, 0.5)') === J({ color: '#336699', alpha: 0.5 }) && levels('hsl(210 50% 40% / 25%)') === J({ color: '#336699', alpha: 0.25 }) && levels('#369') === J({ color: '#336699', alpha: 1 }), '[alpha] hsl()/hsla() through the package\'s own hex conversion')
  expect(levels('oklch(0.7 0.1 150)') === J({ color: 'oklch(0.7 0.1 150)', alpha: 1 }) && levels('OKLCH(0.7  0.1 150/40%)') === J({ color: 'oklch(0.7 0.1 150)', alpha: 0.4 }), '[alpha] a non-sRGB function is grouped by its own normalised text, never converted')
  for (const v of ['rgba(black, 0.5)', 'rgb(none 0 0)', 'oklch(none 0.1 150)', 'hsl(var(--brand))', 'rgb(from #123 r g b / 0.5)', 'oklch(from #123 l c h)', 'not-a-colour', 'hsl(0.5turn 50% 50%)', 'rgb(1/2/3)', 'lab(50, 20, 30, 0.5)', '#12345']) expect(colorLevel(v) === null, `[alpha] ${v} is not read — skipped, not guessed`)

  const A = (name, alpha) => P(name, `rgba(170, 187, 204, ${alpha})`)
  const text = (h) => formatDoctor({ checks: [{ id: 'identity-health', status: 'warn', detail: 'd', fix: null, identityHealth: h }], summary: { ok: 0, warn: 1, missing: 0, unknown: 0 } })
  // rule (a): more than three translucent levels — the opaque colour and alpha 0 are not levels
  let h = read(P('a', '#aabbcc') + P('a0', '#aabbcc00') + A('a-50', 0.5) + P('a-25', '#aabbcc40') + A('a-10', 0.1) + P('b', 'oklch(0.7 0.1 150)'), '')
  expect(h.notes.length === 0, '[alpha] three translucent levels, well apart, beside the opaque colour and alpha 0 → no note')
  h = read(P('a', '#aabbcc') + P('a2', '#ABC') + P('a0', '#aabbcc00') + A('a-50', 0.5) + P('a-25', '#aabbcc40') + P('seen', 'rgb(170 187 204 / 0.1)', 'seen 3× in usage, declared nowhere — REVIEW: token or delete') + P('kept', '#aabbcc0d', null).replace('from: code', 'from: "dna allow", reason: "r"') + P('kept2', 'rgba(#abc, 5%)') + P('odd', 'rgba(black, 0.5)') + P('rel', 'hsl(var(--brand))') + P('font-sans', "'Inter', sans-serif") + P('radius-md', '8px'), '')
  let n = noteOf(h, 'alpha-cluster')
  expect(h.notes.length === 1 && n.id === 'alpha-cluster:#aabbcc:0.05,0.1,0.25,0.5' && n.tooMany && n.near.length === 0 && J(n.levels) === J([{ alpha: 0.5, names: ['a-50'] }, { alpha: 0.25, names: ['a-25'] }, { alpha: 0.1, names: ['seen'] }, { alpha: 0.05, names: ['kept', 'kept2'] }]), `[alpha] a fourth translucent level → noted; declared, observed and adopted entries group together, two names at one alpha are one level (got ${J(n?.levels)})`)
  expect(J(n.notCounted) === J([{ alpha: 1, names: ['a', 'a2'] }, { alpha: 0, names: ['a0'] }]), `[alpha] alpha 1 and alpha 0 are carried as not counted (got ${J(n.notCounted)})`)
  expect(h.alphaSkipped === 2, '[alpha] the two colours it could not read are counted — a font stack and a length under palette are not colours, and are not')
  expect(text(h).includes('      alpha: #aabbcc has 4 translucent levels, more than 3 — name at most 3 levels\n          levels: 0.5 (a-50) · 0.25 (a-25) · 0.1 (seen) · 0.05 (kept, kept2)\n          not counted: 1 (a, a2) · 0 (a0)\n          id: alpha-cluster:#aabbcc:0.05,0.1,0.25,0.5'), '[alpha] the text says which rule fired, lists each level with its names, and marks what is not counted')
  // rule (b): two translucent levels within 0.02 of each other — inclusive, chained
  h = read(P('w', '#aabbcc') + A('w3', 0.03) + A('w4', 0.04) + A('w5', 0.05), '')
  n = noteOf(h, 'alpha-cluster')
  expect(h.notes.length === 1 && !n.tooMany && J(n.near) === J([[0.03, 0.04, 0.05]]) && n.id === 'alpha-cluster:#aabbcc:0.03,0.04,0.05' && n.notCounted.length === 1, `[alpha] 0.03, 0.04, 0.05 are one run of near-duplicates (0.03 and 0.05 through 0.04), though only three levels (got ${J(n?.near)})`)
  expect(text(h).includes('      alpha: #aabbcc has 0.03, 0.04, 0.05 within 0.02 of each other — levels within 0.02 read as one\n          levels: 0.05 (w5) · 0.04 (w4) · 0.03 (w3)\n          not counted: 1 (w)\n'), '[alpha] the text names the near-duplicate levels and suggests they are one')
  expect(J(noteOf(read(A('x', 0.1) + A('y', 0.12) + A('z', 0.14), ''), 'alpha-cluster')?.near) === J([[0.1, 0.12, 0.14]]), '[alpha] a run is a chain: 0.1 and 0.14 are joined through 0.12')
  expect(noteOf(read(A('x', 0.3) + A('y', 0.32), ''), 'alpha-cluster')?.id === 'alpha-cluster:#aabbcc:0.3,0.32' && read(A('x', 0.3) + A('y', 0.321), '').notes.length === 0, '[alpha] exactly 0.02 apart is within the gap; 0.021 is not')
  // #298 — an 8-digit hex is compared by its alpha as written (the byte over 255), and named by two decimals
  expect(read(P('x', '#aabbcc08') + P('y', '#aabbcc0e'), '').notes.length === 0, '[alpha] #…08 and #…0e are 0.031 and 0.055 — 0.024 apart, not near-duplicates, though they are named 0.03 and 0.05')
  n = noteOf(read(P('x', '#aabbcc08') + P('y', '#aabbcc0d'), ''), 'alpha-cluster')
  expect(J(n?.near) === J([[0.03, 0.05]]) && n.id === 'alpha-cluster:#aabbcc:0.03,0.05', `[alpha] #…08 and #…0d are 0.031 and 0.051 — within 0.02; the levels and the id keep their two-decimal names (got ${J(n?.near)})`)
  expect(noteOf(read(P('x', '#aabbcc08') + A('y', 0.05), ''), 'alpha-cluster')?.id === 'alpha-cluster:#aabbcc:0.03,0.05' && read(P('x', '#aabbcc07') + A('y', 0.05), '').notes.length === 0, '[alpha] a hex beside an rgba(): 0.031 is within 0.02 of 0.05, 0.027 is not')
  n = noteOf(read(P('x', '#aabbcc08') + P('x2', '#aabbcc07') + P('y', '#aabbcc0c'), ''), 'alpha-cluster')
  expect(J(n?.levels) === J([{ alpha: 0.05, names: ['y'] }, { alpha: 0.03, names: ['x', 'x2'] }]) && J(n.near) === J([[0.03, 0.05]]), `[alpha] two bytes that share two decimals are one level; its nearest alpha is the one measured from (got ${J(n?.levels)})`)
  expect(J(noteOf(read(P('x', 'hsla(210, 50%, 40%, 0.08)') + P('y', 'hsla(210, 50%, 40%, 0.1)'), ''), 'alpha-cluster')?.near) === J([[0.08, 0.1]]) && J(colorLevel('#aabbcc08')) === J({ color: '#aabbcc', alpha: 0.03 }), '[alpha] an hsla() alpha is compared as written, as before; colorLevel still names a level by two decimals')
  expect(read(P('x', '#aabbcc') + A('y', 0.99) + A('z', 0.5), '').notes.length === 0 && read(P('x', '#aabbcc00') + A('y', 0.01) + A('z', 0.5), '').notes.length === 0, '[alpha] the opaque colour and alpha 0 are not near-duplicates of a level 0.01 away')
  h = read(A('p', 0.1) + A('q', 0.12) + A('r', 0.4) + A('s', 0.6) + A('t', 0.61) + A('u', 0.8), '')
  n = noteOf(h, 'alpha-cluster')
  expect(n.tooMany && J(n.near) === J([[0.1, 0.12], [0.6, 0.61]]) && flatten(text(h).split('\n')).includes('alpha: #aabbcc has 6 translucent levels, more than 3; 0.1, 0.12 and 0.6, 0.61 within 0.02 of each other — name at most 3 levels; levels within 0.02 read as one levels: 0.8 (u) · 0.61 (t) · 0.6 (s) · 0.4 (r) · 0.12 (q) · 0.1 (p) id:') && text(h).split('\n').every((l) => l.length <= 120), `[alpha] both rules at once: both said, every run named (got ${J(n.near)})`)
  // the thresholds
  const four = A('p', 0.2) + A('q', 0.4) + A('r', 0.6) + A('s', 0.8)
  expect(read(four, '').notes.length === 1 && read(four, '', '', { identityHealth: { maxAlphaLevels: 4 } }).notes.length === 0 && read(A('p', 0.2) + A('q', 0.4) + A('r', 0.6), '', '', { identityHealth: { maxAlphaLevels: 2 } }).notes[0].tooMany, '[alpha] maxAlphaLevels overridden, both ways')
  expect(read(A('x', 0.3) + A('y', 0.32), '', '', { identityHealth: { alphaGap: 0.01 } }).notes.length === 0 && read(A('x', 0.3) + A('y', 0.32), '', '', { identityHealth: { alphaGap: 0 } }).notes.length === 0 && J(read(A('x', 0.3) + A('y', 0.35), '', '', { identityHealth: { alphaGap: 0.05 } }).notes[0].near) === J([[0.3, 0.35]]), '[alpha] alphaGap overridden: narrower, 0 (no two levels are ever near), wider')
  for (const bad of ['0.02', -1, null, Infinity]) expect(read(A('x', 0.3) + A('y', 0.32), '', '', { identityHealth: { alphaGap: bad } }).problems[0] === `"identityHealth.alphaGap" (${J(bad)}) is not a number of 0 or more — the default 0.02 is used` && read(A('x', 0.3) + A('y', 0.32), '', '', { identityHealth: { alphaGap: bad } }).notes.length === 1, `[alpha] alphaGap ${J(bad)} is named, and the default stands`)
  h = read(P('o', 'oklch(0.7 0.1 150)') + P('o1', 'oklch(0.7 0.1 150 / 0.5)') + P('o2', 'oklch(0.7 0.1 150 / 0.3)') + P('o3', 'oklch(0.7  0.1 150 / 10%)') + P('o4', 'oklch(0.7 0.1 150 / 0.8)') + P('x', '#aabbcc'), '')
  expect(h.notes.length === 1 && h.notes[0].id === 'alpha-cluster:oklch(0.7 0.1 150):0.1,0.3,0.5,0.8', `[alpha] four translucent alphas of one oklch() are a cluster (got ${J(h.notes.map((x) => x.id))})`)
  h = read(P('a', '#aabbcc') + P('a-50', '#aabbcc80') + P('b-50', '#aabbcd80') + P('b-25', '#aabbcd40') + P('b-10', '#aabbcd1a') + P('c-51', '#aabbce82'), '')
  expect(h.notes.length === 0, '[alpha] colours one channel apart are different colours: their levels are neither added up nor compared')
  // ...and said on the doctor line, when there is one
  const skip = mk('skip')
  w(skip, '.dna/identity.yaml', `palette:\n${P('a1', '#aabbcc80') + P('a2', '#aabbcc40') + P('a3', '#aabbcc1a') + P('a4', '#aabbcccc') + P('rel', 'hsl(var(--brand))') + P('font-sans', "'Inter', sans-serif")}scales:\n  type:\n  spacing: { value: "4", from: code, at: 2026-01-01 }\nfamilies:\n  allowed: []\n`)
  const sc = await healthCheck(skip)
  expect(sc.detail.endsWith('; 1 palette entry is not compared for alpha (written as a colour, but not one dna reads channels from)') && sc.identityHealth.alphaSkipped === 1, `[alpha] the doctor line says how many colours were left out (got: ${sc.detail})`)
  // acknowledging one cluster leaves another
  h = read([1, 2].map((k) => P(`c${k}`, `#00000${k}cc`) + P(`c${k}a`, `#00000${k}80`) + P(`c${k}b`, `#00000${k}40`) + P(`c${k}c`, `#00000${k}1a`)).join(''), '', '', { identityHealth: { acknowledge: [{ id: 'alpha-cluster:#000001:0.1,0.25,0.5,0.8', reason: 'overlay ramp' }] } })
  expect(J(h.notes.map((x) => x.id)) === J(['alpha-cluster:#000002:0.1,0.25,0.5,0.8']) && h.acknowledged.length === 1 && h.problems.length === 0, '[alpha] one note per colour: acknowledging one cluster leaves the other listed')
}

// ── 4. nothing to say → nothing said ─────────────────────────────────────────────────
{
  const root = mk('clean')
  w(root, 'ui/a.css', [':root { --ink: #112233; --ink-50: rgba(17, 34, 51, 0.5); --paper: #ffffff; }', repeat(2, (i) => `.a${i} { color: var(--ink); font-size: 14px; }`), repeat(2, (i) => `.b${i} { font-size: 16px; padding: 8px; }`), repeat(2, (i) => `.c${i} { font-size: 24px; }`), ''].join('\n'))
  const d = dnaIn(root)
  const start = d(['start', '--yes'])
  const result = await runDoctor({ root })
  const text = d(['doctor'])
  expect(!result.checks.some((c) => c.id === 'identity-health') && !/health/.test(text.out) && !/health/.test(d(['doctor', '--json']).out), '[clean] a small clean identity: no check, nothing in the text or the JSON')
  expect(!/health/.test(start.out) && !/health/.test(d(['start', '--yes', '--force']).out), '[clean] ...and no pointer from dna start')
  // the rest of doctor is what it is without the section: the same lines, the same summary
  const withNote = await runDoctor({ root: tmp })
  expect(J(withNote.checks.filter((c) => c.id !== 'identity-health' && c.id !== 'unreviewed-values').map((c) => c.id)) === J(result.checks.map((c) => c.id)), '[clean] the section is one appended check; the others are the same list')
  // the pointer reads the identity this run wrote, not the one it replaced
  fs.appendFileSync(path.join(root, 'ui/a.css'), '.n1 { font-size: 15px; }\n.n2 { font-size: 15px; }\n')
  expect(d(['start', '--yes', '--force']).out.includes(POINTER(1)) && (await healthCheck(root)).identityHealth.notes[0].id === 'type-scale:14,15,16,24', '[start] a --force that brings the first note prints the pointer on that run')
  fs.writeFileSync(path.join(root, 'ui/a.css'), fs.readFileSync(path.join(root, 'ui/a.css'), 'utf8').replace(/\.n\d .*\n/g, ''))
  expect(!/health/.test(d(['start', '--yes', '--force']).out) && (await healthCheck(root)) === undefined, '[start] ...and the one that removes it prints none')
  // the config key alone brings the line, as an ok
  w(root, 'ds-lint.config.json', J({ includePaths: ['ui'], tokenSources: ['ui/a.css'], identityHealth: {} }))
  const c = await healthCheck(root)
  expect(c.status === 'ok' && c.detail === 'no identity health notes' && c.fix === null && section(d(['doctor']).out).length === 1, '[clean] with the config key set the line is there, ok, with nothing under it')
  expect(!/health/.test(d(['start', '--yes', '--force']).out), '[clean] ...still no pointer')
  w(root, 'ds-lint.config.json', J({ includePaths: ['ui'], tokenSources: ['ui/a.css'], identityHealth: { bogus: 1 } }))
  const bad = await healthCheck(root)
  expect(bad.status === 'warn' && bad.detail.startsWith('no identity health notes. "identityHealth.bogus" is not a known key') && bad.fix.startsWith('correct "identityHealth"'), `[clean] a key that does nothing is a warn even with no note (got: ${bad.detail})`)
  // no identity at all
  const none = mk('none')
  w(none, 'ui/a.css', '.a { font-size: 10px; }\n')
  expect((await healthCheck(none)) === undefined && !/health/.test(dnaIn(none)(['doctor']).out), '[empty] no identity → no check')
  // #298 — a malformed key is a mistake in the config with or without an identity
  w(none, 'ds-lint.config.json', J({ includePaths: ['ui'], identityHealth: { minTextSize: 11, acknowledge: [{ id: 'small-text:10', reason: 'labels' }] } }))
  expect((await healthCheck(none)) === undefined && !/health/.test(dnaIn(none)(['doctor']).out), '[empty] no identity and a well-formed key → still no check')
  w(none, 'ds-lint.config.json', J({ includePaths: ['ui'], identityHealth: { bogus: 1, minTextSize: 'big' } }))
  const noId = await healthCheck(none)
  expect(noId?.status === 'warn' && noId.detail === 'no identity yet, so "identityHealth" is not applied — and part of it does nothing: "identityHealth.bogus" is not a known key — it does nothing (the keys are typeStepGap, maxTypeSteps, minTextSize, maxAlphaLevels, alphaGap, maxFontFamilies, acknowledge); "identityHealth.minTextSize" ("big") is not a number of 0 or more — the default 12 is used' && noId.fix.startsWith('correct "identityHealth"') && !('identityHealth' in noId),
    `[empty] no identity and a malformed key → a warn naming each part (got: ${noId?.detail})`)
  expect(/⚠ identity-health: no identity yet/.test(dnaIn(none)(['doctor']).out) && !fs.existsSync(path.join(none, '.dna')), '[empty] ...in the text too, and nothing is written')
}

for (const d of tmps) fs.rmSync(d, { recursive: true, force: true })
if (failures) { console.log(`\n✗ identity-health: ${failures} check(s) failed`); process.exit(1) }
console.log('\n✓ identity-health: all checks passed')
