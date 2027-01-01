#!/usr/bin/env node
/**
 * Issue #723 (2) — a ledger at a place a config used to choose (`"ledgerDir": ".ds-lint"`), which dna
 * no longer reads since #685. Doctor names the file and its entry count and explains the allows
 * decided there (not "allows with no ledger decision"); `dna ledger copy` copies — never moves — its
 * decisions into .dna/decisions.jsonl, on that explicit command only, under #685's rules (no link,
 * not in .git, a regular file inside the repository; every line read as any ledger line is).
 *
 *   [orphan]  doctor before the copy: ledger-paths names the file and count; the family allow is
 *             `old-ledger-allow`, not `unrecorded-allow`; doctor and check write nothing there.
 *   [dry]     --dry-run says how many, writes nothing.
 *   [copy]    copies the decisions (data only: a line holding `$(…)` runs nothing), names the
 *             malformed line, leaves the old file byte-identical; doctor then lists nothing.
 *   [again]   a second copy copies nothing.
 *   [merge]   a target with decisions: only the missing ones are appended.
 *   [clash]   an `allow` with an `in` on both sides for one rule: refused, nothing written.
 *   [unsafe]  a link, a link on the way, .git, a FIFO, outside the repository: refused, named,
 *             nothing written.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { runDoctor } from '../core/index.mjs'
import { setEngine } from '../core/engine.mjs'
setEngine('old') // the colour-family allow is the old engine's rule (as test/decision-drift.test.mjs)
import { oldEngine } from './fixtures/old-engine.mjs'

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '../bin/dna.mjs')
let failures = 0
const expect = (cond, msg, got) => { if (!cond) { failures++; console.log(`  ✗ ${msg}${got ? `\n      got: ${typeof got === 'function' ? got() : JSON.stringify(got)}` : ''}`) } else console.log(`  ✓ ${msg}`) }
console.log('\nold-ledger (#723) — a ledger the config used to name: named by doctor, copied only on `dna ledger copy`')

const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' }
const scratch = []
const mk = (tag) => { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `dna-723-ledger-${tag}-`))); scratch.push(d); return d }
const write = (root, files) => { for (const [f, t] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), t) } }
const read = (root, f) => { try { return fs.readFileSync(path.join(root, f), 'utf8') } catch { return null } }
const git = (root, ...a) => spawnSync('git', a, { cwd: root, env, encoding: 'utf8' })
const cli = (root, ...args) => { const r = spawnSync(process.execPath, [BIN, ...oldEngine(args)], { cwd: root, env, encoding: 'utf8', timeout: 120_000 }); return { code: r.status, out: r.stdout, err: r.stderr } }
const doctorOf = async (root) => (await runDoctor({ root })).checks
const byId = (checks, id) => checks.find((c) => c.id === id) ?? null
const items = (c, kind) => (c?.decisions?.items ?? []).filter((i) => i.kind === kind)
const J = JSON.stringify

const OLD = [
  { ts: '2026-01-01T00:00:00.000Z', type: 'severity', rule: 'prefer-token', scope: 'warn', reason: null },
  { ts: '2026-01-02T00:00:00.000Z', type: 'allow', rule: 'families.allowed.slate', scope: 'slate', reason: 'neutral surfaces' },
  { ts: '2026-01-03T00:00:00.000Z', type: 'ignore', rule: 'color-family-allowlist', scope: 'ui/X.tsx', reason: 'legacy' },
  { ts: '2026-01-04T00:00:00.000Z', type: 'note', rule: 'x', scope: '$(touch PWNED)', reason: '`touch PWNED2`' },
]
const OLD_TEXT = `${OLD.slice(0, 2).map((d) => J(d)).join('\n')}\nthis line is not json\n${OLD.slice(2).map((d) => J(d)).join('\n')}\n`
function project(tag, { ledgerDir = '.ds-lint', oldText = OLD_TEXT, extra = {} } = {}) {
  const root = mk(tag)
  git(root, 'init', '-q'); git(root, 'config', 'maintenance.auto', 'false'); git(root, 'config', 'gc.auto', '0')
  write(root, {
    'ui/tokens.css': ':root{--ink:#111111}\n',
    'ui/a.css': '.a{color:var(--ink)}\n',
    'ui/X.tsx': 'export const X = () => <div className="bg-slate-100" />\n',
    'ds-lint.config.json': J({ includePaths: ['ui'], tokenSources: ['ui/**/*.css'], ledgerDir, rules: { 'color-family-allowlist': { severity: 'error', allowedFamilies: ['slate'] } } }, null, 2) + '\n',
    ...(oldText != null ? { [`${ledgerDir}/decisions.jsonl`]: oldText } : {}),
    ...extra,
  })
  cli(root, 'start', '--yes')
  return root
}

