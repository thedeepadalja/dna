export { buildModel, expandGlobs, toPx, normColor, CSS_KEYWORDS, themeConfigSkips, themeConfigLine, CONFIG_LOAD_ERROR, CONFIG_NOT_READ, reloadThemeConfigOnEdit, loadThemeConfigInItsRoot } from './model.mjs'
export { resolverFor, classifyClass, RESOLVERS } from './resolvers.mjs'
import { judge } from './judge.mjs'
import { bindItem } from './bind.mjs'
import { BOUND } from './fact.mjs'
import { variantsOfLabel } from './dialect-tailwind.mjs'
/** The public `checkDecl`: one declaration → its findings. #544 — through judge (the engine
 *  switch). #536 — a declaration bind made (`RESOLVERS[…].resolve`, `classifyClass`) is judged as
 *  it is; one a library caller made itself is bound first, the variants its label is written with
 *  read reader-side (core/dialect-tailwind.mjs `variantsOfLabel`), so it is judged as it was before. */
export function checkDecl(decl, model, cfg) {
  return judge(decl?.[BOUND] ? decl : bindItem(decl, model, variantsOfLabel(decl.raw)), model, cfg)
}
export { ENGINES, DEFAULT_ENGINE, currentEngine } from './engine.mjs'
export { runLint, LOG_CHUNK_CHARS, LEDGER_READ_BYTES, FINDINGS_DISPLAY_CAP, appendLinesChunked, loadConfig, ConfigNotFoundError, ConfigInvalidError, LedgerOutsideError, RuleSeverityError, EngineError, ClassAttributesError, RULE_SEVERITIES, DEFAULT_CONFIG, NO_IDENTITY_MSG, baseRefResolves, baseRefProblem, gitChangeLists, unresolvableBaseMsg, identityStaleness, stalenessNotCounted, stalenessNotCountedLine, stalenessNotCountedAdvice, stalenessNotCheckedFix, identityTrackingWarning, inventoryDriftWarning, deadLedgerPathsWarning, readJsonlTolerant, formatMalformedLedgerLine, mergeRules, formatRulesUpgradeNotice, unknownRuleWarnings, NON_CONFIGURABLE_RULES, NEWLY_VISIBLE_REASON, RULES_MERGE_MARKER_TYPE, RULES_MERGE_MARKER_REASON, rulesAnnouncedInLedger } from './lint.mjs'
export { runCheckCn, classifyCnLoadError } from './check-cn.mjs'
export { runInventory } from './inventory.mjs'
export { runSimilar } from './similar.mjs'
export { runStart, computeIdentity, forceDiffReport, priorIdentityTextOf, autoColorName, hueName, loadSeed, provenanceOf, identityDiff, formatIdentityDiff, ADOPTED_NOTE, IDENTITY_HEADER_LINES, axisOfRule, hasDiffAxis, DIFF_AXIS_NAMESPACES, DIFF_AXES, isGeneratedHeaderLine } from './start.mjs'
export { readIdentity, parseIdentityText, describeDuplicateKey, splitLineComment, humanAnnotation, generatedAnnotation, mergeAnnotation, isGeneratedAnnotation, GENERATED_ANNOTATIONS, HUMAN_NOTE_SEP } from './identity.mjs'
export { runAllow } from './allow.mjs'
export { runResolve, formatResolve, canonicalizeColor } from './resolve.mjs'
export { GITIGNORE_ENTRIES, withGitignoreEntries, writeGitignoreEntries } from './gitignore.mjs'
export { runInit } from './init.mjs' // #683 — `dna init`
export { runLedgerCopy } from './old-ledger.mjs' // #723 — `dna ledger copy`
export { runAgentBlock, agentInstructionsBlock, withAgentInstructions, hasAgentBlock, MARKER_START, MARKER_END } from './agent-instructions.mjs'
export { isInteractive, ttyAsker } from './consent.mjs' // #329 — `dna start`'s prompt (bin/dna.mjs)
export { runFixes, planFixes, settleFixes, fixSitesOf, unifiedDiff, NOT_FIXED } from './fix.mjs' // #369 — `dna check --fix`
export { HOOK_MARKER, HOOK_CONTENT, hookContent, isGitRepo, hasDnaPreCommitHook, hookTarget, hookLine, hookLineGuarded, hookBlock, BLOCK_BEGIN, BLOCK_END, runHookInstall, hookVersionNotice } from './hook.mjs' // #348 — the hooks directory git runs, and `dna hook install`
export { runDoctor, formatDoctor, resolveDnaOnPath } from './doctor.mjs'
// #330 — the typescript lookup, for a library caller of the readers (`RESOLVERS`, `resolverFor`)
export { loadDefaultTypescript, getTypescript, withProjectTypescript, TS_NOT_FOUND_REASON } from './ts-capability.mjs'
export { setExecConfig, execConfigEnabled, withExecConfig } from './exec-config.mjs'
