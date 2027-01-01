#!/usr/bin/env node
/**
 * Issue #556 (M4, ADR-0006 §4) — learned engine, diff and hook mode: whitespace-only changes and
 * lines moved within a file never create new (blocking) findings. The count-rose rule
 * (core/count-rose.mjs) decides by the count of a key, not by which line a finding sits on.
 *
 *   [reformat]   a prettier-style reformat of a file with findings does not block
 *   [reorder]    reordering CSS rules does not block
 *   [ignore]     an ignore comment that moves with its line still applies (nothing new, nothing shown)
 *   [ignore-prev] the same for an ignore comment on the line above, moved with its line
 *   [reformat+1] a reformat that also adds one more use blocks once, on the added line
 *   [attribution] one hunk that edits an existing line and adds a new one with the same key: the
 *                block is reported on the added line, not the edited one
 *   [old]        the old engine counts nothing: a reformat blocks as before
 *   [pairing]    (#556 review) the pairing of a hunk's removed and added lines: a line with no word
 *                (empty, `}`) is never paired, a CRLF line pairs with its LF edit, an exact match pairs
 *                wherever it moved, the earliest wins a tie
 *   [bounded]    (#556 review) a 12,000-line rewrite in one hunk pairs in linear time, not R × A
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { runLint } from '../core/index.mjs'
import { NEAR_MISS } from '../core/judge.mjs'
import { unpairedAdded, PAIR_WINDOW } from '../core/count-rose.mjs'
// #658 — this file tests another mechanism on near misses that block: the pre-0.2.40 block policy ("block": "all")
const pre658 = (c) => (c?.engine === 'learned' && !c.rules?.['off-system-near-miss'] ? { ...c, rules: { ...(c.rules ?? {}), 'off-system-near-miss': { block: 'all' } } } : c)

let failures = 0
const expect = (cond, msg, detail) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`); if (detail) console.log(`      ${String(detail).split('\n').join('\n      ')}`) } else console.log(`  ✓ ${msg}`) }
console.log('\nwhitespace and moved lines never create findings (issue #556)')

const w = (root, f, c) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), c) }
const git = (root, ...args) => spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { cwd: root, encoding: 'utf8' })
const commit = (root, msg) => { git(root, 'add', '-A'); return git(root, 'commit', '-qm', msg) }
async function lint(opts) {
  const log = console.log, err = console.error
  console.log = () => {}; console.error = () => {}
  try { return await runLint(opts) } finally { console.log = log; console.error = err }
}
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
async function project(x, config = { engine: 'learned' }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-556-'))
  w(root, '.dna/identity.yaml', IDENTITY)
  w(root, 'app/tokens.css', ':root { --brand: #0055aa; --spacing-1: 8px; --spacing-2: 16px; --spacing-3: 24px; --font-size-body: 14px; --radius-sm: 4px; }\n')
  for (let i = 0; i < 10; i++) w(root, `app/f${i}.css`, `.f { padding: 16px; margin: 8px; gap: 24px; color: #0055aa; font-size: 14px; border-radius: 4px; }\n`)
  w(root, X, x)
  w(root, CONFIG, JSON.stringify(pre658({ includePaths: ['app'], tokenSources: ['app/**/*.css'], ...config })))
  git(root, 'init', '-q', '-b', 'main')
  await lint({ root, audit: true })
  commit(root, 'init')
  return root
}
const show = (r) => JSON.stringify({ code: r.code, errors: r.errors.map((e) => `${e.line}:${e.value}`), existing: r.existing?.map((e) => `${e.line}:${e.value}`), countRose: r.countRose })

