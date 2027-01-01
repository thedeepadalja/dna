#!/usr/bin/env node
/**
 * Issue #444 (split from #425 items 8 and 12), founder decisions 2026-10-23.
 *
 * 1. A `provenanceSeed` file outside the project.
 *   [refuse]   `dna allow` does not CREATE a seed file outside the project (`../x.jsonl`): one
 *              named line, exit 1, nothing written — identity, ledger and seed — on a value
 *              axis and on `family`.
 *   [link]     a seed path inside the project that a symlink takes outside counts as outside:
 *              a folder link and a file link whose target does not exist yet, both refused.
 *   [append]   one outside the project that exists is appended to, and the output gives its
 *              real path (symlinks followed) and says it is outside the project.
 *   [inside]   a missing seed inside the project is still created, said as before.
 *   [start]    `dna start` and `dna doctor` say a missing outside seed is outside the project,
 *              with its real path, and `dna allow` will not create it; inside, as before.
 * 2. Observed scales (`scales.spacingObserved`, `scales.fontSizeObserved`) are always `from: code`.
 *   [adopted]  an adopted spacing entry consults no seed: a hand from: figma is kept.
 *   [reason]   a hand reason survives its observed `from` being turned back; a seed's goes.
 *   [header]   the identity header says so; an identity with the old header migrates once,
 *              named, then reaches a fixed point.
 *   [force]    a hand `from: design` is turned back, and the line says why and what to run.
 *   [backlog]  doctor's `unreviewed-values` reads such an entry as observed, as `dna start` does.
 *   [notes]    #413's `review-notes` compares it like any other observation, on fontSizeObserved
 *              too: REVIEW kept → no line; REVIEW removed → the line names it, as --force does.
 *   [seeded]   no seed rule applies to them: an exact rule and a glob are skipped there and
 *              named once; the glob still applies to another block; an entry an earlier dna
 *              stamped goes back to from: code on --force, named; then a fixed point.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { runAllow, runDoctor } from '../core/index.mjs'

const DNA_BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'dna.mjs')
let failures = 0
const expect = (cond, msg, detail) => { if (!cond) { failures++; console.log(`  ✗ ${msg}${detail ? `\n      got: ${detail()}` : ''}`) } else console.log(`  ✓ ${msg}`) }
const J = (v) => JSON.stringify(v)
console.log('\nseed-outside-observed-from (issue #444) — a seed file outside the project; observed scales are always from: code')

const tmps = []
const w = (root, rel, text) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), text) }
// A project at <parent>/proj, so `../x.jsonl` lands in a folder of the test's own.
function project(name, cfg = {}, files = {}) {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), `dna-444-${name}-`))
  tmps.push(parent)
  const root = path.join(parent, 'proj')
  w(root, 'ds-lint.config.json', J({ includePaths: ['ui'], tokenSources: ['ui/tokens.css'], ...cfg }))
  w(root, 'ui/tokens.css', ':root{--ink:#111111}\n')
  for (const [f, c] of Object.entries({ 'ui/a.css': '.a{padding:13px}\n.b{padding:13px}\n', ...files })) w(root, f, c)
  return { parent, root }
}
const dna = (root, args) => {
  const r = spawnSync(process.execPath, [DNA_BIN, ...args], { cwd: root, encoding: 'utf8' })
  return { out: r.stdout + r.stderr, code: r.status }
}
const idPath = (root) => path.join(root, '.dna/identity.yaml')
const idText = (root) => fs.readFileSync(idPath(root), 'utf8')
const ledger = (root) => path.join(root, '.dna/decisions.jsonl')
const read = (p) => { try { return fs.readFileSync(p, 'utf8') } catch { return null } }
const WHY = 'deliberate, design review 7'
const REFUSAL = (seed) => `✗ provenanceSeed ${J(seed)} is outside the project — dna will not create it; create it yourself or point it inside the project`

// ── 1. [refuse] ───────────────────────────────────────────────────────────────────────────
for (const [axis, value, as] of [['type', '13', undefined], ['radius', '13', 'r13'], ['color', '#123456', 'brandx'], ['font', 'Foo Sans', undefined], ['spacing', '13', undefined], ['family', 'teal', undefined]]) {
  const { parent, root } = project(`refuse-${axis}`, { provenanceSeed: '../x.jsonl', rules: { 'color-family-allowlist': { severity: 'error', allowedFamilies: [] } } }, { 'ui/f.css': '.f{font-family:Inter,sans-serif}\n' })
  dna(root, ['start', '--yes'])
  const before = { id: idText(root), ledger: read(ledger(root)), cfg: read(path.join(root, 'ds-lint.config.json')) }
  const r = await runAllow({ everywhere: true, root, axis, valueArg: value, as, why: WHY, yes: true })
  const first = r.message.split('\n')[0]
  expect(r.code === 1 && first === REFUSAL('../x.jsonl'), `[refuse] ${axis}: the named refusal, exit 1`, () => `${r.code} ${r.message}`)
  expect(r.message.includes(`(${fs.realpathSync(parent)}${path.sep}x.jsonl)`) && /Nothing was written/.test(r.message), `[refuse] ${axis}: it gives the real path and says nothing was written`, () => r.message)
  expect(!fs.existsSync(path.join(parent, 'x.jsonl')), `[refuse] ${axis}: the seed file was not created`)
  expect(idText(root) === before.id && read(ledger(root)) === before.ledger && read(path.join(root, 'ds-lint.config.json')) === before.cfg, `[refuse] ${axis}: identity, ledger and config unchanged`)
}

// ── 1. [refuse] only a run that would CREATE the seed ────────────────────────────────────
{
  // adopted with no seed configured; then the config points at a missing seed outside the project
  const { parent, root } = project('refuse-noop')
  dna(root, ['start', '--yes'])
  const first = await runAllow({ everywhere: true, root, axis: 'type', valueArg: '13', why: WHY })
  expect(first.code === 0, '[refuse] setup: 13 adopted with no seed configured', () => first.message)
  w(root, 'ds-lint.config.json', J({ includePaths: ['ui'], tokenSources: ['ui/tokens.css'], provenanceSeed: '../x.jsonl' }))
  const noop = await runAllow({ everywhere: true, root, axis: 'type', valueArg: '13', why: WHY })
  expect(noop.code === 0 && noop.status === 'no-op' && /already legal/.test(noop.message) && !fs.existsSync(path.join(parent, 'x.jsonl')), '[refuse] a run that writes nothing ("already legal") is not stopped by it', () => noop.message)
  // the decision lost from the ledger: the re-run records it, and writes no seed line
  fs.rmSync(ledger(root))
  const lost = await runAllow({ everywhere: true, root, axis: 'type', valueArg: '13', why: WHY })
  expect(lost.code === 0 && /the decision is recorded now/.test(lost.message) && /"rule":"scales.type.step-13"/.test(read(ledger(root)) ?? '') && !fs.existsSync(path.join(parent, 'x.jsonl')), '[refuse] a run that records a lost decision and writes no seed line is not stopped by it', () => lost.message)
  // #399's refusals are unchanged: a seed that is a directory stops even a no-op run
  fs.mkdirSync(path.join(parent, 'x.jsonl'))
  const dir = await runAllow({ everywhere: true, root, axis: 'type', valueArg: '13', why: WHY })
  expect(dir.code === 1 && /is a directory, not a JSONL file — nothing was written/.test(dir.message), '[refuse] #399: a seed that is a directory still stops the run', () => dir.message)
}

// ── 1. [link] ─────────────────────────────────────────────────────────────────────────────
{
  // a folder inside the project that is a link to a folder outside it
  const { parent, root } = project('link-dir', { provenanceSeed: 'design/seed.jsonl' })
  fs.mkdirSync(path.join(parent, 'shared'))
  fs.symlinkSync(path.join(parent, 'shared'), path.join(root, 'design'))
  dna(root, ['start', '--yes'])
  const before = idText(root)
  const r = await runAllow({ everywhere: true, root, axis: 'type', valueArg: '13', why: WHY })
  expect(r.code === 1 && r.message.split('\n')[0] === REFUSAL('design/seed.jsonl') && r.message.includes(`through a symlink: it resolves to ${fs.realpathSync(parent)}${path.sep}shared${path.sep}seed.jsonl`), '[link] a seed inside the project whose folder links outside is refused, the link named', () => r.message)
  expect(!fs.existsSync(path.join(parent, 'shared', 'seed.jsonl')) && idText(root) === before && read(ledger(root)) == null, '[link] ...nothing written')
  // #653 — now it exists out there: still refused (a repository file cannot send dna's writes outside
  // the repository), named by its real path, nothing written
  const seedText = '{"rule":"palette.ink","from":"design","at":"2026-01-01"}\n'
  fs.writeFileSync(path.join(parent, 'shared', 'seed.jsonl'), seedText)
  const ok = await runAllow({ everywhere: true, root, axis: 'type', valueArg: '13', why: WHY })
  const real = fs.realpathSync(path.join(parent, 'shared', 'seed.jsonl'))
  expect(ok.code === 1 && ok.message.includes(`through a symlink: it resolves to ${real}`) && /dna will not append to it/.test(ok.message) && /Nothing was written/.test(ok.message), '[link] once it exists it is refused too (#653), named by its real path', () => ok.message)
  expect(read(real) === seedText && idText(root) === before, '[link] ...nothing added, identity unchanged')
}
{
  // a file link inside the project whose target, outside, does not exist yet (an append would create it)
  const { parent, root } = project('link-file', { provenanceSeed: 'seed.jsonl' })
  fs.symlinkSync(path.join(parent, 'target.jsonl'), path.join(root, 'seed.jsonl'))
  dna(root, ['start', '--yes'])
  const r = await runAllow({ everywhere: true, root, axis: 'type', valueArg: '13', why: WHY })
  expect(r.code === 1 && r.message.split('\n')[0] === REFUSAL('seed.jsonl') && !fs.existsSync(path.join(parent, 'target.jsonl')), '[link] a dangling file link to outside is refused, its target not created', () => r.message)
  // a link inside the project to a file inside it: #685 — dna appends through no link, inside or out
  const { root: r2 } = project('link-inside', { provenanceSeed: 'seed.jsonl' })
  w(r2, 'docs/real.jsonl', '')
  fs.symlinkSync(path.join(r2, 'docs/real.jsonl'), path.join(r2, 'seed.jsonl'))
  dna(r2, ['start', '--yes'])
  const in2 = await runAllow({ everywhere: true, root: r2, axis: 'type', valueArg: '13', why: WHY })
  expect(in2.code === 1 && /seed\.jsonl is a link \(to docs\/real\.jsonl\) — dna writes nothing through a link inside the repository/.test(in2.message) && fs.readFileSync(path.join(r2, 'docs/real.jsonl'), 'utf8') === '' && !/outside the project/.test(in2.message), '[link] a seed link that stays inside the project is not appended through (#685): named, its target unchanged', () => in2.message)
}

// ── 1. [append] ───────────────────────────────────────────────────────────────────────────
{
  const { parent, root } = project('append', { provenanceSeed: '../x.jsonl' })
  fs.writeFileSync(path.join(parent, 'x.jsonl'), '{"rule":"palette.ink","from":"design","at":"2026-01-01"}\n')
  dna(root, ['start', '--yes'])
  const r = await runAllow({ everywhere: true, root, axis: 'type', valueArg: '13', why: WHY })
  const real = fs.realpathSync(path.join(parent, 'x.jsonl'))
  expect(r.code === 1 && r.message.includes(`is outside the project (${real}) — dna will not append to it`) && /Nothing was written/.test(r.message), '[append] #653: an existing seed outside the project is not appended to: refused, its real path named', () => r.message)
  expect(read(real).split('\n').filter(Boolean).length === 1, '[append] ...the seed is as it was')
}

// ── 1. [inside] ───────────────────────────────────────────────────────────────────────────
{
  const { root } = project('inside', { provenanceSeed: 'docs/seed.jsonl' })
  dna(root, ['start', '--yes'])
  const r = await runAllow({ everywhere: true, root, axis: 'type', valueArg: '13', why: WHY })
  expect(r.code === 0 && r.message.includes('\n  seed line appended → docs/seed.jsonl (the file did not exist, so it was created with this one line)') && !/outside the project/.test(r.message), '[inside] a missing seed inside the project is created, said as before', () => r.message)
}

// ── 1. [start] / doctor ───────────────────────────────────────────────────────────────────
{
  const { parent, root } = project('start-out', { provenanceSeed: '../x.jsonl' })
  const s = dna(root, ['start', '--yes'])
  const real = `${fs.realpathSync(parent)}${path.sep}x.jsonl`
  expect(s.out.includes(`⚠ provenanceSeed "../x.jsonl" does not exist — no seed rules were applied; create the file, or correct the path in your ds-lint config (it is outside the project, at ${real}: \`dna allow\` will not create it there — create it yourself or point it inside the project)`), '[start] dna start names a missing outside seed as outside, with its real path', () => s.out)
  const d = (await runDoctor({ root })).checks.find((c) => c.id === 'provenance-seed')
  expect(d?.status === 'warn' && d.detail.endsWith(`; it is outside the project, at ${real}, so \`dna allow\` will not create it there`) && d.fix.startsWith(`create ${real} yourself`) && d.provenanceSeed.outside === real, '[start] dna doctor says the same, and carries `outside`', () => J(d))
  const { root: inRoot } = project('start-in', { provenanceSeed: 'docs/seed.jsonl' })
  const si = dna(inRoot, ['start', '--yes'])
  expect(si.out.includes('⚠ provenanceSeed "docs/seed.jsonl" does not exist — no seed rules were applied; create the file, or correct the path in your ds-lint config\n'), '[start] inside the project: the line as before', () => si.out)
  const di = (await runDoctor({ root: inRoot })).checks.find((c) => c.id === 'provenance-seed')
  expect(di && !/outside/.test(di.detail + di.fix) && J(di.provenanceSeed) === J({ path: 'docs/seed.jsonl', problem: 'missing' }), '[start] ...and doctor\'s as before', () => J(di))
}

// ── 2. observed scales ────────────────────────────────────────────────────────────────────
const HEADER_NEW = '#     warn while a kept value differs from the code. The observed scales\n#     (`spacingObserved`, `fontSizeObserved`) are the exception: they record what\n#     the code does, so they are always `from: code` — a `from` typed there is\n#     turned back and no seed rule applies to them; record a decision with\n#     `dna allow` instead.\n'
const OBS = { 'ui/A.tsx': 'export const A = () => <div className="text-[17px]" />\n' }
const designOn = (text, names) => text.replace(new RegExp(`^( +(?:${names.join('|')}): \\{[^\\n]*?)from: code`, 'gm'), '$1from: design')
{
  const { root } = project('force', {}, OBS)
  dna(root, ['start', '--yes'])
  const fresh = idText(root)
  expect(/^#   • `from` is free text\./m.test(fresh) && fresh.includes(HEADER_NEW), '[header] the identity header says the observed scales are always from: code')
  expect(/spacing-13: .*from: code.*REVIEW/.test(fresh) && /js-fontSize-17: .*from: code.*REVIEW/.test(fresh), '[force] setup: both observed entries carry REVIEW')
  fs.writeFileSync(idPath(root), designOn(fresh, ['spacing-13', 'js-fontSize-17']))
  // doctor reads them as observations whatever `from` says
  const doc = await runDoctor({ root })
  const uv = doc.checks.find((c) => c.id === 'unreviewed-values')
  const entries = (uv?.unreviewedValues?.values ?? []).map((v) => v.entry)
  expect(entries.includes('scales.spacingObserved.spacing-13') && entries.includes('scales.fontSizeObserved.js-fontSize-17'), '[backlog] doctor lists a from: design observed entry as unreviewed, as dna start writes it', () => J(entries))
  expect(!doc.checks.find((c) => c.id === 'review-notes'), '[notes] REVIEW kept on a from: design observed entry: no review-notes line')
  const f = dna(root, ['start', '--force'])
  expect(f.out.includes('~ spacing-13: from: design, at: ') && f.out.includes(' → from: code, at: ') && f.out.includes(' — observed scales are always from: code — record a decision with dna allow instead (`dna allow spacing 13 --why "…"`)'), '[force] spacingObserved: the hand from is turned back, the line says why and what to run', () => f.out)
  expect(f.out.includes('~ js-fontSize-17: from: design, at: ') && f.out.includes(' — observed scales are always from: code — record a decision with dna allow instead (`dna allow type 17 --why "…"`)'), '[force] fontSizeObserved: the same', () => f.out)
  expect(!/~ (spacing-13|js-fontSize-17): .*REVIEW/.test(f.out), '[force] ...and neither REVIEW note changes')
  expect(/spacing-13: .*from: code.*REVIEW/.test(idText(root)) && /js-fontSize-17: .*from: code.*REVIEW/.test(idText(root)), '[force] the entries are from: code with their REVIEW notes')
  expect(/identity unchanged/.test(dna(root, ['start', '--force']).out), '[force] a second --force changes nothing')
}
{
  // [notes] fontSizeObserved (and spacingObserved) from: design with REVIEW taken off: the rule
  // wants it, so doctor names it, as the next --force does
  const { root } = project('notes', {}, OBS)
  dna(root, ['start', '--yes'])
  const text = designOn(idText(root), ['spacing-13', 'js-fontSize-17']).replace(/^( +(?:spacing-13|js-fontSize-17): [^\n]*?) — REVIEW: [^\n]*$/gm, '$1')
  fs.writeFileSync(idPath(root), text)
  const l = (await runDoctor({ root })).checks.find((c) => c.id === 'review-notes')
  const named = l ? l.reviewNotesStale.missing.map((x) => x.rule).sort() : []
  expect(J(named) === J(['scales.fontSizeObserved.js-fontSize-17', 'scales.spacingObserved.spacing-13']), '[notes] a from: design observed entry without REVIEW is flagged as missing it (fontSizeObserved and spacingObserved)', () => J(l))
  const f = dna(root, ['start', '--force'])
  expect(/~ js-fontSize-17: (REVIEW note added|no REVIEW → REVIEW)/.test(f.out) && /~ spacing-13: (REVIEW note added|no REVIEW → REVIEW)/.test(f.out), '[notes] ...as the next --force adds them', () => f.out)
  expect(!(await runDoctor({ root })).checks.find((c) => c.id === 'review-notes'), '[notes] after it the line is gone')
}
{
  // [seeded] no seed rule applies to the observed scales: an exact rule and a glob that would stamp
  // them are skipped there and named once each; a glob that also matches another block still applies
  // to it. An entry an earlier dna stamped is turned back on --force, named; then a fixed point.
  const SEED = [
    '{"rule":"scales.spacingObserved.spacing-13","from":"design","at":"2026-01-01","reason":"agreed"}',
    '{"rule":"scales.*","from":"figma"}',
  ].join('\n') + '\n'
  const { root } = project('seeded', { provenanceSeed: 'docs/seed.jsonl' }, { ...OBS, 'ui/a.css': '.a{padding:13px}\n.b{padding:13px;font-size:15px}\n', 'docs/seed.jsonl': SEED })
  const s1 = dna(root, ['start', '--yes'])
  const t = idText(root)
  expect(/spacing-13: \{[^}]*from: code[^}]*\}.*REVIEW/.test(t) && /js-fontSize-17: \{[^}]*from: code[^}]*\}.*REVIEW/.test(t), '[seeded] the observed entries are from: code (and carry REVIEW), under an exact rule and a glob', () => t)
  expect(/step-15: \{[^}]*from: figma/.test(t), '[seeded] the glob still applies to another block it matches (scales.type)', () => t)
  const skipLine = (r) => `  ⚠ seed rule ${J(r)} does not apply to observed scales (always from: code) — record a decision with dna allow instead`
  const said = s1.out.split('\n')
  expect(said.filter((l) => l === skipLine('scales.spacingObserved.spacing-13')).length === 1 && said.filter((l) => l === skipLine('scales.*')).length === 1, '[seeded] each rule is named once, in the exact words', () => s1.out)
  expect(!/dead seed rule[^\n]*spacing-13/.test(s1.out), '[seeded] the exact rule is not also called dead', () => s1.out)
  const doc = await runDoctor({ root })
  const entries = (doc.checks.find((c) => c.id === 'unreviewed-values')?.unreviewedValues?.values ?? []).map((v) => v.entry)
  expect(entries.includes('scales.spacingObserved.spacing-13') && entries.includes('scales.fontSizeObserved.js-fontSize-17') && !doc.checks.find((c) => c.id === 'review-notes'), '[seeded] doctor lists them, and review-notes agrees', () => J(entries))
  // an identity an earlier dna wrote, with the seed's stamps on the observed entries
  fs.writeFileSync(idPath(root), t
    .replace(/^( +spacing-13: \{ value: "13", )from: code, at: [0-9-]+/m, '$1from: design, at: 2026-01-01, reason: "agreed"')
    .replace(/^( +js-fontSize-17: \{ value: "17", )from: code/m, '$1from: figma'))
  const f = dna(root, ['start', '--force'])
  expect(/~ spacing-13: from: design, at: 2026-01-01, reason: agreed → from: code, at: [0-9-]+ — observed scales are always from: code — record a decision with dna allow instead \(`dna allow spacing 13 --why "…"`\)/.test(f.out) || /~ spacing-13: from: design, at: 2026-01-01 → from: code, at: [0-9-]+ — observed scales are always from: code — record a decision with dna allow instead \(`dna allow spacing 13 --why "…"`\)/.test(f.out), '[seeded] an entry an earlier dna stamped goes back to from: code, the diff names it with the clause', () => f.out)
  expect(/~ js-fontSize-17: from: figma, at: [0-9-]+ → from: code, at: [0-9-]+ — observed scales are always from: code/.test(f.out), '[seeded] ...the glob-stamped one too', () => f.out)
  expect(idText(root) === t, '[seeded] ...and the file is what a fresh run writes')
  expect(/identity unchanged/.test(dna(root, ['start', '--force']).out) && idText(root) === t, '[seeded] then a fixed point')
}
{
  // [adopted] an adopted spacing entry consults NO seed (its key has the observed scale's namespace):
  // a hand `from: figma` on it is kept under a same-`from` glob, and nothing contradictory is said
  const { root } = project('adopted-spacing')
  dna(root, ['start', '--yes'])
  const a = await runAllow({ everywhere: true, root, axis: 'spacing', valueArg: '13', why: WHY })
  expect(a.code === 0, '[adopted] setup: spacing 13 adopted', () => a.message)
  fs.writeFileSync(idPath(root), idText(root).replace(/^( +step-13: \{ value: "13", )from: "dna allow"/m, '$1from: figma'))
  expect(/step-13: \{ value: "13", from: figma/.test(idText(root)), '[adopted] setup: the adopted step is from: figma')
  w(root, 'docs/seed.jsonl', '{"rule":"scales.spacingObserved.*","from":"figma"}\n')
  w(root, 'ds-lint.config.json', J({ includePaths: ['ui'], tokenSources: ['ui/tokens.css'], provenanceSeed: 'docs/seed.jsonl' }))
  const f = dna(root, ['start', '--force'])
  expect(/^ +step-13: \{ value: "13", from: "?figma"?,/m.test(idText(root)), '[adopted] the hand from: figma adopted step is kept', () => idText(root))
  expect(!/would stamp/.test(f.out) && !(/would stamp/.test(f.out) && /does not apply to observed scales/.test(f.out)), '[adopted] ...and no "would stamp" line (nothing contradictory)', () => f.out)
  const again = await runAllow({ everywhere: true, root, axis: 'spacing', valueArg: '13', why: WHY })
  expect(again.code === 0 && /already legal/.test(again.message), '[adopted] dna allow reads it as adopted too ("already legal")', () => again.message)
  expect(/identity unchanged/.test(dna(root, ['start', '--force']).out), '[adopted] then a fixed point')
}
{
  // [adopted] ...and with a DIFFERENT `from` from the glob's, while the glob is also skipped on an
  // observed entry: kept, with no "would stamp" line beside the "does not apply" one
  const { root } = project('adopted-other', {}, { 'ui/b.css': '.c{margin:30px}\n' })
  dna(root, ['start', '--yes'])
  await runAllow({ everywhere: true, root, axis: 'spacing', valueArg: '13', why: WHY })
  fs.writeFileSync(idPath(root), idText(root).replace(/^( +step-13: \{ value: "13", )from: "dna allow"/m, '$1from: design'))
  w(root, 'docs/seed.jsonl', '{"rule":"scales.spacingObserved.*","from":"figma"}\n')
  w(root, 'ds-lint.config.json', J({ includePaths: ['ui'], tokenSources: ['ui/tokens.css'], provenanceSeed: 'docs/seed.jsonl' }))
  const f = dna(root, ['start', '--force'])
  expect(/^ +step-13: \{ value: "13", from: "?design"?,/m.test(idText(root)) && /does not apply to observed scales/.test(f.out) && !/would stamp/.test(f.out), '[adopted] a different hand from is kept, and only the "does not apply" line is said', () => f.out)
}
{
  // [reason] a hand reason on an observed entry survives its `from` being turned back; a reason an
  // earlier dna stamped from an exact seed rule (the seed the identity recorded) goes with the stamp
  const { root } = project('reason', {}, OBS)
  dna(root, ['start', '--yes'])
  fs.writeFileSync(idPath(root), idText(root).replace(/^( +spacing-13: \{ value: "13", )from: code(, at: [0-9-]+)/m, '$1from: design$2, reason: "mine"'))
  const f = dna(root, ['start', '--force'])
  expect(/^ +spacing-13: \{ value: "13", from: code, at: [0-9-]+, reason: "?mine"? \}/m.test(idText(root)) && /~ spacing-13: from: design, at: [0-9-]+, reason: mine → from: code/.test(f.out), '[reason] from: design, reason: "mine" → from: code, the reason kept', () => idText(root) + f.out)
  expect(/identity unchanged/.test(dna(root, ['start', '--force']).out), '[reason] ...then a fixed point')
  // the seed-stamped reason: an exact rule recorded in history, the identity holding its stamp
  const { root: r2 } = project('reason-seed', { provenanceSeed: 'docs/seed.jsonl' }, { ...OBS, 'docs/seed.jsonl': '{"rule":"scales.spacingObserved.spacing-13","from":"design","at":"2026-01-01","reason":"agreed"}\n' })
  dna(r2, ['start', '--yes'])
  fs.writeFileSync(idPath(r2), idText(r2).replace(/^( +spacing-13: \{ value: "13", )from: code, at: [0-9-]+/m, '$1from: design, at: 2026-01-01, reason: "agreed"'))
  dna(r2, ['start', '--force'])
  expect(/^ +spacing-13: \{ value: "13", from: code, at: [0-9-]+ \}/m.test(idText(r2)), '[reason] a reason an exact seed rule stamped goes with its from', () => idText(r2))
}
{
  // [header] an identity with the old header wording migrates once, named, then holds
  const { root } = project('header', {}, OBS)
  dna(root, ['start', '--yes'])
  const NEW = HEADER_NEW
  const cur = idText(root)
  expect(cur.includes(NEW), '[header] setup: the new wording is there')
  fs.writeFileSync(idPath(root), cur.replace(NEW, '#     warn while a kept value differs from the code.\n'))
  const once = dna(root, ['start', '--force'])
  // the old line is dna's own (SUPERSEDED_HEADER_LINES): no line named as a hand comment lost
  expect(once.out.includes('  identity unchanged (header text updated to the current dna wording)\n') && idText(root) === cur, '[header] the old wording is updated once, named, to the current one — and nothing else is said', () => once.out)
  expect(/identity unchanged/.test(dna(root, ['start', '--force']).out) && idText(root) === cur, '[header] ...and then it is a fixed point')
}

for (const d of tmps) fs.rmSync(d, { recursive: true, force: true })
console.log(failures ? `\n✗ seed-outside-observed-from: ${failures} failure(s).` : '\n✓ seed-outside-observed-from: all checks pass.')
process.exit(failures ? 1 : 0)
