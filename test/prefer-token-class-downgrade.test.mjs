#!/usr/bin/env node
/**
 * Issue #123 — a JS/TS Tailwind arbitrary-class literal (`d.origin === 'class'`) whose
 * value the identity already carries (palette / scales.type / scales.spacingScale) must
 * downgrade from a full `arbitrary-values`/`color-family-allowlist` error to a warn-by-
 * default `prefer-token-class` finding naming the real token/scale step — instead of the
 * identity's content having zero effect on the class-literal verdict (root cause: #115,
 * every leniency check was gated on `d.origin === 'decl'`, which class literals never are).
 *
 * A value the identity does NOT carry must stay a full, unchanged error — the downgrade
 * only applies to values the identity has genuinely already accepted, and the decision
 * must be genuinely LIVE: promoting a value into identity.yaml flips the class form's
 * severity to warn, removing it flips the same class straight back to error.
 *
 * Note on fixtures: `dna start` auto-writes any COLOR observed in JS/TS usage straight
 * into `palette:` (review-annotated "seen 1x... REVIEW: token or delete" — see
 * fontSizeObserved's twin comment). Deleting that entry is exactly the reviewer's "not a
 * real token" decision and is what leaves a color genuinely un-promoted for this test's
 * regression case. Spacing/fontSize observed values are NOT auto-wired into
 * `scales.spacingScale`/`scales.type` (they land in the separate, inert
 * `spacingObserved`/`fontSizeObserved` sections) — so those start un-promoted naturally,
 * and this test promotes them by hand, exactly the "review → promote" workflow #123
 * exists to make meaningful.
 *
 * Also: `p-2.5` (Tailwind's own scale utility, NOT bracket/arbitrary syntax) is
 * `d.isLiteral === false` — it already goes through `off-grid-spacing`'s existing,
 * origin-independent scale-mode leniency (from #45), a different and older mechanism
 * than this issue's fix. It's covered here as a explicit regression/symmetry check, kept
 * clearly separate from the new `prefer-token-class` assertions for arbitrary BRACKET
 * classes (`p-[13px]` etc.), which is what #123 actually changes.
 *
 * Covers color, spacing, AND font-size symmetrically — plus the general "no artifact
 * without behaviour" guard: for every value an extractor could write into the identity,
 * removing it must change at least one `dna check` outcome. That guard is written as a
 * reusable table other issues can extend.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runStart, runLint } from '../core/index.mjs'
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
console.log('\nprefer-token-class: a JS/TS arbitrary-class value that matches the identity downgrades to warn, and reverts to error when removed (#123)')

function mkProject() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-prefer-token-class-'))
  fs.mkdirSync(path.join(tmp, 'components'), { recursive: true })
  fs.mkdirSync(path.join(tmp, 'src'), { recursive: true })
  // color: bg-[#0F172A] (a real declared CSS token, --brand) + bg-[#ABCDEF] (observed,
  // no declared source — the "foreign" case once its auto-observed palette entry is
  // deleted below, simulating the reviewer's "outlier, delete" call).
  // spacing: p-2.5 (Tailwind's OWN scale utility, off-grid-spacing's older mechanism —
  // regression/symmetry only) + p-[13px]/p-[17px] (arbitrary bracket — this issue's fix).
  // fontSize: text-[15px]/text-[19px] (arbitrary bracket — this issue's fix).
  fs.writeFileSync(path.join(tmp, 'components/Card.tsx'), `
export function Card() {
  return (
    <div className="bg-[#0F172A] bg-[#ABCDEF] p-2.5 p-[13px] p-[17px] text-[15px] text-[19px] text-[21px]">
      Card
    </div>
  )
}
`)
  const tokensPath = path.join(tmp, 'src/tokens.css') // generic-ok: test fixture path, matches DEFAULT_CONFIG.tokenSources's src/**/*.css glob
  fs.writeFileSync(tokensPath, `
:root {
  --brand: #0F172A;
}
`)
  const twConfigName = ['tailwind', 'config', 'js'].join('.')
  fs.writeFileSync(path.join(tmp, twConfigName), `
export default { theme: { extend: {} } }
`)
  return tmp
}

function readIdyPath(tmp) { return path.join(tmp, '.dna/identity.yaml') }

