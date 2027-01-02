/**
 * Lint runner — framework-agnostic design-system guardrail.
 *   many resolvers → one normalized IR → generic rules.
 * Runs on ANY framework/styling system by editing the config only
 * (tokenSources glob · scale · resolvers). No framework/filename/grid assumptions in rules.
 *
 * Isolation: runs in a bare directory with no config file — built-in defaults apply and an
 * empty tree reports clean. Owns `<ledgerDir>/` (default `.dna/`) for logs + ledgers.
 *
 * Escape hatch: `// ds-lint-ignore-line <rule> — <reason>` (reason required), or
 * `// ds-lint-ignore-next-line <rule> — <reason>` for the line below. For several
 * related declarations sharing one reason, a block: `// ds-lint-ignore-start <rule>
 * — <reason>` … `// ds-lint-ignore-end` (unterminated/stray/nested markers are
 * reported, never silently absorbed — see `parseBlocks`).
 * Two logs: log.jsonl (violations, noisy) · decisions.jsonl (trust: severity changes /
 * ignores / hand-allows, each with a reason, deduped, append-only).
 */
import { gitTry, gitUnquote, DIFF_FLAGS } from './git.mjs'
import { isGitRepo, repoPlace, withRepoPlaceCache, shQuote } from './hook.mjs'
import fs from 'node:fs'
import path from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import { sourceResultsOf, splitGlob, DEFAULT_TOKEN_SOURCES, BUILT_IN_TOKEN_SOURCES, TOKEN_SOURCE_ENTRY_FIX, TOKEN_SOURCE_OUTSIDE_FIX, CASE_ONLY, unreadableTokenSource, buildModel, expandGlobs, STYLESHEET_RE, sanitizeValueForColorScan, describeDeclarations, themeConfigSkips, themeConfigLine, CONFIG_LOAD_ERROR, CONFIG_NOT_READ, THEME_SECTION_NOT_READ, tokenSourceFileSkips, tokenConflicts, tokenSourcePathspec, tokenSourcePathspecProblem, globMatches, TOKEN_CONFIG_RE, nfc } from './model.mjs'
import { resolverFor, unavailableResolverFor, parseStylesheet, walkStyleDecls, THEME_STEM, sizeLikeStem, readerOpts } from './resolvers.mjs'
// Issue #519 (ADR-0006 §1/§3) — a reader returns facts and never sees the model; bind attaches each
// to its entry in the system (the token model), and judge runs the rules over the bound facts.
import { bindRead } from './bind.mjs'
import { scanScope, inScanPaths, scanFiles, scopeProblems, caseMismatches, withLists, asList } from './scope.mjs'
import { SHOWN_VALUE, FINDING_KIND } from './rules.mjs'
import { ENGINES, engineProblem, currentEngine } from './engine.mjs' // #544
import { BOUND } from './fact.mjs' // #537
import { findingKey, factKey, usagePart, countKeys, USES, changeOf, fellBy, baseRevision, baseBlobs, blobTexts, unbornHead, stagedBlobs, newFindings, perFileBudget, netBudget, movedFindings, movedLine, renamedLine, rankOf, unpairedAdded, roseSummary, notComparedLine } from './count-rose.mjs' // #554, #555
import { judge, useLearnedSystem, NEAR_MISS, UNUSUAL, RAW_VALUE, ignoreNames } from './judge.mjs' // #519 — the one place a bound fact becomes findings; #540 — the learned verdict's system and rules
import { readNearMatch } from './near-match.mjs' // #367 — a `nearMatch` config value not used is named with the rule warnings
import { readClassAttributes, readClassHelpers, readVariantModules, unreadClassSummary } from './class-names.mjs' // #473 — a `classHelpers` value not used is named with the rule warnings; the unread class expressions
import { unreviewedValues, unreviewedSummary } from './backlog.mjs'
import { readIdentity, parseIdentityText, describeDuplicateKey, describeUnreadValue, unreadIdentityText, entryPx } from './identity.mjs'
import { hasAgentBlock } from './agent-instructions.mjs'
import { insideRoot, locationText, walkLinks, MAX_LINK_HOPS } from './inside-root.mjs'
import { dnaStateIssue, ledgerLinkProblem, ledgerKindProblem, usageLinkProblem, usageKindProblem, DNA_STATE_FIX, LEDGER_LINK_FIX } from './dna-state.mjs'
import { isCustomPropDecl, varRefNames } from './custom-props.mjs'
import { stripCssComments } from './color-forms.mjs'
import { parseJsonText, describeJsonError, stripBom } from './json-text.mjs'
import { writeFileAtomic } from './atomic-write.mjs'
import { writeTarget, openForWrite, makeDirFor, userLedgerDir, userLedgerProblem, USER_LEDGER_FIX, USER_LEDGER_FLAG, USER_LEDGER_ENV, UnsafeWriteError } from './safe-write.mjs' // #653
import { createLearner, smallRepoLine, readLearnConfig } from './learn.mjs' // #538, #539
import { generatedMatcher, generatedLine, generatedMarker, bundledKind, bundledLine, readBundledConfig, bundledBaseMatcher, bundledJudgedLine } from './generated.mjs' // #640, #694
import { renderTargetMatcher, renderTargetsLine } from './render-targets.mjs' // #639
import { sourcePathRefusal, modeRefusal, outsideRenames, renameHunks, movedInLine, shownName } from './moved-in.mjs' // #642
import { BLOCK_POLICY, NOT_CONFIDENT, PRESENT_AT_BASE, FREQUENT, FREQUENT_USE, OPTICAL_NUDGE, SELF_CANCELING, markSelfCanceling, readBlockPolicy, blockNote, blockPolicyLine, valueKeyOf, valueKeys } from './block-policy.mjs' // #658, #643, #4
import { baseDeclarations, combineVerdicts, declaredInChangeLine, declarationsToReport, changeAdded, keysAsData, IN_CHANGE, AGAINST_BASE } from './declared-in-change.mjs' // #618
import { testFileKind, testFilesLine, readTestFilesConfig } from './test-files.mjs' // #641
import { findVendored, vendoredMatcher, isLibraryFinding, vendoredLine, unresolvedLine, readVendoredConfig } from './vendored.mjs' // #589
import { learnedSystem, learnedLines, learnedSummary, learnConfigProblems } from './system-declared.mjs' // #539
import { tsThemeLines, tsThemesResult } from './source-ts-theme.mjs' // #570
import { styleVariableLines, styleVariablesResult } from './source-style-vars.mjs' // #599
import { THEME_DEFINITION, THEME_CALL_DEFINITION } from './ts-theme.mjs' // #570, #694
import { ROOT_DEFINITION, THEME_STYLESHEET, isThemeStylesheet } from './reader-stylesheet.mjs' // #694
import { writeUsage, USAGE_PATH } from './usage-file.mjs' // #538
import { usageRecordCheck } from './usage-record.mjs' // #723
import { fontStackProps, fontPropItem, unreadPrimaryEntry } from './fonts.mjs'
import { dnaLog, capEcho } from './output.mjs'

/** The printed value of a finding (#704): the VALUE cut at 80 characters, the notes appended to
 *  it (`allowedOnlyNote`, "moved in from <path>", theme file names) kept whole so a printed
 *  command still pastes. The notes start at the value's end, or at the first ` (` when the shown
 *  value is an escaped form of it (#322). */
const shownEcho = (v) => {
  const shown = v[SHOWN_VALUE]
  if (shown == null) return capEcho(v.value)
  const value = String(v.value)
  const at = shown.startsWith(value) ? value.length : shown.indexOf(' (')
  return at < 0 ? capEcho(shown) : capEcho(shown.slice(0, at)) + shown.slice(at)
}
import { STYLE_EXTENSIONS } from './unscanned.mjs'
import { readProjectText, readRegularText, withReadGuard, unsafeFilesRead, projectName, unsafeFilesLine, fileKindProblem, kindFix, UnsafeFileError, escapeName, OUTSIDE_REPO_FIX, leadsOutside } from './safe-read.mjs' // #613
// #500 — the extensions that can hold styles (core/unscanned.mjs): a changed file of one of these
// that no resolver reads is a file dna was meant to read, never "nothing changed"
const STYLE_BEARING_EXTS = new Set(Object.values(STYLE_EXTENSIONS).flat())
// #500 — the warning a diff run prints when the changed files dna is meant to read were none of
// them examined: each file, grouped by why (`[{ file, reason }]`, the coverage pass's reasons)
const NOT_CHECKED_WHY = { 'parse-error': 'parse error', 'resolver-unavailable': 'TypeScript unavailable', unreadable: 'unreadable', unsafe: 'not a regular file inside the repository, or too large' }
export function changedNotCheckedLine(files) {
  const groups = new Map()
  for (const { file, reason } of files) groups.set(reason, [...(groups.get(reason) ?? []), file])
  const parts = [...groups].map(([reason, list]) => {
    const why = reason === 'no-resolver' ? `no reader for ${[...new Set(list.map((f) => path.extname(f).toLowerCase() || '(no ext)'))].join('/')}` : (NOT_CHECKED_WHY[reason] ?? reason)
    return `${list.join(', ')} (${why})`
  })
  return `${files.length} changed file(s) not checked: ${parts.join(' · ')} — the exit code is unchanged`
}
import { activeTypescript, withProjectTypescript, typescriptInfo, logTypescriptNote } from './ts-capability.mjs'
import { withParseCache, cachedRead } from './parse-cache.mjs'
import { unreadSummary } from './dialects.mjs' // #587 — the unread styling, summed once for the headline, the closing line and --json
import { pinnedValues, pinnedValuesLine } from './pinned.mjs'
import { scopedEntries, projectWideIdentity, identityWith, entriesCovering, factHolds, allowedOnlyNote } from './allow-scope.mjs' // #692
import { withSourceOverlay } from './source-read.mjs' // #692: a scoped context's model reuses the run's source results
import { identityOutOfDate, identityOutOfDateLine, identityOutOfDateResult, outOfDateHold, withHeldNote, identityFreshness } from './identity-out-of-date.mjs' // #664, #723
import { UTILITY_RULES, UNKNOWN_UTILITY, CONTRADICTING_UTILITIES, hasTailwindSetup, runUtilityChecks, stylesheetClassNames, utilityNotRunLine, askTailwindClasses } from './utility-classes.mjs'
import { readClosedAxes, oldRulesTurnedOn, closedAxesLines, notHonouredDetail, CLOSED_LEVEL, maxLevel, ENGINE_NOT_RUN, CLOSED_NOT_READ, engineNotRunLine } from './closed-axes.mjs' // #721
import { FIX_ITEM, FIX_RULES, collectFixes, fixClasses, finishFixes, notThisColour, themeClassFor, stemUseProblem } from './fix.mjs'

export const DEFAULT_CONFIG = {
  includePaths: ['src'], // generic-ok: built-in default, fully overridden by any config file
  excludePaths: [],
  tokenSources: [...DEFAULT_TOKEN_SOURCES], // #431 — core/model.mjs; fully overridden by any config file
  scale: 4,
  resolvers: 'auto',
  rules: {
    'color-family-allowlist': { severity: 'error', allowedFamilies: [] },
    'arbitrary-values': { severity: 'error' },
    'ghost-tokens': { severity: 'warn', severityReason: 'audit-only, non-gating', allow: {} },
    // `exceptions` (#281): px values that are legal whatever the grid or scale says, in
    // every spacing position — hairlines and the half-step. `[]` restores strict
    // divisibility. The per-rule merge below keeps this default for a config that sets
    // only `severity` or `mode`.
    'off-grid-spacing': { severity: 'error', exceptions: [0, 1, 2] },
    'prefer-token': { severity: 'off', severityReason: 'opt-in style nudge — a literal that IS a palette value is legal; preferring var(--x) is an upgrade, not a violation' },
    'prefer-semantic': { severity: 'off', severityReason: 'opt-in, tiered systems only — direct primitive use bypasses the role layer; inert when no tiers are inferred' },
    // prefer-token-class (#123): a Tailwind/class-literal arbitrary value (bg-[#hex],
    // p-[10px], text-[15px]) whose value the identity has ALREADY accepted (palette,
    // spacingScale, type scale). Unlike `prefer-token` (opt-in, off by default — a CSS
    // literal that IS a palette value is legal as-is), a class-literal form should still
    // be visible by default: arbitrary Tailwind syntax bypassing the real utility/token
    // classes is worth flagging even when the underlying value is one you own. Warn, not
    // error — the base `arbitrary-values`/`color-family-allowlist` error is unchanged for
    // any value the identity does NOT carry.
    'prefer-token-class': { severity: 'warn', severityReason: 'the identity already accepts this value — swap the arbitrary class for the real token/scale class; downgraded from arbitrary-values/color-family-allowlist, not silenced' },
    // prefer-scale-step (#131): only ever active alongside off-grid-spacing's opt-in
    // `mode: "scale"` (inert otherwise — mirrors prefer-token-class's "warn by default,
    // but only speaks when its precondition is met" shape). A CSS-declaration spacing
    // value that IS on-grid but ISN'T a member of the reviewed/promoted scale array
    // downgrades from off-grid-spacing's hard error to this warning, naming the nearest
    // real step — the nudge toward consolidating onto a small set of real steps, distinct
    // from off-grid-spacing's unchanged hard error for genuinely off-grid values.
    // builtin-type-size (#164): a built-in Tailwind font-size utility (text-sm, text-lg,
    // …) in a project whose identity declares a type scale — the same bypass
    // `text-[14px]` already errors on, in the form no rule could see before. Warn, not
    // error, deliberately: this rule lights up existing consumers the moment they
    // upgrade, and a new rule must never start failing a commit hook that was green
    // yesterday. Configurable like any other rule (set it to `error` once you've cleaned
    // up), and it inherits `typography-role`'s `allowFiles` primitives allowlist.
    'builtin-type-size': { severity: 'warn', severityReason: 'new in 0.2.18 — a built-in Tailwind size utility bypasses a declared type scale; warn so an upgrade never starts failing an existing commit hook, raise to error once cleaned up' },
    'prefer-scale-step': { severity: 'warn', severityReason: 'on-grid but not a reviewed scale step — only speaks when off-grid-spacing\'s mode: "scale" is opted into; off-grid-spacing itself still errors on genuinely off-grid values' },
    // typography-role (#198): previously absent from this table entirely, which made it
    // undocumented and un-enumerable — the only way to discover it was to read rules.mjs.
    // It is listed here at `off` so `dna doctor`, the merge below, and the severity ledger
    // can all SEE it; a consumer who already sets it keeps their setting (per-rule merge).
    // Off is the honest default, not a hedge: the rule flags a type token used outside the
    // files that ARE the type primitives, and with an empty `allowFiles` allowlist that is
    // every file — meaningless noise until the project names its primitives.
    'typography-role': { severity: 'off', severityReason: 'needs `allowFiles` (the files that ARE your type primitives) to mean anything — with an empty allowlist every type-token use would flag; set allowFiles, then raise to warn/error to enforce role over value' },
    // font-family-allowlist (#284): a font usage whose primary family is not in the
    // identity's `fonts` block. Warn, not error: a rule gates only once it is proven free
    // of false positives on real projects (MAINTAINERS non-negotiable 1). It exists only
    // for a project whose identity HAS the block — see `IDENTITY_GATED_RULES`.
    'font-family-allowlist': { severity: 'warn', severityReason: 'new in 0.2.21 — a font family outside the identity\'s `fonts` block; warn until it is proven free of false positives on real projects, raise to error once your block is reviewed' },
    // unknown-utility / contradicting-utilities (#368, core/utility-classes.mjs): a class that is
    // a near miss of a real Tailwind class (`text-heding`), and two classes of one string that
    // set the same property (`p-2 p-4`). Warn, and only when sure (founder decision). Only for a
    // project with a Tailwind setup — see `PROJECT_GATED_RULES`.
    'unknown-utility': { severity: 'warn', severityReason: 'new in 0.2.27 — a class your Tailwind does not make, with a real class within an edit distance of 2; warn: it is only ever a likely typo' },
    'contradicting-utilities': { severity: 'warn', severityReason: 'new in 0.2.27 — two classes of one string, with the same variants, that set the same CSS property; only one of them applies' },
  },
}

/**
 * Issue #540 (ADR-0006 §3) — the rule table of the LEARNED engine. Its one verdict function
 * (core/judge.mjs) raises two rules for every axis:
 *   off-system-near-miss  a value within the near-miss distance of a declared or convention value
 *                         ("did you mean X") — error;
 *   unusual-value         a value neither declared nor a convention (a suspect) — warn, an error
 *                         only through the config.
 * and #694's `raw-value`, off by default since #697 (opt in with `"raw-value": "warn"`).
 * The old engine's value rules it replaces (`OLD_ENGINE_RULES`) are not in its table; the options
 * they carry are still read (`off-grid-spacing`'s exceptions/mode/scale, `color-family-allowlist`'s
 * allowedFamilies). #721 — one the config TURNS ON (a stated severity) closes the axes it judged
 * (core/closed-axes.mjs), and ghost-tokens turned on runs; a config that names one otherwise (set
 * off) is told so in one line (`notOnEngineWarnings`).
 * The old engine's table is DEFAULT_CONFIG.rules, unchanged.
 */
export const LEARNED_RULES = {
  [NEAR_MISS]: { severity: 'error', severityReason: 'learned engine — a value within the near-miss distance of a declared or convention value: probably meant that one' },
  [UNUSUAL]: { severity: 'warn', severityReason: 'learned engine — a value neither declared nor a convention of this project; warn, raise to error once the learned system is reviewed' },
  // #697 — off by default (blind grade #2: 14 of 20 sampled warnings were the repo's own conventions); opt in with "raw-value": "warn"
  [RAW_VALUE]: { severity: 'off', severityReason: 'learned engine — opt-in: a convention value that bypasses a declared token (a raw length in a CSS Module on an axis with a token scale, or a declared colour written raw with an alpha); off by default because most such values are the project\'s own conventions; set "raw-value": "warn" to enable' },
}
/** #540 — the old engine's rules the learned engine does not run, each with what replaces it. */
export const OLD_ENGINE_RULES = {
  'arbitrary-values': `the learned verdict judges the value (${NEAR_MISS}, ${UNUSUAL}); an arbitrary class whose value a token holds is prefer-token-class`,
  'off-grid-spacing': `a spacing value off the inferred grid is judged by the learned verdict (${NEAR_MISS}, ${UNUSUAL}); its "exceptions", "mode" and "scale" options are still read`,
  'prefer-scale-step': `the learned verdict judges spacing against the inferred grid and the reviewed scale (${NEAR_MISS}, ${UNUSUAL})`,
  'color-family-allowlist': `a colour is judged by the learned verdict (${NEAR_MISS}, ${UNUSUAL}); its "allowedFamilies" option is still read`,
  'font-family-allowlist': `a font family is judged by the learned verdict (${UNUSUAL})`,
  'builtin-type-size': 'removed (ADR-0006 §3): a built-in size class is judged as the value it is, declared or not',
  'ghost-tokens': 'moved to `dna doctor` as information (its "unused-tokens" line); its "allow" option is not read',
}
/** #540 — the built-in rule table of an engine: the old engine's is DEFAULT_CONFIG.rules itself. */
export function defaultRulesFor(engine) {
  if (engine !== 'learned') return DEFAULT_CONFIG.rules
  const out = {}
  for (const [name, rule] of Object.entries(DEFAULT_CONFIG.rules)) if (!Object.hasOwn(OLD_ENGINE_RULES, name)) out[name] = rule
  return { ...out, ...LEARNED_RULES }
}
/** Review of #540 — the one line `dna check` prints for the ignore comments (`makeIgnoreAccount`'s
 *  comments) that name an old-engine rule the learned engine does not run: how many, which rules. */
export function oldRuleIgnoresLine(comments) {
  const byRule = new Map()
  for (const c of comments) for (const r of c.rules) if (Object.hasOwn(OLD_ENGINE_RULES, r)) byRule.set(r, (byRule.get(r) ?? 0) + 1)
  const rules = [...byRule].map(([r, n]) => `${r} ×${n}`).join(', ')
  return `${comments.length} ignore comment${comments.length === 1 ? ' names a rule' : 's name rules'} the learned engine does not run (${rules}) — honoured as an alias: the old name also suppresses ${NEAR_MISS} / ${UNUSUAL} on the same axis; write the new rule name in its place to stop seeing this; \`dna doctor\` lists each (learned engine)`
}
/** #540 — one `⚠` line per config `rules` entry naming an old-engine rule the learned engine does not run. */
export function notOnEngineWarnings(names) {
  return (names || []).map((r) => `config rule '${r}' is not run by the learned engine — ${OLD_ENGINE_RULES[r]}`)
}

/** #472 — the severity reasons earlier versions wrote for these rules, word for word, before
 *  they named the version that added the rule. A `severity` / `severity-change` line of the
 *  ledger holding one of them is the same decision as one holding the rule's current reason:
 *  `dna check` dedupes it as that (no second line), and `dna start --force` rewrites it in
 *  place once (`planLedgerReasonUpdates`). A reason a human wrote is never one of these. */
export const LEGACY_SEVERITY_REASONS = {
  'builtin-type-size': 'new in 0.2.x — a built-in Tailwind size utility bypasses a declared type scale; warn so an upgrade never starts failing an existing commit hook, raise to error once cleaned up',
  'unknown-utility': 'new in 0.2.x — a class your Tailwind does not make, with a real class within an edit distance of 2; warn: it is only ever a likely typo',
  'contradicting-utilities': 'new in 0.2.x — two classes of one string, with the same variants, that set the same CSS property; only one of them applies',
}
/** #694 — the learned engine's rule reasons while it was experimental: read as the current ones, as above. */
export const LEGACY_LEARNED_REASONS = {
  [NEAR_MISS]: 'learned engine (experimental) — a value within the near-miss distance of a declared or convention value: probably meant that one',
  [UNUSUAL]: 'learned engine (experimental) — a value neither declared nor a convention of this project; warn, raise to error once the learned system is reviewed',
}
const SEVERITY_TYPES = new Set(['severity', 'severity-change'])
/** The reason `d` records, with a legacy built-in reason read as the rule's current one. */
export function currentSeverityReason(d) {
  if (!SEVERITY_TYPES.has(d?.type)) return d?.reason
  if (Object.hasOwn(LEGACY_SEVERITY_REASONS, d.rule) && d.reason === LEGACY_SEVERITY_REASONS[d.rule]) return DEFAULT_CONFIG.rules[d.rule].severityReason
  if (Object.hasOwn(LEGACY_LEARNED_REASONS, d.rule) && d.reason === LEGACY_LEARNED_REASONS[d.rule]) return LEARNED_RULES[d.rule].severityReason // #694
  return d?.reason
}

/** #472 — the ledger at `decisionsPath` with each legacy severity reason replaced by the
 *  rule's current one, in place: every other byte (other lines, the line's other fields,
 *  BOM, CRLF, a line that is not JSON) is kept, and no line is added or removed.
 *  → null when there is nothing to update (no file, no such line), else `{ path, before,
 *  after, updated: [{ line, rule }], refused: [{ line, rule }] }` (`refused`: a legacy reason not
 *  spelled as dna writes it, left as it is). Reads only; throws the system's error on a read. */
export function planLedgerReasonUpdates(decisionsPath) {
  if (!fs.existsSync(decisionsPath)) return null
  const before = readRegularText(decisionsPath, Number.MAX_SAFE_INTEGER) // #613: kind checked
  const updated = [], refused = []
  const out = before.split('\n').map((raw, i) => {
    const bom = i === 0 && raw.charCodeAt(0) === 0xfeff ? '\ufeff' : ''
    const cr = raw.endsWith('\r') ? '\r' : ''
    const text = raw.slice(bom.length, raw.length - cr.length)
    let d
    try { d = JSON.parse(text) } catch { return raw }
    if (!d || typeof d !== 'object' || Array.isArray(d)) return raw
    const now = currentSeverityReason(d)
    if (now === d.reason) return raw
    const from = JSON.stringify(d.reason), to = JSON.stringify(now)
    // only the reason value changes, where it stands (spacing, key order and every other byte of
    // the line kept); a line whose reason is not spelled as dna writes it (escapes, or the text
    // twice) is not rewritten at all — it is named, and left byte for byte
    if (text.split(from).length !== 2) { refused.push({ line: i + 1, rule: d.rule }); return raw }
    updated.push({ line: i + 1, rule: d.rule })
    return bom + text.replace(from, () => to) + cr
  })
  return updated.length || refused.length ? { path: decisionsPath, before, after: out.join('\n'), updated, refused } : null
}

/** The `--force` line naming what `planLedgerReasonUpdates` changed (`label` the ledger as
 *  printed). */
export function ledgerReasonLine(plan, label) {
  const rules = [...new Set(plan.updated.map((u) => u.rule))]
  const versions = [...new Set(rules.map((r) => DEFAULT_CONFIG.rules[r].severityReason.match(/^new in (\S+)/)[1]))]
  const lines = plan.updated.map((u) => u.line)
  return `  ledger reason updated — ${label}: ${plan.updated.length === 1 ? 'the severity line' : `${plan.updated.length} severity lines`} of ${rules.join(', ')} (line${lines.length === 1 ? '' : 's'} ${lines.join(', ')}) said "new in 0.2.x"; ${plan.updated.length === 1 ? 'it now names' : 'they now name'} the version that added the rule (${versions.map((v) => `new in ${v}`).join(', ')}). Only the reason changed: the decision, its date and every other line are as they were.`
}

/** Issue #284 — a rule that reads an identity block which an identity may not have. Until
 *  the block exists the rule is not part of the project's rule table at all: it is not
 *  listed by `dna doctor`, not recorded in the severity ledger or state, and not announced
 *  by the `rules` merge notice — a project whose identity has no `fonts` block (every
 *  identity written before 0.2.21) runs exactly as it did. The first `dna check` after
 *  `dna start --force` writes the block announces it, as any newly running default is.
 *  A config that names the rule keeps its entry either way (it is a known rule). */
export const IDENTITY_GATED_RULES = { 'font-family-allowlist': (identity) => identity?.fonts != null }
/** Issue #368 — the same, for a rule that reads what only a Tailwind project has: both utility
 *  class rules are in the table only for a project with a Tailwind setup (`hasTailwindSetup`,
 *  core/utility-classes.mjs — a `tailwind.config.*`, or Tailwind among the package's
 *  dependencies). A project without one runs exactly as before; a config that names either rule
 *  keeps its entry. */
export const PROJECT_GATED_RULES = Object.fromEntries(UTILITY_RULES.map((r) => [r, ({ root, tokenSources }) => hasTailwindSetup(root, tokenSources)]))
function gateRules(rulesMerge, identity, project) {
  let tailwind
  const opens = { ...IDENTITY_GATED_RULES, ...Object.fromEntries(Object.entries(PROJECT_GATED_RULES).map(([r, open]) => [r, () => (tailwind ??= open(project))])) }
  for (const [rule, open] of Object.entries(opens)) {
    if (open(identity) || rulesMerge.listed.includes(rule)) continue
    delete rulesMerge.rules[rule]
    rulesMerge.activated = rulesMerge.activated.filter((r) => r !== rule)
  }
  return rulesMerge
}

/** Rules that exist but are NOT configurable: reported unconditionally at a fixed
 *  severity because they describe a problem with the tooling's own syntax rather than a
 *  design-law rule a consumer could reasonably turn off. Named here so an entry for one
 *  in a config's `rules` table is reported as inert rather than silently doing nothing
 *  (#198 / the #164 "misspelled rule silently ignored" class). */
export const NON_CONFIGURABLE_RULES = new Set(['ds-lint-ignore-syntax'])

/** Issue #198 — `rules` merges PER RULE with the defaults; every other top-level config
 *  key keeps plain replace semantics.
 *
 *  Before this, `loadConfig`'s shallow spread meant a config with a `rules` key REPLACED
 *  `DEFAULT_CONFIG.rules` wholesale, so every default rule the consumer had not re-listed
 *  resolved to `off` — silently, forever, including every rule added in a later release.
 *  Every real consumer has a `rules` key (it is where `allowedFamilies`/`allowFiles` live),
 *  so in practice new rules shipped dead: design-law test 2 (an artifact that cannot
 *  affect behaviour) and test 1 (a clean result from a check that never ran).
 *
 *  Contract — pure, no I/O, no mutation of either argument:
 *    • every default rule is present in the result unless the config mentions it;
 *    • a config entry overrides its OWN rule with a SHALLOW per-rule merge, so
 *      `{ "ghost-tokens": { "allow": {…} } }` keeps the default `severity`/`severityReason`,
 *      while a config `severity`/`severityReason` wins over the default's;
 *    • to disable a rule a consumer writes `"severity": "off"` EXPLICITLY — omission no
 *      longer disables anything;
 *    • a config key that matches no default rule is carried through verbatim (so nothing
 *      a consumer wrote disappears) and reported in `unknown` for the caller to warn on.
 *
 *  @param {Object} defaultRules - DEFAULT_CONFIG.rules (never mutated)
 *  @param {Object|undefined} configRules - the config file's `rules` value, if any
 *  @returns {{rules: Object, hasRulesKey: boolean, listed: string[], activated: string[], unknown: string[], malformed: string[]}}
 *    `listed` — rule names the config actually mentioned.
 *    `activated` — default rules the config did NOT mention whose merged severity is not
 *    `off`: exactly the set that changes behaviour on upgrade, and exactly what the
 *    one-time upgrade notice names.
 *    `unknown` — config `rules` keys matching no default rule (a typo, or a
 *    non-configurable rule): they do nothing, and saying so is the point.
 *    `invalidSeverity` (#502) — `[{ rule, value }]`: a known rule written as a string that is not
 *    one of RULE_SEVERITIES; `loadConfig` refuses it by name. A valid string is `{ severity }`.
 *    `malformed` — KNOWN rule names whose config entry is not an object, so it carries no
 *    `severity` and silently reads as `off`. Same "it does nothing, say so" contract.
 */
export const RULE_SEVERITIES = Object.freeze(['error', 'warn', 'off'])
export function mergeRules(defaultRules, configRules) {
  const base = structuredClone(defaultRules)
  const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
  // A missing (or non-object, i.e. malformed) `rules` key means "defaults apply, silently"
  // — the pre-#198 behaviour for a config without the key, and the only case with no
  // upgrade to notice.
  if (!isPlainObject(configRules)) return { rules: base, hasRulesKey: false, listed: [], activated: [], unknown: [], malformed: [], invalidSeverity: [] }
  const has = (k) => Object.prototype.hasOwnProperty.call(configRules, k)
  const rules = {}
  const malformed = []
  const invalidSeverity = []
  for (const [name, def] of Object.entries(base)) {
    if (!has(name)) { rules[name] = def; continue }
    const entry = configRules[name]
    if (isPlainObject(entry)) { rules[name] = { ...def, ...structuredClone(entry) }; continue }
    // Issue #502 — a string entry (`"prefer-token": "error"`) is the short form of
    // `{ "severity": "error" }`: read as that, when it is one of the severities. It used to be
    // carried through verbatim and read as `off` with only a warning. A string that is NOT a
    // severity is a named config error (`loadConfig` throws `RuleSeverityError` from
    // `invalidSeverity`), never read as off. Any other non-object (a number, a list, null) stays
    // as it was: carried verbatim, named in `malformed`, the rule reading as off — nothing is
    // guessed about what it meant.
    if (typeof entry === 'string') {
      if (RULE_SEVERITIES.includes(entry)) { rules[name] = { ...def, severity: entry }; continue }
      invalidSeverity.push({ rule: name, value: entry })
    }
    rules[name] = structuredClone(entry)
    malformed.push(name)
  }
  const unknown = []
  for (const name of Object.keys(configRules)) {
    if (Object.prototype.hasOwnProperty.call(base, name)) continue
    rules[name] = structuredClone(configRules[name])
    unknown.push(name)
  }
  const activated = Object.keys(base).filter((n) => !has(n) && (rules[n]?.severity ?? 'off') !== 'off')
  return { rules, hasRulesKey: true, listed: Object.keys(configRules), activated, unknown, malformed, invalidSeverity }
}

/** The one-time upgrade notice (#198). Pure/exported so its exact wording is asserted in
 *  tests rather than eyeballed. Loud on purpose: under the old replace semantics these
 *  rules were off for this project, and some of them are `error` severity — a hook or CI
 *  job that was green yesterday can go red, and the user must be told why, by name, once. */
export function formatRulesUpgradeNotice(rules, activated, decisionsLabel = '.dna/decisions.jsonl') {
  const lines = [
    // Round 4, D7(B) — the headline states only what this run can verify: these rules run,
    // and your config does not mention them. The CAUSE is conditional, because the same
    // notice serves two different histories (an upgrade from a version where a `rules` key
    // replaced the table, and a default rule that simply did not exist yet) and asserting
    // either one as fact would invent a history for the project that did not have it.
    `⚠ ${activated.length} built-in default rule(s) are active that your config does not mention`,
    '  Your config has a "rules" key; it MERGES with the built-in rule table per rule, so a',
    '  rule you do not name runs at its built-in default. These are those rules:',
  ]
  for (const r of activated) {
    const e = rules[r] || {}
    lines.push(`     ${r} · ${e.severity ?? 'off'}${e.severityReason ? ` — ${e.severityReason}` : ''}`)
  }
  lines.push('  If you upgraded from 0.2.17 or earlier, these were previously off: a "rules" key used')
  lines.push('  to replace the whole built-in table. Newer default rules are announced here the same')
  lines.push('  way when they first run.')
  lines.push('  To turn any of them off, name it in "rules" with an explicit severity:')
  lines.push('     "rules": { "<rule>": { "severity": "off" } }')
  lines.push('  Shown once per repository: the record is a "rules-merge" line in ' + decisionsLabel + ',')
  lines.push('  which is committed, so your teammates and CI see this exactly once between them.')
  return lines.join('\n')
}

/** Issue #198 — the ledger line type that records WHICH BUILT-IN DEFAULT RULES WERE RUNNING
 *  for this project the last time `dna check` looked.
 *
 *  It rides in `decisions.jsonl` because that file is COMMITTED, unlike `state.json`: the
 *  upgrade notice is then shown once per REPOSITORY rather than once per machine.
 *
 *  Line shape, the same `{ts, type, scope, reason}` skeleton every other entry uses:
 *    {"ts":"…","type":"rules-merge","scope":"arbitrary-values,ghost-tokens,…","reason":"…"}
 *  `scope` is the sorted, comma-joined list of DEFAULT rules whose effective severity is not
 *  `off` — the rules actually running — or the literal `none` when no default rule runs at
 *  all. Consumer-only keys are never listed; they are not rules.
 *
 *  Round 4, D7 — why "running", not "activated by the merge". A marker recording only the
 *  activated subset made three ordinary edits produce a false notice, because a rule that was
 *  ALREADY running (so nothing about it changed) was not on record as seen:
 *    1. a config with no `rules` key later gains one (to set `allowedFamilies`) — the other
 *       rules were running all along, yet all six would be announced as newly active;
 *    2. a config listing the complete table is trimmed — same;
 *    3. a genuinely new default in a future release was announced correctly, but wrapped in
 *       an "these used to be off in 0.2.17" story that was untrue for it.
 *  Recording everything that RUNS closes 1 and 2 structurally (the rules are already covered,
 *  so nothing is announced) while leaving 3's mechanism intact (a brand-new default is not
 *  covered by any older marker, so it is announced — alone). (B) fixes 3's wording separately.
 *
 *  Every consumer of the ledger filters by `type` (`deadLedgerPathsWarning` reads only
 *  `ignore`; `dna check`/`dna allow` dedupe on `[type, rule, scope, reason]`), so a new type
 *  adds a line nobody misreads and nobody double-writes. It is valid JSON, so #197's tolerant
 *  reader never calls it malformed. */
export const RULES_MERGE_MARKER_TYPE = 'rules-merge'

export const RULES_MERGE_MARKER_REASON = 'built-in default rules running under the per-rule `rules` merge (#198) for this project — recorded in the committed ledger so every clone and CI agree on what has already been seen'

/** Every rule name the `rules-merge` markers in the ledger record as already seen running.
 *  Tolerant of an absent/odd `scope` — a marker that cannot be read simply covers nothing,
 *  which at worst shows the notice again rather than swallowing it (the safe direction). */
export function rulesAnnouncedInLedger(entries) {
  const out = new Set()
  for (const d of entries || []) {
    if (d?.type !== RULES_MERGE_MARKER_TYPE || typeof d.scope !== 'string' || d.scope === 'none') continue
    for (const r of d.scope.split(',').map((s) => s.trim()).filter(Boolean)) out.add(r)
  }
  return out
}

/** Reason recorded against a rule that appears in the ledger only because the merge made it
 *  visible, for a rule whose own `severityReason` is empty. It is NOT a severity CHANGE —
 *  nobody changed anything — so it is recorded as a plain `severity` decision, exactly like
 *  a first run records the state it starts from. */
export const NEWLY_VISIBLE_REASON = 'newly visible: a built-in default your config does not mention, now merged in per rule (#198) — set "severity": "off" to opt out'

/** One `⚠` line per config `rules` entry that cannot do what its author meant, so it is named
 *  rather than silently doing nothing (the #164 class, generalized). Two kinds, both from
 *  `mergeRules`: a key matching no real rule (`unknown`), and a known rule whose entry is not
 *  an object (`malformed`) — the latter matters most, because it reads as `off`. */
export function unknownRuleWarnings(unknown, malformed, known = DEFAULT_CONFIG.rules) {
  return [
    ...(unknown || []).map((r) => NON_CONFIGURABLE_RULES.has(r)
      ? `config rule '${r}' is not configurable — it is always reported at warn severity; this entry does nothing`
      : `config rule '${r}' matches no known rule — this entry does nothing (known rules: ${Object.keys(known).join(', ')})`),
    ...(malformed || []).map((r) => `rule entry for '${r}' is not an object — this entry does nothing, and the rule reads as off; use { "severity": "warn" }`),
  ]
}

/** Issue #298 — the closing line of `dna check` that says which few values cause most
 *  `off-grid-spacing` findings: a run with 65 of them is usually three decisions, not 65.
 *  `tally` is px → how many findings of this run are about that value; `severity` the
 *  rule's. → `{ findings, covered, values: [{ px, count }], summary }` for the (up to) three
 *  most frequent values — most frequent first, the smaller px on a tie — and ONLY when
 *  there are at least `OFF_GRID_TOP_MIN` findings and those values account for at least
 *  half of them; otherwise `null`, and the run prints and returns what it always did.
 *  A pointer, like the unreviewed-values line: never a finding, never the exit code. */
export const OFF_GRID_TOP_MIN = 10
export function offGridTopValues(tally, severity = 'error') {
  const findings = [...tally.values()].reduce((sum, n) => sum + n, 0)
  const values = [...tally].map(([px, count]) => ({ px, count })).sort((a, b) => b.count - a.count || a.px - b.px).slice(0, 3)
  const covered = values.reduce((sum, v) => sum + v.count, 0)
  if (findings < OFF_GRID_TOP_MIN || covered * 2 < findings) return null
  const summary = `${covered} of ${findings} off-grid-spacing ${severity === 'error' ? 'errors' : 'warnings'} are ${values.length} value${values.length === 1 ? '' : 's'}: ${values.map((v) => `${v.px}px ×${v.count}`).join(', ')} — keep one with dna allow spacing <n> --why "…"`
  return { findings, covered, values, summary }
}

/** Issue #291 — what is wrong with `off-grid-spacing`'s `exceptions` option, one sentence
 *  per problem: a value that is not a list (the rule's default then applies), or members
 *  that are not a px number of 0 or more (they are left out; the others apply). Reported
 *  by `dna check` with the rule warnings above and by `dna doctor`'s `rules` line. */
const isSpacingException = (n) => typeof n === 'number' && Number.isFinite(n) && n >= 0
export function spacingExceptionProblems(rules) {
  const entry = rules?.['off-grid-spacing']
  if (entry === null || typeof entry !== 'object' || Array.isArray(entry) || !Object.hasOwn(entry, 'exceptions')) return []
  const ex = entry.exceptions
  if (!Array.isArray(ex)) return [`"off-grid-spacing" option "exceptions" is not a list (got ${JSON.stringify(ex)}) — it does nothing, and the default ${JSON.stringify(DEFAULT_CONFIG.rules['off-grid-spacing'].exceptions)} applies`]
  const bad = ex.filter((n) => !isSpacingException(n))
  return bad.length ? [`"off-grid-spacing" option "exceptions" holds ${bad.length === 1 ? 'a member that is' : `${bad.length} members that are`} not a px number of 0 or more: ${bad.map((n) => JSON.stringify(n)).join(', ')} — left out; the other members apply`] : []
}

/** Thrown by `loadConfig` when a caller names an EXPLICIT `--config`/`configPath` and
 *  that file does not exist. Before #214 this fell through to the same silent-default
 *  fallback as an unset default `ds-lint.config.json` — a consumer typo'd/moved path
 *  produced a config that quietly used the defaults instead of what they asked for
 *  (a silent-loss defect: design law #2, packages/dna/CLAUDE.md). An explicit path is a
 *  deliberate instruction, so its absence must be a loud, named failure, never a
 *  fallback — the DEFAULT `ds-lint.config.json` being absent is unaffected and keeps
 *  today's behaviour (defaults apply). `relPath` is the path as given (relative to
 *  `ROOT`, not resolved), for callers to name in their own message/exit. */
export class ConfigNotFoundError extends Error {
  /** `kind` (#261) says WHY the path is not a config file — `'missing'` (nothing there),
   *  `'not-a-file'` (a directory) or `'empty'` (`--config=` with no value) — and `given`
   *  is the path exactly as given, so a caller can word its own advice (`dna doctor`'s fix
   *  line said "create adir (not a file)"). `relPath` is unchanged: the path with its
   *  qualifier, as every "config file not found: …" line prints it. */
  constructor(relPath, { kind = 'missing', given = relPath, explicit = true, lookedFor = null, what = 'a directory' } = {}) {
    // Issue #399 — the DEFAULT path (`ds-lint.config.json`, no `--config` given) holding a
    // directory is not "not found" and no `--config` named it: the message says what is there.
    // Every other case keeps "config file not found: <relPath>".
    // Issue #448 — a path with nothing at it also names where it was looked for (`lookedFor`,
    // the path resolved against the project root), on every run: `dna check --cwd=p
    // --config=cfg.json` and `cd p && dna check --config=cfg.json` print the same line, and
    // either says the path was read from p, not from the shell's directory. Left out when it is
    // the path as given (an absolute --config), which would only print it twice.
    super(kind === 'not-a-file' && (!explicit || what !== 'a directory')
      ? `${given} is ${what}, not a config file — ${what === 'a directory' ? 'rename or remove the directory' : 'replace it with a regular file (or remove it)'}`
      : `config file not found: ${relPath}${kind === 'missing' && lookedFor && lookedFor !== relPath ? ` (looked for ${lookedFor})` : ''}`)
    this.name = 'ConfigNotFoundError'
    this.relPath = relPath
    this.lookedFor = lookedFor
    this.kind = kind
    this.given = given
    this.explicit = explicit
    this.what = what // #613: 'a directory', 'a FIFO', '<n> bytes, over the 64 MiB …'
  }
}

/** Issue #356 — thrown by `loadConfig` when the config file exists but is not valid JSON
 *  (a trailing comma, a merge-conflict marker, an empty file). It used to escape as a raw
 *  `SyntaxError` stack from every command. `relPath` is the path as given, `reason` the
 *  parser's own reason, `line`/`column` where it stopped (1-based, `null` when the parser
 *  gave no position). `detail` is the part in brackets of the one line every command
 *  prints: "<relPath> is not valid JSON (<detail>)"; `message` is exactly that. A caller
 *  appends what really happened in its own command ("— nothing was checked"). */
export class ConfigInvalidError extends Error {
  /** `kind` is `'syntax'` (the text is not JSON) or `'not-object'` (it is JSON, but its top
   *  level is not an object: `reason` then says what the top level is). */
  constructor(relPath, { reason, line = null, column = null, kind = 'syntax' } = {}) {
    const detail = line == null ? reason : `line ${line}, column ${column}: ${reason}`
    super(kind === 'not-object' ? `${relPath} is not a JSON object (${reason})` : `${relPath} is not valid JSON (${detail})`)
    this.name = 'ConfigInvalidError'
    this.kind = kind
    this.relPath = relPath
    this.reason = reason
    this.line = line
    this.column = column
    this.detail = detail
  }
}

/** Issue #356 — the parsed object of a ds-lint config file's `text`, a leading BOM ignored.
 *  Throws `ConfigInvalidError` (naming `relPath`) when the text is not valid JSON or its
 *  top level is not an object. The one parse every reader of that file goes through. */
export function parseConfigText(text, relPath) {
  let file
  try { file = parseJsonText(text) } catch (e) {
    if (e instanceof SyntaxError) throw new ConfigInvalidError(relPath, describeJsonError(e, text))
    throw e
  }
  if (file === null || typeof file !== 'object' || Array.isArray(file)) throw new ConfigInvalidError(relPath, { kind: 'not-object', reason: `its top level is ${file === null ? 'null' : Array.isArray(file) ? 'a list' : `a ${typeof file}`}` })
  return file
}

/** Issue #253/#261 — what an unread theme config means for a `dna check` lint run, by the
 *  reason `themeConfigSkips` (core/model.mjs) gives. */
const LINT_THEME_CONFIG_CONSEQUENCE = {
  [CONFIG_LOAD_ERROR]: 'theme config: its colours, type scale and spacing scale were not read, so a class that relies on a theme-only name was not recognised as a token and only what .dna/identity.yaml already records was enforced',
  [CONFIG_NOT_READ]: 'theme config: a class that relies on a name only this file declares was not recognised as a token',
  [THEME_SECTION_NOT_READ]: 'theme config: a class that relies on a name only this section declares was not recognised as a token',
}

/** Returns the parsed config, or null when no identity exists. Absence of an identity is
 *  a DISTINCT state from conformance: with nothing to violate, a run must never render as
 *  success — a green tick is a claim that something was verified.
 *
 *  `.dna/identity.yaml` is CANONICAL when present: its palette/scales/families feed the
 *  model (attached as cfg.identity, consumed by buildModel), and an identity file alone
 *  — no JSON config — is a valid identity (operational keys fall back to defaults).
 *
 *  `configPath` omitted (undefined) means "use the default `ds-lint.config.json`, and
 *  it's fine if it's not there" — a missing DEFAULT silently applies built-in defaults,
 *  same as always. `configPath` explicitly passed (even as the same string) means "the
 *  caller named this path on purpose" — a missing EXPLICIT path throws
 *  `ConfigNotFoundError` instead of silently falling back (#214). The returned config
 *  always carries `configFile: { path, source }` (`source` one of `'explicit'`,
 *  `'default'`, `'defaults'` — the last meaning no file was read at all, built-in
 *  defaults only) so callers (`dna doctor`'s rules line, the "no config" notice below)
 *  can say exactly which config, if any, they read. */
export function loadConfig(ROOT, configPath, { identityText } = {}) {
  const explicit = configPath !== undefined
  const relPath = configPath ?? 'ds-lint.config.json'
  const p = path.resolve(ROOT, relPath)
  // #523 — before anything is read from, or written to, .dna: a link leading outside, dangling, or a loop
  const stateIssue = dnaStateIssue(ROOT)
  if (stateIssue) throw new StateLinkError(relPath, stateIssue.problem, stateIssue.fix)
  // #674 — `identityText`: judge with this identity instead of the file on disk (`dna start --force`
  // compares the identity it replaces with the one it writes; nothing is read from or written to disk for it)
  const identity = identityText != null ? parseIdentityText(identityText) : readIdentity(ROOT)
  // Issue #263 — a path that exists but is not a FILE (`--config=` with an empty value
  // resolves to the project root; `--config=some/dir`) used to reach `readFileSync` and
  // die with a raw EISDIR stack trace. It is the same named failure as a missing file.
  // #613 — nor a FIFO (it hung the read), a device or a file over the cap: named for what it is
  const what = fs.existsSync(p) && !fs.statSync(p).isFile() ? (fs.statSync(p).isDirectory() ? 'a directory' : fileKindProblem(p)) : fileKindProblem(p)
  if (what) throw relPath === '' ? new ConfigNotFoundError('(empty path)', { kind: 'empty', given: '' }) : new ConfigNotFoundError(`${relPath} (not a file)`, { kind: 'not-a-file', given: relPath, explicit, what })
  if (!fs.existsSync(p)) {
    if (explicit) throw new ConfigNotFoundError(relPath, { lookedFor: p })
    if (!identity) return null
    const user = userLedgerFor(relPath) // #653: the user's own ledger directory, when named
    if (!user) {
      const dfltLinks = ledgerLinkProblem(ROOT, DEFAULT_CONFIG) // #523: the default ledger files
      if (dfltLinks) throw new StateLinkError(relPath, dfltLinks, LEDGER_LINK_FIX)
    }
    const dfltKind = ledgerKindProblem(ROOT, user ? withUserLedger(DEFAULT_CONFIG, user) : DEFAULT_CONFIG) // #613
    if (dfltKind) throw new StateLinkError(relPath, dfltKind.problem, dfltKind.fix)
    const rulesMerge = gateRules(mergeRules(defaultRulesFor(currentEngine(DEFAULT_CONFIG)), undefined), identity, { root: ROOT, tokenSources: DEFAULT_CONFIG.tokenSources }) // #540: the engine's table
    usageLinkCheck(ROOT, relPath, DEFAULT_CONFIG) // #538
    const dflt = {
      ...structuredClone(DEFAULT_CONFIG),
      rules: rulesMerge.rules,
      rulesMerge,
      identity,
      configFile: { path: null, source: 'defaults' },
      [BUILT_IN_TOKEN_SOURCES]: true, // #431
    }
    return user ? withUserLedger(dflt, user) : dflt // #653
  }
  // partial configs merge over defaults — every optional key must have a working default,
  // or a minimal config crashes instead of checking. Top-level keys REPLACE (as before);
  // `rules` alone merges PER RULE — see mergeRules (#198). `rulesMerge` carries the merge's
  // own bookkeeping (what the config listed, what the merge activated, what it could not
  // recognize) for the upgrade notice, the severity ledger and `dna doctor`.
  // #356 — a leading BOM is ignored; invalid JSON is a named error, not a SyntaxError stack
  const file = parseConfigText(readRegularText(p), relPath) // #613: kind and size checked above
  // #540 — the engine's rule table; an old-engine rule the learned engine does not run is not
  // "unknown" there: it is named as such (`notOnEngine`), its entry (and options) kept
  const learnedTable = currentEngine({ engine: file.engine }) === 'learned'
  const merged = mergeRules(learnedTable ? defaultRulesFor('learned') : DEFAULT_CONFIG.rules, file.rules)
  if (learnedTable) {
    // every entry of an old-engine rule is kept (its options are read: `oldEngineEntries`); one
    // that chose a severity other than the old built-in one is said (`notOnEngine`) — an entry
    // that only carries options (dna start's starter config writes `color-family-allowlist` as the
    // place for `allowedFamilies`) is not a choice the learned engine ignores
    const isOld = (r) => Object.hasOwn(OLD_ENGINE_RULES, r)
    const chose = (r) => { const e = file.rules[r]; return !(e && typeof e === 'object' && !Array.isArray(e) && (e.severity === undefined || e.severity === DEFAULT_CONFIG.rules[r].severity)) }
    merged.oldEngineEntries = merged.unknown.filter(isOld)
    // #721 — an old rule the config turns on is honoured (core/closed-axes.mjs: it closes the axes it
    // judged), or named as not run; neither is "not run by the learned engine" here. The short form
    // (`"arbitrary-values": "error"`) is read as `{ "severity": "error" }`, as on the old engine (#502)
    merged.oldRulesOn = oldRulesTurnedOn(file.rules) // read from the file as written (core/closed-axes.mjs)
    const turnedOn = new Set(merged.oldRulesOn.map((o) => o.rule))
    for (const r of merged.oldEngineEntries) if (typeof merged.rules[r] === 'string' && RULE_SEVERITIES.includes(merged.rules[r])) merged.rules[r] = { severity: merged.rules[r] }
    merged.notOnEngine = merged.oldEngineEntries.filter((r) => chose(r) && !turnedOn.has(r))
    merged.unknown = merged.unknown.filter((r) => !isOld(r))
  }
  if (Object.hasOwn(file, 'scale')) merged.scaleWritten = true // #721 review: the recorded-grid line names who set the grid (core/closed-axes.mjs)
  if (merged.invalidSeverity?.length) throw new RuleSeverityError(relPath, merged.invalidSeverity)
  if (file.engine !== undefined && engineProblem(file.engine)) throw new EngineError(relPath, file.engine) // #544
  const attributes = readClassAttributes(file).problems // #5
  if (attributes.length) throw new ClassAttributesError(relPath, attributes)
  const rulesMerge = gateRules(merged, identity, { root: ROOT, tokenSources: file.tokenSources ?? DEFAULT_CONFIG.tokenSources })
  // #301 — `includePaths` / `excludePaths` / `tokenSources` written as something other than a list
  // #685 — only the keys a config may set become run options (`CONFIG_FILE_KEYS`): `...file` used to
  // carry every key, so a committed config could set `logFile: ".git/hooks/pre-commit"` (code ran at
  // the next commit), `decisionsFile: ".git/config"` or `stateFile: "app/page.tsx"` (overwritten). The
  // ledger keys are not among them: the ledger is `.dna/`, or the user's own --ledger-dir.
  const ignoredLedgerKeys = LEDGER_KEYS.filter((k) => Object.hasOwn(file, k)).map((k) => ({ key: k, value: file[k] }))
  const loaded = withLists({
    ...structuredClone(DEFAULT_CONFIG),
    ...configFileOptions(file),
    ...(ignoredLedgerKeys.length ? { [IGNORED_LEDGER_KEYS]: ignoredLedgerKeys } : {}), // (a sound config carries no trace of it)
    rules: rulesMerge.rules,
    rulesMerge,
    identity,
    configFile: { path: relPath, source: explicit ? 'explicit' : 'default' },
    ...(file.tokenSources === undefined ? { [BUILT_IN_TOKEN_SOURCES]: true } : {}), // #431
  })
  // #653 — a repository file never sends dna's writes outside the repository: the config's own
  // `ledger.allowOutside` is ignored (named once, on stderr); only the user's --ledger-dir /
  // DNA_LEDGER_DIR puts the ledger elsewhere, and it replaces every ledger key of the config
  const allowOutside = file.ledger?.allowOutside
  if (allowOutside !== undefined && allowOutside !== false) noteAllowOutsideIgnored(ROOT, relPath)
  const user = userLedgerFor(relPath)
  if (!user && ignoredLedgerKeys.length) noteLedgerKeysIgnored(ROOT, relPath, ignoredLedgerKeys) // (with the user's directory, its own line names them)
  const result = user ? withUserLedger(loaded, { ...user, replaced: LEDGER_KEYS.filter((k) => typeof file[k] === 'string' && file[k] !== '') }) : loaded
  if (!user) {
    // #498 — a ledger location outside the project is refused
    const found = ledgerOutside(ROOT, loaded)
    if (found.length) throw new LedgerOutsideError(relPath, found)
    // #523 — and a link in the path of a ledger file, the default under .dna/ included, that leads outside, dangles or loops
    const linkIssue = ledgerLinkProblem(ROOT, loaded)
    if (linkIssue) throw new StateLinkError(relPath, linkIssue, LEDGER_LINK_FIX)
  }
  // #613 — a ledger file that is a FIFO or a device is refused wherever it is (the user's directory too)
  const ledgerKind = ledgerKindProblem(ROOT, result)
  if (ledgerKind) throw new StateLinkError(relPath, ledgerKind.problem, ledgerKind.fix)
  usageLinkCheck(ROOT, relPath, result) // #538
  return result
}

/** Issue #685 — the top-level keys of a ds-lint config that become run options; any other key is
 *  read by nothing. Not here, on purpose: the ledger locations (`LEDGER_KEYS`: the ledger is `.dna/`,
 *  or the user's --ledger-dir / DNA_LEDGER_DIR) and `ledger` (its `allowOutside` is ignored, #653). */
export const CONFIG_FILE_KEYS = Object.freeze([
  ...Object.keys(DEFAULT_CONFIG), // includePaths, excludePaths, tokenSources, scale, resolvers, rules
  'engine', 'inventory', 'similar', 'provenanceSeed', 'identityHealth', 'nearMatch', 'learn', 'renderTargets',
  'variantModules', 'classHelpers', 'classAttributes', 'cn', 'vendored', 'testFiles', 'bundledFiles', 'unscannedStyles', 'tokenAxes', 'tokenScopes',
])
const CONFIG_FILE_KEY_SET = new Set(CONFIG_FILE_KEYS)
/** #685 — the config file's own keys that are run options (`CONFIG_FILE_KEYS`), as a new object. */
function configFileOptions(file) {
  const out = {}
  for (const k of Object.keys(file)) if (CONFIG_FILE_KEY_SET.has(k)) out[k] = file[k]
  return out
}
/** #685 — the key a loaded config carries: `[{ key, value }]` for each ledger location the config
 *  file set and dna did not use (`dna doctor` names them). */
export const IGNORED_LEDGER_KEYS = Symbol.for('dna.ignoredLedgerKeys')
const ledgerKeysNoted = new Set()
/** #685 — the one stderr line saying the config's ledger locations are not used: once per process per
 *  config (stdout stays clean for --json and the MCP protocol). */
function noteLedgerKeysIgnored(ROOT, relPath, found) {
  const key = `${ROOT}\0${relPath}`
  if (ledgerKeysNoted.has(key)) return
  ledgerKeysNoted.add(key)
  try { process.stderr.write(`dna: ${ledgerKeysText(relPath, found)}\n`) } catch { /* nowhere to write */ }
}
/** #685 — the sentence naming the ledger locations a config sets, and why they are not used. */
export function ledgerKeysText(relPath, found) {
  const what = found.map((f) => `"${f.key}": ${escapeName(JSON.stringify(f.value) ?? String(f.value))}`).join(', ')
  return `${what} in ${escapeName(relPath)} ${found.length === 1 ? 'is' : 'are'} ignored — a repository file cannot choose where dna writes: the ledger is always .dna/log.jsonl, .dna/decisions.jsonl and .dna/state.json; to keep it elsewhere, pass ${USER_LEDGER_FLAG}=<absolute directory> or set ${USER_LEDGER_ENV}`
}

/** #653 — the key a loaded config carries when the ledger is the user's own directory
 *  (`{ dir, from }`, core/safe-write.mjs `userLedgerDir`). */
export const USER_LEDGER = Symbol.for('dna.userLedger')

/** #653 — `{ dir, from }` when the user named a ledger directory (--ledger-dir / DNA_LEDGER_DIR), else
 *  null; one that cannot be used throws `UserLedgerError` (exit 1, nothing written). */
function userLedgerFor(relPath) {
  const user = userLedgerDir()
  if (!user) return null
  const problem = userLedgerProblem(user)
  if (problem) throw new UserLedgerError(relPath, problem)
  return user
}

/** #653 — `cfg` with its ledger in the user's directory: `ledgerDir` is that directory, and the
 *  config's `logFile`, `decisionsFile` and `stateFile` are not used (the three files have their
 *  default names there). */
function withUserLedger(cfg, user) {
  const out = { ...cfg, ledgerDir: path.resolve(user.dir), [USER_LEDGER]: user }
  delete out.logFile; delete out.decisionsFile; delete out.stateFile
  return out
}

const allowOutsideNoted = new Set()
/** #653 — the one line saying the config's `ledger.allowOutside` is not used: once per process per
 *  config, on stderr (stdout stays clean for --json and the MCP protocol). */
function noteAllowOutsideIgnored(ROOT, relPath) {
  const key = `${ROOT}\0${relPath}`
  if (allowOutsideNoted.has(key)) return
  allowOutsideNoted.add(key)
  try { process.stderr.write(`dna: ledger.allowOutside in ${escapeName(relPath)} is ignored — a repository file cannot send dna's writes outside the repository; ${USER_LEDGER_FIX.replace(/ — a repository file.*$/, '')}\n`) } catch { /* nowhere to write */ }
}

/** #653 — thrown by `loadConfig` when the user-named ledger directory cannot be used (not absolute,
 *  a link, not a directory, a ledger file in it a link or not a regular file). A `ConfigInvalidError`,
 *  so every command that names a bad config (exit 1, nothing written) names this one. */
export class UserLedgerError extends ConfigInvalidError {
  constructor(relPath, problem) {
    super(relPath, { kind: 'user-ledger', reason: problem })
    this.name = 'UserLedgerError'
    this.fix = `name a real directory by its absolute path in ${USER_LEDGER_FLAG_TEXT}, or leave it out to keep the ledger where the config puts it`
    this.message = `${problem} — ${this.fix}`
  }
}
const USER_LEDGER_FLAG_TEXT = '--ledger-dir (or DNA_LEDGER_DIR)'

/** Issue #538 — learned engine only: `.dna/usage.json` (the usage counts, core/usage-file.mjs) is
 *  refused like the other `.dna` files when it is a link leading outside the project, dangling or
 *  a loop. The old engine never reads or writes the file, so it asks nothing about it. */
function usageLinkCheck(ROOT, relPath, cfg) {
  if (currentEngine(cfg) !== 'learned') return
  const problem = usageLinkProblem(ROOT)
  if (problem) throw new StateLinkError(relPath, problem, LEDGER_LINK_FIX)
  const kind = usageKindProblem(ROOT) // #613
  if (kind) throw new StateLinkError(relPath, kind, kindFix(USAGE_PATH))
}

export const NO_IDENTITY_MSG = 'No identity found — nothing to check.\nRun `dna start` to create one from this codebase.'

/** `git diff <base>` and the `gitOut()` helper swallowed ANY failure to `''` — an
 *  unresolvable `base` (most realistically a shallow clone, e.g. `actions/checkout@v4`'s
 *  default `fetch-depth: 1`, where the PR's base SHA isn't in local history) throws
 *  identically to a genuinely-empty diff, and the wrapper can't tell them apart. That
 *  silently defeats every diff-mode gate (`dna check`, `dna similar`) — this must be
 *  checked explicitly, BEFORE any diff is attempted, so a real failure can never fall
 *  through to a no-op result. Returns true only when `base` resolves to a real commit. */
export function baseRefResolves(ROOT, base) {
  return baseRefProblem(ROOT, base) === null
}

/** `null` when `base` resolves to a commit, otherwise the named error sentence to print:
 *  a base beginning with '-' (git would read it as an option — never passed), a ref git
 *  answered "no" to (the shallow-clone message), or — for a git that did not answer, could
 *  not run, or failed for any other reason (not a repository, a checkout git refuses) —
 *  what happened: "git did not answer within N ms (git rev-parse)", "git rev-parse failed:
 *  <git's first error line>". `--quiet` is how the two are told apart whatever language git
 *  speaks: git says nothing about a ref that names no commit (exit 1; exit 128 for a
 *  reflog selector past the end, `HEAD@{99}`) and writes an error line for anything else. */
export function baseRefProblem(ROOT, base) {
  if (typeof base !== 'string' || base.startsWith('-')) return unresolvableBaseMsg(base)
  const r = gitTry(['rev-parse', '--verify', '--quiet', base + '^{commit}'], ROOT)
  if (r.ok) return null
  return r.status === 1 || (r.status !== null && !r.stderr) ? unresolvableBaseMsg(base) : r.message
}

/** The git calls that name the changed files in diff mode, in one place: the tracked diff and the
 *  untracked listing (`--others`). `{ outs }` when both answered, `{ problem }` (the named sentence)
 *  when either timed out or failed — never an empty result standing in for a failure.
 *  The untracked listing is NUL-separated (`-z`), and so is a `--name-only` diff a caller asks
 *  for with `-z`: git quotes a name holding `"`, `\`, a tab or a newline in any other listing,
 *  and the quoted form names no file (#301). `opts` goes to `gitRun` (core/git.mjs).
 *
 *  #416 — `prefix`: where the project root sits in the repository, as git names it
 *  (`git rev-parse --show-prefix`: `pkg/web/` for a package of a monorepo, `''` at the top,
 *  where git is not asked). The pathspecs are read from the project root (git's working
 *  directory), and so are the names `ls-files` prints; a diff names its files from the top of
 *  the repository (`+++ b/pkg/web/src/a.css`), so a diff's names go through `fromTop`. */
export function gitChangeLists(ROOT, diffArgs, pathspecs, opts, { untracked = true } = {}) {
  const outs = []
  // #557 — a staged run never reads an untracked file: the listing is not asked for
  for (const args of untracked ? [diffArgs, ['ls-files', '-z', '--others', '--exclude-standard']] : [diffArgs]) {
    const r = gitTry([...args, '--', ...pathspecs], ROOT, opts)
    if (!r.ok) return { problem: r.message }
    outs.push(r.out)
  }
  if (!untracked) outs.push('')
  if (isGitRepo(ROOT)) return { outs, prefix: '' }
  const p = gitTry(['rev-parse', '--show-prefix'], ROOT, opts)
  if (!p.ok) return { problem: p.message }
  return { outs, prefix: p.out.replace(/\r?\n$/, '') }
}

/** #416 — a name a diff prints (from the top of the repository) as a project-relative path,
 *  or `null` when it is outside the project (`prefix` from `gitChangeLists`). Compared as git
 *  prints both, never normalised. */
export const fromTop = (name, prefix) => (!prefix ? name : name.startsWith(prefix) ? name.slice(prefix.length) : null)

/** #416 — the line for the changed files a diff named outside the project: they are not in its
 *  scope and are not checked. Only possible below the top of a repository with no include entry
 *  (the pathspecs are inside the project otherwise). The first 8 are named. */
export function outsideProjectLine(names, prefix) {
  const shown = names.slice(0, 8).join(', ')
  return `${names.length} changed file(s) outside this project, not checked: ${shown}${names.length > 8 ? `, … and ${names.length - 8} more` : ''} — git names them from the top of the repository, and this project is ${prefix.replace(/\/$/, '')} there`
}

/** `<ledgerDir>/state.json` — the ONE state file `dna check` and `dna similar` share.
 *  Resolved identically by both so a `ledgerDir`/`stateFile` override keeps redirecting
 *  every writer (isolation guarantee: this tool owns `.dna/` and writes nowhere else). */
export function statePathFor(ROOT, cfg) {
  return resolveLedgerPath(ROOT, cfg.stateFile || `${cfg.ledgerDir || '.dna'}/state.json`)
}

/** Issue #314 — how a ledger file prints: relative to the project root as always, except
 *  that a ledger configured by ABSOLUTE path outside the root prints as that path rather
 *  than a `../../..` walk. Relative configs are untouched. */
export function ledgerLabel(ROOT, cfg, p) {
  const r = path.relative(ROOT, p)
  const absolute = [cfg.ledgerDir, cfg.logFile, cfg.decisionsFile, cfg.stateFile].some((v) => typeof v === 'string' && path.isAbsolute(v))
  return escapeName(absolute && (r.startsWith('..') || path.isAbsolute(r)) ? p : r) // #653: a config's path, as a line prints it
}

/** Issue #314 — a ledger location (`ledgerDir`, `logFile`, `decisionsFile`, `stateFile`)
 *  as the file system sees it: an ABSOLUTE value is used as given, a relative one is
 *  resolved against the project root. `path.join(ROOT, '/abs/x')` used to glue the two
 *  together and write `<root>/abs/x` — a ledger nobody configured, while the configured
 *  one was never read. ONE function for every writer/reader (`dna check`, `dna similar`,
 *  `dna allow`) so they cannot disagree about where the ledger lives. For a relative
 *  value this is `path.join(ROOT, p)` exactly. */
export function resolveLedgerPath(ROOT, p) {
  return path.isAbsolute(p) ? path.normalize(p) : path.join(ROOT, p)
}

/** Issue #502 — thrown by `loadConfig` for a rule written as a string that is not a severity
 *  (`"prefer-token": "eror"`). A `ConfigInvalidError`, so every command that names a bad config
 *  (exit 1, nothing checked or written) names this one; `message` says which rule, what it was
 *  given and the allowed values. */
export class RuleSeverityError extends ConfigInvalidError {
  constructor(relPath, found) {
    super(relPath, { kind: 'rule-severity', reason: 'a rule entry is a string that is not a severity' })
    this.name = 'RuleSeverityError'
    this.found = found // [{ rule, value }]
    this.message = `${relPath}: ${found.map((f) => `rules[${JSON.stringify(f.rule)}] is ${JSON.stringify(f.value)}`).join('; ')}, which is not a severity — write one of ${RULE_SEVERITIES.map((v) => JSON.stringify(v)).join(', ')} (the short form of { "severity": "<value>" }), or an object`
  }
}

/** Issue #544 — thrown by `loadConfig` for an `engine` that is not one of `ENGINES`. A
 *  `ConfigInvalidError`, like `RuleSeverityError`: every command that names a bad config (exit 1,
 *  nothing checked or written) names this one, with the value given and the allowed values. */
export class EngineError extends ConfigInvalidError {
  constructor(relPath, value) {
    super(relPath, { kind: 'engine', reason: 'engine is not a known engine' })
    this.name = 'EngineError'
    this.found = value
    this.message = `${relPath}: "engine" is ${JSON.stringify(value)}, which is not an engine — write one of ${ENGINES.map((v) => JSON.stringify(v)).join(', ')}`
  }
}

/** Issue #5: thrown by `loadConfig` for a `classAttributes` that is not a list of attribute names. A
 *  `ConfigInvalidError`, like `EngineError`: nothing is checked or written. */
export class ClassAttributesError extends ConfigInvalidError {
  constructor(relPath, problems) {
    super(relPath, { kind: 'class-attributes', reason: 'classAttributes is not a list of attribute names' })
    this.name = 'ClassAttributesError'
    this.problems = problems
    this.message = `${relPath}: ${problems.slice(0, 5).join('; ')}${problems.length > 5 ? `; and ${problems.length - 5} more` : ''}. Write JSX attribute names, like "classAttributes": ["classes", "tw"]`
  }
}

/** Issue #498 — the ledger keys whose files dna writes on every `check`, with the file each
 *  one's default is (`ledgerDir` is a directory: its three files default under it). */
const LEDGER_KEYS = ['ledgerDir', 'logFile', 'decisionsFile', 'stateFile']

/** Issue #498 — thrown by `loadConfig` when a ledger location resolves outside the project and
 *  the user has not named a ledger directory (#653: --ledger-dir / DNA_LEDGER_DIR; a config's own
 *  `"ledger": { "allowOutside": true }` is ignored). A `ConfigInvalidError`
 *  so every command that already names a bad config (exit 1, nothing written) names this one;
 *  `message` says which key, where it points and the one line to add. */
export class LedgerOutsideError extends ConfigInvalidError {
  constructor(relPath, found) {
    super(relPath, { kind: 'ledger-outside', reason: 'a ledger location is outside the project' })
    this.name = 'LedgerOutsideError'
    this.found = found // [{ key, value, resolved }]
    // #543 (t) — a path that is a loop (or a chain over the cap) is named as that, not as "outside the
    // project", and gets its own fix (`fix`, which doctor prints): `allowOutside` does not mend a loop
    const loops = found.filter((f) => f.loop), outs = found.filter((f) => !f.loop)
    // #653 — every path as a line prints it (escaped: a config value is the repository's text)
    const loopText = loops.map((f) => `"${f.key}": ${escapeName(JSON.stringify(f.value))} is a chain of more than ${MAX_LINK_HOPS} links, or a loop (dna stopped at ${escapeName(f.at)})`).join('; ')
    const what = outs.map((f) => `"${f.key}": ${escapeName(JSON.stringify(f.value))} resolves to ${escapeName(f.resolved)}`).join('; ')
    if (!outs.length) {
      this.fix = 'fix the link, or use a path inside the project'
      this.message = `${escapeName(relPath)}: ${loopText}, and dna writes its ledger files there on every check — ${this.fix}`
      return
    }
    if (loops.length) {
      this.fix = `fix the link of ${loops.map((f) => `"${f.key}"`).join(', ')}, and use a path inside the project for ${outs.map((f) => `"${f.key}"`).join(', ')}; or, ${USER_LEDGER_FIX}`
      this.message = `${escapeName(relPath)}: ${what}, outside the project; ${loopText}; dna writes its ledger files there on every check — ${this.fix}`
      return
    }
    this.fix = `use a path inside the project; or, ${USER_LEDGER_FIX}`
    this.message = `${escapeName(relPath)}: ${what}, outside the project, and dna writes its ledger files there on every check — ${this.fix}`
  }
}

/** Issue #523 — thrown by `loadConfig` when `.dna` (or the identity file) is a link leading outside
 *  the project, a dangling link or a loop. A `ConfigInvalidError`, like `LedgerOutsideError`: every
 *  command that loads the config exits 1 with `message`, and nothing is read or written. */
export class StateLinkError extends ConfigInvalidError {
  constructor(relPath, problem, fix = DNA_STATE_FIX) {
    super(relPath, { kind: 'state-link', reason: problem })
    this.name = 'StateLinkError'
    this.fix = fix
    this.message = `${problem} — ${fix}`
  }
}

/** Issue #498 — `[{ key, value, resolved }]` for each ledger key whose resolved location is
 *  outside `ROOT` (`[]` when none is, and always `[]` for a key that is not a string: the
 *  writers name that themselves). Uses `insideRoot`, so `..`, absolute and Windows forms agree. */
export function ledgerOutside(ROOT, cfg) {
  const found = []
  for (const key of LEDGER_KEYS) {
    const value = cfg?.[key]
    if (typeof value !== 'string' || value === '') continue
    const resolved = resolveLedgerPath(ROOT, value)
    if (insideRoot(ROOT, resolved)) continue
    const w = walkLinks(resolved)
    found.push(w.loop ? { key, value, resolved: locationText(ROOT, resolved), loop: true, at: w.at } : { key, value, resolved: locationText(ROOT, resolved) })
  }
  return found
}

/** Issue #498 — true when a config sets `"ledger": { "allowOutside": true }`. #653: dna no longer
 *  honours it (a repository file cannot send dna's writes outside the repository; `loadConfig`
 *  names it as ignored); kept for the corpus runner's screen of committed configs. */
export const ledgerAllowsOutside = (cfg) => cfg?.ledger?.allowOutside === true

/** Issue #498 / #653 — with the user's ledger directory (--ledger-dir / DNA_LEDGER_DIR) outside the
 *  project, the line that says where dna writes (`null` otherwise, so a project without it prints
 *  exactly what it did). Paths escaped. */
export function ledgerOutsideNote(ROOT, cfg) {
  const user = cfg?.[USER_LEDGER]
  if (!user) return null
  const ledgerDir = cfg.ledgerDir || '.dna'
  const places = [['log', resolveLedgerPath(ROOT, cfg.logFile || `${ledgerDir}/log.jsonl`)], ['decisions', resolveLedgerPath(ROOT, cfg.decisionsFile || `${ledgerDir}/decisions.jsonl`)], ['state', statePathFor(ROOT, { ...cfg, ledgerDir })]]
  const out = places.filter(([, p]) => !insideRoot(ROOT, p))
  const replaced = user.replaced ?? [] // #653 review: the config's own ledger keys it replaced, said
  if (!out.length && !replaced.length) return null
  const where = out.length ? `dna writes outside the project: ${out.map(([n, p]) => `${n} → ${escapeName(p)}`).join(' · ')}` : `dna writes the ledger in ${escapeName(path.resolve(user.dir))}`
  const notUsed = replaced.length ? `; the config's ${replaced.map((k) => `"${k}"`).join(', ')} ${replaced.length === 1 ? 'is' : 'are'} not used` : ''
  return `ℹ ledger directory from ${user.from} — ${where}${notUsed}`
}

/** Tolerant read that NAMES what it could not use (#400). `{ state, problem }`: `state` is the
 *  parsed object, or `{}` when the file is missing (normal: `problem` null) or exists but
 *  cannot be used — empty, not JSON (a write cut short), not an object, a directory, a file the
 *  system will not let this process read. Those still never crash a check — worst case we
 *  behave as if no audit had been recorded, which the output already has honest wording for —
 *  but `problem` then holds the reason, for the command that reads it to print once
 *  (`stateUnreadableLine`). `ROOT` only shortens paths in a system error. */
export function readStateReport(ROOT, statePath) {
  let text
  try { text = readRegularText(statePath) } catch (e) { // #613: kind and size checked (a FIFO hung it)
    if (e?.code === 'ENOENT' || e?.code === 'ENOTDIR') return { state: {}, problem: null } // absent: a write (and its failure) is named by the writer
    return { state: {}, problem: writeErrorDetail(ROOT, e) }
  }
  if (/^[ \t\r\n]*$/.test(stripBom(text))) return { state: {}, problem: 'the file is empty' }
  let value
  try { value = parseJsonText(text) } catch (e) {
    if (!(e instanceof SyntaxError)) throw e
    const d = describeJsonError(e, text)
    return { state: {}, problem: d.line == null ? d.reason : `line ${d.line}, column ${d.column}: ${d.reason}` }
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return { state: {}, problem: `its top level is ${value === null ? 'null' : Array.isArray(value) ? 'a list' : `a ${typeof value}`}, not an object` }
  return { state: value, problem: null }
}

/** #400 — the one line a command prints when `state.json` exists but could not be used
 *  (`problem` from `readStateReport`); `label` is how the file prints (`ledgerLabel`). */
export const stateUnreadableLine = (label, problem) => `${label} could not be read (${problem}) — starting from an empty state: the severities and last-audit summaries recorded in it are not used`

/** Issue #685 — the top-level keys dna writes in its state file: one of them (or an empty object) is
 *  what marks a file as dna's state. */
export const DNA_STATE_KEYS = Object.freeze(['severities', 'lastAudit', 'rulesNoticeShown'])
const STATE_CUT_SHORT = new RegExp(`^[ \\t\\r\\n]*\\{[ \\t\\r\\n]*"(?:${DNA_STATE_KEYS.join('|')})"[ \\t\\r\\n]*:`)
/** Issue #685 — why the file at `statePath` is not dna's state file and must never be replaced (a
 *  `why` for `UnsafeWriteError`), or null: absent, empty (nothing in it to lose), a JSON object that
 *  is empty or holds one of `DNA_STATE_KEYS`, or one cut short whose first key is one of them. A state path once came from the repository's config
 *  (`"stateFile": "app/page.tsx"`), and a plain `dna check --audit` replaced that source file with
 *  JSON; whatever leads there, a file that is not dna's is not dna's to rewrite. */
export function notDnaStateProblem(statePath) {
  let text
  try { text = readRegularText(statePath) } catch { return null } // absent (the normal first run), or a read error the write itself names
  if (/^[ \t\r\n]*$/.test(stripBom(text))) return null
  const fix = 'dna never replaces a file that is not its own state; move it away (or delete it) and dna writes a new state file there; not written'
  let value
  try { value = parseJsonText(text) } catch (e) {
    if (!(e instanceof SyntaxError)) throw e
    // a state file a crash or a full disk cut short (`{ "severities": …`) is still dna's: one of its keys
    // is there, as a key of the object the file opens
    if (STATE_CUT_SHORT.test(stripBom(text))) return null
    return `is not dna's state file (it is not JSON) — ${fix}`
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return `is not dna's state file (its top level is not a JSON object) — ${fix}`
  const keys = Object.keys(value)
  if (keys.length && !keys.some((k) => DNA_STATE_KEYS.includes(k))) return `is not dna's state file (it holds none of dna's keys: ${DNA_STATE_KEYS.join(', ')}) — ${fix}`
  return null
}

/** READ-MODIFY-WRITE, per top-level key and per `lastAudit` sub-key. `state.json` used to
 *  be rewritten wholesale as `{ severities }`, which is fine while ONE command owns the
 *  file — issue #157 makes `dna similar` a second writer, so a wholesale rewrite by either
 *  command would erase the other's keys (and a diff-mode lint run would erase the very
 *  `lastAudit` it is meant to report). Each writer touches only the keys it owns:
 *  `dna check` owns `severities` + `lastAudit.lint`, `dna similar` owns `lastAudit.similar`;
 *  everything else present on disk is carried through untouched. */
export function writeState(ROOT, statePath, patch) {
  const notState = notDnaStateProblem(statePath)
  if (notState) throw new UnsafeWriteError(statePath, notState) // #685: named as the write's failure, the file untouched
  const cur = readStateReport(ROOT, statePath).state // (an unreadable file was named by the command's own read at the start of its run)
  const next = { ...cur, ...patch }
  const lastAudit = { ...(cur.lastAudit || {}), ...(patch.lastAudit || {}) }
  if (Object.keys(lastAudit).length) next.lastAudit = lastAudit
  else delete next.lastAudit
  makeDirFor(ROOT, statePath) // #653: no directory made on the way to a refused place
  writeFileAtomic(statePath, JSON.stringify(next, null, 2), { root: ROOT }) // #400: a reader sees the old file or the new one; #653: contained
}

/** Issue #279 — a failed write's error as one line: its code, its message's first line, and
 *  paths printed relative to the project root. */
export function writeErrorDetail(ROOT, e) {
  const message = String(e?.message ?? e).split('\n')[0]
  return escapeName((e?.code && e.code !== 'EDNAUNSAFEWRITE' && !message.startsWith(e.code) ? `${e.code}: ${message}` : message).split(ROOT + path.sep).join('')) // #653: a refused write is its own sentence; a system message's path escaped
}

/** Issue #279 (item 1) — the write guard: every write a run makes goes through `write(file,
 *  what, fn)`. A write that fails (a full disk, a read-only `.dna/`, a directory where the file
 *  should be) is recorded in `failures` and `write` returns false — never a stack trace that
 *  ends the run before its report. What is recorded says what is true about the file
 *  afterwards: nothing added (its size did not change, review F3), or how many lines are known
 *  to be on disk in full (`linesWritten`, from `appendLinesChunked`). The caller turns each
 *  failure into one named line and exit 1. Issue #334 — the one guard for `dna check`,
 *  `dna similar --audit` (`state.json`) and `dna allow` (`provenanceSeed`). */
export function createWriteGuard(ROOT) {
  const failures = []
  const sizeOf = (file) => { try { return fs.statSync(file).size } catch { return null } }
  const write = (file, what, fn) => {
    const before = sizeOf(file)
    try {
      makeDirFor(ROOT, file) // #653: a refused place is named as the write's failure, and no directory is made on the way to it
      fn()
      return true
    } catch (e) {
      const after = sizeOf(file)
      failures.push({ file, what, detail: writeErrorDetail(ROOT, e), nothingWritten: before === after, bytesAdded: before != null && after != null && after > before ? after - before : after != null && before == null ? after : 0, linesWritten: e?.linesWritten, partialLine: !!e?.partialLine })
      return false
    }
  }
  return { write, failures }
}

/** One line, always dated, always labelled LAST — never "current state".
 *
 *  A diff-mode run legitimately has nothing in scope; the danger is that its honest
 *  "nothing to check" reads as "this codebase is clean" when a full audit found real
 *  debt. So the no-op prints what the last FULL audit found — but presenting a stored
 *  summary as if it described the tree right now would be fabrication, which is why the
 *  wording is fixed: it carries the audit's own date and the word "last", and it always
 *  ends by naming `--audit` as the way to get a current answer.
 *
 *  SCOPE: the record stores the `includePaths` it was produced under. If the current
 *  config's scope differs (a config edit, a different `ledgerDir`/config file), the
 *  counts describe a different set of files than this run would have checked — that is
 *  said explicitly rather than silently implied, same reasoning. `.dna/state.json` is
 *  gitignored local state (#93), so on a fresh clone/CI there is simply no record: the
 *  "no full audit recorded yet" wording, never silence. */
export function lastAuditLine(record, includePaths, describe) {
  if (!record) return 'no full audit recorded yet — run with --audit'
  const date = typeof record.at === 'string' ? record.at.slice(0, 10) : 'unknown date'
  const was = (record.scope?.includePaths || []).join(', ')
  const now = (includePaths || []).join(', ')
  const scopeNote = was !== now ? ` — recorded over a different scope (${was || 'none'}; now ${now || 'none'})` : ''
  return `last full audit ${date}: ${describe(record)}${scopeNote} — run with --audit to re-check`
}

export const unresolvableBaseMsg = (base) =>
  typeof base === 'string' && base.startsWith('-')
    ? `base ref '${base}' begins with '-' — a ref cannot start with a dash (git would read it as an option)`
    : `cannot resolve base ref '${base}' — is the history shallow? (actions/checkout needs fetch-depth: 0)`

/** Staleness signal: `.dna/identity.yaml` only ever changes on an explicit `dna start
 *  --force` (see identity.mjs), so a warning it feeds can persist long after the source
 *  that triggered it was actually fixed, with nothing telling the caller the warning
 *  might be phantom. Chosen mechanism: commits-since-extraction on the files this check
 *  actually covers (`cfg.includePaths`), not a raw file-timestamp age. Reasoning:
 *    - A timestamp alone answers "how old is this file" but not "has anything relevant
 *      changed since" — a project untouched for 3 months has a 90-day-old identity that
 *      is still perfectly accurate; flagging it as stale would be noise, not signal.
 *    - Raw commit count on the whole repo overcounts — unrelated churn (docs, CI,
 *      tests) would trip staleness even when nothing the identity actually describes
 *      moved.
 *    - Commits since the identity file's own mtime, scoped to `includePaths` (the same
 *      paths findings are computed from), directly answers "could a finding in this
 *      report have been fixed or introduced since the identity was captured" — which is
 *      exactly the question a caller needs answered to trust or distrust a given
 *      warning. It costs one `git log --since` call, no more complex than the timestamp
 *      approach, and stays silent (tri-state, never fabricated) when git isn't
 *      available at all — see isolation guarantees in CLAUDE.md; a project with no git
 *      gets no staleness claim rather than a guessed one.
 *  A DEPTH-1 clone gets no claim either (#314): git attributes the identity to the boundary
 *  commit, so "commits after the identity's commit" is not knowable there — silence is the
 *  deliberate outcome, not a gap. A deeper shallow clone counts only the commits after its
 *  boundary, so the number can be lower than the real one: in any shallow clone the message
 *  says `at least N` and why, and the result carries `historyTruncated: true` (#316).
 *  Which commits count is decided by the one scope (core/scope.mjs), the same for `dna check`,
 *  `dna doctor` and `dna_doctor`: each caller passes its loaded ds-lint config (#316). The
 *  files the identity is read from count as well, wherever they sit (#350): the `tokenSources`
 *  files and that loaded ds-lint config — added to the scope, never in place of it.
 *  A project below the top of a repository (a package of a monorepo) is counted the same way
 *  (#416): every git call runs in the project root, where its pathspecs and the names
 *  `--relative` prints are read.
 *  Returns null (no signal) whenever there's no real reason to suspect staleness: no
 *  identity file, no git repo, or zero commits touching in-scope paths since the
 *  identity was last written — never a blanket "this might be stale" on every run.
 *  A git that cannot answer is never one of those (#402): `{ notChecked }` (`unanswered`). */
// #316 — a git call that timed out or printed more than the output limit is not "nothing to
// report": the check was not made. `{ notChecked: true, reason, message }` — `dna check` prints
// the message as one line, `dna doctor` makes the identity line `unknown`, never a tick.
// #402 — so is any other failure of a staleness git call once the project is known to be in a
// work tree (a refused argument, a repository git will not read, a corrupt object, git missing
// beside a `.git`): it used to be read as "not stale", a silent ✓. It also carries `gitFailed:
// true` and `fix`, what to do about it (`gitFailureFix`): the line says what to fix. No
// repository at all keeps its silence (#160) — that is decided before any of these calls.
const unanswered = (r) => (r.timedOut || r.overflowed
  ? { notChecked: true, reason: r.message, message: `identity staleness not checked — ${r.message}` }
  : { notChecked: true, gitFailed: true, reason: r.message, fix: gitFailureFix(r), message: `identity staleness not checked — ${r.message}; ${gitFailureFix(r)}` })
/** #429 — what to do when staleness was not checked (`{ notChecked }`): the fix `dna doctor`'s
 *  identity line gives, one text for doctor and `dna_check`'s `stalenessNotCheckedFix`. For a git
 *  that failed, what git reported (`gitFailureFix`); for a timeout or the output limit, to run
 *  again and what to look at. `again` names the command to run again (`dna`, or `` `dna doctor` ``). */
export function stalenessNotCheckedFix(outcome, again = 'dna') {
  if (outcome.gitFailed) return outcome.fix.replace(/run dna again$/, `run ${again} again`)
  return `run ${again} again; if it happens again, check what is slowing git (a lock, fsmonitor, a network mount) or, for an output-limit failure, how much history follows the commit that recorded the identity`
}
/** #402 — what to do about a staleness git call that failed: install git when it is missing,
 *  the exact command git asks for where it names one (a repository owned by another user:
 *  `safe.directory`), else to fix what git reports. */
function gitFailureFix(r) {
  if (r.missing) return 'install git (or put it on PATH), then run dna again'
  const dubious = /dubious ownership in repository at '(.*)'/.exec(r.message ?? '')
  // shell-quoted as the hook's paths are (`shQuote`): a `'` in the directory name stays one
  if (dubious) return `git refuses a repository another user owns: if you trust it, run \`git config --global --add safe.directory ${shQuote(dubious[1])}\`, then run dna again`
  return 'dna counts staleness with git: fix what git reports (running git status in the project shows most such problems in full), then run dna again'
}
// #402 — the earlier staleness calls read no pathspec magic (`--literal-pathspecs`), which git
// refuses to combine with a user's GIT_GLOB_PATHSPECS / GIT_ICASE_PATHSPECS: they run without
// the pathspec variables too (`cleanPathspecEnv`), as the counting `git log` always has.
// #402 review — and with LC_ALL=C (as #401's `rev-parse`): git translates its messages, and
// `gitFailureFix` reads the first line of one (the dubious-ownership text) to give git's fix
const STALENESS_GIT = { cleanPathspecEnv: true, env: { LC_ALL: 'C' } }
// #350 — the kinds of file outside checked source that a counted commit can have touched, in
// the order the message names them
const READ_FROM = { tokens: 'token sources', theme: 'theme config', config: 'ds-lint config' }
/** #402 — whether the repository holding ROOT has no commit yet. #429 — `git rev-parse --verify
 *  --quiet HEAD` exits 1 and prints nothing for a branch ref that holds garbage too (`git log`:
 *  "your current branch appears to be broken"), and that was read as "no commit yet": a silent
 *  ✓. No commit yet is exactly this:
 *   1. HEAD names a branch (`git symbolic-ref -q HEAD` answers). A loose ref file holding
 *      garbage already fails here on today's git ("No such ref: HEAD").
 *   2. git knows no such ref (`git show-ref --verify --quiet` exits 1 and prints nothing): a ref
 *      — loose or in `packed-refs` — naming a commit that is not there fails here ("bad ref").
 *   3. git can list its refs (`git for-each-ref`): a `packed-refs` line it cannot read (not a
 *      hash and a name) makes `show-ref --verify --quiet` exit 1 in silence, as for no ref, and
 *      `git log` say "no commits yet"; listing every ref fails on it ("unexpected line").
 *   4. No regular file holds it (`git rev-parse --git-path <ref>`): a fallback for a git whose
 *      `symbolic-ref` does not read the ref it points to, where a garbage loose ref gets past 1
 *      to 3. A directory at that path (an orphan branch `feature` beside `feature/x`) holds no
 *      ref: still no commit yet, as before.
 *  Anything else — a commit, a broken ref, a failure — is not that answer. */
function noCommitYet(ROOT) {
  const head = gitTry(['symbolic-ref', '-q', 'HEAD'], ROOT, STALENESS_GIT)
  const ref = head.ok ? head.out.trim() : ''
  if (!ref.startsWith('refs/')) return false
  const shown = gitTry(['show-ref', '--verify', '--quiet', ref], ROOT, STALENESS_GIT)
  if (shown.ok || shown.status !== 1 || shown.stderr) return false
  if (!gitTry(['for-each-ref', '--format=%(refname)'], ROOT, STALENESS_GIT).ok) return false
  const file = gitTry(['rev-parse', '--git-path', ref], ROOT, STALENESS_GIT)
  if (!file.ok) return false
  let held = false
  try { held = fs.statSync(path.resolve(ROOT, file.out.trim()), { throwIfNoEntry: false })?.isFile() === true } catch { held = true } // a path that cannot be looked at is not "no commit yet"
  return !held
}
/** #416 — the project root is in a git work tree: `.git` in it (the top, no git call), or a
 *  directory below the top of a repository (a package of a monorepo, `repoPlace`). Every git
 *  call below runs in the project root, so the pathspecs, `--relative` names and `ls-files`
 *  names are all read from it. `{ inside, place }`. */
function inWorkTree(ROOT) {
  const place = repoPlace(ROOT)
  return { inside: place.status === 'top' || place.status === 'subdir', place }
}
/** #664 review — a staged run: `(file) => boolean`, whether a declaration in `file` may hold a staged
 *  value at warn. False for every file when any token source (or `file`) differs between the index
 *  and the working tree or is untracked, or when git cannot say. Two git calls, NUL-separated. */
function cleanForStaged(ROOT, model) {
  const d = gitTry(['diff', '--name-only', '-z', '--no-renames', '--relative', ...DIFF_FLAGS, '--'], ROOT)
  const u = gitTry(['ls-files', '-z', '--others', '--exclude-standard'], ROOT)
  if (!d.ok || !u.ok) return () => false
  const dirty = new Set([...d.out.split('\0'), ...u.out.split('\0')].filter(Boolean))
  const sources = [...(model.tokenSourceFiles ?? [])].map((f) => f.split(path.sep).join('/'))
  if (sources.some((f) => dirty.has(f))) return () => false
  return (file) => typeof file === 'string' && !dirty.has(file)
}
export function identityStaleness(ROOT, cfg) {
  const identityPath = path.join(ROOT, '.dna/identity.yaml')
  if (!fs.existsSync(identityPath)) return null
  // #416 — below the top of a repository it is counted too (it was silently not counted); git
  // not answering whether there is one is said, like every other call here (#316)
  const tree = inWorkTree(ROOT)
  // #402 — git failing some other way to say whether there is one is said too, as the tracking
  // line says it (`identityTracking`); no repository, or no git and no `.git`, stays silent (#160)
  if (!tree.inside) return tree.place.status === 'git-error' && !tree.place.missing ? unanswered(tree.place) : null
  // Issue #213 — file mtime is not a stable staleness reference: a `git checkout`/clone
  // resets mtime to "now" regardless of when the identity was actually captured, which
  // makes a genuinely stale identity report "0 commits since" (since = now) right after a
  // checkout — the exact silent-loss the design law forbids, in the direction of hiding a
  // real warning. A plain `touch` on an untouched identity hides staleness the same way.
  // Prefer the identity's own last commit (`git log -1 --format=%cI`) as the reference
  // whenever the file is TRACKED and has no uncommitted local edits — git's history is
  // then the honest, checkout/touch-immune record of "when this was last captured". Fall
  // back to mtime only when the file is untracked (git has no opinion — never committed)
  // or locally modified (the working copy has diverged from what git recorded, so the
  // committed history no longer describes it), and say so explicitly in the message so a
  // caller never mistakes a mtime-derived age for a git-derived one.
  const relIdentityPath = path.relative(ROOT, identityPath)
  // git that did not answer is not "untracked": #402 — it is said (`unanswered`), never read as
  // an answer, and never a silent "not stale"
  const ask = (args) => { const r = gitTry(args, ROOT, STALENESS_GIT); if (!r.ok) throw unanswered(r); return r.out }
  let isTracked, isModified
  let reference, sourceNote, referenceCommit
  try {
    isTracked = !!ask(['ls-files', '--', relIdentityPath]).trim()
    isModified = isTracked && ask(['status', '--porcelain', '--', relIdentityPath]).trim() !== ''
    if (isTracked && !isModified) {
      // Issue #314 — also the commit's hash: the count below starts AFTER that commit.
      const [commitHash, commitDate] = ask(['log', '-1', '--format=%H %cI', '--', relIdentityPath]).trim().split(' ')
      if (commitDate) { reference = new Date(commitDate); referenceCommit = commitHash }
    }
  } catch (e) { if (e?.notChecked) return e; throw e }
  if (!reference) {
    let mtime
    try { mtime = fs.statSync(identityPath).mtime } catch { return null }
    reference = mtime
    sourceNote = isTracked ? 'modified — age from file time' : 'untracked — age from file time'
  }
  // the normalised scope entries (an empty or non-string entry would make git die on the pathspec)
  const scope = scanScope(cfg, ROOT)
  const paths = scope.include.filter((p) => fs.existsSync(path.join(ROOT, p)))
  // Issue #350 — the files the identity is read from count too, wherever they sit: the files
  // `tokenSources` matches (stylesheets, DTCG token files, the theme config — matched as
  // `expandTokenSources` matches them, `globMatches`) and the ds-lint config this command
  // loaded (`--config` included). Added to the `includePaths` count, never in place of it
  // (#314/#316): a commit counts once whichever of them it touched. A pattern or config git
  // cannot be asked about (outside the project) adds nothing.
  const tokenPatterns = asList(cfg.tokenSources).filter((p) => tokenSourcePathspec(p) !== null)
  const configRel = cfg.configFile?.path ? path.relative(ROOT, path.resolve(ROOT, cfg.configFile.path)).split(path.sep).join('/') : null
  const configFile = configRel && configRel !== '..' && !configRel.startsWith('../') && !path.isAbsolute(configRel) ? configRel : null
  const readFromSpecs = [...new Set(tokenPatterns.map(tokenSourcePathspec)), ...(configFile ? [`:(literal)${configFile}`] : [])]
  if (!paths.length && !readFromSpecs.length) return null
  // Issue #316 — a shallow clone has no history before its boundary: git attributes the
  // identity to the boundary commit, so the count below covers only the commits after it and
  // can be lower than the real one. It is then said to be a lower bound, never printed as exact.
  const shallowFile = gitTry(['rev-parse', '--git-path', 'shallow'], ROOT, STALENESS_GIT)
  if (!shallowFile.ok) return unanswered(shallowFile)
  const shallowPath = path.resolve(ROOT, shallowFile.out.trim())
  let historyTruncated = fs.existsSync(shallowPath)
  // …unless the count is exact even so: the identity's commit is not a boundary commit, and no
  // commit after it is one (every commit the count could include is here). The file-time
  // fallback has no commit to place, so it stays a lower bound.
  if (historyTruncated && referenceCommit) {
    let boundaries
    try { boundaries = new Set(fs.readFileSync(shallowPath, 'utf8').split('\n').map((l) => l.trim()).filter(Boolean)) } catch { boundaries = null }
    const after = boundaries && !boundaries.has(referenceCommit) ? gitTry(['rev-list', `${referenceCommit}..HEAD`], ROOT, STALENESS_GIT) : null
    if (after?.ok && !after.out.split('\n').some((h) => boundaries.has(h.trim()))) historyTruncated = false
  }
  // Issue #314 — when the reference is the identity's own commit, count only commits AFTER it
  // (`<commit>..HEAD`, exclusive). `--since=<its date>` is inclusive of that commit, so when the
  // commit that records the identity also touched checked source it counted itself: one later
  // commit read as two, and a repo with nothing after it read as stale by one. The date cannot
  // be nudged instead — several commits can share one second. The mtime fallback has no commit
  // to exclude and keeps its date bound.
  const range = referenceCommit ? [`${referenceCommit}..HEAD`] : [`--since=${reference.toISOString()}`]
  // Issue #316 — a commit counts when it touches a file IN SCOPE (`inScanPaths`, core/scope.mjs:
  // the include entries, minus the exclude entries and `node_modules`), the same scope every
  // other part of `dna check` and `dna doctor` reads. git limits the listing to the include
  // entries; the names it prints are then asked of the scope.
  //  - `--no-renames`: a rename is its two paths, so a file moved out of scope (into an excluded
  //    directory, into `node_modules`) still counts for the in-scope path it left.
  //  - `-c` (combined diff, every git version): a merge lists only the files that differ from
  //    ALL its parents — a conflict resolution, or an edit made in the merge itself. A merge
  //    that only brings in a branch's work (a pull-request merge, `dev` merged into a branch)
  //    lists nothing and counts nothing: that work is counted commit by commit, and where the
  //    identity was recorded on a branch, a merge's diff against one parent would be the
  //    branch's own work from before the identity. Each hash counts once.
  //  #350 — one call for both: the include entries and the files the identity is read from
  //  are pathspecs of the same `git log`, so a commit touching both is listed once. The token
  //  patterns are `:(glob)` pathspecs, so git's pathspec magic is on for this call
  //  (`magicPathspecs`) and every other pathspec is marked `:(literal)` — an include entry
  //  named `:!src` or `a*` is still that path (#301). `cleanPathspecEnv`: a
  //  `GIT_LITERAL_PATHSPECS` (or GLOB / NOGLOB / ICASE) in the user's environment would
  //  change what those prefixes mean, so the call runs without them.
  const logged = gitTry(['log', ...range, '--format=%x01%H', '-c', '--no-ext-diff', '--no-textconv', '--no-renames', '--name-only', '--relative', '-z', '--', ...paths.map((p) => `:(literal)${p}`), ...readFromSpecs], ROOT, { ...STALENESS_GIT, magicPathspecs: true })
  if (!logged.ok) {
    // #402 — a repository with no commit yet (`git init`, nothing committed: the identity is
    // untracked and dated by its file time) has no history to count, and `git log` exits 128
    // there: that is git's answer, zero commits, not a failure. Asked only after the count
    // failed, so a sound repository makes no extra call.
    if (!logged.timedOut && !logged.overflowed && noCommitYet(ROOT)) return null
    return unanswered(logged)
  }
  const touching = new Set()
  // #350 — what a counted commit touched outside checked source, for the message
  const readFrom = new Set()
  for (const chunk of logged.out.split('\x01').filter(Boolean)) {
    const [hash, ...names] = chunk.split('\0')
    let counts = false
    for (const f of names.map((n) => n.replace(/^\n/, ''))) {
      if (!f) continue
      if (inScanPaths(f, cfg, scope)) counts = true
      else if (f === configFile) { counts = true; readFrom.add(READ_FROM.config) }
      else if (tokenPatterns.some((p) => globMatches(p, f))) { counts = true; readFrom.add(TOKEN_CONFIG_RE.test(f) ? READ_FROM.theme : READ_FROM.tokens) }
    }
    if (counts) touching.add(hash)
  }
  const commitsSinceExtraction = touching.size
  if (commitsSinceExtraction === 0) return null
  const ageDays = Math.max(0, Math.round((Date.now() - reference.getTime()) / 86400000))
  // #350 — when only checked source moved, the sentence is the one it always was
  const what = readFrom.size
    ? `checked source or the files the identity is read from (${Object.values(READ_FROM).filter((k) => readFrom.has(k)).join(', ')})`
    : 'checked source'
  const counted = historyTruncated
    ? `at least ${commitsSinceExtraction} commit(s) have touched ${what} since (a shallow clone: history before its boundary is not here, so the real age and count can be higher)`
    : `${commitsSinceExtraction} commit(s) have touched ${what} since`
  // #720 — the first sentence alone: what `dna doctor` prints (the paragraph after it stays in `message`)
  const staleHead = `identity last extracted ${historyTruncated ? 'at least ' : ''}${ageDays} day(s) ago${sourceNote ? ` (${sourceNote})` : ''}; ${counted} — findings may be stale.`
  const outcome = {
    ageDays,
    commitsSinceExtraction,
    // #316 — present only in a shallow clone: `commitsSinceExtraction` is then a lower bound
    ...(historyTruncated ? { historyTruncated: true } : {}),
    sourceNote,
    // Issue #157 established that this must describe `--force` honestly rather than
    // recommend it as a routine refresh. Issue #158 changed what it has to describe:
    // `--force` now preserves EVERY entry carrying a non-`code` provenance that no live
    // provenance-seed rule governs — `dna allow`, `from: figma`, `from: design`, anything
    // hand-recorded — verbatim, on all four axes (see `adoptedEntriesOf` in
    // core/start.mjs), and prints a diff of what it did change. What it still recomputes
    // away is a hand-edited VALUE on an entry left marked `from: code`, which is
    // indistinguishable from a fresh observation by construction — hence the "change
    // `from` when you change a value by hand" instruction, which is the actionable part.
    //
    // Issue #201 extends the promise this message makes, because `--force` now also
    // preserves hand-written `reason:` text and hand-written trailing `# comments` (the
    // way the reporting team actually hand-maintains the file — `from` was never the
    // thing they edited), and no longer re-stamps `at` on unchanged values. This wording,
    // the identity.yaml header (`IDENTITY_HEADER_LINES` in core/start.mjs) and the
    // README `--force` paragraph are three renderings of ONE promise and are changed
    // together; a stale one here is what makes a user run — or refuse to run — the
    // command on a wrong belief about what it destroys.
    message: `${staleHead} Re-extracting means \`dna start --force\`, which re-derives values from source, MERGES with what is already in identity.yaml, and prints a diff of what changed: entries you recorded with a provenance other than \`from: code\` (\`dna allow\`, \`from: figma\`, \`from: design\`, anything hand-recorded) survive verbatim, value and provenance (not on the observed scales — \`spacingObserved\`, \`fontSizeObserved\` — which are always \`from: code\`: record a decision there with \`dna allow\`) — except one a \`provenanceSeed\` rule governs (its from, at and reason still exactly what the rule stamps; under a glob rule, its from), whose value is re-derived from code: to keep a value you set by hand there, change its \`from\` (or, under an exact rule, its \`reason\`, or its \`at\` where the rule stamped one); hand-written \`reason:\` text and hand-written trailing \`# comments\` survive on every axis and on \`families.allowed\`; \`at\` is left alone on entries whose value did not change; and provenance-seed authorship is re-applied from the seed file to the entries it governs. Nor does a value you edited by hand while leaving it \`from: code\` survive — indistinguishable from a fresh observation — so change \`from\` when you change a value by hand. See "What to commit" in the README before running it.`,
  }
  // #664 — the short form `dna check` prints when no declared value it records has changed (the
  // count, never the paragraph above, which `--json` and `dna doctor` keep). Not enumerable: the
  // `staleness` object `--json` and `dna_check` carry is unchanged.
  Object.defineProperty(outcome, 'brief', { value: `identity: ${counted}` })
  Object.defineProperty(outcome, 'head', { value: staleHead }) // #720 — not enumerable either
  return outcome
}

/** Issue #350 — the `tokenSources` patterns whose commits identity staleness cannot count
 *  (`tokenSourcePathspecProblem`: not a string, one dna cannot read — #403: absolute among
 *  them —, empty, outside the project), each `{ pattern, reason }`, so leaving them out is
 *  said, never silent. #403 — and each `tokenSources` or `includePaths` entry that matches
 *  only because the file system ignores case (`caseMismatches`, core/scope.mjs): dna reads it,
 *  git does not find it, so its commits are not counted either — `{ pattern, reason, write }`
 *  (`key: 'includePaths'` first for an include entry; `write` is its spelling on disk), the
 *  include entries after the token sources. Only where staleness is counted at all (an
 *  identity file and a git repository); `[]` everywhere else. `stalenessNotCountedLine` is the
 *  one sentence `dna check` and `dna doctor` print. */
const leadsOutsideRepo = (ROOT, pattern) => { const base = path.join(ROOT, splitGlob(pattern)[0]); return fs.existsSync(base) && leadsOutside(ROOT, base) }
export function stalenessNotCounted(ROOT, cfg) {
  if (!cfg || !fs.existsSync(path.join(ROOT, '.dna/identity.yaml')) || !inWorkTree(ROOT).inside) return [] // #416: a package of a monorepo too
  const cased = caseMismatches(ROOT, cfg)
  const caseEntry = (c) => ({ ...(c.key === 'includePaths' ? { key: c.key } : {}), pattern: c.pattern, reason: `matches ${c.write} ${CASE_ONLY}`, write: c.write })
  const tokenCase = new Map(cased.filter((c) => c.key === 'tokenSources').map((c) => [c.pattern, caseEntry(c)]))
  return [
    // #429 — each distinct entry once, as `scopeProblems` names them (a repeat is the same entry)
    // #613 review — an entry that leads out of the repository is never read (`scopeProblems` names it), so it has no staleness to count
    ...[...new Set(asList(cfg.tokenSources))].filter((pattern) => typeof pattern !== 'string' || !leadsOutsideRepo(ROOT, pattern)).map((pattern) => { const reason = tokenSourcePathspecProblem(pattern); return reason ? { pattern, reason } : tokenCase.get(pattern) ?? null }).filter(Boolean),
    ...cased.filter((c) => c.key === 'includePaths').map(caseEntry),
  ]
}
/** #402 review — the advice follows the kind: a path outside the project (`..`, empty) is moved
 *  inside it (#403: `TOKEN_SOURCE_OUTSIDE_FIX`, what clears the line); an entry dna cannot read
 *  at all (#403: an absolute one too) gets the `tokenSources` entry fix; #403 — an entry that
 *  matches only because the file system ignores case is written as it is spelled on disk. The
 *  not-counted line and `dna doctor`'s identity fix give this same advice. */
export function stalenessNotCountedAdvice(list) {
  const cased = list.filter((x) => x.write !== undefined)
  const unreadable = list.filter((x) => x.write === undefined && unreadableTokenSource(x))
  const outside = list.filter((x) => x.write === undefined && !unreadableTokenSource(x))
  return [
    outside.length ? TOKEN_SOURCE_OUTSIDE_FIX : '',
    cased.length ? (list.length === 1 ? `write it as ${JSON.stringify(cased[0].write)}` : cased.map((x) => `write ${x.key ?? 'tokenSources'} ${JSON.stringify(x.pattern)} as ${JSON.stringify(x.write)}`).join(', ')) : '',
    unreadable.length ? (unreadable.length === list.length ? TOKEN_SOURCE_ENTRY_FIX : `for the ones dna cannot read, ${TOKEN_SOURCE_ENTRY_FIX}`) : '',
  ].filter(Boolean).join('; and ')
}
export const stalenessNotCountedLine = (list) =>
  `not counted for staleness: ${list.map((x) => `${x.key ?? 'tokenSources'} ${JSON.stringify(x.pattern) ?? String(x.pattern)} (${x.reason})`).join(', ')} — a commit to ${list.length === 1 ? 'it' : 'them'} does not mark the identity stale; ${stalenessNotCountedAdvice(list)}`

/** Issue #160, warning 1 — a fresh coding-agent session only self-enforces
 *  `dna_inventory`/`dna_similar`/`dna_check` (see agent-instructions.mjs) if the block
 *  `dna start` writes is actually present in CLAUDE.md/AGENTS.md. That block can go
 *  missing without anyone running `dna start` again: a human hand-edits the file and
 *  drops it, a merge conflict resolves the wrong way, the file gets regenerated by
 *  something else entirely. When that happens silently, the whole cooperation
 *  convention (issue #61) goes dark with nothing saying so.
 *
 *  Only fires when there IS an identity to cooperate around (`cfg.identity` — mirrors
 *  every other identity-gated signal in this file, e.g. `identityStaleness`): a bare
 *  project with no identity has nothing for the block to be missing FROM, and gets no
 *  claim either way. Checks both CLAUDE.md and AGENTS.md — either carrying both
 *  delimiters is sufficient (matches `writeAgentInstructions`'s own "whichever one
 *  exists" choice), so a project that keeps its conventions in AGENTS.md instead of
 *  CLAUDE.md is never falsely flagged. Never affects exit code / tri-state status —
 *  purely informational, same as `staleness`. */
function agentBlockWarning(ROOT, cfg) {
  if (!cfg.identity) return null
  const hasBlock = (p) => {
    if (!fs.existsSync(p)) return false
    try { return hasAgentBlock(readProjectText(p)) }
    catch { return false }
  }
  if (hasBlock(path.join(ROOT, 'CLAUDE.md')) || hasBlock(path.join(ROOT, 'AGENTS.md'))) return null
  return 'agent-instruction block missing from CLAUDE.md/AGENTS.md — a coding agent working here won\'t self-enforce dna_inventory/dna_similar/dna_check. Run `dna agent-block` to restore it.'
}

/** Issue #160, warning 2 — an identity that only lives on one laptop (untracked, or
 *  excluded by a `.dna/` `.gitignore` catch-all — #93's Reviewer already flagged this
 *  exact failure mode) means CI and every other machine check nothing, silently: `dna
 *  check` still reports `pass`/`fail` locally with no hint that the record it's
 *  checking against isn't shared. `.dna/identity.yaml`'s path is NOT `ledgerDir`-
 *  configurable anywhere else in this codebase (readIdentity, `dna start`, `dna allow`,
 *  and `identityStaleness` above all hardcode `.dna/identity.yaml`) — this mirrors that
 *  same hardcoded path rather than inventing a config knob nothing else honours.
 *
 *  Isolation guarantee (CLAUDE.md): never a fabricated claim without git — silent when
 *  the project is in no repository (or git is not installed), mirroring `identityStaleness`'s
 *  own guard; a package below the top of a repository is asked about (#416). Silent when the
 *  file is genuinely tracked. A git that gave no answer is named (`could not ask git …`), not
 *  reported as untracked. */
/** Starts the sentence `identityTrackingWarning` returns when git gave no answer (doctor reads it). */
export const COULD_NOT_ASK_GIT = 'could not ask git'
export function identityTrackingWarning(ROOT) {
  return identityTracking(ROOT)?.message ?? null
}

/** `identityTrackingWarning` with what dna learned: `{ message, ignoredBy? }`, or null when
 *  silent. #416 review — `ignoredBy: { source, line, pattern }` is the rule git names
 *  (`git check-ignore -v`), as git prints it: `source` is read from the project root (a
 *  `.gitignore` above it is `../../.gitignore`). `null` when git said the file is ignored but
 *  not by which rule. */
export function identityTracking(ROOT) {
  const identityPath = path.join(ROOT, '.dna/identity.yaml')
  if (!fs.existsSync(identityPath)) return null
  const rel = '.dna/identity.yaml'
  // exit 1 is git's answer ("not tracked", "not ignored"); a timeout or a failure to run is not an answer
  const couldNot = (r) => ({ message: `${COULD_NOT_ASK_GIT} whether ${rel} is tracked: ${r.message}` })
  // #416 — below the top of a repository (a package of a monorepo) git is asked the same way,
  // from the project root, where `rel` is read. No repository, or no git installed, is silent as
  // before; git failing to say whether there is one is named.
  const tree = inWorkTree(ROOT)
  if (!tree.inside) return tree.place.status === 'git-error' && !tree.place.missing ? couldNot(tree.place) : null
  const t = gitTry(['ls-files', '--error-unmatch', '--', rel], ROOT)
  if (t.ok) return null
  if (t.status !== 1) return couldNot(t)
  // check-ignore refuses --literal-pathspecs; `rel` is a constant. #429 — it refuses every
  // GIT_*_PATHSPECS variable too ("pathspec magic not supported by this command"), so it runs
  // without them (`cleanPathspecEnv`): the same answer as without the variables.
  const IGNORE_GIT = { magicPathspecs: true, cleanPathspecEnv: true }
  const c = gitTry(['check-ignore', '--', rel], ROOT, IGNORE_GIT)
  if (!c.ok && c.status !== 1) return couldNot(c)
  if (!c.ok) return { message: `${rel} is untracked — add it (git add ${rel}) so CI and every other machine check the same record.` }
  // #416 review — which rule: `source NUL line NUL pattern NUL path NUL` (`-z` needs `--stdin`)
  const v = gitTry(['check-ignore', '-v', '-z', '--stdin'], ROOT, { ...IGNORE_GIT, input: `${rel}\0` })
  const [gitSource, line, pattern] = v.ok ? v.out.split('\0') : []
  // git names a relative source from the top of the work tree (`.gitignore`, `pkg/web/.gitignore`,
  // `.git/info/exclude`); below the top it is shown from the project root, as every other path
  // here is (`repoPlace`'s `top` and `here` are the real directories). An absolute one (a global
  // excludes file) is shown as it is.
  const place = tree.place
  const source = gitSource && place.status === 'subdir' && !path.isAbsolute(gitSource)
    ? path.relative(place.here, path.join(place.top, gitSource)).split(path.sep).join('/')
    : gitSource
  const ignoredBy = source && /^\d+$/.test(line ?? '') && pattern ? { source, line: Number(line), pattern } : null
  const by = ignoredBy ? `by the rule ${JSON.stringify(pattern)} (${source}, line ${line})` : `(git did not say by which rule${v.ok ? '' : `: ${v.message}`})`
  return { ignoredBy, message: `${rel} is git-ignored ${by}. identity.yaml is meant to be committed so CI and every other machine check the same record.` }
}
/** #416 review — a rule that ignores the whole `.dna/` directory (`.dna/`, `/.dna`, `.dna/*`,
 *  `**\/.dna/`): the catch-all `dna start` proposes to cut down to its ledger lines. */
export const isDnaCatchAll = (pattern) => /^(?:\/|\*\*\/)?\.dna(?:\/\**)?$/.test(pattern)

/** Issue #165, warning 1 — `inventory.dirs` (read by `dna inventory`/`dna similar`) and
 *  `rules.typography-role.allowFiles` (read at lint time, above, as `cfg.typographyAllow`)
 *  independently answer "where do components live?" and can drift: a directory added to
 *  one and not the other silently makes the inventory blind to real components while the
 *  lint rule still treats them as type primitives.
 *
 *  Directory entries only — a single-FILE allowlist entry (e.g. one typography barrel
 *  file) is not a component directory and is never reported; neither is an entry that
 *  doesn't exist on disk at all (nothing to be "covered"). "Covered" means an allowlist
 *  directory equals, or is nested under, an `inventory.dirs` entry — a parent dir in
 *  `inventory.dirs` covers every descendant, so listing a broad parent there is never
 *  flagged for its narrower children in `allowFiles`.
 *
 *  Silent when `inventory.dirs` is unset (that case already has its own "nothing to
 *  list" message from `dna inventory`/`dna similar`), when there's nothing directory-
 *  shaped in `allowFiles`, or when every allowlisted directory is already covered. Runs
 *  on every invocation (not `--audit`-gated) — same convention as `staleness`/
 *  `agentBlockWarning`, never affecting exit code or tri-state status. */
export function inventoryDriftWarning(ROOT, cfg) {
  const inventoryDirs = cfg.inventory?.dirs
  if (!inventoryDirs?.length) return null
  const allowFiles = cfg.rules?.['typography-role']?.allowFiles ?? []
  if (!allowFiles.length) return null
  // Normalise for comparison only, never resolved to an absolute path (no path.resolve):
  // backslashes → forward slashes, then `path.posix.normalize` collapses `a//b`, `a/./b`,
  // and a leading `./` (repeated — `././x` → `x`) the same way on both sides, so
  // two spellings of the same directory compare equal (e.g. a leading "./" vs none). A
  // trailing slash is stripped after. // generic-ok: doc-comment example path, not a leak
  // Never resolves `..` above the project root — normalize only collapses segments
  // within the given relative string, it has no base to escape.
  const norm = (p) => {
    const n = path.posix.normalize(String(p).replace(/\\/g, '/')).replace(/\/+$/, '')
    return n === '.' ? '' : n
  }
  const isDir = (p) => { try { return fs.statSync(path.join(ROOT, p)).isDirectory() } catch { return false } }
  const dirs = allowFiles.filter(isDir).map(norm)
  if (!dirs.length) return null
  const invNorm = inventoryDirs.map(norm)
  const covered = (d) => invNorm.some((i) => d === i || d.startsWith(i + '/'))
  const uncovered = dirs.filter((d) => !covered(d))
  if (!uncovered.length) return null
  return `typography-role.allowFiles has ${uncovered.length} director${uncovered.length === 1 ? 'y' : 'ies'} not covered by inventory.dirs: ${uncovered.join(', ')} — components here are invisible to \`dna inventory\`/\`dna similar\`.`
}

/** Issue #197 — the ONE shared tolerant JSONL reader for every ledger/log consumer in
 *  `core/` (this file's own decisions.jsonl dedupe read below, `deadLedgerPathsWarning`,
 *  `dna allow`'s own dedupe read in allow.mjs). Before #197 there were two independent
 *  readers of the same file (this file's own `readJsonl` and `deadLedgerPathsWarning`'s
 *  private copy) that could disagree about what counts as malformed — design law test 4.
 *
 *  `decisions.jsonl` is append-only and human/git-owned (same non-negotiable as
 *  identity.yaml — see CLAUDE.md and README's "What to commit"): a malformed line (a
 *  half-written line from an interrupted run, a hand edit, or — likely in practice,
 *  since the file is committed — an unresolved git merge conflict's `<<<<<<<`/
 *  `=======`/`>>>>>>>` marker lines) must never crash the reader, and the file itself is
 *  NEVER rewritten to "fix" it (the one exception: `dna start` updates a legacy built-in
 *  severity reason in place, `planLedgerReasonUpdates`, #472) — the bad line stays exactly where it is; only NEW
 *  decisions are ever appended, after it. A malformed line is reported back to the
 *  caller (file untouched) rather than silently dropped, so `dna check` can print a
 *  named, non-failing warning instead of either crashing (the pre-#197 bug) or silently
 *  losing the line from view (design law test 1/3).
 *
 *  A UTF-8 BOM (some editors/OSes prepend one) and CRLF line endings are normalized away
 *  before parsing — neither makes a line "malformed" on its own; only genuinely invalid
 *  JSON does. Blank lines are skipped, same as before #197.
 *
 *  Returns `{ entries, malformed }` (and `lines` with `withLines`, #361): `entries` is every successfully-parsed line (in
 *  file order); `malformed` is `[{ line, text, reason }]` (1-based line number, the raw
 *  line text with any CRLF trimmed, and the JSON parser's error message) for every line
 *  that failed to parse. */
// Issue #213 — a line can be perfectly valid JSON and still not be a decision: `{}`, `[]`,
// a bare string/number, or an object missing a string `type` (e.g. `{"rule":"a"}` with no
// `type` at all). `JSON.parse` succeeds on every one of these, so before #213 they were
// silently absorbed into `entries` and then either ignored by every consumer that reads
// `d.type`/`d.scope` (a `.filter` finding nothing simply drops them, unreported) or, worse,
// counted toward totals that assume every entry is a decision. Neither is acceptable under
// the design law: information (a line that IS present in the committed, human-owned ledger)
// must never disappear silently. Not a decision → does not go in the decision object it
// pretends to be → reported through the SAME `malformed` channel as a JSON parse failure,
// with a reason that says what actually went wrong, never rewritten, never counted as a
// decision by any consumer of `entries`.
const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)

/** Issue #257 — how much of a ledger is read from disk at a time. `readJsonlTolerant` used
 *  to read the whole file as one string; since the ledger is now WRITTEN in chunks it can
 *  be longer than a string can be, and a whole-file read of such a ledger throws
 *  `ERR_STRING_TOO_LONG` — in the run that wrote it and in every run after. */
export const LEDGER_READ_BYTES = 8 * 1024 * 1024

/** The lines of a UTF-8 file, exactly as `readFileSync(p, 'utf8').split('\n')` gives them
 *  — same text, same count, same order, the last one being whatever follows the final
 *  newline (empty when the file ends in one) — without ever holding more than one piece of
 *  `readBytes` bytes plus one unfinished line. A multi-byte character cut by a piece
 *  boundary is reassembled by the decoder, never read as two broken halves. */
function eachLineOf(p, readBytes, onLine) {
  const kind = fileKindProblem(p, Infinity) // #613: a FIFO hung this read
  if (kind) throw new UnsafeFileError(path.resolve(p), `${kind}, not a regular file — not read`)
  const fd = fs.openSync(p, 'r')
  try {
    const buf = Buffer.allocUnsafe(Math.max(1, readBytes))
    const decoder = new StringDecoder('utf8')
    let carry = ''
    const feed = (text) => {
      let from = 0, nl
      while ((nl = text.indexOf('\n', from)) !== -1) {
        onLine(carry + text.slice(from, nl)); carry = ''
        from = nl + 1
      }
      carry += text.slice(from)
    }
    for (let n; (n = fs.readSync(fd, buf, 0, buf.length, null)) > 0;) feed(decoder.write(buf.subarray(0, n)))
    feed(decoder.end())
    onLine(carry)
  } finally { fs.closeSync(fd) }
}

/** Collects ledger lines fed to `onLine` in file order; `done()` gives `{ entries, malformed }`. */
function jsonlCollector(withLines) {
  // #361 — `withLines`: `lines[i]` is the 1-based line `entries[i]` was read from, so a reader can name it
  const entries = [], malformed = [], lines = []
  let i = -1
  const onLine = (text) => {
    i++
    let rawLine = text
    if (i === 0 && rawLine.charCodeAt(0) === 0xfeff) rawLine = rawLine.slice(1) // strip UTF-8 BOM — not malformed
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine // CRLF — not malformed
    if (!line) return // blank line, skipped as before #197
    let parsed
    try { parsed = JSON.parse(line) }
    catch (e) { malformed.push({ line: i + 1, text: line, reason: e.message }); return }
    if (!isPlainObject(parsed) || typeof parsed.type !== 'string') {
      malformed.push({ line: i + 1, text: line, reason: 'valid JSON but not a decision (not an object with a string "type")' })
      return
    }
    entries.push(parsed)
    lines.push(i + 1)
  }
  return { onLine, done: () => ({ entries, malformed, ...(withLines ? { lines } : {}) }) }
}

export function readJsonlTolerant(p, { readBytes = LEDGER_READ_BYTES, withLines = false } = {}) {
  const c = jsonlCollector(withLines)
  if (fs.existsSync(p)) eachLineOf(p, readBytes, c.onLine)
  return c.done()
}

/** `readJsonlTolerant` for text already read (an old ledger, read once from its own descriptor). */
export function parseJsonlTolerant(text, { withLines = false } = {}) {
  const c = jsonlCollector(withLines)
  for (const line of text.split('\n')) c.onLine(line)
  return c.done()
}

// Git conflict markers — a malformed line starting with one of these gets a specific,
// actionable hint instead of the generic "not valid JSON" message (issue #197).
const CONFLICT_MARKERS = ['<<<<<<<', '=======', '>>>>>>>']
export function formatMalformedLedgerLine(relPath, m) {
  // Issue #213 — `reason` now covers two distinct failures: a JSON parse error (the
  // original #197 case) and a line that parsed fine but is not a decision object (a
  // bare `{}`/`[]`/string, or an object with no string `type`). Only the former is
  // actually invalid JSON, so the headline names the real problem instead of asserting
  // "not valid JSON" on a line that parsed successfully.
  const notADecision = m.reason.startsWith('valid JSON but not a decision')
  const base = notADecision
    ? `${relPath}:${m.line} ${m.reason} — skipped`
    : `${relPath}:${m.line} is not valid JSON — skipped`
  return CONFLICT_MARKERS.some((mk) => m.text.startsWith(mk))
    ? `${base} (unresolved merge conflict in the decisions ledger — resolve it and keep BOTH sides' entries)`
    : base
}

/** Issue #165, warning 2 — the decision ledger (`decisionsFile`, default
 *  `<ledgerDir>/decisions.jsonl`) is append-only and human-owned; this tool never prunes it and edits it in one case
 *  only (`dna start` updating a legacy built-in severity reason in place, #472) (same non-negotiable as the identity file — see CLAUDE.md). But an
 *  `ignore`-type decision's `scope` is the file path it was recorded against
 *  (`decide({ type: 'ignore', scope: file, ... })`, above), and that path can stop
 *  existing — the file was deleted, or moved (`git mv`) and the same ignore re-recorded
 *  under the new path, leaving the old entry as dead weight nobody is told about.
 *
 *  Only `ignore`-type decisions are path-checked: `severity`/`severity-change` scopes are
 *  a severity string (`"warn"`) or a transition (`"off→warn"`), and `allow` scopes are
 *  either a rule-scoped token (`--token-name`) or a severity string — none of those are
 *  paths, so they're never mistaken for one. `--audit`-only (unlike warning 1) so the
 *  fast pre-commit hook path stays quiet; a full-tree audit is the only run that has any
 *  business asserting a path is gone for good. */
export function deadLedgerPathsWarning(ROOT, decisionsPath, readOpts) {
  if (!fs.existsSync(decisionsPath)) return null
  // Malformed lines are reported elsewhere (runLint's own warning, computed from the
  // same reader over the same file) — this only needs the entries that DID parse.
  const { entries } = readJsonlTolerant(decisionsPath, readOpts)
  const scopes = [...new Set(entries.filter((d) => d.type === 'ignore' && typeof d.scope === 'string').map((d) => d.scope))]
  const dead = scopes.filter((s) => !fs.existsSync(path.join(ROOT, s)))
  if (!dead.length) return null
  const CAP = 8
  const shown = dead.slice(0, CAP).join(', ')
  const suffix = dead.length > CAP ? ` … and ${dead.length - CAP} more` : ''
  return `${dead.length} ledger entr${dead.length === 1 ? 'y' : 'ies'} reference paths that no longer exist: ${shown}${suffix}`
}

/** Issue #257 — the size limits on what one run writes and prints.
 *
 *  `LOG_CHUNK_CHARS`: the most text handed to the filesystem in one write. A run's log used
 *  to be `logLines.join('\n')` — ONE string — and a JavaScript string cannot exceed
 *  2^29 − 24 characters (about 537 million), so a run whose log text passed that (around
 *  two million entries at 250-odd characters each) died in the join with `RangeError:
 *  Invalid string length`, after doing all the work and before writing any of it: no log,
 *  no ledger, no state, no report. A run whose log fits in one chunk (about 30,000
 *  findings) is written with the same single append as before.
 *
 *  `FINDINGS_DISPLAY_CAP`: the most findings of ONE severity that are printed to the
 *  console (unless `dna check --all-findings`), or returned in the MCP `dna_check`
 *  payload. The rest are never dropped silently: the headline and the summary still carry
 *  the full counts, an explicit line (`findingsTruncated` on the payload) says how many
 *  were left out, and every one of them is in the log under this run's `runId`. */
export const LOG_CHUNK_CHARS = 8 * 1024 * 1024
export const FINDINGS_DISPLAY_CAP = 1000

/** Issue #279 (item 1) — true when the file at `filePath` exists, is not empty, and its last
 *  byte is not a newline: an earlier write stopped part-way through a line (a full disk, a
 *  killed process), or a hand edit left no final newline. Appending straight onto that would
 *  glue the next line to it and turn a good entry into a malformed one. */
function endsMidLine(filePath) {
  // Any failure here means "not known to end mid-line": an absent file has nothing to
  // continue, and one that cannot be read fails the append that follows, which names it.
  let fd
  try { fd = fs.openSync(filePath, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0)) } catch { return false } // #653: the real path, never a FIFO
  try {
    if (!fs.fstatSync(fd).isFile()) return false
    const size = fs.fstatSync(fd).size
    if (!size) return false
    const last = Buffer.alloc(1)
    fs.readSync(fd, last, 0, 1, size - 1)
    return last[0] !== 0x0a
  } catch { return false } finally { try { fs.closeSync(fd) } catch { /* already closed */ } }
}

/** Append `lines.join('\n') + '\n'` to `filePath` — the same bytes, in the same order —
 *  without ever building that whole string. Lines are grouped into chunks of at most
 *  `maxChunkChars` characters (a single longer line is its own chunk; a line is never
 *  split), and each chunk ends on a line boundary. One descriptor is opened for append, the
 *  chunks are written to it in order, and it is closed. Nothing is written for an empty list.
 *
 *  Issue #279 (review F3a) — written with `fs.writeSync`, which says how many bytes went
 *  in, so a failure can say exactly what reached the file. A write the system takes only
 *  part of is continued from where it stopped; when one fails, the error carries
 *  `linesWritten` — the caller's lines that are on disk whole, counted from the newlines
 *  that actually landed (the newline put before a torn last line, below, is not one of
 *  them) — and `partialLine`: whether the bytes that landed end part-way through a line. */
export function appendLinesChunked(given, lines, maxChunkChars = LOG_CHUNK_CHARS, opts = {}) {
  if (!lines.length) return
  // #653 — the real path, contained in the repository (or the user's ledger directory) when
  // `opts.root` is given, opened there with O_NOFOLLOW (core/safe-write.mjs)
  const filePath = writeTarget(opts.root ?? null, given, opts)
  // #279 — a file that ends part-way through a line gets a newline first, so that line stays
  // a line of its own (named as malformed by every reader) and nothing written now joins it.
  // A file that ends in a newline — every file this tool wrote whole — gets exactly the
  // bytes it always got.
  const prepended = endsMidLine(filePath)
  if (prepended) lines = ['', ...lines]
  let newlines = 0, partialLine = false
  const failed = (e) => {
    if (e && typeof e === 'object') { e.linesWritten = Math.max(0, newlines - (prepended ? 1 : 0)); e.partialLine = partialLine }
    return e
  }
  let fd
  try { fd = openForWrite(filePath, { append: true }) } catch (e) { throw failed(e) }
  const writePiece = (text) => {
    const buf = Buffer.from(text, 'utf8')
    for (let off = 0; off < buf.length;) {
      const n = fs.writeSync(fd, buf, off, buf.length - off)
      if (!(n > 0)) throw Object.assign(new Error(`the system took none of a ${buf.length - off}-byte write`), { code: 'EIO' })
      for (let i = off; i < off + n; i++) if (buf[i] === 0x0a) newlines++
      partialLine = buf[off + n - 1] !== 0x0a
      off += n
    }
  }
  try {
    let start = 0, size = 0
    for (let i = 0; i < lines.length; i++) {
      const len = lines[i].length + 1
      if (i > start && size + len > maxChunkChars) {
        writePiece(lines.slice(start, i).join('\n') + '\n')
        start = i; size = 0
      }
      size += len
    }
    writePiece(lines.slice(start).join('\n') + '\n')
  } catch (e) { throw failed(e) } finally { try { fs.closeSync(fd) } catch { /* closed */ } }
}

/** #443 — the value-skip reason for a font usage whose primary entry dna does not read. */
export const FONT_PRIMARY_UNREAD = 'font-primary-unread'

/** Issue #218 — tally value-level skips by their stable reason name. One helper so the
 *  headline addendum and the result payload can never count the same thing differently. */
function valueSkipsByReasonCounts(valueSkips) {
  const by = {}
  for (const s of valueSkips) by[s.reason] = (by[s.reason] || 0) + 1
  return by
}

// ── inline + block ignores ── the one reader: `runLint` below and `dna start` (which names
// the observed values an ignore already covers, #289) both call these ────────────
export function parseIgnore(line, kw) {
  const i = line.indexOf(kw); if (i < 0) return null
  const after = line.slice(i + kw.length)
  // Boundary check: `kw` must not be a prefix of a longer token — e.g.
  // `ds-lint-ignore-startle` must never be read as `ds-lint-ignore-start`. A real
  // marker is always followed by end-of-line, whitespace, or the start of a
  // comment-close (`*/`); anything else (a letter/digit/dash/underscore continuing
  // the token) means this is a different, longer identifier that merely starts with
  // `kw`, not a match.
  if (after && /^[A-Za-z0-9_-]/.test(after)) return null
  // #359 — `[\s\S]`, not `.`: on a CRLF line `.` stops at the `\r`, so `*/` was left in the
  // reason (`"a reason */"`), and that text reached the ledger and the identity's note
  let rest = after.replace(/\*\/[\s\S]*$/, '').trim(), reason = null
  const m = rest.match(/^(.*?)\s*(?:—|--|:)\s*(.+)$/); if (m) { rest = m[1].trim(); reason = m[2].trim() }
  return { rules: rest ? new Set(rest.split(/[\s,]+/).filter(Boolean)) : 'ALL', reason }
}
/** Issue #361 — the line ignore `dna check` honours for `rule` on a line, and where its comment
 *  is: `{ d, rel, via }`, `rel` the comment's line relative to the finding's (-1 for
 *  `ds-lint-ignore-next-line` on the line above, 0 for `ds-lint-ignore-line`). The one reader
 *  `matchIgnore` is built on, so the comment named as in use is the one that suppressed. */
const namesRule = (rules, rule) => rules === 'ALL' || (Array.isArray(rule) ? rule.some((r) => rules.has(r)) : rules.has(rule)) // #558: `rule` may be a list (judge.mjs `ignoreNames`)
/** Review of #558 — the rule name an ignore that matched `names` (a rule, or `ignoreNames`' list) is
 *  recorded under in the ledger: the finding's rule when the comment names it (or all rules), else the
 *  old rule name the comment holds (the alias). The ledger's key is rule + file + reason, and doctor
 *  finds a ledger entry's comment by that rule: an entry under a name the comment does not hold would
 *  be called "the comment is gone" while the comment is right there. */
export const ignoredRuleName = (rules, names) => (!Array.isArray(names) ? names : rules === 'ALL' ? names[0] : names.find((r) => rules.has(r)) ?? names[0])
export function lineIgnoreAt(rule, sameLine, prevLine) {
  for (const [d, rel, via] of [[parseIgnore(prevLine, 'ds-lint-ignore-next-line'), -1, 'next-line'], [parseIgnore(sameLine, 'ds-lint-ignore-line'), 0, 'line']])
    if (d && namesRule(d.rules, rule)) return { d, rel, via }
  return null
}
export const matchIgnore = (rule, sameLine, prevLine) => lineIgnoreAt(rule, sameLine, prevLine)?.d ?? null

// ── block ignores: ds-lint-ignore-start <rules> — <reason> … ds-lint-ignore-end ────
// One documented reason can cover several related declarations (issue #166) — the
// two line-scoped forms above cover exactly one declaration each. Same rule-list/
// reason grammar as the line forms (reused via parseIgnore), and works in any
// comment syntax the line forms work in, since matching is plain substring search
// on the line text, not comment-aware.
//
// Computed over the file's WHOLE line array, never scope()'s per-line subset —
// block membership is a full-file structural fact. A block's `start` marker can sit
// outside a diff hunk while a changed line inside the block still needs to see it;
// computing blocks from only the diff-visible lines would silently break that case.
//
// Nesting is unsupported by design (issue #166: "not included"): a `start` seen
// while a block is already open is reported as an error and does not open a second
// block — the original block keeps working. An unterminated `start` (no `end`
// before EOF) and a stray `end` (no open block) are also reported as errors, each
// with file:line, and — per design law test 3 — never suppress anything: only a
// marker pair that actually closes is pushed into `blocks`.
//
// "Absorb" hardening (post-review follow-up): paired start/end markers cannot fully
// rule out an unrelated later `end` closing an unterminated earlier `start` — that
// reads as a perfectly well-formed block to a naive parser, silently swallowing
// everything between them. Two mitigations:
//   (a) Ownership: `ds-lint-ignore-end` may itself name a rule list, exactly like
//       `-start`. When BOTH the start and this end explicitly name rules, they must
//       match as sets — a mismatch means this end almost certainly belongs to a
//       DIFFERENT, unrelated start than the one it just closed. Reported as an error
//       and the block suppresses nothing. An end with no rule list (or a start with
//       no rule list) still closes the nearest open start unconditionally — backward
//       compatible with every existing block.
//   (b) Visibility: every block that actually suppressed >=1 finding is summarized
//       in the run output and on the result object (`ignoreBlocks`) — see the
//       collection loop below and the summary print — so a block that silently
//       swallowed dozens of lines is obvious at a glance instead of invisible.
export function parseBlocks(lines) {
  const blocks = [], errors = []
  let open = null
  const setsEqual = (a, b) => a.size === b.size && [...a].every((x) => b.has(x))
  for (let i = 0; i < lines.length; i++) {
    const lineNo = i + 1, line = lines[i]
    const start = parseIgnore(line, 'ds-lint-ignore-start')
    const end = parseIgnore(line, 'ds-lint-ignore-end')
    if (start) {
      if (open) errors.push({ line: lineNo, message: `ds-lint-ignore-start nested inside block opened at line ${open.line} — nesting is not supported, close it first` })
      else open = { line: lineNo, rules: start.rules, reason: start.reason }
    }
    if (end) {
      if (!open) {
        errors.push({ line: lineNo, message: 'ds-lint-ignore-end with no matching ds-lint-ignore-start' })
      } else {
        const openNamed = open.rules !== 'ALL', endNamed = end.rules !== 'ALL'
        if (openNamed && endNamed && !setsEqual(open.rules, end.rules)) {
          errors.push({ line: lineNo, message: `ds-lint-ignore-end names ${[...end.rules].join(', ')} but the open block (line ${open.line}) names ${[...open.rules].join(', ')} — mismatched ownership, this block suppresses nothing` })
        } else {
          blocks.push({ startLine: open.line, endLine: lineNo, rules: open.rules, reason: open.reason, suppressed: 0 })
        }
        open = null
      }
    }
  }
  if (open) errors.push({ line: open.line, message: 'ds-lint-ignore-start never closed with a matching ds-lint-ignore-end before end of file' })
  return { blocks, errors }
}
export const matchBlock = (rule, lineNo, blocks) => {
  for (const b of blocks) if (lineNo >= b.startLine && lineNo <= b.endLine && namesRule(b.rules, rule)) return b
  return null
}

/**
 * Issue #289 — is this colour literal, at this site, covered by an ignore `dna check`
 * would honour? Asked of the checker's own pieces, not a second reading of comments:
 * `judge` (core/judge.mjs, #519) says which rules `dna check` would raise on the item (a rule set to `off`
 * raises none), and `matchIgnore`/`matchBlock`/`parseBlocks` (core/lint.mjs, the very
 * functions `runLint` suppresses with) say whether each one is ignored there. Covered
 * means at least one finding and every one of them ignored. Per-file line splits and
 * block tables are cached for the run.
 * Issue #282 — lives here, beside the functions it asks, because the unreviewed-values
 * backlog (core/backlog.mjs) asks the same question of a spacing, radius or font-size usage.
 * Issue #359 — and of a colour, family and font usage; `site.reasoned` (set when the site
 * is covered) says whether every ignore covering it carries a reason, which is what makes
 * an ignore a decision there.
 */
export function makeSiteReader(cfg, model) {
  const files = new Map()
  return (file, src, it) => {
    let f = files.get(file)
    if (!f) { const lines = src.split('\n'); f = { lines, blocks: parseBlocks(lines).blocks }; files.set(file, f) }
    const site = { file, line: it.line, ignored: null }
    const rules = judge(it, model, cfg).map((v) => v.rule).filter((r) => (cfg.rules[r]?.severity ?? 'off') !== 'off')
    let via = null, reasoned = true
    for (const rule of rules) {
      const lineIg = matchIgnore(ignoreNames(rule, it.kind), f.lines[it.line - 1] || '', f.lines[it.line - 2] || '')
      const ig = lineIg || matchBlock(ignoreNames(rule, it.kind), it.line, f.blocks)
      if (!ig) return site
      via ??= { via: lineIg ? 'inline' : 'block', reason: ig.reason }
      if (!ig.reason) reasoned = false
    }
    site.ignored = via
    // #359 — every one of those ignores carries a reason: the usage is a recorded decision
    // (core/backlog.mjs). An ignore without one still suppresses; it decides nothing.
    if (via) site.reasoned = reasoned
    return site
  }
}

/**
 * Issue #361 — the ignore comments of the scanned files, and what each one does. Asked of the
 * checker's own pieces, as `makeSiteReader` is: `judge` for the findings an item raises (a
 * rule set to `off` raises none), and `lineIgnoreAt` / `matchBlock` / `parseBlocks` for which
 * comment `dna check` suppresses each one with — the first line ignore, else the block. A
 * comment is one `ds-lint-ignore-next-line` or `ds-lint-ignore-line` marker, or one closed
 * `ds-lint-ignore-start` … `-end` block (an unclosed or mismatched marker is the
 * `ds-lint-ignore-syntax` warning's, and suppresses nothing).
 *
 * `contexts` are `{ cfg, model }` pairs as the rules read them (`prepareRuleConfig`). The
 * first is the project as `dna check` checks it: a finding a comment suppresses there counts in
 * its `suppressed`. The others (dna doctor passes the backlog's "as without the observations",
 * core/backlog.mjs) count in `decides`: there the comment covers a usage of a value `dna start`
 * recorded from usage, which is what decides that value when the comment has a reason (#359).
 *
 * An accumulator, fed like the backlog: `add(file, src, items)` with each scanned file's
 * resolved items — a file whose text holds no `ds-lint-ignore` costs one substring search —
 * and `add(file, null, items)` for more items of a file already fed (the font-stack
 * declarations `dna check` judges at the end of its scan). `result()` → the comments, in the
 * order the files were fed and by line: `{ file, line, via: 'next-line' | 'line' | 'block',
 * end? (a block's last line), rules: 'ALL' | [rule], reason, suppressed, decides }`.
 */
export function makeIgnoreAccount(contexts, { contextFor = null } = {}) {
  const files = new Map()
  const on = (cfg, r) => (cfg.rules?.[r]?.severity ?? 'off') !== 'off'
  const readFile = (file, src) => {
    const lines = src.split('\n')
    const byLine = new Map()
    const markers = []
    lines.forEach((text, i) => {
      for (const [kw, via] of [['ds-lint-ignore-next-line', 'next-line'], ['ds-lint-ignore-line', 'line']]) {
        const d = parseIgnore(text, kw)
        if (!d) continue
        const m = { file, line: i + 1, via, rules: d.rules === 'ALL' ? 'ALL' : [...d.rules], reason: d.reason, suppressed: 0, decides: 0 }
        byLine.set(`${i + 1}:${via}`, m)
        markers.push(m)
      }
    })
    const blocks = parseBlocks(lines).blocks.map((b) => {
      const m = { file, line: b.startLine, via: 'block', end: b.endLine, rules: b.rules === 'ALL' ? 'ALL' : [...b.rules], reason: b.reason, suppressed: 0, decides: 0 }
      markers.push(m)
      return { ...b, marker: m }
    })
    // the lines a comment can cover: the next line, its own line, a block's range
    const covers = (n) => byLine.has(`${n - 1}:next-line`) || byLine.has(`${n}:line`) || blocks.some((b) => n >= b.startLine && n <= b.endLine)
    markers.sort((a, b) => a.line - b.line)
    return { lines, byLine, blocks, markers, covers }
  }
  return {
    add(file, src, items) {
      let f = files.get(file)
      if (!f) {
        if (src == null || !src.includes('ds-lint-ignore')) return
        f = readFile(file, src)
        files.set(file, f)
      }
      if (!f.markers.length) return
      // #692 — the first context is `dna check`'s for THIS file: a file a scoped allow covers is judged with it
      const own = contextFor?.(file) ?? null
      const ctxs = own ? [own, ...contexts.slice(1)] : contexts
      for (const it of items) {
        if (it.computed || !f.covers(it.line)) continue
        ctxs.forEach(({ cfg, model }, ci) => {
          // refs carry only prefer-semantic, and `dna check` skips them while it is off
          if (it.kind === 'ref' && !on(cfg, 'prefer-semantic')) return
          // as `makeDecisionReader` asks it (core/backlog.mjs): a hex argument of a colour call as the literal it is
          const asked = ci && it.argumentOf ? { ...it, argumentOf: undefined } : it
          for (const v of judge(asked, model, cfg)) {
            if (!on(cfg, v.rule)) continue
            const names = ignoreNames(v.rule, it.kind) // #558
            const lineIg = lineIgnoreAt(names, f.lines[it.line - 1] || '', f.lines[it.line - 2] || '')
            const m = lineIg ? f.byLine.get(`${it.line + lineIg.rel}:${lineIg.via}`) : matchBlock(names, it.line, f.blocks)?.marker
            if (!m) continue
            if (ci === 0) m.suppressed++
            else m.decides++
          }
        })
      }
    },
    // #368 — findings that are not judged item by item (`{ line, rule }`: unknown-utility,
    // contradicting-utilities, judged per class string); counted in `dna check`'s context only
    addFindings(file, src, findings) {
      let f = files.get(file)
      if (!f) {
        if (src == null || !src.includes('ds-lint-ignore')) return
        f = readFile(file, src)
        files.set(file, f)
      }
      for (const v of findings) {
        if (!on(contexts[0].cfg, v.rule)) continue
        const lineIg = lineIgnoreAt(v.rule, f.lines[v.line - 1] || '', f.lines[v.line - 2] || '')
        const m = lineIg ? f.byLine.get(`${v.line + lineIg.rel}:${lineIg.via}`) : matchBlock(v.rule, v.line, f.blocks)?.marker
        if (m) m.suppressed++
      }
    },
    result() { return [...files.values()].flatMap((f) => f.markers) },
  }
}

/** Issue #361 — the fields `dna check` derives on its config before any rule reads it, in one
 *  place: `runLint` calls it, and so does `dna doctor`, which must ask the rules the question
 *  `dna check` asks them. Mutates and returns `cfg`. */
export function prepareRuleConfig(cfg) {
  cfg.allowedFamilies = new Set(cfg.identity?.families?.length ? cfg.identity.families : cfg.rules['color-family-allowlist']?.allowedFamilies ?? [])
  // Shared by `typography-role` and `builtin-type-size` (#164) — one list of "these
  // files ARE the type primitives", not the same paths configured twice per rule.
  cfg.typographyAllow = cfg.rules['typography-role']?.allowFiles ?? []
  // "The identity declares a type scale" — the precondition for `builtin-type-size`
  // (#164). Read from the IDENTITY's own `scales.type`, not model.fontTokens (which also
  // unions CSS-scanned font sizes): a flat project that declared no type scale has
  // nothing to bypass, and the rule must stay silent rather than invent a scale from
  // incidental CSS.
  cfg.hasTypeScale = Object.keys(cfg.identity?.type ?? {}).length > 0
  return cfg
}

/** Issue #361 — the ignores with no reason that suppress a finding of `dna check`
 *  (`makeIgnoreAccount`'s first context): they still suppress in 0.2.x, but the headline is
 *  not plain ✓ while one does (ADR-0005), and from 0.3.0 they will not suppress. */
export const unreasonedSuppressing = (comments) => comments.filter((c) => !c.reason && c.suppressed > 0)
export const IGNORE_WHERE = (c) => `${c.file}:${c.line}${c.via === 'block' ? `–${c.end}` : ''}`
export const IGNORE_KEYWORD = { 'next-line': 'ds-lint-ignore-next-line', line: 'ds-lint-ignore-line', block: 'ds-lint-ignore-start' }
export const UNREASONED_FUTURE = 'from dna 0.3.0 an ignore with no reason will no longer suppress'
export const unreasonedSuffix = (n) => (n ? `${n} ignore${n === 1 ? ' has' : 's have'} no reason` : '')

// Issue #282 — `off-grid-spacing`'s options resolved onto `cfg`, as one function: `runLint`
// calls it, and so does `dna doctor`'s unreviewed-values check (core/backlog.mjs), which
// must ask the rule's own question with the rule's own inputs. Needs the built model.
export function resolveSpacingRule(cfg, model) {
  // off-grid-spacing scale mode (opt-in, default off — see rules.mjs). Precedence for
  // the declared scale, most specific wins:
  //   1. an explicit array in the rule config itself — `"off-grid-spacing": { "mode":
  //      "scale", "scale": [4, 8, 12, 16, 24, 32] }` — a per-lint-run override.
  //   2. failing that, `.dna/identity.yaml`'s own `scales.spacingScale` (model.spacingScale,
  //      below) — extracted by `dna start` from a project's own Tailwind theme.spacing/
  //      extend.spacing, or hand-authored — the single durable source of truth.
  //   3. failing that, `.dna/identity.yaml`'s `scales.declaredScale` (model.declaredScale,
  //      below — issue #124) — CSS custom-property values `dna start` captured as real
  //      lengths that aren't colors (e.g. a plain-CSS `--scale00: 0px` spacing/radius
  //      scale). Lower precedence than spacingScale because it's raw, unreviewed
  //      extraction (may mix spacing and radius steps) rather than a curated Tailwind
  //      theme.spacing config — but still a real declared signal, worth using over a bare
  //      grid check when it's the only scale source a plain-CSS project has.
  //   4. failing all three, falls back to plain grid-divisibility (rules.mjs's `onGrid`)
  //      — a half-configured opt-in never silently goes permissive.
  // Unset/`"grid"` mode (the default) never reads any of this and is byte-identical to
  // the pre-existing behaviour.
  cfg.offGridSpacingMode = cfg.rules['off-grid-spacing']?.mode ?? 'grid'
  cfg.offGridSpacingScale = cfg.offGridSpacingMode === 'scale' && Array.isArray(cfg.rules['off-grid-spacing']?.scale)
    ? new Set(cfg.rules['off-grid-spacing'].scale)
    : null
  // Issue #281 — `exceptions`: the always-legal px values (see rules.mjs). The rule's own
  // default when the option is absent or is not an array; an array is taken as written
  // (`[]` = none), keeping only its px numbers of 0 or more — what is left out, and a
  // value that is not a list, are named (`spacingExceptionProblems`, #291).
  cfg.offGridSpacingExceptions = new Set((Array.isArray(cfg.rules['off-grid-spacing']?.exceptions)
    ? cfg.rules['off-grid-spacing'].exceptions
    : DEFAULT_CONFIG.rules['off-grid-spacing'].exceptions).filter(isSpacingException))
  // model.spacingScale is only non-null once buildModel has read identity/theme.spacing
  // — the fallback (step 2 above) can only be wired up after this point.
  if (cfg.offGridSpacingMode === 'scale' && !cfg.offGridSpacingScale && model.spacingScale) {
    cfg.offGridSpacingScale = model.spacingScale
  }
  // issue #124 — third fallback rung, only reached when neither an explicit rule-config
  // array nor identity's spacingScale is present.
  if (cfg.offGridSpacingMode === 'scale' && !cfg.offGridSpacingScale && model.declaredScale) {
    cfg.offGridSpacingScale = model.declaredScale
  }
}

// ── ghost-tokens usage evidence ── read by `dna check --audit`'s ghost-tokens rule and by
// `dna doctor`'s decisions check (#361), which calls an allow for a token this evidence calls
// used "stale" — the two must never disagree about what counts as use ────────────────────

/** ALIAS CONSUMPTION: a primitive referenced by another token's DEFINITION
 *  (--text-primary: var(--green-700)) is consumed, even with zero direct usage — counting
 *  only direct usage makes every aliased primitive in a tiered system look dead. (The
 *  resolver rightly skips custom-property decls for value-linting, so definition-side refs
 *  must be collected here.)
 *  Issue #241 — read through the parser, like every other stylesheet scan: only
 *  custom-property declarations' values are searched, so `var(--x)` inside a comment
 *  (`/* --a: var(--x); *\/`, `// --a: var(--x)`) or a quoted string / `url(...)` never
 *  counts as consumption, and a value can't run across a `}`. Every STYLESHEET_RE type is
 *  covered (`.pcss` included). Shared contract with `dna start`'s `inferTiers` (the
 *  definition-side counterpart): the same `sanitizeValueForColorScan` and the same name
 *  capture (`varRefNames`, core/custom-props.mjs — since #262 the one name rule
 *  `model.varDefs` is built with too), so start and check agree on what a definition
 *  consumes and a name this scan marks used is a name `varDefs` can hold.
 *  → a Map, name → where it is first consumed: `{ file, line, by }` (`by` the declaring
 *  property). A token source it cannot read or parse is passed to `onSkip(rel, reason, e)`. */
export function ghostAliasConsumption(ROOT, cfg, onSkip = () => {}) {
  const used = new Map()
  for (const f of expandGlobs(cfg.tokenSources || [], ROOT).filter((f) => STYLESHEET_RE.test(f))) {
    const rel = path.relative(ROOT, f)
    let text
    try { text = readProjectText(f) } catch (e) { onSkip(rel, 'unreadable', e); continue }
    let sheet
    try { sheet = parseStylesheet(f, text) }
    catch (e) { onSkip(rel, 'parse-error', e); continue }
    walkStyleDecls(f, sheet, (decl) => {
      if (!isCustomPropDecl(decl.prop)) return
      for (const name of varRefNames(sanitizeValueForColorScan(stripCssComments(decl.value, { remove: true })))) {
        if (!used.has(name)) used.set(name, { file: rel, line: decl.source?.start?.line ?? null, by: decl.prop })
      }
    })
  }
  return used
}

/** #299 — the files whose usages count: the roots of the normalised `includePaths` entries,
 *  walked by the shared walk (each file once, `node_modules` never). `excludePaths` is not
 *  applied: a token an excluded file uses is still a used token. */
export function ghostUsageFiles(ROOT, scope) {
  return scanFiles(ROOT, { includePaths: scope.include.map((p) => p.split('/')[0]) })
}

/** Each token a file's resolved items use, into `used` (name → its first `{ file, line }`). */
export function noteTokenUsage(used, file, items, stemUses = null, notAsked = null) {
  for (const d of items) {
    if (!d.token) continue
    // #480 — a class read as a Tailwind 4 theme colour through its stem (`shadow-md` → --color-md)
    // is a use only when Tailwind makes it from the colour: with `stemUses` (dna check), it waits
    // there for Tailwind's answer, class → first place; without (dna doctor, which does not ask
    // Tailwind), a size-like stem is not counted, as dna check does when Tailwind cannot be asked,
    // and is kept in `notAsked` (token → class → first place) so the caller can say so
    const stem = d[THEME_STEM]
    if (stem != null) {
      if (stemUses) {
        if (!stemUses.has(d.token)) stemUses.set(d.token, new Map())
        const byClass = stemUses.get(d.token)
        if (!byClass.has(d.raw)) byClass.set(d.raw, { file, line: d.line ?? null, stem })
        continue
      }
      if (sizeLikeStem(stem)) {
        if (notAsked) {
          if (!notAsked.has(d.token)) notAsked.set(d.token, new Map())
          if (!notAsked.get(d.token).has(d.raw)) notAsked.get(d.token).set(d.raw, { file, line: d.line ?? null, stem })
        }
        continue
      }
    }
    if (!used.has(d.token)) used.set(d.token, { file, line: d.line ?? null })
  }
}

/** Config files (tailwind.config.*) are not stylesheets and are not covered by the alias
 *  scan: a `var(--x)` reference found there only SUPPRESSES a ghost warning, so an unreadable
 *  one can at worst make a token look more dead (a false warn), never hide a real finding —
 *  kept best-effort and silent.
 *  A `var(--x)` reference in config is a genuine consumption of the token, INCLUDING when
 *  wrapped in `hsl(var(--x))` — the shadcn/ui composition pattern (`colors: { primary:
 *  "hsl(var(--primary))" }`) that #151 made a first-class recognized colour (#153).
 *  Issue #263 — the names the config references, read ONCE (asking per token re-scanned the
 *  whole config text: quadratic). → a Map, name → the first config file referencing it. */
export function ghostConfigRefs(ROOT, cfg) {
  const refs = new Map()
  for (const f of expandGlobs(cfg.tokenSources || [], ROOT).filter((f) => /\.config\./.test(f))) {
    let text
    try { text = readProjectText(f) } catch { continue }
    for (const name of varRefNames(text)) if (!refs.has(name)) refs.set(name, path.relative(ROOT, f))
  }
  return refs
}

// Issue #257 — three options only the CLI or a test passes:
//   `allFindings` (`dna check --all-findings`): print every finding, no cap.
//   `capNoticeToStderr`: when a severity is capped, ALSO write its "N more … not printed"
//     line to stderr. The CLI sets it when stdout is not a terminal, so the notice
//     survives `dna check | grep ERROR`, which filters both the headline and the stdout
//     copy away. Never set by the MCP server (its payload carries `findingsTruncated`).
//   `limits` ({ logChunkChars, ledgerReadBytes, findingsDisplayCap }) overrides the size
//     limits above, so the regression test can exercise the chunked write and read
//     without generating gigabytes.
/** `dna check`'s lint step for `root`. Issue #330 — runs with the typescript looked up for
 *  that root (the project's own first, then dna's: core/ts-capability.mjs). */
export async function runLint(opts = {}) {
  return withParseCache(() => withRepoPlaceCache(() => withProjectTypescript(opts.root ?? process.cwd(), () => withReadGuard(opts.root ?? process.cwd(), () => lintIn(opts))))) // #613: every project file read through one guard
}

async function lintIn({ root = process.cwd(), audit = false, base = 'HEAD', configPath, allFindings = false, capNoticeToStderr = false, limits = {}, fixes = false, ledger: keepLedger = true, stateOnly = false, staged = false, identityText = null, pure = false } = {}) {
  const ROOT = root
  // Issue #330 — which typescript reads this run's JS/TS files. `note` is set only when the
  // project's own copy could not be used and dna's was: printed with the path warnings.
  const tsState = activeTypescript()
  const logChunkChars = limits.logChunkChars ?? LOG_CHUNK_CHARS
  const findingsDisplayCap = allFindings ? Infinity : limits.findingsDisplayCap ?? FINDINGS_DISPLAY_CAP
  const ledgerReadOpts = { readBytes: limits.ledgerReadBytes ?? LEDGER_READ_BYTES }
  let cfg
  try {
    cfg = loadConfig(ROOT, configPath, { identityText })
  } catch (e) {
    // Explicit --config path named and not found (#214) — a loud, named failure, never a
    // silent fallback to defaults. Mirrors the unresolvable-`base` failure shape just
    // below: printed with console.error, exit 1, nothing written (no logs/ledgers/state).
    if (e instanceof ConfigNotFoundError) {
      const msg = e.message // #399: "config file not found: <path>", or the default path's own wording
      console.error(`✗ ${msg}`)
      return { code: 1, status: 'error', errors: [], warnings: [], staleness: null, error: msg, pathWarnings: [], ...(e.kind === 'not-a-file' && !e.explicit ? { configFailed: true } : {}) }
    }
    // #356 — a config that is not valid JSON: one named line, exit 1, nothing written.
    // `configFailed` tells `dna check` the later steps would only repeat this line.
    if (e instanceof ConfigInvalidError) {
      const msg = `${e.message} — nothing was checked`
      console.error(`✗ ${msg}`)
      return { code: 1, status: 'error', errors: [], warnings: [], staleness: null, error: msg, pathWarnings: [], configFailed: true }
    }
    throw e
  }
  // No identity → no check ran. Say so, write NOTHING (no logs, no ledgers, no state —
  // nothing should exist on disk before an identity does), and never print a green tick.
  // Machine-readable status: 'no-identity', never 'clean'.
  if (!cfg) { dnaLog(NO_IDENTITY_MSG); return { code: 0, status: 'no-identity', errors: [], warnings: [], staleness: null } }
  // No explicit --config, and the default ds-lint.config.json isn't there either — say so
  // once, plainly, rather than silently applying built-in defaults with nothing printed
  // (#214). Never an error: an identity-only project with no JSON config is a fully
  // supported, valid setup (see loadConfig's doc comment).
  if (cfg.configFile?.source === 'defaults') dnaLog('  ℹ no ds-lint.config.json — built-in defaults')
  // Issue #692 — the identity entries legal in some files only (`in`, core/allow-scope.mjs): every
  // file is judged with the identity WITHOUT them; a file one covers, with them (`scopedContextFor`)
  const allowScoped = scopedEntries(cfg.identity)
  const identityRecorded = cfg.identity // every entry, scoped ones too: what is recorded (the unreviewed-values backlog asks that, as `dna doctor` does)
  if (allowScoped.length) cfg.identity = projectWideIdentity(cfg.identity, allowScoped)
  // Diff-mode only (audit walks the tree directly, no git dependency) — verify `base`
  // actually resolves BEFORE any diff is attempted. An unresolvable ref must never fall
  // through to `scope()` producing zero files, which would render identically to a
  // genuine no-op (see `baseRefResolves` above).
  let baseProblem = audit ? null : baseRefProblem(ROOT, base)
  // #557 (ADR-0006 §4) — a staged run (the pre-commit hook) judges the index against HEAD, never the
  // working tree: untracked files are not read, and a file is read as its staged blob. On the first
  // commit of a repository there is no HEAD: said in one line, and every staged value is judged as new
  const stagedRun = staged && !audit
  let noBase = false
  if (baseProblem && stagedRun && base === 'HEAD' && unbornHead(ROOT)) {
    noBase = true; baseProblem = null
    dnaLog('  ℹ no base: this is the first commit (no HEAD yet), so every staged value is judged as new')
  }
  if (baseProblem) {
    const msg = baseProblem
    console.error(`✗ ${msg}`)
    return { code: 1, status: 'error', errors: [], warnings: [], staleness: null, error: msg, pathWarnings: [] }
  }
  const sev = (r) => cfg.rules[r]?.severity ?? 'off'
  // A typo'd includePaths/excludePaths entry (e.g. "srcc" instead of "src") previously
  // produced output identical to a genuinely-empty project — the reason given was
  // silently wrong. Named, up-front warnings so a broken config never presents as a
  // clean/empty codebase. #299 — `scopeProblems` (core/scope.mjs), which `dna doctor`
  // reports too: an entry holding a glob character is told entries are not patterns.
  const pathWarnings = scopeProblems(ROOT, cfg)
  // Issue #198 — same treatment for a `rules` key that names no real rule: a misspelled
  // rule used to be indistinguishable from a rule that simply found nothing.
  const ruleWarnings = [...unknownRuleWarnings(cfg.rulesMerge?.unknown, cfg.rulesMerge?.malformed, defaultRulesFor(currentEngine(cfg))), ...notOnEngineWarnings(cfg.rulesMerge?.notOnEngine), ...spacingExceptionProblems(cfg.rules).map((p) => `config rule ${p}`), ...readNearMatch(cfg).problems, ...readClassHelpers(cfg).problems, ...readVariantModules(cfg).problems, ...learnConfigProblems(cfg).filter((p) => currentEngine(cfg) !== 'learned' || p !== readLearnConfig(cfg).closedProblem), ...(currentEngine(cfg) === 'learned' ? readVendoredConfig(cfg).problems : [])] // #367, #473, #482, #539, #589
  // #692 — an `in` path dna does not read covers no file: named, never silently dropped
  for (const sc of allowScoped) for (const pr of sc.problems) pathWarnings.push(`identity ${sc.rule}: \`in\` path ${JSON.stringify(pr.path)} is not read (${pr.why}) — it covers no file; \`dna doctor\` lists it`)
  const logPathWarnings = () => { for (const w of [...pathWarnings, ...ruleWarnings]) dnaLog(`  ⚠ ${w}`) }
  prepareRuleConfig(cfg) // #361: the same derived fields `dna doctor` asks the rules with
  const ledgerDir = cfg.ledgerDir || '.dna'
  // #316 — `{ notChecked }` (git timed out / output too large) is not staleness: it is printed
  // as its own line and returned as `stalenessNotChecked` (the reason), never as `staleness`
  const stalenessOutcome = identityStaleness(ROOT, cfg)
  const staleness = stalenessOutcome?.notChecked ? null : stalenessOutcome
  const stalenessNotChecked = stalenessOutcome?.notChecked ? stalenessOutcome.reason : null
  // #429 — and what to do about it, the fix `dna doctor` gives (`stalenessNotCheckedFix`)
  const stalenessNotCheckedFixText = stalenessOutcome?.notChecked ? stalenessNotCheckedFix(stalenessOutcome) : null
  // #350 — token-source patterns staleness could not count: one ⚠ line, `stalenessNotCounted`
  const stalenessUncounted = stalenessNotCounted(ROOT, cfg)
  const agentBlockWarningMsg = agentBlockWarning(ROOT, cfg)
  const identityTrackingWarningMsg = identityTrackingWarning(ROOT)
  // Issue #229 — a key written more than once in identity.yaml. The parser resolves it
  // FIRST-wins (the declared authority, given the writer's declared → observed → adopted
  // order) and records every occurrence; this is where the human is told, by key, line and
  // value, instead of one of the values quietly losing. Informational like the other
  // warnings here — never changes status or exit code.
  const identityDuplicateKeys = cfg.identity?.duplicateKeys ?? []
  // Issue #291 — a `scales.type` / `scales.radius` / adopted or observed value with no px
  // (`"50%"`, `"1.5em"`): not a step, so it legalises nothing. Named with the duplicate
  // keys, on the same terms: informational, on every run.
  const identityUnreadValues = cfg.identity?.unreadValues ?? []
  // Issue #276 — text in identity.yaml the parser does not take in at all (a line under no
  // block it reads, a field it does not carry, text after an entry's closing brace …). One
  // line here, with the count and where the first one is; `dna doctor` lists them. Never
  // changes status or exit code.
  const identityUnreadText = cfg.identity ? unreadIdentityText(cfg.identity) : []
  const logIdentityDuplicateKeys = () => {
    for (const d of identityDuplicateKeys) dnaLog(`\n  ⚠ duplicate identity key ${describeDuplicateKey(d)}`)
    for (const u of identityUnreadValues) dnaLog(`\n  ⚠ identity value ${describeUnreadValue(u)}`)
    if (identityUnreadText.length) dnaLog(`\n  ⚠ identity: ${identityUnreadText.length} piece${identityUnreadText.length === 1 ? '' : 's'} of text in .dna/identity.yaml dna does not read (the first on line ${identityUnreadText[0].line}) — it affects nothing here and \`dna start --force\` does not write it back; \`dna doctor\` lists ${identityUnreadText.length === 1 ? 'it' : 'them'}`)
  }
  const inventoryDriftWarningMsg = inventoryDriftWarning(ROOT, cfg)
  // Issue #253 — a theme config (`tailwind.config.*`) that exists and could not be
  // executed. The theme's colour names, type steps and spacing steps are then simply
  // absent from the model: a class that relies on one is not recognised as a token and
  // is not checked as one, and with a theme-only type or spacing scale there is nothing
  // to enforce — which used to end in a bare `✓ ds-lint clean`. Named like the alias-scan
  // skips below (#241) and kept apart from `coverageSkips` for the same reason: a token
  // source need not be inside includePaths, so it must not enter the
  // `examined + skipped === matched` reconciliation.
  // Issue #261 — read from the model (`themeConfigSkips`), the one account every command
  // reports, and it now also holds `config-not-read`: a further theme config that matched
  // the token sources and was not the one executed.
  const model = await buildModel(cfg, ROOT)
  const configLoadSkips = themeConfigSkips(model)
  const configLoadFailed = configLoadSkips.filter((s) => s.reason === CONFIG_LOAD_ERROR).length
  const configNotRead = configLoadSkips.filter((s) => s.reason === CONFIG_NOT_READ).length
  const sectionsNotRead = configLoadSkips.filter((s) => s.reason === THEME_SECTION_NOT_READ).length // #277
  // Issue #328 — a W3C design token (DTCG) file among the token sources that was not read (not
  // valid JSON, not DTCG, unreadable): its tokens are in no scale this run enforces. Named like
  // the theme config above, outside the file-coverage reconciliation for the same reason.
  const tokenFileSkips = tokenSourceFileSkips(model)
  // ...and a name declared twice with two different values (a DTCG file against a CSS custom
  // property, the theme or another DTCG file): one value is enforced, the other is not
  const tokenConflictSkips = tokenConflicts(model)
  // #328 — mode pairs (core/dtcg.mjs): a legitimate setup, nothing skipped, so never on the
  // headline and never in `skipped`; carried on the result as a top-level `tokenModes`
  const tokenModes = model.dtcg?.modes ?? []
  // Issue #362 (ADR-0005) — identity entries whose `from` is not `code` keep their value across
  // `dna start --force`; one the code declares with another value (the definition `dna start`
  // reads: tokenScopes, then the dark-mode rule) is named on ONE ⚠ line, every run, like
  // staleness — never part of status, exit code or findings. `pinnedValues` (`{ pinned,
  // notCompared }`) is on the result when there is one; `dna doctor` lists each with the fix.
  let pinned
  try { pinned = pinnedValues(ROOT, cfg, model) } catch (e) { pinned = { pinned: [], notCompared: [], error: e.message } }
  const pinnedLine = pinnedValuesLine(pinned)
  const pinnedResult = () => (pinned.pinned.length || pinned.notCompared.length || pinned.error ? { pinnedValues: pinned } : {})
  // Issue #664 — the identity's `from: code` entries the code now declares with another value (a
  // rebrand, a token edit): ONE ⚠ line with the count, a few examples and the refresh command. It
  // takes the place of the commit-count staleness paragraph (`identityStaleness`, kept on the
  // result): one notice, the specific one. Never part of status, exit code or findings, and never
  // a write: the identity changes only on `dna start --force`.
  let outOfDate
  try { outOfDate = identityOutOfDate(cfg, model) } catch (e) { outOfDate = { changed: [], added: [], notCompared: 0, error: e.message } }
  const outOfDateLine = identityOutOfDateLine(outOfDate)
  const outOfDateResult = () => identityOutOfDateResult(outOfDate)
  // #664 review — a staged run (the hook) judges the index, but the sources read the working tree:
  // a declaration may only hold a staged value at warn when no token source has an unstaged or
  // untracked edit and its own file is clean (`cleanForStaged`): an unstaged token edit never relaxes
  // a staged commit. Asked of git only when there is something to hold.
  const holdOutOfDate = audit || currentEngine(cfg) === 'learned' || !(outOfDate.changed.length || outOfDate.added?.length) ? () => null
    : outOfDateHold(outOfDate, stagedRun ? cleanForStaged(ROOT, model) : undefined)
  const logStaleness = () => {
    if (outOfDateLine) dnaLog(`\n  ⚠ ${outOfDateLine}`)
    if (!stalenessOutcome || (outOfDateLine && !stalenessOutcome.notChecked && !outOfDate.error)) return
    // #664 — the values were compared and none changed: the count on one short ℹ line, not the
    // "findings may be stale" paragraph agents learned to skip (kept in --json `staleness` and doctor)
    // #723 — the one staleness test and message `dna doctor` gives too (`identityFreshness`)
    const fresh = stalenessOutcome.notChecked ? null : identityFreshness(stalenessOutcome, outOfDate)
    if (fresh) dnaLog(`\n  ${fresh.state === 'stale' ? '⚠' : 'ℹ'} ${fresh.line}`)
    else dnaLog(`\n  ⚠ ${stalenessOutcome.message}`)
  }
  resolveSpacingRule(cfg, model)
  // Issue #368 — unknown-utility / contradicting-utilities (core/utility-classes.mjs): the class
  // strings of the lines in scope, the class names the scanned stylesheets define, and the
  // stylesheets Tailwind 4 may start from. Nothing is collected while both rules are off (or,
  // without a Tailwind setup, not in the table at all).
  const utilOn = { unknown: sev(UNKNOWN_UTILITY) !== 'off', contradicting: sev(CONTRADICTING_UTILITIES) !== 'off' }
  const utilAny = utilOn.unknown || utilOn.contradicting
  const utilStrings = [], utilFiles = new Map(), utilStylesheets = []
  const utilDefined = { names: new Set(), prefixes: new Set() }
  // #721 — an old-engine rule the config turns on that the learned engine does not honour (core/closed-axes.mjs):
  // named like a utility rule that could not run — its own line, `rulesNotRun` in --json, and a `⚠` headline
  const closedCfg = currentEngine(cfg) === 'learned' ? readClosedAxes(cfg) : null
  const engineNotRun = closedCfg ? [
    ...(closedCfg.problem ? [{ rule: 'learn.closed', reason: CLOSED_NOT_READ, detail: `${closedCfg.problem}; every axis is read as open, except what the old-engine rules the config turns on close` }] : []), // #721 review: fail loud
    ...closedCfg.notHonoured.map((n) => ({ rule: n.rule, reason: ENGINE_NOT_RUN, detail: notHonouredDetail(n), severity: n.severity, open: n.open })),
  ] : []
  let utilNotRun = [...engineNotRun]
  // Issue #282 — the unreviewed-values backlog (core/backlog.mjs): counted here, listed by
  // `dna doctor`. Whether a value is settled by an ignore depends on every usage of it, so
  // the count is taken from the coverage pass below — the one pass that resolves every
  // scanned file whatever the mode — and is therefore the same in a diff run as in an
  // audit. Rides on the result only when there is a backlog; the CLI prints its one line
  // after every step has run (bin/dna.mjs). Never part of status, exit code or findings.
  // #692 — a scoped allow is a decision too: the backlog reads the recorded identity, and a spacing
  // step adopted for some files counts as adopted there (as `dna doctor` reads it)
  const scopedSpacing = allowScoped.filter((e) => e.axis === 'spacing').map((e) => Math.abs(entryPx(e.entry.value) ?? NaN)).filter(Number.isFinite)
  const unreviewed = unreviewedValues(identityRecorded, scopedSpacing.length ? { ...model, spacingAdopted: new Set([...(model.spacingAdopted ?? []), ...scopedSpacing]) } : model, cfg, makeSiteReader)
  // Issue #361 — every ignore comment of the scanned files and what it suppresses, fed by the
  // same coverage pass (every scanned file, in every mode): an ignore with no reason that
  // suppresses a finding turns the headline ⚠ (ADR-0005), whichever lines a diff run checks.
  const ignoreAccount = makeIgnoreAccount([{ cfg, model }], { contextFor: (f) => scopedContextFor(f) }) // #692: a scoped file with its own system
  const unreviewedResultOf = () => { const b = unreviewed.result(); return b.total ? { unreviewedValues: { total: b.total, counts: b.counts, summary: unreviewedSummary(b) } } : {} }
  // Issue #473 — the class expressions the JS/TS resolver saw and could not read (an unknown
  // helper, a `cva` / `tv` not imported from its package), fed by the same coverage pass (every
  // scanned file, in every mode), so `dna doctor`'s list is the same set. Rides on the result
  // only when there is one; the CLI prints one closing line. Never a finding, never the exit code.
  const unreadClass = []
  // #518 — what the readers saw and could not read (`{ file, line, construct, reason }`, ADR-0006
  // §1); carried to `check --json`'s lint `stepResults[].unread`. #587 — the CSS-in-JS styling
  // (core/css-in-js.mjs), each entry naming its library. `factsRead`: the facts the same pass read,
  // what the headline weighs the unread blocks against.
  const unreadFacts = []
  let factsRead = 0
  const unreadResultOf = () => (unreadFacts.length ? { unread: unreadFacts } : {})
  // #519 — one file through its reader, then bind: the bound facts, and the reader's `unread`
  // #521 — through the run's parse cache: a file is read once however many passes ask for it
  const readAndBind = (r, f, src) => { const res = cachedRead(r, f, src, readerOpts(model)); return { items: bindRead(res, model), unread: res.unread, facts: res.facts } }
  const unreadClassResultOf = () => { const u = unreadClassSummary(unreadClass); return u ? { unreadClassExpressions: { total: u.total, counts: u.counts, summary: u.summary } } : {} }
  // Issue #298 — which few values cause most `off-grid-spacing` findings: this run's
  // findings of that rule (not the ignored ones), tallied by the value each is about — its
  // MAGNITUDE, the number `dna allow spacing` takes. `offGridTopValues` below turns the
  // tally into one closing line, on the result only under its condition.
  const offGridValues = new Map()
  const offGridResultOf = () => { const t = offGridTopValues(offGridValues, sev('off-grid-spacing')); return t ? { offGridTopValues: t } : {} }
  const isHandled = (f) => !!resolverFor(f, cfg)
  // #299 — the one scope (core/scope.mjs): entries normalised, each file once.
  const scanScopeNow = scanScope(cfg, ROOT)
  const inIncluded = (f) => inScanPaths(f, cfg, scanScopeNow)
  // Diff mode: ask git for the changed files now, so a git that did not answer ends the run
  // with a named error before anything else is written — never an empty scope.
  let scopeMap = null
  // #500 — every changed file inside includePaths, read by a resolver or not: a diff run that
  // checked nothing tells "no changed file dna reads" (exit 0) from "changed files dna is meant
  // to read were not examined" (exit 2) by these
  const diffChanged = new Set()
  // #554 — per file, the lines of hunks that removed nothing (pure additions), and #556 the added
  // lines of a mixed hunk that no removed line is the edit of (learned engine only): the count-rose
  // tie-break takes them as new first (core/count-rose.mjs `rankOf`)
  const diffAddedOnly = new Map()
  // #555 — renamed files (new path → old path, project-relative), and the changed files that lost
  // lines (a deleted file among them): where a key that rose may have fallen (core/count-rose.mjs)
  const diffRenamed = new Map()
  const testRenamedIn = [] // #641: renames out of a test path, judged as new files
  // #642 — files moved into the project from outside it (a monorepo package checked alone): new path →
  // `{ from, src }` (the source, named from the top of the repository, and its base text); and the
  // closing line's lists (`compared`: `{ from, to }`; `asNew`: `{ from, to, reason }`)
  const movedInBase = new Map()
  const movedIn = { compared: [], asNew: [], held: 0, heldErrors: 0 }
  const diffRemoved = new Set()
  // #589 (ADR-0006 "Vendored copies") — learned engine only: the vendored directories (shadcn's
  // `components.json` `aliases.ui`, config `vendored.dirs`), or null. The old engine reads none.
  const vendored = currentEngine(cfg) === 'learned' ? findVendored(ROOT, cfg) : null
  const vendoredOn = !!vendored?.on && vendored.dirs.length > 0
  // #557 — a staged run: file → `{ src }` | `{ problem }` (the index's blob), or null (not in the index)
  const stagedSrc = new Map()
  // #557 review — a staged run: the files the index holds (NFC, as git names them), or null. The
  // pass over every scanned file reads only these, so an untracked or ignored file is never read
  let indexFiles = null
  // the text of a file: the staged blob when this run judges the index, else the working tree
  const readSrc = (f) => {
    const s = stagedSrc.get(f)
    if (s?.src !== undefined) return s.src
    if (s?.problem) throw new Error(s.problem)
    return readProjectText(path.join(ROOT, f))
  }
  // #416 — names a diff gave outside the project (below the top of a repository), and where the project sits there
  const outsideProject = []
  let diffPrefix = ''
  if (!audit) {
    try { scopeMap = scope() } catch (e) {
      if (!e.gitProblem) throw e
      console.error(`✗ ${e.gitProblem}`)
      return { code: 1, status: 'error', errors: [], warnings: [], staleness: null, error: e.gitProblem, pathWarnings: [] }
    }
    if (outsideProject.length) pathWarnings.push(outsideProjectLine(outsideProject, diffPrefix))
  }

  // ── logs ───────────────────────────────────────────────────────────────────
  const logPath = resolveLedgerPath(ROOT, cfg.logFile || `${ledgerDir}/log.jsonl`)
  // #279 (item 1) — best effort here; if the directory cannot be made, the write below
  // fails and is named (`writeLedgerFile`), instead of a stack trace before any work.
  try { makeDirFor(ROOT, logPath) } catch { /* named at write time; #653: never made on the way to a refused place */ }
  const runId = `${new Date().toISOString()}#${process.pid}`
  const logLines = []
  const log = (e) => logLines.push(JSON.stringify({ ts: new Date().toISOString(), runId, ...e }))

  // ── decision ledger (trust changes, with reasons — deduped, append-only) ───
  const decisionsPath = resolveLedgerPath(ROOT, cfg.decisionsFile || `${ledgerDir}/decisions.jsonl`)
  const statePath = statePathFor(ROOT, { ...cfg, ledgerDir })
  try { makeDirFor(ROOT, decisionsPath) } catch { /* named at write time (#279, #653) */ }
  const decisions = [], undocumented = []
  const decide = (d) => { decisions.push(d); if (!d.reason) undocumented.push(d) }
  // #400 — a state.json that exists and cannot be used is named (once, below), not read as empty in silence
  const { state: prevState, problem: stateProblem } = readStateReport(ROOT, statePath)
  const stateWarningMsg = stateProblem ? stateUnreadableLine(ledgerLabel(ROOT, cfg, statePath), stateProblem) : null
  const prevSev = prevState.severities || {}
  // Issue #213 — severity bookkeeping (the ledger AND state.json.severities) must only
  // ever see KNOWN default rules. `cfg.rules` also carries `rulesMerge.unknown` (a config
  // key matching no real rule, e.g. a typo like "ghost-toknes") and `rulesMerge.malformed`
  // (a known rule whose config entry is not an object) verbatim — see mergeRules above —
  // so that nothing the human wrote disappears from `cfg.rules` itself. But those two sets
  // are NOT rules that run; iterating them here previously wrote a `severity`/
  // `severity-change` decision (with `reason: null`) for a name that will never match a
  // real rule again, which both pollutes the ledger with a permanent phantom entry and
  // trips the "decision(s) with NO reason" warning for something `unknownRuleWarnings`
  // (the `ruleWarnings` line, already computed above) already reports by name. Restricting
  // to `DEFAULT_CONFIG.rules` keys is the fix: it is the actual "rules that can run" set,
  // and it is exactly what `unknownRuleWarnings`'s own "known rules: …" listing uses.
  // (#284 — and only the ones in this project's table: `IDENTITY_GATED_RULES`.)
  const knownRuleNames = Object.keys(defaultRulesFor(currentEngine(cfg))).filter((r) => Object.hasOwn(cfg.rules, r)) // #540: the engine's table
  const curSev = Object.fromEntries(knownRuleNames.map((r) => [r, sev(r)]))
  const firstRun = Object.keys(prevSev).length === 0
  // Issue #198 — exactly the rules the per-rule merge switched on: a default this config
  // does not name, whose merged severity is not `off`. Not "any rule with no prior ledger
  // state": a config with no `rules` key always got the full default table, on this version
  // and every earlier one, so nothing about it became visible and its ledger must stay
  // byte-identical to before. (A brand-new default rule arriving for such a config is
  // recorded no differently than it was before this change — a separate, pre-existing gap.)
  const mergeActivated = new Set(cfg.rulesMerge?.activated || [])
  for (const r of knownRuleNames) {
    const from = prevSev[r], to = curSev[r], reason = cfg.rules[r]?.severityReason || null
    if (firstRun) { if (to !== 'error') decide({ type: 'severity', rule: r, scope: to, reason }) }
    // Issue #198 — a rule with no previous ledger state that the config never mentioned is
    // NEWLY VISIBLE: the per-rule merge made it appear, nobody changed a severity. Recording
    // it as `severity-change` would be a lie (there is no `from`), and recording one per
    // merged rule would flood the ledger on the single upgrade run. So: one plain `severity`
    // decision, only for the rules that actually became ACTIVE (`to !== 'off'`) — the same
    // set the upgrade notice names — and never again, because `curSev` is written to
    // state.json below, giving every rule a `from` from the next run onward.
    else if (from === undefined) {
      if (mergeActivated.has(r)) decide({ type: 'severity', rule: r, scope: to, reason: reason || NEWLY_VISIBLE_REASON })
    }
    else if (from !== to) decide({ type: 'severity-change', rule: r, scope: `${from}→${to}`, reason })
  }

  // ── one-time `rules` merge upgrade notice (#198) ───────────────────────────
  // Gated on four things, each deliberate:
  //   • the config actually has a `rules` key — without one the defaults always applied,
  //     nothing changed, and there is nothing to announce (silent, as today);
  //   • the merge activated at least one rule not already announced — a config naming
  //     every rule is unaffected and stays silent;
  //   • this project ran BEFORE: `state.json` or the committed `decisions.jsonl` exists.
  //     A project that has never been checked at all never lived under the old replace
  //     semantics, so there is no upgrade to report;
  //   • the committed ledger carries no `rules-merge` marker for those rules yet.
  //
  // Round 3, D5 — why the marker has to be in the LEDGER, not only in state.json. Round 2
  // gated on `state.json || decisions.jsonl`, which made a project CREATED on this build
  // lie about itself: run 1 was silent (neither file) but wrote `decisions.jsonl`, so the
  // next machine with no `state.json` — a teammate's clone, CI, a wiped `.dna/` — saw a
  // ledger, concluded "ran before", and printed "it used to REPLACE the built-in rule
  // table … silently off", which was never true for that project. Inventing history is
  // the same fabrication the design law forbids anywhere else.
  //
  // So the record goes into `decisions.jsonl`, which is COMMITTED (see the README's "What to
  // commit"), and it records WHAT IS RUNNING, not what was announced — see
  // RULES_MERGE_MARKER_TYPE for why (round 4, D7). Every teammate and CI then agree on what
  // has already been seen, and a project born on this build records the marker on its silent
  // first run, so it can never be handed a story about an upgrade it never went through.
  // `rulesNoticeShown` in state.json is KEPT as a secondary, local mirror of the same set: it
  // costs one key and still suppresses a repeat if the ledger is redirected or hand-pruned.
  // The ledger marker is the authority; state.json is belt-and-braces.
  //
  // Tracking is PER RULE, not one-shot: the marker names the rules it covers, so a default
  // rule added in a future release is not silently swallowed by an old marker — it is
  // announced on its own, and only it.
  const noticeShown = Array.isArray(prevState.rulesNoticeShown) ? prevState.rulesNoticeShown : []
  const activatedRules = cfg.rulesMerge?.activated || []
  // The rules this project is actually running: DEFAULT rule names only (a consumer's
  // unrecognized key is carried in `cfg.rules` but is not a rule), severity not `off`.
  const runningDefaults = knownRuleNames.filter((r) => sev(r) !== 'off')
  // #279 (item 1) — a ledger that exists and cannot be READ (permissions, a directory where
  // the file should be) is named like a failed write, and nothing is appended to it: without
  // its entries every decision would look new and be written again.
  let ledgerReadError = null
  const { entries: existingDecisions, malformed: malformedDecisionLines } = (() => {
    try { return readJsonlTolerant(decisionsPath, ledgerReadOpts) }
    catch (e) { ledgerReadError = e; return { entries: [], malformed: [] } }
  })()
  const announcedInLedger = rulesAnnouncedInLedger(existingDecisions)
  const seenBefore = (r) => announcedInLedger.has(r) || noticeShown.includes(r)
  const ranBefore = !firstRun || fs.existsSync(decisionsPath)
  const newlyActivated = ranBefore ? activatedRules.filter((r) => !seenBefore(r)) : []
  const rulesUpgradeNoticeText = newlyActivated.length ? formatRulesUpgradeNotice(cfg.rules, newlyActivated, (() => { const l = ledgerLabel(ROOT, cfg, decisionsPath); return path.isAbsolute(l) ? l : l.split(path.sep).join('/') })()) : null
  // #665 — a check writes no ledger line, so "shown once per repository" is, until `dna check --audit --record`, shown once per machine (state.json)
  const rulesUpgradeNotice = rulesUpgradeNoticeText && !keepLedger && stateOnly ? `${rulesUpgradeNoticeText}\n  Shown once on this machine (it is kept in state.json); \`dna check --audit --record\` also records it in the ledger, so it is shown once on every clone.` : rulesUpgradeNoticeText
  const rulesNoticeShown = [...new Set([...noticeShown, ...runningDefaults])]
  // Written on EVERY run — with or without a `rules` key — whenever the ledger does not yet
  // cover every currently-running default rule, printed or not. Gating it on the `rules` key
  // was D7's root cause: a project checked for months without one had nothing on record, so
  // the day it added a `rules` key to set `allowedFamilies`, six rules that had been running
  // the whole time were announced as newly active. `none` only when no default rule runs.
  const markerNeeded = !runningDefaults.every((r) => announcedInLedger.has(r))
    || !existingDecisions.some((d) => d?.type === RULES_MERGE_MARKER_TYPE)
  const rulesMergeMarker = markerNeeded
    ? {
        type: RULES_MERGE_MARKER_TYPE,
        scope: runningDefaults.length ? [...runningDefaults].sort().join(',') : 'none',
        reason: RULES_MERGE_MARKER_REASON,
      }
    : null

  // ── #642: files moved in from outside the project ──────────────────────────
  // The files the diff adds (`added`, project-relative) that git pairs, over the whole repository,
  // with a file deleted outside the project: when that source is an ordinary source file, the file is
  // compared with it at the base, as a rename inside the project is (#555): its changed lines are the
  // rename's hunks, and the counts at the base are the source's (`movedInBase`). Otherwise it stays a
  // new file, named with why. core/moved-in.mjs; the source name only ever goes back to git.
  function movedInto(map, added, prefix, testKind) {
    const diffBase = stagedRun ? ['--cached'] : [base]
    const found = outsideRenames(ROOT, diffBase, added, (n) => fromTop(n, prefix))
    if (found.problem) { movedIn.problem = found.problem; return }
    const asNew = (p, reason) => movedIn.asNew.push({ from: p.from, to: p.to, reason })
    const candidates = []
    for (const p of found.pairs) {
      const refused = modeRefusal(p.srcMode, p.dstMode) ?? sourcePathRefusal(p.from)
      if (refused) asNew(p, refused)
      else if (!isHandled(p.from)) asNew(p, 'a file type dna does not read')
      else if (testKind(p.from) === 'test' && testKind(p.to) !== 'test') testRenamedIn.push({ from: p.from, to: p.to }) // #641: out of a test path, a new file
      else candidates.push(p)
    }
    if (!candidates.length) return
    const rev = baseRevision(ROOT, base)
    const bl = rev.problem ? { problem: rev.problem } : baseBlobs(ROOT, rev.rev, candidates.map((p) => p.from), { fullTree: true })
    if (bl.problem) { for (const p of candidates) asNew(p, `the base cannot be read (${bl.problem})`); return }
    const texts = blobTexts(ROOT, [...bl.blobs.values()])
    const ok = []
    for (const p of candidates) {
      const blob = bl.blobs.get(p.from)
      const t = blob ? texts.get(blob.sha) : null
      if (!blob) asNew(p, 'not in the base')
      else if (!t || t.problem) asNew(p, t?.problem ?? 'git cat-file gave no text')
      else { const marker = generatedMarker(t.src); if (marker) asNew(p, `generated at the base ("${marker}")`); else ok.push({ ...p, src: t.src }) }
    }
    if (!ok.length) return
    const h = renameHunks(ROOT, diffBase, ok, prefix, DIFF_FLAGS)
    if (h.problem) { for (const p of ok) asNew(p, h.problem); return }
    for (const p of ok) {
      const f = h.files.get(p.to)
      if (!f) { asNew(p, 'git did not pair the two paths again'); continue }
      // #642 review — the file stays judged in full (every line is in `map`, as for a new file): its
      // values were never judged against this folder's system. The rename's hunks only rank which
      // uses are new (`diffAddedOnly`) and which keyless findings sit on a changed line (`changed`)
      if (f.addedOnly.size) diffAddedOnly.set(p.to, f.addedOnly); else diffAddedOnly.delete(p.to)
      if (f.removed) diffRemoved.add(p.to)
      movedInBase.set(p.to, { from: p.from, src: p.src, changed: f.lines })
      movedIn.compared.push({ from: p.from, to: p.to })
    }
  }

  // ── scope: which files, which lines ────────────────────────────────────────
  function scope() {
    const renameTestCfg = readTestFilesConfig(cfg)
    const renameTestKind = (f) => (currentEngine(cfg) === 'learned' ? testFileKind(f, renameTestCfg)?.kind ?? null : null)
    if (audit) {
      const map = {}
      for (const f of scanFiles(ROOT, cfg)) if (isHandled(f)) map[f] = 'ALL'
      return map
    }
    const map = {}
    // #555 — the learned engine asks git for renames whatever `diff.renames` says; the old engine's diff is as it was
    // #557 — a staged run diffs the index against HEAD (`--cached`; no HEAD: against nothing), not the working tree
    const lists = stagedRun
      ? gitChangeLists(ROOT, ['diff', '--cached', ...DIFF_FLAGS, ...(currentEngine(cfg) === 'learned' ? ['--find-renames'] : []), '--unified=0'], scanScopeNow.include, undefined, { untracked: false })
      : gitChangeLists(ROOT, ['diff', ...DIFF_FLAGS, ...(currentEngine(cfg) === 'learned' ? ['--find-renames'] : []), '--unified=0', base], scanScopeNow.include)
    if (lists.problem) throw Object.assign(new Error(lists.problem), { gitProblem: lists.problem })
    diffPrefix = lists.prefix
    const [diff, untracked] = lists.outs
    // untracked: `ls-files` names them from the project root already (#416)
    for (const f of untracked.split('\0').filter(Boolean)) {
      if (inIncluded(f)) diffChanged.add(f) // #500
      if (isHandled(f) && inIncluded(f)) map[f] = 'ALL'
    }
    let cur = null, ln = 0, addedOnly = false
    // #556 — a hunk that edits a line and adds another: the added lines no removed line is the edit
    // of are the real additions (core/count-rose.mjs `unpairedAdded`); flushed at each hunk's end
    // #556 review — the learned engine's only (the old engine never reads `diffAddedOnly`): no cost there
    const pairing = currentEngine(cfg) === 'learned'
    let hunkRemoved = [], hunkAdded = [], hunkFile = null
    const flushHunk = () => {
      if (pairing && hunkFile && hunkRemoved.length && hunkAdded.length) {
        for (const i of unpairedAdded(hunkRemoved, hunkAdded.map((a) => a.text))) { if (!diffAddedOnly.has(hunkFile)) diffAddedOnly.set(hunkFile, new Set()); diffAddedOnly.get(hunkFile).add(hunkAdded[i].ln) }
      }
      hunkRemoved = []; hunkAdded = []
    }
    // #555 — header state: the old name (`--- a/…`), `rename from`, and the file a removed line is from
    let inHeader = false, oldName = null, renameFrom = null, removedFrom = null
    // #642 — the files this diff adds (`--- /dev/null`), learned engine below the top of a repository only:
    // where a file moved in from outside the project may be
    const findMovedIn = currentEngine(cfg) === 'learned' && !!lists.prefix && !noBase
    const addedFiles = new Set()
    let newFile = false
    const headerName = (text, strip) => { const n = gitUnquote(text.replace(/\t$/, '')); return n === null ? null : fromTop(strip ? n.slice(2) : n, lists.prefix) }
    for (const line of diff.split('\n')) {
      if (line.startsWith('diff --git ')) { flushHunk(); hunkFile = null; inHeader = true; oldName = null; renameFrom = null; removedFrom = null; newFile = false }
      else if (inHeader && line.startsWith('rename from ')) renameFrom = headerName(line.slice(12), false)
      // #555 review — only a rename from a file dna scans: one out of an excluded folder (or of a type no
      // resolver reads) brings in values dna never counted, so it is compared as a new file
      else if (inHeader && line.startsWith('rename to ')) { const to = headerName(line.slice(10), false); if (to !== null && renameFrom !== null && inIncluded(renameFrom) && isHandled(renameFrom)) { if (renameTestKind(renameFrom) === 'test' && renameTestKind(to) !== 'test') { testRenamedIn.push({ from: renameFrom, to }); if (isHandled(to) && inIncluded(to)) map[to] = 'ALL' } /* #641: out of a test path: a new file, as out of an excluded folder */ else diffRenamed.set(to, renameFrom) } }
      else if (inHeader && (line.startsWith('--- a/') || line.startsWith('--- "a/'))) oldName = headerName(line.slice(4), true)
      else if (inHeader && line.startsWith('+++ ')) removedFrom = line === '+++ /dev/null' ? oldName : headerName(line.slice(4), true)
      else if (inHeader && line === '--- /dev/null') newFile = true // #642
      else if (line.startsWith('@@')) { flushHunk(); inHeader = false }
      else if (!inHeader && removedFrom !== null && line.startsWith('-')) { diffRemoved.add(removedFrom); if (pairing) hunkRemoved.push(line.slice(1)) }
      // git ends a header whose path holds a space with a TAB, and C-quotes a name holding `"`, `\`, a tab or a newline: `+++ "b/a\"b.css"` (#301)
      // #416 — the name is from the top of the repository: made project-relative (`fromTop`), or named as outside the project
      if (line.startsWith('+++ b/') || line.startsWith('+++ "b/')) { const name = gitUnquote(line.slice(4).replace(/\t$/, '')); const top = name === null ? null : name.slice(2); cur = top === null ? null : fromTop(top, lists.prefix); if (top !== null && cur === null) outsideProject.push(top); if (cur !== null && inIncluded(cur)) diffChanged.add(cur); if (cur === null || !(isHandled(cur) && inIncluded(cur))) cur = null; else if (map[cur] !== 'ALL') map[cur] = map[cur] || new Set(); if (findMovedIn && newFile && cur !== null && map[cur] instanceof Set) addedFiles.add(cur) }
      else if (line.startsWith('@@')) { hunkFile = cur; const m = line.match(/\+(\d+)(?:,(\d+))?/); ln = m ? +m[1] : 0; addedOnly = /^@@ -\d+,0 /.test(line) }
      else if (cur && map[cur] !== 'ALL' && line.startsWith('+') && !line.startsWith('+++')) { if (addedOnly) { if (!diffAddedOnly.has(cur)) diffAddedOnly.set(cur, new Set()); diffAddedOnly.get(cur).add(ln) } else if (pairing) hunkAdded.push({ ln, text: line.slice(1) }); map[cur].add(ln++) }
      else if (cur && line.startsWith(' ')) ln++
    }
    flushHunk()
    if (findMovedIn && addedFiles.size) movedInto(map, addedFiles, lists.prefix, renameTestKind)
    // #557 — the staged blob of every file this run judges or compares (the added/changed ones and the
    // ones that lost lines), read from the index with one `ls-files -s` and one `cat-file --batch`
    // #557 review — and of every scanned file whose working tree differs from the index (`ls-files -m`,
    // a deleted one included), so the pass over every file reads what is staged there too
    if (stagedRun) {
      const listed = (flag) => { const r = gitTry(['ls-files', '-z', flag, '--', ...scanScopeNow.include], ROOT); if (!r.ok) throw Object.assign(new Error(r.message), { gitProblem: r.message }); return r.out.split('\0').filter(Boolean) }
      indexFiles = new Set(listed('--cached').map(nfc))
      const unstaged = listed('--modified')
      const want = [...new Set([...Object.keys(map), ...diffRemoved, ...unstaged].filter((f) => typeof f === 'string' && inIncluded(f) && isHandled(f)))]
      const sb = stagedBlobs(ROOT, want)
      if (sb.problem) throw Object.assign(new Error(sb.problem), { gitProblem: sb.problem })
      const texts = blobTexts(ROOT, [...sb.blobs.values()].filter((b) => !b.problem), 'in the index')
      for (const f of want) {
        const b = sb.blobs.get(f)
        if (!b) stagedSrc.set(f, null) // not in the index (a deletion)
        else if (b.problem) stagedSrc.set(f, { problem: b.problem })
        else { const t = texts.get(b.sha); stagedSrc.set(f, t?.src !== undefined ? { src: t.src } : { problem: t?.problem ?? 'git cat-file gave no text' }) }
      }
    }
    return map
  }

  // ── unified coverage accounting ─────────────────────────────────────────────
  // Third occurrence of the same failure class (issue #105): a file matched by
  // includePaths can vanish from every count with zero signal, making a partial scan
  // look like a complete clean one. Prior fixes patched ONE instance each (empty-scan
  // reporting, then #98's resolver-unavailable-only `skippedUnavailable`). This
  // replaces that ad-hoc, per-case patching with one mechanism: every file matched by
  // `includePaths` (respecting `excludePaths`) lands in EXACTLY ONE bucket —
  // `examined` (a resolver ran and produced a result, even zero violations — a real
  // "nothing wrong here" is not a skip) or `skipped` with a specific reason:
  //   - `no-resolver`          — file type has no resolver at all (e.g. .vue/.svelte)
  //   - `resolver-unavailable` — a resolver exists for this type but can't currently
  //                              run (issue #98's case — incompatible/absent `typescript`)
  //   - `parse-error`          — the resolver ran and threw (genuine syntax error)
  //   - `unreadable`           — the file couldn't be read (e.g. permission denied)
  // This is deliberately independent of audit/diff mode — walks includePaths directly
  // (not scope()/git-based), because the gap exists regardless of which lines changed:
  // a file that can't be resolved was never examined, full stop. By construction, every
  // matched file falls into exactly one bucket, so `examined + skipped === matched`
  // always holds — it isn't a separate invariant to maintain, it falls out of the loop
  // never double-counting or dropping a file.
  const coverageSkips = [] // [{ file, reason, detail }]
  let coverageExamined = 0
  const fontItems = [] // #284: every `fontFamily` item of the scan (none without a `fonts` block)
  // Issue #538 — learned engine only: the usage counts (core/learn.mjs), from the reader facts of
  // this pass, which sees every scanned file in every mode (the files core/usage.mjs
  // `collectUsage` reads for `dna start`). Null on the old engine: nothing is counted or written.
  const learner = currentEngine(cfg) === 'learned' ? createLearner() : null
  // Issue #540 — the learned system the verdict judges with (core/judge.mjs `useLearnedSystem`):
  // a diff or hook run judges with the RECORDED counts (`.dna/usage.json`, `model.usage`) — the
  // system as last learned, so a commit cannot make its own new value a convention —, known now;
  // an `--audit` with this run's counts, known once the pass below has counted every file, so what
  // the pass would judge (the ignore account, the backlog) waits for it (`judgedLater`)
  const recordedSystem = learner && !audit ? learnedSystem(model, cfg, model.usage ?? null) : null
  if (recordedSystem) useLearnedSystem(model, recordedSystem)
  // #618 (ADR-0006 "Declared in this change") — a diff or hook run also judges every value by the
  // BASE's declarations (core/declared-in-change.mjs): a value legal only through a declaration the
  // change adds is a warning, never silently legal, and a declaration the change removes does not
  // loosen how its own values are judged. Only when the change adds or removes a declared value.
  let declChange = null
  if (recordedSystem && !noBase) {
    const b = baseRevision(ROOT, base)
    declChange = b.problem ? { problem: b.problem } : await baseDeclarations({ ROOT, cfg, model, rev: b.rev, prepare: (c, m) => { prepareRuleConfig(c); resolveSpacingRule(c, m) }, inScope: inIncluded })
    if (declChange && !declChange.problem) declChange.againstHead = !base || base === 'HEAD' // #720: a diff or hook run, where "not in the base" is "not committed"
  }
  const declActive = !!(declChange?.baseModel && (declChange.addedCount || declChange.removedCount))
  if (declActive) useLearnedSystem(declChange.baseModel, learnedSystem(declChange.baseModel, declChange.baseCfg, model.usage ?? null, model.usage ?? null))
  const declSeen = { held: 0, strict: 0, heldUnseen: 0 }
  // the findings `dna check` judges a fact with: the head's system, and with #618 the base's too
  // Issue #692 — the system a file is judged with: the project-wide one, or, in a file a scoped
  // allow covers (its own path, or the path it had at the base of a rename), the one with the
  // entries that cover it — built once per set of entries (`buildScopedContexts`, before the loop
  // below), from the run's own source results, so no source is read or run again
  const scopedContexts = new Map()
  const scopedKeyOf = (file) => {
    if (!allowScoped.length || file == null) return null
    const es = entriesCovering(allowScoped, file, diffRenamed.get(file) ?? null)
    return es.length ? es.map((e) => e.rule).join('\0') : null
  }
  const scopedContextFor = (file) => scopedContexts.get(scopedKeyOf(file)) ?? null
  const buildScopedContexts = async (files, tiersUsage) => {
    if (!allowScoped.length) return
    const preloaded = sourceResultsOf(model) ?? new Map()
    for (const f of files) {
      const key = scopedKeyOf(f)
      if (key == null || scopedContexts.has(key)) continue
      const entries = entriesCovering(allowScoped, f, diffRenamed.get(f) ?? null)
      const c = { ...cfg, identity: identityWith(cfg.identity, entries) }
      prepareRuleConfig(c)
      const m = await withSourceOverlay({ read: (abs) => readProjectText(abs), files: (kind, list) => list, preloaded }, async () => {
        const built = await buildModel(c, ROOT) // config-load: the run's own source results (nothing loads again), reported with this run's model
        return built
      })
      resolveSpacingRule(c, m)
      if (learner) useLearnedSystem(m, learnedSystem(m, c, tiersUsage, model.usage ?? null)) // #643: the run's recorded counts, as the project-wide system reads them
      scopedContexts.set(key, { cfg: c, model: m, entries })
    }
  }
  const judgeIn = (d, file) => { const c = scopedContextFor(file); return c ? judge(d, c.model, c.cfg) : judge(d, model, cfg) }
  const judgeHere = (d, file) => {
    const c = scopedContextFor(file)
    const hs = c ? judge(d, c.model, c.cfg) : judge(d, model, cfg)
    if (!declActive) return hs
    // a value a scoped allow makes legal in this file: the allow decides it, not a declaration of the change
    if (c && c.entries.some((e) => factHolds(e, d, model))) return hs
    return combineVerdicts(hs, judge(d, declChange.baseModel, declChange.baseCfg), d, declChange, sev)
  }
  const judgedLater = learner && audit ? [] : null
  const ignoreLater = [] // #692 — the files a scoped allow covers, fed to the ignore account once their system is built
  // #557 — a staged run reads only the files in the index (review: an untracked or git-ignored file is
  // never read), and also a staged file the working tree no longer holds
  let coverageFiles = [...scanFiles(ROOT, cfg)]
  if (stagedRun && indexFiles) {
    coverageFiles = coverageFiles.filter((f) => indexFiles.has(nfc(f)))
    const seen = new Set(coverageFiles)
    for (const [f, s] of stagedSrc) if (s && !seen.has(f) && indexFiles.has(nfc(f))) coverageFiles.push(f)
  }
  // #589 — which lines of each vendored file are lines of the shadcn registry component it copies
  // (core/vendored.mjs, the bundled fingerprint): a finding on such a line is a library value. The
  // same in every mode; every use still counts as usage (Lead, 2026-11-13).
  const vendoredLib = vendoredOn ? vendoredMatcher(vendored) : null
  const libraryFound = [] // #589 — the findings that are library values: `{ ...ev, severity }`
  // #640 (ADR-0006 "Generated files") — learned engine only: a file whose header says "do not edit" is library code
  // (and, in a diff or the hook, only when the marker was already there at the base). Its findings are not errors.
  const generatedLib = currentEngine(cfg) === 'learned' ? generatedMatcher({ ROOT, audit, base, noBase, baseOf: (f) => diffRenamed.get(f) ?? f }) : null
  const generatedFound = [] // `{ ...ev, severity }`
  // #639 (ADR-0006 "Render targets") — learned engine only: a file that renders video frames or images (Remotion, next/og, a
  // metadata image route, a `renderTargets` glob) is not the web UI: its findings are library-like values (in a diff or the
  // hook, only when it was a render target at the base too). Named on the closing line, never an error.
  const renderConfigRel = (() => { const p = cfg.configFile?.path; if (!p) return null; const r = path.relative(ROOT, path.resolve(ROOT, p)).split(path.sep).join('/'); return r && r !== '..' && !r.startsWith('../') && !path.isAbsolute(r) ? r : null })()
  const renderLib = currentEngine(cfg) === 'learned' ? renderTargetMatcher({ ROOT, cfg, audit, base, noBase, baseOf: (f) => diffRenamed.get(f) ?? f, configRel: renderConfigRel }) : null
  const renderFound = [] // `{ ...ev, severity }`
  // #641 (ADR-0006 "Test files and stories") — learned engine only: a test file is not judged and its facts are not
  // usage; a story file is judged at warn only (its facts count). Both are named on the closing lines and in --json.
  const testSkipped = new Map() // file → pattern: the test files of this run, not read
  // #694 (core/generated.mjs) — both engines: a minified, bundled or asset CSS/JS file is neither linted nor counted as usage
  const bundledSkipped = new Map() // file → why
  const bundledCfg = readBundledConfig(cfg)
  // #694 review — the guard: in a diff or hook run, a changed file is skipped only when it was bundled at the base too
  const bundledBase = audit ? null : bundledBaseMatcher({ ROOT, base, noBase, baseOf: (f) => diffRenamed.get(f) ?? f })
  const bundledJudged = [] // [{ file, why, reason }]: looks bundled now, not at the base — judged
  // #694 review — a theme stylesheet's rules that are not its definitions are judged at warn only (as a story is)
  const themeSheets = new Set()
  const themeSheetFindings = { warned: 0, downgraded: 0, files: new Set() }
  const storyChanged = [] // the story files this run's change touches
  const testChanged = [] // the ones this run's change touches (a diff or hook run)
  const storyKinds = new Map() // file → pattern: the story files judged at warn only
  const storyFindings = { warned: 0, downgraded: 0 }
  const testCfg = readTestFilesConfig(cfg)
  const testKindOf = (f) => (learner ? testFileKind(f, testCfg) : null)
  // a story's error is a warning; anything else is as the rule is set
  // #721 — a finding on a closed axis is at least the axis's level (core/closed-axes.mjs `CLOSED_LEVEL`)
  const sevOf = (f) => (f?.[CLOSED_LEVEL] ? maxLevel(sev(f.rule), f[CLOSED_LEVEL]) : sev(f.rule))
  const sevAt = (rule, file, f) => { const v = f ? sevOf(f) : sev(rule); return v === 'error' && (storyKinds.has(file) || themeSheets.has(file)) ? 'warn' : v }
  const noteStory = (rule, file) => {
    const counts = storyKinds.has(file) ? storyFindings : themeSheets.has(file) ? themeSheetFindings : null // #641, #694
    if (!counts) return
    counts.warned++; if (sev(rule) === 'error') counts.downgraded++
    if (counts.files) counts.files.add(file)
  }
  // #658 (core/block-policy.mjs) — learned engine: a near miss the judge marked as not a confident
  // block, and in a diff or the hook a finding already in its file at the base, is a warning, named
  // on its line and as `blockPolicy` in --json
  const blockPolicy = currentEngine(cfg) === 'learned' ? readBlockPolicy(cfg.rules) : null
  const holdForPolicy = (ev, why, frequent = null) => {
    ev.blockPolicy = why
    if (why === FREQUENT && frequent) ev.frequentUse = { ...frequent } // #643: the recorded counts and the declared value
    ev[SHOWN_VALUE] = `${ev[SHOWN_VALUE] ?? ev.value} (${blockNote(why, blockPolicy?.block, frequent)})`
    return 'warn'
  }
  // the reported warnings it held (an existing finding is listed apart and not counted)
  const held = (why) => warns.filter((e) => e.blockPolicy === why).length
  const blockSeenOf = () => ({ notConfident: held(NOT_CONFIDENT), presentAtBase: held(PRESENT_AT_BASE), frequent: held(FREQUENT), ...(held(OPTICAL_NUDGE) ? { opticalNudge: held(OPTICAL_NUDGE) } : {}), ...(held(SELF_CANCELING) ? { selfCanceling: held(SELF_CANCELING) } : {}) })
  // the level of finding `v` at `ev`: an error the judge marked not confident is a warning
  const policyLevel = (level, v, ev) => (level === 'error' && blockPolicy && v[BLOCK_POLICY] && !ev.declaredInChange ? holdForPolicy(ev, v[BLOCK_POLICY], v[FREQUENT_USE]) : level)
  const vendoredProblem = vendoredLib?.problem ?? null
  for (const f of coverageFiles) {
    // Token DEFINITIONS (a Tailwind config, etc.) are whole-file exempt by design —
    // see the identical exemption in the main scan loop below. Not a skip: this file
    // was never in scope to begin with, same as it never was before this issue.
    if (model.tokenSourceFiles.has(f) && !/\.(css|scss|less|pcss)$/.test(f)) continue
    const r = resolverFor(f, cfg)
    if (!r) {
      const u = unavailableResolverFor(f)
      coverageSkips.push({ file: f, reason: u ? 'resolver-unavailable' : 'no-resolver', detail: u ? u.reason : null })
      continue
    }
    const testKind = testKindOf(f) // #641: a test file is neither read nor counted; a story is read and counted as any file
    if (testKind?.kind === 'test') { testSkipped.set(f, testKind.why); continue }
    let src
    try { src = readSrc(f) }
    catch (e) { const why = e?.code === 'EDNAUNSAFE' ? 'unsafe' : 'unreadable'; coverageSkips.push({ file: f, reason: why, detail: why === 'unsafe' ? e.why : e.message }); learner?.notRead(f, why); continue } // #613: `unsafe`, named on one ℹ line
    const bundled = bundledKind(f, src, bundledCfg) // #694: not read, named on the closing line
    if (bundled) {
      // #694 review — in a diff or hook run a changed file must have been bundled at the base as well
      const changed = bundledBase && (diffChanged.has(f) || Object.hasOwn(scopeMap ?? {}, f))
      const atBase = changed ? bundledBase.atBase(f) : null
      if (!changed || atBase.bundled) { bundledSkipped.set(f, bundled.why); continue }
      bundledJudged.push({ file: f, why: bundled.why, reason: atBase.none ?? atBase.problem })
    }
    if (learner && isThemeStylesheet(f)) themeSheets.add(f) // #694 review: judged at warn only
    let resolved
    try { const read = readAndBind(r, f, src); resolved = read.items; unreadFacts.push(...read.unread); factsRead += read.facts.length; learner?.addFile(f, read.facts) }
    catch (e) { coverageSkips.push({ file: f, reason: 'parse-error', detail: e.message }); learner?.notRead(f, 'parse-error'); continue }
    coverageExamined++
    if (testKind?.kind === 'story') storyKinds.set(f, testKind.why) // #641: judged at warn only; the facts above already count
    if (judgedLater) judgedLater.push([f, src, resolved]) // #540: judged once this run's counts are in
    else unreviewed.add(f, src, resolved) // #282: this pass sees every scanned file, in every mode
    for (const u of resolved.unreadClassExpressions ?? []) unreadClass.push({ file: f, ...u }) // #473: likewise
    if (!judgedLater) { if (scopedKeyOf(f) != null) ignoreLater.push([f, src, resolved]); else ignoreAccount.add(f, src, resolved) } // #361: likewise; #692: a scoped file once its system is built
    for (const it of resolved) if (it.kind === 'fontFamily') fontItems.push(it) // #284
    if (utilAny && STYLESHEET_RE.test(f)) { utilStylesheets.push(f); if (resolved.cssClasses) { for (const n of resolved.cssClasses.names) utilDefined.names.add(n); for (const p of resolved.cssClasses.prefixes) utilDefined.prefixes.add(p) } } // #368
  }
  // Issue #538/#539/#540 — learned engine only: this run's usage counts, and the learned system
  // the verdict judges with (above: an audit's from these counts, a diff's from the recorded ones)
  const usage = learner?.result() ?? null
  const tieredUsage = usage ? (audit ? usage : model.usage ?? null) : null
  const learned = usage ? recordedSystem ?? learnedSystem(model, cfg, tieredUsage) : null
  if (learned) useLearnedSystem(model, learned)
  await buildScopedContexts([...coverageFiles, ...Object.keys(scopeMap ?? {}), ...diffRemoved], tieredUsage) // #692
  for (const [f, src, resolved] of ignoreLater) ignoreAccount.add(f, src, resolved)
  for (const [f, src, resolved] of judgedLater ?? []) { unreviewed.add(f, src, resolved); ignoreAccount.add(f, src, resolved) }
  // Issue #284 — the custom properties that ARE font stacks (a font usage anywhere in the
  // scan, or the theme, reaches its primary family through them), each as an item at its
  // own declaration: the one place its family is written, judged there like any other
  // usage. From the pass above, which sees every scanned file in every mode, so a diff run
  // and an audit agree. Empty without a `fonts` block (no font item is emitted then).
  const fontPropItems = new Map() // file → [item]
  if (model.readFonts) for (const [name, family] of fontStackProps(fontItems, model.themeFontStacks, model.fontProps).families) {
    const def = model.fontProps.get(name)
    fontPropItems.set(def.file, [...(fontPropItems.get(def.file) ?? []), fontPropItem(name, family, def)])
  }
  // #361 — judged where the main loop judges them; a file the pass above did not feed has none
  for (const [file, items] of fontPropItems) ignoreAccount.add(file, null, items)
  let unreasonedIgnores = unreasonedSuppressing(ignoreAccount.result()) // #368: again after the utility checks
  const coverageMatched = coverageExamined + coverageSkips.length
  const coverageBySkippedFile = new Map(coverageSkips.map((s) => [s.file, s]))
  const coverageByReason = {}
  for (const s of coverageSkips) coverageByReason[s.reason] = (coverageByReason[s.reason] || 0) + 1
  // Preserve #98's exact wording for the resolver-unavailable case's own detail line —
  // it's one reason among several now, not a separate mechanism, but its message stays
  // recognizable to anyone already relying on it.
  const skippedReason = coverageByReason['resolver-unavailable'] ? coverageSkips.find((s) => s.reason === 'resolver-unavailable').detail : null
  const REASON_ORDER = ['parse-error', 'no-resolver', 'resolver-unavailable', 'unreadable', 'unsafe']
  const coverageBreakdown = REASON_ORDER.filter((r) => coverageByReason[r]).map((r) => `${coverageByReason[r]} ${r}`).join(', ')
  // Headline addendum: the coverage counts, on every headline since #500 (until then present
  // only when something was skipped).
  // `let`, not `const`: issue #218's value-level skips are only known after the IR loop
  // below has run, and they belong in the same headline addendum — a partial picture must
  // not look complete at the value level either. Appended there, not here.
  // #500 (ADR-0006 §6) — every summary line says how many matched files were examined and how
  // many skipped, also when none was skipped: `examined N · skipped K`, then the breakdown
  let skippedSuffix = ` — examined ${coverageExamined} · skipped ${coverageSkips.length}${coverageSkips.length ? ` (${coverageBreakdown})` : ''}`

  // ── run value rules over IR ────────────────────────────────────────────────
  // Token DEFINITIONS are exempt by CONTENT, not by file: custom-property declarations
  // never lint (the resolver skips `--x:` decls), but the rest of a token-carrying CSS
  // file is ordinary code — a project whose only stylesheet defines :root tokens must
  // not have its every rule silently unlinted (the single-stylesheet trap). JS/TS token
  // sources (a Tailwind config) stay whole-file exempt: they are all definitions.
  const found = [], warns = []
  // Ignore-block visibility (post-review follow-up to #166): one entry per block that
  // actually suppressed >=1 finding, collected across every file — surfaced as a
  // one-line summary per block in the run output AND on the result object so a
  // consumer (MCP) can forward it. Never affects status/exit code.
  const ignoreBlocks = []
  const fileBlocks = [] // #368 — each checked file's ignore blocks, summarised once every finding is in
  // Issue #218 — value-level skips: one entry per IR item whose value dna saw but
  // deliberately did not resolve, with the stable reason name. See the collection site
  // below for why this is kept apart from `coverageSkips`.
  const valueSkips = []
  // Issue #537 — learned engine only: the declarations that DEFINE a variable (SCSS `$x:`, LESS
  // `@x:`) are token definitions, never linted as usage. Counted per file and named on the closing
  // lines (`definitionsLine`), never silently dropped. Always empty on the old engine.
  const learnedEngine = currentEngine(cfg) === 'learned'
  const definitionsNotLinted = new Map() // file → count
  // Issue #570 — and the facts on a TS/JS theme object's definition lines (core/ts-theme.mjs): the
  // theme declares them, they are not usage. Their own line (`themeDefinitionsLine`).
  const themeDefinitionsNotLinted = new Map() // file → count
  // Issue #694 — and a global stylesheet's root-element background, every value of a theme stylesheet
  // (`_variables`, `_palette`, `theme`: core/reader-stylesheet.mjs), and the typography and scale sections
  // of a theme made by a call (core/ts-theme.mjs `themeCallDefinitionLines`) — theme definitions. Their own line.
  const shapeDefinitionsNotLinted = new Map() // file → count
  // Issue #241 — token-source stylesheets the ghost-tokens alias scan could not parse and
  // the coverage pass above did not already name. Kept apart from `coverageSkips` for the
  // same reason as `valueSkips`: a token source need not be inside includePaths, so it
  // must not enter the `examined + skipped === matched` reconciliation.
  const aliasScanSkips = []
  // Issue #262 — custom properties declared in a token source under a name dna does not
  // carry (an escaped name, a bare `--`, …: see core/custom-props.mjs). They are not in
  // `model.varDefs`, so ghost-tokens neither counts nor liveness-checks them; filled only
  // when that rule runs (`--audit`), and reported by name so "N tokens checked" is never
  // read as covering them. Outside the file-coverage reconciliation, like `aliasScanSkips`.
  const unsupportedNameSkips = []
  let filesChecked = 0, declsChecked = 0
  // Issue #369 — `fixes`: the text each checked file was read as, and the findings an ignore
  // suppressed, for the fix plan below (core/fix.mjs). Nothing is kept without `fixes`.
  const fixTexts = new Map(), fixIgnored = []
  // Issue #469 — the `prefer-token-class` colour findings whose one holder is a Tailwind 4 theme
  // colour (`themeClassFor`): each names its class once the project's Tailwind confirms it. Empty
  // on a project with no `@theme` colour, so nothing below runs there.
  const themeClassFindings = []
  // Issue #554 (ADR-0006 §4) — learned engine, diff and hook mode: a finding blocks only when the
  // count of its key `(rule, kind, prop, normalised value)` rose in its file between the base (the
  // merge base of `base` and HEAD; HEAD in the hook) and the head (core/count-rose.mjs). The others
  // are EXISTING: printed, logged and on the result (`existing`), never blocking. The old engine
  // never counts: its findings and output are as they were.
  const counting = learnedEngine && !audit
  let roseRev = null
  const rosePending = [] // [{ ev, d, key, file, added, text, level }] — the findings on changed lines, in order
  const roseFiles = new Map() // file → { r, items, lines, blocks }: the files with a keyed finding on a changed line
  const roseNotCompared = [] // [{ file, reason }]
  let roseMoved = [] // #555 — [{ file, count, from }]
  const existing = []
  const judged = new Map() // bound fact → judge's findings, from the loop below (reused when its file is counted)
  // the findings `dna check` reports on these items, keyed, before any line filter — the same skips
  // as the loop below (a definition, a value not resolved, a font list whose primary entry is not
  // read, a `var()` while prefer-semantic is off, a rule that is off, an ignored finding)
  const countedKeys = (items, lines, blocks, only, file) => {
    const keys = [], ignored = []
    for (const d of items) {
      if (d[BOUND]?.definition || d.computed) continue
      if (only && !only.has(factKey(d))) continue // #555: a file a key may have fallen in is counted for the keys that rose
      if (d.kind === 'fontFamily' && d.family == null && model.fontFamilies && sev(UNUSUAL) !== 'off' && unreadPrimaryEntry(d.stack, model.fontProps)) continue
      if (d.kind === 'ref' && sev('prefer-semantic') === 'off') continue
      for (const v of judged.get(d) ?? judgeHere(d, file)) {
        if (sevOf(v) === 'off') continue
        const k = findingKey(v.rule, d)
        if (matchIgnore(ignoreNames(v.rule, d.kind), lines[d.line - 1] || '', lines[d.line - 2] || '') || matchBlock(ignoreNames(v.rule, d.kind), d.line, blocks)) { ignored.push(k); continue }
        keys.push(k)
      }
    }
    // #555 review — every use too, the ignored ones with them: a use newly ignored in one file did
    // not move, so it never nets a use added in another (core/count-rose.mjs `fellBy`)
    const counted = countKeys(keys)
    counted[USES] = countKeys([...keys, ...ignored])
    return counted
  }
  // per compared file, the counts at the base and at the head (`{ base, head, baseTexts }`), or
  // `{ notCompared }`; only files in `roseFiles`, once the loop below has found their findings.
  // #555 — a renamed file is compared with its old path's base (`roseRenamed`); and when a key rose
  // in one of them, the other changed files that lost lines are counted too (`fell: true`), for the
  // keys that rose only: where a moved value came from. Their base is read in the same batch.
  const roseRenamed = [] // [{ from, to }]
  const roseCountsOf = () => {
    const counts = new Map()
    if (!roseFiles.size) return counts
    // #557 — the first commit: no base, so nothing was there before and every use is new
    if (noBase) { for (const [file, { items, lines, blocks }] of roseFiles) counts.set(file, { base: new Map(), head: countedKeys(items, lines, blocks, undefined, file), baseTexts: new Set() }); return counts }
    const notCompared = (file, reason) => { roseNotCompared.push({ file, reason }); counts.set(file, { notCompared: reason }) }
    const baseOf = (f) => diffRenamed.get(f) ?? f
    const fallFiles = [...diffRemoved].filter((f) => !roseFiles.has(f) && testKindOf(f)?.kind !== 'test' && inIncluded(f) && isHandled(f) && !coverageBySkippedFile.has(f) && !(model.tokenSourceFiles.has(f) && !/\.(css|scss|less|pcss)$/.test(f)))
    const b = baseRevision(ROOT, base)
    let problem = b.problem ?? null, blobs = null, texts = null
    if (!problem) {
      roseRev = b.rev
      const bl = baseBlobs(ROOT, roseRev, [...new Set([...roseFiles.keys(), ...fallFiles].filter((f) => !movedInBase.has(f)).map(baseOf))]) // #642: a file moved in has its base already
      if (bl.problem) problem = bl.problem
      else { blobs = bl.blobs; texts = blobTexts(ROOT, [...blobs.values()]) }
    }
    const baseRead = (r, file, only) => { // `{ counts, baseTexts }`, `{ none }` (not in the base) or `{ problem }`
      const moved = movedInBase.get(file) // #642: the source outside the project, read in scope()
      const blob = moved ? null : blobs.get(baseOf(file))
      if (!moved && !blob) return { none: true }
      const t = moved ? { src: moved.src } : texts.get(blob.sha)
      if (!t || t.problem) return { problem: t?.problem ?? 'git cat-file gave no text' }
      let baseItems
      try { baseItems = readAndBind(r, file, t.src).items } catch (e) { return { problem: `the base does not parse: ${e.message}` } }
      const baseLines = t.src.split('\n')
      return { counts: countedKeys(baseItems, baseLines, parseBlocks(baseLines).blocks, only, file), baseTexts: new Set(baseLines.map((l) => l.trim())) }
    }
    const renamed = (file) => { if (diffRenamed.has(file)) roseRenamed.push({ from: diffRenamed.get(file), to: file }) }
    for (const [file, { r, items, lines, blocks }] of roseFiles) {
      if (problem) { notCompared(file, problem); continue }
      const head = countedKeys(items, lines, blocks, undefined, file)
      const at = baseRead(r, file)
      if (at.none) { counts.set(file, { base: new Map(), head, baseTexts: new Set() }); continue } // not in the base: every use is new
      if (at.problem) { notCompared(file, at.problem); continue }
      renamed(file)
      counts.set(file, { base: at.counts, head, baseTexts: at.baseTexts })
    }
    // #555 — the keys that rose in a file holding a finding of theirs on a changed line (#576: risen
    // by `changeOf`, so a rise an added ignore hid still looks for where it may have moved from)
    const rose = new Set()
    for (const p of rosePending) {
      const c = p.key != null && counts.get(p.file)
      if (c && !c.notCompared && changeOf(c, p.key) > 0) rose.add(usagePart(p.key))
    }
    if (problem || !rose.size) return counts
    // #555 review — a file a value may have fallen in that cannot be read is named on the not-compared
    // line, never silent: no move is counted from it, so the rises it might have netted block
    const fallNotRead = (file, why) => roseNotCompared.push({ file, reason: `${why} — no move counted from it` })
    for (const file of fallFiles) {
      const r = resolverFor(file, cfg)
      const at = baseRead(r, file, rose)
      if (at.none) continue // nothing at the base to fall from
      if (at.problem) { fallNotRead(file, at.problem); continue }
      let head = new Map()
      const abs = path.join(ROOT, file)
      if (stagedRun ? !!stagedSrc.get(file) : fs.existsSync(abs)) {
        let src, items
        try { src = readSrc(file) } catch (e) { fallNotRead(file, `it cannot be read: ${e.code ?? e.message}`); continue } // a directory where the file was, a permission
        try { items = readAndBind(r, file, src).items } catch (e) { fallNotRead(file, `it does not parse: ${e.message}`); continue }
        const lines = src.split('\n')
        head = countedKeys(items, lines, parseBlocks(lines).blocks, rose, file)
      }
      renamed(file)
      counts.set(file, { base: at.counts, head, baseTexts: at.baseTexts, fell: true })
    }
    return counts
  }
  for (const [file, lineScope] of Object.entries(scopeMap ?? scope())) {
    if (model.tokenSourceFiles.has(file) && !/\.(css|scss|less|pcss)$/.test(file)) continue
    const r = resolverFor(file, cfg); const abs = path.join(ROOT, file)
    // Already bucketed as skipped by the coverage pass above (no-resolver, unreadable,
    // or parse-error) — don't attempt it again here, and don't let it contribute
    // violations/counts for a file that was never actually examined.
    if (testSkipped.has(file)) { if (!audit) testChanged.push(file); continue } // #641: a test file is not judged
    if (bundledSkipped.has(file)) continue // #694: a bundled file is not judged
    if (!audit && storyKinds.has(file)) storyChanged.push(file) // #641: a story in the change
    if (!r || !(stagedRun ? !!stagedSrc.get(file) : fs.existsSync(abs)) || coverageBySkippedFile.has(file)) continue
    filesChecked++
    const src = readSrc(file); const lines = src.split('\n')
    if (fixes) fixTexts.set(file, src)
    const vendoredMatch = vendoredLib?.of(file, src) ?? null // #589
    const generatedMatch = generatedLib?.of(file, src) ?? null // #640
    const renderMatch = renderLib?.of(file, src) ?? null // #639
    // Structural block-marker errors: always reported (not rule-gated — this is a
    // syntax problem with the ignore mechanism itself, not a design-law rule a
    // consumer could configure off), warn-severity so a typo'd marker never fails a
    // commit hook that was green yesterday — the human still sees it every run.
    const { blocks, errors: blockErrors } = parseBlocks(lines)
    for (const e of blockErrors) {
      const ev = { file, line: e.line, rule: 'ds-lint-ignore-syntax', value: e.message, [FINDING_KIND]: 'ignore-comment' }
      log({ type: 'violation', severity: 'warn', ...ev }); warns.push(ev)
    }
    let irItems
    try { irItems = readAndBind(r, file, src).items }
    // Defensive only: the coverage pass above already tried resolving every matched
    // file and would have bucketed a genuine parse failure as `parse-error`, so this
    // should be unreachable in practice. Kept so a thrown resolver error can never
    // crash the whole run even if some future code path reaches here without having
    // gone through the coverage pass first.
    catch { continue }
    // #368 — the class strings of the lines in scope, checked together once every file is read
    if (utilAny) {
      const own = (irItems.classStrings ?? []).filter((cs) => lineScope === 'ALL' || lineScope.has(cs.line))
      if (own.length) { for (const cs of own) utilStrings.push({ file, ...cs }); utilFiles.set(file, { src, lines, blocks }) }
    }
    if (learnedEngine) markSelfCanceling(irItems, irItems.classStrings) // #4
    for (const d of [...irItems, ...(fontPropItems.get(file) ?? [])]) {
      if (lineScope !== 'ALL' && !lineScope.has(d.line)) continue
      if (learnedEngine && d[BOUND]?.definition) { const def = d[BOUND].definition; const m = def === THEME_DEFINITION ? themeDefinitionsNotLinted : def === ROOT_DEFINITION || def === THEME_STYLESHEET || def === THEME_CALL_DEFINITION ? shapeDefinitionsNotLinted : definitionsNotLinted; m.set(file, (m.get(file) ?? 0) + 1); continue } // #537, #570, #694
      // Issue #218 — a VALUE the resolver deliberately did not resolve (relative colour
      // syntax: `bg-[oklch(from var(--b) l c h)]`). This is the value-level twin of the
      // file-level coverage buckets above: the same "a thing that was looked at must land
      // in a named bucket, never just vanish" rule, applied one level down. It is not a
      // finding — nothing is wrong with the code — and it is not a coverage skip either
      // (the FILE was examined in full), so it is counted and reported separately and
      // never touches `examined + skipped === matched`.
      if (d.computed) {
        valueSkips.push({ file, line: d.line, reason: d.computed, value: d.value ?? d.raw, ...(d.token ? { consumesToken: d.token } : {}) })
        continue
      }
      // #443 — a font usage whose primary position holds an entry dna does not read (`$brand`,
      // `@brand`, a token that is not a family name): font-family-allowlist cannot judge it, and
      // judging the fallbacks instead would guess which family is primary. Named, never silent;
      // only where the rule runs (a `fonts` block, the rule not off), so no other run changes.
      if (d.kind === 'fontFamily' && d.family == null && model.fontFamilies && sev(learnedEngine ? UNUSUAL : 'font-family-allowlist') !== 'off') { // #540: the verdict judges it on the learned engine
        const u = unreadPrimaryEntry(d.stack, model.fontProps)
        if (u) { valueSkips.push({ file, line: d.line, reason: FONT_PRIMARY_UNREAD, value: d.raw, ...(u.via ? { via: u.via } : {}) }); continue }
      }
      // refs (var(--x) usages) only matter to prefer-semantic — skip when it's off so
      // counts and behaviour stay identical to a tier-less run (flat projects unaffected).
      // #500 — a var() reference is a declaration dna read (it counts toward ghost-tokens' uses
      // and resolves to a token), so it counts as checked: a stylesheet that only uses var() is
      // clean, never "nothing to check"
      declsChecked++
      if (d.kind === 'ref' && sev('prefer-semantic') === 'off') continue
      const vs = counting ? judgeHere(d, file) : judgeIn(d, file) // #618: the base's declarations too; #692: the file's system
      if (counting) judged.set(d, vs) // #554
      for (const v of vs) {
        if (sevOf(v) === 'off') continue
        const ev = { file, line: d.line, rule: v.rule, value: v.value, snippet: (lines[d.line - 1] || '').trim().slice(0, 120), [FINDING_KIND]: d.kind }
        if (v[SHOWN_VALUE] != null) ev[SHOWN_VALUE] = v[SHOWN_VALUE] // #322: the printed line (an identity name escaped); `value` stays data
        if (v.nearMatch) ev.nearMatch = v.nearMatch // #367: the near-match hint, beside the value (never in it)
        if (fixes && FIX_RULES.has(v.rule) && !v[IN_CHANGE]) ev[FIX_ITEM] = d // #369: a Symbol — never logged, never serialised (#618: never fixed toward a target this change does not keep)
        if (v[IN_CHANGE]) ev.declaredInChange = { at: v[IN_CHANGE].at, values: v[IN_CHANGE].values, ...(v[IN_CHANGE].notKnownAtBase ? { notKnownAtBase: true } : {}) } // #618
        if (v[AGAINST_BASE]) ev.judgedAgainstBase = v[AGAINST_BASE] // #618
        // #692 — the value is allowed, but in other files only: the finding says where
        if (allowScoped.length) {
          const own = scopedContextFor(file)?.entries ?? []
          const elsewhere = allowScoped.filter((e) => !own.includes(e) && factHolds(e, d, model))
          if (elsewhere.length) { ev.allowedIn = elsewhere.map((e) => ({ rule: e.rule, in: e.paths })); ev[SHOWN_VALUE] = `${ev[SHOWN_VALUE] ?? ev.value} (${allowedOnlyNote(elsewhere, file)})` }
        }
        const names = ignoreNames(v.rule, d.kind) // #558: a verdict rule is also covered by the old names of its axis
        const lineIg = matchIgnore(names, lines[d.line - 1] || '', lines[d.line - 2] || '')
        const blockIg = lineIg ? null : matchBlock(names, d.line, blocks)
        const ig = lineIg || blockIg
        if (ig) {
          if (fixes) fixIgnored.push({ ev, d })
          log({ type: 'ignored', ...ev, reason: ig.reason })
          decide({ type: 'ignore', rule: ignoredRuleName(ig.rules, names), scope: file, value: v.value, reason: ig.reason }) // review of #558: under the name the comment holds
          if (blockIg) blockIg.suppressed++
          continue
        }
        if (generatedMatch?.library) { // #640: a generated file (marker at the head, and at the base in a diff or the hook)
          log({ type: 'library', severity: sevOf(v), generated: true, ...ev }); generatedFound.push({ ...ev, severity: sevOf(v) })
          continue
        }
        if (renderMatch?.library) { // #639: a render target (at the head, and at the base in a diff or the hook)
          log({ type: 'library', severity: sevOf(v), renderTarget: true, ...ev }); renderFound.push({ ...ev, severity: sevOf(v) })
          continue
        }
        if (isLibraryFinding(vendoredMatch, d.line, lines[d.line - 1], d.raw)) { // #589: a class of a line of the registry component this file copies
          log({ type: 'library', severity: sevOf(v), ...ev }); libraryFound.push({ ...ev, severity: sevOf(v) })
          continue
        }
        if (counting) { // #554: new or existing, decided below once the counts are in
          const key = findingKey(v.rule, d)
          const at = policyLevel(sevAt(v.rule, file, v), v, ev) // #658
          if (ev.declaredInChange) declSeen.held++ // #618: held at warn, whatever the rule's level
          if (ev.declaredInChange?.notKnownAtBase) declSeen.heldUnseen++
          if (ev.judgedAgainstBase) declSeen.strict++
          rosePending.push({ ev, d, key, file, added: lineScope === 'ALL' || !!diffAddedOnly.get(file)?.has(d.line), text: (lines[d.line - 1] || '').trim(), level: ev.declaredInChange && at === 'error' ? 'warn' : at })
          if (key != null && !roseFiles.has(file)) roseFiles.set(file, { r, items: irItems, lines, blocks })
          continue
        }
        // #664 — the old engine, diff or hook: the code's new value of an out-of-date identity entry is
        // held at warn (a rebrand does not block itself); the learned engine has #618 for it
        const held = holdOutOfDate(d, v)
        if (held) { ev.identityOutOfDate = held; withHeldNote(v, ev, held); delete ev[FIX_ITEM] }
        const policed = policyLevel(sevAt(v.rule, file, v), v, ev) // #641: a story is warn at most; #658
        const level = held && policed === 'error' ? 'warn' : policed
        noteStory(v.rule, file)
        log({ type: 'violation', severity: level, ...ev })
        ;(level === 'error' ? found : warns).push(ev)
        if (v.rule === 'off-grid-spacing' && d.px != null) offGridValues.set(Math.abs(d.px), (offGridValues.get(Math.abs(d.px)) || 0) + 1) // #298
        if (v.rule === 'prefer-token-class' && model.themeColorStems?.size) { const t = themeClassFor(d, model); if (t) themeClassFindings.push({ ev, t }) } // #469
      }
    }
    fileBlocks.push({ file, blocks })
  }
  // #554 — which findings on the changed lines are new (their key's count rose in the file) and
  // which existed; in the order they were found. A new one is reported as before; an existing one
  // is logged as `existing` and listed apart, never blocking.
  if (counting) {
    const roseCounts = roseCountsOf()
    // #555 — a line whose text was at the base of a file its key fell in is taken as moved first
    const fellIn = (p, f, c) => f !== p.file && c.baseTexts?.has(p.text) && fellBy(c, p.key) > 0
    for (const p of rosePending) {
      const inBase = !!roseCounts.get(p.file)?.baseTexts?.has(p.text) || (p.key != null && [...roseCounts].some(([f, c]) => fellIn(p, f, c)))
      p.rank = rankOf({ added: p.added, inBase })
    }
    const perFile = newFindings(rosePending, perFileBudget(roseCounts))
    const isNew = newFindings(rosePending, perFileBudget(roseCounts), netBudget(roseCounts, rosePending)) // #576: the files where an added ignore may hide a new use
    roseMoved = movedFindings(rosePending, perFile, isNew, roseCounts)
    // #642 review round 2 — the moved-in file (outside-root source) key `key` fell in, other than `file`, or null
    const nettedFromMovedIn = (key, file) => {
      if (!movedInBase.size) return null
      for (const [f, c] of roseCounts) if (f !== file && movedInBase.has(f) && c && !c.notCompared && fellBy(c, key) > 0) return { from: movedInBase.get(f).from, netted: true }
      return null
    }
    const baseValues = new Map() // #658 — file → the value keys of its findings at the base
    const baseValuesOf = (file, c) => { if (!baseValues.has(file)) baseValues.set(file, valueKeys(c.base)); return baseValues.get(file) }
    rosePending.forEach(({ ev, d, level, key }, i) => {
      // #642 review — a file moved in from outside the project: a finding whose count did not rise
      // against the source (or, with no key, one on a line the move did not change) is held at warn
      // and named, never existing: the folder's system never judged it before
      // review round 2 — and a finding of another file that is not new only because #555 netted its rise
      // against a fall in a moved-in file: the use came from that file, so it is held and named the same
      const moved = movedInBase.get(ev.file) ?? (key != null && perFile.has(i) && !isNew.has(i) ? nettedFromMovedIn(key, ev.file) : null)
      if (moved && (moved.netted || (key == null ? !moved.changed.has(ev.line) : !isNew.has(i)))) {
        ev.movedInFrom = moved.from
        ev[SHOWN_VALUE] = `${ev[SHOWN_VALUE] ?? ev.value} (moved in from ${shownName(moved.from)}: held at warn${level === 'error' ? ', an error otherwise' : ''})`
        log({ type: 'violation', severity: 'warn', movedIn: true, ...ev })
        warns.push(ev)
        movedIn.held++
        if (level === 'error') movedIn.heldErrors++
        return
      }
      if (!isNew.has(i)) { log({ type: 'existing', severity: level, ...ev }); existing.push({ ...ev, severity: level }); return }
      // #658 — a new finding that would block, whose rule, axis and normalised value are already among
      // this file's findings at the base (its base blob's counts: the change's own additions are never
      // in them, a new file has none, a file moved in from outside is #642's): a warning
      const c = key != null && blockPolicy && blockPolicy.block !== 'all' && level === 'error' && !movedInBase.has(ev.file) ? roseCounts.get(ev.file) : null
      if (c && !c.notCompared && baseValuesOf(ev.file, c).has(valueKeyOf(key))) level = holdForPolicy(ev, PRESENT_AT_BASE)
      log({ type: 'violation', severity: level, ...ev })
      noteStory(ev.rule, ev.file) // #641
      ;(level === 'error' ? found : warns).push(ev)
      if (ev.rule === 'prefer-token-class' && model.themeColorStems?.size) { const t = themeClassFor(d, model); if (t) themeClassFindings.push({ ev, t }) } // #469
    })
  }

  // ── ghost-tokens usage evidence (audit-only), read here, before the one question this run puts
  // to Tailwind: #480 — a class read as a theme colour through its stem (`shadow-md` with
  // `--color-md` in @theme) is asked of Tailwind with the rest, for a token with no other use ──
  const ghostsOn = audit && (learnedEngine ? !!readClosedAxes(cfg).ghostTokens : sev('ghost-tokens') !== 'off') // #540: `dna doctor`'s on the learned engine — #721: unless the config turns it on
  let ghostUsed = null, ghostConfig = null
  const ghostStemUses = new Map() // theme colour → class → { file, line, stem }
  if (ghostsOn) {
    // #361 — the usage evidence is read by the functions below, which `dna doctor` reads
    // with too (a stale allow is one whose token this same evidence calls used)
    ghostUsed = ghostAliasConsumption(ROOT, cfg, (rel, reason, e) => {
      // A token source this scan cannot read or parse contributes no consumption AND is
      // named (design-law test 5) — its aliases would otherwise vanish and a primitive
      // only it consumed could look dead. Skipped if the coverage pass already named
      // the file, and never twice.
      if (!coverageBySkippedFile.has(rel) && !aliasScanSkips.some((s) => s.file === rel)) aliasScanSkips.push({ file: rel, reason, detail: e.message })
    })
    for (const f of ghostUsageFiles(ROOT, scanScopeNow)) {
      const r = resolverFor(f, cfg); if (!r) continue
      let items
      try { items = readAndBind(r, f, readProjectText(path.join(ROOT, f))).items }
      // Best-effort usage tracking, not a coverage-reporting path (the coverage pass
      // above already recorded this file's real skip reason if it has one) — a file
      // that can't be read/parsed here just contributes no token usages.
      catch { continue }
      noteTokenUsage(ghostUsed, f, items, ghostStemUses)
    }
    ghostConfig = ghostConfigRefs(ROOT, cfg)
    // a stem use of a token used some other way decides nothing: it is not asked about
    for (const name of [...ghostStemUses.keys()]) if (ghostUsed.has(name) || ghostConfig.has(name)) ghostStemUses.delete(name)
  }
  const ghostStemClasses = [...new Set([...ghostStemUses.values()].flatMap((byClass) => [...byClass.keys()]))]

  // the stylesheets Tailwind 4 may start from — listed only when a class has to be asked of Tailwind
  const tailwindSheets = () => {
    const sheets = new Set([...scanFiles(ROOT, cfg)].filter((f) => STYLESHEET_RE.test(f)))
    for (const f of model.tokenSourceFiles) if (STYLESHEET_RE.test(f)) sheets.add(f)
    return [...sheets]
  }
  // ── #369 — the fix plan (`fixes` only), first half: which findings have one exact token answer,
  // and the reason for each that does not (core/fix.mjs); the class rewrites wait for Tailwind.
  // #469 — with the classes the prefer-token-class hint names, they are asked of Tailwind in the
  // ONE question this run puts to it (the utility checks' own, when those run): a Tailwind that
  // does not answer is waited for once. ──
  const fixCollected = fixes ? collectFixes({ root: ROOT, cfg, model, findings: [...found, ...warns], ignored: fixIgnored, texts: fixTexts }) : null
  const classQuestion = [...new Set([...(fixCollected ? fixClasses(fixCollected) : []), ...themeClassFindings.filter(({ t }) => t.cls).flatMap(({ t }) => [t.cls, t.old]), ...ghostStemClasses])]
  let classAnswers = null
  const timeoutOpt = limits.utilityTimeoutMs ? { timeoutMs: limits.utilityTimeoutMs } : {}

  // ── unknown-utility / contradicting-utilities (#368), over the class strings read above ──
  // One question to the project's Tailwind for the whole run (core/utility-classes.mjs). Each
  // finding is ignored, logged and counted like any other; a rule that could not run is one
  // named line (`rulesNotRun`), never a quiet pass.
  if (utilAny && utilStrings.length) {
    const scanned = new Set(utilStylesheets)
    const tokenSheets = [...model.tokenSourceFiles].filter((f) => STYLESHEET_RE.test(f) && !scanned.has(f))
    stylesheetClassNames(ROOT, tokenSheets, utilDefined)
    const u = await runUtilityChecks({ root: ROOT, cfg, model, strings: utilStrings, defined: utilDefined, stylesheets: [...utilStylesheets, ...tokenSheets], on: utilOn, timeoutMs: limits.utilityTimeoutMs, classes: classQuestion, classStylesheets: classQuestion.length ? tailwindSheets() : null })
    utilNotRun = [...engineNotRun, ...u.notRun]
    classAnswers = u.classes
    for (const v of u.findings) {
      if (sev(v.rule) === 'off') continue
      const { src, lines, blocks } = utilFiles.get(v.file)
      const ev = { file: v.file, line: v.line, rule: v.rule, value: v.value, snippet: (lines[v.line - 1] || '').trim().slice(0, 120), ...(v.suggestions ? { suggestions: v.suggestions } : {}), ...(v.pair ? { pair: v.pair } : {}), [FINDING_KIND]: 'class' }
      ignoreAccount.addFindings(v.file, src, [v]) // #361: an ignore with no reason that suppresses one is counted
      const lineIg = matchIgnore(v.rule, lines[v.line - 1] || '', lines[v.line - 2] || '')
      const blockIg = lineIg ? null : matchBlock(v.rule, v.line, blocks)
      const ig = lineIg || blockIg
      if (ig) {
        log({ type: 'ignored', ...ev, reason: ig.reason })
        decide({ type: 'ignore', rule: v.rule, scope: v.file, value: v.value, reason: ig.reason })
        if (blockIg) blockIg.suppressed++
        continue
      }
      if (generatedLib?.seen.get(v.file)?.library) { log({ type: 'library', severity: sev(v.rule), generated: true, ...ev }); generatedFound.push({ ...ev, severity: sev(v.rule) }); continue } // #640
      if (renderLib?.seen.get(v.file)?.library) { log({ type: 'library', severity: sev(v.rule), renderTarget: true, ...ev }); renderFound.push({ ...ev, severity: sev(v.rule) }); continue } // #639
      const level = sevAt(v.rule, v.file) // #641
      noteStory(v.rule, v.file)
      log({ type: 'violation', severity: level, ...ev })
      ;(level === 'error' ? found : warns).push(ev)
    }
    unreasonedIgnores = unreasonedSuppressing(ignoreAccount.result())
  }
  // Ignore-block visibility: record one summary entry per block that actually
  // suppressed >=1 finding — see `ignoreBlocks` above. (#368: after the utility checks,
  // whose findings a block suppresses too.)
  for (const { file, blocks } of fileBlocks) for (const b of blocks) {
    if (!b.suppressed) continue
    ignoreBlocks.push({ file, start: b.startLine, end: b.endLine, suppressed: b.suppressed, rules: b.rules === 'ALL' ? 'ALL' : [...b.rules], reason: b.reason })
  }
  if (utilNotRun.length) skippedSuffix += `${skippedSuffix ? ' ·' : ' —'} ${utilNotRun.map((n) => `${n.rule} not run`).join(' · ')}`

  if (!classAnswers && classQuestion.length) classAnswers = await askTailwindClasses({ root: ROOT, model, stylesheets: tailwindSheets(), classes: classQuestion, ...timeoutOpt })
  // ── #469 — a `prefer-token-class` finding whose one holder is a Tailwind 4 theme colour names
  // its class (`bg-brand` for `--color-brand`), only once the project's Tailwind makes that class
  // AND its CSS is this colour (`notThisColour`, as `--fix` requires). `value` is data and stays as
  // it was: the class rides beside it (`tokenClass`) and on the printed line, and every line above
  // was already logged. A class not confirmed, or a stem that is taken, is said on the line. ──
  for (const { ev, t } of themeClassFindings) {
    let hint
    if (t.reason) hint = `no class named: ${t.detail}`
    else if (classAnswers.problem) hint = `its class ${t.cls} is not named: Tailwind could not be asked (${classAnswers.problem.reason})`
    else if (!classAnswers.valid.has(t.cls)) hint = `no class named: your Tailwind makes no CSS for ${t.cls}`
    else {
      const other = notThisColour(classAnswers.css.get(t.old), classAnswers.css.get(t.cls), t.members, t.hex)
      if (other) hint = `no class named: ${t.cls} is not this colour — your Tailwind makes it as ${other}`
      else { hint = `${t.chain ? `one token, ${t.chain}; ` : ''}its class: ${t.cls}`; ev.tokenClass = t.cls }
    }
    ev[SHOWN_VALUE] = `${ev[SHOWN_VALUE] ?? ev.value} (${hint})`
  }

  // ── #369 — the fix plan, second half: the class rewrites settled with Tailwind's answer. It
  // sets `fix` on each finding it rewrites; every line above was already logged, so the log is
  // the same with and without it. ──
  let fixPlan = null
  if (fixes) {
    fixPlan = finishFixes(fixCollected, classAnswers)
    fixPlan.texts = fixTexts
  }
  const fixResult = () => (fixPlan ? { fixPlan } : {})

  // Issue #218 — now that the IR loop has run, fold the value-level skips into the same
  // headline addendum the file-level ones use. Empty → the string is untouched, so a
  // project with none of these forms prints byte-identical output.
  if (valueSkips.length) {
    const vBreakdown = Object.entries(valueSkipsByReasonCounts(valueSkips)).map(([r, n]) => `${n} ${r}`).join(', ')
    skippedSuffix += `${skippedSuffix ? ' ·' : ' —'} ${valueSkips.length} value(s) not resolved (${vBreakdown})`
  }

  // ── ghost-tokens (audit-only, whole-repo, evidence from IR) ────────────────
  if (ghostsOn) {
    const allowCfg = cfg.rules['ghost-tokens']?.allow ?? {}
    // #263: own keys only — `'constructor' in {}` is true, which silently "allowed" a token of that name
    const isAllowed = (n) => (Array.isArray(allowCfg) ? allowCfg.includes(n) : Object.hasOwn(allowCfg, n))
    const allowReason = (n) => (Array.isArray(allowCfg) ? null : allowCfg[n] ?? null)
    const used = ghostUsed, configRefs = ghostConfig
    // #480 — a token whose only uses are classes read through its stem: a use once Tailwind's CSS
    // for one of them reads the colour; else not, and the ghost line says why. When Tailwind could
    // not be asked, a class with a size-like stem (`shadow-md`) is not counted and that is said;
    // any other stem class (`bg-brand`) is counted, as before.
    const stemNote = new Map() // token → why its stem classes are not uses
    const list = (cs) => `${cs.slice(0, 3).join(', ')}${cs.length > 3 ? ` and ${cs.length - 3} more` : ''}`
    for (const [name, byClass] of ghostStemUses) {
      const classes = [...byClass.keys()]
      if (classAnswers?.problem || !classAnswers) {
        const counted = classes.find((c) => !sizeLikeStem(byClass.get(c).stem))
        if (counted) { used.set(name, byClass.get(counted)); continue }
        const why = classAnswers?.problem ? `Tailwind could not be asked (${classAnswers.problem.reason})` : 'Tailwind was not asked'
        stemNote.set(name, `${list(classes)} not counted as ${classes.length === 1 ? 'a use' : 'uses'}: ${why}, and "${byClass.get(classes[0]).stem}"${classes.length > 1 ? ' and the like are values' : ' is a value'} other Tailwind utilities take`)
        continue
      }
      const confirmed = classes.find((c) => classAnswers.valid.has(c) && stemUseProblem(classAnswers.css.get(c), name, model) == null)
      if (confirmed) { used.set(name, byClass.get(confirmed)); continue }
      const c = classes[0]
      stemNote.set(name, `${classes.length > 1 ? `${list(classes)} are not uses: ` : 'not a use: '}your Tailwind ${classAnswers.valid.has(c) ? `makes ${c} set ${stemUseProblem(classAnswers.css.get(c), name, model)}` : `makes no CSS for ${c}`}`)
    }
    for (const u of model.unsupportedCustomProps || []) unsupportedNameSkips.push(u)
    for (const name of model.varDefs) {
      if (used.has(name)) continue
      // A `var(--x)` reference in config is a genuine consumption of the token,
      // INCLUDING when wrapped in `hsl(var(--x))` — the shadcn/ui composition
      // pattern (`colors: { primary: "hsl(var(--primary))" }`) that #151 made a
      // first-class recognized colour. An earlier `(?<!hsl\()` lookbehind here
      // (v0.1.0, undocumented) excluded exactly that form, so a token consumed
      // only via `hsl(var(--x))` was falsely flagged as a dead ghost. A token
      // can't be dead while a live composition consumes it, regardless of the
      // wrapping function — so any `var(--x)` counts. (#153)
      if (configRefs.has(name)) continue
      if (isAllowed(name)) { log({ type: 'allowed', rule: 'ghost-tokens', value: `--${name}`, reason: allowReason(name) }); decide({ type: 'allow', rule: 'ghost-tokens', scope: `--${name}`, reason: allowReason(name) }); continue }
      const ev = { rule: 'ghost-tokens', value: `--${name}`, [FINDING_KIND]: 'token' }
      if (stemNote.has(name)) ev[SHOWN_VALUE] = `--${name} (${stemNote.get(name)})`
      log({ type: 'violation', severity: 'warn', ...ev }); warns.push(ev)
    }
  }

  if (aliasScanSkips.length) skippedSuffix += `${skippedSuffix ? ' ·' : ' —'} ${aliasScanSkips.length} token source(s) not read for alias consumption`
  if (unsupportedNameSkips.length) skippedSuffix += `${skippedSuffix ? ' ·' : ' —'} ${unsupportedNameSkips.length} custom propert${unsupportedNameSkips.length === 1 ? 'y' : 'ies'} not tracked (unsupported name)`
  // Issue #253 — and the theme config, when it could not be loaded.
  if (configLoadFailed) skippedSuffix += `${skippedSuffix ? ' ·' : ' —'} ${configLoadFailed} theme config not loaded`
  if (configNotRead) skippedSuffix += `${skippedSuffix ? ' ·' : ' —'} ${configNotRead} theme config(s) not read`
  if (model.classPrefixNotRead) skippedSuffix += `${skippedSuffix ? ' ·' : ' \u2014'} class prefix not read` // #2
  if (sectionsNotRead) skippedSuffix += `${skippedSuffix ? ' ·' : ' —'} ${sectionsNotRead} theme section(s) not read`
  if (tokenFileSkips.length) skippedSuffix += `${skippedSuffix ? ' ·' : ' —'} ${tokenFileSkips.length} token file(s) not read`
  if (tokenConflictSkips.length) skippedSuffix += `${skippedSuffix ? ' ·' : ' —'} ${tokenConflictSkips.length} token(s) declared with conflicting values`
  // Issue #361 / ADR-0005 — an ignore with no reason still suppresses in 0.2.x, but a run in
  // which one does is not plain ✓: the headline counts them (exit code and status unchanged).
  // Counted over every scanned file (`ignoreAccount`), so a diff run says it as an audit does.
  // #587 — styling dna found and did not read: named on the headline, whatever the outcome, and
  // the tick never shown. When the unread blocks are at least as many as the facts read, the
  // clean headline does not say "clean". A block counts once, however many declarations it holds
  // (a styled template usually holds several), so the comparison leans toward "clean": when even
  // one per block outweighs what was read, most of the styling was not read.
  const unreadStyling = unreadSummary(unreadFacts)
  const unreadHeadline = unreadStyling ? ` · ${unreadStyling.headline}` : ''
  // #589 — the library values of vendored copies: on the headline, one ℹ line, and `vendored` on the result
  const vendoredHeadline = (libraryFound.length ? ` · ${libraryFound.length} library value(s) (vendored)` : '') + (generatedFound.length ? ` · ${generatedFound.length} library value(s) (generated: ${new Set(generatedFound.map((f) => f.file)).size} file(s))` : '') + (renderFound.length ? ` · ${renderFound.length} library value(s) (render targets: ${new Set(renderFound.map((f) => f.file)).size} file(s))` : '') + (testSkipped.size ? ` · ${testSkipped.size} test file(s) not judged` : '') + (bundledSkipped.size ? ` · ${bundledSkipped.size} bundled file(s) not read` : '') + (themeSheetFindings.warned ? ` · ${themeSheetFindings.warned} theme-stylesheet finding(s) at warn` : '') + (storyFindings.warned ? ` · ${storyFindings.warned} story finding(s) at warn` : '') // #589, #640, #641, #694
  // #640 — the generated files this run read: library code, and the ones whose marker the base did not have
  const generatedSeen = generatedLib?.seen ? [...generatedLib.seen].filter(([, m]) => m).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)) : []
  const generatedFiles = generatedSeen.filter(([, m]) => m.library).map(([file, m]) => ({ file, marker: m.marker }))
  const generatedOwn = generatedSeen.filter(([, m]) => !m.library).map(([file, m]) => ({ file, marker: m.marker, reason: m.reason }))
  // #639 — the render targets this run read: library-like, and the ones the change turned into render targets (judged normally)
  const renderSeen = renderLib?.seen ? [...renderLib.seen].filter(([, m]) => m).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)) : []
  const renderCountOf = (file) => renderFound.reduce((n, f) => n + (f.file === file ? 1 : 0), 0)
  const renderFiles = renderSeen.filter(([, m]) => m.library).map(([file, m]) => ({ file, why: m.why, findings: renderCountOf(file) }))
  const renderBecame = renderSeen.filter(([, m]) => !m.library).map(([file, m]) => ({ file, why: m.why, reason: m.reason }))
  const logRenderTargets = () => {
    if (renderLib) for (const pr of renderLib.conf.problems) dnaLog(`  ⚠ ${shownName(pr)}`)
    if (renderFiles.length || renderBecame.length) dnaLog(`  ℹ ${renderTargetsLine({ files: renderFiles, findings: renderFound.length, became: renderBecame })}`)
  }
  const renderTargetsResult = () => (renderLib && (renderFiles.length || renderBecame.length || renderLib.conf.problems.length) ? { renderTargets: { files: renderFiles, findings: renderFound.length, library: renderFound.map(({ file, line, rule, value, severity }) => ({ file, line, rule, value, severity })), becameInChange: renderBecame, ...(renderLib.conf.problems.length ? { problems: renderLib.conf.problems } : {}) } } : {})
  // #641 — the test files not judged and the story files judged at warn only (core/test-files.mjs)
  const testFilesList = [...testSkipped].map(([file, why]) => ({ file, why })).sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0))
  const storyFilesList = [...storyKinds].map(([file, why]) => ({ file, why })).sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0))
  const testChangedSorted = [...new Set(testChanged)].sort()
  const storyChangedSorted = [...new Set(storyChanged)].sort()
  // a file renamed out of a test path is judged as a new file (scope()); named here
  const testRenamedOut = learner ? [...testRenamedIn].sort((a, b) => (a.to < b.to ? -1 : a.to > b.to ? 1 : 0)) : []
  const logTestFiles = () => {
    if (learner) for (const pr of testCfg.problems) dnaLog(`  ⚠ ${pr}`)
    if (testFilesList.length || storyFilesList.length || testRenamedOut.length) dnaLog(`  ℹ ${testFilesLine({ tests: testFilesList, changed: testChangedSorted, renamedOut: testRenamedOut, audit, stories: { files: storyFilesList, changed: storyChangedSorted, ...storyFindings } })}`)
  }
  const testFilesResult = () => (learner && (testFilesList.length || storyFilesList.length || testRenamedOut.length || testCfg.problems.length) ? { testFiles: { ...(testCfg.problems.length ? { problems: testCfg.problems } : {}), skipped: { count: testFilesList.length, files: testFilesList, ...(testChangedSorted.length ? { changed: testChangedSorted } : {}), ...(testRenamedOut.length ? { renamedOut: testRenamedOut } : {}) }, stories: { count: storyFilesList.length, files: storyFilesList, ...(storyChangedSorted.length ? { changed: storyChangedSorted } : {}), warned: storyFindings.warned, downgraded: storyFindings.downgraded } } } : {})
  // #694 — the bundled files not read (both engines), and a wrong `bundledFiles` config
  const bundledList = [...bundledSkipped].map(([file, why]) => ({ file, why })).sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0))
  const bundledJudgedList = bundledJudged.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0))
  const themeSheetList = [...themeSheetFindings.files].sort() // the theme stylesheets a finding was held at warn in
  const logBundled = () => {
    for (const pr of bundledCfg.problems) dnaLog(`  ⚠ ${pr}`)
    if (bundledList.length) dnaLog(`  ℹ ${bundledLine(bundledList, { usage: !!learner })}`)
    if (bundledJudgedList.length) dnaLog(`  ⚠ ${bundledJudgedLine(bundledJudgedList)}`)
    if (themeSheetFindings.warned) dnaLog(`  ℹ theme stylesheets (#694): ${themeSheetFindings.warned} finding(s) in ${themeSheetList.length} file(s) named _variables, _palette or theme, judged at warn only${themeSheetFindings.downgraded ? ` (${themeSheetFindings.downgraded} of them an error otherwise)` : ''}; their :root, @theme and $variable definitions are not usage (learned engine): ${themeSheetList.join(', ')}`)
  }
  const bundledResult = () => ({
    ...(bundledList.length || bundledCfg.problems.length || bundledJudgedList.length ? { bundledFiles: { count: bundledList.length, files: bundledList, ...(bundledJudgedList.length ? { judged: bundledJudgedList } : {}), ...(bundledCfg.problems.length ? { problems: bundledCfg.problems } : {}) } } : {}),
    ...(themeSheetFindings.warned ? { themeStylesheets: { files: themeSheetList, warned: themeSheetFindings.warned, downgraded: themeSheetFindings.downgraded } } : {}),
  })
  // #658 — the block policy: a wrong config value, once, and how many findings it held at warn
  const logBlockPolicy = () => {
    const blockSeen = blockSeenOf()
    if (blockPolicy?.problem) dnaLog(`  ⚠ ${blockPolicy.problem}`)
    if (Object.values(blockSeen).some(Boolean)) dnaLog(`  ℹ ${blockPolicyLine({ block: blockPolicy.block, ...blockSeen })}`)
  }
  const blockPolicyResult = (blockSeen = blockSeenOf()) => (blockPolicy && (blockPolicy.problem || Object.values(blockSeen).some(Boolean)) ? { blockPolicy: { block: blockPolicy.block, ...blockSeen, ...(blockPolicy.problem ? { problem: blockPolicy.problem } : {}) } } : {})
  const logGenerated = () => { if (generatedFiles.length || generatedOwn.length) dnaLog(`  ℹ ${generatedLine({ files: generatedFiles, library: generatedFound.length, own: generatedOwn })}`) }
  const generatedResult = () => (generatedFiles.length || generatedOwn.length ? { generated: { files: generatedFiles, libraryCount: generatedFound.length, library: generatedFound.map(({ file, line, rule, value, severity }) => ({ file, line, rule, value, severity })), own: generatedOwn } } : {})
  // the vendored files this run read: matched to a registry component, or the project's own (with why)
  const vendoredSeen = vendoredLib?.seen ? [...vendoredLib.seen].filter(([, m]) => m).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)) : []
  const vendoredMatched = vendoredSeen.filter(([, m]) => m.libraryLines).map(([file, m]) => ({ file, component: m.component, share: Math.round(m.share * 1000) / 1000 }))
  const vendoredOwn = vendoredSeen.filter(([, m]) => !m.libraryLines).map(([file, m]) => ({ file, reason: m.reason }))
  const logVendored = () => {
    if (vendored?.unresolved.length) dnaLog(`  ⚠ ${unresolvedLine(vendored.unresolved)}`)
    if (!vendoredOn) return
    if (vendoredProblem) dnaLog(`  ⚠ vendored copies (#589) not told apart — ${vendoredProblem}: every vendored file is judged as the project's own code`)
    dnaLog(`  ℹ ${vendoredLine(vendored, { library: libraryFound.length, libraryFiles: new Set(libraryFound.map((f) => f.file)).size, matched: vendoredMatched.length, own: vendoredOwn.length, source: vendoredLib?.source })}`)
  }
  const vendoredResult = () => (vendored && (vendored.dirs.length || vendored.unresolved.length) ? { vendored: {
    dirs: vendored.dirs.map((d) => ({ dir: d.dir, from: d.from })),
    ...(vendored.unresolved.length ? { unresolved: vendored.unresolved } : {}),
    ...(vendoredLib?.source ? { registry: { commit: vendoredLib.source.commit, date: vendoredLib.source.date } } : {}),
    libraryCount: libraryFound.length,
    library: libraryFound.map(({ file, line, rule, value, severity }) => ({ file, line, rule, value, severity })),
    matched: vendoredMatched,
    own: vendoredOwn,
    ...(vendoredProblem ? { problem: vendoredProblem } : {}),
  } } : {})
  const unreadStylingResultOf = () => (unreadStyling ? { unreadStyling: { total: unreadStyling.total, counts: unreadStyling.counts, libraries: unreadStyling.libraries, files: unreadStyling.files, summary: unreadStyling.summary } } : {})
  const unreasonedHeadline = unreasonedIgnores.length ? `${skippedSuffix ? ' ·' : ' —'} ${unreasonedSuffix(unreasonedIgnores.length)}` : ''
  const UNREASONED_CAP = 8
  const logUnreasoned = () => {
    if (!unreasonedIgnores.length) return
    const n = unreasonedIgnores.length
    const shownIgnores = unreasonedIgnores.slice(0, UNREASONED_CAP).map((c) => `${IGNORE_WHERE(c)} (${c.via}, ${c.rules === 'ALL' ? 'all rules' : c.rules.join(', ')})`).join(', ')
    dnaLog(`\n  ⚠ ${n} ignore${n === 1 ? '' : 's'} with no reason still suppress${n === 1 ? 'es' : ''} findings: ${shownIgnores}${n > UNREASONED_CAP ? ` … and ${n - UNREASONED_CAP} more (\`dna doctor\` lists them all)` : ''} — write the reason after the rule (\`ds-lint-ignore-next-line <rule> — <reason>\`); ${UNREASONED_FUTURE}`)
  }
  const unreasonedResult = () => (unreasonedIgnores.length ? { unreasonedIgnores: unreasonedIgnores.map((c) => ({ file: c.file, line: c.line, ...(c.end ? { end: c.end } : {}), via: c.via, rules: c.rules, suppressed: c.suppressed })) } : {})

  // Issue #257 — written here, once the whole analysis is done, exactly as before (a run
  // that throws earlier still leaves no partial log) — but in bounded chunks, never as one
  // joined string. See `appendLinesChunked`.
  // Issue #279 (item 1) — every write of this run goes through `writeLedgerFile`: a write
  // that fails (a full disk, a read-only `.dna/`, a directory where the file should be) is
  // a named line and exit 1 (`writeFailures`, reported with the result below), never a
  // stack trace that ends the run before its report. What a failed append left on the
  // file's last line stays exactly as it is (the ledger is human-owned, and another run may
  // be appending to the same file); the next append starts on a new line
  // (`appendLinesChunked`), so it cannot be glued onto that.
  // (#334 — the guard is `createWriteGuard`, shared with `dna similar` and `dna allow`.)
  const { write: guardedWrite, failures: writeFailures } = createWriteGuard(ROOT) // [{ file, what, detail, … }]
  // #674 — `pure` (the `--force` comparison of two identities): no log, ledger or state is written
  const writeLedgerFile = pure ? () => false : guardedWrite
  const ioDetail = (e) => writeErrorDetail(ROOT, e)
  writeLedgerFile(logPath, 'log', () => appendLinesChunked(logPath, logLines, logChunkChars, { root: ROOT }))

  // ── decision ledger: dedupe + append, persist severity state ───────────────
  // Issue #197 — tolerant read: a malformed line (git conflict marker, hand-edit,
  // interrupted-write remnant) never crashes this, and — critically — dedupe (`keyOf`)
  // runs over the entries that DID parse only, so a malformed line can never cause every
  // existing decision to look "unknown" and be re-appended in full.
  // #472 — a severity line holding a legacy built-in reason is the same decision as one with
  // the rule's current reason (`currentSeverityReason`): never written a second time
  const keyOf = (d) => [d.type, d.rule, d.scope, currentSeverityReason(d)].join('|')
  // (`existingDecisions`/`malformedDecisionLines` were read once, above, where the upgrade
  // notice needed them — the file is untouched between there and here, and reading it twice
  // would just be two answers to one question.)
  const known = new Set(existingDecisions.map(keyOf))
  // Issue #279 (item 2) — de-duplicated WITHIN the run too, by the same key. `decide` is
  // called once per ignored finding, so a block ignore over 300 declarations of one file
  // appended 300 lines with one key on the run that first saw them — lines the next run's
  // read above treats as one decision. The first of each key is kept, in the order the run
  // made them; every finding, ignored ones included, is still in the log. Existing lines
  // are never rewritten or removed here (`dna start` alone updates a legacy reason, #472).
  //
  // Two runs at the same moment (a pre-commit hook and an editor's `dna mcp`) can still
  // both append the same new decision: each read the ledger before the other wrote. That
  // is left as it is, by decision. Every reader of the ledger already takes it by key
  // (this one, `dna allow`, the dead-path and rules-merge checks), so a repeated line
  // changes nothing any command reports, and the next run appends nothing for it. The same
  // repeat arises anyway when two branches record the same decision and are merged — the
  // ledger is committed — so readers must tolerate it whatever this does. A lock would add
  // a failure of its own (a stale lock left by a killed run, on the hook's path) to prevent
  // a line that is harmless.
  const fresh = []
  const freshKeys = new Set()
  for (const d of decisions) {
    const key = keyOf(d)
    if (known.has(key) || freshKeys.has(key)) continue
    freshKeys.add(key)
    fresh.push(d)
  }
  // Issue #257 — same chunked append as the log: `fresh` grows with the decisions, and its
  // join had the same ceiling.
  // Issue #198, round 3 — the `rules-merge` marker. Kept apart from `fresh` on purpose: it
  // is bookkeeping about what was REPORTED, not a trust decision a human made, so it must
  // not inflate the "N new trust-decision(s)" count or the undocumented-reason check.
  // Deduped by the same key, so a re-run can never write it twice. (#279 — written in the
  // same append, after the decisions, so one failure is one named line.)
  const markerLines = rulesMergeMarker && !known.has(keyOf(rulesMergeMarker))
    ? [JSON.stringify({ ts: new Date().toISOString(), ...rulesMergeMarker })]
    : []
  // #665 — what a check that does not record leaves unsaid: the real decisions (an ignore, an allow, a changed severity).
  // On a project's first run (no state severities AND no ledger) the default severities are only the baseline `--record` writes
  // first; counting them would have every new project told "N not recorded" on each audit. With a ledger, `fresh` is already
  // what the ledger lacks (a clone's changed severity is counted).
  const unrecorded = fresh.filter((d) => !(firstRun && existingDecisions.length === 0 && d.type === 'severity')) // an existing ledger is the record: a clone's first run compares against it
  const ledgerLines = [...fresh.map((d) => JSON.stringify({ ts: new Date().toISOString(), ...d })), ...markerLines]
  // #499 — `ledger: false` (the pre-commit hook's run, `DNA_HOOK=1`): the decision ledger is
  // committed and a hook never stages it, so appending here left it modified after every commit.
  // Nothing is appended and `state.json` is not advanced either (it records the severities as seen,
  // so writing it would make the next explicit run skip these decisions for good); the decisions
  // are counted and named below, and the next `dna check --audit` outside the hook records them.
  // `log.jsonl` is still written: it is gitignored, and it is the record of this run's findings.
  const ledgerSkipped = !keepLedger
  if (ledgerReadError && !ledgerSkipped) writeFailures.push({ file: decisionsPath, what: 'ledger-read', detail: ioDetail(ledgerReadError) })
  const ledgerWritten = !ledgerSkipped && !ledgerReadError && writeLedgerFile(decisionsPath, 'ledger', () => appendLinesChunked(decisionsPath, ledgerLines, logChunkChars, { root: ROOT }))
  // Issue #197 — runs on EVERY invocation (not audit-gated, unlike deadLedgerPathsWarning
  // below): the crash this fixes could happen on any run, including the fast pre-commit
  // hook path, so the warning that replaces it must be visible there too. Never affects
  // exit code / tri-state status. (`rel` is defined further below, alongside the report
  // section — computed there, right before it's first printed/returned.)
  // Issue #165, warning 2 — audit-only (see deadLedgerPathsWarning above), computed
  // against the ledger's final on-disk state for this run (after any fresh append).
  // #279 — asked only of a ledger this run read and wrote. Review F1 — that second read can
  // still fail (the ledger made unreadable, or replaced, while the run was going): a named
  // `ledger-read` failure, never a stack trace that ends the run before its report.
  let deadLedgerPathsWarningMsg = null
  if (audit && ledgerWritten) {
    try { deadLedgerPathsWarningMsg = deadLedgerPathsWarning(ROOT, decisionsPath, ledgerReadOpts) }
    catch (e) { writeFailures.push({ file: decisionsPath, what: 'ledger-read', atEnd: true, detail: ioDetail(e) }) }
  }
  // Issue #157 — an `--audit` run is the only run that has actually looked at the whole
  // tree, so it is the only run that may RECORD a full-audit summary. A diff-mode run
  // records nothing and, crucially, must not erase what a prior audit recorded: the
  // read-modify-write in `writeState` carries `lastAudit` (and `dna similar`'s own
  // sub-key) forward untouched.
  const auditRecord = audit
    ? {
        at: new Date().toISOString(),
        errors: found.length,
        warnings: warns.length,
        filesChecked,
        declsChecked,
        scope: { includePaths: [...(cfg.includePaths || [])] },
      }
    : null
  // #279 (item 1) — not when the ledger write failed: state.json records the severities as
  // SEEN, and the next run decides from it what is new. Written anyway, the decisions this
  // run could not record would never be recorded; left as it was, the next run records them.
  if (ledgerWritten) writeLedgerFile(statePath, 'state', () => writeState(ROOT, statePath, { severities: curSev, ...(rulesNoticeShown.length ? { rulesNoticeShown } : {}), ...(auditRecord ? { lastAudit: { lint: auditRecord } } : {}) }))
  // #665 — a check without `--record` writes no ledger line, but `state.json` (local, gitignored) still keeps what is local:
  // the last full audit and the rules notice already shown. `severities` is left as it was, so the decisions this run did not
  // record are new again on the next run, and `--record` records them.
  else if (stateOnly && ledgerSkipped && !ledgerReadError) writeLedgerFile(statePath, 'state', () => writeState(ROOT, statePath, { ...(rulesNoticeShown.length ? { rulesNoticeShown } : {}), ...(auditRecord ? { lastAudit: { lint: auditRecord } } : {}) }))
  // What a DIFF-mode run reports: the previously recorded audit (possibly none). An
  // `--audit` run is itself the current audit — reporting a "last audit" line there would
  // just be restating the headline it already printed, so it carries none.
  const lastAudit = audit ? null : prevState.lastAudit?.lint ?? null
  // Issue #538 — learned engine only: this run's usage counts. `dna check --audit` refreshes
  // `.dna/usage.json` with them (not a hook run, which writes no ledger state either); a write that
  // fails is said, never claimed. Every learned run says, in one line, when the repo is too small
  // for a convention tier (core/learn.mjs `smallRepoLine`).
  // #723 — and only from committed code: a counted file that is untracked or differs from HEAD holds
  // the write (named); outside git the counts are written and said to be of every file on disk
  const usageRecord = usage && audit && keepLedger && !pure ? usageRecordCheck(ROOT, usage) : null
  const usageWrite = !usageRecord ? null
    : !usageRecord.ok ? { written: false, path: USAGE_PATH, problem: usageRecord.problem, ...(usageRecord.uncommitted ? { uncommitted: usageRecord.uncommitted } : {}) }
      : { ...writeUsage(ROOT, usage), ...(usageRecord.note ? { note: usageRecord.note } : {}) }
  const usageSmall = usage ? smallRepoLine(usage, readLearnConfig(cfg)) : null
  // Issue #539 — the learned system (core/learn-tiers.mjs): the tiers of the values in use and the
  // grid, computed after the coverage pass (#540: the one the verdict judged with). An `--audit`
  // tiers this run's counts (the ones it writes); a diff or hook run tiers the counts
  // `.dna/usage.json` holds (`model.usage`), the system as last learned. A usage.json that was not
  // read is said (`model.usageProblem`), unless a failed write already said why.
  // Review of #540 — an ignore comment naming an old-engine rule the learned engine does not run
  // (`OLD_ENGINE_RULES`) is honoured as an alias (#558, core/judge.mjs `OLD_RULE_AXES`) of the
  // verdict's rules on its axis. Never silent: one line here (every scanned file's ignores, in
  // every mode, as the ignore account reads them); `dna doctor` lists each that suppresses nothing.
  const oldRuleIgnores = learned ? ignoreAccount.result().filter((c) => c.rules !== 'ALL' && c.rules.some((r) => Object.hasOwn(OLD_ENGINE_RULES, r))) : []
  const learnedReport = learned ? [...learnedLines(learned, tieredUsage, { problem: usageWrite && !usageWrite.written ? null : model.usageProblem, rewritten: !!usageWrite?.written, usedOftenOff: audit && !model.usage && !usageWrite?.written && [...found, ...warns].some((e) => e.rule === 'off-system-near-miss' && /from the declared value/.test(e.nearMatch ?? '')) }), ...(oldRuleIgnores.length ? [{ mark: '⚠', text: oldRuleIgnoresLine(oldRuleIgnores) }] : []), ...closedAxesLines(cfg).map((text) => ({ mark: 'ℹ', text })), ...tsThemeLines(model.tsThemes), ...styleVariableLines(model.styleVariables)] : [] // #570: the TS/JS themes read, and what was not; #599: the SCSS/Less variables
  const tsThemesData = tsThemesResult(model.tsThemes) // #570
  const styleVariablesData = styleVariablesResult(model.styleVariables) // #599
  const usageResult = () => (usage ? {
    // #723 — a --record that did not write the counts: why, and every file that held it (`dna check --json` carries it)
    ...(usageWrite && !usageWrite.written ? { usageNotRecorded: { file: USAGE_PATH, problem: usageWrite.problem, ...(usageWrite.uncommitted ? { uncommitted: usageWrite.uncommitted } : {}) } } : {}),
    learnedUsage: { styleBearingFiles: usage.styleBearingFiles, uses: usage.uses, values: usage.entries.size, conventionTier: usageSmall == null, ...(usageSmall ? { smallRepo: usageSmall } : {}), ...(usageWrite ? { file: USAGE_PATH, written: usageWrite.written, ...(usageWrite.problem ? { problem: usageWrite.problem } : {}), ...(usageWrite.uncommitted ? { uncommitted: usageWrite.uncommitted } : {}), ...(usageWrite.note ? { note: usageWrite.note } : {}) } : {}) },
    learnedSystem: learnedSummary(learned, { counts: audit ? 'this run' : tieredUsage ? USAGE_PATH : null, ...(model.usageProblem ? { usageProblem: model.usageProblem } : {}), ...(oldRuleIgnores.length ? { ignoresNamingOldRules: oldRuleIgnores.map((c) => ({ file: c.file, line: c.line, rules: c.rules.filter((r) => Object.hasOwn(OLD_ENGINE_RULES, r)) })) } : {}), ...(tsThemesData ? { tsThemes: tsThemesData } : {}), ...(styleVariablesData ? { styleVariables: styleVariablesData } : {}) }),
  } : {})
  const describeLint = (r) => `${r.errors} error(s), ${r.warnings} warning(s)`

  // ── report — three outcomes, and the middle one is never green: a ✓ is a claim
  // that something was verified, so an empty scope must not render as pass. ─────
  // Issue #314 — a ledger configured by absolute path prints as that path, not as a
  // `../../..` walk out of the project; relative configs print exactly as before.
  const rel = (p) => ledgerLabel(ROOT, cfg, p)
  // Issue #197 — formatted here, now that `rel` exists; computed unconditionally above.
  const malformedLedgerLines = malformedDecisionLines.map((m) => formatMalformedLedgerLine(rel(decisionsPath), m))
  // Issue #279 (item 1) — one line per write that failed, printed last (stderr, like every
  // other `✗` of this command), and `status: 'error'`, exit 1, whatever the findings say:
  // a run whose record could not be kept did not do all of its work.
  const writeFailureResult = writeFailures.map((w) => {
    if (w.what === 'ledger-read' && w.atEnd) {
      return { file: rel(w.file), what: w.what, detail: w.detail, message: `could not read ${rel(w.file)} again at the end of the run (${w.detail}) — this run's decisions were recorded before that; the audit's check for ledger entries naming files that no longer exist was not made` }
    }
    if (w.what === 'ledger-read') {
      return { file: rel(w.file), what: w.what, detail: w.detail, message: `could not read ${rel(w.file)} (${w.detail}) — nothing was appended to it (every decision would have looked new and been recorded again), and ${rel(statePath)} was left as it was, so the next run that can read it records this run's decisions` }
    }
    // review F3 — say what is true: none of the lines, the ones known to be whole, or "some"
    // review F3a — counted from what landed (`appendLinesChunked`): N lines whole, and
    // whether a partial line was left after them. "some or all" only when not counted.
    const known = Number.isInteger(w.linesWritten)
    const told = (total, noun) => w.nothingWritten || (known && w.linesWritten === 0 && !w.partialLine)
      ? `none of this run's ${total} ${noun} ${total === 1 ? 'was' : 'were'} recorded`
      : known
        ? `${w.linesWritten} of this run's ${total} ${noun} ${w.linesWritten === 1 ? 'was' : 'were'} written in full before the write failed${w.partialLine ? ', followed by part of the next one' : ''}; the rest are not recorded`
        : `some or all of this run's ${total} ${noun} may not be recorded`
    const consequence = w.what === 'log'
      ? `${told(logLines.length, logLines.length === 1 ? 'log entry' : 'log entries')} (the findings are in the report above)`
      : w.what === 'ledger'
        ? `${told(ledgerLines.length, 'new ledger line(s)')}, and ${rel(statePath)} was left as it was, so the next run records the decisions that are missing`
        : `the severities this run saw are not recorded, so the next run may report a severity decision again`
    const torn = w.what === 'state' || w.nothingWritten || (known && !w.partialLine) ? '' : '. The partial line stays as it is at the end of the file; the next write starts on a new line after it'
    return { file: rel(w.file), what: w.what, detail: w.detail, message: `could not write ${rel(w.file)} (${w.detail}) — ${consequence}${torn}` }
  })
  const logWriteFailures = () => { for (const w of writeFailureResult) console.error(`\n✗ ds-lint: ${w.message}`) }
  // #613 — every project file this run did not read (a FIFO, a device, a link leading out of the
  // repository, over the cap): `[{ file, why }]`, project-relative where it lies under the root
  const notReadUnsafe = unsafeFilesRead().map(({ file, why, entry }) => ({ file: projectName(ROOT, file), why, ...(entry ? { entry } : {}) }))
  const withUnsafe = (result) => (notReadUnsafe.length ? { ...result, notReadUnsafe } : result)
  const withWriteFailures = (result) => writeFailureResult.length
    ? { ...withUnsafe(result), code: 1, status: 'error', error: writeFailureResult[0].message, writeFailures: writeFailureResult.map(({ file, what, detail }) => ({ file, what, detail })) }
    : withUnsafe(result)
  // #554 — a counting run's summary line says how many findings are new and how many existed
  // #557 review — a staged run (the hook) says what it compared: the index, against HEAD or nothing
  const mode = audit ? 'audit (whole repo)' : `${stagedRun ? (noBase ? 'staged, first commit (no HEAD)' : `staged vs ${base}`) : `diff vs ${base}`} (changed lines)${counting ? ` · ${roseSummary(found.length + warns.length - movedIn.held, existing.length, movedIn.held)}` : ''}`
  // #618 — `countRose.declarations`: what the change declares and removes, and how the run judged it
  const declResult = () => {
    if (!declChange) return null
    if (declChange.problem) return rosePending.length ? { problem: declChange.problem } : null // lazy, as count-rose's own base: named only when a finding on a changed line was judged
    if (!declarationsToReport(declChange, declSeen)) return null
    return { added: keysAsData(changeAdded(declChange)), removed: keysAsData(declChange.removed), held: declSeen.held, judgedAgainstBase: declSeen.strict, ...(declSeen.heldUnseen ? { notKnownAtBase: { held: declSeen.heldUnseen, steps: declChange.unseen } } : {}), ...(declChange.notCompared.length ? { notCompared: declChange.notCompared } : {}) }
  }
  const roseResult = () => (counting ? { existing, countRose: { base: roseRev, new: found.length + warns.length - movedIn.held, ...(movedIn.held ? { movedInHeld: movedIn.held } : {}), existing: existing.length, ...(roseNotCompared.length ? { notCompared: roseNotCompared } : {}), ...(roseMoved.length ? { moved: roseMoved } : {}), ...(roseRenamed.length ? { renamed: roseRenamed } : {}), ...(movedIn.compared.length || movedIn.asNew.length || movedIn.problem ? { movedIn } : {}), ...(declResult() ? { declarations: declResult() } : {}) } } : {})
  // #500 — why a run that checked 0 declarations checked nothing (the exit contract,
  // core/exit-contract.mjs). Audit: no file examined, or none with a declaration. Diff: the
  // changed files dna is meant to read (a resolver exists for the type, available or not, or a
  // style-bearing extension) and did not examine — when none was examined at all, that is
  // `changed-files-unexamined`; otherwise nothing that changed holds anything to check.
  // A diff run never exits 2 for either (Lead, #500 round 3: hooks written by 0.2.30 and
  // earlier would block every commit of a Vue/Svelte/Astro project): the unexamined files are
  // named on a `⚠` line instead (`changedNotCheckedLine`), and listed in `nothingChecked`.
  const changedUnexamined = audit ? [] : [...diffChanged].filter((f) => {
    const s = coverageBySkippedFile.get(f)
    return s && (s.reason !== 'no-resolver' || STYLE_BEARING_EXTS.has(path.extname(f).toLowerCase()))
  }).sort().map((f) => ({ file: f, reason: coverageBySkippedFile.get(f).reason }))
  const emptyReason = audit
    ? (coverageExamined === 0 ? 'no-files-examined' : 'no-declarations')
    : (filesChecked === 0 && changedUnexamined.length ? 'changed-files-unexamined' : 'nothing-changed')
  // Skipped-file report: presence-of-skipped-files-gated (never printed when nothing
  // was skipped — the headline's `skipped 0` says so, computed above), and
  // printed regardless of which of the three outcome branches below fires — never
  // swallowed by an "all good" or "some errors" framing, and never allowed to make a
  // partial scan look complete. One detail line per reason bucket actually present.
  const logCoverageDetails = () => {
    logPathWarnings()
    logVendored() // #589
    logGenerated() // #640
    logRenderTargets() // #639
    logTestFiles() // #641
    logBundled() // #694
    logBlockPolicy() // #658
    if (definitionsNotLinted.size) dnaLog(`  ℹ ${definitionsLine(definitionsNotLinted)}`) // #537
    if (themeDefinitionsNotLinted.size) dnaLog(`  ℹ ${themeDefinitionsLine(themeDefinitionsNotLinted)}`) // #570
    if (shapeDefinitionsNotLinted.size) dnaLog(`  ℹ ${shapeDefinitionsLine(shapeDefinitionsNotLinted)}`) // #694
    if (usageWrite?.written) dnaLog(`  ℹ ${usageWrittenLine(usage)}${usageWrite.note ? ` — ${usageWrite.note}` : ''}`) // #538, #723
    else if (usageWrite) dnaLog(`  ⚠ usage counts not written — ${usageWrite.problem}`) // #538
    for (const l of learnedReport) dnaLog(`  ${l.mark} ${l.text}`) // #539 (the small-repo line of #538 among them)
    if (roseNotCompared.length) dnaLog(`  ⚠ ${notComparedLine(roseNotCompared, roseRev)}`) // #554
    if (roseRenamed.length) dnaLog(`  ℹ ${renamedLine(roseRenamed)}`) // #555
    if (movedIn.compared.length || movedIn.asNew.length) dnaLog(`  ℹ ${movedInLine(movedIn)}`) // #642
    if (movedIn.problem) dnaLog(`  ⚠ moved in (#642): git could not list the moves from outside the checked folder (${shownName(movedIn.problem)}) — every file this change adds is judged as new`)
    if (declChange?.problem && rosePending.length) dnaLog(`  ⚠ declared in this change (#618): the declarations were not compared with the base (${shownName(declChange.problem)}) — a value this change declares counts as declared`)
    else if (declarationsToReport(declChange, declSeen)) dnaLog(`  ℹ ${declaredInChangeLine(declChange, declSeen)}`)
    if (roseMoved.length) dnaLog(`  ℹ ${movedLine(roseMoved)}`) // #555
    logTypescriptNote(tsState, dnaLog)
    if (notReadUnsafe.length) dnaLog(`  ℹ ${unsafeFilesLine(notReadUnsafe)}`) // #613
    if (notReadUnsafe.some((x) => /outside the repository/.test(x.why))) dnaLog(`      fix: ${OUTSIDE_REPO_FIX}`) // #613 review
    for (const n of utilNotRun) dnaLog(`  ⚠ ${n.reason === ENGINE_NOT_RUN || n.reason === CLOSED_NOT_READ ? engineNotRunLine(n) : utilityNotRunLine(n)}`) // #368, #721
    if (!coverageSkips.length && !valueSkips.length && !aliasScanSkips.length && !configLoadSkips.length && !unsupportedNameSkips.length && !tokenFileSkips.length && !tokenConflictSkips.length) return
    if (coverageByReason['resolver-unavailable']) dnaLog(`  ⚠ JS/TS resolver unavailable: ${skippedReason}`)
    if (coverageByReason['no-resolver']) {
      const files = coverageSkips.filter((s) => s.reason === 'no-resolver')
      const exts = [...new Set(files.map((s) => path.extname(s.file) || '(no ext)'))].sort()
      dnaLog(`  ⚠ no resolver for ${exts.join(', ')}: ${files.length} file(s) not examined`)
    }
    if (coverageByReason['parse-error']) {
      for (const s of coverageSkips.filter((s) => s.reason === 'parse-error')) dnaLog(`  ⚠ parse-error: ${s.file} — ${s.detail}`)
    }
    if (coverageByReason['unreadable']) {
      for (const s of coverageSkips.filter((s) => s.reason === 'unreadable')) dnaLog(`  ⚠ unreadable: ${escapeName(s.file)} — ${escapeName(s.detail)}`) // #613: escaped
    }
    // Issue #241 — a token source the alias scan could not parse: its aliases count as
    // nothing, so a primitive only it consumed may be reported as a ghost.
    for (const s of aliasScanSkips) dnaLog(`  ⚠ ${s.reason}: ${s.file} — ${s.detail} (token source: its aliases were not counted as consumption, so ghost-tokens may over-report)`)
    // Issue #262 — a custom property whose name dna does not carry: declared, never tracked.
    for (const s of unsupportedNameSkips) dnaLog(`  ⚠ ${s.reason}: ${capEcho(s.prop)} — declared in ${describeDeclarations(s.declarations)}; ${s.detail} (not a ghost-tokens candidate, and a var() reference to it is not counted)`)
    // Issue #253 — the theme config that could not be executed, by file and error, with
    // what that means for THIS run: nothing the theme declares was read.
    // Issue #261 — and a config that matched and was not the one executed.
    for (const s of configLoadSkips) dnaLog(`  ${themeConfigLine(s, LINT_THEME_CONFIG_CONSEQUENCE[s.reason])}`)
    // Issue #328 — a DTCG token file that was not read
    for (const s of tokenFileSkips) dnaLog(`  ⚠ ${s.reason}: ${s.file} — ${s.detail} (token source: none of its tokens is in the model this run checks against)`)
    for (const s of tokenConflictSkips) dnaLog(`  ⚠ ${s.reason}: ${s.file} — ${s.detail}`)
    // Issue #218 — one line per unresolved VALUE, printed alongside the file-level
    // reasons and gated the same way (nothing skipped → nothing printed, so a project
    // with none of these forms produces byte-identical output).
    for (const s of valueSkips) {
      if (s.reason === FONT_PRIMARY_UNREAD) dnaLog(`  ⚠ ${s.reason}: ${s.file}:${s.line} — ${capEcho(s.value)}: the first entry that is not a generic family${s.via ? ` (in the declaration of --${s.via})` : ''} is one dna does not read (a $variable, an @variable, a token that is not a family name, or a function other than var()), so the primary family is unknown and font-family-allowlist did not judge this usage or its fallbacks; write the family itself first (or a var() of a custom property your tokenSources declare) to have it checked`)
      else dnaLog(`  ⚠ ${s.reason}: ${s.file}:${s.line} — ${capEcho(s.value)} is computed from another colour, so its value is not resolved${s.consumesToken ? ` (it does consume --${s.consumesToken}, which stays counted as used)` : ''}`)
    }
  }
  // File-level (`count`/`byReason`/`files`) keeps exactly the shape #105 defined; #218's
  // value-level skips ride alongside under their own key rather than being folded into a
  // count that means "files not examined". Present only when something was actually
  // skipped, on either level.
  const valueSkipsByReason = valueSkipsByReasonCounts(valueSkips)
  const skippedResult = coverageSkips.length || valueSkips.length || aliasScanSkips.length || configLoadSkips.length || unsupportedNameSkips.length || tokenFileSkips.length || tokenConflictSkips.length
    ? {
      count: coverageSkips.length,
      byReason: coverageByReason,
      files: coverageSkips.map((s) => ({ file: s.file, reason: s.reason, detail: s.detail })),
      ...(aliasScanSkips.length ? { aliasScanCount: aliasScanSkips.length, aliasScan: aliasScanSkips } : {}),
      // Issue #253 — `[{ file, reason: 'config-load-error', detail }]`, present only when a
      // theme config failed to load. Not part of `count`/`files` (those are files matched
      // by includePaths), like `aliasScan` above. Issue #261 — the same list carries
      // `reason: 'config-not-read'` for a further theme config that was not executed.
      ...(configLoadSkips.length ? { configLoadCount: configLoadSkips.length, configLoad: configLoadSkips } : {}),
      // Issue #262 — `[{ prop, reason: 'unsupported-token-name', detail, declarations: [{ file, line, value }] }]`,
      // `--audit` only. Outside `count`/`files`, like `aliasScan`.
      ...(unsupportedNameSkips.length ? { unsupportedNameCount: unsupportedNameSkips.length, unsupportedNames: unsupportedNameSkips } : {}),
      // Issue #328 — `[{ file, reason, detail }]` per DTCG token file not read. Outside `count`/`files`.
      ...(tokenFileSkips.length ? { tokenFileCount: tokenFileSkips.length, tokenFiles: tokenFileSkips } : {}),
      ...(tokenConflictSkips.length ? { tokenConflictCount: tokenConflictSkips.length, tokenConflicts: tokenConflictSkips } : {}),
      ...(valueSkips.length ? { valueCount: valueSkips.length, valuesByReason: valueSkipsByReason, values: valueSkips } : {}),
    }
    : null
  if (found.length || warns.length || existing.length) {
    dnaLog(`\n${found.length ? '✗' : '⚠'} ds-lint — ${found.length} error(s), ${warns.length} warning(s) — ${mode}${skippedSuffix}${unreasonedHeadline}${unreadHeadline}${vendoredHeadline}`)
    // Issue #257 — at most `findingsDisplayCap` lines per severity. The headline above
    // carries the full counts, and what is not printed is said so, with where it is.
    const notPrinted = (list, noun) => {
      if (list.length <= findingsDisplayCap) return
      const notice = `  … ${list.length - findingsDisplayCap} more ${noun}(s) not printed — every finding of this run is in ${rel(logPath)} (runId ${runId}); \`dna check --all-findings\` prints them all`
      dnaLog(notice)
      if (capNoticeToStderr) console.error(notice)
    }
    for (const v of found.length > findingsDisplayCap ? found.slice(0, findingsDisplayCap) : found) dnaLog(`  ERROR  ${v.rule.padEnd(20)} ${v.file}:${v.line}  ${shownEcho(v)}`) // #704: a value over 80 characters cut (log.jsonl and --json keep it whole)
    notPrinted(found, 'error')
    for (const v of warns.length > findingsDisplayCap ? warns.slice(0, findingsDisplayCap) : warns) dnaLog(`  warn   ${v.rule.padEnd(20)} ${v.file ? v.file + ':' + v.line + '  ' : ''}${shownEcho(v)}`)
    notPrinted(warns, 'warning')
    // #554 — the findings on changed lines whose value's count did not rise in the file
    if (existing.length) {
      dnaLog(`  ${existing.length} existing finding(s) on changed lines — the count of each one's value did not rise in its file${roseMoved.length ? ', or fell by as much in another changed file (moved),' : ''} since ${roseRev ? roseRev.slice(0, 12) : base}, so none blocks:`)
      for (const v of existing.length > findingsDisplayCap ? existing.slice(0, findingsDisplayCap) : existing) dnaLog(`  exists ${v.rule.padEnd(20)} ${v.file}:${v.line}  ${shownEcho(v)} (${v.severity})`)
      notPrinted(existing, 'existing finding')
    }
    logCoverageDetails()
  } else if (declsChecked === 0) {
    dnaLog(`ds-lint — nothing to check (${filesChecked} file(s) in scope, 0 declarations) — ${mode}${audit ? '' : '; run with --audit for a full scan'}${skippedSuffix}${unreasonedHeadline}${unreadHeadline}${vendoredHeadline}`)
    logCoverageDetails()
    if (emptyReason === 'changed-files-unexamined') dnaLog(`  ⚠ ${changedNotCheckedLine(changedUnexamined)}`) // #500
    // Issue #157 — a no-op is NOT a pass, and an empty diff says nothing about the debt
    // already in the tree. Never silent: either the last full audit's dated summary, or
    // an explicit statement that none has been recorded. Exit code and `status: 'no-op'`
    // are untouched — the pre-commit hook stays fast and must not start failing on old
    // debt.
    if (!audit) dnaLog(`  ℹ ${lastAuditLine(lastAudit, cfg.includePaths, describeLint)}`)
    if (rulesUpgradeNotice) dnaLog(`\n${rulesUpgradeNotice}`)
    logStaleness() // #664
    if (stalenessUncounted.length) dnaLog(`\n  ⚠ ${stalenessNotCountedLine(stalenessUncounted)}`)
    if (pinnedLine) dnaLog(`\n  ⚠ ${pinnedLine}`) // #362
    if (agentBlockWarningMsg) dnaLog(`\n  ⚠ ${agentBlockWarningMsg}`)
    if (identityTrackingWarningMsg) dnaLog(`\n  ⚠ ${identityTrackingWarningMsg}`)
    logIdentityDuplicateKeys()
    if (inventoryDriftWarningMsg) dnaLog(`\n  ⚠ ${inventoryDriftWarningMsg}`)
    if (deadLedgerPathsWarningMsg) dnaLog(`\n  ⚠ ${deadLedgerPathsWarningMsg}`)
    if (stateWarningMsg) dnaLog(`\n  ⚠ ${stateWarningMsg}`) // #400
    for (const w of malformedLedgerLines) dnaLog(`\n  ⚠ ${w}`)
    logUnreasoned() // #361
    logWriteFailures()
    return withWriteFailures({ code: 0, status: 'no-op', emptyReason, ...(changedUnexamined.length ? { changedUnexamined } : {}), errors: [], warnings: [], typescript: typescriptInfo(tsState), staleness, ...(stalenessNotChecked ? { stalenessNotChecked, stalenessNotCheckedFix: stalenessNotCheckedFixText } : {}), ...(stalenessUncounted.length ? { stalenessNotCounted: stalenessUncounted } : {}), ...pinnedResult(), ...outOfDateResult(), ...unreviewedResultOf(), ...unreadClassResultOf(), ...unreadResultOf(), ...unreadStylingResultOf(), skipped: skippedResult, ...(tokenModes.length ? { tokenModes } : {}), coverage: { matched: coverageMatched, examined: coverageExamined, skipped: coverageSkips.length }, pathWarnings, ...(outsideProject.length ? { outsideProject } : {}), ...(ruleWarnings.length ? { ruleWarnings } : {}), ...(rulesUpgradeNotice ? { rulesUpgradeNotice } : {}), ...(ledgerSkipped && unrecorded.length ? { decisionsNotRecorded: { count: unrecorded.length, file: rel(decisionsPath), fix: 'dna check --audit --record' } } : {}), ...(lastAudit ? { lastAudit } : {}), ...(agentBlockWarningMsg ? { agentBlockWarning: agentBlockWarningMsg } : {}), ...(identityTrackingWarningMsg ? { identityTrackingWarning: identityTrackingWarningMsg } : {}), ...(identityDuplicateKeys.length ? { identityDuplicateKeys } : {}), ...(identityUnreadValues.length ? { identityUnreadValues } : {}), ...(identityUnreadText.length ? { identityUnreadText } : {}), ...(inventoryDriftWarningMsg ? { inventoryDriftWarning: inventoryDriftWarningMsg } : {}), ...(deadLedgerPathsWarningMsg ? { deadLedgerPathsWarning: deadLedgerPathsWarningMsg } : {}), ...(stateWarningMsg ? { stateWarning: stateWarningMsg } : {}), ...(malformedLedgerLines.length ? { malformedLedgerLines } : {}), ...(ignoreBlocks.length ? { ignoreBlocks } : {}), ...unreasonedResult(), ...(utilNotRun.length ? { rulesNotRun: utilNotRun } : {}), ...(definitionsNotLinted.size ? { definitionsNotLinted: definitionsResult(definitionsNotLinted) } : {}), ...(themeDefinitionsNotLinted.size ? { themeDefinitionsNotLinted: definitionsResult(themeDefinitionsNotLinted) } : {}), ...(shapeDefinitionsNotLinted.size ? { shapeDefinitionsNotLinted: definitionsResult(shapeDefinitionsNotLinted) } : {}), ...usageResult(), ...roseResult(), ...vendoredResult(), ...generatedResult(), ...renderTargetsResult(), ...testFilesResult(), ...bundledResult(), ...blockPolicyResult(), ...fixResult() })
  } else {
    // Issue #218 — a value dna could not resolve makes the tick a claim it cannot fully
    // back, on exactly the same grounds as an unexamined file: `⚠` here, never `✓`.
    dnaLog(`${coverageSkips.length || valueSkips.length || aliasScanSkips.length || configLoadSkips.length || unsupportedNameSkips.length || tokenFileSkips.length || tokenConflictSkips.length || unreasonedIgnores.length || utilNotRun.length || unreadStyling ? '⚠' : '✓'} ${unreadStyling && unreadStyling.total >= factsRead ? 'ds-lint — no findings, but most styling was not read' : 'ds-lint clean'} — ${filesChecked} file(s), ${declsChecked} declaration(s) — ${mode}${skippedSuffix}${unreasonedHeadline}${unreadHeadline}${vendoredHeadline}`)
    logCoverageDetails()
  }
  // Ignore-block visibility (post-review follow-up to #166): one summary line per
  // block that actually suppressed >=1 finding — informational only, never affects
  // status/exit code, but makes a block that silently swallowed many lines obvious at
  // a glance instead of invisible. Printed in both the "found violations" and the
  // "clean" branches above (a fully-suppressed run is exactly the case this matters
  // most for) but not the no-op branch, which returns before reaching here — a no-op
  // run checked zero declarations, so no block could have suppressed anything.
  for (const b of ignoreBlocks) {
    const ruleLabel = b.rules === 'ALL' ? 'ALL' : b.rules.join(', ')
    dnaLog(`  ⚠ ignore block ${b.file}:${b.start}–${b.end} suppressed ${b.suppressed} finding(s) (${ruleLabel})${b.reason ? ` — "${b.reason}"` : ''}`)
  }
  if (ledgerSkipped && unrecorded.length) dnaLog(`\n  ${unrecorded.length} new trust-decision(s) not recorded in ${rel(decisionsPath)} (a check writes no tracked file, #665) — \`dna check --audit --record\` records them`) // #499, #665
  if (fresh.length && ledgerWritten) dnaLog(`\n  ${fresh.length} new trust-decision(s) → ${rel(decisionsPath)}`) // #279: never claimed for a write that failed
  if (undocumented.length) { dnaLog(`\n  ⚠ ${undocumented.length} decision(s) with NO reason:`); for (const d of undocumented) dnaLog(`     ${d.type} · ${d.rule}${d.scope ? ' · ' + d.scope : ''}`) }
  logUnreasoned() // #361
  { const outsideNote = ledgerOutsideNote(ROOT, cfg); if (outsideNote) dnaLog(`\n  ${outsideNote}`) } // #498
  dnaLog(`\n  logs → ${rel(logPath)} · decisions → ${rel(decisionsPath)}   ·   ignore: // ds-lint-ignore-line <rule> — <reason>   ·   block: // ds-lint-ignore-start <rule> — <reason> … // ds-lint-ignore-end`)
  if (rulesUpgradeNotice) dnaLog(`\n${rulesUpgradeNotice}`)
  logStaleness() // #664
  if (stalenessUncounted.length) dnaLog(`\n  ⚠ ${stalenessNotCountedLine(stalenessUncounted)}`)
  if (pinnedLine) dnaLog(`\n  ⚠ ${pinnedLine}`) // #362
  if (agentBlockWarningMsg) dnaLog(`\n  ⚠ ${agentBlockWarningMsg}`)
  if (identityTrackingWarningMsg) dnaLog(`\n  ⚠ ${identityTrackingWarningMsg}`)
  logIdentityDuplicateKeys()
  if (inventoryDriftWarningMsg) dnaLog(`\n  ⚠ ${inventoryDriftWarningMsg}`)
  if (deadLedgerPathsWarningMsg) dnaLog(`\n  ⚠ ${deadLedgerPathsWarningMsg}`)
  if (stateWarningMsg) dnaLog(`\n  ⚠ ${stateWarningMsg}`) // #400
  for (const w of malformedLedgerLines) dnaLog(`\n  ⚠ ${w}`)
  // errors/warnings: the same finding objects (rule, file, line, value, snippet) already
  // logged to log.jsonl and printed above — returned here too so a library caller (the
  // MCP server) gets structured findings without re-parsing stdout or the log file.
  // Issue #257 — `findingsLog`: where this run's findings were logged, and under which
  // `runId` (the log is append-only across runs). Present only when the run logged
  // something. `errors`/`warnings` here are always complete; a consumer that shows fewer
  // (the console above, the MCP payload) points at this.
  // #279 — `writeFailures` (`[{ file, what: 'log' | 'ledger' | 'ledger-read' | 'state', detail }]`), with
  // `status: 'error'` and exit 1, present only when a write failed.
  logWriteFailures()
  return withWriteFailures({ code: found.length ? 1 : 0, status: found.length ? 'fail' : 'pass', errors: found, warnings: warns, typescript: typescriptInfo(tsState), ...(logLines.length ? { findingsLog: { file: rel(logPath), runId, entries: logLines.length } } : {}), staleness, ...(stalenessNotChecked ? { stalenessNotChecked, stalenessNotCheckedFix: stalenessNotCheckedFixText } : {}), ...(stalenessUncounted.length ? { stalenessNotCounted: stalenessUncounted } : {}), ...pinnedResult(), ...outOfDateResult(), ...unreviewedResultOf(), ...unreadClassResultOf(), ...unreadResultOf(), ...unreadStylingResultOf(), ...offGridResultOf(), skipped: skippedResult, ...(tokenModes.length ? { tokenModes } : {}), coverage: { matched: coverageMatched, examined: coverageExamined, skipped: coverageSkips.length }, pathWarnings, ...(outsideProject.length ? { outsideProject } : {}), ...(ruleWarnings.length ? { ruleWarnings } : {}), ...(rulesUpgradeNotice ? { rulesUpgradeNotice } : {}), ...(ledgerSkipped && unrecorded.length ? { decisionsNotRecorded: { count: unrecorded.length, file: rel(decisionsPath), fix: 'dna check --audit --record' } } : {}), ...(lastAudit ? { lastAudit } : {}), ...(agentBlockWarningMsg ? { agentBlockWarning: agentBlockWarningMsg } : {}), ...(identityTrackingWarningMsg ? { identityTrackingWarning: identityTrackingWarningMsg } : {}), ...(identityDuplicateKeys.length ? { identityDuplicateKeys } : {}), ...(identityUnreadValues.length ? { identityUnreadValues } : {}), ...(identityUnreadText.length ? { identityUnreadText } : {}), ...(inventoryDriftWarningMsg ? { inventoryDriftWarning: inventoryDriftWarningMsg } : {}), ...(deadLedgerPathsWarningMsg ? { deadLedgerPathsWarning: deadLedgerPathsWarningMsg } : {}), ...(stateWarningMsg ? { stateWarning: stateWarningMsg } : {}), ...(malformedLedgerLines.length ? { malformedLedgerLines } : {}), ...(ignoreBlocks.length ? { ignoreBlocks } : {}), ...unreasonedResult(), ...(utilNotRun.length ? { rulesNotRun: utilNotRun } : {}), ...(definitionsNotLinted.size ? { definitionsNotLinted: definitionsResult(definitionsNotLinted) } : {}), ...(themeDefinitionsNotLinted.size ? { themeDefinitionsNotLinted: definitionsResult(themeDefinitionsNotLinted) } : {}), ...(shapeDefinitionsNotLinted.size ? { shapeDefinitionsNotLinted: definitionsResult(shapeDefinitionsNotLinted) } : {}), ...usageResult(), ...roseResult(), ...vendoredResult(), ...generatedResult(), ...renderTargetsResult(), ...testFilesResult(), ...bundledResult(), ...blockPolicyResult(), ...fixResult() })
}

/** Issue #538 — the closing line of a learned `--audit` that wrote `.dna/usage.json`. */
export function usageWrittenLine(usage) {
  const n = usage.entries.size, f = usage.styleBearingFiles
  return `usage counts → ${USAGE_PATH}: ${usage.uses} use${usage.uses === 1 ? '' : 's'} of ${n} value${n === 1 ? '' : 's'} in ${f} style-bearing file${f === 1 ? '' : 's'} (learned engine)`
}

/** Issue #537 — the closing line naming the variable definitions the learned engine did not lint
 *  (`file → count`): they define tokens, they are not usage. */
export function definitionsLine(byFile) {
  const n = [...byFile.values()].reduce((a, b) => a + b, 0)
  return `${n} variable definition${n === 1 ? '' : 's'} ($x: / @x:) in ${byFile.size} file${byFile.size === 1 ? '' : 's'} read as token definitions, not linted as usage (learned engine): ${[...byFile.keys()].sort().join(', ')}`
}
/** Issue #570 — the closing line naming the facts on TS/JS theme objects' definition lines the
 *  learned engine did not lint (`file → count`): the theme declares them, they are not usage. */
export function themeDefinitionsLine(byFile) {
  const n = [...byFile.values()].reduce((a, b) => a + b, 0)
  return `${n} theme definition${n === 1 ? '' : 's'} in ${byFile.size} TS/JS theme file${byFile.size === 1 ? '' : 's'} read as a declared system source, not linted as usage (learned engine): ${[...byFile.keys()].sort().join(', ')}`
}
/** Issue #694 — the closing line naming the theme definitions the learned engine did not lint (`file →
 *  count`): a global stylesheet's root-element background, the values of a theme stylesheet, and the
 *  typography and scale sections of a theme made by a call. Definitions of the theme, not usage. */
export function shapeDefinitionsLine(byFile) {
  const n = [...byFile.values()].reduce((a, b) => a + b, 0)
  return `${n} theme definition${n === 1 ? '' : 's'} in ${byFile.size} file${byFile.size === 1 ? '' : 's'} (a global stylesheet's root background on :root, html or body; a theme stylesheet named _variables, _palette or theme; the typography and scale sections of a createTheme-style call) read as definitions, not linted as usage (learned engine): ${[...byFile.keys()].sort().join(', ')}`
}
/** …and the same on the result (`--json`, MCP): `{ count, files: [{ file, count }] }`. */
export function definitionsResult(byFile) {
  return { count: [...byFile.values()].reduce((a, b) => a + b, 0), files: [...byFile].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([file, count]) => ({ file, count })) }
}
