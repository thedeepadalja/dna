#!/usr/bin/env node
/**
 * Issue #230 — `dna start`'s CSS observed-colour scan only matched hex, so a non-hex
 * colour literal in a CSS declaration (a whole value, a `border` shorthand, a `box-shadow`
 * layer, a gradient stop) was neither recorded nor reported, while `dna check` flagged the
 * same literal straight after `dna start` (design-law tests 3 and 4). The scan now also
 * classifies every declaration through the checker's own code (`classifyCssDecl`), and
 * routes each colour literal through the one decision the JS/TS path uses:
 *   • hex (and `hsl()`, which colour normalisation converts to hex) → observed, auto-named;
 *   • any other form not already held by the palette → an `unnamable-observed-color`
 *     named skip, never auto-named (#175);
 *   • a value the palette already holds, declared or adopted → counted as covered (#229).
 * A colour the hex scan and the checker both see in one declaration counts once.
 *
 * The last section is the start/check agreement test: straight after `dna start`, every
 * colour literal `dna check --audit` flags was reported by `dna start` as observed or
 * skipped.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { computeIdentity, runStart, runLint, classifyClass, normColor } from '../core/index.mjs'
import { classifyCssDecl } from '../core/resolvers.mjs'
import { setEngine } from '../core/engine.mjs'
// #694: learned is the default engine now; this test is about the old engine's behaviour, so it pins it
setEngine('old')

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
console.log('\nstart-nonhex-css (issue #230) — dna start reports every CSS colour literal dna check classifies')

function project(name, files) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `dna-start-nonhex-${name}-`))
  fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), JSON.stringify({
    includePaths: ['components', 'styles'],
    tokenSources: ['styles/**/*.css'],
  }))
  for (const [f, c] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(tmp, f)), { recursive: true })
    fs.writeFileSync(path.join(tmp, f), c)
  }
  return tmp
}
const skippedValues = (r) => new Set((r.skipped?.files || []).filter((s) => s.reason === 'unnamable-observed-color').map((s) => s.file))
const observedOf = (r) => new Map(r.structured.palette.filter((p) => !p.declared).map((p) => [p.value, p.observedCount]))

const TOKENS = ':root { --gold: #b68d42; --overlay: rgba(0, 0, 0, 0.5); }\n'
const CSS = [
  '.a { color: rgba(182, 141, 66, 0.05); }',
  '.b { color: #123456; }',
  '.c { border: 1px solid rgba(10, 20, 30, 0.4); }',
  '.d { box-shadow: 0 1px 2px #000, 0 2px 4px rgba(0, 0, 0, 0.25); }',
  '.e { background: linear-gradient(90deg, rgba(1, 2, 3, 0.5), oklch(0.7 0.1 150) 40%, hsl(0 100% 50%), #ff0000); }',
  '.f { color: rgba(0, 0, 0, 0.5); }',
  '.g { color: hsl(120 100% 25%); }',
].join('\n') + '\n'

