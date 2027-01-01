#!/usr/bin/env node
/**
 * Issue #361 / ADR-0005 — `dna doctor` names decisions that drifted, and a reason-less ignore
 * keeps suppressing but turns the `dna check` headline ⚠.
 *
 *   [repro]       the issue's reproduction: the stale allow (with where the token is used), the
 *                 inert allow (the theme config references it), the ignore that suppresses
 *                 nothing, the reason-less ignore and the ledger entry whose comment is gone —
 *                 each with its file:line or ledger line and its fix; the text report; the
 *                 headline in an audit AND in a diff run; `unreasonedIgnores` in dna_check;
 *                 `decisions` in dna_doctor; doctor writes nothing, check only appends.
 *   [clean]       decisions that all apply and have reasons: no `decisions` line, no suffix.
 *   [observed]    an ignore written before `dna start` covers an observed value: with a reason it
 *                 is the decision (not idle); without one it is named as reason-less (decides).
 *   [block]       an idle block ignore (named with its range), one naming no rule that exists.
 *   [rule-off]    an ignore for a rule that is off suppresses nothing; the allows of an off
 *                 ghost-tokens are not judged.
 *   [ghost-key]   a `--x` key matches no token and is named with the bare name to write.
 *   [unrecorded]  a ghost-tokens allow not yet recorded (until `dna check --audit`), and a family
 *                 `allowedFamilies` lists with no decision (until `dna allow family`).
 *   [alias]       a token consumed only by another token's definition: its allow is stale, and
 *                 the row names the consuming property.
 *   [ledger]      ledger line numbers past blank and malformed lines; a malformed line is not an
 *                 item (only counted under notChecked); a file deleted / no longer scanned.
 *   [partial]     a scanned file with an ignore that cannot be parsed, and a usage-scan file that
 *                 cannot be read, are named under notChecked.
 *   [crlf]        a BOM and CRLF line endings: the ignore on line 1 is found, its reason read clean.
 *   [crlf-ledger] ledger reasons an earlier dna stored for CRLF comments (a trailing comment close, code after an
 *                 ignore-line comment) still match their comment: not "comment gone".
 *   [font-stack]  a reason-less ignore above a font-stack declaration suppresses its finding: in
 *                 check (counted) and in doctor (not "suppresses nothing").
 *   [precedence]  a next-line ignore inside a block, both covering one finding: the next-line is
 *                 credited and the block named idle, in check's order.
 *   [unread]      a scanned file no resolver reads holding an ignore, and an unreadable ledger, make
 *                 an `unknown` line when nothing else drifted; malformed ledger lines alone do not.
 *   [cap]         a long list: eight rows of a kind in the text, "… and N more", all in --json.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { runDoctor, runLint } from '../core/index.mjs'
import { formatDoctor } from '../core/doctor.mjs'
import { setEngine } from '../core/engine.mjs'
// #694: learned is the default engine now; this test is about the old engine's behaviour, so it pins it
setEngine('old')
import { oldEngine } from './fixtures/old-engine.mjs'

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '../bin/dna.mjs')
let failures = 0
const expect = (cond, msg, got) => { if (!cond) { failures++; console.log(`  ✗ ${msg}${got ? `\n      got: ${got()}` : ''}`) } else console.log(`  ✓ ${msg}`) }
const J = JSON.stringify
console.log('\ndecision-drift (issue #361) — doctor names decisions that drifted; a reason-less ignore turns the headline ⚠')

const TW = 'tailwind.config.js' // generic-ok: the fixture's own theme config file name
const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' }
const scratch = []
const mk = (tag) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), `dna-drift-${tag}-`)); scratch.push(d); return d }
const write = (root, files) => { for (const [f, t] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), t) } }
const read = (root, f) => fs.readFileSync(path.join(root, f), 'utf8')
const git = (root, ...a) => spawnSync('git', a, { cwd: root, env, encoding: 'utf8' })
const cli = (root, ...args) => { const r = spawnSync(process.execPath, [BIN, ...oldEngine(args)], { cwd: root, env, encoding: 'utf8', timeout: 120_000 }); return { code: r.status, out: r.stdout, err: r.stderr } }
async function quiet(fn) { const log = console.log; console.log = () => {}; try { return await fn() } finally { console.log = log } }
const doctor = async (root) => (await runDoctor({ root })).checks.find((c) => c.id === 'decisions') ?? null
const items = (c, kind) => (c?.decisions?.items ?? []).filter((i) => i.kind === kind)
const cfgOf = (rules, extra = {}) => J({ includePaths: ['ui'], tokenSources: ['ui/**/*.css', 'tailwind.config.*'], ...extra, rules }, null, 2) + '\n'

