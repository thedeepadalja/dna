#!/usr/bin/env node
/**
 * Issue #362 / ADR-0005 — hand fixes win over seed rules, a glob does not back-date a new
 * token, and a pinned value that differs from the code warns in `dna check` and `dna doctor`.
 *
 *   [hand-fix]    the issue's R4: `card` set by hand (`from: design`, own at and reason) keeps
 *                 its value and provenance through `--force` under a seed line for palette.card;
 *                 the diff names the rule not applied and what it would have stamped; a second
 *                 `--force` is a fixed point that still names it; `from: code` hands it back.
 *   [untouched]   an entry holding its rule's stamp is still re-derived: its value follows the
 *                 source, its provenance the seed — and an edited seed `at`/`reason` lands (the
 *                 stamp of the seed the identity recorded in `history` counts as untouched).
 *   [glob-new]    a token new on this run gets the glob's `from`, today's date and no reason, and
 *                 the diff names it; it keeps that date on the next run (never back-dated later);
 *                 a token the identity already held with the glob's full stamp keeps it; a first
 *                 `dna start` names every token the glob matched.
 *   [glob-existing] (review round 1) tokens recorded `from: code` before a glob was added get its
 *                 `from`, today's date and no reason (never its at/reason), named as newly matched.
 *   [pinned-axes] (review round 1) the pinned check covers every axis the shadow line compares:
 *                 a theme fontSize step, a routed --font-size-* property, DTCG colour and radius
 *                 tokens; a seed-governed entry whose code value changed is NOT pinned.
 *   [promise]     (review round 1) check's staleness line and doctor's identity fix say a
 *                 seed-governed entry's value is re-derived, and how to keep a hand-set one.
 *   [edges]       the exact-match rule: a rule with no `at` (dna's date is not compared), with no
 *                 `reason` (a reason added by hand is a hand fix), a reason with quotes, `#`, a
 *                 tab, `·` and non-ASCII text (still the seed's after the round trip), a CRLF
 *                 identity, several rules for one entry (the winner is compared), a glob and an
 *                 exact rule for one token, `dna allow` (never seed-governed).
 *   [pinned]      check prints ONE ⚠ line naming card with both values, exit code unchanged;
 *                 doctor lists it with ui/index.css:1 and the fix; `pinnedValues` on the result;
 *                 a pin equal to the definition read gives nothing; the comparison reads the
 *                 definition `dna start` reads (dark-mode rule, tokenScopes), never the dark one;
 *                 a pin equal to another declaration names it; bare HSL channels and a var() chain.
 *   [agree]       start's shadow records and check's pinned list name the same entries (#247).
 *   [shadow]      the `--force` shadow line no longer says "NOT in the identity" when the pinned
 *                 value is the property's other declaration; it names that declaration.
 *   [allow]       `dna allow` places a new entry beside a hand fix where `dna start` renders it.
 *   [unit]        `seedGovernance` / `seedStampOf` / `historySeed` / `adoptedEntriesOf`.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { computeIdentity, runLint, runDoctor } from '../core/index.mjs'
import { formatDoctor } from '../core/doctor.mjs'
import { seedGovernance, seedStampOf, historySeed, adoptedEntriesOf } from '../core/seed.mjs'
import { parseIdentityText } from '../core/identity.mjs'

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '../bin/dna.mjs')
let failures = 0
const expect = (cond, msg, got) => { if (!cond) { failures++; console.log(`  ✗ ${msg}${got ? `\n      got: ${got()}` : ''}`) } else console.log(`  ✓ ${msg}`) }
console.log('\nhand-fixes-win (issue #362) — hand fixes win over seed rules; globs never back-date; pinned values warn')

const TODAY = new Date().toISOString().slice(0, 10)
const TW = 'tailwind.config.js' // generic-ok: the fixture's own theme config file name
const scratch = []
const mk = (tag) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), `dna-handfix-${tag}-`)); scratch.push(d); return d }
const write = (root, files) => { for (const [f, t] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), t) } }
const ID = '.dna/identity.yaml'
const read = (root, f = ID) => fs.readFileSync(path.join(root, f), 'utf8')
const cli = (root, ...args) => { const r = spawnSync(process.execPath, [BIN, ...args], { cwd: root, encoding: 'utf8', timeout: 120_000 }); return { code: r.status, out: (r.stdout || '') + (r.stderr || '') } }
const line = (text, name) => text.replace(/^\uFEFF/, '').split(/\r?\n/).find((l) => l.startsWith(`  ${name}:`)) ?? null
const editLine = (root, name, to) => { const t = read(root); const eol = t.includes('\r\n') ? '\r\n' : '\n'; write(root, { [ID]: t.split(eol).map((l) => (l.startsWith(`  ${name}:`) ? `  ${name}: ${to}` : l)).join(eol) }) }
async function quiet(fn) { const log = console.log; console.log = () => {}; try { return await fn() } finally { console.log = log } }

const R4_CSS = ':root{--card:0 0% 100%;--accent-1:#112233}\n.dark{--card:60 4% 12%}\n'
const R4_TW = "export default { darkMode:['class'], theme:{ extend:{ colors:{ card:'hsl(var(--card))' } } } }\n"
const R4_SEED = '{"rule":"palette.card","from":"figma","at":"2026-08-01","reason":"from the design file"}\n{"rule":"palette.accent-*","from":"figma","at":"2026-08-01","reason":"accent ramp from design"}\n'
const R4_CFG = JSON.stringify({ includePaths: ['ui'], tokenSources: ['ui/**/*.css', 'tailwind.config.*'], provenanceSeed: 'docs/seed.jsonl' })
const r4 = (tag) => { const root = mk(tag); write(root, { 'ui/index.css': R4_CSS, [TW]: R4_TW, 'docs/seed.jsonl': R4_SEED, 'ds-lint.config.json': R4_CFG }); return root }

