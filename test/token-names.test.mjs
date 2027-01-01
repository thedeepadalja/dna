#!/usr/bin/env node
/**
 * Issue #262 — which custom properties are tokens, and what happens to a name defined
 * more than once.
 *
 * Before: `dna start`'s value scan read `--[a-z][\w-]*`, the token model's `varDefs` read
 * `--[a-z0-9-]+`, `dna check`'s `var()` reference matching read `[a-z0-9-]+` and the alias
 * / tier scans read `[\w-]+`. So `--_priv` and `--Upper` were in no identity and no skip
 * line, `--9lives` was written as a self-referential `var(--9lives)`, and `var(--Upper)`
 * was not a reference. And one value per name was kept (the last), with nothing said
 * about the others.
 *
 * Now there is ONE name rule (core/custom-props.mjs), every reader uses it, a name it
 * does not accept is a NAMED skip, and a name declared with more than one value is
 * reported with every other value and where it is declared.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { runStart, runLint, computeIdentity, buildModel, loadConfig, parseIdentityText, runResolve } from '../core/index.mjs'
import { customPropName, unsupportedCustomProp, varRefNames, strictVarRefNames, wholeVarRefName } from '../core/custom-props.mjs'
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
const same = (a, b) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort())
console.log('\ntoken-names (issue #262) — one custom-property name rule; nothing declared vanishes; redefinitions are reported')

function project(name, files, config = null) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `dna-token-names-${name}-`))
  if (config) fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), JSON.stringify(config))
  for (const [f, c] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(tmp, f)), { recursive: true })
    fs.writeFileSync(path.join(tmp, f), c)
  }
  return tmp
}
const CONFIG = { includePaths: ['components'], tokenSources: ['styles/**/*.css'] }
const ghosts = (result) => new Set(result.warnings.filter((w) => w.rule === 'ghost-tokens').map((w) => w.value.slice(2)))
const NBSP = ' '

// ── 1. the name rule itself ──
{
  const accepted = ['--brand', '--_priv', '--Upper', '--upper', '--9lives', '--0', '---lead', '--x_y', '--fontSize', '--héllo', '--日本', '--a-']
  for (const p of accepted) expect(customPropName(p) === p.slice(2) && unsupportedCustomProp(p) === null, `[rule] ${p} is a token name, case and characters kept (got ${JSON.stringify(customPropName(p))})`)
  const rejected = ['--', '--a\\:b', '--a\\31', '--a.b', '--a$b', `--${NBSP}x`, `--x${NBSP}`, '--a b']
  for (const p of rejected) expect(customPropName(p) === null && typeof unsupportedCustomProp(p) === 'string', `[rule] ${JSON.stringify(p)} is not carried and has a stated reason (got ${JSON.stringify(unsupportedCustomProp(p))})`)
  for (const p of ['color', '-webkit-x', '$var', '@var']) expect(customPropName(p) === null && unsupportedCustomProp(p) === null, `[rule] ${p} is not a custom property at all`)
  expect(customPropName('--Upper') !== customPropName('--upper'), '[rule] --Upper and --upper are different names')
  expect(same(varRefNames('calc(var(--_a) + var( --B, 1px) + var(--9c))'), ['_a', 'B', '9c']), '[rule] var() references are captured with the same names (loose form)')
  expect(same(strictVarRefNames('var(--_a) var(--B) var( --w ) var(--f, 1px) var(--no b) var(--no-x'), ['_a', 'B', 'w', 'f']), '[rule] the strict form reads a whole var() call: optional whitespace, optional fallback (#396), never a name running into the text after it')
  expect(varRefNames('var(--a\\:b)').length === 0 && strictVarRefNames('var(--a\\:b)').length === 0, '[rule] a reference to an escaped name is never read as a reference to its prefix')
  expect(wholeVarRefName('var(--Upper, #fff)') === 'Upper' && wholeVarRefName('var(--a) var(--b)') === null, '[rule] whole-value reference reads the name, case kept')
}