// ── [repro] ────────────────────────────────────────────────────────────────────────────
{
  const root = mk('repro')
  git(root, 'init', '-q'); git(root, 'config', 'maintenance.auto', 'false'); git(root, 'config', 'gc.auto', '0')
  write(root, {
    'ui/tokens.css': ':root{--ink:#111111;--now-used:#222222;--wired:#333333}\n',
    'ui/a.css': '.a{color:var(--ink)}\n',
    [TW]: "export default { theme:{ extend:{ colors:{ wired:'hsl(var(--wired))' } } } }\n",
    'ds-lint.config.json': cfgOf({ 'ghost-tokens': { severity: 'warn', allow: { 'now-used': 'wired ahead of use', wired: 'kept for later' } } }),
  })
  cli(root, 'start', '--yes')
  write(root, { 'ui/a.css': '.a{color:var(--ink)}\n/* ds-lint-ignore-next-line color-family-allowlist — legal value anyway */\n.c{color:var(--ink)}\n/* ds-lint-ignore-next-line color-family-allowlist */\n.d{color:#abcdef}\n/* ds-lint-ignore-next-line color-family-allowlist — gone soon */\n.e{color:#fedcba}\n' })
  const c1 = cli(root, 'check', '--record', '--audit', '--only=lint')
  expect(c1.code === 0 && /^⚠ ds-lint clean — 2 file\(s\), 4 declaration\(s\) — audit \(whole repo\) — examined 2 · skipped 0 · 1 ignore has no reason$/m.test(c1.out), '[repro] audit: the headline is ⚠ with the count, exit 0', () => c1.out)
  expect(c1.out.includes('⚠ 1 ignore with no reason still suppresses findings: ui/a.css:4 (next-line, color-family-allowlist)') && c1.out.includes('from dna 0.3.0 an ignore with no reason will no longer suppress'),
    '[repro] audit: the reason-less ignore is named by file:line with the fix and the 0.3.0 note', () => c1.out)
  write(root, { 'ui/a.css': '.a{color:var(--ink)}\n.b{color:var(--now-used)}\n/* ds-lint-ignore-next-line color-family-allowlist — legal value anyway */\n.c{color:var(--ink)}\n/* ds-lint-ignore-next-line color-family-allowlist */\n.d{color:#abcdef}\n' })
  const ledgerBefore = read(root, '.dna/decisions.jsonl')
  cli(root, 'check', '--record', '--audit', '--only=lint')
  expect(read(root, '.dna/decisions.jsonl').startsWith(ledgerBefore), '[repro] check only appends to the ledger (what was there is byte-identical)')
  const ledger = read(root, '.dna/decisions.jsonl')
  const d = await doctor(root)
  expect(read(root, '.dna/decisions.jsonl') === ledger, '[repro] dna doctor leaves the ledger byte-identical')
  expect(d?.status === 'warn' && d.decisions.total === 5 && J(d.decisions.counts) === J({ 'stale-allow': 1, 'inert-allow': 1, 'idle-ignore': 1, 'unreasoned-ignore': 1, 'orphaned-ignore': 1 }), '[repro] doctor: a `decisions` line, warn, five decisions of five kinds', () => J(d?.decisions?.counts))
  const [stale] = items(d, 'stale-allow')
  expect(stale?.token === '--now-used' && J(stale.usedAt) === J({ file: 'ui/a.css', line: 2 }) && stale.where === 'ds-lint.config.json rules["ghost-tokens"].allow "now-used"' && stale.fix === 'remove it from the allow', '[repro] stale: --now-used, used at ui/a.css:2, by its config key, with the fix', () => J(stale))
  const [inert] = items(d, 'inert-allow')
  expect(inert?.token === '--wired' && inert.why === 'theme-config' && inert.referencedBy === TW && /references --wired, which ghost-tokens counts as use/.test(inert.what), '[repro] inert: --wired, referenced by the theme config as hsl(var(--wired))', () => J(inert))
  const [idle] = items(d, 'idle-ignore')
  expect(idle?.where === 'ui/a.css:3' && idle.via === 'next-line' && idle.reason === 'legal value anyway' && idle.fix === 'remove the comment', '[repro] idle: the .c ignore at ui/a.css:3, remove the comment', () => J(idle))
  const [bare] = items(d, 'unreasoned-ignore')
  expect(bare?.where === 'ui/a.css:5' && bare.suppressed === 1 && /still suppresses 1 finding; from dna 0\.3\.0/.test(bare.what), '[repro] reason-less: ui/a.css:5, still suppressing 1 finding, the 0.3.0 note', () => J(bare))
  const [orphan] = items(d, 'orphaned-ignore')
  const orphanLine = ledger.split('\n').findIndex((l) => l.includes('"gone soon"')) + 1
  expect(orphan?.why === 'comment-gone' && orphan.reason === 'gone soon' && orphan.value === 'color: #fedcba' && orphan.ledgerLine === orphanLine && orphan.where === `.dna/decisions.jsonl:${orphanLine}`, '[repro] orphaned: the #fedcba ledger entry, by its ledger line', () => J(orphan))
  expect(!items(d, 'orphaned-ignore').some((i) => i.reason == null), '[repro] the reason-less ledger entry is not orphaned: its comment is still there')
  const text = formatDoctor(await runDoctor({ root }))
  expect(/^ {2}⚠ decisions: 5 decisions drifted \(1 stale allow, 1 inert allow, 1 ignore that suppresses nothing, 1 ignore with no reason, 1 ledger entry whose ignore is gone\)$/m.test(text)
    && /^ {10}ds-lint\.config\.json rules\["ghost-tokens"\]\.allow "now-used" {2}--now-used is used at ui\/a\.css:2$/m.test(text)
    && /^ {10}ui\/a\.css:3 {2}ds-lint-ignore-next-line color-family-allowlist — "legal value anyway"$/m.test(text)
    && text.includes(`.dna/decisions.jsonl:${orphanLine}  ignore color-family-allowlist in ui/a.css — "gone soon" — the comment is`)
    && /fix: remove each stale or inert allow/.test(text), '[repro] the text report: the headline, one row per decision with where it is, the fix', () => text.slice(text.indexOf('decisions:') - 4))
  // diff mode: commit, change another file; the headline still counts it (every scanned file)
  git(root, 'add', '-A'); git(root, 'commit', '-qm', 'x')
  write(root, { 'ui/b.css': '.z{color:#abcdef}\n' })
  const c3 = cli(root, 'check', '--only=lint')
  expect(c3.code === 1 && /^✗ ds-lint — 1 error\(s\), 0 warning\(s\) — diff vs HEAD \(changed lines\) — examined 3 · skipped 0 · 1 ignore has no reason$/m.test(c3.out), '[repro] diff mode: the headline carries the count too (exit from the real finding)', () => c3.out)
  fs.rmSync(path.join(root, 'ui/b.css'))
  const lint = await quiet(() => runLint({ root, audit: true }))
  expect(lint.status === 'pass' && lint.code === 0 && J(lint.unreasonedIgnores) === J([{ file: 'ui/a.css', line: 5, via: 'next-line', rules: ['color-family-allowlist'], suppressed: 1 }]), '[repro] runLint: status pass, `unreasonedIgnores` names it', () => J(lint.unreasonedIgnores))
  const fake = () => { const tools = {}; return { tools, tool: (n, _d, _s, h) => { tools[n] = h } } }
  const { checkToolGroup } = await import('../mcp/tools/check-tools.mjs')
  const { doctorToolGroup } = await import('../mcp/tools/doctor-tools.mjs')
  const s1 = fake(); checkToolGroup.register(s1, async () => ({ root }))
  const p1 = JSON.parse((await quiet(() => s1.tools.dna_check({ audit: true, cwd: root, only: ['lint'] }))).content[0].text)
  expect(J(p1.unreasonedIgnores) === J(lint.unreasonedIgnores), '[repro] dna_check carries `unreasonedIgnores`', () => J(p1.unreasonedIgnores))
  const s2 = fake(); doctorToolGroup.register(s2, async () => ({ root }))
  const p2 = JSON.parse((await s2.tools.dna_doctor({ cwd: root })).content[0].text)
  expect(p2.checks?.find((c) => c.id === 'decisions')?.decisions?.total === 5, '[repro] dna_doctor carries the `decisions` check')
  expect(read(root, '.dna/decisions.jsonl').startsWith(ledger), '[repro] every command since left what the ledger held byte-identical')
}