// ── [reformat] one-line rules become prettier's multi-line blocks ─────────────────────────────
{
  const root = await project('.x { padding: 17px; margin: 8px; }\n.y { padding: 17px; }\n.z { margin: 13px; }\n')
  w(root, X, '.x {\n  padding: 17px;\n  margin: 8px;\n}\n\n.y {\n  padding: 17px;\n}\n\n.z {\n  margin: 13px;\n}\n')
  const r = await lint({ root, base: 'HEAD' })
  expect(r.code === 0 && !r.errors.length && !r.warnings.length && (r.existing ?? []).length >= 3 && r.countRose?.new === 0, '[reformat] a prettier-style reformat of a file with findings does not block; the findings are existing', show(r))
}

// ── [reorder] the same rules in another order ─────────────────────────────────────────────────
{
  const root = await project('.a { padding: 17px; }\n.b { margin: 13px; }\n.c { padding: 17px; margin: 13px; }\n')
  w(root, X, '.c { padding: 17px; margin: 13px; }\n.b { margin: 13px; }\n.a { padding: 17px; }\n')
  const r = await lint({ root, base: 'HEAD' })
  expect(r.code === 0 && !r.errors.length && !r.warnings.length && r.countRose?.new === 0 && (r.existing ?? []).length >= 2, '[reorder] reordering CSS rules does not block', show(r))
}

// ── [ignore] an ignore comment that moves with its line ───────────────────────────────────────
{
  const root = await project('.a { margin: 8px; }\n.b { padding: 17px; } /* ds-lint-ignore-line off-system-near-miss — legacy */\n.c { margin: 8px; }\n')
  w(root, X, '.c { margin: 8px; }\n.a { margin: 8px; }\n.b { padding: 17px; } /* ds-lint-ignore-line off-system-near-miss — legacy */\n')
  const r = await lint({ root, base: 'HEAD' })
  expect(r.code === 0 && !r.errors.length && !r.warnings.length && r.countRose?.new === 0 && !(r.existing ?? []).some((e) => e.rule === NEAR_MISS), '[ignore] an ignore comment moving with its line still applies: nothing new, nothing shown', show(r))
}
{
  const root = await project('.a { margin: 8px; }\n/* ds-lint-ignore-next-line off-system-near-miss — legacy */\n.b { padding: 17px; }\n.c { margin: 8px; }\n')
  const had = (await lint({ root, audit: true })).errors.length
  w(root, X, '.c { margin: 8px; }\n/* ds-lint-ignore-next-line off-system-near-miss — legacy */\n.b { padding: 17px; }\n.a { margin: 8px; }\n')
  const r = await lint({ root, base: 'HEAD' })
  expect(had === 0 && r.code === 0 && !r.errors.length && r.countRose?.new === 0 && !(r.existing ?? []).some((e) => e.rule === NEAR_MISS), '[ignore-prev] an ignore comment on the line above, moved with its line, still applies', show(r) + ' audit errors ' + had)
}

// ── [reformat+1] a reformat that also adds one use ────────────────────────────────────────────
{
  const root = await project('.x { padding: 17px; }\n')
  w(root, X, '.x {\n  padding: 17px;\n}\n\n.y {\n  padding: 17px;\n}\n')
  const r = await lint({ root, base: 'HEAD' })
  expect(r.code === 1 && r.errors.length === 1 && r.errors[0].line === 6 && (r.existing ?? []).length === 1 && r.existing[0].line === 2, '[reformat+1] a reformat plus one more use blocks once, on the added rule', show(r))
}

