#!/usr/bin/env node
/**
 * Issue #642 (ADR-0006 §4, "Moves from outside the checked root") — learned engine, diff, hook and
 * `--base` mode: dna checks a folder below the top of its git repository (`apps/web` of a monorepo),
 * and a file moved INTO it from elsewhere in the repository is compared with its source's base blob,
 * as a rename inside the folder is (#555), when that source is an ordinary source file.
 *
 *   [move]      the cal.diy shape: `git mv packages/features/…/Event.tsx apps/web/ui/…` blocks
 *               nothing, in diff, hook and `--base` mode, but the file is judged in full against the
 *               folder's system and every value it carries is held at warn, named "moved in from"
 *               (review round 1); a move plus one drift line blocks on that line; named on one ℹ
 *               line and in `--json`; GIT_LITERAL_PATHSPECS=1 does not break the pairing
 *   [edit]      a move plus an edit: the added drift lines still block, the moved ones do not
 *   [unpaired]  a move git does not pair (under its similarity) is a new file, as before
 *   [test]      a source that is a test file (#641 patterns) is judged as a new file
 *   [new]       a source that is generated at the base (#640 header), under a library or build
 *               folder, or a link, is judged as a new file, named with why
 *   [inside]    a source inside the project but outside includePaths stays a new file (#555)
 *   [names]     a quoted unicode path with a newline: paired, read via git only, escaped when printed
 *   [top]       dna at the top of its repository asks git nothing more
 *   [unit]      the path refusals, the raw parser (linear), the source (no file system, dotAll)
 *   [old]       the old engine: the move blocks as before, no key, no line
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { runLint } from '../core/index.mjs'
import { sourcePathRefusal, parseRawRenames, shownName, modeRefusal } from '../core/moved-in.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const BIN = path.join(HERE, '..', 'bin', 'dna.mjs')
let failures = 0
const expect = (cond, msg, detail) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`); if (detail) console.log(`      ${String(detail).split('\n').join('\n      ')}`) } else console.log(`  ✓ ${msg}`) }
console.log('\nmoves from outside the checked root (issue #642)')

const w = (root, f, c) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), c) }
const git = (root, ...args) => spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', '-c', 'core.quotePath=true', ...args], { cwd: root, encoding: 'utf8' })
const commit = (root, msg) => { git(root, 'add', '-A'); return git(root, 'commit', '-qm', msg) }
const dna = (root, ...args) => spawnSync(process.execPath, [BIN, ...args], { cwd: root, encoding: 'utf8' })
async function lint(opts) {
  const log = console.log, err = console.error
  const out = []
  console.log = (...a) => out.push(a.join(' ')); console.error = () => {}
  try { const r = await runLint(opts); r.printed = out.join('\n'); return r } finally { console.log = log; console.error = err }
}
const show = (r) => JSON.stringify({ code: r.code, errors: r.errors.map((f) => `${f.file}:${f.line} ${f.value.split(' ')[0]}`), existing: (r.existing ?? []).length, countRose: r.countRose, renamedOut: r.testFiles?.skipped?.renamedOut })
const lines642 = (r) => r.printed.split('\n').filter((l) => /#642/.test(l)).join('\n')

const CONFIG = ['ds-lint', 'config', 'json'].join('.')
const TW = ['tailwind', 'config', 'js'].join('.')
const THEME = "module.exports = { content: ['ui/**/*.tsx'], theme: { spacing: { 0: '0px', 1: '4px', 2: '8px', 3: '12px', 4: '16px', 8: '32px' }, fontSize: { xs: '12px', sm: '14px', base: '16px' } } }\n"
// a component with three near misses (errors) and plenty of plain lines, so git calls a move with an edit a rename
const PLAIN = Array.from({ length: 16 }, (_, i) => `export const helper${i} = (x: number) => x + ${i}\n`).join('')
const DRIFT = `${PLAIN}export const M = () => (\n  <div>\n    <div className="p-[13px] mt-[7px]">a</div>\n    <div className="gap-[11px]">b</div>\n  </div>\n)\n`
const WEB = 'apps/web'