// ── [clean] ────────────────────────────────────────────────────────────────────────────
{
  const root = mk('clean')
  write(root, {
    'ui/tokens.css': ':root{--ink:#111111;--legacy:#222222}\n',
    'ui/a.css': '.a{color:var(--ink)}\n',
    'ds-lint.config.json': cfgOf({ 'ghost-tokens': { allow: { legacy: 'kept for the old theme' } } }),
  })
  cli(root, 'start', '--yes')
  write(root, { 'ui/a.css': '.a{color:var(--ink)}\n/* ds-lint-ignore-next-line color-family-allowlist — legacy brand blue */\n.b{color:#0a0b0c}\n' })
  const c = cli(root, 'check', '--record', '--audit', '--only=lint')
  expect(/^✓ ds-lint clean — /m.test(c.out) && !/ignore has no reason|ignores have no reason/.test(c.out), '[clean] decisions that all apply with reasons: ✓, no suffix', () => c.out)
  expect((await doctor(root)) === null, '[clean] no `decisions` line in doctor')
  const lint = await quiet(() => runLint({ root, audit: true }))
  expect(!('unreasonedIgnores' in lint), '[clean] no `unreasonedIgnores` on the result')
}

// ── [observed] an ignore written before `dna start` ───────────────────────────────────
{
  const root = mk('observed')
  write(root, {
    'ui/tokens.css': ':root{--ink:#111111}\n',
    'ui/a.css': '.a{color:var(--ink)}\n/* ds-lint-ignore-next-line color-family-allowlist — partner brand */\n.b{color:#0a0b0c}\n/* ds-lint-ignore-next-line color-family-allowlist */\n.c{color:#0d0e0f}\n',
    'ds-lint.config.json': cfgOf({}),
  })
  cli(root, 'start', '--yes')
  const d = await doctor(root)
  expect(!items(d, 'idle-ignore').length, '[observed] an ignore covering an observed value is not idle: it is what decides it', () => J(d?.decisions?.items))
  const [u] = items(d, 'unreasoned-ignore')
  // #692 (E6): a value seen only under an ignore is not recorded, so the ignore is what keeps its finding
  // quiet — with no reason, it is named as one that suppresses a finding
  expect(u?.where === 'ui/a.css:4' && u.suppressed === 1 && u.decides === 0, '[observed] a reason-less one is named: the value is not recorded (#692), so it suppresses the finding', () => J(u))
  const c = cli(root, 'check', '--record', '--audit', '--only=lint')
  expect(/^⚠ ds-lint clean .* · 1 ignore has no reason$/m.test(c.out), '[observed] check: it suppresses a finding there (the value is not recorded), so the headline says so', () => c.out)
}

