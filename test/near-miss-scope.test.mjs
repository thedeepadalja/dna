#!/usr/bin/env node
/**
 * Issue #588 (ADR-0006, "Replay at scale" proposals 1 and 2) — two limits on what a learned-engine
 * near miss may point at. Learned engine only; the old engine raises neither verdict rule.
 *
 *   [rule1]      a CONVENTION is a near-miss target only when it is used at least as often as the
 *                value judged (a tie counts); a convention used less is passed over: the value
 *                falls through to another target, or to `unusual-value`. A DECLARED value is
 *                always a target, however rarely it is used
 *   [remix]      the remix-website shape: 6px (12 uses in 8 files) is no longer "did you mean 5px"
 *                (a convention of 4 uses in 2 files)
 *   [own-theme]  core/theme-scope.mjs: a file's own theme — the nearest enclosing directory with a
 *                theme, else the one nearest directory in the tree, else none (a tie)
 *   [rule2]      a near miss whose only targets are declared by TS/JS theme objects that are not
 *                the file's own theme is `unusual-value` (warn), the other theme's value named;
 *                a target the file's own theme, or any project-wide source, declares still makes
 *                an `off-system-near-miss`
 *   [old]        the old engine raises neither verdict rule on the same project
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runLint } from '../core/index.mjs'
import { SHOWN_VALUE } from '../core/rules.mjs'
import { NEAR_MISS, UNUSUAL } from '../core/judge.mjs'
import { ownThemeOf } from '../core/theme-scope.mjs'

let failures = 0
const expect = (cond, msg, detail) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`); if (detail) console.log(`      ${String(detail).split('\n').join('\n      ')}`) } else console.log(`  ✓ ${msg}`) }
console.log('\nnear-miss targets: a convention used less is no target; another theme\'s value is a warning (issue #588)')

const J = JSON.stringify
const CONFIG = ['ds-lint', 'config', 'json'].join('.')
const w = (root, f, c) => { fs.mkdirSync(path.dirname(path.join(root, f)), { recursive: true }); fs.writeFileSync(path.join(root, f), c) }
async function lint(opts) {
  const log = console.log, err = console.error
  console.log = () => {}; console.error = () => {}
  try { return await runLint(opts) } finally { console.log = log; console.error = err }
}
const all = (r) => [...r.errors.map((f) => ({ ...f, severity: 'error' })), ...r.warnings.map((f) => ({ ...f, severity: 'warn' }))]
const at = (r, file, text) => all(r).filter((f) => f.file === file && f.value.startsWith(text))
const one = (r, file, text) => { const f = at(r, file, text); return f.length === 1 ? f[0] : null }
const shown = (f) => f && (f[SHOWN_VALUE] ?? f.value)

// ── [own-theme] the file's own theme, from paths alone ─────────────────────────────────────────
{
  const own = (file, themes) => [...ownThemeOf(file, themes)].sort()
  const T = ['emails/a/theme.ts', 'emails/b/theme.ts']
  expect(J(own('emails/a/x.tsx', T)) === J(['emails/a/theme.ts']), '[own-theme] a theme in the file\'s own directory is its own')
  expect(J(own('emails/a/deep/er/x.tsx', T)) === J(['emails/a/theme.ts']), '[own-theme] ...and of every file under that directory (the nearest enclosing one)')
  expect(J(own('emails/community/x.tsx', T)) === J([]), '[own-theme] two themes equally near and neither enclosing: no own theme', J(own('emails/community/x.tsx', T)))
  expect(J(own('x.tsx', T)) === J([]), '[own-theme] a file at the root, both themes two steps down: no own theme')
  expect(J(own('ui/cards/b.tsx', ['ui/theme/index.ts'])) === J(['ui/theme/index.ts']), '[own-theme] the one theme of a project, in a sibling directory (ui/theme/), is the own theme of ui/cards/')
  expect(J(own('web/app/page.tsx', ['web/styles/theme.ts', 'packages/email/theme.ts'])) === J(['web/styles/theme.ts']), '[own-theme] no enclosing theme: the directory nearest in the tree, when it is the only nearest (2 steps vs 4)')
  expect(J(own('emails/brand/x.tsx', ['theme.ts', 'emails/brand/theme.ts'])) === J(['emails/brand/theme.ts']) && J(own('components/y.tsx', ['theme.ts', 'emails/brand/theme.ts'])) === J(['theme.ts']), '[own-theme] a root theme governs the tree, a nested one its own subtree')
  expect(J(own('app/x.tsx', ['app/theme/light.ts', 'app/theme/dark.ts'])) === J(['app/theme/dark.ts', 'app/theme/light.ts']), '[own-theme] every theme file of the chosen directory is own')
  expect(J(own('app/x.tsx', [])) === J([]), '[own-theme] no theme at all: no own theme')
  expect(J(own('a\\b\\x.tsx', ['a\\b\\theme.ts'])) === J(['a/b/theme.ts']), '[own-theme] paths compare with / whatever the separator')
}

// ── [rule1] a convention used less is no target ────────────────────────────────────────────────
/**
 * A plain-CSS project with a convention tier: 12 files declare-and-use 8/16/24px (declared by
 * tokens.css), so the grid is 8px. `extra` adds files.
 */
