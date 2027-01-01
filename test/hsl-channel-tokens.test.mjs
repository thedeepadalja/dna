#!/usr/bin/env node
/**
 * Issue #151 — the shadcn/ui + Tailwind token convention: a CSS custom property holding
 * BARE HSL channels (`--primary: 142 71% 29%`, optionally `142 71% 29% / 0.5`) that only
 * becomes a colour once composed as `hsl(var(--primary))`. Before this fix dna's colour
 * axis was blind to it — `dna start` rejected `--primary` as `unclassified-value`, the
 * palette came out EMPTY, and `dna resolve` / `prefer-token-class` had nothing to work
 * with on a shadcn codebase.
 *
 * THE CRUX (zero-false-positive law, MAINTAINERS §1 + the design law's inverse): three
 * bare numbers are NOT self-evidently a colour. Recognition is CORROBORATED — a bare-
 * channel custom property is recognised as a colour ONLY when the source actually
 * composes it via `hsl(var(--name))`/`hsla(var(--name))` somewhere. A bare `--x: 1 2 3`
 * (no percents), OR a bare-channel-shaped value that is never referenced through
 * `hsl(var())`, MUST stay `unclassified-value` — never fabricated into a colour. This is
 * the single most important correctness property in the issue, and the PRECISION GUARD
 * below is its test.
 *
 * Verified end-to-end against the real extraction/model/resolve/lint paths (not mocks):
 * extract → resolve → prefer-token-class round-trip; the bg-primary/text-accent
 * regression (token classes stay CLEAN); the alpha variant; and a realistic multi-token
 * shadcn :root. Plus direct normColor unit coverage for the space/comma/alpha hsl→hex
 * parity that makes hex↔hsl equivalence hold through the one shared normalizer.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runStart, runResolve, runLint, buildModel } from '../core/index.mjs'
import { normColor, hslToHex } from '../core/model.mjs'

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
console.log('\nhsl-channel-tokens: shadcn/Tailwind `--x: H S% L%` composed via `hsl(var(--x))` recognized as a colour, corroborated (never fabricated) (#151)')

// ── normColor / hslToHex — space-hsl parity (issue #151 requirement 3). Both the composed
// palette value and `dna resolve "hsl(...)"` depend on this equivalence.
const PRIMARY_HEX = normColor('hsl(142 71% 29%)') // whatever the correct conversion is — the fixtures below use THIS value, not a hard-coded one, so the test can never disagree with the code.
{
  expect(/^#[0-9a-f]{6}$/.test(PRIMARY_HEX), `normColor("hsl(142 71% 29%)") → a 6-digit hex (${PRIMARY_HEX})`)
  expect(normColor('hsl(142, 71%, 29%)') === PRIMARY_HEX, 'normColor: legacy comma form hsl(142, 71%, 29%) === space form (parity)')
  expect(normColor('hsl(142 71% 29%)') === PRIMARY_HEX, 'normColor: space form is stable/idempotent')
  const alphaHex = normColor('hsl(142 71% 29% / 0.5)')
  expect(/^#[0-9a-f]{8}$/.test(alphaHex), `normColor: space-hsl with alpha → 8-digit hex (${alphaHex})`)
  expect(normColor('hsla(142, 71%, 29%, 0.5)') === alphaHex, 'normColor: hsla comma+alpha === space slash-alpha (parity)')
  expect(alphaHex.slice(0, 7) === PRIMARY_HEX, 'normColor: alpha variant shares the same RGB prefix as the opaque colour')
  expect(hslToHex('#158543') === null, 'hslToHex returns null for a hex (only hsl()/hsla() convert) — purely additive')
  expect(hslToHex('white') === null, 'hslToHex returns null for a keyword — no colour form other than hsl is touched')
  expect(normColor('white') === 'white', 'normColor: keyword still passes through unchanged (no regression)')
  expect(normColor('#FFF') === '#ffffff', 'normColor: short hex still expands unchanged (no regression)')
}

// ── full shadcn project fixture ───────────────────────────────────────────────
function mkShadcnProject() {
  const t = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-hsl-channel-'))
  fs.mkdirSync(path.join(t, 'styles'), { recursive: true })
  fs.mkdirSync(path.join(t, 'app/components'), { recursive: true })
  // A realistic multi-token shadcn :root — every value bare HSL channels. Plus two
  // deliberate NON-colours: `--not-a-color: 1 2 3` (no percents, never referenced) and
  // `--ghost: 200 50% 50%` (HSL-shaped but NEVER composed via hsl(var())) — the precision
  // guard's two negative cases. `--radius: 8px` is a real length (declaredScale), a
  // control that the loop doesn't over-grab.
  fs.writeFileSync(path.join(t, 'styles/globals.css'), `:root {
  --primary: 142 71% 29%;
  --secondary: 210 40% 96%;
  --accent: 24 100% 50%;
  --muted: 210 40% 96%;
  --destructive: 0 84% 60%;
  --overlay: 142 71% 29% / 0.5;
  --radius: 8px;
  --not-a-color: 1 2 3;
  --ghost: 200 50% 50%;
}
`)
  // Real composition: hsl(var(--x)) for every colour token (the corroboration). Note
  // --ghost and --not-a-color are conspicuously ABSENT here — never composed as a colour.
  fs.writeFileSync(path.join(t, 'app/components/button.css'), `.btn { background-color: hsl(var(--primary)); color: hsl(var(--secondary)); }
.badge { background-color: hsl(var(--accent)); }
.muted { color: hsl(var(--muted)); }
.danger { background-color: hsl(var(--destructive)); }
.scrim { background-color: hsl(var(--overlay)); }
`)
  return t
}

const proj = mkShadcnProject()
const startRes = await capture(() => runStart({ yes: true, root: proj }))
const idy = fs.readFileSync(path.join(proj, '.dna/identity.yaml'), 'utf8')

// ── 1. multi-token :root — all five colour tokens + the alpha overlay extracted into the
// palette as composed hsl() values (NOT unclassified).
for (const name of ['primary', 'secondary', 'accent', 'muted', 'destructive', 'overlay']) {
  expect(new RegExp(`^\\s*${name}: \\{ value: "hsl\\(`, 'm').test(idy), `#151 extract: --${name} enters palette as a composed hsl() colour (not unclassified)`)
}
expect(/overlay: \{ value: "hsl\(142 71% 29% \/ 0\.5\)"/.test(idy), '#151 alpha variant: --overlay recognized WITH alpha (`hsl(142 71% 29% / 0.5)`)')
expect(/radius: \{ value: "8px"/.test(idy) || /declaredScale:/.test(idy), '#151 control: --radius: 8px routed to a length (declaredScale), not grabbed as a colour')

// ── 2. THE PRECISION GUARD (most important) — a bare number-triple never composed via
// hsl(var()) is NEVER fabricated into a colour.
expect(!/^\s*not-a-color:/m.test(idy), '#151 PRECISION GUARD: --not-a-color: 1 2 3 (no percents, never referenced) does NOT enter the palette')
expect(!/^\s*ghost:/m.test(idy), '#151 PRECISION GUARD: --ghost: 200 50% 50% (HSL-SHAPED but never composed via hsl(var())) does NOT enter the palette — corroboration, not shape, is the gate')
expect(/unclassified-value: --not-a-color/.test(startRes.out), '#151 PRECISION GUARD: --not-a-color stays `unclassified-value` (surfaced honestly, never coerced)')
expect(/unclassified-value: --ghost/.test(startRes.out), '#151 PRECISION GUARD: --ghost (HSL-shaped, un-corroborated) stays `unclassified-value` — the crux: shape alone never recognizes a colour')

// ── 3. resolved hex flows into the model maps (paletteValues / paletteNameByValue).
{
  // Re-derive the model exactly as dna check / dna resolve do (loadConfig → buildModel).
  const { loadConfig } = await import('../core/lint.mjs')
  const cfg = loadConfig(proj)
  const model = await buildModel(cfg, proj)
  expect(model.paletteValues.has(PRIMARY_HEX), `#151 model: paletteValues contains the resolved hex ${PRIMARY_HEX} for --primary`)
  expect(model.paletteNameByValue.get(PRIMARY_HEX) === 'primary', '#151 model: paletteNameByValue maps the resolved hex → "primary"')
  const accentHex = normColor('hsl(24 100% 50%)')
  expect(model.paletteNameByValue.get(accentHex) === 'accent', '#151 model: paletteNameByValue maps accent’s resolved hex → "accent"')
}

// ── 4. dna resolve parity — BOTH the resolved hex AND `hsl(142 71% 29%)` name `primary`.
{
  const byHex = await runResolve({ root: proj, value: PRIMARY_HEX })
  expect(byHex.status === 'resolved' && byHex.matches.some((m) => m.axis === 'color' && m.token === 'primary'), `#151 resolve: dna resolve "${PRIMARY_HEX}" → primary`)
  const byHsl = await runResolve({ root: proj, value: 'hsl(142 71% 29%)' })
  expect(byHsl.status === 'resolved' && byHsl.matches.some((m) => m.axis === 'color' && m.token === 'primary'), '#151 resolve: dna resolve "hsl(142 71% 29%)" (space form) → primary (parity with hex)')
  const byHslComma = await runResolve({ root: proj, value: 'hsl(142, 71%, 29%)' })
  expect(byHslComma.status === 'resolved' && byHslComma.matches.some((m) => m.token === 'primary'), '#151 resolve: dna resolve "hsl(142, 71%, 29%)" (comma form) → primary (parity)')
}

// ── 5. shadcn round-trip in code: bg-[#<resolved hex>] downgrades to prefer-token-class
// naming primary (NOT a full color-family-allowlist error); bg-primary/text-accent stay
// CLEAN (the regression check — recognized token references, no new violations).
{
  fs.writeFileSync(path.join(proj, 'app/components/Card.tsx'), `export const Card = () => (
  <div className="bg-primary text-accent">
    <span className="bg-[${PRIMARY_HEX}]">brand green as an arbitrary literal</span>
  </div>
)
`)
  const { out } = await capture(() => runLint({ root: proj, audit: true }))
  expect(new RegExp(`prefer-token-class.*bg-\\[${PRIMARY_HEX}\\].*primary`).test(out), `#151 round-trip: bg-[${PRIMARY_HEX}] downgrades to prefer-token-class naming "primary"`)
  expect(!new RegExp(`color-family-allowlist.*bg-\\[${PRIMARY_HEX}\\]`).test(out), '#151 round-trip: bg-[#hex] is NOT a full color-family-allowlist error (downgrade worked)')
  expect(!/prefer-semantic.*bg-primary/.test(out) && !/color-family-allowlist.*bg-primary/.test(out) && !/arbitrary-values.*bg-primary/.test(out), '#151 REGRESSION: bg-primary (shadcn token class) stays CLEAN — no new violation')
  expect(!/text-accent.*(?:color-family-allowlist|prefer-semantic|arbitrary-values)/.test(out) && !/(?:color-family-allowlist|prefer-semantic|arbitrary-values).*text-accent/.test(out), '#151 REGRESSION: text-accent (shadcn token class) stays CLEAN — no new violation')
}

fs.rmSync(proj, { recursive: true, force: true })

// ── 6. corroboration boundary — same bare-channel value, WITH vs WITHOUT the hsl(var())
// usage, must flip recognition on and off. This isolates that the gate is genuinely the
// corroboration and nothing else (identical declaration, only the usage differs).
{
  function mkBoundary(withUsage) {
    const t = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-hsl-boundary-'))
    fs.mkdirSync(path.join(t, 'styles'), { recursive: true })
    fs.mkdirSync(path.join(t, 'app'), { recursive: true })
    fs.writeFileSync(path.join(t, 'styles/tokens.css'), ':root { --brandx: 142 71% 29%; }\n')
    fs.writeFileSync(path.join(t, 'app/app.css'), withUsage
      ? '.x { background-color: hsl(var(--brandx)); }\n'
      : '.x { background-color: red; }\n')
    return t
  }
  const withT = mkBoundary(true)
  const withRes = await capture(() => runStart({ yes: true, root: withT }))
  const withIdy = fs.readFileSync(path.join(withT, '.dna/identity.yaml'), 'utf8')
  expect(/^\s*brandx: \{ value: "hsl\(142 71% 29%\)"/m.test(withIdy), '#151 boundary (WITH hsl(var()) usage): --brandx recognized as a colour')
  fs.rmSync(withT, { recursive: true, force: true })

  const withoutT = mkBoundary(false)
  const withoutRes = await capture(() => runStart({ yes: true, root: withoutT }))
  const withoutIdy = fs.existsSync(path.join(withoutT, '.dna/identity.yaml')) ? fs.readFileSync(path.join(withoutT, '.dna/identity.yaml'), 'utf8') : ''
  expect(!/^\s*brandx:/m.test(withoutIdy), '#151 boundary (WITHOUT hsl(var()) usage): the IDENTICAL --brandx: 142 71% 29% stays OUT of the palette')
  expect(/unclassified-value: --brandx/.test(withoutRes.out), '#151 boundary: un-corroborated --brandx stays `unclassified-value` — the flip is caused ONLY by the presence/absence of hsl(var()) corroboration')
  void withRes
  fs.rmSync(withoutT, { recursive: true, force: true })
}

// ── 7. COMMENT-EXCLUSION (issue #151 revision — the fabrication-from-dead-code bug).
// A `hsl(var(--x))` occurrence is only corroboration when it is LIVE code. A commented-out
// composition (CSS `/* */`, JS `//` or `/* */`) is dead code and MUST NOT fabricate a
// colour — the same regex-over-raw-text-picks-up-comments class as #111/#113/#117. But a
// STRING literal (`primary: "hsl(var(--primary))"` in a Tailwind config) IS a real, live
// composition and MUST still corroborate — only comments are excluded, never strings.
{
  // 7a — the exact founder repro: --commented is composed ONLY inside a CSS comment.
  const t = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-hsl-comment-'))
  fs.mkdirSync(path.join(t, 'app'), { recursive: true })
  fs.writeFileSync(path.join(t, 'app/tokens.css'), `:root {
  --real: 142 71% 29%;
  --commented: 24 100% 50%;
}
.btn { background-color: hsl(var(--real)); }
/* .old { color: hsl(var(--commented)); } */
`)
  const res = await capture(() => runStart({ yes: true, root: t }))
  const idy = fs.readFileSync(path.join(t, '.dna/identity.yaml'), 'utf8')
  expect(/^\s*real: \{ value: "hsl\(142 71% 29%\)"/m.test(idy), '#151 comment-exclusion REGRESSION: --real (live CSS declaration) still recognized as a colour')
  expect(!/^\s*commented:/m.test(idy), '#151 comment-exclusion (THE BUG): --commented, composed ONLY inside a CSS comment, is NOT fabricated into the palette')
  expect(/unclassified-value: --commented/.test(res.out), '#151 comment-exclusion (THE BUG): --commented stays `unclassified-value` — a commented-out hsl(var()) is dead code, not corroboration')
  fs.rmSync(t, { recursive: true, force: true })

  // 7b — Tailwind config STRING literal MUST still corroborate (the legit primary path);
  // JS `//` line and `/* */` block comments must NOT.
  const t2 = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-hsl-string-'))
  fs.mkdirSync(path.join(t2, 'src'), { recursive: true })
  const tokensRel = 'src/tokens.css' // generic-ok: test fixture path, matches DEFAULT_CONFIG.tokenSources's src/**/*.css glob
  const twRel = 'tailwind.config.js' // generic-ok: test fixture filename, matches model.mjs's own tailwind.config.[cm]?[jt]s discovery regex
  fs.writeFileSync(path.join(t2, tokensRel), `:root {
  --stringy: 200 60% 40%;
  --jsline: 100 50% 50%;
  --jsblock: 300 70% 60%;
}
`)
  fs.writeFileSync(path.join(t2, twRel), `module.exports = {
  theme: { colors: {
    // stringy IS a live string composition below — this is the intended corroboration path
    stringy: "hsl(var(--stringy))",
  } },
  // jsline commented out: color: hsl(var(--jsline))
  /* jsblock commented out: background: hsl(var(--jsblock)) */
}
`)
  const res2 = await capture(() => runStart({ yes: true, root: t2 }))
  const idy2 = fs.readFileSync(path.join(t2, '.dna/identity.yaml'), 'utf8')
  expect(/^\s*stringy: \{ value: "hsl\(200 60% 40%\)"/m.test(idy2), '#151 string-literal corroboration: --stringy composed in a Tailwind-config STRING ("hsl(var(--stringy))") IS recognized — comment fix must not break the primary legit path')
  expect(!/^\s*jsline:/m.test(idy2), '#151 comment-exclusion: --jsline, referenced only in a JS `//` line comment, does NOT corroborate')
  expect(!/^\s*jsblock:/m.test(idy2), '#151 comment-exclusion: --jsblock, referenced only in a JS `/* */` block comment, does NOT corroborate')
  void res2
  fs.rmSync(t2, { recursive: true, force: true })
}

console.log(failures
  ? `\n✗ hsl-channel-tokens — ${failures} failure(s).`
  : '\n✓ hsl-channel-tokens — shadcn `--x: H S% L%` composed via hsl(var(--x)) is recognized as a colour and flows through extract→resolve→prefer-token-class as "primary"; token classes (bg-primary/text-accent) stay clean; the alpha variant is recognized; and — the crux — a bare `--x: 1 2 3` or any HSL-shaped value never composed via hsl(var()) stays `unclassified-value`, never fabricated (#151).')
process.exit(failures ? 1 : 0)