// ── [block] ────────────────────────────────────────────────────────────────────────────
{
  const root = mk('block')
  write(root, { 'ui/tokens.css': ':root{--ink:#111111}\n', 'ui/a.css': '.a{color:var(--ink)}\n', 'ds-lint.config.json': cfgOf({}) })
  cli(root, 'start', '--yes')
  write(root, { 'ui/a.css': '.a{color:var(--ink)}\n/* ds-lint-ignore-start color-family-allowlist — old card */\n.b{color:var(--ink)}\n/* ds-lint-ignore-end */\n/* ds-lint-ignore-next-line colour-family-allowlist — typo */\n.c{color:#010203}\n/* ds-lint-ignore-start — real */\n.d{color:#040506}\n/* ds-lint-ignore-end */\n' })
  const d = await doctor(root)
  const idle = items(d, 'idle-ignore')
  expect(idle.length === 2 && idle[0].where === 'ui/a.css:2–4' && idle[0].via === 'block' && idle[0].end === 4, '[block] an idle block is named with its range', () => J(idle))
  expect(J(idle[1]?.unknownRules) === J(['colour-family-allowlist']) && /no such rule/.test(idle[1].what), '[block] an ignore naming no rule that exists: idle, and the name is said', () => J(idle[1]))
  expect(!idle.some((i) => i.line === 7), '[block] a block that suppresses a finding is not idle')
}

// ── [rule-off] ─────────────────────────────────────────────────────────────────────────
{
  const root = mk('rule-off')
  write(root, {
    'ui/tokens.css': ':root{--ink:#111111;--legacy:#222222}\n',
    'ui/a.css': '.a{color:var(--ink)}\n',
    'ds-lint.config.json': cfgOf({ 'ghost-tokens': { severity: 'off', allow: { ink: 'x', nothing: 'y' } }, 'off-grid-spacing': { severity: 'off' } }),
  })
  cli(root, 'start', '--yes')
  write(root, { 'ui/a.css': '.a{color:var(--ink)}\n.b{padding:7px} /* ds-lint-ignore-line off-grid-spacing — optical */\n' })
  const d = await doctor(root)
  const idle = items(d, 'idle-ignore')
  expect(idle.length === 1 && /off-grid-spacing is off/.test(idle[0].what), '[rule-off] an ignore for a rule that is off suppresses nothing, and says the rule is off', () => J(d?.decisions?.items))
  expect(!(d?.decisions?.items ?? []).some((i) => i.rule === 'ghost-tokens'), '[rule-off] the allows of an off ghost-tokens are not judged')
}

