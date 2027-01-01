#!/usr/bin/env node
/**
 * Issue #451 — a `tokenSources` file-name pattern is matched in linear time, not by a
 * backtracking regular expression, and reads every pattern exactly as #428's did.
 *
 *   [same]    `fileGlobMatcher` and #428's regular expression (copied below as `OLD_RE`) agree on
 *             thousands of generated pattern/name pairs (a fixed seed): the same answer for
 *             every name, and the same refusal, in the same words, for every pattern
 *   [quirks]  the two things the regular expression did that a plain glob would not: `*` takes
 *             no line end, and a lone high then a lone low surrogate are one code point
 *   [agree]   `expandGlobs` (start, check) and `globMatches` (staleness, `unscannedStyles`)
 *             read the same files through generated patterns, as the old expression did (#247)
 *   [time]    `*a*a*a*a*a*ab.css` and `*?*?*?*?*?*?b.css` against a 200-character name answer
 *             well inside a second, through every reader (a child process, a hard timeout)
 *
 * KILLS (each applied once):
 *   L1  `globMatches` builds #428's regular expression again              → [time]
 *   L2  the line-end fallback removed (the two-pointer match for every name) → [quirks], [same]
 *   L3  surrogates not joined                                              → [quirks], [same]
 *   L4  a reversed range not refused                                       → [same]
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { fileGlobMatcher, expandGlobs, globMatches, tokenSourceEntryProblem, nfc } from '../core/model.mjs'

let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
const J = JSON.stringify
const MODEL = pathToFileURL(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'core', 'model.mjs')).href

console.log('\nglob-linear (issue #451) — a linear glob matcher for tokenSources file names')

// #428's `fileGlobRe`, as it was on dev before #451: the reference the matcher must equal
const OLD_RE = (fileGlob) => {
  const chars = Array.from(fileGlob)
  const ONE = '(?:(?!\\/)[\\s\\S])'
  const lit = (c, inClass) => (/[\\^$.*+?()[\]{}|/]/.test(c) || (inClass && c === '-') ? '\\' + c : c)
  let re = ''
  let star = false
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i]
    const afterStar = star
    star = false
    if (c === '\\') {
      if (i + 1 >= chars.length) throw new Error('a "\\" at the end')
      re += lit(chars[++i])
    } else if (c === '*') {
      star = true
      if (!afterStar) re += '.*'
    }
    else if (c === '?') re += ONE
    else if (c !== '[') re += lit(c)
    else {
      i++
      const not = chars[i] === '!' || chars[i] === '^'
      if (not) i++
      re += not ? '(?:(?![' : '['
      if (chars[i] === ']') { re += '\\]'; i++ }
      let closed = false
      for (; i < chars.length; i++) {
        const d = chars[i]
        if (d === ']') { closed = true; break }
        if (d === '\\' && i + 1 < chars.length) re += lit(chars[++i], true)
        else re += d === '-' ? '-' : lit(d)
      }
      if (!closed) throw new Error('Unterminated character class')
      re += not ? '])[\\s\\S])' : ']'
    }
  }
  return new RegExp('^' + re + '$', 'u')
}
// `regexProblem` (core/model.mjs), as it was: the words a refusal is named with
const OLD_WHY = (e) => {
  const v8 = String(e?.message ?? e).split(': ').pop()
  if (/unterminated character class/i.test(v8)) return 'unclosed "["'
  return v8.charAt(0).toLowerCase() + v8.slice(1)
}
const compile = (make, g) => { try { return { m: make(g) } } catch (e) { return { why: OLD_WHY(e) } } }

// mulberry32: a fixed seed, so a failure names a pair that can be replayed
const rng = ((seed) => () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 })(451)
const pick = (list) => list[Math.floor(rng() * list.length)]
const HIGH = '\uD83D'
const LOW = '\uDE00'
const ASTRAL = '\u{1F600}'
const CHARS = ['a', 'b', 'z', '.', '-', ']', '[', '\\', '!', '^', '*', '?', '/', '\n', '\u2028', 'é', ASTRAL, '\u{1F4A9}', HIGH, LOW, '0']
const PIECES = [...CHARS, '*', '**', '***', '?', '??', '[', '[!', '[^', '[]', '[]]', '[!]]', ']', '\\', '\\]', '\\*', '\\?', '\\\\', 'a-z', 'z-a', '-', '[a-z]', '[z-a]', '[!a-c]', '[^]a]', '[a\\-z]', '[\\a-z]', `[${ASTRAL}]`, `[!${ASTRAL}]`, `[a-${ASTRAL}]`, `[${HIGH}${LOW}]`, `${HIGH}\\${LOW}`, `[${HIGH}\\${LOW}]`, `[${HIGH}-${LOW}]`, '[--a]', '[a--]', '[a-]', '[-a]', '[!-]', '[*?]', '.css', 'b.css', '[\\]]']
const NAME_CHARS = [...CHARS, 'x', 'c', ASTRAL + ASTRAL, '.css']

function genPattern() {
  let p = ''
  const k = 1 + Math.floor(rng() * 7)
  for (let i = 0; i < k; i++) p += pick(PIECES)
  return p
}
const randomName = () => { let s = ''; const k = Math.floor(rng() * 9); for (let i = 0; i < k; i++) s += pick(NAME_CHARS); return s }
// a name built from the pattern, so many of them match: `*` some characters, `?` one, `[` the next
// character or a random one, every other character itself
function nameFor(p) {
  const chars = Array.from(p)
  let s = ''
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i]
    if (c === '*') { const k = Math.floor(rng() * 3); for (let j = 0; j < k; j++) s += pick(NAME_CHARS) }
    else if (c === '?') s += pick(NAME_CHARS)
    else if (c === '\\') s += chars[++i] ?? ''
    else if (c === '[') { while (i < chars.length && chars[i] !== ']') i++; s += rng() < 0.5 ? pick(CHARS) : 'a' }
    else s += c
  }
  return s
}

// ── [same] ───────────────────────────────────────────────────────────────────────────────
{
  let pairs = 0
  let yes = 0
  let skipped = 0
  let patterns = 0
  let refused = 0
  const whyAgree = { n: 0, ok: 0 }
  const bad = []
  const badWhy = []
  for (let k = 0; k < 600; k++) {
    const g = genPattern()
    patterns++
    const old = compile(OLD_RE, g)
    const now = compile(fileGlobMatcher, g)
    if (old.why !== now.why) { badWhy.push([g, old.why, now.why]); continue }
    // and through the one entry check every reader asks (`tokenSourceEntryProblem`)
    if (!g.includes('/') && g !== '.' && g !== '..') {
      whyAgree.n++
      if ((tokenSourceEntryProblem(`d/${g}`)?.why ?? undefined) === old.why) whyAgree.ok++
      else badWhy.push([`d/${g}`, old.why, tokenSourceEntryProblem(`d/${g}`)?.why])
    }
    if (old.why !== undefined) { refused++; continue }
    const names = [nameFor(g), nameFor(g), nameFor(g), nameFor(g), randomName(), randomName(), randomName(), '']
    for (const name of names) {
      const t0 = performance.now()
      const want = old.m.test(name)
      if (performance.now() - t0 > 50) { skipped++; continue }
      pairs++
      const got = now.m.test(name)
      if (got) yes++
      if (got !== want) bad.push([g, name, want, got])
    }
  }
  expect(pairs >= 1000 && bad.length === 0, `[same] ${pairs} pattern/name pairs (${yes} match, ${pairs - yes} do not; ${skipped} skipped, the old expression over 50 ms): the matcher answers as #428's regular expression${bad.length ? ` — differs on ${J(bad.slice(0, 5))}` : ''}`)
  expect(refused >= 20 && badWhy.length === 0 && whyAgree.ok === whyAgree.n, `[same] ${patterns} patterns, ${refused} refused: each refused with the same words as before, also through tokenSourceEntryProblem (${whyAgree.ok}/${whyAgree.n})${badWhy.length ? ` — differs on ${J(badWhy.slice(0, 5))}` : ''}`)
  // every refusal the old expression made appeared among the generated patterns
  const seen = new Set()
  for (const g of ['a\\', '[ab', 'a[z-a]b', '[]', '[!]']) seen.add(compile(fileGlobMatcher, g).why)
  expect(J([...seen].sort()) === J(['a "\\" at the end', 'range out of order in character class', 'unclosed "["']), `[same] the three refusals are worded as before (${J([...seen].sort())})`)
  // which refusal wins when a pattern has two: the old expression read the pattern first and
  // compiled it after, so a reversed range is named only when nothing else is
  const order = [['[z-a]\\', 'a "\\" at the end'], ['[z-a][', 'unclosed "["'], ['[z-a]*', 'range out of order in character class']]
  expect(order.every(([g, why]) => compile(fileGlobMatcher, g).why === why && compile(OLD_RE, g).why === why), '[same] a reversed range is named after a "\\" at the end and an unclosed "["')
}

// ── [quirks] ─────────────────────────────────────────────────────────────────────────────
{
  const both = (g, name) => [OLD_RE(g).test(name), fileGlobMatcher(g).test(name)]
  const cases = [
    // [pattern, name, the answer, what it pins]
    ['*.css', 'a\nb.css', false, '`*` takes no line end'],
    ['*?*b', 'x\nb', true, 'a `?` can take the line end a `*` cannot (going back to the last `*` alone misses it)'],
    ['*?*?*b', 'xy\n\u2028b', true, 'two line ends, two `?`'],
    ['*[!a]*.css', 'q\u2028r.css', true, 'a negated class takes a line end'],
    ['*', '\r', false, 'a lone `*` takes no `\\r`'],
    [`${HIGH}\\${LOW}.css`, `${ASTRAL}.css`, true, 'a lone high and a lone low surrogate written apart are one code point'],
    [`[${HIGH}\\${LOW}].css`, `${ASTRAL}.css`, true, 'in a class too'],
    [`?.css`, `${ASTRAL}.css`, true, '`?` is one code point'],
    [`??.css`, `${ASTRAL}.css`, false, 'not two'],
  ]
  for (const [g, name, want, label] of cases) {
    const [o, n] = both(g, name)
    expect(o === want && n === want, `[quirks] ${J(g)} on ${J(name)}: ${want} — ${label} (old ${o}, new ${n})`)
  }
}

// ── [agree] ──────────────────────────────────────────────────────────────────────────────
// start and check walk (`expandGlobs`), staleness and `unscannedStyles.acknowledge` ask
// (`globMatches`): each reads what the old expression read, for patterns without a `/`
{
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-451-'))
  const WANTED = ['a.css', 'b.css', 'ab.css', 'a-b.css', ']a.css', '[a].css', '!.css', '^.css', 'a\\b.css', 'é.css', `${ASTRAL}.css`, `a${ASTRAL}.css`, 'z.css', '.css', 'aa.css', 'a.b.css', '*.css', '?.css', 'zz', 'a', '0.css', 'a\nb.css']
  fs.mkdirSync(path.join(root, 'd'))
  // a name this file system refuses (`*`, `?`, a line end on Windows) is left out
  const FILES = WANTED.filter((f) => { try { fs.writeFileSync(path.join(root, 'd', f), '/* t */\n'); return true } catch { return false } })
  const NO_LONE = PIECES.filter((p) => !p.includes(HIGH) && !p.includes(LOW) && !p.includes('/') && !p.includes('\u2028'))
  let n = 0
  const bad = []
  for (let k = 0; k < 150; k++) {
    let g = ''
    const parts = 1 + Math.floor(rng() * 4)
    for (let i = 0; i < parts; i++) g += pick(NO_LONE)
    if (g === '.' || g === '..') continue
    const old = compile(OLD_RE, nfc(g)).m
    const want = old ? FILES.filter((f) => old.test(nfc(f))).sort() : []
    const walked = expandGlobs([`d/${g}`], root).map((f) => path.basename(f)).sort()
    const asked = FILES.filter((f) => globMatches(`d/${g}`, `d/${f}`)).sort()
    n++
    if (J(walked) !== J(want) || J(asked) !== J(want)) bad.push([g, want, walked, asked])
  }
  expect(n >= 100 && bad.length === 0, `[agree] ${n} patterns over ${FILES.length} files: expandGlobs and globMatches read what the old expression read${bad.length ? ` — differs on ${J(bad.slice(0, 3))}` : ''}`)
}

