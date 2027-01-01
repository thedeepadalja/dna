#!/usr/bin/env node
/**
 * Issue #521 (M2-4, ADR-0006) — each file is parsed once per run (core/parse-cache.mjs).
 *
 *   1. `dna check --audit` with every step parses each file at most once (it parsed each file
 *      three times: the coverage pass, the rule pass and the ghost-token pass), and prints what
 *      it printed before (the same lines, the same exit code as a run with no cache);
 *      Stylesheets too (the criterion counts files): `check --audit` (with the cn step), `--json`
 *      (the MCP path), `--fix`, `dna doctor` and `dna start` parse each stylesheet once; and no
 *      caller writes to the shared Root;
 *   2. lint, `dna similar` and `dna inventory` in one run share the parse: each file at most once;
 *   3. two calls in one process share nothing (a run's cache is gone with the run), and a file
 *      changed between them — same size, same mtime — is read again and gives its new findings;
 *   4. the key: a content change at the same size and mtime is a miss; reader options are part
 *      of it (`classHelpers`, `variantModules`, `fonts`); equal options in another object hit;
 *   5. a consumer cannot change what the next one gets (a hit is a copy), a failed read is cached
 *      and thrown again, and outside a run nothing is cached;
 *      #542: a `readsOnce` run (`dna start`) hands a single read the reader's own output and makes
 *      no copy; the default run copies on the miss and never reads again.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { withParseCache, cachedRead, parsedSourceFile, parseCacheStats } from '../core/parse-cache.mjs'
import { JSTS_READER } from '../core/readers.mjs'
import { loadDefaultTypescript } from '../core/ts-capability.mjs'
import { setEngine } from '../core/engine.mjs'
// #694: learned is the default engine now; this test is about the old engine's behaviour, so it pins it
setEngine('old')
import { oldEngine } from './fixtures/old-engine.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const BIN = path.join(HERE, '..', 'bin', 'dna.mjs')
const LOADER = path.join(HERE, 'fixtures', 'counting-ts-loader.mjs')
const CSS_PRELOAD = path.join(HERE, 'fixtures', 'counting-postcss-preload.cjs')
const DRIVER = path.join(HERE, 'fixtures', 'parse-once-driver.mjs')
let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
const w = (root, rel, text) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), text) }
const dna = (root, args, node = []) => spawnSync(process.execPath, [...node, BIN, ...oldEngine(args)], { cwd: root, encoding: 'utf8', env: { ...process.env, NO_COLOR: '1' } })
const counted = ['--no-warnings', '--experimental-loader', LOADER]
const cssCountsOf = (stderr) => { const m = /^CSSCOUNTS (.*)$/m.exec(stderr ?? ''); return m ? JSON.parse(m[1]) : null }
const countsOf = (stderr) => { const m = /^PARSECOUNTS (.*)$/m.exec(stderr ?? ''); return m ? JSON.parse(m[1]) : null }
const tmpDirs = []

// ── the fixture: two components and a stylesheet, with drift, an identity from `dna start` ──
function project() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-parse-once-')); tmpDirs.push(root)
  w(root, 'tailwind.config.js', `module.exports = { content: ['app/**/*.tsx'], theme: { extend: { colors: { brand: '#0a5c36', ink: '#14141a' } } } }\n`) // generic-ok: test fixture path
  w(root, 'styles/app.css', ':root { --ink: #14141a; --brand: #0a5c36; }\n.page { color: var(--ink); padding: 16px; }\n')
  w(root, 'app/A.tsx', 'export function A() { return <div className="bg-brand text-ink p-4 rounded-md"><span className="text-sm p-2">a</span></div> }\n')
  w(root, 'app/Edit.tsx', 'export function Edit() { return <p className="p-[13px] text-[#ff5533]">b</p> }\n')
  w(root, 'components/Card.tsx', 'export function Card() { return <section className="bg-brand p-4"><span className="text-ink">c</span></section> }\n')
  const start = dna(root, ['start', '--yes'])
  if (start.status !== 0) console.log(start.stdout, start.stderr)
  const config = JSON.parse(fs.readFileSync(path.join(root, 'ds-lint.config.json'), 'utf8'))
  config.inventory = { dirs: ['components'] }
  config.cn = { module: 'cn.mjs' } // the cn step builds the model too
  w(root, 'cn.mjs', 'export const cn = (...a) => a.filter(Boolean).join(" ")\n')
  fs.writeFileSync(path.join(root, 'ds-lint.config.json'), JSON.stringify(config, null, 2))
  return root
}
const root = project()
const TSX = ['app/A.tsx', 'app/Edit.tsx', 'components/Card.tsx']