// ── [orphan] / [dry] / [copy] / [again] ─────────────────────────────────────────────────
{
  const root = project('orphan')
  const before = await doctorOf(root)
  const lp = byId(before, 'ledger-paths')
  expect(lp?.status === 'warn' && lp.detail.includes('.ds-lint/decisions.jsonl holds 4 decisions (and 1 line that is not a decision) dna no longer reads') && /`dna ledger copy` copies them there/.test(lp.detail), '[orphan] ledger-paths names the old file, its 4 decisions and the copy command', () => lp?.detail)
  expect(/^run `dna ledger copy`/.test(lp.fix) && lp.oldLedger?.entries === 4 && lp.oldLedger.notInLedger === 4, '[orphan] its fix is `dna ledger copy` first; --json carries the counts', () => J([lp.fix, lp.oldLedger]))
  const dec = byId(before, 'decisions')
  expect(!items(dec, 'unrecorded-allow').length && items(dec, 'old-ledger-allow')[0]?.family === 'slate' && /decided in \.ds-lint\/decisions\.jsonl, which dna no longer reads/.test(items(dec, 'old-ledger-allow')[0].brief), '[orphan] the slate allow is explained as decided in the old ledger — not "allow with no ledger decision"', () => J(dec?.decisions?.items))
  expect(/1 allow decided only in the old ledger/.test(dec.detail) && dec.fix.includes('`dna ledger copy`'), '[orphan] the decisions headline and fix say so', () => J([dec.detail, dec.fix]))
  cli(root, 'check', '--audit', '--only=lint')
  expect(read(root, '.ds-lint/decisions.jsonl') === OLD_TEXT && read(root, '.dna/decisions.jsonl') === null, '[orphan] doctor and check copy nothing on their own (no automatic copy)')

  const dry = cli(root, 'ledger', 'copy', '--dry-run')
  expect(dry.code === 0 && /would copy 4 decisions from \.ds-lint\/decisions\.jsonl into \.dna\/decisions\.jsonl\. Nothing written\./.test(dry.out) && read(root, '.dna/decisions.jsonl') === null, '[dry] --dry-run names how many, writes nothing', () => dry.out + dry.err)

  const c = cli(root, 'ledger', 'copy')
  const copied = (read(root, '.dna/decisions.jsonl') ?? '').split('\n').filter(Boolean)
  expect(c.code === 0 && /✓ dna ledger copy: copied 4 decisions from \.ds-lint\/decisions\.jsonl into \.dna\/decisions\.jsonl/.test(c.out), '[copy] exit 0, says what was copied where', () => c.out + c.err)
  expect(/1 line of \.ds-lint\/decisions\.jsonl is not a decision and is not copied: line 3/.test(c.out), '[copy] the malformed line is named by number, not copied', () => c.out)
  expect(J(copied.map((l) => JSON.parse(l))) === J(OLD) && copied.every((l) => !l.includes('\n')), '[copy] the 4 decisions, as parsed, one line each', () => copied.join('\n'))
  expect(read(root, '.ds-lint/decisions.jsonl') === OLD_TEXT, '[copy] the old file is left byte-identical (a copy, never a move)')
  expect(!fs.existsSync(path.join(root, 'PWNED')) && !fs.existsSync(path.join(root, 'PWNED2')), '[copy] a line holding $(…) and backticks is data: nothing ran')
  const after = await doctorOf(root)
  const decAfter = byId(after, 'decisions')
  expect(!items(decAfter, 'old-ledger-allow').length && !items(decAfter, 'unrecorded-allow').length, '[copy] doctor then lists no allow as undecided or decided only in the old ledger', () => J(decAfter))
  expect(items(decAfter, 'orphaned-ignore')[0]?.file === 'ui/X.tsx', '[copy] and the copied decisions are read: the old ignore entry whose comment is gone is now named, as for any ledger', () => J(decAfter))
  expect(/all of them in \.dna\/decisions\.jsonl too — it can be deleted/.test(byId(after, 'ledger-paths').detail) && /and delete \.ds-lint\/decisions\.jsonl$/.test(byId(after, 'ledger-paths').fix), '[copy] ledger-paths: the old file is all copied, delete it and the key', () => J(byId(after, 'ledger-paths')))

  const again = cli(root, 'ledger', 'copy')
  expect(again.code === 0 && /already in \.dna\/decisions\.jsonl — nothing copied/.test(again.out) && (read(root, '.dna/decisions.jsonl') ?? '').split('\n').filter(Boolean).length === 4, '[again] a second copy copies nothing', () => again.out)
}

// ── [merge] ──────────────────────────────────────────────────────────────────────────────
{
  const root = project('merge', { extra: { '.dna/decisions.jsonl': `${J(OLD[0])}\n${J({ ts: '2026-12-01T00:00:00.000Z', type: 'severity', rule: 'off-grid-spacing', scope: 'warn', reason: null })}\n` } })
  const was = read(root, '.dna/decisions.jsonl')
  const c = cli(root, 'ledger', 'copy')
  const now = read(root, '.dna/decisions.jsonl')
  expect(c.code === 0 && /copied 3 decisions .* \(1 already there, not copied again\)/.test(c.out), '[merge] only the decisions not already there are copied', () => c.out + c.err)
  expect(now.startsWith(was) && now.slice(was.length).split('\n').filter(Boolean).map((l) => JSON.parse(l).ts).join() === [OLD[1].ts, OLD[2].ts, OLD[3].ts].join(), '[merge] appended after what was there (append-only), in the old file\'s order', () => now)
}

