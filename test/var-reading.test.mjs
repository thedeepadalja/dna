#!/usr/bin/env node
/**
 * Issue #396 — three places read a `var()` (or a value around one) differently from the
 * rest of the tool:
 *   1. the resolvers' reference rule (`STRICT_VAR_REF_SRC`) was `var(--name)` exactly, so
 *      `var( --ink)`, `var(--ink )` and `var(--ink, #000)` were not a use of `--ink` and
 *      `ghost-tokens` called a live token unused, while `dna start` read all three;
 *   2. `fontStack` handed a font-stack entry to `wholeVarRefName` with its comments in it, so
 *      `var(/*c*\/--font-base)` was an unknown entry and `dna start` recorded no font;
 *   3. the DTCG/CSS comparison (`cssEntry`) tested relative-colour syntax on the value with
 *      comments in it, so it named the wrong cause.
 * The Lead decided (on the issue) that `var(--ink, <fallback>)` counts as a use of `--ink`;
 * the fallback's own colour is still linted as it was.
 *
 * Covers: the shared rule (what it accepts, what it must not); each repro through the real
 * CLI; `dna start` and `dna check` agreeing on what counts as a reference (#247); the
 * fallback's own finding unchanged; a name never running into the text after it.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { strictVarRefNames, firstStrictVarRefName, varRefNames } from '../core/custom-props.mjs'
import { fontStack } from '../core/fonts.mjs'
import { parseIdentityText } from '../core/identity.mjs'
import { setEngine } from '../core/engine.mjs'
// #694: learned is the default engine now; this test is about the old engine's behaviour, so it pins it
setEngine('old')
import { oldEngine } from './fixtures/old-engine.mjs'

const DNA_BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'dna.mjs')
const stripAllow = (t) => t.replace(/ \(or dna allow [^\n]*? --why "<reason>"\)/g, '').replace(/; or dna allow [^\n]*? --why "<reason>"\)/g, ')') // #666: the closing option is asserted in test/spec-value-path.test.mjs
let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
const J = (v) => JSON.stringify(v)
const same = (a, b) => J(a) === J(b)
console.log('\nvar-reading (issue #396) — one var() rule, a comment in a font stack, a commented relative colour')

const tmps = []
const mk = (name) => { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `dna-varread-${name}-`))); tmps.push(d); return d }
const w = (root, rel, text) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), text) }
const dnaIn = (root) => (...args) => {
  const r = spawnSync(process.execPath, [DNA_BIN, ...oldEngine(args)], { cwd: root, encoding: 'utf8' })
  return { out: r.stdout, err: r.stderr, code: r.status }
}
const ghosts = (out) => new Set([...out.matchAll(/ghost-tokens\s+--([\w-]+)/g)].map((m) => m[1]))

// ── 1. the shared rule ──
{
  const names = (s) => strictVarRefNames(s)
  expect(same(names('var(--a)'), ['a']), '[rule] var(--a) is a reference to a')
  expect(same(names('var( --a)'), ['a']), '[rule] whitespace after var( is allowed')
  expect(same(names('var(--a )'), ['a']), '[rule] whitespace before ) is allowed')
  expect(same(names('var(\n  --a\t)'), ['a']), '[rule] a newline and a tab are CSS whitespace')
  expect(same(names('var(--a, #000)'), ['a']), '[rule] a fallback is allowed: the call still reads a')
  expect(same(names('var(--a,)'), ['a']), '[rule] an empty fallback is allowed')
  expect(same(names('var( --a , 1px )'), ['a']), '[rule] whitespace around the name and a fallback together')
  expect(same(names('var(--a, var(--b))'), ['a', 'b']), '[rule] a var() inside a fallback is a reference of its own')
  expect(same(names('var(--a-b)'), ['a-b']) && names('var(--a-b)').indexOf('a') === -1, '[rule] var(--a-b) is a-b, never a')
  expect(same(names('var(--a b)'), []), '[rule] a name followed by more text before ) is no reference')
  expect(same(names('var(--a-)'), ['a-']), '[rule] a trailing dash belongs to the name')
  expect(same(names('var(--a\\:b)'), []) && same(names('var(--a\\:b, 1px)'), []), '[rule] an escaped name is never read as its prefix, with or without a fallback')
  expect(same(names('var(--a )'), []), '[rule] U+00A0 after a name is a character of another name, not whitespace')
  expect(same(names('var(--a'), []) && same(names('var(--'), []) && same(names('var()'), []), '[rule] an unterminated call or an empty name is no reference')
  expect(same(names('var(--a)b'), ['a']), '[rule] text after the closing ) is outside the call (as before)')
  expect(firstStrictVarRefName('x var( --a, 1) var(--b)') === 'a', '[rule] firstStrictVarRefName reads the first')
  expect(same(names('var(--Upper, 1) var(--_p ) var(--9c)'), ['Upper', '_p', '9c']), '[rule] the one name rule: case, underscore, leading digit')
  // the loose rule is untouched
  expect(same(varRefNames('var( --a, 1) var(--b-c)'), ['a', 'b-c']), '[rule] the loose rule reads as before')
}

// ── 2. repro 1: ghost-tokens through the CLI, and start/check agreement (#247) ──
const SPELLINGS = ['var(--ink)', 'var( --ink)', 'var(--ink )', 'var( --ink )', 'var(--ink, #000)', 'var(--ink,#000)', 'var( --ink , 1px )']
const ghostProject = (name, use, extra = '') => {
  const root = mk(name)
  w(root, 'ds-lint.config.json', J({ includePaths: ['ui'], tokenSources: ['styles/**/*.css'] }))
  w(root, 'styles/tokens.css', `:root{--ink:#111111;${extra}}\n`)
  w(root, 'ui/a.css', `.a{color: ${use}}\n`)
  const dna = dnaIn(root)
  const start = dna('start', '--yes')
  const check = dna('check', '--audit', '--only=lint')
  return { root, start, check }
}
for (const sp of SPELLINGS) {
  const p = ghostProject('ghost', sp)
  expect(p.start.code === 0 && p.check.code === 0, `[repro 1] ${sp}: start and check ran`)
  expect(!ghosts(p.check.out).has('ink'), `[repro 1] ${sp}: --ink is a use, no ghost-tokens finding (got ${J([...ghosts(p.check.out)])})`)
}
{
  // the control: a token nothing references is still a ghost
  const p = ghostProject('ghost-control', 'red')
  expect(ghosts(p.check.out).has('ink'), '[repro 1] control: an unreferenced --ink is still reported')
  // a name never runs into the text after it
  const q = ghostProject('ghost-run', 'var(--ink-2)')
  expect(ghosts(q.check.out).has('ink'), '[repro 1] var(--ink-2) is not a use of --ink')
  const r = ghostProject('ghost-run2', 'var(--ink b)')
  expect(ghosts(r.check.out).has('ink'), '[repro 1] var(--ink b) is not a use of --ink')
}
{
  // the fallback's own colour is linted as it was: a literal in a fallback that is not in the
  // identity is still named a `var() fallback`, whichever way the call is spelled
  for (const sp of ['var(--ink, #123456)', 'var( --ink, #123456)', 'var(--ink , #123456 )']) {
    const p = ghostProject('fallback', 'var(--ink)')
    w(p.root, 'ui/b.css', `.b{color: ${sp}}\n`)
    const check = dnaIn(p.root)('check', '--audit', '--only=lint')
    const lines = check.out.split('\n').filter((l) => /color-family-allowlist/.test(l))
    expect(lines.length === 1 && /\(var\(\) fallback #123456\)/.test(lines[0]), `[fallback] ${sp}: the fallback's colour keeps its var() fallback finding (${J(lines.map((l) => l.trim()))})`)
    expect(!ghosts(check.out).has('ink'), `[fallback] ${sp}: and --ink is a use`)
  }
}
{
  // start/check agreement (#247) on one pair of files. `--text-body` is used only as
  // `var( --text-body)` and `var(--text-body, #000)`. `dna start` reads a use of it (the role
  // name `text-` + a use in code makes it a semantic token), and `dna check` must read the same
  // use: before #396 the resolvers did not, and ghost-tokens called the token unused.
  const root = mk('agree')
  w(root, 'ds-lint.config.json', J({ includePaths: ['ui'], tokenSources: ['styles/**/*.css'] }))
  w(root, 'styles/tokens.css', ':root{--text-body:#111111}\n')
  w(root, 'ui/a.css', '.a{color: var( --text-body)}\n.b{color: var(--text-body, #000)}\n')
  const dna = dnaIn(root)
  const start = dna('start', '--yes')
  const check = dna('check', '--audit', '--only=lint')
  const id = fs.readFileSync(path.join(root, '.dna/identity.yaml'), 'utf8')
  expect(start.code === 0 && /text-body:.*tier: semantic/.test(id), `[agree] start records text-body as a used (semantic) token (got ${J(id.split('\n').filter((l) => /text-body/.test(l)).map((l) => l.trim()))})`)
  expect(check.code === 0 && !ghosts(check.out).has('text-body'), `[agree] check, on the same files, calls --text-body used: no ghost-tokens (got ${J([...ghosts(check.out)])})`)
}

// ── 3. repro 2: a comment inside a font stack's var() ──
{
  const stack = (v) => fontStack(v)
  expect(same(stack('var(/*c*/--font-base), sans-serif')?.items, [{ type: 'var', name: 'font-base' }, { type: 'generic', name: 'sans-serif' }]), '[repro 2] fontStack reads var(/*c*/--font-base) as a var entry')
  const a = J(stack('var(/*c*/--font-base), sans-serif'))
  expect(a === J(stack('var(--font-base), sans-serif')), '[repro 2] the stack reads as it does without the comment')
  expect(J(stack('var(--font-base/*c*/, "Inter"), serif')) === J(stack('var(--font-base, "Inter"), serif')), '[repro 2] a comment before the fallback, too')
  expect(stack('var(/*c*/--font-base), sans-serif').known === true, '[repro 2] the stack is known')
  expect(same(stack('"A/*not a comment*/", serif').items[0], { type: 'family', name: 'A/*not a comment*/' }), '[repro 2] a quoted family keeps text that looks like a comment')
  const root = mk('font')
  w(root, 'ds-lint.config.json', J({ includePaths: ['ui'], tokenSources: ['styles/**/*.css'] }))
  w(root, 'styles/tokens.css', ':root{--font-base:"Inter", sans-serif; --font-body: var(/*c*/--font-base), sans-serif}\n')
  w(root, 'ui/a.css', '.a{font-family: var(--font-body)}\n')
  const start = dnaIn(root)('start', '--yes')
  expect(start.code === 0 && !/unclassified-value/.test(start.out), `[repro 2] no unclassified-value line (got ${J(start.out.split('\n').filter((l) => /unclassified/.test(l)))})`)
  expect(/fonts:\s*1 declared/.test(start.out), '[repro 2] fonts: 1 declared')
  // the same project without the comment: the same identity
  const root2 = mk('font-nocomment')
  w(root2, 'ds-lint.config.json', J({ includePaths: ['ui'], tokenSources: ['styles/**/*.css'] }))
  w(root2, 'styles/tokens.css', ':root{--font-base:"Inter", sans-serif; --font-body: var(--font-base), sans-serif}\n')
  w(root2, 'ui/a.css', '.a{font-family: var(--font-body)}\n')
  const start2 = dnaIn(root2)('start', '--yes')
  const fontsOf = (r) => J(parseIdentityText(fs.readFileSync(path.join(r, '.dna/identity.yaml'), 'utf8')).fonts)
  expect(fontsOf(root) === fontsOf(root2) && start.out.replace(/dna-varread-[\w-]+/g, '') === start2.out.replace(/dna-varread-[\w-]+/g, ''), '[repro 2] the same fonts block and the same start output as without the comment')
  // check agrees: the family in use is the recorded one, no font-family-allowlist finding
  const check = dnaIn(root)('check', '--audit', '--only=lint')
  expect(!/font-family-allowlist/.test(check.out), '[repro 2] check raises no font-family-allowlist finding for it (start/check agree)')
}

{
  // #396: a comment anywhere in a font stack is not part of a family or a name. It is blanked to
  // spaces, so `Alpha/**/Sans` is "Alpha Sans" (CSS), never "AlphaSans".
  const families = (value) => fontStack(value)?.items.map((i) => i.name ?? i.type)
  expect(same(families('Inter/*c*/, sans-serif'), ['Inter', 'sans-serif']), '[fonts] Inter/*c*/ is Inter')
  expect(same(families('"Inter"/*c*/, sans-serif'), ['Inter', 'sans-serif']), '[fonts] "Inter"/*c*/ is Inter')
  expect(same(families('Alpha/**/Sans, serif'), ['Alpha Sans', 'serif']), '[fonts] Alpha/**/Sans is "Alpha Sans"')
  expect(same(families('/*c*/ Inter /*d*/ , serif /*e*/'), ['Inter', 'serif']), '[fonts] comments around entries')
  expect(same(families('"A/*x*/B", serif'), ['A/*x*/B', 'serif']), '[fonts] a quoted family keeps text that looks like a comment')
  const fontsIdentity = (name, value) => {
    const root = mk(name)
    w(root, 'ds-lint.config.json', J({ includePaths: ['ui'], tokenSources: ['styles/**/*.css'] }))
    w(root, 'styles/tokens.css', `:root{--font-body: ${value}}\n`)
    w(root, 'ui/a.css', '.a{font-family: var(--font-body)}\n')
    const start = dnaIn(root)('start', '--yes')
    const fonts = parseIdentityText(fs.readFileSync(path.join(root, '.dna/identity.yaml'), 'utf8')).fonts ?? {}
    return { root, start, names: Object.values(fonts).map((e) => e.value) }
  }
  for (const [value, want] of [['Inter/*c*/, sans-serif', 'Inter'], ['"Inter"/*c*/, sans-serif', 'Inter'], ['Alpha/**/Sans, serif', 'Alpha Sans']]) {
    const p = fontsIdentity('fonts', value)
    expect(!/unclassified-value/.test(p.start.out) && same(p.names, [want]), `[fonts] --font-body: ${value} records ${want} and no skip line (got ${J(p.names)})`)
  }
  // check reads the same stack: the comment does not hide a family outside the identity
  const p = fontsIdentity('fonts-check', 'Inter, sans-serif')
  w(p.root, 'ui/c.css', '.c{font-family: "Other"/*c*/, serif}\n.d{font-family: "Inter"/*c*/, serif}\n.e{font-family: Other, serif}\n')
  const check = dnaIn(p.root)('check', '--audit', '--only=lint')
  const hits = check.out.split('\n').filter((l) => /font-family-allowlist/.test(l) && /^\s+(warn|ERROR)\s/.test(l))
  expect(hits.length === 2 && hits.some((l) => l.includes('ui/c.css:1')) && hits.some((l) => l.includes('ui/c.css:3')), `[fonts] check warns font-family-allowlist for "Other"/*c*/, serif as for Other, serif, and "Inter"/*c*/ is clean (got ${J(hits.map((l) => l.trim()))})`)
}

// ── 4. repro 3: a commented relative colour beside a DTCG token ──
{
  const mkRel = (name, value) => {
    const root = mk(name)
    w(root, 'ds-lint.config.json', J({ includePaths: ['ui'], tokenSources: ['styles/**/*.css', 'tokens/**/*.json'] }))
    w(root, 'styles/tokens.css', `:root{--x: ${value}}\n`)
    w(root, 'ui/a.css', '.a{color: var(--x); padding:8px}\n')
    w(root, 'tokens/x.tokens.json', '{"x":{"$type":"color","$value":"#a1b2c3"}}\n')
    return dnaIn(root)('start', '--yes')
  }
  const REL = 'its value is relative colour syntax, which dna records no value for'
  const withC = mkRel('rel-comment', 'rgb(/*a*/from #a1b2c3 r g b)')
  const without = mkRel('rel-plain', 'rgb(from #a1b2c3 r g b)')
  const line = (o) => o.split('\n').find((l) => l.includes('recorded from DTCG token x')) ?? ''
  expect(line(withC.out) !== '' && line(withC.out).includes(REL), `[repro 3] a commented relative colour gives the relative-colour reason (got ${J(line(withC.out).trim())})`)
  expect(!/is not a colour or a length dna reads/.test(withC.out), '[repro 3] never the "not a colour or a length" reason')
  expect(line(withC.out).split(', and its value')[1] === line(without.out).split(', and its value')[1] && line(without.out).includes(REL), '[repro 3] the reason is the one the value gets without the comment')
}

// ── 5. each resolver call site, alone (#396) ──
// The four uses of STRICT_VAR_REF_SRC in core/resolvers.mjs each read a var() with a space or a
// fallback; each assertion below fails when only that one site goes back to `var(--name)` exactly.
{
  const root = mk('sites')
  w(root, 'ds-lint.config.json', J({ includePaths: ['ui'], tokenSources: ['styles/**/*.css'], rules: { 'prefer-semantic': { severity: 'warn' } } }))
  w(root, 'styles/tokens.css', ':root{--blue-500:#3366ff;--color-accent:var(--blue-500);--a:#123456;--dur:200ms;--used:#222222}\n')
  w(root, 'ui/used.css', '.u{color:var(--used); border-color:var(--color-accent)}\n')
  const dna = dnaIn(root)
  dna('start', '--yes')
  w(root, 'ui/apply.css', '.t{@apply bg-[var(--a,#123456)];}\n') // line 282: a Tailwind arbitrary value
  w(root, 'ui/trans.css', '.d{transition: opacity var(--dur, 200ms)}\n') // line 774: a property no kind classifies
  w(root, 'ui/grad.css', '.g{background: linear-gradient(var(--blue-500, #fff), red)}\n') // line 530: a gradient stop
  w(root, 'ui/col.css', '.c{color: var(--blue-500, #000)}\n') // line 565: a whole colour value
  const check = dna('check', '--audit', '--only=lint')
  const g = ghosts(check.out)
  expect(!g.has('a'), `[site 282] bg-[var(--a,#123456)] in @apply is a use of --a (got ghosts ${J([...g])})`)
  expect(!g.has('dur'), `[site 774] opacity var(--dur, 200ms) is a use of --dur (got ghosts ${J([...g])})`)
  const lines = check.out.split('\n').map((l) => l.trim())
  expect(lines.some((l) => l.endsWith('background: linear-gradient(var(--blue-500, #fff), red) → use color-accent')), `[site 530] a gradient stop var(--blue-500, #fff) is read: prefer-semantic names color-accent (got ${J(lines.filter((l) => l.includes('ui/grad.css')))})`)
  expect(lines.some((l) => l.endsWith('color: var(--blue-500, #000) → use color-accent')), `[site 565] color: var(--blue-500, #000) is read: prefer-semantic names color-accent (got ${J(lines.filter((l) => l.includes('ui/col.css')))})`)
}

// ── 6. the accepted side effect: a reference that is now read, and the fallback's literal named beside it ──
{
  const root = mk('side')
  w(root, 'ds-lint.config.json', J({ includePaths: ['ui'], tokenSources: ['styles/**/*.css'] }))
  w(root, 'styles/tokens.css', ':root{--c:#654321}\n')
  w(root, 'ui/seed.css', '.s{color:var(--c)}\n')
  const dna = dnaIn(root)
  dna('start', '--yes')
  w(root, 'ui/a.css', '.k{border:1px solid var(--c, #123456)}\n.m{box-shadow: 0 0 2px var(--c, #123456), 0 0 1px #abcdef}\n')
  w(root, 'ui/b.js', "export const s = { border: '1px solid var(--c, #123456)', boxShadow: '0 0 2px var(--c, #123456), 0 0 1px #abcdef' }\n")
  const check = dna('check', '--audit', '--only=lint')
  const found = check.out.split('\n').map((l) => l.trim()).filter((l) => l.startsWith('ERROR') && l.includes('color-family-allowlist')).map((l) => stripAllow(l.replace(/^ERROR\s+color-family-allowlist\s+/, '')))
  const want = [
    'ui/a.css:1  border: 1px solid var(--c, #123456) (var() fallback #123456)',
    'ui/a.css:2  box-shadow: 0 0 2px var(--c, #123456), 0 0 1px #abcdef (var() fallback #123456)',
    'ui/a.css:2  box-shadow: 0 0 2px var(--c, #123456), 0 0 1px #abcdef (colour #abcdef)',
    'ui/b.js:1  border: 1px solid var(--c, #123456) (var() fallback #123456)',
    'ui/b.js:1  boxShadow: 0 0 2px var(--c, #123456), 0 0 1px #abcdef (var() fallback #123456)',
    'ui/b.js:1  boxShadow: 0 0 2px var(--c, #123456), 0 0 1px #abcdef (colour #abcdef)',
  ]
  expect(same(found, want), `[side] a border and a box-shadow with a var() fallback, in CSS and in a JS style object, are labelled (got ${J(found)})`)
  expect(!ghosts(check.out).has('c'), '[side] --c is a use')
}

for (const d of tmps) fs.rmSync(d, { recursive: true, force: true })
console.log(failures ? `\n✗ var-reading: ${failures} failure(s)` : '\n✓ var-reading: all checks passed')
process.exit(failures ? 1 : 0)
