#!/usr/bin/env node
/**
 * #409/#410 follow-ups (Lead decisions on the Builder's open points).
 *
 *   [header]       the identity header states the seed rule as built (exact rule: from/at/
 *                  reason; glob: from alone). A file carrying the previous wording is named once
 *                  ("header text updated to the current dna wording"), and the next `--force`
 *                  is a fixed point. `dna check` and `dna doctor` read the old header as dna's
 *                  own text, never as text dna does not read.
 *   [no-rule]      a seed line with no `rule`, or `"rule":""`, is named as an invalid line
 *                  (`"rule" is missing — line not applied`), not as the dead rule "undefined".
 *   [glob-stamp]   a hand fix kept under a glob says only the `from` the glob would stamp.
 *   [no-hatch]     a hand-written entry under a glob that the code does not declare, holding the
 *                  glob's `from` and a reason, is removed by `--force` (a reason alone does not
 *                  keep it, 0.2.25's unpublished escape hatch) and the diff names it.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { runLint, runDoctor, computeIdentity, IDENTITY_HEADER_LINES } from '../core/index.mjs'
import { startToolGroup } from '../mcp/tools/start-tools.mjs'

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '../bin/dna.mjs')
let failures = 0
const expect = (cond, msg, got) => { if (!cond) { failures++; console.log(`  ✗ ${msg}${got ? `\n      got: ${got()}` : ''}`) } else console.log(`  ✓ ${msg}`) }
console.log('\nseed-rule-followups — header wording, a seed line with no rule, a glob hand fix\'s stamp, no reason escape hatch')

const scratch = []
const mk = (tag) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), `dna-seedfu-${tag}-`)); scratch.push(d); return d }
const write = (root, files) => { for (const [f, t] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), t) } }
const ID = '.dna/identity.yaml'
const read = (root, f = ID) => fs.readFileSync(path.join(root, f), 'utf8')
const cli = (root, ...args) => { const r = spawnSync(process.execPath, [BIN, ...args], { cwd: root, encoding: 'utf8', timeout: 120_000 }); return { code: r.status, out: (r.stdout || '') + (r.stderr || '') } }
const line = (text, name) => text.split('\n').find((l) => l.startsWith(`  ${name}:`)) ?? null
const editLine = (root, name, to) => write(root, { [ID]: read(root).split('\n').map((l) => (l.startsWith(`  ${name}:`) ? `  ${name}: ${to}` : l)).join('\n') })
async function quiet(fn) { const log = console.log; console.log = () => {}; try { return await fn() } finally { console.log = log } }

const CFG = JSON.stringify({ includePaths: ['ui', 'styles'], tokenSources: ['styles/**/*.css'], provenanceSeed: 'design/seed.jsonl' })
const project = (tag, seed = '') => {
  const root = mk(tag)
  write(root, { 'styles/tokens.css': ':root{--ink:#111111}\n', 'ui/a.css': '.a{color: var(--ink); padding:8px}\n', 'ds-lint.config.json': CFG, 'design/seed.jsonl': seed })
  cli(root, 'start', '--yes')
  return root
}

// the seed promise of the header before this change, exactly as 0.2.25's dev wrote it
const OLD_SEED_LINES_MAIN = [
  '#   • A `provenanceSeed` rule governs an entry while its `from`, `at` and `reason`',
  '#     are what the rule stamps: its VALUE is then re-derived from source and its',
  '#     provenance from the seed file. To keep a value you set by hand, change its',
  '#     `from` or `reason` (or its `at`, where the rule stamped one — not under a',
  '#     rule with no `at`, nor on a token a glob stamped) and it is your hand fix:',
  '#     kept, the rule not applied, the diff says so. A glob rule stamps a token it',
  '#     newly matches with that day\'s date and no reason, never its own.',
]

// the glob sentence as this branch's review round 1 wrote it (inexact about the date)
const ROUND1_SEED_LINES = [
  '#   • A `provenanceSeed` rule governs an entry while the entry holds what the rule',
  '#     stamps: its VALUE is then re-derived from source and its provenance from the',
  '#     seed file. Under an EXACT rule the stamp is `from`, `at` (where the rule gives',
  '#     one) and `reason`: change any of them and the entry is your hand fix. Under a',
  '#     GLOB the stamp is `from` alone — a glob gives a token its `from` and that',
  '#     day\'s date, never an `at` or reason of its own, so a reason on the entry is',
  '#     yours and is kept — and only a changed `from` makes a hand fix. A hand fix is',
  '#     kept, value included, the rule not applied, and the diff says so.',
]