// ── [hand-fix] ─────────────────────────────────────────────────────────────────────────
{
  const root = r4('r4')
  const s1 = cli(root, 'start', '--yes')
  expect(line(read(root), 'card') === '  card: { value: "hsl(0 0% 100%)", from: figma, at: 2026-08-01, reason: "from the design file" }   # declared', '[hand-fix] setup: the exact seed rule stamps card on the first start', () => line(read(root), 'card'))
  editLine(root, 'card', '{ value: "hsl(0 0% 100%)", from: design, at: 2026-10-01, reason: "hand fix: light value" }')
  write(root, { 'ui/index.css': R4_CSS.replace('--accent-1:#112233', '--accent-1:#112233;--accent-2:#445566') })
  const f1 = cli(root, 'start', '--force')
  const after = read(root)
  expect(/^ {2}card: \{ value: "hsl\(0 0% 100%\)", from: "design", at: 2026-10-01, reason: "hand fix: light value" \}/m.test(after), '[hand-fix] card keeps the hand-set value, from, at and reason through --force', () => line(after, 'card'))
  expect(!/~ card: .*from: figma|~ card: reason/.test(f1.out) && !/replaced by provenance-seed rule/.test(f1.out), '[hand-fix] ...and nothing reports it re-attributed to the seed', () => f1.out)
  expect(f1.out.includes('1 hand fix kept — a seed rule governs an entry only while its from, its at (where the rule stamped one) and its reason are what the rule stamps') &&
    /palette\.card: kept your hand fix \(from: design, at: 2026-10-01, reason: "hand fix: light value"\) — line \d+ on disk; seed rule "palette\.card" \(docs\/seed\.jsonl line 1\) not applied — it would stamp from: figma, at: 2026-08-01, reason: "from the design file"/.test(f1.out) &&
    f1.out.includes('to hand an entry back to its seed rule, set its `from:` to `code` in .dna/identity.yaml and run `dna start --force`'),
  '[hand-fix] the diff names the hand fix kept, the rule not applied with its seed line, what it would stamp, and how to hand it back', () => f1.out)
  expect(!/dead seed rule|adopted-only seed rule/.test(f1.out), '[hand-fix] the rule is not reported dead or adopted-only', () => f1.out)
  const f2 = cli(root, 'start', '--force')
  expect(read(root) === after && /identity unchanged/.test(f2.out) && f2.out.includes('palette.card: kept your hand fix'), '[hand-fix] a second --force is a fixed point ("identity unchanged") that still names the kept hand fix', () => f2.out)
  const draft = await quiet(() => computeIdentity({ root, force: true }))
  expect(draft.seedNotApplied?.length === 1 && draft.seedNotApplied[0].rule === 'palette.card' && draft.seedNotApplied[0].stamp.from === 'figma' && draft.structured.seedNotApplied?.length === 1, '[hand-fix] seedNotApplied is on the draft and in structured', () => JSON.stringify(draft.seedNotApplied))
  // handed back, as the line says
  editLine(root, 'card', '{ value: "hsl(0 0% 100%)", from: code, at: 2026-10-01 }')
  cli(root, 'start', '--force')
  expect(/^ {2}card: \{ value: "hsl\(0 0% 100%\)", from: figma, at: 2026-08-01, reason: "from the design file" \}/m.test(read(root)), '[hand-fix] set back to from: code, the entry is the seed\'s again', () => line(read(root), 'card'))
  expect(s1.code === 0 && f1.code === 0, '[hand-fix] exit 0 throughout')
}

// ── [untouched] ────────────────────────────────────────────────────────────────────────
{
  const root = r4('untouched')
  cli(root, 'start', '--yes')
  write(root, { 'ui/index.css': R4_CSS.replace('--card:0 0% 100%', '--card:0 0% 98%') })
  const f = cli(root, 'start', '--force')
  expect(/^ {2}card: \{ value: "hsl\(0 0% 98%\)", from: figma, at: 2026-08-01, reason: "from the design file" \}/m.test(read(root)) && !f.out.includes('hand fix kept'), '[untouched] an entry holding its rule\'s stamp is re-derived: the value follows the source, the provenance the seed', () => `${line(read(root), 'card')}\n${f.out}`)
  write(root, { 'docs/seed.jsonl': R4_SEED.replace('"at":"2026-08-01","reason":"from the design file"', '"at":"2026-09-09","reason":"from the v2 design file"') })
  const g = cli(root, 'start', '--force')
  expect(/^ {2}card: \{ value: "hsl\(0 0% 98%\)", from: figma, at: 2026-09-09, reason: "from the v2 design file" \}/m.test(read(root)) && !g.out.includes('hand fix kept') && /! palette\.card: recorded reason "from the design file" replaced by provenance-seed rule "palette\.card" → "from the v2 design file"/.test(g.out),
    '[untouched] an edited seed at/reason lands on the untouched entry (its stamp is the one in the identity\'s history), and the replaced reason is named', () => `${line(read(root), 'card')}\n${g.out}`)
}

