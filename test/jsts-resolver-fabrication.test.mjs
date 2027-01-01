#!/usr/bin/env node
/**
 * Issue #113 — the issue asks to VERIFY (not assume) whether `core/resolvers.mjs`'s
 * JS/TS resolver has the same fabrication class the CSS observed-colour scanner had:
 * a hex value inside a code comment, inside a non-className string literal (an API
 * constant, a mock payload, an analytics id), or inside a template literal incorrectly
 * entering the palette.
 *
 * Finding: the JS/TS resolver is already safe against all three vectors, by
 * construction rather than by a fabrication-specific guard —
 *   - Comments are lexical trivia in the TypeScript AST, never visited by
 *     `node.forEachChild()`, so `resolveJsTs`'s `visit()`/`strings()` walk structurally
 *     never sees them (same reason `walkDecls` never sees CSS comments).
 *   - `EMBEDDED_COLOR_RE` (via `classifyStyleValue`) only ever runs against a
 *     `PropertyAssignment` node whose key is a recognized `STYLE_PROP` name (e.g.
 *     `backgroundColor`) AND whose value is a plain `StringLiteral`/`NumericLiteral` —
 *     `ts.isPropertyAssignment(...) && key in STYLE_PROP && (ts.isStringLiteral(...) ||
 *     ts.isNumericLiteral(...))`. An arbitrary `const` assignment, object property with
 *     a non-style key, or any non-object-literal string is never visited by that branch,
 *     so it can never contribute a color IR item.
 *   - Template literals fail `ts.isStringLiteral()` (they're a different node kind), so
 *     a hex value inside a template literal used as a style-object property value is
 *     never classified either — under-extraction, not fabrication, and out of scope.
 * This test exercises those three vectors directly against the real resolver rather
 * than asserting the reasoning is correct.
 */
import { resolverFor } from '../core/resolvers.mjs'
import { loadDefaultTypescript } from '../core/ts-capability.mjs'
// #330 — the readers this file calls directly (outside a command) use the typescript found from here
await loadDefaultTypescript()

let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
console.log('\njsts-resolver-fabrication (issue #113) — comments/non-style string literals/template literals never fabricate JS/TS color IR items')

const model = { colorTokens: new Set(), varDefs: new Set() }
const cfg = { resolvers: 'auto' }
const resolver = resolverFor('Component.tsx', cfg)

if (!resolver) {
  console.log('  (skipped — no `typescript` peer installed in this environment; jsts resolver unavailable)')
} else {
  // ── 1. Hex value inside a code comment ────────────────────────────────────────────
  {
    const src = `// legacy brand color was #ff0000\nexport const Thing = () => <div className="bg-white" />\n`
    const items = resolver.resolve('Comment.tsx', src, model)
    expect(!items.some((it) => it.kind === 'color' && it.hex === '#ff0000'), '[comment] hex inside a line comment never becomes a color IR item')
  }
  // ── 2. Hex value inside a non-className string literal (API constant / mock payload) ──
  {
    const src = [
      `export const API_TOKEN = "key-#a1b2c3-legacy"`,
      `export const mockPayload = { id: "#feedbe", label: "#abcdef analytics id" }`,
      `export function Widget() { return <div className="bg-white" /> }`,
    ].join('\n')
    const items = resolver.resolve('Constants.tsx', src, model)
    expect(!items.some((it) => it.kind === 'color' && /a1b2c3|feedbe|abcdef/i.test(it.hex || '')), '[non-className-string] hex inside a non-style-object string literal never becomes a color IR item')
  }
  // ── 3. Hex value inside a template literal ────────────────────────────────────────
  {
    const src = [
      'const style = { backgroundColor: `#112233` }',
      'export function Widget() { return <div style={style} /> }',
    ].join('\n')
    const items = resolver.resolve('Template.tsx', src, model)
    expect(!items.some((it) => it.kind === 'color' && it.hex === '#112233'), '[template-literal] hex inside a template literal style value never becomes a color IR item')
  }
  // ── 4. Control: the same hex value AS a real style-object property IS extracted ────
  {
    const src = [
      'const style = { backgroundColor: "#112233" }',
      'export function Widget() { return <div style={style} /> }',
    ].join('\n')
    const items = resolver.resolve('Real.tsx', src, model)
    expect(items.some((it) => it.kind === 'color' && it.hex === '#112233'), '[control] a genuine style-object color literal IS still extracted (the fix does not over-suppress)')
  }
}

console.log(failures ? `\n✗ jsts-resolver-fabrication: ${failures} failure(s)\n` : '\n✓ jsts-resolver-fabrication: all checks passed\n')
process.exit(failures ? 1 : 0)
