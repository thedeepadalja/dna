#!/usr/bin/env node
/**
 * Issue #198 — a config's `rules` key used to REPLACE the default rule table wholesale
 * (shallow spread in loadConfig), so every default rule a consumer had not re-listed —
 * including every rule added in a later release — was silently `off`. Option A: merge per
 * rule, explicit `"severity": "off"` to disable, one loud one-time upgrade notice naming
 * exactly what became active.
 *
 * Three layers here, deliberately:
 *   1. `mergeRules` as a pure unit (contract, one assertion per clause);
 *   2. `loadConfig` end-to-end on real files (the merge is actually wired in);
 *   3. a real two-run upgrade simulation on a scratch project — the notice fires exactly
 *      once, names exactly the activated rules, and the decisions ledger grows by exactly
 *      N lines for N activated rules and by zero on the next run.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import {
  mergeRules, formatRulesUpgradeNotice, unknownRuleWarnings, loadConfig, DEFAULT_CONFIG,
  runLint, runDoctor, formatDoctor, RULES_MERGE_MARKER_TYPE, rulesAnnouncedInLedger,
  readJsonlTolerant,
} from '../core/index.mjs'
import { IDENTITY_GATED_RULES, PROJECT_GATED_RULES, LEGACY_SEVERITY_REASONS, planLedgerReasonUpdates } from '../core/lint.mjs'
import { runStart, computeIdentity } from '../core/index.mjs'
import { writeLedgerReasons, ledgerReasonLines } from '../core/start.mjs'
import { setEngine } from '../core/engine.mjs'
// #694: learned is the default engine now; this test is about the old engine's behaviour, so it pins it
setEngine('old')

const __dirname = path.dirname(fileURLToPath(import.meta.url))

let failures = 0
const expect = (cond, msg) => { if (!cond) { failures++; console.log(`  ✗ ${msg}`) } else console.log(`  ✓ ${msg}`) }

console.log('\nrules-merge fixture — a config\'s `rules` key merges with the defaults per rule (#198)')

// ── 1. mergeRules, the pure contract ────────────────────────────────────────────────
const D = DEFAULT_CONFIG.rules

{
  const m = mergeRules(D, undefined)
  expect(Object.keys(m.rules).length === Object.keys(D).length, 'no `rules` key → the full default table')
  expect(m.hasRulesKey === false && m.activated.length === 0, 'no `rules` key → nothing to announce')
  // Round 3, D6 — the early return must have the same key set as the full one, or a caller
  // reading `.malformed` gets `undefined` on exactly the path that looks safest.
  const full = mergeRules(D, { 'ghost-tokens': { allow: {} } })
  expect(JSON.stringify(Object.keys(m).sort()) === JSON.stringify(Object.keys(full).sort()), 'D6: both mergeRules return paths expose the same keys')
  expect(Array.isArray(m.malformed) && m.malformed.length === 0, 'D6: the no-`rules`-key path returns malformed: []')
}

{
  // The exact shape the issue reproduces with: one rule listed, everything else omitted.
  const m = mergeRules(D, { 'color-family-allowlist': { severity: 'error', allowedFamilies: ['green'] } })
  expect(m.rules['prefer-token-class'].severity === 'warn', 'an omitted default rule keeps its default severity (was silently off before)')
  expect(m.rules['builtin-type-size'].severity === 'warn', 'a rule added in a later release now reaches an existing config')
  expect(m.rules['color-family-allowlist'].allowedFamilies[0] === 'green', 'the listed rule keeps the consumer\'s own value')
  expect(m.activated.includes('prefer-token-class') && !m.activated.includes('color-family-allowlist'), '`activated` names omitted-and-on rules only, never a listed one')
  expect(!m.activated.includes('prefer-token'), 'a default that ships `off` is not "activated" — nothing changed for it')
}

{
  // Shallow per-rule merge: override one field, keep the rest.
  const m = mergeRules(D, { 'ghost-tokens': { allow: { '--x': 'why' } } })
  expect(m.rules['ghost-tokens'].severity === 'warn', 'a partial rule entry keeps the default severity')
  expect(m.rules['ghost-tokens'].severityReason === D['ghost-tokens'].severityReason, 'a partial rule entry keeps the default severityReason')
  expect(m.rules['ghost-tokens'].allow['--x'] === 'why', 'a partial rule entry\'s own field wins')
}

{
  const m = mergeRules(D, { 'ghost-tokens': { severity: 'error', severityReason: 'we gate on it' } })
  expect(m.rules['ghost-tokens'].severity === 'error', 'a config severity beats the default')
  expect(m.rules['ghost-tokens'].severityReason === 'we gate on it', 'a config severityReason beats the default')
}

{
  const m = mergeRules(D, { 'arbitrary-values': { severity: 'off' } })
  expect(m.rules['arbitrary-values'].severity === 'off', 'explicit "severity": "off" disables a rule')
  expect(!m.activated.includes('arbitrary-values'), 'an explicitly-disabled rule is never announced as activated')
}

{
  const m = mergeRules(D, { 'colour-family-allowlist': { severity: 'error' }, 'ds-lint-ignore-syntax': { severity: 'off' } })
  expect(m.unknown.includes('colour-family-allowlist'), 'a misspelled rule name is reported, not silently ignored')
  expect(m.unknown.includes('ds-lint-ignore-syntax'), 'a non-configurable rule named in config is reported as inert')
  expect(m.rules['colour-family-allowlist'] !== undefined, 'an unrecognized entry is carried through verbatim, never dropped')
  const w = unknownRuleWarnings(m.unknown, m.malformed)
  expect(w.some((l) => l.includes('matches no known rule')), 'the typo warning says the entry does nothing')
  expect(w.some((l) => l.includes('not configurable')), 'the non-configurable warning is distinct from the typo one')
}

{
  // Round 2, D2 — a KNOWN rule with a non-object entry. It carries no `severity`, so the
  // rule silently reads as off: exactly the failure mode this issue exists to abolish.
  const m = mergeRules(D, { 'ghost-tokens': 3 }) // #502: a string is the short form of a severity now; a number is still not a rule entry
  expect(m.malformed.includes('ghost-tokens'), 'a non-object entry for a known rule lands in `malformed`')
  expect(!m.unknown.includes('ghost-tokens'), 'a malformed entry is not miscalled an unknown rule')
  expect(m.rules['ghost-tokens'] === 3, 'the malformed entry is carried through verbatim, never reinterpreted as a severity')
  expect(m.rules['ghost-tokens']?.severity === undefined, 'the number is NOT invented into { severity: "warn" }')
  const w = unknownRuleWarnings(m.unknown, m.malformed)
  expect(w.some((l) => l.includes("rule entry for 'ghost-tokens' is not an object") && l.includes('reads as off')), 'the malformed warning names the rule and the consequence')
}

{
  const before = JSON.stringify(D)
  const cfgRules = { 'ghost-tokens': { allow: {} } }
  const m = mergeRules(D, cfgRules)
  m.rules['ghost-tokens'].severity = 'error'
  m.rules['ghost-tokens'].allow.mutated = true
  expect(JSON.stringify(D) === before, 'mergeRules never mutates the defaults')
  expect(cfgRules['ghost-tokens'].allow.mutated === undefined, 'mergeRules never mutates the config object')
}

expect(D['typography-role'] !== undefined, 'typography-role is enumerable in DEFAULT_CONFIG.rules')
expect(D['typography-role'].severity === 'off' && !!D['typography-role'].severityReason, 'typography-role ships off, with a reason naming allowFiles')
{
  const PRIMITIVES = 'src/type' // generic-ok: test fixture path, under this package's own DEFAULT_CONFIG.includePaths ('src')
  const m = mergeRules(D, { 'typography-role': { severity: 'error', allowFiles: [PRIMITIVES] } })
  expect(m.rules['typography-role'].severity === 'error' && m.rules['typography-role'].allowFiles[0] === PRIMITIVES, 'a consumer who already set typography-role keeps their setting')
}

{
  const notice = formatRulesUpgradeNotice(D, ['prefer-token-class', 'off-grid-spacing'])
  expect(notice.includes('prefer-token-class · warn'), 'the notice names each activated rule with its severity')
  expect(notice.includes(D['prefer-token-class'].severityReason), 'the notice carries each rule\'s severityReason')
  expect(notice.includes('"severity": "off"'), 'the notice says how to opt out')
  expect(notice.includes('once per repository') && notice.includes('decisions.jsonl') && notice.includes('committed'), 'the notice states its one-time mechanism — the committed ledger marker')
  // Round 4, D7(B) — the headline is a fact this run can verify; the cause is conditional.
  expect(notice.startsWith('⚠ 2 built-in default rule(s) are active that your config does not mention'), 'D7: the headline states only what is verifiable — these run, your config does not mention them')
  expect(!notice.includes('just became active'), 'D7: the headline no longer asserts that they just became active')
  expect(notice.includes('If you upgraded from 0.2.17 or earlier, these were previously off'), 'D7: the upgrade cause is stated conditionally, not as fact')
  expect(notice.includes('Newer default rules are announced here the same'), 'D7: the notice names the other history it serves')
}

{
  // Round 3, D5 — the ledger marker reader.
  const marker = (scope) => ({ type: RULES_MERGE_MARKER_TYPE, scope })
  expect(rulesAnnouncedInLedger([marker('a,b'), marker('c')]).size === 3, 'marker scopes union across lines')
  expect(rulesAnnouncedInLedger([marker('none')]).size === 0, 'a `none` marker covers no rule')
  expect(rulesAnnouncedInLedger([{ type: 'severity', rule: 'a', scope: 'off' }]).size === 0, 'a severity decision is not a marker')
  expect(rulesAnnouncedInLedger([marker(undefined), null, undefined]).size === 0, 'a marker with no readable scope covers nothing, and never throws')
}

// ── 2. loadConfig, wired in on real files ───────────────────────────────────────────
/** One in-scope stylesheet so a run has declarations to check (a zero-declaration run is a
 *  no-op, a different branch from the one under test). */
