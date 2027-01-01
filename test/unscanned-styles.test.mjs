#!/usr/bin/env node
/**
 * Issue #286 — `dna doctor` names the style-bearing files dna does not scan.
 *
 * `dna check` and `dna start` read what is under `includePaths` and has a resolver, and
 * the token sources. A page at the repository root, or a `.html` file anywhere, was never
 * mentioned. One reading (`unscannedStyles`, core/unscanned.mjs) now lists those files
 * with what was counted in each and why it is not checked — in `dna doctor`, `--json` and
 * `dna_doctor` — and `dna start` prints one pointer line.
 *
 * Covers: listed / not listed for each reason; a scanned file, a token source, a file
 * with nothing style-bearing, an ignored file and one under node_modules never listed, in
 * a git checkout and outside one; git never run outside a checkout, and its failure
 * falling back to the walk; every count, by the documented rules; a file with only
 * `<link>`s not listed; files dna could read reported per directory (nested directories,
 * a directory holding a scanned file, a `*` in includePaths, mixed reasons); both limits; unreadable
 * and binary files; acknowledging (by path, by glob, without a reason, stale, repeated,
 * malformed); the pointer line; text, `--json` and MCP agreeing; a project with nothing
 * to report saying nothing at all; `dna check` saying nothing; and that nothing is written.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { runDoctor, formatDoctor, loadConfig, expandGlobs, RESOLVERS } from '../core/index.mjs'
import { unscannedStyles, unscannedSummary, unscannedGroups, isStyleBearing, countStyles, describeCounts, readUnscannedStyles, GIT_LIST_TIMEOUT_MS, MAX_FILES, MAX_FILE_BYTES, WALK_SKIP_DIRS, STYLE_EXTENSIONS } from '../core/unscanned.mjs'
import { globMatches } from '../core/model.mjs'
import { doctorToolGroup } from '../mcp/tools/doctor-tools.mjs'
import { loadDefaultTypescript } from '../core/ts-capability.mjs'
import { setEngine } from '../core/engine.mjs'
// #694: learned is the default engine now; this test is about the old engine's behaviour, so it pins it
setEngine('old')
import { oldEngine } from './fixtures/old-engine.mjs'
// #330 — the readers this file calls directly (outside a command) use the typescript found from here
await loadDefaultTypescript()

const DNA_BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'dna.mjs')
let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
const J = (v) => JSON.stringify(v)
console.log('\nunscanned-styles (issue #286) — dna doctor names the style-bearing files dna does not scan; dna start points at it')

const tmps = []
const mk = (name) => { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `dna-unscanned-${name}-`))); tmps.push(d); return d }
const w = (root, rel, text) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), text) }
const dnaIn = (root, env) => (args) => {
  const r = spawnSync(process.execPath, [DNA_BIN, ...oldEngine(args)], { cwd: root, encoding: 'utf8', ...(env ? { env } : {}) })
  return { out: r.stdout, err: r.stderr, code: r.status }
}
const git = (root, ...args) => spawnSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', ...args], { cwd: root, encoding: 'utf8' })
const unscannedCheck = async (root) => (await runDoctor({ root })).checks.find((c) => c.id === 'unscanned-styles')
const reading = (root) => unscannedStyles(root, loadConfig(root))
// The unscanned-styles line of the doctor text and the lines under it (up to the next check).
const section = (out) => {
  const lines = out.split('\n')
  const i = lines.findIndex((l) => /^ {2}. unscanned-styles: /.test(l))
  if (i === -1) return []
  let j = i + 1
  while (j < lines.length && /^ {6}/.test(lines[j])) j++
  return lines.slice(i, j)
}
// Every file under `root` with its bytes — to show that a command wrote nothing.
const snapshot = (root) => {
  const out = {}
  const walk = (d) => { for (const e of fs.readdirSync(path.join(root, d), { withFileTypes: true })) { const rel = path.join(d, e.name); if (e.isDirectory()) { if (e.name !== '.git') walk(rel) } else out[rel] = fs.readFileSync(path.join(root, rel)).toString('base64') } }
  walk('')
  return J(out)
}
const POINTER = (n, shown = '') => `  ℹ ${n} style-bearing file${n === 1 ? '' : 's'}${shown} ${n === 1 ? 'is' : 'are'} not checked — run \`dna doctor\``
// #298 — the text: a short headline, the reason a file is not checked once per group of rows, two short fix lines.
// (`detail` and `fix` of the check — `--json`, MCP — are the long sentences they were: WALKED / FROM_GIT / LOOKED below.)
const FIX = [
  '      fix: to have a file checked, put it under includePaths (dna reads stylesheets and JS/TS, not markup)',
  '           to leave one out, add { "path": "<file or glob>", "reason": "…" } to "unscannedStyles.acknowledge"',
]
const WALKED = 'files from a directory walk: dot-directories, node_modules and build directories skipped'
const FROM_GIT = 'files from git: tracked, or untracked and not ignored'
const LOOKED = 'files of a type that can carry styles, read by neither `dna check` nor `dna start`, looked at'
const HEAD = (n, shown = '') => `  ⚠ unscanned-styles: ${n} style-bearing files${shown} are not checked`
const LOOKED_ROW = (looked, from) => `      ${looked} files looked at (${from}); a file listed here is not read for the identity either`
// every row of the text with its group's reason, in path order: `path — what was counted — not checked: why`
const rowsOf = (u) => unscannedGroups(u).flatMap((g) => g.rows.map((r) => `${r.path} — ${r.text} — not checked: ${g.reason}`)).sort((x, y) => (x.split(' — ')[0] < y.split(' — ')[0] ? -1 : 1))

// ── 1. the counting rules, on text ────────────────────────────────────────────────────
const PAGE = [
  '<!doctype html>',
  '<html><head>',
  '<link rel="preconnect" href="https://fonts.example.com">',                     // a font host, but nothing is loaded: not a font link
  '<link rel="stylesheet" href="https://fonts.example.com/css?family=A">',        // font link 1
  '<link href="/type/a.woff2" rel="preload" as="font">',                          // font link 2 (a font file)
  '<link rel="stylesheet" href="/site.css">',                                     // stylesheet link 1
  '<link rel="icon" href="/favicon.png">',
  '<style>',
  '  @import url("https://fonts.example.com/css?family=B");',                     // font @import 1
  '  @import "other.css";',
  '  /* .x { margin: 99px; color: #999999; } */',                                 // a comment: nothing
  '  #abc { color: #abc; padding: 4px 8px; }',                                    // the selector is not a colour; value: 1 colour, 2 px
  '  @media (max-width: 600px) { .a { margin: 1.5px; } }',                        // the query is not a value; 1 px
  '  .b { background: rgba(0, 0, 0, .5); border: 1px solid hsl(0 0% 0%) }',       // 2 colours, 1 px
  '  @font-face { font-family: X; src: url(/type/x.woff2); }',                    // @font-face 1
  '  .c { width: 10em; line-height: 1.5; color: red; }',                          // other units, unitless, named colour: nothing
  '</style>',
  '</head><body>',
  '<p style="margin: 12px; color: #ff0000">a</p>',                                // attribute 1: 1 px, 1 colour
  "<p STYLE='padding:0px'>b</p>",                                                 // attribute 2: 1 px
  '<p data-style="margin: 77px">c</p>',                                           // not the style attribute
  '<p>style = "margin: 66px"</p>',                                                // not directly followed by a quote
  '<style media="print">p { font-size: 9px }</style>',                            // block 2: 1 px
  '</body></html>',
  '',
].join('\n')
const PAGE_COUNTS = { styleBlocks: 2, styleAttrs: 2, pxLiterals: 7, colorLiterals: 4, stylesheetLinks: 1, fontLinks: 2, fontImports: 1, fontFaces: 1 }
const SHEET = ['/* a: 1px */', '.x { margin: 5px 6px; color: #123456; }', '.y { color: var(--ink) }', '@font-face { font-family: Y; src: url(y.woff); }', ''].join('\n')
const SHEET_COUNTS = { declarations: 5, pxLiterals: 2, colorLiterals: 1, fontImports: 0, fontFaces: 1 }
{
  expect(J(countStyles(PAGE, 'markup')) === J(PAGE_COUNTS), `[count] a page: every count by the documented rules (got ${J(countStyles(PAGE, 'markup'))})`)
  expect(describeCounts(PAGE_COUNTS) === '2 <style> blocks, 2 style= attributes, 7 px literals, 4 colour literals, 1 stylesheet link, 2 font links, 1 font @import, 1 @font-face', `[count] ...and the words for them (got ${describeCounts(PAGE_COUNTS)})`)
  expect(J(countStyles(SHEET, 'stylesheet')) === J(SHEET_COUNTS), `[count] a stylesheet: declarations and the literals in their values (got ${J(countStyles(SHEET, 'stylesheet'))})`)
  expect(describeCounts(SHEET_COUNTS) === '5 declarations, 2 px literals, 1 colour literal, 1 @font-face', '[count] a zero count is not printed')
  const one = (text, kind = 'markup') => { const c = countStyles(text, kind); return `${c.styleBlocks ?? '-'}/${c.styleAttrs ?? '-'}/${c.pxLiterals}/${c.colorLiterals}` }
  expect(one('<i style="top:1px">') === '0/1/1/0' && one('<i xstyle="top:1px">') === '0/0/0/0' && one('<i my-style="top:1px">') === '0/0/0/0' && one('el.style="top:1px"') === '0/0/0/0' && one('$style="top:1px"') === '0/0/0/0', '[count] style= counts only as a name of its own (not after a letter, -, . or $)')
  expect(one('<i :style="{ top: \'1px\' }">') === '0/1/1/0' && one('<i style={{ top: "2px", color: "#fff" }} />') === '0/1/1/1' && one('<i style={s} />') === '0/1/0/0', '[count] a bound and a JSX style attribute count, with the literals inside')
  expect(one('<i style="top: 1px;">2px #fff rgb(0,0,0)</i>') === '0/1/1/0', '[count] a literal outside a style attribute or block is not counted')
  expect(one('<style>.a{top:1px}') === '1/0/1/0', '[count] an unclosed <style> block runs to the end of the file')
  expect(one('<i style="a: &#8212; #12 #12345 #1234567 #123456789 a#fff">') === '0/1/0/0', '[count] an entity, and a hex of another length or inside a word, is not a colour')
  expect(one('<i style="a: #fff #ffff #ffffff #ffffffff">') === '0/1/0/4', '[count] hex colours of 3, 4, 6 and 8 digits')
  expect(one('<i style="a: 1px .5px 0.25px -3px 12PX">') === '0/1/5/0' && one('<i style="a: 1pxx x1px 1.px 3pt 4 5em a.6px #1px">') === '0/1/0/0', '[count] px literals: a number directly followed by px, and nothing else')
  expect(one('<i style="a: rgb(1 2 3) RGBA(1,2,3,1) hsl(1 2% 3%) hsla(1,2%,3%,1) hwb(1 2% 3%) lab(1 2 3) lch(1 2 3) oklab(1 2 3) oklch(1 2 3) color(srgb 1 1 1)">') === '0/1/0/10' && one('<i style="a: color-mix(in srgb, red, blue) var(--rgb) background-color(x) xrgb(1)">') === '0/1/0/0', '[count] the ten colour functions, by name')
  expect(countStyles('@import url(https://fonts.example.com/a.css);\n@import "b.css";\n@import "/c/d.woff2"\n@font-face{} @font-face {}', 'stylesheet').fontImports === 2 && countStyles('@font-face{} @font-face {} @font-faces', 'stylesheet').fontFaces === 2, '[count] font @imports and @font-face')
  expect(countStyles('<link rel="stylesheet preload" href=a.css><link rel=stylesheet href=b.css><link rel="dns-prefetch" href="//fonts.example.com"><LINK REL="STYLESHEET" HREF="https://use.typekit.net/x.css">', 'markup').stylesheetLinks === 2 && countStyles('<link rel="dns-prefetch" href="//fonts.example.com"><LINK REL="STYLESHEET" HREF="https://use.typekit.net/x.css">', 'markup').fontLinks === 1, '[count] links: unquoted and upper-case attributes; a font link is not also a stylesheet link')
  const LINKS = countStyles('<link rel="stylesheet" href="/site.css"><link rel="stylesheet" href="https://fonts.example.com/css">', 'markup')
  expect(LINKS.stylesheetLinks === 1 && LINKS.fontLinks === 1 && isStyleBearing(LINKS) === false && isStyleBearing(PAGE_COUNTS) && isStyleBearing(SHEET_COUNTS), '[bearing] links alone do not make a file style-bearing')
  expect(['styleBlocks', 'styleAttrs', 'fontImports', 'fontFaces', 'pxLiterals', 'colorLiterals'].every((k) => isStyleBearing({ ...LINKS, stylesheetLinks: 0, fontLinks: 0, [k]: 1 })) && isStyleBearing({ declarations: 1, pxLiterals: 0, colorLiterals: 0, fontImports: 0, fontFaces: 0 }) && !isStyleBearing({ declarations: 0, pxLiterals: 0, colorLiterals: 0, fontImports: 0, fontFaces: 0 }), '[bearing] ...a <style> block, a style= attribute, a font @import, @font-face or a declaration does')
  expect(J(Object.values(countStyles('', 'markup'))) === J([0, 0, 0, 0, 0, 0, 0, 0]) && J(Object.values(countStyles('<p class="p-4 text-red-500">12px #fff</p>', 'markup'))) === J([0, 0, 0, 0, 0, 0, 0, 0]), '[count] class names and loose text count nothing')
}

