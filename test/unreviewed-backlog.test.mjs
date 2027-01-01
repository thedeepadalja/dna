#!/usr/bin/env node
/**
 * Issue #282 — the unreviewed-values backlog.
 *
 * `dna start` records every value it observes and annotates the doubtful ones
 * (`# seen once — REVIEW: …`); nothing ever read those entries back. Now one predicate
 * (`unreviewedValues`, core/backlog.mjs) is counted by `dna check` in one closing line and
 * listed by `dna doctor`, `--json` and the MCP tools.
 *
 * Covers: the line (present in every mode that runs lint, last, absent with no backlog,
 * and changing nothing else — exit code, tick, findings, the rest of the output); each
 * axis's definition and its edges; both ways out (`dna allow` per axis; removing the usage
 * and `dna start --force`); doctor text, `--json`, `dna_doctor` and `dna_check` agreeing
 * with the line; and that neither command writes anything.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync, execSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { runDoctor, formatDoctor } from '../core/index.mjs'
import { doctorToolGroup } from '../mcp/tools/doctor-tools.mjs'
import { checkToolGroup } from '../mcp/tools/check-tools.mjs'
import { setEngine } from '../core/engine.mjs'
// #694: learned is the default engine now; this test is about the old engine's behaviour, so it pins it
setEngine('old')
import { oldEngine } from './fixtures/old-engine.mjs'

const DNA_BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'dna.mjs')
let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
const J = (v) => JSON.stringify(v)
console.log('\nunreviewed-backlog (issue #282) — observed values nobody decided on are counted by dna check and listed by dna doctor')

const tmps = []
const mk = (name) => { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `dna-backlog-${name}-`))); tmps.push(d); return d }
const w = (root, rel, text) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), text) }
const dnaIn = (root) => (args) => {
  const r = spawnSync(process.execPath, [DNA_BIN, ...oldEngine(args)], { cwd: root, encoding: 'utf8' })
  return { out: r.stdout, err: r.stderr, code: r.status }
}
// #500 — a run in which a step checked nothing ends with the exit-contract line; the backlog line is the one before it
const lastLine = (out) => out.trimEnd().split('\n').filter((l) => !/^ {2}[✗ℹ] dna check — /.test(l)).pop()
const LINE = (summary) => `  ℹ ${summary} — run \`dna doctor\` to see them`
const backlogLines = (out) => out.split('\n').filter((l) => /unreviewed/.test(l))
// The doctor check, or undefined when the project has no backlog.
const doctorCheck = async (root) => (await runDoctor({ root })).checks.find((c) => c.id === 'unreviewed-values')
const valuesOf = (c) => (c?.unreviewedValues.values ?? []).map((v) => `${v.axis}:${v.value}`)
// The count `dna check` prints, read off its closing line ('' when there is none).
const checkSummary = (root) => { const l = lastLine(dnaIn(root)(['check', '--audit', '--only=lint']).out); return /unreviewed/.test(l) ? l : '' }

// ── 1. a real project, through `dna start` ───────────────────────────────────────────
const tmp = mk('main')
const dna = dnaIn(tmp)
const CSS = [
  ':root { --brand: #112233; }',
  '.a { color: var(--brand); padding: 8px 16px; margin: 13px; }', // 8, 16: on the grid. 13: off it
  '.b { margin: -13px; gap: 30px; }',                              // 13 again, by magnitude. 30: off the grid
  '.c { padding: 1px 2px; }',                                      // the rule's default exceptions
  '.d { border-radius: 8px; }',
  '.d2 { border-radius: 8px; }',                                   // 8: a multiple of the base
  '.e { border-radius: 26px; }',                                   // 26: not one
  '.f { border-radius: 999px; }',
  '.f2 { border-radius: 50%; }',                                   // idioms
  '.g { font-size: 14px; }',
  '.g2 { font-size: 14px; }',                                      // a size used twice
  '.h { font-size: 17px; }',                                       // a size used once
  '.i { border-radius: 6px; }',
  '.i2 { border-radius: 6px; }',                                   // 6: off the base, however often it is used
  '',
].join('\n')
w(tmp, 'ui/a.css', CSS)
w(tmp, 'ui/b.tsx', 'export const B = () => <div className="text-[19px] p-[30px] mt-2.5 rounded-[26px]">x</div>\n')
dna(['start', '--yes'])
dna(['check', '--audit', '--only=lint']) // settles the first-run ledger lines, so later runs print the same thing twice
const SUMMARY = '7 identity values are unreviewed (spacing 3, radius 2, type 2)'
const EXPECTED = ['spacing:10', 'spacing:13', 'spacing:30', 'radius:6', 'radius:26', 'type:17', 'type:19']
const identityPath = path.join(tmp, '.dna/identity.yaml')
const identity0 = fs.readFileSync(identityPath, 'utf8')

{
  const audit = dna(['check', '--audit', '--only=lint'])
  expect(lastLine(audit.out) === LINE(SUMMARY), `[line] \`dna check --audit\` ends with the backlog line (got: ${lastLine(audit.out).trim()})`)
  expect(backlogLines(audit.out).length === 1, `[line] ...exactly one line (got ${backlogLines(audit.out).length})`)
  const cnOnly = dna(['check', '--only=cn'])
  expect(backlogLines(cnOnly.out).length === 0, '[line] a run without the lint step does not print it (lint is what counts it)')
  expect(audit.err === '', '[line] nothing on stderr')
  // Diff mode — the default, and what the pre-commit hook runs — in a git copy of the project.
  const repo = mk('git')
  fs.cpSync(tmp, repo, { recursive: true })
  execSync('git init -q && git config maintenance.auto false && git config gc.auto 0 && git config user.email test@example.com && git config user.name Test && git add -A && git commit -q -m init', { cwd: repo, stdio: 'pipe' })
  const diff = dnaIn(repo)(['check', '--only=lint'])
  expect(/^ds-lint — nothing to check /m.test(diff.out) && lastLine(diff.out) === LINE(SUMMARY) && diff.code === 0, `[line] a diff run with nothing changed (a no-op, exit 0) ends with it too (got: ${lastLine(diff.out).trim()})`)
  const hook = dnaIn(repo)(['check', '--only=lint,cn'])
  expect(lastLine(hook.out) === LINE(SUMMARY) && backlogLines(hook.out).length === 1 && hook.code === 0, `[line] the pre-commit hook's own command (--only=lint,cn) prints it once, after the cn step, and still exits 0 (got: ${lastLine(hook.out).trim()})`)
}

let summaryWithout
// ── 2. the line changes nothing else ─────────────────────────────────────────────────
// The same project with every observed entry re-attributed (`from: design`): the rules A re-attributed entry carries no REVIEW note (#413: doctor says so when one does).
// read the values, not `from`, so the findings are identical and only the backlog is gone.
// #444 — except in the observed scales (`spacingObserved`, `fontSizeObserved`), which are always `from: code`: a
// `from` there is no re-attribution, and their entries stay backlog. The re-attributed copy leaves them as they are
// (its backlog is theirs alone, and its line says so); `[empty]` takes the two blocks out of the file instead.
const OBSERVED_BLOCK = /^ {2}(spacingObserved|fontSizeObserved):/
const eachBlock = (text, fn) => { let obs = false; return text.split('\n').map((l) => { if (/^ {0,2}\S/.test(l)) obs = OBSERVED_BLOCK.test(l); return fn(l, obs) }) }
{
  const withBacklog = dna(['check', '--audit', '--only=lint'])
  fs.writeFileSync(identityPath, eachBlock(identity0, (l, obs) => (!obs && /^ {4}\S/.test(l) ? l.replace('from: code', 'from: design').replace(/ — REVIEW: [^\n]*/, '') : l)).join('\n'))
  const without = dna(['check', '--audit', '--only=lint'])
  const OBSERVED_ONLY = '4 identity values are unreviewed (spacing 3, type 1)'
  expect(backlogLines(without.out).length === 1 && lastLine(without.out) === LINE(OBSERVED_ONLY), `[unchanged] re-attributed everywhere else, only the observed scales' backlog is left (#444) (got: ${lastLine(without.out).trim()})`)
  expect(withBacklog.out === without.out.replace(`${LINE(OBSERVED_ONLY)}\n`, `${LINE(SUMMARY)}\n`), '[unchanged] the output with the full backlog differs from it only in that one line — no finding, count or tick differs')
  // [empty] — the two observed blocks taken out as well: no backlog at all
  fs.writeFileSync(identityPath, eachBlock(identity0, (l, obs) => (obs ? null : /^ {4}\S/.test(l) ? l.replace('from: code', 'from: design').replace(/ — REVIEW: [^\n]*/, '') : l)).filter((l) => l != null).join('\n'))
  expect(backlogLines(dna(['check', '--audit', '--only=lint']).out).length === 0, '[unchanged] no backlog → no line')
  expect(withBacklog.code === 1 && without.code === 1, `[unchanged] exit code is the findings' own, 1 here, with and without (got ${withBacklog.code} / ${without.code})`)
  expect(/^✗ ds-lint — 4 error\(s\), 3 warning\(s\)/m.test(withBacklog.out), '[unchanged] the headline still counts 4 errors and 3 warnings')
  const doc = dna(['doctor'])
  expect(!/unreviewed/.test(doc.out), '[empty] dna doctor has no unreviewed-values line')
  summaryWithout = (await runDoctor({ root: tmp })).summary
  const ids = (await runDoctor({ root: tmp })).checks.map((c) => c.id)
  expect(J(ids) === J(['identity', 'identity-tracked', 'agent-block', 'hook', 'mcp-config', 'ci', 'which-dna', 'typescript', 'rules']), `[empty] ...and the check list is the nine ordinary ones (#330: + typescript) (got ${J(ids)})`)
  fs.writeFileSync(identityPath, identity0)
}
// A project whose only backlog is a one-off type size: clean, exit 0, tick intact.
{
  const clean = mk('clean')
  w(clean, 'ui/a.css', ':root { --brand: #112233; }\n.a { color: var(--brand); font-size: 14px; }\n.b { font-size: 14px; }\n.c { font-size: 17px; }\n')
  const d = dnaIn(clean)
  d(['start', '--yes']); d(['check', '--audit', '--only=lint'])
  const r = d(['check', '--audit', '--only=lint'])
  expect(r.code === 0 && /^✓ ds-lint clean — /m.test(r.out), `[unchanged] a clean project stays ✓ and exit 0 (code ${r.code})`)
  expect(lastLine(r.out) === LINE('1 identity value is unreviewed (type 1)'), `[line] ...and still ends with the line, singular (got: ${lastLine(r.out).trim()})`)
}

