#!/usr/bin/env node
/**
 * Issue #130 — ghost-tokens fabricated "unused custom property" warnings for
 * OBSERVED-ONLY identity palette entries: a synthesized display name (e.g.
 * "blue-dark") that `dna start` invents for a hex value seen in usage but never
 * declared anywhere as a real `--name: value` CSS custom property. Because
 * nothing in the codebase could ever reference a name that was never declared
 * via `var(--name)`, ghost-tokens always flagged it — directly contradicting
 * prefer-token-class (#123/#127/#129), which recommends the SAME entry as the
 * correct token to use, in the SAME `dna check` run.
 *
 * Root cause (core/model.mjs, identity-palette loop, ~line 138): every identity
 * palette entry — declared AND observed alike — was unconditionally added to
 * `model.varDefs`, the set ghost-tokens treats as "real custom properties that
 * could be referenced via var(--name)". Fix: `varDefs` is no longer populated
 * from `cfg.identity.palette` at all. Declared entries don't need it added there
 * either — they're already collected directly from `tokenSources` CSS by the
 * base scan in buildModel() (the exact same source `dna start` itself scans to
 * decide what counts as "declared" in the first place). `colorTokens` keeps
 * getting every identity entry (declared + observed) — that set has a
 * DIFFERENT, legitimately broader contract (resolvers.mjs: recognizing a
 * literal Tailwind class like `bg-blue-dark` as a token reference), which this
 * fix does not touch.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runStart, runLint } from '../core/index.mjs'
import { setEngine } from '../core/engine.mjs'
// #694: learned is the default engine now; this test is about the old engine's behaviour, so it pins it
setEngine('old')

function mk(name, files) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), `dna-ghost-fab-${name}-`))
  for (const [f, c] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(d, f)), { recursive: true })
    fs.writeFileSync(path.join(d, f), c)
  }
  return d
}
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
const TOKENS_CSS = 'src/tokens.css' // generic-ok: test fixture path, matches DEFAULT_CONFIG.tokenSources's src/**/*.css glob

/**
 * Reusable, generalizable invariant: no single `dna check --audit` run may ever
 * emit both a `prefer-token-class` recommendation AND a `ghost-tokens` warning
 * naming the same identity entry — one rule saying "use this token" and another
 * saying "this token is unused, delete it" in the same pass is a structural
 * contradiction regardless of which entry or fixture triggers it. Any future
 * fixture can import and reuse this assertion rather than hand-rolling a new
 * regex pair.
 */
