#!/usr/bin/env node
/**
 * Issue #175 — modern CSS colour functions (`oklch()`, `oklab()`, `lch()`, `lab()`,
 * `hwb()`, `color()`) are recognized everywhere a colour is recognized, through ONE
 * shared definition (`core/color-forms.mjs`) rather than the three drifting copies that
 * existed before (start.mjs, allow.mjs, resolvers.mjs).
 *
 * What this test pins down, in the order the value travels:
 *   1. the shared grammar — what is a colour and, just as importantly, what is NOT:
 *      relative colour syntax, `color-mix()`, `light-dark()`, anything with an inner
 *      `var()`, and a malformed/unterminated call all stay OUT, so they keep reaching
 *      the human as unclassified rather than being half-parsed into invented data (#111).
 *   2. the normalisation rule — trim, lowercase, collapse whitespace, ` / ` alpha
 *      separator, and NOTHING else: percentage vs number, `none` vs `0`, and differing
 *      precision are deliberately NOT equated (proving them equal needs the colour maths
 *      this package does not do), and hex/rgb/hsl normalisation is untouched.
 *   3. extraction — all six forms enter `palette` with provenance; the two half-parseable
 *      ones land in the existing `unclassified-value` skip bucket with their reason.
 *   4. enforcement — a raw `oklch()` literal is SEEN (it used to be invisible): equal to
 *      a palette token it suggests the token, otherwise it is reported.
 *   5. `dna resolve` and `dna allow color` answer honestly for these forms.
 *   6. the identity round-trip (#158): a value carrying spaces, `/` and `%` survives
 *      `dna start --force` byte-identically.
 *   7. no fabrication: a colour dna cannot NAME (anything non-hex, since the readable
 *      name is derived from the hex channels) is never auto-named into the palette — and
 *      never silently dropped either; it is a named skip.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { runStart, runLint, runAllow, runResolve, normColor } from '../core/index.mjs'
import { formatResolve } from '../core/resolve.mjs'
import { isColorForm, normalizeColorFn, decodeArbitrarySpaces, COLOR_FORMS_HELP } from '../core/color-forms.mjs'
import { setEngine } from '../core/engine.mjs'
// #694: learned is the default engine now; this test is about the old engine's behaviour, so it pins it
setEngine('old')

const HERE = path.dirname(fileURLToPath(import.meta.url))
const CORE = path.join(HERE, '../core')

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
console.log('\nmodern colour functions — one shared definition, no conversion, no fabrication (#175)')

// ── 1. the shared grammar ─────────────────────────────────────────────────────────────
for (const v of [
  '#fff', '#FFFFFF', '#ffffffcc', 'rgb(1, 2, 3)', 'rgba(1,2,3,.5)', 'hsl(142 71% 29%)',
  'hwb(120 10% 20%)', 'oklch(0.7 0.1 150)', 'oklch(0.7 0.1 150 / 50%)', 'oklab(0.4 0.1 -0.1)',
  'lch(50% 40 60)', 'lab(50% 40 59.5)', 'color(display-p3 0.5 0.2 0.1)', 'OKLCH( 0.7 0.1 150 )',
]) expect(isColorForm(v), `accepted colour form: ${v}`)

for (const [v, why] of [
  ['color-mix(in oklch, red, blue)', 'color-mix() is a computation, not a value dna can state'],
  ['oklch(from var(--brand) l c h)', 'relative colour syntax — the value depends on another token'],
  ['light-dark(#fff, #000)', 'light-dark() resolves per colour scheme, not to one value'],
  ['oklch(var(--l) 0.1 150)', 'an inner var() means the value is not known here'],
  ['oklch(0.7 0.1 150', 'unterminated — a parse failure, never data (#111)'],
  ['oklch 0.7 0.1 150)', 'malformed — no opening paren'],
  ['oklch()', 'names a function but states no colour — an empty call is not a value (#175 review)'],
  ['rgb()', 'same, and this one was already wrongly accepted before #175'],
  ['hwb(  )', 'whitespace is not an argument'],
  ['color( )', 'same'],
  ['#zzz', 'hex-shaped but not hex digits'],
  ['16px', 'a length, not a colour'],
  ['var(--brand)', 'a reference; only the extractor adds this, never the classifier'],
]) expect(!isColorForm(v), `rejected (stays unclassified): ${v} — ${why}`)

// ── 2. the normalisation rule ─────────────────────────────────────────────────────────
expect(normalizeColorFn('  OKLCH( 0.70   0.10 150/50% ) ') === 'oklch(0.70 0.10 150 / 50%)',
  'normalisation: trim + lowercase + collapsed whitespace + ` / ` alpha separator')
expect(normColor('OKLCH(0.7  0.1 150)') === normColor('oklch(0.7 0.1 150)'),
  'normalisation: two spellings of the same literal compare equal through normColor')
expect(normColor('oklch(70% 0.1 150)') !== normColor('oklch(0.7 0.1 150)'),
  'NOT equated: percentage form vs number form (equivalence unproven without colour maths)')
expect(normColor('oklch(0.7 none 150)') !== normColor('oklch(0.7 0 150)'),
  'NOT equated: `none` vs `0`')
expect(normColor('oklch(0.70 0.1 150)') !== normColor('oklch(0.7 0.1 150)'),
  'NOT equated: differing precision')
expect(normColor('oklch(0.7 0.1 150)') !== normColor('#2e7d32'),
  'NOT equated: a non-sRGB value and any hex — no cross-space equivalence is claimed')
// legacy forms keep byte-for-byte the normalisation they had before this issue
expect(normColor('#FFF') === '#ffffff', 'unchanged: short hex still expands')
expect(normColor('rgb(1,  2, 3)') === 'rgb(1,  2, 3)', 'unchanged: rgb() is not re-spaced')
expect(normColor('hsl(142 71% 29%)') === normColor('hsl(142, 71%, 29%)'), 'unchanged: #151 hsl→hex parity')
expect(normalizeColorFn('#fff') === null && normalizeColorFn('rgb(1,2,3)') === null,
  'the new normalisation is inert for hex and the legacy sRGB functions')
expect(decodeArbitrarySpaces('oklch(0.7_0.1_150)') === 'oklch(0.7 0.1 150)',
  "Tailwind's `_` space encoding is decoded in arbitrary values")
expect(decodeArbitrarySpaces('a\\_b') === 'a_b', "Tailwind's `\\_` escape stays a literal underscore")

// ── 3. ONE definition — no duplicated colour-function regex left in core/ ─────────────
{
  const offenders = []
  for (const f of fs.readdirSync(CORE)) {
    if (!f.endsWith('.mjs') || f === 'color-forms.mjs') continue
    const src = fs.readFileSync(path.join(CORE, f), 'utf8')
    for (const line of src.split('\n')) {
      if (/^\s*(\/\/|\*)/.test(line)) continue // prose may name the forms
      if (/rgba?\|hsla?|rgb\|rgba\|hsl\|hsla/.test(line)) offenders.push(`${f}: ${line.trim().slice(0, 70)}`)
    }
  }
  expect(offenders.length === 0, `no duplicate colour-form regex outside color-forms.mjs${offenders.length ? ' — found ' + offenders.join(' | ') : ''}`)
  expect(/oklch/.test(COLOR_FORMS_HELP), '`dna allow color`\'s error text enumerates the accepted forms from the shared definition')
}

// ── the fixture: a Tailwind-v4-style project whose tokens are modern colour functions ──
function mkProject() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-modern-color-'))
  const srcDir = 'src' // generic-ok: test fixture dir, matches DEFAULT_CONFIG.includePaths' own default
  const tokensRel = 'src/tokens.css' // generic-ok: test fixture path, matches DEFAULT_CONFIG.tokenSources's src/**/*.css glob
  const appCssRel = 'src/app.css' // generic-ok: test fixture path, same glob
  const appTsxRel = 'src/App.tsx' // generic-ok: test fixture path, under the fixture's own includePaths
  const rel = (p) => path.join(tmp, p)
  fs.mkdirSync(rel(srcDir), { recursive: true })
  fs.writeFileSync(rel(tokensRel), `:root {
  --brand: oklch(0.7 0.1 150);
  --brand-soft: OKLCH( 0.70   0.10 150 / 50% );
  --ink: lab(50% 40 59.5);
  --paper: hwb(120 10% 20%);
  --wide: color(display-p3 0.5 0.2 0.1);
  --deep: oklab(0.4 0.1 -0.1);
  --tint: lch(50% 40 60);
  --legacy: #2e7d32;
  --empty: oklch();
  --empty-legacy: rgb();
  --mixed: color-mix(in oklch, red, blue);
  --rel: oklch(from var(--brand) l c h);
}
`)
  fs.writeFileSync(rel(appCssRel), `.a { color: var(--brand); }
.b { color: oklch(0.7 0.1 150); }
.c { color: oklch(0.42 0.2 20); }
.d { color: color-mix(in oklch, red, blue); }
`)
  // Issue #229 — the `bg-[oklch(0.7_0.1_150)]` literal EQUALS the declared `--brand`, and
  // `dna start` now recognises that on the normalised form (it is covered by the palette,
  // counted, never re-listed). The `text-[oklch(0.33_0.1_250)]` literal is declared
  // nowhere, so it is the one that still exercises the unnamable-observed-colour bucket.
  fs.writeFileSync(rel(appTsxRel), 'export const App = () => <div className="bg-[oklch(0.7_0.1_150)] text-[oklch(0.33_0.1_250)]" />\n')
  return tmp
}

