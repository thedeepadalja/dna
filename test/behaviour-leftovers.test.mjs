#!/usr/bin/env node
/**
 * Issue #443 — seven behaviour leftovers from the #396/#397/#408/#425 reviews.
 *
 *  1. An adopted spacing step with a NEGATIVE value (`nudge: { value: "-6" }`, written by hand)
 *     was never named by `dna resolve` / `dna_resolve`: stored under the signed px, looked up by
 *     magnitude. It is named now; every other answer is unchanged.
 *  2. A font usage whose FIRST entry dna does not read (`$brand`, `@brand`, a token that is not a
 *     family name) gave no line from `dna check`. It is now a `font-primary-unread` value skip, by
 *     file and line. Its fallbacks are still not judged (which family is primary is unknown).
 *  3. `dna start` (tiers, aliases, the hsl(var()) scan, consumption) and `dna check`'s alias and
 *     config-reference scans read `var()` by a looser rule than the usage reader (#247):
 *     `var(--a b)` and a U+00A0 before a name were references there. One rule now (#396's).
 *  4. A comment in the `font:` shorthand hid the family (`12px/*c*\/Other, serif`).
 *  5. MCP `dna_check` with `only: [...]` (lint excluded) returned no findings or summary; it now
 *     returns those of the steps that ran (Lead decision).
 *  6. A JS/TS file `dna start` reads through a symbolic link was called "not read for the
 *     identity" by doctor's unscanned-styles note.
 *  7. Doctor's "still reads" note for a file named in NFD, pinned WITHOUT git (a directory walk),
 *     so the NFC lookup is what keeps it.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { runLint, runResolve, runStart, formatResolve } from '../core/index.mjs'
import { varRefNames, firstVarRefName, strictVarRefNames, wholeVarRefName } from '../core/custom-props.mjs'
import { fontShorthandFamily } from '../core/fonts.mjs'
import { resolveToolGroup } from '../mcp/tools/resolve-tools.mjs'
import { checkToolGroup } from '../mcp/tools/check-tools.mjs'
import { setEngine } from '../core/engine.mjs'
// #694: learned is the default engine now; this test is about the old engine's behaviour, so it pins it
setEngine('old')

const HERE = path.dirname(fileURLToPath(import.meta.url))
const DNA_BIN = path.join(HERE, '..', 'bin', 'dna.mjs')
const ABSENT_LOADER = path.join(HERE, 'fixtures', 'absent-ts-loader.mjs')
const MCP_CHILD = path.join(HERE, 'fixtures', 'doctor-mcp-child.mjs')
let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
const J = JSON.stringify
const tmps = []
const mk = (name) => { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `dna-443-${name}-`))); tmps.push(d); return d }
const w = (root, rel, text) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), text) }
const quiet = async (fn) => { const orig = console.log; console.log = () => {}; try { return await fn() } finally { console.log = orig } }
const capture = async (fn) => { const orig = console.log; let out = ''; console.log = (...a) => { out += a.join(' ') + '\n' }; try { const ret = await fn(); return { out, ret } } finally { console.log = orig } }
const fakeServer = () => ({ tools: {}, tool(name, _d, _s, handler) { this.tools[name] = handler } })
const parse = (res) => JSON.parse(res.content[0].text)
const NB = ' '

console.log('\n#443 — behaviour leftovers: negative adopted spacing, unread first font entry, one var() rule, font shorthand comments, MCP only-runs, doctor through links, NFD without git')

// ── 1. a negative adopted spacing step is named by dna resolve and dna_resolve ────────────────
console.log('\n1. negative adopted spacing step')
{
  const root = mk('neg')
  w(root, '.dna/identity.yaml', `palette:
  primary: { value: "#0F172A", from: code }
scales:
  spacingScale: [4, 6, 8, 14]
  spacingScaleAdopted:
    nudge: { value: "-6", from: "dna allow" }
    gutter: { value: "14", from: "dna allow" }
families:
  allowed: []
`)
  const neg = await runResolve({ root, value: '-6px' })
  expect(J(neg.matches) === J([{ axis: 'spacing', token: 'nudge' }]), `[1] dna resolve -6px names the adopted step "nudge" (got ${J(neg.matches)})`)
  const pos = await runResolve({ root, value: '6px' })
  expect(J(pos.matches) === J([{ axis: 'spacing', token: 'nudge' }]), `[1] 6px (its magnitude) names it too, as the spacing rule reads a step by magnitude (got ${J(pos.matches)})`)
  expect(formatResolve(neg) === `✓ '-6px' resolves to:\n    spacing  nudge`, `[1] the text answer names it (got ${J(formatResolve(neg))})`)
  const srv = fakeServer()
  resolveToolGroup.register(srv, async () => ({ root }))
  const mcp = parse(await srv.tools.dna_resolve({ value: '-6px', cwd: root }))
  expect(J(mcp.matches) === J([{ axis: 'spacing', token: 'nudge' }]), `[1] dna_resolve names it (got ${J(mcp.matches)})`)
  // unchanged answers
  expect(formatResolve(await runResolve({ root, value: '14px' })) === `✓ '14px' resolves to:\n    spacing  gutter`, '[1] a positive adopted step: unchanged')
  expect(formatResolve(await runResolve({ root, value: '-14px' })) === `✓ '-14px' resolves to:\n    spacing  gutter`, '[1] a negative query of a positive step: unchanged')
  expect(formatResolve(await runResolve({ root, value: '4px' })) === `✓ '4px' resolves to:\n    spacing  (on the spacing scale — 4px)`, '[1] an unnamed step: unchanged')
  // the same adopted name at the same magnitude, once
  w(root, '.dna/identity.yaml', `palette:
  primary: { value: "#0F172A", from: code }
scales:
  spacingScale: [6]
  spacingScaleAdopted:
    nudge: { value: "-6", from: "dna allow" }
    nudge2: { value: "6", from: "dna allow" }
families:
  allowed: []
`)
  const both = await runResolve({ root, value: '6px' })
  expect(J(both.matches) === J([{ axis: 'spacing', token: 'nudge' }, { axis: 'spacing', token: 'nudge2' }]), `[1] a negative and a positive step at one magnitude: both named, sorted (got ${J(both.matches)})`)
}
{
  // Lead decision: dna check's prefer-token-class names the same holder dna resolve names
  const root = mk('neg-check')
  w(root, '.dna/identity.yaml', `palette:
  primary: { value: "#0F172A", from: code }
scales:
  spacingScale: [4, 6, 8]
  spacingScaleAdopted:
    nudge: { value: "-6", from: "dna allow" }
families:
  allowed: []
`)
  w(root, 'src/App.tsx', 'export const A = () => <div className="-m-[6px] m-[8px]" />\n') // generic-ok: test fixture path
  const ret = await quiet(() => runLint({ root, audit: true }))
  const ptc = ret.warnings.filter((x) => x.rule === 'prefer-token-class').map((x) => x.value)
  expect(ptc.includes('-m-[6px] → use your "nudge" spacing step (6px) instead of the arbitrary class'), `[1, check] -m-[6px] → use your "nudge" spacing step (6px) (got ${J(ptc)})`)
  expect(ptc.includes('m-[8px] → use your 8px spacing step instead of the arbitrary class'), '[1, check] an unnamed step: unchanged')
  const r = await runResolve({ root, value: '-6px' })
  expect(J(r.matches) === J([{ axis: 'spacing', token: 'nudge' }]), '[1] and dna resolve names the same holder')
}

// ── 2. a font stack whose first entry dna does not read is named ───────────────────────────────
console.log('\n2. unread first font entry')
const FONT_ID = `palette:
  primary: { value: "#0F172A", from: code }
fonts:
  inter: { value: "Inter", from: code }
families:
  allowed: []
`
const fontProject = (name, css, extra = {}) => {
  const root = mk(name)
  w(root, 'ds-lint.config.json', J({ includePaths: ['src'], tokenSources: ['src/a.scss'], ...extra })) // generic-ok: test fixture path
  w(root, '.dna/identity.yaml', FONT_ID)
  w(root, 'src/a.scss', css) // generic-ok: test fixture path
  return root
}
const UNREAD = 'font-primary-unread'
{
  const root = fontProject('font-unread', `:root { --font-body: "Inter", sans-serif; --font-odd: 12 Other, serif; --font-gen: system-ui, var(--font-odd); }
.k { font-family: var(--font-body); }
.d { font-family: $brand, Other, serif; }
.e { font: 12px @brand, serif; }
.v { font-family: var(--font-odd); }
.g { font-family: var(--font-gen); }
.u { font-family: var(--nowhere), Other; }
.ok { font-family: Inter, serif; }
.a { font: 12px Other, serif; }
`)
  const { out, ret } = await capture(() => runLint({ root, audit: true }))
  const vals = ret.skipped?.values ?? []
  const unread = vals.filter((v) => v.reason === UNREAD)
  expect(J(unread.map((v) => [v.line, v.value, v.via ?? null])) === J([[3, 'font-family: $brand, Other, serif', null], [4, 'font: 12px @brand, serif', null], [5, 'font-family: var(--font-odd)', 'font-odd'], [6, 'font-family: var(--font-gen)', 'font-odd']]), `[2] each usage with an unread first entry is a ${UNREAD} value skip, by line, with the declaration it is in (got ${J(unread)})`)
  expect(ret.skipped?.valuesByReason?.[UNREAD] === 4 && ret.skipped?.valueCount === 4, `[2] counted (got ${J(ret.skipped?.valuesByReason)})`)
  expect(out.includes(`· 4 value(s) not resolved (4 ${UNREAD})`), `[2] the headline counts them (got ${J(out.split('\n').find((l) => l.includes('ds-lint —')))})`)
  const line = `  ⚠ ${UNREAD}: src/a.scss:3 — font-family: $brand, Other, serif: the first entry that is not a generic family is one dna does not read (a $variable, an @variable, a token that is not a family name, or a function other than var()), so the primary family is unknown and font-family-allowlist did not judge this usage or its fallbacks; write the family itself first (or a var() of a custom property your tokenSources declare) to have it checked`
  expect(out.split('\n').includes(line), `[2] one line names the file, the line, the value, why and the fix (got ${J(out.split('\n').filter((l) => l.includes(UNREAD)))})`)
  expect(out.includes(`  ⚠ ${UNREAD}: src/a.scss:5 — font-family: var(--font-odd): the first entry that is not a generic family (in the declaration of --font-odd) is one`), '[2] reached through var(): the line names the declaration that holds the entry')
  const allow = ret.warnings.filter((x) => x.rule === 'font-family-allowlist')
  expect(J(allow.map((x) => x.line)) === J([9]), `[2] the fallbacks are not judged: only the usage whose primary family is "Other" warns (got ${J(allow.map((x) => [x.line, x.value]))})`)
  expect(!unread.some((v) => v.line === 7), '[2] a var() dna cannot resolve keeps its documented reading: no line')
  // the rule off, or no fonts block: no line, the run as before
  const off = fontProject('font-off', '.d { font-family: $brand, serif; }\n', { rules: { 'font-family-allowlist': { severity: 'off' } } })
  const offRet = await quiet(() => runLint({ root: off, audit: true }))
  expect(!offRet.skipped, `[2] font-family-allowlist off: no skip (got ${J(offRet.skipped)})`)
  const noBlock = fontProject('font-noblock', '.d { font-family: $brand, serif; }\n')
  w(noBlock, '.dna/identity.yaml', FONT_ID.replace(/fonts:\n.*\n/, ''))
  const nbRet = await quiet(() => runLint({ root: noBlock, audit: true }))
  expect(!nbRet.skipped, `[2] no fonts block (the rule is not running): no skip (got ${J(nbRet.skipped)})`)
  // MCP forwards it
  const srv = fakeServer()
  checkToolGroup.register(srv, async () => ({ root }))
  const payload = parse(await srv.tools.dna_check({ audit: true, cwd: root }))
  expect((payload.skipped?.values ?? []).filter((v) => v.reason === UNREAD).length === 4, '[2] dna_check carries the skips in skipped.values')
}

// ── 3. one var() rule for start and check ──────────────────────────────────────────────────────
console.log('\n3. one var() rule')
{
  expect(varRefNames('var(--a b)').length === 0 && firstVarRefName('var(--a b)') === null, '[3] var(--a b) is no reference')
  expect(varRefNames(`var(${NB}--a)`).length === 0 && varRefNames(`var(--a${NB})`).length === 0, '[3] a U+00A0 before or after the name: no reference')
  expect(wholeVarRefName(`var(${NB}--a)`) === null && wholeVarRefName(`var(--a${NB})`) === null, '[3] nor as a whole-value reference')
  expect(J(varRefNames('var( --a ) var(--b, 1px) var(\t--c\n) hsl(var(--d)/0.5)')) === J(['a', 'b', 'c', 'd']) && wholeVarRefName('var( --a , 2px)') === 'a', '[3] the valid spellings read as before')
  const sample = 'calc(var(--a) + var( --b, var(--c) )) var(--d e) var(--f ) var( --g) var(--h/**/)'
  expect(J(varRefNames(sample)) === J(strictVarRefNames(sample)), '[3] the scans read exactly what the usage reader reads')

  const project = (name, bad) => {
    const root = mk(name)
    w(root, 'ds-lint.config.json', J({ includePaths: ['src'], tokenSources: ['tokens/t.css', 'tailwind.config.js'], rules: {} })) // generic-ok: test fixture path
    w(root, 'tokens/t.css', bad
      ? `:root { --brand: #112233; --ink: #445566; --alias: var(--brand x); --nb: var(${NB}--ink); --text-sub: #778899; --surface: 0 0% 100%; }\n`
      : `:root { --brand: #112233; --ink: #445566; --alias: var( --brand ); --nb: var(--ink, #000); --text-sub: #778899; --surface: 0 0% 100%; }\n`)
    w(root, 'tailwind.config.js', `module.exports = { theme: { extend: { colors: { k: "var(--text-sub${bad ? ' x' : ''})" } } } }\n`) // generic-ok: test fixture path
    w(root, 'src/a.css', `.a { color: var(--text-sub${bad ? ' b' : ''}); padding: 8px; }\n`) // generic-ok: test fixture path
    w(root, 'src/B.tsx', `export const B = () => <div style={{ background: "hsl(var(--surface${bad ? ' x' : ''}))" }} />\n`) // generic-ok: test fixture path
    return root
  }
  const entry = (text, name) => text.split('\n').find((l) => l.startsWith(`  ${name}: `)) ?? null
  const bad = project('var-bad', true)
  await quiet(() => runStart({ yes: true, root: bad }))
  const badId = fs.readFileSync(path.join(bad, '.dna', 'identity.yaml'), 'utf8')
  expect(!/tier:/.test(entry(badId, 'brand')) && !/tier:/.test(entry(badId, 'ink')), `[3, start] var(--brand x) and var(U+00A0--ink) make no primitive (got ${J([entry(badId, 'brand'), entry(badId, 'ink')])})`)
  expect(entry(badId, 'nb') === null, `[3, start] --nb: var(U+00A0--ink) is not an alias recorded in the palette (got ${J(entry(badId, 'nb'))})`)
  expect(!/tier:/.test(entry(badId, 'text-sub')), `[3, start] var(--text-sub b) in use and in the theme config is no consumption, so no semantic tier (got ${J(entry(badId, 'text-sub'))})`)
  expect(entry(badId, 'surface') === null, `[3, start] hsl(var(--surface x)) does not corroborate --surface as a colour (got ${J(entry(badId, 'surface'))})`)
  const badLint = await quiet(() => runLint({ root: bad, audit: true }))
  const ghosts = badLint.warnings.filter((x) => x.rule === 'ghost-tokens').map((x) => x.value).sort()
  expect(['--brand', '--ink', '--text-sub'].every((g) => ghosts.includes(g)), `[3, check] and dna check agrees: those tokens are unused (ghost-tokens) (got ${J(ghosts)})`)
  const good = project('var-good', false)
  await quiet(() => runStart({ yes: true, root: good }))
  const goodId = fs.readFileSync(path.join(good, '.dna', 'identity.yaml'), 'utf8')
  expect(/tier: primitive/.test(entry(goodId, 'brand')) && /tier: primitive/.test(entry(goodId, 'ink')) && /tier: semantic/.test(entry(goodId, 'nb')) && /tier: semantic/.test(entry(goodId, 'text-sub')) && entry(goodId, 'surface') !== null, `[3, start] the valid spellings are read as before (got ${J(['brand', 'ink', 'nb', 'text-sub', 'surface'].map((n) => entry(goodId, n)))})`)
  const goodLint = await quiet(() => runLint({ root: good, audit: true }))
  expect(!goodLint.warnings.some((x) => x.rule === 'ghost-tokens' && ['--brand', '--ink', '--text-sub'].includes(x.value)), '[3, check] and are used')
}
{
  // a CSS comment is whitespace inside var(), in the raw-text scans too (Lead decision)
  expect(J(varRefNames('var(/*x*/--a/**/) var( /* y */ --b /* z */, 1px) var(--c/*\n*/)')) === J(['a', 'b', 'c']), '[3, comments] var(/*x*/--a/**/): a comment where whitespace may stand is whitespace')
  expect(varRefNames('var(--a/**/b)').length === 0 && varRefNames('var(--a/* never closed)').length === 0, '[3, comments] var(--a/**/b) and an unclosed comment: no reference')
  // without a comment the rule matches exactly as the #396 rule did (pinned against its own source)
  const OLD_STRICT = new RegExp(String.raw`var\([ \t\r\n\f]*--((?:[A-Za-z0-9_-]|(?!\s)[^\u0000-\u007F])+)(?!(?:[A-Za-z0-9_-]|(?!\s)[^\u0000-\u007F])|\\)[ \t\r\n\f]*(?=[,)])`, 'g')
  const texts = ['var(--a)', 'var( --a )', 'var(\t--a\n, 1px)', 'calc(var(--a) + var( --b, var(--c) ))', 'var(--a b)', `var(${NB}--a)`, `var(--a${NB})`, 'var(--a\\:b)', 'hsl(var(--a)/0.5)', 'var(--Upper)', 'var(--9x,)', 'var(--', 'var(--a', '"var(--brand" + ")"', 'var(--é) var(--a-b-c)']
  const same = texts.every((t) => J(varRefNames(t)) === J([...t.matchAll(OLD_STRICT)].map((m) => m[1])))
  expect(same, '[3, comments] text with no comment: every spelling reads as before')
  const root = mk('var-comment')
  w(root, 'ds-lint.config.json', J({ includePaths: ['src'], tokenSources: ['tokens/t.css', 'tailwind.config.js'], rules: {} })) // generic-ok: test fixture path
  w(root, 'tokens/t.css', ':root { --cfg: #123456; --text-js: #654321; }\n')
  w(root, 'tailwind.config.js', 'module.exports = { theme: { extend: { colors: { k: "var(--cfg/**/)" } } } }\n') // generic-ok: test fixture path
  w(root, 'src/C.tsx', 'export const C = () => <div style={{ color: "var(--text-js/**/)" }} />\n') // generic-ok: test fixture path
  await quiet(() => runStart({ yes: true, root }))
  const id = fs.readFileSync(path.join(root, '.dna', 'identity.yaml'), 'utf8')
  expect(/^\s+text-js: .*tier: semantic/m.test(id), `[3, comments, start] var(--text-js/**/) in JS/TS is consumption: --text-js is semantic (got ${J(id.split('\n').find((l) => l.includes('text-js:')))})`)
  const ret = await quiet(() => runLint({ root, audit: true }))
  const ghosts = ret.warnings.filter((x) => x.rule === 'ghost-tokens').map((x) => x.value)
  expect(!ghosts.includes('--cfg') && !ghosts.includes('--text-js'), `[3, comments, check] var(--cfg/**/) in the theme config and var(--text-js/**/) in use are not ghosts (got ${J(ghosts)})`)
}
{
  // a run of comments must not backtrack: `var(` + 40 × `/**/` + `!` (an exponential regex took
  // 10 s at 28). Both runs are in a child with a hard timeout, so a regression fails, never hangs;
  // the bounds are generous (the real cost is a few ms, plus process start-up for dna start).
  const RUN = `var(${'/**/'.repeat(40)}!`
  const lib = path.join(HERE, '..', 'core', 'custom-props.mjs')
  const t0 = Date.now()
  const probe = spawnSync(process.execPath, ['--input-type=module', '-e', `const { strictVarRefNames } = await import(${J(pathToFileURL(lib).href)}); const t = Date.now(); const n = strictVarRefNames(${J(RUN)}).concat(strictVarRefNames('var(/**/--ok/**/)')); console.log(JSON.stringify({ n, ms: Date.now() - t }))`], { encoding: 'utf8', timeout: 20000 })
  const got = probe.status === 0 ? JSON.parse(probe.stdout.trim()) : null
  expect(got && got.ms < 1000 && J(got.n) === J(['ok']), `[3, comments, timing] strictVarRefNames over var( + 40 comments + ! finishes well under a second (got ${got ? `${got.ms} ms, ${J(got.n)}` : `no answer after ${Date.now() - t0} ms${probe.error ? ` (${probe.error.code})` : ''}`})`)
  const root = mk('var-backtrack')
  w(root, 'src/T.tsx', `export const T = () => <div style={{ color: ${J(RUN)} }} />\n`) // generic-ok: test fixture path
  w(root, 'src/a.css', ':root { --brand: #112233; }\n.a { color: var(--brand); padding: 8px; }\n') // generic-ok: test fixture path (a token, so start extracts an identity)
  const t1 = Date.now()
  const s = spawnSync(process.execPath, [DNA_BIN, 'start', '--yes'], { cwd: root, encoding: 'utf8', timeout: 30000 })
  const ms = Date.now() - t1
  expect(s.status === 0 && ms < 10000, `[3, comments, timing] dna start on a .tsx holding it finishes (exit ${s.status}${s.error ? `, ${s.error.code}` : ''}, ${ms} ms; process start-up included)`)
}

