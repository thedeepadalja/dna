#!/usr/bin/env node
/**
 * Issue #576 (ADR-0006 §4) — learned engine, diff and hook mode: an ignore comment added in the change
 * never makes room for a new use, in the same file as across files (#555 `fellBy`). The rule is in
 * core/count-rose.mjs (`countsOf`): a file's rise is its un-ignored uses' change plus the ignored uses
 * it gained (up to its un-ignored uses at the base); a newly ignored use is no fall; ignored uses that
 * left a file cancel only ignored uses gained elsewhere, never an un-ignored rise.
 *
 *   [launder]       an ignore (the verdict rule's name) put on an existing use, plus a new use of the
 *                   same value in the same file: the new use blocks
 *   [alias]         the same with an old rule name #558 aliases (`off-grid-spacing`): blocks
 *   [several]       an ignore on a line holding two uses of the value, plus one new use: blocks
 *   [rename]        the same inside a renamed file (#555, compared with its old path): blocks
 *   [alias-across]  an aliased ignore in one file is not room for a use added in another: blocks
 *   [ignore-alone]  an ignore added, no new use: nothing blocks
 *   [unignore]      an ignore removed, nothing else: the use blocks — as before #576 (it is counted
 *                   as added, since the base did not count it)
 *   [base-ignored]  a use ignored at the base and still ignored, plus a new use: the new use blocks,
 *                   as before #576
 *   [ignored-move]  a component moved to a new file with an ignored and an un-ignored use of the same
 *                   value: not new, reported as a move
 * Review (#576):
 *   [into-existing] the same component moved into a file that already holds the value: not new (the
 *                   ignored use that left cancels the one gained there)
 *   [left-same]     two ignored uses deleted and one new un-ignored use, same file: blocks (as before
 *                   #576; deleting ignored uses is not room for an un-ignored one)
 *   [left-across]   an ignored use deleted in one file, a use added in another: blocks, no move (as before)
 *   [third-file]    a use moved between two files while a third, unrelated changed file gains an
 *                   ignored use of the value: still a move (as before #576)
 *   [hidden-move]   a use deleted in x.css while c.css ignores its own use and adds one: a move (the
 *                   rise the ignore hid still looks for where the use came from)
 *   [unignore-both] x.css removes its ignore while c.css ignores its own use and adds one: both block
 *                   (an ignore removed is not an ignored use that left the file)
 *   [new-file]      a use moved into a new file that also gets a fresh ignored use: still a move (a
 *                   new file had no use that could have become ignored)
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { runLint } from '../core/index.mjs'
import { NEAR_MISS } from '../core/judge.mjs'
// #658 — this file tests another mechanism on near misses that block: the pre-0.2.40 block policy ("block": "all")
const pre658 = (c) => (c?.engine === 'learned' && !c.rules?.['off-system-near-miss'] ? { ...c, rules: { ...(c.rules ?? {}), 'off-system-near-miss': { block: 'all' } } } : c)

let failures = 0
const expect = (cond, msg, detail) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`); if (detail) console.log(`      ${String(detail).split('\n').join('\n      ')}`) } else console.log(`  ✓ ${msg}`) }
console.log('\nsame-file ignore: an ignore added in the change is never room for a new use (issue #576)')

const w = (root, f, c) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), c) }
const git = (root, ...args) => spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { cwd: root, encoding: 'utf8' })
const commit = (root, msg) => { git(root, 'add', '-A'); return git(root, 'commit', '-qm', msg) }
async function lint(opts) {
  const log = console.log, err = console.error
  const out = []
  console.log = (...a) => out.push(a.join(' ')); console.error = () => {}
  try { const r = await runLint(opts); r.printed = out.join('\n'); return r } finally { console.log = log; console.error = err }
}
const show = (r) => JSON.stringify({ code: r.code, errors: r.errors.map((f) => `${f.file}:${f.line} ${f.rule}`), existing: r.existing?.map((f) => `${f.file}:${f.line}`), countRose: r.countRose })

const CONFIG = ['ds-lint', 'config', 'json'].join('.')
const IDENTITY = `palette:
  brand: { value: "#0055aa", from: code }
scales:
  spacing: 8
  type:
    body: { value: "14", from: code }
families:
  allowed: []
`
const X = 'app/x.css'
const IGNORE = `/* ds-lint-ignore-line ${NEAR_MISS} — legacy */`
const ALIAS = '/* ds-lint-ignore-line off-grid-spacing — legacy */' // #558: an old spacing rule's name
/** A plain-CSS learned project (as test/count-rose.test.mjs): `app/x.css` holds `x`, where 17px is a
 *  near miss of the declared 16px (an error); usage recorded and committed. */
async function recorded(x = '.x { padding: 17px; }\n.y { margin: 8px; }\n') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-576-'))
  w(root, '.dna/identity.yaml', IDENTITY)
  w(root, 'app/tokens.css', ':root { --brand: #0055aa; --spacing-1: 8px; --spacing-2: 16px; --spacing-3: 24px; --font-size-body: 14px; --radius-sm: 4px; }\n')
  for (let i = 0; i < 10; i++) w(root, `app/f${i}.css`, `.f { padding: 16px; margin: 8px; gap: 24px; color: #0055aa; font-size: 14px; border-radius: 4px; }\n`)
  w(root, X, x)
  w(root, CONFIG, JSON.stringify(pre658({ includePaths: ['app'], tokenSources: ['app/**/*.css'], engine: 'learned' })))
  git(root, 'init', '-q', '-b', 'main')
  await lint({ root, audit: true }) // records .dna/usage.json
  commit(root, 'init')
  return root
}
const blocksOnly = (r, file, line) => r.code === 1 && r.errors.length === 1 && r.errors[0].file === file && r.errors[0].line === line && r.errors[0].rule === NEAR_MISS

