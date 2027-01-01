#!/usr/bin/env node
/**
 * Issue #359 (ADR-0005) — ONE rule for "needs review". The identity's `# … REVIEW` notes and
 * `dna doctor`'s `unreviewed-values` used two criteria: an on-grid spacing step seen once had
 * REVIEW and was not listed, an off-grid one seen 3× was listed with no REVIEW, and colours,
 * Tailwind colour families and fonts had REVIEW and never reached doctor. Both now ask
 * core/backlog.mjs (`reviewCandidates`, `makeDecisionReader`, `ignoreDecision`):
 *
 *   [repro]      the field report: a hex seen only under an ignore is not recorded at all (#692,
 *                E6: an ignore never adds to the identity — with a reason or without), and named;
 *                `white` / `black` and a font are REVIEW and listed with what keeps them
 *   [spacing]    an on-grid step seen once: no REVIEW, not listed; an off-grid one seen 3×: both
 *   [allow] [declared] [families] [ignore]
 *                each decision clears the note and the list; an ignore with no reason, one for
 *                another rule, and one that leaves a usage bare do not
 *   [usages]     "every usage" is every usage the note counts — a bare one in another file keeps it
 *   [hand-note]  a hand-written comment is kept byte for byte and decides nothing
 *   [count]      `dna check`'s closing count is doctor's total
 *   [rule-off]   an axis whose rule is off is not questioned, in either place
 *   [upgrade]    `--force` over an identity written before the rule names each REVIEW note it
 *                adds, removes or replaces with a reason, and removes (named) a value an older dna
 *                recorded from ignored uses only (#692); a second `--force` is a fixed point
 *   [agree]      on every project here, the REVIEW lines are exactly doctor's entries
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { oldEngine } from './fixtures/old-engine.mjs'

const DNA_BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'dna.mjs')
let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
const J = (v) => JSON.stringify(v)
console.log('\none-review-rule (issue #359) — the identity\'s REVIEW notes and doctor\'s unreviewed-values are one rule')

const tmps = []
const w = (root, rel, text) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), text) }
const CONFIG = { includePaths: ['ui'], tokenSources: ['ui/**/*.css'] }
function project(name, files, config = CONFIG) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `dna-review-${name}-`)))
  tmps.push(root)
  w(root, 'ds-lint.config.json', JSON.stringify(config, null, 2) + '\n')
  for (const [f, c] of Object.entries(files)) w(root, f, c)
  return root
}
const dna = (root, args) => {
  const r = spawnSync(process.execPath, [DNA_BIN, ...oldEngine(args)], { cwd: root, encoding: 'utf8' })
  return { out: r.stdout + r.stderr, code: r.status }
}
const identityOf = (root) => fs.readFileSync(path.join(root, '.dna/identity.yaml'), 'utf8')
const lineOf = (root, key) => identityOf(root).split('\n').find((l) => new RegExp(`^\\s*(- )?${key.replace(/[.#]/g, '\\$&')}(:|\\s|$)`).test(l)) ?? ''
const doctorOf = (root) => {
  const checks = JSON.parse(dna(root, ['doctor', '--json']).out).checks ?? []
  return checks.find((c) => c.id === 'unreviewed-values')?.unreviewedValues ?? { total: 0, counts: {}, ignored: 0, values: [] }
}
const listed = (root) => doctorOf(root).values.map((v) => `${v.axis}:${v.value}`)
// The entries whose note says REVIEW, by name — as the identity file holds them
const reviewed = (root) => identityOf(root).split('\n').filter((l) => / — REVIEW: /.test(l)).map((l) => /^\s*(?:- )?([^\s:]+)/.exec(l)[1])
const closingCount = (root) => {
  const l = dna(root, ['check', '--audit', '--only=lint']).out.trimEnd().split('\n').pop()
  return /unreviewed/.test(l) ? Number(/ℹ (\d+) identity value/.exec(l)[1]) : 0
}
// [agree] — every REVIEW line is a doctor entry and every doctor entry a REVIEW line
const agree = (root, what) => {
  const doc = doctorOf(root)
  const names = doc.values.map((v) => v.entry.slice(v.entry.lastIndexOf('.') + 1)).sort()
  expect(J(reviewed(root).sort()) === J(names) && closingCount(root) === doc.total,
    `[agree] ${what}: the REVIEW notes are exactly doctor's entries, and dna check counts the same (REVIEW ${J(reviewed(root).sort())}, doctor ${J(names)}, check ${closingCount(root)})`)
}