// ── [ghost-key] ────────────────────────────────────────────────────────────────────────
{
  const root = mk('ghost-key')
  write(root, {
    'ui/tokens.css': ':root{--ink:#111111;--legacy-ink:#222222}\n',
    'ui/a.css': '.a{color:var(--ink)}\n',
    'ds-lint.config.json': cfgOf({ 'ghost-tokens': { allow: { '--legacy-ink': 'kept for the old theme', nope: 'gone' } } }),
  })
  cli(root, 'start', '--yes')
  const c = cli(root, 'check', '--record', '--audit', '--only=lint')
  expect(/warn {3}ghost-tokens +--legacy-ink/.test(c.out), '[ghost-key] fixture: the `--legacy-ink` key does not keep --legacy-ink (the rule warns)', () => c.out)
  const inert = items(await doctor(root), 'inert-allow')
  expect(inert.length === 2 && inert[0].bareName === 'legacy-ink' && inert[0].fix === 'write the key as "legacy-ink"', '[ghost-key] the `--x` key is named inert, with the bare name to write', () => J(inert))
  expect(inert[1]?.key === 'nope' && inert[1].why === 'not-declared' && /no token source declares --nope/.test(inert[1].what), '[ghost-key] an allow for a token no source declares is inert', () => J(inert[1]))
}

// ── [unrecorded] ───────────────────────────────────────────────────────────────────────
{
  const root = mk('unrecorded')
  write(root, {
    'ui/tokens.css': ':root{--ink:#111111;--legacy:#222222}\n',
    'ui/a.css': '.a{color:var(--ink)}\n',
    'ui/X.tsx': 'export const X = () => <div className="bg-slate-100" />\n',
    'ds-lint.config.json': cfgOf({ 'ghost-tokens': { allow: { legacy: 'kept for the old theme' } }, 'color-family-allowlist': { severity: 'error', allowedFamilies: ['slate'] } }),
  })
  cli(root, 'start', '--yes')
  // `dna start` writes no ledger: neither allow has a decision yet
  const u = items(await doctor(root), 'unrecorded-allow')
  expect(u.length === 2 && u[0].token === '--legacy' && /`dna check --audit` records it/.test(u[0].fix) && u[1].family === 'slate' && u[1].fix === 'dna allow family slate --why "…" records it', '[unrecorded] a ghost-tokens allow and an allowedFamilies family with no ledger decision, each with what records it', () => J(u))
  cli(root, 'check', '--record', '--audit', '--only=lint')
  const u2 = items(await doctor(root), 'unrecorded-allow')
  expect(u2.length === 1 && u2[0].family === 'slate', '[unrecorded] after `dna check --audit` the ghost-tokens allow is recorded and no longer listed', () => J(u2))
  const a = cli(root, 'allow', '--everywhere', 'family', 'slate', '--why', 'neutral surfaces')
  expect(a.code === 0 && a.out.includes('the decision is recorded now'), '[unrecorded] `dna allow family slate` records the missing decision', () => a.out + a.err)
  expect((await doctor(root)) === null, '[unrecorded] then nothing is listed')
}

// ── [alias] ────────────────────────────────────────────────────────────────────────────
{
  const root = mk('alias')
  write(root, {
    'ui/tokens.css': ':root{--green:#00aa00;\n  --text:var(--green)}\n',
    'ui/a.css': '.a{color:var(--text)}\n',
    'ds-lint.config.json': cfgOf({ 'ghost-tokens': { allow: { green: 'primitive' } } }),
  })
  cli(root, 'start', '--yes')
  const [s] = items(await doctor(root), 'stale-allow')
  expect(s?.token === '--green' && s.usedAt.by === '--text' && s.brief === '--green is consumed by --text in ui/tokens.css:2', '[alias] consumed only by another token\'s definition: stale, naming the property', () => J(s))
}

