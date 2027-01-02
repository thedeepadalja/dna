/**
 * `dna doctor` (#162) — one-screen integration status. `dna check` verifies conformance
 * to an identity; doctor verifies the HARNESS around it is actually wired in — the
 * consumer that motivated this (docs/DNA-REPORT.md 2.1 suggestion 4) had all six
 * integration points off and found out one at a time, over an afternoon. "Installed but
 * inert" is design-law test 2 (packages/dna/CLAUDE.md) applied to the tool itself.
 *
 * Read-only, advisory, no fixer: reports ok/warn/missing/unknown per line plus the one
 * command/edit that fixes it. `ok` means "nothing to do on this line" — a check whose
 * detail describes a real problem is `warn`, never `ok` (design law #2: a status must
 * never read as fine when it isn't). Reuses the existing detectors rather than
 * re-implementing them — see each check's comment for which symbol it calls.
 *
 * Isolation: reads nothing outside `root`, no network, ZERO writes in every case, exit 0
 * always (see runDoctor's caller in bin/dna.mjs and doctor-tools.mjs — neither maps a
 * status to a non-zero exit).
 *
 * Since #253 the `theme-config` check EXECUTES the project's `tailwind.config.*` (an
 * `import()` — the config's own code runs, as it does under `dna check`), through the
 * same loader `dna check` and `dna start` use. That loader writes nothing (#260 — it used
 * to retry an ESM-syntax `.js` file in a CommonJS package through a temp copy beside the
 * config, which doctor had to decline and report as `unknown`; it now evaluates the text
 * in memory), so doctor reports what `dna check` would. Zero writes holds in every case.
 */
import { escapeName, packageJsonText, readProjectText, readRegularText, withReadGuard } from './safe-read.mjs'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { currentEngine, engineChosen } from './engine.mjs'
import { readClosedAxes, closedAxesLines, notHonouredDetail } from './closed-axes.mjs' // #721
import { ledgerGitignoreEntries } from './gitignore.mjs'
import { dnaStateIssue } from './dna-state.mjs'
import { readIdentity, describeDuplicateKey, describeUnreadValue, declaredValuesEquivalent, unreadIdentityText, describeUnreadText, escapeInvisible, jsonForDisplay } from './identity.mjs'
// #322 — identity text (an entry name, a value, a reason, a pair) printed for reading: invisible
// characters escaped. Source text, config text and commands to copy are printed as written.
const shown = (x) => (x == null ? x : escapeInvisible(String(x)))
import { readdirSorted } from './path-order.mjs'
import { hasAgentBlock } from './agent-instructions.mjs'
import { HOOK_MARKER, HOOK_CALL, GUARDED_NO_SIMILAR, isCurrentContent, repoPlace, withRepoPlaceCache, subdirAdvice, hookTarget, shownPath, shownFile, parseHookConfigPath, hookLineGuarded, inspectPreCommit, presentConfigPath, hookLine, hooksPathSentence, leftoverSentence, noHooksSentence, NO_HOOKS_FIX, IGNORED_SENTENCE, outsideAdvice, linkRefusal, stuckSentence, runningProblems, pastedLineRisk, PASTED_CONVERTS, topBodyPlan, pastedPackageLines, hasPackageChecks, bodyIsExact, wrapBodyEdit, packageBlockTarget, topSpec, malformedWhat, TOP_LABEL, PACKAGE_OWN_HOOKS } from './hook.mjs'
import { COULD_NOT_ASK_GIT, identityStaleness, stalenessNotCheckedFix, stalenessNotCounted, stalenessNotCountedLine, stalenessNotCountedAdvice, identityTracking, isDnaCatchAll, loadConfig, ConfigNotFoundError, ConfigInvalidError, DEFAULT_CONFIG, NON_CONFIGURABLE_RULES, IDENTITY_GATED_RULES, PROJECT_GATED_RULES, resolveSpacingRule, spacingExceptionProblems, makeSiteReader, defaultRulesFor, notOnEngineWarnings, ghostAliasConsumption, ghostUsageFiles, noteTokenUsage, ghostConfigRefs, IGNORED_LEDGER_KEYS, ledgerKeysText, readJsonlTolerant, resolveLedgerPath } from './lint.mjs'
import { NEAR_MISS, UNUSUAL } from './judge.mjs' // #540
import { readNearMatch } from './near-match.mjs' // #367 — the `rules` line names a `nearMatch` value not used
import { learnConfigProblems } from './system-declared.mjs' // #539 — and a `learn` value not used
import { EXEC_DISABLED_DETAIL, execConfigEnabled } from './exec-config.mjs'
import { TOKEN_SOURCE_ENTRY_FIX, TOKEN_SOURCE_NO_MATCH_FIX, MATCHES_NO_FILE, CASE_ONLY, buildModel, themeConfigSkips, expandTokenSources, resolveClassPrefix, CONFIG_NOT_READ, THEME_SECTION_NOT_READ, THEME_KEY_FAILS, expandGlobs, STYLESHEET_RE } from './model.mjs'
import { unreviewedValues, unreviewedSummary, reviewNoteDisagreements, noteFacts, OBSERVATION_BLOCKS } from './backlog.mjs'
import { walkDecisions, driftSummary, driftFixes, driftNotCheckedText, driftKindText, DRIFT_KINDS } from './decisions.mjs'
import { readTokenScopes, scopeMatches, staleChoices, chooseDefinition, redefinedRecords, preferSuggestions, tokenScopesHintLines, darkModeVariant, darkModeVariantText, darkModeNotReadLine, OUTSIDE_DARK_MODE } from './token-scopes.mjs'
import { hslChannelsAsColor, scanHslVarCorroboration } from './start.mjs'
import { loadSeed, SeedUnreadableError, seedPlace } from './seed.mjs'
import { normalizeColorFn } from './color-forms.mjs'
import { pinnedValues, pinnedEntryText, declaredWhere, PINNED_FIX } from './pinned.mjs'
import { identityHealth, readIdentityHealth, healthSummary, HEALTH_KINDS } from './health.mjs'
import { readContrast, formatRatio, notCheckedForNewForm } from './contrast.mjs'
import { unscannedStyles, readUnscannedStyles, unscannedSummary, unscannedGroups, unscannedKinds, unscannedIdentityNote } from './unscanned.mjs'
import { scopeProblems, scanFiles, scanScope } from './scope.mjs'
import { resolverFor, RESOLVERS } from './resolvers.mjs'
import { readClassHelpers, readVariantModules, unreadClassSummary, showToken } from './class-names.mjs' // #473
import { unreadSummary } from './dialects.mjs' // #587
import { findVendored, vendoredDirOf, vendoredMatcher } from './vendored.mjs' // #589
import { inventoryDirProblems } from './library.mjs'
import { systemSource } from './system-sources.mjs'
import { DTCG_FILE_RE, DTCG_FILE_REASONS, DTCG_SPEC, CONFLICTING_TOKEN_VALUE, tokenModeLine } from './dtcg.mjs'
import { activeTypescript, withProjectTypescript, describeTypescript, typescriptFileLabel, typescriptInfo, TS_NOT_FOUND_REASON } from './ts-capability.mjs'
import { withParseCache } from './parse-cache.mjs'
import { scopedEntries, unscopedAllows, factOf, factHolds } from './allow-scope.mjs' // #692, #757
import { oldLedgerOf, oldLedgerText } from './old-ledger.mjs' // #723
import { identityOutOfDate, identityFreshness, REFRESH } from './identity-out-of-date.mjs' // #723
import { otherDnaInstalls, dnaPackageOf, installText, managerOf, globalUpdateCommand, globalRemoveCommand } from './which-dna.mjs' // #723

// ── 1. identity present + age/staleness (reuses identityStaleness, core/lint.mjs) ──────
// #276 — how many unread pieces of text the line names before `… and N more`; the same
// cap as the tokenScopes list below and the `dna start --force` diff.
const UNREAD_TEXT_CAP = 8
const STALENESS_UNCHECKED = 'the ds-lint config could not be read, so there is no scope to count commits over (the `rules` line says why)'
function checkIdentity(root, configPath, scan = null) {
  // #523 — .dna (or the identity file) a link leading outside the project, dangling, or a loop: not read
  const linkIssue = dnaStateIssue(root)
  if (linkIssue) return { id: 'identity', status: 'unknown', detail: `unknown — ${linkIssue.problem}`, fix: linkIssue.fix }
  const identity = readIdentity(root)
  if (!identity) {
    return { id: 'identity', status: 'missing', detail: 'no .dna/identity.yaml found', fix: 'dna start' }
  }
  // #316 — staleness is counted over the scope `dna check` counts it over: the loaded ds-lint
  // config (`--config` / `config` included), through core/scope.mjs. It used to be
  // `identity.includePaths ?? ['src']` — a key the identity never has, so always `src`. A config
  // that cannot be read gives no scope to count over: no count is made, and the line says so.
  let cfg = null, configUnread = false
  try { cfg = loadConfig(root, configPath) } catch { configUnread = true }
  const outcome = cfg ? identityStaleness(root, cfg) : null
  const staleness = outcome?.notChecked ? null : outcome
  // #316 — git timed out or printed more than the output limit: staleness was not checked
  const gitUnanswered = outcome?.notChecked ? outcome.reason : null
  // #350 — tokenSources patterns staleness cannot count: named on the line (never `ok`), and
  // `stalenessNotCounted` beside it
  const uncounted = cfg ? stalenessNotCounted(root, cfg) : []
  const uncountedDetail = uncounted.length ? `; ${stalenessNotCountedLine(uncounted)}` : ''
  const uncountedFields = uncounted.length ? { stalenessNotCounted: uncounted } : {}
  // #402 review — an entry dna cannot read at all (not a string, a NUL, an unclosed "[") is
  // fixed by writing it as a pattern, not by moving it inside the project. #403 — the advice
  // the not-counted line gives (`stalenessNotCountedAdvice`): what clears it, never an "accept
  // it" that leaves it in place, and an entry matching only by case written as on disk
  const UNCOUNTED_FIX = stalenessNotCountedAdvice(uncounted)
  // Issue #229 — a key written more than once in one block. The parser resolves it
  // first-wins and records every occurrence; this line is `warn` (never `ok`: a file whose
  // keys are ambiguous is not "present and right") and names each duplicate by key, line
  // and value. `duplicateKeys` rides on the check object as structured data for `--json`
  // and `dna_doctor` — additive, present only when there is something to report, so a
  // well-formed identity's doctor output is unchanged.
  const dups = identity.duplicateKeys ?? []
  const dupDetail = dups.length
    ? `${dups.length} duplicated key${dups.length === 1 ? '' : 's'} — ${dups.map(describeDuplicateKey).join(' ')}`
    : null
  // Issue #291 — a recorded value with no px (`round: { value: "50%" }`): the same line,
  // on the same terms — named by rule, value and line, `unreadValues` beside it.
  const unreadValues = identity.unreadValues ?? []
  const unreadDetail = unreadValues.length
    ? `${unreadValues.length} value${unreadValues.length === 1 ? '' : 's'} not read as px — ${unreadValues.map(describeUnreadValue).join('; ')}`
    : null
  // Issue #276 — text the parser does not take in at all (a line under no block dna reads,
  // a field it does not carry, text after an entry's closing brace …): it affects nothing,
  // and `dna start --force` does not write it back. Before this only that `--force` named
  // it. The first `UNREAD_TEXT_CAP` are named here, `unreadText` holds them all.
  const unreadText = unreadIdentityText(identity)
  const textDetail = unreadText.length
    ? `${unreadText.length} piece${unreadText.length === 1 ? '' : 's'} of text dna does not read — ${unreadText.slice(0, UNREAD_TEXT_CAP).map(describeUnreadText).join('; ')}${unreadText.length > UNREAD_TEXT_CAP ? `; … and ${unreadText.length - UNREAD_TEXT_CAP} more (\`--json\` names all ${unreadText.length})` : ''}`
    : null
  const problemDetail = [dupDetail, unreadDetail, textDetail].filter(Boolean).join('; ') || null
  const dupFields = { ...(dups.length ? { duplicateKeys: dups } : {}), ...(unreadValues.length ? { unreadValues } : {}), ...(unreadText.length ? { unreadText } : {}) }
  const problemFix = [
    dupDetail ? 'rename or delete the extra line(s) in .dna/identity.yaml, or run `dna start --force` (rewrites the file without duplicate keys and names each one it repaired)' : '',
    unreadDetail ? 'write each such value as a px number or a px / rem length in .dna/identity.yaml (a percentage radius belongs in `radiusIdioms`), or delete the entry' : '',
    textDetail ? 'in .dna/identity.yaml, move each such piece of text into a field dna reads or a `# comment` (a space before the `#`), or delete it — `dna check` ignores it and `dna start --force` does not write it back' : '',
  ].filter(Boolean).join('; and ')
  // #723 — the one staleness test `dna check` makes (`identityFreshness`, core/identity-out-of-date.mjs):
  // the declared values compared with the identity, the commit count only the context. `scan.outOfDate`
  // is that comparison, from the model doctor already builds (absent when it could not be built)
  const fresh = staleness || scan?.outOfDate ? identityFreshness(staleness, scan?.outOfDate ?? null) : null
  const notCheckedDetail = gitUnanswered ? `; staleness not checked — ${gitUnanswered}` : ''
  // #720 — one short line and the README section, not the whole --force paragraph on one line
  const STALE_FIX = 'run `dna start --force`: it re-derives `from: code` entries and entries a provenanceSeed rule governs, keeps `dna allow` and other hand-recorded entries, and prints a diff — entry by entry: docs/REFERENCE.md, "`from`, seed rules and hand fixes"'
  if (fresh?.state === 'out-of-date') {
    return {
      id: 'identity',
      status: 'warn',
      // check's line, then the commit count doctor has always shown, as context (never a second verdict)
      detail: `present, but ${fresh.line}${staleness?.brief ? `; ${staleness.brief}` : ''}${notCheckedDetail}${problemDetail ? `; ${problemDetail}` : ''}${uncountedDetail}`,
      fix: [REFRESH, problemFix, uncounted.length ? UNCOUNTED_FIX : ''].filter(Boolean).join('; and '),
      freshness: fresh.state,
      ...dupFields,
      ...uncountedFields,
    }
  }
  if (fresh?.state === 'stale') {
    return {
      id: 'identity',
      status: 'warn',
      detail: `present, but stale; ${staleness?.head ?? fresh.line}${problemDetail ? `; ${problemDetail}` : ''}${uncountedDetail}`, // #720: the count, not the --force paragraph (STALE_FIX)
      fix: STALE_FIX,
      freshness: fresh.state,
      ...dupFields,
      ...uncountedFields,
    }
  }
  if (problemDetail) {
    return {
      id: 'identity',
      status: 'warn',
      detail: `present, but ${problemDetail}${fresh ? `; ${fresh.line}` : ''}${configUnread ? `; staleness not checked — ${STALENESS_UNCHECKED}` : gitUnanswered ? `; staleness not checked — ${gitUnanswered}` : ''}${uncountedDetail}`,
      // #402 — and what git reported, when git failed
      fix: gitUnanswered && outcome.gitFailed ? `${problemFix}; and ${stalenessNotCheckedFix(outcome, '`dna doctor`')}` : problemFix,
      ...dupFields,
      ...uncountedFields,
    }
  }
  if (gitUnanswered && !problemDetail) {
    // #402 — git failed (not a timeout or the output limit): the fix is what git reported
    return { id: 'identity', status: 'unknown', detail: `present; staleness not checked — ${gitUnanswered}${uncountedDetail}`, ...uncountedFields, fix: stalenessNotCheckedFix(outcome, '`dna doctor`') } // #429: the fix `dna_check` carries too
  }
  if (configUnread) {
    return { id: 'identity', status: 'unknown', detail: `present; staleness not checked — ${STALENESS_UNCHECKED}`, fix: 'fix the ds-lint config the `rules` line names, then run `dna doctor` again' }
  }
  const freshDetail = fresh ? `; ${fresh.line}` : ''
  if (uncounted.length) return { id: 'identity', status: 'warn', detail: `present${freshDetail}${uncountedDetail}`, fix: UNCOUNTED_FIX, ...uncountedFields, ...(fresh ? { freshness: fresh.state } : {}) }
  // the count is the only signal there: the fix says what `--force` keeps and re-derives (STALE_FIX)
  if (fresh?.state === 'not-compared') return { id: 'identity', status: 'unknown', detail: `present${freshDetail}`, fix: STALE_FIX, freshness: fresh.state }
  return { id: 'identity', status: 'ok', detail: `present${freshDetail}`, fix: null, ...(fresh ? { freshness: fresh.state } : {}) }
}

// ── 2. .dna/identity.yaml tracked in git, not ignored (reuses identityTrackingWarning,
//    core/lint.mjs) ─────────────────────────────────────────────────────────────────
/** Issue #354 (review) — the sentence naming the ledger lines the catch-all must be cut down
 *  to: the files `dna check` really writes (`ledgerDir`/`logFile`/`stateFile`), by the same
 *  function `dna start` proposes them with. An unreadable config names no path rather than
 *  guess the default ones. With no ledger setting it is the sentence it always was. */
function ledgerLinesAdvice(root, configPath) {
  let cfg
  try { cfg = loadConfig(root, configPath) ?? {} } catch { return 'keep only the lines for the two ledger files dna itself manages (`dna start` proposes them; the config could not be read, so they are not named here)' }
  const { entries, outside } = ledgerGitignoreEntries(root, cfg, path)
  const outsideNote = outside.length ? `; ${outside.join(' and ')} ${outside.length === 1 ? 'is' : 'are'} outside the project, so no line of this .gitignore covers ${outside.length === 1 ? 'it' : 'them'}` : ''
  if (!entries.length) return `keep no ledger lines${outsideNote}`
  return `keep only the ${entries.length === 2 ? 'two lines' : 'line'} dna itself manages (${entries.join(', ')})${outsideNote}`
}

function checkIdentityTracked(root, configPath) {
  // #543 (q) — the link problem is named here too, not "no .dna/identity.yaml to track" beside it
  const linkIssue = dnaStateIssue(root)
  if (linkIssue) return { id: 'identity-tracked', status: 'unknown', detail: `unknown — ${linkIssue.problem}`, fix: linkIssue.fix }
  const identityPath = path.join(root, '.dna/identity.yaml')
  if (!fs.existsSync(identityPath)) {
    return { id: 'identity-tracked', status: 'missing', detail: 'no .dna/identity.yaml to track', fix: 'dna start' }
  }
  // #401 — git is asked, so a directory below the top of a repository is never "not a git repository"
  const place = repoPlace(root)
  if (place.status === 'not-git') {
    return { id: 'identity-tracked', status: 'unknown', detail: 'unknown — not a git repository', fix: null }
  }
  if (place.status === 'git-error') {
    return { id: 'identity-tracked', status: 'unknown', detail: `unknown — ${COULD_NOT_ASK_GIT} whether this directory is in a git repository: ${place.message}`, fix: null }
  }
  // #416 — a dna project below the top (a package of a monorepo) is asked about like the top:
  // git answers from the package (`git ls-files --error-unmatch -- .dna/identity.yaml` there)
  if (place.status === 'subdir') {
    const a = subdirAdvice(place, configPath)
    if (!a.project) return { id: 'identity-tracked', status: 'unknown', detail: `unknown — ${a.sentence}`, fix: null }
  }
  const tracking = identityTracking(root)
  if (!tracking) return { id: 'identity-tracked', status: 'ok', detail: '.dna/identity.yaml is tracked', fix: null }
  const warning = tracking.message
  if (warning.startsWith(COULD_NOT_ASK_GIT)) return { id: 'identity-tracked', status: 'unknown', detail: warning, fix: null }
  // #416 review — the fix names the rule git names (`git check-ignore -v`); a `.dna/` catch-all is
  // cut down to the ledger lines, any other rule (a package directory a .gitignore above ignores)
  // must stop covering the file
  const by = tracking.ignoredBy
  const fix = !warning.includes('git-ignored') ? 'git add .dna/identity.yaml'
    : by && isDnaCatchAll(by.pattern) ? `remove the ${JSON.stringify(by.pattern)} catch-all (${by.source}, line ${by.line}), ${ledgerLinesAdvice(root, configPath)}, then git add .dna/identity.yaml`
      : by ? `change the rule ${JSON.stringify(by.pattern)} (${by.source}, line ${by.line}) so it no longer covers .dna/identity.yaml (git does not look inside a directory it ignores, so a later "!" line cannot bring the file back while a directory above it is ignored), then git add .dna/identity.yaml`
        : 'find the rule with git check-ignore -v -- .dna/identity.yaml, change it so it no longer covers the file, then git add .dna/identity.yaml'
  return { id: 'identity-tracked', status: 'missing', detail: warning, fix }
}

// ── 3. agent-instruction block present in CLAUDE.md/AGENTS.md ───────────────────────
function checkAgentBlock(root) {
  const hasBlock = (p) => {
    if (!fs.existsSync(p)) return false
    try { return hasAgentBlock(readProjectText(p)) } catch { return false }
  }
  const claudePath = path.join(root, 'CLAUDE.md')
  const agentsPath = path.join(root, 'AGENTS.md')
  if (hasBlock(claudePath) || hasBlock(agentsPath)) {
    return { id: 'agent-block', status: 'ok', detail: 'agent-instruction block present', fix: null }
  }
  return { id: 'agent-block', status: 'missing', detail: 'agent-instruction block missing from CLAUDE.md/AGENTS.md', fix: 'dna agent-block' }
}