// ── 1. check --audit, every step ─────────────────────────────────────────────────────
console.log('\n1. `dna check --audit` parses each file at most once')
{
  const run = dna(root, ['check', '--audit'], counted)
  const counts = countsOf(run.stderr)
  expect(counts !== null, 'the counting typescript ran (PARSECOUNTS seen)')
  expect(TSX.every((f) => counts?.[f] >= 1), `every JS/TS file was parsed (got ${JSON.stringify(counts)})`)
  expect(Object.values(counts ?? {}).every((n) => n <= 1), `none more than once (got ${JSON.stringify(counts)})`)
  const plain = dna(root, ['check', '--audit', '--json'])
  const again = dna(root, ['check', '--audit', '--json'], counted)
  expect(plain.status === again.status && plain.stdout === again.stdout && plain.stdout.length > 0, 'the same document and exit code whether or not parses are counted')
  const json = dna(root, ['check', '--audit', '--json'], counted)
  expect(Object.values(countsOf(json.stderr) ?? { x: 99 }).every((n) => n <= 1), 'and `--json` (one buildCheckDocument): the same')
}

// ── 1b. stylesheets ──────────────────────────────────────────────────────────────────
console.log('\n1b. each stylesheet is parsed at most once per run or call')
for (const args of [['check', '--audit'], ['check', '--audit', '--json'], ['check', '--audit', '--fix'], ['doctor'], ['start', '--yes', '--force']]) {
  const run = dna(root, args, ['--require', CSS_PRELOAD])
  const counts = cssCountsOf(run.stderr)
  const cn = args[0] === 'check' && /loading cn\.mjs/.test(run.stdout + run.stderr) // the cn step built its model
  expect(counts !== null && Object.keys(counts).length > 0, `dna ${args.join(' ')}: stylesheets were parsed and counted${cn ? ' (cn step ran)' : ''}`)
  expect(Object.values(counts ?? { x: 99 }).every((n) => n <= 1), `dna ${args.join(' ')}: none more than once (got ${JSON.stringify(counts)})`)
}

// ── 2 + 3. one run, two calls ───────────────────────────────────────────────────────
console.log('\n2. lint, similar and inventory in one run share the parse; 3. two calls share nothing')
{
  const run = spawnSync(process.execPath, [...counted, DRIVER, root], { encoding: 'utf8', env: { ...process.env, DNA_PARSE_CACHE_GUARD: '1' } })
  const line = /^RESULT (.*)$/m.exec(run.stdout)
  const r = line ? JSON.parse(line[1]) : null
  if (!r) console.log(run.stdout, run.stderr)
  expect(r !== null, 'the driver ran')
  expect(r?.guardWrites === 0, `…nor on the --fix preview or dna start (${r?.guardWrites} changed)`)
  expect(r?.guard === 0 && r?.sheets > 0, `no caller wrote to a shared stylesheet Root (${r?.sheets} cached, ${r?.guard} changed)`)
  expect(TSX.every((f) => r?.oneRun[f] === 1), `lint + similar + inventory in one run: every file parsed once (got ${JSON.stringify(r?.oneRun)})`)
  expect(TSX.every((f) => r?.calls.afterFirst[f] === 1 && r?.calls.afterSecond[f] === 1), `two calls: each parses its own, nothing carried over (got ${JSON.stringify(r?.calls.afterFirst)} then ${JSON.stringify(r?.calls.afterSecond)})`)
  expect(r?.calls.same.size && r?.calls.same.mtime, 'the file changed between the calls has the size and the mtime it had')
  const names = (rules, v) => rules.some((x) => x.includes(v))
  expect(r && names(r.calls.firstRules, 'p-[13px]') && !names(r.calls.firstRules, 'p-[14px]') && names(r.calls.secondRules, 'p-[14px]') && !names(r.calls.secondRules, 'p-[13px]'), 'its new content is what the second call reports (p-[13px], then p-[14px])')
}