// ── [ledger] ───────────────────────────────────────────────────────────────────────────
{
  const root = mk('ledger')
  write(root, { 'ui/tokens.css': ':root{--ink:#111111}\n', 'ui/a.css': '.a{color:var(--ink)}\n', 'gone/b.css': '.b{}\n', 'ds-lint.config.json': cfgOf({}) })
  cli(root, 'start', '--yes')
  cli(root, 'check', '--record', '--audit', '--only=lint') // the ledger dna check writes, then hand-added lines after it
  const before = read(root, '.dna/decisions.jsonl')
  const rows = [
    '',
    '<<<<<<< HEAD',
    J({ ts: 't', type: 'ignore', rule: 'color-family-allowlist', scope: 'ui/a.css', value: 'color: #123456', reason: 'old promo' }),
    J({ ts: 't', type: 'ignore', rule: 'color-family-allowlist', scope: 'ui/deleted.css', value: 'color: #123456', reason: 'r' }),
    J({ ts: 't', type: 'ignore', rule: 'color-family-allowlist', scope: 'gone/b.css', value: 'color: #123456', reason: 'r' }),
    J({ ts: 't', type: 'ignore', rule: 'color-family-allowlist', scope: 'ui/a.css', value: 'color: #123456', reason: 'old promo' }),
  ]
  fs.writeFileSync(path.join(root, '.dna/decisions.jsonl'), before + rows.join('\n') + '\n')
  const n = before.split('\n').length - 1
  const ledger = read(root, '.dna/decisions.jsonl')
  const d = await doctor(root)
  const o = items(d, 'orphaned-ignore')
  expect(o.length === 3 && o[0].ledgerLine === n + 3 && o[0].why === 'comment-gone' && o[1].why === 'file-gone' && o[2].why === 'not-scanned', '[ledger] by their ledger lines, past a blank and a malformed line; a repeated entry once; file gone, not scanned, comment gone', () => J(o.map((x) => [x.ledgerLine, x.why])))
  expect(d.decisions.notChecked.malformedLedgerLines === 1 && !d.decisions.items.some((i) => /<<<</.test(J(i))), '[ledger] the malformed line is not an item: only counted under notChecked (dna check names it)', () => J(d.decisions.notChecked))
  const c = cli(root, 'check', '--record', '--audit', '--only=lint')
  expect((c.out.match(/decisions\.jsonl:\d+ is not valid JSON — skipped/g) || []).length === 1, '[ledger] dna check names the malformed line once, as before', () => c.out)
  expect(read(root, '.dna/decisions.jsonl').startsWith(ledger), '[ledger] the ledger is byte-identical (check only appended)')
}

// ── [partial] ──────────────────────────────────────────────────────────────────────────
{
  const root = mk('partial')
  write(root, {
    'ui/tokens.css': ':root{--ink:#111111;--legacy:#222222}\n',
    'ui/a.css': '.a{color:var(--ink)}\n/* ds-lint-ignore-next-line color-family-allowlist — r */\n.b{color:var(--ink)}\n',
    'ds-lint.config.json': cfgOf({ 'ghost-tokens': { allow: { legacy: 'r' } } }),
  })
  cli(root, 'start', '--yes')
  write(root, { 'ui/broken.css': '/* ds-lint-ignore-next-line color-family-allowlist — r */\n.b{color:#010203\n', 'ui/locked.css': '.x{color:var(--legacy)}\n' })
  fs.chmodSync(path.join(root, 'ui/locked.css'), 0o000)
  const d = await doctor(root)
  const nc = d?.decisions?.notChecked ?? {}
  const readable = (() => { try { fs.readFileSync(path.join(root, 'ui/locked.css')); return true } catch { return false } })()
  expect(J(nc.files) === J(readable ? ['ui/broken.css'] : ['ui/broken.css', 'ui/locked.css']), '[partial] a scanned file whose ignores could not be checked is named', () => J(nc))
  if (!readable) expect(J(nc.usageFiles) === J(['ui/broken.css', 'ui/locked.css']) && d.detail.includes('so a token used only there is not seen as used'), '[partial] a usage-scan file not read is named: a token used only there is not seen as used', () => J(nc))
  else console.log('  • NOT EXERCISED: [partial] an unreadable file (running as a user who reads mode-000 files)')
  fs.chmodSync(path.join(root, 'ui/locked.css'), 0o644)
}

// ── [crlf] CRLF line endings and a BOM ──────────────────────────────────────────────────
{
  const root = mk('crlf')
  write(root, { 'ui/tokens.css': ':root{--ink:#111111}\n', 'ui/a.css': '.a{color:var(--ink)}\n', 'ds-lint.config.json': cfgOf({}) })
  cli(root, 'start', '--yes')
  write(root, { 'ui/a.css': '﻿/* ds-lint-ignore-next-line color-family-allowlist */\r\n.b{color:#0a0b0c}\r\n/* ds-lint-ignore-next-line color-family-allowlist — legal anyway */\r\n.c{color:var(--ink)}\r\n' })
  const c = cli(root, 'check', '--record', '--audit', '--only=lint')
  expect(/ · 1 ignore has no reason$/m.test(c.out) && c.out.includes('ui/a.css:1 (next-line, color-family-allowlist)'), '[crlf] a BOM file with CRLF: the reason-less ignore on line 1 is counted and named', () => c.out)
  const d = await doctor(root)
  expect(items(d, 'unreasoned-ignore')[0]?.line === 1 && items(d, 'idle-ignore')[0]?.reason === 'legal anyway', '[crlf] doctor: the reason-less one on line 1; the idle one with its reason read without the \\r', () => J(d?.decisions?.items))
}