// ── 4. a comment in the font shorthand no longer hides the family ──────────────────────────────
console.log('\n4. comments in the font shorthand')
{
  expect(fontShorthandFamily('12px/*c*/Other, serif')?.trim() === 'Other, serif', `[4] 12px/*c*/Other: the list is "Other, serif" (got ${J(fontShorthandFamily('12px/*c*/Other, serif'))})`)
  expect(fontShorthandFamily('12px/1.5/*c*/Other, serif')?.trim() === 'Other, serif', '[4] 12px/1.5/*c*/Other: the same')
  expect(fontShorthandFamily('12px/1.5 Other, serif') === 'Other, serif' && fontShorthandFamily('12px "a/*b*/c", serif') === '"a/*b*/c", serif', '[4] no comment: unchanged; a comment-shaped quoted name keeps its text')
  const root = fontProject('font-comment', `.a { font: 12px Other, serif; }
.b { font: 12px/*c*/Other, serif; }
.c { font: 12px/1.5/*c*/Other, serif; }
.d { font: /*c*/12px Other, serif; }
.e { font: italic/*c*/600 12px Other, serif; }
`)
  const ret = await quiet(() => runLint({ root, audit: true }))
  const lines = ret.warnings.filter((x) => x.rule === 'font-family-allowlist').map((x) => x.line)
  expect(J(lines) === J([1, 2, 3, 4, 5]), `[4] every one warns font-family-allowlist, as the comment-free one does (got ${J(lines)})`)
}

