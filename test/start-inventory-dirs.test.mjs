#!/usr/bin/env node
/**
 * Issue #60 — `dna start`'s starter-config generator must also write a best-guess
 * `inventory.dirs`, not just `includePaths`. Without it, `dna inventory`/`dna similar`
 * report "nothing to check" immediately after a fresh `dna start`, even on a project
 * with an obviously discoverable components directory (found via founder dogfooding
 * on a real external project).
 *
 * Heuristic under test (see discoverComponentDirs in core/start.mjs): a directory named
 * "components"/"component" (case-insensitive), either a top-level discovered dir itself
 * or nested under one, that actually contains a resolvable source file — never a guess
 * from directory contents alone, and never fabricated when no such directory exists.
 *
 * Three fixtures:
 *   1. top-level `components/` — inventory.dirs: ["components"]
 *   2. a components dir nested a level deep — inventory.dirs picks up the nested path
 *   3. no plausible component dir (only `lib/utils.ts`) — no `inventory` key at all,
 *      same honest no-op as every other missing-signal case in this package; and
 *      `includePaths` alone is unaffected by any of this.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runStart } from '../core/index.mjs'
import { runInventory } from '../core/inventory.mjs'

async function capture(fn) {
  const orig = console.log
  let out = ''
  console.log = (...a) => { out += a.join(' ') + '\n' }
  let ret
  try { ret = await fn() } finally { console.log = orig }
  return { out, ret }
}
let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
console.log('\nstart-inventory-dirs fixture — dna start auto-populates inventory.dirs')

// --- Fixture 1: top-level components/ -------------------------------------------------
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-inv-top-'))
  fs.mkdirSync(path.join(tmp, 'components'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'components/Button.tsx'), `
export function Button() { return <button className="bg-blue-500">Click</button> }
`)
  const start = await capture(() => runStart({ yes: true, root: tmp }))
  expect(start.ret.status === 'pass', 'fixture 1: start succeeds')
  const cfg = JSON.parse(fs.readFileSync(path.join(tmp, 'ds-lint.config.json'), 'utf8'))
  expect(Array.isArray(cfg.includePaths) && cfg.includePaths.includes('components'), 'fixture 1: includePaths unchanged, still contains components')
  expect(Array.isArray(cfg.inventory?.dirs) && cfg.inventory.dirs.includes('components'), 'fixture 1: inventory.dirs auto-populated with top-level components/')
  const inv = await capture(() => runInventory({ root: tmp }))
  expect(inv.ret.status !== 'no-op', 'fixture 1: dna inventory works immediately after start, no manual config edit')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// --- Fixture 2: nested src/components/ -------------------------------------------------
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-inv-nested-'))
  const nestedDir = path.join('src', 'components') // generic-ok: nested-dir fixture path, not a project-specific literal
  fs.mkdirSync(path.join(tmp, nestedDir), { recursive: true })
  fs.writeFileSync(path.join(tmp, nestedDir, 'Card.tsx'), `
export function Card() { return <div className="bg-slate-800 text-slate-100">Card</div> }
`)
  const start = await capture(() => runStart({ yes: true, root: tmp }))
  expect(start.ret.status === 'pass', 'fixture 2: start succeeds')
  const cfg = JSON.parse(fs.readFileSync(path.join(tmp, 'ds-lint.config.json'), 'utf8'))
  expect(Array.isArray(cfg.inventory?.dirs) && cfg.inventory.dirs.includes(path.join('src', 'components')), 'fixture 2: inventory.dirs auto-populated with nested src/components')
  const inv = await capture(() => runInventory({ root: tmp }))
  expect(inv.ret.status !== 'no-op', 'fixture 2: dna inventory works immediately after start on a nested components dir')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// --- Fixture 3: no plausible component directory ---------------------------------------
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-inv-none-'))
  fs.mkdirSync(path.join(tmp, 'lib'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'lib/utils.ts'), `
export const add = (a: number, b: number) => a + b
`)
  // extractable so `start` doesn't bail out earlier on "no identity to extract" — this
  // fixture is specifically about the "no plausible COMPONENT dir" no-op, not that one.
  fs.writeFileSync(path.join(tmp, 'lib/theme.css'), `
:root { --brand: #123456; }
`)
  const start = await capture(() => runStart({ yes: true, root: tmp }))
  expect(start.ret.status === 'pass', 'fixture 3: start still succeeds (includePaths still discoverable)')
  const cfg = JSON.parse(fs.readFileSync(path.join(tmp, 'ds-lint.config.json'), 'utf8'))
  expect(cfg.includePaths.includes('lib'), 'fixture 3: includePaths still populated as before')
  expect(!('inventory' in cfg), 'fixture 3: no inventory key at all — honest no-op, never a fabricated guess')
  const inv = await capture(() => runInventory({ root: tmp }))
  expect(inv.ret.status === 'no-op', 'fixture 3: dna inventory still reports the same honest no-op as before this change')
  fs.rmSync(tmp, { recursive: true, force: true })
}

console.log(failures ? `\n✗ start-inventory-dirs fixture — ${failures} failure(s).` : '\n✓ start-inventory-dirs fixture — inventory.dirs auto-populated on discoverable projects, honest no-op otherwise.')
process.exit(failures ? 1 : 0)