function cssProject(extra = {}, engine = 'learned') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-588-'))
  w(root, '.dna/identity.yaml', 'palette: {}\nscales:\n  spacing: 8\nfamilies:\n  allowed: []\n')
  w(root, 'app/tokens.css', ':root { --spacing-1: 8px; --spacing-2: 16px; --spacing-3: 24px; --spacing-4: 40px; }\n')
  for (let i = 0; i < 12; i++) w(root, `app/f${i}.css`, '.f { padding: 16px; margin: 8px; gap: 24px; padding-top: 16px; margin-top: 24px; }\n')
  for (const [f, c] of Object.entries(extra)) w(root, f, c)
  w(root, CONFIG, JSON.stringify({ includePaths: ['app'], tokenSources: ['app/tokens.css'], engine }))
  return root
}
const rules = (n, decl) => Array.from({ length: n }, (_, i) => `.r${i} { ${decl} }`).join('\n') + '\n'
{
  // 36px: a convention of 3 uses in 3 files. 37px: 1 use (fewer), 3 uses (a tie), 4 uses (more),
  // each in one file (no convention of its own: one file); nothing declared within 2px of either
  const conv = { 'app/c0.css': rules(1, 'padding-left: 36px;'), 'app/c1.css': rules(1, 'padding-left: 36px;'), 'app/c2.css': rules(1, 'padding-left: 36px;') }
  const fewer = await lint({ root: cssProject({ ...conv, 'app/probe.css': rules(1, 'padding: 37px;') }), audit: true })
  const p1 = at(fewer, 'app/probe.css', 'padding: 37px')
  expect(p1.length === 1 && p1[0].rule === NEAR_MISS && /did you mean 36px\? 1px from the convention value 36px/.test(p1[0].nearMatch), '[rule1] a value used less often than a near convention is its near miss (1 use vs 3)', J(p1))
  const tie = await lint({ root: cssProject({ ...conv, 'app/probe.css': rules(3, 'padding: 37px;') }), audit: true })
  const p3 = at(tie, 'app/probe.css', 'padding: 37px')
  expect(p3.length === 3 && p3.every((f) => f.rule === NEAR_MISS && /did you mean 36px\?/.test(f.nearMatch)), '[rule1] a tie counts: 3 uses vs the convention\'s 3 — still "did you mean 36px"', J(p3))
  const more = await lint({ root: cssProject({ ...conv, 'app/probe.css': rules(4, 'padding: 37px;') }), audit: true })
  const p4 = at(more, 'app/probe.css', 'padding: 37px')
  expect(p4.length === 4 && p4.every((f) => f.rule === UNUSUAL && !f.nearMatch && /neither declared nor a convention: 4 uses in 1 file/.test(shown(f))), '[rule1] used MORE often than the convention (4 vs 3): not its near miss — it falls through to unusual-value', J(p4.map(shown)))

  // a declared value is always a target: 40px is declared (tokens.css) and used once; 41px is used
  // 5 times in one file — still "did you mean 40px"
  const decl = await lint({ root: cssProject({ 'app/one.css': '.o { margin: 40px; }\n', 'app/probe.css': rules(5, 'margin: 41px;') }), audit: true })
  const d = at(decl, 'app/probe.css', 'margin: 41px')
  expect(d.length === 5 && d.every((f) => f.rule === NEAR_MISS && /did you mean 40px\? 1px from the declared value 40px/.test(f.nearMatch)), '[rule1] a DECLARED target used less often (1 use vs 5) is still a target: "did you mean 40px"', J(d))
}

