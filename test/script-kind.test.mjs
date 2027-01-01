#!/usr/bin/env node
/**
 * Issue #397 — a `.ts` file is read as TypeScript, and doctor lists the JS/TS files nothing reads.
 *
 * 1. `dna check` (core/resolvers.mjs) and `dna similar` (core/similar.mjs) parsed every JS/TS
 *    file as TSX, so valid TypeScript that is not valid TSX (an angle-bracket assertion
 *    `<number>y`, a generic arrow `<T>(x: T) => x`) was a false parse error and its values were
 *    not checked. One helper (`scriptKindOf`, core/ts-capability.mjs) now picks the kind from the
 *    extension for the library reader, `check` and `similar`: `.ts/.mts/.cts` TS, `.tsx` TSX,
 *    `.js/.jsx/.mjs/.cjs` JSX.
 * 2. With typescript absent, `dna doctor`'s `unscanned-styles` counted an in-scope `.tsx` as
 *    read because `dna start`'s file list (`startSourceFiles`) took it, though the usage scan
 *    cannot read it (it records `resolver-unavailable`). It is listed now, with the reason
 *    `the resolver for .tsx is unavailable`; with typescript present the output is as before.
 *
 * Covers: the helper by extension; `check` and `similar` accepting `<number>y` and a generic
 * arrow in `.ts/.mts/.cts`; real JSX still parsing in `.tsx` and `.jsx`; JSX in a `.ts` still a
 * parse error, in `check` and in `similar`; values of a `.ts` file that parsed still extracted;
 * `check` and `similar` agreeing; doctor without typescript listing the `.tsx`/`.ts`/`.js`
 * files that carry styles, and with it listing none of them.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { runLint, runSimilar, loadConfig } from '../core/index.mjs'
import { activeTypescript, loadDefaultTypescript, scriptKindOf } from '../core/ts-capability.mjs'
import { startSourceFiles } from '../core/start-sources.mjs'
import { parse as similarParse } from '../core/similar.mjs'
import { setEngine } from '../core/engine.mjs'
// #694: learned is the default engine now; this test is about the old engine's behaviour, so it pins it
setEngine('old')
await loadDefaultTypescript()

const HERE = path.dirname(fileURLToPath(import.meta.url))
const DNA_BIN = path.join(HERE, '..', 'bin', 'dna.mjs')
const ABSENT_LOADER = path.join(HERE, 'fixtures', 'absent-ts-loader.mjs')
let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
console.log('\nscript-kind (issue #397) — .ts is parsed as TypeScript; doctor lists the JS/TS files nothing reads')

const tmps = []
const mk = (name) => { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `dna-scriptkind-${name}-`))); tmps.push(d); return d }
const w = (root, rel, text) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), text) }
const quiet = async (fn) => { const orig = console.log; console.log = () => {}; try { return await fn() } finally { console.log = orig } }

const ASSERTION = 'const y: unknown = 1\nexport const x = <number>y\n'
const GENERIC_ARROW = 'export const id = <T>(v: T) => v\nexport const colour = "#123456"\n'
const JSX_IN_TSX = 'export const B = () => <div className="p-2" style={{ color: "#123456" }} />\n'
const JSX_IN_TS = 'export const B = () => <div className="p-2" />\n'

// ── 1. the helper ──────────────────────────────────────────────────────────────────────
{
  const { ts } = activeTypescript()
  const kind = (f) => scriptKindOf(f)
  expect(['a.ts', 'a.mts', 'a.cts', 'A.TS'].every((f) => kind(f) === ts.ScriptKind.TS), '[helper] .ts / .mts / .cts (any case) are TS')
  expect(kind('a.tsx') === ts.ScriptKind.TSX, '[helper] .tsx is TSX')
  expect(['a.js', 'a.jsx', 'a.mjs', 'a.cjs'].every((f) => kind(f) === ts.ScriptKind.JSX), '[helper] .js / .jsx / .mjs / .cjs are JSX')
}

// ── 2. dna check ───────────────────────────────────────────────────────────────────────
const lintOf = async (files) => {
  const root = mk('lint')
  w(root, 'ds-lint.config.json', JSON.stringify({ includePaths: ['ui'], tokenSources: [], rules: { 'color-family-allowlist': { severity: 'error', allowedFamilies: [] } } }))
  for (const [f, c] of Object.entries(files)) w(root, f, c)
  const ret = await quiet(() => runLint({ root, audit: true }))
  return { ret, root }
}
const parseErrors = (ret) => (ret.skipped?.files ?? []).filter((s) => s.reason === 'parse-error').map((s) => s.file).sort()
{
  const { ret } = await lintOf({ 'ui/a.ts': ASSERTION, 'ui/g.ts': GENERIC_ARROW, 'ui/m.mts': ASSERTION, 'ui/c.cts': ASSERTION })
  expect(parseErrors(ret).length === 0, `[check] <number>y and a generic arrow in .ts/.mts/.cts are not parse errors (${JSON.stringify(parseErrors(ret))})`)
  expect(ret.coverage?.examined === ret.coverage?.matched && ret.coverage?.matched === 4, `[check] all four files examined (${JSON.stringify(ret.coverage)})`)
}
{
  const { ret } = await lintOf({ 'ui/B.tsx': JSX_IN_TSX, 'ui/J.jsx': JSX_IN_TSX, 'ui/J.js': JSX_IN_TSX })
  expect(parseErrors(ret).length === 0, '[check] real JSX in .tsx / .jsx / .js still parses')
  expect(['ui/B.tsx', 'ui/J.jsx', 'ui/J.js'].every((f) => ret.errors?.some((e) => e.file === f)), '[check] and its inline-style value is still checked')
}
{
  const { ret } = await lintOf({ 'ui/a.ts': JSX_IN_TS, 'ui/ok.ts': ASSERTION })
  expect(parseErrors(ret).join() === 'ui/a.ts', `[check] JSX in a .ts file is still a parse error, and only that file (${JSON.stringify(parseErrors(ret))})`)
}

// ── 3. dna similar ─────────────────────────────────────────────────────────────────────
// `dna similar` parses the `.jsx`/`.tsx` files under comparison with `parse` (exported for tests)
// and the library directory's files with library.mjs (which always chose the kind by extension).
const simThrows = (file, src) => {
  try { similarParse(file, src); return false } catch (e) { if (e.name === 'JsTsParseError') return true; throw e }
}
{
  expect(!simThrows('a.ts', ASSERTION) && !simThrows('g.ts', GENERIC_ARROW) && !simThrows('m.mts', ASSERTION) && !simThrows('c.cts', ASSERTION), '[similar] parse(): <number>y and a generic arrow in .ts/.mts/.cts are not parse errors')
  expect(!simThrows('a.tsx', JSX_IN_TSX) && !simThrows('a.jsx', JSX_IN_TSX) && similarParse('a.tsx', JSX_IN_TSX).statements.length === 1, '[similar] parse(): real JSX in .tsx / .jsx still parses')
  expect(simThrows('a.ts', JSX_IN_TS), '[similar] parse(): JSX in a .ts file is still a parse error')
}
{
  // a whole `dna similar` run over a project holding these files reports no parse error for the valid ones
  const root = mk('similar')
  w(root, 'ds-lint.config.json', JSON.stringify({ includePaths: ['ui'], tokenSources: [], inventory: { dirs: ['ui/components'] }, rules: {} }))
  w(root, 'ui/components/Card.tsx', 'export function Card() { return <div className="card-wrap p-4"><span className="card-title">x</span></div> }\n')
  w(root, 'ui/components/util.ts', GENERIC_ARROW + ASSERTION.replace('export const x', 'export const xx'))
  w(root, 'ui/Screen.tsx', JSX_IN_TSX)
  const ret = await quiet(() => runSimilar({ root, audit: true }))
  const errs = (ret.skipped?.files ?? []).filter((x) => x.reason === 'parse-error')
  expect(errs.length === 0, `[similar] a project with valid .ts files has no parse-error skip (${JSON.stringify(errs)})`)
}
{
  // check and similar read the same files the same way
  const files = { 'ui/a.ts': ASSERTION, 'ui/g.ts': GENERIC_ARROW, 'ui/bad.ts': JSX_IN_TS, 'ui/B.tsx': JSX_IN_TSX, 'ui/m.mts': ASSERTION }
  const l = parseErrors((await lintOf(files)).ret)
  const s = Object.entries(files).filter(([f, c]) => simThrows(f, c)).map(([f]) => f).sort()
  expect(l.join() === 'ui/bad.ts' && l.join() === s.join(), `[agreement] check and similar flag the same file as a parse error (${JSON.stringify(l)} vs ${JSON.stringify(s)})`)
}

// ── 4. doctor's unscanned-styles ───────────────────────────────────────────────────────
const doctorIn = (root, withoutTs) => {
  const args = [...(withoutTs ? ['--experimental-loader', ABSENT_LOADER] : []), DNA_BIN, 'doctor']
  const r = spawnSync(process.execPath, args, { cwd: root, encoding: 'utf8' })
  return r.stdout
}
const styleProject = () => {
  const root = mk('doctor')
  w(root, 'ds-lint.config.json', JSON.stringify({ includePaths: ['ui'], tokenSources: [], rules: {} }))
  w(root, 'ui/b.css', '.a { padding: 8px }\n')
  w(root, 'ui/B.tsx', JSX_IN_TSX)
  w(root, 'ui/c.ts', 'export const s = { color: "#123456" }\n// <div style="color:#123456"></div>\n')
  w(root, 'ui/d.js', 'export const D = () => <div style={{ color: "#123456" }} />\n')
  // the identity doctor needs, written with typescript present
  const started = spawnSync(process.execPath, [DNA_BIN, 'start', '--yes'], { cwd: root, encoding: 'utf8' })
  if (started.status !== 0) { failures++; console.log(`  ✗ dna start failed: ${started.stderr || started.stdout}`) }
  return root
}
{
  const root = styleProject()
  const out = doctorIn(root, true)
  expect(/typescript/.test(out) && /JS\/TS files are not read/.test(out), '[doctor, no typescript] the typescript line says JS/TS files are not read')
  expect(/unscanned-styles/.test(out), '[doctor, no typescript] there is an unscanned-styles line')
  expect(out.includes('ui/B.tsx') || /\bB\.tsx\b/.test(out), '[doctor, no typescript] ui/B.tsx is listed')
  expect(/the resolver for \.tsx is unavailable/.test(out), '[doctor, no typescript] with the reason "the resolver for .tsx is unavailable"')
  expect(/the resolver for \.js is unavailable/.test(out), '[doctor, no typescript] a .js file that carries styles is listed with its own reason')
}
{
  const root = styleProject()
  const out = doctorIn(root, false)
  expect(!/unscanned-styles/.test(out), '[doctor, typescript present] no unscanned-styles line (the files are scanned)')
  expect(!/is unavailable/.test(out), '[doctor, typescript present] no unavailable-resolver reason')
  const cfg = loadConfig(root)
  const reads = startSourceFiles(root, cfg)
  expect(['ui/b.css', 'ui/B.tsx', 'ui/c.ts', 'ui/d.js'].every((f) => reads.has(f)), `[start-sources, typescript present] start's file list holds every in-scope file, as before (${JSON.stringify([...reads].sort())})`)
}

// ── 5. what doctor says about those files (text, --json, MCP) ─────────────────────────
const MCP_CHILD = path.join(HERE, 'fixtures', 'doctor-mcp-child.mjs')
const noTs = (args, root) => spawnSync(process.execPath, ['--experimental-loader', ABSENT_LOADER, ...args], { cwd: root, encoding: 'utf8' })
const checkIn = (root) => {
  const json = JSON.parse(noTs([DNA_BIN, 'doctor', '--json'], root).stdout).checks.find((c) => c.id === 'unscanned-styles')
  const mcp = JSON.parse(noTs([MCP_CHILD], root).stdout.trim().split('\n').pop())
  const text = noTs([DNA_BIN, 'doctor'], root).stdout
  return { json, mcp, text, row: rowOf(text) }
}
// #425 — the unscanned-styles check's own lines in `dna doctor`'s text: its row, up to the next check. The `typescript` check carries `npm i -D @calibrate-ds/dna` too, so a fix is asserted inside this row.
const rowOf = (text) => {
  const lines = text.split('\n'), at = lines.findIndex((l) => /^ {2}\S .*unscanned-styles:/.test(l))
  if (at < 0) return ''
  const end = lines.findIndex((l, i) => i > at && /^ {2}\S/.test(l))
  return lines.slice(at, end < 0 ? undefined : end).join('\n')
}
const INCLUDE_FIX = 'put it under includePaths'
const TS_FIX = 'npm i -D @calibrate-ds/dna'
const READS = 'their style values are not read; `dna start` still reads their `var()` references'
const OLD_ROW = 'a file listed here is not read for the identity either'
{
  // the case that was wrong: an in-scope .tsx listed only because typescript is absent
  const root = mk('identity')
  w(root, 'ds-lint.config.json', JSON.stringify({ includePaths: ['ui'], tokenSources: ['tokens/t.css'], rules: {} }))
  w(root, 'tokens/t.css', ':root { --surface: 0 0% 100%; }\n')
  w(root, 'ui/a.css', '.a{padding:8px}\n')
  w(root, 'ui/B.tsx', 'export const B = () => <div style={{ background: "hsl(var(--surface))", padding: "3px" }} />\n')
  const started = noTs([DNA_BIN, 'start', '--yes'], root)
  expect(started.status === 0 && /^\s+surface:/m.test(fs.readFileSync(path.join(root, '.dna', 'identity.yaml'), 'utf8')), '[identity] without typescript, dna start records `surface` only because it reads ui/B.tsx for its hsl(var()) composition')
  const { json, mcp, text, row } = checkIn(root)
  expect(json && mcp && JSON.stringify(json) === JSON.stringify(mcp), '[wording] --json and dna_doctor carry the same unscanned-styles check')
  expect(text.includes(`; ${READS}`) && !text.includes(OLD_ROW), '[wording, text] the row says the style values are not read and dna start still reads the var() references, not that the file is not read for the identity')
  expect(row.includes(TS_FIX) && !row.includes(INCLUDE_FIX), '[wording, text, in the unscanned-styles row] the fix names `npm i -D @calibrate-ds/dna`, not includePaths (the file is already under it)')
  expect(json.detail.includes(READS) && !json.detail.includes('not a source for the identity either') && !json.detail.includes('read by neither'), `[wording, json] detail says the same (${json.detail})`)
  expect(json.fix.includes(TS_FIX) && !json.fix.includes(INCLUDE_FIX) && !json.fix.includes('does not read for the identity'), `[wording, json] fix names typescript, not includePaths (${json.fix})`)
}
{
  // both kinds listed: both fixes, and the identity sentence says which files it is about
  const root = mk('mixed')
  w(root, 'ds-lint.config.json', JSON.stringify({ includePaths: ['ui'], tokenSources: [], rules: {} }))
  w(root, 'ui/a.css', '.a{padding:8px}\n')
  w(root, 'ui/B.tsx', JSX_IN_TSX)
  w(root, 'emails/m.html', '<style>.a { padding: 12px; color: #123456 }</style>\n')
  spawnSync(process.execPath, [DNA_BIN, 'start', '--yes'], { cwd: root, encoding: 'utf8' })
  const { json, mcp, text, row } = checkIn(root)
  expect(JSON.stringify(json) === JSON.stringify(mcp), '[mixed] --json and dna_doctor agree')
  expect(row.includes(INCLUDE_FIX) && row.includes(TS_FIX), '[mixed, text, in the unscanned-styles row] both fixes are given')
  expect(json.fix.includes(INCLUDE_FIX) && json.fix.includes(TS_FIX), '[mixed, json] both fixes are given')
  const MIXED = 'except one whose resolver is unavailable: its style values are not read, but `dna start` still reads its `var()` references'
  expect(text.includes(MIXED) && json.detail.includes(MIXED),'[mixed] the identity sentence keeps the old claim and names the exception')
}
{
  // an outside-includePaths file keeps the original wording (no typescript needed to say it)
  const root = mk('outside')
  w(root, 'ds-lint.config.json', JSON.stringify({ includePaths: ['ui'], tokenSources: [], rules: {} }))
  w(root, 'ui/a.css', '.a{padding:8px}\n')
  w(root, 'emails/m.html', '<style>.a { padding: 12px; color: #123456 }</style>\n')
  spawnSync(process.execPath, [DNA_BIN, 'start', '--yes'], { cwd: root, encoding: 'utf8' })
  const { json, mcp, text, row } = checkIn(root)
  expect(JSON.stringify(json) === JSON.stringify(mcp), '[outside] --json and dna_doctor agree')
  expect(text.includes(`; ${OLD_ROW}`) && row.includes(`to have a file checked, ${INCLUDE_FIX} (dna reads stylesheets and JS/TS, not markup)`) && !row.includes(TS_FIX), '[outside, text] the original row and fix are unchanged')
  expect(json.detail.includes('— it is not a source for the identity either. Advisory, never an error') && json.fix.startsWith('each file is one `dna check` does not check and `dna start` does not read for the identity (a line ending in / is a directory of them; `--json` names every file). To have one checked, put it under includePaths') && !json.fix.includes(TS_FIX), '[outside, json] the original detail and fix are unchanged')
}
{
  // #425 — a file with BOTH reasons ("outside includePaths" and an unavailable resolver) is not one `dna start` reads: the original identity claim, and both fixes
  const root = mk('both-reasons')
  w(root, 'ds-lint.config.json', JSON.stringify({ includePaths: ['ui'], tokenSources: [], rules: {} }))
  w(root, 'ui/a.css', '.a{padding:8px}\n')
  w(root, 'emails/M.tsx', JSX_IN_TSX)
  spawnSync(process.execPath, [DNA_BIN, 'start', '--yes'], { cwd: root, encoding: 'utf8' })
  const { json, mcp, row } = checkIn(root)
  expect(JSON.stringify(json) === JSON.stringify(mcp), '[both reasons] --json and dna_doctor agree')
  expect(json.unscannedStyles.files.length === 1 && json.unscannedStyles.files[0].reasons.join(' | ') === 'outside includePaths | the resolver for .tsx is unavailable', `[both reasons] the file carries both reasons (${JSON.stringify(json.unscannedStyles.files.map((f) => f.reasons))})`)
  expect(row.includes('outside includePaths; the resolver for .tsx is unavailable:'), '[both reasons, text] the group heading names both reasons')
  expect(row.includes(`; ${OLD_ROW}`) && !row.includes('still reads'), '[both reasons, text] the identity note is the original one: this file is not read for the identity')
  expect(json.detail.includes('— it is not a source for the identity either. Advisory, never an error') && !json.detail.includes('still reads'), '[both reasons, json] detail says the same')
  expect(row.includes(INCLUDE_FIX) && row.includes(TS_FIX), '[both reasons, text] both fixes are given')
  expect(json.fix.includes(INCLUDE_FIX) && json.fix.includes(TS_FIX) && !json.fix.includes('whose style values `dna start` does not read'), '[both reasons, json] both fixes are given, and the file is not called one whose style values only are unread')
}
{
  // #425 — "dna start still reads their var() references" only for files it really reads: a .mjs under a dist/build/dot directory in includePaths is read by neither of its var() scans (a repository: its file list holds the dist file)
  const repoProject = (name, files) => {
    const root = mk(name)
    w(root, 'ds-lint.config.json', JSON.stringify({ includePaths: ['ui'], tokenSources: ['tokens/t.css'], rules: {} }))
    w(root, 'tokens/t.css', ':root { --surface: 0 0% 100%; }\n')
    w(root, 'ui/a.css', '.a{padding:8px}\n')
    for (const [f, c] of Object.entries(files)) w(root, f, c)
    spawnSync('git', ['init', '-q'], { cwd: root }); spawnSync('git', ['config', 'maintenance.auto', 'false'], { cwd: root }); spawnSync('git', ['config', 'gc.auto', '0'], { cwd: root })
    const started = noTs([DNA_BIN, 'start', '--yes'], root)
    if (started.status !== 0) { failures++; console.log(`  ✗ dna start failed: ${started.stderr || started.stdout}`) }
    return root
  }
  const HSL = 'export const X = () => <div style={{ background: "hsl(var(--surface))" }} />\n'
  const NOT_READ = 'except one whose resolver is unavailable and that is not a .mjs/.cjs/.mts/.cts file under a dist, build or dot directory: its style values are not read, but `dna start` still reads its `var()` references'
  const dist = checkIn(repoProject('dist-only', { 'ui/dist/x.mjs': HSL }))
  expect(dist.json.unscannedStyles.files.map((f) => f.path).join() === 'ui/dist/x.mjs', '[dist] the .mjs under ui/dist is listed')
  expect(JSON.stringify(dist.json) === JSON.stringify(dist.mcp), '[dist] --json and dna_doctor agree')
  expect(dist.row.includes(`; ${OLD_ROW}`) && !dist.row.includes('still reads') && !dist.json.detail.includes('still reads') && dist.json.detail.includes('not a source for the identity either'), '[dist, only file] it is not read for the identity, and doctor does not say dna start reads its var() references')
  expect(dist.row.includes(TS_FIX) && dist.json.fix.includes(TS_FIX), '[dist, only file] the fix is still the typescript one')
  const mixed = checkIn(repoProject('dist-mixed', { 'ui/dist/x.mjs': HSL, 'ui/dist/y.js': HSL, 'ui/B.tsx': JSX_IN_TSX }))
  expect(mixed.json.unscannedStyles.files.map((f) => f.path).join() === 'ui/B.tsx,ui/dist/x.mjs,ui/dist/y.js', `[dist, mixed] all three are listed (${mixed.json.unscannedStyles.files.map((f) => f.path)})`)
  expect(mixed.row.includes(NOT_READ) && mixed.json.detail.includes(NOT_READ), '[dist, mixed] the exception is narrowed to what dna start reads')
  // the .js under dist IS read (the var() consumption scan takes every .[jt]sx? in scope), so it alone keeps the full claim
  const js = checkIn(repoProject('dist-js', { 'ui/dist/y.js': HSL }))
  expect(js.row.includes(`; ${READS}`) && js.json.detail.includes(READS), '[dist, .js] a .js under dist is read by the var() scan: the claim is kept')
  // a file named with a combining accent (NFD): git lists it in NFC where the file system folds, the directory walk may give NFD; it is still the file `dna start` reads
  const nfd = checkIn(repoProject('nfd', { 'ui/Café.tsx': HSL }))
  expect(nfd.json.unscannedStyles.files.length === 1 && nfd.row.includes(`; ${READS}`) && nfd.json.detail.includes(READS), `[nfd] a .tsx named in NFD keeps the "still reads" note (${nfd.json.detail})`)
  // a .mjs outside any tool directory is read by the composition scan: unchanged
  const plain = checkIn(repoProject('plain-mjs', { 'ui/x.mjs': HSL }))
  expect(plain.row.includes(`; ${READS}`) && plain.json.detail.includes(READS), '[dist, plain .mjs] a .mjs outside dist/build/dot directories is read by the composition scan: the claim is kept')
}
{
  // #425 — the docs and the dna_doctor description name the reason with a placeholder extension, never a fixed `.tsx`
  const readme = fs.readFileSync(path.join(HERE, '..', 'docs', 'REFERENCE.md'), 'utf8')
  const tool = fs.readFileSync(path.join(HERE, '..', 'mcp', 'tools', 'doctor-tools.mjs'), 'utf8')
  expect(!/resolver for \.tsx is unavailable/.test(readme) && (readme.match(/resolver for <ext> is\s+unavailable/g) ?? []).length >= 2, '[docs] the README names the unavailable-resolver reason with <ext>, not .tsx')
  expect(!/resolver for \.tsx is unavailable/.test(tool) && tool.includes('the resolver for <ext> is unavailable'), '[docs] the dna_doctor description names it with <ext>, not .tsx')
}

for (const d of tmps) fs.rmSync(d, { recursive: true, force: true })
console.log(failures === 0 ? '\n✓ script-kind: all checks passed\n' : `\n✗ script-kind: ${failures} failure(s)\n`)
process.exit(failures === 0 ? 0 : 1)