// ── [glob-new] ─────────────────────────────────────────────────────────────────────────
{
  const root = r4('glob')
  const s = cli(root, 'start', '--yes')
  expect(line(read(root), 'accent-1') === `  accent-1: { value: "#112233", from: figma, at: ${TODAY} }   # declared`, '[glob-new] first start: a token the glob matches gets its from, today\'s date and no reason', () => line(read(root), 'accent-1'))
  expect(s.out.includes("1 token newly matched by a glob seed rule — recorded with the rule's from, today's date and no reason") && s.out.includes(`palette.accent-1: glob "palette.accent-*" (docs/seed.jsonl line 2) → from: figma, at: ${TODAY} (not the rule's at: 2026-08-01, reason: "accent ramp from design")`), '[glob-new] ...and the first start names it', () => s.out)
  // an entry an earlier dna wrote with the glob's full stamp keeps it
  editLine(root, 'accent-1', '{ value: "#112233", from: figma, at: 2026-08-01, reason: "accent ramp from design" }   # declared')
  write(root, { 'ui/index.css': R4_CSS.replace('--accent-1:#112233', '--accent-1:#112233;--accent-2:#445566') })
  const f = cli(root, 'start', '--force')
  const after = read(root)
  expect(line(after, 'accent-1') === '  accent-1: { value: "#112233", from: figma, at: 2026-08-01, reason: "accent ramp from design" }   # declared', '[glob-new] a token the identity already held with the glob\'s full stamp keeps it (an identity written by an earlier dna is unchanged)', () => line(after, 'accent-1'))
  expect(line(after, 'accent-2') === `  accent-2: { value: "#445566", from: figma, at: ${TODAY} }   # declared`, '[glob-new] accent-2, new on this run, gets the glob\'s from with today\'s date and no reason — never at: 2026-08-01', () => line(after, 'accent-2'))
  expect(f.out.includes(`+ accent-2: #445566   (from: figma, at: ${TODAY})`) && f.out.includes(`palette.accent-2: glob "palette.accent-*" (docs/seed.jsonl line 2) → from: figma, at: ${TODAY} (not the rule's at: 2026-08-01, reason: "accent ramp from design")`) && !f.out.includes('palette.accent-1: glob'), '[glob-new] the diff names accent-2 as newly matched by the glob, and only it', () => f.out)
  // the next run: accent-2 is no longer new, and must not be back-dated now
  const yesterday = '2026-10-20'
  write(root, { [ID]: read(root).replace(`accent-2: { value: "#445566", from: figma, at: ${TODAY} }`, `accent-2: { value: "#445566", from: figma, at: ${yesterday} }`) })
  const g = cli(root, 'start', '--force')
  expect(line(read(root), 'accent-2') === `  accent-2: { value: "#445566", from: figma, at: ${yesterday} }   # declared` && /identity unchanged/.test(g.out) && !g.out.includes('newly matched'), '[glob-new] on the next run the token keeps the date it was first matched — not back-dated to the glob\'s, not re-stamped today', () => `${line(read(root), 'accent-2')}\n${g.out}`)
  write(root, { 'ui/index.css': R4_CSS.replace('--accent-1:#112233', '--accent-1:#112233;--accent-2:#445577') })
  cli(root, 'start', '--force')
  expect(line(read(root), 'accent-2') === `  accent-2: { value: "#445577", from: figma, at: ${TODAY} }   # declared`, '[glob-new] its value changing moves its date to today, still with no reason', () => line(read(root), 'accent-2'))
  // an exact rule added later for that token gives it the rule's full stamp
  write(root, { 'docs/seed.jsonl': R4_SEED + '{"rule":"palette.accent-2","from":"figma","at":"2026-09-01","reason":"second accent, decided"}\n' })
  cli(root, 'start', '--force')
  expect(line(read(root), 'accent-2') === '  accent-2: { value: "#445577", from: figma, at: 2026-09-01, reason: "second accent, decided" }   # declared', '[glob-new] an exact rule added for it then stamps its own from, at and reason (glob + exact for one token: the exact rule wins)', () => line(read(root), 'accent-2'))
  // the structured view (dna_start_preview) says what the file says
  const fresh = await quiet(() => computeIdentity({ root: r4('glob-structured') }))
  const acc = fresh.structured.palette.find((e) => e.name === 'accent-1')
  expect(acc?.provenance?.from === 'figma' && acc.provenance.at === TODAY && acc.provenance.reason === null && fresh.globNewlyMatched?.[0]?.rule === 'palette.accent-1' && fresh.structured.globNewlyMatched?.length === 1,
    '[glob-new] structured provenance and globNewlyMatched (dna_start_preview) agree with the file: the glob\'s from, today, no reason', () => JSON.stringify({ acc, g: fresh.globNewlyMatched }))
}


// ── [glob-existing] (review round 1) — tokens recorded `from: code` before a glob rule was added ──
{
  const root = mk('glob-existing')
  write(root, { 'ui/a.css': ':root{--accent-1:#112233;--accent-3:#334455}\n', 'ds-lint.config.json': JSON.stringify({ includePaths: ['ui'], tokenSources: ['ui/**/*.css'], provenanceSeed: 'seed.jsonl' }) })
  cli(root, 'start', '--yes')
  write(root, { [ID]: read(root).replace(/at: \d{4}-\d{2}-\d{2}/g, 'at: 2026-09-15') })
  write(root, { 'seed.jsonl': '{"rule":"palette.accent-*","from":"figma","at":"2026-08-01","reason":"accent ramp from design"}\n' })
  const f = cli(root, 'start', '--force')
  const after = read(root)
  expect(['accent-1', 'accent-3'].every((n) => line(after, n) === `  ${n}: { value: "${n === 'accent-1' ? '#112233' : '#334455'}", from: figma, at: ${TODAY} }   # declared`),
    '[glob-existing] a glob added after two tokens were recorded `from: code` (2026-09-15) gives them its from with today\'s date and no reason — never its at: 2026-08-01 or its reason', () => `${line(after, 'accent-1')}\n${line(after, 'accent-3')}`)
  expect(f.out.includes('2 tokens newly matched by a glob seed rule') && ['accent-1', 'accent-3'].every((n) => f.out.includes(`palette.${n}: glob "palette.accent-*" (seed.jsonl line 1) → from: figma, at: ${TODAY} (not the rule's at: 2026-08-01, reason: "accent ramp from design")`)),
    '[glob-existing] ...and the diff names both as newly matched', () => f.out)
  const g = cli(root, 'start', '--force')
  expect(read(root) === after && /identity unchanged/.test(g.out) && !g.out.includes('newly matched'), '[glob-existing] the next --force is a fixed point: the new-token stamp stays, nothing is named again', () => g.out)
}

