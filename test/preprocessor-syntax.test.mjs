#!/usr/bin/env node
/**
 * Issue #237 — `.scss` is parsed with `postcss-scss` and `.less` with `postcss-less`, in
 * the one place a stylesheet's parser is chosen (`parseStylesheet`), and every
 * declaration walk goes through `walkStyleDecls`. Idiomatic preprocessor source used to
 * be a whole-file `parse-error` in both `dna start` and `dna check`.
 *
 *   1. an idiomatic SCSS file (`//` comments in and out of blocks, `@use`, `@mixin` /
 *      `@include`, a map, nesting, a nested property, `#{}` interpolation) and
 *   2. an idiomatic LESS file (`//` comments, also one inside a value, `@var:`
 *      definitions, mixin calls — one named like Tailwind's `@apply` — and `@{}`
 *      interpolation)
 *      parse in both tools; their literals are classified by both and the two agree;
 *      comment text is never read; interpolation yields nothing; preprocessor variables
 *      are never declared palette tokens;
 *   3. a custom property with an interpolated value is declared (its name counts) but
 *      gets no palette value — a named skip, never a guessed colour;
 *   4. `.css`/`.pcss` stay on core postcss: a `//` comment in a block is still a
 *      `parse-error` there;
 *   5. a `//` comment postcss-less leaves inside a value is dropped, but a `//` inside
 *      `url(...)` or a quoted string is kept, and a `var()` in such a comment is never
 *      counted as consumption.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { computeIdentity, runLint, resolverFor, normColor } from '../core/index.mjs'
import { parseStylesheet, walkStyleDecls } from '../core/resolvers.mjs'
import { loadDefaultTypescript } from '../core/ts-capability.mjs'
// #330 — the readers this file calls directly (outside a command) use the typescript found from here
await loadDefaultTypescript()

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
console.log('\npreprocessor-syntax (issue #237) — .scss/.less parse with their own syntaxes in start and check')

function project(name, files) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `dna-preproc-syntax-${name}-`))
  for (const [f, c] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(tmp, f)), { recursive: true })
    fs.writeFileSync(path.join(tmp, f), c)
  }
  return tmp
}
const MODEL = { colorTokens: new Set(), fontTokens: new Map() }
// what `dna check`'s resolver reads from a file
const checkIr = (tmp, rel) => {
  try { return resolverFor(rel, {}).resolve(rel, fs.readFileSync(path.join(tmp, rel), 'utf8'), MODEL) }
  catch (e) { expect(false, `[${rel}] dna check's resolver parses the file (threw ${e.message})`); return [] }
}
const irColours = (ir) => new Set(ir.filter((it) => it.kind === 'color' && it.isLiteral && it.hex).map((it) => it.hex))
const irPx = (ir, kind) => new Set(ir.filter((it) => it.kind === kind && it.isLiteral && it.px != null).map((it) => it.px))
const observedValues = (r) => new Set((r.structured?.palette || []).filter((p) => !p.declared).map((p) => normColor(String(p.value))))
const declaredValues = (r) => new Set((r.structured?.palette || []).filter((p) => p.declared).map((p) => normColor(String(p.value))))
const skipsOf = (r, reason) => ((r.skipped?.files) || []).filter((s) => s.reason === reason)

// Text that only appears in comments or in interpolated declarations. None of it may ever
// be read — not into the identity, not into a check IR item, not into a finding.
const NEVER = ['#ff00ff', '#00ff00', '#ff0000', '#abcabc', '#c0ffee', '#beaded']
const NEVER_PX = [13, 15, 44, 66, 77]

async function agreement(tmp, rel, label, { observedExtra = [] } = {}) {
  const ir = checkIr(tmp, rel)
  const r = await computeIdentity({ root: tmp, force: true })
  const id = r.identityContent || ''
  const observed = observedValues(r)
  const checkColours = irColours(ir)
  expect(r.status !== 'no-op' && id.length > 0, `[${label}] dna start produces an identity (status ${JSON.stringify(r.status)})`)
  expect(skipsOf(r, 'parse-error').length === 0, `[${label}] dna start has no parse-error skip (got ${JSON.stringify(skipsOf(r, 'parse-error'))})`)
  // start ↔ check agree on the colour literals: every literal check reads, start observed,
  // and start observed nothing check does not read (beyond the stated SCSS $var values).
  const startOnly = [...observed].filter((v) => !checkColours.has(v) && !observedExtra.includes(v))
  const checkOnly = [...checkColours].filter((v) => !observed.has(v))
  expect(checkColours.size > 0 && startOnly.length === 0 && checkOnly.length === 0,
    `[${label}] start and check read the same colour literals (check ${JSON.stringify([...checkColours])}, start ${JSON.stringify([...observed])})`)
  for (const v of NEVER) {
    expect(!id.includes(v) && !checkColours.has(v), `[${label}] ${v} (comment / interpolation text only) is read by neither tool`)
  }
  for (const px of NEVER_PX) {
    expect(!new RegExp(`(spacing|step|radius)-${px}:`).test(id) && ![...ir].some((it) => it.px === px),
      `[${label}] ${px}px (comment / interpolation text only) is read by neither tool`)
  }
  expect(!ir.some((it) => /[#@]\{/.test(String(it.raw)) && it.isLiteral), `[${label}] no check IR literal comes from an interpolated declaration`)
  const { ret: checked } = await capture(() => runLint({ root: tmp, audit: true }))
  const checkParse = ((checked.skipped?.files) || []).filter((s) => s.reason === 'parse-error')
  expect(checkParse.length === 0, `[${label}] dna check has no parse-error skip (got ${JSON.stringify(checkParse)})`)
  const findings = [...checked.errors, ...checked.warnings]
  expect(!findings.some((f) => NEVER.some((v) => String(f.value).toLowerCase().includes(v))), `[${label}] no dna check finding carries comment or interpolation text`)
  return { r, id, ir, observed, checkColours }
}

// ── 1. idiomatic SCSS ──
{
  const scss = [
    '// Button styles — the legacy brand was #ff00ff',
    "@use 'sass:math';",
    '',
    '$radius-base: 6px; // was 13px and #00ff00 before the rebrand',
    '$palette: (primary: #1f6feb, danger: #d1242f);',
    '',
    '@mixin focus-ring($c: #0969da) {',
    '  outline: 2px solid $c;',
    '}',
    '',
    '.button {',
    '  // primary action colour, old: #ff0000',
    '  color: #24292f;',
    '  padding: math.div(24px, 2) 16px;',
    '  margin: 8px; // trailing note 13px #abcabc',
    '  border-radius: $radius-base;',
    '  font: {',
    '    size: 14px;',
    '    weight: 600;',
    '  }',
    '  margin: 0 { left: 20px; }',
    '  @include focus-ring(#0969da);',
    '  #{$side}-color: #c0ffee;',
    '  padding-#{$dir}: 44px;',
    '  margin: #{$m}px 77px;',
    '  border-radius: #{$rad} 66px;',
    '  font-size: 15px * #{$scale};',
    '  width: calc(var(--gap) * #{$cols});',
    '  color: rgb(#{$r}, 190, 237);',
    '  border: 1px solid #{map-get($palette, primary)} #beaded;',
    '  &:hover { background: #2da44e; }',
    '  .icon & { gap: 4px; }',
    '  @media (min-width: 600px) { padding: 32px; border-radius: 10px; }',
    '}',
  ].join('\n') + '\n'
  const tmp = project('scss', { 'web/button.scss': scss })
  // the SCSS map's values are a `$var` declaration's value, observed for review (#234)
  const { r, id, ir } = await agreement(tmp, 'web/button.scss', 'scss', { observedExtra: ['#1f6feb', '#d1242f'] })
  for (const v of ['#24292f', '#2da44e']) expect(irColours(ir).has(v) && observedValues(r).has(v), `[scss] ${v} is classified by check and observed by start`)
  const spacing = irPx(ir, 'spacing')
  for (const px of [8, 4, 32, 20]) expect(spacing.has(px) && new RegExp(`spacing-${px}:`).test(id), `[scss] ${px}px spacing is classified by check and observed by start`)
  expect(spacing.has(20) && ir.some((it) => it.px === 20 && /^margin-left: /.test(String(it.raw))), '[scss] a nested property `margin: 0 { left: 20px }` is read as margin-left')
  expect(ir.some((it) => it.kind === 'fontSize' && it.px === 14) && /step-14:/.test(id), `[scss] a nested property \`font: { size: 14px }\` is read as font-size by both (ir ${JSON.stringify(ir.filter((it) => it.kind === 'fontSize'))})`)
  expect(irPx(ir, 'radius').has(10) && /radius-10:/.test(id), '[scss] border-radius inside @media is read by both')
  expect(ir.some((it) => it.kind === 'ref' && it.token === 'gap'), '[scss] a var() reference inside an interpolated value is still a reference')
  expect(!declaredValues(r).has('#1f6feb') && !declaredValues(r).has('#d1242f'), '[scss] an SCSS $var / map is never a declared palette token')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── 2. idiomatic LESS ──
{
  const less = [
    '// List styles — the old accent was #ff00ff',
    '@import (reference) "mixins.less";',
    '@accent: #8250df; // was #00ff00',
    '@gutter: 12px;',
    '',
    '.rounded(@r: 3px) { border-radius: @r; }',
    '',
    '.list {',
    '  // item colour, old: #ff0000',
    '  color: #57606a;',
    '  margin: 10px;',
    '  .rounded();',
    '  .rounded(9px) !important;',
    '  #ns > .mixin();',
    '  .apply(@x; mt-[13px] ; @y);',
    '  background: #ddf4ff // inline note #abcabc',
    '  ;',
    '  padding: 6px // was 13px',
    '  ;',
    '  @{prop}-color: #c0ffee;',
    '  padding-@{side}: 44px;',
    '  margin: ~"@{gutter}" 77px;',
    '  border: 1px solid ~"@{edge}" #beaded;',
    '  background-image: url(//cdn.example.com/x.png);',
    '  .item { gap: 18px; &:hover { color: #0550ae; } }',
    '}',
  ].join('\n') + '\n'
  const tmp = project('less', { 'web/list.less': less })
  const { r, id, ir } = await agreement(tmp, 'web/list.less', 'less')
  for (const v of ['#57606a', '#ddf4ff', '#0550ae']) expect(irColours(ir).has(v) && observedValues(r).has(v), `[less] ${v} is classified by check and observed by start`)
  const spacing = irPx(ir, 'spacing')
  for (const px of [10, 6, 18]) expect(spacing.has(px) && new RegExp(`spacing-${px}:`).test(id), `[less] ${px}px spacing is classified by check and observed by start`)
  expect(!declaredValues(r).has('#8250df') && !observedValues(r).has('#8250df') && !irColours(ir).has('#8250df'), '[less] a LESS `@var:` definition is neither a declared token nor a declaration')
  expect(!/radius-(3|9):/.test(id) && !irPx(ir, 'radius').has(9), '[less] mixin-call arguments are not read as declarations')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── 3. interpolated custom-property value: declared, never given a guessed value ──
{
  const tmp = project('interp-token', {
    'styles/tokens.scss': ':root {\n  // brand ink\n  --ink: #1b1c1d;\n  --brand: rgb(#{$r}, 20, 30);\n}\n',
    'styles/app.scss': '.a { color: var(--brand); background: var(--ink); }\n',
  })
  const r = await computeIdentity({ root: tmp, force: true })
  const pal = new Map((r.structured?.palette || []).map((p) => [p.name, p]))
  expect(pal.get('ink')?.declared === true && pal.get('ink')?.value === '#1b1c1d', `[interp-token] a plain custom property in .scss is a declared token (got ${JSON.stringify(pal.get('ink'))})`)
  expect(!pal.has('brand'), `[interp-token] an interpolated custom property gets no palette value (got ${JSON.stringify(pal.get('brand'))})`)
  expect(skipsOf(r, 'unclassified-value').some((s) => s.file === '--brand' && /interpolation/.test(s.detail)), `[interp-token] it is a named unclassified-value skip (got ${JSON.stringify(r.skipped)})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── 4. .css/.pcss stay on core postcss ──
{
  for (const ext of ['css', 'pcss']) {
    let threw = false
    try { parseStylesheet(`a.${ext}`, '.a {\n  // note\n  color: #123456;\n}\n') } catch { threw = true }
    expect(threw, `[core] a // comment inside a block is still a parse error in .${ext}`)
  }
  for (const ext of ['scss', 'less']) {
    let threw = false
    try { parseStylesheet(`a.${ext}`, '.a {\n  // note\n  color: #123456;\n}\n') } catch { threw = true }
    expect(!threw, `[syntax] a // comment inside a block parses in .${ext}`)
  }
}

// ── 5. LESS in-value `//` comments: stripped, but never inside url() or a string ──
{
  const file = 'a.less'
  const seen = new Map()
  walkStyleDecls(file, parseStylesheet(file, ".a { background: url(//cdn.example.com/x.png) #0a3069 // was #ff00ff\n; content: 'a // b' }\n"), (d) => { seen.set(d.prop, d.value) })
  expect(seen.get('background') === 'url(//cdn.example.com/x.png) #0a3069', `[less-value] the comment is dropped and an unquoted url(//…) is kept (got ${JSON.stringify(seen.get('background'))})`)
  expect(seen.get('content') === "'a // b'", `[less-value] a // inside a quoted string is kept (got ${JSON.stringify(seen.get('content'))})`)

  // a var() inside such a comment is not consumption: a role-prefixed literal token is
  // only tiered `semantic` when component code really consumes it
  const tmp = project('less-consumed', {
    'styles/tokens.css': ':root { --text-old: #123456; --text-live: #654321; }\n',
    'web/list.less': '.a {\n  margin: 4px // was var(--text-old)\n  ;\n  color: var(--text-live);\n}\n',
  })
  fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), JSON.stringify({ includePaths: ['web', 'styles'], tokenSources: ['styles/**/*.css'] }))
  const r = await computeIdentity({ root: tmp, force: true })
  const line = (n) => (r.identityContent || '').split('\n').find((l) => l.trim().startsWith(`${n}:`)) || ''
  expect(/tier: semantic/.test(line('text-live')), `[less-value] control: a var() in a real value is consumption (got ${JSON.stringify(line('text-live'))})`)
  expect(line('text-old') && !/tier: semantic/.test(line('text-old')), `[less-value] a var() inside an in-value // comment is not consumption (got ${JSON.stringify(line('text-old'))})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

console.log(failures ? `\n✗ preprocessor-syntax: ${failures} failure(s)\n` : '\n✓ preprocessor-syntax: all checks passed\n')
process.exit(failures ? 1 : 0)