const seedCss = (root) => fs.writeFileSync(path.join(root, 'src/a.css'), 'a { color: #2f6f4f; }\n') // generic-ok: test fixture path, matches this package's own DEFAULT_CONFIG.includePaths ('src')

function scratch(prefix) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  fs.mkdirSync(path.join(tmp, '.dna'), { recursive: true })
  fs.mkdirSync(path.join(tmp, 'src'), { recursive: true })
  fs.writeFileSync(path.join(tmp, '.dna/identity.yaml'), [
    'palette:', '  brand: "#2f6f4f"', 'scales:', '  spacing: 4', '  type:', '    body: 16px', 'families: [green]', '',
  ].join('\n'))
  return tmp
}

{
  const root = scratch('dna-198-load-')
  fs.writeFileSync(path.join(root, 'ds-lint.config.json'), JSON.stringify({
    includePaths: ['src'], rules: { 'color-family-allowlist': { severity: 'error', allowedFamilies: ['green'] } },
  }))
  const cfg = loadConfig(root)
  expect(cfg.rules['prefer-token-class'].severity === 'warn', 'loadConfig merges per rule on a real config file')
  expect(cfg.rulesMerge.activated.length > 0, 'loadConfig reports what the merge activated')
  expect(cfg.includePaths.length === 1 && cfg.includePaths[0] === 'src', 'other top-level keys keep replace semantics')
  fs.rmSync(root, { recursive: true, force: true })
}

// ── 3. the upgrade simulation — notice once, ledger delta exactly N then 0 ──────────
const countSeverityLines = (p) => (fs.existsSync(p) ? fs.readFileSync(p, 'utf8').split('\n').filter(Boolean) : [])
  .map((l) => JSON.parse(l)).filter((d) => d.type === 'severity' || d.type === 'severity-change')

async function quietStart(fn) {
  const logs = []
  const orig = console.log
  console.log = (...a) => logs.push(a.join(' '))
  let ret
  try { ret = await fn() } finally { console.log = orig }
  return { ret, out: logs.join('\n') }
}
async function upgradeRun(root) {
  const logs = []
  const orig = console.log
  console.log = (...a) => logs.push(a.join(' '))
  let res
  try { res = await runLint({ root, audit: true }) } finally { console.log = orig }
  return { res, out: logs.join('\n') }
}