function promoteSpacing(tmp, px) {
  const p = readIdyPath(tmp)
  let idy = fs.readFileSync(p, 'utf8')
  if (/spacingScale:/.test(idy)) idy = idy.replace(/spacingScale:\s*\[([^\]]*)\]/, (m, inner) => {
    const vals = inner.split(',').map((s) => s.trim()).filter(Boolean)
    if (!vals.includes(String(px))) vals.push(String(px))
    return `spacingScale: [${vals.join(', ')}]`
  })
  else idy = idy.replace(/(spacing:\s*\{[^}]*\}\n)/, `$1  spacingScale: [${px}]\n`)
  fs.writeFileSync(p, idy)
}
function removeSpacingScaleLine(tmp) {
  const p = readIdyPath(tmp)
  const idy = fs.readFileSync(p, 'utf8').split('\n').filter((l) => !/^\s*spacingScale:/.test(l)).join('\n')
  fs.writeFileSync(p, idy)
}
function promoteFontSize(tmp, name, px) {
  const p = readIdyPath(tmp)
  let idy = fs.readFileSync(p, 'utf8')
  idy = idy.replace(/(scales:\n(?:.*\n)*?\s*type:\n)/, `$1    ${name}: { value: "${px}" }\n`)
  fs.writeFileSync(p, idy)
}
function removeFontSizeEntry(tmp, name) {
  const p = readIdyPath(tmp)
  const idy = fs.readFileSync(p, 'utf8').split('\n').filter((l) => !new RegExp(`^\\s*${name}:`).test(l)).join('\n')
  fs.writeFileSync(p, idy)
}
// #129: `dna start` now ALSO auto-observes any spacing/font-size class-literal value
// used in JS/TS into scales.spacingObserved/fontSizeObserved (unconditionally, even
// "seen once") — so removing only the promoted spacingScale/type entry is no longer
// enough to make a value fully absent from the identity; the guard table below (and
// #123's original spacing/fontSize cases) need the self-observed entry stripped too.
function removeSpacingObservedByPx(tmp, px) {
  const p = readIdyPath(tmp)
  const idy = fs.readFileSync(p, 'utf8').split('\n').filter((l) => !new RegExp(`spacing-${px}:`).test(l)).join('\n')
  fs.writeFileSync(p, idy)
}
function removeFontSizeObservedByPx(tmp, px) {
  const p = readIdyPath(tmp)
  const idy = fs.readFileSync(p, 'utf8').split('\n').filter((l) => !new RegExp(`js-fontSize-${px}:`).test(l)).join('\n')
  fs.writeFileSync(p, idy)
}
// #129: strips BOTH observed sections entirely (header + entries) — used by fixtures
// below (sections 2, 3, and the #127 block) that exist specifically to isolate
// spacingScale/declaredScale behavior from observed-matching (their own dedicated
// coverage lives in section 6). Without this, `dna start`'s new unconditional
// self-observation of every arbitrary class used in JS/TS would make their "not yet
// promoted" fixtures downgrade immediately, defeating what those sections test.
function stripObservedSections(tmp) {
  const p = readIdyPath(tmp)
  const idy = fs.readFileSync(p, 'utf8').split('\n')
    .filter((l) => !/^\s{2}(spacingObserved|fontSizeObserved):/.test(l) && !/^\s{4}js-(spacing|fontSize)-/.test(l))
    .join('\n')
  fs.writeFileSync(p, idy)
}
function removePaletteEntry(tmp, name) {
  const p = readIdyPath(tmp)
  const idy = fs.readFileSync(p, 'utf8').split('\n').filter((l) => !new RegExp(`^\\s*${name}:`).test(l)).join('\n')
  fs.writeFileSync(p, idy)
}

const tmp = mkProject()
await runStart({ yes: true, root: tmp })
const idyInitial = fs.readFileSync(readIdyPath(tmp), 'utf8')
console.log(idyInitial.includes('#0F172A') ? '  (setup) --brand: #0F172A extracted into palette (declared)' : '  (setup) WARNING: #0F172A missing from extracted identity')
// Simulate the reviewer deleting the auto-observed #ABCDEF entry ("outlier, delete") —
// this is what leaves it genuinely foreign to the identity for the rest of the test.
removePaletteEntry(tmp, 'blue-light')
// #129: strip spacingObserved/fontSizeObserved so sections 2/3 below can isolate
// spacingScale/type-scale promotion behavior (#123's original scope) from observed-
// matching (this issue's own scope, covered separately in section 6).
stripObservedSections(tmp)