// ── [edges] ────────────────────────────────────────────────────────────────────────────
{
  const CSS = ':root{--ink:#111111;--paper:#fafafa;--brand:#1155ff;--odd:#202020}\n'
  const ODD = 'from the "design" file # v2 · ok\ttab — ✓ ünïcode'
  const seed = [
    { rule: 'palette.ink', from: 'design' }, // no at, no reason
    { rule: 'palette.paper', from: 'design', at: '2026-01-01' }, // no reason
    { rule: 'palette.odd', from: 'design', at: '2026-01-01', reason: ODD },
    { rule: 'palette.*', from: 'broad', at: '2025-01-01', reason: 'everything' },
    { rule: 'palette.br*', from: 'brand-team', at: '2025-05-05', reason: 'brand family' },
  ].map((x) => JSON.stringify(x)).join('\n') + '\n'
  for (const eol of ['\n', '\r\n', 'bom']) {
    const tag = eol === '\n' ? 'LF' : eol === 'bom' ? 'BOM+LF' : 'CRLF'
    const root = mk(`edges-${tag}`)
    write(root, { 'ui/a.css': CSS, 'seed.jsonl': seed, 'ds-lint.config.json': JSON.stringify({ includePaths: ['ui'], tokenSources: ['ui/**/*.css'], provenanceSeed: 'seed.jsonl' }) })
    cli(root, 'start', '--yes')
    write(root, { [ID]: read(root).replace(/^( {2}ink: \{.*)at: [\d-]+ \}/m, '$1at: 2020-02-02 }') }) // ink: dna's own date, edited — no rule `at`: still the seed's
    if (eol === '\r\n') write(root, { [ID]: read(root).replace(/\n/g, '\r\n') })
    if (eol === 'bom') write(root, { [ID]: '\uFEFF' + read(root) })
    const before = read(root)
    const f = cli(root, 'start', '--force')
    const after = read(root)
    expect(after === before && /identity unchanged/.test(f.out) && !f.out.includes('hand fix kept'), `[edges] ${tag}: untouched entries — a rule with no at, no reason, a reason with quotes/#/tab/·/non-ASCII, several rules for one entry — all stay the seed's: byte-identical`, () => f.out)
    expect(eol !== '\r\n' || after.includes('\r\n'), `[edges] ${tag}: written back with its own line endings`)
    expect(line(after, 'brand')?.includes('from: brand-team, at:') && !line(after, 'brand')?.includes('reason'), `[edges] ${tag}: several globs for one entry — the winner (more literal characters) is the one stamped`, () => line(after, 'brand'))
    // now the hand fixes, one per field
    editLine(root, 'paper', '{ value: "#fafafa", from: design, at: 2026-01-01, reason: "added by hand" }')
    editLine(root, 'odd', `{ value: "#202020", from: design, at: 2026-01-01, reason: ${JSON.stringify(ODD + '!')} }`)
    editLine(root, 'ink', '{ value: "#111111", from: "ink team", at: 2020-02-02 }')
    const g = cli(root, 'start', '--force')
    const kept = read(root)
    expect(/^ {2}paper: \{ value: "#fafafa", from: "design", at: 2026-01-01, reason: "added by hand" \}/m.test(kept) && g.out.includes('palette.paper: kept your hand fix'), `[edges] ${tag}: a reason added to an entry whose rule has none is a hand fix`, () => g.out)
    expect(line(kept, 'odd')?.includes(JSON.stringify(ODD + '!').slice(1, -1).replace(/\t/g, '\\t')) && g.out.includes('palette.odd: kept your hand fix'), `[edges] ${tag}: an edited odd-character reason is a hand fix, kept as written`, () => line(kept, 'odd'))
    expect(/^ {2}ink: \{ value: "#111111", from: "ink team", at: 2020-02-02 \}/m.test(kept) && g.out.includes('palette.ink: kept your hand fix (from: ink team, at: 2020-02-02, reason: (none))') && g.out.includes("it would stamp from: design, at: dna's own date, reason: (none)"), `[edges] ${tag}: a from changed by hand is a hand fix; the stamp of a rule with no at says dna gives the date`, () => g.out)
    expect(g.out.includes('3 hand fixes kept') && (kept.includes('\r\n') === (eol === '\r\n')) && (kept.startsWith('\uFEFF') === (eol === 'bom')), `[edges] ${tag}: all three named, the file's line endings and BOM kept`, () => g.out)
  }
  // `dna allow` is never seed-governed, whatever the seed says
  const root = mk('edges-allow')
  write(root, { 'ui/a.css': CSS + '.x{color:#ff0000}\n', 'seed.jsonl': '{"rule":"palette.*","from":"design","at":"2025-01-01","reason":"x"}\n', 'ds-lint.config.json': JSON.stringify({ includePaths: ['ui'], tokenSources: ['ui/**/*.css'], provenanceSeed: 'seed.jsonl' }) })
  cli(root, 'start', '--yes')
  const a = cli(root, 'allow', '--everywhere', 'color', '#ff0000', '--as', 'alert', '--why', 'the one alert red')
  const f = cli(root, 'start', '--force')
  expect(a.code === 0 && /^ {2}alert: \{ value: "#ff0000", from: "dna allow", at: [\d-]+, reason: "the one alert red", in: "\*" \}/m.test(read(root)) && !f.out.includes('hand fix kept'), '[edges] a `dna allow` entry is kept verbatim and never reported as a hand fix', () => f.out)
}