// ── 5. MCP dna_check `only` runs return the findings and summary of the steps that ran ─────────
console.log('\n5. MCP only-runs')
{
  const root = mk('only')
  w(root, 'styles/a.css', ':root { --space: 8px; }\n.a { padding: var(--space); }\n')
  await quiet(() => runStart({ yes: true, root }))
  w(root, 'manifest.config.json', J({ manifestDir: 'manifests' }))
  w(root, 'pages/Home.tsx', 'export const Home = () => <main><section data-section="hero" /></main>\n')
  w(root, 'manifests/x.json', J({ figma: 'k', page: 'pages/Home.tsx', sections: ['hero'] }))
  const srv = fakeServer()
  checkToolGroup.register(srv, async () => ({ root }))
  const m = parse(await srv.tools.dna_check({ audit: true, cwd: root, only: ['manifest'] }))
  expect(m.steps.lint.status === 'not-run' && m.steps.manifest.status === 'pass', `[5] only:["manifest"] runs the manifest step alone (got ${J(m.steps)})`)
  expect(Array.isArray(m.findings) && m.findings.length === 1 && m.findings[0].rule === 'manifest-no-screen' && m.findings[0].source === 'manifest', `[5] its manifest-no-screen warning is in "findings" (got ${J(m.findings)})`)
  expect(J(m.summary) === J({ errors: 0, warnings: 1 }), `[5] and "summary" counts it (got ${J(m.summary)})`)
  const all = parse(await srv.tools.dna_check({ audit: true, cwd: root }))
  expect(all.findings.filter((f) => f.source === 'manifest').length === 1 && all.summary.warnings >= 1, '[5] a run of every step: unchanged, the manifest finding included')
  // a step that did not run (no config: no-op) has no findings to return
  const bare = mk('only-bare')
  w(bare, 'styles/a.css', ':root { --space: 8px; }\n.a { padding: var(--space); }\n')
  await quiet(() => runStart({ yes: true, root: bare }))
  const bsrv = fakeServer()
  checkToolGroup.register(bsrv, async () => ({ root: bare }))
  for (const step of ['manifest', 'cn']) {
    const p = parse(await bsrv.tools.dna_check({ audit: true, cwd: bare, only: [step] }))
    expect(p.steps[step].status === 'no-op' && !('findings' in p) && !('summary' in p), `[5] only:["${step}"] with no ${step} config: the step is no-op, "findings"/"summary" absent (got ${J(p.steps[step])}, keys ${J(Object.keys(p))})`)
  }
  const none = parse(await srv.tools.dna_check({ audit: true, cwd: root, only: [] }))
  expect(none.status === 'no-op' && !('findings' in none) && !('summary' in none), `[5] only: [] — nothing ran: no-op, "findings"/"summary" absent (got ${J(Object.keys(none))})`)
  const desc = fs.readFileSync(path.join(HERE, '..', 'mcp', 'tools', 'check-tools.mjs'), 'utf8')
  expect(desc.includes('"findings" and "summary" hold the findings of the steps that ran') && !desc.includes('excluding `lint` also removes "findings"/"summary"'), '[5] the dna_check description says so')
}