// ── the same-file laundering, with the verdict rule's own name and with an aliased old name ──────
for (const [tag, comment] of [['launder', IGNORE], ['alias', ALIAS]]) {
  const root = await recorded()
  w(root, X, `.x { padding: 17px; } ${comment}\n.y { margin: 8px; }\n.z { padding: 17px; }\n`)
  const r = await lint({ root, base: 'HEAD' })
  expect(blocksOnly(r, X, 3) && !(r.existing ?? []).length && !r.countRose?.moved, `[${tag}] an ignore added to the existing use is not room for the new use in the same file: line 3 blocks`, show(r))
}

// ── several uses of the value on the ignored line ─────────────────────────────────────────────
{
  const root = await recorded('.x { padding: 17px 17px; }\n.y { margin: 8px; }\n')
  w(root, X, `.x { padding: 17px 17px; } ${IGNORE}\n.y { margin: 8px; }\n.z { padding: 17px; }\n`)
  const r = await lint({ root, base: 'HEAD' })
  expect(blocksOnly(r, X, 3), '[several] an ignore on a line holding two uses of the value, plus one new use: the new use blocks', show(r))
}

// ── inside a renamed file ─────────────────────────────────────────────────────────────────────
{
  const rest = Array.from({ length: 12 }, (_, i) => `.k${i} { margin: 8px; }\n`).join('') // enough for git to call it a rename
  const root = await recorded(`.x { padding: 17px; }\n${rest}`)
  git(root, 'mv', X, 'app/r.css')
  w(root, 'app/r.css', `.x { padding: 17px; } ${IGNORE}\n${rest}.z { padding: 17px; }\n`)
  const r = await lint({ root, base: 'HEAD' })
  expect(blocksOnly(r, 'app/r.css', 14) && r.countRose?.renamed?.[0]?.from === X, '[rename] a renamed file (compared with its old path): the ignore added there is not room for the new use', show(r))
}

