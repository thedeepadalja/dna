#!/usr/bin/env node
/**
 * Issue #599 (ADR-0006 §1, "later SCSS") — the learned engine reads SCSS `$variables` and Less
 * `@variables` as a declared system source, statically (core/source-style-vars.mjs).
 *
 *   [scale]      a spacing scale of bare names (`$xs: 6px`) reached through a `$spacing` list of
 *                pairs is declared: 5px and 10px, conventions without it, are near misses of 6px
 *                and 12px (the BookStack case)
 *   [axes]       a length's axis comes from its name (spacing, radius, font size); a length whose
 *                name says no axis, or one dna does not judge, is not declared and is named; a
 *                colour is a colour; a font list under a font name is a font list
 *   [map]        a SCSS map `(k: v, …)` is read entry by entry, on the map's axis
 *   [alias]      references are followed (same file first, `!default` a plain value, a module
 *                member `v.$x`), and a reference dna cannot follow is named: not found, defined
 *                with different values, a cycle, a chain too deep
 *   [computed]   functions, math and interpolation are named, never evaluated nor declared
 *   [less]       Less `@name: value` at the top level, its references; a detached ruleset named
 *   [local]      a variable inside a rule is local: not read
 *   [definitions] the definitions are not linted as usage
 *   [library]    a file under a library folder (`vendor/`) is not the project's system: named, not
 *                declared; `node_modules` is never read
 *   [link]       a file reached through a link leading out of the project is not read, and named
 *   [old]        the old engine reads nothing of it
 *   [static]     the module imports no process, network or module loader
 *   [hostile]    (#599 review) hostile values cost linear time (no regex backtracks
 *                exponentially or quadratically), a map reached by many references is read
 *                within one per-file budget that is named when it runs out, and 10,000
 *                redefinitions of one name resolve quickly
 *   [less-colon] (#599 review) Less `@a:1px;` and `@b : 2px;` (postcss-less reads neither as a
 *                variable) are read, not dropped
 *   [diff]       (#599 review, flipped by #618) a `$spacing-*` definition added in the change
 *                under test does not make its value silently legal in that run: the new use is a
 *                warning naming the declaration ("declared in this change"), not an error
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { runLint, buildModel, loadConfig } from '../core/index.mjs'
import { NEAR_MISS } from '../core/judge.mjs'
import { STYLE_VARIABLES, ALIAS_HOPS, STYLE_VAR_READ_LIMIT, lengthAxesOfName, mapEntries, valueShape } from '../core/source-style-vars.mjs'
// #658 — this file tests another mechanism on near misses that block: the pre-0.2.40 block policy ("block": "all")
const pre658 = (c) => (c?.engine === 'learned' && !c.rules?.['off-system-near-miss'] ? { ...c, rules: { ...(c.rules ?? {}), 'off-system-near-miss': { block: 'all' } } } : c)

const HERE = path.dirname(fileURLToPath(import.meta.url))
let failures = 0
const expect = (cond, msg, detail) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`); if (detail) console.log(`      ${String(detail).split('\n').join('\n      ')}`) } else console.log(`  ✓ ${msg}`) }
console.log('\nSCSS/Less variables source: $variables and @variables are a declared system source (issue #599)')

const w = (root, f, c) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), c) }
async function lint(opts) {
  const log = console.log, err = console.error
  const out = []
  console.log = (...a) => out.push(a.join(' ')); console.error = (...a) => out.push(a.join(' '))
  try { const r = await runLint(opts); r.printed = out.join('\n'); return r } finally { console.log = log; console.error = err }
}
const all = (r) => [...r.errors, ...r.warnings]
const J = JSON.stringify
const CONFIG = ['ds-lint', 'config', 'json'].join('.')

function project(files, config = { engine: 'learned' }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-599-'))
  for (const [f, c] of Object.entries(files)) w(root, f, c)
  w(root, CONFIG, JSON.stringify(pre658({ includePaths: ['sass'], tokenSources: [], ...config })))
  return root
}
const load = (root, cfg = { engine: 'learned', includePaths: ['sass'] }) => STYLE_VARIABLES.load(root, { cfg, files: [] })
const declaredOf = (r) => r.declared.map((d) => `${d.kind}:${d.name}=${d.px ?? d.value}`)
const noteOf = (r, name) => r.notes.find((n) => n.name === name)

// ── [scale] the BookStack shape: bare-named steps, a `$spacing` list of pairs ─────────────────
const VARS = `// Screen breakpoints
$bp-m: 880px;
$bp-s: 600px;
$screen-sizes: (('s', $bp-s), ('m', $bp-m));

// Spacing
$xxxl: 64px;
$xl: 32px;
$l: 24px;
$m: 16px;
$s: 12px;
$xs: 6px;
$xxs: 3px;
$spacing: (('none', 0), ('xxs', $xxs), ('xs', $xs), ('s', $s), ('m', $m), ('l', $l), ('xl', $xl), ('auto', auto));
$fs-m: 14px;
$font-body: -apple-system, "Segoe UI", sans-serif;
$positive: #0f7d15;
$bs-card: 0 1px 6px -1px rgba(0, 0, 0, 0.1);
`
// twelve style files, so there is a convention tier (K=10, U=50): 5px used 3 times in 2 files and
// 10px in 5 files would be conventions without the scale
const pages = {}
for (let i = 0; i < 12; i++) pages[`sass/_part${i}.scss`] = `.p${i} { padding: 12px; margin: 24px; gap: 16px; color: #0f7d15; }\n.q${i} { padding: 6px; margin: 3px; }\n`
pages['sass/_pages.scss'] = '.a { padding: 5px; }\n.b { margin: 5px; }\n.c { margin-top: 10px; }\n'
pages['sass/_components.scss'] = '.d { padding: 5px; }\n.e { margin: 10px; }\n'
for (const f of ['_blocks', '_editor', '_header']) pages[`sass/${f}.scss`] = '.f { padding-left: 10px; }\n'
{
  const withScale = project({ 'sass/_vars.scss': VARS, ...pages })
  const r = await lint({ root: withScale, audit: true })
  const near = (line, file, v) => all(r).find((f) => f.file === file && f.line === line && f.rule === NEAR_MISS && String(f.value ?? f.message).includes(v))
  expect(near(1, 'sass/_pages.scss', '5px'), '[scale] 5px is an off-system near miss once the $spacing scale is read', all(r).filter((f) => f.file === 'sass/_pages.scss').map((f) => `${f.line} ${f.rule} ${f.message}`).join('\n'))
  expect(near(3, 'sass/_pages.scss', '10px'), '[scale] 10px is an off-system near miss (12px declared)', all(r).filter((f) => f.file === 'sass/_pages.scss').map((f) => `${f.line} ${f.rule} ${f.message}`).join('\n'))
  expect(/did you mean 6px\? 1px from the declared value 6px/.test(r.printed), '[scale] the finding names the declared step it probably meant')
  expect(!all(r).some((f) => f.file === 'sass/_vars.scss'), '[definitions] nothing in the variables file is linted as usage', all(r).filter((f) => f.file === 'sass/_vars.scss').map((f) => f.message).join('\n'))
  expect(/SCSS\/Less variables read as a declared system source/.test(r.printed) && /sass\/_vars\.scss/.test(r.printed), '[scale] a closing line names the file and what it declared')
  expect(r.learnedSystem?.styleVariables?.files?.some((f) => f.file === 'sass/_vars.scss' && f.declared.spacing === 7), '[scale] learnedSystem.styleVariables lists the file and its counts', J(r.learnedSystem?.styleVariables?.files))

  // the same project with the scale's variables written inside a rule (local): nothing is declared,
  // and 5px / 10px are conventions, as before #599
  const local = project({ 'sass/_vars.scss': `.scope {\n${VARS}}\n`, ...pages })
  const r2 = await lint({ root: local, audit: true })
  expect(!all(r2).some((f) => f.file === 'sass/_pages.scss' && f.rule === NEAR_MISS), '[local] variables inside a rule are local, not read: 5px and 10px stay conventions', all(r2).filter((f) => f.file === 'sass/_pages.scss').map((f) => `${f.line} ${f.rule} ${f.message}`).join('\n'))

  const src = load(withScale)
  const d = declaredOf(src)
  for (const want of ['spacing:$spacing-xs=6', 'spacing:$spacing-s=12', 'spacing:$spacing-none=0', 'fontSize:$fs-m=14', 'color:$positive=#0f7d15'])
    expect(d.includes(want), `[axes] declared ${want}`, J(d))
  expect(src.declared.some((x) => x.kind === 'fontFamily' && x.name === '$font-body'), '[axes] a font list under a font name is a font list')
  expect(!d.some((x) => /\$bp-|\$screen-sizes|\$xxxl/.test(x)), '[axes] breakpoints, and a step outside the scale ($xxxl: 64px, no axis in its name), are not declared', J(d))
  expect(noteOf(src, '$xxxl')?.reason === 'ambiguous-axis' && noteOf(src, '$bp-m')?.reason === 'ambiguous-axis', '[axes] a length whose name says no axis is named (ambiguous-axis)', J(src.notes))
  expect(!noteOf(src, '$xs'), '[axes] a bare step the scale reaches is declared through it, and not also named as ambiguous', J(noteOf(src, '$xs')))
  expect(noteOf(src, '$bs-card')?.reason === 'not-a-style-value' && noteOf(src, '$spacing-auto')?.reason === 'not-a-style-value', '[axes] a shorthand and a keyword are named, not declared')
}

// ── [axes] names ─────────────────────────────────────────────────────────────────────────────
{
  const cases = [['spacing-4', ['spacing']], ['grid-gutter-width', ['spacing']], ['input-padding-y', ['spacing']], ['btn-border-radius', ['radius']], ['font-size-base', ['fontSize']], ['h1-font-size', ['fontSize']], ['fs-m', ['fontSize']], ['fontSizeLg', ['fontSize']], ['header-height', []], ['bp-m', []], ['xs', []], ['icon-size', []]]
  for (const [n, want] of cases) { const got = lengthAxesOfName(n); expect(got !== 'off' && J([...got]) === J(want), `[axes] $${n} → ${want.join(',') || 'no axis'}`, J(got === 'off' ? 'off' : [...got])) }
  for (const n of ['letter-spacing', 'line-height-base', 'word-spacing']) expect(lengthAxesOfName(n) === 'off', `[axes] $${n} is no axis dna judges`)
}

// ── [map] [alias] [computed] ────────────────────────────────────────────────────────────────
{
  const root = project({
    'sass/_tokens.scss': [
      '$base: 8px;',
      '$space: (xs: 4px, sm: $base, md: 16px !default, "lg": 24px, nested: (a: 2px));',
      '$radius-sm: 3px !default;',
      '$radius-sm: 4px;', // a redefinition: both are values the file declares
      '$card-radius: $radius-sm;', // same file, the definition above it (4px)
      '$gutter: v.$unit;', // a module member: by its name, in another file
      '$spacing-double: $base * 2;',
      '$color-dark: darken(#336699, 10%);',
      '$spacing-calc: calc(100% - 2px);',
      '$spacing-interp: #{$base}px;',
      '$spacing-missing: $nowhere;',
      '$spacing-cycle-a: $spacing-cycle-b;',
      '$spacing-cycle-b: $spacing-cycle-a;',
      // a chain of references, each defined above the one that refers to it: `-0` is ALIAS_HOPS + 1 hops from 2px
      ...Array.from({ length: ALIAS_HOPS + 2 }, (_, k) => { const i = ALIAS_HOPS + 1 - k; return `$spacing-chain-${i}: ${i === ALIAS_HOPS + 1 ? '2px' : `$spacing-chain-${i + 1}`};` }),
      '$spacing-later: $spacing-defined-below;',
      '$spacing-defined-below: 2px;',
      '$spacing-other: $shared;',
      '.x { $spacing-local: 7px; padding: 8px; }',
    ].join('\n') + '\n',
    'sass/_a.scss': '$shared: 10px;\n$unit: 8px;\n',
    'sass/_b.scss': '$shared: 11px;\n',
  })
  const src = load(root)
  const d = declaredOf(src)
  for (const want of ['spacing:$space-xs=4', 'spacing:$space-sm=8', 'spacing:$space-md=16', 'spacing:$space-lg=24', 'spacing:$space-nested-a=2', 'radius:$radius-sm=3', 'radius:$radius-sm=4', 'radius:$card-radius=4', 'spacing:$gutter=8'])
    expect(d.includes(want), `[map/alias] declared ${want}`, J(d))
  expect(!d.some((x) => x.startsWith('radius:$card-radius=3')), '[alias] a reference reads the same file\'s definition above it, not an earlier one')
  for (const [n, reason] of [['$spacing-double', 'computed'], ['$color-dark', 'computed'], ['$spacing-calc', 'computed'], ['$spacing-interp', 'computed'], ['$spacing-missing', 'alias-not-resolved'], ['$spacing-cycle-a', 'alias-not-resolved'], ['$spacing-chain-0', 'alias-not-resolved'], ['$spacing-other', 'alias-not-resolved'], ['$spacing-later', 'alias-not-resolved']])
    expect(noteOf(src, n)?.reason === reason, `[computed/alias] ${n} is named (${reason}), never declared`, J(noteOf(src, n)))
  expect(/different values/.test(noteOf(src, '$spacing-other')?.detail ?? ''), '[alias] a variable two files define with different values is named as such')
  expect(/cycle/.test(noteOf(src, '$spacing-cycle-a')?.detail ?? '') && new RegExp(`longer than ${ALIAS_HOPS}`).test(noteOf(src, '$spacing-chain-0')?.detail ?? ''), '[alias] a cycle and a chain too deep are bounded and named')
  expect(d.includes('spacing:$spacing-chain-1=2') && !d.some((x) => x.startsWith('spacing:$spacing-chain-0=')), `[alias] a chain of ${ALIAS_HOPS} references is followed; one more is not`, J(d.filter((x) => x.includes('chain'))))
  expect(/further down/.test(noteOf(src, '$spacing-later')?.detail ?? ''), '[alias] a reference to a variable the file defines only further down is named as such (Sass reads top to bottom)')
  expect(!d.some((x) => x.includes('local')) && !src.notes.some((n) => /local/.test(n.name ?? '')), '[local] a variable inside a rule is not read')
  expect(!d.some((x) => /double|dark|calc|interp|missing|cycle|other/.test(x)), '[computed] nothing computed or unresolved is declared', J(d))
  expect(mapEntries('(a: 1px, b: (c: 2px))')?.length === 2 && mapEntries('(1px 2px)') === null && mapEntries('(a: 1px, b)') === null, '[map] only simple maps and lists of pairs are maps')
}

// ── [less] ─────────────────────────────────────────────────────────────────────────────────
{
  const root = project({
    'sass/vars.less': '@spacing-sm: 8px; // a comment\n@spacing-md: @spacing-sm;\n@border-radius-base: 4px;\n@primary-color: #1890ff;\n@font-family: "Inter", sans-serif;\n@spacing-lg: (@spacing-sm * 2);\n@escaped: ~"calc(100% - 2px)";\n@rules: { color: red; };\n@@name: 1px;\n.x { @spacing-local: 7px; }\n',
  })
  const src = load(root)
  const d = declaredOf(src)
  for (const want of ['spacing:@spacing-sm=8', 'spacing:@spacing-md=8', 'radius:@border-radius-base=4', 'color:@primary-color=#1890ff'])
    expect(d.includes(want), `[less] declared ${want}`, J(d))
  expect(src.declared.some((x) => x.kind === 'fontFamily' && x.name === '@font-family'), '[less] a font list')
  expect(noteOf(src, '@spacing-lg')?.reason === 'computed' && noteOf(src, '@escaped')?.reason === 'computed' && noteOf(src, '@rules')?.reason === 'computed', '[less] math, an escaped string and a detached ruleset are named', J(src.notes))
  expect(!d.some((x) => x.includes('local')), '[less] a variable inside a rule is not read')
}

// ── [library] [link] ────────────────────────────────────────────────────────────────────────
{
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-599-out-'))
  w(outside, '_outside.scss', '$spacing-out: 7px;\n')
  const root = project({
    'sass/vendor/bootstrap/_variables.scss': '$spacer: 1rem !default;\n$spacing-x: 5px !default;\n$blue: #0d6efd !default;\n',
    'sass/node_modules/lib/_v.scss': '$spacing-nm: 9px;\n',
    'sass/_own.scss': '$spacing-own: 4px;\n',
  })
  fs.symlinkSync(path.join(outside, '_outside.scss'), path.join(root, 'sass', '_linked.scss'))
  const src = load(root)
  const d = declaredOf(src)
  expect(J(d) === J(['spacing:$spacing-own=4']), '[library] only the project\'s own file declares: not a vendor/ copy, not node_modules, not a link out of the project', J(d))
  expect(src.notes.some((n) => n.file === 'sass/vendor/bootstrap/_variables.scss' && n.reason === 'library-file'), '[library] the vendor/ file is named (library-file)', J(src.notes))
  expect(src.notes.some((n) => n.file === 'sass/_linked.scss' && n.reason === 'outside-project'), '[link] the link leading out of the project is named (outside-project)', J(src.notes))
  expect(!src.notes.some((n) => /node_modules/.test(n.file)), '[library] node_modules is never read (not in scope)')
}

// ── [old] ──────────────────────────────────────────────────────────────────────────────────
{
  const root = project({ 'sass/_vars.scss': VARS, ...pages }, { engine: 'old' })
  const cfg = loadConfig(root)
  const model = await buildModel(cfg, root)
  expect(model.styleVariables === undefined, '[old] the old engine\'s model has no styleVariables')
  const r = await lint({ root, audit: true })
  expect(!/SCSS\/Less variables/.test(r.printed), '[old] no closing line on the old engine')
}

// ── [static] ───────────────────────────────────────────────────────────────────────────────
{
  const src = fs.readFileSync(path.join(HERE, '..', 'core', 'source-style-vars.mjs'), 'utf8')
  const imports = [...src.matchAll(/^import .* from '([^']+)'/gm)].map((m) => m[1])
  expect(!imports.some((m) => /child_process|node:net|node:http|node:https|node:vm|node:module|worker_threads|dgram|node:dns/.test(m)) && !/\bimport\(|require\(/.test(src), '[static] the source imports no process, network or module loader, and loads no code', J(imports))
}

// ── [hostile] #599 review: linear time on hostile text, bounded output ─────────────────────
{
  const timed = (f) => { const t = performance.now(); const r = f(); return { r, ms: performance.now() - t } }
  // each of these took 10 s or more with the patterns the source first had (the backslash run
  // doubles per pair: 2^n); sized so a regression fails here instead of hanging the suite
  const cases = [
    ['a backslash run after a quote', '$a \\"' + '\\\\'.repeat(20) + ' x'],
    ['150k digits, no unit', '1'.repeat(150000) + 'x'],
    ['100k zeros, no unit', '0'.repeat(100000) + 'x'],
    ['100k spaces', 'a' + ' '.repeat(100000) + 'b'],
    ['digits and a dot', '1'.repeat(60000) + '.' + '1'.repeat(60000) + 'q'],
  ]
  for (const [what, v] of cases) for (const syntax of ['scss', 'less']) {
    const { ms } = timed(() => valueShape(v, syntax))
    expect(ms < 2000, `[hostile] ${syntax}: ${what} is read in linear time (${ms.toFixed(0)} ms)`)
  }
  expect(valueShape('12px !default', 'scss').type === 'length' && valueShape('12px  !global', 'scss').type === 'length' && valueShape('"x $y", 1px', 'scss').type === 'other' && valueShape("'it\\'s $z', 2px", 'scss').type === 'other' && valueShape('"x", $y', 'scss').type === 'computed', '[hostile] flags, and a variable inside or outside a string, read as before the linear rewrite')
  expect(valueShape('0', 'scss').type === 'zero' && valueShape('-0.00', 'scss').type === 'zero' && valueShape('.0', 'scss').type === 'zero' && valueShape('0.', 'scss').type !== 'zero' && valueShape('1.5rem', 'scss').type === 'length' && valueShape('2.px', 'scss').type === 'length', '[hostile] zero and length forms read as before')

  // one map, referenced 1,000 times: one budget per file, named when it runs out
  const map = '$spacing-map: (' + Array.from({ length: 2000 }, (_, i) => `k${i}: ${i}px`).join(', ') + ');\n'
  const refs = Array.from({ length: 1000 }, (_, i) => `$spacing-${i}: $spacing-map;`).join('\n')
  const root = project({ 'sass/_amp.scss': map + refs + '\n' })
  const { r, ms } = timed(() => load(root))
  expect(r.declared.length <= STYLE_VAR_READ_LIMIT, `[hostile] a map reached by 1,000 references declares at most ${STYLE_VAR_READ_LIMIT} values from its file (got ${r.declared.length}, ${ms.toFixed(0)} ms)`)
  expect(r.notes.filter((n) => n.reason === 'read-limit' && n.file === 'sass/_amp.scss').length === 1, '[hostile] running out of the per-file budget is named once (read-limit)', J(r.notes.filter((n) => n.reason === 'read-limit')))

  // 10,000 redefinitions of one name, each referring to the one above
  const chain = project({ 'sass/_chain.scss': '$spacing: 1px;\n' + '$spacing: $spacing;\n'.repeat(9999) })
  const c = timed(() => load(chain))
  expect(c.ms < 3000 && c.r.declared.some((d) => d.name === '$spacing' && d.px === 1), `[hostile] 10,000 redefinitions of one name resolve by lookup, not by scanning (${c.ms.toFixed(0)} ms)`)
}

// ── [less-colon] #599 review ───────────────────────────────────────────────────────────────
{
  const root = project({ 'sass/v.less': '@spacing-tight:4px;\n@spacing-loose : 20px;\n@media (min-width: 1px) { .a { color: red; } }\n@import (reference) "x.less";\n@charset "utf-8";\n' })
  const d = declaredOf(load(root))
  expect(d.includes('spacing:@spacing-tight=4') && d.includes('spacing:@spacing-loose=20') && d.length === 2, '[less-colon] `@a:1px;` and `@b : 2px;` are read as variables; @media, @import and @charset are not', J(d))
}

// ── [diff] #599 review: what an agent can declare in the same change ───────────────────────
{
  const git = (root, ...args) => spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { cwd: root, encoding: 'utf8' })
  const base = { 'sass/_vars.scss': '$spacing-s: 12px;\n$spacing-m: 16px;\n$spacing-l: 24px;\n' }
  for (let i = 0; i < 12; i++) base[`sass/_p${i}.scss`] = `.p${i} { padding: 12px; margin: 24px; gap: 16px; }\n`
  const run = async (change) => {
    const root = project(base)
    git(root, 'init', '-q', '-b', 'main')
    await lint({ root, audit: true })
    git(root, 'add', '-A'); git(root, 'commit', '-qm', 'base')
    for (const [f, c] of Object.entries(change)) w(root, f, c)
    return lint({ root })
  }
  const plain = await run({ 'sass/_new.scss': '.n { padding: 22px; }\n' })
  expect(plain.code === 1 && plain.errors.some((f) => f.file === 'sass/_new.scss' && f.rule === NEAR_MISS && /22px/.test(f.value)), '[diff] a new 22px use is a near miss of the declared 24px (control)', J(plain.errors))
  const declaredToo = await run({ 'sass/_new.scss': '$spacing-x: 22px;\n.n { padding: 22px; }\n' })
  const held = declaredToo.warnings.filter((f) => f.file === 'sass/_new.scss' && f.rule === NEAR_MISS && J(f.declaredInChange?.at) === J([{ file: 'sass/_new.scss', line: 1 }]))
  expect(declaredToo.code === 0 && !declaredToo.errors.length && held.length === 1 && /declared in this change at sass\/_new\.scss:1/.test(declaredToo.printed), '[diff] #618: the same change with `$spacing-x: 22px` added beside it is not silently legal: the 22px use is a warning naming the declaration (sass/_new.scss:1), not an error', J(declaredToo.warnings))
}

if (failures) { console.log(`\n✗ ${failures} failure(s)`); process.exit(1) }
console.log('\n✓ SCSS/Less variables source — read statically, declared by axis, the rest named.')