// ── 3. doctor: text, --json, MCP — and the same numbers as the line ──────────────────
{
  const text = dna(['doctor'])
  const lines = text.out.split('\n')
  const at = lines.findIndex((l) => l.startsWith('  ⚠ unreviewed-values: '))
  expect(text.code === 0, '[doctor] exit 0')
  // #298 — a short headline; the reason once per group; one compact row per value, most used first; one fix line
  expect(lines[at] === `  ⚠ unreviewed-values: ${SUMMARY}`, `[doctor] the check opens with the sentence the line uses, and nothing else (got: ${lines[at]})`)
  let end = at + 1
  while (/^ {6}/.test(lines[end])) end++
  const listed = lines.slice(at + 1, end)
  expect(J(listed) === J([
    '      spacing — not a multiple of 4:',
    '          13px  2 uses in 1 file   ui/a.css:2  dna allow spacing 13 --why "…"',
    '          30px  2 uses in 2 files  ui/a.css:3  dna allow spacing 30 --why "…"',
    '          10px  1 use in 1 file    ui/b.tsx:1  dna allow spacing 10 --why "…"',
    '      radius — not a multiple of 4:',
    '          6px   2 uses in 1 file   ui/a.css:13  dna allow radius 6 --as <name> --why "…"',
    '          26px  2 uses in 2 files  ui/a.css:7   dna allow radius 26 --as <name> --why "…"',
    '      type — recorded as used once:', // what was recorded: true whatever a row's current count is
    '          17px  1 use in 1 file  ui/a.css:12  dna allow type 17 --why "…"',
    '          19px  1 use in 1 file  ui/b.tsx:1   dna allow type 19 --why "…"',
    '      fix: keep a value with the command on its row, or remove its usage and run `dna start --force`',
  ]), `[doctor] one row per value under its reason: current usage, first location, the command that keeps it (got ${J(listed)})`)
  // the properties, whatever the wording: rows short, the reason said once per group, rows in usage order
  const rows = listed.filter((l) => /^ {10}\S/.test(l))
  const list = (await doctorCheck(tmp)).unreviewedValues.values
  expect(rows.length === list.length && rows.every((l) => l.length <= 120) && listed.every((l) => l.length <= 120), `[doctor] one row per value in the data, and no line over 120 characters (got ${J(listed.map((l) => l.length))})`)
  expect(listed.filter((l) => /not a multiple of 4/.test(l)).length === 2 && listed.filter((l) => /recorded as used once/.test(l)).length === 1 && !listed.some((l) => /a size used once/.test(l)) && !rows.some((l) => /not a multiple|used once|recorded/.test(l)), '[doctor] the reason is on the group line, once — not on a row; "recorded" is not printed where it equals the current count')
  const usesOf = (l) => Number(/ (\d+) uses? in /.exec(l)[1])
  const groupsOf = listed.slice(0, -1).reduce((g, l) => (/^ {6}\S/.test(l) ? [...g, []] : [...g.slice(0, -1), [...g[g.length - 1], usesOf(l)]]), [])
  expect(groupsOf.length === 3 && groupsOf.every((g) => g.every((n, i) => i === 0 || g[i - 1] >= n)), `[doctor] rows are ordered by current usage, most used first (got ${J(groupsOf)})`)
  expect(list.every((v) => rows.some((l) => l.includes(`${v.value}px`) && l.includes(`${v.firstUse.file}:${v.firstUse.line}`) && l.endsWith(v.keep))), '[doctor] every value in the data is a row with its first location and its command')
  expect(listed.filter((l) => l.startsWith('      fix: ')).length === 1 && /`dna start --force`/.test(listed[listed.length - 1]) && /command on its row/.test(listed[listed.length - 1]), `[doctor] the fix names both ways out, in one line (got: ${listed[listed.length - 1]})`)
  // the type group says what was RECORDED, so a row whose value is used more often now does not contradict it
  const moved = formatDoctor({ checks: [{ id: 'unreviewed-values', status: 'warn', detail: 'd', fix: 'f', unreviewedValues: { total: 1, counts: { type: 1 }, ignored: 0, values: [{ axis: 'type', value: 17, entry: 'scales.type.step-17', count: 1, why: 'a size used once', keep: 'dna allow type 17 --why "…"', sites: 7, ignored: 0, bare: 7, files: 5, firstUse: { file: 'ui/a.css', line: 12 } }] } }], summary: { ok: 0, warn: 1, missing: 0, unknown: 0 } })
  expect(moved.includes('      type — recorded as used once:\n          17px  7 uses in 5 files (recorded: 1)  ui/a.css:12  dna allow type 17 --why "…"\n'), `[doctor] a size recorded once and used 7 times now sits under "recorded as used once" (got ${J(moved.split('\n').slice(2, 4))})`)
  expect(list.filter((v) => v.axis === 'type').every((v) => v.why === 'a size used once'), '[json] ...and the value\'s `why` in the data is the string it was')
  const summary = (await runDoctor({ root: tmp })).summary
  expect(J(summary) === J({ ...summaryWithout, warn: summaryWithout.warn + 1 }) && lastLine(text.out) === `${summary.ok} ok, ${summary.warn} warn, ${summary.missing} missing, ${summary.unknown} unknown`, `[doctor] counted as one more warn and nothing else (got ${J(summary)}, without a backlog ${J(summaryWithout)})`)

  const json = JSON.parse(dna(['doctor', '--json']).out).checks.find((c) => c.id === 'unreviewed-values')
  expect(json.status === 'warn' && json.unreviewedValues.total === 7 && J(json.unreviewedValues.counts) === J({ spacing: 3, radius: 2, type: 2 }), `[json] --json: warn, total and per-axis counts (got ${J(json.unreviewedValues.counts)})`)
  expect(J(valuesOf(json)) === J(EXPECTED), `[json] ...and the complete list (got ${J(valuesOf(json))})`)
  // #298 — the text got shorter; the structured check did not change: the same detail, fix and keys
  expect(json.detail === `${SUMMARY} — recorded by \`dna start\` from usage, never adopted or declared, and questioned by dna` && json.fix === 'decide each one: keep it with the `dna allow` command on its line (give the real reason in --why), or remove its usage and re-run `dna start --force`. dna never edits or deletes these entries itself' && J(Object.keys(json)) === J(['id', 'status', 'detail', 'fix', 'unreviewedValues']) && J(Object.keys(json.unreviewedValues)) === J(['total', 'counts', 'ignored', 'values']),
    `[json] --json keeps the detail, the fix and the keys it had (got ${J(Object.keys(json))}: ${json.detail})`)
  const v13 = json.unreviewedValues.values.find((v) => v.axis === 'spacing' && v.value === 13)
  expect(J(v13) === J({ axis: 'spacing', value: 13, entry: 'scales.spacingObserved.spacing-13', count: 2, why: 'not a multiple of 4', keep: 'dna allow spacing 13 --why "…"', sites: 2, ignored: 0, bare: 2, files: 1, firstUse: { file: 'ui/a.css', line: 2 } }), `[json] each value is structured (got ${J(v13)})`)

  const lib = await doctorCheck(tmp)
  const tools = {}
  doctorToolGroup.register({ tool: (name, _d, _s, handler) => { tools[name] = handler } }, async () => ({ root: tmp }))
  checkToolGroup.register({ tool: (name, _d, _s, handler) => { tools[name] = handler } }, async () => ({ root: tmp }))
  const mcp = JSON.parse((await tools.dna_doctor({ cwd: tmp })).content[0].text).checks.find((c) => c.id === 'unreviewed-values')
  expect(J(mcp) === J(json) && J(lib) === J(json), '[mcp] dna_doctor and runDoctor carry the same check as --json')
  expect(formatDoctor(await runDoctor({ root: tmp })) + '\n' === text.out, '[doctor] the CLI text is formatDoctor of that same result')
  const check = JSON.parse((await tools.dna_check({ cwd: tmp, audit: true, only: ['lint'] })).content[0].text)
  expect(J(check.unreviewedValues) === J({ total: 7, counts: { spacing: 3, radius: 2, type: 2 }, summary: SUMMARY }), `[mcp] dna_check carries the count (got ${J(check.unreviewedValues)})`)
  expect(check.status === 'fail' && check.summary.errors === 4, `[mcp] ...and its status is the findings' own (got ${check.status}, ${J(check.summary)})`)
  expect(checkSummary(tmp) === LINE(`${json.unreviewedValues.total} identity values are unreviewed (spacing ${json.unreviewedValues.counts.spacing}, radius ${json.unreviewedValues.counts.radius}, type ${json.unreviewedValues.counts.type})`), '[agree] the line states the totals the doctor list has')
}

