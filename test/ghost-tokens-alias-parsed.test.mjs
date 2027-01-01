#!/usr/bin/env node
/**
 * Issue #241 — the ghost-tokens alias-consumption scan ran a regex over RAW token-source
 * text. a commented-out `--a: var(--c);` declaration or `--l: "var(--c)"` (a string) therefore marked
 * `--c` as consumed and hid a genuinely dead token; the regex could also run across a `}`,
 * and its `.css|.scss|.less` filter omitted `.pcss`, which `dna check` lints. It is now read
 * through the parser (`parseStylesheet` + `walkStyleDecls`, custom-property declarations
 * only, value passed through `sanitizeValueForColorScan`) over every STYLESHEET_RE type —
 * exactly start.mjs's consumption walk. A token source the parser rejects contributes
 * nothing and is NAMED (design-law test 5), without double-reporting a file the coverage
 * pass already bucketed.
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
console.log('\nghost-tokens-alias-parsed (issue #241) — alias consumption is read from parsed custom-property declarations')

const CONFIG = { includePaths: ['components'], tokenSources: ['styles/**/*.css', 'styles/**/*.scss', 'styles/**/*.pcss'] }
function project(name, files, config = CONFIG) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `dna-ghost-alias-${name}-`))
  fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), JSON.stringify(config))
  for (const [f, c] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(tmp, f)), { recursive: true })
    fs.writeFileSync(path.join(tmp, f), c)
  }
  return tmp
}
const ghosts = (out) => new Set([...out.matchAll(/ghost-tokens\s+--([\w-]+)/g)].map((m) => m[1]))
async function audit(tmp) {
  await capture(() => runStart({ root: tmp }))
  return capture(() => runLint({ root: tmp, audit: true }))
}
const USE_TEXT = { 'components/a.css': '.a { color: var(--text); }\n' } // consumes --text only

// ── 1. the issue repro: a commented alias must not hide a ghost ──
{
  const tmp = project('comment', {
    'styles/tokens.css': ':root{ --c:#654321; /* --a: var(--c); */ }\n',
    'components/a.css': '.a { margin: 0; }\n',
  })
  const { out } = await audit(tmp)
  expect(ghosts(out).has('c'), '[comment] a var() inside a block comment does not count: --c is reported as a ghost')
}
// ── 2. a string-embedded alias does not count ──
{
  const tmp = project('string', {
    'styles/tokens.css': ':root{ --c:#654321; --label: "var(--c)"; --bg: url(var(--c)); }\n',
    'components/a.css': '.a { margin: 0; }\n',
  })
  const { out } = await audit(tmp)
  expect(ghosts(out).has('c'), '[string] var() inside a quoted string / url() does not count: --c is reported')
}
// ── 3. a real alias still counts ──
{
  const tmp = project('real', {
    'styles/tokens.css': ':root{ --c:#654321; --text: var(--c); }\n',
    ...USE_TEXT,
  })
  const { out } = await audit(tmp)
  expect(!ghosts(out).has('c'), '[real] a genuine alias (--text: var(--c)) still marks --c as consumed')
  // …and a real alias on the same line as a comment that mentions it
  const tmp2 = project('real-mixed', {
    'styles/tokens.css': ':root{ --c:#654321; --text: var(--c); /* --old: var(--c); */ }\n',
    ...USE_TEXT,
  })
  const r2 = await audit(tmp2)
  expect(!ghosts(r2.out).has('c'), '[real] the real alias counts even beside a commented one')
}
// ── 4. `.pcss` token sources are scanned ──
{
  const real = project('pcss-real', {
    'styles/tokens.pcss': ':root{ --c:#654321; --text: var(--c); }\n',
    ...USE_TEXT,
  })
  const a = await audit(real)
  expect(!ghosts(a.out).has('c'), '[pcss] a real alias in a .pcss token source counts (the old extension filter omitted .pcss)')
  const dead = project('pcss-comment', {
    'styles/tokens.pcss': ':root{ --c:#654321; /* --a: var(--c); */ }\n',
    'components/a.css': '.a { margin: 0; }\n',
  })
  const b = await audit(dead)
  expect(ghosts(b.out).has('c'), '[pcss] a commented alias in a .pcss token source does not hide the ghost')
}
// ── 5. SCSS token source with a `//` comment alias ──
{
  const tmp = project('scss', {
    'styles/tokens.scss': ':root{\n  --c:#654321;\n  // --a: var(--c);\n}\n',
    'components/a.css': '.a { margin: 0; }\n',
  })
  const { out } = await audit(tmp)
  expect(ghosts(out).has('c'), '[scss] a var() inside a // line comment does not count: --c is reported')
  const real = project('scss-real', {
    'styles/tokens.scss': ':root{\n  --c:#654321;\n  --text: var(--c); // the real one\n}\n',
    ...USE_TEXT,
  })
  const r = await audit(real)
  expect(!ghosts(r.out).has('c'), '[scss] a real alias with a trailing // comment still counts')
}
// ── 6. an unparseable token source is reported, once ──
{
  // outside includePaths: only the alias scan sees it
  const tmp = project('unparseable', {
    'styles/tokens.css': ':root{ --c:#654321; }\n',
    'components/a.css': '.a { margin: 0; }\n',
  })
  await capture(() => runStart({ root: tmp }))
  fs.writeFileSync(path.join(tmp, 'styles/broken.css'), ':root{ --z: var(--c);\n')
  const { out, ret } = await capture(() => runLint({ root: tmp, audit: true }))
  expect(/parse-error: styles\/broken\.css/.test(out), '[unparseable] the token source the alias scan could not parse is named')
  expect((out.match(/parse-error: styles\/broken\.css/g) || []).length === 1, '[unparseable] named exactly once')
  expect(/not read for alias consumption/.test(out), '[unparseable] the headline carries it')
  expect(ret.skipped?.aliasScan?.[0]?.file === 'styles/broken.css', '[unparseable] the result object carries it')
  expect(ghosts(out).has('c'), '[unparseable] it contributes no consumption (nothing fabricated from error recovery)')

  // inside includePaths: the coverage pass already buckets it — no second report
  const tmp2 = project('unparseable-covered', {
    'styles/tokens.css': ':root{ --c:#654321; }\n',
    'components/a.css': '.a { margin: 0; }\n',
  }, { includePaths: ['components', 'styles'], tokenSources: ['styles/**/*.css'] })
  await capture(() => runStart({ root: tmp2 }))
  fs.writeFileSync(path.join(tmp2, 'styles/broken.css'), ':root{ --z: var(--c);\n')
  const r2 = await capture(() => runLint({ root: tmp2, audit: true }))
  expect((r2.out.match(/parse-error: styles\/broken\.css/g) || []).length === 1, '[unparseable-covered] a file the coverage pass already reported is not double-reported')
  expect(!r2.ret.skipped?.aliasScan, '[unparseable-covered] and is absent from the alias-scan list')
}

