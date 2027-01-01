#!/usr/bin/env node
/**
 * Issue #136 — `dna allow` adopts a value directly into the ENFORCED section of
 * `.dna/identity.yaml`, with immediate effect on `dna check`, no `dna start`/`--force`
 * re-run required. Before this command, the only way to do this was hand-editing
 * identity.yaml with no indication of which section makes a given value legal.
 *
 * Covers:
 *   1. --why required — fails safely, no partial write, exact error message.
 *   2. --as required for radius/color, not for type/spacing.
 *   3. type/radius/color/spacing each: write the entry with correct provenance shape,
 *      immediate effect on `dna check` (arbitrary-values downgrades to prefer-token-class
 *      naming the new token).
 *   4. Already-legal value → no-op, byte-identical identity.yaml (no duplicate entry).
 *   5. decisions.jsonl gains a correctly-shaped `{ type: 'allow', rule, scope, reason }`
 *      entry per successful call, matching lint.mjs's existing ledger shape/dedupe key.
 *   6. `dna start --force` survival — VERIFIED per axis, not assumed: type/spacing
 *      entries survive (self-perpetuating via model.mjs's identity-union fallback);
 *      radius/color entries do NOT survive unless the value is also genuinely observed
 *      in source at re-extraction time.
 *   7. Duplicate --as name with a conflicting value is rejected, not silently overwritten.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { runAllow, runStart, runLint, ADOPTED_NOTE } from '../core/index.mjs'
import { readIdentity } from '../core/identity.mjs'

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
console.log('\nallow (issue #136) — dna allow adopts a value directly into the enforced identity section, immediate effect, no re-run required')

function mktmp(name) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `dna-allow-${name}-`))
  fs.mkdirSync(path.join(tmp, 'styles'), { recursive: true })
  fs.mkdirSync(path.join(tmp, 'components'), { recursive: true })
  return tmp
}
function seedProject(tmp) {
  fs.writeFileSync(path.join(tmp, 'styles/main.css'), `:root { --brand: #2E7D32; }\n.card { border-radius: 8px; }\n`)
  fs.writeFileSync(path.join(tmp, 'components/Card.tsx'), `export function Card(){ return <div className="rounded-[8px]">x</div> }\n`)
}

// 1. --why required.
{
  const tmp = mktmp('why-required')
  seedProject(tmp)
  await runStart({ yes: true, root: tmp })
  const r = await runAllow({ everywhere: true, root: tmp, axis: 'type', valueArg: '19' })
  expect(r.code === 1, '[why-required] missing --why fails (exit 1)')
  expect(/--why is required/.test(r.message), '[why-required] error message names the missing --why flag')
  const identityAfter = fs.readFileSync(path.join(tmp, '.dna/identity.yaml'), 'utf8')
  expect(!/step-19/.test(identityAfter), '[why-required] no partial write — identity.yaml untouched')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// 2. --as required for radius/color, not type/spacing.
{
  const tmp = mktmp('as-required')
  seedProject(tmp)
  await runStart({ yes: true, root: tmp })
  const radiusNoAs = await runAllow({ everywhere: true, root: tmp, axis: 'radius', valueArg: '55', why: 'x' })
  expect(radiusNoAs.code === 1 && /--as <name> is required/.test(radiusNoAs.message), '[as-required] radius without --as fails with a clear message')
  const colorNoAs = await runAllow({ everywhere: true, root: tmp, axis: 'color', valueArg: '#123456', why: 'x' })
  expect(colorNoAs.code === 1 && /--as <name> is required/.test(colorNoAs.message), '[as-required] color without --as fails with a clear message')
  const typeNoAs = await runAllow({ everywhere: true, root: tmp, axis: 'type', valueArg: '19', why: 'x' })
  expect(typeNoAs.code === 0, '[as-required] type without --as succeeds (auto-named)')
  const spacingNoAs = await runAllow({ everywhere: true, root: tmp, axis: 'spacing', valueArg: '28', why: 'x' })
  expect(spacingNoAs.code === 0, '[as-required] spacing without --as succeeds (array, unnamed)')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// 3. Each axis: correct write + immediate `dna check` effect.
{
  const tmp = mktmp('immediate-effect')
  seedProject(tmp)
  await runStart({ yes: true, root: tmp })

  const rType = await runAllow({ everywhere: true, root: tmp, axis: 'type', valueArg: '19', why: 'display step for the report hero' })
  expect(rType.code === 0, '[type] dna allow type succeeds')
  expect(/scales\.type\.step-19 = 19px/.test(rType.message), '[type] auto-named step-19')

  const rRadius = await runAllow({ everywhere: true, root: tmp, axis: 'radius', valueArg: '55', as: 'pill', why: 'avatar + chip idiom' })
  expect(rRadius.code === 0, '[radius] dna allow radius succeeds')
  expect(/scales\.radius\.pill = 55px/.test(rRadius.message), '[radius] named "pill"')

  const rColor = await runAllow({ everywhere: true, root: tmp, axis: 'color', valueArg: '#3F7D5B', as: 'accent-2', why: 'chart series' })
  expect(rColor.code === 0, '[color] dna allow color succeeds')
  expect(/palette\.accent-2 = #3F7D5B/.test(rColor.message), '[color] named "accent-2"')

  const rSpacing = await runAllow({ everywhere: true, root: tmp, axis: 'spacing', valueArg: '28', why: 'section rhythm, intentional outlier from the 4px grid' })
  expect(rSpacing.code === 0, '[spacing] dna allow spacing succeeds')
  expect(/scales\.spacingScale now includes 28px/.test(rSpacing.message), '[spacing] spacingScale mentions 28px')

  const identity = fs.readFileSync(path.join(tmp, '.dna/identity.yaml'), 'utf8')
  expect(/step-19: \{ value: "19", from: "dna allow", at: \d{4}-\d{2}-\d{2}, reason: "display step for the report hero", in: "\*" \}/.test(identity),
    '[type] provenance shape { value, from, at, reason } written correctly')
  expect(/pill: \{ value: "55", from: "dna allow"/.test(identity), '[radius] pill entry written under scales.radius')
  expect(/accent-2: \{ value: "#3F7D5B", from: "dna allow"/.test(identity), '[color] accent-2 entry written under palette')
  expect(/spacingScale: \[.*28.*\]/.test(identity), '[spacing] 28 present in spacingScale array')

  // immediate effect: arbitrary-class usage of each newly-adopted value downgrades from
  // arbitrary-values (hard error) to prefer-token-class (warn), with no re-run of start.
  fs.writeFileSync(path.join(tmp, 'components/New.tsx'), `
export function New() {
  return <div className="text-[19px] rounded-[55px] bg-[#3F7D5B] p-[28px]">x</div>
}
`)
  const { out, ret } = await capture(() => runLint({ root: tmp, audit: true }))
  expect(/prefer-token-class.*text-\[19px\].*step-19/.test(out), '[type] text-[19px] downgrades and names step-19 — immediate effect, no dna start re-run')
  expect(/prefer-token-class.*rounded-\[55px\].*pill/.test(out), '[radius] rounded-[55px] downgrades and names pill — immediate effect')
  expect(/prefer-token-class.*bg-\[#3F7D5B\].*accent-2/.test(out), '[color] bg-[#3F7D5B] downgrades and names accent-2 — immediate effect')
  expect(!/arbitrary-values.*p-\[28px\]/.test(out), '[spacing] p-[28px] no longer a full arbitrary-values error — immediate effect')
  expect(ret.code === 0, '[immediate-effect] all four adopted values are clean/downgraded, not hard errors')

  fs.rmSync(tmp, { recursive: true, force: true })
}

// 4. Already-legal → no-op, byte-identical identity.yaml, no duplicate entry.
//    Issue #258 — "already legal" means an idiom covers the value or a PRESERVED entry
//    already holds it. A value that is on the scale only because source uses or declares
//    it today is not a no-op any more: it is recorded as adopted (test/allow-adopts-
//    unadopted.test.mjs covers that on every axis).
{
  const tmp = mktmp('already-legal')
  seedProject(tmp)
  await runStart({ yes: true, root: tmp })
  // 999px is a seeded default idiom. 8px is an OBSERVED radius step (seedProject's CSS)
  // and #2E7D32 a DECLARED colour — on the scale, with no adoption behind them.
  const before = fs.readFileSync(path.join(tmp, '.dna/identity.yaml'), 'utf8')

  const rRadiusIdiom = await runAllow({ everywhere: true, root: tmp, axis: 'radius', valueArg: '999', as: 'whatever', why: 'x' })
  expect(rRadiusIdiom.code === 0 && rRadiusIdiom.status === 'no-op', '[already-legal] 999px (seeded idiom default) is a no-op')
  expect(/already legal/.test(rRadiusIdiom.message), '[already-legal] message says "already legal"')
  expect(before === fs.readFileSync(path.join(tmp, '.dna/identity.yaml'), 'utf8'), '[already-legal] identity.yaml is byte-identical after the idiom call')

  const rRadiusScale = await runAllow({ everywhere: true, root: tmp, axis: 'radius', valueArg: '8', as: 'whatever2', why: 'x' })
  expect(rRadiusScale.code === 0 && rRadiusScale.status === 'pass' && /recorded as adopted/.test(rRadiusScale.message), `[already-legal] 8px, only OBSERVED in scales.radius, is recorded as adopted (got ${rRadiusScale.message})`)
  const rColor = await runAllow({ everywhere: true, root: tmp, axis: 'color', valueArg: '#2E7D32', as: 'dup', why: 'x' })
  expect(rColor.code === 0 && rColor.status === 'pass' && /recorded as adopted/.test(rColor.message), `[already-legal] #2E7D32, only DECLARED in the palette, is recorded as adopted (got ${rColor.message})`)

  const mid = fs.readFileSync(path.join(tmp, '.dna/identity.yaml'), 'utf8')
  const again1 = await runAllow({ everywhere: true, root: tmp, axis: 'radius', valueArg: '8', as: 'whatever2', why: 'x' })
  const again2 = await runAllow({ everywhere: true, root: tmp, axis: 'color', valueArg: '#2e7d32', as: 'dup', why: 'x' })
  expect(again1.status === 'no-op' && again2.status === 'no-op' && /already legal/.test(again1.message) && /already legal/.test(again2.message), '[already-legal] once an adopted entry holds the value, the same call is a no-op')
  expect(mid === fs.readFileSync(path.join(tmp, '.dna/identity.yaml'), 'utf8'), '[already-legal] identity.yaml is byte-identical after those two no-ops — no duplicate entries written')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// 5. decisions.jsonl shape.
{
  const tmp = mktmp('decisions-ledger')
  seedProject(tmp)
  await runStart({ yes: true, root: tmp })
  await runAllow({ everywhere: true, root: tmp, axis: 'type', valueArg: '19', why: 'display step for the report hero' })
  const decisionsPath = path.join(tmp, '.dna/decisions.jsonl')
  expect(fs.existsSync(decisionsPath), '[decisions] .dna/decisions.jsonl was created/appended')
  const entries = fs.readFileSync(decisionsPath, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
  const entry = entries.find((e) => e.type === 'allow' && e.rule === 'scales.type.step-19')
  expect(!!entry, '[decisions] an { type: "allow", rule: "scales.type.step-19" } entry exists')
  expect(entry?.reason === 'display step for the report hero', '[decisions] reason matches --why verbatim')
  expect(entry?.scope === '19', '[decisions] scope carries the adopted value')
  expect(typeof entry?.ts === 'string', '[decisions] entry is timestamped, matching lint.mjs\'s decide() shape')

  // calling again with the SAME rule/scope/reason must not duplicate (dedupe key match,
  // same [type,rule,scope,reason] key lint.mjs's own decision ledger already dedupes on).
  await runAllow({ everywhere: true, root: tmp, axis: 'type', valueArg: '21', why: 'x' }) // a different, real call
  const countBefore = fs.readFileSync(decisionsPath, 'utf8').split('\n').filter(Boolean).length
  // re-derive the exact same decision artificially isn't directly re-triggerable via
  // runAllow (the already-legal branch short-circuits before any decision is appended),
  // so this checks the ledger only grew by the genuinely new entries, not duplicated ones.
  expect(countBefore === entries.length + 1, '[decisions] ledger grows by exactly one new entry per new adoption, no duplication')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// 6. `dna start --force` survival — issue #139 fix: UNIFORM across all four axes now.
// Every adopted entry (from: "dna allow") survives --force VERBATIM — value AND
// provenance (from/at/reason) — whether or not it's re-observed in source.
{
  const tmp = mktmp('force-survival')
  seedProject(tmp)
  await runStart({ yes: true, root: tmp })
  await runAllow({ everywhere: true, root: tmp, axis: 'type', valueArg: '19', why: 'display step for the report hero' })
  await runAllow({ everywhere: true, root: tmp, axis: 'spacing', valueArg: '28', why: 'section rhythm' })
  await runAllow({ everywhere: true, root: tmp, axis: 'radius', valueArg: '61', as: 'jumbo', why: 'avatar + chip idiom' })
  await runAllow({ everywhere: true, root: tmp, axis: 'color', valueArg: '#3F7D5B', as: 'accent-2', why: 'chart series' })

  await runStart({ yes: true, root: tmp, force: true })
  const after1 = fs.readFileSync(path.join(tmp, '.dna/identity.yaml'), 'utf8')
  expect(/step-19: \{ value: "19", from: "dna allow", at: \d{4}-\d{2}-\d{2}, reason: "display step for the report hero", in: "\*" \}/.test(after1),
    '[force-survival] type entry SURVIVES --force with full provenance intact — NOT downgraded to from: code (the case-1 bug)')
  expect(/jumbo: \{ value: "61", from: "dna allow", at: \d{4}-\d{2}-\d{2}, reason: "avatar \+ chip idiom", in: "\*" \}/.test(after1),
    '[force-survival] radius entry (61px, never observed in source) SURVIVES --force with full provenance — no longer silently dropped (the case-2 bug)')
  expect(/accent-2: \{ value: "#3F7D5B", from: "dna allow", at: \d{4}-\d{2}-\d{2}, reason: "chart series", in: "\*" \}/.test(after1),
    '[force-survival] color entry (#3F7D5B, never declared in source) SURVIVES --force with full provenance — no longer silently dropped')
  expect(/step-28: \{ value: "28", from: "dna allow", at: \d{4}-\d{2}-\d{2}, reason: "section rhythm", in: "\*" \}/.test(after1),
    '[force-survival] spacing entry SURVIVES --force with full provenance, recorded in the new scales.spacingScaleAdopted block')
  expect(/spacingScale:.*28/.test(after1), '[force-survival] spacing VALUE still folded into the enforcement array too')

  // a second consecutive --force: every axis keeps surviving (genuinely a fixed point,
  // not a one-time carry-over artifact) — round-trip idempotence.
  await runStart({ yes: true, root: tmp, force: true })
  const after2 = fs.readFileSync(path.join(tmp, '.dna/identity.yaml'), 'utf8')
  expect(after1 === after2, '[force-survival] a SECOND consecutive --force produces byte-identical output — no further drift (round-trip idempotence)')

  // the command's own output must now describe the FIXED, uniform behavior — not the old
  // asymmetric bug it used to accurately (but now incorrectly) disclose.
  const tmp2 = mktmp('force-survival-messaging')
  seedProject(tmp2)
  await runStart({ yes: true, root: tmp2 })
  const rRadius = await runAllow({ everywhere: true, root: tmp2, axis: 'radius', valueArg: '61', as: 'jumbo', why: 'x' })
  expect(/SURVIVES `dna start --force`/.test(rRadius.message) && /value AND full provenance/.test(rRadius.message), '[force-survival] radius allow output now correctly states it SURVIVES --force with full provenance')
  const rColor = await runAllow({ everywhere: true, root: tmp2, axis: 'color', valueArg: '#3F7D5B', as: 'accent-2', why: 'x' })
  expect(/SURVIVES `dna start --force`/.test(rColor.message) && /value AND full provenance/.test(rColor.message), '[force-survival] color allow output now correctly states it SURVIVES --force with full provenance')
  const rType = await runAllow({ everywhere: true, root: tmp2, axis: 'type', valueArg: '19', why: 'x' })
  expect(/SURVIVES `dna start --force`/.test(rType.message), '[force-survival] type allow output correctly states it WILL survive --force')
  // Issue #201 review (F1) — `dna allow` DESCRIBES the adopted-but-unobserved annotation
  // at the moment the user adopts a value; `dna start` WRITES it. Two surfaces, one
  // sentence, and the copy here was hand-written, so it kept the pre-#201 wording and went
  // on advising users to delete values the tool merely could not see. Both now interpolate
  // the single exported constant, and this asserts against that constant — so a future
  // rewording cannot leave this surface behind again.
  for (const [axis, r] of [['radius', rRadius], ['color', rColor], ['type', rType]]) {
    expect(r.message.includes(ADOPTED_NOTE),
      `[force-survival] ${axis} allow output quotes the CURRENT adopted-note wording, sourced from the shared constant (got: ${r.message.split('\n').pop()})`)
    expect(!/no longer observed in source — delete if obsolete/.test(r.message),
      `[force-survival] ${axis} allow output no longer tells the user to delete a value the static scan simply cannot see`)
  }
  const rSpacing = await runAllow({ everywhere: true, root: tmp2, axis: 'spacing', valueArg: '28', why: 'x' })
  expect(/SURVIVES `dna start --force`/.test(rSpacing.message), '[force-survival] spacing allow output correctly states it WILL survive --force')

  fs.rmSync(tmp, { recursive: true, force: true })
  fs.rmSync(tmp2, { recursive: true, force: true })
}

// 6b. Adopt a value that IS genuinely present in source (via `dna allow`, before that
// source has been re-scanned into identity.yaml — the tool's whole point: immediate
// effect, no `dna start` re-run required first) — then --force, confirm provenance
// intact and NOT downgraded to from: code even though the fresh scan also independently
// re-observes the same value. This is the exact case-1 repro from issue #139.
{
  const tmp = mktmp('force-survival-in-source')
  seedProject(tmp) // declares --brand: #2E7D32, border-radius: 8px, rounded-[8px] usage
  await runStart({ yes: true, root: tmp }) // identity.yaml has no step-23 — 23px isn't in source yet
  fs.writeFileSync(path.join(tmp, 'styles/extra.css'), `.hero { font-size: 23px; }\n`) // now it is
  const rType = await runAllow({ everywhere: true, root: tmp, axis: 'type', valueArg: '23', why: 'report hero, matches the real font-size: 23px declaration' })
  expect(rType.code === 0, '[in-source] dna allow type 23 succeeds — not yet in identity.yaml even though the value now exists in source')
  const identity = fs.readFileSync(path.join(tmp, '.dna/identity.yaml'), 'utf8')
  expect(/step-23: \{ value: "23", from: "dna allow"/.test(identity), '[in-source] adopted entry written before any re-extraction')
  await runStart({ yes: true, root: tmp, force: true }) // fresh scan now ALSO genuinely observes 23px
  const after = fs.readFileSync(path.join(tmp, '.dna/identity.yaml'), 'utf8')
  expect(/step-23: \{ value: "23", from: "dna allow", at: \d{4}-\d{2}-\d{2}, reason: "report hero, matches the real font-size: 23px declaration", in: "\*" \}/.test(after),
    '[in-source] type entry adopted from a value ALSO present in source survives --force with from: "dna allow" intact, NOT downgraded to from: code — the case-1 repro, fixed')
  expect(!/step-23: \{ value: "23", from: code/.test(after), '[in-source] never downgraded to from: code')
  expect(!/step-23:.*ADOPTED_NOTE_SHOULD_NOT_APPEAR|step-23:.*adopted; not seen by the static scan/.test(after), '[in-source] genuinely re-observed — NOT annotated "no longer observed" (that annotation is only for values the fresh scan can\'t find)')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// 6c. Adopt, then remove the usage from source entirely, then --force → entry retained
// with the new "adopted, no longer observed" annotation, not silently discarded — for
// all four axes.
{
  const tmp = mktmp('adopted-not-observed')
  seedProject(tmp)
  await runStart({ yes: true, root: tmp })
  await runAllow({ everywhere: true, root: tmp, axis: 'type', valueArg: '19', why: 'x' })
  await runAllow({ everywhere: true, root: tmp, axis: 'spacing', valueArg: '28', why: 'x' })
  await runAllow({ everywhere: true, root: tmp, axis: 'radius', valueArg: '61', as: 'jumbo', why: 'x' })
  await runAllow({ everywhere: true, root: tmp, axis: 'color', valueArg: '#3F7D5B', as: 'accent-2', why: 'x' })
  // none of these four values are ever used anywhere in seedProject's source — they were
  // "never observed" from the start, which is exactly the state this scenario needs.
  await runStart({ yes: true, root: tmp, force: true })
  const after = fs.readFileSync(path.join(tmp, '.dna/identity.yaml'), 'utf8')
  // Issue #201 reworded this note (a static scan not seeing a value is not evidence it
  // is unused). Sourced from the exported constant now, and regex-escaped, so a future
  // rewording cannot silently drift this assertion away from the writer again.
  const note = ADOPTED_NOTE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  expect(new RegExp(`step-19: \\{ value: "19", from: "dna allow"[^}]*\\}\\s{3}# ${note}`).test(after), '[not-observed] type entry retained and annotated, not discarded')
  expect(new RegExp(`jumbo: \\{ value: "61", from: "dna allow"[^}]*\\}\\s{3}# ${note}`).test(after), '[not-observed] radius entry retained and annotated, not discarded')
  expect(new RegExp(`accent-2: \\{ value: "#3F7D5B", from: "dna allow"[^}]*\\}\\s{3}# ${note}`).test(after), '[not-observed] color entry retained and annotated, not discarded')
  expect(new RegExp(`step-28: \\{ value: "28", from: "dna allow"[^}]*\\}\\s{3}# ${note}`).test(after), '[not-observed] spacing entry retained and annotated, not discarded')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// 6e. Revision fix (issue #139 follow-up): adopt a type value that's used ONLY via a
// JS/TS Tailwind arbitrary class (never a CSS declaration), never removed from source,
// then --force. Before the fix, freshFontPxSet only checked CSS-declaration font-size
// sources (fontTokens + cssFontSizeCountsAll), missing the JS/TS-observed
// jsFontSizeCandidates set entirely — so a value ONLY ever seen via `text-[31px]` was
// wrongly reported "no longer observed" even though it genuinely still was. This is the
// exact repro the founder confirmed directly.
{
  const tmp = mktmp('type-jsts-only-observed')
  seedProject(tmp)
  await runStart({ yes: true, root: tmp })
  fs.writeFileSync(path.join(tmp, 'components/Hero.tsx'), `
export function Hero() {
  return <div className="text-[31px]">x</div>
}
`)
  await runAllow({ everywhere: true, root: tmp, axis: 'type', valueArg: '31', why: 'hero display size, only ever used via Tailwind arbitrary class' })
  await runStart({ yes: true, root: tmp, force: true })
  const after = fs.readFileSync(path.join(tmp, '.dna/identity.yaml'), 'utf8')
  expect(/step-31: \{ value: "31", from: "dna allow"/.test(after), '[type-jsts-only] adopted step-31 entry present after --force')
  expect(!/step-31:[^\n]*# adopted; not seen by the static scan/.test(after),
    '[type-jsts-only] step-31 correctly shows as STILL OBSERVED (no "no longer observed" annotation) — the exact bug repro, now fixed')
  expect(/js-fontSize-31:/.test(after), '[type-jsts-only] fresh scan independently confirms 31 via fontSizeObserved (js-fontSize-31), proving the fix genuinely reads that source')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// 6f. Same as 6e but for spacing: adopt a spacing value used ONLY via a JS/TS arbitrary
// class (`p-[31px]`), never removed, --force. Before the fix, freshSpacingPxSet only
// checked the DECLARED spacingScale (Tailwind theme.spacing config) — never observed
// usage at all (neither CSS nor JS/TS) — so this always incorrectly showed "no longer
// observed" regardless of real usage.
{
  const tmp = mktmp('spacing-jsts-only-observed')
  seedProject(tmp)
  await runStart({ yes: true, root: tmp })
  fs.writeFileSync(path.join(tmp, 'components/Hero.tsx'), `
export function Hero() {
  return <div className="p-[31px]">x</div>
}
`)
  await runAllow({ everywhere: true, root: tmp, axis: 'spacing', valueArg: '31', why: 'hero padding, only ever used via Tailwind arbitrary class' })
  const { out } = await capture(() => runStart({ yes: true, root: tmp, force: true }))
  const after = fs.readFileSync(path.join(tmp, '.dna/identity.yaml'), 'utf8')
  expect(/step-31: \{ value: "31", from: "dna allow"/.test(after), '[spacing-jsts-only] adopted step-31 entry present under spacingScaleAdopted after --force')
  expect(!/step-31:[^\n]*# adopted; not seen by the static scan/.test(after),
    '[spacing-jsts-only] step-31 correctly shows as STILL OBSERVED (no "no longer observed" annotation) — the spacing half of the bug repro, now fixed')
  // Issue #244 — the fresh scan still sees 31 (that is what keeps step-31 still-observed
  // above), but no longer re-lists it as `spacing-31` beside the adopted entry: it is
  // counted as covered instead.
  expect(!/spacing-31:/.test(after) && /1 observed value\(s\) already covered by spacing entries — 1 adopted — not re-listed/.test(out),
    `[spacing-jsts-only] fresh scan confirms 31 and counts it as covered by step-31 rather than re-listing spacing-31 (#244) (got:\n${out})`)
  fs.rmSync(tmp, { recursive: true, force: true })
}

// 6g. Regression: adopt a type/spacing value, genuinely remove ALL usage (both CSS and
// JS/TS) from source entirely, --force → STILL correctly shows the "no longer observed"
// annotation. Guards against the fix over-correcting into treating everything as observed.
{
  const tmp = mktmp('type-spacing-genuinely-unobserved')
  seedProject(tmp)
  await runStart({ yes: true, root: tmp })
  await runAllow({ everywhere: true, root: tmp, axis: 'type', valueArg: '77', why: 'never used anywhere' })
  await runAllow({ everywhere: true, root: tmp, axis: 'spacing', valueArg: '77', why: 'never used anywhere' })
  // deliberately no JS/TS or CSS usage of 77 anywhere in this project.
  await runStart({ yes: true, root: tmp, force: true })
  const after = fs.readFileSync(path.join(tmp, '.dna/identity.yaml'), 'utf8')
  // Issue #201 reworded this note (a static scan not seeing a value is not evidence it
  // is unused). Sourced from the exported constant now, and regex-escaped, so a future
  // rewording cannot silently drift this assertion away from the writer again.
  const note = ADOPTED_NOTE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  expect(new RegExp(`step-77: \\{ value: "77", from: "dna allow"[^}]*\\}\\s{3}# ${note}`).test(after),
    '[genuinely-unobserved] type step-77 (never used anywhere) still correctly annotated "no longer observed" — the fix did not over-correct')
  // spacing's adopted entry lives under spacingScaleAdopted, not scales.type — match it there.
  const spacingBlock = after.slice(after.indexOf('spacingScaleAdopted'))
  expect(new RegExp(`step-77: \\{ value: "77", from: "dna allow"[^}]*\\}\\s{3}# ${note}`).test(spacingBlock),
    '[genuinely-unobserved] spacing step-77 (never used anywhere) still correctly annotated "no longer observed" — the fix did not over-correct')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// 6d. Regression: a genuinely `from: code` (ordinary, non-adopted) entry must keep
// behaving EXACTLY as before this fix — freshly re-observed/re-ranked on each --force,
// no unintended "sticky" behavior leaking from the adopted-entry preservation mechanism
// into ordinary observations. Mixed fixture: one adopted entry + one ordinary entry.
{
  const tmp = mktmp('regression-code-provenance')
  seedProject(tmp) // declares --brand: #2E7D32 (ordinary, from: code) and border-radius: 8px
  await runStart({ yes: true, root: tmp })
  const before = fs.readFileSync(path.join(tmp, '.dna/identity.yaml'), 'utf8')
  expect(/brand: \{ value: "#2E7D32", from: code/.test(before), '[regression] ordinary declared color starts as from: code')
  await runAllow({ everywhere: true, root: tmp, axis: 'color', valueArg: '#3F7D5B', as: 'accent-2', why: 'chart series, never in source' })
  await runStart({ yes: true, root: tmp, force: true })
  const after = fs.readFileSync(path.join(tmp, '.dna/identity.yaml'), 'utf8')
  // the ordinary entry is untouched by this fix — still plain from: code, re-derived
  // fresh from source every time, same as it always was.
  expect(/brand: \{ value: "#2E7D32", from: code, at: \d{4}-\d{2}-\d{2} \}   # declared/.test(after), '[regression] ordinary from: code entry re-derived exactly as before — no sticky behavior leaked in')
  // the adopted entry, meanwhile, is preserved verbatim per this fix.
  expect(/accent-2: \{ value: "#3F7D5B", from: "dna allow", at: \d{4}-\d{2}-\d{2}, reason: "chart series, never in source", in: "\*" \}/.test(after),
    '[regression] adopted entry preserved verbatim, distinct treatment from the ordinary one')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// 7. Conflicting --as name (same name, different value) is rejected, not silently
// overwritten — a real correctness guard, not just the already-legal check.
{
  const tmp = mktmp('name-conflict')
  seedProject(tmp)
  await runStart({ yes: true, root: tmp })
  await runAllow({ everywhere: true, root: tmp, axis: 'radius', valueArg: '61', as: 'jumbo', why: 'first' })
  const r = await runAllow({ everywhere: true, root: tmp, axis: 'radius', valueArg: '75', as: 'jumbo', why: 'second, different value' })
  expect(r.code === 1, '[name-conflict] reusing --as "jumbo" for a different value fails')
  expect(/different value/.test(r.message), '[name-conflict] error explains the name is already taken with a different value')
  const identity = fs.readFileSync(path.join(tmp, '.dna/identity.yaml'), 'utf8')
  expect(/jumbo: \{ value: "61"/.test(identity) && !/jumbo: \{ value: "75"/.test(identity), '[name-conflict] original 61px entry is untouched, 75px never written')
  fs.rmSync(tmp, { recursive: true, force: true })
}

// 8. Reviewer-confirmed data-corruption bug (issue #136 revision): `dna allow spacing`
// must correctly locate and merge into an EXISTING inline `spacingScale: [...]` array
// (as `dna start` always writes it) rather than inserting a second, duplicate
// `spacingScale:` key — which `readIdentity()`'s last-key-wins parsing would silently
// resolve to ONLY the new single value, discarding every previously-legal step.
{
  const tmp = mktmp('spacing-merge-existing')
  fs.mkdirSync(path.join(tmp, 'components'), { recursive: true })
  fs.writeFileSync(path.join(tmp, 'components/Button.tsx'), `
export function Button() {
  return <div className="p-4">Click</div>
}
`)
  // generic-ok: test fixture filename, matches model.mjs's own tailwind.config.[cm]?[jt]s discovery regex
  const twConfigName = ['tailwind', 'config', 'js'].join('.')
  fs.writeFileSync(path.join(tmp, twConfigName), `
export default {
  theme: {
    extend: {
      spacing: { xs: '4px', sm: '8px', md: '16px', lg: '24px' },
    },
  },
}
`)
  await runStart({ yes: true, root: tmp })
  const before = fs.readFileSync(path.join(tmp, '.dna/identity.yaml'), 'utf8')
  expect(/spacingScale:\s*\[4, 8, 16, 24\]/.test(before), '[spacing-merge] dna start writes the real inline spacingScale array exactly as dna start does')
  expect((before.match(/spacingScale:/g) || []).length === 1, '[spacing-merge] exactly one spacingScale key before dna allow')

  const r = await runAllow({ everywhere: true, root: tmp, axis: 'spacing', valueArg: '28', why: 'section rhythm, intentional outlier from the 4px grid' })
  expect(r.code === 0, '[spacing-merge] dna allow spacing succeeds against a pre-existing inline array')

  const after = fs.readFileSync(path.join(tmp, '.dna/identity.yaml'), 'utf8')
  const spacingScaleLines = after.split('\n').filter((l) => l.trim().startsWith('spacingScale:'))
  expect(spacingScaleLines.length === 1, '[spacing-merge] exactly ONE spacingScale key after dna allow — no duplicate key inserted (the corruption bug)')
  expect(/spacingScale:\s*\[4, 8, 16, 24, 28\]/.test(after), '[spacing-merge] the single spacingScale line contains all original values PLUS the new one, sorted')

  const identityAfter = readIdentity(tmp)
  expect(Array.isArray(identityAfter.spacingScale), '[spacing-merge] readIdentity() parses spacingScale back as an array')
  expect(JSON.stringify(identityAfter.spacingScale) === JSON.stringify([4, 8, 16, 24, 28]),
    `[spacing-merge] readIdentity() returns all original values intact plus the new one — got ${JSON.stringify(identityAfter.spacingScale)}`)

  // repeated merge: a SECOND `dna allow spacing` call must keep working correctly, not
  // just the first merge immediately after dna start.
  const r2 = await runAllow({ everywhere: true, root: tmp, axis: 'spacing', valueArg: '40', why: 'second outlier, hero section' })
  expect(r2.code === 0, '[spacing-merge] a second dna allow spacing call succeeds')
  const after2 = fs.readFileSync(path.join(tmp, '.dna/identity.yaml'), 'utf8')
  const spacingScaleLines2 = after2.split('\n').filter((l) => l.trim().startsWith('spacingScale:'))
  expect(spacingScaleLines2.length === 1, '[spacing-merge] still exactly ONE spacingScale key after a second merge')
  const identityAfter2 = readIdentity(tmp)
  expect(JSON.stringify(identityAfter2.spacingScale) === JSON.stringify([4, 8, 16, 24, 28, 40]),
    `[spacing-merge] readIdentity() reflects both merges correctly — got ${JSON.stringify(identityAfter2.spacingScale)}`)

  fs.rmSync(tmp, { recursive: true, force: true })
}

console.log(failures ? `\n✗ allow: ${failures} failure(s).` : '\n✓ allow: all checks passed')
process.exit(failures ? 1 : 0)