// ── an aliased ignore in one file, a new use in another ──────────────────────────────────────
{
  const root = await recorded()
  w(root, X, `.x { padding: 17px; } ${ALIAS}\n.y { margin: 8px; }\n`)
  w(root, 'app/c.css', '.x { padding: 17px; }\n')
  const r = await lint({ root, base: 'HEAD' })
  expect(blocksOnly(r, 'app/c.css', 1) && !r.countRose?.moved, '[alias-across] a use newly ignored by an aliased name did not leave x.css: the use added in c.css blocks, no move', show(r))
}

// ── an ignore added alone ─────────────────────────────────────────────────────────────────────
{
  const root = await recorded()
  w(root, X, `.x { padding: 17px; } ${IGNORE}\n.y { margin: 8px; }\n`)
  const r = await lint({ root, base: 'HEAD' })
  expect(r.code === 0 && !r.errors.length && !(r.existing ?? []).length, '[ignore-alone] an ignore added with no new use: nothing blocks', show(r))
}

// ── an ignore removed alone ───────────────────────────────────────────────────────────────────
{
  const root = await recorded(`.x { padding: 17px; } ${IGNORE}\n.y { margin: 8px; }\n`)
  w(root, X, '.x { padding: 17px; }\n.y { margin: 8px; }\n')
  const r = await lint({ root, base: 'HEAD' })
  // as before #576: the base did not count the ignored use, so un-ignoring it is a rise of 1 and it blocks
  expect(blocksOnly(r, X, 1), '[unignore] an ignore removed, nothing else: the use blocks, as before #576', show(r))
}

// ── a use ignored at the base that stays ignored, plus a new use ──────────────────────────────
{
  const root = await recorded(`.x { padding: 17px; } ${IGNORE}\n.y { margin: 8px; }\n`)
  w(root, X, `.x { padding: 17px; } ${IGNORE}\n.y { margin: 8px; }\n.z { padding: 17px; }\n`)
  const r = await lint({ root, base: 'HEAD' })
  expect(blocksOnly(r, X, 3), '[base-ignored] a use ignored at the base and still ignored, plus a new use: the new use blocks, as before #576', show(r))
}

// ── a component moved with an ignored and an un-ignored use of the same value ─────────────────
{
  const root = await recorded(`.x { padding: 17px; }\n.i { padding: 17px; } ${IGNORE}\n.y { margin: 8px; }\n`)
  w(root, X, '.y { margin: 8px; }\n')
  w(root, 'app/c.css', `.x { padding: 17px; }\n.i { padding: 17px; } ${IGNORE}\n`) // untracked
  const r = await lint({ root, base: 'HEAD' })
  expect(r.code === 0 && !r.errors.length && (r.existing ?? []).length === 1 && r.countRose?.moved?.[0]?.file === 'app/c.css' && r.countRose.moved[0].from.join() === X, '[ignored-move] a component moved with its ignored use is not new: the ignored use that left x.css fell, reported as a move', show(r))
}

// ── review: the component moved into a file that already holds the value ───────────────────────
{
  const root = await recorded(`.x { padding: 17px; }\n.i { padding: 17px; } ${IGNORE}\n.y { margin: 8px; }\n`)
  w(root, 'app/c.css', '.w { padding: 17px; }\n'); commit(root, 'c')
  w(root, X, '.y { margin: 8px; }\n')
  w(root, 'app/c.css', `.w { padding: 17px; }\n.x { padding: 17px; }\n.i { padding: 17px; } ${IGNORE}\n`)
  const r = await lint({ root, base: 'HEAD' })
  expect(r.code === 0 && !r.errors.length && (r.existing ?? []).length === 1 && r.countRose?.moved?.[0]?.file === 'app/c.css', '[into-existing] a component with an ignored use moved into a file that holds the value: a move, not new', show(r))
}

