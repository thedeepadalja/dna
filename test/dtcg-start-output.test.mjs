#!/usr/bin/env node
/**
 * Issue #407 — what `dna start` prints about DTCG token files: the mode pair once, root-level
 * size tokens grouped.
 *
 *   [modes]     #407 — a mode pair is said once on a first `dna start`: the `ℹ token modes` line in
 *               full, the starter-config line only counts the pairs
 *   [root]      #407 — unmapped size tokens at the root of one file are one line with one
 *               `tokenAxes` hint; every token still named; the hint pasted into the config places
 *               them all; a prefix glob that would also catch other root-level tokens is narrowed
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runStart, runDoctor, loadConfig, buildModel } from '../core/index.mjs'
import { readDtcgSources, rootTokenAxesHint } from '../core/dtcg.mjs'

let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
console.log('\ndtcg-start-output (issue #407) — the mode pair said once, root-level size tokens grouped')

async function quiet(fn) {
  const orig = console.log
  let out = ''
  console.log = (...a) => { out += a.join(' ') + '\n' }
  try { return { ret: await fn(), out } } finally { console.log = orig }
}
function project(name, files) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `dna-dtcg-out-${name}-`)))
  for (const [f, c] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(tmp, f)), { recursive: true })
    fs.writeFileSync(path.join(tmp, f), typeof c === 'string' ? c : JSON.stringify(c, null, 2))
  }
  return tmp
}
const read = (root, f) => fs.readFileSync(path.join(root, f), 'utf8')
const lines = (out, re) => out.split('\n').filter((l) => re.test(l))
const dim = (px) => ({ $type: 'dimension', $value: { value: px, unit: 'px' } })
const col = (hex) => ({ $type: 'color', $value: hex })
const CSS = '.a { padding: 8px; }\n'

// ── [modes] the pair said once ────────────────────────────────────────────────────────────
const LIGHT = { color: { bg: col('#ffffff'), fg: col('#111111') } }
const DARK = { color: { bg: col('#000000'), fg: col('#eeeeee') } }
{
  const root = project('modes', {
    'web/a.css': CSS,
    'tokens/light.tokens.json': LIGHT,
    'tokens/dark.tokens.json': DARK,
  })
  const { out } = await quiet(() => runStart({ root, yes: true }))
  const info = lines(out, /ℹ token modes: /)
  const starter = lines(out, /starter config written/)[0] ?? ''
  expect(info.length === 1 && info[0].includes('tokens/light.tokens.json declares the same 2 tokens as tokens/dark.tokens.json, 2 with different values (another mode?): recorded from tokens/dark.tokens.json, the first in tokenSources'), '[modes] the ℹ token modes line is there, once, in full')
  expect(/DTCG token files in tokenSources: \[tokens\/dark\.tokens\.json, tokens\/light\.tokens\.json\]; token modes: 1 pair, see above\)\. `dna check` now has something to check\.$/.test(starter), `[modes] the starter-config clause only counts the pair (${starter.slice(-140)})`)
  expect(!/declare the same tokens with different values/.test(out) && out.split('different values').length === 2, '[modes] the pair is described once in the whole output')
  fs.rmSync(root, { recursive: true, force: true })
}
{
  // two pairs: "2 pairs", and two ℹ lines
  const root = project('modes-two', {
    'web/a.css': CSS,
    'tokens/a-light.tokens.json': { color: { bg: col('#ffffff'), fg: col('#111111') } },
    'tokens/a-dark.tokens.json': { color: { bg: col('#000000'), fg: col('#eeeeee') } },
    'tokens/b-light.tokens.json': { brand: { p: col('#ff0000'), q: col('#00ff00') } },
    'tokens/b-dark.tokens.json': { brand: { p: col('#aa0000'), q: col('#00aa00') } },
  })
  const { out } = await quiet(() => runStart({ root, yes: true }))
  expect(lines(out, /ℹ token modes: /).length === 2 && /; token modes: 2 pairs, see above\)\. /.test(out), '[modes] two pairs: two ℹ lines, and "2 pairs, see above"')
  fs.rmSync(root, { recursive: true, force: true })
}
{
  // where the ℹ line is NOT printed (the identity exists, so `dna start` is a no-op and only the
  // starter config is proposed): the clause says the pair in full, as before
  const root = project('modes-noop', { 'web/a.css': CSS, 'tokens/light.tokens.json': LIGHT, 'tokens/dark.tokens.json': DARK })
  await quiet(() => runStart({ root, yes: true }))
  fs.unlinkSync(path.join(root, 'ds-lint.config.json'))
  const { out } = await quiet(() => runStart({ root, yes: true }))
  expect(!/ℹ token modes/.test(out) && /token modes: tokens\/dark\.tokens\.json and tokens\/light\.tokens\.json declare the same tokens with different values — tokens\/dark\.tokens\.json is the base \(listed first\), to use tokens\/light\.tokens\.json instead list it first in tokenSources/.test(out) && !/see above/.test(out), '[modes] with no ℹ line printed (the no-op branch), the starter-config line keeps the full text')
  fs.rmSync(root, { recursive: true, force: true })
}
{
  // check and doctor print the pair as they did
  const root = project('modes-check', { 'ds-lint.config.json': { includePaths: ['web'], tokenSources: ['tokens/*.tokens.json'] }, 'web/a.css': CSS, 'tokens/light.tokens.json': LIGHT, 'tokens/dark.tokens.json': DARK })
  await quiet(() => runStart({ root, yes: true }))
  const doc = (await runDoctor({ root })).checks.find((c) => c.id === 'token-sources')
  expect(doc?.status === 'ok' && doc.detail.split('token modes: ').length === 2 && /token modes: tokens\/light\.tokens\.json declares the same 2 tokens as tokens\/dark\.tokens\.json/.test(doc.detail), '[modes] dna doctor still says the pair, once, in full')
  fs.rmSync(root, { recursive: true, force: true })
}

// ── [root] root-level size tokens grouped ─────────────────────────────────────────────────
const SIZES = { 'size-0': dim(0), 'size-1': dim(4), 'size-2': dim(8) }
// the entries of a `tokenAxes` hint, with the axis placeholder replaced
const entriesOf = (text, axis = 'spacing') => {
  const m = /"tokenAxes": (\[.*?\])(?: \(|:|$)/.exec(text)
  return m ? JSON.parse(m[1].replace(/<spacing\|radius\|type>/g, axis)) : null
}
{
  const root = project('root', { 'web/a.css': CSS, 'tokens/sizes.tokens.json': SIZES })
  const { out } = await quiet(() => runStart({ root, yes: true }))
  const head = lines(out, /^  ⚠ unmapped-dimension: /)
  expect(head.length === 1 && head[0] === '  ⚠ unmapped-dimension: 3 tokens — to place them, add to ds-lint.config.json "tokenAxes": [{ "path": "size-*", "axis": "<spacing|radius|type>" }]:', `[root] the three root tokens are one line with the prefix hint (${head[0]})`)
  const rows = lines(out, /^      tokens\/sizes\.tokens\.json size-\d — /)
  expect(rows.length === 3 && rows[0].endsWith('{"value":0,"unit":"px"} (0px)') && rows[2].endsWith('{"value":8,"unit":"px"} (8px)'), '[root] every token is still named, with its value')
  expect(/3 token\(s\) skipped \(3 unmapped-dimension\)/.test(out), '[root] and counted on the summary line')
  // paste the hint into the config and rerun: no unmapped line is left
  const cfg = JSON.parse(read(root, 'ds-lint.config.json'))
  cfg.tokenAxes = entriesOf(head[0])
  fs.writeFileSync(path.join(root, 'ds-lint.config.json'), JSON.stringify(cfg, null, 2))
  const again = await quiet(() => runStart({ root, force: true, yes: true }))
  const model = await buildModel(loadConfig(root), root)
  expect(!/unmapped-/.test(again.out) && ['size-0', 'size-1', 'size-2'].every((n) => model.dtcgTokens.get(n)?.axis === 'spacing'), '[root] the hint pasted into the config places all three: no unmapped line is left')
  fs.rmSync(root, { recursive: true, force: true })
}
{
  // a long group: capped like the other grouped lists, `--all` prints every token
  const many = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`step-${String(i).padStart(2, '0')}`, dim(i)]))
  const root = project('root-many', { 'web/a.css': CSS, 'tokens/steps.tokens.json': many })
  const capped = await quiet(() => runStart({ root, yes: true }))
  expect(lines(capped.out, /^  ⚠ unmapped-dimension: 12 tokens — to place them, add to ds-lint.config.json "tokenAxes": \[\{ "path": "step-\*"/).length === 1 && lines(capped.out, /^      tokens\/steps\.tokens\.json step-/).length === 8 && /… and 4 more \(/.test(capped.out), '[root] twelve tokens: one line, the first 8 and how many more')
  const all = await quiet(() => runStart({ root, force: true, yes: true, all: true }))
  expect(lines(all.out, /^      tokens\/steps\.tokens\.json step-/).length === 12 && !/… and \d+ more/.test(all.out.split('\n').filter((l) => /unmapped|^      tokens\/steps/.test(l)).join('\n')), '[root] --all names all twelve')
  fs.rmSync(root, { recursive: true, force: true })
}
{
  // no common prefix: a bare "*", saying what it matches; pasted, it places them
  const root = project('root-bare', { 'web/a.css': CSS, 'tokens/odd.tokens.json': { alpha: dim(1), beta: dim(2), gamma: dim(3) } })
  const { out } = await quiet(() => runStart({ root, yes: true }))
  const head = lines(out, /^  ⚠ unmapped-dimension: /)
  expect(head.length === 1 && head[0].includes('"path": "*"') && head[0].includes('a bare "*" matches every root-level token'), `[root] no common prefix → a bare "*", and the line says it matches every root-level token (${head[0]?.slice(0, 220)})`)
  const cfg = JSON.parse(read(root, 'ds-lint.config.json'))
  cfg.tokenAxes = entriesOf(head[0], 'radius')
  fs.writeFileSync(path.join(root, 'ds-lint.config.json'), JSON.stringify(cfg, null, 2))
  const again = await quiet(() => runStart({ root, force: true, yes: true }))
  expect(!/unmapped-/.test(again.out) && !/axis-mismatch/.test(again.out), '[root] pasted, the bare "*" places them all')
  fs.rmSync(root, { recursive: true, force: true })
}
{
  // the prefix glob must not catch what it should not: a root colour `size-bg`, a size the name
  // rule already places, a root number, a token of another file with a longer name
  const root = project('root-overmatch', {
    'web/a.css': CSS,
    'tokens/sizes.tokens.json': { ...SIZES, 'size-bg': col('#123456'), 'spacing-1': dim(4), 'size-ratio': { $type: 'number', $value: 1.5 } },
  })
  const naive = readDtcgSources([path.join(root, 'tokens/sizes.tokens.json')], root, { tokenAxes: [{ path: 'size-*', axis: 'spacing' }] })
  expect(naive.skips.some((s) => s.reason === 'axis-mismatch' && /size-bg/.test(s.file)), '[root] (the finding) the plain prefix glob "size-*" also matches a root-level colour token, which a tokenAxes entry then rejects')
  const { out } = await quiet(() => runStart({ root, yes: true }))
  const head = lines(out, /^  ⚠ unmapped-dimension: /)
  const entries = head[0] ? entriesOf(head[0]) : null
  expect(head.length === 1 && entries && entries.every((e) => !['size-*', 'size*'].includes(e.path)) && /narrower than "size-\*", which would also match the root-level token(?:s)? "size-bg", "size-ratio"/.test(head[0]), `[root] so a hint whose glob would reach another root token is narrower, and says so (${head[0]?.slice(0, 300)})`)
  const cfg = JSON.parse(read(root, 'ds-lint.config.json'))
  cfg.tokenAxes = entries
  fs.writeFileSync(path.join(root, 'ds-lint.config.json'), JSON.stringify(cfg, null, 2))
  const again = await quiet(() => runStart({ root, force: true, yes: true }))
  const model = await buildModel(loadConfig(root), root)
  expect(!/unmapped-dimension/.test(again.out) && !/axis-mismatch/.test(again.out), '[root] pasted: no unmapped-dimension line, and no axis-mismatch')
  expect(['size-0', 'size-1', 'size-2'].every((n) => model.dtcgTokens.get(n)?.axis === 'spacing') && model.dtcgTokens.get('size-bg')?.axis === 'palette' && model.dtcgTokens.get('spacing-1')?.axis === 'spacing' && /unmapped-number: tokens\/sizes\.tokens\.json size-ratio/.test(again.out), '[root] the three are placed; the colour stays a palette token; the name-routed size and the unmapped number are untouched')
  fs.rmSync(root, { recursive: true, force: true })
}
{
  // the pure function: narrowing down to the exact name; one name stays its exact path
  const h = (names, others) => rootTokenAxesHint(names, others)
  expect(h(['size-0', 'size-1'], []).includes('{ "path": "size-*", "axis": "<spacing|radius|type>" }]'), '[root] the longest common prefix + "*"')
  expect(h(['size-0'], ['size-1']).includes('[{ "path": "size-0", "axis": "<spacing|radius|type>" }]'), '[root] one token: its exact path, as before')
  expect(h(['size', 'size-1'], ['size-bg']).includes('{ "path": "size", "axis"') && h(['size', 'size-1'], ['size-bg']).includes('{ "path": "size-1*"'), '[root] a member that is a prefix of another token is an exact entry')
  expect(h(['a1', 'b1', 'b2'], ['a2', 'b3']).includes('"a1*"') && h(['a1', 'b1', 'b2'], ['a2', 'b3']).includes('"b1*"') && h(['a1', 'b1', 'b2'], ['a2', 'b3']).includes('"b2*"'), '[root] with no common prefix and other tokens about, a bare "*" is never written')
  expect(h(['x-1', 'x-2'], ['y-1']).includes('"x-*"') && !h(['x-1', 'x-2'], ['y-1']).includes('narrower'), '[root] other root tokens outside the prefix change nothing')
}
{
  // two files, each with root tokens: one group (and one hint) per file; a group in a group is as before
  const root = project('root-files', {
    'web/a.css': CSS,
    'tokens/a.tokens.json': { 'gap-0': dim(0), 'gap-1': dim(4) },
    'tokens/b.tokens.json': { 'inset-0': dim(0), 'inset-1': dim(4), 'inset-2': dim(8) },
    'tokens/c.tokens.json': { size: { 'size-0': dim(0), 'size-1': dim(4) }, lone: dim(2) },
  })
  const { out } = await quiet(() => runStart({ root, yes: true }))
  const heads = lines(out, /^  ⚠ unmapped-dimension: /)
  expect(heads.length === 4 && heads.some((l) => l.includes('2 tokens') && l.includes('"path": "gap-*"')) && heads.some((l) => l.includes('3 tokens') && l.includes('"path": "inset-*"')), `[root] each file's root tokens are their own group, with their own prefix (${heads.length} lines)`)
  expect(heads.some((l) => l.includes('2 tokens') && l.includes('"path": "size.*"')), '[root] tokens inside a group keep the "size.*" hint, as before')
  expect(heads.some((l) => /unmapped-dimension: tokens\/c\.tokens\.json lone — .*"path": "lone"/.test(l)), '[root] a single root token keeps its own line and its exact path, as before')
  fs.rmSync(root, { recursive: true, force: true })
}
{
  // dna check and dna doctor: the counts, as before
  const root = project('root-doctor', { 'ds-lint.config.json': { includePaths: ['web'], tokenSources: ['tokens/*.tokens.json'] }, 'web/a.css': CSS, 'tokens/sizes.tokens.json': SIZES })
  await quiet(() => runStart({ root, yes: true }))
  const doc = (await runDoctor({ root })).checks.find((c) => c.id === 'token-sources')
  expect(doc?.status === 'warn' && /3 token\(s\) not recorded — 3 unmapped-dimension \(tokens\/sizes\.tokens\.json size-0, tokens\/sizes\.tokens\.json size-1, tokens\/sizes\.tokens\.json size-2\)/.test(doc.detail) && doc.tokenSources.notRecorded.length === 3, '[root] dna doctor still counts and names every token')
  fs.rmSync(root, { recursive: true, force: true })
}

{
  // "declared again": the same root tokens, with the same values, in two files — one skip each,
  // the second file named in the detail the JSON carries (the CLI line is the grouped one)
  const root = project('root-again', { 'web/a.css': CSS, 'tokens/a.tokens.json': SIZES, 'tokens/b.tokens.json': SIZES })
  const r = readDtcgSources(['tokens/a.tokens.json', 'tokens/b.tokens.json'].map((f) => path.join(root, f)), root, {})
  const sk = r.skips.filter((x) => x.reason === 'unmapped-dimension')
  expect(sk.length === 3 && sk.every((x) => x.file.startsWith('tokens/a.tokens.json ')), `[root] the same value declared again in a second file is one skip per token (${sk.length})`)
  expect(sk.every((x) => x.detail.endsWith('"size-*", "axis": "<spacing|radius|type>" }] (declared again, with the same value, in tokens/b.tokens.json)')), `[root] and its detail still says where it is declared again (${sk[0]?.detail.slice(-150)})`)
  fs.rmSync(root, { recursive: true, force: true })
}
{
  // other files' root size tokens that are on no axis either are not "other" tokens: the hint of
  // each file stays "size-*" (they are placed by the same entry, and that is what is wanted)
  const root = project('root-two-files', {
    'web/a.css': CSS,
    'tokens/a.tokens.json': { 'size-0': dim(0), 'size-1': dim(4), 'size-2': dim(8) },
    'tokens/b.tokens.json': { 'size-3': dim(12), 'size-4': dim(16), 'size-5': dim(20) },
    'tokens/light.tokens.json': { 'step-0': dim(1), 'step-1': dim(2) },
    'tokens/dark.tokens.json': { 'step-0': dim(3), 'step-1': dim(4) },
  })
  const { out } = await quiet(() => runStart({ root, yes: true }))
  const heads = lines(out, /^  ⚠ unmapped-dimension: /)
  expect(heads.length === 2 && heads.some((l) => l.includes('6 tokens') && l.includes('"path": "size-*"')) && heads.some((l) => l.includes('4 tokens') && l.includes('"path": "step-*"')) && !/narrower/.test(out), `[root] two files with root size tokens (one hint, six tokens), and a mode pair: no hint is narrowed (${heads.map((l) => l.slice(0, 90)).join(' | ')})`)
  fs.rmSync(root, { recursive: true, force: true })
}
{
  // the prefix is taken by code point: an emoji is not cut into its two surrogates
  const lone = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/
  const both = rootTokenAxesHint(['\u{1F600}-1', '\u{1F601}-2'], ['\u{1F602}-x'])
  expect(!lone.test(both) && both.includes('"\u{1F600}*"') && both.includes('"\u{1F601}*"') && both.includes('narrower than "*"'), `[root] emoji names that share their first surrogate: the note and the entries print whole characters (${both.slice(0, 160)})`)
  const apart = rootTokenAxesHint(['\u{1F600}-1', '\u{1F601}-2'], ['plain-x'])
  expect(!lone.test(apart) && !/\\ud83d/i.test(apart) && apart.includes('"\u{1F600}*"') && apart.includes('"\u{1F601}*"'), `[root] and the entries, written as JSON, are whole characters too (${apart.slice(0, 140)})`)
  const shared = rootTokenAxesHint(['\u{1F600}-1', '\u{1F600}-2'], ['\u{1F600}-x'])
  expect(!lone.test(shared) && shared.includes('"\u{1F600}-1*"') && shared.includes('narrower than "\u{1F600}-*"'), '[root] and a prefix that ends in an emoji keeps it whole')
}

console.log(failures ? `\n✗ dtcg-start-output: ${failures} failure(s)\n` : '\n✓ dtcg-start-output: all checks passed\n')
process.exit(failures ? 1 : 0)