const tmp = mkProject()
const started = await capture(() => runStart({ yes: true, root: tmp }))
const idy = fs.readFileSync(path.join(tmp, '.dna/identity.yaml'), 'utf8')

// ── 4. extraction — every form in, with provenance; the unparseable ones accounted for ─
for (const [name, value] of [
  ['brand', 'oklch(0.7 0.1 150)'],
  ['brand-soft', 'oklch(0.70 0.10 150 / 50%)'],
  ['ink', 'lab(50% 40 59.5)'],
  ['paper', 'hwb(120 10% 20%)'],
  ['wide', 'color(display-p3 0.5 0.2 0.1)'],
  ['deep', 'oklab(0.4 0.1 -0.1)'],
  ['tint', 'lch(50% 40 60)'],
  ['legacy', '#2e7d32'],
]) expect(new RegExp(`^  ${name}: \\{ value: "${value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`, 'm').test(idy),
  `palette: ${name} = ${value} (declared, with provenance)`)
expect(/from: code/.test(idy), 'palette entries carry provenance like any other token')
expect(!/unclassified/.test(idy), 'no skip reason leaked into identity.yaml')

for (const n of ['empty', 'empty-legacy'])
  expect(new RegExp(`unclassified-value: --${n}`).test(started.out),
    `an empty colour call (--${n}) is reported as unclassified-value — a value entering an artifact must be well-formed`)