// ── 6 + 7. doctor's unscanned-styles note (typescript absent) ──────────────────────────────────
const noTs = (args, root) => spawnSync(process.execPath, ['--experimental-loader', ABSENT_LOADER, ...args], { cwd: root, encoding: 'utf8' })
const doctorOf = (root) => {
  const json = JSON.parse(noTs([DNA_BIN, 'doctor', '--json'], root).stdout).checks.find((c) => c.id === 'unscanned-styles')
  const mcp = JSON.parse(noTs([MCP_CHILD], root).stdout.trim().split('\n').pop())
  const text = noTs([DNA_BIN, 'doctor'], root).stdout
  return { json, mcp, text }
}
const READS = 'their style values are not read; `dna start` still reads their `var()` references'
const OLD_ROW = 'a file listed here is not read for the identity either'
const INCLUDE_FIX = 'put it under includePaths'
const TS_FIX = 'npm i -D @calibrate-ds/dna'
const HSL = 'export const X = () => <div style={{ background: "hsl(var(--surface))" }} />\n'
const base = (name) => {
  const root = mk(name)
  w(root, 'ds-lint.config.json', J({ includePaths: ['ui'], tokenSources: ['tokens/t.css'], rules: {} }))
  w(root, 'tokens/t.css', ':root { --surface: 0 0% 100%; }\n')
  w(root, 'ui/a.css', '.a{padding:8px}\n')
  return root
}
const started = (root) => {
  const r = noTs([DNA_BIN, 'start', '--yes'], root)
  if (r.status !== 0) { failures++; console.log(`  ✗ dna start failed: ${r.stderr || r.stdout}`) }
  return fs.readFileSync(path.join(root, '.dna', 'identity.yaml'), 'utf8')
}