// ── [header] ───────────────────────────────────────────────────────────────────────────────
{
  const header = IDENTITY_HEADER_LINES.join('\n')
  expect(header.includes('Under an EXACT rule the stamp is `from`, `at`') && header.includes('GLOB the stamp is `from` alone') && header.includes('only a changed `from` makes a hand fix') && !header.includes('`from` or `reason` (or its `at`'),
    '[header] the header states the rule as built: exact rule from/at/reason, glob from alone', () => header)
  expect(/the date is that day's when the\n#     `from` changes, else the one recorded/.test(header) && /an entry an earlier dna wrote with\n#     the glob's full stamp keeps it/.test(header) && !header.includes("day's date, never an `at`"),
    '[header] ...and exactly: a glob\'s date is that day\'s only when the from changes, and an entry with the glob\'s full stamp keeps it', () => header)
}
for (const [tag, OLD_SEED_LINES] of [['main', OLD_SEED_LINES_MAIN], ['round1', ROUND1_SEED_LINES]]) {
  const root = project(`header-${tag}`)
  const now = read(root)
  const start = IDENTITY_HEADER_LINES.findIndex((l) => l.startsWith('#   • A `provenanceSeed` rule governs'))
  const end = IDENTITY_HEADER_LINES.findIndex((l, i) => i > start && !l.startsWith('#     '))
  const newSeedLines = IDENTITY_HEADER_LINES.slice(start, end)
  expect(start > 0 && newSeedLines.length > 0 && now.includes(newSeedLines.join('\n')), `[header] ${tag}: setup: a fresh file carries the new seed lines`, () => now)
  write(root, { [ID]: now.replace(newSeedLines.join('\n'), OLD_SEED_LINES.join('\n')) })
  const old = read(root)
  expect(old.includes(OLD_SEED_LINES[4]) && !old.includes(newSeedLines[4]), `[header] ${tag}: setup: the file now carries the previous wording`)
  const lint = await quiet(() => runLint({ root, audit: true }))
  const doc = await runDoctor({ root })
  const idCheck = doc.checks.find((c) => c.id === 'identity')
  expect(!lint.identityUnreadText && !idCheck?.unreadText && !JSON.stringify(doc).includes(OLD_SEED_LINES[4].slice(6)), `[header] ${tag}: dna check and dna doctor read the old header as dna\'s own text — no unread text, nothing quoting it`, () => JSON.stringify({ unread: lint.identityUnreadText, id: idCheck }))
  const f1 = cli(root, 'start', '--force')
  expect(/header text updated to the current dna wording/.test(f1.out) && !/not carried forward|comment line/.test(f1.out) && read(root).includes(newSeedLines.join('\n')) && !read(root).includes(OLD_SEED_LINES[4]),
    `[header] ${tag}: the first --force names the header change once and writes the new wording, reporting no text as lost`, () => f1.out)
  const after = read(root)
  const f2 = cli(root, 'start', '--force')
  expect(read(root) === after && /identity unchanged/.test(f2.out) && !/header text updated/.test(f2.out), `[header] ${tag}: the second --force is a fixed point: identity unchanged, no header line`, () => f2.out)
}

// ── [no-rule] ──────────────────────────────────────────────────────────────────────────────
{
  const root = project('no-rule', '{"from":"design","reason":"orphan"}\n{"rule":"","from":"design"}\n{"rule":null,"from":"design"}\n')
  const f = cli(root, 'start', '--force')
  const want = (n) => `  ⚠ seed line ${n}: "rule" is missing — line not applied; give it the identity entry it is for ("rule":"palette.<name>", or a glob such as "palette.accent-*")`
  expect([1, 2, 3].every((n) => f.out.includes(want(n))) && !/dead seed rule.*undefined|dead seed rule \(line \d\): ""/.test(f.out) && f.out.includes(' · 3 malformed seed line(s) — see warnings'),
    '[no-rule] no rule, an empty rule and a null rule: each named as "rule" is missing, never as a dead rule', () => f.out)
  const g = cli(root, 'start', '--force')
  expect(/identity unchanged/.test(g.out), '[no-rule] ...and the run is a fixed point', () => g.out)
}

