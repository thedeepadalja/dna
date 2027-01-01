#!/usr/bin/env node
/**
 * Issue #705 — the `renderTargets` glob matcher is bounded. Before: a memoised recursion over (pattern
 * segment, path segment) pairs; 200 committed globs of 170 `**` each against 10k files at depth 10 took
 * about 100s of `check --audit`, and a path deep enough could throw a RangeError (recursion depth).
 *
 *   [config]       a run of `**` is one `**` (no problem line: the same files); a glob with more than
 *                  8 `**` is refused and named in `problems`, never cut short; 8 is accepted
 *   [equivalence]  the new matcher answers exactly as the old recursion did, on a table of normal globs
 *                  and on generated globs and paths
 *   [deep]         a path of thousands of segments does not throw
 *   [cost]         the matcher alone, and `check --audit` on a 10k-file tree at depth 10 with the
 *                  hostile config, finish within a generous bound (the time is printed)
 *   [lines]        a refused glob is named on the ⚠ line and in `--json` `renderTargets.problems`
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { runLint } from '../core/index.mjs'
import { globNames, readRenderTargetsConfig, renderTargetMatcher } from '../core/render-targets.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const BIN = path.join(HERE, '..', 'bin', 'dna.mjs')
let failures = 0
const expect = (cond, msg, detail) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`); if (detail) console.log(`      ${String(detail).split('\n').join('\n      ')}`) } else console.log(`  ✓ ${msg}`) }
console.log('\nrender targets: the glob matcher is bounded (issue #705)')

// ── the matcher before #705, kept here as the reference the new one must agree with ─────────────
function oldSegmentMatches(pat, s) {
  let p = 0, i = 0, star = -1, mark = 0
  while (i < s.length) {
    if (p < pat.length && pat[p] === '*') { star = p++; mark = i }
    else if (p < pat.length && (pat[p] === '?' || pat[p] === s[i])) { p++; i++ }
    else if (star >= 0) { p = star + 1; i = ++mark }
    else return false
  }
  while (p < pat.length && pat[p] === '*') p++
  return p === pat.length
}
function oldGlobNames(pat, file) {
  const P = pat.split('/'), S = file.normalize('NFC').split('/')
  const memo = new Map()
  const go = (i, j) => {
    if (i === P.length) return true
    const k = i * (S.length + 1) + j
    if (memo.has(k)) return memo.get(k)
    let r
    if (P[i] === '**') r = go(i + 1, j) || (j < S.length && go(i, j + 1))
    else r = j < S.length && oldSegmentMatches(P[i], S[j]) && go(i + 1, j + 1)
    memo.set(k, r)
    return r
  }
  return go(0, 0)
}

const consecutive = (k) => '**/'.repeat(170) + String.fromCharCode(0x4e00 + k) // 170 "**" then a name no file has: 511 characters
const interleaved = (n) => Array.from({ length: n }, (_, i) => `**/d${i}`).join('/')