// ── 7. (a) last declaration with no `;` still counts ──
{
  const tmp = project('no-semicolon', {
    'styles/tokens.css': ':root{ --c:#111111; --text: var(--c) }\n',
    ...USE_TEXT,
  })
  const { out } = await audit(tmp)
  expect(!ghosts(out).has('c'), '[no-semicolon] a final alias with no trailing ; counts (the old regex needed one)')
}
// ── 8. (b) underscore in the referenced name: the full name is captured ──
{
  const tmp = project('underscore', {
    'styles/tokens.css': ':root{ --c:#111111; --c_d:#222222; --text: var(--c_d); }\n',
    ...USE_TEXT,
  })
  const { out } = await audit(tmp)
  expect(ghosts(out).has('c'), '[underscore] var(--c_d) consumes --c_d, not the prefix --c: --c is reported')
}
// ── 9. (c) a .less token source with a // comment alias ──
{
  const cfg = { includePaths: ['components'], tokenSources: ['styles/**/*.less'] }
  const tmp = project('less', {
    'styles/tokens.less': ':root{\n  --c:#654321;\n  // --a: var(--c);\n}\n',
    'components/a.css': '.a { margin: 0; }\n',
  }, cfg)
  const { out } = await audit(tmp)
  expect(ghosts(out).has('c'), '[less] a var() inside a // comment in a .less token source does not count')
  const real = project('less-real', {
    'styles/tokens.less': ':root{\n  --c:#654321;\n  --text: var(--c); // real\n}\n',
    ...USE_TEXT,
  }, cfg)
  const r = await audit(real)
  expect(!ghosts(r.out).has('c'), '[less] a real alias in a .less token source counts')
}
// ── 10. (d) a run whose only skip is an alias-scan skip is ⚠, not ✓ ──
{
  const tmp = project('clean-warn', {
    'styles/tokens.css': ':root{ --c:#111111; --text: var(--c); }\n',
    'components/a.css': '.a { color: var(--text); padding: 8px; }\n',
  })
  await capture(() => runStart({ root: tmp }))
  fs.writeFileSync(path.join(tmp, 'styles/broken.css'), ':root{ --z: 1;\n')
  const { out } = await capture(() => runLint({ root: tmp, audit: true }))
  expect(/⚠ ds-lint clean/.test(out) && !/✓ ds-lint clean/.test(out), `[clean-warn] otherwise-clean run prints ⚠, not ✓ — got: ${out.match(/ds-lint clean.*$/m) || out.trim().slice(0, 200)}`)
}
// ── 11. (e) an unreadable token source is reported once ──
{
  const tmp = project('unreadable', {
    'styles/tokens.css': ':root{ --c:#111111; }\n',
    'components/a.css': '.a { margin: 0; }\n',
  })
  await capture(() => runStart({ root: tmp }))
  const locked = path.join(tmp, 'styles/locked.css')
  fs.writeFileSync(locked, ':root{ --y: var(--c); }\n')
  fs.chmodSync(locked, 0o000)
  const { out, ret } = await capture(() => runLint({ root: tmp, audit: true }))
  fs.chmodSync(locked, 0o644)
  expect((out.match(/unreadable: styles\/locked\.css/g) || []).length === 1, '[unreadable] the unreadable token source is named exactly once')
  expect(ret.skipped?.aliasScan?.[0]?.reason === 'unreadable', '[unreadable] the result carries reason unreadable')
}
// ── 12. start and check agree: a quoted / url() var() consumes nothing on either side ──
{
  const tmp = project('agree', {
    'styles/tokens.css': ':root{ --c2:#111111; --c3:#222222; --lab: "var(--c2)"; --bg: url("x.svg#var(--c3)"); }\n',
    'components/a.css': '.a { margin: 0; }\n',
  })
  await capture(() => runStart({ root: tmp }))
  const idy = fs.readFileSync(path.join(tmp, '.dna/identity.yaml'), 'utf8')
  const tiered = (n) => new RegExp(`^\\s+${n}: \\{[^}]*tier:`, 'm').test(idy)
  const { out } = await capture(() => runLint({ root: tmp, audit: true }))
  expect(ghosts(out).has('c2') && ghosts(out).has('c3'), '[agree] check reports --c2 and --c3 as ghosts')
  expect(!tiered('c2') && !tiered('c3'), '[agree] start does not tier --c2/--c3 as consumed primitives either')
}

