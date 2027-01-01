#!/usr/bin/env node
/**
 * Issue #111 — the "fabrication" class, confirmed inverse of the omission class
 * #89/#98/#105/#107/#109 fixed: a parser's error-recovery output or a greedy regex's
 * malformed match getting written into an artifact and presented as real, verified data.
 *
 * Bug 1 (core/start.mjs): the old token-declaration regex (`[^;]+;`) required a
 * terminating `;` on the value. CSS allows omitting the semicolon on the last declaration
 * in a block — when that happened, the regex read past the closing `}` into whatever text
 * followed, all the way to the next real `;` anywhere later in the file, corrupting the
 * extracted value. Fixed by parsing with postcss (real block-boundary awareness) instead,
 * plus a color-form validation gate before a value enters `palette`.
 *
 * Bug 2 (core/inventory.mjs): `scanFile` called `ts.createSourceFile()` with no
 * diagnostics check — TS's parser is error-tolerant by design, so a broken `.tsx` never
 * threw and its degraded-but-still-parseable AST got harvested as a real component. Fixed
 * by checking `sf.parseDiagnostics` (same signal #105 established for `resolveJsTs`) plus
 * a reserved-word prop-name check as a second, independent signal.
 *
 * Fixtures required by the issue:
 *   1. Compact-but-valid CSS (no trailing semicolon) → extracted value is exactly correct
 *   2. A real minified CSS file, multiple declarations, no whitespace/trailing semicolons
 *      → all tokens extracted correctly, none corrupted
 *   3. An unparseable component file in an inventory.dirs entry → absent from output,
 *      reported as skipped
 *   4. A palette value that fails the color-form check → never written to identity.yaml
 *   5. A component with a reserved-word prop name → treated as a parse failure
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { computeIdentity } from '../core/start.mjs'
import { runInventory } from '../core/inventory.mjs'

let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
console.log('\nfabrication-class (issue #111) — corrupted CSS values and fabricated inventory entries are never written as real data')

function mktmp(name) { return fs.mkdtempSync(path.join(os.tmpdir(), `dna-fab-${name}-`)) }

// ── 1. Compact-but-valid CSS, no trailing semicolon on the last declaration ──────────────
{
  const tmp = mktmp('compact')
  fs.mkdirSync(path.join(tmp, 'styles'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'styles', 'app.css'), ':root{--x:#abc}\n.y{color:#abc}\n')
  const r = await computeIdentity({ root: tmp })
  expect(r.status === 'draft', `[compact] draft produced (got ${r.status})`)
  const entry = r.structured.palette.find((p) => p.name === 'x')
  expect(entry?.value === '#abc', `[compact] --x extracts exactly "#abc" (got ${JSON.stringify(entry?.value)})`)
  expect(!/#abc}/.test(r.identityContent), '[compact] no corrupted value crossing the closing brace')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── 1b. The EXACT corrupted-string repro from the issue ──────────────────────────────────
{
  const tmp = mktmp('issue-repro')
  fs.mkdirSync(path.join(tmp, 'styles'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'styles', 'app.css'), ':root{--brand:#2E7D32}\n.a{color:#2E7D32;padding:16px}\n')
  const r = await computeIdentity({ root: tmp })
  const entry = r.structured.palette.find((p) => p.name === 'brand')
  expect(entry?.value === '#2E7D32', `[issue-repro] --brand extracts exactly "#2E7D32", not corrupted (got ${JSON.stringify(entry?.value)})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── 2. Real minified CSS, multiple declarations, no whitespace, no trailing semicolons ──
{
  const tmp = mktmp('minified')
  fs.mkdirSync(path.join(tmp, 'styles'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'styles', 'app.css'), ':root{--primary:#ff0000;--secondary:#00ff00;--tertiary:#0000ff}.a{color:#ff0000}.b{padding:16px}')
  const r = await computeIdentity({ root: tmp })
  const byName = Object.fromEntries(r.structured.palette.map((p) => [p.name, p.value]))
  expect(byName.primary === '#ff0000', `[minified] --primary correct (got ${JSON.stringify(byName.primary)})`)
  expect(byName.secondary === '#00ff00', `[minified] --secondary correct (got ${JSON.stringify(byName.secondary)})`)
  expect(byName.tertiary === '#0000ff', `[minified] --tertiary correct (got ${JSON.stringify(byName.tertiary)})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── 3. Unparseable component file in an inventory.dirs entry → absent, reported skipped ──
{
  const tmp = mktmp('unparseable')
  fs.mkdirSync(path.join(tmp, 'components'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'components', 'Broken.tsx'), `export function Broken({ title }) {\n  const x = ;\n  return <div>{title}</div>\n}\n`)
  fs.writeFileSync(path.join(tmp, 'components', 'Good.tsx'), `/** A good component. */\nexport function Good({ label }) { return <button>{label}</button> }\n`)
  fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), JSON.stringify({ includePaths: ['components'], inventory: { dirs: ['components'] } }))
  const r = await runInventory({ root: tmp })
  expect(r.count === 1, `[unparseable] only the real component is published (got ${r.count})`)
  expect(!r.components.some((c) => c.name === 'Broken'), '[unparseable] the broken file never contributes a fabricated entry')
  expect(r.components.some((c) => c.name === 'Good'), '[unparseable] the real component is still published')
  expect(r.skipped?.count === 1, `[unparseable] skipped.count === 1 (got ${JSON.stringify(r.skipped)})`)
  expect(r.skipped?.files?.[0]?.file === 'components/Broken.tsx', '[unparseable] skip names the specific file')
  expect(r.skipped?.files?.[0]?.reason === 'parse-error', `[unparseable] reason is parse-error (got ${r.skipped?.files?.[0]?.reason})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── 4. A palette value that fails the color-form check → never written to identity.yaml ──