console.log('\n6. a JS/TS file read through a symbolic link')
{
  const root = base('link')
  w(root, 'shared/x.mjs', HSL)
  fs.symlinkSync(path.join('..', 'shared', 'x.mjs'), path.join(root, 'ui', 'link.mjs'))
  const id = started(root)
  expect(/^\s+surface:/m.test(id), '[6] without typescript, dna start records `surface` from the hsl(var()) composition it reads through ui/link.mjs')
  const { json, mcp, text } = doctorOf(root)
  expect(JSON.stringify(json) === JSON.stringify(mcp), '[6] --json and dna_doctor agree')
  expect(json.unscannedStyles.files.map((f) => `${f.path}: ${f.reasons.join(' | ')}`).join() === 'shared/x.mjs: outside includePaths | the resolver for .mjs is unavailable', `[6] the real file is listed, with both reasons (got ${J(json.unscannedStyles.files.map((f) => [f.path, f.reasons]))})`)
  expect(text.includes(`; ${READS}`) && !text.includes(OLD_ROW), `[6, text] it is not called "not read for the identity": dna start still reads its var() references (got ${J(text.split('\n').filter((l) => /identity|still reads/.test(l)))})`)
  expect(json.detail.includes(READS) && !json.detail.includes('not a source for the identity either'), `[6, json] detail says the same (${json.detail})`)
  expect(!json.fix.includes('does not read for the identity'), `[6, json] and the fix does not say it either (${json.fix})`)
  const NOTE = 'shared/x.mjs — 1 style= attribute, 1 colour literal (read through ui/link.mjs, in scope: only the resolver is missing)'
  expect(text.replace(/\n\s+/g, ' ').includes(NOTE), `[6, text] its row names the link (got ${J(text.split('\n').filter((l) => l.includes('shared/x.mjs')))})`)
  expect(json.unscannedStyles.files[0].readThrough === 'ui/link.mjs', '[6, json] and the record carries it (readThrough)')
  expect(!text.includes(INCLUDE_FIX) && !json.fix.includes(INCLUDE_FIX) && json.fix.includes(TS_FIX), `[6] only the resolver is missing: the typescript fix, no includePaths advice (${json.fix})`)
  // mixed: the linked file and a file outside includePaths that nothing reads
  const mixed = base('link-mixed')
  w(mixed, 'shared/x.mjs', HSL)
  fs.symlinkSync(path.join('..', 'shared', 'x.mjs'), path.join(mixed, 'ui', 'link.mjs'))
  w(mixed, 'emails/m.html', '<style>.a { padding: 12px; color: #123456 }</style>\n')
  started(mixed)
  const m = doctorOf(mixed)
  const MIXED = 'a file listed here is not read for the identity either, except shared/x.mjs (read through ui/link.mjs): its style values are not read, but `dna start` still reads its `var()` references'
  expect(m.text.includes(MIXED) && m.json.detail.includes(MIXED), `[6, mixed] the identity note names the linked file and its link (${m.json.detail})`)
  expect(m.text.includes(INCLUDE_FIX) && m.json.fix.includes(INCLUDE_FIX) && m.json.fix.includes(TS_FIX), '[6, mixed] the .html file still gets the includePaths advice, and typescript is named')
  expect(JSON.stringify(m.json) === JSON.stringify(m.mcp), '[6, mixed] --json and dna_doctor agree')
  // excludePaths: the real file sits in an excluded directory, the link in scope
  const ex = base('link-excluded')
  w(ex, 'ds-lint.config.json', J({ includePaths: ['ui'], excludePaths: ['ui/gen'], tokenSources: ['tokens/t.css'], rules: {} }))
  w(ex, 'ui/gen/x.mjs', HSL)
  fs.symlinkSync(path.join('gen', 'x.mjs'), path.join(ex, 'ui', 'link.mjs'))
  started(ex)
  const e = doctorOf(ex)
  expect(e.json.unscannedStyles.files.map((f) => `${f.path}: ${f.reasons.join(' | ')} via ${f.readThrough}`).join() === 'ui/gen/x.mjs: excluded by excludePaths | the resolver for .mjs is unavailable via ui/link.mjs', `[6, excluded] listed with both reasons and its link (got ${J(e.json.unscannedStyles.files)})`)
  expect(e.text.includes(`; ${READS}`) && e.text.replace(/\n\s+/g, ' ').includes('ui/gen/x.mjs — 1 style= attribute, 1 colour literal (read through ui/link.mjs, in scope: only the resolver is missing)') && !e.json.fix.includes(INCLUDE_FIX), '[6, excluded] the still-reads note, the link on its row, no includePaths advice')
  // grouped: two linked files in one directory outside includePaths are one directory row,
  // and that row names each file with its link
  const grp = base('link-group')
  w(grp, 'shared/x.mjs', HSL)
  w(grp, 'shared/y.mjs', HSL)
  fs.symlinkSync(path.join('..', 'shared', 'x.mjs'), path.join(grp, 'ui', 'lx.mjs'))
  fs.symlinkSync(path.join('..', 'shared', 'y.mjs'), path.join(grp, 'ui', 'ly.mjs'))
  started(grp)
  const g = doctorOf(grp)
  const flat = g.text.replace(/\n\s+/g, ' ')
  expect(g.json.unscannedStyles.groups.map((x) => x.path).join() === 'shared/' && g.json.unscannedStyles.files.every((f) => f.group === 'shared/'), `[6, grouped] the two files are one directory row (got ${J(g.json.unscannedStyles.groups)})`)
  expect(flat.includes('shared/ — 2 style-bearing files') && flat.includes('; read through a link in scope, only the resolver missing: shared/x.mjs (through ui/lx.mjs), shared/y.mjs (through ui/ly.mjs)'), `[6, grouped] the directory row names each file and its link (got ${J(g.text.split('\n').filter((l) => /shared|through/.test(l)))})`)
  expect(g.text.includes(`; ${READS}`) && !g.json.fix.includes(INCLUDE_FIX), '[6, grouped] the still-reads note, no includePaths advice')
  // a file outside includePaths that NO link reaches keeps the original note
  const plain = base('nolink')
  w(plain, 'shared/x.mjs', HSL)
  started(plain)
  const p = doctorOf(plain)
  expect(p.text.includes(`; ${OLD_ROW}`) && !p.text.includes('still reads') && p.json.detail.includes('not a source for the identity either'), '[6] no link: the original note, unchanged')
}