// ── 13. #404 — comment stripping in the alias scan is string- and url()-aware (#320) ──
// KILLS the #320 Reviewer's mutation G1: in `ghostAliasConsumption` (core/lint.mjs) replace
// `stripCssComments(decl.value, { remove: true })` with the string-blind
// `decl.value.replace(/\/\*[\s\S]*?\*\//g, "")`. A `/*` inside a quoted string or a `url()` is
// not the start of a comment, so the blind regex pairs it with a `*/` in ANOTHER string and
// deletes the `var()` between them: --x, --y and --z would be reported as ghosts although each
// is consumed by a token that is used.
{
  const tmp = project('string-comment', {
    'styles/tokens.css': ':root{ --x:#111111; --y:#222222; --z:#333333; --w:#444444; '
      + '--a: "/*" var(--x) "*/"; '           // a quoted /* … */ around a var()
      + '--b: url("/*") var(--y) "*/"; '      // a url() holding /*, closed by a later string
      + '--c: url(/*) var(--z) url(*/); '     // the same, unquoted
      + '--d: 1px /* var(--w) */; }\n',       // a REAL comment: --w stays a ghost
    'components/a.css': '.a { color: var(--a); background: var(--b); border-color: var(--c); margin: var(--d); }\n',
  })
  await capture(() => runStart({ root: tmp }))
  const idy = fs.readFileSync(path.join(tmp, '.dna/identity.yaml'), 'utf8')
  const tiered = (n) => new RegExp(`^\\s+${n}: \\{[^}]*tier:`, 'm').test(idy)
  const { out } = await capture(() => runLint({ root: tmp, audit: true }))
  const g = [...ghosts(out)].sort()
  expect(JSON.stringify(g) === JSON.stringify(['w']), `[string-comment] no ghost warning for --x, --y, --z (a quoted or url() "/*" is no comment); only --w, inside a real comment, is reported (got ${JSON.stringify(g)})`)
  expect(tiered('x') && tiered('y') && tiered('z') && !tiered('w'), '[string-comment] start agrees: --x, --y, --z are consumed primitives, --w is not')
}

console.log(failures ? `\n${failures} failure(s)` : '\nok')
process.exit(failures ? 1 : 0)