// ── config ───────────────────────────────────────────────────────────────────────────────────
{
  const c = readRenderTargetsConfig({ renderTargets: ['a/**/**/b', '**/**/x/**/**/**', 'a/**/b'] })
  expect(c.globs.join(' ') === 'a/**/b **/x/**' && c.problems.length === 0, '[config] a run of "**" is one "**" (the same files, no problem line); a glob equal to another after that is read once', JSON.stringify(c))
  const h = readRenderTargetsConfig({ renderTargets: Array.from({ length: 200 }, (_, k) => consecutive(k)) })
  expect(h.globs.length === 200 && h.globs.every((g) => g.split('/').length === 2) && h.problems.length === 0, '[config] 200 globs of 170 consecutive "**" are 200 globs of one "**" each', JSON.stringify(h.problems))
  const eight = interleaved(8), nine = interleaved(9), many = `${interleaved(9)}/**/**/**/e`
  const r = readRenderTargetsConfig({ renderTargets: [eight, nine, many, 'scenes/**'] })
  expect(r.globs.join(' ') === `${eight} scenes/**`, '[config] 8 "**" are read; 9 or more (a run counts once) are refused, the others still read', JSON.stringify(r.globs))
  expect(r.problems.length === 2 && r.problems[0].includes(JSON.stringify(nine)) && /9 "\*\*" segments \(more than 8/.test(r.problems[0]) && /that entry is ignored/.test(r.problems[0])
    && r.problems[1].includes(JSON.stringify(many)) && /10 "\*\*" segments/.test(r.problems[1]), '[config] each refused glob is named, with its count and the limit, never cut short silently', r.problems.join('\n'))
}

// ── equivalence ──────────────────────────────────────────────────────────────────────────────
{
  const globs = ['scenes', 'scenes/a.tsx', 'scenes/*.tsx', 'scenes/**', '**', '*', '**/*', '**/video/*.tsx', '**/video/**', 's?enes/**',
    'registry/remocn*/**', 'registry/*/x.tsx', 'a/**/b', 'a/**/b/**/c.tsx', '**/a/**', 'a/**', '**/c.tsx', '*/b', '*/*/*', 'a/*b*/c',
    '**/x', '**/**', 'a/**/**/b', 'app/**/opengraph-image*', 'app/(g)/icon?.tsx', 'café/**', 'a/b/c/d/e/f']
  const paths = ['scenes', 'scenes/a.tsx', 'scenes/b.tsx', 'scenes/a/b.tsx', 'registry/remocn/x.tsx', 'registry/remocn-ui/a/b.tsx',
    'registry/other/x.tsx', 'lib/registry/remocn/x.tsx', 'x/y/video/a.tsx', 'x/y/video/z/a.tsx', 'video/a.tsx', 'a/b', 'a/b/c.tsx',
    'a/x/b/y/c.tsx', 'a/x/y/b', 'a/c.tsx', 'b', 'a', 'a/bb/c', 'a/xbx/c', 'a/b/c/d/e/f/g.tsx', 'app/(g)/icon1.tsx', 'app/blog/opengraph-image.png',
    'café/a.tsx', 'café/a.tsx', 'x', '', 'a//b', 'x/a/b/c.tsx']
  const diff = []
  for (const g of globs) for (const p of paths) if (globNames(g, p) !== oldGlobNames(g, p)) diff.push(`${g} | ${p}: new ${globNames(g, p)}, old ${oldGlobNames(g, p)}`)
  expect(diff.length === 0, `[equivalence] a table of ${globs.length} normal globs × ${paths.length} paths answers as before`, diff.slice(0, 10).join('\n'))
  // generated: a small alphabet, so segments and wildcards collide often
  let seed = 705
  const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n }
  const SEG = ['a', 'b', 'ab', 'ba', '*', 'a*', '*b', '?', 'a?', '**']
  const NAME = ['a', 'b', 'ab', 'ba', 'aa', 'bb', 'aba', 'x.tsx']
  let n = 0
  const gdiff = []
  for (let k = 0; k < 4000; k++) {
    const g = Array.from({ length: 1 + rnd(6) }, () => SEG[rnd(SEG.length)]).join('/')
    const p = Array.from({ length: 1 + rnd(7) }, () => NAME[rnd(NAME.length)]).join('/')
    n++
    if (globNames(g, p) !== oldGlobNames(g, p)) gdiff.push(`${g} | ${p}`)
  }
  expect(gdiff.length === 0, `[equivalence] ${n} generated globs and paths answer as before`, gdiff.slice(0, 10).join('\n'))
}

// ── deep ─────────────────────────────────────────────────────────────────────────────────────
{
  const deep = Array.from({ length: 20000 }, () => 'a').join('/') // a path no file system allows; the matcher must still not throw
  let threw = null, a, b, c
  try { a = globNames('**/b', deep); b = globNames('**/a/**/a', deep); c = globNames(`${'*/'.repeat(250)}*`, deep) } catch (e) { threw = e }
  expect(threw === null && a === false && b === true && c === true, '[deep] a path of 20,000 segments throws nothing (no recursion)', threw ? String(threw) : JSON.stringify([a, b, c]))
}

// ── cost: the matcher alone ──────────────────────────────────────────────────────────────────
const tree = (i) => `web/${Array.from({ length: 8 }, (_, d) => `d${d}_${i % 10}`).join('/')}/f${i}.tsx` // 10 segments
{
  const hostile = Array.from({ length: 200 }, (_, k) => consecutive(k))
  const capped = Array.from({ length: 200 }, (_, k) => `${'**/*/'.repeat(4)}**/z${k}`) // within the limit, every "*" takes any folder
  for (const [name, globs] of [['200 globs of 170 consecutive "**"', hostile], ['200 globs of 5 "**" and 4 "*"', capped]]) {
    const m = renderTargetMatcher({ ROOT: HERE, cfg: { renderTargets: globs }, audit: true })
    const t0 = Date.now()
    let hits = 0
    for (let i = 0; i < 10000; i++) if (m.of(tree(i), '')) hits++
    const ms = Date.now() - t0
    console.log(`      ${name} × 10,000 paths at depth 10: ${ms} ms`)
    expect(hits === 0 && ms < 5000, `[cost] the matcher: ${name} against 10,000 paths at depth 10 in under 5s (before #705: about 100s and 5s)`, `${ms} ms, ${hits} hits`)
  }
}

