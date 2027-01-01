#!/usr/bin/env node
/**
 * Issue #164 — `builtin-type-size`: a BUILT-IN Tailwind font-size utility (`text-sm`,
 * `md:text-lg`, …) used in a project whose identity declares a type scale is drift —
 * exactly what `text-[14px]` is already flagged for — but before this issue no rule
 * could see it at all: `classifyClass`'s `text-` branch only produced an IR record for
 * an identity font token or an arbitrary `[...]` value, and every other suffix fell
 * through to the colour branch and then to `null`.
 *
 * The identity fixtures here are HAND-WRITTEN rather than produced by `dna start`, so
 * the three states this rule distinguishes (scale present / no scale / scale that itself
 * names a step `sm`) are set up exactly, not inferred from what an extractor happened to
 * observe in a fixture.
 *
 * Covers:
 *   1. `text-sm` with a declared type scale → one `builtin-type-size` warning naming the
 *      class, Tailwind's DEFAULT px (labelled as such — this tool never reads the
 *      consumer's `theme.fontSize`, so it must not claim what their app renders), and
 *      the identity token that renders that same size when one exists.
 *   2. A variant-prefixed form (`md:text-lg`) is handled the same way (the resolver
 *      strips variants up front, as it already does for every token class), and a
 *      built-in px that is NOT on the identity's scale gets the generic suggestion
 *      rather than a fabricated token name.
 *   3. `text-primary` (a colour token) is never read as a size, and `text-base`/`text-lg`
 *      are never read as colours — the branch ordering holds in both directions.
 *   4. `text-[14px]` keeps its existing `prefer-token-class`/`arbitrary-values` verdict,
 *      untouched by this rule.
 *   5. A type token used by name (`text-body`) stays on the `typography-role` path and
 *      never doubles up as a `builtin-type-size` finding.
 *   6. The primitives allowlist — SHARED with `typography-role`'s `allowFiles`, since
 *      both rules ask "is this file the type layer?" and that is a property of the
 *      project, not of the rule — silences it.
 *   7. Flat-project silence: an identity with NO declared type scale never fires it.
 *   8. An identity whose own scale names a step `sm` → `text-sm` is a token reference,
 *      `typography-role` behaviour is unchanged, and `builtin-type-size` never fires.
 *   9. Default severity is `warn`, not error — a new rule must never start failing a
 *      commit hook that was green before the upgrade — and it is recorded in the
 *      decision ledger with its reason like every other non-error default.
 *  10. An inline `ds-lint-ignore-line builtin-type-size — <reason>` suppresses it, the
 *      same escape hatch every other rule has.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runLint, DEFAULT_CONFIG } from '../core/index.mjs'
import { computeIdentity } from '../core/start.mjs'
import { setEngine } from '../core/engine.mjs'
// #694: learned is the default engine now; this test is about the old engine's behaviour, so it pins it
setEngine('old')

let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }
console.log('\nbuiltin-type-size (#164): built-in Tailwind size utilities bypassing a declared type scale are visible, and silent when there is no scale to bypass')

async function capture(fn) {
  const orig = console.log
  let out = ''
  console.log = (...a) => { out += a.join(' ') + '\n' }
  let ret
  try { ret = await fn() } finally { console.log = orig }
  return { out, ret }
}

// A type scale that deliberately does NOT contain a step called `sm` (so `text-sm` is a
// built-in, not a token) and DOES contain a 14px step called `body` (so the suggestion
// has a real token to name) — and no 18px step, so `text-lg` exercises the un-suggested
// path in the same run.
const TYPE_SCALE = `scales:
  type:
    body: { value: "14", from: code }
    title: { value: "24", from: code }
  spacing: 4
`
// The same identity with the 14px step NAMED `sm` — the "a project that names its own
// step sm" case, where `text-sm` must stay a token reference on the typography-role path.
const TYPE_SCALE_NAMED_SM = `scales:
  type:
    sm: { value: "14", from: code }
    title: { value: "24", from: code }
  spacing: 4
`
// No `scales.type` at all — a flat project. Nothing is being bypassed, so the rule must
// not speak (same flat-project silence the tiers tests hold the rest of the tool to).
const NO_TYPE_SCALE = `scales:
  spacing: 4
`

function mkProject({ scales, screen, config = null, screenPath = 'src/Screen.tsx' }) { // generic-ok: test fixture path, matches DEFAULT_CONFIG.includePaths' 'src'
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-builtin-type-size-'))
  fs.mkdirSync(path.join(tmp, path.dirname(screenPath)), { recursive: true })
  fs.writeFileSync(path.join(tmp, screenPath), screen)
  fs.mkdirSync(path.join(tmp, '.dna'), { recursive: true })
  fs.writeFileSync(path.join(tmp, '.dna/identity.yaml'), `palette:
  primary: { value: "#0F172A", from: code }
${scales}families:
  allowed: []
`)
  if (config) fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), JSON.stringify(config, null, 2))
  return tmp
}

// A config file's `rules` REPLACES DEFAULT_CONFIG.rules wholesale (loadConfig's
// shallow spread — pre-existing behaviour), so any fixture with a config has to carry
// the defaults forward itself or every other rule silently goes `off`.
const withRules = (rules) => ({ includePaths: ['src'], rules: { ...DEFAULT_CONFIG.rules, ...rules } })
// `typography-role` is NOT in DEFAULT_CONFIG.rules, so it defaults to `off` (pre-existing,
// untouched by this issue). The cases below that assert the UNCHANGED typography-role
// behaviour therefore have to switch it on explicitly, exactly as a consumer would.
const TYPOGRAPHY_ON = withRules({ 'typography-role': { severity: 'error' } })

const SCREEN = `
export function Screen() {
  return (
    <div className="text-sm md:text-lg text-primary text-[14px] text-body">
      Screen
    </div>
  )
}
`

// ── 1-5. the main case: a declared type scale, every class form in one file ──────────
{
  const tmp = mkProject({ scales: TYPE_SCALE, screen: SCREEN, config: TYPOGRAPHY_ON })
  const { out } = await capture(() => runLint({ root: tmp, audit: true }))

  // 1. text-sm — built-in, 14px is on the scale, so the message names the `body` token.
  expect(/builtin-type-size.*text-sm \(Tailwind default 14px\) bypasses your type scale/.test(out),
    'text-sm reported as builtin-type-size, naming the class and Tailwind\'s DEFAULT 14px (labelled as a default, not as what this app renders)')
  expect(/builtin-type-size.*text-sm[\s\S]*?use the "body" type token/.test(out),
    'text-sm suggests the identity token that renders the same size ("body", the 14px step)')

  // 2. md:text-lg — variant-prefixed, handled exactly like any other variant-prefixed
  // token class (the resolver strips variants); 18px is NOT on this scale, so no token
  // is named rather than one being invented.
  expect(/builtin-type-size.*text-lg \(Tailwind default 18px\)/.test(out),
    'md:text-lg reported as builtin-type-size (variant prefix handled the way the resolver already handles token classes)')
  expect(/builtin-type-size.*text-lg[\s\S]*?use a type token from your scale/.test(out),
    'text-lg (18px, not on this scale) suggests the scale generically instead of naming a token that does not exist')

  // 3. colours and sizes are never confused, in either direction.
  expect(!/builtin-type-size.*text-primary/.test(out),
    'text-primary (a colour token) is never read as a size')
  expect(!/(color-family-allowlist|prefer-token-class).*text-(sm|lg|base)\b/.test(out),
    'text-sm/text-lg are never read as colour classes')

  // 4. the arbitrary form keeps its existing verdict — this rule adds a case, it does
  //    not reroute one that already worked.
  expect(/prefer-token-class.*text-\[14px\]/.test(out),
    'text-[14px] keeps its existing prefer-token-class verdict (14 is on the scale), untouched by this rule')
  expect(!/builtin-type-size.*text-\[14px\]/.test(out),
    'text-[14px] is not ALSO reported as builtin-type-size')

  // 5. a real type token by name stays on the typography-role path only.
  expect(/typography-role.*text-body/.test(out),
    'text-body (a real type token) still reports via typography-role')
  expect(!/builtin-type-size.*text-body/.test(out),
    'text-body is never reported as builtin-type-size')

}

// ── 9. warn, not error, on a DEFAULT config (no rule overrides at all) ───────────────
// Deliberately a fixture of its own: the block above raises `typography-role` to error
// to assert that rule's unchanged behaviour, which would mask what this checks — that a
// file whose ONLY finding is builtin-type-size still exits 0 on an upgrade.
{
  const tmp = mkProject({ scales: TYPE_SCALE, screen: `
export function Screen() {
  return <div className="text-sm md:text-lg">Screen</div>
}
` })
  const { ret } = await capture(() => runLint({ root: tmp, audit: true }))
  expect(ret.code === 0,
    'exit 0 — builtin-type-size defaults to warn, so upgrading does not start failing an existing commit hook')
  expect(ret.warnings.filter((w) => w.rule === 'builtin-type-size').length === 2 && !ret.errors.some((e) => e.rule === 'builtin-type-size'),
    'both findings are warnings, never errors, at the default severity')
  const decisions = fs.readFileSync(path.join(tmp, '.dna/decisions.jsonl'), 'utf8')
  expect(/"rule":"builtin-type-size"[^\n]*"scope":"warn"[^\n]*"reason":"[^"]+"/.test(decisions),
    'the warn default is recorded in the decision ledger WITH a reason, like every other non-error default')
}

// ── 6. the primitives allowlist (shared with typography-role) silences it ────────────
{
  const tmp = mkProject({
    scales: TYPE_SCALE,
    screen: SCREEN,
    screenPath: 'src/typography/Text.tsx', // generic-ok: test fixture path for the primitives-allowlist case
    config: withRules({ 'typography-role': { severity: 'error', allowFiles: ['src/typography'] } }), // generic-ok: test fixture path, the allowlist under test
  })
  const { out } = await capture(() => runLint({ root: tmp, audit: true }))
  expect(!/builtin-type-size/.test(out),
    'the same file under typography-role\'s allowFiles path is silent — one shared primitives list, not a second key saying the same thing')
  expect(!/typography-role/.test(out),
    '(control) typography-role is silenced by the same allowlist in the same run')
}

// ── 7. flat-project silence: no declared type scale, nothing to bypass ───────────────
{
  const tmp = mkProject({ scales: NO_TYPE_SCALE, screen: SCREEN })
  const { out } = await capture(() => runLint({ root: tmp, audit: true }))
  expect(!/builtin-type-size/.test(out),
    'an identity with NO scales.type never fires builtin-type-size — nothing is being bypassed')
}

// ── 8. an identity that names its own step `sm` ──────────────────────────────────────
{
  const tmp = mkProject({ scales: TYPE_SCALE_NAMED_SM, screen: SCREEN, config: TYPOGRAPHY_ON })
  const { out } = await capture(() => runLint({ root: tmp, audit: true }))
  expect(!/builtin-type-size.*text-sm\b/.test(out),
    'a project whose scale names a step "sm": text-sm is a token reference, never builtin-type-size')
  expect(/typography-role.*text-sm/.test(out),
    'that same text-sm reports via typography-role — existing behaviour is exactly unchanged')
  expect(/builtin-type-size.*text-lg/.test(out),
    '(control) text-lg, still a built-in in this identity, is reported — the exemption is per-name, not whole-file')
}

// ── 10. inline ignore ────────────────────────────────────────────────────────────────
{
  const tmp = mkProject({
    scales: TYPE_SCALE,
    screen: `
export function Screen() {
  return (
    <div className="text-sm"> {/* ds-lint-ignore-line builtin-type-size — deliberate, matches the marketing header spec */}
      Screen
    </div>
  )
}
`,
  })
  const { out } = await capture(() => runLint({ root: tmp, audit: true }))
  expect(!/✗.*builtin-type-size/.test(out) && !/⚠.*builtin-type-size.*text-sm/.test(out),
    'an inline ds-lint-ignore-line suppresses builtin-type-size, the same escape hatch every other rule has')
}

// ── 11. Issue #218 — a built-in utility's px must never enter scales.fontSizeObserved ──
//
// `dna start`'s JS/TS extractor counted EVERY non-token fontSize IR item, and a built-in
// size utility carries a px straight out of resolvers.mjs's own `TW_BUILTIN_TEXT_PX`
// table. So a codebase that only ever typed `text-sm` got `js-fontSize-14` written into
// its identity as a value it had "observed" — Tailwind's published default presented back
// as this project's design decision, the same fabrication class #130 found in a rule. Not
// inert either: `model.fontSizeObserved` feeds `prefer-token-class`, so `text-[14px]` was
// downgraded with "use your 14px type-scale step", naming a step that exists nowhere.
//
// Decision: EXCLUDE built-in-only values from the entries, and NAME them in the run
// output + the MCP payload rather than filtering them silently. A px produced by a
// built-in AND by a real arbitrary/plain-numeric usage is genuinely project-observed and
// stays — carrying only its non-built-in count, with no annotation (the built-in half is
// reported on its own line, and by `builtin-type-size` on every usage once a type scale
// exists), so no new generated note is introduced and none needs registering in
// GENERATED_ANNOTATIONS.
{
  const mkExtract = (screen) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-218-fontsize-'))
    fs.mkdirSync(path.join(tmp, 'src'), { recursive: true }) // generic-ok: test fixture path, matches DEFAULT_CONFIG.includePaths' 'src'
    fs.writeFileSync(path.join(tmp, 'src/tokens.css'), ':root {\n  --brand: #2e7d32;\n}\n') // generic-ok: test fixture path, matches DEFAULT_CONFIG.includePaths' 'src'
    fs.writeFileSync(path.join(tmp, 'src/Screen.tsx'), screen) // generic-ok: test fixture path, matches DEFAULT_CONFIG.includePaths' 'src'
    fs.writeFileSync(path.join(tmp, 'ds-lint.config.json'), JSON.stringify({
      includePaths: ['src'], tokenSources: ['src/tokens.css'], inventory: { dirs: ['src'] }, // generic-ok: test fixture config, matches DEFAULT_CONFIG.includePaths' 'src'
    }, null, 2))
    return tmp
  }

  // (a) built-in ONLY — nothing about 14px was ever chosen by this project.
  {
    const tmp = mkExtract('export const S = () => <div className="text-sm text-[33px]">x</div>\n')
    const draft = await computeIdentity({ root: tmp })
    expect(!/js-fontSize-14\b/.test(draft.identityContent ?? ''),
      "#218: text-sm's 14px (Tailwind's default table) is NOT written into scales.fontSizeObserved")
    expect(/js-fontSize-33\b/.test(draft.identityContent ?? ''),
      '#218 control: a real arbitrary usage (text-[33px]) is still recorded — the exclusion is per-value, not the whole section')
    const b = (draft.builtinFontSizes || []).find((x) => x.px === 14)
    expect(b != null && b.count === 1 && b.classes.join(',') === 'text-sm' && b.alsoObserved === false,
      `#218: the excluded candidate is REPORTED by name, not filtered silently (got ${JSON.stringify(draft.builtinFontSizes)})`)
  }

  // (b) built-in AND a real arbitrary usage of the same px — the value IS project-observed.
  {
    const tmp = mkExtract('export const S = () => <div className="text-sm text-[14px]">x</div>\n')
    const draft = await computeIdentity({ root: tmp })
    expect(/js-fontSize-14: \{ value: "14"/.test(draft.identityContent ?? ''),
      '#218: a px seen from BOTH a built-in and a real arbitrary usage stays an entry — it is genuinely project-observed')
    expect(/js-fontSize-14[^\n]*seen once — REVIEW/.test(draft.identityContent ?? ''),
      '#218: its count is the NON-built-in count only (seen once), so a `seen N×` readout never counts usages of a value the project never typed')
    expect(!/js-fontSize-14[^\n]*tailwind default/i.test(draft.identityContent ?? ''),
      '#218: no annotation is added to that entry — no new generated note, nothing to register in GENERATED_ANNOTATIONS')
    const b = (draft.builtinFontSizes || []).find((x) => x.px === 14)
    expect(b != null && b.alsoObserved === true,
      `#218: the built-in half is still reported, marked as also-observed (got ${JSON.stringify(draft.builtinFontSizes)})`)
  }

  // (c) control — a project with NO built-in size utilities is completely unaffected.
  {
    const tmp = mkExtract('export const S = () => <div className="text-[33px]">x</div>\n')
    const draft = await computeIdentity({ root: tmp })
    expect((draft.builtinFontSizes || []).length === 0,
      '#218 control: no built-in size utilities → nothing reported, nothing excluded')
    expect(!/built-in Tailwind size/.test(draft.summaryLine ?? ''),
      '#218 control: the summary line is byte-unchanged for a project without these forms')
  }
}

console.log(failures === 0 ? '\n✓ builtin-type-size\n' : `\n✗ ${failures} failure(s)\n`)
process.exit(failures === 0 ? 0 : 1)