expect(/unclassified-value: --mixed/.test(started.out) && /color-mix/.test(started.out),
  'color-mix() is reported as unclassified-value with its reason — never half-parsed')
expect(/unclassified-value: --rel/.test(started.out) && /oklch\(from/.test(started.out),
  'relative colour syntax is reported as unclassified-value with its reason')
expect(!/^  (mixed|rel):/m.test(idy), 'neither half-parseable value entered the palette')

// ── 5. no fabricated name for a colour dna cannot name ────────────────────────────────
expect(!/value: "(oklch|rgb|hwb|color)\(\s*\)"/.test(idy), 'an empty colour call never enters the palette as a token whose value is nothing')
expect(/unnamable-observed-color/.test(started.out),
  'an observed non-hex literal is reported in a NAMED skip bucket — surfaced, not dropped')
expect(!/^  (red|green|blue|grey|teal)[^:]*: \{ value: "oklch/m.test(idy),
  'no hue name is invented for an oklch literal (hueName reads hex channels — for anything else it would fabricate a hue from NaN)')

// ── 6. enforcement — the raw literal is SEEN ──────────────────────────────────────────
{
  const { out } = await capture(() => runLint({ root: tmp, audit: true }))
  expect(/color-family-allowlist.*oklch\(0\.42 0\.2 20\)/.test(out),
    'a raw oklch() literal that is NOT a palette value is reported (it used to be invisible)')
  expect(/prefer-token-class.*bg-\[oklch\(0\.7_0\.1_150\)\]/.test(out) && /"brand"/.test(out),
    'an arbitrary class equal to a palette token suggests that token by name (Tailwind `_` decoded)')
  expect(!/color-mix/.test(out), 'color-mix() produces no finding at all — no value dna could state')
}
{
  // prefer-token defaults to `off` (it is a style upgrade, never a first-run error) —
  // turn it on to prove the decl-origin literal that EQUALS a token is matched, exactly
  // as a hex literal is today.
  const cfgPath = path.join(tmp, 'ds-lint.config.json')
  const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'))
  cfg.rules = { ...cfg.rules, 'prefer-token': { severity: 'warn' } }
  fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2))
  const { out } = await capture(() => runLint({ root: tmp, audit: true }))
  expect(/prefer-token\s.*color: oklch\(0\.7 0\.1 150\)/.test(out),
    'a CSS-decl oklch() literal equal to a palette token is matched by prefer-token')
  fs.writeFileSync(cfgPath, JSON.stringify({ ...cfg, rules: { ...cfg.rules, 'prefer-token': { severity: 'off' } } }, null, 2))
}