// ── [crlf-ledger] ledger reasons as earlier dna versions stored them for CRLF files ─────
{
  const root = mk('crlf-ledger')
  write(root, { 'ui/tokens.css': ':root{--ink:#111111}\n', 'ui/a.css': '.a{color:var(--ink)}\n', 'ds-lint.config.json': cfgOf({}) })
  cli(root, 'start', '--yes')
  write(root, { 'ui/a.css': '.a{color:var(--ink)}\r\n/* ds-lint-ignore-next-line color-family-allowlist — vendor widget */\r\n.b{color:#abcdef}\r\n.c{color:#0d0e0f} /* ds-lint-ignore-line color-family-allowlist — one-off */ .x{}\r\n' })
  cli(root, 'check', '--record', '--audit', '--only=lint')
  // exactly as 0.2.21 wrote them: the block comment's ` */`, and the code after an ignore-line comment
  fs.appendFileSync(path.join(root, '.dna/decisions.jsonl'), J({ ts: '2026-10-01T00:00:00.000Z', type: 'ignore', rule: 'color-family-allowlist', scope: 'ui/a.css', value: 'color: #abcdef', reason: 'vendor widget */' }) + '\n'
    + J({ ts: '2026-10-01T00:00:00.000Z', type: 'ignore', rule: 'color-family-allowlist', scope: 'ui/a.css', value: 'color: #0d0e0f', reason: 'one-off */ .x{}' }) + '\n')
  const d = await doctor(root)
  expect(!items(d, 'orphaned-ignore').length, '[crlf-ledger] a CRLF reason stored with ` */` (or the code after it) by an earlier dna is not "comment gone"', () => J(d?.decisions?.items))
}

// ── [font-stack] an ignore on a font-stack declaration ──────────────────────────────────
{
  const root = mk('font-stack')
  write(root, { 'ui/tokens.css': ':root{\n  --font-sans: "Alpha Sans", sans-serif;\n}\n', 'ui/a.css': '.a{font-family:var(--font-sans)}\n', 'ds-lint.config.json': cfgOf({}) })
  cli(root, 'start', '--yes')
  expect(/^fonts:/m.test(read(root, '.dna/identity.yaml')) && read(root, '.dna/identity.yaml').includes('Alpha Sans'), '[font-stack] fixture: dna start recorded a fonts block with Alpha Sans')
  write(root, { 'ui/tokens.css': ':root{\n  /* ds-lint-ignore-next-line font-family-allowlist */\n  --font-sans: "Gamma Serif", serif;\n}\n' })
  const c = cli(root, 'check', '--record', '--audit', '--only=lint')
  expect(/ · 1 ignore has no reason$/m.test(c.out) && c.out.includes('ui/tokens.css:2 (next-line, font-family-allowlist)'), '[font-stack] check: the reason-less ignore above the font stack suppresses its finding, and is counted', () => c.out)
  const d = await doctor(root)
  const [u] = items(d, 'unreasoned-ignore')
  expect(u?.where === 'ui/tokens.css:2' && u.suppressed === 1 && !items(d, 'idle-ignore').length, '[font-stack] doctor: it suppresses 1 finding, not "suppresses nothing"', () => J(d?.decisions?.items))
}

// ── [precedence] a next-line ignore inside a block, both covering one finding ───────────
{
  const root = mk('precedence')
  write(root, { 'ui/tokens.css': ':root{--ink:#111111}\n', 'ui/a.css': '.a{color:var(--ink)}\n', 'ds-lint.config.json': cfgOf({}) })
  cli(root, 'start', '--yes')
  write(root, { 'ui/a.css': '/* ds-lint-ignore-start color-family-allowlist — block reason */\n/* ds-lint-ignore-next-line color-family-allowlist — line reason */\n.b{color:#0a0b0c}\n/* ds-lint-ignore-end */\n' })
  const c = cli(root, 'check', '--record', '--audit', '--only=lint')
  expect(!c.out.includes('ignore block') && read(root, '.dna/decisions.jsonl').includes('"reason":"line reason"') && !read(root, '.dna/decisions.jsonl').includes('"reason":"block reason"'), '[precedence] fixture: check suppresses with the line ignore, not the block', () => c.out)
  const d = await doctor(root)
  const idle = items(d, 'idle-ignore')
  expect(idle.length === 1 && idle[0].via === 'block' && idle[0].where === 'ui/a.css:1–4', '[precedence] doctor credits the next-line ignore and names the block idle, as check orders them', () => J(d?.decisions?.items))
}