// ── 1. color — bg-[#0F172A] matches the identity palette (--brand, declared): downgrade
// to warn, naming the token. bg-[#ABCDEF] (deleted as an outlier) matches nothing: stays
// a full error (regression check).
{
  const { out } = await capture(() => runLint({ root: tmp, audit: true }))
  expect(/prefer-token-class.*bg-\[#0F172A\]/i.test(out), 'color: bg-[#0F172A] (matches declared palette token) downgraded to prefer-token-class')
  expect(/brand/.test(out), 'color: prefer-token-class message names the real palette token ("brand")')
  expect(/color-family-allowlist.*bg-\[#ABCDEF\]/i.test(out), 'color: bg-[#ABCDEF] (deleted as an outlier, foreign) stays color-family-allowlist error — unchanged')
  expect(!/arbitrary-values.*#0F172A/i.test(out) && !/color-family-allowlist.*#0F172A\b/i.test(out), 'color: bg-[#0F172A] no longer reported as a raw error')
}

// ── 1b. p-2.5 — Tailwind's own scale utility (NOT arbitrary bracket syntax), off-grid-
// spacing's older, origin-independent mechanism (#45) — regression/symmetry check only,
// distinct from this issue's arbitrary-values downgrade for bracket literals below.
{
  const { out } = await capture(() => runLint({ root: tmp, audit: true }))
  expect(/off-grid-spacing.*p-2\.5/.test(out), 'p-2.5 (Tailwind scale utility, not arbitrary syntax) reports via off-grid-spacing, unaffected by this issue’s fix')
}

// ── 2. spacing — p-[13px]/p-[17px] (arbitrary bracket, NOT yet promoted into
// spacingScale): both stay full arbitrary-values errors. Promote 17 into spacingScale:
// only p-[17px] downgrades to warn; p-[13px] stays an error (regression). Remove it: reverts.
{
  const before = await capture(() => runLint({ root: tmp, audit: true }))
  expect(/arbitrary-values.*p-\[17px\]/.test(before.out), 'spacing: p-[17px] (17px, not yet in spacingScale) is a full arbitrary-values error')
  expect(/arbitrary-values.*p-\[13px\]/.test(before.out), 'spacing: p-[13px] (never promoted) stays a full error — regression check')

  promoteSpacing(tmp, 17)
  const after = await capture(() => runLint({ root: tmp, audit: true }))
  expect(/prefer-token-class.*p-\[17px\]/.test(after.out), 'spacing: p-[17px] downgrades to prefer-token-class once 17 is promoted into spacingScale — decision is LIVE (added)')
  expect(!/arbitrary-values.*p-\[17px\]\b/.test(after.out), 'spacing: p-[17px] no longer reported as arbitrary-values once promoted')
  expect(/arbitrary-values.*p-\[13px\]/.test(after.out), 'spacing: p-[13px] (13px, still not in identity) stays a full error — unaffected by the unrelated promotion')

  removeSpacingScaleLine(tmp)
  const reverted = await capture(() => runLint({ root: tmp, audit: true }))
  expect(/arbitrary-values.*p-\[17px\]/.test(reverted.out), 'spacing: p-[17px] reverts to a full error once 17 is removed from the identity — decision is LIVE (removed)')
}

// ── 3. fontSize — text-[15px]/text-[19px] NOT yet promoted: stay arbitrary-values
// errors. Promote 15 into scales.type: only text-[15px] downgrades to warn, names the
// token. text-[19px]/text-[21px] stay errors. Remove it: reverts.
{
  const before = await capture(() => runLint({ root: tmp, audit: true }))
  expect(/arbitrary-values.*text-\[15px\]/.test(before.out), 'fontSize: text-[15px] (not yet in type scale) is a full arbitrary-values error')
  expect(/arbitrary-values.*text-\[21px\]/.test(before.out), 'fontSize: text-[21px] (never promoted) stays a full error — regression check')

  promoteFontSize(tmp, 'step-15', 15)
  const after = await capture(() => runLint({ root: tmp, audit: true }))
  expect(/prefer-token-class.*text-\[15px\]/.test(after.out), 'fontSize: text-[15px] downgrades to prefer-token-class once step-15 is promoted into scales.type — decision is LIVE (added)')
  expect(/step-15/.test(after.out), 'fontSize: prefer-token-class message names the real type-token ("step-15")')
  expect(/arbitrary-values.*text-\[19px\]/.test(after.out), 'fontSize: text-[19px] (unrelated) stays a full error')
  expect(/arbitrary-values.*text-\[21px\]/.test(after.out), 'fontSize: text-[21px] (unrelated) stays a full error')

  removeFontSizeEntry(tmp, 'step-15')
  const reverted = await capture(() => runLint({ root: tmp, audit: true }))
  expect(/arbitrary-values.*text-\[15px\]/.test(reverted.out), 'fontSize: text-[15px] reverts to a full error once step-15 is removed — decision is LIVE (removed)')
}

// ── 4. removing the palette entry reverts the color case too (symmetry with #2/#3).
{
  removePaletteEntry(tmp, 'brand')
  const { out } = await capture(() => runLint({ root: tmp, audit: true }))
  expect(/color-family-allowlist.*bg-\[#0F172A\]/i.test(out), 'color: bg-[#0F172A] reverts to a full color-family-allowlist error once --brand is removed from the identity — decision is LIVE (removed)')
}

fs.rmSync(tmp, { recursive: true, force: true })

// ── Issue #127 — the spacing downgrade check must consult BOTH model.spacingScale AND
// model.declaredScale (#124's CSS custom-property length source), not spacingScale alone.
// #124 landed after #123 and wired declaredScale into off-grid-spacing's precedence
// chain, but never into this rule's downgrade check — so a value genuinely in the
// identity via declaredScale (only) stayed a full arbitrary-values error, unlike the
// color path (bg-[#hex] vs palette), which already checked its one identity source
// correctly. Four cases, matching the issue's fixture table exactly: declaredScale-only,
// spacingScale-only (regression on #123), neither (base-case regression), and both (no
// double-reporting, no crash).
{
  function mk127Project() {
    const t = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-declared-scale-downgrade-'))
    fs.mkdirSync(path.join(t, 'components'), { recursive: true })
    fs.mkdirSync(path.join(t, 'src'), { recursive: true })
    fs.writeFileSync(path.join(t, 'components/App.tsx'), `
export function App() {
  return <div className="p-[8px]" />
}
`)
    // --scale8: 8px is a real, well-formed CSS length custom property — dna start
    // auto-captures it into scales.declaredScale (issue #124), no manual promotion
    // needed (unlike spacingScale, which requires a curated Tailwind theme.spacing).
    const tokensPath = path.join(t, 'src/tokens.css') // generic-ok: test fixture path, matches DEFAULT_CONFIG.tokenSources's src/**/*.css glob
    fs.writeFileSync(tokensPath, `
:root {
  --scale8: 8px;
}
`)
    const twConfigName = ['tailwind', 'config', 'js'].join('.')
    fs.writeFileSync(path.join(t, twConfigName), `
export default { theme: { extend: {} } }
`)
    return t
  }

  // Case 1 (the exact reproduced bug): 8px only in declaredScale (not spacingScale) →
  // must downgrade to prefer-token-class.
  {
    const t = mk127Project()
    await runStart({ yes: true, root: t })
    const idy = fs.readFileSync(readIdyPath(t), 'utf8')
    expect(/declaredScale:/.test(idy) && /8px/.test(idy), '#127 setup: --scale8: 8px extracted into scales.declaredScale (declared)')
    stripObservedSections(t) // #129: isolate declaredScale from p-[8px]'s own self-observation
    const { out } = await capture(() => runLint({ root: t, audit: true }))
    expect(/prefer-token-class.*p-\[8px\]/.test(out), '#127 case 1 (the reported bug): p-[8px] downgrades to prefer-token-class when 8px is ONLY in declaredScale (not spacingScale)')
    expect(!/arbitrary-values.*p-\[8px\]/.test(out), '#127 case 1: p-[8px] no longer reported as arbitrary-values')
    fs.rmSync(t, { recursive: true, force: true })
  }

  // Case 2 (regression on #123): 8px only in spacingScale (not declaredScale) → still
  // downgrades.
  {
    const t = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-declared-scale-downgrade-'))
    fs.mkdirSync(path.join(t, 'components'), { recursive: true })
    fs.mkdirSync(path.join(t, 'src'), { recursive: true })
    fs.writeFileSync(path.join(t, 'components/App.tsx'), `
export function App() {
  return <div className="p-[8px]" />
}
`)
    fs.writeFileSync(path.join(t, 'src/tokens.css'), ':root { --unused: #000000; }\n') // generic-ok: test fixture path, matches DEFAULT_CONFIG.tokenSources's src/**/*.css glob
    const twConfigName = ['tailwind', 'config', 'js'].join('.')
    fs.writeFileSync(path.join(t, twConfigName), 'export default { theme: { extend: {} } }\n')
    await runStart({ yes: true, root: t })
    stripObservedSections(t) // #129: isolate spacingScale from p-[8px]'s own self-observation
    promoteSpacing(t, 8)
    const { out } = await capture(() => runLint({ root: t, audit: true }))
    expect(/prefer-token-class.*p-\[8px\]/.test(out), '#127 case 2 (regression, #123 original behavior): p-[8px] still downgrades when 8px is ONLY in spacingScale (not declaredScale)')
    fs.rmSync(t, { recursive: true, force: true })
  }

  // Case 3 (base-case regression): 8px in NEITHER source → stays a full error.
  {
    const t = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-declared-scale-downgrade-'))
    fs.mkdirSync(path.join(t, 'components'), { recursive: true })
    fs.mkdirSync(path.join(t, 'src'), { recursive: true })
    fs.writeFileSync(path.join(t, 'components/App.tsx'), `
export function App() {
  return <div className="p-[8px]" />
}
`)
    fs.writeFileSync(path.join(t, 'src/tokens.css'), ':root { --unused: #000000; }\n') // generic-ok: test fixture path, matches DEFAULT_CONFIG.tokenSources's src/**/*.css glob
    const twConfigName = ['tailwind', 'config', 'js'].join('.')
    fs.writeFileSync(path.join(t, twConfigName), 'export default { theme: { extend: {} } }\n')
    await runStart({ yes: true, root: t })
    stripObservedSections(t) // #129: isolate the true "neither source" base case from p-[8px]'s own self-observation
    const { out } = await capture(() => runLint({ root: t, audit: true }))
    expect(/arbitrary-values.*p-\[8px\]/.test(out), '#127 case 3 (base-case regression): p-[8px] stays a full arbitrary-values error when 8px is in neither spacingScale, declaredScale, nor spacingObserved')
    fs.rmSync(t, { recursive: true, force: true })
  }

  // Case 4: 8px in BOTH sources → downgrades, no double-reporting, no crash.
  {
    const t = mk127Project()
    await runStart({ yes: true, root: t })
    stripObservedSections(t) // #129: isolate spacingScale+declaredScale from p-[8px]'s own self-observation
    promoteSpacing(t, 8) // also add 8 to spacingScale — declaredScale already has it from --scale8
    const { out } = await capture(() => runLint({ root: t, audit: true }))
    const matches = out.match(/prefer-token-class.*p-\[8px\]/g) || []
    expect(matches.length === 1, '#127 case 4: p-[8px] downgrades exactly once (no double-reporting) when 8px is in BOTH spacingScale and declaredScale')
    expect(!/arbitrary-values.*p-\[8px\]/.test(out), '#127 case 4: p-[8px] not reported as arbitrary-values when in both sources')
    fs.rmSync(t, { recursive: true, force: true })
  }
}

// ── 5. general "no artifact without behaviour" guard, as a reusable table — for every
// value kind the extractor promotes into the identity, removing it must change at least
// one `dna check` outcome. Each row is independent (fresh project) so future issues can
// append new kinds without disturbing existing rows.
const guardCases = [
  {
    // colors used anywhere in JS/TS are auto-observed straight into `palette:` by `dna
    // start` (review-annotated) — so "promote" here is a no-op (already promoted by
    // start) and "remove" is the reviewer's real "outlier, delete" decision, whatever
    // name `dna start` assigned the auto-generated entry.
    label: 'color (palette hex)',
    className: 'bg-[#123456]',
    promote: () => {},
    remove: (t) => removePaletteEntry(t, 'blue-dark'),
  },
  {
    // #129: promoting into spacingScale is no longer the only source keeping this
    // value alive in the identity — `dna start` already self-observed p-[29px] into
    // spacingObserved, so both sources must be cleared for "remove" to genuinely make
    // 29px absent from the identity.
    label: 'spacing (spacingScale px)',
    className: 'p-[29px]',
    promote: (t) => promoteSpacing(t, 29),
    remove: (t) => { removeSpacingScaleLine(t); removeSpacingObservedByPx(t, 29) },
  },
  {
    label: 'fontSize (type scale px)',
    className: 'text-[23px]',
    promote: (t) => promoteFontSize(t, 'step-23', 23),
    remove: (t) => { removeFontSizeEntry(t, 'step-23'); removeFontSizeObservedByPx(t, 23) },
  },
]
for (const c of guardCases) {
  const t = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-prefer-token-class-guard-'))
  fs.mkdirSync(path.join(t, 'components'), { recursive: true })
  fs.mkdirSync(path.join(t, 'src'), { recursive: true })
  fs.writeFileSync(path.join(t, 'components/Guard.tsx'), `
export function Guard() {
  return <div className="${c.className}">x</div>
}
`)
  fs.writeFileSync(path.join(t, 'src/tokens.css'), ':root { --unused: #000000; }\n') // generic-ok: test fixture path, matches DEFAULT_CONFIG.tokenSources's src/**/*.css glob
  const twConfigName = ['tailwind', 'config', 'js'].join('.')
  fs.writeFileSync(path.join(t, twConfigName), 'export default { theme: { extend: {} } }\n')
  await runStart({ yes: true, root: t })
  c.promote(t)
  const withValue = await capture(() => runLint({ root: t, audit: true }))
  c.remove(t)
  const withoutValue = await capture(() => runLint({ root: t, audit: true }))
  expect(withValue.out !== withoutValue.out, `general guard — ${c.label}: removing a promoted value from the identity changes the \`dna check\` outcome for ${c.className} (artifact has real behaviour)`)
  expect(/prefer-token-class/.test(withValue.out) && !/prefer-token-class/.test(withoutValue.out), `general guard — ${c.label}: specifically, prefer-token-class only fires while the value is present in the identity`)
  fs.rmSync(t, { recursive: true, force: true })
}

// ── 6. Issue #129 — spacingObserved/fontSizeObserved (the review-only JS/TS usage
// candidates #115 added) must ALSO match, bringing spacing/font-size to parity with
// color: color already downgrades the moment a value is merely observed once (dna
// start writes it straight into the unified `palette:` section, no promotion step) —
// spacing/fontSize, by contrast, land in separate `spacingObserved`/`fontSizeObserved`
// sections that prefer-token-class's check, before this issue, never read at all
// (write-only artifact). Five cases matching the issue's fixture table: observed-only
// font-size downgrades, observed-only spacing downgrades, a value PROMOTED into the
// real scale still downgrades (regression on #123/#127 — promotion already worked and
// must keep working), a value in neither section stays a full error (base case,
// unchanged), and removing the observed entry reverts the class to a full error (the
// decision stays live in both directions, matching #123's existing invariant).
{
  function mk129Project() {
    const t = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-observed-parity-'))
    fs.mkdirSync(path.join(t, 'components'), { recursive: true })
    fs.mkdirSync(path.join(t, 'src'), { recursive: true })
    // p-[31px]/text-[33px] — arbitrary bracket classes whose values land ONLY in
    // spacingObserved/fontSizeObserved on the first `dna start` (never promoted).
    // p-[45px]/text-[47px] — present in neither section, ever: base-case controls.
    fs.writeFileSync(path.join(t, 'components/App.tsx'), `
export function App() {
  return <div className="p-[31px] text-[33px] p-[45px] text-[47px]" />
}
`)
    fs.writeFileSync(path.join(t, 'src/tokens.css'), ':root { --unused: #000000; }\n') // generic-ok: test fixture path, matches DEFAULT_CONFIG.tokenSources's src/**/*.css glob
    const twConfigName = ['tailwind', 'config', 'js'].join('.')
    fs.writeFileSync(path.join(t, twConfigName), 'export default { theme: { extend: {} } }\n')
    return t
  }
  function removeSpacingObservedEntry(t, px) {
    const p = readIdyPath(t)
    const idy = fs.readFileSync(p, 'utf8').split('\n').filter((l) => !new RegExp(`spacing-${px}:`).test(l)).join('\n')
    fs.writeFileSync(p, idy)
  }
  function removeFontSizeObservedEntry(t, px) {
    const p = readIdyPath(t)
    const idy = fs.readFileSync(p, 'utf8').split('\n').filter((l) => !new RegExp(`js-fontSize-${px}:`).test(l)).join('\n')
    fs.writeFileSync(p, idy)
  }

  const t = mk129Project()
  await runStart({ yes: true, root: t })
  const idy = fs.readFileSync(readIdyPath(t), 'utf8')
  expect(/spacingObserved:/.test(idy) && /spacing-31/.test(idy), '#129 setup: p-[31px] extracted into scales.spacingObserved (never promoted)')
  expect(/fontSizeObserved:/.test(idy) && /js-fontSize-33/.test(idy), '#129 setup: text-[33px] extracted into scales.fontSizeObserved (never promoted)')
  // The "neither" controls (45px/47px) are ALSO self-observed by `dna start` just by
  // being used in JS/TS (#129's own new behavior) — strip only their entries so they
  // stay genuinely absent from the identity, isolating the true base case from the
  // observed-match cases this section otherwise tests.
  removeSpacingObservedEntry(t, 45)
  removeFontSizeObservedEntry(t, 47)

  // Case 1/2 — observed-only spacing/font-size now downgrade; the neither-section
  // controls stay full errors (base case, unchanged).
  {
    const { out } = await capture(() => runLint({ root: t, audit: true }))
    expect(/prefer-token-class.*p-\[31px\]/.test(out), '#129 case 1: p-[31px] (31px, ONLY in spacingObserved, never promoted) downgrades to prefer-token-class')
    expect(!/arbitrary-values.*p-\[31px\]\b/.test(out), '#129 case 1: p-[31px] no longer reported as arbitrary-values')
    expect(/prefer-token-class.*text-\[33px\]/.test(out), '#129 case 2: text-[33px] (33px, ONLY in fontSizeObserved, never promoted) downgrades to prefer-token-class')
    expect(!/arbitrary-values.*text-\[33px\]\b/.test(out), '#129 case 2: text-[33px] no longer reported as arbitrary-values')
    expect(/arbitrary-values.*p-\[45px\]/.test(out), '#129 base case: p-[45px] (in neither spacingScale/declaredScale/spacingObserved) stays a full error')
    expect(/arbitrary-values.*text-\[47px\]/.test(out), '#129 base case: text-[47px] (in neither type scale/fontSizeObserved) stays a full error')
  }

  // Case 3 — regression: promoting a value into the REAL scales.spacing/scales.type
  // still downgrades, unaffected by the observed-section wiring (#123/#127 behavior
  // must keep working exactly as before).
  {
    promoteSpacing(t, 45)
    promoteFontSize(t, 'step-47', 47)
    const { out } = await capture(() => runLint({ root: t, audit: true }))
    expect(/prefer-token-class.*p-\[45px\]/.test(out), '#129 case 3 (regression): p-[45px] downgrades once promoted into the real spacingScale — #123/#127 promotion path still works')
    expect(/prefer-token-class.*text-\[47px\]/.test(out), '#129 case 3 (regression): text-[47px] downgrades once promoted into the real scales.type — #123/#127 promotion path still works')
  }

  // Case 4 — removing the observed entries reverts the classes to full errors: the
  // decision stays live in both directions, matching #123's existing invariant.
  {
    removeSpacingObservedEntry(t, 31)
    removeFontSizeObservedEntry(t, 33)
    const { out } = await capture(() => runLint({ root: t, audit: true }))
    expect(/arbitrary-values.*p-\[31px\]/.test(out), '#129 case 4: p-[31px] reverts to a full error once removed from spacingObserved — decision is LIVE (removed)')
    expect(/arbitrary-values.*text-\[33px\]/.test(out), '#129 case 4: text-[33px] reverts to a full error once removed from fontSizeObserved — decision is LIVE (removed)')
  }

  fs.rmSync(t, { recursive: true, force: true })
}

console.log(failures ? `\n✗ prefer-token-class downgrade — ${failures} failure(s).` : '\n✓ prefer-token-class downgrade — color/spacing/fontSize class-literals matching the identity downgrade to warn and name the real token, non-matching values stay full errors, and the decision is genuinely live in both directions (verified via a reusable per-kind guard table), including spacing/fontSize values that are merely observed (never promoted) — parity with color (#129).')
process.exit(failures ? 1 : 0)
