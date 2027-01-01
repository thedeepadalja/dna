#!/usr/bin/env node
/**
 * Issue #428 — a `tokenSources` file-name pattern is read as a glob.
 *
 *   `?` is exactly one character (never `/`), `[!…]` and `[^…]` are negated classes, every
 *   other character is literal as before. Before, `?` was a regular expression's "optional"
 *   (`a?.css` read `a.css`, a leading `?` did not compile) and `[!ab]` read "a, b or !".
 *
 *   [table]  `fileGlobRe`'s readers (`expandGlobs`, `globMatches`) agree on a table of patterns
 *   [bytes]  a pattern without `?`, `[!` or `[^` is read exactly as the old matcher read it
 *   [git]    `tokenSourcePathspec` (staleness) never lists fewer files than `globMatches` accepts
 *   [e2e]    `dna start` and `dna check` read `a?.css` as a glob
 *   [named]  an unclosed `[` and a `\` at the end are named; a leading `?` is no longer refused
 *   [escape] a backslash, `*` and `]` in a class, and `?` as a code point, are read as a glob does
 *
 * KILLS (each applied once):
 *   G1  `?` is left to the regular expression (the `[^/]` replacement removed)
 *   G2  `[!…]` is not negated
 *   G3  `[^…]` has its `^` escaped
 *   G5  a backslash is a regular expression's again (`\w`, `\d`), or one at the end is silent
 *   G6  `*` or `?` inside a class is not itself
 *   G7  a `]` right after `[` is not a member (`[]a]`)
 *   G8  the `u` flag is dropped (`?` is a UTF-16 unit, not a code point)
 *   G10 `?` or a negated class built as `[^…]` (caught on Node 18 only: its `u` flag misses a
 *       code point outside the BMP there)
 *   G9  `tokenSourcePathspec` hands git a name holding `?` as it is (git's `?` is a byte)
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { expandGlobs, globMatches, tokenSourcePathspec, tokenSourceEntryProblem, tokenSourcePathspecProblem } from '../core/model.mjs'
import { runStart } from '../core/start.mjs'
import { runLint } from '../core/index.mjs'

let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
const J = JSON.stringify
async function quietly(fn) { const orig = console.log; console.log = () => {}; try { return await fn() } finally { console.log = orig } }
const write = (root, rel, text) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), text) }

console.log('\nglob-translation (issue #428) — ? and [!…] / [^…] in a tokenSources file name')

const FILES = ['a.css', 'ab.css', 'ax.css', '.css', 'abc.css', 'c.css', '!.css', '^.css', 'b.css', 'a?.css', 'a.scss', 'a1.css', 'a2.css', 'x.css', 'a\u00e9.css']
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-428-'))
for (const f of FILES) write(root, `styles/${f}`, '/* t */\n')