// ── [time] ───────────────────────────────────────────────────────────────────────────────
// in a child process with a hard timeout: the old expression took about 440 s and 60 s here
{
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-451-time-'))
  const NAME = 'a'.repeat(200)
  fs.mkdirSync(path.join(root, 's'))
  fs.writeFileSync(path.join(root, 's', NAME), '/* t */\n')
  const code = `
    import { globMatches, expandGlobs, globMatchesAnyFile, tokenSourceEntryProblem } from ${J(MODEL)}
    const root = ${J(root)}
    const name = ${J(NAME)}
    const out = []
    for (const g of ['*a*a*a*a*a*ab.css', '*?*?*?*?*?*?b.css']) {
      const t0 = performance.now()
      const r = [tokenSourceEntryProblem('s/' + g), globMatches('s/' + g, 's/' + name), expandGlobs(['s/' + g], root).length, globMatchesAnyFile('s/' + g, root), globMatches('s/' + g, 's/' + name.slice(0, 199) + 'b.css')]
      out.push({ g, ms: performance.now() - t0, r })
    }
    console.log(JSON.stringify(out))
  `
  const t0 = Date.now()
  const res = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', timeout: 20000, killSignal: 'SIGKILL' })
  const wall = Date.now() - t0
  let out = null
  try { out = JSON.parse(res.stdout.trim()) } catch {}
  expect(res.status === 0 && out !== null, `[time] the child finished (status ${res.status}, signal ${res.signal}, ${wall} ms wall, hard timeout 20000 ms)${res.stderr ? ` — ${res.stderr.slice(0, 300)}` : ''}`)
  for (const x of out ?? []) {
    expect(x.ms < 1000 && J(x.r) === J([null, false, 0, false, true]), `[time] ${x.g} against a 200-character name: every reader answers in ${x.ms.toFixed(1)} ms (under 1000), no match, and a match when the name ends in b.css`)
  }
}

console.log(failures ? `\n${failures} failure(s)\n` : '\nall passed\n')
process.exit(failures ? 1 : 0)