// ── 4. the key ───────────────────────────────────────────────────────────────────────
console.log('\n4. the key: content, options')
await loadDefaultTypescript()
{
  const stamped = path.join(root, 'app/Edit.tsx')
  const src1 = 'export const A = () => <div className="p-[13px]" />\n', src2 = 'export const A = () => <div className="p-[12px]" />\n'
  let reads = 0
  const reader = { id: 'probe', read: (file, src) => { reads++; return { facts: [{ src }], unread: [], classStrings: [] } } }
  const asRun = (fn) => withParseCache(fn)
  asRun(() => {
    const pin = () => fs.utimesSync(stamped, 1700000000, 1700000000) // a whole second, exactly
    fs.writeFileSync(stamped, src1); pin(); const st = fs.statSync(stamped)
    cachedRead(reader, 'a.tsx', src1, {}); cachedRead(reader, 'a.tsx', src1, {})
    expect(reads === 1, `the same file and content is read once (reads ${reads})`)
    fs.writeFileSync(stamped, src2); pin()
    expect(fs.statSync(stamped).size === st.size && fs.statSync(stamped).mtimeMs === st.mtimeMs, 'the edit keeps the size and the mtime')
    const got = cachedRead(reader, 'a.tsx', src2, {})
    expect(reads === 2 && got.facts[0].src === src2, `…and is read again: the content hash is in the key (reads ${reads})`)
    cachedRead(reader, 'b.tsx', src2, {})
    expect(reads === 3, 'another file name with the same content is another entry')
  })
  const helperSrc = 'export const A = () => <div className={weird("p-[13px]")} />\n'
  asRun(() => {
    const open = (opts) => cachedRead(JSTS_READER, 'h.tsx', helperSrc, opts)
    const shown = (r) => JSON.stringify({ facts: r.facts, unread: r.unreadClassExpressions })
    const bare = shown(open({})), helped = shown(open({ classHelpers: [{ name: 'weird', merges: null }] }))
    const stats = parseCacheStats()
    expect(bare !== helped, '`classHelpers` changes what is read (the premise)')
    expect(stats.readMisses === 2, `different options are different entries (misses ${stats.readMisses})`)
    expect(shown(open({})) === bare && shown(open({ classHelpers: [{ name: 'weird', merges: null }] })) === helped, 'each options object gets its own reading back, never the other\'s')
    expect(parseCacheStats().readHits === 2 && parseCacheStats().readMisses === 2, 'equal options in a new object hit')
    const variants = (m) => cachedRead(JSTS_READER, 'h.tsx', helperSrc, { variantModules: m }); variants(new Map([['@/cva', 'cva']])); variants(new Map([['@/tv', 'tv']]))
    expect(parseCacheStats().readMisses === 4, '`variantModules` is in the key')
    cachedRead(JSTS_READER, 'h.tsx', helperSrc, { fonts: true }); cachedRead(JSTS_READER, 'h.tsx', helperSrc, { fonts: false })
    expect(parseCacheStats().readMisses === 6, '`fonts` is in the key')
  })
  asRun(() => {
    const ts = parseCacheStats(); expect(ts.sourceParses === 0, 'a new run starts empty')
  })
}

// ── 4b. one key per file, whoever asks (the registry's resolve, lint's read) ─────────
console.log('\n4b. the registry and lint key a file the same')
{
  const { RESOLVERS: R, readerOpts } = await import('../core/resolvers.mjs')
  const model = { classHelpers: [], variantModules: new Map(), readFonts: false, fontTokens: new Map(), colorTokens: new Set() }
  const src = 'export const A = () => <div className="p-[13px]" />\n'
  withParseCache(() => {
    R.jsts.resolve('k.tsx', src, model)
    cachedRead(JSTS_READER, 'k.tsx', src, readerOpts(model)) // what lint's readAndBind asks
    expect(parseCacheStats().readMisses === 1 && parseCacheStats().readHits === 1, `one reader pass for both (misses ${parseCacheStats().readMisses}, hits ${parseCacheStats().readHits})`)
  })
}