// ── 2. the issue repro ──
{
  const tmp = project('repro', { 'styles/tokens.css': ':root{ --brand:#123456; --_priv:#222222; --Upper:#333333 }\n' })
  const { out } = await capture(() => runStart({ root: tmp }))
  const idy = parseIdentityText(fs.readFileSync(path.join(tmp, '.dna/identity.yaml'), 'utf8'))
  expect(same(Object.keys(idy.palette), ['brand', '_priv', 'Upper']), `[repro] all three tokens are palette entries (got ${JSON.stringify(Object.keys(idy.palette))})`)
  expect(idy.palette._priv?.value === '#222222' && idy.palette.Upper?.value === '#333333', '[repro] each with its own declared value')
  expect(/palette: 3 declared \+ 0 observed/.test(out) && !/skipped/.test(out), '[repro] the summary says 3 declared, nothing skipped')
  expect(/^✓ identity created/m.test(out), '[repro] a clean headline')
}

// ── 2b. no config: a file whose only custom property has an unsupported name is still read ──
{
  const tmp = project('only-unsupported', { 'styles/tokens.css': ':root{ --a\\:b:#123456 }\n', 'styles/a.css': '.a { color: #654321; background: #654321 }\n' })
  const { out, ret } = await capture(() => runStart({ root: tmp }))
  expect((ret.skipped?.files || []).some((s) => s.file === '--a\\:b' && s.reason === 'unsupported-token-name'), `[no config] the property is a named skip, not silence (got ${JSON.stringify(ret.skipped?.files)})`)
  expect(/1 token\(s\) skipped \(1 unsupported-token-name\)/.test(out), '[no config] and is counted on the summary line')
}