// ── [table] ──────────────────────────────────────────────────────────────────────────────
// pattern → the files it reads (of FILES), as a glob reads them
const TABLE = [
  ['styles/a?.css', ['a1.css', 'a2.css', 'ab.css', 'ax.css', 'a?.css', 'a\u00e9.css'], 'a?.css: a plus one character — not a.css (the old reading)'],
  ['styles/?.css', ['!.css', '^.css', 'a.css', 'b.css', 'c.css', 'x.css'], '?.css: one character (it did not compile)'],
  ['styles/??.css', ['a1.css', 'a2.css', 'ab.css', 'ax.css', 'a?.css', 'a\u00e9.css'], '??.css: two characters'],
  ['styles/a??.css', ['abc.css'], 'a??.css'],
  ['styles/[!ab].css', ['!.css', '^.css', 'c.css', 'x.css'], '[!ab].css: not a, not b — `!` is not a member'],
  ['styles/[^ab].css', ['!.css', '^.css', 'c.css', 'x.css'], '[^ab].css: the same, `^` is not a member'],
  ['styles/[ab].css', ['a.css', 'b.css'], '[ab].css: a class, as before'],
  ['styles/[a-b]?.css', ['ab.css', 'a1.css', 'a2.css', 'ax.css', 'a?.css', 'a\u00e9.css'], '[a-b]?.css: a range and one character'],
  ['styles/a[!b].css', ['a1.css', 'a2.css', 'a?.css', 'ax.css', 'a\u00e9.css'], 'a[!b].css: a, then one character that is not b (ab.css is out)'],
  ['styles/a[^b]*.css', ['a1.css', 'a2.css', 'a?.css', 'ax.css', 'a\u00e9.css'], 'a[^b]*.css: a, then not b (abc.css, ab.css are out)'],
  ['styles/a\\?.css', ['a?.css'], 'a\\?.css: a backslash makes the ? literal'],
  ['styles/*.css', FILES.filter((f) => f.endsWith('.css')).sort(), '*.css: unchanged'],
]
for (const [pat, want, label] of TABLE) {
  const walked = expandGlobs([pat], root).map((f) => path.relative(root, f).split(path.sep).join('/').replace(/^styles\//, '')).sort()
  const matched = FILES.filter((f) => globMatches(pat, `styles/${f}`)).sort()
  expect(J(walked) === J([...want].sort()), `[table] ${label}: expandGlobs reads ${J(want)} (${J(walked)})`)
  expect(J(matched) === J(walked), `[table] ${pat}: globMatches agrees with expandGlobs (${J(matched)})`)
}
// `?` is never `/`
expect(!globMatches('s/a?.css', 's/a/.css') && !globMatches('**/a?.css', 'x/a/.css'), '[table] ? does not match "/"')
expect(globMatches('**/a?.css', 'x/y/ab.css') && !globMatches('**/a?.css', 'x/y/a.css'), '[table] ** then a?.css')

// ── [bytes] ──────────────────────────────────────────────────────────────────────────────
// the matcher as it was on dev, for a pattern with no `?`, `[!` or `[^`
const OLD = (g) => new RegExp('^' + g.replace(/[.+^${}()|]/g, '\\$&').replace(/\*/g, '.*') + '$')
const SAME = ['*.css', 'tailwind.config.*', 'tokens.*.json', '[ab]*.css', '[a-c].css', 'x[0-9].css', 'a+b.css', 'a(b).css', 'a{b}.css', '*', 'a$b.css', 'a|b.css', '[a.b].css', 'tok-*-[xy].json', '*.config.{js,ts}', 'a^b.css', '[a-c-].css', '[-a].css', 'a-b.css', 'a b.css', 'x[a-z0-9_].css', '[a^].css', '[a$].css', '[(a)].css', '[a{1}].css', '[a|b].css', 'a.b.css', '**.css', 'a**b.css', '***', 'a*b**c.css', '*a*.css', '**a**']
const SAMPLE = [...new Set([...FILES, 'tailwind.config.js', 'tokens.dark.json', 'x5.css', 'x_.css', 'a b.css', '-.css', '$.css', '(.css', '{.css', '|.css', '^.css', 'a+b.css', 'a(b).css', 'a{b}.css', 'a$b.css', 'a|b.css', 'a.css', '*.css', 'tok-1-x.json', 'tok--y.json', 'a^b.css', 'a.b.css', 'a]b.css', ']a.css', 'k.config.{js,ts}'])] // generic-ok: test fixture file names
const base = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-428-bytes-'))
for (const f of SAMPLE) write(base, `d/${f}`, '/* t */\n')
for (const g of SAME) {
  const old = SAMPLE.filter((f) => OLD(g).test(f)).sort()
  const now = SAMPLE.filter((f) => globMatches(`d/${g}`, `d/${f}`)).sort()
  const walked = expandGlobs([`d/${g}`], base).map((f) => path.basename(f)).sort()
  expect(J(old) === J(now) && J(now) === J(walked), `[bytes] ${g}: read exactly as before (${now.length} files)`)
}

// ── [git] ────────────────────────────────────────────────────────────────────────────────
// the pathspec lists at least what `globMatches` accepts: ask real git
const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-428-git-'))
const gitIn = (...a) => execFileSync('git', a, { cwd: repo, encoding: 'utf8', env: { ...process.env, GIT_LITERAL_PATHSPECS: '' } })
gitIn('init', '-q'); gitIn('config', 'maintenance.auto', 'false'); gitIn('config', 'gc.auto', '0')
const WIDE = [...FILES, 'sub/ab.css', 'sub/deep/ax.css', 'sub/c.css', 'sub/a\u00e9.css']
for (const f of WIDE) write(repo, `styles/${f}`, '/* t */\n')
gitIn('add', '-A')
// -z: git quotes a name holding a non-ASCII character unless it is told not to
const listed = (spec) => new Set(gitIn('ls-files', '-z', '--', spec).split('\0').filter(Boolean))
for (const [pat] of TABLE.concat([['styles/**/a?.css'], ['styles/**/[!ab].css']])) {
  const spec = tokenSourcePathspec(pat)
  const lines = spec === null ? new Set() : listed(spec)
  const must = WIDE.map((f) => `styles/${f}`).filter((f) => globMatches(pat, f))
  expect(spec !== null && must.every((f) => lines.has(f)), `[git] ${pat}: git lists every file globMatches accepts (${must.length}) through ${spec}`)
}

// ── [named] ──────────────────────────────────────────────────────────────────────────────
expect(tokenSourceEntryProblem('styles/?.css') === null && tokenSourcePathspecProblem('styles/?.css') === null, '[named] a leading ? is a pattern dna reads (#402 refused it)')
expect(tokenSourceEntryProblem('styles/a?.css') === null, '[named] a? is a pattern dna reads')
for (const bad of ['styles/[ab.css', 'styles/a[!.css', 'styles/[!].css', 'styles/[^.css', 'styles/a[].css', 'styles/a[]b.css']) {
  expect(tokenSourceEntryProblem(bad)?.why === 'unclosed "["', `[named] ${bad}: still named as an unclosed "["`)
}

// ── [escape] ─────────────────────────────────────────────────────────────────────────────
{
  const esc = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-428-esc-'))
  const names = ['aw.css', 'ad.css', 'ab.css', 'a1.css', 'a.css', 'a\\.css', 'a$.css', 'a].css', ']a.css', ']].css', '*.css', '..css', '.css', 'a*.css', 'a*x.css', 'a?.css', 'a\u{1F600}.css', 'a\u{1F600}\u{1F600}.css', '\u{1F600}\u{1F600}.css', 'aé.css', 'aa.css', 'a-.css', 'b.css', 'c.css']
  for (const f of names) write(esc, `esc/${f}`, '/* t */\n')
  const read = (pat) => expandGlobs([pat], esc).map((f) => path.basename(f)).sort()
  const agree = (pat) => J(names.filter((f) => globMatches(pat, `esc/${f}`)).sort()) === J(read(pat))
  const CASES = [
    // [pattern, files read, what it pins]
    ['esc/a\\w.css', ['aw.css'], '\\w is a "w" (a regular expression read it as any word character: ab.css, a1.css…)'],
    ['esc/a\\d.css', ['ad.css'], '\\d is a "d" (not a digit: a1.css)'],
    ['esc/a\\\\.css', ['a\\.css'], '\\\\ is one backslash'],
    ['esc/a\\.css', ['a.css'], '\\. is a dot, as before'],
    ['esc/a\\*.css', ['a*.css'], '\\* is a star'],
    ['esc/a\\?.css', ['a?.css'], '\\? is a question mark'],
    ['esc/a\\$.css', ['a$.css'], '\\$ is a dollar'],
    ['esc/[*].css', ['*.css'], '[*] is a star (it read "." and "*": ..css)'],
    ['esc/[?].css', [], '[?] is a question mark (no file of one character)'],
    ['esc/a[!b].css', ['a$.css', 'a*.css', 'a-.css', 'a1.css', 'a?.css', 'a\\.css', 'a].css', 'aé.css', 'a\u{1F600}.css', 'aa.css', 'ad.css', 'aw.css'].sort(), 'a[!b].css: a negated class takes a code point outside the BMP too (on Node 18 `[^b]` would not)'],
    ['esc/a\\**.css', ['a*.css', 'a*x.css'], 'a\\** is a, a star, then any run: an escaped star is not part of a run (#431: a*x.css is read, so the second star is not dropped)'],
    ['esc/a***.css', names.filter((f) => f.startsWith('a') && f.endsWith('.css') && f.length >= 5).sort(), 'a***.css reads what a*.css does'],
    ['esc/a[*?]*.css', ['a*.css', 'a*x.css', 'a?.css'], 'a[*?]*.css: a class of * and ?'],
    ['esc/[]a].css', ['a.css'], '[]a] is "]" or "a": a.css'],
    ['esc/[]a]*.css', [']].css', ']a.css', 'a.css', 'a$.css', 'a*.css', 'a*x.css', 'a?.css', 'a\\.css', 'a].css', 'a-.css', 'a1.css', 'aé.css', 'a\u{1F600}.css', 'a\u{1F600}\u{1F600}.css', 'aa.css', 'ab.css', 'ad.css', 'aw.css'].sort(), '[]a]*.css'],
    ['esc/[!]a]*.css', ['*.css', '..css', 'b.css', 'c.css', '\u{1F600}\u{1F600}.css'], '[!]a]*.css: not "]" and not "a"'],
    ['esc/[^]a]*.css', ['*.css', '..css', 'b.css', 'c.css', '\u{1F600}\u{1F600}.css'], '[^]a]*.css: the same'],
    ['esc/a?.css', ['a$.css', 'a*.css', 'a-.css', 'a1.css', 'a?.css', 'a\\.css', 'a].css', 'aé.css', 'a\u{1F600}.css', 'aa.css', 'ab.css', 'ad.css', 'aw.css'].sort(), '? is one code point: a\u{1F600}.css (two UTF-16 units) is read, a\u{1F600}\u{1F600}.css is not'],
    ['esc/??.css', ['\u{1F600}\u{1F600}.css'].concat(['a$.css', 'a*.css', 'a-.css', 'a1.css', 'a?.css', 'a\\.css', 'a].css', 'aé.css', 'a\u{1F600}.css', 'aa.css', 'ab.css', 'ad.css', 'aw.css', ']].css', ']a.css']).sort(), '?? is two code points'],
  ]
  for (const [pat, want, label] of CASES) {
    expect(J(read(pat)) === J([...want].sort()) && agree(pat), `[escape] ${pat}: ${label} (${J(read(pat))})`)
  }
  // a \ at the end, an unclosed [ and the empty-first-] class are named, and read nothing
  for (const [pat, why] of [['esc/a\\', 'a "\\" at the end'], ['esc/\\', 'a "\\" at the end'], ['esc/a[].css', 'unclosed "["'], ['esc/a[\\].css', 'unclosed "["'], ['esc/[a', 'unclosed "["']]) {
    expect(tokenSourceEntryProblem(pat)?.why === why && !read(pat).length && !globMatches(pat, 'esc/a'), `[escape] ${pat}: named (${why}) and reads nothing`)
  }
  expect(tokenSourcePathspecProblem('esc/a\\') === 'not a pattern dna reads: a "\\" at the end' && tokenSourcePathspec('esc/a\\') === null, '[escape] staleness gives git no pathspec for a trailing "\\"')
  // ? and [ in the directory part are literal (a [id] folder, a ?-named folder)
  write(esc, '[id]/a.css', '/* t */\n')
  write(esc, 'q?/a.css', '/* t */\n')
  write(esc, 'qx/b.css', '/* t */\n')
  expect(J(expandGlobs(['[id]/*.css'], esc).map((f) => path.relative(esc, f))) === J(['[id]/a.css']) && globMatches('[id]/*.css', '[id]/a.css') && !globMatches('[id]/*.css', 'i/a.css'), '[escape] a [id] folder in the directory part is literal')
  expect(J(expandGlobs(['q?/*.css'], esc).map((f) => path.relative(esc, f))) === J(['q?/a.css']) && !globMatches('q?/*.css', 'qx/b.css'), '[escape] a ? in the directory part is literal')
  write(repo, '[id]/a.css', '/* t */\n')
  gitIn('add', '-A')
  const spec = tokenSourcePathspec('[id]/*.css')
  expect(spec !== null && listed(spec).has('[id]/a.css'), `[escape] git lists a file in a [id] folder through ${spec}`)
}

// ── [runs] ───────────────────────────────────────────────────────────────────────────────
// a run of `*` is one `*`: `.*.*.*…` backtracked for seconds on a name that does not match,
// and a pre-commit hook would hang. (A pattern like `*a*a*a…` is the follow-up's: a linear matcher.)
{
  const name = `s/${'a'.repeat(100)}.css`
  const t0 = Date.now()
  const no = globMatches('s/******b.css', name)
  const yes = globMatches('s/**********a.css', name)
  const ms = Date.now() - t0
  expect(no === false && yes === true && ms < 500, `[runs] s/******b.css on a 100-character name answers in ${ms} ms (under 500)`)
  expect(globMatches('s/a***b.css', 's/ab.css') && globMatches('s/a***b.css', 's/axxb.css') && !globMatches('s/a***b.css', 's/axxc.css'), '[runs] a run of * reads as one *')
}

// ── [e2e] ────────────────────────────────────────────────────────────────────────────────
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-428-e2e-'))
  write(tmp, 'styles/a.css', ':root{--dot:#aa0000}\n.x{color:var(--dot)}\n')
  write(tmp, 'styles/ab.css', ':root{--qq:#00aa00}\n.y{color:var(--qq)}\n')
  write(tmp, 'styles/c.css', ':root{--cee:#0000aa}\n.z{color:var(--cee)}\n')
  write(tmp, 'ds-lint.config.json', J({ includePaths: ['styles'], tokenSources: ['styles/a?.css'] }))
  await quietly(() => runStart({ yes: true, root: tmp }))
  const id = fs.readFileSync(path.join(tmp, '.dna/identity.yaml'), 'utf8')
  expect(/#00aa00/i.test(id) && !/#aa0000/i.test(id), `[e2e] dna start records --qq (ab.css) and not --dot (a.css)`)
  const lint = await quietly(() => runLint({ root: tmp, audit: true }))
  expect(!JSON.stringify(lint).includes('is not a pattern dna reads'), '[e2e] dna check names no entry as unreadable')
  // a leading ? and a negated class, through the same reader
  const set = (list) => { write(tmp, 'ds-lint.config.json', J({ includePaths: ['styles'], tokenSources: list })) }
  set(['styles/?.css'])
  await quietly(() => runStart({ yes: true, root: tmp, force: true }))
  const id2 = fs.readFileSync(path.join(tmp, '.dna/identity.yaml'), 'utf8')
  expect(/#aa0000/i.test(id2) && /#0000aa/i.test(id2) && !/#00aa00/i.test(id2), '[e2e] styles/?.css reads a.css and c.css, not ab.css')
  set(['styles/[!a]*.css'])
  await quietly(() => runStart({ yes: true, root: tmp, force: true }))
  const id3 = fs.readFileSync(path.join(tmp, '.dna/identity.yaml'), 'utf8')
  expect(/#0000aa/i.test(id3) && !/#aa0000/i.test(id3) && !/#00aa00/i.test(id3), '[e2e] styles/[!a]*.css reads c.css only')
}

console.log(failures ? `\n${failures} failure(s)\n` : '\nall passed\n')
process.exit(failures ? 1 : 0)