// ── 2. a project, outside a git checkout ──────────────────────────────────────────────
const CONFIG = { includePaths: ['ui'], excludePaths: ['ui/skip', 'legacy'], tokenSources: ['tokens/base.css'] }
const config = (root, key) => w(root, 'ds-lint.config.json', J({ ...CONFIG, ...(key === undefined ? {} : { unscannedStyles: key }) }))
const plant = (root) => {
  config(root)
  w(root, 'tokens/base.css', ':root { --ink: #112233; --pad: 8px; }\n')                         // a token source: read, never listed
  w(root, 'ui/a.css', '.a { color: var(--ink); padding: 8px; font-size: 14px; }\n.a2 { padding: 8px; font-size: 14px; }\n') // scanned
  w(root, 'ui/b.tsx', 'export const B = () => <div style={{ padding: "8px" }} className="p-2" />\n') // scanned
  w(root, 'page.html', PAGE)                                                                    // outside includePaths; no resolver
  w(root, 'ui/widget.vue', '<template><div :style="{ color: \'#112233\' }">x</div></template>\n<style scoped>.w { padding: 6px; }</style>\n') // no resolver, nothing else
  w(root, 'ui/skip/old.css', '.o { top: 2px }\n.o2 { top: 2px }\n')                              // excluded: read by neither tool (#299 — dna start used to read it), so listed
  w(root, 'ui/skip/note.vue', '<b style="top:2px">x</b>\n')                                    // excluded, and of a type dna start does not read: listed
  w(root, 'other/extra.css', SHEET)                                                             // outside includePaths, nothing else
  w(root, 'legacy/x.html', '<b style="left:3px">x</b>\n')                                       // all three
  w(root, 'other/Card.tsx', 'export const C = (s) => <><div style={{ padding: "3px", color: "#000" }} /><div style={s} /></>\n')
  w(root, 'other/mail.js', 'export const html = `<td style="padding: 20px; background: #fafafa">hi</td>`\nconst style = { margin: "40px" }\nel.style="margin:50px"\n')
  w(root, 'other/plain.html', '<p class="p-4">nothing counted: 12px #fff</p>\n')                // of a style type, nothing style-bearing
  w(root, 'other/tool.js', 'export const n = 1\n')
  w(root, 'other/links.html', '<link rel="stylesheet" href="/site.css">\n<link rel="stylesheet" href="https://fonts.example.com/css?family=A">\n') // links alone: not style-bearing
  w(root, 'other/notes.md', '<p style="margin: 1px">not a type that is looked at</p>\n')
  w(root, 'other/data.json', '{ "a": "<p style=\\"margin: 1px\\">" }\n')
  w(root, 'node_modules/pkg/x.html', '<p style="margin: 1px">x</p>\n')
  w(root, 'dist/out.html', '<p style="margin: 1px">x</p>\n')
  w(root, 'ui/build/gen.html', '<p style="margin: 1px">x</p>\n')
  w(root, '.cache/x.html', '<p style="margin: 1px">x</p>\n')
}
const OUT = 'not checked: outside includePaths'
// other/Card.tsx, other/extra.css and other/mail.js are of types dna reads: one row for their directory
const EACH = '(`--json` names each)'
const ROWS = [
  `legacy/x.html — 1 style= attribute, 1 px literal — ${OUT}; excluded by excludePaths; no resolver for .html`,
  `other/ — 3 style-bearing files ${EACH}: 3 style= attributes, 5 declarations, 4 px literals, 3 colour literals, 1 @font-face — ${OUT}`,
  `page.html — ${describeCounts(PAGE_COUNTS)} — ${OUT}; no resolver for .html`,
  'ui/skip/note.vue — 1 style= attribute, 1 px literal — not checked: excluded by excludePaths; no resolver for .vue',
  'ui/skip/old.css — 2 declarations, 2 px literals — not checked: excluded by excludePaths', // #299: listed, now that dna start honours excludePaths
  'ui/widget.vue — 1 <style> block, 1 style= attribute, 1 px literal, 1 colour literal — not checked: no resolver for .vue',
]
// the same rows as printed: under the reason they share, which is said once
const LINES = [
  '      outside includePaths; excluded by excludePaths; no resolver for .html:',
  '          legacy/x.html — 1 style= attribute, 1 px literal',
  '      outside includePaths:',
  `          other/ — 3 style-bearing files ${EACH}: 3 style= attributes, 5 declarations, 4 px literals,`,
  '              3 colour literals, 1 @font-face',
  '      outside includePaths; no resolver for .html:',
  '          page.html — 2 <style> blocks, 2 style= attributes, 7 px literals, 4 colour literals, 1 stylesheet link,',
  '              2 font links, 1 font @import, 1 @font-face',
  '      excluded by excludePaths; no resolver for .vue:',
  '          ui/skip/note.vue — 1 style= attribute, 1 px literal',
  '      excluded by excludePaths:',
  '          ui/skip/old.css — 2 declarations, 2 px literals',
  '      no resolver for .vue:',
  '          ui/widget.vue — 1 <style> block, 1 style= attribute, 1 px literal, 1 colour literal',
]
const tmp = mk('main')
plant(tmp)
const dna = dnaIn(tmp)
const started = dna(['start'])
const identityPath = path.join(tmp, '.dna/identity.yaml')
const identity0 = fs.readFileSync(identityPath, 'utf8')
{
  expect(started.code === 0 && fs.existsSync(identityPath), `[start] dna start wrote an identity (exit ${started.code})`)
  const before = snapshot(tmp)
  const text = dna(['doctor'])
  const got = section(text.out)
  // 11 looked at: the 8 reported, and other/plain.html, other/tool.js and other/links.html, which are not style-bearing
  // (#299: every count in this file is one higher than before — ui/skip/old.css is listed)
  const SECTION = [HEAD(8, ' (5 files, 1 directory)'), ...LINES, LOOKED_ROW(11, 'a directory walk'), ...FIX]
  expect(J(got) === J(SECTION), `[doctor] the section: each file and its counts, under the reason it is not checked (got ${J(got)})`)
  // #298 — the properties: no row over 120 characters apart from its path, each reason once, two fix lines
  const fileRows = got.filter((l) => /^ {10}\S/.test(l))
  expect(got.every((l) => l.length - (/^ {10}(\S+) — /.exec(l)?.[1].length ?? 0) <= 120), `[doctor] no line is over 120 characters apart from a path (got ${J(got.map((l) => l.length))})`)
  expect(!fileRows.some((l) => /not checked|includePaths|resolver/.test(l)) && new Set(got.filter((l) => /^ {6}\S.*:$/.test(l))).size === 6 && got.filter((l) => /^ {6}(fix: | {5})\S/.test(l)).length === 2, '[doctor] why a file is not checked is on its group line, once — not on a row; the fix is two lines')
  expect(text.code === 0, '[doctor] exit 0 — advisory')
  const c = await unscannedCheck(tmp)
  const u = c.unscannedStyles
  expect(c.status === 'warn' && u.source === 'walk' && u.gitError === null && u.candidates === 11 && u.examined === 11 && u.notExamined === 0 && u.notRead.length === 0, `[doctor] one check, status warn; 11 candidates, all looked at (got ${u.candidates}/${u.examined})`)
  expect(J(u.files.find((f) => f.path === 'page.html')) === J({ path: 'page.html', kind: 'markup', counts: PAGE_COUNTS, reasons: ['outside includePaths', 'no resolver for .html'], group: null }) && PAGE_COUNTS.fontLinks === 2 && ROWS[2].includes('1 stylesheet link, 2 font links'), '[json] a file carries its kind, every count and its reasons — link counts included, on a file listed for another reason')
  expect(J(u.files.map((f) => f.kind)) === J(['markup', 'script', 'stylesheet', 'script', 'markup', 'markup', 'stylesheet', 'markup']) && J(u.limits) === J({ maxFiles: MAX_FILES, maxFileBytes: MAX_FILE_BYTES }), '[json] ...and the result names the limits it ran under')
  const listed = u.files.map((f) => f.path)
  // a file that is scanned is never listed — asked of the checker itself, not restated here
  expect(!listed.includes('ui/a.css') && (!RESOLVERS.jsts || !listed.includes('ui/b.tsx')) && !listed.includes('tokens/base.css'), '[scanned] a file dna check reads, and a token source, are never listed')
  expect(!listed.includes('other/plain.html') && !listed.includes('other/tool.js'), '[empty] a file with nothing style-bearing is not listed')
  expect(!listed.includes('other/links.html') && !/links\.html/.test(text.out), '[bearing] a file with only <link>s is not listed')
  expect(J(u.groups) === J([{ path: 'other/', files: 3, counts: { styleBlocks: 0, styleAttrs: 3, declarations: 5, pxLiterals: 4, colorLiterals: 3, stylesheetLinks: 0, fontLinks: 0, fontImports: 0, fontFaces: 1 }, reasons: ['outside includePaths'], also: [], fallback: false }]), `[group] the files dna could read are one group per directory, counts summed (got ${J(u.groups)})`)
  expect(J(u.files.map((f) => [f.path, f.group])) === J([['legacy/x.html', null], ['other/Card.tsx', 'other/'], ['other/extra.css', 'other/'], ['other/mail.js', 'other/'], ['page.html', null], ['ui/skip/note.vue', null], ['ui/skip/old.css', null], ['ui/widget.vue', null]]), '[group] ...every file is still in the data, with its group; markup has none')
  // #299: was "read by dna start, so it is not listed" (and the identity held its 2px)
  expect(listed.includes('ui/skip/old.css') && !/^\s+spacing-2:/m.test(identity0) && listed.includes('ui/skip/note.vue'), '[start] a file excludePaths keeps from dna check is not read by dna start either, so it is listed; so is an excluded file of a type dna has no reader for')
  expect(!listed.includes('other/notes.md') && !listed.includes('other/data.json'), '[type] a file of another type is not looked at')
  expect(!listed.some((f) => /node_modules|^dist\/|^\.cache\//.test(f)), '[walk] node_modules, a build directory and a dot-directory are not entered')
  expect(WALK_SKIP_DIRS.includes('build') && !listed.includes('ui/build/gen.html'), '[walk] a build directory is skipped at any depth')

  // text, --json, runDoctor and MCP are one result
  const json = JSON.parse(dna(['doctor', '--json']).out).checks.find((x) => x.id === 'unscanned-styles')
  const tools = {}
  doctorToolGroup.register({ tool: (name, _d, _s, handler) => { tools[name] = handler } }, async () => ({ root: tmp }))
  const mcp = JSON.parse((await tools.dna_doctor({ cwd: tmp })).content[0].text).checks.find((x) => x.id === 'unscanned-styles')
  expect(J(json) === J(c) && J(mcp) === J(c), '[json] --json and dna_doctor carry the same check as runDoctor')
  expect(formatDoctor(await runDoctor({ root: tmp })) + '\n' === text.out, '[doctor] the CLI text is formatDoctor of that same result')
  expect(J(rowsOf(json.unscannedStyles)) === J(ROWS) && json.unscannedStyles.files.filter((f) => !f.group).length + json.unscannedStyles.groups.length === ROWS.length, `[json] every row of the text is a file or a group in the data, with its reasons, and the reverse (got ${J(rowsOf(json.unscannedStyles))})`)
  // #298 — the structured check is what it was: the long sentences are still its detail and fix
  expect(json.detail === `8 style-bearing files (5 files, 1 directory) are not checked — they are not a source for the identity either. Advisory, never an error; 11 ${LOOKED} (${WALKED})` && json.fix.startsWith('each file is one `dna check` does not check and `dna start` does not read for the identity (a line ending in / is a directory of them; `--json` names every file). To have one checked, put it under includePaths') && J(Object.keys(json)) === J(['id', 'status', 'detail', 'fix', 'unscannedStyles']), `[json] --json keeps the detail, the fix and the keys it had (got ${json.detail})`)

  expect(snapshot(tmp) === before && fs.readFileSync(identityPath, 'utf8') === identity0, '[write] doctor (text, --json, MCP) wrote nothing: every file is as it was, the identity included')
  expect(!/page\.html|widget|#ff0000|fafafa/.test(identity0), '[identity] nothing from an unscanned file is in the identity')

  // the pointer, and silence in dna check
  const pointers = started.out.split('\n').filter((l) => /not checked/.test(l))
  expect(J(pointers) === J([POINTER(8, ' (5 files, 1 directory)')]), `[start] one pointer line with the same count (got ${J(pointers)})`)
  expect(J(dna(['start', '--force']).out.split('\n').filter((l) => /not checked/.test(l))) === J([POINTER(8, ' (5 files, 1 directory)')]) && fs.readFileSync(identityPath, 'utf8') === identity0, '[start] --force prints it too, and writes the same identity')
  const check = dna(['check', '--audit'])
  expect(!/unscanned|not scanned|page\.html|style-bearing/.test(check.out + check.err), '[check] dna check says nothing about it')
  expect(!/reads nothing|not scanned/.test(text.out + started.out) && /are not checked\n/.test(text.out) && /a file listed here is not read for the identity either/.test(text.out), '[words] the text says not checked and not a source for the identity — never that dna reads nothing in them')
}

// ── 3. acknowledging, in the config ───────────────────────────────────────────────────
{
  const ack = (key) => { config(tmp, key); return unscannedCheck(tmp) }
  const paths = (c) => c.unscannedStyles.files.map((f) => f.path)
  // by path
  let c = await ack({ acknowledge: [{ path: 'page.html', reason: 'a standalone page, not product UI' }] })
  expect(c.status === 'warn' && !paths(c).includes('page.html') && paths(c).length === 7 && J(c.unscannedStyles.acknowledged) === J([{ path: 'page.html', by: 'page.html', reason: 'a standalone page, not product UI' }]), '[ack] a path with a reason: the file is not listed, and is returned with its reason')
  expect(c.detail.startsWith('7 style-bearing files (4 files, 1 directory) are not checked') && c.detail.includes('; 1 acknowledged in the config, not listed (page.html)') && c.unscannedStyles.problems.length === 0, `[ack] ...and counted on the line (got: ${c.detail})`)
  expect(dna(['start', '--force']).out.includes(POINTER(7, ' (4 files, 1 directory)')), '[start] the pointer counts only the unacknowledged files')
  // by glob
  c = await ack({ acknowledge: [{ path: 'other/**', reason: 'a prototype kept beside the app' }, { path: './legacy/*.html', reason: 'frozen' }] })
  expect(J(paths(c)) === J(['page.html', 'ui/skip/note.vue', 'ui/skip/old.css', 'ui/widget.vue']) && J(c.unscannedStyles.acknowledged.map((a) => `${a.path} by ${a.by}`)) === J(['legacy/x.html by ./legacy/*.html', 'other/Card.tsx by other/**', 'other/extra.css by other/**', 'other/mail.js by other/**']), `[ack] a glob acknowledges every listed file it matches, and only those (got ${J(c.unscannedStyles.acknowledged.map((a) => a.path))})`)
  expect(c.detail.includes('; 4 acknowledged in the config, not listed (legacy/x.html; other/Card.tsx; other/extra.css; other/mail.js)'), '[ack] ...each named on the line')
  expect(c.unscannedStyles.groups.length === 0 && c.detail.startsWith('4 style-bearing files are not checked') && !rowsOf(c.unscannedStyles).some((l) => l.startsWith('other/')), '[ack] a glob covering every file of a group clears its line')
  // part of a group
  c = await ack({ acknowledge: [{ path: 'other/mail.js', reason: 'a mail template' }] })
  expect(J(c.unscannedStyles.groups.map((g) => [g.path, g.files, describeCounts(g.counts)])) === J([['other/', 2, '2 style= attributes, 5 declarations, 3 px literals, 2 colour literals, 1 @font-face']]) && c.detail.startsWith('7 style-bearing files (5 files, 1 directory) are not checked') && c.unscannedStyles.problems.length === 0, `[ack] acknowledging part of a group reduces its numbers (got ${J(c.unscannedStyles.groups)})`)
  c = await ack({ acknowledge: [{ path: 'other/*.js', reason: 'r' }, { path: 'other/*.tsx', reason: 'r' }] })
  expect(c.unscannedStyles.groups.length === 0 && c.unscannedStyles.files.find((f) => f.path === 'other/extra.css').group === null && rowsOf(c.unscannedStyles).includes(`other/extra.css — 5 declarations, 2 px literals, 1 colour literal, 1 @font-face — ${OUT}`) && c.detail.startsWith('6 style-bearing files are not checked'), '[ack] ...and the one file left of a group is a file line again')
  // without a reason
  c = await ack({ acknowledge: [{ path: 'page.html' }, { path: 'legacy/x.html', reason: '  ' }] })
  expect(paths(c).length === 8 && c.unscannedStyles.acknowledged.length === 0 && J(c.unscannedStyles.problems) === J(['"unscannedStyles.acknowledge[0]" ("page.html") has no reason — it acknowledges nothing, and the files stay listed; add "reason"', '"unscannedStyles.acknowledge[1]" ("legacy/x.html") has no reason — it acknowledges nothing, and the files stay listed; add "reason"']), `[ack] an entry without a reason acknowledges nothing and is named (got ${J(c.unscannedStyles.problems)})`)
  expect(c.fix.endsWith('; and correct "unscannedStyles" in your ds-lint config — "acknowledge" is a list of { "path", "reason" }'), '[ack] ...with the fix for the key beside the fix for the files')
  // stale: no such file, a scanned file, a file with nothing counted; and a repeat
  c = await ack({ acknowledge: [{ path: 'gone.html', reason: 'r' }, { path: 'ui/a.css', reason: 'r' }, { path: 'other/plain.html', reason: 'r' }, { path: 'page.html', reason: 'r' }, { path: 'page.html', reason: 'again' }] })
  const STALE = (p) => `"unscannedStyles.acknowledge" entry ${J(p)} matches no file listed here — the file is gone, is scanned now, or holds nothing that is counted; it does nothing`
  expect(J(c.unscannedStyles.problems) === J(['"unscannedStyles.acknowledge[4]" repeats "page.html" — the repeat does nothing', STALE('gone.html'), STALE('ui/a.css'), STALE('other/plain.html')]) && c.status === 'warn', `[ack] an entry matching no listed file is named, and a repeat (got ${J(c.unscannedStyles.problems)})`)
  // every file acknowledged → ok, the line stays, nothing under it, no pointer
  c = await ack({ acknowledge: [{ path: '**', reason: 'none of it is product UI' }] })
  expect(c.status === 'ok' && c.fix === null && c.detail === `no unscanned style-bearing files; 11 ${LOOKED} (${WALKED}); 8 acknowledged in the config, not listed (legacy/x.html; other/Card.tsx; other/extra.css; other/mail.js; page.html; ui/skip/note.vue; ui/skip/old.css; ui/widget.vue)`, `[ack] every file acknowledged: ok, each still named (got: ${c.detail})`)
  const acked = section(dna(['doctor']).out)
  expect(acked[0] === '  ✓ unscanned-styles: no unscanned style-bearing files; 8 acknowledged' && acked.length === 4 && acked.slice(1).map((l) => l.trim()).join(' ') === '11 files looked at (a directory walk) acknowledged in the config, not listed: legacy/x.html · other/Card.tsx · other/extra.css · other/mail.js · page.html · ui/skip/note.vue · ui/skip/old.css · ui/widget.vue' && !/not checked/.test(dna(['start', '--force']).out), `[ack] ...the acknowledged files are named under the line, no file is listed, and there is no pointer (got ${J(acked)})`)
  c = await ack({ acknowledge: [{ path: '**', reason: 'none of it is product UI' }, { path: 'gone.html', reason: 'r' }] })
  expect(c.status === 'warn' && c.unscannedStyles.files.length === 0 && c.fix === 'correct "unscannedStyles" in your ds-lint config — "acknowledge" is a list of { "path", "reason" }', '[ack] ...but an entry that does nothing keeps the line a warn, with nothing listed')
  // a malformed key
  for (const [key, want] of [
    [[], '"unscannedStyles" is not an object — it does nothing'],
    [{ acknowledge: 'page.html' }, '"unscannedStyles.acknowledge" is not an array — it acknowledges nothing'],
    [{ acknowledge: ['page.html'] }, '"unscannedStyles.acknowledge[0]" ("page.html") is not { "path", "reason" } — it acknowledges nothing'],
    [{ acknowledge: [{ id: 'page.html', reason: 'r' }] }, '"unscannedStyles.acknowledge[0]" ({"id":"page.html","reason":"r"}) is not { "path", "reason" } — it acknowledges nothing'],
    [{ acknowledge: [{ path: 'page.html', reason: 'r', why: 'x' }] }, '"unscannedStyles.acknowledge[0]".why is not a known key — it does nothing'],
    [{ ignore: ['page.html'] }, '"unscannedStyles.ignore" is not a known key — it does nothing (the key is acknowledge)'],
  ]) {
    c = await ack(key)
    expect(c.status === 'warn' && c.unscannedStyles.problems.some((p) => p.startsWith(want)), `[config] ${J(key)} is named as doing nothing (got ${J(c.unscannedStyles.problems)})`)
  }
  expect(J(readUnscannedStyles({})) === J({ configured: false, acknowledge: [], problems: [] }) && readUnscannedStyles({ unscannedStyles: {} }).configured === true, '[config] no key is not configured; an empty one is')
  // the acknowledgement matcher is the tokenSources matcher
  const all = ['page.html', 'legacy/x.html', 'other/Card.tsx', 'other/extra.css', 'other/mail.js', 'ui/skip/old.css', 'ui/widget.vue', 'ui/a.css']
  for (const pat of ['page.html', '*.html', '**/*.html', 'other/*', 'other/**', 'ui/**/*.css', 'ui/*.css', 'ui/skip/old.css', 'legacy/', 'other', './legacy/*.html', 'other/*.{css,js}']) {
    const walked = expandGlobs([pat], tmp).map((f) => path.relative(tmp, f).split(path.sep).join('/'))
    expect(J(all.filter((f) => globMatches(pat, f))) === J(all.filter((f) => walked.includes(f))), `[glob] ${pat}: globMatches agrees with expandGlobs`)
  }
  config(tmp)
}

// ── 4. a git checkout: the file list is git's ─────────────────────────────────────────
{
  const root = mk('git')
  plant(root)
  w(root, '.gitignore', 'node_modules/\ndist/\n.cache/\nbuild/\nignored/\n*.gen.html\n')
  w(root, 'ignored/x.html', '<p style="margin: 1px">x</p>\n')
  w(root, 'other/report.gen.html', '<p style="margin: 1px">x</p>\n')
  w(root, '.config/tracked.html', '<p style="margin: 1px">x</p>\n')
  git(root, 'init', '-q'); git(root, 'config', 'maintenance.auto', 'false'); git(root, 'config', 'gc.auto', '0')
  git(root, 'add', '-A')
  git(root, 'add', '-f', 'node_modules/pkg/x.html') // tracked all the same: still never listed
  git(root, 'commit', '-qm', 'init')
  w(root, 'other/new.html', '<p style="margin: 1px">x</p>\n') // untracked, not ignored
  w(root, 'other/removed.html', '<p style="margin: 1px">x</p>\n')
  git(root, 'add', 'other/removed.html'); git(root, 'commit', '-qm', 'more'); fs.rmSync(path.join(root, 'other/removed.html')) // tracked, deleted on disk
  const d = dnaIn(root)
  d(['start'])
  const c = await unscannedCheck(root)
  const u = c.unscannedStyles
  const listed = u.files.map((f) => f.path)
  expect(u.source === 'git' && u.gitError === null && c.detail.includes(`(${FROM_GIT})`), `[git] in a git checkout the files come from git, and the line says so (source ${u.source})`)
  expect(J(listed) === J(['.config/tracked.html', 'legacy/x.html', 'other/Card.tsx', 'other/extra.css', 'other/mail.js', 'other/new.html', 'page.html', 'ui/skip/note.vue', 'ui/skip/old.css', 'ui/widget.vue']), `[git] tracked files and untracked ones that are not ignored (got ${J(listed)})`)
  expect(!listed.some((f) => /^ignored\/|\.gen\.html$|^dist\/|^\.cache\/|build\//.test(f)), '[git] an ignored directory, an ignored pattern and build output are never listed')
  expect(git(root, 'ls-files', 'node_modules').stdout.includes('node_modules/pkg/x.html') && !listed.some((f) => f.includes('node_modules')), '[git] a file under node_modules is never listed, even tracked')
  expect(!listed.includes('other/removed.html'), '[git] a tracked file that is gone from disk is not a candidate')
  expect(!listed.includes('ui/a.css') && !listed.includes('tokens/base.css') && !listed.includes('other/plain.html'), '[git] a scanned file, a token source and a file with nothing counted are not listed')
  expect(section(d(['doctor']).out)[0] === HEAD(10, ' (7 files, 1 directory)') && section(d(['doctor']).out).includes(LOOKED_ROW(13, 'git\'s file list')), `[git] the doctor line (got ${section(d(['doctor']).out)[0]})`)

  // the same tree without `.git`: the walk cannot know what is ignored, and says it walked
  const plain = mk('nogit')
  fs.cpSync(root, plain, { recursive: true, filter: (src) => path.basename(src) !== '.git' })
  const p = reading(plain)
  expect(p.source === 'walk' && p.files.some((f) => f.path === 'ignored/x.html') && !p.files.some((f) => /node_modules|^dist\/|^\.config\//.test(f.path)), '[walk] outside a git checkout the directory is walked: node_modules, build and dot-directories skipped, ignore rules unknown')

  // git is never run outside a git checkout, and a git that fails falls back to the walk
  const bin = mk('fakegit')
  const marker = path.join(bin, 'ran')
  fs.writeFileSync(path.join(bin, 'git'), `#!/bin/sh\necho "$@" >> '${marker}'\nexit 3\n`, { mode: 0o755 })
  const PATH0 = process.env.PATH
  try {
    process.env.PATH = bin
    const outside = reading(plain)
    // #301 — a directory without `.git` may be a package below a repository root: git is asked that one question, and lists nothing when the answer is no
    // #613: every git call is preceded by the read of the filter drivers (`config -z --get-regexp ^filter\.`).
    // This fake git fails that read, so dna runs nothing else: the one call is the filter read
    const ran = fs.existsSync(marker) ? fs.readFileSync(marker, 'utf8').trim().split('\n') : []
    expect(ran.length === 1 && / config -z --get-regexp \^filter\\\.$/.test(ran[0]) && outside.source === 'walk' && outside.gitError === null, `[git] outside a git checkout git is asked one thing (the filter read, which fails here, so not even whether this is a work tree), and the walk is used with no error (${J(ran)})`)
    const failing = reading(root)
    expect(fs.existsSync(marker) && failing.source === 'walk' && typeof failing.gitError === 'string' && failing.files.some((f) => f.path === 'page.html'), `[git] a git that fails: the walk is used, and the failure is carried (${failing.gitError})`)
    fs.rmSync(path.join(bin, 'git'))
    const missing = reading(root)
    expect(missing.source === 'walk' && missing.gitError === 'git is not installed' && missing.files.some((f) => f.path === 'page.html'), `[git] no git on PATH: the walk is used (${missing.gitError})`)
    fs.writeFileSync(path.join(bin, 'git'), '#!/bin/sh\nexec /bin/sleep 3\n', { mode: 0o755 })
    const t0 = Date.now()
    const slow = unscannedStyles(root, loadConfig(root), { gitTimeoutMs: 300 })
    expect(slow.source === 'walk' && slow.gitError === 'git did not answer within 300 ms' && Date.now() - t0 < 2500 && slow.files.some((f) => f.path === 'page.html'), `[git] a git that does not answer in time: the walk is used, and the line gives the cause (${slow.gitError}, ${Date.now() - t0} ms)`)
    expect(GIT_LIST_TIMEOUT_MS === 5000, '[git] ...the limit is the documented one')
    fs.rmSync(path.join(bin, 'git'))
    const line = (await unscannedCheck(root)).detail
    expect(line.includes('(files from a directory walk — git could not list them (git is not installed): dot-directories, node_modules and build directories skipped)'), `[git] ...and the doctor line says which, and why (got: ${line})`)
  } finally { process.env.PATH = PATH0 }
}

// ── 5. groups: files of a type dna reads, per highest directory wholly outside the scan ─
{
  const root = mk('groups')
  const cfg = (includePaths) => { w(root, 'ds-lint.config.json', J({ includePaths, excludePaths: ['app/ui/old', 'tools/b'], tokenSources: ['tools/a/tokens.css'] })); return reading(root) }
  const css = '.a { top: 1px }\n'
  w(root, 'app/ui/a.css', css)                 // scanned
  w(root, 'app/ui/old/x.css', css)             // excluded: read by neither tool (#299), alone in its directory: a file line
  w(root, 'app/x.css', css)                    // app holds an includePaths entry: no group for app
  w(root, 'app/y.css', css)
  w(root, 'app/server/mail.js', 'export const m = `<b style="top:1px">`\n') // ...the group stops at app/server
  w(root, 'app/server/tpl/t.js', 'export const t = `<b style="top:2px">`\n')
  w(root, 'tools/a/x.css', css)                // nested two and three deep: the group is tools
  w(root, 'tools/b/c/y.css', css)              // ...and one of them is also under excludePaths
  w(root, 'tools/a/tokens.css', ':root { --x: 1px }\n') // a token source in the group: read, not counted, and no bar to the group
  w(root, 'tools/p.html', '<b style="top:1px">\n')     // markup in the group's directory: its own line
  w(root, 'root.css', css)                     // directly in the project root: a file line
  w(root, 'solo/one.css', css)                 // alone under its directory: a file line
  w(root, 'pkgs/a/ui/x.css', css)
  w(root, 'pkgs/a/ui/y.css', css)
  w(root, 'pkgs/b/z.css', css)
  w(root, 'pkgs/b/z2.css', css)
  w(root, 'mono/tools/x/1.css', css)
  w(root, 'mono/tools/y/2.css', css)
  w(root, 'lib/a/1.css', css)                  // lib holds an includePaths entry (lib/core) with no file in it: still no group for lib
  w(root, 'lib/b/2.css', css)
  w(root, 'pk/lib/l.css', css)                 // scanned through the entry "./pk/lib/" (#299: normalised, so dna check lints it as dna start reads it)
  w(root, 'pk/one/a.css', css)                 // ...so pk is not wholly outside the scan: no group for it
  w(root, 'pk/two/b.css', css)
  const BASE = ['app/ui', 'lib/core', './pk/lib/']
  let u = cfg(BASE)
  const G = (u) => u.groups.map((g) => `${g.path} ${g.files}${g.fallback ? ' fallback' : ''}`)
  expect(J(G(u)) === J(['app/server/ 2', 'mono/ 2', 'pkgs/ 4', 'tools/ 2']), `[group] the highest directory with no includePaths entry in, at or above it (got ${J(G(u))})`)
  expect(J(u.files.filter((f) => !f.group).map((f) => f.path)) === J(['app/ui/old/x.css', 'app/x.css', 'app/y.css', 'lib/a/1.css', 'lib/b/2.css', 'pk/one/a.css', 'pk/two/b.css', 'root.css', 'solo/one.css', 'tools/p.html']), `[group] files in a directory that holds an entry, a root file, a file alone in its directory and markup are file lines (got ${J(u.files.filter((f) => !f.group).map((f) => f.path))})`)
  // #299: 'app/ui/old/x.css' left this list — no file is read by dna start alone any more
  expect(!u.files.some((f) => ['tools/a/tokens.css', 'app/ui/a.css', 'pk/lib/l.css'].includes(f.path)), '[group] a token source and a scanned file (under an oddly spelled entry too) are not listed at all')
  // no group holds a file either tool reads from the include paths
  const { startSourceFiles } = await import('../core/start-sources.mjs')
  const startRead = [...startSourceFiles(root, loadConfig(root))].filter((f) => f !== 'tools/a/tokens.css')
  expect(J(startRead.sort()) === J(['app/ui/a.css', 'pk/lib/l.css']) && !u.groups.some((g) => startRead.some((f) => f.startsWith(g.path))), `[group] no group's directory holds a file dna start reads in its include walk (start reads ${J(startRead)})`)
  const tools = u.groups.find((g) => g.path === 'tools/')
  expect(J(tools.reasons) === J(['outside includePaths']) && J(tools.also) === J([{ reason: 'excluded by excludePaths', files: 1 }]) && J(u.groups[0].also) === J([]), '[group] a group gives the reasons true of every file, and counts the rest')
  expect(J(tools.counts) === J({ declarations: 2, pxLiterals: 2, colorLiterals: 0, fontImports: 0, fontFaces: 0 }) && J(Object.keys(u.groups[0].counts)) === J(['styleBlocks', 'styleAttrs', 'pxLiterals', 'colorLiterals', 'stylesheetLinks', 'fontLinks', 'fontImports', 'fontFaces']), '[group] ...and only the counts its kinds of file have')
  const one = (f) => `${f} — 1 declaration, 1 px literal — not checked: outside includePaths`
  expect(J(rowsOf(u)) === J([
    `app/server/ — 2 style-bearing files ${EACH}: 2 style= attributes, 2 px literals — not checked: outside includePaths`,
    'app/ui/old/x.css — 1 declaration, 1 px literal — not checked: excluded by excludePaths', // #299
    one('app/x.css'), one('app/y.css'), one('lib/a/1.css'), one('lib/b/2.css'),
    `mono/ — 2 style-bearing files ${EACH}: 2 declarations, 2 px literals — not checked: outside includePaths`,
    one('pk/one/a.css'), one('pk/two/b.css'),
    `pkgs/ — 4 style-bearing files ${EACH}: 4 declarations, 4 px literals — not checked: outside includePaths`,
    one('root.css'), one('solo/one.css'),
    `tools/ — 2 style-bearing files ${EACH}: 2 declarations, 2 px literals; 1 of them excluded by excludePaths — not checked: outside includePaths`,
    'tools/p.html — 1 style= attribute, 1 px literal — not checked: outside includePaths; no resolver for .html',
  ]), `[group] the rows, in path order (got ${J(rowsOf(u))})`)
  // #298 — printed, the rows of one reason sit together under it, in path order; the groups in the order of their first row
  expect(J(unscannedGroups(u).map((g) => [g.reason, g.rows.map((r) => r.path)])) === J([
    ['outside includePaths', ['app/server/', 'app/x.css', 'app/y.css', 'lib/a/1.css', 'lib/b/2.css', 'mono/', 'pk/one/a.css', 'pk/two/b.css', 'pkgs/', 'root.css', 'solo/one.css', 'tools/']],
    ['excluded by excludePaths', ['app/ui/old/x.css']],
    ['outside includePaths; no resolver for .html', ['tools/p.html']],
  ]), `[group] the rows by reason (got ${J(unscannedGroups(u).map((g) => [g.reason, g.rows.map((r) => r.path)]))})`)
  expect(unscannedSummary(u) === '20 style-bearing files (10 files, 4 directories) are not checked' && u.files.length === 20, `[group] the summary says how many files, and what the list shows (got ${unscannedSummary(u)})`)
  expect(unscannedSummary({ files: [{ group: 'a/' }, { group: 'a/' }], groups: [{}], notRead: [] }) === '2 style-bearing files (1 directory) are not checked' && unscannedSummary({ files: [{ group: null }], groups: [], notRead: [] }) === '1 style-bearing file is not checked' && unscannedSummary({ files: [{ group: 'a/' }, { group: 'a/' }, { group: null }], groups: [{}], notRead: [{}] }) === '3 style-bearing files (1 file, 1 directory) are not checked, and 1 file dna does not check could not be looked at', '[group] ...in every shape')
  // a `*` in includePaths: dna check does not expand it, so nothing under its literal part is called wholly outside the scan
  u = cfg([...BASE, 'pkgs/*/ui'])
  expect(J(G(u)) === J(['app/server/ 2', 'mono/ 2', 'pkgs/a/ui/ 2 fallback', 'pkgs/b/ 2 fallback', 'tools/ 2']), `[glob] under the literal part of a glob entry, files are grouped by their own directory and no higher (got ${J(G(u))})`)
  expect(rowsOf(u).includes(`pkgs/b/ — 2 style-bearing files ${EACH}: 2 declarations, 2 px literals (grouped by their own directory: an includePaths entry with a * reaches here, and dna check does not expand it) — not checked: outside includePaths`), '[glob] ...and the row says so')
  u = cfg([...BASE, 'mono/pkgs/*'])
  expect(J(G(u)) === J(['app/server/ 2', 'mono/tools/ 2', 'pkgs/ 4', 'tools/ 2']), `[glob] a group stops below a directory that holds a glob entry's literal part (got ${J(G(u))})`)
  u = cfg([...BASE, '*/ui'])
  expect(J(G(u)) === J(['pkgs/a/ui/ 2 fallback', 'pkgs/b/ 2 fallback']) && u.files.length === 20 && u.files.find((f) => f.path === 'app/server/tpl/t.js').group === null, `[glob] an entry that starts with a wildcard: every group is a file's own directory, so files in different directories are not joined (got ${J(G(u))})`)
}

// ── 5b. a file `dna start` reads is a source for the identity: never listed ───────────
{
  const idOf = (root) => fs.readFileSync(path.join(root, '.dna/identity.yaml'), 'utf8')
  const listedIn = async (root) => { const c = await unscannedCheck(root); return c ? [...c.unscannedStyles.files.map((f) => f.path), ...c.unscannedStyles.groups.map((g) => g.path)] : [] }
  const base = '.a { color: var(--ink); padding: 8px; font-size: 14px; }\n.a2 { padding: 8px; font-size: 14px; }\n'
  const odd = (n) => `.p${n} { color: #abcdef; padding: 37px; border-radius: 13px; font-size: 19px; }\n`
  // (a) under excludePaths: neither tool reads it (#299 — dna start used to, and these
  // assertions said the identity held its values and doctor did not list it)
  let root = mk('excluded')
  w(root, 'ds-lint.config.json', J({ includePaths: ['ui'], excludePaths: ['ui/legacy'], tokenSources: ['ui/tokens.css'], scale: 4, resolvers: 'auto' }))
  w(root, 'ui/tokens.css', ':root { --ink: #112233; }\n')
  w(root, 'ui/a.css', base)
  w(root, 'ui/legacy/panel.css', odd(1) + odd(2))
  w(root, 'ui/legacy/note.html', '<b style="top:1px">x</b>\n')
  w(root, 'ui/legacy/build/gen.css', '.g1 { padding: 53px; }\n.g2 { padding: 53px; }\n') // in a build directory
  dnaIn(root)(['start'])
  const noKey = (...keys) => keys.every((k) => !new RegExp(`^\\s+${k}:`, 'm').test(idOf(root)))
  expect(!/#abcdef/.test(idOf(root)) && noKey('spacing-37', 'radius-13', 'step-19'), '[start-read a] the identity holds no value of a file under excludePaths')
  expect(J(await listedIn(root)) === J(['ui/legacy/note.html', 'ui/legacy/panel.css']) && /^ {6}excluded by excludePaths:\n {10}ui\/legacy\/panel\.css — /m.test(dnaIn(root)(['doctor']).out), `[start-read a] ...so doctor lists it, beside the markup there (got ${J(await listedIn(root))})`)
  expect(J((await unscannedCheck(root)).unscannedStyles.files[0].reasons) === J(['excluded by excludePaths', 'no resolver for .html']), '[start-read a] ...with the reasons true of it')
  git(root, 'init', '-q'); git(root, 'config', 'maintenance.auto', 'false'); git(root, 'config', 'gc.auto', '0') // in a git checkout the file list holds ui/legacy/build too: the excluded directory is one line
  expect(noKey('spacing-53') && (await unscannedCheck(root)).unscannedStyles.source === 'git' && J(await listedIn(root)) === J(['ui/legacy/build/gen.css', 'ui/legacy/note.html', 'ui/legacy/panel.css', 'ui/legacy/']) && /^ {6}excluded by excludePaths:\n {10}ui\/legacy\/ — 2 style-bearing files /m.test(dnaIn(root)(['doctor']).out), `[start-read a] an excluded directory's readable files are one line for the directory, a build directory inside it included (got ${J(await listedIn(root))})`)
  // (b) an include entry spelled oddly: both tools read it (#299 — dna check used to match nothing there)
  root = mk('spelling')
  w(root, 'ds-lint.config.json', J({ includePaths: ['ui', 'lib/', './extra'], tokenSources: [], scale: 4 }))
  w(root, 'ui/a.css', base)
  w(root, 'lib/l.css', '.l1 { padding: 37px; }\n.l2 { padding: 37px; }\n')
  w(root, 'extra/e.css', '.e1 { padding: 29px; }\n.e2 { padding: 29px; }\n')
  w(root, 'lib/page.html', '<b style="top:1px">x</b>\n')
  dnaIn(root)(['start'])
  const audit = dnaIn(root)(['check', '--audit']).out
  // #299: was `/1 file\(s\)/.test(audit)` — "which dna check does not scan"
  expect(/\b37\b/.test(idOf(root)) && /\b29\b/.test(idOf(root)) && /off-grid-spacing\s+lib\/l\.css:1/.test(audit) && /off-grid-spacing\s+extra\/e\.css:1/.test(audit), `[start-read b] the identity holds the spacing of files under "lib/" and "./extra", and dna check lints them`)
  expect(J(await listedIn(root)) === J(['lib/page.html']) && J((await unscannedCheck(root)).unscannedStyles.files[0].reasons) === J(['no resolver for .html']), `[start-read b] ...so doctor lists neither; markup there is listed, and not as "outside includePaths" (got ${J(await listedIn(root))})`)
  // (c) a token source of a type the model does not read, outside includePaths
  root = mk('tokensource')
  w(root, 'ds-lint.config.json', J({ includePaths: ['ui'], tokenSources: ['theme/tokens.css', 'theme/fonts.ts'], scale: 4 }))
  w(root, 'theme/tokens.css', ':root { --ink: #112233; --brand: 10 20% 30%; }\n')
  w(root, 'theme/fonts.ts', 'export const css = `@font-face { font-family: X; src: url(x.woff2); }`\nexport const c = "hsl(var(--brand))"\n')
  w(root, 'theme/other.ts', 'export const css = `@font-face { font-family: Y; src: url(y.woff2); }`\n')
  w(root, 'ui/a.css', base)
  dnaIn(root)(['start'])
  expect(J(await listedIn(root)) === J(['theme/other.ts']), `[start-read c] a token source dna start reads is not listed or counted; the file beside it that is no token source is (got ${J(await listedIn(root))})`)
  expect(/brand:.*hsl\(10 20% 30%\)|brand: \{ value: "hsl/.test(idOf(root)), '[start-read c] ...and start did read it: the hsl(var(--brand)) composed there is what makes --brand a colour in the identity')
}

// ── 6. limits, unreadable and binary files ────────────────────────────────────────────
{
  const root = mk('limits')
  w(root, 'ds-lint.config.json', J({ includePaths: ['ui'], tokenSources: [] }))
  w(root, 'ui/a.css', '.a { padding: 8px; font-size: 14px; }\n.b { padding: 8px; font-size: 14px; }\n')
  const d = dnaIn(root)
  d(['start'])
  const pad = (n) => '<p style="top:1px">x</p>\n' + ' '.repeat(n - 25)
  w(root, 'big/at.html', pad(MAX_FILE_BYTES))
  w(root, 'big/over.html', pad(MAX_FILE_BYTES + 1))
  w(root, 'big/binary.html', Buffer.concat([Buffer.from([0, 255, 254, 0, 1, 2, 3, 128, 0]), Buffer.from('<p style="top:1px">'), Buffer.from([0, 0, 200])]))
  w(root, 'big/noise.htm', Buffer.from(Array.from({ length: 4096 }, (_, i) => (i * 37) % 256)))
  w(root, 'big/locked.html', '<p style="top:1px">x</p>\n')
  fs.chmodSync(path.join(root, 'big/locked.html'), 0o000)
  const canLock = (() => { try { fs.readFileSync(path.join(root, 'big/locked.html')); return false } catch { return true } })() // root reads anything
  let c = await unscannedCheck(root)
  let u = c.unscannedStyles
  expect(J(u.files.map((f) => f.path)) === J(['big/at.html', 'big/binary.html']) && u.files[1].counts.styleAttrs === 1, `[limit] a file of exactly the size limit is read; a file of bytes is read as text and does not crash (got ${J(u.files.map((f) => f.path))})`)
  const OVER = { path: 'big/over.html', kind: 'markup', why: `${MAX_FILE_BYTES / 1024 + 1} KB, over the ${MAX_FILE_BYTES / 1024} KB limit`, reasons: ['outside includePaths', 'no resolver for .html'] }
  expect(J(u.notRead.find((f) => f.path === 'big/over.html')) === J(OVER), `[limit] a file over the size limit is not read, and is named with its size (got ${J(u.notRead)})`)
  if (canLock) expect(J(u.notRead.map((f) => f.path)) === J(['big/locked.html', 'big/over.html']) && u.notRead[0].why === 'could not be read (EACCES)', `[unreadable] a file that cannot be read is named, not dropped (got ${J(u.notRead)})`)
  const lines = section(d(['doctor']).out)
  const n = canLock ? 2 : 1
  expect(lines[0] === `  ⚠ unscanned-styles: 2 style-bearing files are not checked, and ${n} file${n === 1 ? '' : 's'} dna does not check could not be looked at` && lines[1] === '      outside includePaths; no resolver for .html:' && lines.includes(`          big/over.html — not read: ${OVER.why}`), `[limit] ...on the doctor line and under it, with the files that were read (got ${J(lines.slice(0, 6))})`)
  expect(d(['start', '--force']).out.includes(`  ℹ 2 style-bearing files are not checked, and ${n} file${n === 1 ? '' : 's'} dna does not check could not be looked at — run \`dna doctor\``), '[limit] ...and in the pointer')
  // a file that was not read can be acknowledged like any other
  w(root, 'ds-lint.config.json', J({ includePaths: ['ui'], tokenSources: [], unscannedStyles: { acknowledge: [{ path: 'big/*', reason: 'exports, not source' }] } }))
  c = await unscannedCheck(root)
  expect(c.status === 'ok' && c.unscannedStyles.acknowledged.length === 2 + n && c.unscannedStyles.notRead.length === 0, '[limit] a file that was not read is acknowledged like any other')
  fs.chmodSync(path.join(root, 'big/locked.html'), 0o644)
  fs.rmSync(path.join(root, 'big'), { recursive: true })
  w(root, 'ds-lint.config.json', J({ includePaths: ['ui'], tokenSources: [] }))

  // the file limit: the first MAX_FILES candidates in path order are looked at, the rest counted
  for (let i = 0; i < MAX_FILES + 3; i++) fs.mkdirSync(path.join(root, 'many'), { recursive: true }), fs.writeFileSync(path.join(root, 'many', `f${String(i).padStart(5, '0')}.html`), i === 7 || i >= MAX_FILES ? '<p style="top:1px">x</p>' : '<p>x</p>')
  c = await unscannedCheck(root)
  u = c.unscannedStyles
  expect(u.candidates === MAX_FILES + 3 && u.examined === MAX_FILES && u.notExamined === 3 && J(u.files.map((f) => f.path)) === J(['many/f00007.html']), `[limit] ${MAX_FILES + 3} candidates: ${MAX_FILES} looked at, 3 not, and none of those 3 listed (got ${u.examined}/${u.notExamined}, ${u.files.length} listed)`)
  expect(c.detail.includes(`; ${MAX_FILES} ${LOOKED} (${WALKED}); 3 more were not looked at — only the first ${MAX_FILES}, in path order, are`), `[limit] ...and the line says how many were not looked at (got: ${c.detail})`)
  fs.writeFileSync(path.join(root, 'many/f00007.html'), '<p>x</p>')
  c = await unscannedCheck(root)
  expect(c && c.status === 'warn' && c.detail.startsWith('no style-bearing file among the files looked at; ') && c.detail.includes('3 more were not looked at') && c.unscannedStyles.files.length === 0, `[limit] with nothing found but files left unlooked-at, the line is still there and does not say "none" (got: ${c?.detail})`)
  fs.rmSync(path.join(root, 'many'), { recursive: true })
  expect((await unscannedCheck(root)) === undefined, '[limit] ...and gone once they are')
  expect(J(Object.keys(STYLE_EXTENSIONS)) === J(['markup', 'stylesheet', 'script']) && MAX_FILE_BYTES === 256 * 1024 && MAX_FILES === 2000, '[limit] the limits are the documented ones')
}

// ── 7. nothing to report → nothing said ───────────────────────────────────────────────
{
  const root = mk('clean')
  w(root, 'ds-lint.config.json', J({ includePaths: ['ui'], tokenSources: ['ui/a.css'] }))
  w(root, 'ui/a.css', ':root { --ink: #112233; }\n.a { color: var(--ink); padding: 8px; font-size: 14px; }\n.b { padding: 8px; font-size: 14px; }\n')
  w(root, 'index.html', '<!doctype html><html><body><div id="root"></div><script type="module" src="/ui/main.js"></script></body></html>\n')
  w(root, 'build.mjs', 'console.log(1)\n')
  const d = dnaIn(root)
  const start = d(['start'])
  d(['check', '--audit']) // the first run records its trust decisions and says so; the runs compared below are later ones
  const clean = { doctor: d(['doctor']).out, json: d(['doctor', '--json']).out, force: d(['start', '--force']).out, check: d(['check', '--audit']).out }
  const result = await runDoctor({ root })
  expect(!result.checks.some((c) => c.id === 'unscanned-styles') && !/unscanned|not scanned/.test(clean.doctor + clean.json + start.out + clean.force + clean.check), '[clean] no style-bearing file outside the scan: no check, nothing in doctor, --json, start or check')
  // the same project with one such file: doctor and start gain exactly the new lines, check gains nothing
  w(root, 'promo.html', '<p style="margin: 4px">x</p>\n')
  const withFile = { doctor: d(['doctor']).out, force: d(['start', '--force']).out, check: d(['check', '--audit']).out }
  const minus = (text, drop) => text.split('\n').filter((l) => !drop(l)).join('\n')
  const sec = section(withFile.doctor)
  expect(J(sec) === J(['  ⚠ unscanned-styles: 1 style-bearing file is not checked', '      outside includePaths; no resolver for .html:', '          promo.html — 1 style= attribute, 1 px literal', '      3 files looked at (a directory walk); a file listed here is not read for the identity either', ...FIX]) && minus(withFile.doctor, (l) => sec.includes(l)).replace(/\d+ warn/, 'N warn') === clean.doctor.replace(/\d+ warn/, 'N warn'), '[clean] with one: doctor is the same text plus the section (and one more warn in the summary)')
  expect(minus(withFile.force, (l) => l === POINTER(1)) === clean.force && withFile.force !== clean.force, '[clean] ...dna start is the same text plus the pointer line')
  const stamp = (s) => s.replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, 'T').replace(/\b\d+(\.\d+)?\s?m?s\b/g, 'D')
  expect(stamp(withFile.check) === stamp(clean.check), '[clean] ...and dna check prints byte for byte what it printed without the file')
  fs.rmSync(path.join(root, 'promo.html'))
  expect(d(['doctor']).out === clean.doctor && d(['start', '--force']).out === clean.force, '[clean] ...and all of it goes when the file does')
  // the config key alone brings the line, as an ok
  w(root, 'ds-lint.config.json', J({ includePaths: ['ui'], tokenSources: ['ui/a.css'], unscannedStyles: {} }))
  const c = await unscannedCheck(root)
  expect(c.status === 'ok' && c.detail === `no unscanned style-bearing files; 2 ${LOOKED} (${WALKED})` && c.fix === null && J(section(d(['doctor']).out)) === J(['  ✓ unscanned-styles: no unscanned style-bearing files', '      2 files looked at (a directory walk)']), `[clean] with the config key set the line is there, ok, with only what was looked at under it (got: ${c.detail})`)
  expect(!/not checked/.test(d(['start', '--force']).out), '[clean] ...still no pointer')
  // no identity at all
  const none = mk('none')
  w(none, 'page.html', PAGE)
  expect((await unscannedCheck(none)) === undefined && !/unscanned/.test(dnaIn(none)(['doctor']).out), '[empty] no identity → no check')
  // #298 — a malformed key is a mistake in the config with or without an identity
  w(none, 'ds-lint.config.json', J({ includePaths: ['ui'], unscannedStyles: { acknowledge: [{ path: 'page.html', reason: 'a static page' }] } }))
  expect((await unscannedCheck(none)) === undefined && !/unscanned/.test(dnaIn(none)(['doctor']).out), '[empty] no identity and a well-formed key → still no check')
  w(none, 'ds-lint.config.json', J({ includePaths: ['ui'], unscannedStyles: { ignore: ['page.html'], acknowledge: [{ path: 'page.html' }] } }))
  const noId = await unscannedCheck(none)
  expect(noId?.status === 'warn' && noId.detail === 'no identity yet, so "unscannedStyles" is not applied — and part of it does nothing: "unscannedStyles.ignore" is not a known key — it does nothing (the key is acknowledge); "unscannedStyles.acknowledge[0]" ("page.html") has no reason — it acknowledges nothing, and the files stay listed; add "reason"' && noId.fix.startsWith('correct "unscannedStyles"') && !('unscannedStyles' in noId),
    `[empty] no identity and a malformed key → a warn naming each part (got: ${noId?.detail})`)
  expect(/⚠ unscanned-styles: no identity yet/.test(dnaIn(none)(['doctor']).out) && !fs.existsSync(path.join(none, '.dna')), '[empty] ...in the text too, and nothing is written')
}

// ── 8. #301 — a package below the git root, nested repositories, symbolic links ───────
const CONF = J({ includePaths: ['ui'], tokenSources: ['ui/a.css'] })
const A_CSS = ':root { --ink: #111111; }\n.a { color: var(--ink); padding: 8px; }\n'
const STYLED = '<p style="margin: 1px">x</p>\n'
{
  const repo = mk('monorepo')
  const pkg = path.join(repo, 'packages/site')
  w(repo, '.gitignore', 'ignored/\n*.gen.html\n/packages/hidden/\n')
  w(repo, 'rootpage.html', STYLED)
  w(pkg, 'ds-lint.config.json', CONF); w(pkg, 'ui/a.css', A_CSS)
  w(pkg, 'page.html', STYLED); w(pkg, 'ignored/x.html', STYLED); w(pkg, 'out/report.gen.html', STYLED); w(pkg, 'docs/new.html', STYLED)
  git(repo, 'init', '-q'); git(repo, 'config', 'maintenance.auto', 'false'); git(repo, 'config', 'gc.auto', '0'); git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'init')
  w(pkg, 'docs/untracked.html', STYLED)
  dnaIn(pkg)(['start'])
  const u = reading(pkg)
  expect(!fs.existsSync(path.join(pkg, '.git')) && u.source === 'git' && u.gitError === null, `[below the root] a package below the git root gets git's file list (source ${u.source})`)
  expect(J(u.files.map((f) => f.path)) === J(['docs/new.html', 'docs/untracked.html', 'page.html']), `[below the root] paths are relative to the package; ignored files and files of the repository outside the package are not listed (${J(u.files.map((f) => f.path))})`)
  expect((await unscannedCheck(pkg)).detail.includes(`(${FROM_GIT})`) && J(u.nestedRepos) === J([]), '[below the root] ...and the doctor line says the files are from git')

  // a nested repository (untracked) and a submodule-like tracked one: git names each and lists nothing inside
  for (const d of ['vendor', 'docs/sub']) { w(pkg, `${d}/inner.html`, STYLED); git(path.join(pkg, d), 'init', '-q'); git(path.join(pkg, d), 'config', 'maintenance.auto', 'false'); git(path.join(pkg, d), 'config', 'gc.auto', '0'); git(path.join(pkg, d), 'add', '-A'); git(path.join(pkg, d), 'commit', '-qm', 'inner') }
  git(repo, 'add', 'packages/site/docs/sub') // tracked as a gitlink, as a submodule is
  const n = reading(pkg)
  expect(J(n.nestedRepos) === J(['docs/sub', 'vendor']) && !n.files.some((f) => /inner\.html$/.test(f.path)) && n.source === 'git', `[nested] a nested repository and a submodule are named, and nothing inside them is listed (${J(n.nestedRepos)})`)
  const line = (await unscannedCheck(pkg)).detail
  expect(line.includes('; 2 nested repositories or submodules were not looked at — git does not list the files inside (docs/sub/; vendor/)'), `[nested] ...and counted on the doctor line as not looked at (${line})`)
  expect(J(n.files.map((f) => f.path)) === J(['docs/new.html', 'docs/untracked.html', 'page.html']) && n.candidates === u.candidates, '[nested] ...without changing what is listed beside them')

  // a package the repository above ignores: git lists nothing there, so the walk is used
  const hidden = path.join(repo, 'packages/hidden')
  w(hidden, 'ds-lint.config.json', CONF); w(hidden, 'ui/a.css', A_CSS); w(hidden, 'page.html', STYLED)
  dnaIn(hidden)(['start'])
  const h = reading(hidden)
  expect(h.source === 'walk' && h.gitError === null && J(h.files.map((f) => f.path)) === J(['page.html']), `[below the root] a package under an ignore rule of the repository above is walked, not reported as empty (source ${h.source}, ${J(h.files.map((f) => f.path))})`)
}
for (const mode of ['walk', 'git']) {
  const root = mk(`links-${mode}`)
  const outside = mk(`links-${mode}-outside`)
  w(outside, 'o.html', STYLED)
  w(root, 'ds-lint.config.json', J({ includePaths: ['ui', 'linked'], tokenSources: ['ui/a.css'], scale: 4 })); w(root, 'ui/a.css', A_CSS)
  w(root, 'shared/theme.css', '.t { padding: 37px; }\n'); w(root, 'shared/other.css', '.o { padding: 41px; }\n'); w(root, 'realdir/x.css', '.x { padding: 43px; }\n')
  fs.symlinkSync(path.join('..', 'shared', 'theme.css'), path.join(root, 'ui/theme.css')) // a file link inside an include entry
  fs.symlinkSync('realdir', path.join(root, 'linked')) // an include entry that is a link to a directory
  fs.symlinkSync(outside, path.join(root, 'away')) // a link out of the project
  if (mode === 'git') { git(root, 'init', '-q'); git(root, 'config', 'maintenance.auto', 'false'); git(root, 'config', 'gc.auto', '0'); git(root, 'add', '-A'); git(root, 'commit', '-qm', 'init') }
  dnaIn(root)(['start'])
  const identity = fs.readFileSync(path.join(root, '.dna/identity.yaml'), 'utf8')
  expect(/spacing-37:/.test(identity) && /spacing-43:/.test(identity) && !/spacing-41:/.test(identity), `[links, ${mode}] dna start reads a file through a link inside an include entry, and through an include entry that is a link`)
  const u = reading(root)
  const listed = u.files.map((f) => f.path)
  expect(u.source === mode && !listed.includes('shared/theme.css') && !listed.includes('realdir/x.css'), `[links, ${mode}] the target of a link dna start reads through is not listed as "not a source for the identity" (${J(listed)})`)
  expect(J(listed) === J(['shared/other.css']), `[links, ${mode}] ...a file beside it that nothing links to still is, and a link out of the project is not followed (${J(listed)})`)
}

for (const d of tmps) fs.rmSync(d, { recursive: true, force: true })
if (failures) { console.log(`\n✗ unscanned-styles: ${failures} check(s) failed`); process.exit(1) }
console.log('\n✓ unscanned-styles: all checks passed')