// ── [attribution] one hunk edits an existing line and adds a new one with the same key ────────
{
  const root = await project('.x { padding: 17px; }\n.y { margin: 8px; }\n')
  w(root, X, '.x { padding: 17px; color: #0055aa; }\n.n { padding: 17px; }\n.y { margin: 8px; }\n')
  const r = await lint({ root, base: 'HEAD' })
  expect(r.code === 1 && r.errors.length === 1 && r.errors[0].line === 2 && (r.existing ?? []).length === 1 && r.existing[0].line === 1, '[attribution] the block is reported on the added line (2), the edited line (1) is existing', show(r))
  // the added line first, the edited one after it
  const root2 = await project('.y { margin: 8px; }\n.x { padding: 17px; }\n')
  w(root2, X, '.n { padding: 17px; }\n.y { margin: 8px; color: #0055aa; }\n.x { padding: 17px; }\n')
  const r2 = await lint({ root: root2, base: 'HEAD' })
  expect(r2.code === 1 && r2.errors.length === 1 && r2.errors[0].line === 1, '[attribution] an added line before an unchanged one: the block is on the added line', show(r2))
  // the edited line comes first in the hunk and the new line after: both rewritten text differs from the base
  const root3 = await project('.x { padding: 17px; }\n')
  w(root3, X, '.x { padding: 17px; margin: 8px; }\n.z { padding: 17px; margin: 8px; }\n')
  const r3 = await lint({ root: root3, base: 'HEAD' })
  expect(r3.code === 1 && r3.errors.length === 1 && r3.errors[0].line === 2, '[attribution] edited line first, new line second: the block is on the new line', show(r3))
}

// ── [old] the old engine counts nothing ───────────────────────────────────────────────────────
{
  const root = await project('.x { padding: 17px; }\n', { engine: 'old' }) // #694: pinned
  w(root, X, '.x {\n  padding: 17px;\n}\n')
  const r = await lint({ root, base: 'HEAD' })
  expect(r.code === 1 && r.errors.length >= 1 && !r.countRose, '[old] the old engine: a reformatted line blocks as before', show(r))
}

// ── [pairing] the edge cases of the pairing itself ────────────────────────────────────────────
{
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
  const u1 = unpairedAdded(['', '}', ';'], ['', '}', '  ;'])
  expect(same(u1, [0, 1, 2]), '[pairing] a line with no word (empty, `}`, `;`) is never paired', JSON.stringify(u1))
  const u2 = unpairedAdded(['.a { padding: 17px; }\r'], ['.a {padding:17px}', '.b { margin: 3px; }'])
  expect(same(u2, [1]), '[pairing] a CRLF line pairs with its LF edit; the new line stays unpaired', JSON.stringify(u2))
  const far = Array.from({ length: PAIR_WINDOW * 4 }, (_, i) => `.n${i} { gap: ${i}px; }`)
  const u3 = unpairedAdded(['.moved { padding: 17px; }'], [...far, '  .moved {  padding: 17px  }'])
  expect(u3.length === far.length && !u3.includes(far.length), '[pairing] an exact match (same words) pairs however far it moved in the hunk', `${u3.length} unpaired, last ${u3.at(-1)}`)
  const u4 = unpairedAdded(['.a { padding: 17px; }'], ['.a { padding: 17px; }', '.a { padding: 17px; }'])
  expect(same(u4, [1]), '[pairing] the earliest of two equal matches is paired', JSON.stringify(u4))
}

// ── [bounded] a large mixed hunk (a generated file rewritten) costs linear time ──────────────
{
  const n = 12000
  const rem = Array.from({ length: n }, (_, i) => `  .c${i} { color: #${(i * 7919 % 0xffffff).toString(16)}; padding: ${i % 40}px; }`)
  const add = Array.from({ length: n }, (_, i) => `.n${i}{margin:${i % 13}px;background:var(--x-${i})}`)
  const t0 = performance.now()
  const u = unpairedAdded(rem, add)
  const ms = performance.now() - t0
  expect(u.length === n && ms < 2000, `[bounded] a ${n}-line rewrite in one hunk pairs in ${Math.round(ms)} ms (under 2 s; R × A would take many seconds)`, `${u.length} unpaired`)
}

if (failures) { console.log(`\n✗ whitespace and moved lines — ${failures} failure(s).`); process.exit(1) }
console.log('\n✓ whitespace and moved lines — a reformat, a reorder and an ignore comment moved with its line never create new findings (learned engine); the old engine is unchanged.')
