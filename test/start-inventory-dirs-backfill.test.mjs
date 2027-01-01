#!/usr/bin/env node
/**
 * Issue #76 — `dna start` must backfill `inventory.dirs` into an EXISTING
 * `ds-lint.config.json` that's missing the key, not just the bare-project starter-config
 * path (issue #60's scope, covered by start-inventory-dirs.test.mjs). Before this fix,
 * `discoverComponentDirs()` was only wired into the `if (!cfg)` branch of
 * `computeIdentity()`, so a project with an existing config but no `inventory.dirs` never
 * got it backfilled — not even on `dna start --force`.
 *
 * Four fixtures:
 *   1. existing config missing `inventory.dirs` entirely + a discoverable components/
 *      dir → backfilled in place, every other config field untouched.
 *   2. existing config that already has an `inventory.dirs` key, including the specific
 *      `[]` edge case → left completely untouched, no overwrite (an empty array could be
 *      an intentional "not configured yet" state).
 *   3. existing config missing `inventory.dirs`, but no plausible component directory
 *      discoverable → no fabricated guess, same honest no-op as every other missing-
 *      signal case in this package; config otherwise unaffected.
 *   4. bare-project regression check (issue #60's case, run alongside this file) — no
 *      existing config at all → unchanged starter-config behaviour.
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
console.log('\nstart-inventory-dirs-backfill fixture — dna start backfills inventory.dirs into an EXISTING config')

// --- Fixture 1: existing config missing inventory.dirs, discoverable components/ ------
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-inv-backfill-missing-'))
  fs.mkdirSync(path.join(tmp, 'components'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'components/Button.tsx'), `
export function Button() { return <button className="bg-purple-500">Click</button> }
`)
  const existingConfig = {
    includePaths: ['components'],
    excludePaths: ['legacy'],
    tokenSources: ['components/**/*.css'],
    scale: 8,
    rules: { 'color-family-allowlist': { severity: 'error', allowedFamilies: ['blue'] } },
  }
  fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), JSON.stringify(existingConfig, null, 2) + '\n')
  const start = await capture(() => runStart({ yes: true, root: tmp }))
  expect(start.ret.status === 'pass', 'fixture 1: start succeeds')
  const cfg = JSON.parse(fs.readFileSync(path.join(tmp, 'ds-lint.config.json'), 'utf8'))
  expect(Array.isArray(cfg.inventory?.dirs) && cfg.inventory.dirs.includes('components'), 'fixture 1: inventory.dirs backfilled onto the EXISTING config')
  expect(cfg.excludePaths?.[0] === 'legacy', 'fixture 1: unrelated existing field (excludePaths) untouched')
  expect(cfg.scale === 8, 'fixture 1: unrelated existing field (scale) untouched')
  expect(cfg.rules?.['color-family-allowlist']?.allowedFamilies?.[0] === 'blue', 'fixture 1: unrelated existing field (rules) untouched')
  expect(cfg.includePaths?.[0] === 'components', 'fixture 1: includePaths untouched')
  const inv = await capture(() => runInventory({ root: tmp }))
  expect(inv.ret.status !== 'no-op', 'fixture 1: dna inventory works immediately after the backfill, no manual config edit')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// --- Fixture 1b (#329): the default run, not interactive — the config is untouched ------
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-inv-backfill-default-'))
  fs.mkdirSync(path.join(tmp, 'components'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'components/app.css'), ':root { --ink: #14141a; }\n.a { color: var(--ink); }\n')
  fs.writeFileSync(path.join(tmp, 'components/Button.tsx'), 'export function Button() { return <button>x</button> }\n')
  const text = '{\n    "includePaths": ["components"],\n    "tokenSources": ["components/**/*.css"]\n}\n'
  fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), text)
  const start = await capture(() => runStart({ root: tmp }))
  expect(start.ret.status === 'pass' && fs.readFileSync(path.join(tmp, 'ds-lint.config.json'), 'utf8') === text, 'fixture 1b (#329): without --yes and not interactive, the existing config is byte-identical')
  expect(start.out.includes('ds-lint.config.json (edit)') && start.out.includes('+     "inventory": {') && start.out.includes('apply: dna start --yes') && !start.out.includes('backfilled'), 'fixture 1b (#329): the inventory.dirs lines are printed with the command that applies them')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// --- Fixture 2: existing config already has inventory.dirs (including the [] edge case) --
for (const existingDirs of [['already-set'], []]) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-inv-backfill-present-'))
  fs.mkdirSync(path.join(tmp, 'components'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'components/Button.tsx'), `
export function Button() { return <button className="bg-blue-500">Click</button> }
`)
  const existingConfig = { includePaths: ['components'], inventory: { dirs: existingDirs } }
  fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), JSON.stringify(existingConfig, null, 2) + '\n')
  const start = await capture(() => runStart({ yes: true, root: tmp }))
  expect(start.ret.status === 'pass', `fixture 2 (dirs=${JSON.stringify(existingDirs)}): start succeeds`)
  const cfg = JSON.parse(fs.readFileSync(path.join(tmp, 'ds-lint.config.json'), 'utf8'))
  expect(JSON.stringify(cfg.inventory?.dirs) === JSON.stringify(existingDirs), `fixture 2 (dirs=${JSON.stringify(existingDirs)}): inventory.dirs left exactly as the user set it — no overwrite`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

// --- Fixture 3: existing config missing inventory.dirs, no plausible component dir -----
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-inv-backfill-none-'))
  fs.mkdirSync(path.join(tmp, 'lib'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'lib/utils.ts'), `
export const add = (a: number, b: number) => a + b
`)
  fs.writeFileSync(path.join(tmp, 'lib/theme.css'), `
:root { --brand: #123456; }
`)
  const existingConfig = { includePaths: ['lib'], tokenSources: ['lib/**/*.css'] }
  fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), JSON.stringify(existingConfig, null, 2) + '\n')
  const start = await capture(() => runStart({ yes: true, root: tmp }))
  expect(start.ret.status === 'pass', 'fixture 3: start still succeeds')
  const cfg = JSON.parse(fs.readFileSync(path.join(tmp, 'ds-lint.config.json'), 'utf8'))
  expect(!('inventory' in cfg), 'fixture 3: no inventory key fabricated — honest no-op, same as the bare-project case')
  expect(cfg.includePaths?.[0] === 'lib', 'fixture 3: includePaths untouched')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// --- Fixture 4: bare-project regression check (issue #60's case, unaffected) -----------
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-inv-backfill-bare-'))
  fs.mkdirSync(path.join(tmp, 'components'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'components/Button.tsx'), `
export function Button() { return <button className="bg-blue-500">Click</button> }
`)
  // no ds-lint.config.json at all
  const start = await capture(() => runStart({ yes: true, root: tmp }))
  expect(start.ret.status === 'pass', 'fixture 4: bare-project start still succeeds')
  const cfg = JSON.parse(fs.readFileSync(path.join(tmp, 'ds-lint.config.json'), 'utf8'))
  expect(Array.isArray(cfg.inventory?.dirs) && cfg.inventory.dirs.includes('components'), 'fixture 4: bare-project starter-config path (issue #60) still auto-populates inventory.dirs, unchanged by this fix')
  fs.rmSync(tmp, { recursive: true, force: true })
}

console.log(failures ? `\n✗ start-inventory-dirs-backfill fixture — ${failures} failure(s).` : '\n✓ start-inventory-dirs-backfill fixture — existing config backfilled when the key is genuinely absent, left untouched otherwise.')
process.exit(failures ? 1 : 0)