// ── [pinned] ───────────────────────────────────────────────────────────────────────────
const pinProject = (tag, css, extra = {}, pin = '{ value: "hsl(0 0% 100%)", from: design, at: 2026-10-01, reason: "locked with design" }') => {
  const root = mk(tag)
  write(root, { 'ui/index.css': css, [TW]: R4_TW, 'ds-lint.config.json': JSON.stringify({ includePaths: ['ui'], tokenSources: ['ui/**/*.css', 'tailwind.config.*'], ...extra }) })
  cli(root, 'start', '--yes')
  if (pin) editLine(root, 'card', `${pin}   # declared`)
  return root
}
const PIN_CSS = (v) => `:root{--card:${v}}\n.dark{--card:60 4% 12%}\n.a{color:hsl(var(--card))}\n`
const doctorLine = async (root) => (await runDoctor({ root })).checks.find((c) => c.id === 'pinned-values') ?? null
{
  const root = pinProject('pin', PIN_CSS('0 0% 100%'), { tokenScopes: { prefer: [':root'] } })
  write(root, { 'ui/index.css': PIN_CSS('0 0% 99%') })
  const c = cli(root, 'check', '--audit')
  const lines = c.out.split('\n').filter((l) => /pinned/.test(l))
  expect(c.code === 0 && lines.length === 1 && lines[0] === '  ⚠ 1 pinned identity entry differs from the code — `dna start --force` keeps a value whose `from` is not `code` as recorded: palette.card (from: design) holds "hsl(0 0% 100%)"; the code declares "0 0% 99%" in :root (ui/index.css:1) — `dna doctor` lists it with the fix',
    '[pinned] dna check prints ONE ⚠ line naming card with both values and file:line; exit code unchanged (0)', () => c.out)
  const lint = await quiet(() => runLint({ root, audit: true }))
  expect(lint.pinnedValues?.pinned?.length === 1 && lint.pinnedValues.pinned[0].name === 'card' && lint.pinnedValues.pinned[0].file === 'ui/index.css' && lint.pinnedValues.pinned[0].line === 1, '[pinned] runLint returns pinnedValues', () => JSON.stringify(lint.pinnedValues))
  const d = await doctorLine(root)
  expect(d?.status === 'warn' && /palette\.card \(from: design\) holds "hsl\(0 0% 100%\)"; the code declares "0 0% 99%" in :root \(ui\/index\.css:1\)/.test(d.detail) && /set the entry's `from:` to `code`/.test(d.fix), '[pinned] dna doctor has a pinned-values line naming card with ui/index.css:1 and the fix', () => JSON.stringify(d))
  const text = formatDoctor(await runDoctor({ root }))
  expect(text.includes('  ⚠ pinned-values: 1 identity entry pinned with a `from` other than `code` holds a value the code does not declare') && /palette\.card \(from: design\): pinned "hsl\(0 0% 100%\)"; the code declares "0 0% 99%" in :root\n\s+\(ui\/index\.css:1\)/.test(text), '[pinned] the doctor text report lists the entry on its own row', () => text)
  // the pin equal to the definition read: nothing
  write(root, { 'ui/index.css': PIN_CSS('0 0% 100%') })
  const c2 = cli(root, 'check', '--audit')
  expect(!/pinned/.test(c2.out) && !(await doctorLine(root)), '[pinned] a pinned value equal to the definition read (bare channels composed to hsl()) gives no line in check or doctor', () => c2.out)
}
{
  // the dark-mode rule: no tokenScopes; the pin equals :root, .dark is the variant → no warning
  const root = pinProject('pin-dark', PIN_CSS('0 0% 100%'))
  expect(!/pinned/.test(cli(root, 'check', '--audit').out) && !(await doctorLine(root)), '[pinned] the comparison reads the definition dna start reads (the :root one, the dark-mode rule), never the .dark value')
  // pinned to the dark value: warned, and the dark declaration is named as the one it holds
  editLine(root, 'card', '{ value: "hsl(60 4% 12%)", from: design, at: 2026-10-01 }   # declared')
  const d = await doctorLine(root)
  expect(d?.pinnedValues?.pinned?.[0]?.pinnedMatches?.context === '.dark' && d.pinnedValues.pinned[0].context === ':root', '[pinned] a pin equal to another declaration (.dark) is warned, naming that declaration', () => JSON.stringify(d))
  const text = formatDoctor(await runDoctor({ root }))
  expect(text.includes('the pinned value is the one declared in .dark (ui/index.css:2)'), '[pinned] ...in the text report too', () => text)
  // tokenScopes choosing .dark: the same pin now matches
  write(root, { 'ds-lint.config.json': JSON.stringify({ includePaths: ['ui'], tokenSources: ['ui/**/*.css', 'tailwind.config.*'], tokenScopes: { prefer: ['.dark'] } }) })
  expect(!(await doctorLine(root)) && !/pinned/.test(cli(root, 'check', '--audit').out), '[pinned] with tokenScopes.prefer [".dark"] the dark pin is the value read: no line')
}
{
  // a var() chain and a non-colour declaration
  const root = mk('pin-alias')
  write(root, { 'ui/a.css': ':root{--white:#ffffff;--surface:var(--white)}\n.a{color:var(--surface)}\n', 'ds-lint.config.json': JSON.stringify({ includePaths: ['ui'], tokenSources: ['ui/**/*.css'] }) })
  cli(root, 'start', '--yes')
  editLine(root, 'surface', '{ value: "#ffffff", from: design, at: 2026-10-01 }')
  expect(!/pinned/.test(cli(root, 'check', '--audit').out), '[pinned] a pin equal to the end of the declaration\'s var() chain is not reported')
  editLine(root, 'surface', '{ value: "#fefefe", from: design, at: 2026-10-01 }')
  const c = cli(root, 'check', '--audit')
  expect(c.out.includes('palette.surface (from: design) holds "#fefefe"; the code declares "var(--white)" (→ "#ffffff") in :root (ui/a.css:1)'), '[pinned] ...and one that differs from it is, with the declaration as written and the value its chain resolves to', () => c.out)
  // a pinned entry the code does not declare at all is not a pin against the code
  editLine(root, 'surface', '{ value: "#fefefe", from: code, at: 2026-10-01 }')
  write(root, { [ID]: read(root).replace('\npalette:\n', '\npalette:\n  only-in-figma: { value: "#123456", from: figma, at: 2026-01-01 }\n') })
  expect(!/pinned/.test(cli(root, 'check', '--audit').out), '[pinned] a recorded entry no custom property declares, and a from: code entry, give no line')
}
{
  // a preprocessor interpolation cannot be compared: doctor names it, check says nothing
  const root = mk('pin-scss')
  write(root, { 'ui/a.scss': '$c: #111111;\n:root{--ink:#{$c}}\n.a{color:var(--ink)}\n', 'ds-lint.config.json': JSON.stringify({ includePaths: ['ui'], tokenSources: ['ui/**/*.scss'] }) })
  cli(root, 'start', '--yes')
  write(root, { [ID]: read(root).replace('\npalette:\n', '\npalette:\n  ink: { value: "#111111", from: design, at: 2026-01-01 }\n') })
  const ck = cli(root, 'check', '--audit')
  expect(ck.code === 0 && ck.out.includes('⚠ 1 pinned identity entry not compared with the code — the declaration read holds a preprocessor interpolation: palette.ink (ui/a.scss:2)'), '[pinned] ...and dna check says so on its one line, exit 0', () => ck.out)
  const d = await doctorLine(root)
  expect(d?.status === 'unknown' && d.detail === 'unknown — 1 not compared — the declaration read holds a preprocessor interpolation: palette.ink (ui/a.scss:2)' && /not compared/.test(formatDoctor(await runDoctor({ root }))) && d.pinnedValues.notCompared[0].rule === 'palette.ink', '[pinned] a declaration holding an interpolation is named as not compared (unknown), never skipped in silence', () => JSON.stringify(d))
}


// ── [pinned-axes] (review round 1) — every axis the --force shadow line compares ──────────
{
  const typeId = (root, body) => write(root, { [ID]: read(root).replace(/^ {4}body: \{.*$/m, `    body: ${body}`) })
  // a theme fontSize key
  const root = mk('pin-type')
  write(root, { 'ui/a.css': '.a{font-size:14px}\n', [TW]: "export default { theme:{ extend:{ fontSize:{ body:'14px' } } } }\n", 'ds-lint.config.json': JSON.stringify({ includePaths: ['ui'], tokenSources: ['ui/**/*.css', 'tailwind.config.*'] }) })
  cli(root, 'start', '--yes')
  expect(/^ {4}body: \{ value: "14", from: code/m.test(read(root)), '[pinned-axes] setup: the theme step body is recorded', () => read(root))
  typeId(root, '{ value: "15", from: design, at: 2026-10-01 }')
  const c = cli(root, 'check', '--audit')
  expect(c.out.includes('⚠ 1 pinned identity entry differs from the code') && c.out.includes('scales.type.body (from: design) holds "15"; the code declares "14px" as theme.fontSize.body (tailwind.config.js)'), '[pinned-axes] type: a theme fontSize step pinned to another size is named by dna check', () => c.out)
  const d = await doctorLine(root)
  expect(d?.status === 'warn' && d.pinnedValues.pinned[0]?.rule === 'scales.type.body' && d.pinnedValues.pinned[0].axis === 'type', '[pinned-axes] ...and by dna doctor', () => JSON.stringify(d))
  const f = cli(root, 'start', '--force')
  expect(f.out.includes('declared name shadowed by an adopted entry: scales.type.body — declared in source as 14px'), '[pinned-axes] ...as --force\'s shadow line does', () => f.out)
  typeId(root, '{ value: "14", from: design, at: 2026-10-01 }')
  expect(!/pinned/.test(cli(root, 'check', '--audit').out), '[pinned-axes] type: the same size pinned gives no line')
}
{
  // a custom property routed to the type scale
  const root = mk('pin-routed')
  write(root, { 'ui/a.css': ':root{--font-size-body:16px}\n.a{font-size:var(--font-size-body)}\n', 'ds-lint.config.json': JSON.stringify({ includePaths: ['ui'], tokenSources: ['ui/**/*.css'] }) })
  cli(root, 'start', '--yes')
  write(root, { [ID]: read(root).replace(/^ {4}font-size-body: \{.*$/m, '    font-size-body: { value: "18", from: design, at: 2026-10-01 }') })
  const c = cli(root, 'check', '--audit')
  expect(c.out.includes('scales.type.font-size-body (from: design) holds "18"; the code declares "16px" in :root (ui/a.css:1)'), '[pinned-axes] type: a routed custom property, with its file:line', () => `${c.out}\n${read(root)}`)
}
{
  // DTCG colour and radius tokens
  const root = mk('pin-dtcg')
  write(root, { 'ui/a.css': '.a{color:#fefefe;border-radius:4px}\n', 'tokens/core.tokens.json': JSON.stringify({ card: { $type: 'color', $value: '#fefefe' }, radius: { $type: 'dimension', sm: { $value: '4px' } } }), 'ds-lint.config.json': JSON.stringify({ includePaths: ['ui'], tokenSources: ['tokens/core.tokens.json'] }) })
  cli(root, 'start', '--yes')
  const id0 = read(root)
  expect(/^ {2}card: \{ value: "#fefefe"/m.test(id0) && /^ {4}radius-sm: \{ value: "4"/m.test(id0), '[pinned-axes] setup: the DTCG colour and radius tokens are recorded', () => id0)
  write(root, { [ID]: id0.replace(/^ {2}card: \{.*$/m, '  card: { value: "#ffffff", from: design, at: 2026-10-01 }').replace(/^ {4}radius-sm: \{.*$/m, '    radius-sm: { value: "6", from: design, at: 2026-10-01 }') })
  const c = cli(root, 'check', '--audit')
  expect(c.out.includes('⚠ 2 pinned identity entries differ from the code') && c.out.includes('palette.card (from: design) holds "#ffffff"; the code declares "#fefefe" as DTCG token card (tokens/core.tokens.json)') && c.out.includes('scales.radius.radius-sm (from: design) holds "6"; the code declares "4px" as DTCG token radius.sm (tokens/core.tokens.json)'),
    '[pinned-axes] DTCG: a colour and a radius token pinned to other values are named by dna check', () => c.out)
  const d = await doctorLine(root)
  expect(d?.pinnedValues?.pinned?.map((p) => p.rule).join() === 'palette.card,scales.radius.radius-sm', '[pinned-axes] ...and by dna doctor', () => JSON.stringify(d))
  const draft = await quiet(() => computeIdentity({ root, force: true }))
  expect((draft.declaredShadowed ?? []).filter((x) => !x.sameValue).map((x) => x.rule).sort().join() === 'palette.card,scales.radius.radius-sm', '[pinned-axes] ...the same two --force names as shadowed (#247)', () => JSON.stringify(draft.declaredShadowed))
}
{
  // a seed-governed entry (stamp intact) whose code value changed is not a pin: --force re-derives it
  const root = r4('pin-governed')
  cli(root, 'start', '--yes')
  write(root, { 'ui/index.css': R4_CSS.replace('--card:0 0% 100%', '--card:0 0% 97%') })
  const c = cli(root, 'check', '--audit')
  expect(!/pinned/.test(c.out) && !(await doctorLine(root)), '[pinned-axes] a seed-governed entry (its stamp intact) whose code value changed is not reported as pinned — --force re-derives its value', () => c.out)
  const draft = await quiet(() => computeIdentity({ root, force: true }))
  expect(!(draft.declaredShadowed ?? []).length && /card: \{ value: "hsl\(0 0% 97%\)", from: figma/.test(draft.identityContent), '[pinned-axes] ...and --force does re-derive it', () => line(draft.identityContent, 'card'))
}

// ── [agree] (#247) and [shadow] ────────────────────────────────────────────────────────
{
  const cases = [
    ['root-pinned-dark-read', {}, '{ value: "hsl(0 0% 100%)", from: design, at: 2026-10-01 }', PIN_CSS('0 0% 98%')],
    ['dark-pinned', {}, '{ value: "hsl(60 4% 12%)", from: design, at: 2026-10-01 }', PIN_CSS('0 0% 100%')],
    ['scoped-dark', { tokenScopes: { prefer: ['.dark'] } }, '{ value: "hsl(0 0% 100%)", from: design, at: 2026-10-01 }', PIN_CSS('0 0% 100%')],
    ['same', {}, '{ value: "hsl(0 0% 100%)", from: design, at: 2026-10-01 }', PIN_CSS('0 0% 100%')],
    ['allow', '--everywhere', {}, '{ value: "hsl(0 0% 50%)", from: "dna allow", at: 2026-10-01, reason: "x" }', PIN_CSS('0 0% 100%')],
  ]
  for (const [tag, extra, pin, css] of cases) {
    const root = pinProject(`agree-${tag}`, PIN_CSS('0 0% 100%'), extra, pin)
    write(root, { 'ui/index.css': css })
    const draft = await quiet(() => computeIdentity({ root, force: true }))
    const fromStart = (draft.declaredShadowed ?? []).filter((d) => d.axis === 'palette' && !d.sameValue).map((d) => d.name).sort().join()
    const lint = await quiet(() => runLint({ root, audit: true }))
    const fromCheck = (lint.pinnedValues?.pinned ?? []).map((p) => p.name).sort().join()
    const fromDoctor = ((await doctorLine(root))?.pinnedValues?.pinned ?? []).map((p) => p.name).sort().join()
    expect(fromStart === fromCheck && fromCheck === fromDoctor, `[agree] ${tag}: start's shadow records, check and doctor name the same pinned entries (${JSON.stringify(fromCheck)})`, () => JSON.stringify({ fromStart, fromCheck, fromDoctor }))
  }
  // the shadow line names the declaration the pin is, instead of "NOT in the identity"
  const root = pinProject('shadow', PIN_CSS('0 0% 100%'), { tokenScopes: { prefer: ['.dark'] } })
  const f = cli(root, 'start', '--force')
  expect(f.out.includes('⚠ declared name shadowed by an adopted entry: palette.card — declared in source as hsl(60 4% 12%) (the value read: .dark, ui/index.css:2), but the identity\'s "card" is an adopted entry (from: design) holding hsl(0 0% 100%) — the value declared in :root (ui/index.css:1), not the one read; the value read is not in the identity.') && !/palette\.card[^\n]*NOT in the identity/.test(f.out),
    '[shadow] with .dark read and the pin equal to :root, the --force shadow line names the :root declaration — not "the declared value is NOT in the identity"', () => f.out)
}

// ── [allow] ────────────────────────────────────────────────────────────────────────────
{
  // beside a hand fix (kept in the adopted run)
  const root = r4('allow')
  cli(root, 'start', '--yes')
  editLine(root, 'card', '{ value: "hsl(0 0% 100%)", from: design, at: 2026-10-01, reason: "hand fix" }')
  cli(root, 'start', '--force')
  const a = cli(root, 'allow', '--everywhere', 'color', '#abcdef', '--as', 'blue-ink', '--why', 'one-off')
  const f = cli(root, 'start', '--force')
  expect(a.code === 0 && /^ {4}palette: unchanged$/m.test(f.out) && !/re-ordered/.test(f.out), '[allow] `dna allow` places its entry beside a hand fix exactly where `dna start` renders it (the next --force: palette unchanged, nothing re-ordered; only the seed line it appended is new in history)', () => `${a.out}\n${f.out}`)
  // beside an entry that holds the stamp of the seed the identity recorded (the seed file since edited): the seed's, not adopted
  const b = r4('allow-history')
  cli(b, 'start', '--yes')
  write(b, { 'docs/seed.jsonl': R4_SEED.replace('from the design file', 'from the v2 design file') })
  const a2 = cli(b, 'allow', '--everywhere', 'color', '#abcdef', '--as', 'blue-ink', '--why', 'one-off')
  const keys = (t) => t.split('\n').filter((l) => /^ {2}[\w-]+: \{/.test(l)).map((l) => l.trim().split(':')[0]).join()
  const allowed = keys(read(b))
  const f2 = cli(b, 'start', '--force')
  expect(allowed.startsWith('accent-1,card,blue-ink,') && keys(read(b)).startsWith(allowed), '[allow] dna allow writes the new entry after card (the seed\'s, rendered with the declared entries), where dna start then keeps it', () => `${allowed} → ${keys(read(b))}`)
  expect(a2.code === 0 && /~ card: reason "from the design file" → "from the v2 design file"/.test(f2.out) && !/re-ordered/.test(f2.out) && !f2.out.includes('hand fix kept'), '[allow] ...and beside an entry still holding the recorded seed\'s stamp, as the seed\'s: the next --force only re-stamps it, nothing re-ordered', () => f2.out)
}

// ── [promise] (review round 1) — the staleness line and doctor's fix state the seed exception ──
{
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' }
  const git = (root, ...a) => spawnSync('git', a, { cwd: root, env, encoding: 'utf8' })
  const root = r4('promise')
  git(root, 'init', '-q'); git(root, 'config', 'maintenance.auto', 'false'); git(root, 'config', 'gc.auto', '0')
  cli(root, 'start', '--yes')
  git(root, 'add', '-A'); git(root, 'commit', '-qm', 'identity')
  write(root, { 'ui/index.css': R4_CSS + '.x{color:#112233}\n' })
  git(root, 'commit', '-qam', 'source')
  const c = cli(root, 'check', '--audit')
  const SEED_CLAUSE = 'except one a `provenanceSeed` rule governs (its from, at and reason still exactly what the rule stamps; under a glob rule, its from), whose value is re-derived from code: to keep a value you set by hand there, change its `from` (or, under an exact rule, its `reason`, or its `at` where the rule stamped one)'
  // #664 — with no declared value changed, `dna check` prints the count on one short ℹ line; the
  // full staleness message (this promise) is the one `--json` / `dna_check` carry and doctor shows
  let stale = null
  const j = spawnSync(process.execPath, [BIN, 'check', '--audit', '--json'], { cwd: root, encoding: 'utf8', timeout: 120_000 }).stdout
  try { stale = JSON.parse(j).staleness } catch { /* named below */ }
  expect(stale?.commitsSinceExtraction === 1 && stale.message.includes(SEED_CLAUSE) && !stale.message.includes('The one thing that does not survive'), '[promise] dna check\'s staleness message (--json) says a seed-governed entry\'s value is re-derived, and how to keep a hand-set value', () => JSON.stringify(stale))
  expect(c.out.includes('ℹ identity: 1 commit(s) have touched checked source since; the identity holds no declared `from: code` value to compare with the code (its entries are observed in usage or recorded with another `from`), so a changed colour or size is not detected here') /* #674: every entry here is the seed's */ && !c.out.includes('findings may be stale'), '[promise] dna check prints the count on the short line (#664)', () => c.out)
  const d = (await runDoctor({ root })).checks.find((x) => x.id === 'identity')
  // #720 — doctor's fix is one short line: it names the seed-rule re-derivation and the README section,
  // and that section states the seed exception in full
  const readme = fs.readFileSync(new URL('../docs/REFERENCE.md', import.meta.url), 'utf8')
  const section = readme.split('\n### `from`, seed rules and hand fixes\n')[1]?.split('\n### ')[0] ?? ''
  expect(/entries a provenanceSeed rule governs/.test(d?.fix ?? '') && (d?.fix ?? '').includes('docs/REFERENCE.md, "`from`, seed rules and hand fixes"'), '[promise] ...and dna doctor\'s identity fix names the seed-rule re-derivation and the reference section', () => JSON.stringify(d))
  expect(/Seed-governed: re-derived like a `from: code` entry — its \*\*value comes from the code\*\*/.test(section) && /Your hand fix: kept verbatim/.test(section), '[promise] ...and that README section states the seed exception (a governed entry is re-derived; a hand fix is kept)', () => section.slice(0, 400))
}

// ── [unit] ─────────────────────────────────────────────────────────────────────────────
{
  const rule = { rule: 'palette.card', from: 'figma', at: '2026-08-01', reason: 'x "y" # z\tw' }
  const stamp = seedStampOf(rule)
  expect(stamp.from === 'figma' && stamp.at === '2026-08-01' && stamp.reason === 'x "y" # z\tw', '[unit] seedStampOf reads the stamp back as the identity reader reads it', () => JSON.stringify(stamp))
  expect(seedStampOf({ rule: 'a', from: 'f' }).at === null && seedStampOf({ rule: 'a', from: 'f' }).reason === null, '[unit] a rule with no at / no reason stamps none of its own')
  expect(seedStampOf({ rule: 'a', from: 'f', at: '2026-01-01', reason: 42 }).reason === '42', '[unit] a non-string reason is compared as the text dna writes for it')
  expect(seedGovernance({ from: 'figma', at: '2026-08-01', reason: 'x "y" # z\tw' }, [rule], 'palette.card').form === 'full', '[unit] the exact stamp: governed (full)')
  expect(seedGovernance({ from: 'figma', at: '2026-08-02', reason: 'x "y" # z\tw' }, [rule], 'palette.card').handFix, '[unit] a different at: a hand fix')
  expect(seedGovernance({ from: 'figma', at: '2026-08-01' }, [rule], 'palette.card').handFix, '[unit] a removed reason on an exact rule: a hand fix')
  expect(seedGovernance({ from: 'figma', at: '2025-01-01', reason: 'old' }, [rule], 'palette.card', [{ ...rule, at: '2025-01-01', reason: 'old' }]).form === 'full', '[unit] the stamp of the seed in history: governed')
  const glob = { rule: 'palette.accent-*', from: 'figma', at: '2026-08-01', reason: 'ramp' }
  expect(seedGovernance({ from: 'figma', at: '2026-10-01' }, [glob], 'palette.accent-2').form === 'glob-new', '[unit] a glob\'s new-token stamp (its from, no reason): governed (glob-new)')
  // #410: the reason is no part of a glob's stamp — a reason added or kept is the entry's own
  expect(seedGovernance({ from: 'figma', at: '2026-10-01', reason: 'mine' }, [glob], 'palette.accent-2').form === 'glob-new', '[unit] ...with a reason added by hand: still governed by the glob (#410: its reason is no part of the stamp)')
  expect(seedGovernance({ from: 'design', at: '2026-10-01', reason: 'mine' }, [glob], 'palette.accent-2').handFix, '[unit] ...with its from changed by hand: a hand fix')
  expect(seedGovernance({ from: 'x' }, [glob], 'palette.card').hit === null, '[unit] no rule matches: no hit')
  const parsed = parseIdentityText('palette:\n  card: { value: "#fff", from: design, at: 2026-01-01 }\n  a: { value: "#000", from: figma, at: 2026-08-01, reason: "x \\"y\\" # z\\tw" }\nhistory:\n  - {"rule":"palette.card","from":"figma","at":"2026-08-01"}\n  - not json\n')
  expect(historySeed(parsed).length === 1 && historySeed(parsed)[0].rule === 'palette.card', '[unit] historySeed reads the seed lines of the history block, and leaves out what is not one')
  expect(adoptedEntriesOf(parsed.palette, [rule], 'palette.').map(([n]) => n).sort().join() === 'a,card' && adoptedEntriesOf({ a: parsed.palette.a }, [{ ...rule, rule: 'palette.a' }], 'palette.').length === 0, '[unit] adoptedEntriesOf keeps the hand fix and re-derives the entry holding the stamp')
}

for (const d of scratch) fs.rmSync(d, { recursive: true, force: true })
console.log(failures ? `✗ hand-fixes-win: ${failures} failure(s)` : '✓ hand-fixes-win: all checks passed')
process.exit(failures ? 1 : 0)