{
  const root = scratch('dna-198-upgrade-')
  seedCss(root)
  fs.writeFileSync(path.join(root, 'ds-lint.config.json'), JSON.stringify({
    includePaths: ['src'], rules: { 'color-family-allowlist': { severity: 'error', allowedFamilies: ['green'] } },
  }))
  // Simulate a project that has ALREADY been checked under the old replace semantics:
  // state.json records only the rules that config listed. Without this the run is a first
  // run, which by design announces nothing (there is no upgrade for a brand-new project).
  fs.writeFileSync(path.join(root, '.dna/state.json'), JSON.stringify({ severities: { 'color-family-allowlist': 'error' } }))
  const decisions = path.join(root, '.dna/decisions.jsonl')

  const first = await upgradeRun(root)
  const activated = loadConfig(root).rulesMerge.activated
  expect(activated.length > 0, `the merge activates ${activated.length} rule(s) for this config`)
  expect(!!first.res.rulesUpgradeNotice, 'the upgrade notice is on the result object')
  for (const r of activated) expect(first.out.includes(`     ${r} · `), `the printed notice names ${r}`)
  expect(!first.out.includes('prefer-token ·'), 'the notice does not name a rule that stays off')
  const afterFirst = countSeverityLines(decisions)
  expect(afterFirst.length === activated.length, `ledger gained exactly ${activated.length} severity line(s) for ${activated.length} activated rule(s) (got ${afterFirst.length})`)
  expect(afterFirst.every((d) => d.type === 'severity'), 'newly-visible rules are recorded as `severity`, never `severity-change`')
  expect(afterFirst.every((d) => !!d.reason), 'every newly-visible ledger entry carries a reason')

  const second = await upgradeRun(root)
  expect(!second.res.rulesUpgradeNotice, 'the notice does not fire on the second run')
  expect(!second.out.includes('are active that your config does not mention'), 'the notice is not printed on the second run')
  expect(countSeverityLines(decisions).length === afterFirst.length, 'the second run appends no severity decisions')

  const doc = formatDoctor(await runDoctor({ root }))
  // #214: the rules line now leads with which config was read (`config: <path> (ok)`),
  // so "N of M rule(s) active" no longer sits immediately after "rules:" — still on the
  // same line, just after that prefix.
  expect(/rules: config: .+ \d+ of \d+ rule\(s\) active/.test(doc), 'dna doctor reports the active/off rule split')
  expect(doc.includes('prefer-token (default)'), 'dna doctor marks a rule off by DEFAULT as such')
  fs.rmSync(root, { recursive: true, force: true })
}

{
  // A config that lists EVERY default rule: nothing was activated, so nothing is announced.
  const root = scratch('dna-198-complete-')
  seedCss(root)
  fs.writeFileSync(path.join(root, 'ds-lint.config.json'), JSON.stringify({ includePaths: ['src'], rules: DEFAULT_CONFIG.rules }))
  fs.writeFileSync(path.join(root, '.dna/state.json'), JSON.stringify({ severities: { 'color-family-allowlist': 'error' } }))
  const { res, out } = await upgradeRun(root)
  expect(!res.rulesUpgradeNotice && !out.includes('are active that your config does not mention'), 'a config listing every rule gets no notice')
  fs.rmSync(root, { recursive: true, force: true })
}

{
  // No `rules` key at all: the defaults always applied; nothing changed; stay silent.
  const root = scratch('dna-198-norules-')
  seedCss(root)
  fs.writeFileSync(path.join(root, 'ds-lint.config.json'), JSON.stringify({ includePaths: ['src'] }))
  fs.writeFileSync(path.join(root, '.dna/state.json'), JSON.stringify({ severities: { 'color-family-allowlist': 'error' } }))
  const { res, out } = await upgradeRun(root)
  expect(!res.rulesUpgradeNotice && !out.includes('are active that your config does not mention'), 'a config with no `rules` key gets no notice')
  fs.rmSync(root, { recursive: true, force: true })
}

{
  // A typo'd rule name surfaces in both `dna check` and `dna doctor`.
  const root = scratch('dna-198-typo-')
  seedCss(root)
  fs.writeFileSync(path.join(root, 'ds-lint.config.json'), JSON.stringify({ includePaths: ['src'], rules: { 'ghost-token': { severity: 'off' } } }))
  const { res, out } = await upgradeRun(root)
  expect(res.ruleWarnings?.some((w) => w.includes('ghost-token')), 'a typo\'d rule name is on the check result')
  expect(out.includes("config rule 'ghost-token' matches no known rule"), 'a typo\'d rule name is printed by dna check')
  const doc = formatDoctor(await runDoctor({ root }))
  expect(doc.includes('⚠ rules:') && doc.includes('ghost-token'), 'dna doctor warns about the typo\'d rule name')
  fs.rmSync(root, { recursive: true, force: true })
}

{
  // Round 2, D1 (repro 1) — a typo'd key must not be counted or listed as a rule. The
  // default table has 10 rules; a config listing color-family-allowlist plus a typo leaves
  // 10 real rules, 3 off (prefer-token, prefer-semantic, typography-role), 7 active.
  const root = scratch('dna-198-d1-typo-')
  seedCss(root)
  fs.writeFileSync(path.join(root, 'ds-lint.config.json'), JSON.stringify({
    includePaths: ['src'],
    rules: { 'color-family-allowlist': { severity: 'error', allowedFamilies: ['green'] }, 'ghost-toknes': { severity: 'off' } },
  }))
  const line = formatDoctor(await runDoctor({ root })).split('\n').find((l) => l.includes(' rules:'))
  console.log(`    [D1 repro 1] ${line}`)
  expect(line.includes('7 of 10 rule(s) active'), 'D1: an unknown key is not counted as a rule')
  expect(line.includes('3 off'), 'D1: an unknown key is not counted as off')
  expect(!/3 off — [^.]*ghost-toknes/.test(line), 'D1: an unknown key never appears in the off-list')
  expect(line.includes('ghost-toknes (matches no known rule)'), 'D1: the unknown key appears only in the warn sentence')
  fs.rmSync(root, { recursive: true, force: true })
}