// ── 5. copies, failures, no run ─────────────────────────────────────────────────────
console.log('\n5. copies, failures, no run')
{
  const reader = { id: 'copy', read: () => ({ facts: [{ line: 1, tags: ['a'] }], unread: [], classStrings: [{ line: 1, tokens: ['p-1'] }] }) }
  withParseCache(() => {
    const one = cachedRead(reader, 'x.tsx', 'x', {})
    one.facts[0].line = 99; one.facts[0].tags.push('b'); one.classStrings.length = 0
    const two = cachedRead(reader, 'x.tsx', 'x', {})
    expect(two.facts[0].line === 1 && two.facts[0].tags.join() === 'a' && two.classStrings.length === 1, 'what the first consumer changed is not what the second gets')
    two.facts[0].line = 7
    expect(cachedRead(reader, 'x.tsx', 'x', {}).facts[0].line === 1, 'and not what the third gets')
  })
  let throws = 0
  const failing = { id: 'fail', read: () => { throws++; throw new Error('broken') } }
  withParseCache(() => {
    let a = null, b = null
    try { cachedRead(failing, 'f.tsx', 'f', {}) } catch (e) { a = e }
    try { cachedRead(failing, 'f.tsx', 'f', {}) } catch (e) { b = e }
    expect(a?.message === 'broken' && b?.message === 'broken' && throws === 1, `a failed read is thrown again, not run again (ran ${throws})`)
  })
  let reads = 0
  const plain = { id: 'plain', read: () => { reads++; return { facts: [], unread: [], classStrings: [] } } }
  cachedRead(plain, 'p.tsx', 'p', {}); cachedRead(plain, 'p.tsx', 'p', {})
  expect(reads === 2 && parseCacheStats() === null, 'outside a run nothing is cached')
  withParseCache(() => { withParseCache(() => cachedRead(plain, 'q.tsx', 'q', {})); cachedRead(plain, 'q.tsx', 'q', {}) })
  expect(reads === 3, 'a run inside a run keeps the outer cache')
  // #542 — how reader output is kept. The default (check: 3 reads of every file, doctor: 2) copies
  // on the miss and never reads again; a `readsOnce` run (start: 1 read) keeps no copy and hands
  // out the reader's own output, and only an unexpected second read runs the reader again.
  let made = 0, last = null
  const counted = { id: 'kept', read: () => { made++; last = { facts: [{ line: 1, tags: ['a'] }], unread: [], classStrings: [] }; return last } }
  for (const readsOnce of [false, true]) {
    made = 0
    const mode = readsOnce ? 'readsOnce' : 'default'
    withParseCache(() => {
      const first = cachedRead(counted, 'l.tsx', 'l', {})
      expect(made === 1, `${mode}: the first read runs the reader once`)
      if (readsOnce) expect(first === last, `${mode}: a single read hands out the reader's own output`)
      first.facts[0].line = 99; first.facts[0].tags.push('b'); first.facts.length = 0 // changed BEFORE any second read
      const second = cachedRead(counted, 'l.tsx', 'l', {})
      expect(second !== first && second.facts !== first.facts && second !== last, `${mode}: the second read is an unshared copy`)
      expect(second.facts.length === 1 && second.facts[0].line === 1 && second.facts[0].tags.join() === 'a', `${mode}: what the first caller changed did not reach the second`)
      second.facts[0].tags.push('z')
      const third = cachedRead(counted, 'l.tsx', 'l', {})
      expect(third !== second && third.facts[0].tags.join() === 'a', `${mode}: the third is unshared from the second`)
      expect(made === (readsOnce ? 2 : 1), `${mode}: the reader ran ${readsOnce ? 'again for the second read only' : 'once for all three reads'} (ran ${made})`)
    }, { readsOnce })
  }
  let flaky = 0
  const flakyReader = { id: 'flaky', read: () => { if (++flaky > 1) throw new Error('second'); return { facts: [], unread: [], classStrings: [] } } }
  withParseCache(() => {
    cachedRead(flakyReader, 'k.tsx', 'k', {})
    let a = null, b = null
    try { cachedRead(flakyReader, 'k.tsx', 'k', {}) } catch (e) { a = e }
    try { cachedRead(flakyReader, 'k.tsx', 'k', {}) } catch (e) { b = e }
    expect(a?.message === 'second' && b === a && flaky === 2, `readsOnce: a second read that fails is kept and thrown again (ran ${flaky})`)
  }, { readsOnce: true })
  withParseCache(() => { withParseCache(() => { cachedRead(counted, 'm.tsx', 'm', {}) }, { readsOnce: true }); made = 0; cachedRead(counted, 'm.tsx', 'm', {}) })
  expect(made === 0, 'a run inside a default run keeps the outer run\'s way: readsOnce does not apply')
  const ts =(await import('../core/ts-capability.mjs')).activeTypescript().ts
  withParseCache(() => {
    const a = parsedSourceFile(ts, 's.tsx', 'const a = 1\n', ts.ScriptKind.TSX), b = parsedSourceFile(ts, 's.tsx', 'const a = 1\n', ts.ScriptKind.TSX)
    const c = parsedSourceFile(ts, 's.tsx', 'const a = 2\n', ts.ScriptKind.TSX), d = parsedSourceFile(ts, 's.tsx', 'const a = 1\n', ts.ScriptKind.TS)
    expect(a === b && a !== c && a !== d, 'a source file is shared by (file, content, script kind) only')
  })
}

for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true })
if (failures) { console.log(`✗ parse once — ${failures} failure(s).`); process.exit(1) }
console.log('✓ parse once — a file is parsed once per run, shared by every step, and nothing outlives the run.')
