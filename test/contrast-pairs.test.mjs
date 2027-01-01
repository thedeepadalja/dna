#!/usr/bin/env node
/**
 * Issue #285 — contrast pairs: a hand-written `pairs:` block in `.dna/identity.yaml`, and
 * the `contrast` check of `dna doctor` that measures each pair against WCAG 2.x AA.
 *
 * Covers: the ratios (#000 on #fff 21; #777 on #fff just under 4.5; #767676 just over);
 * pass / fail / not-checked for each reason (name not in the palette, not a colour, a
 * form dna does not convert, a translucent background); a translucent foreground
 * composited over the background; `min` and the rule that a `min` below the standard
 * needs a `reason`; each malformed shape named, never a crash; no block → no check, in the
 * text and in `--json`; doctor text, `--json`, runDoctor and the MCP tool agreeing; and
 * `dna start --force` carrying the block, with its comments, byte for byte — wherever it
 * sat — while an identity without the block comes out as it did.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { runDoctor, formatDoctor } from '../core/index.mjs'
import { readContrast, contrastRatio, parseConvertible } from '../core/contrast.mjs'
import { parseIdentityText } from '../core/identity.mjs'
import { doctorToolGroup } from '../mcp/tools/doctor-tools.mjs'

const DNA_BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'dna.mjs')
let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
const J = (v) => JSON.stringify(v)
const near = (a, b, eps = 0.005) => Math.abs(a - b) <= eps
console.log('\ncontrast-pairs (issue #285) — a hand-written pairs block, measured by dna doctor')

const tmps = []
const mk = (name) => { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `dna-contrast-${name}-`))); tmps.push(d); return d }
const w = (root, rel, text) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), text) }
const dnaIn = (root) => (args) => {
  const r = spawnSync(process.execPath, [DNA_BIN, ...args], { cwd: root, encoding: 'utf8' })
  return { out: r.stdout, err: r.stderr, code: r.status }
}
const check = async (root) => (await runDoctor({ root })).checks.find((c) => c.id === 'contrast')

const PALETTE = [
  'palette:',
  '  ink: { value: "#000000", from: code, at: 2026-10-10 }',
  '  paper: { value: "#ffffff", from: code, at: 2026-10-10 }',
  '  faint: { value: "#777777", from: code, at: 2026-10-10 }',
  '  quiet: { value: "#767676", from: code, at: 2026-10-10 }',
  '  veil: { value: "rgba(0, 0, 0, 0.5)", from: code, at: 2026-10-10 }',
  '  sheer: { value: "rgba(255, 255, 255, 0.5)", from: code, at: 2026-10-10 }',
  '  tone: { value: "color(rec2020 0.5 0.6 0.7)", from: code, at: 2026-10-10 }',
  '  hslgray: { value: "hsl(0, 0%, 46.67%)", from: code, at: 2026-10-10 }',
  '  hex8: { value: "#00000080", from: code, at: 2026-10-10 }',
  '  stack: { value: "Inter, sans-serif", from: code, at: 2026-10-10 }',
]
const identityWith = (...pairsLines) => [...PALETTE, 'scales:', '  spacing: { value: "4", from: code, at: 2026-10-10 }', ...pairsLines, ''].join('\n')
const read = (...pairsLines) => readContrast(parseIdentityText(identityWith(...pairsLines)))

// ── 1. the maths ─────────────────────────────────────────────────────────────────────
{
  expect(contrastRatio([0, 0, 0], [255, 255, 255]) === 21, '[maths] #000 on #fff is 21')
  expect(contrastRatio([255, 255, 255], [0, 0, 0]) === 21, '[maths] the order of the two colours does not matter')
  const faint = contrastRatio([0x77, 0x77, 0x77], [255, 255, 255]), quiet = contrastRatio([0x76, 0x76, 0x76], [255, 255, 255])
  expect(near(faint, 4.48) && faint < 4.5, `[maths] #777777 on #ffffff is about 4.48 and under 4.5 (got ${faint})`)
  expect(near(quiet, 4.54) && quiet >= 4.5, `[maths] #767676 on #ffffff is about 4.54 and over 4.5 (got ${quiet})`)
  expect(contrastRatio([128, 128, 128], [128, 128, 128]) === 1, '[maths] a colour on itself is 1')
}

// ── 2. pass / fail / not-checked ─────────────────────────────────────────────────────
{
  const r = read(
    'pairs:',
    '  - { fg: ink, bg: paper, use: text }',          // 21 — passes
    '  - { fg: faint, bg: paper, use: text }',        // 4.48 — fails 4.5
    '  - { fg: quiet, bg: paper, use: text }',        // 4.54 — passes
    '  - { fg: faint, bg: paper, use: large-text }',  // passes 3
    '  - { fg: veil, bg: paper, use: ui }',           // composited
    '  - { fg: hslgray, bg: paper, use: text }',      // hsl is converted: #777777
    '  - { fg: hex8, bg: paper, use: ui }',           // 8-digit hex alpha, exactly 128/255
    '  - { fg: ghost, bg: paper, use: text }',        // not in the palette
    '  - { fg: stack, bg: paper, use: text }',        // not a colour
    '  - { fg: tone, bg: paper, use: text }',         // a color() space dna does not convert (#456)
    '  - { fg: ink, bg: sheer, use: text }',          // translucent background
    '  - { fg: tone, bg: ghost, use: text }',         // two reasons
  )
  const by = r.pairs
  expect(r.problems.length === 0 && by.length === 12, `[pairs] twelve pairs, no problem (got ${J(r.problems)})`)
  expect(by[0].status === 'pass' && by[0].ratio === 21 && by[0].min === 4.5 && by[0].fgValue === '#000000' && by[0].bgValue === '#ffffff', '[pass] ink on paper: 21, threshold 4.5, both values carried')
  expect(by[1].status === 'fail' && near(by[1].ratio, 4.48) && by[1].why === null, '[fail] #777777 on white is under 4.5 and fails')
  expect(by[2].status === 'pass' && near(by[2].ratio, 4.54), '[pass] #767676 on white passes')
  expect(by[3].status === 'pass' && by[3].min === 3, '[pass] the same colours pass as large-text (3)')
  // 50% black over white is (127.5, 127.5, 127.5); computed here from the definition
  const lin = (c) => { const v = c / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4 }
  const want = 1.05 / (lin(127.5) + 0.05)
  expect(by[4].composited === true && by[4].ratio === want && near(want, 3.98, 0.01) && by[4].status === 'pass', `[alpha] rgba(0,0,0,.5) over white is composited first: ${want} (got ${by[4].ratio})`)
  expect(by[5].status === 'fail' && near(by[5].ratio, 4.48), '[hsl] hsl() is converted and measured')
  expect(by[6].composited === true && by[6].ratio === 1.05 / (lin(255 - 128) + 0.05) && by[6].status === 'pass', `[alpha] 8-digit hex alpha is read exactly (got ${by[6].ratio})`)
  const nc = (p) => p.status === 'not-checked' && p.ratio === null
  expect(nc(by[7]) && /fg "ghost" is not in the palette/.test(by[7].why), `[not-checked] a name not in the palette (got ${by[7].why})`)
  expect(nc(by[8]) && /stack/.test(by[8].why) && /not a colour/.test(by[8].why) && by[8].fgValue === 'Inter, sans-serif', `[not-checked] a value that is not a colour (got ${by[8].why})`)
  expect(nc(by[9]) && /color\(rec2020 …\) is in a colour space dna does not convert/.test(by[9].why), `[not-checked] a color() space dna does not convert (got ${by[9].why})`)
  expect(nc(by[10]) && /bg "sheer".*translucent/.test(by[10].why) && by[10].composited === false, `[not-checked] a translucent background (got ${by[10].why})`)
  expect(nc(by[11]) && /rec2020/.test(by[11].why) && /bg "ghost"/.test(by[11].why), `[not-checked] both reasons named (got ${by[11].why})`)
  expect(J(r.counts) === J({ total: 12, pass: 5, fail: 2, 'not-checked': 5 }), `[counts] (got ${J(r.counts)})`)
  expect(parseConvertible('color-mix(in oklch, red, blue)').why !== undefined && parseConvertible('var(--x)').why !== undefined && parseConvertible('rgb(from red r g b)').why !== undefined, '[forms] color-mix(), var() and relative colours are never converted')
}

// ── 3. min, reason ───────────────────────────────────────────────────────────────────
{
  const r = read(
    'pairs:',
    '  - { fg: faint, bg: paper, use: text, min: 4.4 }',                                    // 4.48 passes 4.4 — but 4.4 < 4.5 with no reason
    '  - { fg: faint, bg: paper, use: text, min: 4.4, reason: "legal footer, 14px bold" }', // a reason: no problem
    '  - { fg: quiet, bg: paper, use: text, min: 7 }',                                      // raised: fails 7
    '  - { fg: quiet, bg: paper, use: text, min: lots }',                                   // not a number
    '  - { fg: quiet, bg: paper, use: text, min: -1 }',
    '  - { fg: quiet, bg: paper, use: text, min: 0 }',
  )
  expect(r.pairs[0].status === 'pass' && r.pairs[0].min === 4.4 && r.pairs[0].standard === 4.5, '[min] a lower min is applied')
  expect(r.problems.filter((p) => /sets min 4.4/.test(p)).length === 1 && /entry 1 \(faint on paper\) sets min 4.4, below the 4.5 that "text" needs, with no "reason"/.test(r.problems[0]), `[min] ...and named when it has no reason, only then (got ${J(r.problems[0])})`)
  expect(r.pairs[1].reason === 'legal footer, 14px bold', '[min] a reason travels with the pair')
  expect(r.pairs[2].status === 'fail' && r.pairs[2].min === 7, '[min] a higher min is applied and may fail')
  expect([3, 4, 5].every((i) => r.pairs[i].min === 4.5) && r.problems.filter((p) => /which is not a number above 0 — the standard 4.5 is used/.test(p)).length === 3, `[min] "lots", -1 and 0 are named, and the standard is used (got ${J(r.problems.slice(1))})`)
  const q = read('pairs:', '  - { fg: faint, bg: paper, use: ui, min: 2, reason: "decorative divider" }')
  expect(q.problems.length === 0 && q.pairs[0].min === 2 && q.pairs[0].status === 'pass', '[min] min 2 with a reason, on ui (3), is no problem')
}

// ── 4. malformed input never crashes, and is named ───────────────────────────────────
{
  const named = (lines, re, msg, pairs = 0) => {
    let r
    try { r = read(...lines) } catch (e) { expect(false, `${msg} — threw ${e.message}`); return }
    expect(r.problems.some((p) => re.test(p)) && r.pairs.length === pairs, `${msg} (got ${J(r.problems)}, ${r.pairs.length} pairs)`)
  }
  named(['pairs: ink'], /"pairs: ink" is not a list of pairs/, '[malformed] pairs: with a scalar')
  named(['pairs: [{ fg: ink, bg: paper, use: text }]'], /is not a list of pairs/, '[malformed] pairs: as an inline list')
  named(['pairs:', '  fg: ink', '  bg: paper'], /"pairs" is not a list — "fg: ink" is not a "- " item/, '[malformed] pairs: as a mapping')
  named(['pairs:', '  - ink', '  - 3'], /entry 1 \("ink"\) is not a \{ … \} mapping/, '[malformed] an entry that is not a mapping')
  named(['pairs:', '  - { fg: ink, use: text }'], /"pairs" entry 1 \(ink on .*\)|"pairs" entry 1 has no "bg"/, '[malformed] missing bg')
  named(['pairs:', '  - { bg: paper, use: text }'], /has no "fg"/, '[malformed] missing fg')
  named(['pairs:', '  - { fg: ink, bg: paper }'], /has no "use"/, '[malformed] missing use')
  named(['pairs:', '  - { fg: ink, bg: paper, use: body }'], /use "body", which is not one of text, large-text, ui/, '[malformed] unknown use')
  named(['pairs:', '  - { fg: ink, bg: paper, use: text'], /not a \{ … \} mapping/, '[malformed] an unclosed mapping')
  named(['pairs:', '  - { fg: ink, bg: paper, use: text, tone: x }', '  - { fg: ink, bg: paper, use: text }'], /unknown key "tone"/, '[malformed] an unknown key is named', 2)
  named(['pairs:', '  - { fg: ink, fg: paper, bg: paper, use: text }'], /writes "fg" twice/, '[malformed] a repeated key', 1)
  named(['pairs:', '  - {}'], /has no "fg" or "bg" or "use"/, '[malformed] an empty mapping')
  named(['pairs:', '  -'], /not a \{ … \} mapping/, '[malformed] an empty item')
}
{
  const r = read('pairs:', '  - { fg: "ink", bg: "paper", use: "text" }')
  expect(r.problems.length === 0 && r.pairs.length === 1 && r.pairs[0].status === 'pass', '[quoted] quoted names and use are read')
  const e = read('pairs: []')
  expect(e.pairs.length === 0 && e.problems.length === 0 && J(e.counts) === J({ total: 0, pass: 0, fail: 0, 'not-checked': 0 }), '[empty] pairs: [] is a block with no pair')
  const bare = read('pairs:')
  expect(bare.pairs.length === 0 && bare.problems.length === 0, '[empty] a bare pairs: is a block with no pair')
  const multi = read('pairs:', '  - { fg: ink,', '      bg: paper, use: text }')
  expect(multi.problems.length === 0 && multi.pairs.length === 1 && multi.pairs[0].status === 'pass', '[multiline] a mapping written over two lines is read')
  const twice = parseIdentityText(identityWith('pairs:', '  - { fg: ink, bg: paper, use: text }', 'pairs:', '  - { fg: faint, bg: paper, use: text }'))
  expect(readContrast(twice).pairs.length === 1 && twice.unreadLines.length === 2, `[twice] a second pairs: key and the lines under it are read by nobody and said so (got ${J(twice.unreadLines)})`)
  expect(readContrast(parseIdentityText(identityWith())) === null, '[absent] no block → null')
  expect(readContrast(parseIdentityText(PALETTE.join('\n').replace(/^palette:\n/, ''))) === null, '[absent] no palette, no block → null')
  // a pair whose palette is missing entirely: not-checked, not a crash
  const noPal = readContrast(parseIdentityText('pairs:\n  - { fg: ink, bg: paper, use: text }\n'))
  expect(noPal.pairs[0].status === 'not-checked' && /not in the palette/.test(noPal.pairs[0].why), '[no palette] a pair against an identity with no palette is not checked')
  const proto = read('pairs:', '  - { fg: __proto__, bg: constructor, use: text }')
  expect(proto.pairs[0].status === 'not-checked', '[proto] names that exist on Object.prototype are not in the palette')
}

// ── 4b. lines the block cannot take, and the small cases ───────────────────────────
{
  const ONE = read('pairs:', ' - { fg: faint, bg: paper, use: text }')
  expect(ONE.pairs.length === 1 && ONE.pairs[0].status === 'fail' && ONE.problems.length === 0, `[indent] an item indented with one space is read as a pair (got ${ONE.pairs.length} pairs)`)
  const TAB = read('pairs:', '\t- { fg: faint, bg: paper, use: text }', '  - { fg: ink, bg: paper, use: text }', '    - { fg: quiet, bg: paper, use: text }')
  expect(TAB.pairs.length === 3 && TAB.pairs[0].status === 'fail' && TAB.problems.length === 0, `[indent] a tab-indented item is read, and so are the items after it, whatever their indentation (got ${TAB.pairs.length})`)
  const REP = read('pairs:', '  - { fg: ink, bg: paper, use: text }', 'pairs:', '  - { fg: faint, bg: paper, use: text }', '- { fg: faint, bg: paper, use: text }')
  expect(REP.pairs.length === 1 && REP.problems.length === 1 && REP.problems[0].startsWith('"pairs:" is written again on line 16 — that key and the lines under it are read by nobody, so the pairs there are not checked (line 16: "pairs:"; line 17: "- { fg: faint, bg: paper, use: text }"; line 18: "- { fg: faint, bg: paper, use: text }")'), `[twice] a repeated key is a named problem with each line (got ${J(REP.problems)})`)
  const root = mk('unreadable')
  w(root, '.dna/identity.yaml', identityWith('pairs:', ' - { fg: faint, bg: paper, use: text }'))
  let c = await check(root)
  expect(c.status === 'warn' && c.contrast.counts.fail === 1 && /faint on paper \(text\): #777777 on #ffffff is 4\.48:1/.test(formatDoctor(await runDoctor({ root }))), '[doctor] a one-space item is measured and warns, not "0 pairs ✓"')
  w(root, '.dna/identity.yaml', identityWith('pairs:', '  - { fg: ink, bg: paper, use: text }', 'pairs:', '  - { fg: faint, bg: paper, use: text }'))
  c = await check(root)
  expect(c.status === 'warn' && c.contrast.counts.total === 1 && /is written again on line 16/.test(c.detail) && /the pairs there are not checked/.test(c.detail), `[doctor] a repeated key warns and says its entries are not checked (got ${c.detail})`)
  w(root, '.dna/identity.yaml', identityWith('pairs:', 'pairs:', '  - { fg: faint, bg: paper, use: text }'))
  c = await check(root)
  expect(c.status === 'warn' && c.contrast.counts.total === 0 && /not checked/.test(c.detail), '[doctor] a key with no pair read and an unread repeat still shows the check, as a warn')
  // a use that is an inherited property name
  for (const u of ['toString', 'constructor', '__proto__']) {
    const r = read('pairs:', `  - { fg: ink, bg: paper, use: ${u} }`)
    expect(r.pairs.length === 0 && r.problems.length === 1 && /which is not one of text, large-text, ui/.test(r.problems[0]), `[use] ${u} is an unknown use (got ${J(r.problems)})`)
  }
  // named colours are named as such
  const named = readContrast(parseIdentityText(['palette:', '  white: { value: "white", from: code, at: 2026-10-10 }', '  clear: { value: "transparent", from: code, at: 2026-10-10 }', '  rp: { value: "RebeccaPurple", from: code, at: 2026-10-10 }', 'pairs:', '  - { fg: white, bg: rp, use: text }', '  - { fg: clear, bg: white, use: text }', ''].join('\n')))
  expect(named.pairs.every((p) => p.status === 'not-checked') && /fg "white" \(white\): white is a named colour, which dna does not convert; bg "rp" \(RebeccaPurple\): rebeccapurple is a named colour/.test(named.pairs[0].why) && /clear is not a colour|transparent is a named colour/.test(named.pairs[1].why), `[named] a CSS named colour is not "not a colour" (got ${named.pairs[0].why} | ${named.pairs[1].why})`)
  // the ratio equal to min passes; a reason-less low min warns even when the pair passes
  const eq = read('pairs:', '  - { fg: ink, bg: paper, use: text, min: 21 }')
  expect(eq.pairs[0].ratio === 21 && eq.pairs[0].status === 'pass', '[min] a ratio exactly equal to min passes')
  w(root, '.dna/identity.yaml', identityWith('pairs:', '  - { fg: ink, bg: paper, use: text, min: 4 }'))
  c = await check(root)
  expect(c.status === 'warn' && c.contrast.counts.pass === 1 && /sets min 4, below the 4.5/.test(c.detail), `[min] a passing pair with a reason-less low min is still a warn (got ${c.status})`)
}

// ── 4c. a line the block cannot take ends it, and is named ─────────────────────────
{
  const GOOD = '  - { fg: ink, bg: paper, use: text }', BAD = '  - { fg: faint, bg: paper, use: text }'
  const SENT = (n, was, what) => `${n} line${n === 1 ? '' : 's'} after "pairs:" ${n === 1 ? 'was' : 'were'} not read as pairs, so any pair on ${n === 1 ? 'it is' : 'them is'} not checked (${what})`
  const root = mk('junk')
  const shapes = [
    ['junk word', ['pairs:', GOOD, 'oops', BAD], [[16, 'oops'], [17, BAD]]],
    ['unknown key', ['pairs:', GOOD, 'notes:', BAD], [[16, 'notes:'], [17, BAD]]],
    ['pair at column 0 without a dash', ['pairs:', '{ fg: faint, bg: paper, use: text }'], [[15, '{ fg: faint, bg: paper, use: text }']]],
    ['column-0 pair between items', ['pairs:', GOOD, '{ fg: faint, bg: paper, use: text }', GOOD], [[16, '{ fg: faint, bg: paper, use: text }'], [17, GOOD]]],
    ['* bullet', ['pairs:', GOOD, '* { fg: faint, bg: paper, use: text }'], [[16, '* { fg: faint, bg: paper, use: text }']]],
  ]
  for (const [label, lines, lost] of shapes) {
    const r = read(...lines)
    const want = SENT(lost.length, 0, lost.map(([n, t]) => `line ${n}: ${J(t.trim())}`).join('; '))
    expect(r.problems.length === 1 && r.problems[0].startsWith(want), `[junk] ${label}: named with its line and text (got ${J(r.problems)})`)
    w(root, '.dna/identity.yaml', identityWith(...lines))
    const c = await check(root)
    expect(c.status === 'warn' && c.detail.includes(want), `[junk] ${label}: the check is a warn and says so`)
  }
  // a junk line, then a recognised key: only the junk line is named, the next block parses as without it
  const without = parseIdentityText([...PALETTE, 'pairs:', GOOD, 'intent:', '  - "keep"', ''].join('\n'))
  const withJunk = parseIdentityText([...PALETTE, 'pairs:', GOOD, 'oops', 'intent:', '  - "keep"', ''].join('\n'))
  const rj = readContrast(withJunk)
  expect(rj.problems.length === 1 && rj.problems[0].startsWith(SENT(1, 0, 'line 14: "oops"')) && withJunk.pairsUnread.length === 1, `[junk] junk before a recognised key: only the junk line (got ${J(rj.problems)})`)
  expect(J(withJunk.intentLines) === J(without.intentLines) && J(withJunk.pairsLines) === J(without.pairsLines) && J(readContrast(without).pairs) === J(rj.pairs), '[junk] ...and the following block and the pairs parse as without the junk')
  // #298 — a junk line after a LATER recognised block is that block's, not one "after pairs:"
  const later = parseIdentityText([...PALETTE, 'pairs:', GOOD, 'intent:', '  - "keep"', 'oops', ''].join('\n'))
  expect(later.pairsUnread.length === 0 && later.unreadLines.length === 1 && readContrast(later).problems.length === 0, `[junk] a junk line after the next recognised block is not reported as after "pairs:" (got ${J(later.pairsUnread)})`)
  // #298 — a repeated key with nothing under it: "that key is", not "that key are"
  const lone = read('pairs:', GOOD, 'pairs:')
  expect(lone.problems.length === 1 && lone.problems[0] === '"pairs:" is written again on line 16 — that key is read by nobody, so a pair on it is not checked (line 16: "pairs:"); delete it, or put its pairs under the first "pairs:"', `[twice] a repeated key with no lines under it reads as one key (got ${J(lone.problems)})`)
  // no pairs key: a stray line is as before
  const none = parseIdentityText(identityWith('oops'))
  expect(none.pairsUnread.length === 0 && none.pairsKeyLine === null && readContrast(none) === null, '[junk] no pairs: key, a stray line leaves the check absent')
  // --force: the same lines are reported and dropped as before
  const proj = mk('junkforce'), d = dnaIn(proj), file = path.join(proj, '.dna/identity.yaml')
  w(proj, 'ui/tokens.css', ':root { --ink: #111111; --paper: #ffffff; }\n.a { color: var(--ink); background: var(--paper); }\n')
  w(proj, 'ds-lint.config.json', J({ includePaths: ['ui'], tokenSources: ['ui/tokens.css'] }))
  d(['start'])
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8') + 'pairs:\n  - { fg: ink, bg: paper, use: text }\noops\n  - { fg: ink, bg: paper, use: ui }\n')
  const forced = d(['start', '--force'])
  const after = fs.readFileSync(file, 'utf8')
  expect(/a line dna does not read: "oops"/.test(forced.out) && /a line dna does not read: "- \{ fg: ink, bg: paper, use: ui \}"/.test(forced.out) && after.endsWith('pairs:\n  - { fg: ink, bg: paper, use: text }\n') && !after.includes('oops'), `[junk] --force names both lines as unread and drops them, keeping the block (${forced.out.split('\n').filter((l) => /oops|does not read/.test(l)).join(' | ')})`)
}

// ── 5. dna doctor: absent without the block; text, JSON and MCP agree ────────────────
{
  const root = mk('doctor')
  w(root, '.dna/identity.yaml', identityWith())
  const d = dnaIn(root)
  const plain = d(['doctor'])
  const plainJson = d(['doctor', '--json'])
  expect(!/contrast/.test(plain.out) && !JSON.parse(plainJson.out).checks.some((c) => c.id === 'contrast'), '[absent] no pairs block: no contrast line in the text, no check in --json')
  expect((await check(root)) === undefined, '[absent] ...and none from runDoctor')

  const block = [
    'pairs:',
    '  - { fg: ink, bg: paper, use: text }',
    '  - { fg: faint, bg: paper, use: text }',
    '  - { fg: veil, bg: paper, use: ui }',
    '  - { fg: tone, bg: paper, use: text }',
    '  - { fg: quiet, bg: paper, use: text }',
    '  - { fg: ink }',
  ]
  w(root, '.dna/identity.yaml', identityWith(...block))
  const c = await check(root)
  expect(c.status === 'warn' && J(c.contrast.counts) === J({ total: 5, pass: 3, fail: 1, 'not-checked': 1 }), `[doctor] warn: 5 pairs, 3 pass, 1 fails, 1 not checked (got ${c.status} ${J(c.contrast.counts)})`)
  const text = d(['doctor'])
  const lines = text.out.split('\n')
  const i = lines.findIndex((l) => /^ {2}. contrast: /.test(l))
  let j = i + 1
  while (j < lines.length && /^ {6}/.test(lines[j])) j++
  const section = lines.slice(i, j)
  // #298 — a short headline (the counts), then one row per pair that fails or is not checked and per problem, wrapped
  const flat = section.map((l) => l.trim()).join(' ')
  expect(section[0] === '  ⚠ contrast: 5 contrast pairs: 3 pass, 1 below the threshold, 1 not checked; 1 problem in `pairs:`', `[doctor] the line: the counts, and how many problems the block has (got ${section[0]})`)
  expect(section[1] === '      faint on paper (text): #777777 on #ffffff is 4.48:1, needs 4.5:1', `[doctor] a failing pair: both names, both values, the ratio, the threshold, the use (got ${section[1]})`)
  expect(section[2].startsWith('      tone on paper (text): not checked — fg "tone" (color(rec2020 0.5 0.6 0.7)): color(rec2020 …) is') && flat.includes('tone on paper (text): not checked — fg "tone" (color(rec2020 0.5 0.6 0.7)): color(rec2020 …) is in a colour space dna does not convert (it converts color(srgb …) and color(display-p3 …))'), `[doctor] a pair not checked says why (got ${section[2]})`)
  expect(flat.includes('pairs: "pairs" entry 6 has no "bg" or "use" — it is not checked; write each pair as "- { fg: <palette name>, bg: <palette name>, use: text | large-text | ui }"'), `[doctor] the malformed entry is named on a row of its own (got ${J(section.slice(3))})`)
  expect(!section.some((l) => /ink on paper|quiet on paper/.test(l)) && section.filter((l) => l.startsWith('      fix: ')).length === 1 && section.every((l) => l.length <= 120), `[doctor] passing pairs are a count, not lines; one fix; no line over 120 characters (got ${J(section.map((l) => l.length))})`)
  expect(text.code === 0, '[doctor] exit 0')
  const json = JSON.parse(d(['doctor', '--json']).out).checks.find((x) => x.id === 'contrast')
  const tools = {}
  doctorToolGroup.register({ tool: (name, _d, _s, handler) => { tools[name] = handler } }, async () => ({ root }))
  const mcp = JSON.parse((await tools.dna_doctor({ cwd: root })).content[0].text).checks.find((x) => x.id === 'contrast')
  expect(J(json) === J(c) && J(mcp) === J(c), '[json] --json and dna_doctor carry the same check as runDoctor')
  expect(formatDoctor(await runDoctor({ root })) + '\n' === text.out, '[doctor] the CLI text is formatDoctor of that same result')
  const failing = json.contrast.pairs.filter((p) => p.status === 'fail')
  expect(failing.length === 1 && section.some((l) => l.includes(`${failing[0].fg} on ${failing[0].bg}`) && l.includes(failing[0].ratio.toFixed(2))) && json.contrast.pairs.filter((p) => p.status === 'not-checked').every((p) => flat.includes(p.why)), '[agree] every failing and unchecked pair in the data is a line in the text, with its numbers')
  const ck = d(['check', '--audit'])
  expect(!/contrast/.test(ck.out + ck.err), '[check] dna check says nothing about contrast')

  // all pass → ok, no fix; a pair that is only not-checked is still a warn (the middle is never green)
  w(root, '.dna/identity.yaml', identityWith('pairs:', '  - { fg: ink, bg: paper, use: text }', '  - { fg: quiet, bg: paper, use: text }'))
  let ok = await check(root)
  expect(ok.status === 'ok' && ok.fix === null && ok.detail === '2 contrast pairs: 2 pass, 0 below the threshold, 0 not checked', `[ok] every pair passing is ok, no fix (got ${ok.detail})`)
  w(root, '.dna/identity.yaml', identityWith('pairs: []'))
  ok = await check(root)
  expect(ok.status === 'ok' && /^0 contrast pairs/.test(ok.detail), '[ok] an empty block is a line saying 0 pairs')
  w(root, '.dna/identity.yaml', identityWith('pairs:', '  - { fg: tone, bg: paper, use: text }'))
  const nc = await check(root)
  expect(nc.status === 'warn' && nc.contrast.counts['not-checked'] === 1 && /does not convert/.test(nc.fix) === false && /not checked says why/.test(nc.fix), '[warn] only a not-checked pair is still a warn')
  const before = fs.readFileSync(path.join(root, '.dna/identity.yaml'), 'utf8')
  d(['doctor']); d(['doctor', '--json'])
  expect(fs.readFileSync(path.join(root, '.dna/identity.yaml'), 'utf8') === before, '[write] doctor wrote nothing')
}

// ── 6. dna start --force carries the block ───────────────────────────────────────────
{
  const project = (name, extra = {}) => {
    const root = mk(name)
    w(root, 'ui/tokens.css', ':root {\n  --ink: #111111;\n  --paper: #ffffff;\n  --muted: #6e6a62;\n}\n.a { color: var(--ink); background: var(--paper); font-size: 16px; }\n')
    w(root, 'ds-lint.config.json', J({ includePaths: ['ui'], tokenSources: ['ui/tokens.css'], ...extra }))
    return root
  }
  const BLOCK = [
    'pairs:   # contrast pairs, by hand',
    '  # body copy',
    '  - { fg: ink, bg: paper, use: text }   # must always pass',
    '',
    '  # the quiet one: known low',
    '  - { fg: muted, bg: paper, use: text, min: 3.5, reason: "captions, 18px+" }',
    '    # a comment indented under the last item',
  ].join('\n')

  // (a) appended at the end of a written identity: the file is a fixed point
  {
    const root = project('end'), d = dnaIn(root), file = path.join(root, '.dna/identity.yaml')
    d(['start'])
    const base = fs.readFileSync(file, 'utf8')
    d(['start', '--force'])
    expect(fs.readFileSync(file, 'utf8') === base, '[force] an identity without the block comes out of --force as it went in')
    fs.writeFileSync(file, base + BLOCK + '\n')
    const before = fs.readFileSync(file, 'utf8')
    const forced = d(['start', '--force'])
    expect(fs.readFileSync(file, 'utf8') === before, `[force] a block at the end, with comments, a blank line and an indented comment, is carried byte for byte (${forced.out.split('\n').filter((l) => /differ|dropped|pairs/.test(l)).join(' | ')})`)
    expect(!/pairs|dropped|not carried/i.test(forced.out + forced.err), '[force] ...and nothing is reported as lost')
    const c = await check(root)
    expect(c.contrast.pairs.length === 2 && c.contrast.pairs[1].min === 3.5 && c.contrast.pairs[1].status === 'pass' && c.contrast.pairs[1].reason === 'captions, 18px+', `[force] both pairs read; the second passes its own min (got ${J(c.contrast.pairs[1])})`)
    d(['start', '--force'])
    expect(fs.readFileSync(file, 'utf8') === before, '[force] a second --force is a fixed point too')
  }
  // (b) written between other blocks: the lines are carried verbatim, now after `intent:`
  {
    const root = project('middle'), d = dnaIn(root), file = path.join(root, '.dna/identity.yaml')
    d(['start'])
    const base = fs.readFileSync(file, 'utf8')
    const at = base.indexOf('\nscales:')
    fs.writeFileSync(file, base.slice(0, at + 1) + BLOCK + '\n' + base.slice(at + 1))
    d(['start', '--force'])
    const after = fs.readFileSync(file, 'utf8')
    expect(after.includes(BLOCK + '\n'), '[force] a block written in the middle of the file keeps every one of its lines, as typed')
    expect(after.indexOf('\nintent:') < after.indexOf('\npairs:') && after.endsWith(BLOCK + '\n'), '[force] ...and is written after `intent:`')
    d(['start', '--force'])
    expect(fs.readFileSync(file, 'utf8') === after, '[force] and that is a fixed point')
    expect(!/(^|\n)pairs:[^\n]*\n[\s\S]*\npairs:/.test(after), '[force] the block is written once')
  }
  // (c) below `history:` (a provenance seed): stays below it
  {
    const root = project('history', { provenanceSeed: 'seed.jsonl' })
    w(root, 'seed.jsonl', J({ rule: 'palette.ink', from: 'design', at: '2026-01-01', reason: 'brand' }) + '\n')
    const d = dnaIn(root), file = path.join(root, '.dna/identity.yaml')
    d(['start'])
    const base = fs.readFileSync(file, 'utf8')
    expect(/\nhistory:/.test(base), '[history] the fixture has a history block')
    fs.writeFileSync(file, base + BLOCK + '\n')
    const before = fs.readFileSync(file, 'utf8')
    d(['start', '--force'])
    expect(fs.readFileSync(file, 'utf8') === before, '[history] a block written below history: is carried byte for byte, in place')
  }
  // (d) other spellings of the key line
  for (const [label, keyLine, rest] of [['empty list', 'pairs: []', []], ['key comment, no entries', 'pairs:  # none yet', []]]) {
    const root = project('spelling'), d = dnaIn(root), file = path.join(root, '.dna/identity.yaml')
    d(['start'])
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8') + [keyLine, ...rest].join('\n') + '\n')
    const before = fs.readFileSync(file, 'utf8')
    d(['start', '--force'])
    expect(fs.readFileSync(file, 'utf8') === before, `[spelling] ${label}: carried as typed`)
  }
  // (e) a duplicate pairs: key is named as a line dna does not read, not carried twice
  {
    const root = project('twice'), d = dnaIn(root), file = path.join(root, '.dna/identity.yaml')
    d(['start'])
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8') + 'pairs:\n  - { fg: ink, bg: paper, use: text }\npairs:\n  - { fg: muted, bg: paper, use: text }\n')
    const forced = d(['start', '--force'])
    const after = fs.readFileSync(file, 'utf8')
    expect(after.split('\npairs:').length === 2 && /pairs:/.test(forced.out) && /muted/.test(forced.out), `[twice] the repeated key and its line are named as not carried (${forced.out.split('\n').filter((l) => /pairs|muted/.test(l)).join(' | ')})`)
  }
}

for (const d of tmps) fs.rmSync(d, { recursive: true, force: true })
if (failures) { console.log(`\n✗ contrast-pairs: ${failures} check(s) failed`); process.exit(1) }
console.log('\n✓ contrast-pairs: all checks passed')
