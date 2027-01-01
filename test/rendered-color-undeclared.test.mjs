#!/usr/bin/env node
/**
 * Regression fixture — issue #176: `runRendered` built `colorNames` (the set the render
 * probe actually inspects) as `[...model.colorTokens].filter((n) => model.varDefs.has(n))`
 * — every palette entry that is NOT a declared custom property (observed-only colours,
 * Tailwind-config-only tokens, `dna allow color` adoptions) was silently dropped before the
 * probe ever saw it, and nothing said so. The run still reported an unqualified ✓.
 *
 * `colorUndeclaredNotice` (`render/rendered.mjs`) is the pure function `runRendered` now
 * calls to account for that exclusion, with its own reason, distinct from #156's
 * `colorUnverifiable` (declared, but neither probe form resolved at runtime). It is
 * unit-testable directly — no vite/Chrome needed, same as `readinessFor`/`redirectTarget`.
 */
import fs from 'node:fs'
import { colorUndeclaredNotice, renderFindings } from '../render/rendered.mjs'
import { CSS_KEYWORDS } from '../core/model.mjs'

let failures = 0
function assert(cond, msg) {
  if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`)
}

console.log('\nrendered-color-undeclared — excluded palette entries are named, not dropped (#176)')

// ── 1. every colour token declared → nothing new ───────────────────────────────────────
{
  const colorTokens = new Set(['brand', 'accent'])
  const varDefs = new Set(['brand', 'accent', '--unrelated'])
  const result = colorUndeclaredNotice(colorTokens, varDefs)
  assert(result === null, `every token declared → no notice (got ${JSON.stringify(result)})`)
}

// ── 2. one observed-only entry → named with its own reason ─────────────────────────────
{
  const colorTokens = new Set(['brand', 'blue-dark'])
  const varDefs = new Set(['brand'])
  const result = colorUndeclaredNotice(colorTokens, varDefs)
  assert(result !== null, 'an observed-only entry produces a notice')
  assert(JSON.stringify(result.list) === JSON.stringify(['blue-dark']), `full list has exactly the undeclared entry (got ${JSON.stringify(result?.list)})`)
  assert(result.line.startsWith('⚠ 1 colour token(s) with no declared custom property — not render-checkable: blue-dark'), `line names the token with the #176 reason, distinct from #156's (got ${JSON.stringify(result.line)})`)
  assert(!result.line.includes('neither hsl(var(--x)) nor var(--x) resolved'), "the #176 reason is never merged with #156's colorUnverifiable reason")
  assert(result.line[0] === '⚠', 'line starts at column 0 (not a per-route indented line)')
}

// ── 3. long list → truncated in the printed line, full list on the result ──────────────
{
  const colorTokens = new Set(Array.from({ length: 25 }, (_, i) => `c${i}`))
  const varDefs = new Set()
  const result = colorUndeclaredNotice(colorTokens, varDefs)
  assert(result.list.length === 25, `full list is untruncated (got ${result.list.length})`)
  assert(result.line.includes('… and 5 more'), `printed line truncates to the first 20 + a count of the rest (got ${JSON.stringify(result.line)})`)
  const namesPart = result.line.split(': ')[1].split(', … and')[0]
  assert(namesPart.split(', ').length === 20, `exactly 20 names printed before the "… and N more" suffix (got ${namesPart.split(', ').length})`)
}

// ── 4. the notice is never a finding over MCP: #494 — the findings are built from route
//    results only (`renderFindings`), so a notice line cannot become one ────────────────
{
  const colorTokens = new Set(['brand', 'blue-dark'])
  const varDefs = new Set(['brand'])
  const { line } = colorUndeclaredNotice(colorTokens, varDefs)
  const findings = renderFindings([{ path: '/', outcome: 'pass', checked: 3 }], null)
  assert(typeof line === 'string' && findings.length === 0, `a passing route with the #176 notice beside it gives no finding (got ${findings.length})`)
}

// ── 5. `colorTokens` seeded exactly as `buildModel` seeds it (CSS_KEYWORDS + a declared
//    token) never produces a false positive — every real project has this shape, so the
//    Reviewer's found defect (all 8 keyword idioms printed as "excluded" on EVERY run,
//    even one where every real token is declared) can never recur silently. ────────────
{
  const colorTokens = new Set([...CSS_KEYWORDS, 'brand'])
  const varDefs = new Set(['brand'])
  const result = colorUndeclaredNotice(colorTokens, varDefs)
  assert(result === null, `CSS_KEYWORDS are never reported as excluded — every token a human could declare IS declared (got ${JSON.stringify(result)})`)

  // add one genuine observed-only entry alongside the keywords + the declared token —
  // only that entry may be named, never any of the keywords.
  const withObserved = new Set([...CSS_KEYWORDS, 'brand', 'blue-dark'])
  const named = colorUndeclaredNotice(withObserved, varDefs)
  assert(named !== null, 'a genuine observed-only entry alongside the keywords still produces a notice')
  assert(JSON.stringify(named.list) === JSON.stringify(['blue-dark']), `only the genuine observed-only entry is named, none of the ${CSS_KEYWORDS.length} CSS keyword idioms (got ${JSON.stringify(named?.list)})`)
}

// ── 6. wiring: `runRendered` actually calls colorUndeclaredNotice and threads its result
//    into both `notices` and the return object's `colorUndeclared` field. A mutation that
//    deletes either call site must fail this test — a live vite/Chrome run isn't needed to
//    catch that class of regression, a structural read of the real source is (same
//    technique `rendered-teardown-pids.test.mjs` uses for its own wiring). ────────────────
{
  const src = fs.readFileSync(new URL('../render/rendered.mjs', import.meta.url), 'utf8')
  // #724 — the names covered are the probe plan's (`renderColorPlan`), not `varDefs`
  assert(/const undeclared = colorUndeclaredNotice\(model\.colorTokens, colorPlan\.covered\)/.test(src), 'runRendered computes colorUndeclaredNotice from the real model and the probe plan')
  assert(/notices\.push\(undeclared\.line\)/.test(src), 'the #176 notice line is pushed onto `notices` (reaches steps.render.notices over MCP)')
  assert(/dnaLog\(undeclared\.line\)/.test(src), 'the #176 notice line is still printed to the CLI, not only threaded as data')
  assert(/colorUndeclared\s*}\s*$/m.test(src) || /notices,\s*colorUndeclared\s*}/.test(src), 'the full list is returned on the result object as `colorUndeclared`')
}

console.log(failures ? `\n${failures} failure(s)` : '\nall rendered-color-undeclared checks passed')
process.exit(failures ? 1 : 0)