console.log('\n7. a file named in NFD, without git (a directory walk)')
{
  const root = base('nfd')
  const name = 'ui/Café.tsx' // e + COMBINING ACUTE ACCENT
  w(root, name, HSL)
  expect(!fs.existsSync(path.join(root, '.git')), '[7] no git repository: the file list comes from a directory walk')
  started(root)
  const { json, mcp, text } = doctorOf(root)
  expect(json.unscannedStyles.source === 'walk', `[7] the listing is a walk (got ${json.unscannedStyles.source})`)
  expect(JSON.stringify(json) === JSON.stringify(mcp), '[7] --json and dna_doctor agree')
  expect(json.unscannedStyles.files.length === 1 && json.unscannedStyles.files[0].path.normalize('NFC') === name.normalize('NFC'), `[7] the .tsx is listed (got ${J(json.unscannedStyles.files.map((f) => f.path))})`)
  expect(text.includes(`; ${READS}`) && json.detail.includes(READS), `[7] it keeps the "still reads" note (${json.detail})`)
}

for (const d of tmps) fs.rmSync(d, { recursive: true, force: true })
console.log(failures === 0 ? '\n✓ behaviour-leftovers: all checks passed\n' : `\n✗ behaviour-leftovers: ${failures} failure(s)\n`)
process.exit(failures === 0 ? 0 : 1)