// ── 4. pre-commit hook present, dna-marked, current body ────────────────────────────
// #348 — in the hooks directory git actually runs (`hookTarget`, core/hook.mjs: asked of
// git, so `core.hooksPath` and a linked worktree's shared hooks directory are honoured).
// With no `core.hooksPath` the lines are the ones this check always printed.
// The `--config` compared against is the one the installed hook carries
// (`parseHookConfigPath`, issue #215 revision) — never doctor's own `--config`, which
// answers a different question (which config THIS doctor run reads).
function checkHook(root, configPath) {
  const t = hookTarget(root)
  if (t.status === 'not-git') {
    return { id: 'hook', status: 'unknown', detail: 'unknown — not a git repository', fix: null }
  }
  // #401 — below the top of a repository: the top is named. #418: a dna project of its own there
  // (a monorepo package) is judged by its own marked block in the pre-commit file git runs at the
  // top (or the line #416 printed, pasted by hand); `unknown` only where dna keeps no block for it
  if (t.status === 'subdir') {
    const a = subdirAdvice(t, configPath)
    if (!a.project) return { id: 'hook', status: 'unknown', detail: `unknown — ${a.sentence}`, fix: null }
    // #418 — a package: its own block in the pre-commit file git runs at the top
    const p = packageBlockTarget(t, a, configPath)
    if (p.problem) return { id: 'hook', status: 'unknown', detail: `unknown — ${a.head}; dna keeps no block for it: ${p.problem}`, fix: `add this line yourself to ${a.where}, which runs dna's check in this project on every commit: ${a.line} — dna does not look for it there, so this line stays unknown; in CI, run \`${a.ci}\` here (the changed lines) or \`${a.audit}\` (a full scan)` }
    if (p.noHooks) return { id: 'hook', status: 'missing', detail: `${noHooksSentence(p.t)} — ${a.head}`, fix: `${NO_HOOKS_FIX.replace(/^Run/, 'run')}, then run \`dna hook install --force\` here` }
    const line = checkHookInHooksPath(p.view, p.spec)
    return p.t.mode === 'git-dir' ? withLinkNote(p.view, line, { pkg: true }) : line
  }
  if (t.status === 'foreign-git') return { id: 'hook', status: 'unknown', detail: `unknown — ${t.message.replace(/; nothing written$/, '')}`, fix: null } // #653 review
  if (t.status === 'git-error') {
    return { id: 'hook', status: 'unknown', detail: `unknown — could not ask git where it runs hooks from: ${t.message}`, fix: null }
  }
  // #348 round 2 — an empty core.hooksPath, or one no file can be under: no hook runs at all
  if (t.mode === 'no-hooks') return { id: 'hook', status: 'missing', detail: `${noHooksSentence(t)}${t.leftover ? ` — ${leftoverSentence(t)}` : ''}`, fix: `${NO_HOOKS_FIX.replace(/^Run/, 'run')}, then run \`dna hook install\`` }
  if (t.mode === 'hooks-path') return checkHookInHooksPath(t)
  // #418 — packages' blocks in git's own pre-commit file: the top's own block (or dna's whole-file
  // body they follow) is checked; with none, the whole file, as before
  let text = null
  // #523: a chain of more than 32 links is not read (Linux would follow up to 40); `withLinkNote` names it
  if (!t.linkLoop) { try { text = fs.statSync(t.file).isFile() ? readRegularText(t.file) : null } catch { /* the whole-file check names it */ } }
  // #461 — a package's line pasted by hand is a package's check too: `dna hook install` keeps it
  if (hasPackageChecks(text)) return withLinkNote(t, checkHookInHooksPath(t, topSpec(t)))
  return withLinkNote(t, checkHookInGitDir(t))
}

// #387 — `.git/hooks/pre-commit` is a symlink to a file outside the project (or one git
// ignores, or a chain of links too long to follow), or `.git/hooks` is a link to a directory
// outside the project: the line names the link and its target, and a fix that would be refused
// (`dna hook install`, `--force` too) is replaced by what to do instead. An `ok` line keeps no
// fix, unless the file it ends at is not executable: git skips it, and dna will not touch it.
// #418 `pkg`: from a package, `.git/hooks` linked to a directory other repositories share gets no
// line to add there (the top's guarded line neither): only the per-repository alternative
function withLinkNote(t, line, { pkg = false } = {}) {
  const r = linkRefusal(t)
  if (!r) return line
  // git could not say whether it ignores the target: `unknown`, as with core.hooksPath (#348)
  if (r.kind === 'ignore-unknown') return { ...line, status: 'unknown', detail: `unknown — ${r.what}`, fix: null }
  const exists = !t.linkLoop && fs.existsSync(t.file) // #523: not looked at through a chain over the cap
  const detail = exists ? `${line.detail} — ${r.what}` : `no pre-commit hook runs — ${r.what}${r.kind === 'loop' || r.kind === 'unresolved' ? '' : ', and nothing exists there'}`
  if (line.status === 'ok') {
    let executable = true
    if (process.platform !== 'win32') { try { fs.accessSync(t.realFile, fs.constants.X_OK) } catch { executable = false } }
    if (!executable) return { ...line, status: 'warn', detail: `${detail}; ${shownPath(t, t.realFile)} is not executable, so git skips it`, fix: `run \`chmod +x ${shownPath(t, t.realFile)}\` yourself (dna does not change a file it will not write)` }
    return { ...line, detail, fix: null }
  }
  if (line.status === 'unknown') return { ...line, detail, fix: null }
  const fix = pkg && r.kind === 'hooks-dir' ? PACKAGE_OWN_HOOKS : r.fix
  return { ...line, detail, fix: `dna does not write ${r.kind === 'hooks-dir' ? 'there' : 'through it'}, --force or not: ${fix}` }
}

function checkHookInGitDir(t) {
  const hookPath = t.file
  const shown = shownPath(t, hookPath)
  if (t.linkLoop) return { id: 'hook', status: 'missing', detail: `no ${shown}`, fix: 'dna hook install' } // #523: nothing is read through a chain over the cap; `withLinkNote` names it and replaces the fix
  if (!fs.existsSync(hookPath)) {
    return { id: 'hook', status: 'missing', detail: `no ${shown}`, fix: 'dna hook install' }
  }
  // a directory, or a link to one (#387): no hook body to read
  if (!fs.statSync(hookPath).isFile()) return { id: 'hook', status: 'unknown', detail: `unknown — cannot read ${shown} (not a file)`, fix: null }
  let body = null
  try { body = readRegularText(hookPath) } catch { /* unreadable — reported as not dna-marked, as before #348 */ }
  if (!body?.includes(HOOK_MARKER)) {
    return { id: 'hook', status: 'missing', detail: `${shown} exists but is not dna-marked (foreign hook)`, fix: 'dna hook install --force' }
  }
  // Parse the installed body's OWN --config, then compare against what `dna hook
  // install` would write for exactly that path — never doctor's own --config.
  const installedConfigPath = parseHookConfigPath(body)
  const configNote = installedConfigPath ? `passes --config=${installedConfigPath}` : 'no --config'
  if (isCurrentContent(body, installedConfigPath)) {
    return { id: 'hook', status: 'ok', detail: `dna-marked pre-commit hook present, current body (${configNote})`, fix: null }
  }
  return {
    id: 'hook',
    status: 'warn',
    detail: `dna-marked pre-commit hook present, but its body is outdated (${configNote}) — differs from what dna currently ships (marker: ${HOOK_MARKER})`,
    // dna hook install replaces an existing dna-marked hook in place without needing
    // --force (#161) — --force is only required to replace a FOREIGN, non-dna-marked
    // hook, which this branch (the file carries HOOK_MARKER) is not.
    fix: 'dna hook install',
  }
}

// #348 — `core.hooksPath` points away from git's own hooks directory, so a hook there is
// never run. The line names the directory git runs hooks from, says a hook in git's own
// directory is not run (naming a dna hook left there), and judges the pre-commit file git
// runs: `ok` only when dna's line is in it and would run.
// #418 — `spec` (core/hook.mjs `packageBlockTarget` / `topSpec`): the same judgement of a block
// marked with a directory — a monorepo package's, or the top's beside them in git's own hooks
// directory — named as that block; without it, #348's line, every text as before.
function checkHookInHooksPath(t, spec = null) {
  const s = inspectPreCommit(t, spec)
  const shown = shownFile(t)
  const where = spec ? spec.intro(s).join(' ') : `${hooksPathSentence(t)}${t.leftover ? ` ${leftoverSentence(t)}` : ''}`
  const line = spec ? spec.lineFor() : hookLine()
  const hook = (status, detail, fix) => ({ id: 'hook', status, detail: `${detail} — ${where}`, fix })
  // a package's block is written only with --force (or a yes); the top's beside them, when dna owns the rest of the file, without
  const install = spec && spec.owned(s) ? 'dna hook install' : 'dna hook install --force'
  const here = spec && spec.label !== TOP_LABEL ? ' (run here)' : ''
  // #387 round 3 — git cannot reach a file there either: no pre-commit hook runs
  if (s.problem?.kind === 'unresolved') return hook('missing', `no pre-commit hook runs — ${shown} cannot be followed to a file: ${stuckSentence(t, s.problem.stuck)}`, 'fix the link (or core.hooksPath) so it leads to a file, then run `dna hook install` (dna does not write or create anything for it, --force or not)')
  if (s.problem?.kind === 'unreadable') return hook('unknown', `unknown — cannot read ${shown} (${s.problem.error})`, null)
  if (s.problem?.kind === 'ignore-unknown') return hook('unknown', `unknown — could not ask git whether it ignores ${shown}: ${s.problem.message}`, null)
  if (s.problem?.kind === 'malformed') {
    return hook('warn', `${shown} has ${malformedWhat(s.problem, spec?.label)}`, 'fix or delete those lines by hand, then run `dna hook install --force`')
  }
  const ignoredNote = IGNORED_SENTENCE(shownPath(t, t.realFile))
  if (!s.present) {
    const what = !s.dirExists ? `${shownPath(t, path.dirname(t.file))} does not exist, so no pre-commit hook runs` : !s.exists ? `${shown} does not exist` : `${shown} has no ${spec ? spec.name.replace(/^dna's /, 'dna ') : 'dna line'}`
    if (t.outside) {
      // #348 round 2 — who else runs that file, and the line that is safe there
      const a = outsideAdvice(t)
      if (spec) return hook('missing', what, `dna does not write outside this repository: ${a.who}, and a block for ${spec.label} there would run where that directory does not exist — give this repository its own hooks (\`git config --local core.hooksPath .githooks\`) and run \`dna hook install --force\` here`)
      return hook('missing', what, `dna does not write outside this project: ${a.who}. Add this guarded line to it, which does nothing where ./node_modules/.bin/dna is absent: ${a.guarded} — or give this repository its own hooks (\`git config --local core.hooksPath .githooks\`) and run \`dna hook install --force\``)
    }
    if (s.ignored) return hook('missing', `${what}; ${ignoredNote}, and dna will not write it`, `add this line yourself — to ${shown} if it is yours, or to the hook script the tool that generates it runs: ${line}`)
    if (s.shebang && !s.shebang.shell) return hook('missing', `${what}; it is a ${s.shebang.interpreter} script (\`${s.shebang.line}\`), so dna does not add its shell line to it`, nonShellFix(s))
    if (spec) return hook('missing', what, `${install}${here} — ${s.exists ? `appends ${spec.name} to ${shown}, keeping what is there` : `creates ${shown} with ${spec.name}`}${install.endsWith('--force') ? ' (without --force it prints the block to add)' : ''}`)
    return hook('missing', what, `dna hook install --force — ${s.exists ? `appends dna's line to ${shown}, keeping what is there` : `creates ${shown} with dna's line`} (without --force it prints the line to add)`)
  }
  const configPath = presentConfigPath(s)
  const configNote = configPath ? `passes --config=${configPath}` : 'no --config'
  // #418 — a labelled block holding lines of the user's own (core/hook.mjs `inspectLabelled`): dna's
  // check in it, if any, named; dna never rewrites such a block, so its fixes are edits by hand
  const user = s.block?.user
  const at = s.block ? `${spec ? spec.name : "dna's block"} in ${shown} (lines ${s.block.start + 1}–${s.block.end + 1}${user ? (user.check ? `; dna's check on line ${user.check.line + 1}, beside lines of your own` : '; lines of your own') : ''})`
    : s.line ? `dna's ${s.line.guarded ? 'guarded ' : ''}line${spec ? ` for this project (${spec.label})` : ''} in ${shown} (line ${s.line.index + 1})`
    : s.copied ? `a copy of dna's hook body in ${shown} (its check on line ${s.copied.index + 1})`
    : `dna's hook body in ${shown} (lines ${s.body.start + 1}–${s.body.end + 1})`
  const notRunning = runningProblems(s, shown, t)
  if (notRunning.length) return hook('warn', `${at} does not run: ${notRunning.map((p) => p.why).join('; ')}`, notRunning.map((p) => p.fix).join('; '))
  // the fix is a command to paste: a --config path with a space or quote is single-quoted
  const flag = !configPath ? '' : /^[\w./-]+$/.test(configPath) ? ` --config=${configPath}` : ` --config='${configPath.replace(/'/g, `'\\''`)}'`
  if (user) {
    const keep = 'dna does not rewrite a block holding lines it did not write, so this is an edit by hand'
    if (!user.check) return hook('warn', `${at} holds no dna check line dna recognises, so it does not check ${spec.label === TOP_LABEL ? 'the top' : 'this project'}`, `add this line to it yourself (${keep}): ${line}`)
    if (!user.check.current) return hook('warn', `${at} is outdated (${configNote}) — its check line is in an older form`, `make line ${user.check.line + 1} this one yourself (${keep}): ${user.check.want(configPath)}`)
  } else if (s.block && !s.block.current) {
    return hook('warn', `${at} is outdated (${configNote}) — differs from what dna currently ships`, `${spec ? install : 'dna hook install --force'}${flag}${here} — replaces only ${spec ? 'that' : "dna's"} block`)
  }
  // #418 — dna's whole-file hook body, packages' blocks after it: replaced by the top's own block
  if (s.body && !s.body.current) {
    // #461 — lines in it that are not dna's: `dna hook install` does not rewrite it, so the fix is the edit by hand
    if (!bodyIsExact(s)) return hook('warn', `${at} is not byte for byte the hook dna writes (lines in it were added or changed), and an older dna's \`dna hook install\` at the top would replace the whole file, the packages' checks included`, `${wrapBodyEdit(s)} — an edit by hand: dna does not rewrite lines it did not write`)
    // #461 — byte for byte dna's: not outdated; what follows it is what an older dna's top install drops
    if (spec.label === TOP_LABEL) {
      const pasted = pastedPackageLines(s.text).filter((p) => p.index > s.body.end)
      const blocks = s.blocks.filter((b) => b.label !== TOP_LABEL).map((b) => b.label)
      const after = [...pasted.map((p) => `dna's line for ${p.label} pasted after it (line ${p.index + 1})`), ...(blocks.length ? [`dna's blocks for ${blocks.join(', ')}`] : [])]
      const dropped = [...(pasted.length ? [pasted.length > 1 ? 'those lines' : 'that line'] : []), ...(blocks.length ? ['those blocks'] : [])]
      const exact = `dna's whole-file hook in ${shown} (lines ${s.body.start + 1}–${s.body.end + 1}), exact (${configNote}), with ${after.length ? after.join(' and ') : 'lines of your own after it'}`
      return hook('warn', `${exact}; an older dna's \`dna hook install\` at the top would replace the whole file${dropped.length ? ` and drop ${dropped.join(' and ')}` : ''}`, `dna hook install${flag} — replaces it with ${spec.name}, keeping the other blocks`)
    }
    return hook('warn', `${at} is outdated (${configNote}) — differs from what dna currently ships`, `dna hook install${flag} — replaces it with ${spec.name}, keeping the other blocks`)
  }
  // #348 round 2 — a file git ignores is still the file git runs: dna's line in it runs, but
  // only in this checkout (nobody else gets the file from the repository).
  // #461 — a package's line pasted after dna's exact whole-file hook: it runs, but an older dna's top
  // install drops it — what `dna hook install` names with its ⚠, and converts with --force
  const risk = pastedLineRisk(t, s, spec)
  // #461 — #416's first form of the package's line, pasted: outdated; --force replaces it (and converts dna's exact body)
  // #575 — the guarded line without DNA_HOOK=1 is outdated: a commit through it judges the working tree.
  // In a file dna never writes (outside the project, or one git ignores) the fix is the line to paste;
  // otherwise `dna hook install --force` replaces it, as any outdated line (`spec` null: dna's block —
  // the 0.2.30 line there used to throw on `spec.name`)
  if (s.line && s.line.current === false) {
    const why = s.line.stale === 'no-similar' ? GUARDED_NO_SIMILAR : s.line.guarded ? 'it has no DNA_HOOK=1, so a commit through it checks the working tree, not the staged content' : 'the line is in an older form'
    if ((t.outside && !spec) || s.ignored) {
      const want = t.outside || s.line.guarded ? hookLineGuarded(s.line.configPath) : spec ? spec.lineFor(s.line.configPath) : hookLine(s.line.configPath)
      return hook('warn', `${at} is outdated (${configNote}) — ${why}`, `make line ${s.line.index + 1} this one yourself (dna does not write ${t.outside ? 'a file outside this project' : 'a file git ignores'}): ${want}`)
    }
    return hook('warn', `${at} is outdated (${configNote}) — ${why}${risk ? `; ${risk}` : ''}`, `dna hook install --force${flag}${here} — ${risk ? PASTED_CONVERTS(spec.name) : `replaces it with ${spec ? spec.name : "dna's block"}`}${s.line.guarded ? `; or make line ${s.line.index + 1} this one yourself: ${hookLineGuarded(s.line.configPath)}` : ''}`)
  }
  if (risk) return hook('warn', `${at}, current (${configNote}); ${risk}`, `dna hook install --force${flag}${here} — ${PASTED_CONVERTS(spec.name)}`)
  // #461 — the package's line pasted with dna's whole-file hook that is not exactly dna's: the install's ⚠, its edit by hand
  const plan = spec && spec.label !== TOP_LABEL && s.line && !s.block ? topBodyPlan(t, s, spec) : null
  if (plan && !plan.convert) {
    const w = plan.warnParts(s.text, `dna's line for this project (${spec.label}) on line ${s.line.index + 1}`)
    return hook('warn', `${at}, current (${configNote}); ${w.risk}`, `${w.edit.replace(/\.$/, '')} — an edit by hand: dna does not rewrite lines it did not write`)
  }
  return hook('ok', `${at}, current (${configNote})${s.ignored ? `; ${ignoredNote}, so the line is not shared with the team` : ''}`, null)
}
const nonShellFix = (s) => `call \`${HOOK_CALL}\` from that ${s.shebang.interpreter} script (for example with child_process or subprocess), failing the hook when it exits non-zero`

// ── 5. `dna mcp` registered in a project-level .mcp.json ────────────────────────────
function checkMcpConfig(root) {
  const mcpPath = path.join(root, '.mcp.json')
  if (!fs.existsSync(mcpPath)) {
    return {
      id: 'mcp-config',
      status: 'missing',
      detail: 'no .mcp.json at project root — per-user client configs are unknown, not checked',
      fix: 'add a .mcp.json at the project root registering `dna mcp` as an MCP server (see README.md "MCP server")',
    }
  }
  let parsed
  try {
    parsed = JSON.parse(readProjectText(mcpPath))
  } catch (e) {
    return { id: 'mcp-config', status: 'unknown', detail: `unknown — could not parse .mcp.json: ${e.message}`, fix: null }
  }
  const servers = parsed?.mcpServers && typeof parsed.mcpServers === 'object' ? parsed.mcpServers : {}
  const registersDna = Object.values(servers).some((s) => {
    const cmd = [s?.command, ...(Array.isArray(s?.args) ? s.args : [])].filter(Boolean).join(' ')
    return /\bdna\b/.test(cmd) && /\bmcp\b/.test(cmd)
  })
  if (registersDna) {
    return { id: 'mcp-config', status: 'ok', detail: '`dna mcp` registered in .mcp.json', fix: null }
  }
  return {
    id: 'mcp-config',
    status: 'missing',
    detail: '.mcp.json exists but does not register `dna mcp`',
    fix: 'add an entry to .mcp.json\'s "mcpServers" running `dna mcp` (see README.md "MCP server")',
  }
}

// ── 6. CI step invoking `dna check` (heuristic) ──────────────────────────────────────
// File names looked for here (.github/workflows, .gitlab-ci.yml, pipelines/*.yml) are CI
// tool conventions, not consumer names — check:generic's project-name pattern doesn't
// apply to them.
// #405 — each directory's files in path order (core/path-order.mjs), so with two files that run
// `dna check` the `ci` line names the same one on every file system
function ciCandidateFiles(root) {
  const files = []
  const workflowsDir = path.join(root, '.github', 'workflows')
  if (fs.existsSync(workflowsDir)) {
    for (const e of readdirSorted(workflowsDir)) {
      if (e.isFile() && /\.ya?ml$/.test(e.name)) files.push(path.join(workflowsDir, e.name))
    }
  }
  const gitlabCi = path.join(root, '.gitlab-ci.yml')
  if (fs.existsSync(gitlabCi)) files.push(gitlabCi)
  const pipelinesDir = path.join(root, 'pipelines')
  if (fs.existsSync(pipelinesDir)) {
    for (const e of readdirSorted(pipelinesDir)) {
      if (e.isFile() && /\.ya?ml$/.test(e.name)) files.push(path.join(pipelinesDir, e.name))
    }
  }
  return files
}

function checkCi(root) {
  let files
  try { files = ciCandidateFiles(root) } catch { files = [] }
  for (const f of files) {
    let content
    try { content = readProjectText(f) } catch { continue }
    if (/dna\s+check\b/.test(content)) {
      return {
        id: 'ci',
        status: 'ok',
        detail: `an invocation of dna check detected in ${path.relative(root, f)} (heuristic — a workflow can invoke it indirectly, e.g. via an npm script, without this text appearing)`,
        fix: null,
      }
    }
  }
  return {
    id: 'ci',
    status: 'missing',
    detail: 'not detected — no .github/workflows/*.yml, .gitlab-ci.yml, or pipelines/*.yml file invokes dna check by name (heuristic: "not detected" is not "absent" — an indirect invocation, e.g. via an npm script, would not be seen)',
    fix: 'add a CI step that runs `dna check --audit` (or `npx --no @calibrate-ds/dna check --audit`)',
  }
}

// ── 7. which `dna` runs: local vs PATH ───────────────────────────────────────────────
function readPkgVersion(pkgJsonPath) {
  try { return JSON.parse(readRegularText(pkgJsonPath)).version ?? null } catch { return null }
}

/**
 * Resolve the `dna` binary PATH would run, without executing it and without shelling out
 * to `command -v`/`which`/`where` — those are external programs (`command` in particular
 * is a shell BUILTIN; some platforms, e.g. Ubuntu/CI, ship no standalone `/usr/bin/command`
 * binary at all, so `execFileSync('command', …)` threw ENOENT there and this check could
 * never see a real PATH install on Linux, even though one genuinely existed. #162 round 4).
 *
 * Walks `pathEnv` in Node exactly the way a shell's own PATH lookup does: first directory,
 * first matching name, first hit wins. On POSIX a match is a regular file with the execute
 * bit set (`fs.accessSync(p, fs.constants.X_OK)`); on win32 there is no execute bit, so
 * existence of `dna` + each `PATHEXT` variant (`.CMD`, `.EXE`, `.BAT`, …) is what a shell
 * itself treats as executable, and that is all this checks.
 *
 * Pure function of its inputs (no `process.env` read internally) so it is testable without
 * mutating the real environment — see `test/doctor.test.mjs`'s dedicated resolver fixtures.
 *
 * @param {Object} [opts]
 * @param {string} [opts.platform] - process.platform
 * @param {string} [opts.pathEnv] - the PATH environment variable value
 * @param {string} [opts.pathext] - win32 PATHEXT environment variable value
 * @returns {string|null}
 */
export function resolveDnaOnPath({ platform = process.platform, pathEnv = '', pathext = '.COM;.EXE;.BAT;.CMD' } = {}) {
  const isWin = platform === 'win32'
  const dirs = pathEnv.split(path.delimiter).map((d) => d.trim()).filter(Boolean)
  const exts = isWin ? pathext.split(';').map((e) => e.trim()).filter(Boolean) : ['']
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = path.join(dir, `dna${ext}`)
      let stat
      try { stat = fs.statSync(candidate) } catch { continue }
      if (!stat.isFile()) continue
      if (isWin) return candidate // no execute bit on win32 — existence is what PATH lookup checks
      try { fs.accessSync(candidate, fs.constants.X_OK) } catch { continue }
      return candidate
    }
  }
  return null
}

