#!/usr/bin/env node
/**
 * Issue #78 — `dna inventory`'s directory scan (`runInventory` in core/inventory.mjs)
 * used to be a flat `fs.readdirSync(absDir)` loop with no recursion into subdirectories.
 * A configured `inventory.dirs` entry containing the standard folder-per-component
 * pattern (e.g. `components/Button/index.tsx`) silently returned zero components — no
 * error, just an inventory that looked like "nothing configured".
 *
 * Three cases:
 *   1. nested components (folder-per-component) — must be found
 *   2. existing flat case (components directly inside the configured dir) — unchanged
 *   3. depth guard — a component nested deeper than the walk's depth limit is not found,
 *      confirming the guard exists and matches the depth used by discoverDirs/
 *      discoverComponentDirs in start.mjs (depth > 3, i.e. up to 3 levels of
 *      subdirectories below the configured dir).
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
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
console.log('\ninventory-recursive fixture — dna inventory walks subdirectories')

const BUTTON = `
/** A clickable button. */
export function Button({ label }) { return <button>{label}</button> }
`

function writeConfig(tmp, dirs) {
  fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), JSON.stringify({ includePaths: ['components'], inventory: { dirs } }, null, 2))
}

// --- Case 1: nested components (folder-per-component) ---------------------------------
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-inv-nested-comp-'))
  fs.mkdirSync(path.join(tmp, 'components/Button'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'components/Button/index.tsx'), BUTTON)
  writeConfig(tmp, ['components'])
  const { ret } = await capture(() => runInventory({ root: tmp }))
  expect(ret.status === 'report', 'nested case: status is report, not no-op')
  expect(ret.count === 1, `nested case: 1 component found (got ${ret.count})`)
  expect(ret.components[0]?.name === 'Button', 'nested case: Button surfaced')
  expect(ret.components[0]?.path === path.join('components', 'Button', 'index.tsx'), 'nested case: path includes subdirectory')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// --- Case 2: existing flat case (regression) -------------------------------------------
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-inv-flat-'))
  fs.mkdirSync(path.join(tmp, 'components'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'components/Button.tsx'), BUTTON)
  writeConfig(tmp, ['components'])
  const { ret } = await capture(() => runInventory({ root: tmp }))
  expect(ret.status === 'report', 'flat case: status is report, not no-op')
  expect(ret.count === 1, `flat case: 1 component found (got ${ret.count})`)
  expect(ret.components[0]?.path === path.join('components', 'Button.tsx'), 'flat case: path unchanged (no subdirectory)')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// --- Case 3: depth guard -----------------------------------------------------------------
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-inv-depth-'))
  // components/a/b/c/d/Button.tsx — 4 levels deep, beyond the walk's depth guard
  // (matches discoverDirs'/discoverComponentDirs' `depth > 3` guard in start.mjs).
  const deep = path.join(tmp, 'components/a/b/c/d')
  fs.mkdirSync(deep, { recursive: true })
  fs.writeFileSync(path.join(deep, 'Button.tsx'), BUTTON)
  writeConfig(tmp, ['components'])
  const { ret } = await capture(() => runInventory({ root: tmp }))
  expect(ret.status === 'no-op', `depth guard: component beyond depth limit not found (status ${ret.status})`)
  expect(ret.count === 0, `depth guard: 0 components found (got ${ret.count})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

// --- Case 4: excluded directories --------------------------------------------------------
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-inv-excl-'))
  fs.mkdirSync(path.join(tmp, 'components/node_modules/ignored'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'components/node_modules/ignored/Fake.tsx'), BUTTON.replace('Button', 'Fake'))
  fs.mkdirSync(path.join(tmp, 'components/Real'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'components/Real/index.tsx'), BUTTON)
  writeConfig(tmp, ['components'])
  const { ret } = await capture(() => runInventory({ root: tmp }))
  expect(ret.count === 1, `excluded dirs: only the non-excluded component found (got ${ret.count})`)
  expect(ret.components[0]?.name === 'Button', 'excluded dirs: node_modules subtree skipped')
  fs.rmSync(tmp, { recursive: true, force: true })
}

console.log(failures ? `\n${failures} failure(s)\n` : '\nall passed\n')
process.exit(failures ? 1 : 0)
