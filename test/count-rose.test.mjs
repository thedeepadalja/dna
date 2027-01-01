#!/usr/bin/env node
/**
 * Issue #554 (M4, ADR-0006 §4) — learned engine, diff and hook mode: a finding blocks only when the
 * count of its key `(rule, kind, prop, normalised value)` rose in its file between the base and the
 * head. The others are reported as existing, never blocking, never dropped.
 *
 *   [keep]     an edited line keeping its value does not block
 *   [second]   a second use of an existing value blocks (the added line, not the edited one)
 *   [swap]     a removed use plus an added use of the same key does not block
 *   [new]      a new key blocks
 *   [shown]    existing findings are on the result, the log and the printed lines; the summary
 *              line names how many are new and how many existed; `check --json` carries them
 *   [base]     diff mode compares with the merge base of --base and HEAD, not --base itself
 *   [named]    a changed file whose base cannot be counted is named, and its findings are new
 *   [old]      the old engine counts nothing: a touched line blocks as before
 *
 * Issue #555 — repo-wide and rename-aware:
 *   [move]     a component moved to a new file (untracked, or out of a deleted file) does not block;
 *              the move is reported on one line and on `countRose.moved`
 *   [rename]   a renamed file is compared with its old path: one added value blocks, nothing else
 *              (even where git's own `diff.renames` is off); the rename is reported on one line
 *   [move+1]   a move plus one extra use blocks once — the extra use
 *   [elsewhere] a use removed in one file and one of the same key added in an unrelated changed
 *              file is netted (ADR-0006 §4: repo-wide), reported as a move, not blocking
 *   [old555]   the old engine: the moved use blocks as before, nothing reported
 *   [rename-scope] a file renamed out of an excluded folder is compared as a new file (review)
 *   [fall-named] a changed file a value may have fallen in that cannot be read (its base does not
 *              parse, a directory where it was) is named on the not-compared line; no move counted
 *   [ignored-not-moved] a use newly ignored in one file is not room for one added in another
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { runLint } from '../core/index.mjs'
import { NEAR_MISS } from '../core/judge.mjs'
// #658 — this file tests another mechanism on near misses that block: the pre-0.2.40 block policy ("block": "all")
const pre658 = (c) => (c?.engine === 'learned' && !c.rules?.['off-system-near-miss'] ? { ...c, rules: { ...(c.rules ?? {}), 'off-system-near-miss': { block: 'all' } } } : c)

const BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'dna.mjs')
let failures = 0
const expect = (cond, msg, detail) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`); if (detail) console.log(`      ${String(detail).split('\n').join('\n      ')}`) } else console.log(`  ✓ ${msg}`) }
console.log('\ncount rose: a finding blocks only when its value count rose in the file (issue #554)')

const w = (root, f, c) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), c) }
const git = (root, ...args) => spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { cwd: root, encoding: 'utf8' })
const commit = (root, msg) => { git(root, 'add', '-A'); return git(root, 'commit', '-qm', msg) }
const dna = (root, ...args) => spawnSync(process.execPath, [BIN, ...args], { cwd: root, encoding: 'utf8' })
async function lint(opts) {
  const log = console.log, err = console.error
  const out = []
  console.log = (...a) => out.push(a.join(' ')); console.error = () => {}
  try { const r = await runLint(opts); r.printed = out.join('\n'); return r } finally { console.log = log; console.error = err }
}
const errs = (r, text) => r.errors.filter((f) => f.value.startsWith(text))
const exists = (r, text) => (r.existing ?? []).filter((f) => f.value.startsWith(text))

const CONFIG = ['ds-lint', 'config', 'json'].join('.')
const IDENTITY = `palette:
  brand: { value: "#0055aa", from: code }
scales:
  spacing: 8
  type:
    small: { value: "12", from: code }
    body: { value: "14", from: code }
    large: { value: "20", from: code }
families:
  allowed: []
`
const X = 'app/x.css'
/** A plain-CSS project with a convention tier, its usage recorded (`.dna/usage.json`) and committed.
 *  `app/x.css` holds one use of 17px, a near miss of the declared 16px (an error). The type scale
 *  is 12/14/20px: three steps, so 14px is a near-miss target (no sparse axis, #617). */