const IGNORED_HEX = '.a {\n/* ds-lint-ignore-next-line color-family-allowlist — one deliberate hex */\nbackground: #0c2b16;\n}\n'
const FAMILIES = 'export const X = () => <div className="text-white bg-black/40" style={{ fontFamily: "Inter" }} />\n'

// ── [repro] the field report ─────────────────────────────────────────────────────────────
{
  const root = project('repro', { 'ui/a.css': IGNORED_HEX, 'ui/x.tsx': FAMILIES })
  const first = dna(root, ['start', '--yes']).out
  expect(lineOf(root, 'green-dark') === '' && /ignored-only-usage: #0c2b16 — seen once in usage, every use on a line a ds-lint-ignore covers — not recorded/.test(first),
    `[repro] #692 (E6): the hex seen only under an ignore is not recorded, and the run names it (got ${lineOf(root, 'green-dark')})`)
  const doc = doctorOf(root)
  expect(J(listed(root)) === J(['families:white', 'families:black', 'fonts:Inter']) && doc.ignored === 0,
    `[repro] doctor lists white and black (families) and Inter (fonts); the hex is no entry to leave out (got ${J(listed(root))}, ignored ${doc.ignored})`)
  const keep = Object.fromEntries(doc.values.map((v) => [v.value, v.keep]))
  expect(keep.white === 'dna allow family white --why "…"' && keep.Inter === 'dna allow font "Inter" --why "…"',
    `[repro] each listed value carries what keeps it — a family \`dna allow family\` (#360), a font \`dna allow font\` (got ${J(keep)})`)
  expect(/^ {4}- white +# seen 1× in usage — REVIEW: keep or drop$/m.test(identityOf(root)) && /# seen 1× in usage — REVIEW: keep or drop$/.test(lineOf(root, 'inter')),
    '[repro] white, black and Inter carry REVIEW')
  agree(root, 'repro')
  const text = dna(root, ['doctor']).out
  expect(/^ {6}families — a Tailwind colour family the config does not list:$/m.test(text) && /^ {10}"Inter" +1 use in 1 file +ui\/x\.tsx:1 +dna allow font "Inter" --why "…"$/m.test(text),
    `[repro] doctor's text groups the new axes and shows a font as recorded (got ${J(text.split('\n').filter((l) => /^ {6,}/.test(l) && /families|Inter/.test(l)))})`)

  // the same ignore with no reason decides nothing
  w(root, 'ui/a.css', IGNORED_HEX.replace(' — one deliberate hex', ''))
  const noReason = dna(root, ['start', '--force', '--yes']).out
  const hex = doctorOf(root).values.find((v) => v.axis === 'palette')
  expect(lineOf(root, 'green-dark') === '' && hex === undefined && /ignored-only-usage: #0c2b16/.test(noReason),
    `[ignore] #692 (E6): an ignore with no reason adds nothing to the identity either — not recorded, not listed, named (got ${lineOf(root, 'green-dark')} / ${J(hex)})`)
  agree(root, 'reason-less ignore')
}