// ── 7. dna resolve ────────────────────────────────────────────────────────────────────
{
  const hit = await runResolve({ root: tmp, value: 'oklch(0.7 0.1 150)' })
  expect(hit.status === 'resolved' && hit.matches.some((m) => m.token === 'brand'), 'resolve: a token value resolves to its token')
  const loose = await runResolve({ root: tmp, value: 'OKLCH(0.7   0.1 150)' })
  expect(loose.status === 'resolved', 'resolve: a differently-spaced spelling resolves through the same normalisation')
  const miss = await runResolve({ root: tmp, value: 'oklch(0.42 0.2 20)' })
  expect(miss.status === 'not-a-token', 'resolve: a well-formed non-token answers "not a token", not a crash and not a tick')
  const hexTwin = await runResolve({ root: tmp, value: '#2e7d32' })
  expect(hexTwin.matches.every((m) => m.token !== 'brand'), 'resolve: a hex never resolves to an oklch token — no cross-space equivalence')
  // #147's exit-code contract, restated by the Lead during #175 review: a well-formed
  // value that simply isn't a token is a valid answer (not-a-token, exit 0); only
  // genuinely malformed input is a usage error (invalid, exit 1).
  for (const v of ['hsl(var(--primary))', 'rgb(var(--x))', 'hsl(var(--a), 0.5)']) {
    const r = await runResolve({ root: tmp, value: v })
    expect(r.status === 'not-a-token', `resolve: '${v}' is well-formed CSS (the #151 channel idiom) — "not a token", exit 0, never "invalid"`)
  }
  for (const v of ['#12', '#1234567', 'oklch()', 'rgb()', 'hwb(  )']) {
    const r = await runResolve({ root: tmp, value: v })
    expect(r.status === 'invalid', `resolve: '${v}' is genuinely malformed — "invalid", exit 1`)
  }
  const mix = await runResolve({ root: tmp, value: 'color-mix(in oklch, red, blue)' })
  expect(mix.status === 'invalid', 'resolve: color-mix() is reported unrecognizable rather than resolved against an invented value')
}