/** Issue #354 — `major.minor.patch[-prerelease]` as comparable parts, or `null` for any
 *  other spelling (no range resolution, no new dependency: a plain version comparison). */
function parseVersion(v) {
  const m = typeof v === 'string' ? v.trim().match(/^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/) : null
  return m ? { nums: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ?? null } : null
}
/** -1 / 0 / 1 when `a` is older than / the same as / newer than `b`; `null` when either
 *  is not a plain version. A prerelease sorts before its release (semver). */
export function compareVersions(a, b) {
  const x = parseVersion(a), y = parseVersion(b)
  if (!x || !y) return null
  for (let i = 0; i < 3; i++) if (x.nums[i] !== y.nums[i]) return x.nums[i] < y.nums[i] ? -1 : 1
  if (x.pre === y.pre) return 0
  if (x.pre === null) return 1
  if (y.pre === null) return -1
  return x.pre < y.pre ? -1 : 1
}

/** Issue #354 — the `which-dna` finding when there is NO local install and a `dna` on PATH:
 *  the pre-commit hook falls back to that one (`core/hook.mjs`), so when it is older than
 *  the dna running this check, the hook enforces an older rule set than the one the check
 *  just passed under. `warn` then, naming both versions, the consequence and the fix;
 *  otherwise `ok` as before. `declared` is the range the project's package.json declares
 *  for `@calibrate-ds/dna` (information only), or null. Pure: the inputs are the caller's. */
export function pathOnlyFinding({ pathBin, pathVersion, runningVersion, declared = null, others = [] }) {
  const f = pathOnlyFindingOf({ pathBin: escapeName(pathBin), pathVersion: pathVersion == null ? pathVersion : escapeName(pathVersion), runningVersion, declared })
  if (!others.length) return f
  // #723 — the other installs found besides the first on PATH, each named. One that differs from the
  // running dna (older or newer) is a warn; one whose version was not read is `unknown`, never a ✓
  const cmp = (i) => compareVersions(i.version, runningVersion)
  const older = others.filter((i) => cmp(i) === -1)
  const differ = others.filter((i) => cmp(i) !== null && cmp(i) !== 0)
  const unread = others.filter((i) => cmp(i) === null)
  const head = f.detail.replace(/^PATH install only: /, 'no ./node_modules/.bin/dna; first dna on PATH: ')
  const text = ` Other dna installs a developer can run: ${others.map(installText).join(', ')}${older.length ? `; older than ${runningVersion}: ${older.map((i) => escapeName(i.path)).join(', ')}` : ''}${differ.length > older.length ? `; different from ${runningVersion}: ${differ.filter((i) => !older.includes(i)).map((i) => escapeName(i.path)).join(', ')}` : ''}${unread.length ? `; version not read (not compared): ${unread.map((i) => escapeName(i.path)).join(', ')}` : ''}.`
  const detail = `${head}${head.endsWith('.') ? '' : '.'}${text}`
  const alignFix = differ.map((i) => { const pm = managerOf(i); return `${globalUpdateCommand(pm, runningVersion)} (or ${globalRemoveCommand(pm)}) for ${escapeName(i.path)}` })
  const unreadFix = unread.length ? [`check ${unread.map((i) => escapeName(i.path)).join(', ')} with \`<path> --version\` (dna does not run them), and update or remove an older one`] : []
  if (f.status === 'warn') return { ...f, detail, fix: [f.fix, ...alignFix, ...unreadFix].filter(Boolean).join('; ') }
  if (differ.length) return { ...f, status: 'warn', detail, fix: [...alignFix, ...unreadFix, ...(f.fix ? [f.fix] : [])].join('; ') }
  if (unread.length || f.status === 'unknown') return { ...f, status: 'unknown', detail, fix: [...unreadFix, ...(f.fix ? [f.fix] : [])].join('; ') }
  return { ...f, detail }
}
function pathOnlyFindingOf({ pathBin, pathVersion, runningVersion, declared = null }) {
  const compared = compareVersions(pathVersion, runningVersion)
  // nothing to compare: say so (a bare ✓ would claim the hook runs a version nobody read)
  if (compared === null) {
    return {
      id: 'which-dna',
      status: 'unknown',
      detail: `PATH install only: ${pathBin} — PATH dna's version could not be read (or is not a plain version${pathVersion ? `: ${pathVersion}` : ''}), so it was not compared with ${runningVersion ?? 'the dna running this check'}. The pre-commit hook falls back to it when there is no ./node_modules/.bin/dna.`,
      fix: 'install dna in this project (npm install -D @calibrate-ds/dna) so the hook uses ./node_modules/.bin/dna, or check which dna is first on PATH (`dna --version`)',
    }
  }
  const older = compared === -1
  if (!older) return { id: 'which-dna', status: 'ok', detail: `PATH install only: ${pathBin}${pathVersion ? ` (${pathVersion})` : ''}`, fix: null }
  const declaredText = declared ? ` This project's package.json declares "@calibrate-ds/dna": "${declared.range}" in ${declared.section}, but it is not installed here.` : ''
  return {
    id: 'which-dna',
    status: 'warn',
    detail: `PATH install only: ${pathBin} (${pathVersion}) is older than the dna running this check (${runningVersion}), and there is no ./node_modules/.bin/dna. The pre-commit hook falls back to PATH's \`dna\`, so it runs ${pathVersion}, not ${runningVersion}.${declaredText}`,
    fix: 'install dna in this project (npm install -D @calibrate-ds/dna) so the hook uses ./node_modules/.bin/dna, or update the global (npm install -g @calibrate-ds/dna)',
  }
}

/** The range this project's package.json declares for `@calibrate-ds/dna`, with the
 *  section it is in, or null (no package.json, unreadable, or not declared). */
function declaredDnaRange(root) {
  let pkg
  try { pkg = JSON.parse(packageJsonText(root)) } catch { return null }
  for (const section of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
    const range = pkg?.[section]?.['@calibrate-ds/dna']
    if (typeof range === 'string') return { range, section }
  }
  return null
}

const RUNNING_DNA_VERSION = readPkgVersion(fileURLToPath(new URL('../package.json', import.meta.url)))

// ── 7b. which typescript (#330) — the copy that reads JS/TS for this project, and from where ─
// `ok` with the project's own copy, or dna's own (#753: when the project has none, or one dna
// cannot use, which the note names); `warn` only for a dna the project controls, with
// --no-exec-config; `missing` when none can be used — the reason is the one `dna check` and `dna start` print, and it
// names what to install — but only when a JS/TS file is in scope (the scope `dna check`
// lints). With none, typescript is not needed: `ok`, said plainly.
const JSTS_FILE_RE = /\.[cm]?[jt]sx?$/
function hasJsTsInScope(root, configPath) {
  let cfg
  try { cfg = loadConfig(root, configPath) } catch { cfg = null } // unreadable config: the `rules` line says so; judge by the defaults
  for (const f of scanFiles(root, cfg ?? structuredClone(DEFAULT_CONFIG))) if (JSTS_FILE_RE.test(f)) return true
  return false
}
function checkTypescript(root, configPath) {
  const state = activeTypescript()
  const typescript = typescriptInfo(state)
  if (!state.ts && !hasJsTsInScope(root, configPath)) {
    const what = state.reason === TS_NOT_FOUND_REASON ? 'typescript not found' : state.reason
    return { id: 'typescript', status: 'ok', detail: `${what}; not needed: no JS/TS files in scope`, fix: null, typescript }
  }
  // #611 — with config execution off only dna's own typescript is used: the fix is about dna's install
  const ownOnly = !execConfigEnabled()
  if (!state.ts) return { id: 'typescript', status: 'missing', detail: `${state.reason}; JS/TS files are not read`, fix: ownOnly ? OWN_TYPESCRIPT_FIX : TYPESCRIPT_FIX, typescript }
  const where = typescriptFileLabel(state)
  const detail = `${describeTypescript(state)}${where ? ` — ${where}` : ''}`
  // the project's copy passed over (#611: as asked, under --no-exec-config; #753: it has no compiler
  // API) is named, not a warning; under --no-exec-config a dna installed inside the project is a
  // warning (the flag cannot protect against that project)
  if (state.note && !state.localInstall) return { id: 'typescript', status: 'ok', detail: `${detail}; ${state.note}`, fix: null, typescript }
  if (state.note) return { id: 'typescript', status: 'warn', detail: `${detail}; ${state.note}`, fix: 'for a repository you do not trust, run a global dna (`npm i -g @calibrate-ds/dna`), or npx started outside the repository with --cwd (`cd ~ && npx -p @calibrate-ds/dna dna doctor --cwd=<repo> --no-exec-config`), not one installed in it: npx started inside the repository reads its .npmrc, which can run its code', typescript }
  return { id: 'typescript', status: 'ok', detail, fix: null, typescript }
}

/**
 * #723 — which `dna` runs, and every other one a developer of this project could run. The local
 * install (./node_modules/.bin/dna, what the pre-commit hook runs first) is compared with every dna
 * `otherDnaInstalls` (core/which-dna.mjs) finds — PATH without the directories npm, pnpm, yarn and
 * bun add for one run, and the global bin directories they name in the environment — never with
 * "the dna on PATH" as this process sees it: under `npm run doctor` / `npx dna doctor` that was the
 * local binary itself, and a global 0.2.18 went unreported. Nothing found is run; versions are read
 * from package.json. `warn` when any other install is older than the local one (or than the dna
 * running this check, with no local install), or differs from it; `unknown` when a version could
 * not be read; `ok` only when every one found was read and agrees. `env` / `platform`: tests only.
 */
function checkWhichDna(root, { env = process.env, platform = process.platform } = {}) {
  const localBinPath = path.join(root, 'node_modules', '.bin', 'dna')
  const localExists = fs.existsSync(localBinPath)
  const localVersion = localExists ? dnaPackageOf(localBinPath).version ?? null : null
  let localReal = null
  try { localReal = localExists ? fs.realpathSync(localBinPath) : null } catch { /* a shim without a resolvable target */ }
  const { installs } = otherDnaInstalls({ env, platform })
  // a PATH entry outside node_modules that leads to the local install is the local install
  const others = installs.filter((i) => !localReal || i.real !== localReal)
  const installsField = others.length ? { installs: others.map((i) => ({ path: i.path, version: i.version, where: i.where, ...(i.first ? { first: true } : {}) })) } : {}

  if (!localExists && !others.length) {
    return { id: 'which-dna', status: 'missing', detail: 'no ./node_modules/.bin/dna and no `dna` on PATH', fix: 'npm install @calibrate-ds/dna (or npm install -g @calibrate-ds/dna)' }
  }
  if (localExists && !others.length) {
    return { id: 'which-dna', status: 'ok', detail: `local install only: ./node_modules/.bin/dna${localVersion ? ` (${escapeName(localVersion)})` : ''}`, fix: null }
  }
  if (!localExists) {
    const first = others.find((i) => i.first)
    if (!first) {
      // only a global bin directory the environment names, not on PATH: the hook finds no dna
      return { id: 'which-dna', status: 'warn', detail: `no ./node_modules/.bin/dna and no \`dna\` on PATH outside a package manager's run, so the pre-commit hook finds none; installed but not on PATH: ${others.map(installText).join(', ')}`, fix: 'install dna in this project (npm install -D @calibrate-ds/dna) so the hook uses ./node_modules/.bin/dna, or put that global bin directory on PATH', ...installsField }
    }
    return { ...pathOnlyFinding({ pathBin: first.path, pathVersion: first.version, runningVersion: RUNNING_DNA_VERSION, declared: declaredDnaRange(root), others: others.filter((i) => i !== first) }), ...installsField }
  }
  const shownLocal = `./node_modules/.bin/dna${localVersion ? ` (${escapeName(localVersion)})` : ''}`
  const cmp = (i) => compareVersions(i.version, localVersion)
  const older = others.filter((i) => cmp(i) === -1)
  const newer = others.filter((i) => cmp(i) === 1)
  const unread = others.filter((i) => cmp(i) === null)
  const first = others.find((i) => i.first)
  const list = others.map((i) => `${installText(i)}${i.first ? ' — first on PATH: what `dna` in a terminal runs' : ''}`).join(', ')
  if (older.length || newer.length) {
    const olderText = older.length ? ` Older than the local one: ${older.map(installText).join(', ')}${older.some((i) => i.first) ? ' — `dna` typed in a terminal runs an older dna than this project pins' : ''}.` : ''
    const fixes = [...older, ...newer].map((i) => { const pm = managerOf(i, env); return `${globalUpdateCommand(pm, localVersion)} (or ${globalRemoveCommand(pm)}) for ${escapeName(i.path)}` })
    return {
      id: 'which-dna',
      status: 'warn',
      detail: `version mismatch — ./node_modules/.bin/dna is ${localVersion ? escapeName(localVersion) : 'of a version not read'}; the other dna a developer can run outside npm run / npx (PATH without the node_modules/.bin and one-run directories npm, pnpm, yarn and bun add, and the global bin they name): ${list}.${olderText} The pre-commit hook runs the local install; \`dna\` typed in a terminal${first ? ` runs ${escapeName(first.path)}` : ' finds none on PATH'}.`,
      fix: `run dna through the project's install (npx --no @calibrate-ds/dna, or ./node_modules/.bin/dna), and align or remove each other install: ${fixes.join('; ')}`,
      ...installsField,
    }
  }
  if (unread.length || !localVersion) {
    return {
      id: 'which-dna',
      status: 'unknown',
      detail: `${shownLocal}; the version of ${!localVersion ? 'the local install' : unread.map((i) => escapeName(i.path)).join(', ')} could not be read (not a plain version, or no @calibrate-ds/dna package.json found next to it), so it was not compared — other dna found: ${list}`,
      fix: `check each with \`<path> --version\` (dna does not run them), and update an older one (${globalUpdateCommand('npm', localVersion)})`,
      ...installsField,
    }
  }
  if (others.length === 1 && first) {
    return { id: 'which-dna', status: 'ok', detail: `local ./node_modules/.bin/dna (${escapeName(localVersion)}) and PATH's \`dna\` (${escapeName(first.version)}) agree`, fix: null, ...installsField }
  }
  return { id: 'which-dna', status: 'ok', detail: `local ./node_modules/.bin/dna (${escapeName(localVersion)}) and every other dna found agree: ${list}`, fix: null, ...installsField }
}

// ── 8. rule table: what is active, what is off, and WHY it is off (#198) ─────────────
// Informational by design: a rule being `off` is a legitimate choice, not a problem, so
// this line is `ok`. What it exists to make visible is the distinction the per-rule merge
// made possible — a rule off because THIS project's config says so (`config`) versus one
// that ships off (`default`). Before #198 there was no such distinction to report: any
// rule a config did not re-list was off by accident, invisibly, forever.
// The one real problem it can find is a `rules` key matching no rule at all — a typo that
// silently does nothing (#164's class) — and that is `warn`, named, with the fix.
function checkRules(root, configPath) {
  let cfg
  try {
    cfg = loadConfig(root, configPath)
  } catch (e) {
    // Explicit --config path named and not found (#214) — reported as `missing`, not
    // `unknown`: the path is knowable (it's exactly the one the caller named), it just
    // isn't there. `unknown` stays reserved for "can't be determined at all" (bad JSON,
    // no git). Doctor is advisory/read-only, so this never affects doctor's own exit code.
    if (e instanceof ConfigNotFoundError) {
      // #261 — the advice depends on why. "create <path>" is right only for a path with
      // nothing at it; for a directory or an empty value it read "create adir (not a
      // file)" / "create (empty path)", which is not something anyone can do.
      // #399 — no `--config` given and the default path holds a directory: it was found, it is
      // a directory, and no flag named it — neither the line nor the fix mentions `--config`.
      if (e.kind === 'not-a-file' && (!e.explicit || (e.what ?? 'a directory') !== 'a directory')) {
        const what = e.what ?? 'a directory' // #613: a FIFO, a device or an oversized file is named as what it is
        return { id: 'rules', status: 'missing', detail: `config: ${e.given} is ${what}, not a config file`, fix: what === 'a directory' ? `${e.given} is a directory — rename or remove it so dna can read a ds-lint config file at that path` : `replace ${e.given} with a regular ds-lint config file (or remove it)` }
      }
      const fix = e.kind === 'not-a-file'
        ? `${e.given} is a directory — give --config the path of a ds-lint config file, or drop --config to read ds-lint.config.json`
        : e.kind === 'empty'
          ? '--config was given no value — write --config=<path to a ds-lint config file>, or drop the flag to read ds-lint.config.json'
          : `create ${e.lookedFor ?? e.relPath}, or pass an existing --config path`
      // #448 — a path with nothing at it names where it was looked for (resolved from the root),
      // unless that is the path as given
      const at = e.kind === 'missing' && e.lookedFor && e.lookedFor !== e.relPath ? ` at ${e.lookedFor}` : ''
      return { id: 'rules', status: 'missing', detail: `config: ${e.relPath} (missing — named by --config, not found${at})`, fix }
    }
    if (e instanceof ConfigInvalidError) { // #356 — the file, where and why
      return { id: 'rules', status: 'unknown', detail: `unknown — ${e.message}, so the rule table was not read`, fix: e.kind === 'state-link' || e.kind === 'user-ledger' ? e.fix : e.kind === 'ledger-outside' ? e.fix : e.kind === 'engine' ? `write "engine" in ${e.relPath} as "old" or "learned" (or drop it for the default, "old")` : e.kind === 'class-attributes' ? `write "classAttributes" in ${e.relPath} as a list of JSX attribute names, e.g. ["classes", "tw"]` : e.kind === 'rule-severity' ? `write each rule you name in ${e.relPath} as "error", "warn", "off" or an object with a "severity"` : `fix the JSON in ${e.relPath} (or pass a different --config); dna does not accept comments or trailing commas` }
    }
    return { id: 'rules', status: 'unknown', detail: `unknown — could not read the config: ${e.message}`, fix: 'fix the JSON syntax in your ds-lint config file' }
  }
  if (!cfg) return { id: 'rules', status: 'missing', detail: 'no identity — there is no rule table to report on yet', fix: 'dna start' }
  const merge = cfg.rulesMerge || { listed: [], unknown: [], malformed: [] }
  const listed = new Set(merge.listed || [])
  const unknown = merge.unknown || []
  const malformed = merge.malformed || []
  // Round 2, D1 — count and list ONLY real rules. `cfg.rules` deliberately carries a
  // consumer's unrecognized keys through verbatim (nothing they wrote disappears), but they
  // are not rules: counting them inflated the total, and a typo like `ghost-toknes` was
  // listed as "off (config)" in the same line that called it unknown — two contradictory
  // claims about one key. `ds-lint-ignore-syntax` was worse: it is not rule-gated at all
  // (core/lint.mjs emits it at warn on every run), so reporting it as "off" was simply
  // false. The unrecognized keys now appear only in the warn sentence below, which says
  // what they actually do: nothing.
  const notOnEngine = merge.notOnEngine || [] // #540 — an old-engine rule the learned engine does not run, given a severity
  const oldEntries = merge.oldEngineEntries || [] // #540 — every entry of one (its options are read; it is no rule here)
  const names = Object.keys(cfg.rules || {}).filter((n) => !unknown.includes(n) && !oldEntries.includes(n))
  const off = names.filter((r) => (cfg.rules[r]?.severity ?? 'off') === 'off')
  // #298 — a rule the config names, whose identity block does not exist yet
  // (`IDENTITY_GATED_RULES`, core/lint.mjs: `font-family-allowlist` without `fonts:`), is in
  // the table and checks nothing. Counting it as active said a rule was running that was not.
  const waiting = names.filter((r) => !off.includes(r) && Object.hasOwn(IDENTITY_GATED_RULES, r) && !IDENTITY_GATED_RULES[r](cfg.identity))
  // #368 — likewise a utility-class rule the config names in a project with no Tailwind setup
  let tailwind
  const noTailwind = names.filter((r) => !off.includes(r) && Object.hasOwn(PROJECT_GATED_RULES, r) && !(tailwind ??= PROJECT_GATED_RULES[r]({ root, tokenSources: cfg.tokenSources })))
  const active = names.length - off.length - waiting.length - noTailwind.length
  const waitingDetail = (waiting.length
    ? `; ${waiting.length} waiting for an identity block, not running — ${waiting.join(', ')} (\`dna start --force\` writes the block)`
    : '') + (noTailwind.length
    ? `; ${noTailwind.length} waiting for a Tailwind setup, not running — ${noTailwind.join(', ')} (no tailwind.config.* and no Tailwind dependency in package.json)` // generic-ok: names the file kind, not a path
    : '')
  // A malformed entry leaves the rule reading as `off`, but not because anyone chose `off`
  // — saying "(config)" there would credit the human with a decision they did not make.
  const source = (r) => malformed.includes(r) ? 'malformed config entry' : listed.has(r) ? 'config' : 'default'
  const offDetail = off.length
    ? `${off.length} off — ${off.map((r) => `${r} (${source(r)})`).join(', ')}`
    : 'none off'
  // config line (#214): which file this rule table was actually read from, so
  // `doctor --config a.json` and `doctor --config b.json` are visibly distinguishable —
  // matching exactly what `check --config` reads (both go through the same `loadConfig`).
  const configLine = cfg.configFile?.source === 'defaults'
    ? 'config: none found — built-in defaults'
    : `config: ${cfg.configFile?.path} (ok${cfg.configFile?.source === 'explicit' ? ', from --config' : ''})`
  const engine = currentEngine(cfg) // #544
  // named only when one was chosen or it is not the default: a project that chose none keeps its doctor output byte-identical
  // #694 — always named: the default changed to learned, so a project that chose nothing is told which one runs
  const engineDetail = `engine: ${engine}${engineChosen(cfg) ? '' : ' (the default)'}; `
  // #721 — the closed axes (core/closed-axes.mjs), and a turned-on old rule the learned engine does not honour
  const closedInfo = engine === 'learned' ? closedAxesLines(cfg).join('; ') || null : null
  const notHonoured = engine === 'learned' ? readClosedAxes(cfg).notHonoured.map((n) => `${n.rule} is turned on and does not run: ${notHonouredDetail(n)}`) : []
  const detail = `${configLine}; ${engineDetail}${active} of ${names.length} rule(s) active${waitingDetail}; ${offDetail}. A rule your config does not name uses its built-in default (merged per rule); "severity": "off" disables one explicitly.${closedInfo ? ` ${closedInfo}.` : ''}`
  const dud = [
    ...unknown.map((r) => NON_CONFIGURABLE_RULES.has(r)
      ? `${r} (not configurable — always reported at warn, never rule-gated)`
      : `${r} (matches no known rule)`),
    ...malformed.map((r) => `${r} (entry is not an object, so it carries no severity and the rule reads as off)`),
  ]
  // #291 — a rule OPTION that cannot do what was written: `off-grid-spacing.exceptions`.
  const options = spacingExceptionProblems(cfg.rules)
  const nearOptions = readNearMatch(cfg).problems // #367 — a `nearMatch` value not used (the default is)
  const helperOptions = readClassHelpers(cfg).problems // #473 — a `classHelpers` value not used
  const moduleOptions = readVariantModules(cfg).problems // #482 — a `variantModules` value not used
  const learnOptions = [...learnConfigProblems(cfg), ...notOnEngineWarnings(notOnEngine), ...notHonoured] // #539 — a `learn` value not used; #540 — an old-engine rule named; #721
  if (dud.length || options.length || nearOptions.length || helperOptions.length || moduleOptions.length || learnOptions.length) {
    return {
      id: 'rules',
      status: 'warn',
      detail: [detail, dud.length ? `${dud.length} config "rules" entr${dud.length === 1 ? 'y does' : 'ies do'} nothing: ${dud.join(', ')}` : '', ...options, ...nearOptions, helperOptions.length ? `${helperOptions.join('; ')}.` : '', moduleOptions.length ? `${moduleOptions.join('; ')}.` : '', learnOptions.length ? `${learnOptions.join('; ')}.` : ''].filter(Boolean).join(' '),
      fix: [
        dud.length ? `remove or correct those entries in your ds-lint config — each must be an object like { "severity": "warn" }, keyed by one of: ${Object.keys(defaultRulesFor(engine)).join(', ')}` : '',
        options.length ? 'write "exceptions" as a list of px numbers of 0 or more, e.g. { "exceptions": [0, 1, 2] }' : '',
        nearOptions.length ? 'write "nearMatch" as { "colorDeltaE": <number of 0 or more>, "lengthPx": <number of 0 or more> }, e.g. { "colorDeltaE": 2, "lengthPx": 2 }' : '',
        helperOptions.length ? 'write "classHelpers" as a list of function names or { "name", "merges" } objects, e.g. ["classes", { "name": "myCn", "merges": true }]' : '',
        moduleOptions.length ? 'write "variantModules" as an object of module specifier to "cva" or "tv", e.g. { "@/lib/tv": "tv" }' : '',
        notOnEngine.length ? `remove ${notOnEngine.length === 1 ? 'that rule\'s "severity"' : 'those rules\' "severity"'} from your ds-lint config (the learned engine raises ${NEAR_MISS} and ${UNUSUAL} instead), keeping any option it still reads` : '',
        notHonoured.length ? 'close the axes those rules judged in "learn.closed" (at the rule\'s severity), or set the rules to "off"' : '',
        learnOptions.length > notOnEngine.length + notHonoured.length ? 'write "learn" as { "conventionMinUses": <whole number of 1 or more>, "conventionMinFiles": <1 or more>, "smallRepoFiles": <0 or more>, "smallRepoUses": <0 or more>, "grid": <px above 0>, "closed": true | [<axis>, …] | { "<axis>": "error" | "warn" | false } }, every key optional, e.g. { "conventionMinUses": 3, "conventionMinFiles": 2 } — or remove it when the engine is "old"' : '',
      ].filter(Boolean).join('; and '),
    }
  }
  return { id: 'rules', status: 'ok', detail, fix: null }
}