/** A monorepo: `apps/web` is the checked project (dna started there), `files` (top-relative) elsewhere. */
function monorepo({ files = {}, config = { engine: 'learned' } } = {}) {
  const top = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-642-'))
  w(top, `${WEB}/${TW}`, THEME)
  for (let i = 0; i < 6; i++) w(top, `${WEB}/ui/p${i}.tsx`, `export const P${i} = () => <div className="p-4 px-2 py-1 text-sm gap-2">x</div>\n`)
  for (const [f, c] of Object.entries(files)) w(top, f, c)
  w(top, `${WEB}/${CONFIG}`, JSON.stringify({ includePaths: ['ui'], tokenSources: [TW], ...config }))
  git(top, 'init', '-q', '-b', 'main')
  dna(path.join(top, WEB), 'start', '--yes')
  commit(top, 'init')
  return { top, web: path.join(top, WEB) }
}
const SRC = 'packages/features/bookings/components/event/Event.tsx'
const DST = `${WEB}/ui/modules/calendars/event/Event.tsx`

// ── move: the cal.diy shape, in diff, hook and --base mode — counted as moved, still warned ─────
// The Reviewer's two-package probe: package A holds 13/7/11px and #e11d48; the checked app B is on a
// 4px grid with no #e11d48. A pure move blocks nothing, and every value it carries is named at warn.
const CARD = `${DRIFT}export const C = () => <p className="text-[#e11d48]">c</p>\n`
const CARRIED = ['p-[13px]', 'mt-[7px]', 'gap-[11px]', 'text-[#e11d48]']
const heldOK = (r, from) => CARRIED.every((v) => r.warnings.some((f) => f.value.startsWith(v) && f.movedInFrom === from)) && r.warnings.filter((f) => f.movedInFrom).length === CARRIED.length
{
  const { top, web } = monorepo({ files: { [SRC]: CARD } })
  fs.mkdirSync(path.dirname(path.join(top, DST)), { recursive: true })
  git(top, 'mv', SRC, DST)
  const d = await lint({ root: web, base: 'HEAD' })
  const h = await lint({ root: web, base: 'HEAD', staged: true })
  const want = JSON.stringify([{ from: SRC, to: 'ui/modules/calendars/event/Event.tsx' }])
  expect(d.code === 0 && d.errors.length === 0 && heldOK(d, SRC) && JSON.stringify(d.countRose?.movedIn?.compared) === want && d.countRose.movedIn.held === 4 && (d.existing ?? []).length === 0, '[move] diff mode: a pure move from another package blocks nothing, and every value it carries is named at warn ("moved in from"), none hidden as existing', show(d))
  expect(h.code === 0 && h.errors.length === 0 && heldOK(h, SRC) && JSON.stringify(h.countRose?.movedIn?.compared) === want, '[move] hook (staged): the same', show(h))
  expect(/ℹ moved in \(#642\): 1 file\(s\) moved into the checked folder from elsewhere in the repository, judged in full against this folder's system and compared with their old path at the base: packages\/features\/bookings\/components\/event\/Event\.tsx → ui\/modules\/calendars\/event\/Event\.tsx; 4 finding\(s\) the move carried in are held at warn \(3 of them an error otherwise\)/.test(d.printed), '[move] the ℹ line names the move and how many findings are held at warn', lines642(d))
  expect(/warn +off-system-near-miss +ui\/modules\/calendars\/event\/Event\.tsx:19 +p-\[13px\].*\(moved in from packages\/features\/bookings\/components\/event\/Event\.tsx: held at warn, an error otherwise\)/.test(d.printed), '[move] each held finding says on its line where it was moved in from', d.printed.split('\n').filter((l) => /moved in from/.test(l)).join('\n'))
  commit(top, 'move')
  const b = await lint({ root: web, base: 'HEAD~1' })
  expect(b.code === 0 && b.errors.length === 0 && heldOK(b, SRC) && JSON.stringify(b.countRose?.movedIn?.compared) === want, '[move] --base (a PR gate) against the commit before the move: the same', show(b))
  const j = dna(web, 'check', '--only=lint', '--base=HEAD~1', '--json')
  let jd = null
  try { jd = JSON.parse(j.stdout) } catch { /* named below */ }
  const jHeld = (jd?.findings ?? []).filter((f) => f.movedInFrom === SRC)
  expect(j.status === 0 && JSON.stringify(jd?.countRose?.movedIn?.compared) === want && Array.isArray(jd?.countRose?.movedIn?.asNew) && jd.countRose.movedIn.held === 4 && jHeld.length === 4 && jHeld.every((f) => f.severity === 'warn' && /moved in from/.test(f.message)), '[move] `dna check --json`: countRose.movedIn, and each held finding at warn with movedInFrom', j.stdout.slice(0, 900))
  // the same move, made by a delete and an add (git pairs it the same way)
  const m2 = monorepo({ files: { [SRC]: CARD } })
  fs.rmSync(path.join(m2.top, SRC)); w(m2.top, DST, CARD)
  git(m2.top, 'add', '-A')
  const d2 = await lint({ root: m2.web, base: 'HEAD', staged: true })
  expect(d2.code === 0 && d2.errors.length === 0 && heldOK(d2, SRC) && d2.countRose?.movedIn?.compared?.length === 1, '[move] a delete plus the same content added inside: paired by git, nothing blocks, every value named at warn', show(d2))
  // a move plus one added drift line: that line blocks (Reviewer probe), the carried ones warn
  const m3 = monorepo({ files: { [SRC]: CARD } })
  fs.mkdirSync(path.dirname(path.join(m3.top, DST)), { recursive: true })
  git(m3.top, 'mv', SRC, DST); fs.appendFileSync(path.join(m3.top, DST), 'export const Y = () => <i className="mb-[17px]" />\n')
  const d3 = await lint({ root: m3.web, base: 'HEAD' })
  git(m3.top, 'add', '-A')
  const h3 = await lint({ root: m3.web, base: 'HEAD', staged: true })
  commit(m3.top, 'move+1')
  const b3 = await lint({ root: m3.web, base: 'HEAD~1' })
  for (const [r, mode] of [[d3, 'diff'], [h3, 'hook'], [b3, '--base']]) expect(r.code === 1 && r.errors.length === 1 && r.errors[0].value.startsWith('mb-[17px]') && r.errors[0].line === 24 && !r.errors[0].movedInFrom && heldOK(r, SRC), `[move] ${mode}: a move plus one added drift line: an error on that line only, the carried values at warn`, show(r))
}
// review round 2 — a carried use moved on into another file of the folder in the same change: the
// #555 netting pairs its rise with the fall in the moved-in file, so it is held at warn and named too,
// never existing; the summary line counts held findings on their own
{
  const { top, web } = monorepo({ files: { [SRC]: CARD } })
  fs.mkdirSync(path.dirname(path.join(top, DST)), { recursive: true })
  git(top, 'mv', SRC, DST)
  fs.writeFileSync(path.join(top, DST), fs.readFileSync(path.join(top, DST), 'utf8').replace('className="p-[13px] mt-[7px]"', 'className="mt-[7px]"'))
  w(top, `${WEB}/ui/p0.tsx`, 'export const P0 = () => <div className="p-4 px-2 py-1 text-sm gap-2">x</div>\nexport const Q0 = () => <div className="p-[13px]">y</div>\n')
  const d = await lint({ root: web, base: 'HEAD' })
  git(top, 'add', '-A')
  const h = await lint({ root: web, base: 'HEAD', staged: true })
  commit(top, 'move on')
  const b = await lint({ root: web, base: 'HEAD~1' })
  for (const [r, mode] of [[d, 'diff'], [h, 'hook'], [b, '--base']]) {
    const p0 = r.warnings.find((f) => f.file === 'ui/p0.tsx' && f.value.startsWith('p-[13px]'))
    expect(r.code === 0 && r.errors.length === 0 && p0?.movedInFrom === SRC && (r.existing ?? []).length === 0 && r.countRose?.movedIn?.held === 4 && r.countRose.new === 0 && r.countRose.movedInHeld === 4, `[move-on] ${mode}: a carried p-[13px] moved on into ui/p0.tsx is held at warn with movedInFrom, never existing`, show(r))
    expect(/· 0 new · 4 moved in \(held at warn\) · 0 existing/.test(r.printed), `[move-on] ${mode}: the summary line counts the held findings on their own`, r.printed.split('\n').find((l) => /ds-lint/.test(l)))
  }
  // a real new use beside the carried ones counts as new
  w(top, `${WEB}/ui/p1.tsx`, 'export const P1 = () => <div className="p-4 px-2 py-1 text-sm gap-2">x</div>\nexport const R = () => <i className="mb-[17px]" />\n')
  const n = await lint({ root: web, base: 'HEAD~1' })
  expect(n.code === 1 && /· 1 new · 4 moved in \(held at warn\) · 0 existing/.test(n.printed) && n.countRose.new === 1, '[move-on] a real new value beside them: "1 new · 4 moved in (held at warn)"', n.printed.split('\n').find((l) => /ds-lint/.test(l)))
}
// GIT_LITERAL_PATHSPECS=1 in the user's environment does not stop the pairing (review)
{
  const { top, web } = monorepo({ files: { [SRC]: CARD } })
  fs.mkdirSync(path.dirname(path.join(top, DST)), { recursive: true })
  git(top, 'mv', SRC, DST)
  const was = process.env.GIT_LITERAL_PATHSPECS
  process.env.GIT_LITERAL_PATHSPECS = '1'
  let h
  try { h = await lint({ root: web, base: 'HEAD', staged: true }) } finally { if (was === undefined) delete process.env.GIT_LITERAL_PATHSPECS; else process.env.GIT_LITERAL_PATHSPECS = was }
  expect(h.code === 0 && h.countRose?.movedIn?.compared?.length === 1 && !h.countRose.movedIn.asNew.length && heldOK(h, SRC), '[move] with GIT_LITERAL_PATHSPECS=1 set, the move is still paired and compared', show(h))
}

// ── edit: a move plus an edit — the added drift lines still block ───────────────────────────────
{
  const { top, web } = monorepo({ files: { [SRC]: DRIFT } })
  fs.mkdirSync(path.dirname(path.join(top, DST)), { recursive: true })
  git(top, 'mv', SRC, DST)
  const text = fs.readFileSync(path.join(top, DST), 'utf8').replace('<div className="gap-[11px]">b</div>', '<div className="gap-[11px] mb-[17px]">b</div>') + 'export const Z = () => <i className="ml-[21px] p-[13px]" />\n'
  fs.writeFileSync(path.join(top, DST), text)
  git(top, 'add', '-A')
  const raw = git(top, 'diff', '--cached', '-M', '--name-status').stdout
  const h = await lint({ root: web, base: 'HEAD', staged: true })
  const d = await lint({ root: web, base: 'HEAD' })
  const vals = (r) => r.errors.map((f) => f.value.split(' ')[0]).sort().join(',')
  const held = (r) => r.warnings.filter((f) => f.movedInFrom === SRC).map((f) => f.value.split(' ')[0]).sort().join(',')
  expect(/^R\d+/m.test(raw), '[edit] git calls the edited move a rename (setup)', raw)
  expect(h.code === 1 && vals(h) === 'mb-[17px],p-[13px]' && h.errors.find((f) => f.value.startsWith('p-['))?.line === 23 && h.warnings.some((f) => f.value.startsWith('ml-[21px]') && !f.movedInFrom) && held(h) === 'gap-[11px],mt-[7px],p-[13px]' && h.countRose?.movedIn?.compared?.length === 1, '[edit] hook: a move plus an edit blocks exactly the values the edit added (a second p-[13px] too; ml-[21px] warns), the moved ones held at warn', show(h))
  expect(d.code === 1 && vals(d) === vals(h) && held(d) === held(h), '[edit] diff mode: the same', show(d))
  expect(!h.errors.some((f) => f.line === 18 && f.value.startsWith('mt-')), '[edit] the moved mt-[7px] is not an error', show(h))
}

// ── unpaired: below git's similarity it is a new file, as before ────────────────────────────────
{
  const small = 'export const M = () => <div className="p-[13px] mt-[7px] gap-[11px]">a</div>\n'
  const { top, web } = monorepo({ files: { 'packages/x/Small.tsx': small } })
  fs.rmSync(path.join(top, 'packages/x/Small.tsx'))
  w(top, `${WEB}/ui/Small.tsx`, 'export const N = () => <div className="p-[13px]">b</div>\nexport const O = 1\nexport const Q = 2\n')
  git(top, 'add', '-A')
  const h = await lint({ root: web, base: 'HEAD', staged: true })
  expect(h.code === 1 && h.errors.length === 1 && !h.countRose?.movedIn, '[unpaired] a rewrite git does not pair is a new file: its value blocks, nothing named', show(h))
}

// ── test: a source that is a test file is judged as a new file ───────────────────────────────────
{
  const T = 'packages/features/__tests__/Event.tsx'
  const { top, web } = monorepo({ files: { [T]: DRIFT } })
  fs.mkdirSync(path.join(web, 'ui/m'), { recursive: true })
  git(top, 'mv', T, `${WEB}/ui/m/Event.tsx`)
  const h = await lint({ root: web, base: 'HEAD', staged: true })
  const d = await lint({ root: web, base: 'HEAD' })
  expect(h.code === 1 && h.errors.length === 3 && !h.countRose?.movedIn?.compared?.length && h.testFiles?.skipped?.renamedOut?.[0]?.from === T && /renamed out of a test path judged as new files: packages\/features\/__tests__\/Event\.tsx → ui\/m\/Event\.tsx/.test(h.printed), '[test] hook: a move out of an outside test folder is judged as new (3 errors), named on the #641 line', show(h) + '\n' + h.printed.split('\n').filter((l) => /#641|test path/.test(l)).join('\n'))
  expect(d.code === 1 && d.errors.length === 3, '[test] diff mode: the same', show(d))
  // under "testFiles": false it is an ordinary move
  const o = monorepo({ files: { [T]: DRIFT }, config: { engine: 'learned', testFiles: false } })
  fs.mkdirSync(path.join(o.web, 'ui/m'), { recursive: true })
  git(o.top, 'mv', T, `${WEB}/ui/m/Event.tsx`)
  const oh = await lint({ root: o.web, base: 'HEAD', staged: true })
  expect(oh.code === 0 && oh.countRose?.movedIn?.compared?.length === 1, '[test] under "testFiles": false the test file is an ordinary source', show(oh))
}

// ── new: generated, library, build, hidden, a link ────────────────────────────────────────────────
{
  const GEN = `// @generated by the registry script — do not edit\n${DRIFT}`
  const cases = [
    ['packages/gen/Event.tsx', GEN, /generated at the base \("@generated"\)/],
    ['packages/ui/vendor/Event.tsx', DRIFT, /under a library folder \(vendor\/\)/],
    ['packages/ui/node_modules/lib/Event.tsx', DRIFT, /under a library folder \(node_modules\/\)/],
    ['packages/ui/dist/Event.tsx', DRIFT, /under a build output folder \(dist\/\)/],
    ['packages/.cache/Event.tsx', DRIFT, /under a hidden folder \(\.cache\/\)/],
  ]
  for (const [from, content, why] of cases) {
    const { top, web } = monorepo({ files: { [from]: content } })
    git(top, 'add', '-f', from); git(top, 'commit', '-qm', 'force-add')
    git(top, 'mv', '-f', from, `${WEB}/ui/Event.tsx`)
    const h = await lint({ root: web, base: 'HEAD', staged: true })
    const n = h.countRose?.movedIn?.asNew ?? []
    expect(h.code === 1 && h.errors.length === 3 && n.length === 1 && n[0].from === from && why.test(n[0].reason) && !h.countRose.movedIn.compared.length && /judged as new files: .* \(/.test(lines642(h)), `[new] a source ${from} is judged as a new file (3 errors), named with why`, show(h) + '\n' + lines642(h))
  }
  // a link at the source
  const { top, web } = monorepo({ files: { 'packages/x/target.tsx': DRIFT } })
  fs.symlinkSync('target.tsx', path.join(top, 'packages/x/Link.tsx')); commit(top, 'link')
  git(top, 'mv', 'packages/x/Link.tsx', `${WEB}/ui/Link.tsx`)
  const h = await lint({ root: web, base: 'HEAD', staged: true })
  expect(!h.countRose?.movedIn?.compared?.length, '[new] a link is never a base', show(h))
}

// ── inside: a source in the project but outside includePaths stays a new file (#555) ─────────────
{
  const { top, web } = monorepo({ files: { [`${WEB}/legacy/Event.tsx`]: DRIFT } })
  git(top, 'mv', `${WEB}/legacy/Event.tsx`, `${WEB}/ui/Event.tsx`)
  const h = await lint({ root: web, base: 'HEAD', staged: true })
  expect(h.code === 1 && h.errors.length === 3 && !h.countRose?.movedIn && !h.countRose?.renamed, '[inside] a move from a project folder dna does not scan is a new file, as before (#555)', show(h))
}

// ── names: a quoted unicode path with a newline, read via git only, escaped when printed ──────────
{
  const from = 'packages/fé "q"/Ev\nent.tsx'
  const { top, web } = monorepo({ files: { [from]: DRIFT } })
  fs.mkdirSync(path.join(web, 'ui/ü'), { recursive: true })
  git(top, 'mv', from, `${WEB}/ui/ü/Évent.tsx`)
  const h = await lint({ root: web, base: 'HEAD', staged: true })
  const c = h.countRose?.movedIn?.compared ?? []
  expect(h.code === 0 && h.errors.length === 0 && c.length === 1 && c[0].from === from && c[0].to.normalize('NFC') === 'ui/ü/Évent.tsx', '[names] a source with a quote, a space, unicode and a newline is paired and compared', show(h))
  expect(/packages\/fé "q"\/Ev\\u000aent\.tsx → ui\/ü\/Évent\.tsx/.test(lines642(h).normalize('NFC')) && !/Ev\nent/.test(lines642(h)), '[names] the newline is printed escaped', lines642(h))
  expect(shownName('a\tb‮c') === 'a\\u0009b\\u202ec', '[names] tabs and bidi controls are escaped')
}

// ── top: dna at the top of its repository asks git nothing more ──────────────────────────────────
{
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-642-top-'))
  w(root, TW, THEME)
  for (let i = 0; i < 6; i++) w(root, `ui/p${i}.tsx`, `export const P${i} = () => <div className="p-4 px-2 py-1 text-sm gap-2">x</div>\n`)
  w(root, 'lib/Event.tsx', DRIFT)
  w(root, CONFIG, JSON.stringify({ includePaths: ['ui'], tokenSources: [TW], engine: 'learned' }))
  git(root, 'init', '-q', '-b', 'main'); dna(root, 'start', '--yes'); commit(root, 'init')
  git(root, 'mv', 'lib/Event.tsx', 'ui/Event.tsx')
  const h = await lint({ root, base: 'HEAD', staged: true })
  expect(h.code === 1 && h.errors.length === 3 && !h.countRose?.movedIn, '[top] at the top of a repository a move from outside includePaths is a new file, as before', show(h))
}

// ── unit ─────────────────────────────────────────────────────────────────────────────────────────
{
  expect(['../x.tsx', 'a/../b.tsx', './a.tsx', 'a//b.tsx', '/abs.tsx', '', 'a/./b.tsx'].every((p) => sourcePathRefusal(p) === 'not a path in the repository'), '[unit] empty, ".", ".." segments and absolute paths are refused')
  expect(sourcePathRefusal('packages/a/Event.tsx') === null && sourcePathRefusal('packages/Vendor/x.tsx') === 'under a library folder (Vendor/)' && sourcePathRefusal('vendor.tsx') === null && sourcePathRefusal('a/build/x.tsx') === 'under a build output folder (build/)', '[unit] library, build and hidden folders, by whole directory segments, any case')
  expect(modeRefusal('100644', '100755') === null && modeRefusal('120000', '100644') === 'a link' && modeRefusal('100644', '160000') === 'a submodule', '[unit] modes: a plain file both sides')
  const Z = '0'.repeat(40)
  const raw = `:100644 100644 ${Z} ${Z} R087\0a/x.tsx\0b/y.tsx\0:100644 000000 ${Z} ${Z} D\0c.tsx\0:100644 100644 ${Z} ${Z} R100\0d\ne.tsx\0f.tsx\0`
  expect(JSON.stringify(parseRawRenames(raw).map((p) => [p.from, p.to])) === JSON.stringify([['a/x.tsx', 'b/y.tsx'], ['d\ne.tsx', 'f.tsx']]), '[unit] the raw -z listing: renames only, names with a newline kept whole')
  const many = Array.from({ length: 200_000 }, (_, i) => `:100644 100644 ${Z} ${Z} R090\0p/${i}.tsx\0q/${i}.tsx\0`).join('')
  const t0 = Date.now()
  const n = parseRawRenames(many).length
  expect(n === 200_000 && Date.now() - t0 < 3000, '[unit] 200,000 renames parse in linear time', `${Date.now() - t0} ms`)
  const t1 = Date.now()
  expect(sourcePathRefusal(`${'a/'.repeat(200_000)}x.tsx`) === null && parseRawRenames(`:${'1'.repeat(1_000_000)}`).length === 0 && Date.now() - t1 < 1500, '[unit] a huge path and a huge malformed field are linear', `${Date.now() - t1} ms`)
  const src = fs.readFileSync(path.join(HERE, '..', 'core', 'moved-in.mjs'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
  const regexes = [...src.matchAll(/(?<![\w)\]])\/(?![/*\s])((?:\\.|\[[^\]\n]*\]|[^/\n\\[])+)\/([a-z]*)/g)].filter((m) => m[1].includes('^') || m[1].includes('$'))
  expect(!/\bfs\b|node:fs|readFileSync|statSync|existsSync|lstat|realpath/.test(src) && regexes.length >= 3 && regexes.every((m) => m[2].includes('s')), '[unit] the source never touches the file system, and every line regex has the dotAll flag', regexes.map((m) => m[0]).join('  '))
}

// ── old: the old engine is unchanged ─────────────────────────────────────────────────────────────
{
  const { top, web } = monorepo({ files: { [SRC]: DRIFT }, config: { engine: 'old' } })
  fs.mkdirSync(path.dirname(path.join(top, DST)), { recursive: true })
  git(top, 'mv', SRC, DST)
  const h = await lint({ root: web, base: 'HEAD', staged: true })
  const d = await lint({ root: web, base: 'HEAD' })
  expect(h.code === 1 && h.errors.length >= 3 && d.errors.length === h.errors.length && !h.countRose && !d.countRose && !/#642/.test(h.printed + d.printed), '[old] the old engine judges the moved file as before: no countRose, no line', show(h))
}

if (failures) { console.log(`\n${failures} check(s) failed`); process.exit(1) }
console.log('\nall moves-outside-root checks passed')