// ── 1. the issue's repro + every declaration form ──
{
  const tmp = project('forms', { 'styles/tokens.css': TOKENS, 'components/app.css': CSS })
  const r = await computeIdentity({ root: tmp })
  const skipped = skippedValues(r)
  const observed = observedOf(r)
  expect(skipped.has('rgba(182, 141, 66, 0.05)'), `[repro] a whole-value rgba() is an unnamable-observed-color skip (got ${JSON.stringify([...skipped])})`)
  expect(observed.get('#123456') === 1, '[repro] the hex beside it is still observed exactly once')
  expect(skipped.has('rgba(10, 20, 30, 0.4)'), '[border] an rgba() in a border shorthand is a skip')
  expect(skipped.has('rgba(0, 0, 0, 0.25)'), '[box-shadow] an rgba() shadow layer is a skip')
  expect(observed.get('#000000') === 1, '[box-shadow] the hex layer of the same declaration is observed once (no double count)')
  expect(skipped.has('rgba(1, 2, 3, 0.5)'), '[gradient] an rgba() gradient stop is a skip')
  expect(skipped.has('oklch(0.7 0.1 150)'), '[gradient] an oklch() gradient stop is a skip')
  expect(observed.get('#ff0000') === 2, `[gradient] hsl(0 100% 50%) is absorbed as #ff0000 and the literal #ff0000 beside it counts once more — 2 total, not 3 (got ${observed.get('#ff0000')})`)
  expect(observed.get('#008000') === 1, '[hsl] a whole-value hsl() is converted to hex and observed (as the JS/TS path does)')
  expect(!skipped.has('rgba(0, 0, 0, 0.5)') && r.structured.observedCovered?.some((c) => c.value === 'rgba(0, 0, 0, 0.5)' && c.coveredBy === 'declared' && c.name === 'overlay'),
    '[declared] an rgba() the palette declares is counted as covered, not skipped')
  expect(r.structured.palette.filter((p) => !p.declared).every((p) => /^#/.test(String(p.value))), '[never-named] no non-hex observed value enters the palette')
  expect(r.skipped?.byReason?.['unnamable-observed-color'] === 5, `[headline] exactly the 5 distinct non-hex literals are skipped (got ${JSON.stringify(r.skipped?.byReason)})`)
  const { out } = await capture(() => runStart({ root: tmp }))
  expect(/5 unnamable-observed-color/.test(out), '[headline] the start summary line counts the skips by reason')
  expect(/rgba\(182, 141, 66, 0\.05\)/.test(out), '[headline] the skipped value is named in the start output')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── 2. an adopted non-hex value is covered, CSS and JS/TS alike ──
{
  const tmp = project('adopted', {
    'styles/tokens.css': ':root { --gold: #b68d42; }\n',
    'components/app.css': '.v { color: rgba(9, 9, 9, 0.3); }\n',
    'components/V.tsx': "export const V = () => <div style={{ color: 'rgba(8, 8, 8, 0.3)' }} />\n",
    '.dna/identity.yaml': [
      'palette:',
      '  gold: { value: "#b68d42", from: code, at: 2026-01-01 }',
      '  veil: { value: "rgba(9, 9, 9, 0.3)", from: design, at: 2026-01-01 }',
      '  mist: { value: "rgba(8, 8, 8, 0.3)", from: design, at: 2026-01-01 }',
      'scales:',
      '  spacing: { value: "4", from: code, at: 2026-01-01 }',
      'families:',
      '  allowed: []',
      '',
    ].join('\n'),
  })
  const r = await computeIdentity({ root: tmp, force: true })
  const skipped = skippedValues(r)
  expect(!skipped.has('rgba(9, 9, 9, 0.3)'), '[adopted-css] an adopted rgba() used in CSS is not reported as a skip')
  expect(!skipped.has('rgba(8, 8, 8, 0.3)'), '[adopted-jsts] an adopted rgba() used in a JS/TS style is not reported as a skip')
  const cov = r.structured.observedCovered || []
  expect(cov.some((c) => c.value === 'rgba(9, 9, 9, 0.3)' && c.coveredBy === 'adopted' && c.name === 'veil'), '[adopted-css] it is counted as covered by the adopted entry')
  expect(cov.some((c) => c.value === 'rgba(8, 8, 8, 0.3)' && c.coveredBy === 'adopted' && c.name === 'mist'), '[adopted-jsts] it is counted as covered by the adopted entry')
  const veilLine = r.identityContent.split('\n').find((l) => /^\s+veil:/.test(l)) || ''
  expect(veilLine && !/not seen by the static scan/.test(veilLine), `[adopted-css] the adopted entry is not annotated as unseen in the run that saw it (got ${JSON.stringify(veilLine)})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── 3. start/check agreement ──
// Straight after `dna start`, every colour literal `dna check --audit` flags with
// `color-family-allowlist` was reported by `dna start` as observed (then it is in the
// palette and is not flagged) or as an `unnamable-observed-color` skip.
{
  const tmp = project('agreement', {
    'styles/tokens.css': TOKENS,
    'components/app.css': CSS + [
      '.h { background-image: conic-gradient(from 0deg, lab(50% 40 59), hwb(120 0% 0%) 50%, var(--gold)); }',
      '.i { outline: 1px solid #0a0b0c; border-color: color(display-p3 1 0 0); }',
      '.j { box-shadow: inset 0 0 0 1px hsla(200, 50%, 50%, 0.5), 0 0 0 rgb(1 2 3 / 50%); }',
    ].join('\n') + '\n',
    'components/W.tsx': "export const W = () => <div className=\"bg-[rgb(4_5_6)] text-[#0d0e0f]\" style={{ background: 'linear-gradient(rgba(7, 7, 7, 0.1), #101112)' }} />\n",
  })
  const { ret: started } = await capture(() => runStart({ root: tmp }))
  const reported = new Set([...skippedValues(started)].map((v) => normColor(v)))
  const { ret } = await capture(() => runLint({ root: tmp, audit: true }))
  const findings = [...ret.errors, ...ret.warnings].filter((f) => f.rule === 'color-family-allowlist')
  const model = { colorTokens: new Set(), fontTokens: new Map() }
  // The colour value(s) one finding is about, re-derived through the checker's own code.
  const valuesOf = (raw) => {
    const stop = raw.match(/ \(gradient stop (.+)\)$/)
    if (stop) return [normColor(stop[1])]
    const decl = raw.match(/^([\w-]+): (.*)$/s)
    if (decl) return classifyCssDecl(decl[1], decl[2], model, {}).filter((it) => it.kind === 'color' && it.hex).map((it) => it.hex)
    const it = classifyClass(raw, model, {})
    return it?.kind === 'color' && it.hex ? [it.hex] : []
  }
  expect(findings.length > 0, `[agreement] the fixture really does contain literals dna check flags (got ${findings.length})`)
  const identity = fs.readFileSync(path.join(tmp, '.dna/identity.yaml'), 'utf8')
  for (const f of findings) {
    const vals = valuesOf(f.value)
    // a shadow/border declaration can carry more than one colour; the finding is about
    // one of them, and every value in it that the identity does not hold must have been
    // reported by start.
    const unreported = vals.filter((v) => !reported.has(v) && !identity.includes(`"${v}"`))
    expect(vals.length > 0 && unreported.length === 0, `[agreement] ${f.file}:${f.line} ${f.value} — reported by dna start (unreported: ${JSON.stringify(unreported)})`)
  }
  fs.rmSync(tmp, { recursive: true, force: true })
}

console.log(failures ? `\n✗ start-nonhex-css: ${failures} failure(s)\n` : '\n✓ start-nonhex-css: all checks passed\n')
process.exit(failures ? 1 : 0)