// ── [clash] ──────────────────────────────────────────────────────────────────────────────
{
  const scoped = (ts, inPath) => J({ ts, type: 'allow', rule: 'palette.brand', scope: '#123456', reason: `only in ${inPath}`, in: inPath })
  const root = project('clash', { oldText: `${scoped('2026-01-01T00:00:00.000Z', 'ui/old/')}\n`, extra: { '.dna/decisions.jsonl': `${scoped('2026-12-01T00:00:00.000Z', 'ui/new/')}\n` } })
  const was = read(root, '.dna/decisions.jsonl')
  const c = cli(root, 'ledger', 'copy')
  expect(c.code === 1 && /already records where palette\.brand is allowed \(`in`\).*Nothing copied\. Merge those lines by hand/.test(c.err) && read(root, '.dna/decisions.jsonl') === was, '[clash] two `in` decisions for one rule: refused, named, nothing written', () => c.out + c.err)
}

// ── [same-file] review round 1 — the config's old place IS the live ledger (a case-insensitive disk's ".DNA",
// here a hard link, which works on every file system): no old ledger, never "delete it" ──
{
  const root = project('samefile', { oldText: null, extra: { '.dna/decisions.jsonl': `${J(OLD[1])}\n` } })
  fs.mkdirSync(path.join(root, '.ds-lint'), { recursive: true })
  fs.linkSync(path.join(root, '.dna', 'decisions.jsonl'), path.join(root, '.ds-lint', 'decisions.jsonl'))
  const lp = byId(await doctorOf(root), 'ledger-paths')
  expect(lp && !lp.oldLedger && !/delete/.test(lp.fix) && !/\.ds-lint\/decisions\.jsonl (holds|still holds)/.test(lp.detail), '[same-file] doctor names no old ledger and never says to delete the live one', () => J(lp))
  const c = cli(root, 'ledger', 'copy')
  expect(c.code === 0 && /nothing to copy/.test(c.out) && read(root, '.dna/decisions.jsonl') === `${J(OLD[1])}\n`, '[same-file] dna ledger copy: nothing to copy, nothing written', () => c.out + c.err)
}

// ── [unsafe] ─────────────────────────────────────────────────────────────────────────────
{
  const cases = []
  // the ledger file a link (inside the repository)
  { const root = project('link', { oldText: null, extra: { 'elsewhere.jsonl': OLD_TEXT } }); fs.mkdirSync(path.join(root, '.ds-lint'), { recursive: true }); fs.symlinkSync('../elsewhere.jsonl', path.join(root, '.ds-lint', 'decisions.jsonl')); cases.push([root, 'the ledger file is a link', /is a link .* dna reads no ledger through a link/]) }
  // a link on the way (the configured directory)
  { const root = project('dirlink', { ledgerDir: '.old', oldText: null, extra: { 'real/decisions.jsonl': OLD_TEXT } }); fs.symlinkSync('real', path.join(root, '.old')); cases.push([root, 'its directory is a link', /is reached through a link: \.old/]) }
  // in .git
  { const root = project('git', { ledgerDir: '.git/dna', oldText: null }); write(root, { '.git/dna/decisions.jsonl': OLD_TEXT }); cases.push([root, 'it is inside .git', /is inside the git directory/]) }
  // outside the repository
  { const out = mk('outside'); write(out, { 'decisions.jsonl': OLD_TEXT }); const root = project('out', { ledgerDir: out, oldText: null }); cases.push([root, 'it is outside the repository', /is outside the repository/]) }
  // a FIFO
  if (process.platform !== 'win32') { const root = project('fifo', { oldText: null }); fs.mkdirSync(path.join(root, '.ds-lint'), { recursive: true }); spawnSync('mkfifo', [path.join(root, '.ds-lint', 'decisions.jsonl')]); cases.push([root, 'it is a FIFO', /is not a regular file/]) }
  for (const [root, what, re] of cases) {
    const c = cli(root, 'ledger', 'copy')
    expect(c.code === 1 && re.test(c.err) && /Nothing copied/.test(c.err) && read(root, '.dna/decisions.jsonl') === null, `[unsafe] ${what}: refused, named, nothing written`, () => c.out + c.err)
    const lp = byId(await doctorOf(root), 'ledger-paths')
    expect(lp?.oldLedger?.problem && re.test(lp.detail) && /its decisions are not read/.test(lp.detail), `[unsafe] ${what}: doctor names it as not read`, () => J(lp))
  }
}

for (const d of scratch) fs.rmSync(d, { recursive: true, force: true })
if (failures) { console.log(`\n${failures} failure(s)`); process.exit(1) }
console.log('\nall old-ledger checks passed')
