#!/usr/bin/env node
/**
 * Issue #263 — `dna start`'s "declared with more than one value" block (#262):
 *
 *   - it is CAPPED like the identity diff's lists: the first 8 rows, then how many more.
 *     A themed project redefines most of its palette under one selector; 22 rows of
 *     ordinary source pushed everything else off the screen. The header still gives the
 *     full count and `redefinedTokens` (the run's result, the `dna_start_preview` draft)
 *     still holds every row;
 *   - two declarations that differ only in SPELLING are not two values: `var(--x)` /
 *     `var( --x )`, `red` / `RED`. Nothing dna's own normalisation does not already treat
 *     as equal is claimed: `rgb(255, 0, 0)` and `#ff0000` stay two values.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runStart, computeIdentity } from '../core/index.mjs'
import { declaredValuesEquivalent, valuesRenderEquivalent } from '../core/identity.mjs'
import { colorKey } from '../core/model.mjs'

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
console.log('\nredefined-tokens-report (issue #263) — the block is capped; a re-spelling is not a redefinition')

function project(name, tokens) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `dna-redefined-${name}-`))
  fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), JSON.stringify({ includePaths: ['components'], tokenSources: ['styles/*.css'] }))
  fs.mkdirSync(path.join(tmp, 'styles'))
  fs.mkdirSync(path.join(tmp, 'components'))
  fs.writeFileSync(path.join(tmp, 'styles/tokens.css'), tokens)
  fs.writeFileSync(path.join(tmp, 'components/a.css'), '.a { color: var(--c01); }\n')
  return tmp
}
const pad = (i) => String(i).padStart(2, '0')
const themed = (n) => [
  `:root { ${Array.from({ length: n }, (_, i) => `--c${pad(i + 1)}: #${pad(i + 1)}0000;`).join(' ')} }`,
  `.alt { ${Array.from({ length: n }, (_, i) => `--c${pad(i + 1)}: #${pad(i + 1)}ffff;`).join(' ')} }`,
  '',
].join('\n')
const rowsOf = (out) => out.split('\n').filter((l) => /^ {6}--[^:]+: reads /.test(l))
const moreOf = (out) => out.split('\n').find((l) => /^ {6}… and \d+ more/.test(l)) ?? null

// ── the cap ──
{
  const tmp = project('themed', themed(22))
  const { out, ret } = await capture(() => runStart({ root: tmp }))
  const rows = rowsOf(out)
  expect(/⚠ 22 custom properties are declared with more than one value/.test(out), '[cap] the header states the full count')
  expect(rows.length === 8, `[cap] 8 rows are printed, not 22 (got ${rows.length})`)
  expect(rows[0].startsWith('      --c01: reads "#01ffff" in .alt (styles/tokens.css:2) — 1 other value: "#010000" in :root (styles/tokens.css:1)') && rows[7].includes('--c08:'), '[cap] they are the first eight by name, each in full')
  const more = moreOf(out)
  expect(more != null && /… and 14 more/.test(more) && /redefinedTokens/.test(more), `[cap] then one line says how many more and where the full list is (got ${JSON.stringify(more)})`)
  expect(out.indexOf(more) > out.indexOf(rows[7]), '[cap] the "more" line follows the rows')
  expect(ret.redefinedTokens?.length === 22, `[cap] the run's result keeps all 22 (got ${ret.redefinedTokens?.length})`)
  const draft = await computeIdentity({ root: tmp, force: true })
  expect(draft.structured.redefinedTokens?.length === 22 && draft.structured.redefinedTokens[21].name === 'c22', '[cap] structured.redefinedTokens keeps all 22')
  expect(/22 custom properties declared with more than one value \(the last is read\)/.test(draft.summaryLine), '[cap] the summary line still counts all 22')
  fs.rmSync(tmp, { recursive: true, force: true })
}
for (const n of [8, 9, 1]) {
  const tmp = project(`n${n}`, themed(n))
  const { out } = await capture(() => runStart({ root: tmp }))
  const more = moreOf(out)
  expect(rowsOf(out).length === Math.min(n, 8) && (n > 8 ? /… and 1 more/.test(more ?? '') : more == null), `[cap] ${n} redefined: ${Math.min(n, 8)} row(s)${n > 8 ? ' and "… and 1 more"' : ', no "more" line'} (got ${rowsOf(out).length} row(s), ${JSON.stringify(more)})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── a re-spelling is not a redefinition ──
{
  const tmp = project('spelling', [
    ':root {',
    '  --base: #123456;',
    '  --ref: var(--base);          --ref-fb: var(--base, #fff);   --kw: red;          --cur: currentColor;',
    '  --hex: #FFF;                 --fn: rgb(1,2,3);              --calc: calc( 1px + 2px );',
    '  --legacy: rgb(255, 0, 0);    --Case: var(--base);           --ident: Fade;      --str: "a  b";',
    '  --real: #111111;',
    '}',
    '.alt {',
    '  --ref: var( --base );        --ref-fb: var(--base,#fff);    --kw: RED;          --cur: currentcolor;',
    '  --hex: #ffffff;              --fn: rgb(1, 2, 3);            --calc: calc(1px + 2px);',
    '  --legacy: #ff0000;           --Case: var(--Base);           --ident: fade;      --str: "a b";',
    '  --real: #222222;',
    '}',
    '',
  ].join('\n'))
  const { out, ret } = await capture(() => runStart({ root: tmp }))
  const names = (ret.redefinedTokens || []).map((t) => t.name)
  for (const n of ['ref', 'ref-fb', 'kw', 'cur', 'hex', 'fn', 'calc', 'legacy']) // #316: rgb(255, 0, 0) is #ff0000
    expect(!names.includes(n), `[spelling] --${n} is one value written two ways, not a redefinition`)
  for (const n of ['Case', 'ident', 'str', 'real'])
    expect(names.includes(n), `[spelling] --${n} really has two values and is reported`)
  expect(names.length === 4 && /⚠ 4 custom properties are declared with more than one value/.test(out), `[spelling] exactly those four (got ${JSON.stringify(names)})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── the comparison itself ──
{
  const eq = [
    ['var(--x)', 'var( --x )'], ['var(--x, 1px)', 'var(--x,1px)'], ['red', 'RED'], ['Transparent', 'transparent'], ['currentColor', 'currentcolor'],
    ['inherit', 'INHERIT'], ['1px  2px', '1px 2px'], ['calc( 1px + 2px )', 'calc(1px + 2px)'], ['12px/1.5', '12px / 1.5'],
    ['#FFF', '#ffffff'], ['rgb(1,2,3)', 'rgb(1, 2, 3)'], ['hsl(0 100% 50%)', '#ff0000'], ['12px', '12.0px'],
    ['rgb(255, 0, 0)', '#ff0000'], ['rgba(255, 0, 0, 1)', '#ff0000'], ['#ff0000ff', '#ff0000'], // #316
  ]
  for (const [a, b] of eq) expect(declaredValuesEquivalent(a, b) && declaredValuesEquivalent(b, a), `[equal] ${JSON.stringify(a)} ≡ ${JSON.stringify(b)}`)
  const ne = [
    ['rgba(255, 0, 0, 0.5)', '#ff0000'], ['#ff000080', '#ff0000'], ['red', '#ff0000'], ['red', 'blue'],
    ['var(--x)', 'var(--X)'], ['var(--x)', 'var(--y)'], ['Fade', 'fade'], ['Helvetica', 'helvetica'], ['"a  b"', '"a b"'], ["'A'", "'a'"],
    ['url(A.png)', 'url(a.png)'], ['1px 2px', '1px2px'], ['1px - 2px', '1px -2px'], ['1rem', '16px'], ['a\\ b', 'a\\  b'],
  ]
  for (const [a, b] of ne) expect(!declaredValuesEquivalent(a, b) && !declaredValuesEquivalent(b, a), `[different] ${JSON.stringify(a)} ≢ ${JSON.stringify(b)}`)
  // no equivalence is claimed that dna's own normalisation does not make
  expect(colorKey('rgb(255, 0, 0)') === colorKey('#ff0000') && colorKey('rgba(255, 0, 0, 0.5)') !== colorKey('#ff0000'), '[different] colours are equal exactly when `colorKey` (dna check\'s palette comparison) makes them so (#316)')
  // the identity diff's own test is untouched: `--force` re-stamps `at` on the same terms as before
  expect(!valuesRenderEquivalent('var(--x)', 'var( --x )') && !valuesRenderEquivalent('red', 'RED'), '[scope] valuesRenderEquivalent (the --force diff / `at` contract) is unchanged')
}

console.log(failures ? `\n✗ redefined-tokens-report: ${failures} failure(s)\n` : '\n✓ redefined-tokens-report: all checks passed\n')
process.exit(failures ? 1 : 0)