{
  // Round 2, D1 (repro 2) — `ds-lint-ignore-syntax` is emitted at warn on every run and is
  // not rule-gated at all, so reporting it as "off" was false, not merely miscounted.
  const root = scratch('dna-198-d1-nonconfigurable-')
  seedCss(root)
  fs.writeFileSync(path.join(root, 'ds-lint.config.json'), JSON.stringify({
    includePaths: ['src'], rules: { 'ds-lint-ignore-syntax': { severity: 'off' } },
  }))
  const line = formatDoctor(await runDoctor({ root })).split('\n').find((l) => l.includes(' rules:'))
  console.log(`    [D1 repro 2] ${line}`)
  expect(line.includes('7 of 10 rule(s) active') && line.includes('3 off'), 'D1: a non-configurable key is not counted as a rule')
  expect(!/off — [^.]*ds-lint-ignore-syntax/.test(line), 'D1: ds-lint-ignore-syntax is never listed as off')
  expect(line.includes('not configurable — always reported at warn, never rule-gated'), 'D1: ds-lint-ignore-syntax is described as always-on')
  fs.rmSync(root, { recursive: true, force: true })
}

{
  // Round 2, D2 end-to-end — the malformed entry reaches both surfaces.
  const root = scratch('dna-198-d2-')
  seedCss(root)
  fs.writeFileSync(path.join(root, 'ds-lint.config.json'), JSON.stringify({ includePaths: ['src'], rules: { 'ghost-tokens': 3 } }))
  const { res, out } = await upgradeRun(root)
  expect(res.ruleWarnings?.some((w) => w.includes("rule entry for 'ghost-tokens' is not an object")), 'D2: the malformed entry is on the dna check result')
  expect(out.includes("rule entry for 'ghost-tokens' is not an object"), 'D2: dna check prints the malformed entry')
  const line = formatDoctor(await runDoctor({ root })).split('\n').find((l) => l.includes(' rules:'))
  expect(line.startsWith('  ⚠') && line.includes('ghost-tokens (entry is not an object'), 'D2: dna doctor warns about the malformed entry')
  expect(line.includes('ghost-tokens (malformed config entry)'), 'D2: the off-list credits the malformation, not a config decision')
  fs.rmSync(root, { recursive: true, force: true })
}

// ── Round 3, D5 — the notice must never invent a history the project never had. ────────
const ONE_RULE_CONFIG = JSON.stringify({
  includePaths: ['src'], rules: { 'color-family-allowlist': { severity: 'error', allowedFamilies: ['green'] } },
})
const OLD_LEDGER_LINE = JSON.stringify({ ts: '2026-01-01T00:00:00.000Z', type: 'severity', rule: 'color-family-allowlist', scope: 'error', reason: 'gating' }) + '\n'
const ledgerEntries = (root) => readJsonlTolerant(path.join(root, '.dna/decisions.jsonl')).entries
const markers = (root) => ledgerEntries(root).filter((d) => d.type === RULES_MERGE_MARKER_TYPE)
const wipeState = (root) => fs.rmSync(path.join(root, '.dna/state.json'), { force: true })
/** What the marker is expected to record (round 4, D7): every DEFAULT rule currently running
 *  for this project, sorted — not the `activated` subset. */
const runningDefaults = (root) => {
  const rules = loadConfig(root).rules
  return Object.keys(DEFAULT_CONFIG.rules).filter((r) => (rules[r]?.severity ?? 'off') !== 'off').sort()
}
const findings = (res) => [...res.errors, ...res.warnings].map((v) => `${v.rule}|${v.file}|${v.line}|${v.value}`).sort().join('\n')

{
  // (1) The D5 repro itself: a project CREATED on this build. It never lived under replace
  // semantics, so it must stay silent — on run 1, AND on a later machine with no state.json.
  const root = scratch('dna-198-d5-born-new-')
  seedCss(root)
  fs.writeFileSync(path.join(root, 'ds-lint.config.json'), ONE_RULE_CONFIG)
  const first = await upgradeRun(root)
  expect(!first.res.rulesUpgradeNotice, 'D5: a project born on this build is silent on run 1')
  expect(markers(root).length === 1, 'D5: …and records the marker on that silent run')
  wipeState(root)
  const second = await upgradeRun(root)
  expect(!second.res.rulesUpgradeNotice, 'D5: …so a teammate/CI checkout with no state.json is still silent — no invented history')
  expect(markers(root).length === 1, 'D5: the marker is not duplicated on the second run')
  fs.rmSync(root, { recursive: true, force: true })
}

{
  // (2) A project that genuinely ran under the OLD semantics (ledger present, no marker):
  // notice once, marker written, and silent afterwards even with state.json wiped.
  const root = scratch('dna-198-d5-genuine-')
  seedCss(root)
  fs.writeFileSync(path.join(root, 'ds-lint.config.json'), ONE_RULE_CONFIG)
  fs.writeFileSync(path.join(root, '.dna/decisions.jsonl'), OLD_LEDGER_LINE)
  expect(!fs.existsSync(path.join(root, '.dna/state.json')), 'D5: the fixture has no state.json, as a fresh clone would not')
  const first = await upgradeRun(root)
  expect(!!first.res.rulesUpgradeNotice, 'D5: a project that really ran before gets the notice')
  const m = markers(root)
  const running = runningDefaults(root)
  expect(m.length === 1 && m[0].scope === running.join(','), 'D5/D7: the marker names every RUNNING default rule, not just the announced subset')
  wipeState(root)
  const second = await upgradeRun(root)
  expect(!second.res.rulesUpgradeNotice, 'D5: the committed marker silences it for every other machine')
  fs.rmSync(root, { recursive: true, force: true })
}