// ── [unread] what could not be read is named, even with nothing drifted ─────────────────
{
  const root = mk('no-resolver')
  write(root, { 'ui/tokens.css': ':root{--ink:#111111}\n', 'ui/a.css': '.a{color:var(--ink)}\n', 'ds-lint.config.json': cfgOf({}) })
  cli(root, 'start', '--yes')
  write(root, { 'ui/Card.vue': '<template><div/></template>\n<style>\n/* ds-lint-ignore-next-line color-family-allowlist — r */\n.a{color:#010203}\n</style>\n' })
  const d = await doctor(root)
  expect(d?.status === 'unknown' && J(d.decisions.notChecked.files) === J(['ui/Card.vue']) && /no decision drifted among what was read, but 1 scanned file could not be read or parsed/.test(d.detail), '[unread] a scanned file no resolver reads, holding an ignore: named, and the line is `unknown` (nothing else drifted)', () => J(d))
  const text = formatDoctor(await runDoctor({ root }))
  expect(/^ {2}• decisions: unknown — no decision drifted among what was read/m.test(text), '[unread] the text line is `unknown` with what was not read', () => text)
}
{
  const root = mk('ledger-dir')
  write(root, { 'ui/tokens.css': ':root{--ink:#111111}\n', 'ui/a.css': '.a{color:var(--ink)}\n', 'ds-lint.config.json': cfgOf({}) })
  cli(root, 'start', '--yes')
  fs.rmSync(path.join(root, '.dna/decisions.jsonl'), { force: true })
  fs.mkdirSync(path.join(root, '.dna/decisions.jsonl'))
  const d = await doctor(root)
  expect(d?.status === 'unknown' && typeof d.decisions.notChecked.ledger === 'string' && /the decision ledger could not be read/.test(d.detail), '[unread] an unreadable ledger (a directory): `unknown`, saying so — never no line', () => J(d))
}
{
  // malformed ledger lines alone: `dna check` names them (#197), doctor does not repeat them
  const root = mk('malformed-only')
  write(root, { 'ui/tokens.css': ':root{--ink:#111111}\n', 'ui/a.css': '.a{color:var(--ink)}\n', 'ds-lint.config.json': cfgOf({}) })
  cli(root, 'start', '--yes')
  fs.mkdirSync(path.join(root, '.dna'), { recursive: true })
  fs.appendFileSync(path.join(root, '.dna/decisions.jsonl'), '<<<<<<< HEAD\n')
  expect((await doctor(root)) === null, '[unread] malformed ledger lines alone give no `decisions` line (not reported twice)')
}

// ── [cap] a long list: the first 8 of a kind in the text, every one in --json ─────────────
{
  const root = mk('cap')
  write(root, { 'ui/tokens.css': ':root{--ink:#111111}\n', 'ui/a.css': '.a{color:var(--ink)}\n', 'ds-lint.config.json': cfgOf({}) })
  cli(root, 'start', '--yes')
  write(root, { 'ui/a.css': Array.from({ length: 10 }, (_, i) => `/* ds-lint-ignore-next-line color-family-allowlist — r${i} */\n.a${i}{color:var(--ink)}\n`).join('') })
  const result = await runDoctor({ root })
  const c = result.checks.find((x) => x.id === 'decisions')
  const text = formatDoctor(result)
  expect(items(c, 'idle-ignore').length === 10 && (text.match(/^ {10}ui\/a\.css:\d+ {2}ds-lint-ignore-next-line/gm) || []).length === 8 && text.includes('… and 2 more (`--json` lists all 10)') && c.detail.includes('; … and 2 more (`decisions.items` lists all 10)'),
    '[cap] ten idle ignores: eight rows and "… and 2 more" in the text and the detail, all ten in decisions.items', () => text.slice(text.indexOf('decisions:')))
}

for (const d of scratch) fs.rmSync(d, { recursive: true, force: true })
console.log(failures ? `\n✗ decision-drift: ${failures} failure(s)` : '\n✓ decision-drift: all checks passed')
process.exit(failures ? 1 : 0)