// ── 3. start, model and lint agree, on every kind of name ──
const AGREE_TOKENS = [
  ':root {',
  '  --brand: #101010;',
  '  --_priv: #202020;',
  '  --Upper: #303030;',
  '  --upper: #313131;',
  '  --9lives: #404040;',
  '  ---lead: #505050;',
  '  --héllo: #606060;',
  '  --fontSize: 18px;',
  '  --x_y: var(--_priv);',
  '  --Alias: var(--Upper);',
  '  --dead_one: #707070;',
  '  --Solo: #c0c0c0;',
  '  --a: #808080;',
  '  --a\\:b: #909090;',
  '  --: #a0a0a0;',
  `  --${NBSP}sp: #b0b0b0;`,
  '  --bg: #ffffff;',
  '}',
  '.alt { --bg: #000000; --a\\:b: #919191; }',
  '@media (prefers-color-scheme: dark) { :root { --brand: #111111; } }',
  '',
].join('\n')
const AGREE_USAGE = '.a { color: var(--upper); background: var(--9lives); border-color: var(---lead); outline-color: var(--héllo); fill: var(--x_y); stroke: var(--Alias); font-size: var(--fontSize); caret-color: var(--bg); accent-color: var(--brand); column-rule-color: var(--a\\:b); text-decoration-color: var(--Solo); }\n'
const SUPPORTED = ['brand', '_priv', 'Upper', 'upper', '9lives', '-lead', 'héllo', 'fontSize', 'x_y', 'Alias', 'dead_one', 'Solo', 'a', 'bg']
const UNSUPPORTED = ['--a\\:b', '--', `--${NBSP}sp`]
{
  const tmp = project('agree', { 'styles/tokens.css': AGREE_TOKENS, 'components/a.css': AGREE_USAGE }, CONFIG)
  const { out, ret } = await capture(() => runStart({ root: tmp }))
  const idy = parseIdentityText(fs.readFileSync(path.join(tmp, '.dna/identity.yaml'), 'utf8'))
  const model = await buildModel(loadConfig(tmp), tmp)
  const { ret: lint } = await capture(() => runLint({ root: tmp, audit: true }))

  // model
  expect(same(model.varDefs, SUPPORTED), `[agree] model.varDefs is exactly the supported names (got ${JSON.stringify([...model.varDefs].sort())})`)
  expect(same(new Set(model.unsupportedCustomProps.map((u) => u.prop)), UNSUPPORTED), `[agree] the model lists the unsupported names (got ${JSON.stringify(model.unsupportedCustomProps.map((u) => u.prop))})`)

  // start: every supported name is an entry; every unsupported one is a named skip
  const entries = new Set([...Object.keys(idy.palette).filter((n) => idy.entriesByRule['palette.' + n] && /declared/.test(idy.annotations['palette.' + n] || '')), ...Object.keys(idy.entriesByRule).filter((r) => r.startsWith('scales.declaredScale.')).map((r) => r.slice('scales.declaredScale.'.length))])
  expect(same(entries, SUPPORTED), `[agree] dna start writes an entry for exactly model.varDefs (got ${JSON.stringify([...entries].sort())})`)
  const skipped = new Set((ret.skipped?.files || []).filter((s) => s.reason === 'unsupported-token-name').map((s) => s.file))
  expect(same(skipped, UNSUPPORTED), `[agree] dna start names each unsupported property as a skip (got ${JSON.stringify([...skipped])})`)
  expect(/styles\/tokens\.css:\d+ with value "#909090", styles\/tokens\.css:\d+ with value "#919191"/.test(ret.skipped.files.find((s) => s.file === '--a\\:b')?.detail || ''), '[agree] a skipped property declared twice lists both declarations and values')
  expect(entries.size + skipped.size === SUPPORTED.length + UNSUPPORTED.length, `[agree] entries + skips account for every declared property (${entries.size} + ${skipped.size} = ${SUPPORTED.length + UNSUPPORTED.length})`)
  const declaredCount = Number(/palette: (\d+) declared/.exec(out)?.[1])
  const scaleCount = Number(/declared scale: (\d+) value/.exec(out)?.[1])
  const skipCount = Number(/(\d+) token\(s\) skipped/.exec(out)?.[1])
  expect(declaredCount + scaleCount + skipCount === SUPPORTED.length + UNSUPPORTED.length, `[agree] the summary line reconciles: ${declaredCount} declared + ${scaleCount} declared-scale + ${skipCount} skipped = ${SUPPORTED.length + UNSUPPORTED.length} properties`)
  expect(/^⚠ identity created/m.test(out) && !/^✓ identity created/m.test(out), '[agree] a skip makes the headline a warning, never the clean tick')

  // values are real, case is kept, nothing is a fabricated self-reference
  expect(idy.palette['9lives']?.value === '#404040', `[agree] a digit-first name keeps its declared value (got ${JSON.stringify(idy.palette['9lives']?.value)})`)
  expect(!Object.entries(idy.palette).some(([n, e]) => e.value === `var(--${n})`), '[agree] no entry is a reference to itself')
  expect(idy.palette.Upper?.value === '#303030' && idy.palette.upper?.value === '#313131', '[agree] --Upper and --upper are two entries with their own values')
  expect(idy.palette.x_y?.tier === 'semantic' && idy.palette.x_y?.resolves === '#202020' && idy.palette._priv?.tier === 'primitive', '[agree] tiers follow an alias through a `_` name')
  expect(idy.palette.Alias?.resolves === '#303030' && idy.palette.Upper?.tier === 'primitive' && idy.palette.upper?.tier == null, '[agree] an alias resolves to the same-case name only')

  // lint: liveness agrees with the same names
  const g = ghosts(lint)
  expect(same(g, ['dead_one', 'a']), `[agree] ghost-tokens reports exactly the unused names (got ${JSON.stringify([...g].sort())})`)
  expect(g.has('a'), '[agree] var(--a\\:b) is not a use of --a')
  expect(same(new Set((lint.skipped?.unsupportedNames || []).map((u) => u.prop)), UNSUPPORTED) && lint.skipped.unsupportedNameCount === 3, `[agree] dna check --audit names the same unsupported properties (got ${JSON.stringify((lint.skipped?.unsupportedNames || []).map((u) => u.prop))})`)

  // the identity carries the names through its own reader, and resolve hands them back
  const resolved = await runResolve({ root: tmp, value: '#c0c0c0' })
  expect(resolved.status === 'resolved' && resolved.matches.some((m) => m.token === 'Solo'), `[agree] dna resolve returns the name with its case (got ${JSON.stringify(resolved.matches)})`)
  const classModel = await buildModel(loadConfig(tmp), tmp)
  expect(classModel.colorTokens.has('Upper') && classModel.colorTokens.has('_priv') && classModel.colorTokens.has('héllo'), '[agree] the names are colour tokens for class matching')

  // a second run changes nothing: the names round-trip through the file
  const before = fs.readFileSync(path.join(tmp, '.dna/identity.yaml'), 'utf8')
  const { out: again } = await capture(() => runStart({ root: tmp, force: true }))
  expect(fs.readFileSync(path.join(tmp, '.dna/identity.yaml'), 'utf8') === before && /identity unchanged/.test(again), '[agree] --force reproduces the file byte for byte')
}

