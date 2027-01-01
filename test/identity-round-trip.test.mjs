#!/usr/bin/env node
/**
 * Issue #276 — identity round-trip edge cases. One section per item of the issue:
 *
 *   1. Escapes: write → parse → write is a fixed point in ONE run for every escape the
 *      writer emits, and a reason whose text changes is never "no content change".
 *   2. A CRLF identity is read as LF: nothing reported as dropped, no raw `\r` in the
 *      output, the date not "moved from none". An all-CRLF file is written back as CRLF
 *      (byte-identical when nothing changed); a file mixing CRLF and LF is written back as
 *      LF and the run says how many endings it changed. `dna allow` does the same.
 *   3. Non-`code` provenance on the `scales.spacing` grid line survives `--force`.
 *   4. The `--force` diff's long lists are capped at 8 with "… and N more"; `--all` lists
 *      every row.
 *   5. A flow map with no closing brace is printed by the last resort even when a
 *      comment re-composed on the same line puts its entry in the diff.
 *   6. `dna allow spacing` keeps a non-numeric item and text after the bracket.
 *   7. `dna doctor` names identity text the parser does not read; `dna check` prints one
 *      line pointing at it; both results carry it as data.
 *   8. Identities without these shapes are byte-identical through `--force`, `dna allow`
 *      and `dna check`.
 *   9. Issue #322: a CR-only identity is read line by line and kept CR-only;
 *      `dna_start_preview` returns the file as `--force` writes it and states its form; a
 *      column-0 `spacingScale:` line is refused by name; `spacingScale:` in `intent:` prose
 *      is not; invisible characters in quoted identity text are printed escaped.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { runStart, runAllow, runLint, runDoctor, parseIdentityText } from '../core/index.mjs'
import { checkToolGroup } from '../mcp/tools/check-tools.mjs'
import { doctorToolGroup } from '../mcp/tools/doctor-tools.mjs'
import { quoteValue, unquoteValue, parseEntryLine, splitEol, withEol, unreadIdentityText, splitLineComment } from '../core/identity.mjs'
import { formatIdentityDiff, formatDropped, formatUnexplained, identityDiff, canonicalLineCode } from '../core/start.mjs'
import { setEngine } from '../core/engine.mjs'
// #694: learned is the default engine now; this test is about the old engine's behaviour, so it pins it
setEngine('old')

let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg.replace(/ \(got[\s\S]*$/, '')}`) }
async function capture(fn) {
  const orig = console.log
  let out = ''
  console.log = (...a) => { out += a.join(' ') + '\n' }
  let ret
  try { ret = await fn() } finally { console.log = orig }
  return { out, ret }
}
console.log('\nidentity-round-trip (issue #276) — escapes, CRLF, grid provenance, caps, unclosed maps, allow spacing, unread text')

const BASE_CSS = [
  ':root { --ink: #111111; --paper: #ffffff; }',
  '.a { font-size: 16px; padding: 8px; border-radius: 4px; color: var(--ink); }',
  '.b { font-size: 16px; padding: 8px; border-radius: 4px; background: var(--paper); }',
  '.c { font-size: 20px; border-radius: 6px; }',
  '.d { font-size: 99px; }',
  '',
].join('\n')
function mktmp(name, css = BASE_CSS) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `dna-276-${name}-`))
  fs.mkdirSync(path.join(tmp, 'styles'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), JSON.stringify({ engine: 'old', includePaths: ['styles'], tokenSources: ['styles/**/*.css'] }))
  fs.writeFileSync(path.join(tmp, 'styles', 'a.css'), css)
  return tmp
}
// the MCP tools, registered on a stand-in server (as test/identity-duplicate-keys.test.mjs does)
function fakeServer() {
  const tools = {}
  return { tools, tool: (name, _description, _schema, handler) => { tools[name] = handler } }
}
const mcpPayload = (result) => JSON.parse(result.content[0].text)
const idOf = (tmp) => path.join(tmp, '.dna', 'identity.yaml')
const read = (tmp) => fs.readFileSync(idOf(tmp), 'utf8')
const write = (tmp, text) => fs.writeFileSync(idOf(tmp), text)
const edit = (tmp, fn) => { const before = read(tmp); const after = fn(before); if (after === before) throw new Error('fixture edit changed nothing'); write(tmp, after) }
const start = (tmp) => capture(() => runStart({ root: tmp }))
const force = async (tmp, opts = {}) => (await capture(() => runStart({ root: tmp, force: true, ...opts }))).out
const allow = (tmp, args) => capture(() => runAllow({ everywhere: true, root: tmp, ...args }))
const rm = (tmp) => fs.rmSync(tmp, { recursive: true, force: true })
const lineOf = (text, startsWith) => text.split('\n').find((l) => l.trimStart().startsWith(startsWith))
const lineNoOf = (text, startsWith) => text.split('\n').findIndex((l) => l.trimStart().startsWith(startsWith)) + 1
const EXACT = /identity unchanged — this re-extraction reproduced the previous identity\.yaml exactly/