// ── cost: check --audit on a 10k-file tree at depth 10 ───────────────────────────────────────
const CONFIG = ['ds-lint', 'config', 'json'].join('.')
const TW = ['tailwind', 'config', 'js'].join('.')
const w = (root, f, c) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), c) }
const git = (root, ...args) => spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { cwd: root, encoding: 'utf8' })
async function lint(opts) {
  const log = console.log, err = console.error
  const out = []
  console.log = (...a) => out.push(a.join(' ')); console.error = () => {}
  try { const r = await runLint(opts); r.printed = out.join('\n'); return r } finally { console.log = log; console.error = err }
}
function project(nFiles, file) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-705-'))
  w(root, TW, "module.exports = { content: ['web/**/*.tsx'], theme: { spacing: { 1: '4px', 2: '8px' } } }\n")
  w(root, 'package.json', JSON.stringify({ name: 'p' }))
  for (let i = 0; i < nFiles; i++) w(root, file(i), `export const F${i} = () => <div className="p-1">x</div>\n`)
  w(root, CONFIG, JSON.stringify({ engine: 'learned', includePaths: ['web'], tokenSources: [TW] }))
  git(root, 'init', '-q', '-b', 'main')
  spawnSync(process.execPath, [BIN, 'start', '--yes'], { cwd: root, encoding: 'utf8' })
  return root
}
const setGlobs = (root, globs) => { const c = JSON.parse(fs.readFileSync(path.join(root, CONFIG), 'utf8')); w(root, CONFIG, JSON.stringify({ ...c, renderTargets: globs })) }
{
  const root = project(10000, tree)
  let t0 = Date.now()
  const plain = await lint({ root, audit: true })
  const plainMs = Date.now() - t0
  setGlobs(root, Array.from({ length: 200 }, (_, k) => consecutive(k)))
  t0 = Date.now()
  const hostile = await lint({ root, audit: true })
  const hostileMs = Date.now() - t0
  console.log(`      check --audit, 10,000 files at depth 10: ${plainMs} ms without renderTargets, ${hostileMs} ms with 200 globs of 170 "**"`)
  expect(plain.coverage?.examined === 10000 && hostile.coverage?.examined === 10000 && !hostile.renderTargets, '[cost] both runs examine the 10,000 files; no glob names one and none is refused', JSON.stringify({ plain: plain.coverage, hostile: hostile.coverage, rt: hostile.renderTargets }))
  expect(hostileMs - plainMs < 5000, '[cost] the hostile renderTargets add under 5s to check --audit (was about 100s)', `${hostileMs - plainMs} ms added`)
  fs.rmSync(root, { recursive: true, force: true })
}

// ── lines ────────────────────────────────────────────────────────────────────────────────────
{
  const root = project(3, (i) => `web/scenes/s${i}.tsx`)
  const nine = interleaved(9)
  setGlobs(root, ['web/**/**/scenes/**', nine])
  const a = await lint({ root, audit: true })
  expect(a.renderTargets?.files?.length === 3 && a.renderTargets.files.every((f) => f.why.includes('"renderTargets" glob "web/**/scenes/**"')), '[lines] a glob with a run of "**" names the files it named before, shown collapsed', JSON.stringify(a.renderTargets?.files))
  expect(a.renderTargets?.problems?.length === 1 && a.renderTargets.problems[0].includes(JSON.stringify(nine)) && a.printed.includes(`⚠ config "renderTargets" holds ${JSON.stringify(nine)}: 9 "**" segments`), '[lines] the refused glob is named on the ⚠ line and in renderTargets.problems', a.printed.split('\n').filter((l) => l.includes('renderTargets')).join('\n'))
  fs.rmSync(root, { recursive: true, force: true })
}

if (failures) { console.log(`\n${failures} check(s) failed`); process.exit(1) }
console.log('\nall render-target glob cost checks passed')