function project(config = { engine: 'learned' }, x = '.x { padding: 17px; }\n.y { margin: 8px; }\n') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-554-'))
  w(root, '.dna/identity.yaml', IDENTITY)
  w(root, 'app/tokens.css', ':root { --brand: #0055aa; --spacing-1: 8px; --spacing-2: 16px; --spacing-3: 24px; --font-size-small: 12px; --font-size-body: 14px; --font-size-large: 20px; --radius-sm: 4px; }\n')
  for (let i = 0; i < 10; i++) w(root, `app/f${i}.css`, `.f { padding: 16px; margin: 8px; gap: 24px; color: #0055aa; font-size: 14px; border-radius: 4px; }\n`)
  w(root, X, x)
  w(root, CONFIG, JSON.stringify(pre658({ includePaths: ['app'], tokenSources: ['app/**/*.css'], ...config })))
  git(root, 'init', '-q', '-b', 'main')
  return root
}
async function recorded(config) {
  const root = project(config)
  await lint({ root, audit: true }) // records .dna/usage.json on the learned engine
  commit(root, 'init')
  return root
}

// ── an edited line keeping its value ─────────────────────────────────────────────────────────
{
  const root = await recorded()
  w(root, X, '.x { padding: 17px; margin: 8px; }\n.y { margin: 8px; }\n')
  const r = await lint({ root, base: 'HEAD' })
  expect(r.code === 0 && !r.errors.length && (r.existing ?? []).length === 1 && r.existing[0].line === 1 && r.existing[0].rule === NEAR_MISS && r.existing[0].severity === 'error', '[keep] an edited line keeping its value does not block: the near miss is existing (error, not blocking)', JSON.stringify({ code: r.code, errors: r.errors.map((e) => e.value), existing: r.existing?.map((e) => e.value) }))
  expect(r.countRose?.new === 0 && r.countRose?.existing === 1 && /^[0-9a-f]{40}/.test(r.countRose?.base ?? ''), '[shown] countRose: 0 new, 1 existing, the base commit', JSON.stringify(r.countRose))
  expect(/⚠ ds-lint — 0 error\(s\), 0 warning\(s\) — diff vs HEAD \(changed lines\) · 0 new · 1 existing/.test(r.printed) && /\n {2}exists off-system-near-miss\s+app\/x\.css:1 {2}\.x \{ padding: 17px; margin: 8px; \}|exists off-system-near-miss +app\/x\.css:1 +padding: 17px/.test(r.printed), '[shown] the summary line names new and existing; the existing finding is printed, marked', r.printed)
  const logged = fs.readFileSync(path.join(root, '.dna/log.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((e) => e.runId === JSON.parse(fs.readFileSync(path.join(root, '.dna/log.jsonl'), 'utf8').trim().split('\n').pop()).runId)
  expect(logged.some((e) => e.type === 'existing' && e.rule === NEAR_MISS && e.file === X && e.line === 1) && !logged.some((e) => e.type === 'violation' && e.file === X), '[shown] the log holds it as `existing`, not as a violation', JSON.stringify(logged))
  const j = dna(root, 'check', '--only=lint', '--json')
  let doc = null
  try { doc = JSON.parse(j.stdout) } catch { /* named below */ }
  expect(j.status === 0 && doc?.countRose?.existing === 1 && doc?.existing?.length === 1 && doc.existing[0].rule === NEAR_MISS && doc.existing[0].severity === 'error' && doc.existing[0].file === X && !doc.findings.some((f) => f.file === X), '[shown] `dna check --json` (the hook\'s base, HEAD): exit 0, `existing` and `countRose`, not in `findings`', j.stdout.slice(0, 800) + j.stderr)
}

// ── a second use of an existing value ────────────────────────────────────────────────────────
{
  const root = await recorded()
  w(root, X, '.x { padding: 17px; margin: 8px; }\n.y { margin: 8px; }\n.z { padding: 17px; }\n')
  const r = await lint({ root, base: 'HEAD' })
  const e = errs(r, '.z'), x = exists(r, '.x')
  expect(r.code === 1 && r.errors.length === 1 && r.errors[0].file === X && r.errors[0].line === 3 && r.errors[0].rule === NEAR_MISS && (r.existing ?? []).length === 1 && r.existing[0].line === 1, '[second] a second use of an existing value blocks — the added line; the edited line stays existing', JSON.stringify({ code: r.code, errors: r.errors.map((f) => `${f.line} ${f.value}`), existing: r.existing?.map((f) => `${f.line} ${f.value}`), e, x }))
  expect(r.countRose?.new === 1 && r.countRose?.existing === 1 && /· 1 new · 1 existing/.test(r.printed), '[shown] 1 new · 1 existing', JSON.stringify(r.countRose))
}

// ── a removed use plus an added use of the same key ──────────────────────────────────────────
{
  const root = await recorded()
  w(root, X, '.x { padding: 16px; }\n.y { margin: 8px; }\n.w { padding: 17px; }\n')
  const r = await lint({ root, base: 'HEAD' })
  expect(r.code === 0 && !r.errors.length && (r.existing ?? []).length === 1 && r.existing[0].line === 3, '[swap] a use removed and one of the same key added does not block (count 1 → 1): existing', JSON.stringify({ code: r.code, errors: r.errors.map((f) => f.value), existing: r.existing?.map((f) => `${f.line} ${f.value}`) }))
}

// ── a new key ────────────────────────────────────────────────────────────────────────────────
{
  const root = await recorded()
  w(root, X, '.x { padding: 17px; }\n.y { margin: 8px; font-size: 15px; }\n')
  const r = await lint({ root, base: 'HEAD' })
  expect(r.code === 1 && r.errors.length === 1 && /font-size: 15px/.test(r.errors[0].value) && r.errors[0].rule === NEAR_MISS && !(r.existing ?? []).length, '[new] a value not in the file at the base blocks', JSON.stringify({ code: r.code, errors: r.errors.map((f) => f.value), existing: r.existing?.map((f) => f.value) }))
  // the same value under another property is another key
  w(root, X, '.x { padding: 17px; }\n.y { margin: 17px; }\n')
  const m = await lint({ root, base: 'HEAD' })
  expect(m.code === 1 && m.errors.length === 1 && /margin: 17px/.test(m.errors[0].value), '[new] the same value under another property is another key: it blocks', JSON.stringify(m.errors.map((f) => f.value)))
  // an untracked file: nothing at the base, every use is new
  w(root, 'app/n.css', '.n { padding: 17px; }\n')
  w(root, X, '.x { padding: 17px; }\n.y { margin: 8px; }\n')
  const u = await lint({ root, base: 'HEAD' })
  expect(u.code === 1 && u.errors.length === 1 && u.errors[0].file === 'app/n.css', '[new] a file not at the base (untracked): its uses are new', JSON.stringify(u.errors.map((f) => `${f.file} ${f.value}`)))
}

// ── the merge base ───────────────────────────────────────────────────────────────────────────
{
  const root = await recorded()
  git(root, 'checkout', '-qb', 'feature')
  w(root, X, '.x { padding: 17px; }\n.y { margin: 8px; }\n.z { padding: 17px; }\n')
  commit(root, 'feature adds a second 17px')
  git(root, 'checkout', '-q', 'main')
  w(root, X, '.x { padding: 17px; }\n.y { margin: 8px; }\n.q { padding: 17px; }\n')
  commit(root, 'main adds another 17px')
  git(root, 'checkout', '-q', 'feature')
  const r = await lint({ root, base: 'main' })
  const mb = git(root, 'merge-base', 'main', 'HEAD').stdout.trim()
  expect(r.code === 1 && r.errors.length === 1 && r.errors[0].line === 3 && r.countRose?.base === mb, '[base] --base=main compares with the merge base (1 use → 2), not main (2 → 2): the feature\'s second use blocks', JSON.stringify({ code: r.code, errors: r.errors.map((f) => `${f.line} ${f.value}`), countRose: r.countRose, mb }))
}

// ── a base that cannot be counted ────────────────────────────────────────────────────────────
{
  const root = project({ engine: 'learned' }, '.x { padding: 17px;\n')
  await lint({ root, audit: true })
  commit(root, 'init, x.css broken')
  w(root, X, '.x { padding: 17px; }\n')
  const r = await lint({ root, base: 'HEAD' })
  expect(r.code === 1 && r.errors.length === 1 && r.countRose?.notCompared?.length === 1 && r.countRose.notCompared[0].file === X && /the base does not parse/.test(r.countRose.notCompared[0].reason) && /⚠ 1 changed file\(s\) not compared with the base [0-9a-f]{12}: app\/x\.css \(the base does not parse/.test(r.printed), '[named] a base that does not parse is named; the findings on its changed lines are new', JSON.stringify({ code: r.code, countRose: r.countRose }) + '\n' + r.printed)
}

// ── old engine: nothing counted ──────────────────────────────────────────────────────────────
{
  const root = await recorded({ engine: 'old' }) // #694: the old engine, pinned (learned is the default)
  w(root, X, '.x { padding: 17px; margin: 8px; }\n.y { margin: 8px; }\n')
  const r = await lint({ root, base: 'HEAD' })
  expect(r.code === 1 && r.errors.some((f) => f.rule === 'off-grid-spacing' && f.line === 1) && !('existing' in r) && !('countRose' in r) && !/ new · /.test(r.printed), '[old] the old engine: an edited line keeping its value blocks as before; no `existing`, no `countRose`, the summary line as before', JSON.stringify({ code: r.code, errors: r.errors.map((f) => f.rule), keys: Object.keys(r) }) + '\n' + r.printed)
}

// ── review: only files with a keyed finding on a changed line are compared ───────────────────
{
  const root = await recorded()
  w(root, X, '.x { padding: 17px; }\n.y { margin: 8px; gap: 24px; }\n') // a changed line with no finding
  const r = await lint({ root, base: 'HEAD' })
  expect(r.code === 0 && !r.errors.length && r.countRose?.base === null && r.countRose?.new === 0 && r.countRose?.existing === 0 && !r.countRose?.notCompared, '[lazy] a change with no finding on a changed line compares nothing (no git call): countRose.base is null', JSON.stringify(r.countRose))
  // no common ancestor to compare with is named only when a finding needed it
  const orphan = git(root, 'checkout', '-q', '--orphan', 'lonely')
  git(root, 'commit', '-qm', 'orphan')
  const n = await lint({ root, base: 'main' })
  expect(orphan.status === 0 && !n.countRose?.notCompared && !/not compared with the base/.test(n.printed), '[lazy] no merge base, but no finding to decide: no ⚠ line', JSON.stringify(n.countRose) + '\n' + n.printed)
}

// ── review: the base content is read in one batch, by bytes ──────────────────────────────────
{
  const root = await recorded()
  // two changed files; the first holds multi-byte text before its values, so a batch read by
  // characters instead of bytes would cut the second file's text in the wrong place
  w(root, 'app/m.css', '/* ünïcødé ✓ — 日本語 */\n.m { padding: 17px; }\n')
  w(root, 'app/n.css', '.n { padding: 17px; }\n')
  commit(root, 'two more files')
  w(root, 'app/m.css', '/* ünïcødé ✓ — 日本語 */\n.m { padding: 17px; color: red; }\n')
  w(root, 'app/n.css', '.n { padding: 17px; margin: 8px; }\n.o { padding: 17px; }\n')
  const r = await lint({ root, base: 'HEAD' })
  const ex = (r.existing ?? []).map((f) => `${f.file}:${f.line}`).sort()
  // (which of n.css's two lines is new is the tie-break's: one hunk replaced line 1 with lines 1–2)
  expect(!r.countRose?.notCompared && ex.length === 2 && ex[0] === 'app/m.css:2' && /^app\/n\.css:[12]$/.test(ex[1]) && r.errors.length === 1 && r.errors[0].file === 'app/n.css', '[batch] two files compared from one `git cat-file --batch`, multi-byte text included: m.css\'s edited line existing; in n.css one of two uses is new (1 → 2)', JSON.stringify({ countRose: r.countRose, existing: ex, errors: r.errors.map((f) => `${f.file}:${f.line} ${f.value}`) }))
}

// ── review: a link at the base is never read ─────────────────────────────────────────────────
if (process.platform !== 'win32') {
  const root = await recorded()
  fs.writeFileSync(path.join(root, 'target.css'), '.t { padding: 17px; }\n.t2 { padding: 17px; }\n')
  fs.rmSync(path.join(root, 'app/l.css'), { force: true })
  fs.symlinkSync('../target.css', path.join(root, 'app/l.css'))
  commit(root, 'a link')
  fs.rmSync(path.join(root, 'app/l.css'))
  w(root, 'app/l.css', '.l { padding: 17px; }\n')
  const r = await lint({ root, base: 'HEAD' })
  const nc = r.countRose?.notCompared ?? []
  expect(r.code === 1 && r.errors.some((f) => f.file === 'app/l.css') && nc.length === 1 && nc[0].file === 'app/l.css' && nc[0].reason === 'it is a link at the base' && /not compared with the base [0-9a-f]{12}: app\/l\.css \(it is a link at the base\)/.test(r.printed), '[link] a file that is a link at the base is named as not compared, never read through; its findings are new', JSON.stringify({ code: r.code, countRose: r.countRose }))
}

// ── review: ignore comments on the base side ─────────────────────────────────────────────────
{
  const root = await recorded()
  w(root, X, '.x { padding: 17px; }\n/* ds-lint-ignore-next-line off-system-near-miss — legacy */\n.y { margin: 8px; padding: 17px; }\n')
  commit(root, 'an ignored second use')
  // the ignore comment goes, the line it covered is edited: the count of 17px rose from 1 to 2
  w(root, X, '.x { padding: 17px; }\n.y { margin: 8px;  padding: 17px; }\n')
  const r = await lint({ root, base: 'HEAD' })
  expect(r.code === 1 && r.errors.length === 1 && r.errors[0].line === 2 && !(r.existing ?? []).length, '[ignore] a use the base ignored is not counted at the base: dropping the ignore makes it new', JSON.stringify({ code: r.code, errors: r.errors.map((f) => `${f.line} ${f.value}`), existing: r.existing?.map((f) => `${f.line} ${f.value}`) }))
}

// ── #555: a component moved to a new file ────────────────────────────────────────────────────
{
  const root = await recorded()
  w(root, X, '.y { margin: 8px; }\n')
  w(root, 'app/c.css', '.x { padding: 17px; }\n') // untracked: every line is changed
  const r = await lint({ root, base: 'HEAD' })
  const mv = r.countRose?.moved ?? []
  expect(r.code === 0 && !r.errors.length && (r.existing ?? []).length === 1 && r.existing[0].file === 'app/c.css' && mv.length === 1 && mv[0].file === 'app/c.css' && mv[0].count === 1 && mv[0].from.join() === X, '[move] a use moved out of x.css into a new (untracked) file does not block: existing, `countRose.moved` names both files', JSON.stringify({ code: r.code, errors: r.errors.map((f) => `${f.file}:${f.line}`), existing: r.existing?.map((f) => `${f.file}:${f.line}`), countRose: r.countRose }))
  expect(/ℹ 1 finding\(s\) moved, not new — the count of each one's value fell by as much in another changed file: app\/x\.css → app\/c\.css \(1\)/.test(r.printed), '[move] the move is printed on one line', r.printed)
  // the whole file deleted, its content in a new file
  fs.rmSync(path.join(root, X))
  w(root, 'app/c.css', '.x { padding: 17px; }\n.y { margin: 8px; }\n')
  const d = await lint({ root, base: 'HEAD' })
  expect(d.code === 0 && !d.errors.length && d.countRose?.moved?.[0]?.from.join() === X, '[move] out of a deleted file: does not block, reported as a move', JSON.stringify({ code: d.code, errors: d.errors.map((f) => `${f.file}:${f.line}`), countRose: d.countRose }))
}

// ── #555: a renamed file with one added value ────────────────────────────────────────────────
{
  const root = await recorded()
  const rest = Array.from({ length: 12 }, (_, i) => `.k${i} { margin: 8px; }\n`).join('') // enough unchanged lines for git to call it a rename
  w(root, X, `.x { padding: 17px; }\n.y { margin: 8px; }\n${rest}`)
  commit(root, 'a longer x.css')
  git(root, 'config', 'diff.renames', 'false') // dna asks for renames itself
  git(root, 'mv', X, 'app/r.css')
  // the 17px line edited (it stays existing) and one new value added
  w(root, 'app/r.css', `.x { padding: 17px; margin: 8px; }\n.y { margin: 8px; font-size: 15px; }\n${rest}`)
  const r = await lint({ root, base: 'HEAD' })
  const rn = r.countRose?.renamed ?? []
  expect(r.code === 1 && r.errors.length === 1 && /font-size: 15px/.test(r.errors[0].value) && r.errors[0].file === 'app/r.css' && (r.existing ?? []).length === 1 && /padding: 17px/.test(r.existing[0].value) && rn.length === 1 && rn[0].from === X && rn[0].to === 'app/r.css' && !r.countRose?.moved, '[rename] a renamed file is compared with its old path: only the added value blocks', JSON.stringify({ code: r.code, errors: r.errors.map((f) => `${f.file}:${f.line} ${f.value}`), existing: r.existing?.map((f) => f.value), countRose: r.countRose }))
  expect(/ℹ 1 renamed file\(s\) compared with their old path at the base: app\/x\.css → app\/r\.css/.test(r.printed), '[rename] the rename is printed on one line', r.printed)
}

// ── #555: a move plus one extra use ──────────────────────────────────────────────────────────
{
  const root = await recorded()
  w(root, X, '.y { margin: 8px; }\n')
  w(root, 'app/c.css', '.x { padding: 17px; }\n.z { padding: 17px; }\n')
  const r = await lint({ root, base: 'HEAD' })
  expect(r.code === 1 && r.errors.length === 1 && r.errors[0].file === 'app/c.css' && r.errors[0].line === 2 && (r.existing ?? []).length === 1 && r.existing[0].line === 1 && r.countRose?.moved?.[0]?.count === 1, '[move+1] a move plus one extra use blocks once — the extra use (its text was in no base); the moved line is existing', JSON.stringify({ code: r.code, errors: r.errors.map((f) => `${f.file}:${f.line}`), existing: r.existing?.map((f) => `${f.file}:${f.line}`), countRose: r.countRose }))
}

// ── #555: removed in one file, added in an unrelated one ─────────────────────────────────────
{
  const root = await recorded()
  w(root, X, '.x { padding: 16px; }\n.y { margin: 8px; }\n')
  w(root, 'app/f3.css', '.f { padding: 16px; margin: 8px; gap: 24px; color: #0055aa; font-size: 14px; border-radius: 4px; }\n.g { padding: 17px; }\n')
  const r = await lint({ root, base: 'HEAD' })
  expect(r.code === 0 && !r.errors.length && r.countRose?.moved?.[0]?.file === 'app/f3.css' && r.countRose.moved[0].from.join() === X && /moved, not new/.test(r.printed), '[elsewhere] a use removed in x.css and one of the same key added in another changed file is netted repo-wide (ADR-0006 §4): reported as a move, not blocking', JSON.stringify({ code: r.code, errors: r.errors.map((f) => `${f.file}:${f.line}`), countRose: r.countRose }))
}

// ── #555: the old engine ─────────────────────────────────────────────────────────────────────
{
  const root = await recorded({ engine: 'old' }) // #694: the old engine, pinned (learned is the default)
  w(root, X, '.y { margin: 8px; }\n')
  w(root, 'app/c.css', '.x { padding: 17px; }\n')
  const r = await lint({ root, base: 'HEAD' })
  expect(r.code === 1 && r.errors.some((f) => f.file === 'app/c.css') && !('countRose' in r) && !/moved, not new|renamed file/.test(r.printed), '[old555] the old engine: the moved use blocks as before, no move reported', JSON.stringify({ code: r.code, errors: r.errors.map((f) => `${f.file} ${f.rule}`) }) + '\n' + r.printed)
}

// ── #555 review: a file renamed out of an excluded folder ────────────────────────────────────
{
  const root = project({ engine: 'learned', excludePaths: ['app/legacy'] })
  const rest = Array.from({ length: 12 }, (_, i) => `.k${i} { margin: 8px; }\n`).join('')
  w(root, 'app/legacy/old.css', `.x { padding: 17px; }\n${rest}`)
  await lint({ root, audit: true }); commit(root, 'init')
  git(root, 'mv', 'app/legacy/old.css', 'app/new.css')
  w(root, 'app/new.css', `.x { padding: 17px; margin: 8px; }\n${rest}`)
  const r = await lint({ root, base: 'HEAD' })
  expect(r.code === 1 && r.errors.length === 1 && r.errors[0].file === 'app/new.css' && !r.countRose?.renamed, '[rename-scope] a file renamed out of an excluded folder is not compared with its old path: its changed line blocks', JSON.stringify({ code: r.code, errors: r.errors.map((f) => `${f.file}:${f.line}`), existing: r.existing?.map((f) => `${f.file}:${f.line}`), countRose: r.countRose }))
}

// ── #555 review: a file the value may have fallen in that cannot be read is named ────────────
{
  // its base does not parse
  const root = await recorded()
  w(root, X, '.x { padding: 17px; }\n.y { margin: 8px; \n'); commit(root, 'broken x')
  w(root, X, '.y { margin: 8px; }\n')
  w(root, 'app/c.css', '.x { padding: 17px; }\n')
  const r = await lint({ root, base: 'HEAD' })
  const nc = r.countRose?.notCompared ?? []
  expect(r.code === 1 && r.errors.length === 1 && r.errors[0].file === 'app/c.css' && nc.length === 1 && nc[0].file === X && /the base does not parse.*no move counted from it/.test(nc[0].reason) && /⚠ 1 changed file\(s\) not compared with the base [0-9a-f]{12}: app\/x\.css \(the base does not parse/.test(r.printed), '[fall-named] a changed file whose base does not parse is named on the not-compared line; no move is counted from it, so the use blocks', JSON.stringify({ code: r.code, errors: r.errors.map((f) => `${f.file}:${f.line}`), countRose: r.countRose }) + '\n' + r.printed)
}
if (process.platform !== 'win32') {
  // a directory where the deleted file was
  const root = await recorded()
  fs.rmSync(path.join(root, X)); w(root, `${X}/inner.txt`, 'a directory now\n')
  w(root, 'app/c.css', '.x { padding: 17px; }\n')
  let r, crash = null
  try { r = await lint({ root, base: 'HEAD' }) } catch (e) { crash = e }
  const nc = r?.countRose?.notCompared ?? []
  expect(!crash && r.code === 1 && r.errors.length === 1 && r.errors[0].file === 'app/c.css' && nc.length === 1 && nc[0].file === X && /cannot be read.*no move counted from it/.test(nc[0].reason), '[fall-named] a directory where a changed file was: no crash, named, no move counted from it', crash ? crash.stack : JSON.stringify({ code: r.code, errors: r.errors.map((f) => `${f.file}:${f.line}`), countRose: r.countRose }))
}

// ── #555 review: an ignore added in one file is not room for a use added in another ──────────
{
  const root = await recorded()
  w(root, X, '.x { padding: 17px; } /* ds-lint-ignore-line off-system-near-miss — legacy */\n.y { margin: 8px; }\n')
  w(root, 'app/c.css', '.x { padding: 17px; }\n')
  const r = await lint({ root, base: 'HEAD' })
  expect(r.code === 1 && r.errors.length === 1 && r.errors[0].file === 'app/c.css' && !r.countRose?.moved && !/moved, not new/.test(r.printed), '[ignored-not-moved] a use newly ignored in x.css did not leave it: the same value added in c.css blocks, and no move is reported', JSON.stringify({ code: r.code, errors: r.errors.map((f) => `${f.file}:${f.line}`), existing: r.existing?.map((f) => `${f.file}:${f.line}`), countRose: r.countRose }))
}

if (failures) { console.log(`\n✗ count rose — ${failures} failure(s).`); process.exit(1) }
console.log('\n✓ count rose — a finding blocks only when its value count rose in its file, net of moves across changed files and renames; the others are existing, shown, never blocking; the old engine is unchanged.')