// ── [glob-stamp] ───────────────────────────────────────────────────────────────────────────
{
  const root = project('glob-stamp', '{"rule":"palette.*","from":"design","at":"2026-01-01","reason":"ramp"}\n')
  cli(root, 'start', '--force')
  editLine(root, 'ink', '{ value: "#111111", from: "ink team", at: 2026-09-01 }   # declared')
  const f = cli(root, 'start', '--force')
  expect(f.out.includes('seed rule "palette.*" (design/seed.jsonl line 1) not applied — it would stamp from: design (a glob stamps no at or reason of its own)') && !/it would stamp from: design, at: 2026-01-01/.test(f.out),
    '[glob-stamp] a hand fix kept under a glob names only the from the glob would stamp', () => f.out)
  // #410 review F1 — dna_start_preview says the same: the glob's stamp is its from, no at or reason
  editLine(root, 'ink', '{ value: "#111111", from: figma, at: 2026-09-01 }   # declared')
  const tools = {}
  startToolGroup.register({ tool: (name, _d, _s, handler) => { tools[name] = handler } }, async () => ({ root }))
  const payload = JSON.parse((await tools.dna_start_preview({ force: true })).content[0].text)
  const fix = payload.seedNotApplied?.find((h) => h.rule === 'palette.ink')
  const d = await quiet(() => computeIdentity({ root, force: true }))
  expect(JSON.stringify(fix?.stamp) === '{"from":"design","at":null,"reason":null}' && JSON.stringify(d.structured?.seedNotApplied?.[0]?.stamp) === JSON.stringify(fix?.stamp),
    '[glob-stamp] dna_start_preview\'s seedNotApplied[].stamp for a glob hand fix is { from, at: null, reason: null } — never the glob\'s own at and reason', () => JSON.stringify(payload.seedNotApplied))
}
{
  // an exact rule's hand fix still shows its whole stamp
  const root = project('exact-stamp', '{"rule":"palette.ink","from":"design","at":"2026-01-01","reason":"exact"}\n')
  cli(root, 'start', '--force')
  editLine(root, 'ink', '{ value: "#111111", from: design, at: 2026-01-01, reason: "mine" }   # declared')
  const f = cli(root, 'start', '--force')
  expect(f.out.includes('it would stamp from: design, at: 2026-01-01, reason: "exact"'), '[glob-stamp] (control) an exact rule\'s hand fix shows from, at and reason', () => f.out)
  const draft = await quiet(() => computeIdentity({ root, force: true }))
  expect(JSON.stringify(draft.seedNotApplied?.[0]?.stamp) === '{"from":"design","at":"2026-01-01","reason":"exact"}', '[glob-stamp] (control) ...and its seedNotApplied stamp keeps all three', () => JSON.stringify(draft.seedNotApplied))
}

// ── [no-hatch] ─────────────────────────────────────────────────────────────────────────────
{
  const root = project('no-hatch', '{"rule":"palette.*","from":"design"}\n')
  cli(root, 'start', '--force')
  write(root, { [ID]: read(root).replace(/^(palette:.*)$/m, '$1\n  orphan: { value: "#abcdef", from: design, at: 2026-09-01, reason: "kept by hand?" }') })
  const f = cli(root, 'start', '--force')
  expect(!line(read(root), 'orphan') && /- orphan: #abcdef/.test(f.out), '[no-hatch] a glob-governed entry the code does not declare is removed despite its reason, and the diff names it', () => `${line(read(root), 'orphan')}\n${f.out}`)
  const readme = fs.readFileSync(path.join(path.dirname(BIN), '../docs/REFERENCE.md'), 'utf8')
  expect(!/change `from` or add a `reason`/.test(readme) && !/Give it a `from` or a `reason` of its own/.test(readme), '[no-hatch] the README no longer offers a reason as the way to keep it')
}

for (const d of scratch) fs.rmSync(d, { recursive: true, force: true })
console.log(failures ? `✗ seed-rule-followups: ${failures} failure(s)` : '✓ seed-rule-followups: all checks passed')
process.exit(failures ? 1 : 0)