// ── [spacing] on the grid vs off it ──────────────────────────────────────────────────────
{
  const root = project('spacing', { 'ui/a.css': '.a { padding: 8px; }\n.b { margin: 13px; }\n.c { margin: 13px 13px; }\n' })
  dna(root, ['start', '--yes'])
  expect(/# seen once$/.test(lineOf(root, 'spacing-8')) && !listed(root).includes('spacing:8'), `[spacing] an on-grid step seen once: no REVIEW, not listed (got ${lineOf(root, 'spacing-8')})`)
  expect(/# seen 3× — REVIEW: delete if outlier, keep if real step$/.test(lineOf(root, 'spacing-13')) && listed(root).includes('spacing:13'),
    `[spacing] an off-grid step seen 3×: REVIEW and listed (got ${lineOf(root, 'spacing-13')})`)
  agree(root, 'spacing')
  // every usage the note counts: `margin: 13px 13px` is two, on one ignored line
  w(root, 'ui/a.css', '.a { padding: 8px; }\n.b { margin: 13px; } /* ds-lint-ignore-line off-grid-spacing — the hero offset */\n.c { margin: 13px 13px; } /* ds-lint-ignore-line off-grid-spacing — the hero offset */\n')
  dna(root, ['start', '--force', '--yes'])
  expect(lineOf(root, 'spacing-13') === '' && !listed(root).includes('spacing:13'),
    `[ignore] #692 (E6): a spacing value whose three counted usages are all under an ignore is not recorded (got ${lineOf(root, 'spacing-13')})`)
  w(root, 'ui/a.css', '.a { padding: 8px; }\n.b { margin: 13px; } /* ds-lint-ignore-line off-grid-spacing — the hero offset */\n.c { margin: 13px 13px; } /* ds-lint-ignore-line arbitrary-values — wrong rule */\n')
  dna(root, ['start', '--force', '--yes'])
  expect(/— REVIEW: /.test(lineOf(root, 'spacing-13')) && listed(root).includes('spacing:13'), '[ignore] an ignore naming a rule that does not flag the value decides nothing')
  agree(root, 'wrong rule')
}

// ── [usages] a bare usage in another file keeps the value in review ──────────────────────
{
  const root = project('usages', { 'ui/t.css': ':root { --ink: #111111; }\n', 'ui/a.css': IGNORED_HEX, 'ui/b.tsx': 'export const B = () => <div className="bg-[#0c2b16]">x</div>\n' })
  dna(root, ['start', '--yes'])
  expect(/seen 2× in usage, declared nowhere — REVIEW: token or delete$/.test(lineOf(root, 'green-dark')) && listed(root).includes('palette:#0c2b16'),
    `[usages] one of the two counted usages is bare (a class in a TSX file): REVIEW, listed (got ${lineOf(root, 'green-dark')})`)
  agree(root, 'a bare usage elsewhere')
  // both decided, then a second `--force` keeps it decided (the ignore is read as the rule
  // flags the value before the identity records it, not only as it does after)
  w(root, 'ui/b.tsx', 'export const B = () => <div className="bg-[#0c2b16]">x</div> // ds-lint-ignore-line color-family-allowlist — one deliberate hex\n')
  dna(root, ['start', '--force', '--yes'])
  const once = identityOf(root)
  dna(root, ['start', '--force', '--yes'])
  expect(lineOf(root, 'green-dark') === '' && identityOf(root) === once && !listed(root).includes('palette:#0c2b16'),
    `[usages] #692 (E6): with every usage under an ignore it is no longer recorded, and stays out over another --force (got ${lineOf(root, 'green-dark')})`)
  agree(root, 'every usage ignored')
}

// ── [allow] [declared] [families] the other decisions ────────────────────────────────────
{
  const root = project('decisions', { 'ui/a.css': '.a { color: #0c2b16; }\n', 'ui/x.tsx': FAMILIES })
  dna(root, ['start', '--yes'])
  expect(listed(root).includes('palette:#0c2b16'), '[allow] (before: the colour is listed)')
  dna(root, ['allow', 'color', '#0c2b16', '--as', 'forest', '--why', 'the brand forest green'])
  expect(!listed(root).includes('palette:#0c2b16'), `[allow] \`dna allow color\` takes it out of doctor's list at once (got ${J(listed(root))})`)
  dna(root, ['start', '--force', '--yes'])
  expect(!/REVIEW/.test(lineOf(root, 'forest')) && !reviewed(root).includes('green-dark'), `[allow] ...and the next --force writes the adopted entry, with no REVIEW (got ${lineOf(root, 'forest')})`)
  // allowedFamilies — doctor reads the config at once; the note clears on --force
  fs.writeFileSync(path.join(root, 'ds-lint.config.json'), JSON.stringify({ ...CONFIG, rules: { 'color-family-allowlist': { allowedFamilies: ['white'] } } }, null, 2) + '\n')
  expect(!listed(root).includes('families:white') && listed(root).includes('families:black'), `[families] a family the config lists leaves doctor's list (got ${J(listed(root))})`)
  dna(root, ['start', '--force', '--yes'])
  expect(/^ {4}- white$/m.test(identityOf(root)) && /^ {4}- black +# seen 1× in usage — REVIEW: keep or drop$/m.test(identityOf(root)), '[families] ...and on --force its note goes, while black keeps REVIEW')
  agree(root, 'allow and allowedFamilies')
  // declared — a custom property holding the colour
  w(root, 'ui/tokens.css', ':root { --ink: #1d4ed8; }\n')
  w(root, 'ui/b.css', '.b { color: #1d4ed8; }\n')
  dna(root, ['start', '--force', '--yes'])
  expect(/# declared$/.test(lineOf(root, 'ink')) && !listed(root).some((v) => /1d4ed8/.test(v)), `[declared] a colour a custom property declares is recorded as declared: no REVIEW, not listed (got ${lineOf(root, 'ink')})`)
  agree(root, 'declared')
}

// ── [hand-note] a comment is no decision ─────────────────────────────────────────────────
{
  const root = project('hand', { 'ui/a.css': '.a { color: #0c2b16; margin: 13px; }\n' })
  dna(root, ['start', '--yes'])
  const was = lineOf(root, 'green-dark')
  fs.writeFileSync(path.join(root, '.dna/identity.yaml'), identityOf(root).replace(was, was.replace('# seen', '# keep: the brand green, agreed · seen')))
  dna(root, ['start', '--force', '--yes'])
  expect(lineOf(root, 'green-dark').endsWith('# keep: the brand green, agreed · seen 1× in usage, declared nowhere — REVIEW: token or delete') && listed(root).includes('palette:#0c2b16'),
    `[hand-note] the hand-written note is kept byte for byte; REVIEW stays and doctor still lists the value (got ${lineOf(root, 'green-dark')})`)
  agree(root, 'hand note')
}

// ── [rule-off] an axis whose rule is off is not questioned ───────────────────────────────
{
  const root = project('off', { 'ui/a.css': '.a { color: #0c2b16; margin: 13px; }\n', 'ui/x.tsx': FAMILIES }, { ...CONFIG, rules: { 'color-family-allowlist': { severity: 'off' } } })
  dna(root, ['start', '--yes'])
  expect(/# seen 1× in usage, declared nowhere$/.test(lineOf(root, 'green-dark')) && /^ {4}- white +# seen 1× in usage$/m.test(identityOf(root)) && J(listed(root)) === J(['spacing:13', 'fonts:Inter']),
    `[rule-off] color-family-allowlist off: colours and families carry their count only and are not listed; spacing and fonts still are (got ${lineOf(root, 'green-dark')} / ${J(listed(root))})`)
  agree(root, 'rule off')
}

// ── [upgrade] --force over an identity written by the old rule ───────────────────────────
{
  const root = project('upgrade', { 'ui/a.css': IGNORED_HEX + '.b { padding: 8px; margin: 13px; }\n.c { margin: 13px 13px; }\n' })
  dna(root, ['start', '--yes'])
  // what the old rule wrote: REVIEW on every step seen once and on every observed colour
  // (#692: an older dna also recorded the ignored hex — written here as it did, with the old rule's REVIEW)
  const old = identityOf(root)
    .replace(/^palette:.*$/m, (l) => `${l}\n  green-dark: { value: "#0c2b16", from: code, at: 2026-01-01 }   # seen 1× in usage, declared nowhere — REVIEW: token or delete`)
    .replace(/(spacing-8: .*# seen once)$/m, '$1 — REVIEW: delete if outlier, keep if real step')
    .replace(/(spacing-13: .*# seen 3×) — REVIEW: delete if outlier, keep if real step$/m, '$1')
  fs.writeFileSync(path.join(root, '.dna/identity.yaml'), old)
  const { out } = dna(root, ['start', '--force', '--yes'])
  // #411: a review-state change is an annotation change on its axis, one `~` line per entry
  // with the why — the run is not "identity unchanged"
  const block = out.split('\n').filter((l) => /^ {6}~ (green-dark|spacing-8|spacing-13):/.test(l)).map((l) => l.replace(/ — line \d+ on disk$/, ''))
  expect(J(block) === J([
    '      ~ spacing-8: REVIEW note removed (nothing for dna to question: not listed by `dna doctor`)',
    '      ~ spacing-13: REVIEW note added (not a multiple of 4)',
  ]), `[upgrade] --force names every REVIEW note it adds, removes or replaces with a reason (got ${J(block)})`)
  // #692 (E6): the hex an older dna recorded from its one ignored use is removed, and named
  expect(!/identity unchanged/.test(out) && /palette: 0 added, 1 removed/.test(out) && /^ {6}- green-dark/m.test(out) && /ignored-only-usage: #0c2b16/.test(out) && /spacingObserved: .* 2 annotation changed/.test(out) && !/REVIEW notes? changed/.test(out), `[upgrade] the run is not "identity unchanged"; the notes are counted in the axis lines and the ignored hex is removed, named (got ${J(out.split('\n').filter((l) => /identity|annotation changed|green-dark|removed/.test(l)))})`)
  const again = dna(root, ['start', '--force', '--yes']).out
  expect(!/REVIEW note/.test(again) && /identity unchanged/.test(again), '[upgrade] a second --force names nothing: the notes are a fixed point')
  agree(root, 'upgrade')
}

// ── [routed] a custom property aliasing the value is a declaration, not a usage ──────────
// (review round 1: start counted it as a usage no ignore could decide, doctor never saw it)
{
  const root = project('routed', {
    'ui/tokens.css': ':root { --scale13: 13px; --spacing-xs: var(--scale13); --scale6: 6px; --radius-card: var(--scale6); }\n',
    'ui/a.css': '.a {\n/* ds-lint-ignore-next-line off-grid-spacing — a reason */\nmargin: 13px;\n/* ds-lint-ignore-next-line arbitrary-values — a reason */\nborder-radius: 6px;\n}\n',
  })
  dna(root, ['start', '--yes'])
  expect(/# seen 2× — decided by ds-lint-ignore: "a reason"$/.test(lineOf(root, 'spacing-13')) && !listed(root).includes('spacing:13'),
    `[routed] spacing: a value seen once in code (ignored, with a reason) and once as a routed alias is decided, in the note and in doctor (got ${lineOf(root, 'spacing-13')} / ${J(listed(root))})`)
  expect(/# seen 2× — decided by ds-lint-ignore: "a reason"$/.test(lineOf(root, 'radius-6')) && !listed(root).includes('radius:6'),
    `[routed] radius: the same (got ${lineOf(root, 'radius-6')} / ${J(listed(root))})`)
  agree(root, 'routed aliases')
  dna(root, ['start', '--force', '--yes'])
  agree(root, 'routed aliases, after --force')
}

// ── [sources] every axis, every source: a usage in each is asked ─────────────────────────
// Per axis: A ignored (with a reason) in CSS and bare in TSX, B the other way round — both
// stay REVIEW — and C ignored in both, decided. A family is only ever a class: two TSX files.
{
  const R = '— r'
  const css = [
    `.s1 { margin: 13px; } /* ds-lint-ignore-line off-grid-spacing ${R} */`, '.s2 { margin: 17px; }', `.s3 { margin: 21px; } /* ds-lint-ignore-line off-grid-spacing ${R} */`,
    `.r1 { border-radius: 6px; } /* ds-lint-ignore-line arbitrary-values ${R} */`, '.r2 { border-radius: 10px; }', `.r3 { border-radius: 14px; } /* ds-lint-ignore-line arbitrary-values ${R} */`,
    `.t1 { font-size: 15px; } /* ds-lint-ignore-line arbitrary-values ${R} */`, '.t2 { font-size: 19px; }', `.t3 { font-size: 23px; } /* ds-lint-ignore-line arbitrary-values ${R} */`,
    `.c1 { color: #0c2b16; } /* ds-lint-ignore-line color-family-allowlist ${R} */`, '.c2 { color: #1d4ed8; }', `.c3 { color: #7c3aed; } /* ds-lint-ignore-line color-family-allowlist ${R} */`,
    `.f1 { font-family: "Alpha Sans"; } /* ds-lint-ignore-line font-family-allowlist ${R} */`, '.f2 { font-family: "Beta Sans"; }', `.f3 { font-family: "Gamma Sans"; } /* ds-lint-ignore-line font-family-allowlist ${R} */`,
    '',
  ].join('\n')
  const ig = (rule) => ` // ds-lint-ignore-line ${rule} ${R}`
  const tsx = [
    'export const A = () => <div className="m-[13px] rounded-[6px] text-[15px] bg-[#0c2b16]" />',
    `export const B = () => <div className="m-[17px] rounded-[10px] text-[19px] bg-[#1d4ed8]" />${ig('arbitrary-values,color-family-allowlist')}`,
    `export const C = () => <div className="m-[21px] rounded-[14px] text-[23px] bg-[#7c3aed]" />${ig('arbitrary-values,color-family-allowlist')}`,
    'export const FA = () => <div style={{ fontFamily: "Alpha Sans" }} />',
    `export const FB = () => <div style={{ fontFamily: "Beta Sans" }} />${ig('font-family-allowlist')}`,
    `export const FC = () => <div style={{ fontFamily: "Gamma Sans" }} />${ig('font-family-allowlist')}`,
    `export const K1 = () => <div className="text-rose-500 text-teal-500" />${ig('color-family-allowlist')}`,
    '',
  ].join('\n')
  const root = project('sources', { 'ui/a.css': css, 'ui/b.tsx': tsx, 'ui/c.tsx': 'export const K2 = () => <div className="text-rose-500" />\n' })
  dna(root, ['start', '--yes'])
  // #692 (E6): ignored in both is not recorded at all
  const state = (key) => { const l = lineOf(root, key); return / — REVIEW: /.test(l) ? 'review' : l === '' ? 'not recorded' : `? ${l}` }
  const want = {
    'spacing-13': 'review', 'spacing-17': 'review', 'spacing-21': 'not recorded',
    'radius-6': 'review', 'radius-10': 'review', 'radius-14': 'not recorded',
    'step-15': 'review', 'step-19': 'review', 'step-23': 'not recorded',
    'green-dark': 'review', 'blue': 'review', indigo: 'not recorded',
    'alpha-sans': 'review', 'beta-sans': 'review', 'gamma-sans': 'not recorded',
    rose: 'review', teal: 'not recorded',
  }
  const got = Object.fromEntries(Object.keys(want).map((k) => [k, state(k)]))
  expect(J(got) === J(want), `[sources] each axis and source: a bare usage in the other source keeps REVIEW, ignored in both is not recorded (got ${J(got)})`)
  agree(root, 'every axis, every source')
}

// ── [undo] a decision undone by a bare usage is named by --force ─────────────────────────
{
  const root = project('undo', { 'ui/t.css': ':root { --ink: #111111; }\n', 'ui/a.css': IGNORED_HEX })
  dna(root, ['start', '--yes'])
  w(root, 'ui/b.css', '.b { color: #0c2b16; }\n')
  const { out } = dna(root, ['start', '--force', '--yes'])
  expect(/^ {6}\+ green-dark/m.test(out) && /declared nowhere — REVIEW: token or delete$/.test(lineOf(root, 'green-dark')),
    `[undo] a bare second usage records the value (#692: not before), in REVIEW, and --force names it (got ${J(out.split('\n').filter((l) => /green-dark|REVIEW note/.test(l)))})`)
  agree(root, 'decision undone')
}

// ── [crlf] a reason in a block comment on a CRLF line is the reason, not `reason */` ─────
{
  // #692 (E6): the value is not recorded, so the reason is read where it is kept — the decision ledger
  const root = project('crlf', { 'ui/t.css': ':root { --ink: #111111; }\n', 'ui/a.css': '.a {\r\n/* ds-lint-ignore-next-line color-family-allowlist — one deliberate hex */\r\nbackground: #0c2b16;\r\n}\r\n' })
  dna(root, ['start', '--yes'])
  dna(root, ['check', '--audit', '--record'])
  const ign = fs.readFileSync(path.join(root, '.dna/decisions.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).find((d) => d.type === 'ignore')
  expect(lineOf(root, 'green-dark') === '' && ign?.reason === 'one deliberate hex', `[crlf] the reason is read without the comment's closing \`*/\` (got ${J(ign)})`)
}

for (const d of tmps) fs.rmSync(d, { recursive: true, force: true })
console.log(failures ? `\n✗ one-review-rule: ${failures} check(s) failed\n` : '\n✓ one-review-rule: all checks passed\n')
process.exit(failures ? 1 : 0)