{
  // (3) Neither file, and a config whose merge activates nothing: still records the marker,
  // as `none`, so "seen under the new semantics" is on record either way.
  const root = scratch('dna-198-d5-none-')
  seedCss(root)
  fs.writeFileSync(path.join(root, 'ds-lint.config.json'), JSON.stringify({ includePaths: ['src'], rules: DEFAULT_CONFIG.rules }))
  const { res } = await upgradeRun(root)
  expect(!res.rulesUpgradeNotice, 'D5: a config listing every rule stays silent')
  expect(markers(root).length === 1 && markers(root)[0].scope === runningDefaults(root).join(','), 'D5/D7: …and records every running default rule')
  fs.rmSync(root, { recursive: true, force: true })
}

{
  // `none` is reserved for the genuine case: no default rule runs at all.
  const root = scratch('dna-198-d7-none-')
  seedCss(root)
  const allOff = Object.fromEntries(Object.keys(DEFAULT_CONFIG.rules).map((r) => [r, { severity: 'off' }]))
  fs.writeFileSync(path.join(root, 'ds-lint.config.json'), JSON.stringify({ includePaths: ['src'], rules: allOff }))
  const { res } = await upgradeRun(root)
  expect(!res.rulesUpgradeNotice, 'D7: a config turning every rule off stays silent')
  expect(markers(root).length === 1 && markers(root)[0].scope === 'none', 'D7: `none` only when no default rule runs at all')
  fs.rmSync(root, { recursive: true, force: true })
}

{
  // (4) Tracking is PER RULE, not one-shot: a marker covering a subset must not swallow a
  // rule it never named — the shape a future release adding a new default takes.
  const root = scratch('dna-198-d5-subset-')
  seedCss(root)
  fs.writeFileSync(path.join(root, 'ds-lint.config.json'), ONE_RULE_CONFIG)
  const activated = loadConfig(root).rulesMerge.activated
  const covered = activated.slice(0, activated.length - 1)
  const uncovered = activated[activated.length - 1]
  fs.writeFileSync(path.join(root, '.dna/decisions.jsonl'), OLD_LEDGER_LINE
    + JSON.stringify({ ts: '2026-01-02T00:00:00.000Z', type: RULES_MERGE_MARKER_TYPE, scope: covered.sort().join(','), reason: 'earlier release' }) + '\n')
  const { res } = await upgradeRun(root)
  expect(!!res.rulesUpgradeNotice, 'D5: a rule an older marker never named is still announced')
  expect(res.rulesUpgradeNotice.includes(`     ${uncovered} · `), `D5: …and it is exactly ${uncovered}`)
  for (const r of covered) expect(!res.rulesUpgradeNotice.includes(`     ${r} · `), `D5: an already-announced rule (${r}) is not repeated`)
  fs.rmSync(root, { recursive: true, force: true })
}

{
  // (5) Every ledger consumer tolerates the new line type: no "malformed" warning, the
  // trust-decision count does not drift, and the dead-path scan ignores it.
  const root = scratch('dna-198-d5-consumers-')
  seedCss(root)
  fs.writeFileSync(path.join(root, 'ds-lint.config.json'), ONE_RULE_CONFIG)
  fs.writeFileSync(path.join(root, '.dna/decisions.jsonl'), OLD_LEDGER_LINE)
  const first = await upgradeRun(root)
  const decisionCount = ledgerEntries(root).filter((d) => d.type !== RULES_MERGE_MARKER_TYPE).length
  expect(!first.res.malformedLedgerLines, 'D5: the marker line is never reported as malformed')
  expect(first.out.includes(`${decisionCount - 1} new trust-decision(s)`), 'D5: the marker does not inflate the new-trust-decision count')
  expect(!first.out.includes('decision(s) with NO reason'), 'D5: the marker never lands in the undocumented-reason bucket')
  const second = await upgradeRun(root)
  expect(!second.res.malformedLedgerLines && !second.res.deadLedgerPathsWarning, 'D5: a later run reads the marker back without complaint')
  expect(markers(root).length === 1, 'D5: and never re-appends it')
  fs.rmSync(root, { recursive: true, force: true })
}

// ── Round 4, D7 — three ordinary config edits that must stay silent, because nothing
// about which rules run actually changed. ─────────────────────────────────────────────
{
  // Path 1: a project checked for months with NO `rules` key later adds one, to set
  // allowedFamilies. The other rules were running the whole time.
  const root = scratch('dna-198-d7-path1-')
  seedCss(root)
  fs.writeFileSync(path.join(root, 'ds-lint.config.json'), JSON.stringify({ includePaths: ['src'] }))
  const before = await upgradeRun(root)
  expect(markers(root).length === 1 && markers(root)[0].scope === runningDefaults(root).join(','), 'D7 path 1: a run with NO `rules` key still records the marker')
  fs.writeFileSync(path.join(root, 'ds-lint.config.json'), ONE_RULE_CONFIG)
  const after = await upgradeRun(root)
  expect(!after.res.rulesUpgradeNotice, 'D7 path 1: adding a `rules` key announces nothing — those rules were already running')
  expect(findings(after.res) === findings(before.res), 'D7 path 1: …and the findings are identical across the edit')
  fs.rmSync(root, { recursive: true, force: true })
}

{
  // Path 2: a config listing the COMPLETE default table is trimmed to one rule. Again
  // nothing changes about what runs.
  const root = scratch('dna-198-d7-path2-')
  seedCss(root)
  fs.writeFileSync(path.join(root, 'ds-lint.config.json'), JSON.stringify({ includePaths: ['src'], rules: DEFAULT_CONFIG.rules }))
  const before = await upgradeRun(root)
  fs.writeFileSync(path.join(root, 'ds-lint.config.json'), ONE_RULE_CONFIG)
  const after = await upgradeRun(root)
  expect(!after.res.rulesUpgradeNotice, 'D7 path 2: trimming a complete-table config announces nothing')
  expect(findings(after.res) === findings(before.res), 'D7 path 2: …and the findings are identical across the edit')
  fs.rmSync(root, { recursive: true, force: true })
}