// ── 4. a token defined more than once ──
{
  const tmp = project('redefined', {
    'styles/tokens.css': [
      ':root { --bg: #ffffff; --fg: var(--ink); --ink: #111111; --same: #FFF; --gap: 8px; --twice: #abcdef; }',
      '.alt { --bg: #000000; --fg: #eeeeee; --same: #ffffff; --twice: #abcdef; }',
      '@media (min-width: 600px) { .wide { --gap: 16px; --bg: #000; } }',
      '',
    ].join('\n'),
    'components/a.css': '.a { color: var(--fg); background: var(--bg); gap: var(--gap); }\n',
  }, CONFIG)
  const { out } = await capture(() => runStart({ root: tmp }))
  const draft = await computeIdentity({ root: tmp, force: true })
  const idy = parseIdentityText(fs.readFileSync(path.join(tmp, '.dna/identity.yaml'), 'utf8'))
  const red = draft.structured.redefinedTokens || []
  expect(same(red.map((r) => r.name), ['bg', 'fg', 'gap']), `[redefined] exactly the names with a DIFFERENT other value are reported (got ${JSON.stringify(red.map((r) => r.name))})`)
  const bg = red.find((r) => r.name === 'bg')
  expect(bg?.value === '#000' && bg.context === '@media (min-width: 600px) › .wide' && bg.file === 'styles/tokens.css' && bg.line === 3, `[redefined] the value read is the last declared, with its context (got ${JSON.stringify(bg && { value: bg.value, context: bg.context, line: bg.line })})`)
  expect(bg?.others.length === 1 && bg.others[0].value === '#ffffff' && bg.others[0].definitions[0].context === ':root' && bg.others[0].definitions[0].line === 1, `[redefined] an equivalent spelling (#000000 / #000) is not a second value; the real other value is listed with its selector (got ${JSON.stringify(bg?.others)})`)
  expect(idy.palette.bg?.value === '#000', '[redefined] the identity still records the last value declared')
  const fg = red.find((r) => r.name === 'fg')
  expect(fg?.others[0]?.value === 'var(--ink)', '[redefined] an earlier alias definition is shown as the other value')
  expect(/3 custom properties declared with more than one value \(the last is read\)/.test(out), '[redefined] counted on the summary line')
  expect(/⚠ 3 custom properties are declared with more than one value/.test(out) && /--bg: reads "#000" in @media \(min-width: 600px\) › \.wide \(styles\/tokens\.css:3\) — 1 other value: "#ffffff" in :root \(styles\/tokens\.css:1\)/.test(out), '[redefined] each is named with both values, selector and file:line')
  expect(/--gap: reads "16px" .* 1 other value: "8px" in :root/.test(out), '[redefined] a length token is reported the same way')
  expect(!/--same:|--twice:/.test(out), '[redefined] an identical or equivalent redefinition is not reported')
}

// ── 5. lowercase-kebab, single-definition: nothing new is said ──
{
  const tmp = project('kebab', { 'styles/tokens.css': ':root { --brand: #123456; --text-primary: var(--brand); --radius-md: 8px; }\n', 'components/a.css': '.a { color: var(--text-primary); }\n' }, CONFIG)
  const { out, ret } = await capture(() => runStart({ root: tmp }))
  const draft = await computeIdentity({ root: tmp, force: true })
  expect(!/more than one value|unsupported-token-name/.test(out) && ret.skipped == null && !('redefinedTokens' in ret), '[kebab] no clause, no block, no skip')
  expect(!('redefinedTokens' in draft.structured), '[kebab] structured output has no redefinedTokens key')
  const { ret: lint } = await capture(() => runLint({ root: tmp, audit: true }))
  expect(lint.skipped == null, '[kebab] dna check --audit reports no skip')
}

