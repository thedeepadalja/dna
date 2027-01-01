#!/usr/bin/env node
/**
 * Issue #225 (scope addition) — `--config=<path>` is a GLOBAL flag: every CLI command
 * that reads the ds-lint config must honour an explicit path, not just `check`/`doctor`/
 * `hook install` (#214/#215's original wiring). Before this fix, `bin/dna.mjs`'s
 * `similar` case called `runSimilar({ root, audit, base })` with no `configPath` at
 * all — a config passed via `--config` was silently ignored (this file's fixture 1
 * proves it: `similar.minCoverage` in a NON-default config file only takes effect once
 * `--config` actually threads through). `inventory` and `start` had the same gap.
 *
 * `test/check-config.test.mjs` (fixture 6) already covers the missing-path failure
 * case for `similar`/`inventory`/`start`/`resolve`. This file covers the POSITIVE case
 * for `similar` specifically — a real, non-default config's `similar.minCoverage`
 * actually changing behaviour through the CLI (not just the library call) — since that
 * is the exact silent-drop the issue's follow-up comment named.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import { parse, findJsx, bagOf, bagSize } from '../core/similar.mjs'
import { loadDefaultTypescript } from '../core/ts-capability.mjs'
// #330 — `parse`/`findJsx`/`bagOf` are called directly below (outside a command): they use the typescript found from here
await loadDefaultTypescript()

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const BIN = path.join(__dirname, '../bin/dna.mjs')

let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }

console.log('\ncli-config-flag fixture (issue #225) — `--config` honoured by every command that reads it, not just check/doctor/hook')

function runDna(cwd, args) {
  try {
    const stdout = execFileSync(process.execPath, [BIN, ...args], { cwd, encoding: 'utf8' })
    return { code: 0, stdout, stderr: '' }
  } catch (e) {
    return { code: e.status ?? 1, stdout: e.stdout?.toString() ?? '', stderr: e.stderr?.toString() ?? '' }
  }
}

// Same fixture shape as test/similar-min-coverage.test.mjs — a 4-row "library" component
// and a 2-row fragment of it, so the fragment's real feature-bag coverage is a measurable
// fraction (not a guess) of the full component's.
const PANEL = `
export function Panel() {
  return (
    <div className="panel-shell panel-elevated">
      <div className="panel-row-one flex items-center gap-2">
        <span className="panel-icon-one h-4 w-4">A</span>
        <span className="panel-label-one text-sm">Alpha</span>
      </div>
      <div className="panel-row-two flex items-center gap-2">
        <span className="panel-icon-two h-4 w-4">B</span>
        <span className="panel-label-two text-sm">Beta</span>
      </div>
      <div className="panel-row-three flex items-center gap-2">
        <span className="panel-icon-three h-4 w-4">C</span>
        <span className="panel-label-three text-sm">Gamma</span>
      </div>
      <div className="panel-row-four flex items-center gap-2">
        <span className="panel-icon-four h-4 w-4">D</span>
        <span className="panel-label-four text-sm">Delta</span>
      </div>
    </div>
  )
}
`
const FRAGMENT = `
export function Screen() {
  return (
    <div className="panel-shell panel-elevated">
      <div className="panel-row-one flex items-center gap-2">
        <span className="panel-icon-one h-4 w-4">A</span>
        <span className="panel-label-one text-sm">Alpha</span>
      </div>
      <div className="panel-row-two flex items-center gap-2">
        <span className="panel-icon-two h-4 w-4">B</span>
        <span className="panel-label-two text-sm">Beta</span>
      </div>
    </div>
  )
}
`

const measuredCoverage = bagSize(bagOf(findJsx(parse('Fragment.tsx', FRAGMENT)))) / bagSize(bagOf(findJsx(parse('Panel.tsx', PANEL))))
const dropMinCoverage = Math.min(1, Math.round((measuredCoverage + 0.1) * 100) / 100) // strictly above measured
expect(dropMinCoverage > measuredCoverage, `[sanity] the chosen minCoverage (${dropMinCoverage}) is strictly above the fragment's measured coverage (${measuredCoverage.toFixed(3)})`)

function project() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-cli-config-flag-'))
  const w = (f, c) => { fs.mkdirSync(path.dirname(path.join(tmp, f)), { recursive: true }); fs.writeFileSync(path.join(tmp, f), c) }
  // the DEFAULT ds-lint.config.json — deliberately carries NO similar.minCoverage, so
  // the default-config run (no --config) reports the match, unaffected.
  w('ds-lint.config.json', JSON.stringify({ includePaths: ['app'], tokenSources: ['app/tokens.css'], inventory: { dirs: ['app/components'] }, rules: {} }))
  w('app/tokens.css', ':root { --ink: 0 0% 0%; }\n')
  w('app/components/Panel.tsx', PANEL)
  w('app/pages/Screen.tsx', FRAGMENT)
  // a SEPARATE, non-default config — its `similar.minCoverage` must ONLY take effect
  // when a caller explicitly asks for it via --config=other.config.json.
  w('other.config.json', JSON.stringify({ includePaths: ['app'], tokenSources: ['app/tokens.css'], inventory: { dirs: ['app/components'] }, rules: {}, similar: { minCoverage: dropMinCoverage } }))
  // a THIRD config carrying an invalid minCoverage, to prove the named config warning
  // (not the dropped-match line) prints when the CLI reads it via --config.
  w('invalid.config.json', JSON.stringify({ includePaths: ['app'], tokenSources: ['app/tokens.css'], inventory: { dirs: ['app/components'] }, rules: {}, similar: { minCoverage: 'high' } }))
  return tmp
}

// ── 1. no --config → default ds-lint.config.json, match reported (unaffected) ────────
{
  const tmp = project()
  const r = runDna(tmp, ['similar', '--audit'])
  expect(/match to <Panel>/.test(r.stdout), '[no --config] default config has no minCoverage — the rebuild match is reported')
  expect(!/minCoverage/.test(r.stdout), '[no --config] no minCoverage line at all')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── 2. --config=other.config.json with minCoverage above the measured coverage →
// the match is DROPPED and the dropped-match line prints, proving --config was actually
// read (before this fix, this config was silently ignored and the match would still be
// reported here) ──────────────────────────────────────────────────────────────────────
{
  const tmp = project()
  const r = runDna(tmp, ['similar', '--audit', '--config=other.config.json'])
  expect(!/match to <Panel>/.test(r.stdout), `[--config, minCoverage ${dropMinCoverage}] the rebuild match is dropped once the NAMED config's minCoverage is actually honoured`)
  expect(new RegExp(`1 match\\(es\\) below similar\\.minCoverage \\(${dropMinCoverage}\\) — not reported; raise or lower the knob`).test(r.stdout), `[--config] the dropped-match summary line prints (got:\n${r.stdout})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── 3. --config=invalid.config.json (minCoverage: "high") → the named config warning
// prints, the knob is ignored, the match is still reported (default 0 behaviour) ───────
{
  const tmp = project()
  const r = runDna(tmp, ['similar', '--audit', '--config=invalid.config.json'])
  expect(/similar\.minCoverage must be a number in \[0, 1\] — got "high"; ignored, using the default \(0, disabled\)/.test(r.stdout), `[--config invalid] the named config warning prints (got:\n${r.stdout})`)
  expect(/match to <Panel>/.test(r.stdout), '[--config invalid] the knob is ignored — the match is still reported')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── 4. reverts-fails: without the bin/dna.mjs `configPath` threading (simulated by
// calling the library directly with no configPath, exactly what the CLI used to do),
// the SAME "other.config.json" minCoverage has NO effect — proving fixture 2 above is
// actually exercising the fix, not something else ───────────────────────────────────
{
  const tmp = project()
  const { runSimilar } = await import('../core/index.mjs')
  let out = ''
  const orig = console.log
  console.log = (...a) => { out += a.join(' ') + '\n' }
  await runSimilar({ root: tmp, audit: true }) // no configPath — the pre-fix CLI behaviour
  console.log = orig
  expect(/match to <Panel>/.test(out), '[revert baseline] without configPath threaded, the default config (no minCoverage) is read and the match is reported — confirms fixture 2 is testing the real fix, not a fixture quirk')
  fs.rmSync(tmp, { recursive: true, force: true })
}

console.log(failures ? `\n${failures} failure(s)\n` : '\nall cli-config-flag checks passed\n')
process.exit(failures ? 1 : 0)