{
  // Path 3: a default rule that did not exist in the covered set — the shape a future
  // release takes. It IS announced (alone), and the wording must not claim it used to be
  // switched off in 0.2.17, because it never existed then.
  const root = scratch('dna-198-d7-path3-')
  seedCss(root)
  fs.writeFileSync(path.join(root, 'ds-lint.config.json'), ONE_RULE_CONFIG)
  const running = runningDefaults(root)
  const activated = loadConfig(root).rulesMerge.activated
  const theNewOne = activated[activated.length - 1]
  const covered = running.filter((r) => r !== theNewOne)
  fs.writeFileSync(path.join(root, '.dna/decisions.jsonl'), OLD_LEDGER_LINE
    + JSON.stringify({ ts: '2026-01-02T00:00:00.000Z', type: RULES_MERGE_MARKER_TYPE, scope: covered.join(','), reason: 'previous release' }) + '\n')
  const { res } = await upgradeRun(root)
  expect(!!res.rulesUpgradeNotice, 'D7 path 3: a default no marker covers is announced')
  expect(res.rulesUpgradeNotice.includes(`     ${theNewOne} · `), `D7 path 3: …and it is exactly ${theNewOne}`)
  for (const r of covered) expect(!res.rulesUpgradeNotice.includes(`     ${r} · `), `D7 path 3: an already-covered rule (${r}) is not repeated`)
  expect(res.rulesUpgradeNotice.startsWith('⚠ 1 built-in default rule(s) are active that your config does not mention'), 'D7 path 3: the headline is factual, not a history claim')
  expect(res.rulesUpgradeNotice.includes('If you upgraded from 0.2.17 or earlier'), 'D7 path 3: the 0.2.17 cause is conditional, so a genuinely new rule is not mis-described')
  fs.rmSync(root, { recursive: true, force: true })
}

{
  // `dna start`'s starter config must still yield the same effective severities.
  // A genuinely fresh project — `dna start` writes both the identity and the starter config.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dna-198-starter-'))
  fs.mkdirSync(path.join(root, 'src'), { recursive: true })
  seedCss(root)
  const BIN = path.join(__dirname, '../bin/dna.mjs')
  execFileSync('node', [BIN, 'start', '--yes'], { cwd: root, encoding: 'utf8' })
  const cfgPath = path.join(root, 'ds-lint.config.json')
  expect(fs.existsSync(cfgPath), 'dna start wrote a starter config')
  const written = JSON.parse(fs.readFileSync(cfgPath, 'utf8'))
  const effective = loadConfig(root).rules
  // (#284 — a rule gated on an identity block is in the table only once the identity has
  // that block; this project's identity has no `fonts`.)
  // (#368 — and a rule gated on a Tailwind setup is in it only for a project that has one.)
  const same = Object.keys(DEFAULT_CONFIG.rules).filter((r) => !(r in IDENTITY_GATED_RULES) && !(r in PROJECT_GATED_RULES)).every((r) => effective[r].severity === DEFAULT_CONFIG.rules[r].severity)
  expect(same, 'the trimmed starter config yields exactly the default severities')
  expect(Object.keys(IDENTITY_GATED_RULES).every((r) => !(r in effective)), 'a rule gated on an identity block this identity lacks is not in the table')
  expect(Object.keys(PROJECT_GATED_RULES).every((r) => !(r in effective)), 'a rule gated on a Tailwind setup this project lacks is not in the table')
  expect(Object.keys(written.rules).length < Object.keys(DEFAULT_CONFIG.rules).length, 'the starter config no longer freezes the whole default table')
  fs.rmSync(root, { recursive: true, force: true })
}

// ── Issue #213 — a typo'd rule name must never reach the SEVERITY ledger. #198 already
// keeps `ruleWarnings`/`dna doctor` from treating an unknown key as a rule (D1 above), but
// the severity bookkeeping (decisions.jsonl AND state.json.severities) used to iterate
// every key of `cfg.rules` — which still carries `rulesMerge.unknown`/`.malformed` keys
// verbatim so nothing the human wrote disappears from `cfg.rules` itself (see mergeRules).
// That wrote `{"type":"severity","rule":"ghost-toknes","scope":"off","reason":null}` to the
// ledger on first run, tripping the "decision(s) with NO reason" warning for a name that
// will never match a real rule again. Fix: severity bookkeeping iterates ONLY
// `DEFAULT_CONFIG.rules` keys; `ruleWarnings` remains the sole report of the typo. ─────────
{
  const root = scratch('dna-213-typo-severity-')
  seedCss(root)
  fs.writeFileSync(path.join(root, 'ds-lint.config.json'), JSON.stringify({
    includePaths: ['src'], rules: { 'ghost-toknes': { severity: 'off' } },
  }))
  const { res, out } = await upgradeRun(root)
  expect(res.ruleWarnings?.some((w) => w.includes('ghost-toknes')), '#213: the typo is still named by ruleWarnings')
  expect(out.includes("config rule 'ghost-toknes' matches no known rule"), '#213: …and still printed by dna check')
  const decisionLines = ledgerEntries(root)
  expect(!decisionLines.some((d) => d.rule === 'ghost-toknes'), '#213: the ledger contains no decision naming the typo\'d rule')
  expect(!out.includes('decision(s) with NO reason'), '#213: no "NO reason" warning is caused by the typo (it never became a decision)')
  const state = JSON.parse(fs.readFileSync(path.join(root, '.dna/state.json'), 'utf8'))
  expect(!Object.prototype.hasOwnProperty.call(state.severities || {}, 'ghost-toknes'), '#213: state.json.severities does not carry the typo\'d rule')
  expect(Object.keys(state.severities || {}).every((r) => Object.prototype.hasOwnProperty.call(DEFAULT_CONFIG.rules, r)), '#213: every key in state.json.severities is a real default rule')
  fs.rmSync(root, { recursive: true, force: true })
}