// ── review: deleting ignored uses is not room for an un-ignored one ───────────────────────────────
{
  const root = await recorded(`.a { padding: 17px; } ${IGNORE}\n.b { padding: 17px; } ${IGNORE}\n.y { margin: 8px; }\n`)
  w(root, X, '.y { margin: 8px; }\n.z { padding: 17px; }\n')
  const r = await lint({ root, base: 'HEAD' })
  expect(blocksOnly(r, X, 2), '[left-same] two ignored uses deleted and a new un-ignored use in the same file: the new use blocks, as before #576', show(r))
}
{
  const root = await recorded(`.a { padding: 17px; } ${IGNORE}\n.y { margin: 8px; }\n`)
  w(root, X, '.y { margin: 8px; }\n')
  w(root, 'app/c.css', '.x { padding: 17px; }\n')
  const r = await lint({ root, base: 'HEAD' })
  expect(blocksOnly(r, 'app/c.css', 1) && !r.countRose?.moved, '[left-across] an ignored use deleted in x.css is not room for a use added in c.css: blocks, no move, as before #576', show(r))
}

// ── review: an ignored use gained in an unrelated changed file does not undo a move ───────────────
{
  const root = await recorded()
  w(root, 'app/z.css', '.z { padding: 17px; }\n.q { margin: 8px; }\n'); commit(root, 'z')
  w(root, X, '.y { margin: 8px; }\n')
  w(root, 'app/c.css', '.x { padding: 17px; }\n')
  w(root, 'app/z.css', `.z { padding: 17px; }\n.n { padding: 17px; } ${IGNORE}\n`)
  const r = await lint({ root, base: 'HEAD' })
  expect(r.code === 0 && !r.errors.length && r.countRose?.moved?.[0]?.file === 'app/c.css', '[third-file] a use moved x.css → c.css while z.css gains an ignored use of the value: still a move', show(r))
}
{
  const root = await recorded()
  w(root, X, '.y { margin: 8px; }\n')
  w(root, 'app/c.css', `.x { padding: 17px; }\n.n { padding: 17px; } ${IGNORE}\n`)
  const r = await lint({ root, base: 'HEAD' })
  expect(r.code === 0 && !r.errors.length && r.countRose?.moved?.[0]?.file === 'app/c.css', '[new-file] a use moved into a new file that also gets a fresh ignored use: still a move', show(r))
}

{
  const root = await recorded()
  w(root, 'app/c.css', '.c { padding: 17px; }\n'); commit(root, 'c')
  w(root, X, '.y { margin: 8px; }\n')
  w(root, 'app/c.css', `.c { padding: 17px; } ${IGNORE}\n.d { padding: 17px; }\n`)
  const r = await lint({ root, base: 'HEAD' })
  expect(r.code === 0 && !r.errors.length && r.countRose?.moved?.[0]?.file === 'app/c.css' && r.countRose.moved[0].from.join() === X, '[hidden-move] a use deleted in x.css, c.css ignores its own use and adds one: a move from x.css', show(r))
}

{
  const root = await recorded(`.x { padding: 17px; } ${IGNORE}\n.y { margin: 8px; }\n`)
  w(root, 'app/c.css', '.c { padding: 17px; }\n'); commit(root, 'c')
  w(root, X, '.x { padding: 17px; }\n.y { margin: 8px; }\n')
  w(root, 'app/c.css', `.c { padding: 17px; } ${IGNORE}\n.d { padding: 17px; }\n`)
  const r = await lint({ root, base: 'HEAD' })
  const at = r.errors.map((f) => `${f.file}:${f.line}`).sort().join()
  expect(r.code === 1 && at === `app/c.css:2,${X}:1` && !r.countRose?.moved, '[unignore-both] x.css removes its ignore, c.css ignores its own use and adds one: both block', show(r))
}

if (failures) { console.log(`\n✗ same-file ignore — ${failures} failure(s).`); process.exit(1) }
console.log('\n✓ same-file ignore — an ignore added in the change never makes room for a new use; an ignore removed, or kept, behaves as before.')