// ── 4. neither command writes ────────────────────────────────────────────────────────
{
  const snapshot = () => J(fs.readdirSync(tmp, { recursive: true }).map(String).filter((f) => !f.startsWith('.git' + path.sep)).sort().map((f) => { const s = fs.statSync(path.join(tmp, f)); return [f, s.isFile() ? fs.readFileSync(path.join(tmp, f), 'utf8') : null] }))
  const before = snapshot()
  dna(['doctor']); dna(['doctor', '--json'])
  expect(snapshot() === before, '[no-write] dna doctor writes nothing')
  dna(['check', '--audit', '--only=lint'])
  expect(fs.readFileSync(identityPath, 'utf8') === identity0, '[no-write] dna check leaves identity.yaml byte-identical — the entries are never edited or deleted')
}

// ── 5. the round trip: `--force` re-derives the same backlog, with a hand note beside it ──
{
  const noted = identity0.replace(/^( {4}step-17: .*# )(seen once)/m, '$1ask Dana · $2')
  fs.writeFileSync(identityPath, noted)
  expect(noted !== identity0, '[round-trip] (fixture: a hand note sits beside the generated one on step-17)')
  expect(J(valuesOf(await doctorCheck(tmp))) === J(EXPECTED), '[round-trip] a hand note on the line does not hide the entry')
  dna(['start', '--yes', '--force'])
  expect(fs.readFileSync(identityPath, 'utf8').includes('# ask Dana · seen once — REVIEW'), '[round-trip] (the note survived the rewrite)')
  expect(J(valuesOf(await doctorCheck(tmp))) === J(EXPECTED) && checkSummary(tmp) === LINE(SUMMARY), `[round-trip] \`dna start --force\` writes the same backlog back (got ${J(valuesOf(await doctorCheck(tmp)))})`)
  fs.writeFileSync(identityPath, identity0)
}

// ── 6. way out 1: `dna allow`, per axis, with immediate effect ───────────────────────
{
  const step = async (args, gone, summary) => {
    const r = dna(['allow', ...args])
    const now = valuesOf(await doctorCheck(tmp))
    expect(r.code === 0 && !now.includes(gone) && checkSummary(tmp) === (summary ? LINE(summary) : ''), `[allow] \`dna allow ${args.slice(0, 2).join(' ')}\` removes ${gone} — line: ${summary ?? 'gone'} (exit ${r.code}, still listed: ${now.includes(gone)}, line: ${checkSummary(tmp).trim()})`)
  }
  await step(['spacing', '13', '--why', 'card gutter'], 'spacing:13', '6 identity values are unreviewed (spacing 2, radius 2, type 2)')
  await step(['radius', '26', '--as', 'card', '--why', 'card corner'], 'radius:26', '5 identity values are unreviewed (spacing 2, radius 1, type 2)')
  await step(['type', '17', '--why', 'lede'], 'type:17', '4 identity values are unreviewed (spacing 2, radius 1, type 1)')
  await step(['type', '19', '--why', 'pull quote'], 'type:19', '3 identity values are unreviewed (spacing 2, radius 1)')
  const noAs = dna(['allow', 'radius', '6', '--why', 'x'])
  expect(noAs.code !== 0 && /--as <name> is required for radius/.test(noAs.out + noAs.err), '[allow] radius is keyed by name: the listed command carries --as <name> because the bare form is refused')
  dna(['start', '--yes', '--force'])
  expect(J(valuesOf(await doctorCheck(tmp))) === J(['spacing:10', 'spacing:30', 'radius:6']), `[allow] the adoptions survive \`dna start --force\` (got ${J(valuesOf(await doctorCheck(tmp)))})`)

  // ── 7. way out 2: remove the usage, then `dna start --force` ──
  w(tmp, 'ui/a.css', CSS.replace(' gap: 30px;', ' gap: 32px;').replace(/\.i2? \{ border-radius: 6px; \}\n/g, ''))
  w(tmp, 'ui/b.tsx', 'export const B = () => <div className="text-[19px] p-8 mt-2.5 rounded-[26px]">x</div>\n')
  const stale = (await doctorCheck(tmp)).unreviewedValues.values.find((v) => v.axis === 'spacing' && v.value === 30)
  expect(stale.sites === 0 && stale.firstUse === null && stale.count === 2, `[remove] before the re-extraction the entry is still listed, with its recorded count and no use found (got ${J(stale)})`)
  const staleText = dna(['doctor']).out
  expect(/^ {10}30px +not used now \(recorded: 2\) +dna allow spacing 30 --why "…"$/m.test(staleText) && staleText.includes('\n           a value not used now is an entry `dna start --force` drops\n'), `[remove] ...and the text says so: no location, the recorded count, and a second fix line (got ${J(staleText.split('\n').filter((l) => /30px|not used now/.test(l)))})`)
  // #298 — an unused value sorts last, and "recorded" is shown because it is not the current count
  const staleRows = staleText.split('\n').filter((l) => /^ {10}\d/.test(l))
  expect(staleRows.findIndex((l) => /^ {10}30px/.test(l)) > staleRows.findIndex((l) => /^ {10}10px/.test(l)), '[remove] the entry nothing uses comes after the used ones of its group')
  dna(['start', '--yes', '--force'])
  expect(J(valuesOf(await doctorCheck(tmp))) === J(['spacing:10']) && checkSummary(tmp) === LINE('1 identity value is unreviewed (spacing 1)'), `[remove] removing the usage and re-running \`dna start --force\` clears 30 and 6 (got ${J(valuesOf(await doctorCheck(tmp)))})`)
  w(tmp, 'ui/b.tsx', 'export const B = () => <div className="text-[19px] p-8 mt-2 rounded-[26px]">x</div>\n')
  dna(['start', '--yes', '--force'])
  expect((await doctorCheck(tmp)) === undefined && checkSummary(tmp) === '' && !/unreviewed/.test(dna(['doctor']).out), '[remove] with the last one gone the line and the doctor check are gone too')
}

// ── 8. the definition, axis by axis, on identities written by hand ───────────────────
const HEAD = 'palette:\n  brand: { value: "#112233", from: code, at: 2026-01-01 }   # declared\nscales:\n'
const TAIL = 'families:\n  allowed: []\nforbidden:\n  - pattern: off-grid-spacing\nintent: []\n'
const E = (name, value, note, from = 'code') => `    ${name}: { value: "${value}", from: ${from === 'code' ? 'code' : `"${from}"`}, at: 2026-01-01${from === 'code' ? '' : ', reason: "r"'} }${note ? `   # ${note}` : ''}\n`
const ONCE = 'seen once — REVIEW: delete if outlier, keep if real step'
const project = (name, scales, rules, css = '') => {
  const root = mk(name)
  w(root, 'ui/a.css', ':root { --brand: #112233; }\n.a { color: var(--brand); }\n' + css)
  w(root, '.dna/identity.yaml', HEAD + scales + TAIL)
  w(root, 'ds-lint.config.json', J({ includePaths: ['ui'], tokenSources: ['ui/a.css'], ...(rules ? { rules } : {}) }))
  return root
}
const same = async (root, expected, msg) => {
  const c = await doctorCheck(root)
  const got = valuesOf(c)
  const line = checkSummary(root)
  const total = c?.unreviewedValues.total ?? 0
  expect(J(got) === J(expected) && (expected.length ? line.includes(`${expected.length} identity value`) : line === '') && total === expected.length, `${msg} (doctor ${J(got)}; line: ${line.trim() || 'none'})`)
  return c
}
const GRID = '  type:\n  spacing: { value: "4", from: code, at: 2026-01-01 }\n'
{
  const observed = '  spacingObserved:\n' + E('spacing-0', 0, 'seen 3×') + E('spacing-1', 1, ONCE) + E('spacing-2', 2, 'seen 4×') + E('spacing-8', 8, ONCE) + E('spacing-12', 12, 'seen 9×') + E('spacing-13', 13, 'seen 2×') + E('spacing-30', 30, ONCE)
  const c = await same(project('grid', GRID + observed), ['spacing:13', 'spacing:30'], '[spacing] grid mode: off-grid observed values only — 0, 1 and 2 (the exceptions) and on-grid steps, seen once or often, are not backlog')
  expect(c.unreviewedValues.values[1].count === 1 && c.unreviewedValues.values[0].count === 2, '[spacing] the count is the one recorded on the entry, "seen once" being 1')
  await same(project('noexc', GRID + observed, { 'off-grid-spacing': { severity: 'error', exceptions: [] } }), ['spacing:1', 'spacing:2', 'spacing:13', 'spacing:30'], '[spacing] "exceptions": [] — 1 and 2 are off the grid again, as the rule itself now finds them; zero never is')
  await same(project('exc13', GRID + observed, { 'off-grid-spacing': { severity: 'error', exceptions: [13] } }), ['spacing:1', 'spacing:2', 'spacing:30'], '[spacing] the rule\'s own exceptions decide: [13] accepts 13 and no longer 1 and 2')
  const adopted = '  spacingScale: [13]\n  spacingScaleAdopted:\n' + E('step-13', 13, '', 'dna allow')
  await same(project('adopted', GRID + adopted + observed), ['spacing:30'], '[spacing] an adopted value is not backlog, though its observed entry is still on file')
  await same(project('off', GRID + observed, { 'off-grid-spacing': { severity: 'off' } }), [], '[rule-off] `off-grid-spacing` switched off → the spacing axis contributes nothing')
  await same(project('warn', GRID + observed, { 'off-grid-spacing': { severity: 'warn' } }), ['spacing:13', 'spacing:30'], '[rule-off] ...at `warn` it still counts')
  const scaleRule = { 'off-grid-spacing': { severity: 'error', mode: 'scale', scale: [4, 8, 16] } }
  const s = await same(project('scale', GRID + observed, scaleRule), ['spacing:12', 'spacing:13', 'spacing:30'], '[spacing] scale mode: outside the scale — an on-grid 12 included, 8 (a step) not')
  expect(s.unreviewedValues.values[0].why === 'not a step of the spacing scale' && s.unreviewedValues.values[1].why === 'not a multiple of 4', `[spacing] ...each says which it is (got ${J(s.unreviewedValues.values.map((v) => v.why))})`)
  await same(project('scale-id', '  type:\n  spacing: { value: "4", from: code, at: 2026-01-01 }\n  spacingScale: [8, 12]\n' + observed, { 'off-grid-spacing': { severity: 'error', mode: 'scale' } }), ['spacing:13', 'spacing:30'], '[spacing] scale mode reads the identity\'s own spacingScale when the rule names none, as the rule does')
  await same(project('scale-zero', GRID + observed, { 'off-grid-spacing': { severity: 'error', mode: 'scale', scale: [4, 8, 12, 16], exceptions: [] } }), ['spacing:1', 'spacing:2', 'spacing:13', 'spacing:30'], '[spacing] zero is no step: never backlog, even off the scale with no exceptions (`dna allow spacing 0` does not exist)')
  await same(project('scale-adopted', GRID + adopted + observed, scaleRule), ['spacing:12', 'spacing:30'], '[spacing] scale mode: an adopted value is legal there too')
  const legacy = '  spacingObserved:\n' + E('spacing--12', -12, 'seen 2×') + E('spacing--10', -10, 'seen 2×') + E('spacing-10', 10, 'seen 3×') + E('spacing--7', -7, ONCE)
  const l = await same(project('legacy', GRID + legacy), ['spacing:7', 'spacing:10'], '[spacing] a legacy negative entry is its magnitude: -12 is on the grid, -10 and 10 are one value, -7 is 7')
  expect(l.unreviewedValues.values[1].count === 5 && l.unreviewedValues.values[1].keep === 'dna allow spacing 10 --why "…"', `[spacing] ...counted together, and kept with the positive value \`dna allow\` takes (got ${J(l.unreviewedValues.values[1])})`)
  // #444 — the observed scales are always `from: code` (a decision there is `dna allow`): a `from: design` typed on one
  // is no decision, and `dna start --force` turns it back, so the entry is backlog like any other observation
  await same(project('seeded', GRID + '  spacingObserved:\n' + E('spacing-13', 13, 'seen 2×', 'design') + E('spacing-30', 30, ONCE)), ['spacing:13', 'spacing:30'], '[spacing] an observed entry is an observation whatever its `from` — still backlog (#444)')
  await same(project('base5', '  type:\n  spacing: { value: "5", from: code, at: 2026-01-01 }\n' + observed), ['spacing:8', 'spacing:12', 'spacing:13'], '[spacing] the grid is the project\'s own: on a 5px base, 30 is a step and 8 and 12 are not')
}
{
  const radius = '  radius:\n' + E('radius-3', 3, 'seen 40×') + E('radius-4', 4, ONCE) + E('radius-8', 8, 'seen 2×') + E('radius-26', 26, ONCE) + E('radius-30', 30, 'seen 2×') + E('radius-38', 38, ONCE)
    + E('card', 26, '', 'dna allow') + E('sm', 2, '', 'dna allow') + '  radiusIdioms:\n    - 30px   # seen 2×\n    - 999px\n    - 50%\n'
  const c = await same(project('radius', GRID + radius), ['radius:3', 'radius:38'], '[radius] observed and off the spacing base only: multiples of 4 (once or often), a recorded idiom (30px), a value an adopted entry holds (26) and the adopted entries themselves (2) are not backlog; 3 is, however often it is used')
  expect(c.unreviewedValues.values[0].keep === 'dna allow radius 3 --as <name> --why "…"' && c.unreviewedValues.values[0].count === 40, '[radius] the keep command carries --as <name>')
  await same(project('radius-base', '  type:\n  spacing: { value: "5", from: code, at: 2026-01-01 }\n' + radius), ['radius:3', 'radius:4', 'radius:8', 'radius:38'], '[radius] measured against the project\'s spacing base: on 5px, 4 and 8 are off it; the idiom 30px stays out')
  await same(project('radius-default-idioms', GRID + '  radius:\n' + E('radius-6', 6, ONCE)), ['radius:6'], '[radius] an identity with no radiusIdioms block still works (the default idioms apply)')
}
{
  const type = '  type:\n' + E('step-12', 12, 'seen 30×') + E('step-13', 13, ONCE) + E('step-14', 14, '') + E('step-15', 15, 'seen once (prior scan) — REVIEW: delete if outlier, keep if real step')
    + E('step-16', 16, `ask Dana · ${ONCE}`) + E('step-17', 17, 'REVIEW this, seen once') + E('step-18', 18, ONCE) + E('step-20', 20, 'seen 2× (prior scan)') + E('body', 18, '', 'dna allow') + E('fig', 21, ONCE, 'figma')
    + '  spacing: { value: "4", from: code, at: 2026-01-01 }\n'
    + '  fontSizeObserved:\n' + E('js-fontSize-12', 12, ONCE) + E('js-fontSize-13', 13, ONCE) + E('js-fontSize-19', 19, ONCE) + E('js-fontSize-22', 22, 'seen 3×') + E('js-fontSize-18', 18, ONCE)
  const c = await same(project('type', type), ['type:13', 'type:15', 'type:16', 'type:19'], '[type] only a step `dna start` itself marked seen-once: a size seen many times (12, 20), a step with no note (14), a hand comment that merely says REVIEW (17), a value an adopted entry holds (18), an entry not from code (21) and an observed class size the scale already holds (12, 18) or saw 3× (22) are not backlog; a hand note beside the generated one (16) and the prior-scan wording (15) still are')
  expect(J(c.unreviewedValues.values.map((v) => v.entry)) === J(['scales.type.step-13', 'scales.type.step-15', 'scales.type.step-16', 'scales.fontSizeObserved.js-fontSize-19']), `[type] each names the entry it was read from; 13 is listed once though both blocks hold it (got ${J(c.unreviewedValues.values.map((v) => v.entry))})`)
  expect(c.unreviewedValues.values.every((v) => v.count === 1 && v.sites === 0 && v.firstUse === null), '[type] count is 1; a value no scanned file uses says so (sites 0, no firstUse)')
}
// ── 9. a rule switched off, on the other two axes ────────────────────────────────────
// Radius and type have no rule of their own: an off-scale radius or font size is an
// `arbitrary-values` finding, so that is the rule whose `off` silences them.
const MIXED = '  type:\n' + E('step-14', 14, 'seen 9×') + E('step-17', 17, ONCE) + E('step-19', 19, ONCE) + '  spacing: { value: "4", from: code, at: 2026-01-01 }\n'
  + '  spacingObserved:\n' + [10, 13, 14, 15, 18, 22, 30, 34, 38].map((n) => E(`spacing-${n}`, n, 'seen 2×')).join('')
  + '  fontSizeObserved:\n' + E('js-fontSize-21', 21, ONCE)
  + '  radius:\n' + E('radius-8', 8, 'seen 2×') + E('radius-26', 26, ONCE) + E('radius-38', 38, ONCE)
{
  await same(project('av-off', MIXED, { 'arbitrary-values': { severity: 'off' } }), ['spacing:10', 'spacing:13', 'spacing:14', 'spacing:15', 'spacing:18', 'spacing:22', 'spacing:30', 'spacing:34', 'spacing:38'], '[rule-off] `arbitrary-values` off → radius and type contribute nothing; spacing is another rule\'s')
  await same(project('av-warn', MIXED, { 'arbitrary-values': { severity: 'warn' }, 'off-grid-spacing': { severity: 'off' } }), ['radius:26', 'radius:38', 'type:17', 'type:19', 'type:21'], '[rule-off] ...at `warn` they count, and `off-grid-spacing` off removes only spacing')
  await same(project('both-off', MIXED, { 'arbitrary-values': { severity: 'off' }, 'off-grid-spacing': { severity: 'off' } }), [], '[rule-off] both off → no backlog, no line, no doctor check')
}

// ── 10. a value every usage of which is ignored is already decided ───────────────────
{
  const IG = (rule) => `/* ds-lint-ignore-line ${rule} — decided */`
  const css = [
    `.s13 { margin: 13px; } ${IG('off-grid-spacing')}`,              // inline → settled
    '/* ds-lint-ignore-next-line off-grid-spacing — decided */',
    '.s14 { margin: 14px; }',                                        // next-line → settled
    '/* ds-lint-ignore-start off-grid-spacing — decided */',
    '.s15 { margin: 15px; }',
    '.s15b { padding: 15px; }',                                      // block, twice → settled
    '/* ds-lint-ignore-end */',
    '.s10 { margin: 10px; } /* ds-lint-ignore-line — every rule */', // an ignore naming no rule → settled
    `.s18 { margin: 18px; } ${IG('off-grid-spacing')}`,
    '.s18b { margin: 18px; }',                                       // one ignored (line 11), one bare (line 12) → listed
    `.s22 { margin: 22px; } ${IG('arbitrary-values')}`,              // an ignore for another rule → listed
    `.r26 { border-radius: 26px; } ${IG('arbitrary-values')}`,       // the rule that would flag it → settled
    `.r38 { border-radius: 38px; } ${IG('off-grid-spacing')}`,       // the wrong rule → listed
    `.t17 { font-size: 17px; } ${IG('arbitrary-values')}`,           // → settled
    '.t19 { font-size: 19px; }',                                     // bare → listed
    '',
  ].join('\n')                                                       // 30: no usage at all → listed (stale)
  const root = project('ignored', MIXED, undefined, css)
  w(root, 'ui/b.tsx', [
    'export const B = () => <div className="p-[34px]">x</div> // ds-lint-ignore-line prefer-token-class — decided', // the finding raised today, ignored → settled
    'export const C = () => <div className="m-[38px] text-[21px]">x</div> // ds-lint-ignore-line arbitrary-values — decided', // what both were before the identity recorded them → settled
    '',
  ].join('\n'))
  const LISTED = ['spacing:18', 'spacing:22', 'spacing:30', 'radius:38', 'type:19']
  const SUM = '5 identity values are unreviewed (spacing 3, radius 1, type 1)'
  const c = await same(root, LISTED, '[ignored] a value whose every usage is ignored (inline, next-line, block, rule-less, or — for a radius or font size the identity now holds — for the rule that would flag it) is not backlog; a bare usage, an ignore for another rule, or no usage at all keeps it listed')
  const d = dnaIn(root)
  expect(lastLine(d(['check', '--audit', '--only=lint']).out) === LINE(SUM), `[ignored] the line counts what is listed (got: ${lastLine(d(['check', '--audit', '--only=lint']).out).trim()})`)
  expect(c.unreviewedValues.ignored === 9 && c.detail === `${SUM} — recorded by \`dna start\` from usage, never adopted or declared, and questioned by dna; 9 more are not listed — every usage carries a ds-lint-ignore with a reason`, `[ignored] doctor says how many it left out (#361: "with a reason") (got: ${c.detail})`)
  const v18 = c.unreviewedValues.values[0], v30 = c.unreviewedValues.values[2]
  expect(v18.sites === 2 && v18.ignored === 1 && v18.bare === 1 && J(v18.firstUse) === J({ file: 'ui/a.css', line: 12 }), `[ignored] a mixed value: 1 ignored, 1 bare, located at the bare one — not the ignored line 11 (got ${J(v18)})`)
  expect(v30.sites === 0 && v30.firstUse === null, '[ignored] a stale value: no usage, still listed')
  const text = d(['doctor']).out
  expect(/^ {10}18px +2 uses in 1 file, 1 ignored +ui\/a\.css:12 \(first not ignored\) +dna allow spacing 18 --why "…"$/m.test(text), `[ignored] the doctor row says how many usages are ignored, and is located at the first that is not (got ${J(text.split('\n').filter((l) => /^ {10}18px/.test(l)))})`)
  expect(text.includes(`  ⚠ unreviewed-values: ${SUM}; 9 more settled by a ds-lint-ignore\n`), '[ignored] the headline says how many are settled by an ignore')
  const backlogRows = text.slice(text.indexOf('unreviewed-values:')).split('\n').slice(1).filter((l) => /^ {10}\d/.test(l))
  expect(J(backlogRows.map((l) => /^ {10}(\S+)/.exec(l)[1]).sort()) === J(['18px', '19px', '22px', '30px', '38px']), `[ignored] the settled values are on no doctor row (got ${J(backlogRows)})`)
  const tools = {}
  doctorToolGroup.register({ tool: (name, _d, _s, handler) => { tools[name] = handler } }, async () => ({ root }))
  checkToolGroup.register({ tool: (name, _d, _s, handler) => { tools[name] = handler } }, async () => ({ root }))
  const json = JSON.parse(d(['doctor', '--json']).out).checks.find((x) => x.id === 'unreviewed-values')
  const mcp = JSON.parse((await tools.dna_doctor({ cwd: root })).content[0].text).checks.find((x) => x.id === 'unreviewed-values')
  const mcpCheck = JSON.parse((await tools.dna_check({ cwd: root, audit: true, only: ['lint'] })).content[0].text)
  expect(J(valuesOf(json)) === J(LISTED) && J(mcp) === J(json) && J(mcpCheck.unreviewedValues) === J({ total: 5, counts: { spacing: 3, radius: 1, type: 1 }, summary: SUM }), `[ignored] --json, dna_doctor and dna_check (audit) agree (got ${J(mcpCheck.unreviewedValues)})`)
  // Diff mode sees only changed lines, and must still count every usage.
  execSync('git init -q && git config maintenance.auto false && git config gc.auto 0 && git config user.email test@example.com && git config user.name Test && git add -A && git commit -q -m init', { cwd: root, stdio: 'pipe' })
  const noop = d(['check', '--only=lint'])
  expect(/^ds-lint — nothing to check /m.test(noop.out) && lastLine(noop.out) === LINE(SUM), `[ignored] a diff run with nothing changed states the same count (got: ${lastLine(noop.out).trim()})`)
  w(root, 'ui/c.css', '.new { margin: 8px; }\n')
  const diff = d(['check', '--only=lint'])
  expect(/1 file\(s\), 1 declaration\(s\)/.test(diff.out) && lastLine(diff.out) === LINE(SUM) && diff.code === 0, `[ignored] a diff run that checks one new file still counts usages in the files it did not check (got: ${lastLine(diff.out).trim()})`)
  const mcpDiff = JSON.parse((await tools.dna_check({ cwd: root, audit: false, only: ['lint'] })).content[0].text)
  expect(mcpDiff.unreviewedValues?.total === 5, `[ignored] dna_check in diff mode: the same total (got ${J(mcpDiff.unreviewedValues)})`)
  // a bare usage added in the diff brings a settled value back; removing the last bare usage settles one
  w(root, 'ui/c.css', '.new { margin: 13px; }\n')
  expect(lastLine(d(['check', '--only=lint']).out) === LINE('6 identity values are unreviewed (spacing 4, radius 1, type 1)') && valuesOf(await doctorCheck(root)).includes('spacing:13'), '[ignored] one bare usage of a settled value puts it back, in the line and in doctor alike')
  fs.rmSync(path.join(root, 'ui/c.css'))

  // every candidate settled → nothing at all, as for a project with no backlog
  const settled = project('settled', GRID + '  spacingObserved:\n' + E('spacing-13', 13, 'seen 2×') + '  radius:\n' + E('radius-26', 26, ONCE), undefined, `.s13 { margin: 13px; } ${IG('off-grid-spacing')}\n.r26 { border-radius: 26px; } ${IG('arbitrary-values')}\n`)
  await same(settled, [], '[ignored] with every value settled there is no line and no doctor check')
  expect(!/unreviewed/.test(dnaIn(settled)(['doctor']).out), '[ignored] ...nothing in the doctor text either')
}

// No identity, and an identity with nothing observed: no check, no line, no error.
{
  const none = mk('none')
  w(none, 'ui/a.css', '.a { margin: 13px; }\n')
  expect((await doctorCheck(none)) === undefined && !/unreviewed/.test(dnaIn(none)(['check', '--audit']).out), '[empty] no identity → no doctor check and no line')
  await same(project('empty', GRID), [], '[empty] an identity with no observed entries → neither')
}

// ── #298: which few values cause most off-grid-spacing findings — one more closing line ──
{
  const { offGridTopValues, OFF_GRID_TOP_MIN } = await import('../core/lint.mjs')
  const topLines = (out) => out.split('\n').filter((l) => /off-grid-spacing (errors|warnings) are /.test(l))
  const decls = (counts) => Object.entries(counts).flatMap(([px, n]) => Array.from({ length: n }, (_, i) => `.p${px}-${i} { margin-top: ${px}px; }`)).join('\n') + '\n'
  const proj = (name, css, rules) => {
    const root = mk(name)
    w(root, 'ds-lint.config.json', J({ includePaths: ['ui'], tokenSources: [], ...(rules ? { rules } : {}) }))
    w(root, 'ui/base.css', '.base { padding: 8px; }\n')
    w(root, 'ui/a.css', css)
    dnaIn(root)(['start', '--yes'])
    return root
  }
  const TOP = '13 of 16 off-grid-spacing errors are 3 values: 10px ×6, 6px ×4, 14px ×3 — keep one with dna allow spacing <n> --why "…"'
  // 10 six times (one as a negative, one inside a multi-value declaration beside a 6), an ignored 10 that is no finding
  const css = decls({ 10: 4, 6: 3, 14: 3, 22: 1, 26: 1, 30: 1 }) + '.n { margin: -10px; }\n.m { padding: 10px 6px; }\n.i { gap: 10px; } /* ds-lint-ignore-line off-grid-spacing: optical */\n'
  const root = proj('top', css)
  const d = dnaIn(root)
  const run = d(['check', '--audit', '--only=lint'])
  const tail = run.out.trimEnd().split('\n').slice(-2)
  expect(run.code === 1 && J(topLines(run.out)) === J([`  ℹ ${TOP}`]) && tail[0] === `  ℹ ${TOP}` && /unreviewed/.test(tail[1]), `[top] 16 findings, 13 of them three values: one closing line, before the unreviewed line (got ${J(tail)})`)
  expect((run.out.match(/^\s+ERROR\s+off-grid-spacing/gm) || []).length === 16, '[top] ...the findings themselves are all still printed, and the exit code is theirs')
  const tools = {}
  checkToolGroup.register({ tool: (name, _d, _s, handler) => { tools[name] = handler } }, async () => ({ root }))
  const mcp = JSON.parse((await tools.dna_check({ cwd: root, audit: true, only: ['lint'] })).content[0].text)
  expect(J(mcp.offGridTopValues) === J({ findings: 16, covered: 13, values: [{ px: 10, count: 6 }, { px: 6, count: 4 }, { px: 14, count: 3 }], summary: TOP }) && mcp.status === 'fail', `[top] dna_check carries the same line as data (got ${J(mcp.offGridTopValues)})`)
  // the rule at warn: "warnings", and still exit 0
  const warned = dnaIn(proj('top-warn', css, { 'off-grid-spacing': { severity: 'warn' } }))(['check', '--audit', '--only=lint'])
  expect(warned.code === 0 && J(topLines(warned.out)) === J([`  ℹ ${TOP.replace('errors', 'warnings')}`]), `[top] with the rule at warn the line says warnings, and the run still exits 0 (got ${J(topLines(warned.out))})`)
  // under the condition only: fewer than 10 findings, or the top three under half of them → no line, no field
  const quiet = async (name, counts, why) => {
    const r = proj(name, decls(counts))
    const out = dnaIn(r)(['check', '--audit', '--only=lint']).out
    const t = {}
    checkToolGroup.register({ tool: (n, _d, _s, handler) => { t[n] = handler } }, async () => ({ root: r }))
    const payload = JSON.parse((await t.dna_check({ cwd: r, audit: true, only: ['lint'] })).content[0].text)
    expect(topLines(out).length === 0 && !/keep one with/.test(out) && !('offGridTopValues' in payload) && /unreviewed/.test(lastLine(out)), `[top] ${why}: no line, no field (got ${J(topLines(out))})`)
  }
  await quiet('top-nine', { 10: 9 }, 'nine findings of one value')
  await quiet('top-spread', { 5: 1, 6: 1, 7: 1, 9: 1, 10: 1, 11: 1, 13: 1, 14: 1, 15: 1, 17: 1, 18: 1, 19: 1 }, 'twelve findings over twelve values')
  await quiet('top-under-half', { 10: 2, 6: 1, 14: 1, 5: 1, 7: 1, 9: 1, 11: 1, 13: 1, 15: 1, 17: 1 }, 'eleven findings, the top three only four of them')
  const none = proj('top-none', '.ok { margin: 16px; }\n')
  expect(!/off-grid|keep one with/.test(dnaIn(none)(['check', '--audit', '--only=lint']).out), '[top] a project with no such finding prints nothing about it')
  // the edges of the condition, on the function
  const tally = (o) => new Map(Object.entries(o).map(([px, n]) => [Number(px), n]))
  expect(OFF_GRID_TOP_MIN === 10 && offGridTopValues(tally({ 10: 9 })) === null && offGridTopValues(tally({ 10: 10 }))?.summary === '10 of 10 off-grid-spacing errors are 1 value: 10px ×10 — keep one with dna allow spacing <n> --why "…"', '[top] ten findings is the least; a single value is "1 value"')
  expect(offGridTopValues(tally({ 10: 2, 6: 2, 14: 1, 5: 1, 7: 1, 9: 1, 11: 1, 13: 1 }))?.covered === 5 && offGridTopValues(tally({ 10: 2, 6: 2, 14: 1, 5: 1, 7: 1, 9: 1, 11: 1, 13: 1, 15: 1 })) === null, '[top] exactly half is enough (5 of 10); one under half is not (5 of 11)')
  expect(J(offGridTopValues(tally({ 14: 4, 6: 4, 10: 4 })).values.map((v) => v.px)) === J([6, 10, 14]), '[top] on a tie the smaller value is named first')
}

for (const d of tmps) fs.rmSync(d, { recursive: true, force: true })
if (failures) { console.log(`\n✗ unreviewed-backlog: ${failures} check(s) failed`); process.exit(1) }
console.log('\n✓ unreviewed-backlog: all checks passed')