{
  // A KNOWN rule with a MALFORMED (non-object) entry is unaffected by the #213 fix — it is
  // still a real rule name, present in `cfg.rules` before and after — so it still reaches
  // the severity ledger, recorded at the severity the malformed entry reads as ('off': no
  // `.severity` on a bare string). What #213 changes is ONLY that an unrecognized key
  // (`unknown`) is excluded; a `malformed` entry on a real rule is untouched.
  const root = scratch('dna-213-malformed-severity-')
  seedCss(root)
  fs.writeFileSync(path.join(root, 'ds-lint.config.json'), JSON.stringify({ includePaths: ['src'], rules: { 'ghost-tokens': 3 } }))
  const { res } = await upgradeRun(root)
  expect(res.ruleWarnings?.some((w) => w.includes("rule entry for 'ghost-tokens' is not an object")), '#213: the malformed entry is still named by ruleWarnings')
  const state = JSON.parse(fs.readFileSync(path.join(root, '.dna/state.json'), 'utf8'))
  expect(state.severities['ghost-tokens'] === 'off', '#213: a KNOWN rule with a malformed entry still reaches state.json.severities, reading as off')
  fs.rmSync(root, { recursive: true, force: true })
}

// ── #472 — the ledger reason names the version that added the rule ─────────────────
{
  const L = LEGACY_SEVERITY_REASONS
  expect(D['builtin-type-size'].severityReason.startsWith('new in 0.2.18 — ') && D['unknown-utility'].severityReason.startsWith('new in 0.2.27 — ') && D['contradicting-utilities'].severityReason.startsWith('new in 0.2.27 — '), '#472: the three reasons name the version that added the rule (0.2.18, 0.2.27, 0.2.27)')
  expect(Object.keys(D).every((r) => !/new in 0\.2\.x/.test(D[r].severityReason ?? '')), '#472: no built-in reason says "new in 0.2.x"')
  expect(Object.entries(L).every(([r, old]) => old.replace('new in 0.2.x', '') === D[r].severityReason.replace(/^new in \S+/, '')), '#472: each legacy reason is the current one with "0.2.x" for the version')

  // 1. planLedgerReasonUpdates: only the legacy reason of a severity line changes, every other byte is kept
  const root = scratch('dna-472-ledger-')
  const ledger = path.join(root, '.dna/decisions.jsonl')
  const lines = [
    `﻿${JSON.stringify({ ts: '2026-10-01T00:00:00.000Z', type: 'severity', rule: 'builtin-type-size', scope: 'warn', reason: L['builtin-type-size'] })}`,
    JSON.stringify({ ts: '2026-10-02T00:00:00.000Z', type: 'severity', rule: 'unknown-utility', scope: 'warn', reason: 'our own words' }),
    JSON.stringify({ ts: '2026-10-03T00:00:00.000Z', type: 'severity-change', rule: 'contradicting-utilities', scope: 'warn→error', reason: L['contradicting-utilities'] }),
    '<<<<<<< HEAD',
    JSON.stringify({ ts: '2026-10-04T00:00:00.000Z', type: 'ignore', rule: 'builtin-type-size', scope: 'a.tsx', reason: L['builtin-type-size'] }),
    JSON.stringify({ ts: '2026-10-05T00:00:00.000Z', type: 'severity', rule: 'unknown-utility', scope: 'warn', reason: L['unknown-utility'] }),
  ]
  const before = lines.join('\r\n') + '\r\n'
  fs.writeFileSync(ledger, before)
  const plan = planLedgerReasonUpdates(ledger)
  const expected = before
    .replace(JSON.stringify(L['builtin-type-size']), JSON.stringify(D['builtin-type-size'].severityReason)) // the first: the severity line, not the ignore
    .replace(JSON.stringify(L['contradicting-utilities']), JSON.stringify(D['contradicting-utilities'].severityReason))
    .replace(JSON.stringify(L['unknown-utility']), JSON.stringify(D['unknown-utility'].severityReason))
  expect(plan?.after === expected, '#472: the legacy reason is replaced where it stands; BOM, CRLF, the ts, a hand reason, a conflict marker and an ignore line are kept byte for byte')
  expect(JSON.stringify(plan?.updated) === JSON.stringify([{ line: 1, rule: 'builtin-type-size' }, { line: 3, rule: 'contradicting-utilities' }, { line: 6, rule: 'unknown-utility' }]), `#472: the lines updated are named (got ${JSON.stringify(plan?.updated)})`)
  expect(plan.after.split('\n').length === before.split('\n').length, '#472: no line is added or removed')
  fs.writeFileSync(ledger, plan.after)
  expect(planLedgerReasonUpdates(ledger) === null, '#472: a second plan finds nothing (fixed point)')
  fs.rmSync(root, { recursive: true, force: true })
}
{
  // 2. dna check (no state.json, so a first run): a legacy line is the same decision — no second line
  const root = scratch('dna-472-check-')
  seedCss(root)
  const ledger = path.join(root, '.dna/decisions.jsonl')
  const legacy = JSON.stringify({ ts: '2026-10-01T00:00:00.000Z', type: 'severity', rule: 'builtin-type-size', scope: 'warn', reason: LEGACY_SEVERITY_REASONS['builtin-type-size'] })
  fs.writeFileSync(ledger, legacy + '\n')
  const { out } = await upgradeRun(root)
  const after = fs.readFileSync(ledger, 'utf8')
  const bts = readJsonlTolerant(ledger).entries.filter((d) => d.type === 'severity' && d.rule === 'builtin-type-size')
  expect(bts.length === 1 && after.startsWith(legacy + '\n'), `#472: dna check appends no second builtin-type-size severity line over a legacy one (got ${bts.length})`)
  expect(!/⚠[^\n]*(decisions\.jsonl|ledger|hand)/.test(out), '#472: ...and says nothing about the ledger')
  fs.rmSync(root, { recursive: true, force: true })
}
{
  // 3. dna start --force rewrites it in place once, and names it under the diff; the next --force is a fixed point
  const root = scratch('dna-472-start-')
  seedCss(root)
  await quietStart(() => runStart({ root, force: true }))
  const ledger = path.join(root, '.dna/decisions.jsonl')
  const legacy = { ts: '2026-10-01T00:00:00.000Z', type: 'severity', rule: 'unknown-utility', scope: 'warn', reason: LEGACY_SEVERITY_REASONS['unknown-utility'] }
  const other = JSON.stringify({ ts: '2026-10-02T00:00:00.000Z', type: 'allow', rule: 'ghost-tokens', scope: '--x', reason: 'kept' })
  fs.writeFileSync(ledger, `${JSON.stringify(legacy)}\n${other}\n`)
  const first = await quietStart(() => runStart({ root, force: true }))
  const text = fs.readFileSync(ledger, 'utf8')
  expect(text === `${JSON.stringify({ ...legacy, reason: D['unknown-utility'].severityReason })}\n${other}\n`, '#472: --force updates the reason in place: same lines, same ts, nothing added')
  expect(/ledger reason updated — \.dna\/decisions\.jsonl: the severity line of unknown-utility \(line 1\) said "new in 0\.2\.x"; it now names the version that added the rule \(new in 0\.2\.27\)/.test(first.out), `#472: ...and the --force output names it (got ${JSON.stringify(first.out.split('\n').filter((l) => /ledger/.test(l)))})`)
  expect(!/⚠[^\n]*(ledger|hand fix)/.test(first.out), '#472: ...with no ⚠')
  const second = await quietStart(() => runStart({ root, force: true }))
  expect(fs.readFileSync(ledger, 'utf8') === text && !/ledger reason/.test(second.out), '#472: the second --force changes nothing and says nothing about the ledger')
  fs.rmSync(root, { recursive: true, force: true })
}