// ── 9. theme config loads (#253) — present ONLY when it does not ───────────────────────
// `dna check` and `dna start` read a project's `tailwind.config.*` by executing it. When
// that fails, the theme's colours, type scale and spacing scale are not read at all, and
// before #253 nothing said so: `start --force` deleted the theme-sourced type scale and
// `check` passed with nothing to enforce. This is the integration-status view of the same
// fact — the harness is wired in, and one of its inputs is not arriving.
//
// Returns `null` (no line at all) when there is nothing to say: no ds-lint config AND no
// identity (`loadConfig` gives nothing to read token sources from), no config among the
// token sources, or a config that loads — including one that loads and declares no
// fontSize, which is not a problem. Never `ok`, so every project whose config loads keeps
// exactly the output it had before this check existed.
//
// Issue #261 — also `warn` when the config that is read loads but FURTHER configs matched
// the token sources and were not executed (dna reads one — see `expandTokenSources`,
// core/model.mjs): each is named, with `themeConfigsNotRead` beside it. Still no line for
// the one-config project.
//
// Issue #277 — and `warn` when the config loads but a theme key dna reads is a function it
// could not evaluate exactly as Tailwind does (core/theme-sections.mjs): each section is
// named, with `themeSectionsNotRead` beside it. A theme of plain values gets no line.
//
// Otherwise `warn` — the import threw. The wording depends on whether an identity exists:
// with one, `check` is enforcing only what it records and `start --force` will carry the
// theme-sourced entries; with none (a ds-lint config is present, `dna start` not yet run)
// neither sentence applies, and it says what does.
async function checkThemeConfig(root, configPath) {
  let cfg
  try { cfg = loadConfig(root, configPath) } catch { return null } // the `rules` check reports an unreadable ds-lint config
  if (!cfg) return null
  let configs, files
  try { ({ configs, files } = expandTokenSources(cfg.tokenSources || [], root)) } catch { return null }
  const tc = (await systemSource('tailwind-config').load(root, { configs, readTheme: false })).outcome // #520: through the Tailwind system source, the loader's outcome only (as before)
  const sections = tc?.loaded === true ? tc.sectionsNotRead ?? [] : []
  const failing = tc?.loaded === true ? tc.keysFailing ?? [] : [] // #324 (item 2)
  const { problem: prefix, fix: prefixFix = '' } = await resolveClassPrefix(root, tc ?? null, files) // #2: a class prefix the config sets and dna could not read
  const prefixDetail = prefix ? `${prefix.file} ${prefix.section} was not read (${prefix.reason}): ${prefix.detail}` : ''
  const classPrefixNotRead = prefix ? { classPrefixNotRead: prefix } : {}
  if (!tc) return prefix ? { id: 'theme-config', status: 'warn', detail: prefixDetail, fix: prefixFix, ...classPrefixNotRead } : null
  if (tc.loaded === true && !tc.notRead.length && !sections.length && !failing.length && !prefix) return null
  // #261 — further theme configs that matched the token sources and were not executed.
  const notRead = tc.notRead.map((n) => n.file)
  const notReadDetail = notRead.length
    ? `${notRead.join(', ')} ${notRead.length === 1 ? 'was' : 'were'} not read (${CONFIG_NOT_READ}): dna reads one theme config per project, as Tailwind itself loads exactly one, and it reads ${tc.file} — nothing ${notRead.length === 1 ? 'that file declares' : 'those files declare'} is in the token model`
    : ''
  const notReadFix = notRead.length ? `list only the theme config dna should read in tokenSources (in a workspace with a config per package, run dna inside the package)` : ''
  const themeConfigsNotRead = notRead.length ? { themeConfigsNotRead: tc.notRead } : {}
  if (tc.loaded === true) {
    // #277 — the sections first: they are about the config that IS read
    const sectionDetail = sections.map((s) => `${tc.file} ${s.section} was not read (${THEME_SECTION_NOT_READ}): ${s.detail}`).join('. ')
    const sectionFix = sections.length ? `write ${sections.map((s) => s.section).join(', ')} as plain values, or remove what the detail names (dna evaluates a theme function only where its answer is the one Tailwind gives)` : ''
    // #324 (item 2) — keys dna does not read, on which the project's own Tailwind build fails
    const failingDetail = failing.map((s) => `${tc.file} ${s.section} (${THEME_KEY_FAILS}): ${s.detail}`).join('. ')
    const failingFix = failing.length ? `fix ${failing.map((s) => s.section).join(', ')} so Tailwind's own build can call ${failing.length === 1 ? 'it' : 'them'} (dna's reading does not depend on ${failing.length === 1 ? 'it' : 'them'})` : ''
    return {
      id: 'theme-config',
      status: 'warn',
      detail: [sectionDetail, failingDetail, prefixDetail, notReadDetail].filter(Boolean).join('. Also: '),
      fix: [sectionFix, failingFix, prefixFix, notReadFix].filter(Boolean).join('; and '),
      ...(sections.length ? { themeSectionsNotRead: sections.map((s) => ({ file: tc.file, section: s.section, reason: THEME_SECTION_NOT_READ, detail: s.detail })) } : {}),
      ...(failing.length ? { themeKeysFailing: failing.map((s) => ({ file: tc.file, section: s.section, reason: THEME_KEY_FAILS, detail: s.detail })) } : {}),
      ...classPrefixNotRead,
      ...themeConfigsNotRead,
    }
  }
  const consequence = cfg.identity
    ? '`dna check` enforces only what .dna/identity.yaml already records, and `dna start --force` carries the theme-sourced entries forward unverified instead of re-deriving them'
    : 'there is no identity yet, and `dna start` would extract one without anything this config declares'
  return {
    id: 'theme-config',
    status: 'warn',
    detail: `${tc.file} could not be loaded (${tc.reason}) — ${tc.detail}. Its theme (colours, radius, type scale, spacing scale) is not being read: ${consequence}${prefixDetail ? `. Also: ${prefixDetail}` : ''}${notReadDetail ? `. Also: ${notReadDetail}` : ''}`,
    fix: tc.detail === EXEC_DISABLED_DETAIL ? `run dna without --no-exec-config (or execConfig: false) to read ${tc.file}${notReadFix ? `; and ${notReadFix}` : ''}` : `make ${tc.file} importable where dna runs (install the project's dependencies, or fix the error above), then re-run ${cfg.identity ? '`dna check`' : '`dna start`'}${notReadFix ? `; and ${notReadFix}` : ''}`,
    themeConfig: { file: tc.file, reason: tc.reason, detail: tc.detail },
    ...classPrefixNotRead,
    ...themeConfigsNotRead,
  }
}

// ── 10. tokenScopes (#288) — present ONLY when the config sets the key ─────────────────
// `tokenScopes.prefer` names the selector / at-rule contexts whose declaration of a custom
// property `dna start` records (core/token-scopes.mjs). An entry that matches nothing, or
// a key of the wrong shape, changes no value and would otherwise say nothing — the
// "misspelled entry silently ignored" class the `rules` line exists for. `warn` names
// each: a part of the key that does nothing, and each `prefer` entry no custom-property
// declaration in the token sources sits in. `ok` states the entries and how many
// declarations each matches. The declarations are read the way `dna start` reads them
// (`customPropDefinitions`), and a token source that could not be read or parsed is
// counted in the line, since an entry may match only there.
//
// #298 — the line also says when the IDENTITY is stale against the key: a palette entry
// that records one declaration's value while `prefer` now chooses another (`staleChoices`,
// core/token-scopes.mjs — the key was added or changed after `dna start` last ran, and
// `dna check` reads values from the identity). `warn`, the first `STALE_SCOPE_CAP` entries
// named with the total (the text report gives each one's two values on a row of its own),
// `tokenScopesStale` holding every one, and `dna start --force` as the fix. Token sources
// only: no usage file is read for it.
//
// Returns `null` (no line) without the key, so a project that has not opted in keeps
// exactly the output it had.
const STALE_SCOPE_CAP = 8
// the first names of a list as the `detail` gives them: `a, b, … and N more`
const namesText = (list) => `${list.slice(0, STALE_SCOPE_CAP).map((r) => r.name).join(', ')}${list.length > STALE_SCOPE_CAP ? `, … and ${list.length - STALE_SCOPE_CAP} more` : ''}`
// #358 — the identity stale against the default rule (no `tokenScopes` key)
const staleSentence = (stale) => `The identity is stale against the dark-mode rule — ${stale.length} palette entr${stale.length === 1 ? 'y records' : 'ies record'} a value \`dna start\` no longer chooses: ${namesText(stale)}`
// #358 — did the dark-mode rule change which definition of some property is read?
const darkRuleApplied = (definitions, prefer, dark, parseFailed) => [...definitions].some(([name, defs]) => defs.length > 1 && !parseFailed.has(name) && chooseDefinition(defs, prefer, dark).reason === OUTSIDE_DARK_MODE)
// #358 — the declared dark-mode variant, read through the loader `dna start` uses. Only asked
// for when some property is defined more than once (otherwise nothing depends on it); a
// listing or load that throws is a config dna does not know: only the media query counts.
async function darkVariantFor(root, cfg, definitions, customVariants) {
  if (![...definitions.values()].some((defs) => defs.length > 1)) return null
  let tc = null
  try { tc = (await systemSource('tailwind-config').load(root, { configs: expandTokenSources(cfg.tokenSources || [], root).configs, readTheme: false })).outcome } catch { tc = null } // #520: through the Tailwind system source, the loader's outcome only (as before)
  return darkModeVariant(tc, customVariants)
}

// #349 — WITHOUT the key: a `warn` line whenever a custom property in the token sources is
// declared with more than one value, because `dna start` then records the last one declared
// and nothing else would say which config reads the other (a shadcn-style project's `.dark`
// values, recorded as its identity). The records are `redefinedRecords` and the fix is
// `preferSuggestions` (core/token-scopes.mjs) — what `dna start`'s warning block prints —
// over the same reader the key's own check uses. Values are compared as `dna start` stores
// them, by start's own rules: a colour function canonicalised, and bare HSL channels composed
// only for a name usage wraps in `hsl(var(--x))` (`scanHslVarCorroboration`, the scan start
// runs — so it runs here only when some name is declared twice); a name declared in a token
// source that does not parse is left out, as start leaves it out. The rows show values as
// declared. No redefined property → no line, as before.
//
// #358 — the choice is `dna start`'s default rule: the last definition outside the declared
// dark-mode variant (`dark`, `darkModeVariant`). When that rule changed a choice the line says
// so, naming the variant, and the identity is compared against it (`staleChoices`, as with the
// key): an identity written before #358 that records the dark-mode value is named stale, with
// `dna start --force` as the fix. A `darkMode` dna could not read is named on the line too.
// Without either, the line is what it was.
function redefinedWithoutKey(definitions, { root, cfg, parseFailed, configPath, unreadNote, dark, sameValue }) {
  if (![...definitions].some(([name, defs]) => defs.length > 1 && !parseFailed.has(name))) return null
  let hsl
  try { hsl = scanHslVarCorroboration(root, cfg, []) } catch { hsl = new Set() } // doctor never fails: compared as written
  const key = (name, d) => {
    if (d.interpolated) return d.value
    const composed = hsl.has(name) ? hslChannelsAsColor(d.value) ?? d.value : d.value
    return normalizeColorFn(composed) || composed
  }
  const opts = { key, same: declaredValuesEquivalent, shown: (name, d) => d.value }
  const identity = !!cfg.identity
  const records = redefinedRecords(definitions, { ...opts, choose: (name, defs) => chooseDefinition(defs, [], dark), skip: (name) => parseFailed.has(name) })
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  if (!records.length) return null
  const darkApplied = darkRuleApplied(definitions, [], dark, parseFailed)
  const hint = preferSuggestions(records, definitions, { ...opts, current: (name) => chooseDefinition(definitions.get(name), [], dark).def, dark })
  const config = configPath ?? 'ds-lint.config.json'
  const command = `dna start${identity ? ' --force' : ''}${configPath ? ` --config=${configPath}` : ''}`
  const lines = tokenScopesHintLines(hint, { config, command, cap: STALE_SCOPE_CAP })
  const n = records.length
  const stale = darkApplied && identity ? staleChoices(definitions, [], cfg.identity.palette, sameValue, dark) : []
  const staleFix = stale.length ? 'run `dna start --force` — it re-reads each value by that rule, and its diff names every entry that changes; then, to record another value' : ''
  const fix = hint.suggestions.length === 1
    ? `add ${hint.suggestions[0].snippet} to ${config}, then run \`${command}\` — it reads ${hint.suggestions[0].count} of them from ${hint.suggestions[0].contexts.join(', ')} instead`
    : hint.suggestions.length
      ? `add one of ${hint.suggestions.map((s) => `${s.snippet} (${s.count} from ${s.contexts.join(', ')})`).join(', ')} to ${config}, then run \`${command}\``
      : `remove the declaration that is not wanted (no one-entry "tokenScopes.prefer" list reads another value)`
  return {
    id: 'token-scopes',
    status: 'warn',
    detail: `${n} custom propert${n === 1 ? 'y is' : 'ies are'} declared with more than one value and the ds-lint config sets no "tokenScopes" key — \`dna start\` records ${darkApplied ? `the last one declared outside the dark-mode variant ${darkModeVariantText(dark)}` : 'the LAST one declared'}: ${namesText(records)}${unreadNote}${dark?.notRead ? `; ${darkModeNotReadLine(dark)}` : ''}${stale.length ? `. ${staleSentence(stale)}` : ''}`,
    fix: `${staleFix ? `${staleFix}, ` : ''}${fix}${hint.keep ? `; or, to keep the values read now and record that choice, add ${hint.keep.snippet}` : ''}`,
    redefinedTokens: records.map(({ name, value, context, file, line, reason, passed, others }) => ({ name, value, context, file, line, ...(darkApplied ? { reason, ...(passed ? { passed } : {}) } : {}), others })),
    tokenScopesHint: { ...hint, lines },
    ...(stale.length ? { tokenScopesStale: stale } : {}),
    ...(darkApplied || dark?.notRead ? { darkModeVariant: { variant: darkModeVariantText(dark), selector: dark.selector, config: dark.config, declared: dark.declared, notRead: dark.notRead, applied: darkApplied } } : {}),
  }
}

// #349 — the text report of the line above: a row per property (the first few) with the
// value read and each other value, then the hint as `dna start` prints it.
// #358 — with the identity stale against the default rule, its entries first (as the key's
// stale line gives them), then `dna start --force` leads the fix.
function redefinedText(c) {
  const list = c.redefinedTokens
  const stale = c.tokenScopesStale ?? []
  const at = (d) => `${d.context} (${d.file}:${d.line})`
  const rows = stale.length ? staleRows(stale) : []
  rows.push(...list.slice(0, STALE_SCOPE_CAP).flatMap((t) => wrapText(`${ROW}${t.name}: `, [`reads ${JSON.stringify(t.value)} in ${at(t)}`, ...t.others.map((o) => `also ${JSON.stringify(o.value)} in ${o.definitions.map(at).join(', ')}`)].join('; '), SUB, ROW.length + t.name.length + 2, '; ')))
  if (list.length > STALE_SCOPE_CAP) rows.push(`${ROW}… and ${list.length - STALE_SCOPE_CAP} more (\`--json\` names all ${list.length})`)
  const fix = [...(stale.length ? ['run `dna start --force`: it re-reads each value, and its diff names every entry that changes'] : []), ...c.tokenScopesHint.lines]
  // the rows name the properties (and the stale entries): the headline keeps the counts
  let headline = c.detail.replace(`: ${namesText(list)}`, '')
  if (stale.length) headline = `${headline.replace(`: ${namesText(stale)}`, '')} — run \`dna start --force\``
  return { headline, rows, fix: fix.length ? fix : [c.fix] }
}

async function checkTokenScopes(root, configPath) {
  let cfg
  try { cfg = loadConfig(root, configPath) } catch { return null } // the `rules` check reports an unreadable ds-lint config
  if (!cfg) return null
  const ts = readTokenScopes(cfg)
  const matched = new Map(ts.prefer.map((e) => [e.text, 0]))
  const definitions = new Map() // name → every definition, in declaration order
  let unread = 0
  const parseFailed = new Set()
  const customVariants = [] // #358: Tailwind 4 `@custom-variant dark` at-rules, as `buildModel` collects them
  let files
  // #349 — without the key the sources are read too (for the redefinition warning below);
  // a listing that throws then gives no line, as the key-less doctor always did
  try { files = expandGlobs(cfg.tokenSources || [], root).filter((f) => STYLESHEET_RE.test(f)) } catch (e) { if (!ts.configured) return null; throw e }
  // #520 — read through the CSS custom properties system source (core/source-css-props.mjs), as
  // `dna start` reads them. #349 — a stylesheet that does not parse: its names are left out of the
  // redefinition warning, as `dna start` leaves them out of its block (`parseFailedNames`)
  const css = systemSource('css-custom-properties').load(root, { files })
  for (const n of css.notes) {
    if (n.reason === 'unreadable') unread++
    else if (n.reason === 'parse-error') { unread++; for (const name of n.names) parseFailed.add(name) }
  }
  customVariants.push(...css.modes)
  for (const d of css.declared) {
    definitions.set(d.name, [...(definitions.get(d.name) ?? []), d])
    for (const e of ts.prefer) if (scopeMatches(d.segments, e)) matched.set(e.text, matched.get(e.text) + 1)
  }
  const unreadNote = unread ? `; ${unread} token source(s) could not be read or parsed and were not searched` : ''
  // a declaration's value as the identity may hold it: as written, as `dna start`
  // canonicalises a colour function, or as the `hsl(…)` its bare channels compose to
  const sameValue = (recorded, declared) => [declared, normalizeColorFn(declared), hslChannelsAsColor(declared)].some((v) => v && declaredValuesEquivalent(recorded, v))
  const dark = await darkVariantFor(root, cfg, definitions, customVariants) // #358
  if (!ts.configured) return redefinedWithoutKey(definitions, { root, cfg, parseFailed, configPath, unreadNote, dark, sameValue })
  const unmatched = ts.prefer.filter((e) => !matched.get(e.text)).map((e) => e.text)
  const order = ts.prefer.length > 1 ? ' (a later entry overrides an earlier one)' : ''
  // #358 — where no entry decides, the default rule reads the value; said when it is the
  // dark-mode rule that decided
  const darkNote = darkRuleApplied(definitions, ts.prefer, dark, parseFailed) ? `; where no entry declares a property, the last one declared outside the dark-mode variant ${darkModeVariantText(dark)} is read` : ''
  const counts = ts.prefer.length ? `tokenScopes.prefer${order}: ${ts.prefer.map((e) => `${JSON.stringify(e.text)} — ${matched.get(e.text)} declaration(s)`).join(', ')}${darkNote}` : 'tokenScopes names no usable scope'
  const stale = cfg.identity ? staleChoices(definitions, ts.prefer, cfg.identity.palette, sameValue, dark) : []
  if (!ts.problems.length && !unmatched.length && !stale.length) return { id: 'token-scopes', status: 'ok', detail: `${counts}${unreadNote}`, fix: null }
  const dud = [...ts.problems, ...unmatched.map((e) => `"tokenScopes.prefer" entry ${JSON.stringify(e)} matches no custom-property declaration in the token sources — it does nothing`)]
  const staleDetail = stale.length
    ? `The identity is stale against tokenScopes — ${stale.length} palette entr${stale.length === 1 ? 'y records' : 'ies record'} a value the config no longer chooses: ${stale.slice(0, STALE_SCOPE_CAP).map((x) => x.name).join(', ')}${stale.length > STALE_SCOPE_CAP ? `, … and ${stale.length - STALE_SCOPE_CAP} more` : ''}`
    : ''
  return {
    id: 'token-scopes',
    status: 'warn',
    detail: `${counts}${unreadNote}. ${[dud.join('; '), staleDetail].filter(Boolean).join('. ')}`,
    fix: [
      dud.length ? 'correct "tokenScopes" in your ds-lint config — "prefer" is a list of contexts as `dna start` prints them (":root", ".app", "@media (prefers-color-scheme: dark) › :root"); then `dna start --force` re-reads the values' : '',
      stale.length ? 'run `dna start --force` — it re-reads each value from the scope the config prefers, and its diff names every entry that changes' : '',
    ].filter(Boolean).join('; and '),
    ...(ts.problems.length ? { tokenScopesProblems: ts.problems } : {}),
    ...(unmatched.length ? { tokenScopesUnmatched: unmatched } : {}),
    ...(stale.length ? { tokenScopesStale: stale } : {}),
  }
}

