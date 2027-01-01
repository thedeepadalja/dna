#!/usr/bin/env node
/**
 * Issue #275 — a relative colour (`rgb(from …)`, `oklch(from …)`, any colour function with
 * `from`) is treated the same way in every position and every command: computed, never a
 * value. One regression section per observed behaviour of the issue:
 *
 *   1. in `border` / `box-shadow` it was a plain literal (`color-family-allowlist`) and
 *      `dna start` listed it as `unnamable-observed-color`; in `color:` it was
 *      `relative-color-syntax`. Now `relative-color-syntax` in both, nothing observed;
 *   2. its origin hex was a literal of its own (`(rgb() argument #123456)`), so one such
 *      declaration had two findings. Now one item per relative colour, the origin unread;
 *   3. over a named origin (`rgb(from red r g b / 50%)`) it produced nothing in
 *      `text-shadow`, `outline`, a `var()` fallback or a `$var`. Now reported there too;
 *   4. `dna resolve` answered any `fn(from …)` as relative colour syntax, exit 0, malformed
 *      or not. Now a malformed one is invalid input, exit 1;
 *   5. a paren-free one was adoptable with `dna allow color` and a palette value from a
 *      custom property. Now refused by name, an `unclassified-value` skip naming the
 *      reason, and an identity entry holding one from an earlier version is named on
 *      `--force` (and kept, as every adopted entry is) — never a palette value;
 *   6. legacy colour-function text was compared with its whitespace: after `dna allow color
 *      "rgba(#aabbcc, 0.5)"`, `bg-[rgba(#aabbcc,0.5)]` was still flagged. Now compared after
 *      whitespace normalisation, in check, resolve, allow and start.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { computeIdentity, runStart, runLint, runAllow, runResolve, buildModel } from '../core/index.mjs'
import { loadConfig } from '../core/lint.mjs'
import { classifyCssDecl, RESOLVERS } from '../core/resolvers.mjs'
import { isColorForm, isWellFormedRelativeColor } from '../core/color-forms.mjs'
import { loadDefaultTypescript } from '../core/ts-capability.mjs'
import { setEngine } from '../core/engine.mjs'
// #694: learned is the default engine now; this test is about the old engine's behaviour, so it pins it
setEngine('old')
// #330 — the readers this file calls directly (outside a command) use the typescript found from here
await loadDefaultTypescript()

const BIN = fileURLToPath(new URL('../bin/dna.mjs', import.meta.url))
let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg.replace(/ \(got[\s\S]*$/, '')}`) }
async function capture(fn) {
  const orig = console.log
  let out = ''
  console.log = (...a) => { out += a.join(' ') + '\n' }
  let ret
  try { ret = await fn() } finally { console.log = orig }
  return { out, ret }
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const hasTs = !!RESOLVERS.jsts
console.log('\nrelative-colours (issue #275) — a relative colour is computed, never a value, in every position and command')

function project(name, files, config = { includePaths: ['styles', 'ui'], tokenSources: ['styles/tokens.css'] }) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `dna-relative-${name}-`))
  fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), JSON.stringify(config))
  for (const [f, c] of Object.entries(files)) write(tmp, f, c)
  return tmp
}
function write(tmp, f, c) {
  fs.mkdirSync(path.dirname(path.join(tmp, f)), { recursive: true })
  fs.writeFileSync(path.join(tmp, f), c)
}
const TOKENS = { 'styles/tokens.css': ':root { --ink: #111111; }\n', 'styles/base.css': '.z { color: var(--ink); }\n' }
const lint = async (tmp) => {
  const { ret, out } = await capture(() => runLint({ root: tmp, audit: true }))
  return { ret, out, findings: [...ret.errors, ...ret.warnings].filter((f) => f.rule !== 'ghost-tokens').map((f) => `${f.file}:${f.line} ${f.rule} ${f.value}`), relative: (ret.skipped?.values || []).filter((v) => v.reason === 'relative-color-syntax').map((v) => `${v.file}:${v.line} ${v.value}`) }
}
const skipsOf = (r, reason) => (r.skipped?.files || []).filter((s) => s.reason === reason)
const model = { colorTokens: new Set(), varDefs: new Set(), fontTokens: new Map() }
const kinds = (prop, value) => classifyCssDecl(prop, value, model, {}).map((it) => it.computed ?? `${it.kind}:${it.hex ?? it.token}`)

// ── 1. border / box-shadow: relative-color-syntax, as in color: ──
{
  for (const [prop, value] of [['color', 'rgb(from #123456 r g b)'], ['border', '1px solid rgb(from #123456 r g b)'], ['box-shadow', '0 0 1px rgb(from #123456 r g b)'], ['box-shadow', '0 0 1px #111111, inset 0 0 2px oklch(from #123456 l c h)']])
    expect(kinds(prop, value).filter((k) => k === 'relative-color-syntax').length === 1 && !kinds(prop, value).some((k) => /#123456|from/.test(k)), `[1] ${prop}: ${value} → one relative-color-syntax item, no colour (got ${JSON.stringify(kinds(prop, value))})`)
  const tmp = project('one', { ...TOKENS })
  await capture(() => runStart({ root: tmp }))
  write(tmp, 'styles/a.css', '.a { color: rgb(from #123456 r g b); }\n.b { border: 1px solid rgb(from #123456 r g b); }\n.c { box-shadow: 0 0 1px rgb(from #123456 r g b); }\n')
  const l = await lint(tmp)
  expect(l.findings.length === 0, `[1] dna check: no colour finding for a relative colour in color, border or box-shadow (got ${JSON.stringify(l.findings)})`)
  expect(same(l.relative, ['styles/a.css:1 rgb(from #123456 r g b)', 'styles/a.css:2 rgb(from #123456 r g b)', 'styles/a.css:3 rgb(from #123456 r g b)']), `[1] …each is relative-color-syntax, the same in all three (got ${JSON.stringify(l.relative)})`)
  const r = await computeIdentity({ root: tmp, force: true })
  expect(skipsOf(r, 'unnamable-observed-color').length === 0, `[1] dna start: not an unnamable-observed-color (got ${JSON.stringify(skipsOf(r, 'unnamable-observed-color').map((s) => s.file))})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── 2. one finding per declaration: the origin is not a literal of its own ──
{
  for (const [prop, value] of [['color', 'rgb(from #abcdef r g b)'], ['border-top', '1px solid rgb(from #abcdef r g b)'], ['text-shadow', '0 0 1px rgb(from #abcdef r g b)'], ['color', 'oklch(from #abcdef calc(l + .1) c h)'], ['border', '1px solid oklch(from #abcdef calc(l + .1) c h)'], ['color', 'rgb(from var(--x, #abcdef) r g b)'], ['$c', 'rgb(from #abcdef r g b)']])
    expect(same(kinds(prop, value), ['relative-color-syntax']), `[2] ${prop}: ${value} → exactly one item, the relative colour — no (rgb() argument #abcdef) (got ${JSON.stringify(kinds(prop, value))})`)
  const tmp = project('two', { ...TOKENS })
  await capture(() => runStart({ root: tmp }))
  write(tmp, 'styles/a.css', '.a { color: rgb(from #abcdef r g b); border-top: 1px solid rgb(from #abcdef r g b); }\n')
  write(tmp, 'styles/b.scss', '$c: rgb(from #abcdef r g b);\n')
  const l = await lint(tmp)
  expect(l.findings.length === 0 && l.relative.length === 3, `[2] dna check: no finding on the origin hex, one relative-color-syntax line per relative colour (got ${JSON.stringify([l.findings, l.relative])})`)
  // a real literal beside a relative colour is still read
  expect(same(kinds('box-shadow', '0 0 1px rgb(from #abcdef r g b), 0 0 2px #fedcba'), ['color:#fedcba', 'relative-color-syntax']), `[2 control] a literal in the next shadow is still the shadow's colour (got ${JSON.stringify(kinds('box-shadow', '0 0 1px rgb(from #abcdef r g b), 0 0 2px #fedcba'))})`)
  expect(same(kinds('outline', '1px solid #fedcba'), ['color:#fedcba']), '[2 control] a plain literal is unchanged')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── 3. a named origin, in text-shadow, outline, a var() fallback, a $var ──
{
  const NAMED = 'rgb(from red r g b / 50%)'
  const tmp = project('three', { ...TOKENS })
  await capture(() => runStart({ root: tmp }))
  write(tmp, 'styles/a.css', `.a { text-shadow: 0 0 1px ${NAMED}; }\n.b { outline: 1px solid ${NAMED}; }\n.c { color: var(--x, ${NAMED}); }\n.d { color: ${NAMED}; }\n`)
  write(tmp, 'styles/b.scss', `$c: ${NAMED};\n`)
  if (hasTs) write(tmp, 'ui/a.tsx', `export const s = { textShadow: '0 0 1px ${NAMED}', outline: '1px solid ${NAMED}' }\n`)
  const l = await lint(tmp)
  const want = ['styles/a.css:1', 'styles/a.css:2', 'styles/a.css:3', 'styles/a.css:4', 'styles/b.scss:1', ...(hasTs ? ['ui/a.tsx:1', 'ui/a.tsx:1'] : [])].map((at) => `${at} ${NAMED}`)
  expect(same([...l.relative].sort(), [...want].sort()), `[3] every position reports the relative colour over a named origin (got ${JSON.stringify(l.relative)})`)
  expect(l.findings.length === 0, `[3] …and flags nothing (got ${JSON.stringify(l.findings)})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── 4. dna resolve refuses a malformed relative colour ──
{
  const tmp = project('four', { ...TOKENS })
  await capture(() => runStart({ root: tmp }))
  const run = (v) => spawnSync('node', [BIN, 'resolve', v], { cwd: tmp, encoding: 'utf8' })
  for (const v of ['rgb(from nonsense garbage)', 'rgb(from #123)', 'oklch(from #123 l c)', 'rgb(from #123, r, g, b)', 'color(from #123 nope r g b)', 'rgb(from var(--x) r g b', 'rgb(from $c r g b)']) {
    const s = run(v)
    expect(s.status === 1 && /malformed relative colour syntax/.test(s.stdout), `[4] dna resolve '${v}' → invalid, exit 1 (status ${s.status}: ${s.stdout.trim().slice(0, 90)})`)
  }
  // round 2: the grammar is strict — an origin that is not a colour, another function's channels
  for (const v of ['rgb(from nonsense r g b)', 'rgb(from brand r g b)', 'rgb(from from r g b)', 'rgb(from #123456 x y z)', 'rgb(from #123456 l c h)']) {
    const s = run(v)
    expect(s.status === 1 && /malformed relative colour syntax/.test(s.stdout), `[4 strict] dna resolve '${v}' → invalid, exit 1 (status ${s.status}: ${s.stdout.trim().slice(0, 90)})`)
  }
  // one accepted and one refused case per function family, color() in an RGB, an XYZ and an unknown space
  const FAMILIES = [
    ['rgb(from #123456 r g b / alpha)', 'rgb(from #123456 h s l)'],
    ['rgba(from red r g calc(b + 10))', 'rgba(from red r g)'],
    ['hsl(from #123456 h s l)', 'hsl(from #123456 r g b)'],
    ['hsla(from #123456 120deg s l / .5)', 'hsla(from #123456 h 120deg l)'], // an angle only in the hue channel
    ['hwb(from #123456 h w b)', 'hwb(from #123456 h s l)'],
    ['lab(from #123456 l a b)', 'lab(from #123456 l c h)'],
    ['oklab(from #123456 l a b / 50%)', 'oklab(from #123456 x y z)'],
    ['lch(from #123456 l c h)', 'lch(from #123456 l a b)'],
    ['oklch(from #123456 l c 30deg)', 'oklch(from #123456 30deg c h)'],
    ['color(from #123456 display-p3 r g b)', 'color(from #123456 display-p3 x y z)'],
    ['color(from #123456 xyz-d65 x y z / alpha)', 'color(from #123456 xyz r g b)'],
    ['color(from #123456 srgb-linear r none b)', 'color(from #123456 nope r g b)'],
  ]
  for (const [ok, bad] of FAMILIES) {
    expect(isWellFormedRelativeColor(ok) && run(ok).status === 0, `[4 strict] well-formed: ${ok} (exit ${run(ok).status})`)
    expect(!isWellFormedRelativeColor(bad) && run(bad).status === 1, `[4 strict] malformed: ${bad} (exit ${run(bad).status})`)
  }
  // round 3: every color() space dna names, with its own channels
  for (const sp of ['srgb', 'srgb-linear', 'display-p3', 'display-p3-linear', 'a98-rgb', 'prophoto-rgb', 'rec2020', 'rec2100-pq', 'rec2100-hlg', 'rec2100-linear'])
    expect(isWellFormedRelativeColor(`color(from #123456 ${sp} r g b)`) && !isWellFormedRelativeColor(`color(from #123456 ${sp} x y z)`), `[4 spaces] ${sp} takes r g b`)
  for (const sp of ['xyz', 'xyz-d50', 'xyz-d65'])
    expect(isWellFormedRelativeColor(`color(from #123456 ${sp} x y z)`) && !isWellFormedRelativeColor(`color(from #123456 ${sp} r g b)`), `[4 spaces] ${sp} takes x y z`)
  // round 3: no angle as alpha; two glued calls are not one; no percentage in a hue channel
  for (const v of ['rgb(from #123 r g b / 10deg)', 'rgb(from var(--a)var(--b) r g b)', 'rgb(from #123 calc(r)calc(g) g b)', 'hsl(from #123 50% s l)', 'oklch(from #123 l c 50%)', 'hwb(from #123 10% w b)']) {
    const s = run(v)
    expect(!isWellFormedRelativeColor(v) && s.status === 1, `[4 strict] refused: ${v} (exit ${s.status})`)
  }
  for (const v of ['hsl(from #123 120 s l)', 'oklch(from #123 l c none)', 'hsl(from #123 h 50% 40%)', 'rgb(/*a*/from #123 r g b)', 'rgb(from var(--a) r g b / var(--x))'])
    expect(run(v).status === 0, `[4 strict] accepted: ${v} (exit ${run(v).status})`)
  for (const v of ['RGB(FROM RED R G B / ALPHA)', 'OKLCH(From CurrentColor L C H)', 'Color(from #123 XYZ X Y Z)', 'rgb(from /* c */ #6789ab r g b)', 'rgb(from Transparent r g b)', 'rgb(from rgb(from #444444 r g b) r g b)'])
    expect(isWellFormedRelativeColor(v) && run(v).status === 0, `[4 strict] accepted: ${v} (exit ${run(v).status})`)
  for (const v of ['rgb(from #123456 r g b)', 'rgb(from red r g b / 50%)', 'oklch(from var(--ink) calc(l + .1) c h / .5)', 'color(from #123456 display-p3 r g b)', 'hsl(from rgb(0 0 0) h s l)', 'lab(from currentColor l a b / alpha)']) {
    const s = run(v)
    expect(s.status === 0 && /is relative colour syntax/.test(s.stdout), `[4 control] dna resolve '${v}' → well-formed, answered as relative colour syntax, exit 0 (status ${s.status}: ${s.stdout.trim().slice(0, 90)})`)
  }
  // round 4: a comment anywhere does not hide the origin token
  for (const v of ['oklch(/* x */ from var(--ink) l c h)', 'oklch(from /* x */ var(--ink) l c h)', 'oklch(from var(/*x*/--ink) l c h)']) {
    const c = await runResolve({ root: tmp, value: v })
    expect(c.status === 'not-a-token' && c.consumesToken === 'ink' && /computed from --ink/.test(c.message), `[4 comments] ${v}: not-a-token, origin token ink, message names --ink (got ${JSON.stringify([c.status, c.consumesToken, c.message])})`)
  }
  const r = await runResolve({ root: tmp, value: 'rgb(from nonsense garbage)' })
  expect(r.status === 'invalid' && r.reason === 'relative-color-syntax', `[4] runResolve: status invalid, reason named (got ${JSON.stringify([r.status, r.reason])})`)
  expect(isWellFormedRelativeColor('oklch(from var(--b) l c h)') && !isWellFormedRelativeColor('rgb(from nonsense garbage)') && !isWellFormedRelativeColor('rgb(255 0 0)'), '[4] isWellFormedRelativeColor')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// ── 5. never adoptable, never a palette value; an earlier version's entry is named on --force ──
{
  expect(!isColorForm('rgb(from #123456 r g b)') && !isColorForm('oklch(from #123456 l c h)'), '[5] a paren-free relative colour is no colour form')
  const tmp = project('five', { ...TOKENS, 'styles/tokens.css': ':root { --ink: #111111; --rel: rgb(from #123456 r g b); }\n' })
  const { out, ret } = await capture(() => runStart({ root: tmp }))
  const relSkip = skipsOf(ret, 'unclassified-value').find((s) => s.file === '--rel')
  expect(!!relSkip && /relative colour syntax \(relative-color-syntax\)/.test(relSkip.detail), `[5] a custom property holding one is an unclassified-value skip naming relative-color-syntax (got ${JSON.stringify(relSkip)})`)
  expect(/unclassified-value: --rel — relative colour syntax/.test(out), '[5] …printed by dna start')
  const idPath = path.join(tmp, '.dna', 'identity.yaml')
  expect(!/^  rel:/m.test(fs.readFileSync(idPath, 'utf8')), '[5] …and it is not in the palette')
  const before = fs.readFileSync(idPath, 'utf8')
  for (const v of ['rgb(from #123456 r g b)', 'OKLCH(from #123456 l c h)', 'rgb(from nonsense garbage)']) {
    const a = await runAllow({ everywhere: true, root: tmp, axis: 'color', valueArg: v, as: 'derived', why: 'test' })
    expect(a.code === 1 && /is relative colour syntax \(relative-color-syntax\)/.test(a.message), `[5] dna allow color '${v}' is refused by name (got ${a.code}: ${a.message.slice(0, 90)})`)
  }
  expect(fs.readFileSync(idPath, 'utf8') === before, '[5] …and writes nothing')
  // an identity written by an earlier dna: a declared `rel` and an adopted `derived`
  const old = before.replace(/^palette:.*$/m, (m) => `${m}\n  rel: { value: "rgb(from #123456 r g b)", from: code, at: 2026-01-01 }   # declared\n  derived: { value: "oklch(from #abcdef l c h)", from: "dna allow", at: 2026-01-01, reason: "old adoption" }`)
  fs.writeFileSync(idPath, old)
  const cfg = loadConfig(tmp)
  const m = await buildModel(cfg, tmp)
  expect(![...m.paletteValues].some((v) => /from/.test(v)), `[5] the model takes no relative colour into the palette's values (got ${JSON.stringify([...m.paletteValues])})`)
  const forced = await capture(() => runStart({ root: tmp, force: true }))
  const derived = skipsOf(forced.ret, 'unclassified-value').find((s) => s.file === 'palette.derived')
  expect(!!derived && /relative colour syntax \(relative-color-syntax\)/.test(derived.detail) && /delete the entry/.test(derived.detail), `[5] --force names the adopted relative entry (got ${JSON.stringify(derived)})`)
  const after = fs.readFileSync(idPath, 'utf8')
  expect(/^  derived: .*# relative colour syntax — computed, never a palette value; legalises nothing: delete it$/m.test(after), '[5] …keeps it, as every adopted entry is kept, with a note on its line')
  expect(!/^  rel:/m.test(after) && /- rel: rgb\(from #123456 r g b\)/.test(forced.out) && /unclassified-value: --rel/.test(forced.out), '[5] …and the declared one leaves the palette, named in the diff and by the skip that says why')
  const again = await capture(() => runStart({ root: tmp, force: true }))
  expect(fs.readFileSync(idPath, 'utf8') === after && /unclassified-value: palette\.derived/.test(again.out), '[5] a second --force is a fixed point, and still names the entry')
  fs.rmSync(tmp, { recursive: true, force: true })

  // an origin observed by an earlier version: the next start names the relative colour
  const tmp2 = project('five-observed', { ...TOKENS, 'styles/a.css': '.a { border: 1px solid rgb(from #654321 r g b); }\n' })
  const s2 = await capture(() => runStart({ root: tmp2 }))
  const named = skipsOf(s2.ret, 'relative-color-syntax')
  expect(same(named.map((s) => s.file), ['rgb(from #654321 r g b)']) && /styles\/a\.css:1/.test(named[0].detail) && /#654321 inside it is not an observed colour/.test(named[0].detail), `[5] dna start names a relative colour whose origin it used to observe, with where and why (got ${JSON.stringify(named)})`)
  expect(!/#654321/.test(fs.readFileSync(path.join(tmp2, '.dna', 'identity.yaml'), 'utf8')), '[5] …and the origin is not an observed palette entry')
  fs.rmSync(tmp2, { recursive: true, force: true })

  // round 2: a relative colour nested in another, two and three levels deep — its innermost
  // origin is held too, so it is named; and a relative colour written twice on one line names
  // that site once
  const N2 = 'rgb(from rgb(from #444444 r g b) r g b)'
  const N3 = 'rgb(from hsl(from oklch(from #234567 l c h) h s l) r g b)'
  const tmp3 = project('five-nested', { ...TOKENS, 'styles/a.css': `.b { box-shadow: 0 0 1px ${N2}; }\n.c { border: 1px solid ${N3}; }\n.d { box-shadow: 0 0 1px ${N2}, 0 0 2px ${N2}; }\n` })
  const s3 = await capture(() => runStart({ root: tmp3 }))
  const nested = skipsOf(s3.ret, 'relative-color-syntax')
  const byText = (t) => nested.find((x) => x.file === t)
  expect(!!byText(N2) && /#444444 inside it/.test(byText(N2).detail), `[5 nested] two levels: named, holding #444444 (got ${JSON.stringify(nested)})`)
  expect(!!byText(N3) && /#234567 inside it/.test(byText(N3).detail), `[5 nested] three levels: named, holding #234567 (got ${JSON.stringify(nested)})`)
  expect(byText(N2) && /seen in usage \(styles\/a\.css:1, styles\/a\.css:3\)/.test(byText(N2).detail), `[3 sites] a relative colour written twice on one line lists that site once (got ${JSON.stringify(byText(N2)?.detail)})`)
  fs.rmSync(tmp3, { recursive: true, force: true })

  // round 2 upgrade: an identity that holds the nested origin as an observed entry (what an
  // earlier dna wrote); --force removes it and says why
  const tmp4 = project('five-nested-upgrade', { ...TOKENS, 'styles/a.css': `.b { box-shadow: 0 0 1px ${N2}; }\n` })
  await capture(() => runStart({ root: tmp4 }))
  const id4 = path.join(tmp4, '.dna', 'identity.yaml')
  fs.writeFileSync(id4, fs.readFileSync(id4, 'utf8').replace(/^palette:.*$/m, (m) => `${m}\n  grey-dark-2: { value: "#444444", from: code, at: 2026-01-01 }   # seen 1× in usage, declared nowhere — REVIEW: token or delete`))
  const f4 = await capture(() => runStart({ root: tmp4, force: true }))
  expect(/- grey-dark-2: #444444/.test(f4.out) && new RegExp(`relative-color-syntax: ${N2.replace(/[()]/g, '\\$&')} — seen in usage .*#444444 inside it is not an observed colour`).test(f4.out), `[5 nested upgrade] --force removes the observed origin and names the relative colour that held it (got ${JSON.stringify(f4.out.split('\n').filter((l) => /grey-dark-2|relative-color-syntax/.test(l)))})`)
  fs.rmSync(tmp4, { recursive: true, force: true })
}

// ── 6. legacy colour-function text is compared after whitespace normalisation ──
{
  const tmp = project('six', { ...TOKENS })
  await capture(() => runStart({ root: tmp }))
  const a = await runAllow({ everywhere: true, root: tmp, axis: 'color', valueArg: 'rgba(#aabbcc, 0.5)', as: 'veil', why: 'overlay' })
  expect(a.code === 0, '[6] dna allow color "rgba(#aabbcc, 0.5)"')
  write(tmp, 'styles/x.css', '.x { color: rgba(#aabbcc,0.5); border: 1px solid rgba( #aabbcc , 0.5 ); }\n')
  if (hasTs) write(tmp, 'ui/a.tsx', 'export const A = () => <div className="bg-[rgba(#aabbcc,0.5)]" />\n')
  const l = await lint(tmp)
  expect(!l.findings.some((f) => /color-family-allowlist/.test(f)), `[6] the class and declarations spelled with other whitespace are not off-palette (got ${JSON.stringify(l.findings)})`)
  if (hasTs) expect(l.findings.some((f) => /ui\/a\.tsx:1 prefer-token-class bg-\[rgba\(#aabbcc,0\.5\)\] → use your "veil" palette token/.test(f)), `[6] …the class is the adopted colour: prefer-token-class names "veil" (got ${JSON.stringify(l.findings)})`)
  const again = await runAllow({ everywhere: true, root: tmp, axis: 'color', valueArg: 'rgba(#aabbcc,0.5)', as: 'veil2', why: 'x' })
  expect(again.code === 0 && again.status === 'no-op', `[6] dna allow of the other spelling is a no-op — already legal (got ${again.status}: ${again.message.slice(0, 80)})`)
  const r = await runResolve({ root: tmp, value: 'RGBA(#AABBCC,0.5)' })
  expect(r.status === 'resolved' && same(r.matches.map((x) => x.token), ['veil']), `[6] dna resolve finds it in any spelling (got ${JSON.stringify(r)})`)
  const f = await capture(() => runStart({ root: tmp, force: true }))
  expect(skipsOf(f.ret, 'unnamable-observed-color').length === 0, `[6] dna start counts it as covered by the adopted entry, not unnamable (got ${JSON.stringify(skipsOf(f.ret, 'unnamable-observed-color').map((s) => s.file))})`)
  expect(!/^  veil: .*not seen by the static scan/m.test(fs.readFileSync(path.join(tmp, '.dna', 'identity.yaml'), 'utf8')), '[6] …and the adopted entry is still observed in source')
  // control: a different colour is still a different colour
  write(tmp, 'styles/x.css', '.x { color: rgba(#aabbcc,0.6); }\n')
  if (hasTs) fs.rmSync(path.join(tmp, 'ui'), { recursive: true, force: true })
  const c = await lint(tmp)
  expect(same(c.findings, ['styles/x.css:1 color-family-allowlist color: rgba(#aabbcc,0.6)']), `[6 control] rgba(#aabbcc,0.6) is not the palette's rgba(#aabbcc, 0.5) (got ${JSON.stringify(c.findings)})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

console.log(failures ? `\n✗ relative-colours: ${failures} failure(s)\n` : '\n✓ relative-colours: all checks passed\n')
process.exit(failures ? 1 : 0)