// ── 6. --force over an identity an older dna wrote: every change is named ──
{
  const tmp = project('force', { 'styles/tokens.css': ':root { --brand: #123456; --_x: var(--brand); --Text: #654321; --9: #999999; }\n', 'components/a.css': '.a { color: var(--_x); }\n' }, CONFIG)
  // what 0.2.19 wrote for this source: `brand` untiered (it did not read `--_x`), and
  // `--9` as a reference to itself.
  fs.mkdirSync(path.join(tmp, '.dna'))
  fs.writeFileSync(path.join(tmp, '.dna/identity.yaml'), [
    'palette:',
    '  9: { value: "var(--9)", from: code, at: 2026-01-01 }   # declared',
    '  brand: { value: "#123456", from: code, at: 2026-01-01 }   # declared',
    'scales:',
    '  type:',
    '  spacing: { value: "4", from: code, at: 2026-01-01 }',
    '',
  ].join('\n'))
  const { out } = await capture(() => runStart({ root: tmp, force: true }))
  expect(/\+ Text: #654321/.test(out) && /\+ _x: var\(--brand\)/.test(out), '[force] newly read names are listed as added')
  expect(/~ 9: value var\(--9\) → #999999/.test(out), '[force] the self-reference an older version wrote is replaced, and named')
  expect(/~ brand: tier \(none\) → "primitive"/.test(out), '[force] an existing entry that becomes a primitive is named')
  expect(!/other line.* differ/.test(out), `[force] nothing is left as an unexplained differing line`)
}

// ── 6b. issue #263 — four changes #262 made that no assertion above would notice undone ──
// (a) the alias-consumption scan of `dna check` uses the shared name rule: a primitive
//     consumed ONLY by another token's definition, under a name the old `[\w-]+` pattern
//     could not read whole, is not a ghost — and `var(--a\:b)` in a definition is not a
//     use of `--a` (the old pattern stopped at the backslash and said it was).
{
  const tmp = project('alias-scan', {
    'styles/tokens.css': ':root { --ünï: #101010; --日本-base: #202020; --a: #303030; --text-one: var(--ünï); --text-two: var( --日本-base ); --text-three: var(--a\\:b, #fff); }\n',
    'components/a.css': '.a { color: var(--text-one); background: var(--text-two); fill: var(--text-three); }\n',
  }, CONFIG)
  await capture(() => runStart({ root: tmp }))
  const { ret: lint } = await capture(() => runLint({ root: tmp, audit: true }))
  const g = ghosts(lint)
  expect(!g.has('ünï') && !g.has('日本-base'), `[alias scan] a non-ASCII primitive consumed only by an alias definition is not a ghost (got ${JSON.stringify([...g])})`)
  expect(g.has('a'), `[alias scan] var(--a\\:b) in a definition is not a use of --a (got ${JSON.stringify([...g])})`)
  expect(same(g, ['a']), `[alias scan] the ghost set is exactly --a (got ${JSON.stringify([...g])})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}
// (b) the --force diff names an entry whose `resolves` moved while its own value and tier
//     did not (the alias's target changed colour).
{
  const files = (base) => ({ 'styles/tokens.css': `:root { --base: ${base}; --text-main: var(--base); }\n`, 'components/a.css': '.a { color: var(--text-main); }\n' })
  const tmp = project('resolves', files('#111111'), CONFIG)
  await capture(() => runStart({ root: tmp }))
  fs.writeFileSync(path.join(tmp, 'styles/tokens.css'), files('#222222')['styles/tokens.css'])
  const { out, ret } = await capture(() => runStart({ root: tmp, force: true }))
  const changes = ret.diff?.axes?.palette?.annotationChanged || []
  expect(changes.some((c) => c.name === 'text-main' && c.kind === 'resolves' && c.from === '#111111' && c.to === '#222222'), `[resolves] the diff records text-main's resolves #111111 → #222222 (got ${JSON.stringify(changes)})`)
  expect(/~ text-main: resolves "#111111" → "#222222"/.test(out), `[resolves] …and prints it (got ${JSON.stringify(out.split('\n').filter((l) => /text-main/.test(l)))})`)
  expect(!/other line.* differ/.test(out), '[resolves] nothing is left as an unexplained differing line')
  fs.rmSync(tmp, { recursive: true, force: true })
}
// (c) the origin of a relative colour is read with the shared name rule, non-ASCII included:
//     the token it consumes stays alive, and is named as consumed.
{
  const { relativeColorOriginToken } = await import('../core/color-forms.mjs')
  for (const [value, want] of [['oklch(from var(--héllo) l c h)', 'héllo'], ['rgb(from var( --日本 ) r g b / .5)', '日本'], ['oklch(from var(--_p) l c h)', '_p'], ['oklch(from var(--Upper) l c h)', 'Upper'], ['oklch(from var(--a\\:b) l c h)', null], ['oklch(from #123456 l c h)', null]])
    expect(relativeColorOriginToken(value) === want, `[relative origin] ${value} → ${JSON.stringify(want)} (got ${JSON.stringify(relativeColorOriginToken(value))})`)
  const tmp = project('relative', { 'styles/tokens.css': ':root { --héllo: #101010; --plain: #202020; }\n', 'components/a.css': '.a { color: oklch(from var(--héllo) calc(l + .1) c h); }\n' }, CONFIG)
  await capture(() => runStart({ root: tmp }))
  const { ret: lint } = await capture(() => runLint({ root: tmp, audit: true }))
  expect(same(ghosts(lint), ['plain']), `[relative origin] a non-ASCII token consumed only as a relative colour's origin is not a ghost (got ${JSON.stringify([...ghosts(lint)])})`)
  expect((lint.skipped?.values || []).some((v) => v.consumesToken === 'héllo'), `[relative origin] …and the unresolved value names it as consumed (got ${JSON.stringify(lint.skipped?.values)})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}
// (d) in JS/TS source a custom-property DEFINITION is not a use: a role-named token that is
//     only mentioned inside another property's definition text is not thereby `semantic`.
{
  const tmp = project('js-definition', {
    'styles/tokens.css': ':root { --text-defined: #101010; --text-used: #202020; --text-ünï: #303030; --text-both: #404040; }\n',
    'components/theme.ts': [
      'export const css = `--card-ink: var(--text-defined); --card-ünï: var(--text-ünï);`',   // definitions only
      'export const style = { color: "var(--text-used)" }',                                     // a use
      'export const mixed = `--card-two: var(--text-both); color: var(--text-both);`',          // a definition, then a use
      '',
    ].join('\n'),
  }, CONFIG)
  await capture(() => runStart({ root: tmp }))
  const idy = parseIdentityText(fs.readFileSync(path.join(tmp, '.dna/identity.yaml'), 'utf8'))
  expect(idy.palette['text-used']?.tier === 'semantic' && idy.palette['text-both']?.tier === 'semantic', `[js definition] a role-named token USED in JS/TS is semantic (got ${JSON.stringify([idy.palette['text-used']?.tier, idy.palette['text-both']?.tier])})`)
  expect(idy.palette['text-defined'] && idy.palette['text-defined'].tier == null, `[js definition] one that only appears inside another property's definition is not (got tier ${JSON.stringify(idy.palette['text-defined']?.tier)})`)
  expect(idy.palette['text-ünï'] && idy.palette['text-ünï'].tier == null, `[js definition] …including when the DEFINED property's name is non-ASCII (got tier ${JSON.stringify(idy.palette['text-ünï']?.tier)})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── 7. no reader keeps a name rule of its own ──
// Issue #263 — this used to be one grep for two spellings of a name pattern, which any
// third spelling walked past (`--[0-9a-z-]+`, `--[^\s:)]+`). What constrains a reader is
// its BEHAVIOUR, so that is what is asserted: every reader of a custom-property name is
// driven with one name of each class the shared rule accepts — and a reader with a
// narrower rule of its own gets at least one of them wrong. The grep stays as a tripwire,
// over every pattern shape rather than two.
{
  const { relativeColorOriginToken, isColorFnWithVarRef, isColorForm } = await import('../core/color-forms.mjs')
  const { classifyCssDecl, classifyClass } = await import('../core/resolvers.mjs')
  const { firstVarRefName, firstStrictVarRefName, declaredNamesInText, stripDeclsInText } = await import('../core/custom-props.mjs')
  // one name per class: lowercase-kebab, `_`, uppercase, digit-first, leading `-`,
  // non-ASCII (Latin, CJK), trailing `-`, a single character, an Object.prototype member
  const CLASSES = ['brand-500', '_priv', 'x_y', 'Upper', 'fontSize', '9lives', '0', '-lead', 'héllo', '日本', 'a-', 'q', 'constructor', '__proto__']
  const irModel = { colorTokens: new Set(), varDefs: new Set(), fontTokens: new Map() }
  const READERS = {
    'customPropName (declaration)': (n) => customPropName(`--${n}`),
    'varRefNames (loose reference)': (n) => varRefNames(`1px var( --${n} , 2px)`)[0],
    'firstVarRefName': (n) => firstVarRefName(`calc(var(--${n}) * 2)`),
    'strictVarRefNames (exact reference)': (n) => strictVarRefNames(`0 0 var(--${n})`)[0],
    'firstStrictVarRefName': (n) => firstStrictVarRefName(`var(--${n})`),
    'wholeVarRefName (alias value)': (n) => wholeVarRefName(`var(--${n}, #fff)`),
    'declaredNamesInText (unparsed stylesheet)': (n) => declaredNamesInText(`:root { --${n}: #fff; `)[0],
    'stripDeclsInText (JS definition)': (n) => (stripDeclsInText(`a --${n}: var(--zz); b`) === 'a  b' ? n : `not stripped: ${stripDeclsInText(`a --${n}: var(--zz); b`)}`),
    'relativeColorOriginToken': (n) => relativeColorOriginToken(`oklch(from var(--${n}) l c h)`),
    'isColorFnWithVarRef (dna resolve)': (n) => (isColorFnWithVarRef(`hsl(var(--${n}) / .5)`) ? n : null),
    'color() custom colour space': (n) => (isColorForm(`color(--${n} 0.1 0.2 0.3)`) ? n : null),
    'checker: CSS declaration reference': (n) => classifyCssDecl('color', `var(--${n})`, irModel, {}).find((it) => it.kind === 'ref')?.token,
    'checker: gradient stop reference': (n) => classifyCssDecl('background', `linear-gradient(var(--${n}), #fff)`, irModel, {}).find((it) => it.kind === 'ref')?.token,
    'checker: background layer reference': (n) => classifyCssDecl('background', `linear-gradient(#000, #fff), var(--${n})`, irModel, {}).find((it) => it.kind === 'ref')?.token,
    'checker: arbitrary class reference': (n) => classifyClass(`bg-[var(--${n})]`, irModel, {})?.token,
    'checker: relative colour class': (n) => classifyClass(`bg-[oklch(from_var(--${n})_l_c_h)]`, irModel, {})?.token,
  }
  for (const [reader, read] of Object.entries(READERS)) {
    // `bg-[…]` classes are split on whitespace and Tailwind decodes `_` to a space, so a
    // name with `_` cannot be written in a relative-colour class at all
    const names = reader === 'checker: relative colour class' ? CLASSES.filter((n) => !n.includes('_')) : CLASSES
    const wrong = names.filter((n) => read(n) !== n).map((n) => `${n} → ${JSON.stringify(read(n))}`)
    expect(wrong.length === 0, `[one rule] ${reader} reads every class of name whole (wrong: ${JSON.stringify(wrong)})`)
  }
  // …and none of them reads an escaped name as its prefix
  const escaped = { varRefNames: varRefNames('var(--a\\:b)'), strict: strictVarRefNames('var(--a\\:b)'), whole: wholeVarRefName('var(--a\\:b)'), relative: relativeColorOriginToken('oklch(from var(--a\\:b) l c h)'), decl: customPropName('--a\\:b') }
  expect(JSON.stringify(escaped) === JSON.stringify({ varRefNames: [], strict: [], whole: null, relative: null, decl: null }), `[one rule] no reader takes --a from an escaped --a\\:b (got ${JSON.stringify(escaped)})`)

  // the whole pipeline, per class: declared → identity entry, used via var() → not a ghost,
  // aliased → primitive, unused → ghost. A reader with its own rule breaks one column.
  const usable = CLASSES
  const tokensCss = `:root {\n${usable.map((n, i) => `  --${n}: #${String(i + 10)}${String(i + 10)}${String(i + 10)};\n  --alias-${i}: var(--${n});\n  --unused-${n}: #${String(i + 40)}0000;`).join('\n')}\n}\n`
  const tmp = project('matrix', { 'styles/tokens.css': tokensCss, 'components/a.css': usable.map((_, i) => `.u${i} { color: var(--alias-${i}); }`).join('\n') + '\n' }, CONFIG)
  const { ret: started } = await capture(() => runStart({ root: tmp }))
  const idy = parseIdentityText(fs.readFileSync(path.join(tmp, '.dna/identity.yaml'), 'utf8'))
  const { ret: lint } = await capture(() => runLint({ root: tmp, audit: true }))
  const g = ghosts(lint)
  expect(started.skipped == null, `[one rule] pipeline: nothing skipped (got ${JSON.stringify(started.skipped?.files)})`)
  const bad = []
  usable.forEach((n, i) => {
    const v = `#${String(i + 10)}${String(i + 10)}${String(i + 10)}`
    if (idy.palette[n]?.value !== v) bad.push(`${n}: entry ${JSON.stringify(idy.palette[n])}`)
    if (idy.palette[n]?.tier !== 'primitive') bad.push(`${n}: tier ${idy.palette[n]?.tier}`)
    if (idy.palette[`alias-${i}`]?.resolves !== v) bad.push(`alias of ${n}: resolves ${idy.palette[`alias-${i}`]?.resolves}`)
    if (g.has(n)) bad.push(`${n}: reported as a ghost though an alias consumes it`)
    if (!g.has(`unused-${n}`)) bad.push(`unused-${n}: not reported as a ghost`)
  })
  expect(bad.length === 0, `[one rule] pipeline: every class of name is an entry with its value, a primitive behind its alias, alive — and its unused twin is a ghost (wrong: ${JSON.stringify(bad)})`)
  expect(g.size === usable.length, `[one rule] pipeline: the ghosts are exactly the ${usable.length} unused tokens (got ${g.size})`)
  fs.rmSync(tmp, { recursive: true, force: true })

  // the tripwire: outside custom-props.mjs, no code line in the package's logic writes a
  // pattern for what follows `--` in a custom-property name. Any regex-shaped
  // continuation counts — a class `--[…`, a group `--(…`, an escape `--\w`, a wildcard
  // `--.` — except the shared source itself; and a `var\(` matcher must take the name
  // from it too.
  const pkg = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
  const SHARED = /--\(?\$\{(?:CUSTOM_PROP_NAME_SRC|VAR_REF_SRC|STRICT_VAR_REF_SRC)\}/
  const offendersIn = (lines) => lines.flatMap((line, i) => {
    const code = line.trim()
    if (code.startsWith('//') || code.startsWith('*') || code.startsWith('/*')) return []
    const namePattern = /--(?:\[|\(|\\[a-zA-Z]|\.[*+?{])/.test(code.replace(SHARED, ''))
    const ownVarMatcher = /var\\\((?!\\s\*--\(?\$\{CUSTOM_PROP_NAME_SRC\}|--\(?\$\{CUSTOM_PROP_NAME_SRC\})/.test(code) && !/\$\{(?:VAR_REF_SRC|STRICT_VAR_REF_SRC)\}/.test(code) && /var\\\([^`'"/]*--/.test(code)
    return namePattern || ownVarMatcher ? [i + 1] : []
  })
  const offenders = []
  for (const dir of ['core', 'render', 'mcp', 'mcp/tools', 'figma']) {
    if (!fs.existsSync(path.join(pkg, dir))) continue
    for (const f of fs.readdirSync(path.join(pkg, dir)).filter((f) => f.endsWith('.mjs') && !(dir === 'core' && f === 'custom-props.mjs')))
      for (const n of offendersIn(fs.readFileSync(path.join(pkg, dir, f), 'utf8').split('\n'))) offenders.push(`${dir}/${f}:${n}`)
  }
  expect(offenders.length === 0, `[one rule] tripwire: no file but core/custom-props.mjs spells a custom-property name pattern (got ${JSON.stringify(offenders)})`)
  // the tripwire trips: each of these is a private name rule, in a shape the old grep missed or caught
  const PRIVATE_RULES = [
    'const RE = /--([a-z][\\w-]*)\\s*:/g', 'const RE = /--[a-z0-9-]+/', 'const RE = /--[0-9a-z-]+/', 'const RE = /--[^\\s:)]+/', 'const RE = /--\\w+/', 'const RE = /--(\\S+?):/',
    'const RE = /--.+?:/', 'const RE = /var\\(\\s*--([\\w-]+)/g', 'const RE = /var\\(--([a-z0-9-]+)\\)/', 'const RE = new RegExp(String.raw`var\\(\\s*--(${MY_OWN_NAME})`)', 'const RE = /hsl\\(var\\(--[-\\w]+\\)\\)/',
  ]
  const missed = PRIVATE_RULES.filter((l) => offendersIn([l]).length === 0)
  expect(missed.length === 0, `[one rule] tripwire: every private name pattern is caught (missed: ${JSON.stringify(missed)})`)
  const ALLOWED = [
    'const NAME = new RegExp(`^--(${CUSTOM_PROP_NAME_SRC})$`)', 'const R = new RegExp(String.raw`from\\s+var\\(\\s*--(${CUSTOM_PROP_NAME_SRC})\\s*\\)`)', 'const H = new RegExp(String.raw`hsla?\\(\\s*${VAR_REF_SRC}`)',
    'const v = varValues[n] ?? `var(--${n})`', "console.log(`--${name}: reads ${value}`)", "if (t === '--') continue", 'const m = tok.match(/^--$/)',
  ]
  const flagged = ALLOWED.filter((l) => offendersIn([l]).length !== 0)
  expect(flagged.length === 0, `[one rule] tripwire: the shared source, and plain text that prints a name, are not flagged (flagged: ${JSON.stringify(flagged)})`)
}

console.log(failures ? `\n${failures} failure(s)` : '\nok')
process.exit(failures ? 1 : 0)