// ── 11. unreviewed values (#282) — present ONLY when there are some ─────────────────────
// `dna start` records every value it observes and annotates the doubtful ones; this is
// where they are read back. The definition is `unreviewedValues` (core/backlog.mjs) — the
// one `dna check`'s closing line counts with, on the same config, model and files, so the two
// always state the same numbers — and, since #359, the rule `dna start` writes its REVIEW
// notes by, so a value listed here is exactly an entry whose note says REVIEW (colours,
// Tailwind colour families and fonts included). Each value is listed with the count `dna start` recorded,
// where this run finds it (`walkDecisions`, core/decisions.mjs: the pass over the scanned
// files every `dna check` makes, in path order through the same resolvers) — how many of
// those usages carry an ignore — and the command that keeps it. A value every usage of which
// carries an ignore WITH a reason is already decided and is not listed; an ignore with no
// reason decides nothing.
//
// Always `warn`: these are decisions waiting for a human, never an error, and doctor
// changes nothing — dna does not edit or delete the entries. Returns `null` (no line)
// with no identity, an unreadable config, or an empty backlog, so a project with nothing
// to review keeps exactly the output it had.
const THEME_NOTE = ' (counted without the theme config named on the theme-config line)'

/** #361 — the one walk the unreviewed-values and decisions lines share (core/decisions.mjs):
 *  `null` with no identity or an unreadable config (the `rules` check reports that),
 *  `{ error }` when the model or the scan threw, else `{ model, backlog, drift }`. */
async function doctorScan(root, configPath) {
  let cfg
  try { cfg = loadConfig(root, configPath) } catch { return null } // the `rules` check reports an unreadable ds-lint config
  if (!cfg?.identity) return null
  // Doctor never fails: a model or a scan that throws is `unknown`, said, not a crash.
  try {
    const model = await buildModel(cfg, root)
    resolveSpacingRule(cfg, model)
    const pending = unreviewedValues(cfg.identity, model, cfg, makeSiteReader)
    const walk = walkDecisions(root, cfg, model, pending)
    const backlog = pending.result()
    let drift
    try { drift = walk.drift() } catch (e) { drift = { error: e } }
    // #362 — the pinned values `dna check` names, from the same model (core/pinned.mjs)
    let pinned
    try { pinned = pinnedValues(root, cfg, model) } catch (e) { pinned = { pinned: [], notCompared: [], error: e.message } }
    // A theme config that was not read is the `theme-config` line's to report; here it only
    // qualifies the unreviewed count, which was taken from a model without that theme's scales.
    // #413 — the identity's REVIEW notes against the rule that just produced `backlog`
    // #473 — the class expressions `dna check`'s closing line counts, listed
    // #587 — and the styling `dna check`'s headline names as not read, from the same reading
    let unreadClass, unreadStyling
    try { ({ unreadClass, unreadStyling } = unreadInFiles(root, cfg, model)) } catch (e) { unreadClass = { error: e }; unreadStyling = { error: e } }
    // #723 — the declared values compared with the identity: the staleness test `dna check` makes
    let outOfDate
    try { outOfDate = identityOutOfDate(cfg, model) } catch (e) { outOfDate = { changed: [], added: [], notCompared: 0, error: e.message } }
    return { outOfDate, themeUnread: themeConfigSkips(model).length > 0, backlog, reviewNotes: reviewNoteDisagreements(cfg.identity, backlog), drift, pinned, unreadClass, unreadStyling }
  } catch (e) {
    // #362 — with a recorded palette entry to compare, the pinned-values line says it could not
    const pins = Object.values(cfg.identity.palette ?? {}).some((x) => x?.from && x.from !== 'code')
    return { error: e, ...(pins ? { pinned: { pinned: [], notCompared: [], error: e.message } } : {}) }
  }
}

// ── unused tokens (#540, ADR-0006 §3) — learned engine only ──────────────────────────────────
// `ghost-tokens` moved here from `dna check`: the custom properties the token sources declare
// that nothing dna reads uses, as INFORMATION (`ok`, never a fix: the use evidence is not
// complete — a token used from a file type no reader takes, or by a class only the project's
// Tailwind could confirm, is not seen). The evidence is the one `dna check --audit` read for the
// rule (core/lint.mjs: alias consumption in the token sources, the token uses of the scanned
// files, `var()` references in a theme config), without asking Tailwind: a class read through a
// size-like theme stem (`shadow-md` for `--color-md`) is not counted, and that is said. Returns
// `null` (no line) on the old engine, without a ds-lint config or identity, and when the token
// sources declare no custom property — every other project keeps exactly the output it had.
async function checkUnusedTokens(root, configPath) {
  let cfg
  try { cfg = loadConfig(root, configPath) } catch { return null } // the `rules` check reports an unreadable ds-lint config
  if (!cfg || currentEngine(cfg) !== 'learned') return null
  // Review of #540 — doctor never fails: a model or a read that throws is `unknown`, said
  try {
    const model = await buildModel(cfg, root)
    if (!model.varDefs.size) return null
    // a theme config that was not read is the `theme-config` line's to report; here it qualifies
    // the list: a token only that config uses reads as unused
    const themeUnread = themeConfigSkips(model).length > 0
    const notRead = [] // token sources and scanned files whose uses were not read
    const used = ghostAliasConsumption(root, cfg, (file) => notRead.push(file))
    const notAsked = new Map()
    for (const f of ghostUsageFiles(root, scanScope(cfg, root))) {
      const r = resolverFor(f, cfg)
      if (!r) continue
      try { noteTokenUsage(used, f, r.resolve(f, readProjectText(path.join(root, f)), model), null, notAsked) } catch { notRead.push(f) }
    }
    const configRefs = ghostConfigRefs(root, cfg)
    const unused = [...model.varDefs].filter((n) => !used.has(n) && !configRefs.has(n)).sort().map((n) => `--${n}`)
    const stemOnly = unused.filter((n) => notAsked.has(n.slice(2)))
    const total = model.varDefs.size
    return {
      id: 'unused-tokens',
      status: 'ok',
      detail: [
        unused.length
          ? `${unused.length} of ${total} custom propert${total === 1 ? 'y' : 'ies'} the token sources declare ${unused.length === 1 ? 'is' : 'are'} used nowhere dna reads: ${capped(unused)}`
          : `every one of the ${total} custom propert${total === 1 ? 'y' : 'ies'} the token sources declare is used`,
        stemOnly.length ? `${stemOnly.length} of them appear only in classes read through a size-like theme stem, which Tailwind was not asked about: ${capped(stemOnly)}` : '',
        notRead.length ? `${notRead.length} file(s) whose uses could not be read: ${capped([...new Set(notRead)].sort())}` : '',
        themeUnread ? 'the theme config was not read (the theme-config line says why), so a token only it uses is listed as unused' : '',
        'information only (learned engine): `dna check` no longer reports ghost-tokens',
      ].filter(Boolean).join('; '),
      fix: null,
      unusedTokens: { total, unused, ...(stemOnly.length ? { stemOnly } : {}), ...(notRead.length ? { notRead: [...new Set(notRead)].sort() } : {}), ...(themeUnread ? { themeConfigNotRead: true } : {}) },
    }
  } catch (e) {
    return { id: 'unused-tokens', status: 'unknown', detail: `the unused custom properties could not be listed: ${e.message} (learned engine)`, fix: null }
  }
}

// ── 11c. pinned values (#362, ADR-0005) — present ONLY when one differs from the code ───
// An identity entry whose `from` is not `code` keeps its value across `dna start --force`. One
// the code declares with another value — the definition `dna start` reads (`tokenScopes`, then
// the dark-mode rule) — is listed with both values and the declaration's file:line, and, when
// the pinned value is another declaration of the property, that one too. `dna check` names
// the same entries on one ⚠ line (`pinnedValues`, core/pinned.mjs: one computation). `warn`;
// `unknown` when a declaration could not be compared (a preprocessor interpolation) or the
// model could not be built. Returns `null` (no line) when every pin matches the code or there
// is none, so a project without one keeps exactly the output it had.
function checkPinnedValues(scan) {
  const p = scan?.pinned
  if (!p) return null
  if (p.error) return { id: 'pinned-values', status: 'unknown', detail: `unknown — the pinned identity values could not be compared with the code: ${p.error}`, fix: null }
  if (!p.pinned.length && !p.notCompared.length) return null
  const notCompared = p.notCompared.length ? `${p.pinned.length ? '; ' : ''}${p.notCompared.length} not compared — the declaration read holds a preprocessor interpolation: ${p.notCompared.map((x) => `${escapeInvisible(x.rule)} (${x.file}:${x.line})`).join(', ')}` : ''
  const n = p.pinned.length
  return {
    id: 'pinned-values',
    status: n ? 'warn' : 'unknown',
    detail: `${n ? `${n} identity entr${n === 1 ? 'y' : 'ies'} pinned with a \`from\` other than \`code\` hold${n === 1 ? 's' : ''} a value the code does not declare — \`dna start --force\` keeps ${n === 1 ? 'it' : 'them'} as recorded: ${p.pinned.slice(0, UNREAD_TEXT_CAP).map(pinnedEntryText).join('; ')}${n > UNREAD_TEXT_CAP ? `; … and ${n - UNREAD_TEXT_CAP} more (\`pinnedValues.pinned\` lists all ${n})` : ''}` : 'unknown — '}${notCompared}`,
    fix: n ? PINNED_FIX : null,
    pinnedValues: p,
  }
}
function pinnedText(c) {
  const p = c.pinnedValues
  const n = p.pinned.length
  const rows = []
  for (const x of p.pinned.slice(0, UNREAD_TEXT_CAP)) {
    rows.push(...wrapText(`${ROW}${escapeInvisible(x.rule)} (from: ${escapeInvisible(x.from)}): `, `pinned ${jsonForDisplay(x.pinned)}; the code declares ${JSON.stringify(x.declared)}${x.resolves != null ? ` (→ ${JSON.stringify(x.resolves)})` : ''} ${declaredWhere(x)}${x.pinnedMatches ? ` — the pinned value is the one declared in ${x.pinnedMatches.context} (${x.pinnedMatches.file}:${x.pinnedMatches.line})` : ''}`, SUB))
  }
  if (n > UNREAD_TEXT_CAP) rows.push(`${ROW}… and ${n - UNREAD_TEXT_CAP} more (\`--json\` lists all ${n})`)
  for (const x of p.notCompared) rows.push(`${ROW}${escapeInvisible(x.rule)}: not compared — the declaration read (${x.file}:${x.line}) holds a preprocessor interpolation`)
  const headline = n ? `${n} identity entr${n === 1 ? 'y' : 'ies'} pinned with a \`from\` other than \`code\` hold${n === 1 ? 's' : ''} a value the code does not declare — \`dna start --force\` keeps ${n === 1 ? 'it' : 'them'} as recorded` : `unknown — ${p.notCompared.length} pinned entr${p.notCompared.length === 1 ? 'y' : 'ies'} not compared with the code`
  return { headline, rows, fix: c.fix ? [c.fix] : [] }
}

// ── 11d. unread class expressions (#473) — present ONLY when there is one ─────────────────
// The class expressions the JS/TS resolver saw and could not read: a `className` / `class`
// whose class string goes to a function that is not a class helper (`myCn('p-2')`), and a
// `cva(…)` / `tv(…)` call whose function the file does not import from its package, (#481) a
// class joined to a `${…}` / `+` and a class whose variants dna cannot parse (an @apply too). The
// files are the ones `dna check`'s coverage pass resolves (every scanned file but a JS/TS token
// source), read by the same resolver, so its closing line counts exactly this list. `warn`;
// `unknown` when the files could not be read. `null` (no line) when every one was read, so a
// project with none keeps exactly the output it had.
function unreadInFiles(root, cfg, model) {
  const sites = [], styling = []
  for (const f of scanFiles(root, cfg)) {
    if (model.tokenSourceFiles.has(f) && !/\.(css|scss|less|pcss)$/.test(f)) continue
    const r = resolverFor(f, cfg)
    if (r !== RESOLVERS.jsts && r !== RESOLVERS.postcss) continue // #481: an @apply too
    let items
    try { items = r.resolve(f, readProjectText(path.join(root, f)), model) } catch { continue } // `dna check` names the file as skipped
    for (const u of items.unreadClassExpressions ?? []) sites.push({ file: f, ...u, ...(u.from !== undefined && model.variantModules?.has(u.from) ? { listed: model.variantModules.get(u.from) } : {}) })
    for (const u of items.unread ?? []) styling.push(u) // #587
  }
  return { unreadClass: unreadClassSummary(sites), unreadStyling: unreadSummary(styling) }
}
/** What to do about each kind of unread expression present (#473 review: a `cva` / `tv` from the
 *  project's own module is not something to re-import — `defineConfig` / `createTV` wrappers are
 *  written that way on purpose). */
function unreadClassFix(u) {
  const kinds = new Set(u.sites.map((s) => s.kind))
  // #482 — the module the most unread `cva` / `tv` calls are imported from, to name it in the key
  const imported = u.sites.filter((s) => s.kind === 'not-imported' && s.from !== undefined)
  const tally = new Map()
  for (const s of imported) tally.set(`${s.name}\u0000${s.from}`, (tally.get(`${s.name}\u0000${s.from}`) ?? 0) + 1)
  const top = [...tally].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0]?.[0].split('\u0000')
  const rep = top && imported.find((s) => s.name === top[0] && s.from === top[1])
  const spec = () => `(the specifier exactly as the import writes it, "cva" or "tv"; dna resolves no path alias and follows no re-export)`
  const local = [...u.sites.filter((s) => s.kind === 'not-imported' && s.from === undefined).reduce((m, s) => m.set(s.name, (m.get(s.name) ?? 0) + 1), new Map())].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0]?.[0] ?? 'tv'
  const q = JSON.stringify
  let keyAdvice
  if (rep && rep.listed && rep.via === 'default') keyAdvice = `${q(rep.from)} is already in "variantModules", but a default import is not read — import ${rep.name} by name (\`import { ${rep.name} } from ${q(rep.from)}\`)`
  else if (rep && rep.listed && rep.listed !== rep.name) keyAdvice = `${q(rep.from)} is listed as ${q(rep.listed)}, but this file calls ${rep.name} from it — list it as ${q(rep.name)} (a module can be listed as one kind only; if it exports both, point each file at a module that exports one)`
  else if (rep && rep.listed) keyAdvice = `${q(rep.from)} is already in "variantModules", but dna reads only the export named ${rep.name} (or an alias or namespace member of it) — import ${rep.name} from it by that name`
  else keyAdvice = `to read one from your own module, add "variantModules": { ${q(rep ? rep.from : `@/lib/${local}`)}: ${q(rep ? rep.name : local)} } to your ds-lint config ${spec()}`
  return [
    kinds.has('helper') ? 'a helper of your own: add it to "classHelpers" in your ds-lint config — its name, or { "name": "<name>", "merges": true } when it merges like `cn`' : '',
    kinds.has('not-imported') ? 'a `cva` / `tv` defined in a module of your own (or a local function of that name): dna reads a `cva` / `tv` imported from class-variance-authority, cva or tailwind-variants in the file that calls it — ' + keyAdvice : '',
    kinds.has('not-followed') ? 'a `cva` / `tv` call whose variants are written by reference (a variable, a spread, a shorthand property, a function call): dna does not follow them yet — the classes written inside the call are read' : '',
    kinds.has('glued') ? 'a class built from pieces (`bg-${tone}`, `\'bg-\' + tone`, `${on ? \'bg-x\' : \'\'}/50`): dna cannot know the whole class, and neither can Tailwind — write each whole class out (`on ? \'bg-x/50\' : \'\'`)' : '',
    kinds.has('modifier') ? 'a class whose `!` or `/[…]` modifier dna cannot tell from the class (a bracket that does not close, a second `!`, an empty `/[]`, text after the `/[…]`): check it as written — the doctor --json sites name each one' : '',
    kinds.has('object') ? 'an object of classes passed to a prop (`classes={{ root: \'p-2\' }}`): dna does not read one, so check its classes by hand' : '',
    kinds.has('variant') ? 'a class whose variants dna cannot tell from the class (a bracket, parenthesis or quote that does not close, an empty `::` segment, a variant of no form Tailwind writes): check it as written — the doctor --json sites name each one' : '',
  ].filter(Boolean).join('; ') + '. dna changes nothing'
}
function checkUnreadClassExpressions(scan) {
  const u = scan?.unreadClass
  if (!u) return null
  if (u.error) return { id: 'unread-class-expressions', status: 'unknown', detail: `unknown — the class expressions could not be read: ${u.error.message}`, fix: null }
  return { id: 'unread-class-expressions', status: 'warn', detail: `${u.summary} — their classes are checked by no rule`, fix: unreadClassFix(u), unreadClassExpressions: u }
}
function unreadClassText(c) {
  const u = c.unreadClassExpressions
  const rows = u.sites.slice(0, UNREAD_LIST_CAP).map((s) => `${ROW}${s.file}:${s.line}  ${s.label}${s.kind === 'variant' || s.kind === 'modifier' ? ` (${s.kind === 'variant' ? showToken(s.name) : s.name})` : ''}`)
  if (u.sites.length > UNREAD_LIST_CAP) rows.push(`${ROW}… and ${u.sites.length - UNREAD_LIST_CAP} more (\`--json\` lists all ${u.sites.length})`)
  return { headline: c.detail, rows, fix: [c.fix] }
}
const UNREAD_LIST_CAP = 50

// ── #587 — the styling dna found and does not read yet (CSS-in-JS) — present ONLY with some ─
// The same entries `dna check`'s headline and closing line count (core/css-in-js.mjs, read by
// the same reader over the same files), counted per kind and per file. `warn`: the values in
// them are not judged, which a clean `dna check` would otherwise hide; `unknown` when the files
// could not be read. `null` (no line) when there is none, so a project with none keeps exactly
// the output it had.
function checkUnreadStyling(scan) {
  const u = scan?.unreadStyling
  if (!u) return null
  if (u.error) return { id: 'unread-styling', status: 'unknown', detail: `unknown — the styling dna does not read could not be counted: ${u.error.message}`, fix: null }
  const { headline, ...rest } = u
  return {
    id: 'unread-styling',
    status: 'warn',
    detail: `${u.summary} — reported, not judged: their values are checked by no rule`,
    fix: `nothing to change in the code: dna does not read ${u.libraries.join(', ')} styling yet (a plain CSS literal inside an object style is still read). \`dna check --json\` lists every block in the lint step's "unread"`,
    unreadStyling: rest,
  }
}
function unreadStylingText(c) {
  const files = Object.entries(c.unreadStyling.files).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
  const rows = files.slice(0, UNREAD_LIST_CAP).map(([f, n]) => `${ROW}${f}  ${n}`)
  if (files.length > UNREAD_LIST_CAP) rows.push(`${ROW}… and ${files.length - UNREAD_LIST_CAP} more file(s) (\`--json\` lists all ${files.length})`)
  return { headline: c.detail, rows, fix: [c.fix] }
}

// ── #589 — vendored copies (learned engine): which directories are vendored, where each came from,
// and per file whether it matched a component of the bundled shadcn registry fingerprint (the lines
// it shares with that component are library values) or why it is judged as the project's own code.
// `ok`: nothing to do; `warn` when an alias did not resolve, the config key is wrong or the
// fingerprint cannot be read. `null` (no line) without a vendored directory, an unresolved alias or
// the config key, so other projects keep their output.
function checkVendored(root, configPath) {
  let cfg
  try { cfg = loadConfig(root, configPath) } catch { return null }
  if (!cfg || currentEngine(cfg) !== 'learned') return null
  const v = findVendored(root, cfg)
  if (!v.on) return Object.hasOwn(cfg, 'vendored') ? { id: 'vendored', status: 'ok', detail: 'off ("vendored": false) — every file of components/ui and the like is judged as the project\'s own code', fix: null } : null
  if (!v.dirs.length && !v.unresolved.length && !v.problems.length) return null
  const files = v.dirs.length ? [...scanFiles(root, cfg)].filter((f) => vendoredDirOf(v, f)).sort() : []
  const m = vendoredMatcher(v)
  const matched = [], own = []
  for (const f of files) {
    let src
    try { src = readProjectText(path.join(root, f)) } catch (e) { own.push({ file: f, reason: `not read (${e.code ?? e.message}): judged as the project's own code` }); continue }
    const r = m.of(f, src)
    if (r?.libraryLines) matched.push({ file: f, component: r.component, share: Math.round(r.share * 1000) / 1000 })
    else if (r) own.push({ file: f, reason: r.reason })
  }
  const problems = [...v.problems, ...v.unresolved.map((u) => `${u.file}${u.alias ? ` "${u.alias}"` : ''}: ${u.reason}`), ...(m.problem ? [m.problem] : [])]
  const dirs = v.dirs.map((d) => `${d.dir} (from ${d.from === 'config' ? 'config vendored.dirs' : d.from})`).join(', ')
  const snap = m.source?.date ? ` (snapshot ${String(m.source.date).slice(0, 10)})` : ''
  return {
    id: 'vendored',
    status: problems.length ? 'warn' : 'ok',
    detail: `${v.dirs.length ? `${dirs}: ${files.length} file(s) — ${matched.length} matched to the bundled shadcn registry${snap} (their registry lines are library values: not findings, still counted as usage)${own.length ? `; ${own.length} file(s) in the ui dir not matched to the bundled shadcn registry${snap}, judged as the project's own code` : ''}` : 'no vendored directory'}${problems.length ? `; ${problems.length} problem(s): ${problems.join('; ')}` : ''}`,
    fix: problems.length ? 'name the folder with "vendored": { "dirs": ["<folder>"] } in the config, or fix the alias in components.json; "vendored": { "exclude": ["<glob>"] } marks a file as the project\'s own, "vendored": false turns this off' : null,
    vendored: { dirs: v.dirs.map((d) => ({ dir: d.dir, from: d.from })), unresolved: v.unresolved, problems, ...(m.source ? { registry: { commit: m.source.commit, date: m.source.date } } : {}), matched, own },
  }
}
function vendoredText(c) {
  const rows = c.vendored.own.slice(0, UNREAD_LIST_CAP).map((o) => `${ROW}${o.file}  — ${o.reason}`)
  if (c.vendored.own.length > UNREAD_LIST_CAP) rows.push(`${ROW}… and ${c.vendored.own.length - UNREAD_LIST_CAP} more (\`--json\` lists all)`)
  return { headline: c.detail, rows, fix: c.fix ? [c.fix] : [] }
}