// ── 8. dna allow color + the #158 identity round-trip ─────────────────────────────────
{
  const bad = await runAllow({ everywhere: true, root: tmp, axis: 'color', valueArg: 'nope(1 2 3)', as: 'x', why: 'y' })
  expect(bad.code === 1 && /oklch\(\)/.test(bad.message), 'allow color: the rejection message lists the accepted forms, including the modern ones')
  // The colour axis is keyed by name, so `--as` is required for EVERY value — hex
  // included (core/allow.mjs, the shared axis gate). Pinned for both, because #175's
  // first attempt added a second, unreachable non-hex-only check behind this one and a
  // test that could not tell the two apart.
  for (const v of ['oklch(0.55 0.15 275 / 50%)', '#3f7d5b']) {
    const noName = await runAllow({ everywhere: true, root: tmp, axis: 'color', valueArg: v, why: 'chart series' })
    expect(noName.code === 1 && /--as <name> is required/.test(noName.message),
      `allow color: --as is required for ${v} — the colour axis is keyed by name, so dna never synthesizes one here`)
  }
  const ok = await runAllow({ everywhere: true, root: tmp, axis: 'color', valueArg: 'oklch(0.55 0.15 275 / 50%)', as: 'chart-blue', why: 'chart series' })
  expect(ok.code === 0, 'allow color: an oklch value with alpha is adopted')
  const dup = await runAllow({ everywhere: true, root: tmp, axis: 'color', valueArg: 'OKLCH(0.55  0.15 275 / 50%)', as: 'chart-blue-2', why: 'again' })
  expect(dup.status === 'no-op', 'allow color: the same value spelled differently is recognized as already legal — no second entry')

  const a = await capture(() => runStart({ yes: true, root: tmp, force: true }))
  const afterFirst = fs.readFileSync(path.join(tmp, '.dna/identity.yaml'), 'utf8')
  const b = await capture(() => runStart({ yes: true, root: tmp, force: true }))
  const afterSecond = fs.readFileSync(path.join(tmp, '.dna/identity.yaml'), 'utf8')
  expect(/chart-blue: \{ value: "oklch\(0\.55 0\.15 275 \/ 50%\)"/.test(afterFirst),
    '#158 round-trip: a value containing spaces, `/` and `%` is written and read back verbatim')
  expect(afterFirst === afterSecond, '`dna start --force` twice → byte-identical identity.yaml')
  expect(/identity unchanged/.test(b.out), '…and the second run says so: "identity unchanged"')
  expect(/palette: \d+ declared/.test(a.out), 'the forced re-extraction still reports a palette')
}

// ── 9. Issue #218 — relative colour syntax is a COMPUTED value, and the liveness split ─
//
// `bg-[oklch(from_var(--b)_l_c_h)]` contains `var(--b)`, and resolvers.mjs's
// arbitrary-class branch tested for exactly that, so the whole expression was classified
// as a plain token REFERENCE to `--b`. That reads a colour DERIVED from `--b` as if it
// were `--b`'s own value, and it did so silently: nothing told the human that a value had
// been seen and not resolved.
//
// The honest answer has two halves, and they point opposite ways:
//   • VALUE — unknowable. dna cannot evaluate `from <origin> l c h` without the colour
//     maths this package refuses to do. So: never a resolvable colour, never a palette
//     entry, never an `arbitrary-values` violation, never resolved to `--b`'s colour.
//     Routed to a named value-level skip bucket (`relative-color-syntax`) instead, in the
//     printed report and in the `dna_check` payload.
//   • LIVENESS — live. Delete `--b` and the declaration breaks, so `ghost-tokens` must
//     keep counting it as a use. This is #153's ruling ("a token can't be dead while a
//     live composition consumes it, regardless of the wrapping function") applied to a
//     wrapper #153 didn't have a name for yet.
{
  const tmp2 = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-relative-color-'))
  const rel2 = (p) => path.join(tmp2, p)
  fs.mkdirSync(rel2('src'), { recursive: true }) // generic-ok: test fixture dir, matches DEFAULT_CONFIG.includePaths' own default
  const TOKENS = ':root {\n  --b: #123456;\n  --brand: #2e7d32;\n  --dead: #ff0000;\n}\n'
  fs.writeFileSync(rel2('src/tokens.css'), TOKENS) // generic-ok: test fixture path, matches DEFAULT_CONFIG.tokenSources's src/**/*.css glob
  // The class form (underscore-encoded per #175) AND the CSS-declaration form — both
  // readers had the same bug and both must take the same branch.
  fs.writeFileSync(rel2('src/App.tsx'), 'export const App = () => <div className="bg-[oklch(from_var(--b)_l_c_h)]" />\n') // generic-ok: test fixture path, under the fixture's own includePaths
  fs.writeFileSync(rel2('src/app.css'), '.x { color: oklch(from var(--brand) l c h); }\n') // generic-ok: test fixture path, same glob

  const s2 = await capture(() => runStart({ yes: true, root: tmp2 }))
  const idy2 = fs.readFileSync(path.join(tmp2, '.dna/identity.yaml'), 'utf8')
  expect(!/oklch\(from/.test(idy2),
    '#218 extraction: a relative colour never becomes a palette entry — dna cannot state its value')
  expect(/observed-in-usage/.test(s2.out) && /palette: 3 declared \+ 0 observed-in-usage/.test(s2.out),
    `#218 extraction: and it adds no observed-in-usage colour either (got "${s2.out.split('\n')[1]}")`)

  const { out: out2, ret: ret2 } = await capture(() => runLint({ root: tmp2, audit: true }))

  // the liveness half
  expect(/ghost-tokens\s+--dead/.test(out2),
    '#218 control: a genuinely unused token is still reported as a ghost')
  expect(!/ghost-tokens\s+--b\b/.test(out2),
    '#218 liveness: `oklch(from var(--b) …)` DOES consume --b — it is not a ghost (#153, applied to relative colour syntax)')
  expect(!/ghost-tokens\s+--brand\b/.test(out2),
    '#218 liveness: the same holds for the CSS-declaration form')

  // the value half
  expect(!/arbitrary-values/.test(out2) && !/color-family-allowlist/.test(out2) && !/prefer-token-class/.test(out2),
    '#218 value: a computed colour is never flagged as an arbitrary literal or matched against the palette')
  expect(ret2.skipped?.valueCount === 2 && ret2.skipped.valuesByReason['relative-color-syntax'] === 2,
    `#218 value: both forms land in the named value-level skip bucket (got ${JSON.stringify(ret2.skipped)})`)
  expect((ret2.skipped?.values || []).every((v) => v.reason === 'relative-color-syntax' && /^oklch\(from var\(--(b|brand)\) l c h\)$/.test(v.value)),
    '#218 value: each skipped value is reported with its underscore-DECODED text (#175), not Tailwind\'s encoding')
  expect((ret2.skipped?.values || []).map((v) => v.consumesToken).sort().join(',') === 'b,brand',
    '#218: the bucket records which token each expression consumes — the one thing dna may assert about it')
  expect(/relative-color-syntax: .*App\.tsx:1/.test(out2) && /relative-color-syntax: .*app\.css:1/.test(out2),
    '#218: both are printed by file:line, never silently dropped')
  expect(/value\(s\) not resolved \(2 relative-color-syntax\)/.test(out2),
    '#218: the headline says so too — a partial picture must not read as a complete one')
  expect(ret2.skipped?.count === 0 && Array.isArray(ret2.skipped?.files) && ret2.skipped.files.length === 0,
    '#218: the FILE-level coverage counts are untouched — every file really was examined in full (#105\'s invariant holds)')

  // dna resolve
  const r2 = await runResolve({ root: tmp2, value: 'oklch(from var(--b) l c h)' })
  expect(r2.status === 'not-a-token' && r2.reason === 'relative-color-syntax' && r2.consumesToken === 'b',
    '#218 resolve: well-formed CSS, so exit 0 / not-a-token (#147) — with the reason named')
  expect(!/would flag this literal/.test(formatResolve(r2)) && /computed from --b/.test(formatResolve(r2)),
    '#218 resolve: the printed sentence no longer claims `dna check` would flag it — because it does not')

  // control — the same project with the relative forms removed
  const tmp3 = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-relative-color-control-'))
  fs.mkdirSync(path.join(tmp3, 'src'), { recursive: true }) // generic-ok: test fixture dir, matches DEFAULT_CONFIG.includePaths' own default
  fs.writeFileSync(path.join(tmp3, 'src/tokens.css'), ':root {\n  --b: #123456;\n}\n') // generic-ok: test fixture path, matches DEFAULT_CONFIG.tokenSources's src/**/*.css glob
  fs.writeFileSync(path.join(tmp3, 'src/App.tsx'), 'export const App = () => <div className="bg-[var(--b)]" />\n') // generic-ok: test fixture path, under the fixture's own includePaths
  await capture(() => runStart({ yes: true, root: tmp3 }))
  const { out: out3, ret: ret3 } = await capture(() => runLint({ root: tmp3, audit: true }))
  expect(ret3.skipped === null && !/not resolved/.test(out3),
    '#218 control: a project with none of these forms reports nothing new and keeps `skipped: null` — byte-identical output')
  expect(!/ghost-tokens\s+--b\b/.test(out3),
    '#218 control: a plain `var(--b)` arbitrary class is still an ordinary token reference — that path is untouched')
}

console.log(failures ? `\n✗ modern colour functions — ${failures} failure(s).` : '\n✓ modern colour functions — recognized, normalized, enforced, and never converted or invented.')
process.exit(failures ? 1 : 0)
