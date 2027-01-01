#!/usr/bin/env node
/**
 * Issue #284 — font families as an identity axis, and `font-family-allowlist`.
 *
 * `dna start` records the families a codebase uses in a `fonts` block; `dna check` flags a
 * usage whose primary family is not in it (warn). One reader (core/fonts.mjs, over the
 * `fontFamily` IR items of core/resolvers.mjs) serves both.
 *
 * Covers: the issue's reproduction; every source form, and every form that is NOT read;
 * stack parsing edges; generics and fallbacks never recorded or flagged; `var()` through
 * its declaration, and `tokenScopes.prefer`; start and check agreeing; the identity
 * round-trip (hand notes, `--force` merge, the diff); the rule being inert without the
 * block; `dna allow font` and `dna resolve`; the health note and its acknowledgement;
 * severity (`off`, `error`) and ignores.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { fontStack, fontShorthandFamily, primaryFamily, themeFontStack, arbitraryFontFamily, fontEntryName, fontKey, GENERIC_FAMILIES } from '../core/fonts.mjs'
import { parseIdentityText, ADOPTED_NOTE } from '../core/identity.mjs'
import { loadConfig, DEFAULT_CONFIG } from '../core/lint.mjs'
import { buildModel } from '../core/model.mjs'
import { resolverFor } from '../core/resolvers.mjs'
import { identityHealth, MAX_FONT_FAMILIES } from '../core/health.mjs'
import { loadDefaultTypescript } from '../core/ts-capability.mjs'
import { setEngine } from '../core/engine.mjs'
// #694: learned is the default engine now; this test is about the old engine's behaviour, so it pins it
setEngine('old')
import { oldEngine } from './fixtures/old-engine.mjs'
// #330 — the readers this file calls directly (outside a command) use the typescript found from here
await loadDefaultTypescript()

const DNA_BIN = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'dna.mjs')
let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
const J = (v) => JSON.stringify(v)
console.log('\nfont-families (issue #284) — a fonts identity block, and font-family-allowlist at warn')

const tmps = []
const mk = (name) => { const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `dna-fonts-${name}-`))); tmps.push(d); return d }
const w = (root, rel, text) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), text) }
const read = (root, rel) => fs.readFileSync(path.join(root, rel), 'utf8')
const dnaIn = (root) => (...args) => {
  const r = spawnSync(process.execPath, [DNA_BIN, ...oldEngine(args)], { cwd: root, encoding: 'utf8' })
  return { out: r.stdout, err: r.stderr, code: r.status }
}
const identityOf = (root) => parseIdentityText(read(root, '.dna/identity.yaml'))
const fontsOf = (root) => Object.fromEntries(Object.entries(identityOf(root).fonts ?? {}).map(([n, e]) => [n, e.value]))
const noteOf = (root, name) => identityOf(root).annotations['fonts.' + name] ?? null
const fontFindings = (out) => out.split('\n').filter((l) => l.includes('font-family-allowlist') && /^\s+(warn|ERROR)\s/.test(l))
const CONFIG = { includePaths: ['ui'], tokenSources: ['ui/tokens.css', 'tailwind.config.*'] }
const config = (root, extra = {}) => w(root, 'ds-lint.config.json', J({ ...CONFIG, ...extra }))
// the identity with one `fonts` entry taken out (the block itself stays)
const dropEntry = (root, name) => w(root, '.dna/identity.yaml', read(root, '.dna/identity.yaml').split('\n').filter((l) => !l.startsWith(`  ${name}: `)).join('\n'))
const dropBlock = (root) => {
  const lines = read(root, '.dna/identity.yaml').split('\n')
  const i = lines.indexOf('fonts:')
  const j = lines.findIndex((l, k) => k > i && !l.startsWith('  '))
  w(root, '.dna/identity.yaml', [...lines.slice(0, i), ...lines.slice(j)].join('\n'))
}

// ── 1. the value reader ──────────────────────────────────────────────────────────────
{
  const names = (v) => fontStack(v)?.items.map((i) => (i.type === 'family' ? i.name : `<${i.type}${i.name && i.type === 'var' ? ' ' + i.name : ''}>`)) ?? null
  const cases = [
    ['"Alpha, Sans", serif', ['Alpha, Sans', '<generic>']],            // a comma inside quotes is part of the name
    ["'Alpha Sans' , sans-serif", ['Alpha Sans', '<generic>']],
    ['Alpha   Sans, Beta Mono', ['Alpha Sans', 'Beta Mono']],            // unquoted, multi-word, whitespace collapsed
    ['Alpha Sans !important', ['Alpha Sans']],
    ['"Alpha Sans"!important', ['Alpha Sans']],
    ['"\\41 lpha Sans"', ['Alpha Sans']],                               // a hex escape, with its terminating space
    ["'It\\'s Type', serif", ["It's Type", '<generic>']],                // an escaped quote
    ['Alpha\\ Sans', ['Alpha Sans']],                                    // an escaped space, unquoted
    ['var(--font-a), Beta Mono', ['<var font-a>', 'Beta Mono']],
    ['var(--font-a, "x, y"), serif', ['<var font-a>', '<generic>']],     // a fallback with a comma is one item
    ['$stack, serif', ['<unknown>', '<generic>']],                       // a SCSS variable is not read
    ['@stack', ['<unknown>']],
    ['theme("fontFamily.sans"), Alpha', ['<unknown>', 'Alpha']],
    ['12px', ['<unknown>']],
    ['"a" b', ['<unknown>']],
    ['INHERIT', ['<generic>']],
    ['"serif"', ['<generic>']],                                          // a generic keyword is never a family, quoted or not
  ]
  for (const [value, want] of cases) expect(J(names(value)) === J(want), `[stack] ${J(value)} → ${J(want)} (got ${J(names(value))})`)
  for (const bad of ['', 'a,,b', 'a,', '"unterminated', 'f(', ')']) expect(fontStack(bad) === null, `[stack] ${J(bad)} is not a font list`)
  const lead = ['serif', 'sans-serif', 'monospace', 'cursive', 'fantasy', 'system-ui', 'ui-serif', 'ui-sans-serif', 'ui-monospace', 'ui-rounded', 'emoji', 'math', 'fangsong', '-apple-system', 'BlinkMacSystemFont', 'inherit', 'initial', 'unset', 'revert']
  expect(lead.every((g) => GENERIC_FAMILIES.has(g.toLowerCase()) && fontStack(g).items[0].type === 'generic'), '[stack] every generic keyword and system alias of the spec is generic')
  const shorthand = [
    ['italic small-caps bold 12px/1.5 "Alpha Sans", serif', '"Alpha Sans", serif'],
    ['12px Alpha Sans', 'Alpha Sans'],
    ['12px / 1.5 Alpha', 'Alpha'],
    ['1rem/ 2 Alpha', 'Alpha'],
    ['600 clamp(1rem, 2vw, 2rem)/1.2 Alpha, serif', 'Alpha, serif'],   // a weight is not the size; commas inside the size function
    ['larger Alpha', 'Alpha'],
    ['14px var(--font-a) !important', 'var(--font-a)'],
    ['caption', null], ['inherit', null], ['12px', null],
    ['bold var(--size) Alpha', null],                                    // no size dna can locate: nothing is guessed
    ['Alpha, serif', null],
  ]
  for (const [value, want] of shorthand) expect(fontShorthandFamily(value) === want, `[font] ${J(value)} → ${J(want)} (got ${J(fontShorthandFamily(value))})`)
  expect(arbitraryFontFamily("'Alpha Sans',serif") === "'Alpha Sans',serif" && arbitraryFontFamily('family-name:var(--f)') === 'var(--f)' && arbitraryFontFamily('600') === null && arbitraryFontFamily('var(--w)') === null && arbitraryFontFamily('Alpha') === null,
    '[class] only a quoted value or a family-name: hint is a family; font-[600] and font-[var(--w)] are not')
  expect(J(themeFontStack(['"Alpha Sans"', 'sans-serif'])?.items.map((i) => i.type)) === J(['family', 'generic']) && themeFontStack([['Beta Mono', 'monospace'], { fontFeatureSettings: '"x"' }])?.items[0].name === 'Beta Mono' && themeFontStack('Gamma, serif')?.items[0].name === 'Gamma' && themeFontStack({ a: 1 }) === null && themeFontStack([1]) === null,
    '[theme] a string, an array of names and [names, options] are stacks; anything else is none')
  expect(fontEntryName('Alpha Sans') === 'alpha-sans' && fontEntryName('"!!"') === 'font' && fontKey('  ALPHA   sans ') === 'alpha sans', '[name] the entry key is the family lowercased with spaces as -')
  // the primary family, and var() through the table
  const stackOf = (v) => fontStack(v)
  const props = new Map([['a', { stack: stackOf('"Alpha Sans", serif') }], ['alias', { stack: stackOf('var(--a), monospace') }], ['gen', { stack: stackOf('ui-monospace, monospace') }], ['x', { stack: stackOf('var(--y)') }], ['y', { stack: stackOf('var(--x)') }]])
  const p = (v) => primaryFamily(stackOf(v), props)
  expect(J(p('system-ui, "Beta Mono", Alpha')) === J({ family: 'Beta Mono' }), '[primary] the first non-generic name; later names are fallbacks')
  expect(J(p('system-ui, sans-serif')) === J({ family: null }), '[primary] generics only → no family')
  expect(J(p('var(--a)')) === J({ family: 'Alpha Sans', via: 'a' }) && J(p('var(--alias), Beta')) === J({ family: 'Alpha Sans', via: 'a' }), '[primary] var() resolves through the declaration that writes the family, aliases included')
  expect(J(p('var(--gen), Beta')) === J({ family: 'Beta' }), '[primary] a var() that resolves to generics only is passed over')
  expect(p('var(--nope), Beta') === null && p('var(--x), Beta') === null && p('$s, Beta') === null, '[primary] an unresolvable var(), a cycle or an unread item first → unknown, nothing behind it is taken')
}

// ── 2. every source form, through `dna start` and `dna check` ────────────────────────
const TOKENS = [
  ':root {',
  '  --font-sans: "Alpha Sans", system-ui, sans-serif;',  // 2: declared, reached from body
  '  --font-mono: var(--font-code), monospace;',           // 3: an alias: a font stack that writes no family
  "  --font-code: 'Beta Mono';",                            // 4: declared, reached through the alias
  '  --looks-like: Decoy Face, serif;',                     // 5: referenced by no font usage: not a font stack
  '  --brand: #123456;',
  '}',
  'body { font-family: var(--font-sans); color: var(--brand); }',
  'code { font: italic 12px/1.5 var(--font-mono); }',
  'kbd { font-family: var(--font-mono); }',
  '.sys { font-family: system-ui, -apple-system, BlinkMacSystemFont, sans-serif; }',
  '.rt { font-family: var(--set-at-runtime), "Never Primary"; }',
  '.fb { font-family: "Alpha Sans", "Only A Fallback", serif; }',
  '.inh { font-family: inherit; font: inherit; }',
  '@font-face { font-family: "Delta Display"; src: url(d.woff2); }',
  'h1 { font-family: Delta Display, serif !important; }',
  'h2 { font: 600 2rem/1.1 "Epsilon Head", serif; }',
  '',
].join('\n')
const LAYOUT = [
  "import { Zeta_Text, Eta as EtaFont } from 'next/font/google'",   // 1: two named imports
  "import localFont from 'next/font/local'",                         // not read
  "import type { Type_Only } from 'next/font/google'",               // not read
  "import * as all from 'next/font/google'",                         // not read
  "import GoogleDefault from 'next/font/google'",                    // not read
  'const zeta = Zeta_Text({ subsets: ["latin"] })',
  "export const a = { fontFamily: \"'Theta Grotesk', sans-serif\" }",
  "export const b = { 'font-family': `Iota Slab` }",
  'export const c = { fontFamily: dynamic ? "x" : "y" }',            // not a string literal: not read
  'export const d = { fontFamily: `${name}, serif` }',               // a template with a substitution: not read
  'export const e = { fontFamily: "inherit" }',
  "export default function L() { return <div className=\"font-['Kappa_Round'] md:font-[family-name:Lambda_Wide,serif] font-[600] font-[var(--w)] font-sans\" /> }",
  'export const f = { fontFamily: brandFace }',                       // an identifier, not a string literal: not read
  '',
].join('\n')
const root = mk('main')
const dna = dnaIn(root)
config(root)
w(root, 'ui/tokens.css', TOKENS)
w(root, 'ui/app/layout.tsx', LAYOUT)
w(root, 'ui/extra.scss', '$stack: "Scss Var Face", serif;\n.a { font-family: $stack; }\n.b { font-family: "Mu #{$x}"; }\n.c { font: { family: "Nu Nested", serif; size: 12px; } }\n@import url("https://fonts.example/css2?family=Imported+Face");\n')
w(root, 'tailwind.config.mjs', 'export default { theme: { extend: { fontFamily: { display: ["Xi Theme", "serif"], sans: ["var(--font-sans)", "sans-serif"], sys: ["system-ui"] } } } }\n')
w(root, 'index.html', '<link href="https://fonts.example/css2?family=Html+Only+Face" rel="stylesheet"><p style="font-family: Html Only Face">x</p>\n')
const started = dna('start')
const WANT = {
  'alpha-sans': 'Alpha Sans', 'beta-mono': 'Beta Mono', 'delta-display': 'Delta Display', 'xi-theme': 'Xi Theme',
  'epsilon-head': 'Epsilon Head', 'zeta-text': 'Zeta Text', eta: 'Eta', 'theta-grotesk': 'Theta Grotesk', 'iota-slab': 'Iota Slab',
  'kappa-round': 'Kappa Round', 'lambda-wide': 'Lambda Wide', 'nu-nested': 'Nu Nested',
}
{
  const fonts = fontsOf(root)
  expect(started.code === 0 && J(Object.keys(fonts).sort()) === J(Object.keys(WANT).sort()) && Object.entries(WANT).every(([n, v]) => fonts[n] === v),
    `[sources] the fonts block holds exactly the twelve primary families of the read forms (got ${J(fonts)})`)
  const declared = ['alpha-sans', 'beta-mono', 'delta-display', 'xi-theme']
  expect(J(Object.keys(fonts).slice(0, 4)) === J(declared), `[sources] declared families first, by name (got ${J(Object.keys(fonts).slice(0, 4))})`)
  expect(noteOf(root, 'alpha-sans') === 'declared · seen 2×', `[sources] a custom property's family is declared, with its usage count: body and .fb (got ${J(noteOf(root, 'alpha-sans'))})`)
  expect(noteOf(root, 'beta-mono') === 'declared · seen 2×', `[sources] a family reached through an alias is declared at the property that writes it (got ${J(noteOf(root, 'beta-mono'))})`)
  expect(noteOf(root, 'delta-display') === 'declared · seen 1×', `[sources] @font-face declares; the usage beside it is counted once (got ${J(noteOf(root, 'delta-display'))})`)
  expect(noteOf(root, 'xi-theme') === 'declared', `[sources] a theme fontFamily key is declared, with no usage (got ${J(noteOf(root, 'xi-theme'))})`)
  expect(noteOf(root, 'eta') === 'seen 1× in usage — REVIEW: keep or drop' && noteOf(root, 'zeta-text') === 'seen 1× in usage — REVIEW: keep or drop', '[sources] a next/font/google named import is an observed family (`Zeta_Text` → `Zeta Text`, an alias keeps the imported name)')
  const never = ['Only A Fallback', 'Never Primary', 'Decoy Face', 'Scss Var Face', 'Imported Face', 'Html Only Face', 'Type Only', 'system-ui', 'inherit', 'x', 'y', 'brandFace']
  expect(never.every((f) => !Object.values(fonts).some((v) => fontKey(v) === fontKey(f))), '[sources] not recorded: a fallback, what follows an unresolvable var(), a property that only looks like a stack, a SCSS variable, @import url, HTML, a type-only import, generics, a computed fontFamily')
  expect(/ · fonts: 4 declared \+ 8 observed-in-usage families \(review-annotated\)/.test(started.out), '[sources] the summary line counts the families')
  expect(!/unclassified-value: --font-(sans|mono|code)/.test(started.out) && /unclassified-value: --looks-like/.test(started.out), '[sources] a custom property that is a font stack is no longer an unclassified value; one that only looks like a stack still is')
}
const clean = dna('check', '--record', '--audit')
expect(fontFindings(clean.out).length === 0, `[agreement] a freshly extracted identity has no font finding (got ${J(fontFindings(clean.out))})`)

// start and check agree: each recorded family, taken out of the block, is a finding where
// it is written — and only there. (A theme key is recorded and not linted: a theme config
// is all definitions, as for every other axis.)
{
  const WHERE = {
    'alpha-sans': ['ui/tokens.css:2', 'ui/tokens.css:13'], 'beta-mono': ['ui/tokens.css:4'], 'delta-display': ['ui/tokens.css:15', 'ui/tokens.css:16'],
    'epsilon-head': ['ui/tokens.css:17'], 'zeta-text': ['ui/app/layout.tsx:1'], eta: ['ui/app/layout.tsx:1'], 'theta-grotesk': ['ui/app/layout.tsx:7'],
    'iota-slab': ['ui/app/layout.tsx:8'], 'kappa-round': ['ui/app/layout.tsx:12'], 'lambda-wide': ['ui/app/layout.tsx:12'], 'nu-nested': ['ui/extra.scss:4'], 'xi-theme': [],
  }
  const whole = read(root, '.dna/identity.yaml')
  for (const [name, sites] of Object.entries(WHERE)) {
    dropEntry(root, name)
    const found = fontFindings(dna('check', '--record', '--audit').out)
    const at = found.map((l) => /(\S+:\d+)\s/.exec(l.replace(/^\s+\w+\s+font-family-allowlist\s+/, ''))?.[1]).sort()
    expect(J(at) === J([...sites].sort()) && found.every((l) => l.includes(`"${WANT[name]}" is not one of your font families; to keep it: dna allow font ${J(WANT[name])} --why "…"`)),
      `[agreement] without ${name}: ${sites.length} finding(s), at ${J(sites)}, naming the family and the keep step (got ${J(at)})`)
    w(root, '.dna/identity.yaml', whole)
  }
  // the item sets themselves: the resolvers emit, with the block, exactly what start read
  const cfg = loadConfig(root)
  const model = await buildModel(cfg, root)
  const items = []
  for (const f of ['ui/tokens.css', 'ui/app/layout.tsx', 'ui/extra.scss']) items.push(...resolverFor(f, cfg).resolve(f, read(root, f), model).filter((i) => i.kind === 'fontFamily'))
  const primaries = new Set(items.map((i) => primaryFamily(i.stack, model.fontProps)?.family).filter(Boolean).map(fontKey))
  for (const t of model.themeFontStacks) { const pf = primaryFamily(t.stack, model.fontProps)?.family; if (pf) primaries.add(fontKey(pf)) }
  expect(J([...primaries].sort()) === J(Object.values(WANT).map(fontKey).sort()), '[agreement] the families of the items `dna check` judges are the families `dna start` recorded')
  expect(model.readFonts === true && model.fontFamilies.size === 12, '[agreement] the model reads fonts once the identity has the block')
}

// ── 3. the reproduction: an import of a family the identity does not list ─────────────
{
  const r = mk('repro')
  const d = dnaIn(r)
  config(r)
  w(r, 'ui/tokens.css', ':root { --font-sans: "Alpha Sans", sans-serif; }\nbody { font-family: var(--font-sans); }\ncode { font-family: "Beta Mono", monospace; }\n')
  w(r, 'ui/app/layout.tsx', 'export default function L() { return null }\n')
  d('start')
  expect(J(fontsOf(r)) === J({ 'alpha-sans': 'Alpha Sans', 'beta-mono': 'Beta Mono' }), '[repro] the identity lists two families')
  expect(fontFindings(d('check', '--record', '--audit').out).length === 0, '[repro] and is clean')
  w(r, 'ui/app/layout.tsx', "\nimport { Gamma_Serif } from 'next/font/google'\nexport default function L() { return null }\n")
  const after = d('check', '--record', '--audit')
  const found = fontFindings(after.out)
  expect(found.length === 1 && /^\s+warn\s+font-family-allowlist ui\/app\/layout\.tsx:2\s+import \{ Gamma_Serif \} from "next\/font\/google" → "Gamma Serif" is not one of your font families; to keep it: dna allow font "Gamma Serif" --why "…"$/.test(found[0]),
    `[repro] adding the import is ONE finding naming the file, the line and the family (got ${J(found)})`)
  expect(after.code === 0 && /0 error\(s\), 1 warning\(s\)/.test(after.out), '[repro] at warn: the run does not fail')

  // the default, diff mode: only the changed line is judged, and the pass that decides which
  // custom properties are font stacks still sees every file
  {
    const g = mk('diff')
    const dg = dnaIn(g)
    const git = (...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...a], { cwd: g, encoding: 'utf8' })
    config(g)
    w(g, 'ui/tokens.css', ':root { --font-sans: "Alpha Sans", sans-serif; }\nbody { font-family: var(--font-sans); }\n')
    w(g, 'ui/old.css', '.old { font-family: "Beta Mono", monospace; }\n')
    dg('start')
    dropEntry(g, 'beta-mono') // a family already in the code that the identity does not list
    git('init', '-q'); git('config', 'maintenance.auto', 'false'); git('config', 'gc.auto', '0'); git('add', '-A'); git('commit', '-q', '-m', 'base')
    expect(fontFindings(dg('check').out).length === 0 && fontFindings(dg('check', '--record', '--audit').out).length === 1, '[diff] nothing changed: a diff run reports no font finding, the audit reports the old one')
    w(g, 'ui/tokens.css', ':root { --font-sans: "Gamma Serif", sans-serif; }\nbody { font-family: var(--font-sans); }\n')
    w(g, 'ui/new.css', '.n { font-family: "Delta Display"; }\n')
    const found = fontFindings(dg('check').out)
    expect(found.length === 2 && found.some((l) => /ui\/tokens\.css:1\s.*"Gamma Serif"/.test(l)) && found.some((l) => /ui\/new\.css:1\s.*"Delta Display"/.test(l)), `[diff] a changed custom-property declaration and a new file are each one finding; the untouched old usage is not (got ${J(found)})`)
  }

  // ── severity and ignores ──
  config(r, { rules: { 'font-family-allowlist': { severity: 'off' } } })
  expect(!d('check', '--record', '--audit').out.includes('font-family-allowlist'), '[severity] off: nothing is said')
  config(r, { rules: { 'font-family-allowlist': { severity: 'error' } } })
  const asError = d('check', '--record', '--audit')
  expect(asError.code === 1 && /^\s+ERROR\s+font-family-allowlist ui\/app\/layout\.tsx:2/m.test(asError.out), '[severity] error: the same finding gates (exit 1)')
  config(r)
  for (const [how, src] of [
    ['next-line', "// ds-lint-ignore-next-line font-family-allowlist — vendor demo\nimport { Gamma_Serif } from 'next/font/google'\n"],
    ['line', "\nimport { Gamma_Serif } from 'next/font/google' // ds-lint-ignore-line font-family-allowlist — vendor demo\n"],
    ['block', "// ds-lint-ignore-start font-family-allowlist — vendor demo\nimport { Gamma_Serif } from 'next/font/google'\n// ds-lint-ignore-end\n"],
  ]) {
    w(r, 'ui/app/layout.tsx', src)
    expect(fontFindings(d('check', '--record', '--audit').out).length === 0, `[ignore] a ds-lint-ignore ${how} for font-family-allowlist suppresses the finding`)
  }
  w(r, 'ui/app/layout.tsx', "// ds-lint-ignore-next-line arbitrary-values — another rule\nimport { Gamma_Serif } from 'next/font/google'\n")
  expect(fontFindings(d('check', '--record', '--audit').out).length === 1, '[ignore] an ignore naming another rule does not')

  // ── var(): the reference is never a finding; the declaration is ──
  w(r, 'ui/app/layout.tsx', 'export default function L() { return null }\n')
  w(r, 'ui/tokens.css', ':root { --font-sans: "Omicron New", sans-serif; }\nbody { font-family: var(--font-sans); }\n.a { font-family: var(--font-sans), serif; }\ncode { font-family: "Beta Mono", monospace; }\n')
  const viaVar = fontFindings(d('check', '--record', '--audit').out)
  expect(viaVar.length === 1 && /ui\/tokens\.css:1\s+--font-sans: "Omicron New", sans-serif → "Omicron New"/.test(viaVar[0]), `[var] a new family behind a custom property is one finding, at the declaration, however many places reference it (got ${J(viaVar)})`)
  w(r, 'ui/tokens.css', ':root { --font-sans: "Alpha Sans", sans-serif; --unused-stack: "Pi Unused", serif; }\nbody { font-family: var(--font-sans); }\n.b { font-family: var(--not-declared), "Rho Behind"; }\ncode { font-family: "Beta Mono", monospace; }\n')
  expect(fontFindings(d('check', '--record', '--audit').out).length === 0, '[var] an unresolvable var() contributes nothing, and a property no font usage references is not a font stack')

  // a font stack dna cannot read through names nothing, and stays reported as unclassified
  w(r, 'ui/tokens.css', ':root { --font-sans: var(--set-by-next-font), "Tau Named", sans-serif; --font-ok: "Alpha Sans", serif; }\nbody { font-family: var(--font-sans); }\np { font-family: var(--font-ok); }\ncode { font-family: "Beta Mono", monospace; }\n')
  const unread = d('start', '--force')
  expect(!Object.values(fontsOf(r)).includes('Tau Named') && /unclassified-value: --font-sans/.test(unread.out) && !/unclassified-value: --font-ok/.test(unread.out) && fontFindings(d('check', '--record', '--audit').out).length === 0,
    '[var] a custom property whose stack starts with an unresolvable var() records no family, is not flagged, and is still named as unclassified')

  // ── tokenScopes.prefer chooses which declaration is the family ──
  w(r, 'ui/tokens.css', ':root { --font-sans: "Alpha Sans", sans-serif; }\n.alt { --font-sans: "Sigma Dark", sans-serif; }\nbody { font-family: var(--font-sans); }\ncode { font-family: "Beta Mono", monospace; }\n')
  d('start', '--force')
  expect(J(Object.values(fontsOf(r)).sort()) === J(['Beta Mono', 'Sigma Dark']) && fontFindings(d('check', '--record', '--audit').out).length === 0, `[scopes] without tokenScopes the LAST declaration is the family, and the other one is not flagged (got ${J(fontsOf(r))})`)
  config(r, { tokenScopes: { prefer: [':root'] } })
  const scoped = fontFindings(d('check', '--record', '--audit').out)
  expect(scoped.length === 1 && /ui\/tokens\.css:1\s.*"Alpha Sans"/.test(scoped[0]), `[scopes] with prefer [":root"] check judges the :root declaration (got ${J(scoped)})`)
  d('start', '--force')
  expect(J(Object.values(fontsOf(r)).sort()) === J(['Alpha Sans', 'Beta Mono']) && fontFindings(d('check', '--record', '--audit').out).length === 0, `[scopes] and start records it: the same chooser on both sides (got ${J(fontsOf(r))})`)
}

// ── 4. the identity round-trip ───────────────────────────────────────────────────────
{
  const again = dna('start', '--force')
  expect(/identity unchanged/.test(again.out), '[round-trip] --force over a fresh identity reproduces it')
  // hand edits: a note, a reason, a comment above the first entry, a hand-recorded family
  const lines = read(root, '.dna/identity.yaml').split('\n')
  const at = (name) => lines.findIndex((l) => l.startsWith(`  ${name}: `))
  lines[at('alpha-sans')] = lines[at('alpha-sans')].replace(' }   # declared · seen 2×', ', reason: "the brand face" }   # licensed until 2030 · declared · seen 2×')
  lines[at('eta')] = `${lines[at('eta')].replace(/   # .*$/, '')}   # used on the pricing page only`
  lines.splice(lines.indexOf('fonts:') + 1, 0, '  # reviewed by design, March', '  tau-brand: { value: "Tau Brand", from: figma, at: 2026-03-01, reason: "print collateral" }')
  w(root, '.dna/identity.yaml', lines.join('\n'))
  w(root, 'ui/app/layout.tsx', LAYOUT.replace("import { Zeta_Text, Eta as EtaFont } from 'next/font/google'", "import { Eta as EtaFont, Upsilon_New } from 'next/font/google'").replace('const zeta = Zeta_Text', 'const zeta = Upsilon_New'))
  const forced = dna('start', '--force')
  const id = identityOf(root)
  const text = read(root, '.dna/identity.yaml')
  expect(id.fonts['alpha-sans'].reason === 'the brand face' && noteOf(root, 'alpha-sans') === 'licensed until 2030 · declared · seen 2×', `[round-trip] a hand-written reason and trailing note survive --force, the generated note after it (got ${J(noteOf(root, 'alpha-sans'))})`)
  expect(noteOf(root, 'eta') === 'used on the pricing page only · seen 1× in usage — REVIEW: keep or drop', `[round-trip] a hand note on an observed entry survives (got ${J(noteOf(root, 'eta'))})`)
  expect(text.includes('fonts:\n  # reviewed by design, March\n'), '[round-trip] a comment above the first entry stays at the top of the block')
  expect(id.fonts['tau-brand']?.from === 'figma' && id.fonts['tau-brand'].reason === 'print collateral' && id.fonts['tau-brand'].at === '2026-03-01' && noteOf(root, 'tau-brand') === ADOPTED_NOTE, '[round-trip] a hand-recorded family (from: figma) survives verbatim, annotated as not seen by the scan')
  expect(id.fonts['upsilon-new']?.value === 'Upsilon New' && !('zeta-text' in id.fonts), '[round-trip] values are re-derived: the new family is in, the removed one is out')
  expect(/fonts: 1 added, 1 removed, 0 value changed/.test(forced.out) && /\+ upsilon-new: Upsilon New {3}\(from: code, at: \d{4}-\d\d-\d\d\)/.test(forced.out) && /- zeta-text: Zeta Text /.test(forced.out), `[round-trip] the diff names the family added and the one removed (got ${J(forced.out.split('\n').filter((l) => /fonts|upsilon|zeta/.test(l)))})`)
  expect(/identity unchanged/.test(dna('start', '--force').out), '[round-trip] and a second --force changes nothing')
  expect(id.duplicateKeys.length === 0 && id.unreadLines.length === 0 && id.fragments.length === 0, '[round-trip] every line of the block is read: nothing unread, no fragment')
  // a family seen in source that an adopted entry holds is covered, not listed twice
  w(root, 'ui/more.css', '.t { font-family: "tau brand", serif; }\n')
  const covered = dna('start', '--force')
  expect(Object.values(fontsOf(root)).filter((v) => fontKey(v) === 'tau brand').length === 1 && noteOf(root, 'tau-brand') === null && /1 observed value\(s\) already covered by fonts entries/.test(covered.out), '[round-trip] a family an adopted entry holds is not re-listed, and the entry is seen again')
  fs.rmSync(path.join(root, 'ui/more.css'))
  // an empty block is kept
  const r = mk('empty')
  config(r)
  w(r, 'ui/tokens.css', ':root { --brand: #123456; }\n.a { color: var(--brand); font-family: system-ui, sans-serif; }\n')
  const d = dnaIn(r)
  d('start')
  expect(identityOf(r).fonts === null && !read(r, '.dna/identity.yaml').includes('fonts:'), '[round-trip] a project with no family gets no fonts block')
  w(r, '.dna/identity.yaml', read(r, '.dna/identity.yaml').replace('forbidden:', 'fonts:   # none, on purpose\nforbidden:'))
  d('start', '--force')
  expect(read(r, '.dna/identity.yaml').includes('fonts:   # none, on purpose\nforbidden:') && J(identityOf(r).fonts) === '{}', '[round-trip] a hand-written empty block is kept by --force, comment included')
  w(r, 'ui/a.css', '.x { font-family: "Phi Any"; }\n')
  expect(fontFindings(d('check', '--record', '--audit').out).length === 1, '[round-trip] and with an empty block every family is outside the list')
}

// a theme config that stops loading removes nothing: its families are carried (#253)
{
  const r = mk('carried')
  const d = dnaIn(r)
  config(r)
  w(r, 'ui/tokens.css', ':root { --brand: #123456; }\n.a { color: var(--brand); font-family: "Alpha Sans", serif; }\n')
  w(r, 'tailwind.config.mjs', 'export default { theme: { fontFamily: { display: ["Xi Theme", "serif"] } } }\n')
  d('start')
  const before = read(r, '.dna/identity.yaml')
  expect(J(fontsOf(r)) === J({ 'xi-theme': 'Xi Theme', 'alpha-sans': 'Alpha Sans' }), `[carried] a theme family and a used one are recorded (got ${J(fontsOf(r))})`)
  w(r, 'tailwind.config.mjs', 'throw new Error("plugin not installed")\n')
  const failing = d('start', '--force')
  expect(read(r, '.dna/identity.yaml') === before && /carried forward, not re-verified: 1 fonts entry \(xi-theme\)/.test(failing.out) && /fonts: 1 declared \+ 1 observed-in-usage families \(review-annotated\) \(1 carried forward, not re-verified — tailwind\.config\.mjs not loaded\)/.test(failing.out),
    `[carried] with the theme config unread the theme's family is carried, named as such, and the file is unchanged (got ${J(failing.out.split('\n').filter((l) => /carried|fonts/.test(l)).map((l) => l.slice(0, 160)))})`)
  w(r, 'tailwind.config.mjs', 'export default { theme: { fontFamily: {} } }\n')
  d('start', '--force')
  expect(J(fontsOf(r)) === J({ 'alpha-sans': 'Alpha Sans' }), '[carried] once the config loads and no longer declares it, the family is removed')
}

// ── 5. inert without the block ───────────────────────────────────────────────────────
{
  const r = mk('inert')
  const d = dnaIn(r)
  config(r, { rules: { 'arbitrary-values': { severity: 'error' } } })
  w(r, 'ui/tokens.css', ':root { --font-sans: "Alpha Sans", sans-serif; --brand: #123456; }\nbody { font-family: var(--font-sans); color: var(--brand); }\n')
  w(r, 'ui/app/layout.tsx', "import { Beta_Mono } from 'next/font/google'\nexport const a = { fontFamily: 'Gamma' }\n")
  d('start')
  const withBlock = read(r, '.dna/identity.yaml')
  dropBlock(r) // the identity an earlier dna wrote: no `fonts:` key
  const legacy = read(r, '.dna/identity.yaml')
  expect(withBlock.includes('\nfonts:\n') && !legacy.includes('fonts:') && identityOf(r).fonts === null && identityOf(r).unreadLines.length === 0, '[inert] an identity with no fonts key parses to fonts: null')
  const run = () => ({ check: d('check', '--record', '--audit'), doctor: d('doctor'), json: d('doctor', '--json'), start: d('start'), resolve: d('resolve', 'Alpha Sans') })
  // #500 — var() references now count as checked declarations, so the first check is a clean run
  // that records its trust decisions; one check first, so the two compared runs start alike
  d('check', '--record', '--audit')
  const before = run()
  // a new, unlisted family in every form: nothing may change
  w(r, 'ui/tokens.css', ':root { --font-sans: "Delta New", sans-serif; --brand: #123456; }\nbody { font-family: var(--font-sans); color: var(--brand); }\n.n { font-family: "Epsilon New"; font: 12px "Zeta New"; }\n@font-face { font-family: "Eta New"; src: url(e.woff2); }\n')
  w(r, 'ui/app/layout.tsx', "import { Beta_Mono, Theta_New } from 'next/font/google'\nexport const a = { fontFamily: 'Iota New' }\nexport const C = () => <i className=\"font-['Kappa_New']\" />\n")
  const after = run()
  const strip = (s) => s.replace(/"(detail|message)":"[^"]*identity[^"]*"/g, '') // doctor's staleness sentences mention file ages
  for (const k of ['check', 'start', 'resolve']) expect(before[k].out === after[k].out && before[k].err === after[k].err && before[k].code === after[k].code, `[inert] dna ${k}: byte-identical output whatever fonts the code uses`)
  expect(strip(before.doctor.out) === strip(after.doctor.out) && strip(before.json.out) === strip(after.json.out), '[inert] dna doctor: the same, text and --json')
  const all = Object.values(after).map((x) => x.out + x.err).join('\n') + fs.readdirSync(path.join(r, '.dna')).filter((f) => f !== 'identity.yaml').map((f) => read(r, `.dna/${f}`)).join('\n')
  expect(!/font-family-allowlist|fontFamily|font-families/.test(all), '[inert] the rule is named nowhere: not in any output, the decisions ledger, the state or the log')
  expect(after.start.out.includes('identity already exists') && read(r, '.dna/identity.yaml') === legacy, '[inert] a plain `dna start` over the identity does not add the block')
  expect(after.resolve.code === 1 && /is not a recognizable colour or length value/.test(after.resolve.out), '[inert] `dna resolve "<family>"` is the unrecognizable input it was')
  const allow = d('allow', '--everywhere', 'font', 'Delta New', '--why', 'x')
  expect(allow.code === 1 && /has no `fonts:` block/.test(allow.out) && /dna start --force/.test(allow.out) && read(r, '.dna/identity.yaml') === legacy, '[inert] `dna allow font` writes nothing and says to run `dna start --force`')
  // #298 — the refusal also says how the block is opened when `--force` finds no family
  expect(/If it finds no family it writes no block: add a line `fonts:` to \.dna\/identity\.yaml yourself, which opens it\./.test(allow.out), `[inert] \`dna allow font\` also names the hand-written \`fonts:\` key (got ${J(allow.out)})`)
  // #298 — a config that NAMES the rule keeps it in the table; without the block it is waiting, not active
  {
    const rulesLine = () => d('doctor').out.split('\n').find((l) => l.includes(' rules:'))
    const unnamed = rulesLine()
    config(r, { rules: { 'arbitrary-values': { severity: 'error' }, 'font-family-allowlist': { severity: 'warn' } } })
    const named = rulesLine()
    const n = (line) => /(\d+) of (\d+) rule\(s\) active/.exec(line).slice(1).map(Number)
    expect(n(named)[0] === n(unnamed)[0] && n(named)[1] === n(unnamed)[1] + 1 && named.includes('; 1 waiting for an identity block, not running — font-family-allowlist (`dna start --force` writes the block); ') && named.startsWith('  ✓ rules:') && !unnamed.includes('waiting'),
      `[inert] named in the config with no fonts block: counted as waiting, not active (got ${J(named)})`)
    w(r, '.dna/identity.yaml', legacy + 'fonts:\n')
    expect(n(rulesLine())[0] === n(unnamed)[0] + 1 && !rulesLine().includes('waiting'), '[inert] …and active once the identity has a fonts: key, even an empty one')
    w(r, '.dna/identity.yaml', legacy)
    config(r, { rules: { 'arbitrary-values': { severity: 'error' } } })
  }
  const cfg = loadConfig(r)
  const model = await buildModel(cfg, r)
  const emitted = ['ui/tokens.css', 'ui/app/layout.tsx'].flatMap((f) => resolverFor(f, cfg).resolve(f, read(r, f), model)).filter((i) => i.kind === 'fontFamily')
  expect(!('font-family-allowlist' in cfg.rules) && 'font-family-allowlist' in DEFAULT_CONFIG.rules && !cfg.rulesMerge.activated.includes('font-family-allowlist') && model.readFonts === false && model.fontFamilies === null && emitted.length === 0,
    '[inert] the rule is not in the project\'s rule table, and the resolvers emit no font item')
  // `--force` adds the block, the diff names it, and the next check announces the rule once
  const forced = d('start', '--force')
  expect(/fonts: 8 added, 0 removed/.test(forced.out) && /\+ delta-new: Delta New /.test(forced.out) && Object.keys(fontsOf(r)).length === 8, `[inert] \`dna start --force\` adds the block and the diff lists its families (got ${J(forced.out.split('\n').filter((l) => /fonts:/.test(l)))})`)
  const first = d('check', '--record', '--audit')
  expect(/1 built-in default rule\(s\) are active that your config does not mention/.test(first.out) && /font-family-allowlist · warn — new in 0\.2\.21/.test(first.out) && fontFindings(first.out).length === 0, '[inert] the first check after that announces the rule, with its severity reason, and finds nothing')
  expect(!/built-in default rule\(s\) are active/.test(d('check', '--record', '--audit').out) && JSON.parse(read(r, '.dna/state.json')).severities['font-family-allowlist'] === 'warn', '[inert] once: the second check is quiet, and the severity is on record')
  expect(/rule\(s\) active/.test(d('doctor').out) && loadConfig(r).rules['font-family-allowlist'].severity === 'warn', '[inert] and the rule is in the table from then on')
  // a config that names the rule keeps its entry without the block (it is a known rule)
  w(r, '.dna/identity.yaml', legacy)
  config(r, { rules: { 'font-family-allowlist': { severity: 'error' } } })
  const named = d('check', '--record', '--audit')
  expect(!/matches no known rule/.test(named.out) && fontFindings(named.out).length === 0 && loadConfig(r).rules['font-family-allowlist'].severity === 'error', '[inert] a config naming the rule is not told it is unknown, and without the block it still finds nothing')
}

// ── 6. dna allow font, dna resolve ───────────────────────────────────────────────────
{
  const r = mk('allow')
  const d = dnaIn(r)
  config(r)
  w(r, 'ui/tokens.css', ':root { --font-sans: "Alpha Sans", sans-serif; --brand: #123456; --gap: 16px; }\nbody { font-family: var(--font-sans); color: var(--brand); padding: var(--gap); }\n')
  w(r, 'ui/a.css', '.a { font-family: "Beta Mono", monospace; }\n')
  d('start')
  w(r, 'ui/b.css', '.b { font-family: "Gamma Serif", serif; }\n')
  expect(fontFindings(d('check', '--record', '--audit').out).length === 1, '[allow] an unlisted family is a finding')
  const before = read(r, '.dna/identity.yaml')
  for (const [args, re] of [
    [['font', 'Gamma Serif'], /--why is required/],
    [['font', 'serif', '--why', 'x'], /is not one font family name — a generic family or a CSS-wide keyword is always legal/],
    [['font', 'Gamma Serif, serif', '--why', 'x'], /is not one font family name — give the one family to adopt, not a stack/],
    [['font', 'Gamma Serif', '--as', 'beta-mono', '--why', 'x'], /fonts already has an entry named "beta-mono" with a different value \(Beta Mono\)/],
    [['font', 'Gamma Serif', '--as', '-bad', '--why', 'x'], /is not a valid name/],
  ]) { const x = d('allow', '--everywhere', ...args); expect(x.code === 1 && re.test(x.out) && read(r, '.dna/identity.yaml') === before, `[allow] refused, nothing written: dna allow ${args.join(' ')}`) }
  const ok = d('allow', '--everywhere', 'font', "'gamma  serif'", '--why', 'editorial pages')
  const e = identityOf(r).fonts['gamma-serif']
  expect(ok.code === 0 && /✓ adopted — fonts\.gamma-serif = "gamma serif"/.test(ok.out) && e?.from === 'dna allow' && e.reason === 'editorial pages', `[allow] adopts the family under the name dna start would write (got ${J(e)})`)
  expect(fontFindings(d('check', '--record', '--audit').out).length === 0, '[allow] immediate effect: the finding is gone (the name is matched whatever its case, quotes or spacing)')
  expect(/"type":"allow","rule":"fonts\.gamma-serif","scope":"gamma serif","reason":"editorial pages"/.test(read(r, '.dna/decisions.jsonl')), '[allow] the decision is in the ledger')
  const twice = d('allow', '--everywhere', 'font', 'Gamma Serif', '--as', 'other', '--why', 'again')
  expect(twice.code === 0 && /is already legal — present in fonts\. No entry written\./.test(twice.out) && /--as "other" was not applied/.test(twice.out), '[allow] a family an adopted entry holds is a no-op that says the name was not applied')
  const inPlace = d('allow', '--everywhere', 'font', 'Alpha Sans', '--why', 'the brand face')
  expect(/recorded as adopted — fonts\.alpha-sans/.test(inPlace.out) && /re-attributed in place/.test(inPlace.out) && identityOf(r).fonts['alpha-sans'].from === 'dna allow' && Object.keys(fontsOf(r)).length === 3, '[allow] an extracted family is adopted in place, not written twice')
  expect(/identity unchanged/.test(d('start', '--force').out), '[allow] the entries are where `dna start` renders them: --force reproduces the file')
  fs.rmSync(path.join(r, 'ui/b.css'))
  d('start', '--force')
  expect(identityOf(r).fonts['gamma-serif']?.from === 'dna allow' && noteOf(r, 'gamma-serif') === ADOPTED_NOTE, '[allow] an adopted family survives --force when source no longer uses it, annotated')
  // resolve
  const res = (v) => d('resolve', v)
  expect(/resolves to:\n\s+font\s+alpha-sans$/.test(res('Alpha Sans').out.trimEnd()) && res('"ALPHA  sans"').out.includes('alpha-sans') && res('Alpha Sans').code === 0, '[resolve] a family resolves to its entry, whatever its case, quotes or spacing')
  expect(/'Omega None' is not in your identity — not a token/.test(res('Omega None').out) && res('Omega None').code === 0, '[resolve] an unlisted family is not a token (exit 0)')
  expect(/'sans-serif' is a generic font family/.test(res('sans-serif').out), '[resolve] a generic is answered as always legal')
  expect(/resolves to:\n\s+color\s+brand/.test(res('#123456').out) && /not in your identity/.test(res('18px').out) && res('a, b').code === 1 && /not a recognizable colour or length/.test(res('a, b').out), '[resolve] a colour, a length and unrecognizable input answer as before')
}

// ── 7. the health note ───────────────────────────────────────────────────────────────
{
  const E = (n, v, from = 'code') => `  ${n}: { value: "${v}", from: ${from}, at: 2026-01-01 }\n`
  const id = (fonts) => parseIdentityText(`palette:\nscales:\n  type:\n  spacing: { value: "4", from: code, at: 2026-01-01 }\nfamilies:\n  allowed: []\n${fonts == null ? '' : `fonts:\n${fonts}`}`)
  const three = E('a', 'Alpha Sans') + E('b', 'Beta Mono') + E('c', 'Gamma Serif')
  const four = three + E('d', 'Delta Display', 'figma')
  const fontNote = (h) => h.notes.find((n) => n.kind === 'font-families')
  expect(MAX_FONT_FAMILIES === 3 && !fontNote(identityHealth(id(three), {})), '[health] three families: at the threshold, no note')
  const n = fontNote(identityHealth(id(four), {}))
  expect(n?.id === 'font-families:alpha sans,beta mono,delta display,gamma serif' && n.maxFontFamilies === 3 && n.families.length === 4, `[health] four families: one note, its id the family names (got ${J(n?.id)})`)
  expect(!fontNote(identityHealth(id(three + E('a2', 'alpha  SANS')), {})), '[health] two entries holding one family are one family')
  expect(!fontNote(identityHealth(id(null), {})) && !fontNote(identityHealth(id(''), {})), '[health] no block, or an empty one: no note')
  expect(!('maxFontFamilies' in identityHealth(id(null), {}).thresholds) && identityHealth(id(''), {}).thresholds.maxFontFamilies === 3 && identityHealth(id(null), { identityHealth: { maxFontFamilies: 5 } }).thresholds.maxFontFamilies === 5,
    '[health] the threshold is part of the reading only with the block (or when the config sets it): an identity without one reports the thresholds it always did')
  expect(!fontNote(identityHealth(id(four), { identityHealth: { maxFontFamilies: 4 } })) && !!fontNote(identityHealth(id(three), { identityHealth: { maxFontFamilies: 2 } })), '[health] maxFontFamilies moves the threshold')
  const acked = identityHealth(id(four), { identityHealth: { acknowledge: [{ id: n.id, reason: 'four faces, by design' }] } })
  expect(!fontNote(acked) && acked.acknowledged.some((a) => a.id === n.id && a.reason === 'four faces, by design'), '[health] acknowledged with a reason: not listed, carried with the reason')
  const noReason = identityHealth(id(four), { identityHealth: { acknowledge: [{ id: n.id }] } })
  expect(!!fontNote(noReason) && noReason.problems.some((p) => /has no reason/.test(p)), '[health] an acknowledgement without a reason acknowledges nothing')
  const stale = identityHealth(id(three), { identityHealth: { acknowledge: [{ id: n.id, reason: 'r' }] } })
  expect(stale.problems.some((p) => /matches no current note/.test(p)), '[health] an acknowledgement of a note that is gone is named')
  // through the CLI, on the main project (13 families)
  const doc = dna('doctor').out
  expect(/identity-health: 1 identity health note \(font families 1\)/.test(doc) && /font families: 13, more than 3 — /.test(doc) && /^ {10}Alpha Sans \(alpha-sans\) · /m.test(doc) && /id: font-families:alpha sans,beta mono,/.test(doc), '[health] dna doctor lists the note with its families and id')
  expect(/ℹ 1 identity health note — run `dna doctor`/.test(dna('start', '--force').out), '[health] and `dna start` points at it')
  const noteId = /id: (font-families:[^\n]+)/.exec(doc)[1]
  config(root, { identityHealth: { acknowledge: [{ id: noteId, reason: 'a type specimen site' }] } })
  const quiet = dna('doctor').out
  expect(/✓ identity-health: no identity health notes; 1 acknowledged\n {6}acknowledged in the config, not listed: font-families:/.test(quiet) && !/font families: /.test(quiet), '[health] acknowledged in the config: the line is ok and the note is not listed')
  expect(!dna('check', '--record', '--audit').out.includes('health'), '[health] `dna check` says nothing about it')
}

for (const d of tmps) fs.rmSync(d, { recursive: true, force: true })
if (failures) { console.log(`\n✗ font-families: ${failures} check(s) failed`); process.exit(1) }
console.log('\n✓ font-families: all checks passed')
