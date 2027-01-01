#!/usr/bin/env node
/**
 * Issue #606 (from the #599 review) — `fontStack` (core/fonts.mjs) in linear time. It reads every
 * `font-family` value, and two patterns under it were quadratic: the comment strip's
 * `"(?:\\.|[^"\\])*"` / `url\([^)]*\)` alternatives re-scanned the rest of the value from every
 * unclosed quote and `url(` (`"\` × 30k took 2.5 s), and `\s*!\s*important$` re-scanned a long
 * whitespace run from each of its positions (60k spaces: 4.5 s). Both are one-pass scans now.
 *
 *   [hostile]  each hostile 60k-character value reads in well under a second, all of them together too
 *   [same]     the new readings give exactly what the old patterns gave: a table of edge cases and a
 *              seeded fuzz over the characters that matter (quotes, backslashes, line terminators,
 *              `url(` in any case, comment marks), for stripCssComments (keepLength and remove) and
 *              withoutImportant; and fontStack's own results on the edge forms
 */
import { fontStack, fontShorthandFamily, withoutImportant } from '../core/fonts.mjs'
import { stripCssComments } from '../core/color-forms.mjs'

let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
const J = (v) => JSON.stringify(v)
console.log('\nfont-stack-hostile (issue #606) — fontStack reads hostile values in linear time, with the same output')

// ── hostile ─────────────────────────────────────────────────────────────────────────────────
const N = 60000
const hostile = {
  'a double quote and backslash run (`"\\` × 30k)': '"\\'.repeat(N / 2),
  'a single quote and backslash run': "'\\".repeat(N / 2),
  'a quote run': '"'.repeat(N),
  'unclosed url( × 15k': 'url('.repeat(N / 4),
  'unclosed URL( × 15k': 'URL('.repeat(N / 4),
  'unclosed /* × 30k': '/*'.repeat(N / 2),
  'a 60k whitespace run before the end': `a${' '.repeat(N)}b`,
  'a 60k whitespace run before a "!" that is not !important': `a${' '.repeat(N)}!x`,
  'quotes, comments, url( and escapes mixed': '"/*url(\\\''.repeat(N / 10),
  'a backslash run': '\\'.repeat(N),
}
let total = 0
for (const [what, v] of Object.entries(hostile)) {
  const t0 = performance.now()
  fontStack(v); fontShorthandFamily(v)
  const ms = performance.now() - t0
  total += ms
  expect(ms < 250, `[hostile] ${what}: ${ms.toFixed(1)} ms`)
}
expect(total < 1000, `[hostile] all ${Object.keys(hostile).length} values together: ${total.toFixed(1)} ms (well under a second)`)

// ── same ────────────────────────────────────────────────────────────────────────────────────
// the readings before #606, kept here as the reference
const oldStrip = (t, remove) => t.replace(/("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|url\([^)]*\))|\/\*[\s\S]*?\*\//gi, (m, keep) => keep ?? (remove ? '' : ' '.repeat(m.length)))
const oldImportant = (s) => s.replace(/\s*!\s*important$/i, '')
const edges = [
  '', 'a', '"a"', '"a', '"a\\"b"', '"a\\\nb"', '"a\\', "'it\\'s'", '"x" /*c*/ "y"', '/*', '/**/', '/* a */ b /* c', 'url(', 'url()', 'URL(a/*.png)', 'uRl(x) /*y*/',
  'url("a/*.png") #f00 url("b/*/c.png")', '"/* x" /*c*/ \'*/\' a', 'a /* don\'t */ b "x"', '"\\"/*', '"a\u2028b"', '"a\\\u2028b"', '"a\\\rb" /**/', "'\\'' /**/ x", 'url(a"b)c"/**/', 'ſurl(x)/**/',
]
let bad = []
for (const e of edges) for (const remove of [false, true]) {
  const want = oldStrip(e, remove), got = stripCssComments(e, remove ? { remove: true } : { keepLength: true })
  if (want !== got) bad.push(J({ e, remove, want, got }))
}
expect(!bad.length, `[same] stripCssComments: ${edges.length} edge cases read as before${bad.length ? ` (${bad.slice(0, 3).join('; ')})` : ''}`)
const A = ['"', "'", '\\', '\n', '\r', '\u2028', 'u', 'r', 'l', 'U', 'R', 'L', '(', ')', '/', '*', 'a', ' ', 'url(', 'URL(', '/*', '*/']
let seed = 606
const rnd = (n) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n }
bad = []
const CASES = 20000
for (let k = 0; k < CASES; k++) {
  let s = ''
  for (let j = rnd(24); j > 0; j--) s += A[rnd(A.length)]
  for (const remove of [false, true]) if (oldStrip(s, remove) !== stripCssComments(s, remove ? { remove: true } : { keepLength: true })) bad.push(J({ s, remove }))
}
expect(!bad.length, `[same] stripCssComments: ${CASES} seeded random values read as before${bad.length ? ` (${bad.slice(0, 3).join('; ')})` : ''}`)
const IA = ['!', ' ', '\t', '\n', '\u00a0', '\ufeff', 'important', 'IMPORTANT', 'Important', 'i', 'mportant', 'x']
bad = []
for (let k = 0; k < CASES; k++) {
  let s = ''
  for (let j = rnd(7); j > 0; j--) s += IA[rnd(IA.length)]
  if (oldImportant(s) !== withoutImportant(s)) bad.push(J(s))
}
for (const s of ['!important', 'a !important', 'a!IMPORTANT', 'a ! important', 'a  !  Important', 'important', 'a important', 'a !importantx', '!', 'a\u00a0!\ufeffimportant']) if (oldImportant(s) !== withoutImportant(s)) bad.push(J(s))
expect(!bad.length, `[same] withoutImportant: what \`/\\s*!\\s*important$/i\` removed, and nothing else${bad.length ? ` (${bad.slice(0, 3).join('; ')})` : ''}`)
expect(J(fontStack('"Alpha, Sans", Beta  Mono, serif !important')) === J({ items: [{ type: 'family', name: 'Alpha, Sans' }, { type: 'family', name: 'Beta Mono' }, { type: 'generic', name: 'serif' }], known: true })
  && J(fontStack('Alpha/**/Sans, "x/*y*/z"')) === J({ items: [{ type: 'family', name: 'Alpha Sans' }, { type: 'family', name: 'x/*y*/z' }], known: true })
  && fontStack('"Alpha') === null && fontStack('Alpha, ') === null
  && fontShorthandFamily('italic 12px/1.5 "Alpha", serif !important') === '"Alpha", serif', '[same] fontStack and fontShorthandFamily on the edge forms: quotes, comments, !important')

console.log(failures ? `\n✗ font-stack-hostile: ${failures} check(s) failed\n` : '\n✓ font-stack-hostile: all checks passed\n')
process.exit(failures ? 1 : 0)
