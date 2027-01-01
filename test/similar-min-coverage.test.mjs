#!/usr/bin/env node
/**
 * similar.minCoverage (issue #216) — a reported real-world `LendingListPanel:28` case: a small
 * fragment that clears the rebuild pass's pre-existing, unconditional "size
 * comparability" guard (candidate bag ≥ 50% of the matched component's bag — untouched
 * by this issue) and scores ≥ threshold containment, but is still, in a team's judgment,
 * too fragmentary a rebuild to report. `#163` fixed the bag under-count; the remaining
 * lever before this issue was `exclude` (drops a component by NAME, for every match,
 * forever). `minCoverage` is a tunable, ADDITIONAL floor on top of the built-in 50% guard:
 * a rebuild match is only reported when the candidate's feature-bag size ÷ the matched
 * component's feature-bag size (smaller ÷ larger — the SAME multiset sizes the built-in
 * guard already compares) is ≥ `minCoverage`.
 *
 * Default is `0` — "at least 0% coverage" is true of every match, so the default is a
 * true no-op: this file's own bag-size computation (below, using the exported `bagOf`/
 * `bagSize`/`parse`/`findJsx`, the same test-only surface `similar-conditional-children.
 * test.mjs` uses) picks a `minCoverage` value strictly ABOVE this fixture's real,
 * measured coverage, rather than hard-coding a number that happens to work — so the
 * "dropped" case below is driven by an actual measurement, not a guess.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runSimilar } from '../core/index.mjs'
import { parse, findJsx, bagOf, bagSize } from '../core/similar.mjs'
import { loadDefaultTypescript } from '../core/ts-capability.mjs'
// #330 — `parse`/`findJsx`/`bagOf` are called directly below (outside a command): they use the typescript found from here
await loadDefaultTypescript()

let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }

console.log('\nsimilar.minCoverage (issue #216) — a fragment-of-large-component match, tunable instead of excluded')

// A 4-row "library" component. Each row is structurally identical (a flex row wrapping an
// icon span + a label span) but carries its own unique class names, so a fragment copying
// only SOME rows still shares every generic structural feature with the full component
// (containment stays high) while its feature-bag SIZE is a real, measurable fraction of
// the full component's.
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
// The fragment: rows one and two only, verbatim.
const FRAGMENT = `
export function Fragment({ Alpha, Beta }: any) {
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

// ── measure the real coverage this fixture produces, the same way runSimilar does ──
const panelBag = bagOf(findJsx(parse('Panel.tsx', PANEL)))
const fragmentBag = bagOf(findJsx(parse('Fragment.tsx', FRAGMENT)))
const panelSize = bagSize(panelBag)
const fragmentSize = bagSize(fragmentBag)
const measuredCoverage = fragmentSize / panelSize
expect(fragmentSize >= 0.5 * panelSize, `[sanity] fragment clears the built-in 50% size-comparability guard (${fragmentSize}/${panelSize})`)
expect(measuredCoverage < 1, `[sanity] fragment is a real, measurable fraction of the full component (coverage ${measuredCoverage.toFixed(3)})`)
const dropMinCoverage = Math.min(1, Math.round((measuredCoverage + 0.1) * 100) / 100) // strictly above the measured coverage
const passMinCoverage = Math.max(0, Math.round((measuredCoverage - 0.1) * 100) / 100) // strictly below it

async function project(similarConfig) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-similar-mincov-'))
  const w = (f, c) => { fs.mkdirSync(path.dirname(path.join(tmp, f)), { recursive: true }); fs.writeFileSync(path.join(tmp, f), c) }
  w('ds-lint.config.json', JSON.stringify({
    includePaths: ['app'],
    tokenSources: ['app/tokens.css'],
    inventory: { dirs: ['app/components'] },
    rules: {},
    ...(similarConfig ? { similar: similarConfig } : {}),
  }))
  w('app/tokens.css', ':root { --ink: 0 0% 0%; }\n')
  w('app/components/Panel.tsx', PANEL)
  w('app/pages/Screen.tsx', FRAGMENT.replace('Fragment', 'Screen'))
  let out = ''
  const orig = console.log
  console.log = (...a) => { out += a.join(' ') + '\n' }
  const ret = await runSimilar({ root: tmp, audit: true })
  console.log = orig
  fs.rmSync(tmp, { recursive: true, force: true })
  return { out, ret }
}

// ── 1. default (no config) → reported exactly as today, no drop info at all ──────
{
  const { out, ret } = await project(undefined)
  expect(/match to <Panel>/.test(out), '[default] fragment reported as a rebuild of <Panel> (today\'s behaviour, unaffected)')
  expect((ret.findings ?? []).some((f) => f.name === 'Panel'), '[default] structured finding names <Panel>')
  expect(!('droppedForCoverage' in ret), '[default] no droppedForCoverage on the result object at all (byte-identical shape)')
  expect(!/minCoverage/.test(out), '[default] no minCoverage line printed')
  expect((ret.code ?? ret) === 0, '[default] EXIT 0 (advisory)')
}

// ── 2. minCoverage above the measured coverage → dropped, counted, never silent ───
{
  const { out, ret } = await project({ minCoverage: dropMinCoverage })
  expect(!/match to <Panel>/.test(out), `[dropped] fragment NOT reported once minCoverage (${dropMinCoverage}) exceeds its real coverage (${measuredCoverage.toFixed(3)})`)
  expect(!(ret.findings ?? []).some((f) => f.name === 'Panel'), '[dropped] no structured rebuild finding for <Panel>')
  expect(ret.droppedForCoverage && ret.droppedForCoverage.count === 1, `[dropped] droppedForCoverage.count === 1 (got ${JSON.stringify(ret.droppedForCoverage)})`)
  const m = ret.droppedForCoverage?.matches?.[0]
  expect(m && m.name === 'Panel' && m.file === 'app/pages/Screen.tsx' && typeof m.coverage === 'number', `[dropped] dropped pair carries file, matched component name, and coverage (got ${JSON.stringify(m)})`)
  expect(Math.abs((m?.coverage ?? -1) - measuredCoverage) < 1e-9, `[dropped] carried coverage matches the measured value (${m?.coverage} vs ${measuredCoverage})`)
  expect(new RegExp(`1 match\\(es\\) below similar\\.minCoverage \\(${dropMinCoverage}\\) — not reported; raise or lower the knob`).test(out), `[dropped] the named summary line is printed exactly once (got:\n${out})`)
  expect(new RegExp(`app/pages/Screen\\.tsx:\\d+  <Panel> \\(app/components/Panel\\.tsx\\) — coverage ${Math.round(measuredCoverage * 100)}%`).test(out), '[dropped] the dropped pair (file:line, component, coverage) is printed')
  expect((ret.code ?? ret) === 0, '[dropped] still advisory — EXIT 0')
}

// ── 3. minCoverage below the measured coverage → reported exactly like default ────
{
  const { out, ret } = await project({ minCoverage: passMinCoverage })
  expect(/match to <Panel>/.test(out), `[below floor] minCoverage (${passMinCoverage}) below the fragment's real coverage still reports the match`)
  expect(!('droppedForCoverage' in ret), '[below floor] nothing dropped, so the key is absent (not an empty/zero shape)')
}

// ── 4. invalid config value → named warning, knob ignored, default (0) behaviour ──
{
  const { out, ret } = await project({ minCoverage: 'high' })
  expect(/similar\.minCoverage must be a number in \[0, 1\] — got "high"; ignored, using the default \(0, disabled\)/.test(out), `[invalid] named config warning printed (got:\n${out})`)
  expect(Array.isArray(ret.configWarnings) && ret.configWarnings.length === 1, '[invalid] configWarnings carried on the result object')
  expect(/match to <Panel>/.test(out), '[invalid] the knob is ignored — falls back to default (0) behaviour, match still reported')
  expect(!('droppedForCoverage' in ret), '[invalid] nothing invented as "dropped" — the invalid value never took effect')
}

// ── 5. out-of-range numeric values are rejected the same way (not just wrong-typed) ──
for (const bad of [-0.1, 1.5]) {
  const { out, ret } = await project({ minCoverage: bad })
  expect(new RegExp(`similar\\.minCoverage must be a number in \\[0, 1\\] — got ${bad}`).test(out), `[out-of-range] ${bad} rejected with the named warning`)
  expect(Array.isArray(ret.configWarnings) && ret.configWarnings.length === 1, `[out-of-range] ${bad} carried on configWarnings`)
}

console.log(failures ? `\n✗ similar.minCoverage — ${failures} failure(s)` : '\n✓ similar.minCoverage — fragment-of-large-component matches are tunable, drops are counted and never silent, default is a true no-op.')
process.exit(failures ? 1 : 0)