function checkUnreviewedValues(scan) {
  if (!scan) return null
  if (scan.error) return { id: 'unreviewed-values', status: 'unknown', detail: `unknown — the identity's unreviewed values could not be read: ${scan.error.message}`, fix: null }
  const { themeUnread, backlog } = scan
  if (!backlog.total) return null
  const themeNote = themeUnread ? THEME_NOTE : ''
  // #361 — since #359 only an ignore WITH a reason decides a value
  const settled = backlog.ignored ? `; ${backlog.ignored} more ${backlog.ignored === 1 ? 'is' : 'are'} not listed — every usage carries a ds-lint-ignore with a reason` : ''
  return {
    id: 'unreviewed-values',
    status: 'warn',
    detail: `${unreviewedSummary(backlog)} — recorded by \`dna start\` from usage, never adopted or declared, and questioned by dna${settled}${themeNote}`,
    fix: `decide each one: keep it with the \`dna allow\` command on its line (give the real reason in --why)${backlog.counts.families ? ' — for a family, `dna allow family <name>`, which adds it to the config\'s allowedFamilies' : ''}, or remove its usage and re-run \`dna start --force\`${backlog.values.some((v) => v.unreasoned) ? '; an ignore with no reason decides nothing — write the reason after the rule (`ds-lint-ignore-next-line <rule> — <reason>`)' : ''}. dna never edits or deletes these entries itself`,
    unreviewedValues: backlog,
  }
}

// ── 11a. stale REVIEW notes (#413) — present ONLY when the identity's notes disagree ─────
// An identity written by an older dna keeps the REVIEW notes of that dna's rule until
// `dna start --force` re-derives them, while the lines above (and `dna check`'s closing
// count, and MCP) already follow the current one. The rule is `unreviewedValues`'
// backlog — the very entries `dna start --force` writes REVIEW on — so this line names
// the entries on which the next `--force` diff reports a REVIEW change — `REVIEW note added` /
// `removed`, or `REVIEW → decided` (`reviewNoteDisagreements`, core/backlog.mjs, says which
// entries it leaves out and why). `warn`, like the `token-scopes` line for a
// stale identity: nothing is broken, but the file misleads whoever reads its notes. Doctor
// writes nothing. `null` (no line) when the notes agree, or the backlog could not be read
// (the `unreviewed-values` line says so), so a current identity keeps its output.
function checkReviewNotes(scan) {
  const r = scan?.reviewNotes
  if (!r || !r.total) return null
  const list = (items) => `${items.slice(0, UNREAD_TEXT_CAP).map((x) => escapeInvisible(x.name)).join(', ')}${items.length > UNREAD_TEXT_CAP ? `, … and ${items.length - UNREAD_TEXT_CAP} more` : ''}`
  const parts = []
  if (r.extra.length) parts.push(`${r.extra.length} ${r.extra.length === 1 ? 'carries' : 'carry'} REVIEW that the current rule would not give: ${list(r.extra)}`)
  if (r.missing.length) parts.push(`${r.missing.length} ${r.missing.length === 1 ? 'lacks' : 'lack'} REVIEW that it would give: ${list(r.missing)}`)
  return {
    id: 'review-notes',
    status: 'warn',
    detail: `The identity's REVIEW notes are stale — ${r.total} entr${r.total === 1 ? 'y disagrees' : 'ies disagree'} with the current review rule (${parts.join('; ')})${scan.themeUnread ? THEME_NOTE : ''}`,
    fix: 'run `dna start --force`: it rewrites the notes, and its diff names each entry whose REVIEW note changes',
    reviewNotesStale: r,
  }
}