// ---------------------------------------------------------------------------
// 1. Escapes.
// ---------------------------------------------------------------------------
// Every escape `JSON.stringify` (the writer) emits, a few it does not, and plain text.
const REASONS = [
  ['a tab', 'a\tb'], ['a newline', 'a\nb'], ['a carriage return', 'a\rb'], ['a backslash', 'C:\\path'],
  ['a quote', 'say "hi"'], ['a backspace', 'a\bb'], ['a form feed', 'a\fb'], ['a \\u0001 control character', 'a\u0001b'],
  ['a \\u001f control character', 'a\u001fb'], ['the two characters backslash-t', 'a\\tb'], ['a backslash before a quote', 'a\\"b'],
  ['a trailing backslash', 'ends\\'], ['a lone surrogate', 'a\ud800b'], ['a trailing newline', 'line\n'], ['a leading tab', '\tindented'],
  ['a U+2028 line separator', 'line one\u2028line two'], ['a U+2029 paragraph separator', 'one\u2029two'],
  ['a `#` and a comma', 'ticket #17, again'], ['non-ASCII', 'café — ok'], ['plain text', 'the brand colour'],
]
for (const [name, s] of REASONS) {
  const q = quoteValue(s)
  expect(unquoteValue(q) === s, `[escape] unquoteValue(quoteValue(x)) === x for ${name} (got ${JSON.stringify(unquoteValue(q))} from ${q})`)
  const entry = parseEntryLine(`  brand: { value: "#123456", from: "dna allow", at: 2026-01-01, reason: ${q} }   # note`)?.entry
  expect(entry?.reason === s, `[escape] an entry line read back holds the same reason for ${name} (got ${JSON.stringify(entry?.reason)})`)
}
// escapes the writer never emits are kept as the text they are
for (const [raw, want] of [['"a\\qb"', 'a\\qb'], ['"a\\u12"', 'a\\u12'], ['"a\\/b"', 'a/b'], ['"a\\u0041b"', 'aAb'], ['"a\tb"', 'a\tb']]) {
  expect(unquoteValue(raw) === want, `[escape] ${raw} reads as ${JSON.stringify(want)} (got ${JSON.stringify(unquoteValue(raw))})`)
  expect(unquoteValue(quoteValue(unquoteValue(raw))) === want, `[escape] ...and the writer's spelling of it reads back the same`)
}
// end to end: `dna allow --why` with each escape, then two `--force` runs
for (const [name, why] of REASONS.filter(([n]) => !/plain text|non-ASCII|`#`/.test(n))) {
  const tmp = mktmp('escape')
  await start(tmp)
  const r = await allow(tmp, { axis: 'color', valueArg: '#123456', as: 'brand', why })
  const written = lineOf(read(tmp), 'brand:')
  expect(r.ret.code === 0 && parseIdentityText(read(tmp)).palette.brand?.reason === why, `[escape] dna allow --why with ${name}: the reason is read back exactly (got ${JSON.stringify(parseIdentityText(read(tmp)).palette.brand?.reason)})`)
  await force(tmp) // the adopted-but-unseen note is added on the first run
  const settled = lineOf(read(tmp), 'brand:')
  expect(settled.startsWith(written.replace(/\s+#.*$/, '')), `[escape] ${name}: the first --force writes the reason exactly as dna allow wrote it (got ${JSON.stringify(settled)} from ${JSON.stringify(written)})`)
  const before = read(tmp)
  const out2 = await force(tmp)
  expect(read(tmp) === before && EXACT.test(out2), `[escape] ${name}: write → parse → write is a fixed point — the next --force is byte-identical (got:\n${out2})`)
  rm(tmp)
}
{
  // a literal TAB typed between the quotes settles in one run, reported as a re-spelling
  const tmp = mktmp('literal-tab')
  await start(tmp)
  edit(tmp, (t) => t.replace('\n  paper:', '\n  brand: { value: "#123456", from: "dna allow", at: 2026-01-01, reason: "a\tb" }\n  paper:'))
  await force(tmp)
  const once = read(tmp)
  expect(lineOf(once, 'brand:').includes('reason: "a\\tb"') && parseIdentityText(once).palette.brand.reason === 'a\tb', `[escape] a literal TAB is re-spelled \\t by the first --force, the reason unchanged (got ${JSON.stringify(lineOf(once, 'brand:'))})`)
  expect(EXACT.test(await force(tmp)) && read(tmp) === once, '[escape] ...and the second --force is a fixed point (one run to settle, not three)')
  rm(tmp)
}
{
  // a raw U+2028 / U+2029 / lone CR typed between the quotes is read (`.` does not match
  // them), re-spelled as an escape by one --force, and then left alone
  for (const [name, ch] of [['U+2028', '\u2028'], ['U+2029', '\u2029'], ['a lone CR', '\r']]) {
    const tmp = mktmp('raw-separator')
    await start(tmp)
    edit(tmp, (t) => t.replace('\n  paper:', `\n  brand: { value: "#123456", from: "dna allow", at: 2026-01-01, reason: "a${ch}b" }\n  paper:`))
    expect(parseIdentityText(read(tmp)).palette.brand?.reason === `a${ch}b`, `[escape] a raw ${name} typed inside a quoted reason is read as part of it (got ${JSON.stringify(parseIdentityText(read(tmp)).palette.brand?.reason)})`)
    const out = await force(tmp)
    const once = read(tmp)
    expect(!/not carried forward/.test(out) && parseIdentityText(once).palette.brand?.reason === `a${ch}b` && !once.includes(ch) && lineOf(once, 'brand:').includes(`reason: ${quoteValue(`a${ch}b`)}`), `[escape] ...--force writes it back escaped, the reason intact, nothing dropped (got:\n${out})`)
    expect(EXACT.test(await force(tmp)) && read(tmp) === once, `[escape] ...then a fixed point`)
    rm(tmp)
  }
  // printed in the diff, such a reason does not split the line
  const lines = formatIdentityDiff({ changed: true, axes: { palette: { added: [], removed: [], valueChanged: [], valueReformatted: [], provenanceChanged: [], annotationChanged: [{ line: 3, name: 'brand', kind: 'reason', from: 'a\u2028b', to: 'a\u2029b' }] } } })
  expect(lines.includes('      ~ brand: reason "a\\u2028b" → "a\\u2029b" — line 3 on disk') && !lines.some((l) => /[\u2028\u2029]/.test(l)), `[escape] a reason holding U+2028/U+2029 is printed escaped (got ${JSON.stringify(lines)})`)
}
{
  // A reason whose text changes is never "no content change". The old writer turned
  // `reason: "a\tb"` (a tab) into `reason: "a\\tb"` (backslash-t) and both sides read the
  // same; the two lines are now two reasons to the differ and to the re-format accounting.
  const tmp = mktmp('reason-changed')
  await start(tmp)
  edit(tmp, (t) => t.replace('\n  paper:', '\n  brand: { value: "#123456", from: "dna allow", at: 2026-01-01, reason: "a\\tb" }\n  paper:'))
  const tab = read(tmp), slash = tab.replace('reason: "a\\tb"', 'reason: "a\\\\tb"')
  const out = formatIdentityDiff(identityDiff(tab, slash)).join('\n')
  expect(out.includes('~ brand: reason "a\\tb" → "a\\\\tb"') && !/identity unchanged/.test(out), `[escape] the differ reports a tab changed to backslash-t as a reason change (got:\n${out})`)
  const canon = (t) => canonicalLineCode(splitLineComment(lineOf(t, 'brand:')).code)
  expect(canon(tab) !== canon(slash), '[escape] ...and the re-format accounting does not call the two lines one entry re-spelled')
  rm(tmp)
}

// ---------------------------------------------------------------------------
// 2. CRLF.
// ---------------------------------------------------------------------------
{
  const s = splitEol('a\r\nb\r\n')
  expect(s.text === 'a\nb\n' && s.eol === '\r\n' && s.mixed === 0, `[crlf] splitEol: an all-CRLF text is read as LF and written back as CRLF (got ${JSON.stringify(s)})`)
  const m = splitEol('a\r\nb\nc\r\n')
  expect(m.text === 'a\nb\nc\n' && m.eol === '\n' && m.mixed === 2, `[crlf] splitEol: a mixed text is written back as LF, counting the 2 CRLF endings (got ${JSON.stringify(m)})`)
  const l = splitEol('a\rb\n')
  expect(l.text === 'a\rb\n' && l.eol === '\n' && l.mixed === 0, '[crlf] splitEol: a lone \\r is not a line break and is left alone')
}
{
  const tmp = mktmp('crlf')
  await start(tmp)
  const lf = read(tmp)
  write(tmp, lf.replace(/\n/g, '\r\n'))
  const crlf = read(tmp)
  expect(JSON.stringify(parseIdentityText(crlf)) === JSON.stringify(parseIdentityText(lf)), '[crlf] parseIdentityText reads a CRLF identity exactly as the LF one')
  const out = await force(tmp)
  expect(EXACT.test(out) && !/not carried forward|\r|from none/.test(out), `[crlf] --force over an unchanged CRLF identity: "identity unchanged", nothing dropped, no raw \\r, no date "from none" (got:\n${JSON.stringify(out)})`)
  expect(read(tmp) === crlf, '[crlf] ...and the file is written back CRLF, byte-identical')
  // a real change on a CRLF file: still CRLF, and only the change is reported
  fs.writeFileSync(path.join(tmp, 'styles', 'a.css'), BASE_CSS.replace('.d { font-size: 99px; }\n', ''))
  const out2 = await force(tmp)
  expect(/- step-99: 99/.test(out2) && !/not carried forward|line ending|other line/.test(out2), `[crlf] a CRLF file with a real change reports exactly that change (got:\n${out2})`)
  expect(!/(^|[^\r])\n/.test(read(tmp)), '[crlf] ...and is still all CRLF')
  // mixed endings: written as LF, and said
  write(tmp, read(tmp).replace(/\r\n/, '\n'))
  const n = (read(tmp).match(/\r\n/g) || []).length
  const out3 = await force(tmp)
  expect(out3.includes(`identity unchanged (${n} CRLF line endings written as LF (the file mixed CRLF and LF line endings))`) && !read(tmp).includes('\r'), `[crlf] a file mixing CRLF and LF is written back as LF, and the run says how many endings changed (got:\n${out3})`)
  expect(EXACT.test(await force(tmp)), '[crlf] ...after which --force is a fixed point')
  rm(tmp)
}
{
  // the mixed-ending clause also rides on a run whose entries changed
  const tmp = mktmp('crlf-mixed-diff')
  await start(tmp)
  write(tmp, read(tmp).replace(/\n/g, '\r\n').replace(/\r\n/, '\n'))
  const n = (read(tmp).match(/\r\n/g) || []).length
  fs.writeFileSync(path.join(tmp, 'styles', 'a.css'), BASE_CSS.replace('.d { font-size: 99px; }\n', ''))
  const out = await force(tmp)
  expect(/- step-99: 99/.test(out) && out.includes(`also rewritten, not an entry change: `) && out.includes(`${n} CRLF line endings written as LF`), `[crlf] with an entry change, the line-ending change is stated on the "also rewritten" line (got:\n${out})`)
  rm(tmp)
}
{
  // dna allow: an all-CRLF file stays CRLF; a mixed one is written as LF, said
  const tmp = mktmp('crlf-allow')
  await start(tmp)
  write(tmp, read(tmp).replace(/\n/g, '\r\n'))
  const r = await allow(tmp, { axis: 'type', valueArg: '18', why: 'a heading size' })
  expect(r.ret.code === 0 && !/(^|[^\r])\n/.test(read(tmp)) && /step-18: \{ value: "18"/.test(read(tmp)) && !/line ending/.test(r.ret.message), `[crlf] dna allow on a CRLF identity writes its entry and keeps every line CRLF, with nothing to say about it (got ${JSON.stringify(r.ret.message)})`)
  const after = await force(tmp)
  expect(/identity unchanged/.test(after) && !/line ending|not carried|other line/.test(after) && !/(^|[^\r])\n/.test(read(tmp)), `[crlf] ...and --force straight after reports "identity unchanged", still CRLF (got:\n${after})`)
  write(tmp, read(tmp).replace(/\r\n/, '\n'))
  const n = (read(tmp).match(/\r\n/g) || []).length
  const r2 = await allow(tmp, { axis: 'type', valueArg: '22', why: 'a display size' })
  expect(r2.ret.code === 0 && !read(tmp).includes('\r') && r2.ret.message.includes(`⚠ .dna/identity.yaml: ${n} CRLF line endings written as LF (the file mixed CRLF and LF line endings)`), `[crlf] dna allow on a mixed file writes LF and says how many endings changed (got ${JSON.stringify(r2.ret.message.split('\n').slice(-1))})`)
  rm(tmp)
}

{
  // a UTF-8 BOM and a missing final newline: not text, kept as the file had them, through
  // --force and dna allow — never reported as a dropped first line, never silently changed
  const s = splitEol('\uFEFFa\r\nb')
  expect(s.text === 'a\nb\n' && s.bom && s.finalNewline === false && s.eol === '\r\n', `[form] splitEol: BOM and missing final newline are recorded, not text (got ${JSON.stringify(s)})`)
  expect(withEol(s.text, s) === '\uFEFFa\r\nb' && withEol('a\n') === 'a\n', '[form] withEol puts the file back exactly as it was')
  for (const [name, frame] of [
    ['BOM + LF', (t) => '\uFEFF' + t], ['BOM + CRLF', (t) => '\uFEFF' + t.replace(/\n/g, '\r\n')],
    ['no final newline', (t) => t.replace(/\n$/, '')], ['BOM + CRLF + no final newline', (t) => '\uFEFF' + t.replace(/\n$/, '').replace(/\n/g, '\r\n')],
  ]) {
    const tmp = mktmp('form')
    await start(tmp)
    const framed = frame(read(tmp))
    write(tmp, framed)
    const out = await force(tmp)
    expect(EXACT.test(out) && read(tmp) === framed && !/not carried forward/.test(out), `[form] ${name}: --force over an unchanged identity is "identity unchanged" and byte-identical (got:\n${JSON.stringify(out)})`)
    const r = await allow(tmp, { axis: 'type', valueArg: '18', why: 'a heading size' })
    const after = read(tmp)
    expect(r.ret.code === 0 && /step-18: \{ value: "18"/.test(after) && after === frame(after.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n').replace(/\n?$/, '\n')), `[form] ${name}: dna allow writes its entry and keeps the BOM, the line endings and the final newline as they were`)
    rm(tmp)
  }
}

// ---------------------------------------------------------------------------
// 3. Grid-line provenance.
// ---------------------------------------------------------------------------
{
  const tmp = mktmp('grid')
  await start(tmp)
  edit(tmp, (t) => t.replace(/^( {2}spacing: \{ value: "4", )from: code, at: [\d-]+/m, '$1from: design, at: 2026-01-01, reason: "the 4px grid from the design file"'))
  const out = await force(tmp)
  const grid = lineOf(read(tmp), 'spacing:')
  expect(grid === '  spacing: { value: "4", from: "design", at: 2026-01-01, reason: "the 4px grid from the design file" }', `[grid] a hand-recorded \`from: design\` on the grid line survives --force, at and reason too (got ${JSON.stringify(grid)})`)
  expect(!/provenance changed[\s\S]*~ grid|~ grid: from: design/.test(out) && /identity unchanged \(1 line re-formatted \(1 re-quoted or re-spaced\), no content change\)/.test(out), `[grid] ...and the run reports a re-quote, not a re-attribution (got:\n${out})`)
  expect(EXACT.test(await force(tmp)), '[grid] ...then a fixed point')
  // the value is the human's too
  edit(tmp, (t) => t.replace('spacing: { value: "4", from: "design"', 'spacing: { value: "8", from: "design"'))
  await force(tmp)
  expect(lineOf(read(tmp), 'spacing:').startsWith('  spacing: { value: "8", from: "design"'), `[grid] ...value included (got ${JSON.stringify(lineOf(read(tmp), 'spacing:'))})`)
  // #362 (ADR-0005) — a seed rule added later for `scales.spacing` does not overwrite that
  // hand-recorded line (its from/at/reason are not the rule's stamp): kept, and named
  fs.writeFileSync(path.join(tmp, 'seed.jsonl'), '{"rule":"scales.spacing","from":"figma","at":"2026-02-02","reason":"seeded"}\n')
  fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), JSON.stringify({ engine: 'old', includePaths: ['styles'], tokenSources: ['styles/**/*.css'], provenanceSeed: 'seed.jsonl' }))
  const kept = await force(tmp)
  expect(lineOf(read(tmp), 'spacing:') === '  spacing: { value: "8", from: "design", at: 2026-01-01, reason: "the 4px grid from the design file" }' && /scales\.spacing: kept your hand fix \(from: design, at: 2026-01-01, reason: "the 4px grid from the design file"\)[^\n]*seed rule "scales\.spacing" \(seed\.jsonl line 1\) not applied/.test(kept),
    `[grid] a seed rule covering scales.spacing does not overwrite the hand-recorded grid line, and the run says so (got ${JSON.stringify(lineOf(read(tmp), 'spacing:'))}:\n${kept})`)
  // handed back (`from: code`, as the line says): the seed rule governs the grid line, as on every other axis
  edit(tmp, (t) => t.replace(/^( {2}spacing: \{ value: "8", )from: "design"/m, '$1from: code'))
  await force(tmp)
  expect(/^ {2}spacing: \{ value: "8", from: figma, at: 2026-02-02, reason: "seeded" \}/m.test(read(tmp)), `[grid] ...and once handed back (from: code) the seed rule governs the grid line (got ${JSON.stringify(lineOf(read(tmp), 'spacing:'))})`)
  rm(tmp)
}
{
  // control: `from: code` on the grid is re-derived, as before
  const tmp = mktmp('grid-code')
  await start(tmp)
  edit(tmp, (t) => t.replace(/^( {2}spacing: \{ value: )"4"/m, '$1"8"'))
  await force(tmp)
  expect(lineOf(read(tmp), 'spacing:').startsWith('  spacing: { value: "8", from: code'), `[grid] control: a \`from: code\` grid line is re-derived (from the identity's own value, as before) (got ${JSON.stringify(lineOf(read(tmp), 'spacing:'))})`)
  rm(tmp)
}

// ---------------------------------------------------------------------------
// 4. Caps.
// ---------------------------------------------------------------------------
const MORE = /^ {6}… and (\d+) more \(`--all` on this run lists every row/m
{
  const tmp = mktmp('tabs')
  await start(tmp)
  // every indented line indented with tabs: none of them is read
  write(tmp, read(tmp).split('\n').map((l) => l.replace(/^( +)/, (m) => '\t'.repeat(m.length / 2))).join('\n'))
  const disk = read(tmp)
  const out = await force(tmp)
  const total = Number(out.match(/not carried forward — (\d+) pieces/)?.[1])
  const rows = out.split('\n').filter((l) => /^ {6}- line \d+: a line dna does not read/.test(l))
  expect(total > 8 && rows.length === 8 && Number(out.match(MORE)?.[1]) === total - 8, `[cap] a fully tab-indented file: the "not carried forward" list shows 8 rows and "… and ${total - 8} more" (got ${rows.length} rows:\n${out})`)
  write(tmp, disk)
  const all = await force(tmp, { all: true })
  expect(all.split('\n').filter((l) => /^ {6}- line \d+: a line dna does not read/.test(l)).length === total && !MORE.test(all), '[cap] ...and `--all` lists every row')
  rm(tmp)
}
{
  const dropped = Array.from({ length: 11 }, (_, i) => ({ line: i + 1, kind: 'unread-line', text: `x${i}` }))
  const lines = formatDropped(dropped)
  expect(lines.length === 10 && lines[0].includes('not carried forward — 11 pieces') && /^ {6}… and 3 more/.test(lines[9]), `[cap] formatDropped: the heading keeps the full count, 8 rows, then "… and 3 more" (got ${JSON.stringify(lines)})`)
  expect(formatDropped(dropped, { all: true }).length === 12, '[cap] formatDropped({ all }) lists all 11')
  const comments = Array.from({ length: 10 }, (_, i) => `c${i}`)
  const diffLines = formatIdentityDiff({ changed: true, axes: {}, unattributedComments: comments, lostLeadingComments: comments })
  expect(diffLines.filter((l) => /comment line not carried forward \(it belongs/.test(l)).length === 8 && diffLines.filter((l) => /above the first section not carried forward/.test(l)).length === 8 && diffLines.filter((l) => /^ {4}… and 2 more/.test(l)).length === 2,
    `[cap] the two standalone-comment lists are capped the same way (got ${JSON.stringify(diffLines)})`)
  const unexplained = Array.from({ length: 9 }, (_, i) => ({ line: i + 1, before: `a${i}`, after: `b${i}` }))
  expect(formatUnexplained(unexplained).length === 9 && /^ {6}… and 1 more/.test(formatUnexplained(unexplained)[8]) && formatUnexplained(unexplained, { all: true }).length === 9, '[cap] the last-resort lines too')
  expect(formatDropped(dropped.slice(0, 8)).length === 9 && !formatDropped(dropped.slice(0, 8)).some((l) => /… and/.test(l)), '[cap] 8 rows or fewer: no "… and" line')
}

// ---------------------------------------------------------------------------
// 5. An unclosed flow map beside a re-composed hand comment.
// ---------------------------------------------------------------------------
for (const [name, note, css] of [
  ['the comment re-composed', 'declared · brand black', null],
  ['a hand comment gaining the generated note', 'brand black', null],
  ['...beside an entry change', 'declared · brand black', BASE_CSS.replace('.d { font-size: 99px; }\n', '')],
]) {
  const tmp = mktmp('unclosed')
  await start(tmp)
  edit(tmp, (t) => t.split('\n').map((l) => (l.startsWith('  ink:') ? l.replace(' }   # declared', `   # ${note}`) : l)).join('\n'))
  if (css) fs.writeFileSync(path.join(tmp, 'styles', 'a.css'), css)
  const n = lineNoOf(read(tmp), 'ink:'), was = lineOf(read(tmp), 'ink:')
  const out = await force(tmp)
  const now = lineOf(read(tmp), 'ink:')
  expect(now === `  ink: { value: "#111111", from: code, at: ${now.match(/at: ([\d-]+)/)[1]} }   # brand black · declared` && /~ palette\.ink: comment/.test(out), `[unclosed] ${name}: the map is closed and the comment re-composed (got ${JSON.stringify(now)})`)
  expect(out.includes(`      line ${n} on disk: ${JSON.stringify(was)} → now ${JSON.stringify(now)}`) && /1 other line differs/.test(out), `[unclosed] ${name}: the repaired line is printed by the last resort, not folded into the comment change (got:\n${out})`)
  rm(tmp)
}

// ---------------------------------------------------------------------------
// 6. `dna allow spacing` keeps the text on the spacingScale line.
// ---------------------------------------------------------------------------
{
  const tmp = mktmp('allow-spacing-text')
  await start(tmp)
  await allow(tmp, { axis: 'spacing', valueArg: '14', as: 'gutter', why: 'x' })
  edit(tmp, (t) => t.replace(/^( {2}spacingScale: \[14)\]/m, '$1, auto, ] trailing words   # mine'))
  const r = await allow(tmp, { axis: 'spacing', valueArg: '18', as: 'gap18', why: 'y' })
  const arr = lineOf(read(tmp), 'spacingScale:')
  expect(r.ret.code === 0 && arr === '  spacingScale: [14, 18, auto] trailing words   # mine', `[allow spacing] a non-numeric item, text after the bracket and the comment are kept; the number is added (got ${JSON.stringify(arr)})`)
  const parsed = parseIdentityText(read(tmp))
  expect(JSON.stringify(parsed.spacingScale) === '[14,18]' && parsed.fragments.some((f) => f.kind === 'array-item' && f.text === 'auto') && parsed.fragments.some((f) => f.kind === 'inline-value' && f.text === 'trailing words'), '[allow spacing] ...and the reader still reads 14 and 18 and names the rest')
  rm(tmp)
}
{
  // control: an ordinary array line is rewritten exactly as before
  const tmp = mktmp('allow-spacing-plain')
  await start(tmp)
  await allow(tmp, { axis: 'spacing', valueArg: '14', why: 'x' })
  edit(tmp, (t) => t.replace(/^ {2}spacingScale: \[14\]/m, '  spacingScale: [14, 6]   # mine'))
  const r = await allow(tmp, { axis: 'spacing', valueArg: '10', why: 'y' })
  expect(lineOf(read(tmp), 'spacingScale:') === '  spacingScale: [6, 10, 14]   # mine' && !/note: scales\.spacingScale/.test(r.ret.message), `[allow spacing] control: numbers only — sorted, comment kept, no re-spelling note (got ${JSON.stringify(lineOf(read(tmp), 'spacingScale:'))})`)
  rm(tmp)
}
{
  // the line the parser reads is the one updated, wherever its brackets are on it
  const tmp = mktmp('allow-spacing-shape')
  await start(tmp)
  edit(tmp, (t) => t.replace(/^( {2}spacing: .*)$/m, '$1\n  spacingScale: pre [14, 6] post'))
  const r = await allow(tmp, { axis: 'spacing', valueArg: '18', why: 'x' })
  const arrays = read(tmp).split('\n').filter((l) => /^ {2}spacingScale:/.test(l))
  expect(r.ret.code === 0 && arrays.length === 1 && arrays[0] === '  spacingScale: pre [6, 14, 18] post' && JSON.stringify(parseIdentityText(read(tmp)).spacingScale) === '[6,14,18]', `[allow spacing] \`spacingScale: pre [14, 6] post\`: that line is updated, no second line is written, and 18 is read (got ${JSON.stringify(arrays)})`)
  // a spacingScale line the parser does not read: refused, by name, nothing written
  edit(tmp, (t) => t.replace(/^ {2}spacingScale: .*$/m, '  spacingScale: 14, 6'))
  const before = read(tmp)
  const r2 = await allow(tmp, { axis: 'spacing', valueArg: '20', why: 'x' })
  expect(r2.ret.code === 1 && read(tmp) === before && r2.ret.message.includes(`line ${lineNoOf(before, 'spacingScale:')}, "  spacingScale: 14, 6", is a \`spacingScale:\` line dna does not read`) && /Nothing written/.test(r2.ret.message), `[allow spacing] an unread \`spacingScale:\` line is refused by name, nothing written (got ${JSON.stringify(r2.ret.message)})`)
  // ...and so is one indented by a tab or by more than two spaces (never a second line)
  for (const [name, indent] of [['four spaces', '    '], ['a tab', '\t']]) {
    edit(tmp, (t) => t.replace(/^[ \t]+spacingScale: .*$/m, `${indent}spacingScale: [14, 6]`))
    const was = read(tmp)
    const rr = await allow(tmp, { axis: 'spacing', valueArg: '20', why: 'x' })
    expect(rr.ret.code === 1 && read(tmp) === was && rr.ret.message.includes(`line ${lineNoOf(was, 'spacingScale:')}, ${JSON.stringify(`${indent}spacingScale: [14, 6]`)}, is a \`spacingScale:\` line dna does not read`), `[allow spacing] a \`spacingScale:\` line indented by ${name} is refused by line number, the file byte-identical (got ${JSON.stringify(rr.ret.message)})`)
  }
  // numbers re-spelled as dna reads them, and duplicates removed, are said
  edit(tmp, (t) => t.replace(/^[ \t]+spacingScale: .*$/m, '  spacingScale: [12px, 1e1, 08, 8, 14]'))
  const r3 = await allow(tmp, { axis: 'spacing', valueArg: '22', why: 'x' })
  expect(lineOf(read(tmp), 'spacingScale:') === '  spacingScale: [8, 10, 12, 14, 22]' && r3.ret.message.includes(`note: scales.spacingScale on line ${lineNoOf(read(tmp), 'spacingScale:')} is written as dna reads it — re-spelled "12px" → 12, "1e1" → 10, "08" → 8; duplicate removed: "8"`), `[allow spacing] re-spelled numbers and a removed duplicate are named in the output (got ${JSON.stringify(r3.ret.message)})`)
  rm(tmp)
}

// ---------------------------------------------------------------------------
// 7. `dna check` and `dna doctor` name unread identity text.
// ---------------------------------------------------------------------------
{
  const tmp = mktmp('unread')
  await start(tmp)
  edit(tmp, (t) => t.replace(/^( {2}ink: \{[^}]*) \}/m, '$1, owner: "sam" }') + 'owners:\n  - sam\n')
  const id = parseIdentityText(read(tmp))
  const at = (s) => lineNoOf(read(tmp), s)
  const want = [{ line: at('ink:'), rule: 'palette.ink', kind: 'unknown-field', text: 'owner: "sam"' }, { line: at('owners:'), kind: 'unread-line', text: 'owners:' }, { line: at('- sam'), kind: 'unread-line', text: '- sam' }]
  expect(JSON.stringify(unreadIdentityText(id)) === JSON.stringify(want), `[unread] unreadIdentityText lists each piece with line, rule, kind and text (got ${JSON.stringify(unreadIdentityText(id))})`)
  const c = await capture(() => runLint({ root: tmp, audit: true }))
  expect(c.ret.code === 0 && c.out.includes(`⚠ identity: 3 pieces of text in .dna/identity.yaml dna does not read (the first on line ${at('ink:')}) — it affects nothing here and \`dna start --force\` does not write it back; \`dna doctor\` lists them`) && JSON.stringify(c.ret.identityUnreadText) === JSON.stringify(want),
    `[unread] dna check prints one line pointing at doctor, exit unchanged, and carries the list (got:\n${c.out})`)
  const d = await capture(() => runDoctor({ root: tmp }))
  const idCheck = (d.ret.checks ?? d.ret).find?.((x) => x.id === 'identity')
  expect(idCheck?.status === 'warn' && idCheck.detail === `present, but 3 pieces of text dna does not read — line ${at('ink:')} (palette.ink): a field dna does not carry: "owner: "sam""; line ${at('owners:')}: a line dna does not read: "owners:"; line ${at('- sam')}: a line dna does not read: "- sam"` && JSON.stringify(idCheck.unreadText) === JSON.stringify(want) && /move each such piece of text/.test(idCheck.fix),
    `[unread] dna doctor names each piece with its line and text, warn, and carries the list (got ${JSON.stringify(idCheck)})`)
  // the MCP tools carry the same lists
  const cs = fakeServer()
  checkToolGroup.register(cs, async () => ({ root: tmp }))
  const checkPayload = mcpPayload(await cs.tools.dna_check({ audit: true, cwd: tmp }))
  expect(JSON.stringify(checkPayload.identityUnreadText) === JSON.stringify(want), `[unread] the MCP dna_check payload carries identityUnreadText (got ${JSON.stringify(checkPayload.identityUnreadText)})`)
  const ds = fakeServer()
  doctorToolGroup.register(ds, async () => ({ root: tmp }))
  const doctorPayload = mcpPayload(await ds.tools.dna_doctor({ cwd: tmp }))
  expect(JSON.stringify(doctorPayload.checks.find((x) => x.id === 'identity')?.unreadText) === JSON.stringify(want), '[unread] ...and dna_doctor\'s identity check carries unreadText')
  // more than 8: capped, with the count and where the rest is
  edit(tmp, (t) => t + Array.from({ length: 9 }, (_, i) => `extra${i}: x`).join('\n') + '\n')
  const d2 = await capture(() => runDoctor({ root: tmp }))
  const c2 = (d2.ret.checks ?? d2.ret).find?.((x) => x.id === 'identity')
  expect(/present, but 12 pieces of text dna does not read — /.test(c2.detail) && c2.detail.split('; ').filter((p) => /^line \d+|^present/.test(p)).length === 8 && c2.detail.endsWith('; … and 4 more (`--json` names all 12)') && c2.unreadText.length === 12, `[unread] doctor caps the list at 8 with "… and N more" (got ${JSON.stringify(c2.detail)})`)
  rm(tmp)
}
{
  // not double-reported: a value with no px (named by #291) and a line under `pairs:`
  // (named by the contrast check) are not in this list
  const tmp = mktmp('unread-not-twice')
  await start(tmp)
  edit(tmp, (t) => t.replace(/^( {2}radius:.*)$/m, '$1\n    round: { value: "50%", from: human, at: 2026-01-01 }') + 'pairs:\n  - { fg: ink, bg: paper, use: body }\njunk line\n')
  const id = parseIdentityText(read(tmp))
  expect(id.unreadValues.length === 1 && id.pairsUnread.length === 1 && unreadIdentityText(id).length === 0, `[unread] a value with no px and an unread line under \`pairs:\` are reported where they already are, not again (got ${JSON.stringify(unreadIdentityText(id))})`)
  rm(tmp)
}

// ---------------------------------------------------------------------------
// 9. Issue #322 — the leftovers: a CR-only file, the preview's file form, a column-0
//    `spacingScale:` line, `spacingScale:` inside `intent:` prose, invisible characters.
// ---------------------------------------------------------------------------
{
  // 9.1 a CR-only (classic Mac) identity is read line by line, and kept CR-only
  const s = splitEol('a\rb\r')
  expect(s.text === 'a\nb\n' && s.eol === '\r' && s.mixed === 0 && withEol(s.text, s) === 'a\rb\r', `[cr] splitEol: a CR-only text is read as LF and written back CR-only (got ${JSON.stringify(s)})`)
  const tmp = mktmp('cr-only')
  await start(tmp)
  const lf = read(tmp)
  write(tmp, lf.replace(/\n/g, '\r'))
  const cr = read(tmp)
  expect(JSON.stringify(parseIdentityText(cr)) === JSON.stringify(parseIdentityText(lf)), '[cr] parseIdentityText reads a CR-only identity exactly as the LF one')
  const out = await force(tmp)
  expect(EXACT.test(out) && !/not carried forward|line ending|\r|from none/.test(out) && read(tmp) === cr, `[cr] --force over an unchanged CR-only identity: "identity unchanged", nothing dropped, and the file byte-identical, still CR-only (got:\n${JSON.stringify(out)})`)
  const c = await capture(() => runLint({ root: tmp, audit: true }))
  write(tmp, lf)
  const cLf = await capture(() => runLint({ root: tmp, audit: true }))
  write(tmp, cr)
  expect(c.ret.code === cLf.ret.code && c.ret.code === 0 && !('identityUnreadText' in c.ret), `[cr] dna check reads a CR-only identity as it reads the LF one (got exit ${c.ret.code} vs ${cLf.ret.code}:\n${c.out})`)
  const r = await allow(tmp, { axis: 'type', valueArg: '18', why: 'a heading size' })
  expect(r.ret.code === 0 && /step-18: \{ value: "18"/.test(read(tmp)) && !read(tmp).includes('\n') && !/line ending/.test(r.ret.message), `[cr] dna allow on a CR-only identity writes its entry and keeps every line CR-only, with nothing to say about it (got ${JSON.stringify(r.ret.message.split('\n')[0])})`)
  rm(tmp)
}
{
  // 9.2 dna_start_preview: the content exactly as --force writes it, and the file form stated
  const { startToolGroup } = await import('../mcp/tools/start-tools.mjs')
  const ss = fakeServer()
  for (const [name, frame, form] of [
    ['CRLF', (t) => t.replace(/\n/g, '\r\n'), { eol: '\r\n', bom: false, finalNewline: true }],
    ['BOM + LF', (t) => '﻿' + t, { eol: '\n', bom: true, finalNewline: true }],
    ['no final newline', (t) => t.replace(/\n$/, ''), { eol: '\n', bom: false, finalNewline: false }],
    ['CR-only', (t) => t.replace(/\n/g, '\r'), { eol: '\r', bom: false, finalNewline: true }],
    ['BOM + CRLF + no final newline', (t) => '﻿' + t.replace(/\n$/, '').replace(/\n/g, '\r\n'), { eol: '\r\n', bom: true, finalNewline: false }],
    ['mixed CRLF and LF', (t) => t.replace(/\n/g, '\r\n').replace(/\r\n/, '\n'), { eol: '\n', bom: false, finalNewline: true }],
  ]) {
    const tmp = mktmp('preview-form')
    startToolGroup.register(ss, async () => ({ root: tmp }))
    await start(tmp)
    write(tmp, frame(read(tmp)))
    const n = (read(tmp).match(/\r\n/g) || []).length
    const p = mcpPayload(await ss.tools.dna_start_preview({ force: true, cwd: tmp }))
    await force(tmp)
    expect(p.identityContent === read(tmp) && JSON.stringify(p.fileForm) === JSON.stringify(form), `[preview] ${name}: identityContent is byte for byte what --force writes, and fileForm states ${JSON.stringify(form)} (got ${JSON.stringify(p.fileForm)}, content equal: ${p.identityContent === read(tmp)})`)
    expect(name.startsWith('mixed') ? p.eolNormalised === n : !('eolNormalised' in p), `[preview] ${name}: eolNormalised ${name.startsWith('mixed') ? `counts the ${n} CRLF endings written as LF` : 'is absent'} (got ${p.eolNormalised})`)
    rm(tmp)
  }
  // no identity on disk: the form `dna start` writes
  const tmp = mktmp('preview-new')
  startToolGroup.register(ss, async () => ({ root: tmp }))
  const p = mcpPayload(await ss.tools.dna_start_preview({ cwd: tmp }))
  expect(JSON.stringify(p.fileForm) === JSON.stringify({ eol: '\n', bom: false, finalNewline: true }) && !p.identityContent.includes('\r'), `[preview] no identity on disk: fileForm is LF, no BOM, a final newline (got ${JSON.stringify(p.fileForm)})`)
  rm(tmp)
}
{
  // 9.3 a column-0 `spacingScale:` line is refused by name; never a second line
  const tmp = mktmp('allow-spacing-col0')
  await start(tmp)
  write(tmp, read(tmp).split('\n').filter((l) => !/^ {2}spacingScale:/.test(l)).join('\n') + 'spacingScale: [14, 6]\n')
  const before = read(tmp)
  const r = await allow(tmp, { axis: 'spacing', valueArg: '18', why: 'x' })
  expect(r.ret.code === 1 && read(tmp) === before && r.ret.message.includes(`line ${lineNoOf(before, 'spacingScale:')}, "spacingScale: [14, 6]", is a \`spacingScale:\` line dna does not read — write it directly under \`scales:\``) && /Nothing written/.test(r.ret.message), `[allow spacing] a column-0 \`spacingScale:\` line is refused by line number, the file byte-identical (got ${JSON.stringify(r.ret.message)})`)
  rm(tmp)
}
{
  // 9.4 `spacingScale:` inside `intent:` prose is the human's text, never a setting
  const tmp = mktmp('allow-spacing-intent')
  await start(tmp)
  const prose = 'intent:\n  - we used to write\n  spacingScale: [4, 8]\n  - under scales, by hand'
  write(tmp, read(tmp).split('\n').filter((l) => !/^ {2}spacingScale:/.test(l)).join('\n').replace(/^intent:.*$/m, prose))
  expect(parseIdentityText(read(tmp)).intentLines.includes('  spacingScale: [4, 8]'), '[allow spacing] fixture: the parser holds the line as intent text')
  const r = await allow(tmp, { axis: 'spacing', valueArg: '18', why: 'x' })
  const after = read(tmp)
  expect(r.ret.code === 0 && after.includes(prose) && /^ {2}spacingScale: \[18\]$/m.test(after) && JSON.stringify(parseIdentityText(after).spacingScale) === '[18]', `[allow spacing] a \`spacingScale:\` line in \`intent:\` prose does not refuse: 18 is adopted under \`scales:\` and the prose is untouched (got ${JSON.stringify(r.ret.message.split('\n')[0])})`)
  rm(tmp)
}
{
  // ...and the same for the other block the parser keeps as written, `pairs:`
  const tmp = mktmp('allow-spacing-pairs')
  await start(tmp)
  const block = 'pairs:\n  - { fg: ink, bg: paper, use: body }\n  spacingScale: [4, 8]\n'
  write(tmp, read(tmp).split('\n').filter((l) => !/^ {2}spacingScale:/.test(l)).join('\n') + block)
  expect(parseIdentityText(read(tmp)).pairsLines.includes('  spacingScale: [4, 8]'), '[allow spacing] fixture: the parser holds the line as `pairs:` text')
  const r = await allow(tmp, { axis: 'spacing', valueArg: '18', why: 'x' })
  expect(r.ret.code === 0 && read(tmp).endsWith(block) && JSON.stringify(parseIdentityText(read(tmp)).spacingScale) === '[18]', `[allow spacing] a \`spacingScale:\` line under \`pairs:\` does not refuse either (got ${JSON.stringify(r.ret.message.split('\n')[0])})`)
  rm(tmp)
}
{
  // 9.5 invisible characters in quoted identity text are printed escaped; stored text unchanged
  const INVISIBLE = [['a BOM', '﻿', '\\ufeff'], ['a zero-width space', '​', '\\u200b'], ['a zero-width non-joiner', '‌', '\\u200c'], ['a zero-width joiner', '‍', '\\u200d'], ['a word joiner', '⁠', '\\u2060'], ['a right-to-left override', '‮', '\\u202e'], ['a left-to-right mark', '‎', '\\u200e'], ['a soft hyphen', '­', '\\u00ad'], ['an astral format character', '\u{E0001}', '\\udb40\\udc01']]
  for (const [name, ch, esc] of INVISIBLE) {
    const tmp = mktmp('invisible')
    await start(tmp)
    write(tmp, `# my ${ch}note\n` + read(tmp) + `junk: a${ch}b\n`)
    const disk = read(tmp)
    const out = await force(tmp)
    expect(out.includes(`comment line above the first section not carried forward: "# my ${esc}note"`) && out.includes(`a line dna does not read: "junk: a${esc}b"`) && !out.includes(ch), `[invisible] --force: ${name} in a quoted comment and unread line is printed ${esc} (got:\n${out.split('\n').filter((l) => /note"|junk/.test(l)).join('\n')})`)
    write(tmp, disk)
    const c = await capture(() => runLint({ root: tmp, audit: true }))
    const d = await capture(() => runDoctor({ root: tmp }))
    const detail = (d.ret.checks ?? d.ret).find?.((x) => x.id === 'identity')?.detail ?? ''
    expect(detail.includes(`a line dna does not read: "junk: a${esc}b"`) && !detail.includes(ch) && !c.out.includes(ch), `[invisible] dna doctor names it escaped, dna check prints it nowhere raw (got ${JSON.stringify(detail)})`)
    expect(read(tmp) === disk && c.ret.identityUnreadText?.some((u) => u.text === `junk: a${ch}b`), '[invisible] ...the file and the data (`identityUnreadText`) keep the character itself')
    rm(tmp)
  }
  // a reason holding one: printed escaped in the diff, written as the writer always wrote it
  const lines = formatIdentityDiff({ changed: true, axes: { palette: { added: [], removed: [], valueChanged: [], valueReformatted: [], provenanceChanged: [], annotationChanged: [{ line: 3, name: 'brand', kind: 'reason', from: 'a​b', to: 'ab' }] } } })
  expect(lines.includes('      ~ brand: reason "a\\u200bb" → "ab" — line 3 on disk'), `[invisible] a reason holding a zero-width space is printed escaped in the diff (got ${JSON.stringify(lines)})`)
  expect(quoteValue('a​b') === '"a​b"' && unquoteValue(quoteValue('a​b')) === 'a​b', '[invisible] ...and stored as it always was (the writer does not change)')
  expect(formatUnexplained([{ line: 2, before: 'x﻿y', after: null }])[0] === '      line 2 on disk: "x\\ufeffy" → not in the rewritten file', '[invisible] the last-resort lines escape it too')
  expect(formatUnexplained([{ line: null, before: null, after: 'x​y', afterLine: 7 }])[0] === '      + line 7 of the rewritten file is new: "x\\u200by"', '[invisible] ...on the "of the rewritten file is new" branch too')
}
{
  // 9.6 identity text printed UNQUOTED in the --force diff (names, values, provenance): the
  // invisible character escaped, no quotes added — ordinary text prints as it always did
  const Z = '​', E = '\\u200b'
  const axes = (d) => ({ changed: true, axes: { palette: { added: [], removed: [], valueChanged: [], valueReformatted: [], provenanceChanged: [], annotationChanged: [], ...d } } })
  const row = (d) => formatIdentityDiff(axes(d)).slice(2).join('\n')
  for (const [name, d, want] of [
    ['an added entry', { added: [{ name: `re${Z}d`, value: `#f${Z}00`, provenance: `from: c${Z}ode` }] }, `      + re${E}d: #f${E}00   (from: c${E}ode)`],
    ['a removed entry', { removed: [{ name: `radius-z${Z}`, value: `9${Z}`, provenance: 'from: code', foldedInto: `spacing-${Z}9`, line: 4 }] }, `      - radius-z${E}: 9${E}   (from: code)  — folded into spacing-${E}9 (spacing is observed by magnitude) — line 4 on disk`],
    ['a value change', { valueChanged: [{ name: `r${Z}ed`, from: `#ff0000${Z}`, to: '#ff0000' }] }, `      ~ r${E}ed: value #ff0000${E} → #ff0000`],
    ['a reformatted value', { valueReformatted: [{ name: `r${Z}ed`, from: `#FF0000${Z}`, to: '#ff0000' }] }, `      ~ r${E}ed: value reformatted (equivalent): #FF0000${E} → #ff0000   — renders the same, \`at\` and provenance kept`],
    ['a provenance change', { provenanceChanged: [{ name: `r${Z}ed`, from: `from: fig${Z}ma`, to: 'from: code' }] }, `      ~ r${E}ed: from: fig${E}ma → from: code`],
    ['an annotation change', { annotationChanged: [{ name: `r${Z}ed`, kind: 'reason', from: 'a', to: 'b', line: 3 }] }, `      ~ r${E}ed: reason "a" → "b" — line 3 on disk`],
  ]) expect(row(d) === want, `[invisible] --force diff, ${name}: unquoted text escaped, nothing else changed (got ${JSON.stringify(row(d))})`)
  expect(row({ valueChanged: [{ name: 'red', from: '#ff0001', to: '#ff0000' }] }) === '      ~ red: value #ff0001 → #ff0000', '[invisible] ...and a row without one is printed as before')
  const tail = formatIdentityDiff({ changed: true, axes: {}, duplicateKeysRepaired: [{ rule: `palette.r${Z}ed`, occurrences: [{ line: 3, value: '#ff0000' }, { line: 4, value: `4${Z}` }, { line: 5, value: `5${Z}`, heldBy: `palette.b${Z}lue` }] }] }).join('\n')
  expect(tail.includes(`! palette.r${E}ed: duplicate key repaired`) && tail.endsWith(`— 4${E} is not in the rewritten file (re-add it by hand if you want it); 5${E} is held by palette.b${E}lue`) && !tail.includes(Z), `[invisible] the duplicate-key line's unquoted tail escapes it too (got ${JSON.stringify(tail)})`)
  // end to end: a ZWSP inside a `from: code` palette value
  const tmp = mktmp('invisible-value')
  await start(tmp)
  edit(tmp, (t) => t.replace(/^( {2}ink: \{ value: "#111111)"/m, `$1${Z}"`))
  const out = await force(tmp)
  expect(out.includes(`~ ink: value #111111${E} → #111111`) && !out.includes(Z), `[invisible] --force over a palette value holding a ZWSP prints the change escaped (got:\n${out.split('\n').filter((l) => /ink/.test(l)).join('\n')})`)
  rm(tmp)
}
{
  // 9.7 the rule key in an unread-text line, and the values `dna check` quotes
  const Z = '​', E = '\\u200b'
  const tmp = mktmp('invisible-check')
  await start(tmp)
  edit(tmp, (t) => t
    .replace(/^( {2}paper: \{[^}]*) \}/m, `$1 }\n  pa${Z}per: { value: "#ffffff", from: code, at: 2026-01-01, owner: "x" }\n  ink: { value: "#11${Z}1111", from: code, at: 2026-01-01 }`)
    .replace(/^( {2}radius:.*)$/m, `$1\n    round: { value: "5${Z}0%", from: human, at: 2026-01-01 }`))
  const c = await capture(() => runLint({ root: tmp, audit: true }))
  const dup = c.out.split('\n').find((l) => /duplicate identity key palette\.ink/.test(l)) ?? ''
  const val = c.out.split('\n').find((l) => /identity value scales\.radius\.round/.test(l)) ?? ''
  expect(dup.includes(`"#11${E}1111" (line`) && !dup.includes(Z), `[invisible] dna check: a duplicated key's value is quoted escaped (describeDuplicateKey) (got ${JSON.stringify(dup)})`)
  expect(val.includes(`"5${E}0%" (line`) && !val.includes(Z), `[invisible] dna check: a value not read as px is quoted escaped (describeUnreadValue) (got ${JSON.stringify(val)})`)
  const d = await capture(() => runDoctor({ root: tmp }))
  const detail = (d.ret.checks ?? d.ret).find?.((x) => x.id === 'identity')?.detail ?? ''
  expect(!c.out.includes(Z) && !detail.includes(Z), `[invisible] nothing dna check or dna doctor prints holds the raw character (got ${JSON.stringify(detail)})`)
  const unread = unreadIdentityText(parseIdentityText(read(tmp))).find((u) => u.kind === 'unknown-field')
  expect(unread && formatDropped([unread])[1].includes(`(palette.pa${E}per): a field dna does not carry`), `[invisible] the rule key of an unread piece is escaped (got ${JSON.stringify(unread && formatDropped([unread])[1])})`)
  rm(tmp)
}
{
  // 9.8 dna allow: the in-place note and the refusal quote escape it too
  const Z = '​', E = '\\u200b'
  const tmp = mktmp('invisible-allow')
  await start(tmp)
  edit(tmp, (t) => t.replace(/^( {4}radius-4: \{ value: "4", from: code, at: [\d-]+)/m, `$1, reason: "a${Z}b"`))
  const r = await allow(tmp, { axis: 'radius', valueArg: '4', as: 'radius-4', why: 'cards' })
  expect(r.ret.code === 0 && r.ret.message.includes(`reason: "a${E}b" } replaced by this adoption`) && !r.ret.message.includes(Z), `[invisible] dna allow's in-place note quotes the replaced reason escaped (got ${JSON.stringify(r.ret.message.split('\n').find((l) => /replaced by/.test(l)))})`)
  edit(tmp, (t) => t.split('\n').filter((l) => !/^ {2}spacingScale:/.test(l)).join('\n').replace(/^( {2}spacing: .*)$/m, `$1\n  spacingScale: 1${Z}4`))
  const before = read(tmp)
  const r2 = await allow(tmp, { axis: 'spacing', valueArg: '20', why: 'x' })
  expect(r2.ret.code === 1 && read(tmp) === before && r2.ret.message.includes(`"  spacingScale: 1${E}4", is a \`spacingScale:\` line dna does not read`) && !r2.ret.message.includes(Z), `[invisible] dna allow spacing's refusal quotes the line escaped (got ${JSON.stringify(r2.ret.message)})`)
  rm(tmp)
}
{
  // 9.10 the --force warning that names entries carried forward (theme config not loaded)
  const Z = '​', E = '\\u200b'
  const tmp = mktmp('invisible-carried', ':root { --ink: #111111; }\n.a { color: var(--ink); }\n')
  fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), JSON.stringify({ engine: 'old', includePaths: ['styles'], tokenSources: ['styles/**/*.css', 'tailwind.config.*'] }))
  fs.writeFileSync(path.join(tmp, 'tailwind.config.mjs'), "export default { theme: { extend: { fontSize: { body: '16px' } } } }\n")
  await start(tmp)
  edit(tmp, (t) => t.replace(/^( {4})body:/m, `$1bo${Z}dy:`))
  fs.writeFileSync(path.join(tmp, 'tailwind.config.mjs'), "import plugin from 'not-installed-plugin-322'\nexport default {}\n")
  // (the CLI, so the rewritten config is imported fresh — an in-process import is cached)
  const { spawnSync } = await import('node:child_process')
  const out = spawnSync(process.execPath, [path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'dna.mjs'), 'start', '--force'], { cwd: tmp, encoding: 'utf8' }).stdout
  const line = out.split('\n').find((l) => /carried forward, not re-verified:/.test(l)) ?? ''
  expect(line.includes(`(bo${E}dy)`) && !line.includes(Z), `[invisible] the carried-forward warning names the entry escaped (got ${JSON.stringify(line.slice(0, 120))})`)
  rm(tmp)
}
// 9.11 The sweep (#322 review round 2): an identity in which every entry name on every axis,
// a value, every reason and every comment holds a format character; every command run
// through the CLI. No line any of them prints holds the raw character; the stored text is
// unchanged. Run once with a zero-width space and once with a bidi control.
for (const [label, Z, E] of [['a zero-width space', '​', '\\u200b'], ['a right-to-left override', '‮', '\\u202e']]) {
  const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'dna.mjs')
  const { spawnSync } = await import('node:child_process')
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dna-322-sweep-')))
  const put = (f, t) => { fs.mkdirSync(path.dirname(path.join(tmp, f)), { recursive: true }); fs.writeFileSync(path.join(tmp, f), t) }
  const THEME = "export default { theme: { extend: { fontSize: { body: '16px', lead: '20px' }, spacing: { gutter: '12px' }, colors: { brand: '#123456' } } } }\n"
  const CSS = ':root { --ink: #111111; --paper: #ffffff; --gap: 8px; }\n.a { color: var(--ink); background: #ffffff; font-size: 16px; padding: 8px; border-radius: 4px; font-family: Inter, sans-serif; }\n.b { color: #222222; font-size: 13px; padding: 10px; border-radius: 6px; }\n.c { color: #222222; font-size: 20px; margin: 12px; }\n'
  put('tailwind.config.mjs', THEME)
  put('ds-lint.config.json', JSON.stringify({ engine: 'old', includePaths: ['styles'], tokenSources: ['styles/**/*.css', 'tailwind.config.*'] }))
  put('styles/a.css', CSS)
  // arbitrary classes, so `dna check` has findings that name identity tokens
  put('styles/c.tsx', 'export const C = () => <div className="p-[14px] text-[18px] rounded-[9px] bg-[#abcdef] text-[#111111]" />\n')
  const outs = []
  const dna = (...args) => { const r = spawnSync(process.execPath, [BIN, ...args], { cwd: tmp, encoding: 'utf8' }); const o = { args: args.join(' '), out: (r.stdout || '') + (r.stderr || '') }; outs.push(o); return o }
  const idText = () => fs.readFileSync(path.join(tmp, '.dna', 'identity.yaml'), 'utf8')
  const setId = (t) => fs.writeFileSync(path.join(tmp, '.dna', 'identity.yaml'), t)
  dna('start')
  // (`display`: an adopted step nothing in source uses, so `--force` with the theme config
  // broken lists it under "notes not re-evaluated")
  for (const a of [['type', '18', '--as', 'heading'], ['type', '30', '--as', 'display'], ['type', '17', '--as', 'near'], ['radius', '9', '--as', 'pill'], ['color', '#abcdef', '--as', 'accent'], ['spacing', '14', '--as', 'gutter14']]) dna('allow', '--everywhere', ...a, '--why', 'r')
  // every entry name gets the character, and every reason and trailing comment
  setId(idText().split('\n').map((l) => {
    const m = l.match(/^( {2}| {4})([^ :#-][^:]*): \{/)
    if (!m) return l
    let out = `${m[1]}${m[2].slice(0, 1)}${Z}${m[2].slice(1)}: {` + l.slice(m[0].length)
    out = out.replace(/reason: "([^"]*)"/, `reason: "$1${Z}x"`)
    return /\s#\s/.test(out) ? out.replace(/(\s#\s)/, `$1h${Z}and · `) : out + `   # h${Z}and`
  }).join('\n').replace(/^(intent:).*$/m, `$1\n  - "in${Z}tent"`).replace(/^( {4}p\S*: \{ value: ")9(")/m, `$19${Z}$2`) + `junk${Z}: x\n  - un${Z}read\npairs:\n  - { fg: i${Z}nk, bg: paper, use: text, min: 2, reason: "r${Z}x" }\n  - { fg: n${Z}one, bg: paper, use: text }\n`)
  const stored = idText()
  const check1 = dna('check', '--audit')
  const doctor1 = dna('doctor')
  for (const v of ['#123456', '#abcdef', '#111111', '18px', '14px', '9px', '16px', 'Inter']) dna('resolve', v)
  expect(idText() === stored, `[sweep] ${label}: check, doctor and resolve leave the file byte-identical`)
  // dna allow over each kind of existing holder: adopted (--as not applied) and extracted (recorded as adopted)
  const allows = [['type', '18'], ['type', '16'], ['radius', '9', '--as', 'x9'], ['radius', '4', '--as', 'r4'], ['color', '#abcdef', '--as', 'y'], ['color', '#111111', '--as', 'z'], ['spacing', '14'], ['spacing', '12'], ['font', 'Inter']].map((a) => dna('allow', '--everywhere', ...a, '--why', 'again'))
  // --force over an edited file and changed source: each kind of diff row
  put('styles/a.css', CSS.replace('.c { color: #222222; font-size: 20px; margin: 12px; }\n', '.c { color: #333333; font-size: 22px; }\n'))
  const force1 = dna('start', '--force', '--all')
  // the theme config fails to load: the carried-forward and not-re-evaluated lines
  put('tailwind.config.mjs', "import plugin from 'not-installed-plugin-322'\n" + THEME)
  setId(idText().split('\n').map((l) => l.replace(/^( {4})(body|lead|heading)(: \{)/, `$1$2${Z}$3`)).join('\n'))
  const force2 = dna('start', '--force')
  dna('check', '--audit'); dna('doctor')
  // the sweep is not vacuous: the surfaces it covers do name the entries
  expect(check1.out.includes(`"h${E}eading" type token`) && doctor1.out.includes(`junk${E}`) && doctor1.out.includes(`n${E}one on paper`) && doctor1.out.includes(`adopted as n${E}ear`), `[sweep] ${label}: dna check names a token and dna doctor an unread line, both escaped (got:\n${check1.out}\n${doctor1.out})`)
  expect(/~ |\+ |- /.test(force1.out) && force2.out.includes('carried forward, not re-verified') && force2.out.includes('notes not re-evaluated'), `[sweep] ${label}: --force printed diff rows, then the carried-forward and not-re-evaluated lines`)
  // the two places review round 2 found
  const notes = force2.out.split('\n').find((l) => /notes not re-evaluated/.test(l)) ?? ''
  expect(notes.includes(`scales.type.d${E}isplay (30px)`), `[sweep] ${label}: the "notes not re-evaluated" line names the adopted entry escaped (got ${JSON.stringify(notes.slice(0, 160))})`)
  const held = allows.map((a) => a.out).join('\n')
  expect(held.includes(`(as "b${E}ody")`) && held.includes(`(as "r${E}adius-4")`) && held.includes(`recorded as "a${E}ccent" in palette`) && held.includes(`fonts.i${E}nter = "Inter"`) && held.includes(`fonts.i${E}nter already held this value`), `[sweep] ${label}: dna allow names each existing holder escaped (got:\n${held})`)
  const raw = outs.flatMap((o) => o.out.split('\n').filter((l) => /\p{Cf}/u.test(l)).map((l) => `[${o.args}] ${JSON.stringify(l)}`))
  expect(raw.length === 0, `[sweep] ${label}: no line printed by start, --force, allow, check, doctor or resolve holds a raw format character (${raw.length} did:\n${raw.slice(0, 12).join('\n')})`)
  const final = idText()
  expect(final.includes(Z) && !final.includes(E), `[sweep] ${label}: the file still holds the character itself, never its escape`)
  // --json is data: it carries the character itself
  const json = spawnSync(process.execPath, [BIN, 'doctor', '--json'], { cwd: tmp, encoding: 'utf8' }).stdout
  expect(JSON.parse(json).checks.some((c) => JSON.stringify(c).includes(Z) || (c.unreadText ?? []).some((u) => u.text.includes(Z))), `[sweep] ${label}: dna doctor --json keeps the real character`)
  rm(tmp)
}
{
  // 9.12 (#322 review round 3) SOURCE text and printed commands are printed as written: only
  // identity text is escaped. A ZWNJ in a font family (Persian), a ZWJ in a file name.
  const ZWNJ_FAMILY = 'می‌خواهم', ZWJ_DIR = '\u{1F468}‍\u{1F469}‍\u{1F467}'
  const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'dna.mjs')
  const { spawnSync } = await import('node:child_process')
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dna-322-source-')))
  const put = (f, t) => { fs.mkdirSync(path.dirname(path.join(tmp, f)), { recursive: true }); fs.writeFileSync(path.join(tmp, f), t) }
  const dna = (...args) => { const r = spawnSync(process.execPath, [BIN, ...args], { cwd: tmp, encoding: 'utf8' }); return (r.stdout || '') + (r.stderr || '') }
  put('ds-lint.config.json', JSON.stringify({ engine: 'old', includePaths: ['styles'], tokenSources: ['styles/**/*.css'] }))
  put('styles/a.css', ':root { --ink: #111111; }\n.a { color: var(--ink); font-family: Inter, sans-serif; }\n')
  // a token source that does not parse, under a directory whose name holds ZWJs
  put(`styles/${ZWJ_DIR}/broken.css`, '.x { color: #111111; \n')
  const started = dna('start')
  expect(started.includes(`styles/${ZWJ_DIR}/broken.css`), `[source text] dna start names the skipped file by its path as written (got:\n${started})`)
  // the family is not in the identity's fonts block: a finding, with a command to keep it
  put(`styles/${ZWJ_DIR}/fa.css`, `.fa { font-family: "${ZWNJ_FAMILY}", serif; }\n`)
  const checked = dna('check', '--audit')
  const line = checked.split('\n').find((l) => /font-family-allowlist/.test(l)) ?? ''
  const want = `  warn   font-family-allowlist styles/${ZWJ_DIR}/fa.css:1  font-family: "${ZWNJ_FAMILY}", serif → "${ZWNJ_FAMILY}" is not one of your font families; to keep it: dna allow font "${ZWNJ_FAMILY}" --why "…"`
  expect(line === want, `[source text] dna check prints the path, the source value and the command exactly as written (got ${JSON.stringify(line)})`)
  // run the printed command as a shell would pass it: the double-quoted words taken literally
  const cmd = line.slice(line.indexOf('dna allow ')).replace('"…"', '"the Persian face"')
  const argv = [...cmd.slice(4).matchAll(/"([^"]*)"|(\S+)/g)].map((m) => m[1] ?? m[2])
  const allowed = dna(...argv)
  const after = dna('check', '--audit')
  expect(/adopted/.test(allowed) && !after.includes('font-family-allowlist') && parseIdentityText(read(tmp)).fonts && Object.values(parseIdentityText(read(tmp)).fonts).some((e) => e.value === ZWNJ_FAMILY), `[source text] pasting the printed \`dna allow font\` command adopts that family and clears the finding (got:\n${allowed}\n${after})`)
  rm(tmp)
}
{
  // 9.13 identity names in the rule messages and the doctor rows the sweep does not reach:
  // escaped where printed, the finding's `value` (data) untouched
  const Z = '​', E = '\\u200b'
  // #536 — a declaration made here is unbound: the public checkDecl binds it (core/index.mjs `checkDecl`)
  const { checkDecl } = await import('../core/index.mjs')
  const { SHOWN_VALUE } = await import('../core/rules.mjs')
  const { formatDoctor } = await import('../core/doctor.mjs')
  const { colorKey } = await import('../core/model.mjs')
  const builtin = checkDecl({ kind: 'fontSize', isBuiltin: true, px: 14, raw: 'text-sm', file: 'a.tsx', line: 1 }, { fontNameByPx: new Map([[14, `s${Z}m`]]) }, { hasTypeScale: true, typographyAllow: [] }).find((f) => f.rule === 'builtin-type-size')
  expect(builtin?.[SHOWN_VALUE]?.includes(`the "s${E}m" type token`) && builtin.value.includes(`the "s${Z}m" type token`), `[invisible] builtin-type-size names the type token escaped when printed, raw in its value (got ${JSON.stringify(builtin)})`)
  const semantic = checkDecl({ kind: 'ref', token: 'p', raw: 'var(--p)', file: 'a.css', line: 1 }, { primitives: new Set(['p']), semanticByValue: new Map([[colorKey('#111111'), `s${Z}em`]]), paletteResolvesKey: new Map([['p', colorKey('#111111')]]) }, { typographyAllow: [] }).find((f) => f.rule === 'prefer-semantic')
  expect(semantic?.[SHOWN_VALUE] === `var(--p) → use s${E}em` && semantic.value === `var(--p) → use s${Z}em`, `[invisible] prefer-semantic names the semantic token escaped when printed (got ${JSON.stringify(semantic)})`)
  const doc = formatDoctor({ summary: { ok: 0, warn: 3, missing: 0, unknown: 0 }, checks: [
    { id: 'identity-health', status: 'warn', identityHealth: { thresholds: { minTextSize: 12 }, acknowledged: [], overridden: [], alphaSkipped: 0, problems: [], notes: [
      { kind: 'font-families', id: 'font-families:x', families: [{ family: `F${Z}x`, names: [`n${Z}m`] }], maxFontFamilies: 3 },
      { kind: 'alpha-cluster', id: 'alpha:x', color: `#00${Z}0`, tooMany: true, maxAlphaLevels: 3, near: [], alphaGap: 0.02, levels: [{ alpha: 0.1, names: [`l${Z}v`] }], notCounted: [] },
    ] } },
    { id: 'contrast', status: 'warn', contrast: { counts: { total: 1, pass: 0, fail: 1, 'not-checked': 0 }, problems: [`"pairs" entry 2 (${JSON.stringify(`x${Z}y`)}) is not a { … } mapping`], pairs: [{ status: 'fail', fg: 'a', bg: 'b', use: 'text', fgValue: `#1${Z}11111`, bgValue: '#ffffff', ratio: 1.2, min: 2, standard: 4.5, reason: `r${Z}s` }] } },
    { id: 'token-scopes', status: 'warn', detail: 'stale', tokenScopesStale: [{ name: 'ink', recorded: `#1${Z}11111`, recordedContext: ':root', context: '.app', now: '#222222' }] },
  ] })
  for (const [what, text] of [['a font family and its entry names', `F${E}x (n${E}m)`], ['an alpha level\'s names', `0.1 (l${E}v)`], ['an alpha cluster\'s colour', `#00${E}0 has`], ['a failing pair\'s values', `#1${E}11111 on #ffffff`], ['a pair\'s reason', `(min set: r${E}s)`], ['a `pairs:` problem', `"x${E}y"`], ['a stale tokenScopes entry\'s recorded value', `records "#1${E}11111" from :root`]])
    expect(doc.includes(text), `[invisible] dna doctor prints ${what} escaped (got:\n${doc})`)
  expect(!/\p{Cf}/u.test(doc), '[invisible] ...and no raw format character anywhere in those rows')
}
{
  // 9.14 dna check's ERROR line, a duplicated key's rule, and dna allow's remaining messages
  const Z = '​', E = '\\u200b'
  const tmp = mktmp('invisible-more', ':root { --ink: #111111; --brand: #123456; }\n.a { color: var(--ink); font-family: Inter, sans-serif; padding: 8px; font-size: 16px; border-radius: 4px; }\n')
  fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), JSON.stringify({ engine: 'old', includePaths: ['styles'], tokenSources: ['styles/**/*.css'], rules: { 'prefer-token-class': { severity: 'error' } } }))
  await start(tmp)
  fs.writeFileSync(path.join(tmp, 'styles', 'c.tsx'), 'export const C = () => <div className="text-[#111111]" />\n')
  edit(tmp, (t) => t.replace(/^ {2}ink:/m, `  i${Z}nk:`).replace(/^( {2}i\S*: \{[^}]*\}.*)$/m, `$1\n  pa${Z}per: { value: "#ffffff", from: code, at: 2026-01-01 }\n  pa${Z}per: { value: "#fefefe", from: code, at: 2026-01-01 }`))
  const c = await capture(() => runLint({ root: tmp, audit: true }))
  expect(c.out.includes(`ERROR  prefer-token-class`) && c.out.includes(`use your "i${E}nk" palette token`) && c.out.includes(`duplicate identity key palette.pa${E}per:`) && !c.out.includes(Z), `[invisible] dna check: an ERROR line naming a token, and a duplicated key's rule, escaped (got:\n${c.out})`)
  expect(c.ret.errors.some((f) => f.value.includes(`"i${Z}nk"`)), '[invisible] ...the finding\'s value (data) keeps the real character')
  // an in-place font adoption over an entry with a reason: the `!` line's rule key
  edit(tmp, (t) => t.replace(/^( {2})inter(: \{ value: "Inter", from: code, at: [\d-]+)/m, `$1i${Z}nter$2, reason: "x"`))
  const f = await allow(tmp, { axis: 'font', valueArg: 'Inter', why: 'the text face' })
  expect(f.ret.message.includes(`! fonts.i${E}nter: recorded provenance`) && !f.ret.message.includes(Z), `[invisible] dna allow font: the replaced-provenance line names the entry escaped (got ${JSON.stringify(f.ret.message)})`)
  // a name you typed that holds a different value: the identity's value is quoted escaped
  edit(tmp, (t) => t.replace(/^( {2}brand: \{ value: "#123456)"/m, `$1${Z}"`))
  const col = await allow(tmp, { axis: 'color', valueArg: '#abcdef', as: 'brand', why: 'x' })
  expect(col.ret.code === 1 && col.ret.message.includes(`(#123456${E})`) && !col.ret.message.includes(Z), `[invisible] dna allow color: the different value held by the name is printed escaped (got ${JSON.stringify(col.ret.message)})`)
  edit(tmp, (t) => t.replace(/^(fonts:.*)$/m, `$1\n  serif-x: { value: "Ge${Z}orgia", from: "dna allow", at: 2026-01-01, reason: "x" }`))
  const fo = await allow(tmp, { axis: 'font', valueArg: 'Lora', as: 'serif-x', why: 'x' })
  expect(fo.ret.code === 1 && fo.ret.message.includes(`(Ge${E}orgia)`) && !fo.ret.message.includes(Z), `[invisible] dna allow font: the different value held by the name is printed escaped (got ${JSON.stringify(fo.ret.message)})`)
  await allow(tmp, { axis: 'spacing', valueArg: '14', as: 'gap14', why: 'x' })
  edit(tmp, (t) => t.replace(/^( {4}gap14: \{ value: ")14(")/m, `$11${Z}4$2`))
  const sp = await allow(tmp, { axis: 'spacing', valueArg: '20', as: 'gap14', why: 'x' })
  expect(sp.ret.code === 1 && sp.ret.message.includes(`(1${E}4px)`) && !sp.ret.message.includes(Z), `[invisible] dna allow spacing: the different value held by the name is printed escaped (got ${JSON.stringify(sp.ret.message)})`)
  // the adopted entry holds the px but the array lost it: the holder's name is in the headline
  edit(tmp, (t) => t.replace(/^( {4})gap14: \{ value: "1\S*?4"/m, `$1g${Z}ap14: { value: "14"`).replace(/^( {2}spacingScale: )\[[^\]]*\]/m, '$1[]'))
  const held = await allow(tmp, { axis: 'spacing', valueArg: '14', why: 'x' })
  expect(held.ret.code === 0 && held.ret.message.includes(`recorded as scales.spacingScaleAdopted.g${E}ap14 (immediate`) && !held.ret.message.includes(Z), `[invisible] dna allow spacing: the adopted holder's name in the headline is escaped (got ${JSON.stringify(held.ret.message.split('\n')[0])})`)
  rm(tmp)
}
{
  // 9.15 a declared name an adopted entry shadows: the adopted entry's provenance and value
  // are identity text (escaped); the name and the declared value are source text (as written)
  const Z = '​', E = '\\u200b'
  for (const [label, value] of [['a different value', `#654321${Z}`], ['the same value', '#123456']]) {
    const tmp = mktmp('invisible-shadowed', ':root { --brand: #123456; }\n.a { color: var(--brand); }\n')
    await start(tmp)
    edit(tmp, (t) => t.replace(/^ {2}brand: .*$/m, `  brand: { value: "${value}", from: "des${Z}ign", at: 2026-01-01, reason: "kept" }`))
    const out = await force(tmp)
    const line = out.split('\n').find((l) => /declared name shadowed/.test(l)) ?? ''
    expect(line.includes(`(from: des${E}ign)`) && line.includes('palette.brand') && (value === '#123456' || line.includes(`holding #654321${E}`)) && !line.includes(Z), `[invisible] --force, a shadowed declared name with ${label}: the adopted entry's provenance is escaped, the name as written (got ${JSON.stringify(line)})`)
    rm(tmp)
  }
}
{
  // 9.9 the lines under a SECOND `pairs:` key are pairs text too: no refusal
  const tmp = mktmp('allow-spacing-pairs2')
  await start(tmp)
  const block = 'pairs:\n  - { fg: ink, bg: paper, use: body }\npairs:\n  spacingScale: [4, 8]\n'
  write(tmp, read(tmp).split('\n').filter((l) => !/^ {2}spacingScale:/.test(l)).join('\n') + block)
  expect(parseIdentityText(read(tmp)).pairsRepeated.some((p) => p.text === '  spacingScale: [4, 8]'), '[allow spacing] fixture: the parser records the line under the second `pairs:` key')
  const r = await allow(tmp, { axis: 'spacing', valueArg: '18', why: 'x' })
  expect(r.ret.code === 0 && read(tmp).endsWith(block) && JSON.stringify(parseIdentityText(read(tmp)).spacingScale) === '[18]', `[allow spacing] a \`spacingScale:\` line under a second \`pairs:\` key does not refuse (got ${JSON.stringify(r.ret.message.split('\n')[0])})`)
  rm(tmp)
}

// ---------------------------------------------------------------------------
// 8. Nothing else moves.
// ---------------------------------------------------------------------------
{
  const tmp = mktmp('control')
  await start(tmp)
  await allow(tmp, { axis: 'color', valueArg: '#123456', as: 'brand', why: 'the brand colour' })
  await allow(tmp, { axis: 'spacing', valueArg: '14', why: 'a gutter' })
  await force(tmp)
  const settled = read(tmp)
  expect(EXACT.test(await force(tmp)) && read(tmp) === settled && !settled.includes('\r'), '[control] an LF identity with no such shapes: --force is byte-identical and stays LF')
  const c = await capture(() => runLint({ root: tmp, audit: true }))
  expect(read(tmp) === settled && !('identityUnreadText' in c.ret) && !/⚠ identity:/.test(c.out), '[control] dna check writes nothing to it and names nothing')
  const d = await capture(() => runDoctor({ root: tmp }))
  const idCheck = (d.ret.checks ?? d.ret).find?.((x) => x.id === 'identity')
  expect(!('unreadText' in idCheck) && !/does not read/.test(idCheck.detail), `[control] dna doctor names nothing (got ${JSON.stringify(idCheck)})`)
  rm(tmp)
}

console.log(failures ? `\n✗ identity-round-trip: ${failures} failure(s)\n` : '\n✓ identity-round-trip: all checks passed\n')
process.exit(failures ? 1 : 0)