// ── [remix] 6px (12 uses in 8 files) is no longer "did you mean 5px" (4 uses in 2 files) ───────
{
  const extra = {}
  for (let i = 0; i < 8; i++) extra[`app/six${i}.css`] = i < 4 ? '.s { gap: 6px; } .t { row-gap: 6px; }\n' : '.s { gap: 6px; }\n' // 12 uses in 8 files
  extra['app/five0.css'] = '.v { gap: 5px; } .w { gap: 5px; }\n'
  extra['app/five1.css'] = '.v { gap: 5px; } .w { gap: 5px; }\n' // 4 uses in 2 files: a convention
  const r = await lint({ root: cssProject(extra), audit: true })
  const six = all(r).filter((f) => /^(gap|row-gap): 6px/.test(f.value))
  const five = all(r).filter((f) => /^gap: 5px/.test(f.value))
  expect(!five.length, '[remix] 5px (4 uses in 2 files) is a convention: legal', J(five))
  expect(six.length === 12 && !six.some((f) => /did you mean 5px/.test(f.nearMatch ?? '')), '[remix] no use of 6px says "did you mean 5px" (the convention is used less: 4 < 12)', J(six.map((f) => f.nearMatch ?? shown(f))))
  // 6px is no convention because it is within 2px of the DECLARED 8px (declared outranks usage,
  // ADR-0006 §2); with 5px passed over, that declared value is the target
  expect(six.every((f) => f.rule === NEAR_MISS && /did you mean 8px\? 2px from the declared value 8px/.test(f.nearMatch)), '[remix] ...it falls through to the declared 8px it is within 2px of: "did you mean 8px"', J(six.map((f) => f.nearMatch ?? shown(f))))
  // the same with no declared value near 6px: nothing left to mean — 6px is a convention of its own
  const free = cssProject(extra)
  w(free, 'app/tokens.css', ':root { --spacing-2: 16px; --spacing-3: 24px; --spacing-4: 40px; }\n')
  for (let i = 0; i < 12; i++) w(free, `app/f${i}.css`, '.f { padding: 16px; gap: 24px; padding-top: 16px; margin-top: 24px; }\n')
  const rf = await lint({ root: free, audit: true })
  expect(!all(rf).some((f) => /^(gap|row-gap): 6px/.test(f.value) && f.rule === NEAR_MISS), '[remix] with no declared value near it, 6px is no near miss at all', J(all(rf).filter((f) => /6px/.test(f.value)).map(shown)))
}