export function assertNoPreferTokenClassGhostTokensContradiction(auditOut, label = '') {
  const preferred = new Set([...auditOut.matchAll(/prefer-token-class.*?["'“]([a-z][\w-]*)["'”]/gi)].map((m) => m[1]))
  const ghosted = new Set([...auditOut.matchAll(/ghost-tokens\s+--([a-z][\w-]*)/gi)].map((m) => m[1]))
  const overlap = [...preferred].filter((n) => ghosted.has(n))
  expect(overlap.length === 0, `${label ? label + ': ' : ''}no entry is both prefer-token-class-recommended and ghost-tokens-flagged in the same run (overlap: ${JSON.stringify(overlap)})`)
  return overlap
}

console.log('\nghost-tokens-observed-fabrication (issue #130) — observed-only palette entries never fabricate ghost-tokens warnings, and never contradict prefer-token-class in the same run')

// ── 1. The exact repro from the issue: JS/TS-only project, zero CSS ──────────
{
  const tmp = mk('jsts-only', {
    'components/Card.tsx': `
export function Card() {
  return <div className="bg-[#0F172A] text-[15px] p-2.5">Card</div>
}
`,
  })
  await capture(() => runStart({ yes: true, root: tmp }))
  const idy = fs.readFileSync(path.join(tmp, '.dna/identity.yaml'), 'utf8')
  expect(/declared nowhere/.test(idy), '[jsts-only] setup: an observed-only entry was written (declared nowhere)')
  const { out } = await capture(() => runLint({ root: tmp, audit: true }))
  expect(!/ghost-tokens/.test(out), `[jsts-only] zero ghost-tokens findings for a project with zero CSS (nothing genuinely declared) — got: ${out.match(/ghost-tokens.*$/m) || 'none'}`)
  expect(/prefer-token-class/.test(out), '[jsts-only] prefer-token-class still fires, recommending the observed entry')
  assertNoPreferTokenClassGhostTokensContradiction(out, '[jsts-only]')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── 2. Regression: a genuinely declared-and-unused token is still flagged ────
{
  const tmp = mk('declared-unused', {
    [TOKENS_CSS]: `:root {
  --brand: #0f172a;
  --unused-accent: #ff6600;
}
`,
    'components/Card.tsx': `
export function Card() {
  return <div style={{ color: 'var(--brand)' }}>Card</div>
}
`,
  })
  await capture(() => runStart({ yes: true, root: tmp }))
  const { out } = await capture(() => runLint({ root: tmp, audit: true }))
  expect(/ghost-tokens\s+--unused-accent/.test(out), `[declared-unused] a real declared-but-unused custom property is STILL flagged (no over-correction) — got: ${out}`)
  expect(!/ghost-tokens\s+--brand\b/.test(out), `[declared-unused] the declared-and-used (via var()) token is not flagged — got: ${out}`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── 3. Regression: declared-and-used-only-via-alias is still NOT flagged ─────
{
  const tmp = mk('alias-consumption', {
    [TOKENS_CSS]: `:root {
  --green-700: #2e7d32;
  --text-primary: var(--green-700);
}
`,
    'components/Card.tsx': `
export function Card() {
  return <div style={{ color: 'var(--text-primary)' }}>Card</div>
}
`,
  })
  await capture(() => runStart({ yes: true, root: tmp }))
  const { out } = await capture(() => runLint({ root: tmp, audit: true }))
  expect(!/ghost-tokens\s+--green-700/.test(out), `[alias-consumption] a primitive consumed only via another token's definition is NOT flagged — got: ${out}`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── 4. Promotion transition: observed entry promoted to a real declared token ─
{
  const tmp = mk('promotion', {
    'components/Card.tsx': `
export function Card() {
  return <div className="bg-[#0F172A]">Card</div>
}
`,
  })
  await capture(() => runStart({ yes: true, root: tmp }))
  const before = await capture(() => runLint({ root: tmp, audit: true }))
  expect(!/ghost-tokens/.test(before.out), '[promotion] before: observed-only entry produces zero ghost-tokens findings')
  expect(/prefer-token-class/.test(before.out), '[promotion] before: prefer-token-class recommends the observed entry')

  // User promotes: adds a real custom property AND switches usage to reference it.
  fs.mkdirSync(path.join(tmp, 'src'), { recursive: true })
  fs.writeFileSync(path.join(tmp, TOKENS_CSS), `:root {\n  --blue-dark: #0f172a;\n}\n`)
  fs.writeFileSync(path.join(tmp, 'components/Card.tsx'), `
export function Card() {
  return <div className="bg-blue-dark">Card</div>
}
`)
  await capture(() => runStart({ yes: true, root: tmp }))
  const after = await capture(() => runLint({ root: tmp, audit: true }))
  expect(!/ghost-tokens\s+--blue-dark/.test(after.out), `[promotion] after: genuinely declared-and-used token stays un-flagged — got: ${after.out}`)
  assertNoPreferTokenClassGhostTokensContradiction(after.out, '[promotion] after')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── 5. Mutual-exclusion across a realistic MIXED fixture: some declared, some
// observed, some genuinely unused, all in one project/run ────────────────────
{
  const tmp = mk('mixed', {
    [TOKENS_CSS]: `:root {
  --brand: #0f172a;      /* declared + used */
  --stale-accent: #ff6600; /* declared, genuinely unused */
}
`,
    'components/Card.tsx': `
export function Card() {
  return (
    <div className="bg-[#22C55E] text-[15px]" style={{ color: 'var(--brand)' }}>
      Card
    </div>
  )
}
`,
  })
  await capture(() => runStart({ yes: true, root: tmp }))
  const { out } = await capture(() => runLint({ root: tmp, audit: true }))
  expect(/ghost-tokens\s+--stale-accent/.test(out), `[mixed] the genuinely unused declared token is still flagged — got: ${out}`)
  expect(!/ghost-tokens\s+--brand\b/.test(out), `[mixed] the declared-and-used (via var()) token is not flagged — got: ${out}`)
  expect(/prefer-token-class/.test(out), '[mixed] prefer-token-class fires for the observed #22C55E entry')
  const overlap = assertNoPreferTokenClassGhostTokensContradiction(out, '[mixed]')
  expect(!overlap.includes('stale-accent'.replace(/^--/, '')), '[mixed] the flagged ghost is not also a prefer-token-class target (sanity: they are legitimately different entries)')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── 6. Issue #153: a colour token referenced ONLY via hsl(var(--x)) in a
// Tailwind-config STRING is a genuine reference, never a ghost. This is the
// shadcn/ui composition pattern (`colors: { brand: "hsl(var(--brand))" }`) that
// #151 made a first-class recognized colour. An old, undocumented `(?<!hsl\()`
// lookbehind in the config-usage check (core/lint.mjs) excluded exactly this
// form, so the token was falsely flagged as dead even though a live composition
// consumes it. Removing the lookbehind makes any `var(--x)` — hsl-wrapped or
// not — count as the reference it genuinely is. ─────────────────────────────
{
  const tmp = mk('config-hsl-var', {
    [TOKENS_CSS]: `:root {\n  --stringy: 280 60% 40%;\n}\n`,
    'tailwind.config.js': `module.exports = { theme: { colors: { brand: "hsl(var(--stringy))" } } }\n`, // generic-ok: test fixture, matches DEFAULT tokenSources tailwind.config.*
  })
  await capture(() => runStart({ yes: true, root: tmp }))
  const { out } = await capture(() => runLint({ root: tmp, audit: true }))
  expect(!/ghost-tokens\s+--stringy\b/.test(out), `[config-hsl-var] a token consumed only via hsl(var(--x)) in a Tailwind-config string is NOT flagged as a ghost — got: ${out.match(/ghost-tokens.*$/m) || 'none'}`)
  assertNoPreferTokenClassGhostTokensContradiction(out, '[config-hsl-var]')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── 7. Issue #153: hsl(var(--x)) in a real CSS declaration counts as a
// reference (not flagged), a plain var(--x) keeps working, and a genuinely
// unused declared property in the SAME run is still flagged — the fix must not
// silence real ghosts. ───────────────────────────────────────────────────────
{
  const tmp = mk('css-hsl-var', {
    [TOKENS_CSS]: `:root {\n  --css-hsl: 200 50% 40%;\n  --plainref: #0f172a;\n  --genuine-ghost: #ff6600;\n}\n.box { background: hsl(var(--css-hsl)); color: var(--plainref); }\n`,
  })
  await capture(() => runStart({ yes: true, root: tmp }))
  const { out } = await capture(() => runLint({ root: tmp, audit: true }))
  expect(!/ghost-tokens\s+--css-hsl\b/.test(out), `[css-hsl-var] a token consumed only via hsl(var(--x)) in a CSS declaration is NOT flagged — got: ${out.match(/ghost-tokens.*$/m) || 'none'}`)
  expect(!/ghost-tokens\s+--plainref\b/.test(out), `[css-hsl-var] a token consumed via a plain var(--x) stays un-flagged (pre-existing case keeps working) — got: ${out.match(/ghost-tokens.*$/m) || 'none'}`)
  expect(/ghost-tokens\s+--genuine-ghost\b/.test(out), `[css-hsl-var] a genuinely-unused declared property (referenced in NO form) is STILL flagged — got: ${out}`)
  assertNoPreferTokenClassGhostTokensContradiction(out, '[css-hsl-var]')
  fs.rmSync(tmp, { recursive: true, force: true })
}

console.log(failures ? `\n✗ ghost-tokens-observed-fabrication: ${failures} failure(s)\n` : '\n✓ ghost-tokens-observed-fabrication: all checks passed\n')
process.exit(failures ? 1 : 0)
