#!/usr/bin/env node
/**
 * Issue #113 — sibling of #111's fabrication fix, for the OBSERVED (usage) colour
 * scanner instead of the declared-token one. The old scanner (`core/start.mjs`,
 * ~line 400) matched hex-shaped text against the RAW file text after only stripping
 * custom-property declarations — comments, `url(#id)` SVG fragment ids, and quoted
 * string contents all survived that strip and were recorded as real color usage.
 *
 * Fix is three layers: (1) postcss.parse() + walkDecls() instead of a text scan —
 * walkDecls never visits Comment nodes, so comments are excluded structurally;
 * (2) sanitize each declaration's value (strip url(...) contents and quoted strings)
 * plus a deny-list of properties that never hold colors; (3) isValidColorValue as the
 * general guard before a candidate ever enters `observed`.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { computeIdentity } from '../core/start.mjs'

let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
console.log('\nobserved-color-fabrication (issue #113) — comments/url() ids/quoted strings never fabricate observed palette entries')

function mktmp(name) { return fs.mkdtempSync(path.join(os.tmpdir(), `dna-observed-fab-${name}-`)) }
function observedNames(structured) { return structured.palette.filter((p) => !p.declared).map((p) => p.value) }

// ── 1. The exact four-vector repro from the issue ─────────────────────────────────────
{
  const tmp = mktmp('issue-repro')
  fs.mkdirSync(path.join(tmp, 'styles'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'styles', 'app.css'), [
    ':root { --brand: #2E7D32; }              /* was #FF0000 before the rebrand */',
    '.b { fill: url(#a1b2c3); clip-path: url(#fade); }',
    '.c::after { content: "#ffeecc"; }',
  ].join('\n') + '\n')
  const r = await computeIdentity({ root: tmp })
  const observed = observedNames(r.structured)
  expect(!observed.includes('#ff0000'), '[issue-repro] hex from the trailing comment is absent')
  expect(!observed.includes('#a1b2c3'), '[issue-repro] hex from fill: url(#id) is absent')
  expect(!observed.includes('#fade') && !observed.includes('#ffaadd'), '[issue-repro] hex-shaped url() id "#fade" is absent')
  expect(!observed.includes('#ffeecc'), '[issue-repro] hex from the quoted content string is absent')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── 2. Hex in a standalone block comment → absent ──────────────────────────────────────
{
  const tmp = mktmp('block-comment')
  fs.mkdirSync(path.join(tmp, 'styles'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'styles', 'app.css'), '/*\n * old palette used #123456 everywhere\n */\n.a { color: #654321; }\n')
  const r = await computeIdentity({ root: tmp })
  const observed = observedNames(r.structured)
  expect(!observed.includes('#123456'), '[block-comment] hex inside a standalone block comment is absent')
  expect(observed.includes('#654321'), '[block-comment] the real declaration value is still observed')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── 3. A hex value in BOTH a comment and real usage → counted once, from usage only ────
{
  const tmp = mktmp('dup-comment-and-usage')
  fs.mkdirSync(path.join(tmp, 'styles'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'styles', 'app.css'), [
    '/* legacy: #336699 */',
    '.a { color: #336699; }',
    '.b { border-color: #336699; }',
  ].join('\n') + '\n')
  const r = await computeIdentity({ root: tmp })
  const entry = r.structured.palette.find((p) => !p.declared && p.value === '#336699')
  expect(!!entry, '[dup-comment-and-usage] the real value is observed')
  expect(entry?.observedCount === 2, `[dup-comment-and-usage] count reflects only the 2 real usages, not the comment (got ${entry?.observedCount})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── 4. Same real hex value inside @media-nested rules → still counted correctly ────────
{
  const tmp = mktmp('media-nested')
  fs.mkdirSync(path.join(tmp, 'styles'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'styles', 'app.css'), [
    '.a { color: #112233; }',
    '@media (min-width: 768px) {',
    '  .a { color: #112233; }',
    '  .b { background: #445566; }',
    '}',
  ].join('\n') + '\n')
  const r = await computeIdentity({ root: tmp })
  const a = r.structured.palette.find((p) => !p.declared && p.value === '#112233')
  const b = r.structured.palette.find((p) => !p.declared && p.value === '#445566')
  expect(a?.observedCount === 2, `[media-nested] value used inside and outside @media counted at both sites (got ${a?.observedCount})`)
  expect(b?.observedCount === 1, `[media-nested] value only used inside @media still counted (got ${b?.observedCount})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── 5. @font-face { src: url(...) } → the url() fragment is never observed ─────────────
{
  const tmp = mktmp('font-face')
  fs.mkdirSync(path.join(tmp, 'styles'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'styles', 'app.css'), [
    '@font-face {',
    '  font-family: "Custom";',
    '  src: url("fonts/custom.woff2#a1b2c3") format("woff2");',
    '}',
    '.a { color: #778899; }',
  ].join('\n') + '\n')
  const r = await computeIdentity({ root: tmp })
  const observed = observedNames(r.structured)
  expect(!observed.includes('#a1b2c3'), '[font-face] hex-shaped fragment inside @font-face src: url(...) is absent')
  expect(observed.includes('#778899'), '[font-face] real declaration value elsewhere is still observed')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── 6. An observed value that fails isValidColorValue → never written ──────────────────
{
  // Constructed directly against the sanitizer: a value that still matches the raw hex
  // regex shape after sanitization but isn't a real recognized color form on its own is
  // not reachable through ordinary CSS (the hex regex itself only ever matches valid hex
  // digit counts), so this is exercised at the `isValidColorValue` gate level instead —
  // confirming the same function used for the declared side also gates the observed side.
  const { default: fs2 } = await import('node:fs')
  const src = fs2.readFileSync(path.join(process.cwd(), 'core', 'start.mjs'), 'utf8')
  // Issue #230 — the gate moved into `routeObservedColor`, the one routing function the CSS
  // scan and the JS/TS pass share; `observed` is written nowhere else.
  expect(/if \(!isValidColorValue\(full\)\) return/.test(src), '[guard-wired] observed routing calls isValidColorValue before writing to `observed`')
  expect((src.match(/observed\.set\(/g) || []).length === 1, '[guard-wired] `observed` is written in exactly one place (the gated router)')
  expect(/COLOR_UNSAFE_PROPS\.has\(decl\.prop\.toLowerCase\(\)\)/.test(src), '[guard-wired] observed loop skips deny-listed properties')
}

// ── 7. Sum check: every observed entry traces to real declaration-value occurrences ────
{
  const tmp = mktmp('sum-check')
  fs.mkdirSync(path.join(tmp, 'styles'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'styles', 'app.css'), [
    '/* #000000 mentioned only in a comment, never used */',
    '.a { color: #abcdef; }',
    '.b { color: #abcdef; }',
    '.c { color: #abcdef; }',
    '.d::after { content: "#111111"; }',
    '.e { fill: url(#111111); }',
  ].join('\n') + '\n')
  const r = await computeIdentity({ root: tmp })
  const observed = r.structured.palette.filter((p) => !p.declared)
  const byValue = Object.fromEntries(observed.map((p) => [p.value, p.observedCount]))
  expect(byValue['#abcdef'] === 3, `[sum-check] #abcdef counted exactly 3× (the real usages) (got ${byValue['#abcdef']})`)
  expect(byValue['#000000'] === undefined, '[sum-check] comment-only hex never enters observed')
  expect(byValue['#111111'] === undefined, '[sum-check] content-string and url()-id hex never enters observed')
  fs.rmSync(tmp, { recursive: true, force: true })
}

console.log(failures ? `\n✗ observed-color-fabrication: ${failures} failure(s)\n` : '\n✓ observed-color-fabrication: all checks passed\n')
process.exit(failures ? 1 : 0)