// ── 11b. decisions that drifted (#361) — present ONLY when one has ──────────────────────
// A config allow, an inline ignore or a ledger line that no longer does what it says, or
// that has no reason: stale and inert `ghost-tokens` allows, allows with no ledger decision,
// ignores that suppress nothing, ignores with no reason, ledger `ignore` entries whose
// comment is gone (core/decisions.mjs defines each). `warn`, with `decisions` ({ total,
// counts, items, ledger, notChecked }) — every item names its file:line, config key or
// ledger line, and its fix. Read-only: the ledger is append-only and dna never edits it.
// Returns `null` (no line) with no identity, an unreadable config, or nothing drifted, so a
// project whose decisions all apply and have reasons keeps exactly the output it had.
function checkDecisions(scan) {
  if (!scan) return null
  const err = scan.error ?? scan.drift?.error
  if (err) return { id: 'decisions', status: 'unknown', detail: `unknown — the decisions could not be checked: ${escapeName(err.message)}`, fix: null }
  const d = scan.drift
  const notChecked = driftNotCheckedText(d.notChecked)
  if (!d.total) {
    // #361 review — nothing drifted among what was read, but something was not read: `unknown`,
    // never an absent line that reads as "checked". Malformed ledger lines alone do not make the
    // line: `dna check` names them (#197) and they are not reported twice.
    const { malformedLedgerLines, ...unread } = d.notChecked
    if (!Object.keys(unread).length) return null
    return { id: 'decisions', status: 'unknown', detail: `unknown — no decision drifted among what was read, but ${notChecked.join('; ')}`, fix: null, decisions: d }
  }
  return {
    id: 'decisions',
    status: 'warn',
    // the first few named here; `decisions.items` holds them all
    detail: `${driftSummary(d)} — ${d.items.slice(0, UNREAD_TEXT_CAP).map((i) => `${i.where}: ${i.comment ? `${i.comment} ` : ''}${i.what}`).join('; ')}${d.total > UNREAD_TEXT_CAP ? `; … and ${d.total - UNREAD_TEXT_CAP} more (\`decisions.items\` lists all ${d.total})` : ''}${notChecked.length ? `. ${notChecked.join('; ')}` : ''}`,
    fix: `${driftFixes(d).join('; and ')}. dna never edits the ledger, the config or your code for these`,
    decisions: d,
  }
}

// ── 12. identity health (#283) — present ONLY with a note, or with the config key ───────
// Advisory notes about the SHAPE of the recorded identity: near-duplicate type steps and a
// long type scale, text sizes under the floor, one colour at many or near-duplicate alphas. The reading is
// `identityHealth` (core/health.mjs) — the one `dna start` counts for its pointer line —
// over what the identity already records: no file scan, nothing written, and never a
// finding (`dna check` says nothing about any of this).
//
// `warn` while a note is unacknowledged or part of the `identityHealth` config key does
// nothing (a malformed value, an acknowledgement without a reason or of a note that no
// longer exists). `ok` when the key is set and nothing is left to do: every note is
// acknowledged with a reason, or the configured thresholds raise none — the line still
// says how many are acknowledged and which thresholds differ from the defaults, so nothing
// is switched off out of sight. Returns `null` (no line) with no identity, an unreadable
// config, or no note and no key, so a project with nothing to say keeps the output it had.
//
// #298 — with no identity there is nothing to read, but a malformed `identityHealth` key is
// a mistake in the config whether or not `dna start` has run: its problems are named
// (`warn`) then too. A well-formed key, or none, still gives no line without an identity.
const HEALTH_CONFIG_FIX = 'correct "identityHealth" in your ds-lint config — the thresholds are typeStepGap, maxTypeSteps, minTextSize, maxAlphaLevels, alphaGap, maxFontFamilies; "acknowledge" is a list of { "id", "reason" }'
// The `typescript` check's fix, also the fix for a JS/TS file listed as unscanned because its resolver is unavailable (#397).
// #753 — about dna's own install, never the project's typescript: a project has one, and may need it
const TYPESCRIPT_FIX = 'dna brings its own typescript 5, so install dna again (`npm i -D @calibrate-ds/dna` in the project, or `npm i -g @calibrate-ds/dna` for a global one), with no `overrides` entry that replaces its typescript'
// #611 — with --no-exec-config only dna's own install is used
const OWN_TYPESCRIPT_FIX = `${TYPESCRIPT_FIX}; or run without --no-exec-config to use the project's typescript`
const UNSCANNED_CONFIG_FIX ='correct "unscannedStyles" in your ds-lint config — "acknowledge" is a list of { "path", "reason" }'
const keyProblemsWithoutIdentity = (id, key, problems, fix) => (problems.length
  ? { id, status: 'warn', detail: `no identity yet, so "${key}" is not applied — and part of it does nothing: ${problems.join('; ')}`, fix }
  : null)
function checkIdentityHealth(root, configPath) {
  let cfg
  try { cfg = loadConfig(root, configPath) } catch { return null } // the `rules` check reports an unreadable ds-lint config
  if (!cfg) return null
  if (!cfg.identity) return keyProblemsWithoutIdentity('identity-health', 'identityHealth', readIdentityHealth(cfg).problems, HEALTH_CONFIG_FIX)
  let health
  // Doctor never fails: an identity this cannot read is `unknown`, said, not a crash.
  try { health = identityHealth(cfg.identity, cfg) } catch (e) {
    return { id: 'identity-health', status: 'unknown', detail: `unknown — the identity's health notes could not be read: ${e.message}`, fix: null }
  }
  if (!health.notes.length && !health.configured) return null
  const label = { 'type-scale': 'type scale', 'small-text': 'small text', 'alpha-cluster': 'alpha clusters', 'font-families': 'font families' }
  const kinds = HEALTH_KINDS.map((k) => [k, health.notes.filter((n) => n.kind === k).length]).filter(([, n]) => n).map(([k, n]) => `${label[k]} ${n}`).join(', ')
  const parts = [health.notes.length
    ? `${healthSummary(health)} (${kinds}) — about the shape of the recorded identity: advisory, never an error, and dna changes nothing`
    : 'no identity health notes']
  if (health.acknowledged.length) parts.push(`${health.acknowledged.length} acknowledged in the config, not listed (${health.acknowledged.map((a) => a.id).join('; ')})`)
  if (health.overridden.length) parts.push(`thresholds from the config: ${health.overridden.map((o) => `${o.key} ${o.value} (default ${o.default})`).join(', ')}`)
  if (health.alphaSkipped) parts.push(`${health.alphaSkipped} palette entr${health.alphaSkipped === 1 ? 'y is' : 'ies are'} not compared for alpha (written as a colour, but not one dna reads channels from)`)
  const detail = `${parts.join('; ')}${health.problems.length ? `. ${health.problems.join('; ')}` : ''}`
  if (!health.notes.length && !health.problems.length) return { id: 'identity-health', status: 'ok', detail, fix: null, identityHealth: health }
  const fixes = []
  if (health.notes.length) fixes.push('each note is a suggestion, not a finding. To act on one, change the code and re-run `dna start --force`; to keep the identity as it is, add { "id": "<the id on the note\'s line>", "reason": "…" } to "identityHealth.acknowledge" in your ds-lint config. dna never edits the identity or your code for these')
  if (health.problems.length) fixes.push(HEALTH_CONFIG_FIX)
  return { id: 'identity-health', status: 'warn', detail, fix: fixes.join('; and '), identityHealth: health }
}

// ── 12b. contrast (#285) — present ONLY when the identity has a `pairs` block ─────────────
// The text/background pairs the identity declares (by hand — dna never infers one),
// measured against WCAG 2.x AA (`readContrast`, core/contrast.mjs). `warn` while a pair
// fails, is not checked (a name not in the palette, a form dna does not convert to sRGB, a
// translucent background — the middle of the tri-state is never green) or the block is
// malformed; `ok` when every pair passes. Never an error, no exit code; nothing is written.
// #467 — the fix tail when a pair is not checked for a reason that only exists since the colour
// forms of #456; for every other reason the line keeps its wording ("the token a hex, rgb() or hsl() value")
const NEW_FORMS_FIX = 'it a hex, rgb(), hsl(), oklch(), oklab(), lch(), lab(), hwb() or color(srgb|display-p3 …) value'
function checkContrast(root, configPath) {
  let cfg
  try { cfg = loadConfig(root, configPath) } catch { return null } // the `rules` check reports an unreadable ds-lint config
  if (!cfg?.identity) return null
  let contrast
  // Doctor never fails: a block this cannot read is `unknown`, said, not a crash.
  try { contrast = readContrast(cfg.identity) } catch (e) {
    return { id: 'contrast', status: 'unknown', detail: `unknown — the identity's contrast pairs could not be read: ${e.message}`, fix: null }
  }
  if (!contrast) return null
  const n = contrast.counts
  const parts = [`${n.total} contrast pair${n.total === 1 ? '' : 's'}: ${n.pass} pass, ${n.fail} below the threshold, ${n['not-checked']} not checked`]
  const detail = `${parts.join('; ')}${contrast.problems.length ? `. ${contrast.problems.join('; ')}` : ''}`
  if (!n.fail && !n['not-checked'] && !contrast.problems.length) return { id: 'contrast', status: 'ok', detail, fix: null, contrast }
  const fixes = []
  if (n.fail) fixes.push('raise the contrast of the pair\'s tokens in your code and re-run `dna start --force`; or, if you accept a pair below its threshold, set `min` with a `reason` on its line in `pairs:`. dna never edits your code or the identity for this')
  if (n['not-checked']) fixes.push(`a pair that is not checked says why: add the missing palette entry, or give ${contrast.pairs.some(notCheckedForNewForm) ? NEW_FORMS_FIX : 'the token a hex, rgb() or hsl() value'}`)
  if (contrast.problems.length) fixes.push('correct the `pairs:` block in .dna/identity.yaml — each pair is { fg, bg, use: text | large-text | ui } with an optional min and reason')
  return { id: 'contrast', status: 'warn', detail, fix: fixes.join('; and '), contrast }
}

// ── the text report (#298) ────────────────────────────────────────────────────────────────
// `formatDoctor` prints one line per check: its `detail`, then its `fix`. For the checks
// that carry a LIST — unreviewed values, identity health notes, contrast pairs, unscanned
// files, stale token scopes — that made a report nobody could read: rows of 200–300
// characters, each repeating the sentence that explains the check, under a headline and a
// `fix:` of 400. Those checks are written here from their structured data instead:
//
//   a short headline   what, and how many
//   compact rows       one per value / note / file, in columns; what is true of every row
//                      of a group (the reason a value is unreviewed, why a file is not
//                      checked) is said once, on the group's own line
//   `fix:`             one or two short lines
//
// No row is longer than `TEXT_WIDTH` apart from a path or an id it has to carry whole, and
// a list longer than that wraps. Nothing is taken out of the RESULT: `detail`, `fix` and
// the structured fields of every check are what they were, so `--json` and the MCP
// `dna_doctor` tool are unchanged, and anything the text now leaves out (the sentence that
// defines a check, the directories a walk skips) is still there.
const ROW = '      ', SUB = '          '
const TEXT_WIDTH = 110
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** `first` + the items joined with `sep`, wrapped at `TEXT_WIDTH`; a continuation line
 *  starts under the first item. An item is never split. */
function wrapItems(first, items, sep = ' · ') {
  const hang = ' '.repeat(first.length)
  const lines = []
  let line = first, held = 0
  for (const item of items) {
    if (held && line.length + sep.length + item.length > TEXT_WIDTH) { lines.push(line + sep.trimEnd()); line = hang; held = 0 }
    line += (held ? sep : '') + item
    held++
  }
  lines.push(line)
  return lines
}
/** A sentence after `first`, wrapped at word boundaries; continuation lines start at `hang`.
 *  `counted` is how much of `first` takes room from the text: all of it, unless it holds a
 *  path — which a row carries whole, and which does not squeeze the text beside it.
 *  `sep` is where the text may break (a list of counts breaks between counts, not in one).
 *  A `"…"` run is one word, spaces and all: a quoted value is never broken across lines. */
function wrapText(first, text, hang = ' '.repeat(first.length), counted = first.length, sep = ' ') {
  const lines = []
  let line = first, len = counted, held = 0
  const words = sep === ' ' ? String(text).match(/(?:"[^"]*"|\S)+/g) ?? [] : String(text).split(sep)
  for (const word of words) {
    if (held && len + sep.length + word.length > TEXT_WIDTH) { lines.push(line + sep.trimEnd()); line = hang; len = hang.length; held = 0 }
    line += (held ? sep : '') + word
    len += (held ? sep.length : 0) + word.length
    held++
  }
  lines.push(line)
  return lines
}
/** Rows of cells as aligned columns (every cell but the last padded to its column). */
function columns(indent, rows) {
  if (!rows.length) return []
  const width = (i) => Math.max(...rows.map((r) => r[i].length))
  return rows.map((r) => indent + r.map((cell, i) => (i === r.length - 1 ? cell : cell.padEnd(width(i)))).join('  ').trimEnd())
}

// #282 — the unreviewed values: one group per reason, the rows of a group most used first.
function unreviewedText(c) {
  const b = c.unreviewedValues
  const usage = (v) => {
    const now = !v.sites ? 'not used now' : `${plural(v.sites, 'use')} in ${plural(v.files, 'file')}${v.ignored ? `, ${v.ignored} ignored${v.unreasoned ? ` (${v.unreasoned} with no reason)` : ''}` : ''}`
    // `count` is what `dna start` recorded; said only where it is not the number beside it
    return v.count === v.sites ? now : `${now} (recorded: ${v.count ?? 'no count'})`
  }
  const where = (v) => `${v.firstUse.file}:${v.firstUse.line}${v.unreasoned ? ' (first not ignored with a reason)' : v.ignored ? ' (first not ignored)' : ''}`
  // #359 — a length is shown in px; a colour, a family and a font as recorded
  const shownValue = (v) => (v.axis === 'fonts' ? JSON.stringify(shown(v.value)) : typeof v.value === 'number' ? `${v.value}px` : shown(v.value))
  const groups = new Map()
  // a type value is unreviewed for what `dna start` RECORDED (seen once): said as that, so
  // the group's line is true whatever the current count on a row is
  const reasonOf = (v) => (v.axis === 'type' ? 'recorded as used once' : v.why)
  for (const v of b.values) { const k = `${v.axis} — ${reasonOf(v)}`; groups.set(k, [...(groups.get(k) ?? []), v]) }
  const rows = []
  for (const [reason, values] of groups) {
    rows.push(`${ROW}${reason}:`)
    const byUse = [...values].sort((x, y) => y.sites - x.sites || (typeof x.value === 'number' ? x.value - y.value : 0))
    // value · usage · first location · the command that keeps it. An entry nothing uses
    // has no location: its command follows its usage, so no row is padded out to a path.
    const cells = byUse.map((v) => [shownValue(v), usage(v), ...(v.firstUse ? [where(v)] : []), v.keep])
    const pad = (i) => Math.max(...cells.map((r) => r[i].length))
    const lead = cells.map((r) => [r[0].padEnd(pad(0)), r[1].padEnd(pad(1)), ...r.slice(2)])
    rows.push(...columns(SUB, lead.filter((r) => r.length === 4)), ...columns(SUB, lead.filter((r) => r.length === 3)))
  }
  const fix = ['keep a value with the command on its row, or remove its usage and run `dna start --force`']
  if (b.values.some((v) => v.unreasoned)) fix.push('an ignore with no reason decides nothing: write the reason after the rule (`ds-lint-ignore-next-line <rule> — <reason>`)')
  if (b.values.some((v) => !v.sites)) fix.push('a value not used now is an entry `dna start --force` drops')
  return {
    headline: `${unreviewedSummary(b)}${b.ignored ? `; ${b.ignored} more settled by a ds-lint-ignore` : ''}${c.detail.includes(THEME_NOTE) ? THEME_NOTE : ''}`,
    rows,
    fix,
  }
}

// #283 — the identity health notes: what each is about, its values, then the id that acknowledges it.
function healthText(c) {
  const h = c.identityHealth
  const px = (v) => `${v}px`
  const seen = (s) => (s.count == null ? '' : `seen ${s.count === 1 ? 'once' : `${s.count}×`}${s.prior ? ' (prior scan)' : ''}`)
  // an observed step is its size and count; a declared or adopted one says so, with its names
  const step = (s) => [px(s.px), [s.origin === 'observed' ? '' : `${s.origin} as ${s.names.map(shown).join(', ')}`, seen(s) || (s.origin === 'observed' ? '' : 'no usage count')].filter(Boolean).join(', ')].filter(Boolean).join(' ')
  const level = (l) => `${l.alpha} (${l.names.map(shown).join(', ')})`
  const rows = []
  for (const n of h.notes) {
    if (n.kind === 'type-scale') {
      const near = n.clusters.reduce((sum, cl) => sum + cl.length, 0)
      rows.push(`${ROW}type scale: ${[
        `${plural(n.stepCount, 'step')}${n.tooMany ? `, more than ${n.maxTypeSteps}` : ''}`,
        near ? `${near} within ${px(n.typeStepGap)} of another` : '',
      ].filter(Boolean).join('; ')}`)
      for (const cl of n.clusters) rows.push(...wrapItems(`${SUB}near-duplicates: `, cl.map((v) => step(n.steps.find((s) => s.px === v)))))
      if (n.suggestion) {
        const sg = n.suggestion
        rows.push(...wrapItems(`${SUB}suggested scale, ${plural(sg.scale.length, 'step')}: `, sg.scale.map(String), ', '))
        rows.push(...wrapItems(`${SUB}folds: `, sg.folds.map((f) => `${f.from.join(', ')} → ${f.into}`)))
        // the rule the folds were derived by (core/health.mjs), once
        rows.push(...wrapText(`${SUB}kept in each run, in order: `, `at least ${px(h.thresholds.minTextSize)} · declared or adopted · most used · larger; a step only folds into one within ${px(n.typeStepGap)}`, `${SUB}    `))
        if (sg.stillTooMany) rows.push(`${SUB}still more than ${n.maxTypeSteps}: which further steps to drop is a design decision`)
      } else if (n.clusters.length) rows.push(`${SUB}no fold is suggested: these steps have no usage count to choose by`)
      else rows.push(`${SUB}no step is within ${px(n.typeStepGap)} of another, so no fold is suggested: which to drop is a design decision`)
    } else if (n.kind === 'small-text') {
      rows.push(...wrapItems(`${ROW}small text: ${plural(n.steps.length, 'step')} under ${px(n.minTextSize)} — `, n.steps.map(step)))
    } else if (n.kind === 'font-families') {
      rows.push(`${ROW}font families: ${n.families.length}, more than ${n.maxFontFamilies} — each beyond a text, a display and a monospace face is worth a reason`)
      rows.push(...wrapItems(SUB, n.families.map((f) => `${shown(f.family)} (${f.names.map(shown).join(', ')})`)))
    } else {
      const why = [
        n.tooMany ? `${plural(n.levels.length, 'translucent level')}, more than ${n.maxAlphaLevels}` : '',
        n.near.length ? `${n.near.map((r) => r.join(', ')).join(' and ')} within ${n.alphaGap} of each other` : '',
      ].filter(Boolean).join('; ')
      const suggest = [
        n.tooMany ? `name at most ${plural(n.maxAlphaLevels, 'level')}` : '',
        n.near.length ? `levels within ${n.alphaGap} read as one` : '',
      ].filter(Boolean).join('; ')
      rows.push(...wrapText(`${ROW}alpha: `, `${shown(n.color)} has ${why} — ${suggest}`, SUB))
      rows.push(...wrapItems(`${SUB}levels: `, n.levels.map(level)))
      if (n.notCounted.length) rows.push(...wrapItems(`${SUB}not counted: `, n.notCounted.map(level)))
    }
    rows.push(`${SUB}id: ${n.id}`)
  }
  if (h.acknowledged.length) rows.push(...wrapItems(`${ROW}acknowledged in the config, not listed: `, h.acknowledged.map((a) => a.id)))
  if (h.overridden.length) rows.push(...wrapItems(`${ROW}thresholds from the config: `, h.overridden.map((o) => `${o.key} ${o.value} (default ${o.default})`), ', '))
  if (h.alphaSkipped) rows.push(`${ROW}${plural(h.alphaSkipped, 'palette entry', 'palette entries')} not compared for alpha: written as a colour, but not one dna reads channels from`)
  for (const p of h.problems) rows.push(...wrapText(`${ROW}config: `, p))
  const kinds = { 'type-scale': 'type scale', 'small-text': 'small text', 'alpha-cluster': 'alpha clusters', 'font-families': 'font families' }
  const byKind = HEALTH_KINDS.map((k) => [k, h.notes.filter((n) => n.kind === k).length]).filter(([, n]) => n).map(([k, n]) => `${kinds[k]} ${n}`).join(', ')
  const fix = []
  if (h.notes.length && h.problems.length) fix.push('act on a note in the code and run `dna start --force`, or acknowledge its id in the config')
  else if (h.notes.length) fix.push('to act on a note, change the code and run `dna start --force` (dna never applies a suggestion)', 'to keep one, add { "id": "<its id>", "reason": "…" } to "identityHealth.acknowledge"')
  if (h.problems.length) fix.push('correct "identityHealth": a threshold is a number, "acknowledge" a list of { "id", "reason" }')
  return {
    headline: [
      h.notes.length ? `${healthSummary(h)} (${byKind}) — advisory` : 'no identity health notes',
      h.acknowledged.length ? `${h.acknowledged.length} acknowledged` : '',
      h.problems.length ? `${plural(h.problems.length, 'problem')} in "identityHealth"` : '',
    ].filter(Boolean).join('; '),
    rows,
    fix,
  }
}

// #285 — each pair that fails or was not checked (passing pairs are the count in the
// headline): both names, both values, the ratio and the threshold.
function contrastText(c) {
  const k = c.contrast, n = k.counts
  const rows = []
  for (const p of k.pairs) {
    const who = shown(`${p.fg} on ${p.bg} (${p.use})`)
    // #467 — a colour outside sRGB is measured from XYZ Y; the note says a screen may show another
    const gamut = p.outOfGamut ? ` (${p.outOfGamut.map((w) => `${w} ${shown(w === 'fg' ? p.fg : p.bg)} = ${shown(w === 'fg' ? p.fgValue : p.bgValue)}`).join(' and ')} ${p.outOfGamut.length > 1 ? 'are' : 'is'} out of sRGB gamut; a screen may show a clipped colour)` : ''
    if (p.status === 'pass') { if (gamut) rows.push(...wrapText(`${ROW}${who}: `, `passes at ${formatRatio(p)}:1, needs ${p.min}:1${gamut}`, SUB)); continue }
    if (p.status === 'not-checked') { rows.push(...wrapText(`${ROW}${who}: `, `not checked — ${shown(p.why)}`, SUB)); continue }
    const alpha = p.composited ? ', foreground composited over the background' : ''
    rows.push(...wrapText(`${ROW}${who}: `, `${shown(p.fgValue)} on ${shown(p.bgValue)} is ${formatRatio(p)}:1, needs ${p.min}:1${p.min !== p.standard ? ` (min set${p.reason ? `: ${shown(p.reason)}` : ''})` : ''}${alpha}${gamut}`, SUB))
  }
  for (const p of k.problems) rows.push(...wrapText(`${ROW}pairs: `, shown(p)))
  const fix = []
  if (n.fail) fix.push('raise the pair\'s contrast and run `dna start --force`, or give its line a `min` with a `reason`')
  if (k.problems.length) fix.push('correct `pairs:`: a pair is { fg, bg, use: text | large-text | ui }, with an optional min and reason')
  if (!fix.length && n['not-checked']) fix.push(`a pair not checked says why: add the palette entry, or give ${k.pairs.some(notCheckedForNewForm) ? NEW_FORMS_FIX : 'the token a hex, rgb() or hsl() value'}`)
  return {
    headline: `${plural(n.total, 'contrast pair')}: ${n.pass} pass, ${n.fail} below the threshold, ${n['not-checked']} not checked${k.problems.length ? `; ${plural(k.problems.length, 'problem')} in \`pairs:\`` : ''}`,
    rows,
    fix,
  }
}

// #286 — the unscanned files: one group per reason a file is not checked, a row per file
// (or per directory of them) with what was counted in it.
function unscannedText(c) {
  const u = c.unscannedStyles
  const open = u.files.length + u.notRead.length
  const rows = []
  for (const g of unscannedGroups(u)) {
    rows.push(`${ROW}${g.reason}:`)
    for (const r of g.rows) rows.push(...wrapText(`${SUB}${r.path} — `, r.text, `${SUB}    `, SUB.length + 3, ', '))
  }
  // what the count is out of, and — the other half of "unscanned" — whether `dna start` reads these (#397: not their style values, but with typescript absent it still reads the `var()` text of an in-scope JS/TS file)
  const kinds = unscannedKinds(u)
  rows.push(`${ROW}${plural(u.examined, 'file')} looked at (${u.source === 'git' ? 'git\'s file list' : 'a directory walk'})${open ? `; ${unscannedIdentityNote(u).text}` : ''}`)
  if (u.gitError) rows.push(...wrapText(ROW, `git could not list the files (${u.gitError}), so the directory was walked`))
  if (u.unreadableDirs) rows.push(`${ROW}${plural(u.unreadableDirs, 'unreadable directory', 'unreadable directories')} not entered`)
  if (u.notExamined) rows.push(`${ROW}${u.notExamined} more ${u.notExamined === 1 ? 'was' : 'were'} not looked at — only the first ${u.limits.maxFiles}, in path order, are`)
  if (u.nestedRepos.length) rows.push(...wrapItems(`${ROW}${plural(u.nestedRepos.length, 'nested repository or submodule', 'nested repositories or submodules')} not looked at (git does not list the files inside): `, u.nestedRepos.map((d) => `${d}/`)))
  if (u.acknowledged.length) rows.push(...wrapItems(`${ROW}acknowledged in the config, not listed: `, u.acknowledged.map((a) => a.path)))
  for (const p of u.problems) rows.push(...wrapText(`${ROW}config: `, p))
  const fix = []
  if (open) {
    if (kinds.needsInclude) fix.push('to have a file checked, put it under includePaths (dna reads stylesheets and JS/TS, not markup)')
    if (kinds.needsTypescript) fix.push(`for a file whose resolver is unavailable: ${TYPESCRIPT_FIX}`)
    fix.push(u.problems.length
      ? 'to leave one out, acknowledge it in "unscannedStyles.acknowledge": a list of { "path", "reason" }'
      : 'to leave one out, add { "path": "<file or glob>", "reason": "…" } to "unscannedStyles.acknowledge"')
  }
  else if (u.problems.length) fix.push('correct "unscannedStyles": "acknowledge" is a list of { "path", "reason" }')
  return {
    headline: [
      open ? unscannedSummary(u) : u.notExamined ? 'no style-bearing file among the files looked at' : 'no unscanned style-bearing files',
      u.acknowledged.length ? `${u.acknowledged.length} acknowledged` : '',
      u.problems.length ? `${plural(u.problems.length, 'problem')} in "unscannedStyles"` : '',
    ].filter(Boolean).join('; '),
    rows,
    fix,
  }
}

// #298 — the palette entries a changed `tokenScopes` left stale: the first few, each with
// the value on record and the one the config now chooses (`detail` names them).
function staleRows(stale) {
  const rows = stale.slice(0, STALE_SCOPE_CAP).flatMap((x) => wrapText(`${ROW}${x.name}: `, `records ${jsonForDisplay(x.recorded)} from ${x.recordedContext}; ${x.context} now gives ${JSON.stringify(x.now)}`, SUB))
  if (stale.length > STALE_SCOPE_CAP) rows.push(`${ROW}… and ${stale.length - STALE_SCOPE_CAP} more (\`--json\` names all ${stale.length})`)
  return rows
}
function tokenScopesText(c) {
  const stale = c.tokenScopesStale
  const rows = staleRows(stale)
  const fix = []
  if (c.tokenScopesProblems || c.tokenScopesUnmatched) fix.push('correct "tokenScopes": "prefer" is a list of contexts as `dna start` prints them (":root", ".app")')
  fix.push('run `dna start --force`: it re-reads each value, and its diff names every entry that changes')
  // the rows name the entries: the headline keeps the count, and what to run
  return { headline: `${c.detail.replace(/( a value the config no longer chooses): .*$/, '$1')} — run \`dna start --force\``, rows, fix }
}

// #361 — the decisions that drifted: one group per kind, a row per decision with where it is
// written (file:line, config key or ledger line) and what is wrong with it.
const DRIFT_GROUP = {
  'stale-allow': 'it protects nothing, and would hide the token going unused again; remove it',
  'inert-allow': 'ghost-tokens never reads it; remove or fix it',
  'unrecorded-allow': 'it applies, but the ledger holds no decision for it',
  'old-ledger-allow': 'its decision is in the old ledger the config named, which dna no longer reads; dna ledger copy copies it',
  'idle-ignore': 'remove the comment',
  'alias-ignore': 'still applies through the alias; write the verdict rule in its place',
  'unreasoned-ignore': 'it still applies; write the reason after the rule',
  'unreasoned-allow': 'give it a reason',
  'orphaned-ignore': 'dna never edits the ledger',
}
function decisionsText(c) {
  const d = c.decisions
  if (!d.total) return { headline: c.detail, rows: [], fix: [] } // #361 review: the `unknown` line
  const rows = []
  for (const kind of DRIFT_KINDS) {
    const list = d.items.filter((i) => i.kind === kind)
    if (!list.length) continue
    rows.push(`${ROW}${plural(list.length, driftKindText(kind, 1), driftKindText(kind, 2))} — ${DRIFT_GROUP[kind]}:`)
    for (const i of list.slice(0, UNREAD_TEXT_CAP)) rows.push(...wrapText(`${SUB}${i.where}  `, i.brief, `${SUB}    `))
    if (list.length > UNREAD_TEXT_CAP) rows.push(`${SUB}… and ${list.length - UNREAD_TEXT_CAP} more (\`--json\` lists all ${list.length})`)
  }
  for (const n of driftNotCheckedText(d.notChecked)) rows.push(...wrapText(ROW, n))
  return { headline: driftSummary(d), rows, fix: driftFixes(d) }
}

/** What `formatDoctor` prints for one check: `{ headline, rows, fix: [lines] }`. */
function checkText(c) {
  if (c.unreviewedValues) return unreviewedText(c)
  if (c.decisions) return decisionsText(c)
  if (c.pinnedValues && !c.pinnedValues.error) return pinnedText(c) // #362
  if (c.identityHealth) return healthText(c)
  if (c.contrast) return contrastText(c)
  if (c.unscannedStyles) return unscannedText(c)
  if (c.unreadClassExpressions) return unreadClassText(c) // #473
  if (c.unreadStyling) return unreadStylingText(c) // #587
  if (c.vendored) return vendoredText(c) // #589
  if (c.tokenScopesHint) return redefinedText(c) // #358: before the stale check — without the key both can be present
  if (c.tokenScopesStale) return tokenScopesText(c)
  return { headline: c.detail, rows: [], fix: c.fix ? [c.fix] : [] }
}

// ── 13. unscanned style-bearing files (#286) — present ONLY with a file, or the config key ─
// Files that carry styles, that `dna check` does not check and that `dna start` does not
// read as a source for the identity: outside `includePaths`, or of a type no resolver reads
// (`.html`) — or, with no usable `typescript`, a JS/TS file in scope whose style values
// nobody reads (#397; `dna start` still reads its `var()` text, which the wording says). The
// reading is `unscannedStyles` (core/unscanned.mjs) — the one `dna start` counts for its
// pointer line. It counts text patterns in files outside the scan and nothing more:
// nothing it sees enters the identity or the checker, and `dna check` says nothing here.
//
// `warn` while a file is unacknowledged, candidates were left unlooked-at by the file
// limit, or part of the `unscannedStyles` config key does nothing. `ok` when the key is
// set and nothing is left to do — the line still says how many files are acknowledged.
// Returns `null` (no line) with no identity, an unreadable config, or nothing to report and
// no key, so a project with no such file keeps the output it had.
// (#298 — a malformed key is named with no identity too: `keyProblemsWithoutIdentity`.)
function checkUnscannedStyles(root, configPath) {
  let cfg
  try { cfg = loadConfig(root, configPath) } catch { return null } // the `rules` check reports an unreadable ds-lint config
  if (!cfg) return null
  if (!cfg.identity) return keyProblemsWithoutIdentity('unscanned-styles', 'unscannedStyles', readUnscannedStyles(cfg).problems, UNSCANNED_CONFIG_FIX)
  let u
  // Doctor never fails: a listing that throws is `unknown`, said, not a crash.
  try { u = unscannedStyles(root, cfg) } catch (e) {
    return { id: 'unscanned-styles', status: 'unknown', detail: `unknown — the files dna does not check could not be listed: ${e.message}`, fix: null }
  }
  const open = u.files.length + u.notRead.length
  if (!open && !u.notExamined && !u.configured) return null
  const from = u.source === 'git'
    ? 'files from git: tracked, or untracked and not ignored'
    : `files from a directory walk${u.gitError ? ` — git could not list them (${u.gitError})` : ''}: dot-directories, node_modules and build directories skipped${u.unreadableDirs ? `, ${u.unreadableDirs} unreadable director${u.unreadableDirs === 1 ? 'y' : 'ies'} not entered` : ''}`
  const parts = [open
    ? `${unscannedSummary(u)} — ${unscannedIdentityNote(u).json}. Advisory, never an error`
    : u.notExamined ? 'no style-bearing file among the files looked at' : 'no unscanned style-bearing files']
  const kinds = unscannedKinds(u)
  parts.push(`${u.examined} file${u.examined === 1 ? '' : 's'} of a type that can carry styles, ${kinds.varReaders ? 'whose style values neither `dna check` nor `dna start` reads' : 'read by neither `dna check` nor `dna start`'}, looked at (${from})`)
  if (u.notExamined) parts.push(`${u.notExamined} more ${u.notExamined === 1 ? 'was' : 'were'} not looked at — only the first ${u.limits.maxFiles}, in path order, are`)
  if (u.nestedRepos.length) parts.push(`${u.nestedRepos.length} nested repositor${u.nestedRepos.length === 1 ? 'y or submodule was' : 'ies or submodules were'} not looked at — git does not list the files inside (${u.nestedRepos.map((d) => `${d}/`).join('; ')})`)
  if (u.acknowledged.length) parts.push(`${u.acknowledged.length} acknowledged in the config, not listed (${u.acknowledged.map((a) => a.path).join('; ')})`)
  const detail = `${parts.join('; ')}${u.problems.length ? `. ${u.problems.join('; ')}` : ''}`
  if (!open && !u.notExamined && !u.problems.length) return { id: 'unscanned-styles', status: 'ok', detail, fix: null, unscannedStyles: u }
  const fixes = []
  if (open) fixes.push(`each file is one \`dna check\` does not check and ${kinds.varReaders ? 'whose style values `dna start` does not read' : '`dna start` does not read for the identity'} (a line ending in / is a directory of them; \`--json\` names every file). ${kinds.needsInclude ? `To have ${kinds.needsTypescript ? 'a file outside includePaths, excluded or with no resolver' : 'one'} checked, put it under includePaths (dna reads stylesheets and JS/TS; it has no reader for .html, .vue, .svelte, .astro or .mdx). ` : ''}${kinds.needsTypescript ? `For a file whose reason is an unavailable resolver: ${TYPESCRIPT_FIX}. ` : ''}To leave one out on purpose, add { "path": "<the file, or a glob such as dir/**>", "reason": "…" } to "unscannedStyles.acknowledge" in your ds-lint config. dna never edits these files`)
  if (u.problems.length) fixes.push(UNSCANNED_CONFIG_FIX)
  return { id: 'unscanned-styles', status: 'warn', detail, fix: fixes.length ? fixes.join('; and ') : null, unscannedStyles: u }
}

// ── 14. scan paths (#299) — present ONLY with an entry that cannot work ──────────────────
// `includePaths` and `excludePaths` are literal paths (core/scope.mjs). An entry that
// resolves outside the project, or does not exist — a typo, or a glob, which is not
// expanded — reads or excludes nothing, and an include entry inside `node_modules` is
// never read. #402: so is a `tokenSources` entry dna cannot read (not a string, a NUL, an
// unclosed `[`; #403: an absolute path), with a fix of its own, and (#403) an `includePaths`
// or `tokenSources` entry that matches only because the file system ignores case; #431: an
// `excludePaths` entry that does, and a `tokenSources` entry the config lists that matches no file.
// `scopeProblems` names each, the same sentences `dna check` prints as ⚠ lines. Returns `null` (no line) when every entry
// works, so a project with a sound config keeps exactly the output it had.
function checkScanPaths(root, configPath) {
  let cfg
  try { cfg = loadConfig(root, configPath) } catch { return null } // the `rules` check reports an unreadable ds-lint config
  if (!cfg) return null
  const problems = scopeProblems(root, cfg)
  if (!problems.length) return null
  // #402 — a `tokenSources` entry dna cannot read has a fix of its own; the include / exclude
  // sentence is given only when one of those (or a key that is not a list) is named
  // #403 — so has an entry that matches only because the file system ignores case (`CASE_ONLY`)
  const caseProblems = problems.filter((p) => p.includes(CASE_ONLY))
  // #431 — and a `tokenSources` entry that matches no file (`MATCHES_NO_FILE`)
  const noMatchProblems = problems.filter((p) => p.startsWith('tokenSources ') && !p.includes(CASE_ONLY) && p.includes(` ${MATCHES_NO_FILE} — `))
  const entryProblems = problems.filter((p) => p.startsWith('tokenSources ') && !p.includes(CASE_ONLY) && !noMatchProblems.includes(p))
  const scopeFix = problems.length > entryProblems.length + caseProblems.length + noMatchProblems.length
    ? 'correct "includePaths" / "excludePaths" in your ds-lint config — each entry is one directory or file, relative to the project root, written out literally' + (problems.some((p) => p.startsWith('"tokenSources"')) ? '; "tokenSources" is a list of files or globs' : '')
    : ''
  const caseFix = caseProblems.length ? 'write each entry that matches only because this file system ignores case as it is spelled on disk, as its line gives it' : ''
  const entryFix = entryProblems.length ? TOKEN_SOURCE_ENTRY_FIX : ''
  const noMatchFix = noMatchProblems.length ? TOKEN_SOURCE_NO_MATCH_FIX : ''
  return {
    id: 'scan-paths',
    status: 'warn',
    detail: problems.join('; '),
    fix: [scopeFix, caseFix, entryFix, noMatchFix].filter(Boolean).join('; and '),
    scanPathProblems: problems,
  }
}

// ── 15. inventory dirs (#331) — present ONLY with an `inventory.dirs` entry that reads nothing ─
// An entry that does not exist (a typo), is not a directory, or is not a path reads nothing,
// and `dna inventory` / `dna similar` would otherwise look like an empty folder.
// `inventoryDirProblems` (core/library.mjs) names each — the same sentences those two
// commands print as ⚠ lines. Returns `null` (no line) when every entry works, or when
// `inventory.dirs` is unset, so a project with a sound config keeps exactly the output it had.
function checkInventoryDirs(root, configPath) {
  let cfg
  try { cfg = loadConfig(root, configPath) } catch { return null } // the `rules` check reports an unreadable ds-lint config
  const dirs = cfg?.inventory?.dirs
  if (!Array.isArray(dirs) || !dirs.length) return null
  const problems = inventoryDirProblems(root, dirs)
  if (!problems.length) return null
  return {
    id: 'inventory-dirs',
    status: 'warn',
    detail: problems.map((p) => p.message).join('; '),
    fix: 'correct "inventory.dirs" in your ds-lint config — each entry is a directory of components, relative to the project root, written out literally',
    inventoryDirProblems: problems.map(({ dir, problem }) => ({ dir, problem })),
  }
}

// ── 17. token sources (#328) — present ONLY with a JSON token file, or the `tokenAxes` key ─
// The W3C design token (DTCG) files among the `tokenSources`, read by the reader `dna start`
// and `dna check` use (core/dtcg.mjs): `ok` with the files and the tokens read per axis;
// `warn` naming each file that was not read (not JSON, not DTCG, unreadable), how many tokens
// were not recorded (by reason — `dna start` names each), and each part of `tokenAxes` that
// does nothing. Returns `null` (no line) without such a file and without the key, so every
// other project keeps exactly the output it had.
// the first `cap` of a list, then how many more (every one is in `--json`)
const capped = (xs, cap = UNREAD_TEXT_CAP) => `${xs.slice(0, cap).join(', ')}${xs.length > cap ? `, … and ${xs.length - cap} more (\`--json\` lists all ${xs.length})` : ''}`
async function checkTokenSources(root, configPath) {
  let cfg
  try { cfg = loadConfig(root, configPath) ?? structuredClone(DEFAULT_CONFIG) } catch { return null } // the `rules` check reports an unreadable ds-lint config
  const all = expandTokenSources(cfg.tokenSources || [], root).files
  const files = all.filter((f) => DTCG_FILE_RE.test(f))
  // the same model `dna check` builds — so a conflict with a CSS custom property, and a token
  // source of a type no reader takes, are said here exactly as there
  const model = await buildModel(cfg, root)
  // (an unread theme config is the `theme-config` line's to name; here it only means a DTCG
  // type token could not be compared with the theme's fontSize, which is said below)
  const themeUnread = themeConfigSkips(model).length > 0
  const unsupported = model.unsupportedTokenSources
  if (!files.length && !unsupported.length && !Object.hasOwn(cfg, 'tokenAxes')) return null
  const d = model.dtcg ?? systemSource('dtcg').load(root, { files: [], cfg }).outcome // #520: through the DTCG system source
  const fileSkips = [...d.skips.filter((x) => DTCG_FILE_REASONS.has(x.reason)), ...unsupported]
  const conflicts = d.skips.filter((x) => x.reason === CONFLICTING_TOKEN_VALUE)
  const tokenSkips = d.skips.filter((x) => !DTCG_FILE_REASONS.has(x.reason) && x.reason !== CONFLICTING_TOKEN_VALUE)
  const recorded = d.tokens.filter((t) => model.dtcgTokens.get(t.name) === t)
  const byAxis = {}
  for (const t of recorded) byAxis[t.axis] = (byAxis[t.axis] || 0) + 1
  const byReason = {}
  for (const x of tokenSkips) byReason[x.reason] = (byReason[x.reason] || 0) + 1
  const ta = d.tokenAxes
  const dud = [...ta.problems, ...ta.unmatched.map((e) => `"tokenAxes" entry ${JSON.stringify(e)} matches no colour, dimension or number token in the DTCG token sources — it does nothing`)]
  const read = d.files.filter((f) => f.read)
  const parts = [
    files.length ? `${read.length} of ${files.length} DTCG token file(s) read (${DTCG_SPEC}) — ${recorded.length} token(s)${recorded.length ? ` (${Object.entries(byAxis).map(([a, n]) => `${a} ${n}`).join(', ')})` : ''}` : 'no DTCG token file among the tokenSources',
    d.alsoDeclared.length ? `${d.alsoDeclared.length} token name(s) declared by more than one source, one entry each: ${capped(d.alsoDeclared.map((a) => a.name))}` : '',
    // #328 — mode pairs are information, never a warning
    ...(d.modes ?? []).slice(0, UNREAD_TEXT_CAP).map((m) => `token modes: ${tokenModeLine(m)}`),
    (d.modes ?? []).length > UNREAD_TEXT_CAP ? `… and ${d.modes.length - UNREAD_TEXT_CAP} more token mode pair(s) (\`--json\` lists all)` : '',
    ...fileSkips.slice(0, UNREAD_TEXT_CAP).map((x) => `${x.reason}: ${x.file} — ${x.detail}`),
    fileSkips.length > UNREAD_TEXT_CAP ? `… and ${fileSkips.length - UNREAD_TEXT_CAP} more token source(s) not read (\`--json\` names all ${fileSkips.length})` : '',
    conflicts.length ? `${conflicts.length} ${CONFLICTING_TOKEN_VALUE}: ${capped(conflicts.map((x) => x.file))}` : '',
    // per reason: the count and the first few tokens, so the line stays one screen on a large export
    tokenSkips.length ? `${tokenSkips.length} token(s) not recorded — ${Object.entries(byReason).map(([r, n]) => `${n} ${r} (${capped(tokenSkips.filter((x) => x.reason === r).map((x) => x.file), 3)})`).join(', ')}; \`dna start --force\` names each` : '',
    ...dud.slice(0, UNREAD_TEXT_CAP),
    dud.length > UNREAD_TEXT_CAP ? `… and ${dud.length - UNREAD_TEXT_CAP} more tokenAxes problem(s)` : '',
    themeUnread && recorded.some((t) => t.axis === 'type') ? 'the theme config was not read (see theme-config), so a DTCG type token is not compared with its fontSize' : '',
  ].filter(Boolean)
  const warn = fileSkips.length || conflicts.length || tokenSkips.length || dud.length
  return {
    id: 'token-sources',
    status: warn ? 'warn' : 'ok',
    detail: parts.join('; '),
    fix: warn ? [fileSkips.length ? 'a token file dna did not read contributes nothing: fix it, or take it out of "tokenSources"' : '', conflicts.length ? 'make each conflicting token agree with the declaration that is recorded (named on its line), or rename one of them' : '', tokenSkips.length ? 'run `dna start --force` to see each token dna did not record and why; a size token on no axis is placed with a "tokenAxes" entry { "path": "<glob over the dotted token path>", "axis": "spacing" | "radius" | "type" | "palette" }' : '', dud.length ? 'correct "tokenAxes" in your ds-lint config' : ''].filter(Boolean).join('; and ') : null,
    tokenSources: { spec: DTCG_SPEC, files: d.files, tokens: recorded.length, byAxis, alsoDeclared: d.alsoDeclared, modes: d.modes ?? [], conflicts, notRecorded: tokenSkips, filesNotRead: fileSkips, ...(ta.configured ? { tokenAxes: { problems: ta.problems, unmatched: ta.unmatched } } : {}) },
  }
}

/**
 * @param {Object} [opts]
 * @param {string} [opts.root] - project root to inspect. Defaults to process.cwd().
 * @param {string} [opts.configPath] - ds-lint config path to read the rule table from,
 *   exactly as `dna check --config` does (#214). Omitted means the default
 *   `ds-lint.config.json` (missing is fine, built-in defaults apply); passed explicitly
 *   means that exact path is read, and its absence is reported as `missing` on the
 *   `rules` line, never a silent fallback — see `loadConfig`/`ConfigNotFoundError` in
 *   core/lint.mjs.
 * @returns {Promise<{ checks: Array<{id:string,status:'ok'|'warn'|'missing'|'unknown',detail:string,fix:string|null}>, summary: {ok:number,warn:number,missing:number,unknown:number} }>}
 */
export async function runDoctor(opts = {}) {
  return withParseCache(() => withRepoPlaceCache(() => withProjectTypescript(opts.root ?? process.cwd(), () => withReadGuard(opts.root ?? process.cwd(), () => doctorIn(opts))))) // #416 review: git asked once per root
}

// ── provenance seed (#399) — present ONLY when the configured `provenanceSeed` cannot be used ─
// `loadSeed` (core/seed.mjs) is the question `dna start`, `dna allow` and `dna check` ask: a
// seed file that does not exist is `warn` (no seed rule is applied; `dna start` goes on and
// says so), a directory or a file that cannot be read is `missing` (`dna start` and `dna allow`
// stop on it). Returns `null` (no line) with no `provenanceSeed` key and with a seed file that
// reads, so every other project keeps exactly the output it had.
function checkProvenanceSeed(root, configPath) {
  let cfg
  try { cfg = loadConfig(root, configPath) } catch { return null } // the `rules` check reports an unreadable ds-lint config
  if (!cfg?.provenanceSeed) return null
  const seedPath = typeof cfg.provenanceSeed === 'string' ? cfg.provenanceSeed : JSON.stringify(cfg.provenanceSeed) // (#399 review: a value that is no path)
  try {
    if (loadSeed(root, cfg.provenanceSeed).missing == null) return null
  } catch (e) {
    if (!(e instanceof SeedUnreadableError)) throw e
    return escapedSeedRow({
      id: 'provenance-seed',
      status: 'missing',
      detail: `${e.message} — \`dna start\` and \`dna allow\` stop on it and write nothing`,
      fix: e.kind === 'not-a-file'
        ? `set "provenanceSeed" in your ds-lint config to a JSONL file (one {"rule", "from", "at", "reason"} object per line), or remove the key`
        : e.kind === 'not-a-path'
          ? 'set "provenanceSeed" in your ds-lint config to the path of a JSONL file, written as a string (one {"rule", "from", "at", "reason"} object per line), or remove the key'
          : e.kind === 'blocked'
            ? `set "provenanceSeed" in your ds-lint config to a path whose folders exist, or remove the key (${e.detail})`
            : `make ${JSON.stringify(seedPath)} and the folders above it readable by the user running dna (${e.detail}), or point "provenanceSeed" in your ds-lint config at another JSONL file`,
      provenanceSeed: { path: seedPath, problem: e.kind, ...(e.detail ? { detail: e.detail } : {}) },
    })
  }
  // #444 — a missing seed outside the project (through a symlink too) is one `dna allow` will not
  // create: said, with its real path, as `dna start` and `dna allow` say it
  const place = seedPlace(root, cfg.provenanceSeed)
  const outside = place?.outside ? place.real : null
  return escapedSeedRow({
    id: 'provenance-seed',
    status: 'warn',
    detail: `provenanceSeed ${JSON.stringify(seedPath)} does not exist — no seed rules are applied (\`dna start\` goes on without them)${outside != null ? `; it is outside the project, at ${outside}, so \`dna allow\` will not create it there` : ''}`,
    fix: outside != null
      ? `create ${outside} yourself (a JSONL file: one {"rule", "from", "at", "reason"} object per line), or point "provenanceSeed" in your ds-lint config inside the project`
      : `create ${JSON.stringify(seedPath)} (a JSONL file: one {"rule", "from", "at", "reason"} object per line), or correct "provenanceSeed" in your ds-lint config`,
    provenanceSeed: { path: seedPath, problem: 'missing', ...(outside != null ? { outside } : {}) },
  })
}
// #653 review — the seed path is the config's text: the row's sentences print it escaped (the data keeps it as is)
const escapedSeedRow = (row) => ({ ...row, detail: escapeName(row.detail), fix: escapeName(row.fix) })

/** Issue #685 — the ledger locations (`ledgerDir`, `logFile`, `decisionsFile`, `stateFile`) the ds-lint
 *  config sets: dna does not use them (the ledger is `.dna/`, or the user's --ledger-dir), and a
 *  committed config that sets one is named — it once pointed dna's writes at `.git/hooks/pre-commit`. */
function checkLedgerPaths(root, configPath) {
  let cfg
  try { cfg = loadConfig(root, configPath) } catch { return null } // the `rules` check reports an unreadable ds-lint config
  const found = cfg?.[IGNORED_LEDGER_KEYS] ?? []
  if (!found.length) return null
  const relPath = cfg.configFile?.path ?? 'ds-lint.config.json'
  // #723 — a ledger still at the place the config named: its file and entry count, and the command that copies it
  let old = null
  try { old = oldLedgerOf(root, cfg) } catch (e) { old = { file: 'the old ledger', problem: `could not be looked at (${escapeName(e?.message ?? e)})` } }
  const remove = `remove ${found.map((f) => `"${f.key}"`).join(', ')} from ${escapeName(relPath)}`
  const fix = old && !old.problem && old.missing.length ? `run \`dna ledger copy\` (it copies ${old.file}'s decisions into ${old.target}; \`--dry-run\` shows how many first), commit ${old.target}, then ${remove} and delete ${old.file}`
    : old && !old.problem ? `${remove}, and delete ${old.file}`
      : remove
  return {
    id: 'ledger-paths',
    status: 'warn',
    detail: `${ledgerKeysText(relPath, found)}${oldLedgerText(old)}`,
    fix,
    ledgerPaths: found,
    ...(old ? { oldLedger: { file: old.file, key: old.key, ...(old.problem ? { problem: old.problem } : { entries: old.entries.length, notInLedger: old.missing.length, malformedLines: old.malformed.length }) } } : {}),
  }
}

/** Issue #692 — where the allowed values are legal (`in`, core/allow-scope.mjs). Named, with a
 *  `warn`: a `dna allow` entry with no `in` (written before 0.2.43: legal in every file, as it
 *  was — no allow tightens on upgrade), an `in` path dna does not read (it covers no file), and an
 *  `in` path that names nothing in the project (a file renamed or deleted since: the value is a
 *  finding at its new place). `null` with no identity, or nothing to say. */
const ALLOW_SCOPE_SHOWN = 5
function checkAllowScope(root, configPath) {
  let identity
  try { identity = readIdentity(root) } catch { return null } // the identity check names an unreadable identity
  if (!identity) return null
  const unscoped = unscopedAllows(identity)
  // an entry whose allow decision recorded an `in` lost it since (an older dna's `start --force`
  // drops the field it does not carry): said as that, not as an allow from before 0.2.43
  if (unscoped.length) {
    let decisions = []
    try {
      const cfg = loadConfig(root, configPath) ?? {}
      decisions = readJsonlTolerant(resolveLedgerPath(root, cfg.decisionsFile || `${cfg.ledgerDir || '.dna'}/decisions.jsonl`)).entries
    } catch { /* no ledger to read: every such entry is named as one from before 0.2.43 */ }
    const ledgerRule = (u) => (u.rule.startsWith('scales.spacingScaleAdopted.') ? 'scales.spacingScale' : u.rule)
    for (const u of unscoped) {
      const d = decisions.findLast((x) => x?.type === 'allow' && x.rule === ledgerRule(u) && typeof x.in === 'string' && (ledgerRule(u) !== 'scales.spacingScale' || Number(x.scope) === Number(u.value)))
      if (d) u.droppedIn = d.in
    }
  }
  const dropped = unscoped.filter((u) => u.droppedIn != null)
  const older = unscoped.filter((u) => u.droppedIn == null)
  const scoped = scopedEntries(identity)
  const unreadPaths = scoped.flatMap((s) => s.problems.map((p) => ({ rule: s.rule, path: p.path, why: p.why })))
  const missingPaths = scoped.flatMap((s) => s.paths.filter((p) => !fs.existsSync(path.join(root, ...p.split('/').filter(Boolean)))).map((p) => ({ rule: s.rule, path: p })))
  if (!unscoped.length && !unreadPaths.length && !missingPaths.length) return null
  // (`older` and `dropped` split `unscoped`; the fixes below name each)
  const list = (xs, f) => `${xs.slice(0, ALLOW_SCOPE_SHOWN).map(f).join(', ')}${xs.length > ALLOW_SCOPE_SHOWN ? ` and ${xs.length - ALLOW_SCOPE_SHOWN} more` : ''}`
  const parts = [], fixes = []
  if (older.length) {
    parts.push(`${older.length} \`dna allow\` entr${older.length === 1 ? 'y has' : 'ies have'} no \`in\` (written before 0.2.43), so ${older.length === 1 ? 'it is' : 'they are'} legal in every file, as before: ${list(older, (u) => `${escapeInvisible(u.rule)} (${escapeInvisible(u.value)})`)}`)
    fixes.push('for an allow meant for some files only, add `in: "<file or folder/>, …"` to its entry in .dna/identity.yaml; to say it is meant for every file, add `in: "*"`')
  }
  if (dropped.length) {
    parts.push(`${dropped.length} \`dna allow\` entr${dropped.length === 1 ? 'y has' : 'ies have'} lost the \`in\` the decision ledger records for ${dropped.length === 1 ? 'it' : 'them'} (an older dna's \`dna start --force\` drops the field), so ${dropped.length === 1 ? 'it is' : 'they are'} legal in every file now: ${list(dropped, (u) => `${escapeInvisible(u.rule)} (ledger: in "${escapeInvisible(u.droppedIn)}")`)}`)
    fixes.push('put the ledger\'s `in` back on each entry in .dna/identity.yaml, and have the whole team use one dna version (0.2.43 or later)')
  }
  if (unreadPaths.length) {
    parts.push(`${unreadPaths.length} \`in\` path${unreadPaths.length === 1 ? ' is' : 's are'} not read and cover${unreadPaths.length === 1 ? 's' : ''} no file: ${list(unreadPaths, (u) => `${escapeInvisible(u.rule)} ${JSON.stringify(u.path)} (${u.why})`)}`)
    fixes.push('write each `in` path relative to the project root, with `/`, inside the project')
  }
  if (missingPaths.length) {
    parts.push(`${missingPaths.length} \`in\` path${missingPaths.length === 1 ? ' names' : 's name'} nothing in the project (renamed or deleted?): ${list(missingPaths, (u) => `${escapeInvisible(u.rule)} ${JSON.stringify(u.path)}`)}`)
    fixes.push('put the file\'s new path in the entry\'s `in` (or run its `dna allow` again with --in <new path>), or delete the entry if the exception is gone')
  }
  return { id: 'allow-scope', status: 'warn', detail: parts.join('; '), fix: fixes.join('; '), allowScope: { unscoped: older, droppedIn: dropped, unreadPaths, missingPaths } }
}

/** Issue #757 — a value a scoped entry holds that an entry recorded from usage holds too, with no `in`
 *  (`dna start --force` wrote one before 0.2.46). Nothing removes it: a team may rely on it. So
 *  the pair is named, as information (`ok`, no fix): only a person can say which one is meant. */
function checkAllowScopePairs(root) {
  let identity
  try { identity = readIdentity(root) } catch { return null } // the identity check names an unreadable identity
  const scoped = identity ? scopedEntries(identity) : []
  if (!scoped.length) return null
  const PREFIXES = { color: ['palette.'], type: ['scales.type.', 'scales.fontSizeObserved.'], radius: ['scales.radius.'], spacing: ['scales.spacingObserved.'], font: ['fonts.'] }
  const own = new Set(scoped.map((s) => s.rule))
  const seen = (rule) => { const f = noteFacts(identity, rule); return f.count != null && !f.declared }
  const usageEntries = Object.entries(identity.entriesByRule ?? {})
    .filter(([rule, e]) => e?.value != null && !own.has(rule) && (OBSERVATION_BLOCKS.some((b) => rule.startsWith(b)) || ((e.from ?? 'code') === 'code' && seen(rule))))
    .map(([rule, e]) => ({ rule, value: e.value }))
  for (const label of identity.radiusIdioms ?? []) if (seen(`scales.radiusIdioms.${label}`)) usageEntries.push({ rule: `scales.radiusIdioms.${label}`, value: label })
  const pairs = scoped.flatMap((s) => usageEntries
    .filter((u) => (PREFIXES[s.axis].some((p) => u.rule.startsWith(p)) || (s.axis === 'radius' && u.rule.startsWith('scales.radiusIdioms.'))) && factHolds(s, factOf(s.axis, u.value)))
    .map((u) => ({ rule: s.rule, value: String(s.entry.value), in: s.paths, alsoHeldBy: u.rule })))
  if (!pairs.length) return null
  const shown = pairs.slice(0, ALLOW_SCOPE_SHOWN).map((p) => `${escapeInvisible(p.rule)} and ${escapeInvisible(p.alsoHeldBy)} (${escapeInvisible(p.value)})`).join(', ')
  return {
    id: 'allow-scope-pairs',
    status: 'ok',
    detail: `information only: ${pairs.length} value${pairs.length === 1 ? ' is' : 's are'} allowed in some files only and also recorded from usage, for every file: ${shown}${pairs.length > ALLOW_SCOPE_SHOWN ? ` and ${pairs.length - ALLOW_SCOPE_SHOWN} more` : ''}. The second entry has no \`in\`, so it can make the value legal in every file. If the files in \`in\` are the ones meant, delete the second entry from .dna/identity.yaml (\`dna start --force\` writes it again when a token source declares the value, when a token source or the theme config cannot be read, or when the config lists \`presets\`); if every file is, nothing is needed`,
    fix: null,
    allowScopePairs: pairs,
  }
}

async function doctorIn({ root = process.cwd(), configPath } = {}) {
  const checks = [
    null, // #723: the identity line, once the scan below has compared the declared values (`checkIdentity`)
    checkIdentityTracked(root, configPath),
    checkAgentBlock(root),
    checkHook(root, configPath),
    checkMcpConfig(root),
    checkCi(root),
    checkWhichDna(root),
    checkTypescript(root, configPath),
    checkRules(root, configPath),
  ]
  // #399 — appended only when the configured `provenanceSeed` is missing, a directory or
  // unreadable (see `checkProvenanceSeed`).
  const provenanceSeed = checkProvenanceSeed(root, configPath)
  if (provenanceSeed) checks.push(provenanceSeed)
  // #685 — appended only when the config sets a ledger location (see `checkLedgerPaths`)
  const ledgerPaths = checkLedgerPaths(root, configPath)
  if (ledgerPaths) checks.push(ledgerPaths)
  // #692 — appended only when an allow is for every file by age, or an `in` path is off (see `checkAllowScope`)
  const allowScope = checkAllowScope(root, configPath)
  if (allowScope) checks.push(allowScope)
  // #757 — appended only when a scoped allow's value is also recorded from usage (see `checkAllowScopePairs`)
  const allowScopePairs = checkAllowScopePairs(root)
  if (allowScopePairs) checks.push(allowScopePairs)
  // #253 — appended only when the theme config failed to load, or could not be tried
  // without a write (see `checkThemeConfig`).
  const themeConfig = await checkThemeConfig(root, configPath)
  if (themeConfig) checks.push(themeConfig)
  // #288 — appended only when the config sets `tokenScopes` (see `checkTokenScopes`).
  const tokenScopes = await checkTokenScopes(root, configPath)
  if (tokenScopes) checks.push(tokenScopes)
  // #282 — appended only when the identity holds unreviewed values (see `checkUnreviewedValues`).
  // #361 — one walk for both: the backlog and the decisions that drifted
  const scan = await doctorScan(root, configPath)
  checks[0] = checkIdentity(root, configPath, scan) // #723
  const unreviewed = checkUnreviewedValues(scan)
  if (unreviewed) checks.push(unreviewed)
  // #413 — appended only when the identity's REVIEW notes disagree with that list (see `checkReviewNotes`).
  const reviewNotes = checkReviewNotes(scan)
  if (reviewNotes) checks.push(reviewNotes)
  // #361 — appended only when a decision drifted (see `checkDecisions`).
  const decisions = checkDecisions(scan)
  if (decisions) checks.push(decisions)
  // #362 — appended only when a pinned identity value differs from the code (see `checkPinnedValues`).
  const pinned = checkPinnedValues(scan)
  if (pinned) checks.push(pinned)
  // #473 — appended only when a class expression could not be read (see `checkUnreadClassExpressions`).
  const unreadClass = checkUnreadClassExpressions(scan)
  if (unreadClass) checks.push(unreadClass)
  // #587 — appended only when some styling is not read (see `checkUnreadStyling`).
  const unreadStyling = checkUnreadStyling(scan)
  if (unreadStyling) checks.push(unreadStyling)
  // #589 — learned engine only: appended only with a vendored directory, an unresolved
  // `components.json` alias, or the `vendored` config key (see `checkVendored`).
  const vendoredCheck = checkVendored(root, configPath)
  if (vendoredCheck) checks.push(vendoredCheck)
  // #283 — appended only with an identity health note, or the `identityHealth` config key
  // (see `checkIdentityHealth`).
  const health = checkIdentityHealth(root, configPath)
  if (health) checks.push(health)
  // #285 — appended only when the identity has a `pairs` block (see `checkContrast`).
  const contrast = checkContrast(root, configPath)
  if (contrast) checks.push(contrast)
  // #286 — appended only with an unscanned style-bearing file, or the `unscannedStyles`
  // config key (see `checkUnscannedStyles`).
  const unscanned = checkUnscannedStyles(root, configPath)
  if (unscanned) checks.push(unscanned)
  // #299 — appended only with an include or exclude entry that cannot work (see `checkScanPaths`).
  const scanPaths = checkScanPaths(root, configPath)
  if (scanPaths) checks.push(scanPaths)
  // #331 — appended only with an `inventory.dirs` entry that reads nothing (see `checkInventoryDirs`).
  const inventoryDirs = checkInventoryDirs(root, configPath)
  if (inventoryDirs) checks.push(inventoryDirs)
  // #328 — appended only with a JSON token file among the tokenSources, or the `tokenAxes` key.
  const tokenSources = await checkTokenSources(root, configPath)
  if (tokenSources) checks.push(tokenSources)
  // #540 — learned engine only: the custom properties nothing uses, as information (see `checkUnusedTokens`).
  const unusedTokens = await checkUnusedTokens(root, configPath)
  if (unusedTokens) checks.push(unusedTokens)
  const summary = { ok: 0, warn: 0, missing: 0, unknown: 0 }
  for (const c of checks) summary[c.status]++
  return { checks, summary }
}

// `ok` means "nothing to do on this line" — present AND right. `warn` means "present, but
// not right — action recommended" (a stale identity, an outdated hook body, a version
// mismatch): distinct from `missing` (the integration point isn't there at all) and from
// `unknown` (can't be determined, e.g. no git). See #162 revision: a ✓ next to text
// describing a real problem is exactly the silently-misleading report design law #2
// (packages/dna/CLAUDE.md) forbids — `ok` must never carry a `fix`.
const ICON = { ok: '✓', warn: '⚠', missing: '✗', unknown: '•' }

/** Plain-text formatter for the CLI — one line per check, the rows of a check that lists
 *  something under it, and the fix hint indented beneath any non-ok line (`checkText`).
 *  Pure function of runDoctor's result, so it's unit-testable without I/O. */
export function formatDoctor(result) {
  const lines = ['dna doctor — integration status']
  for (const c of result.checks) {
    const t = checkText(c)
    lines.push(`  ${ICON[c.status]} ${c.id}: ${t.headline}`, ...t.rows)
    if (c.status !== 'ok') t.fix.forEach((f, i) => lines.push(`${ROW}${i ? '     ' : 'fix: '}${f}`))
  }
  lines.push(`${result.summary.ok} ok, ${result.summary.warn} warn, ${result.summary.missing} missing, ${result.summary.unknown} unknown`)
  return lines.join('\n')
}