// Issue #124 changed the outcome for `--radius:8px` specifically: a non-color value that
// IS a well-formed length is no longer a fabrication risk to route around — it's real
// declaration-origin data with its own correctly-typed home (scales.declaredScale), not
// a discarded/mislabeled color-rejection. This fixture now uses a genuinely
// unclassifiable value (`--font: "Inter"`, neither a color nor a length) to keep
// exercising the original #111 invariant: a value that fails BOTH checks never enters
// palette and is never silently dropped.
{
  const tmp = mktmp('badcolor')
  fs.mkdirSync(path.join(tmp, 'styles'), { recursive: true })
  // A custom property whose value is not a recognized color form at all (constructed
  // directly, since the postcss migration makes the original corrupted-string repro
  // otherwise unreachable) alongside a genuinely valid one.
  fs.writeFileSync(path.join(tmp, 'styles', 'app.css'), ':root{--brand:#2E7D32;--font:"Inter"}\n.a{color:#2E7D32}\n')
  const r = await computeIdentity({ root: tmp })
  expect(r.structured.palette.some((p) => p.name === 'brand'), '[badcolor] the valid color entry is still written')
  expect(!r.structured.palette.some((p) => p.name === 'font'), '[badcolor] the non-color, non-length value never enters palette')
  expect(!r.structured.declaredScale.some((s) => s.name === 'font'), '[badcolor] the non-color, non-length value never enters declaredScale either')
  expect(!/"Inter"/.test(r.identityContent), '[badcolor] identity.yaml text never mentions the invalid palette candidate value')
  expect(r.skipped?.byReason?.['unclassified-value'] === 1, `[badcolor] reported via the unclassified-value skip reason (got ${JSON.stringify(r.skipped)})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── 4b. A palette value that fails the color-form check but IS a valid length (issue
// #124) → captured into scales.declaredScale, never discarded and never miscategorized
// as a color. ──
{
  const tmp = mktmp('badcolor-length')
  fs.mkdirSync(path.join(tmp, 'styles'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'styles', 'app.css'), ':root{--brand:#2E7D32;--radius:8px}\n.a{color:#2E7D32}\n')
  const r = await computeIdentity({ root: tmp })
  expect(r.structured.palette.some((p) => p.name === 'brand'), '[badcolor-length] the valid color entry is still written')
  expect(!r.structured.palette.some((p) => p.name === 'radius'), '[badcolor-length] the length value never enters palette')
  const entry = r.structured.declaredScale.find((s) => s.name === 'radius')
  expect(!!entry, '[badcolor-length] the length value IS captured into declaredScale')
  expect(entry?.px === 8, `[badcolor-length] declaredScale entry carries the parsed px value (got ${entry?.px})`)
  expect(!r.skipped, `[badcolor-length] no skip at all — a valid length is never reported as invalid-color-value (got ${JSON.stringify(r.skipped)})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── 5. A component with a reserved-word prop name → treated as a parse failure ───────────
{
  const tmp = mktmp('reserved')
  fs.mkdirSync(path.join(tmp, 'components'), { recursive: true })
  // Genuinely valid TypeScript syntax (so parseDiagnostics alone won't catch it) whose
  // destructured parameter happens to use a reserved word — the second, independent
  // fabrication signal.
  fs.writeFileSync(path.join(tmp, 'components', 'Weird.tsx'), `export function Weird({ return: r }) { return <div>{r}</div> }\n`)
  fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), JSON.stringify({ includePaths: ['components'], inventory: { dirs: ['components'] } }))
  const r = await runInventory({ root: tmp })
  expect(r.count === 0, `[reserved] the degenerate component is not published (got ${r.count})`)
  expect(r.skipped?.count === 1, `[reserved] reported as skipped (got ${JSON.stringify(r.skipped)})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── 6. Issue #200 (item 2) — an unterminated declaration's file is a `parse-error` skip,
//    and produces NO self-referential `var(--name)` placeholder in the palette. A
//    sibling property declared in a DIFFERENT, valid file is unaffected. ──────────────
{
  const tmp = mktmp('unterminated')
  fs.mkdirSync(path.join(tmp, 'styles'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'styles', 'good.css'), ':root { --ok: #fff; }\n.x { color: var(--ok); }\n')
  fs.writeFileSync(path.join(tmp, 'styles', 'bad.css'), ':root { --bad: #12\n')
  const r = await computeIdentity({ root: tmp })
  expect(!r.structured.palette.some((p) => p.name === 'bad'), `[unterminated] the unterminated property gets NO palette entry (got ${JSON.stringify(r.structured.palette.map((p) => p.name))})`)
  expect(r.structured.palette.some((p) => p.name === 'ok'), '[unterminated] a sibling property in a different, valid file is unaffected')
  expect(!r.identityContent.includes('var(--bad)'), '[unterminated] no self-referential var(--bad) placeholder is ever written')
  expect(r.skipped?.files?.some((s) => s.reason === 'parse-error' && s.file === 'styles/bad.css'), `[unterminated] the broken file is reported as a parse-error skip (got ${JSON.stringify(r.skipped)})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

console.log(failures ? `\n✗ fabrication-class: ${failures} failure(s)\n` : '\n✓ fabrication-class: all checks passed\n')
process.exit(failures ? 1 : 0)