// ── [rule2] another theme's value: a warning; the own theme's, or a project-wide one: an error ─
const themeOf = (name, colors, spacing = {}) => `export const ${name} = {\n  colors: ${J(colors)},\n  spacing: ${J(spacing)},\n} as const\n`
const use = (style) => `export const E = () => <div style={${style}} />\n`
function emailProject(files, engine = 'learned') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-588-themes-'))
  w(root, '.dna/identity.yaml', 'palette: {}\nscales:\n  spacing: 4\nfamilies:\n  allowed: []\n')
  w(root, 'app/tokens.css', ':root { --ink: #222222; --paper: #f2f2f2; }\n') // project-wide
  for (const [f, c] of Object.entries(files)) w(root, f, c)
  w(root, CONFIG, JSON.stringify({ includePaths: ['app'], tokenSources: ['app/tokens.css'], engine }))
  return root
}
// two templates, each with its own theme.ts (react-email's shape), and a community folder with none
const EMAIL = {
  // three spacing steps: no sparse axis (#617), so 14px is a near-miss target
  'app/emails/a/theme.ts': themeOf('aTheme', { stroke: '#e8e9e9', soft: '#ececec' }, { gutter: '14px', md: '24px', lg: '40px' }),
  'app/emails/b/theme.ts': themeOf('bTheme', { brand: '#3366ff', ink: '#222222' }),
  'app/emails/a/welcome.tsx': use("{ borderColor: '#e8e8e8', padding: '13px' }"),
  'app/emails/b/promo.tsx': use("{ borderColor: '#e8e8e8', padding: '13px', background: '#eeeeee', color: '#3366fe' }"),
  'app/emails/community/receipt.tsx': use("{ borderColor: '#e8e8e8', color: '#3366fe', outlineColor: '#222223' }"),
}
{
  const r = await lint({ root: emailProject(EMAIL), audit: true })
  const A = 'app/emails/a/welcome.tsx', B = 'app/emails/b/promo.tsx', C = 'app/emails/community/receipt.tsx'
  expect(one(r, A, 'borderColor: #e8e8e8')?.rule === NEAR_MISS && /did you mean #e8e9e9\?/.test(one(r, A, 'borderColor: #e8e8e8').nearMatch), '[rule2] a near miss of the file\'s OWN theme\'s colour is off-system-near-miss', J(at(r, A, 'borderColor')))
  expect(one(r, A, 'padding: 13px')?.rule === NEAR_MISS && /did you mean 14px\?/.test(one(r, A, 'padding: 13px').nearMatch), '[rule2] ...and of its own theme\'s spacing step', J(at(r, A, 'padding')))
  const bb = one(r, B, 'borderColor: #e8e8e8')
  expect(bb?.rule === UNUSUAL && bb.severity === 'warn' && !bb.nearMatch && /ΔE \d\.\d from #e8e9e9, declared only by the theme app\/emails\/a\/theme\.ts, not this file's own theme — a warning until themes are scoped\)$/.test(shown(bb)), '[rule2] the same colour in ANOTHER template (two theme sources): unusual-value, a warning, with the other theme\'s value named — no "did you mean"', J({ ...bb, shown: shown(bb) }))
  const bp = one(r, B, 'padding: 13px')
  expect(bp?.rule === UNUSUAL && /1px from 14px, declared only by the theme app\/emails\/a\/theme\.ts/.test(shown(bp)), '[rule2] ...and another template\'s spacing step', shown(bp))
  expect(one(r, B, 'color: #3366fe')?.rule === NEAR_MISS && /did you mean #3366ff\?/.test(one(r, B, 'color: #3366fe').nearMatch), '[rule2] a near miss of its own theme\'s brand colour stays an error', J(at(r, B, 'color')))
  // #eeeeee is near #ececec (theme a only: not B's) and #f2f2f2 (tokens.css: the project's) — the
  // project's value is the target, though the other theme's is nearer
  const bg = one(r, B, 'background: #eeeeee')
  expect(bg?.rule === NEAR_MISS && /did you mean #f2f2f2\?/.test(bg.nearMatch), '[rule2] another theme\'s value is passed over for a farther project-wide one: "did you mean #f2f2f2", not #ececec', J(bg))
  // no own theme (a and b equally near, neither enclosing): every theme-only target is another's
  const cb = one(r, C, 'borderColor: #e8e8e8'), cc = one(r, C, 'color: #3366fe')
  expect(cb?.rule === UNUSUAL && cc?.rule === UNUSUAL && /declared only by the theme app\/emails\/b\/theme\.ts, not this file's own theme/.test(shown(cc)), '[rule2] a file with NO own theme: a near miss of any theme-only value is unusual-value', J([shown(cb), shown(cc)]))
  // #222222 is declared by theme b AND tokens.css: the project's, a target from anywhere
  expect(one(r, C, 'outlineColor: #222223')?.rule === NEAR_MISS && /did you mean #222222\?/.test(one(r, C, 'outlineColor: #222223').nearMatch), '[rule2] a value a theme AND a project-wide source declare is a target for every file, own theme or none', J(at(r, C, 'outlineColor')))
}
// one theme in a sibling directory: it is every file's own theme (no enclosing one, one nearest)
{
  const r = await lint({ root: emailProject({ 'app/theme/index.ts': themeOf('theme', { stroke: '#e8e9e9' }), 'app/components/card.tsx': use("{ borderColor: '#e8e8e8' }") }), audit: true })
  expect(one(r, 'app/components/card.tsx', 'borderColor: #e8e8e8')?.rule === NEAR_MISS, '[rule2] a project\'s one theme (app/theme/) is the own theme of app/components/: still an error', J(all(r)))
}
// a value used often enough for a convention, kept out of the tier by another theme's value: the
// warning says so, never "a convention needs 3 uses in 2 files" (it has them)
{
  const files = { ...EMAIL }
  for (let i = 0; i < 3; i++) files[`app/emails/community/r${i}.tsx`] = use("{ borderColor: '#e8e8e8' }")
  for (let i = 0; i < 12; i++) files[`app/misc/f${i}.tsx`] = use("{ color: '#222222', background: '#f2f2f2', borderColor: '#222222', outlineColor: '#f2f2f2', caretColor: '#222222' }")
  const r = await lint({ root: emailProject(files), audit: true })
  const k = one(r, 'app/emails/community/r0.tsx', 'borderColor: #e8e8e8')
  expect(r.learnedSystem?.conventionTier === true && k?.rule === UNUSUAL && /neither declared nor a convention: 6 uses in 6 files, enough for a convention, but kept out of the convention tier by the declared value near it; ΔE \d\.\d from #e8e9e9, declared only by the theme app\/emails\/a\/theme\.ts/.test(shown(k)) && !/a convention needs/.test(shown(k)), '[rule2] a frequent value kept out of the tier by another theme\'s value: the warning says why it is no convention', J([r.learnedSystem?.conventionTier, shown(k)]))
}

// ── [old] the old engine is not touched ─────────────────────────────────────────────────────────
{
  const r = await lint({ root: emailProject(EMAIL, 'old'), audit: true })
  expect(!all(r).some((f) => f.rule === NEAR_MISS || f.rule === UNUSUAL), '[old] the old engine raises neither verdict rule', J(all(r).map((f) => f.rule)))
}

console.log(failures ? `\n✗ ${failures} failure(s)` : '\n✓ near-miss targets')
process.exit(failures ? 1 : 0)
