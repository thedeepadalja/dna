#!/usr/bin/env node
/**
 * Issue #406 — DTCG discovery: a resolver document is named for what it is, and the skip lines
 * come in path order.
 *
 *   [resolver]  #406 — a DTCG resolver document (`sets`, `modifiers`, `resolutionOrder`) is named
 *               `dtcg-resolver-not-read` with its set and modifier names, by its SHAPE and not its
 *               file name, in discovery and when listed in `tokenSources` by hand: `dna start`,
 *               `dna check`, `dna doctor`, the MCP payloads, one file-skip total; a token file that
 *               also has a top-level `sets` key is still read as tokens; any other file with no
 *               token is still `not-dtcg`
 *   [order]     #406 — the discovery skip lines come in project path order whatever order the file
 *               system lists a directory in (test/fixtures/readdir-order.cjs)
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { runStart, runLint, runDoctor } from '../core/index.mjs'
import { readDtcgSources, DTCG_FILE_REASONS } from '../core/dtcg.mjs'
import { skipUnitsLabel } from '../core/start.mjs'
import { checkToolGroup } from '../mcp/tools/check-tools.mjs'
import { startToolGroup } from '../mcp/tools/start-tools.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const BIN = path.join(__dirname, '../bin/dna.mjs')
const PRELOAD = path.join(__dirname, 'fixtures/readdir-order.cjs')
let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
console.log('\ndtcg-resolver-discovery (issue #406) — a resolver document named for what it is, skip lines in path order')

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
const mcpOf = (group, root) => { const m = { tools: {}, tool(n, _d, _s, h) { this.tools[n] = h } }; group.register(m, async () => ({ root })); return m.tools }
const CSS = '.a { padding: 8px; }\n'

const RESOLVER = {
  version: '2025.10',
  sets: { base: { sources: [{ $ref: 'tokens/base.tokens.json' }] } },
  modifiers: { theme: { contexts: { dark: [] } } },
  resolutionOrder: [{ $ref: '#/sets/base' }],
}
const BASE = { color: { bg: { $type: 'color', $value: '#ffffff' } } }

// ── [resolver] discovery ──────────────────────────────────────────────────────────────────
{
  const root = project('resolver', {
    'web/a.css': CSS,
    'tokens/base.tokens.json': BASE,
    'tokens/theme.resolver.json': RESOLVER,
    'tokens/other.json': { hello: 'world' },
    // the shape, not the name: no "resolver" in the file name, and a file NAMED a resolver that is not one
    'tokens/modes.tokens.json': { sets: { light: { sources: [] }, dark: { sources: [] }, brand: { sources: [] } }, resolutionOrder: [] },
    'tokens/not-really.resolver.json': { hello: 'resolver' },
    // a token file that also has a top-level `sets` key: still tokens
    'tokens/with-sets.tokens.json': { sets: { a: { $type: 'color', $value: '#222222' } }, color: { fg: { $type: 'color', $value: '#111111' } } },
  })
  const { ret, out } = await quiet(() => runStart({ root, yes: true }))
  const resolverLine = lines(out, /^  ⚠ dtcg-resolver-not-read: tokens\/theme\.resolver\.json/)
  expect(resolverLine.length === 1 && resolverLine[0].includes('a DTCG resolver document (sets: base; modifiers: theme)') && resolverLine[0].includes('dna reads token files only, so its sets and modifiers are not applied') && resolverLine[0].endsWith('not added to tokenSources'), `[resolver] discovery names a resolver document with its set and modifier names (${resolverLine[0]})`)
  expect(!/not-dtcg: tokens\/theme\.resolver\.json/.test(out), '[resolver] and not as not-dtcg')
  expect(lines(out, /dtcg-resolver-not-read: tokens\/modes\.tokens\.json — a DTCG resolver document \(sets: light, dark, brand; no modifiers\)/).length === 1, '[resolver] recognised by its shape, not its name (several sets, no modifier names → "no modifiers")')
  expect(lines(out, /^  ⚠ not-dtcg: tokens\/not-really\.resolver\.json — no token in it — dna reads W3C design tokens \(DTCG\), where a token is an object with "\$value"; not read; not added to tokenSources$/).length === 1, '[resolver] a file NAMED a resolver with no resolver shape is still not-dtcg, same text')
  expect(lines(out, /^  ⚠ not-dtcg: tokens\/other\.json — no token in it — dna reads W3C design tokens \(DTCG\), where a token is an object with "\$value"; not read; not added to tokenSources$/).length === 1, '[resolver] a .json that is neither is still not-dtcg, same text')
  const written = JSON.parse(read(root, 'ds-lint.config.json'))
  expect(written.tokenSources.includes('tokens/with-sets.tokens.json') && written.tokenSources.includes('tokens/base.tokens.json') && !written.tokenSources.some((f) => /resolver|modes\.tokens|other/.test(f)), `[resolver] a token file with a top-level "sets" key is read as tokens; no unread file is added (${JSON.stringify(written.tokenSources)})`)
  expect(/color-fg: \{ value: "#111111"/.test(read(root, '.dna/identity.yaml')), '[resolver] and its tokens are in the identity')
  const byReason = ret.skipped?.byReason ?? {}
  expect(byReason['dtcg-resolver-not-read'] === 2 && byReason['not-dtcg'] === 2 && ret.skipped.count === 4, `[resolver] it counts in the file-skip total with the others (${JSON.stringify(byReason)})`)
  expect(skipUnitsLabel([{ reason: 'not-dtcg' }, { reason: 'dtcg-resolver-not-read' }]) === '2 file(s)' && DTCG_FILE_REASONS.has('dtcg-resolver-not-read'), '[resolver] a resolver is a file in the summary units, and one of the DTCG file reasons')
  fs.rmSync(root, { recursive: true, force: true })
}

// ── [resolver] listed in tokenSources by hand: start, check, doctor, MCP ───────────────────
{
  const root = project('resolver-listed', {
    'ds-lint.config.json': { includePaths: ['web'], tokenSources: ['tokens/base.tokens.json', 'tokens/theme.resolver.json', 'tokens/other.json'] },
    'web/a.css': '.a { color: #ffffff; }\n',
    'tokens/base.tokens.json': BASE,
    'tokens/theme.resolver.json': RESOLVER,
    'tokens/other.json': { hello: 'world' },
  })
  // (before the identity exists: a preview over an existing identity is a no-op)
  const preview = JSON.parse((await mcpOf(startToolGroup, root).dna_start_preview({ cwd: root })).content[0].text)
  expect(preview.skipped?.byReason?.['dtcg-resolver-not-read'] === 1 && preview.skipped.files.some((s) => s.reason === 'dtcg-resolver-not-read'), '[resolver] dna_start_preview: the payload carries it')
  const started = await quiet(() => runStart({ root, yes: true }))
  const want = /dtcg-resolver-not-read: tokens\/theme\.resolver\.json — a DTCG resolver document \(sets: base; modifiers: theme\) — dna reads token files only, so its sets and modifiers are not applied; not read$/m
  expect(want.test(started.out) && /not-dtcg: tokens\/other\.json/.test(started.out) && started.ret.skipped.byReason['dtcg-resolver-not-read'] === 1, '[resolver] dna start: the listed resolver gets its own reason')
  const checked = await quiet(() => runLint({ root, audit: true }))
  expect(/⚠ dtcg-resolver-not-read: tokens\/theme\.resolver\.json — a DTCG resolver document \(sets: base; modifiers: theme\)/.test(checked.out) && /2 token file\(s\) not read/.test(checked.out) && !/not-dtcg: tokens\/theme\.resolver/.test(checked.out), '[resolver] dna check: the same reason, in the same "token file(s) not read" count as not-dtcg')
  expect(checked.ret.skipped?.tokenFileCount === 2 && checked.ret.skipped.tokenFiles.some((s) => s.reason === 'dtcg-resolver-not-read'), '[resolver] and in the result')
  const doc = (await runDoctor({ root })).checks.find((c) => c.id === 'token-sources')
  expect(doc?.status === 'warn' && /dtcg-resolver-not-read: tokens\/theme\.resolver\.json — a DTCG resolver document \(sets: base; modifiers: theme\)/.test(doc.detail) && /1 of 3 DTCG token file\(s\) read/.test(doc.detail) && doc.tokenSources.filesNotRead.length === 2, `[resolver] dna doctor: the token-sources line names it (${doc?.detail.slice(0, 200)})`)
  const check = JSON.parse((await mcpOf(checkToolGroup, root).dna_check({ audit: true, cwd: root })).content[0].text)
  expect(check.skipped?.tokenFiles?.some((s) => s.reason === 'dtcg-resolver-not-read' && /sets: base; modifiers: theme/.test(s.detail)), '[resolver] dna_check: the payload carries it')
  fs.rmSync(root, { recursive: true, force: true })
}
{
  // many set names: capped with the count of the rest
  const sets = Object.fromEntries(Array.from({ length: 14 }, (_, i) => [`s${i}`, { sources: [] }]))
  const root = project('resolver-many', { 'ds-lint.config.json': { includePaths: ['web'], tokenSources: ['r.json'] }, 'web/a.css': CSS, 'r.json': { sets } })
  const r = readDtcgSources([path.join(root, 'r.json')], root, {})
  expect(r.skips[0]?.reason === 'dtcg-resolver-not-read' && /\(sets: s0, s1, s2, s3, s4, s5, s6, s7, s8, s9, … and 4 more; no modifiers\)/.test(r.skips[0].detail), `[resolver] a long list of set names is cut to ten and the count of the rest (${r.skips[0]?.detail.slice(0, 160)})`)
  fs.rmSync(root, { recursive: true, force: true })
}

// ── [resolver] the shape rule is strict (#406 review): a bare `sets` key is not a resolver ───
{
  const NOT_DTCG_TEXT = 'no token in it — dna reads W3C design tokens (DTCG), where a token is an object with "$value"; not read; not added to tokenSources'
  const root = project('resolver-strict', {
    'web/a.css': CSS,
    'tokens/base.tokens.json': BASE,
    // (a) an unrelated config with a `sets` object: not DTCG, no invented claim
    'tokens/config.json': { sets: { a: 1, b: 2 } },
    // (b) the Tokens Studio legacy format has a `sets` key too: keeps its actionable legacy line
    'tokens/ts.json': { sets: { global: { color: { value: '#fff', type: 'color' } } } },
    // `sets` that are not all `{ sources }`, `modifiers` that are not all `{ contexts }`, empty ones
    'tokens/mixed-sets.json': { sets: { a: { sources: [] }, b: 1 } },
    'tokens/empty-sets.json': { sets: {}, modifiers: {} },
    'tokens/bad-modifiers.json': { modifiers: { theme: { default: 'light' } } },
    // a real resolver: sets with `sources`; modifiers with `contexts`; one with only a resolutionOrder
    'tokens/real-sets.json': { sets: { core: { sources: [{ $ref: 'tokens/base.tokens.json' }] }, brand: { sources: [] } } },
    'tokens/real-modifiers.json': { modifiers: { theme: { contexts: { light: [], dark: [] }, default: 'light' } } },
    'tokens/order-only.json': { resolutionOrder: [{ $ref: '#/sets/core' }] },
    // legacy tokens win over the resolver shape: the actionable legacy line, not a resolver claim
    'tokens/legacy-order.json': { resolutionOrder: [], color: { brand: { value: '#ff8800' } } },
    // a resolver whose sets are declared inline in resolutionOrder (a modifier too)
    'tokens/inline.json': { resolutionOrder: [{ type: 'set', name: 'core', sources: [{ $ref: 'tokens/base.tokens.json' }] }, { type: 'set', name: 'brand', sources: [] }, { type: 'modifier', name: 'theme', contexts: { light: [] } }, { $ref: '#/sets/other' }], sets: { declared: { sources: [] } } },
  })
  const { out } = await quiet(() => runStart({ root, yes: true }))
  const line = (f) => lines(out, new RegExp(`^  ⚠ [a-z-]+: tokens/${f.replace(/\./g, '\\.')} `))[0] ?? ''
  expect(line('config.json') === `  ⚠ not-dtcg: tokens/config.json — ${NOT_DTCG_TEXT}`, `[resolver] repro (a): {"sets":{"a":1,"b":2}} stays not-dtcg, today's text (${line('config.json')})`)
  expect(/^  ⚠ not-dtcg: tokens\/ts\.json — no "\$value" anywhere, but objects with "value" — the Style Dictionary 3 \/ Tokens Studio legacy format/.test(line('ts.json')), `[resolver] repro (b): a Tokens Studio file with a "sets" key keeps the legacy-format line (${line('ts.json').slice(0, 120)})`)
  for (const f of ['mixed-sets.json', 'empty-sets.json', 'bad-modifiers.json']) expect(/^  ⚠ not-dtcg: /.test(line(f)), `[resolver] ${f}: sets/modifiers that are not all { sources } / { contexts }, or empty, are not a resolver`)
  expect(line('real-sets.json').includes('dtcg-resolver-not-read') && line('real-sets.json').includes('(sets: core, brand; no modifiers)'), `[resolver] a real resolver whose sets use "sources" is named, with its sets (${line('real-sets.json').slice(0, 150)})`)
  expect(line('real-modifiers.json').includes('(no sets; modifiers: theme)'), '[resolver] modifiers that all have "contexts" are a resolver')
  expect(line('order-only.json').includes('(no sets; no modifiers)'), '[resolver] a resolutionOrder list alone is a resolver')
  expect(/^  ⚠ not-dtcg: tokens\/legacy-order\.json — no "\$value" anywhere, but objects with "value"/.test(line('legacy-order.json')), '[resolver] a document with legacy tokens is checked as legacy before it is checked as a resolver')
  expect(line('inline.json').includes('(sets: declared, core, brand; modifiers: theme)'), `[resolver] sets and modifiers declared inline in resolutionOrder are named (${line('inline.json').slice(0, 150)})`)
  fs.rmSync(root, { recursive: true, force: true })
}

// ── [order] the discovery skip lines in project path order ─────────────────────────────────
{
  const files = {
    'web/a.css': CSS,
    'tokens/base.tokens.json': BASE,
    'tokens/zz.json': { z: 1 },
    'tokens/aa.json': { a: 1 },
    'tokens/mm.resolver.json': RESOLVER,
    'tokens/a/x.json': { x: 1 },
    'tokens/a-b/y.json': { y: 1 },
    'tokens/broken.json': '{ "spacing": ',
  }
  // path order: a directory sorts as `name/` ('-' < '/'), so a-b/y.json comes before a/x.json
  const expected = ['tokens/a-b/y.json', 'tokens/a/x.json', 'tokens/aa.json', 'tokens/broken.json', 'tokens/mm.resolver.json', 'tokens/zz.json']
  const runs = []
  for (const [order, seed] of [['sorted'], ['reversed'], ['shuffled', 1], ['shuffled', 2]]) {
    const root = project(`order-${order}${seed ?? ''}`, files)
    const r = spawnSync(process.execPath, ['--require', PRELOAD, BIN, 'start', '--yes'], { cwd: root, encoding: 'utf8', env: { ...process.env, DNA_TEST_READDIR_ORDER: order, DNA_TEST_READDIR_SEED: String(seed ?? 1) } })
    const skipLines = r.stdout.split('\n').filter((l) => /^  ⚠ (?:not-dtcg|parse-error|dtcg-resolver-not-read|unreadable): /.test(l))
    runs.push([`${order}${seed ?? ''}`, skipLines])
    fs.rmSync(root, { recursive: true, force: true })
  }
  expect(runs.every(([, l]) => JSON.stringify(l) === JSON.stringify(runs[0][1])), `[order] the skip lines are identical under every listing order (sorted, reversed, 2 shuffles)${runs.every(([, l]) => JSON.stringify(l) === JSON.stringify(runs[0][1])) ? '' : ` — differs: ${runs.filter(([, l]) => JSON.stringify(l) !== JSON.stringify(runs[0][1])).map(([o]) => o).join(', ')}`}`)
  const got = runs[0][1].map((l) => /^  ⚠ [a-z-]+: (\S+)/.exec(l)[1])
  expect(JSON.stringify(got) === JSON.stringify(expected), `[order] and in project path order (${got.join(' ')})`)
}

console.log(failures ? `\n✗ dtcg-resolver-discovery: ${failures} failure(s)\n` : '\n✓ dtcg-resolver-discovery: all checks passed\n')
process.exit(failures ? 1 : 0)
