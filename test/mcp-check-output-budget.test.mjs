#!/usr/bin/env node
/**
 * #665 — the `dna_check` MCP result keeps to a character budget and can be paged.
 *
 * Layer 1 drives the pure pager (`pageCheckDocument`) with a 500-finding document: the result is
 * under the budget; errors come first; `status`, `exitCode`, `summary` and `identityOutOfDate`
 * come first in the text (so a client that cuts the end keeps them); paging by `offset` and by
 * `file` reaches every finding; a bad `offset` / `file` / `include` is refused, never echoed raw.
 * Layer 2 drives the real `dna_check` handler on a project with 625 findings.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pageCheckDocument, pageProblem, DEFAULT_BUDGET, PER_FILE } from '../mcp/check-page.mjs'
import { checkToolGroup } from '../mcp/tools/check-tools.mjs'
import { runStart } from '../core/index.mjs'
import { setEngine } from '../core/engine.mjs'
// #694: learned is the default engine now; this test is about the old engine's behaviour, so it pins it
setEngine('old')

let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
const text = (r) => JSON.stringify(r)

// ── a synthetic document: 500 findings in 25 files, 1 in 5 a warning; long messages ──
const finding = (i) => ({
  rule: i % 2 ? 'off-grid-spacing' : 'color-family-allowlist', severity: i % 5 === 0 ? 'warn' : 'error',
  file: `lib/f${String(i % 25).padStart(2, '0')}.css`, line: 10 + i, value: `${13 + (i % 3)}px`, snippet: null, kind: 'spacing',
  message: `${13 + (i % 3)}px is off the 4px grid — ${'x'.repeat(60)}`, hint: 'nearest on-grid: 12px',
})
const findings = Array.from({ length: 500 }, (_, i) => finding(i))
const doc = {
  schema: 1, status: 'fail', exitCode: 1, mode: 'audit',
  identityOutOfDate: { count: 9, changed: Array.from({ length: 9 }, (_, i) => ({ rule: 'palette', axis: 'color', name: `c${i}`, recorded: '#111', declared: '#222', file: 'a.css' })), refresh: 'dna start --force', message: 'identity out of date' },
  steps: { lint: { status: 'fail' }, cn: { status: 'not-run' }, render: { status: 'not-run' }, manifest: { status: 'not-run' } },
  summary: { errors: findings.filter((f) => f.severity === 'error').length, warnings: findings.filter((f) => f.severity === 'warn').length },
  findings,
  skipped: { values: Array.from({ length: 300 }, (_, i) => ({ file: `s${i}.css`, line: i, reason: 'relative-color-syntax', value: 'x'.repeat(40) })) },
  stepResults: ['lint', 'cn', 'render', 'manifest'].map((id) => ({ id, status: id === 'lint' ? 'fail' : 'skipped', reason: id === 'lint' ? undefined : 'not-requested', examined: id === 'lint' ? 25 : null, skipped: [], unread: [] })),
}
console.log('\nmcp dna_check output budget (#665) — a 500-finding document')
console.log(`  (the whole document is ${text(doc).length} characters)`)

// ── 1. under the budget; nothing important cut ──
const first = pageCheckDocument(doc)
expect(text(first).length <= DEFAULT_BUDGET, `the default result is within ${DEFAULT_BUDGET} characters (got ${text(first).length})`)
expect(first.status === 'fail' && first.exitCode === 1, 'status and exitCode survive')
expect(first.summary.errors === 400 && first.summary.warnings === 100, `summary still counts every finding (got ${text(first.summary)})`)
expect(first.identityOutOfDate?.count === 9 && first.identityOutOfDate.changed.length === 5 && first.identityOutOfDate.changedOmitted === 4 && first.identityOutOfDate.refresh === 'dna start --force', `identityOutOfDate survives: count whole, list cut and said (got ${text(first.identityOutOfDate).slice(0, 160)})`)
expect(first.steps?.lint?.status === 'fail', 'steps survive')
expect(first.stepResults.length === 4 && first.stepResults[0].examined === 25, 'stepResults survive, in short')
const keys = Object.keys(first)
expect(['status', 'exitCode', 'summary', 'identityOutOfDate'].every((k) => keys.indexOf(k) < keys.indexOf('findings')), `status, exitCode, summary and identityOutOfDate come before the findings (order: ${keys.join(', ')})`)
const cut = text(first).slice(0, text(first).indexOf('"findings"'))
expect(/"status":"fail"/.test(cut) && /"summary":/.test(cut) && /"identityOutOfDate":/.test(cut), 'a client that keeps only the start of the text still has them')
expect(first.counts.byRule.length === 2 && first.counts.byRule.reduce((n, r) => n + r.errors + r.warnings, 0) === 500, 'counts by rule add up to 500')
expect(first.counts.byFile.length === 15 && first.counts.moreFiles === 10, `counts by file name the 15 heaviest and say 10 more (got ${first.counts.byFile.length}/${first.counts.moreFiles})`)
expect(first.omittedFields?.fields.some((f) => f.field === 'skipped') && /include/.test(first.omittedFields.hint), 'a large field is named as omitted with how to get it')
expect(first.page.total === 25 * PER_FILE && first.page.perFile === PER_FILE, `the overview holds the first ${PER_FILE} findings of each file (got total ${first.page.total})`)

// ── 2. errors first ──
{
  let seenWarn = false, ok = true
  for (const f of first.findings) { if (f.severity === 'warn') seenWarn = true; else if (seenWarn) ok = false }
  expect(first.findings[0].severity === 'error' && ok, 'every error comes before any warning')
  const ordered = pageCheckDocument(doc, { file: 'lib/f05.css', budget: 60000 }).findings
  expect(ordered.length === 20 && ordered.every((f, i) => i === 0 || !(ordered[i - 1].severity === 'warn' && f.severity === 'error')), 'within one file too (20 findings)')
}

// ── 3. paging by offset reaches the whole overview, each page within the budget, no repeats ──
{
  const seen = new Set(), sizes = []
  let offset = 0, pages = 0
  for (;;) {
    const r = pageCheckDocument(doc, { offset, budget: 4000 })
    sizes.push(text(r).length)
    for (const f of r.findings) seen.add(`${f.file}:${f.line}`)
    pages++
    expect(r.page.offset === offset, `page ${pages} starts at ${offset}`)
    if (r.page.next === null) break
    expect(r.page.next === offset + r.findings.length && /offset/.test(r.page.hint), `page ${pages} says where the next starts`)
    offset = r.page.next
    if (pages > 200) break
  }
  expect(pages > 1 && pages < 200, `the overview takes several pages at a 4000 budget (${pages})`)
  expect(seen.size === 25 * PER_FILE, `paging reaches all ${25 * PER_FILE} overview findings once (got ${seen.size})`)
  expect(sizes.every((n) => n <= 4000), `every page is within 4000 characters (max ${Math.max(...sizes)})`)
}

// ── 4. paging by file reaches every finding of that file, and only that file ──
{
  const all = []
  let offset = 0
  for (let i = 0; i < 50; i++) {
    const r = pageCheckDocument(doc, { file: 'lib/f07.css', offset, budget: 4000 })
    all.push(...r.findings)
    expect(r.findings.every((f) => f.file === 'lib/f07.css'), 'a file page holds only that file')
    if (r.page.next === null) break
    offset = r.page.next
  }
  expect(all.length === 20 && new Set(all.map((f) => f.line)).size === 20, `the file's 20 findings, once each (got ${all.length})`)
  expect(/file "lib\/f07.css"/.test(pageCheckDocument(doc, { file: 'lib/f07.css', budget: 4000 }).page.hint ?? ''), 'the next-page hint of a file page names the file')
  expect(first.page.hint && /file/.test(first.page.hint), 'the overview says which files have more and to call with file')
}

// ── 5. include returns a large field whole ──
{
  const r = pageCheckDocument(doc, { include: ['skipped'] })
  expect(r.skipped?.values.length === 300 && !r.omittedFields, 'include returns a large field in full and drops it from omittedFields')
}

// ── 5b. a big head still fits (#665 review): identityOutOfDate.added, and the smallest budget ──
{
  const added = Array.from({ length: 60 }, (_, i) => ({ rule: 'radius', axis: 'radius', name: `r${i}`, declared: `${i}px`, file: 'tokens.css', line: i, note: 'x'.repeat(50) }))
  const big = { ...doc, identityOutOfDate: { ...doc.identityOutOfDate, added, notCompared: 3 } }
  for (const maxChars of [DEFAULT_BUDGET, 2000]) {
    const r = pageCheckDocument(big, { budget: maxChars })
    expect(text(r).length <= maxChars, `a 60-entry identityOutOfDate.added stays within ${maxChars} characters (got ${text(r).length})`)
    expect(r.status === 'fail' && r.summary.errors === 400 && r.identityOutOfDate.count === 9 && /out of date/.test(r.identityOutOfDate.message) && r.identityOutOfDate.refresh === 'dna start --force', `${maxChars}: status, summary and identityOutOfDate count, message and refresh survive`)
    expect(r.findings.length >= 1 && r.page.total > 0, `${maxChars}: at least one finding and the page says the total`)
  }
  const shown = pageCheckDocument(big)
  expect(shown.identityOutOfDate.added.length === 5 && shown.identityOutOfDate.addedShown === 5 && shown.identityOutOfDate.addedOmitted === 55, `added is cut to a few and says how many are left (got ${shown.identityOutOfDate.added.length}/${shown.identityOutOfDate.addedOmitted})`)
  const tiny = pageCheckDocument(big, { budget: 2000 })
  expect(tiny.omittedFields?.fields.length > 0 && /include/.test(tiny.omittedFields.hint), 'what had to go at 2000 is named in omittedFields')
  expect(tiny.identityOutOfDate.addedOmitted === 60 && tiny.identityOutOfDate.changedOmitted === 9 && tiny.identityOutOfDate.added.length === 0, `at 2000 the omitted counts are the true ones: 60 added, 9 changed (got ${tiny.identityOutOfDate.addedOmitted}/${tiny.identityOutOfDate.changedOmitted})`)
  expect(tiny.budgetExceeded === undefined, 'no overshoot is reported when the result fits')
  // counts that are big (many rules, many files) are cut down to fit 2000, not left over it
  const manyF = Array.from({ length: 300 }, (_, i) => ({ ...finding(i), rule: `rule-number-${i % 40}-${'r'.repeat(150)}`, file: `lib/dir${i % 30}/${'f'.repeat(250)}-${i}.css` }))
  const wide = { ...big, findings: manyF, summary: { errors: 240, warnings: 60 } }
  const w2000 = pageCheckDocument(wide, { budget: 2000 })
  expect(text(w2000).length <= 2000 && w2000.status === 'fail' && w2000.summary.errors === 240 && w2000.identityOutOfDate.count === 9, `many rules and files still fit 2000 (got ${text(w2000).length})`)
  // a core head that cannot fit: said, never silent
  const huge = { ...big, message: 'm'.repeat(3000) }
  const over = pageCheckDocument(huge, { budget: 2000 })
  expect(over.budgetExceeded?.maxChars === 2000 && over.status === 'fail' && over.summary.errors === 400 && over.identityOutOfDate.count === 9, 'a head larger than maxChars is returned with budgetExceeded and its core intact')
  const whole = pageCheckDocument(big, { include: ['identityOutOfDate'], budget: 60000 })
  expect(whole.identityOutOfDate.added.length === 60 && !('addedOmitted' in whole.identityOutOfDate), 'include returns identityOutOfDate whole')
}

// ── 6. parameters are validated, and echoed escaped ──
{
  expect(pageProblem(doc, { offset: -1 }) !== null, 'a negative offset is refused')
  expect(pageProblem(doc, { offset: 1.5 }) !== null, 'a fractional offset is refused')
  expect(pageProblem(doc, { offset: Number.NaN }) !== null, 'NaN is refused')
  expect(pageProblem(doc, { offset: 0 }) === null && pageProblem(doc, { offset: 499 }) === null, 'offsets 0 and 499 are accepted')
  expect(pageProblem(doc, { file: 'lib/f00.css' }) === null, 'a file with findings is accepted')
  expect(pageProblem(doc, { file: '../../etc/passwd' }) !== null, 'a file that is not in the result is refused')
  const evil = 'lib/\u001b[31mred‮.css\n"}'
  const p = pageProblem(doc, { file: evil })
  expect(p !== null && !/[\u001b‮\n]/.test(p), `a refused file name is echoed escaped (got ${JSON.stringify(p)})`)
  expect(pageProblem(doc, { include: ['nope'] }) !== null && pageProblem(doc, { include: ['findings'] }) !== null, 'include names a field of the result, and not findings')
  expect(pageProblem(doc, { budget: 10 }) !== null && pageProblem(doc, { budget: 1e9 }) !== null, 'maxChars outside its range is refused')
  const big = pageCheckDocument(doc, { offset: 100000 })
  expect(big.findings.length === 0 && /past the end/.test(big.page.hint) && big.page.next === null, 'an offset past the end says so and returns nothing')
}

// ── 7. a document with no findings (no step ran) is carried as it is ──
{
  const small = { schema: 1, status: 'no-identity', exitCode: 0, message: 'No identity found', findings: [], steps: { lint: { status: 'not-run' } }, stepResults: [] }
  const r = pageCheckDocument(small)
  expect(r.status === 'no-identity' && r.message === 'No identity found' && r.findings.length === 0 && r.page.total === 0, 'a stopped document keeps its status and message')
  const noFindings = { schema: 1, status: 'no-op', exitCode: 0, steps: { lint: { status: 'not-run' } }, stepResults: [] }
  expect(pageCheckDocument(noFindings).findings === undefined && pageCheckDocument(noFindings).steps.lint.status === 'not-run', 'findings stay absent when no step produced them')
}

// ── 8. the real handler ──
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-mcp-budget-'))
  fs.mkdirSync(path.join(tmp, 'styles'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'styles/app.css'), ':root{--ink:#14141a;--paper:#fbfbf9;}\n.page{color:var(--ink);background:var(--paper);padding:16px;}\n')
  await runStart({ yes: true, root: tmp })
  for (let f = 0; f < 25; f++) {
    let s = ''
    for (let i = 0; i < 20; i++) s += `.c${i}{padding:${13 + (i % 3)}px;${i % 4 === 0 ? `color:#12${30 + i}ab;` : ''}}\n`
    fs.writeFileSync(path.join(tmp, `styles/f${String(f).padStart(2, '0')}.css`), s)
  }
  const tools = {}
  checkToolGroup.register({ tool: (name, _d, schema, handler) => { tools[name] = { handler, schema } } }, async () => ({ root: tmp }))
  const call = async (args) => JSON.parse((await tools.dna_check.handler({ audit: true, cwd: tmp, ...args })).content[0].text)
  const raw = (await tools.dna_check.handler({ audit: true, cwd: tmp })).content[0].text
  const p = JSON.parse(raw)
  expect(raw.length <= DEFAULT_BUDGET, `dna_check on 625 findings answers within ${DEFAULT_BUDGET} characters (got ${raw.length})`)
  expect(p.status === 'fail' && p.summary.errors === 625, `status fail and summary 625 errors (got ${p.status}/${p.summary?.errors})`)
  expect(p.page.total < 625 && p.page.next !== null, 'it says there is a next page')
  const f1 = p.findings[0].file
  const byFile = await call({ file: f1 })
  expect(byFile.findings.length > 0 && byFile.findings.every((f) => f.file === f1), 'the file parameter drills into one file')
  const next = await call({ offset: p.page.next })
  expect(next.page.offset === p.page.next && next.findings.length > 0, 'the offset parameter returns the next page')
  const bad = await call({ offset: -3 })
  expect(bad.status === 'error' && /offset/.test(bad.message), `a bad offset is an error result (got ${text(bad).slice(0, 120)})`)
  const badFile = await call({ file: 'no/such.css' })
  expect(badFile.status === 'error' && /not a file with findings/.test(badFile.message), 'a file with no findings is an error result')
  expect(tools.dna_check.schema.offset && tools.dna_check.schema.file && tools.dna_check.schema.maxChars && tools.dna_check.schema.include, 'the tool schema declares offset, file, maxChars and include')
  fs.rmSync(tmp, { recursive: true, force: true })
}

console.log(failures ? `\n✗ mcp dna_check output budget — ${failures} failure(s).` : '\n✓ mcp dna_check output budget — a 500-finding result fits, errors first, and every finding is reachable by offset or file.')
process.exit(failures ? 1 : 0)