{
  // 4. a line dna did not write itself: only the reason value changes; a reason spelled with
  //    escapes is not rewritten at all, and is named
  const root = scratch('dna-472-hand-')
  const ledger = path.join(root, '.dna/decisions.jsonl')
  const L = LEGACY_SEVERITY_REASONS
  const spaced = `{ "ts" : "2026-10-01T00:00:00.000Z",  "type": "severity", "rule":"unknown-utility" , "scope": "warn", "reason" :  ${JSON.stringify(L['unknown-utility'])} }`
  const escaped = `{"ts":"2026-10-02T00:00:00.000Z","type":"severity","rule":"contradicting-utilities","scope":"warn","reason":${JSON.stringify(L['contradicting-utilities']).replace('—', '\\u2014')}}`
  const before = `${spaced}\n${escaped}\n`
  fs.writeFileSync(ledger, before)
  const plan = planLedgerReasonUpdates(ledger)
  expect(plan.after === before.replace(JSON.stringify(L['unknown-utility']), JSON.stringify(D['unknown-utility'].severityReason)), '#472: a hand-spaced line: only the reason value changes, every other byte (spaces, order) is kept')
  expect(JSON.stringify(plan.updated) === '[{"line":1,"rule":"unknown-utility"}]' && JSON.stringify(plan.refused) === '[{"line":2,"rule":"contradicting-utilities"}]', `#472: a reason written with an escape is refused, not rewritten (got ${JSON.stringify(plan)})`)
  expect(plan.after.split('\n')[1] === escaped, '#472: ...and that line is kept byte for byte')
  const lines = ledgerReasonLines({ ledgerReasons: { ...plan, label: '.dna/decisions.jsonl' } })
  expect(lines.length === 2 && /^ {2}ledger reason updated — /.test(lines[0]) && /^ {2}⚠ ledger reason not updated — \.dna\/decisions\.jsonl line 2 \(contradicting-utilities\): .*write "new in 0\.2\.27" for contradicting-utilities in place of "new in 0\.2\.x"/.test(lines[1]), `#472: the refused line is named, with the text to write (got ${JSON.stringify(lines)})`)
  fs.rmSync(root, { recursive: true, force: true })
}
{
  // 5. the ledger changed between dna's read and its write: refused, named, the file as it is
  const root = scratch('dna-472-race-')
  seedCss(root)
  const ledger = path.join(root, '.dna/decisions.jsonl')
  fs.writeFileSync(ledger, JSON.stringify({ ts: '2026-10-01T00:00:00.000Z', type: 'severity', rule: 'unknown-utility', scope: 'warn', reason: LEGACY_SEVERITY_REASONS['unknown-utility'] }) + '\n')
  const draft = await quietStart(() => computeIdentity({ root, force: true }))
  const edited = fs.readFileSync(ledger, 'utf8') + JSON.stringify({ ts: '2026-10-02T00:00:00.000Z', type: 'allow', rule: 'ghost-tokens', scope: '--y', reason: 'a teammate' }) + '\n'
  fs.writeFileSync(ledger, edited)
  writeLedgerReasons(root, draft.ret)
  const lines = ledgerReasonLines(draft.ret)
  expect(fs.readFileSync(ledger, 'utf8') === edited, '#472: a ledger changed since dna read it is not written')
  expect(lines.length === 1 && /^ {2}⚠ ledger reason not updated — \.dna\/decisions\.jsonl changed on disk after dna read it, so it was not written; re-run `dna start --force`/.test(lines[0]), `#472: ...and that is named with ⚠ (got ${JSON.stringify(lines)})`)
  fs.rmSync(root, { recursive: true, force: true })
}
{
  // 6. a first `dna start` (no identity) over an existing ledger names the update too
  const root = scratch('dna-472-first-')
  seedCss(root)
  fs.rmSync(path.join(root, '.dna/identity.yaml'))
  const ledger = path.join(root, '.dna/decisions.jsonl')
  const legacy = { ts: '2026-10-01T00:00:00.000Z', type: 'severity', rule: 'builtin-type-size', scope: 'warn', reason: LEGACY_SEVERITY_REASONS['builtin-type-size'] }
  fs.writeFileSync(ledger, JSON.stringify(legacy) + '\n')
  const { out } = await quietStart(() => runStart({ root }))
  expect(fs.readFileSync(ledger, 'utf8') === JSON.stringify({ ...legacy, reason: D['builtin-type-size'].severityReason }) + '\n', '#472: a first dna start over an existing ledger updates the reason in place')
  expect(/identity created/.test(out) && /ledger reason updated — \.dna\/decisions\.jsonl: the severity line of builtin-type-size \(line 1\)/.test(out), `#472: ...and names it (got ${JSON.stringify(out.split('\n').filter((l) => /ledger|identity created/.test(l)))})`)
  fs.rmSync(root, { recursive: true, force: true })
}

console.log(failures ? `\n✗ ${failures} failure(s)` : '\n✓ all rules-merge assertions passed')
process.exit(failures ? 1 : 0)
