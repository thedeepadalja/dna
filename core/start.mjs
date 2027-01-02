/**
 * dna start — create an identity from an existing codebase.
 *
 * This is the seed path every "No identity found" message points at. It extracts what
 * the codebase already believes (CSS custom properties, a Tailwind-style type scale,
 * the spacing grid) and writes it down as `.dna/identity.yaml` with PER-RULE PROVENANCE
 * — { value, from, at } — because authority flips, and "which side is stale" must be a
 * lookup, not an argument. Values extracted here are stamped `from: code`; when the
 * project carries a provenance seed (config `provenanceSeed`: a JSONL of prior
 * authority decisions), matching entries keep their recorded from/at/reason instead of
 * pretending day-one authority, and the full seed is embedded as `history`.
 *
 * With no config present it also writes a starter ds-lint.config.json (discovered
 * source dirs — never `includePaths: ["."]`, the whole project root) so `dna check`
 * has something to check immediately after.
 *
 * Nothing to extract → says so and writes NOTHING (tri-state: no fabricated identity).
 * An existing identity.yaml is never overwritten without --force (it's a record).
 * No network, no credentials.
 */
import { shownName } from './moved-in.mjs'
import { readProjectText, readRegularText, withReadGuard, escapeName } from './safe-read.mjs'
import fs from 'node:fs'
import path from 'node:path'
import { buildModel, expandGlobs, expandTokenSources, toPx, colorKey, customPropDefinitions, STYLESHEET_RE, sanitizeValueForColorScan, describeDeclarations, themeConfigSkips, themeKeysFailing, themeConfigLine, CONFIG_LOAD_ERROR, THEME_SECTION_NOT_READ, CLASS_PREFIX_NOT_READ, StylesheetTooLargeError } from './model.mjs'
import { readTokenScopes, chooseDefinition, scopeMatches, TOKEN_SCOPES_PREFER, OUTSIDE_DARK_MODE, redefinedRecords, preferSuggestions, tokenScopesHintLines, darkModeVariantText, darkModeReason, darkModeNotReadLine } from './token-scopes.mjs'
import { UNSUPPORTED_TOKEN_NAME, nameKeyed, isCustomPropDecl, wholeVarRefName, varRefNames, stripDeclsInText, STRICT_VAR_REF_SRC } from './custom-props.mjs'
import { isColorForm, isHexColor, normalizeColorFn, hslChannelsAsColor, colorLiteralOccurrences, colorLiteralsHeldBy, isRelativeColorSyntax, RELATIVE_COLOR_REASON, COLOR_UNSAFE_PROPS, stripCssComments } from './color-forms.mjs'
import { dnaStateIssue } from './dna-state.mjs'
import { StateLinkError, loadConfig, parseConfigText, ConfigNotFoundError, ConfigInvalidError, DEFAULT_CONFIG, makeSiteReader, resolveSpacingRule, resolveLedgerPath, ledgerLabel, planLedgerReasonUpdates, ledgerReasonLine, writeErrorDetail } from './lint.mjs'
import { writeFileAtomic } from './atomic-write.mjs'
import { makeDirFor, writeFileSafe } from './safe-write.mjs' // #653
import { reviewCandidates, makeDecisionReader, tallyUsage, ignoreDecision, noteFacts, REVIEW_MARK } from './backlog.mjs'
import { resolverFor, unavailableResolverFor, classifyCssDecl, parseStylesheet, walkStyleDecls, hasInterpolation, lintsAsStylesheet, isSpacingProp, spacingLengths, radiusValues } from './resolvers.mjs'
import { scopeOfEntry, scopedEntries, scopedOnlyHolders, entriesCovering, allowInCommand } from './allow-scope.mjs' // #692, #757
import { declaredInSources } from './declared-values.mjs' // #757
import { parseIdentityText, entryPx, UNREAD_VALUE_NOTE, parseEntryLine, flowSegments, ENTRY_FIELD_NAMES, splitLineComment, humanAnnotation, generatedAnnotation, mergeAnnotation, valuesRenderEquivalent, declaredValuesEquivalent, HUMAN_NOTE_SEP, ADOPTED_NOTE, RELATIVE_ENTRY_NOTE, quoteValue, splitEol, withEol, eolClause, describeUnreadText, quoteForDisplay, jsonForDisplay, escapeInvisible } from './identity.mjs'
import { planAgentInstructions } from './agent-instructions.mjs'
import { planGitignoreEntries } from './gitignore.mjs'
import { insertTopLevelKey } from './config-edit.mjs'
import { parseJsonText } from './json-text.mjs'
import { settleProposals, proposedReport } from './consent.mjs'
import { isGitRepo, hasDnaPreCommitHook } from './hook.mjs'
import { identityHealth, healthSummary } from './health.mjs'
import { unscannedStyles, unscannedSummary } from './unscanned.mjs'
import { includeWalk, SOURCE_RE, THEME_CONFIG_FILE_RE, JSTS_USAGE_RE, VAR_REF_JS_RE } from './start-sources.mjs'
import { scanFiles, scanScope, scopeProblems } from './scope.mjs'
import { execConfigEnabled } from './exec-config.mjs'
import { fontKey, fontEntryName, fontStack, primaryFamily, fontStackProps } from './fonts.mjs'
import { activeTypescript, withProjectTypescript, logTypescriptNote } from './ts-capability.mjs'
import { withParseCache } from './parse-cache.mjs'
import { routeLengthByName } from './token-axes.mjs'
import { readdirSorted } from './path-order.mjs'
import { loadSeed, SeedUnreadableError, seedFor, isGlobRule, seedGovernance, adoptedEntriesOf, handFixesOf, historySeed, provFields, seedPlace } from './seed.mjs'
import { pinnedComparison, pinnedStepSame, pinnedColorSame } from './pinned.mjs'
import { DTCG_SKIP_UNITS, DTCG_FILE_RE, DTCG_SPEC, dtcgNote, dtcgFileKind, DTCG_DISCOVERY_RE, tokenModeLine } from './dtcg.mjs'
import { systemSource } from './system-sources.mjs'
import { themeDeclaredTokens, carriedThemeTokens, themeTokenNote, NOT_RECORDED } from './theme-tokens.mjs' // #663
import { BOUND } from './fact.mjs' // #538
import { currentEngine } from './engine.mjs' // #538
import { collectUsage, writeUsage } from './usage.mjs' // #538
import { learnedSystem, learnedLines, learnedSummary } from './system-declared.mjs' // #539
import { tsThemeLines, tsThemesResult } from './source-ts-theme.mjs' // #570
import { styleVariableLines, styleVariablesResult } from './source-style-vars.mjs' // #599
import { usageWrittenLine, runLint } from './lint.mjs' // #538
import { matchIgnore, matchBlock, parseBlocks } from './lint.mjs' // #692 (E6)
import { OLD_RULE_AXES, NEAR_MISS, UNUSUAL, RAW_VALUE } from './judge.mjs' // #692 (E6)
import { withOutputSink } from './output.mjs' // #674

const today = () => new Date().toISOString().slice(0, 10)

// Nearest-hue + light/dark qualifier naming for a hex colour — extracted so `dna allow
// color` (issue #136) can synthesize the same "green-dark"/"blue-light" style name for
// its optional `--as` fallback that `dna start` already gives observed colours, instead
// of a second, drifting naming scheme. Pure logic, no state — `autoColorName` below
// layers on the taken-name collision handling (`-2`, `-3`, ...) callers need.
const NAMED_COLORS = { '#ffffff': 'white', '#000000': 'black' }
export function hueName(hex) {
  const h = hex.toLowerCase()
  if (NAMED_COLORS[h]) return NAMED_COLORS[h]
  const r = parseInt(h.slice(1, 3), 16) / 255, g = parseInt(h.slice(3, 5), 16) / 255, b = parseInt(h.slice(5, 7), 16) / 255
  const max = Math.max(r, g, b), min = Math.min(r, g, b), l = (max + min) / 2
  const d = max - min
  const s = d === 0 ? 0 : d / (1 - Math.abs(2 * l - 1))
  let base
  if (s < 0.15) base = 'grey'
  else {
    let hh = 0
    if (max === r) hh = ((g - b) / d) % 6
    else if (max === g) hh = (b - r) / d + 2
    else hh = (r - g) / d + 4
    hh = (hh * 60 + 360) % 360
    base = hh < 15 ? 'red' : hh < 40 ? 'orange' : hh < 65 ? 'amber' : hh < 160 ? 'green' : hh < 195 ? 'teal' : hh < 255 ? 'blue' : hh < 275 ? 'indigo' : hh < 305 ? 'violet' : hh < 345 ? 'pink' : 'red'
  }
  const qual = l < 0.35 ? '-dark' : l > 0.65 ? '-light' : ''
  return base + qual
}
// `takenNames` — a Set the caller owns and mutates across calls (same collision-
// avoidance contract the old inline `uniqueName` closure had): this function does NOT
// add its own result to the set, so a caller iterating multiple colours must add each
// returned name itself before the next call, exactly as computeIdentity does below.
export function autoColorName(hex, takenNames = new Set()) {
  return freeName(hueName(hex), takenNames)
}
// `base` itself when free, else the first free `base-2`, `base-3`, ... — the one collision
// rule every auto-named entry uses (#229 palette, #244 type and radius). Same contract as
// `autoColorName`: the caller adds the returned name to `takenNames`.
function freeName(base, takenNames) {
  if (!takenNames.has(base)) return base
  let i = 2
  while (takenNames.has(`${base}-${i}`)) i++
  return `${base}-${i}`
}

// Skip accounting for extraction — issue #107. Same class of gap #105 fixed for
// `dna check`'s scan loop (core/lint.mjs): a file matched by includePaths/tokenSources
// that can't be READ (permission denied, etc.) must not crash the whole command — it
// gets recorded as skipped with a specific reason and extraction continues over the
// rest. Reuses the exact `{ file, reason, detail }` shape #105 established. This
// function only ever records `unreadable`; the stylesheet scans that call it parse what
// it returns with `parseStylesheet` (the checker's parser) and record a file that parser
// rejects as `parse-error` themselves (#234, #238), so extraction now has both of the
// reasons `dna check`'s coverage accounting uses for a file it could not examine.
function safeRead(ROOT, abs, skips) {
  try { return readProjectText(abs) }
  catch (e) {
    skips.push({ file: path.relative(ROOT, abs), reason: 'unreadable', detail: e.message })
    return null
  }
}

// Same `{ count, byReason, files }` / null shape #105's `skippedResult` uses in
// core/lint.mjs — null when nothing was skipped (a clean run reports nothing extra,
// byte-identical to before this fix), otherwise a full accounting of what and why.
// Deduplicated by file: unlike `dna check`'s single scan pass, `dna start`'s extraction
// walks the same directory tree several times for different signals (declared vars,
// observed colours, type scale, ...), so one unreadable file would otherwise be
// recorded — and reported — once per pass. One entry per file keeps the report
// readable without losing any information (same file, same reason every time).
/** Issue #263 — what one skipped entry IS, by reason: a file dna could not read, a declared
 *  token (a custom property) it could not take in, or a value observed in usage it could
 *  not record. A reason not listed here counts as a file. Issue #277 — or one theme key of
 *  a config that was read (`theme-section-not-read`). */
export const SKIP_UNIT_OF_REASON = {
  'unclassified-value': 'token', 'duplicate-type-name': 'token', [UNSUPPORTED_TOKEN_NAME]: 'token',
  'unnamable-observed-color': 'value', [RELATIVE_COLOR_REASON]: 'value',
  'ignored-only-usage': 'value', // #692 (E6) — `IGNORED_ONLY` below
  [THEME_SECTION_NOT_READ]: 'theme section',
  [CLASS_PREFIX_NOT_READ]: 'theme section', // #2: the config's `prefix`, named like a section of it
  // #328 — a W3C design token (DTCG) dna did not record (core/dtcg.mjs); a token file it did
  // not read (`not-dtcg`, `dtcg-resolver-not-read`, `parse-error`, `unreadable`) is a file
  ...DTCG_SKIP_UNITS,
}
const SKIP_UNITS = ['file', 'theme section', 'token', 'value']
/** "1 file(s), 2 token(s) and 5 value(s)" — the units that occur among `entries`
 *  (`{ reason }` each), in that fixed order, each with its own count. */
export function skipUnitsLabel(entries) {
  const n = Object.fromEntries(SKIP_UNITS.map((u) => [u, 0]))
  for (const e of entries) n[Object.hasOwn(SKIP_UNIT_OF_REASON, e.reason) ? SKIP_UNIT_OF_REASON[e.reason] : 'file']++
  const parts = SKIP_UNITS.filter((u) => n[u]).map((u) => `${n[u]} ${u}(s)`)
  return parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : parts[0] ?? ''
}
function skippedResult(skips) {
  if (!skips.length) return null
  const seen = new Map()
  for (const s of skips) if (!seen.has(s.file)) seen.set(s.file, s)
  const deduped = [...seen.values()]
  const byReason = {}
  for (const s of deduped) byReason[s.reason] = (byReason[s.reason] || 0) + 1
  return { count: deduped.length, byReason, files: deduped.map((s) => ({ file: s.file, reason: s.reason, ...ignoredDetail(s), ...(s.group ? { group: s.group, brief: s.brief } : {}) })) }
}

/**
 * Issue #289 — an observed value `dna start` could not name, seen where the project had
 * already decided on it: a `ds-lint-ignore` (line, next-line or block — the ones
 * `dna check` honours) on the site. `s.sites` is every place the literal was seen,
 * `{ file, line, ignored: { via, reason } | null }`. With none covered the entry is what
 * it always was; otherwise the line says which sites are covered and the recorded reason,
 * says so for the bare ones, and the structured entry gains `ignored` (absent otherwise).
 * The value stays listed and counted either way.
 *
 * #298 — a value seen at dozens of sites made the printed line a list of every one. The
 * line `dna start` PRINTS names the first `IGNORED_SITE_CAP` locations of each list, then
 * `and N more`, and `--all` prints every one (with `--force` once an identity exists: a run
 * that writes nothing prints no skip line); `detail` (the `runStart` result, the MCP
 * preview) and `ignored.at` / `ignored.bareAt` always hold them all. The capped text rides
 * under a Symbol, present only when it differs, so no structured output changes.
 */
const IGNORED_SITE_CAP = 5
const CAPPED_DETAIL = Symbol('cappedDetail')
function ignoredDetail(s) {
  const covered = (s.sites ?? []).filter((x) => x.ignored)
  if (!covered.length) return { detail: s.detail }
  const bare = s.sites.filter((x) => !x.ignored)
  const at = (x) => `${x.file}:${x.line}`
  const byReason = new Map()
  for (const x of covered) byReason.set(x.ignored.reason, [...(byReason.get(x.ignored.reason) ?? []), x])
  const text = (cap) => {
    let cut = false
    // a value written twice in one declaration is two sites on one line: each location once, with its count
    const where = (xs) => {
      const locs = [...xs.reduce((m, x) => m.set(at(x), (m.get(at(x)) || 0) + 1), new Map())].map(([l, n]) => (n > 1 ? `${l} (×${n})` : l))
      if (locs.length <= cap) return locs.join(', ')
      cut = true
      return `${locs.slice(0, cap).join(', ')} and ${locs.length - cap} more`
    }
    const ignoredAt = [...byReason].map(([r, xs]) => `${where(xs)}: ${r ? JSON.stringify(r) : '(no reason recorded)'}`).join('; ')
    const head = 'observed in usage but dna cannot derive a colour name from it (no conversion to hex — see README "Colour forms")'
    const body = bare.length
      ? `${head}; ${covered.length} of ${s.sites.length} sites ${covered.length === 1 ? 'carries' : 'carry'} a ds-lint-ignore (ignored at ${ignoredAt}) and ${bare.length} ${bare.length === 1 ? 'is' : 'are'} bare (${where(bare)}) — ${s.adopt}`
      : `${head}; ${covered.length === 1 ? 'its one site carries' : `all ${covered.length} sites carry`} a ds-lint-ignore (ignored at ${ignoredAt}) — nothing to adopt`
    return cut ? `${body} (\`dna start --force --all\` prints every location)` : body
  }
  const detail = text(Infinity), capped = text(IGNORED_SITE_CAP)
  return {
    detail,
    ...(capped !== detail ? { [CAPPED_DETAIL]: capped } : {}),
    ignored: {
      sites: s.sites.length, covered: covered.length, bare: bare.length,
      at: covered.map((x) => ({ file: x.file, line: x.line, via: x.ignored.via, reason: x.ignored.reason })),
      ...(bare.length ? { bareAt: bare.map((x) => ({ file: x.file, line: x.line })) } : {}),
    },
  }
}

// Issue #330 — a file counts as source for choosing directories when a resolver covers its
// type, available or not (`unavailableResolverFor`: a JS/TS file while typescript cannot be
// used). Whether a folder holds TypeScript needs no TypeScript, and a starter config chosen
// without it would leave a folder holding only TypeScript out for good (an existing config
// is not rewritten).
const coveredType = (rel, cfg) => !!(resolverFor(rel, cfg) || unavailableResolverFor(rel))
// #385 — the top-level directories in project path order (core/path-order.mjs): they become
// the starter config's `includePaths`, whose order is the order `dna check` reads and prints in
function discoverDirs(ROOT, cfgForResolve) {
  const dirs = []
  for (const e of readdirSorted(ROOT)) {
    if (!e.isDirectory() || e.name.startsWith('.') || e.name === 'node_modules' || e.name === 'dist' || e.name === 'build') continue
    let hits = 0
    const walk = (d, depth, max) => {
      if (depth > max || hits) return
      let entries
      // #5: a folder below the usual depth that cannot be read is as if not looked at
      try { entries = fs.readdirSync(d, { withFileTypes: true }) } catch (err) { if (depth > 3) return; throw err }
      // #5: a workspace package (`apps/web/package.json`) may keep its first source deeper
      // (a feature folder in its source folder); no other folder is searched further, so installed code (`venv/`, `vendor/`) is not
      if (depth === 1 && entries.some((f) => f.name === 'package.json')) max = 6
      for (const f of entries) {
        const fp = path.join(d, f.name)
        // #5: `dna check` never reads `node_modules`, so a folder with nothing else in it holds no source
        if (f.isDirectory()) { if (f.name !== 'node_modules') walk(fp, depth + 1, max) }
        else if (coveredType(path.relative(ROOT, fp), cfgForResolve)) { hits++; return }
      }
    }
    walk(path.join(ROOT, e.name), 0, 3)
    if (hits) dirs.push(e.name)
  }
  return dirs
}

// Best-guess `inventory.dirs` for the starter config — reuses discoverDirs' resolvable-
// source signal (a directory counts only if it actually contains a file the registered
// resolvers can parse) but narrows further to the common component-directory naming
// convention ("components"/"component", singular or plural, anywhere under an already-
// discovered top-level dir — covers both a top-level components dir and one nested a
// level or more deep. This is deliberately conservative: a directory that merely holds
// resolvable source (what `includePaths` needs) is not the same claim as "this holds
// components" (what `inventory`/`similar` need) — naming is the one signal available
// from source alone without guessing, per the issue's tri-state law. No match anywhere
// → no fabricated guess, same honest no-op as every other missing-signal case here.
const COMPONENT_DIR_NAME = /^components?$/i
function discoverComponentDirs(ROOT, dirs, cfgForResolve) {
  const hasResolvableFile = (abs) => {
    let found = false
    const walk = (d, depth) => {
      if (found || depth > 3) return
      for (const f of fs.readdirSync(d, { withFileTypes: true })) {
        const fp = path.join(d, f.name)
        if (f.isDirectory()) walk(fp, depth + 1)
        else if (coveredType(path.relative(ROOT, fp), cfgForResolve)) { found = true; return }
      }
    }
    walk(abs, 0)
    return found
  }
  const matches = []
  const search = (abs, rel, depth) => {
    if (depth > 4) return
    for (const e of fs.readdirSync(abs, { withFileTypes: true })) {
      if (!e.isDirectory() || e.name.startsWith('.') || e.name === 'node_modules' || e.name === 'dist' || e.name === 'build') continue
      const childAbs = path.join(abs, e.name)
      const childRel = path.join(rel, e.name)
      if (COMPONENT_DIR_NAME.test(e.name)) {
        if (hasResolvableFile(childAbs)) matches.push(childRel)
        continue // matched — don't also collect nested components/ dirs under it
      }
      search(childAbs, childRel, depth + 1)
    }
  }
  for (const d of dirs) {
    // the top-level discovered dir itself may already be the components dir (e.g. a
    // project with a top-level `components/`) — not just a container to search inside.
    if (COMPONENT_DIR_NAME.test(d)) {
      if (hasResolvableFile(path.join(ROOT, d))) matches.push(d)
      continue
    }
    search(path.join(ROOT, d), d, 0)
  }
  return [...new Set(matches)].sort()
}

// Issue #111 (fabrication class, bug 1) — this used to be a hand-rolled regex
// (`/(?<![\w-])--([a-z][\w-]*)\s*:\s*([^;]+);/g`) whose value group (`[^;]+`) required a
// terminating `;`. CSS allows omitting the semicolon on the LAST declaration in a block —
// routine in build output, Tailwind's compiled layer, and any minifier/formatter that
// drops trailing semicolons. When that happened, the regex read straight past the closing
// `}` into whatever text followed, all the way to the next real `;` anywhere later in the
// file — e.g. `:root{--brand:#2E7D32}\n.a{color:#2E7D32;padding:16px}` extracted
// `brand: "#2E7D32}\n.a{color:#2E7D32"`, a corrupted string silently written to
// identity.yaml as the canonical token value. Real CSS parsing (postcss — already a
// direct dependency, already used for the equivalent job in core/reader-stylesheet.mjs's
// `readStylesheet`) tracks block boundaries properly and has no such failure mode: a
// declaration with no trailing semicolon on the last rule in a block still resolves to
// exactly the text between `:` and the block's closing `}`, nothing more.
// Issue #200 (item 2) — `parseFailedNames` is every custom-property NAME that appears
// (by the same name-shape `model.mjs`'s `varDefs` scan uses) in a file whose
// postcss parse threw. When a whole file fails to parse, `values` correctly has no
// entry for any of its custom properties (nothing was actually parsed). Since #238
// `model.varDefs` reads parsed declarations too, so such a name only stays a palette
// candidate when ANOTHER, parseable token source also declares it — and the
// palette-assembly fallback below (`varValues[n] ?? "var(--" + n + ")"`) exists to give
// an OUT-OF-SCOPE reference (declared in a file genuinely outside tokenSources, or in
// JS/TS) the benefit of the doubt as "still a var() reference, can't prove otherwise".
// That fallback must never apply to a name whose OWN declaration was inside a file this
// function already gave up on — a self-referential `var(--bad)` placeholder for a
// property whose real value is simply unknown due to a parse failure is exactly the
// fabrication class design law test 2 / CLAUDE.md's "information must never be
// invented" forbids: the declaration stays in the `parse-error` skip bucket and gets NO
// palette entry, full stop.
// Issue #234 — every stylesheet type `model.mjs`'s `varDefs` scan reads (STYLESHEET_RE,
// the set `dna check` lints), not `.css` alone: a custom property declared in a `.scss`
// token source used to be a `varDefs` name with no value here, so its palette entry fell
// back to a self-referential `var(--name)`. Only CSS custom properties count — an SCSS
// `$var: value` is a declaration whose prop starts with `$` and a LESS `@var: value` is an
// at-rule, so neither ever matches the `--name` test below: preprocessor variables are
// not declared palette tokens (a separate decision, not taken here).
// Issue #237 — `interpolated` is every custom property whose value carries SCSS `#{}` /
// LESS `@{}` interpolation (`--brand: #{$brand}`). The name is really declared, but the
// value is only known once the preprocessor runs, so it never enters `values`: the
// colour-form test accepts the SHAPE `rgb(#{$r}, 0, 0)`, and recording it would put a
// guessed colour in the palette. The palette filter below reports each one as a named
// `unclassified-value` skip instead.
// Issue #262 — a custom property is read when `customPropName` (core/custom-props.mjs)
// accepts its name: the rule `model.mjs`'s `varDefs` scan uses, so a name can no longer be
// a `varDefs` name with no value here (`--9lives` was, and reached the identity as a
// self-referential `var(--9lives)`) or a value here with no `varDefs` name (`--fontSize`,
// `--my_token`: read, then never listed). A `--…` property the rule does not accept is
// reported from the model's own walk of these files (`model.unsupportedCustomProps`).
// `definitions` is EVERY definition of each name, in source order — `values` still holds
// the last one, as it always did — so a name defined again under another selector or
// at-rule with a different value can be reported instead of silently losing all but one.
// Issue #288 — `prefer` is the config's `tokenScopes.prefer` (core/token-scopes.mjs),
// empty when the key is not set. `chosen` is, for every name, the definition that is
// read and why (`chooseDefinition`): the last declared, as above, unless a preferred
// scope declares the name — then `values` / `interpolated` hold that definition instead.
// Every axis reads `values`, so this is the only place the knob acts.
// Issue #358 — `dark` is the project's declared dark-mode variant (`model.darkVariant`):
// where no preferred scope decides, the last definition OUTSIDE it is read (ADR-0004).
function cssVarValues(ROOT, tokenSources, skips, prefer = [], dark = null) {
  const values = nameKeyed() // #263: keyed by token name — `--__proto__` / `--constructor` are names
  const parseFailedNames = new Set()
  const interpolated = new Map() // name → raw value
  const definitions = new Map()  // name → [{ value, context, file, line, interpolated }]
  // #520 — read through the CSS custom properties system source (core/source-css-props.mjs): the
  // token-source stylesheets, one read and one parse each, in order; a file it could not read or
  // parse is a named skip, and a parse failure's declared-looking names are kept apart
  const css = systemSource('css-custom-properties').load(ROOT, { files: expandGlobs(tokenSources, ROOT) })
  for (const n of css.notes) {
    if (n.reason === 'unreadable') skips.push({ file: n.file, reason: 'unreadable', detail: n.detail })
    else if (n.reason === 'parse-error') {
      skips.push({ file: n.file, reason: 'parse-error', detail: n.detail })
      for (const name of n.names) parseFailedNames.add(name)
    }
  }
  for (const { name, ...def } of css.declared) {
    if (!definitions.has(name)) definitions.set(name, [])
    definitions.get(name).push(def)
    if (def.interpolated) { interpolated.set(name, def.value); delete values[name]; continue }
    interpolated.delete(name)
    values[name] = def.value
  }
  const chosen = new Map() // name → { def, reason, entry? }
  for (const [name, defs] of definitions) {
    const pick = chooseDefinition(defs, prefer, dark)
    chosen.set(name, pick)
    if (pick.def === defs[defs.length - 1]) continue // the walk above left exactly this
    if (pick.def.interpolated) { interpolated.set(name, pick.def.value); delete values[name] } else { interpolated.delete(name); values[name] = pick.def.value }
  }
  return { values, parseFailedNames, interpolated, definitions, chosen }
}

// Issue #111, bug 1 — a value entering `palette` must be a real, recognized color form,
// not whatever a (now-fixed) regex or a malformed declaration happened to produce.
// Issue #175 — the recognized forms now live in ONE place, `core/color-forms.mjs`
// (`isColorForm`: hex, rgb/rgba, hsl/hsla, hwb, oklch, oklab, lch, lab, color), shared
// with `allow.mjs`, the style dialects (`css-values.mjs`, `dialect-tailwind.mjs`) and `resolve.mjs` so the extractor and the checker
// can never disagree about what a colour is. `var(--x)` references are added here, and
// only here, because they are how a semantic token legitimately resolves through another
// token rather than holding a literal itself (see `inferTiers` below). Anything else is
// not a color — most commonly a non-color custom property (`--radius: 8px`, `--gap:
// 1rem`) that happens to share the `--name: value` shape but was never a palette entry;
// treated as a parse failure for palette purposes, not silently coerced into looking
// like a token. Half-parseable forms — `color-mix(...)`, relative syntax
// (`oklch(from …)`), `light-dark(...)`, an unterminated `oklch(` — are rejected here by
// construction (see color-forms.mjs's no-nested-parens note) and stay in the skip bucket.
function isValidColorValue(v) {
  const s = String(v).trim()
  return isColorForm(s) || wholeVarRefName(stripCssComments(s, { remove: true })) != null
}

// Issue #151 — the shadcn/Tailwind token convention: a custom property holds BARE HSL
// channels (`--primary: 142 71% 29%`, optionally `142 71% 29% / 0.5`) that are only a
// colour once composed as `hsl(var(--primary))`. `isValidColorValue` correctly rejects
// the bare channels on their own — three numbers are NOT self-evidently a colour, and the
// zero-false-positive / "extract, don't impose" laws (MAINTAINERS §1, the design law's
// inverse) forbid fabricating a colour from a number triple. `HSL_CHANNELS_RE` only
// SHAPES a candidate; recognition is gated on real corroboration (see
// `scanHslVarCorroboration`), never on the shape alone. The `%` on both S and L is load-
// bearing precision: a non-colour triple like `--x: 1 2 3` has no percent signs and can
// never match, so it stays `unclassified-value` even before the corroboration gate.
// (`HSL_CHANNELS_RE` and `hslChannelsAsColor` live in core/color-forms.mjs since #362, so
// the pinned-value comparison `dna check` makes reads them without importing this module;
// re-exported here for the callers that always found them here.)
export { hslChannelsAsColor }
// The corroboration signal: a custom property NAME actually composed as a colour via
// `hsl(var(--name))` / `hsla(var(--name))` somewhere in real scanned source. It confirms a
// real, LIVE composition — it decides only WHETHER the codebase treats `--name`'s channels
// as a colour, never invents a value. A bare-channel custom property whose name never
// appears inside a live `hsl(var())` is left exactly as it was (→ `unclassified-value`),
// never fabricated into a colour. Crucially the scan reads STRUCTURE, not raw text: CSS is
// parsed (postcss) and only declaration values are considered, JS/TS has comments stripped
// first (strings kept). A `hsl(var())` sitting in a COMMENT is dead code and must not
// corroborate (issue #151 revision) — see `scanHslVarCorroboration`.
const HSL_VAR_USAGE_RE = new RegExp(String.raw`hsla?\(\s*${STRICT_VAR_REF_SRC}`, 'gi') // the shared name rule (#262), the one var() rule (#443)
// Strip JS/TS comments (both `//` line and `/* */` block) while preserving string and
// template literals verbatim — a stateful char-scan, NOT a regex, because only a running
// state can tell a `//` inside a string ("http://…") from a real line comment, and can
// tell a `/*` that opens a comment from one sitting inside a string. This is the JS-side
// half of the comment-exclusion fix (issue #151 revision): a commented-out
// `hsl(var(--x))` is dead code and must NOT corroborate, but a Tailwind config's
// `primary: "hsl(var(--primary))"` is a live STRING composition and MUST still be seen —
// so strings are copied through untouched, only comment bodies are dropped. Contents of a
// template-literal `${…}` interpolation are kept verbatim (treated as string body): a
// composition there is still real, and comments-inside-interpolations are a contrived
// enough edge that erring toward keeping a real reference over dropping a hidden comment
// is the safer default for a corroboration signal.
function stripJsComments(src) {
  let out = ''
  for (let i = 0, n = src.length; i < n;) {
    const c = src[i], d = src[i + 1]
    if (c === '"' || c === "'" || c === '`') { // string / template — copy verbatim, honour escapes
      out += c; i++
      while (i < n) {
        if (src[i] === '\\') { out += src[i] + (src[i + 1] ?? ''); i += 2; continue }
        out += src[i]
        if (src[i] === c) { i++; break }
        i++
      }
      continue
    }
    if (c === '/' && d === '/') { i += 2; while (i < n && src[i] !== '\n') i++; continue } // line comment
    if (c === '/' && d === '*') { i += 2; while (i < n && !(src[i] === '*' && src[i + 1] === '/')) i++; i += 2; continue } // block comment
    out += c; i++
  }
  return out
}
export function scanHslVarCorroboration(ROOT, cfg, skips) {
  const names = new Set()
  // A commented-out `hsl(var(--x))` is dead code, not a real composition — it must never
  // corroborate a bare-channel custom property into a colour (issue #151 revision; the
  // same regex-over-raw-text-picks-up-comments fabrication class as #111/#113/#117). The
  // design law this package cites — "structured source is read through its parser; regex is
  // for values already extracted, never for locating them" — is honoured here: CSS-family
  // source is parsed with postcss and only real declaration VALUES are scanned (a
  // commented-out declaration is a `Comment` node, structurally absent from `walkDecls`),
  // and JS/TS source has its comments stripped (strings preserved) before the value regex.
  const scanText = (txt, file) => {
    let scannable = txt
    if (STYLESHEET_RE.test(file)) {
      try {
        const root = parseStylesheet(file, txt)
        let vals = ''
        walkStyleDecls(file, root, (d) => { vals += d.value + '\n' }) // decl values only — comments excluded structurally
        scannable = vals
      } catch (e) {
        // #279 — a stylesheet too large to parse is not scanned at all (the other scans of
        // this run name it); the text fallback would hold the whole file several times over.
        if (e instanceof StylesheetTooLargeError) return
        scannable = stripJsComments(txt) // postcss choked (exotic SCSS) → fall back to the comment-stripper (handles `//` + `/* */`)
      }
    } else {
      scannable = stripJsComments(txt) // js/ts/tsx + tailwind config — drop comments, keep strings
    }
    for (const m of scannable.matchAll(HSL_VAR_USAGE_RE)) names.add(m[1])
  }
  // token-source files (where `--x` is declared; a project may also compose it right there,
  // e.g. shadcn's globals.css @layer utilities) — plus the tailwind config, which commonly
  // wires `colors.primary: "hsl(var(--primary))"`.
  for (const f of expandGlobs(cfg.tokenSources || [], ROOT)) {
    if (!(SOURCE_RE.test(f) || THEME_CONFIG_FILE_RE.test(f))) continue
    const txt = safeRead(ROOT, f, skips)
    if (txt != null) scanText(txt, f)
  }
  // component/source files under includePaths — where `hsl(var(--primary))` is most often
  // actually composed (a CSS rule, a styled component, an inline style).
  for (const fp of includeWalk(ROOT, cfg, true)) {
    if (!SOURCE_RE.test(fp)) continue
    const txt = safeRead(ROOT, fp, skips)
    if (txt != null) scanText(txt, fp)
  }
  return names
}

// Issue #124 — a CSS custom property whose value correctly fails `isValidColorValue`
// (it's genuinely not a color) still deserves a correctly-typed home if it's a real,
// well-formed LENGTH: a spacing/radius scale declared as plain CSS custom properties
// (`--scale00: 0px`, `--gap: 1rem`) rather than a Tailwind theme.spacing config. Reuses
// `model.mjs`'s `toPx()` — the SAME px/rem/pt/unitless parsing this package already
// uses for Tailwind arbitrary-value classes (see dialect-tailwind.mjs) and the font-size regex
// extraction below — rather than inventing a second length grammar. `toPx()` returns
// `null` for anything it can't parse (a keyword, a font-family string, `calc()`, etc.),
// which is exactly the "not a length either" signal this needs; no separate validity
// check beyond that null check.
function isValidLengthValue(v) {
  return toPx(v) != null
}

// Issue #140 — resolves a `var(--x)` reference chain to its TERMINAL value, so palette
// candidacy can be decided by what a value actually IS, not by reference SYNTAX alone.
// Before this, `isValidColorValue` accepted ANY `var(--x)` form unconditionally
// (VAR_REF_RE), so a genuinely length-valued semantic alias (e.g.
// `--font-size-body-md: var(--scale400)` resolving to `16px`) was classified as a color
// purely because it happened to be written as a var() reference. This walks the SAME
// resolution graph `inferTiers`'s own `resolve()` (below) uses for the `resolves:`
// annotation — a separate, differently-anchored implementation (this one only resolves
// when the ENTIRE value is a bare `var(--x)`/`var(--x, fallback)` reference, matching
// `VAR_REF_RE`'s existing anchoring exactly) so this fix cannot perturb `inferTiers`'s
// already-tested tier inference. If the chain hits a name not present in `varValues` (an
// external/out-of-scope token) or a cycle, the last-seen `var(...)` string is returned
// unresolved — callers then see it still matches `VAR_REF_RE`/`isValidColorValue`, which
// preserves the original permissive "can't prove it's not a color" fallback for
// aliases this package never observed the far end of, rather than guessing it's
// something else.
function resolveAlias(value, varValues, seen = new Set()) {
  const s = String(value).trim()
  const name = wholeVarRefName(stripCssComments(s, { remove: true }))
  if (name == null) return s
  if (seen.has(name)) return s // cycle guard — return the unresolved reference as-is
  seen.add(name)
  const next = varValues[name]
  if (next == null) return s // reference target not defined in scanned tokenSources
  return resolveAlias(next, varValues, seen)
}

// Issue #140 — once a candidate's resolved value is confirmed to be a real LENGTH (not a
// color, per `resolveAlias` + `isValidColorValue` above), route it to the correct scale
// section by the token's NAME/role — never by guessing from the value alone. A length
// whose name matches none of these known prefixes intentionally falls through to the
// existing `declaredScale` fallback (issue #124) rather than being routed into a scale
// it might not belong to.
// Issue #328 — the rule (`routeLengthByName`) lives in core/token-axes.mjs, unchanged, so a
// DTCG `dimension` token (core/dtcg.mjs) is routed by exactly the same names.

// Issue #113 — sibling of the #111 fabrication fix, for the OBSERVED (usage) side
// instead of the declared-token side. Properties that never hold a color but can
// legitimately contain hex-shaped text: `content` (arbitrary quoted string),
// `font-family` (a family name could theoretically start with a hex-looking word),
// `grid-template-areas`/`quotes`/`counter-reset` (quoted/keyword values), `will-change`/
// `transition-property`/`animation-name` (identifiers, never colors). A deny-list, not
// an allow-list, because custom properties and shorthands are open-ended — an allow-list
// would silently miss real color usage on every property it didn't enumerate.
// Issue #247 — `COLOR_UNSAFE_PROPS` now lives in color-forms.mjs, because `dna check`
// applies the same exemption: both tools read colour literals from every other property.
// JS/TS extraction pass — issue #115. Formerly `tailwindFamilyCounts`, which walked
// JS/TS/JSX/TSX source via the registered jsts resolver but discarded everything from the
// returned IR except `kind === 'color' && family`, silently dropping colors without a
// Tailwind family, spacing values, and font-size values the resolver already extracted.
// The CSS extraction path above already captures declared tokens, observed colors, AND a
// type scale; this closes that same completeness gap on the JS/TS side, for
// informational/review purposes only — see computeIdentity for exactly how each kind is
// routed (colors-without-family into the same `observed` map/`isValidColorValue` gate the
// CSS path uses; spacing/fontSize into new review-annotated candidate lists).
//
// This does NOT change what `dna check` flags. Every item here is read from a `className`
// attribute via `classifyClass` (resolvers.mjs), which always sets `origin: 'class'` —
// never `origin: 'decl'`. `rules.mjs`'s leniency checks (off-grid-spacing, arbitrary-
// values, prefer-token) are all gated on `d.origin === 'decl'`, by design (its own comment:
// "a Tailwind class literal (p-[14px]) is ALWAYS a violation"), so extracting a
// class-literal value into identity.yaml here changes nothing about whether `dna check`
// still flags the class-literal usage it came from. Verified directly against rules.mjs
// and readers.mjs before writing this, not merely cited from the issue.
//
// Reuses `classifyClass` via the registered jsts resolver, exactly the path `dna check`
// already uses, so extraction and checking never disagree about what counts as a
// Tailwind literal — the same discipline that keeps the CSS palette/observed-hex
// extractors in agreement (see the module comment above `observed`).
// Issue #359 — `see(key, file, src, item)` is told of every usage at the moment it is counted,
// so the review rule's "every usage is decided" is asked of exactly the usages the `seen N×`
// notes count (core/backlog.mjs `tallyUsage`).
function jsTsExtractedItems(ROOT, cfg, model, skips, siteOf, see = () => {}) {
  const familyCounts = new Map()
  const colorItems = []
  const colorSites = new Map() // #289 — non-hex colour item → its site (where, and whether an ignore covers it)
  const spacingCounts = new Map()
  const fontSizeCounts = new Map()
  // Issue #218 — a BUILT-IN Tailwind size utility (`text-sm`, `md:text-lg`, …) carries a
  // px that came out of dialect-tailwind.mjs's `TW_BUILTIN_TEXT_PX` table — Tailwind's published
  // default, not a number this project ever wrote down. Counting it as an observed
  // font-size put 14px into `scales.fontSizeObserved` for a codebase that only ever typed
  // `text-sm`, which is the "never invent" law in the same shape #130 found in a rule: the
  // tool's own lookup table presented back as the project's design decision. Worse, the
  // fabricated entry is not inert — `model.fontSizeObserved` feeds `prefer-token-class`
  // (rules.mjs), so `text-[14px]` was downgraded with "use your 14px type-scale step",
  // naming a step that exists nowhere in the project.
  //
  // Kept in its OWN map rather than filtered away: a candidate the extractor saw must
  // still reach the human (CLAUDE.md test 3). It is reported by name in `dna start`'s
  // output and — when the identity declares a type scale — governed by the rule that
  // exists for exactly this form, `builtin-type-size` (#164). What it must not do is
  // enter the artifact as a project-observed value.
  const builtinFontSizeCounts = new Map()
  // radius (issue #135) — same "genuinely new JS/TS-side aggregation" treatment
  // spacing/fontSize got in #115: `rounded-[Npx]`/`rounded-[N%]` arbitrary classes,
  // split px vs percent (see dialect-tailwind.mjs's `radiusPct` field — `toPx` has no `%`
  // support, so a percent radius carries no `px`).
  const radiusCounts = new Map()
  const radiusPctCounts = new Map()
  // font usages (issue #284) — `fontFamily` items, which the resolver emits because the
  // caller's model asks for them (`readFonts`). Left out for a file `dna check` does not
  // lint (a JS/TS token source: a theme config is all definitions), so the two agree.
  const fontItems = []
  const relativeItems = [] // #275 — relative colours in usage, for `routeRelativeColor` in computeIdentity
  for (const fp of includeWalk(ROOT, cfg)) {
    const rel = path.relative(ROOT, fp)
    if (!JSTS_USAGE_RE.test(fp)) continue // this path only covers JS/TS/JSX/TSX; CSS stays on the existing extractor above
    const resolver = resolverFor(rel, cfg)
    // Issue #330 — a matched JS/TS file that is not read is NAMED (design-law test 5), with
    // the reasons `dna check`'s coverage pass gives the same file: `resolver-unavailable`
    // (typescript cannot be used — the reason says why and what to install) or
    // `no-resolver`; a file whose resolver throws is a `parse-error`.
    if (!resolver) {
      const u = unavailableResolverFor(rel)
      skips.push({ file: rel, reason: u ? 'resolver-unavailable' : 'no-resolver', detail: u ? u.reason : `no resolver for ${path.extname(rel) || '(no ext)'}` })
      continue
    }
    const src = safeRead(ROOT, fp, skips)
    if (src == null) continue // recorded as 'unreadable' above — don't abort extraction
    let items
    try { items = resolver.resolve(fp, src, model) }
    catch (e) { // unparsable file — named, and extraction goes on
      const msg = String(e?.message ?? e)
      skips.push({ file: rel, reason: 'parse-error', detail: msg.startsWith(`${fp}: `) ? rel + msg.slice(fp.length) : msg })
      continue
    }
    for (const it of items) {
      if (it.kind === 'fontFamily') { if (!model.tokenSourceFiles.has(rel)) { fontItems.push({ ...it, file: rel }); seeFontUsage(see, model, rel, src, it) } continue }
      if (it.computed === RELATIVE_COLOR_REASON) { relativeItems.push({ ...it, file: rel }); continue }
      // unchanged from the original tailwindFamilyCounts behavior (regression-checked).
      if (it.kind === 'color' && it.family) { familyCounts.set(it.family, (familyCounts.get(it.family) || 0) + 1); see(`families:${it.family}`, rel, src, it); continue }
      // color literal with no Tailwind family (arbitrary hex/rgb/hsl, e.g. bg-[#0F172A])
      // — routed by the caller into the same `observed` map/gate the CSS path uses.
      if (it.kind === 'color' && !it.family && it.hex) { colorItems.push(it); if (!isHexColor(it.hex)) colorSites.set(it, siteOf(rel, src, it)); else see(`palette:${colorKey(it.hex)}`, rel, src, it); continue }
      // spacing/fontSize — only non-token values (a token match is already covered by
      // model.fontTokens/the existing `type` scale elsewhere); these are genuinely new
      // review candidates (arbitrary-bracket AND plain numeric-scale utilities, e.g.
      // text-[15px], p-2.5, gap-[10px]) with no existing JS/TS-side aggregation.
      // Issue #281 — observed by MAGNITUDE, and never zero, in every file type (the
      // stylesheet scan in computeIdentity applies the same rule): `-mt-[10px]` and
      // `inset: '147px -149px'` are usage of the 10 and 149 steps, not steps of
      // their own, and `0` is no step. No negative or zero step is ever written.
      if (it.kind === 'spacing' && !it.isToken && it.px != null) { if (it.px !== 0) { spacingCounts.set(Math.abs(it.px), (spacingCounts.get(Math.abs(it.px)) || 0) + 1); see(`spacing:${Math.abs(it.px)}`, rel, src, it) } continue }
      // Issue #218 — the built-in branch first: an `isBuiltin` item is neither an
      // arbitrary-bracket nor a plain-numeric usage (the two forms this section's own
      // key line names), so it is tallied separately and never as project-observed.
      if (it.kind === 'fontSize' && it.isBuiltin && it.px != null) {
        const e = builtinFontSizeCounts.get(it.px) || { count: 0, names: new Set() }
        e.count++; if (it.builtinName) e.names.add(it.builtinName)
        builtinFontSizeCounts.set(it.px, e); continue
      }
      // Issue #538 (left from #537) — learned engine: a size the system DECLARES by the class's name
      // (an `@theme` `--text-sm: 13px` of the project) is a declared step, not an observed one; its
      // uses are usage counts (`.dna/usage.json`), never a `fontSizeObserved` candidate. Only the
      // learned model declares by name (`declaredValues`), so the old engine never takes this.
      if (it.kind === 'fontSize' && !it.isToken && it.px != null && it[BOUND]?.declared) continue
      if (it.kind === 'fontSize' && !it.isToken && it.px != null) { fontSizeCounts.set(it.px, (fontSizeCounts.get(it.px) || 0) + 1); see(`type:${it.px}`, rel, src, it); continue }
      if (it.kind === 'radius' && it.px != null) { radiusCounts.set(it.px, (radiusCounts.get(it.px) || 0) + 1); see(`radius:${it.px}`, rel, src, it); continue }
      if (it.kind === 'radius' && it.px == null && it.radiusPct != null) { radiusPctCounts.set(it.radiusPct, (radiusPctCounts.get(it.radiusPct) || 0) + 1); continue }
    }
  }
  return { familyCounts, colorItems, colorSites, spacingCounts, fontSizeCounts, builtinFontSizeCounts, radiusCounts, radiusPctCounts, fontItems, relativeItems }
}

// Issue #359 — a font usage, counted where `dna start` counts it (`seeFont`): an item that
// does not declare its family, whose stack reaches a primary family.
function seeFontUsage(see, model, rel, src, it) {
  if (it.declared) return
  const p = primaryFamily(it.stack, model.fontProps)
  if (p?.family != null) see(`fonts:${fontKey(p.family)}`, rel, src, it)
}

// Backfill `inventory.dirs` into an EXISTING ds-lint.config.json that's missing the key
// entirely — issue #60 only wired discoverComponentDirs() into the bare-project (no
// config at all) starter-config path; a project that already has a config file but never
// had inventory.dirs (predates it, or was hand-authored without it) never got this, even
// on `dna start --force`, since the whole `if (!cfg)` branch that computes it is skipped
// once a config exists. Reads the RAW file (not the DEFAULT_CONFIG-merged `cfg` object)
// so "key absent" vs "key present but falsy" is checked against what the user actually
// wrote, not a merge artifact — DEFAULT_CONFIG has no `inventory` key today, but relying
// on that invariant would be fragile. An `inventory` key already present — even
// `{ dirs: [] }` — is left completely untouched: that could be a deliberate "not
// configured yet" state, distinct from the key never having existed. No JSON config file
// on disk (e.g. identity-only projects, where loadConfig() still returns a truthy merged
// config) → nothing to backfill into, same honest no-op as the bare-project "no plausible
// dir" case below.
function computeInventoryDirsBackfill(ROOT, configPath) {
  const configFilePath = path.resolve(ROOT, configPath || 'ds-lint.config.json')
  if (!fs.existsSync(configFilePath)) return null
  let rawText
  try { rawText = readRegularText(configFilePath) } catch { return null } // #613: a FIFO hung `start --dry-run` here
  // #356 — a config that is not valid JSON is a named failure (`runStart` prints it), not
  // a silent "nothing to backfill"
  const rawConfig = parseConfigText(rawText, configPath || 'ds-lint.config.json')
  if (rawConfig.inventory && Object.prototype.hasOwnProperty.call(rawConfig.inventory, 'dirs')) return null
  const cfgForResolve = { ...structuredClone(DEFAULT_CONFIG), ...rawConfig }
  // #299 — an entry may name a file: only a directory can hold a components directory.
  // #301 — the entries as the scope reads them (`lib/`, `./lib` and `lib` are one; none outside the project)
  const includePaths = scanScope(cfgForResolve, ROOT).include.filter((d) => fs.statSync(path.join(ROOT, d), { throwIfNoEntry: false })?.isDirectory())
  if (!includePaths.length) return null
  const componentDirs = discoverComponentDirs(ROOT, includePaths, cfgForResolve)
  // #331 — looked and found nothing: said by `runStart` (`inventoryDirsNotFoundLine`), never silent
  if (!componentDirs.length) return { notFound: { searched: includePaths, configFile: path.relative(ROOT, configFilePath) } }
  return {
    configFilePath,
    updatedConfig: { ...rawConfig, inventory: { ...(rawConfig.inventory || {}), dirs: componentDirs } },
    // #329 — the file as read, and as it would be with only the key added (its own
    // formatting kept; `null` when that cannot be done — the snippet is printed instead)
    rawText,
    updatedText: insertTopLevelKey(rawText, 'inventory', { dirs: componentDirs }),
  }
}

// Issue #362 — the seed's reader and its rule lookup live in core/seed.mjs (`loadSeed`,
// `seedFor`, and `seedGovernance`: is an entry still the seed's, or a hand fix), shared
// with `dna check` and `dna doctor`. Re-exported below for the callers that always found
// them here.

// #276 — the one quoting rule, shared with core/allow.mjs and read back by `unquoteValue`
const yq = quoteValue
// `matched`, when passed, is a Set that every seed entry hit by an actual identity
// lookup gets added to — issue #159's live-rule tracking. Reporting only: does not
// change which entry `seedFor` picks.
//
// `prior` (issue #201) is the carry-forward context built from the identity file this
// run is about to overwrite — `{ entries, annotations, reasonConflicts }`, see
// `priorContext` in computeIdentity. It changes NOTHING about which value is rendered
// (the value is always re-derived from the fresh scan) and nothing about which seed
// entry wins. It governs exactly two fields:
//
//   `at` — STABILITY. `at` records when this value was set, so re-stamping it with
//     today's date on every extraction was a lie: the value had not changed. It also
//     made `--force` idempotent only within one calendar day — on any later day an
//     unchanged project reported every entry as "provenance changed", burying the real
//     removals and value changes in date noise (the reported symptom: 65 of 67 diff
//     lines were `at: X → at: Y` alone). So: an entry whose rendered value is unchanged
//     and whose recorded authority is unchanged keeps its previous `at`. `at` moves only
//     when the value changes, when authority changes, or when the entry is new.
//
//   `reason` — PRESERVATION. A seed hit's reason always wins (the seed file, not this
//     file, is the source of truth for seed-governed entries — `[force-provenance]`);
//     when the entry also carried a hand-written reason, that replacement is a real
//     conflict and is recorded in `reasonConflicts` so the diff can name both sides
//     rather than swapping one for the other silently. With no seed hit, a hand-written
//     reason on a `from: code` entry is carried through verbatim — including when the
//     value changed, where dropping it would destroy the note precisely when it is most
//     likely to still matter (the diff flags it as possibly out of date instead).
//     Issue #410 — a GLOB hit has no reason of its own (`seedStamp`): the entry's own reason
//     is kept, on a `from: code` entry it claims and on one it already governs, so nothing
//     is replaced and no conflict is recorded.
//
// Issue #362 — what the seed stamps comes from `seedStamp` below, which `provenanceOf` (the
// same lookup as data) reads too.
// Issue #444 — an observed-scale entry whose `from` is turned back to `code` keeps a hand-written
// `reason`, as a `from: code` entry does (the header promises hand reasons survive on every entry).
// Only a reason an earlier dna stamped from an EXACT seed rule (the seed the identity recorded,
// `priorSeed`) is the seed's, not the human's, and goes with the stamp.
function keepsReasonOnReset(rule, was, prior) {
  if (!/^scales\.(spacingObserved|fontSizeObserved)\./.test(rule)) return false
  const h = prior?.priorSeed?.length ? seedFor(prior.priorSeed, rule, null) : null
  return !(h && !isGlobRule(h.rule) && h.reason != null && String(h.reason) === String(was.reason))
}
function provLine(rule, value, seed, extra = '', matched, prior) {
  // `matched` also carries the tie-marking/ambiguous-reporting side effect — see
  // `seedFor`'s header comment (core/seed.mjs).
  const st = seedStamp(rule, seed, matched, prior)
  const hit = st.hit
  const from = st.from
  const valueStr = String(value)
  const was = prior?.entries?.[rule]
  // "same entry, same value, same authority" — the precondition for keeping `at`.
  //
  // Issue #217: "same value" means the same RENDERED value, not the same spelling of it.
  // A reformat in source (`#2E7D32` → `#2e7d32`, `rgb(46,125,50)` → `rgb(46, 125, 50)`,
  // `12px` → `12.0px`) sets nothing, so re-stamping `at` with today's date recorded a
  // decision that was never taken — the same lie about `at` that #201 removed, reached
  // through a different door. `valuesRenderEquivalent` (core/identity.mjs) is the ONE
  // definition of that equivalence, shared with `identityDiff` so the writer and the
  // differ cannot disagree about whether the value moved. The reformat is still reported
  // — `identityDiff` gives it its own category — never silently absorbed.
  //
  // "Rendered" is deliberately narrow, and only that function says how narrow: SPELLING
  // alone (colour-form whitespace/separator/case, and a length's digits under an identical
  // unit). It equates nothing that needs colour maths or a root font size — `1rem` is not
  // `16px` and `oklch(70% …)` is not `oklch(0.7 …)`. Round 1 of #217 stated the rgb
  // respacing case here while `valuesRenderEquivalent` did not yet handle it, which is the
  // kind of claim a reader has no way to check; the rules now live in exactly one place,
  // and this comment points at it rather than restating it.
  const carriesOver = !!was && valuesRenderEquivalent(was.value, valueStr) && (was.from ?? 'code') === String(from)
  const seedReason = st.reason
  let reasonText = seedReason
  if (hit) {
    // The seed wins, unconditionally — that is the `[force-provenance]` guarantee. But a
    // reason being REPLACED rather than merely re-derived is a real loss of text, so it
    // is recorded and the diff names both sides. Deliberately NOT claimed to be
    // "hand-written": a previous extraction under an older seed file would have written
    // the same shape, and nothing on disk can tell the two apart. Either way the seed
    // rule that supplied the replacement is named, which is the actionable half.
    if (was && was.reason && was.reason !== seedReason && prior?.reasonConflicts) {
      prior.reasonConflicts.push({ rule, replaced: was.reason, seedReason, seedRule: String(hit.rule), line: prior.lines?.[rule] ?? null })
    }
  } else if (was && was.reason && ((was.from ?? 'code') === 'code' || keepsReasonOnReset(rule, was, prior))) {
    reasonText = was.reason
  }
  // A seed hit carrying an explicit `at` is authoritative — the seed file stays the
  // source of truth for entries it governs, so an edited seed date must land (#158's
  // "re-derived, never frozen"). Stability applies only where nothing else supplies a date.
  // Issue #362 — except a glob rule's stamp on a token new on this run (`seedStamp`): no
  // date of its own, so the token gets today's, and keeps it while its value is unchanged.
  const at = st.at ?? (carriesOver && was?.at ? was.at : today())
  if (st.newlyMatched && prior?.globNewlyMatched && !prior.globNewlyMatched.some((g) => g.rule === rule)) {
    prior.globNewlyMatched.push({ rule, seedRule: String(hit.rule), seedLine: hit.__line ?? null, kind: st.kind, from: String(from), at, ...(st.reason ? { reason: st.reason } : {}), ...(hit.at != null || hit.reason != null ? { seedAt: hit.at ?? null, seedReason: hit.reason ?? null } : {}) })
  }
  return `{ value: ${yq(valueStr)}${extra}, ${provFields({ from, at, reason: reasonText })} }`
}

/**
 * Issue #362 (ADR-0005) — what the live seed stamps on the entry `rule` this run:
 * `{ hit, from, at, reason, globNew, newlyMatched, kind }` (`at` null: dna gives its own date, as
 * `provLine` does with no seed). A seed rule stamps its own `from`, `at` and `reason` —
 * except a GLOB rule on a token that does not already hold that glob's full stamp: then its
 * `from` only, with no reason and no date of its own (and the reason the entry holds kept,
 * #410). A glob says nothing about when or
 * why a token it did not stamp was decided, so it must not back-date it: not a token new
 * on this run (no entry under `rule` in the identity on disk, so every token on a first
 * `dna start` — it used to stamp `accent-2`, added today, with the glob's `at: 2026-08-01`
 * and its reason), and not a token the identity already recorded `from: code` before the
 * glob was added (review of #362: two tokens recorded 2026-09-15 were re-dated 2026-08-01).
 * Both are NEWLY matched (`newlyMatched`): today's date, and the `--force` diff (or a first
 * `dna start`) names each (`globNewlyMatched`). A token still holding the glob's new-token
 * stamp (`seedGovernance` form `'glob-new'`) keeps it and its date. Only a token that holds
 * the glob's FULL stamp (written by an earlier dna, form `'full'`) keeps the full stamp, so
 * such an identity is unchanged. An exact rule names its token and always stamps all three.
 */
function seedStamp(rule, seed, matched, prior) {
  const hit = seedFor(seed, rule, matched)
  if (!hit) return { hit: null, from: 'code', at: null, reason: null, globNew: false, newlyMatched: false }
  const was = prior?.entries?.[rule]
  const recorded = !!was && String(was.from ?? 'code') !== 'code'
  const form = recorded ? seedGovernance(was, seed, rule, prior?.priorSeed ?? []).form : null
  const globNew = isGlobRule(hit.rule) && form !== 'full'
  const from = hit.from ?? 'code'
  // Issue #409 — NEWLY matched only on the run where the glob's stamp changes the entry: a
  // token new on this run (`kind: 'new'`), or one recorded `from: code` that the glob now
  // governs (`'claimed'`). A glob whose `from` is `code` changes nothing in a `from: code`
  // entry, so it newly matches one only on the run it begins to govern it: not when the seed
  // the identity recorded in `history` already had a rule for it that stamps `from: code`.
  // Before, such a token was named "newly matched" on every `--force`.
  let newlyMatched = globNew && form !== 'glob-new'
  if (newlyMatched && was && !recorded && String(from) === 'code') {
    const previous = prior?.priorSeed?.length ? seedFor(prior.priorSeed, rule) : null
    if (previous && String(previous.from ?? 'code') === 'code') newlyMatched = false
  }
  // Issue #410 — a glob has no reason to give, so it keeps the one the entry holds: a reason
  // written on a `from: code` entry it claims, or on an entry it already governs (its reason is
  // no part of the glob's stamp, `seedGovernance`). Before, the claim replaced it with none.
  const kept = globNew && was && (!recorded || form === 'glob-new') && was.reason ? String(was.reason) : null
  return { hit, from, at: globNew ? null : hit.at ?? null, reason: globNew ? kept : hit.reason ?? null, globNew, newlyMatched, kind: newlyMatched ? (was ? 'claimed' : 'new') : null }
}

// Issue #139 / #158 / #362 — which recorded entries `--force` keeps verbatim is
// `adoptedEntriesOf` (core/seed.mjs, where the rule is written out); re-exported here.
export { adoptedEntriesOf, loadSeed }
// Renders an adopted entry's OWN recorded provenance verbatim — never provLine/seed
// lookup, which only knows about `from: code` and provenance-seed matches. `note` is the
// distinct adopted-but-unobserved annotation (ADOPTED_NOTE, core/identity.mjs) appended
// when the fresh source scan no longer reproduces this value; omitted when it does.
function adoptedProvLine(entry, extra = '') {
  const reason = entry.reason ? `, reason: ${yq(entry.reason)}` : ''
  // Issue #158 — a preserved entry keeps the tier annotation it was recorded with, when
  // it has one. `dna allow` never writes tier, so #139's output is unaffected; a
  // hand-written or seed-imported palette entry can carry one, and dropping it would be
  // the same silent information loss this preservation mechanism exists to prevent. The
  // caller may still pass `extra` explicitly; an explicit one wins.
  const tier = extra || (entry.tier ? `, tier: ${entry.tier}${entry.resolves ? `, resolves: ${yq(entry.resolves)}` : ''}` : '')
  // #692 — the files the value is legal in (core/allow-scope.mjs), kept as written: dropping it
  // would make a one-file exception legal in every file on the next `--force`
  const scope = entry.in != null ? `, in: ${yq(String(entry.in))}` : '' // (an empty one too: it covers no file)
  return `{ value: ${yq(String(entry.value))}${tier}, from: ${yq(entry.from)}, at: ${entry.at || today()}${reason}${scope} }`
}
// The adopted-but-unobserved annotation now lives in `core/identity.mjs`, next to the
// GENERATED_ANNOTATIONS registry that must recognise it and within reach of
// `core/allow.mjs`, which describes the same annotation to the user at adoption time.
// Re-exported here because this module is where it is WRITTEN, and callers (tests
// included) have always found it via the start surface.
export { ADOPTED_NOTE }

// Issue #359 — the note `dna start` writes on an observed entry, in one place: its count
// (`base`), then, as the review rule says (core/backlog.mjs), REVIEW (`review`) or — when a
// ds-lint-ignore WITH a reason covers every usage — the decision's reasons in place of REVIEW,
// or nothing more. `idiom` has no REVIEW: a radius idiom is always legal. Each reason is
// quoted, and ` · ` (the separator between dna's note and a hand-written one) is never
// written inside one, so the next read cannot split a reason into a "hand note". Every form
// is registered in `GENERATED_ANNOTATIONS` (core/identity.mjs);
// test/force-preserves-annotations.test.mjs composes each one through `reviewNoteText`.
const seenCount = (count) => (count >= 2 ? `seen ${count}×` : 'seen once')
export const REVIEW_NOTES = {
  step: { base: seenCount, review: ' — REVIEW: delete if outlier, keep if real step' },
  idiom: { base: seenCount, review: null },
  palette: {
    base: (count, also) => (also ? `seen ${count}× in usage (also written ${also.join(', ')}), declared nowhere` : `seen ${count}× in usage, declared nowhere`),
    review: ' — REVIEW: token or delete',
  },
  usage: { base: (count) => `seen ${count}× in usage`, review: ' — REVIEW: keep or drop' },
}
/** #692 (E6) — the skip reason of a value seen only on lines a ds-lint-ignore covers. */
export const IGNORED_ONLY = 'ignored-only-usage'
export const IGNORE_DECIDED = (reasons) => `decided by ds-lint-ignore: ${reasons.map((r) => JSON.stringify(String(r).split(HUMAN_NOTE_SEP).join(' - '))).join('; ')}`
/** The note for `kind` (`REVIEW_NOTES`) in `state` — `review`, `decided` (with `reasons`) or
 *  `none` — on an entry seen `count` times (`also`: the other spellings of a colour). */
export function reviewNoteText(kind, state, count, { also = null, reasons = [] } = {}) {
  const base = kind.base(count, also)
  if (state === 'review' && kind.review != null) return base + kind.review
  if (state === 'decided') return `${base} — ${IGNORE_DECIDED(reasons)}`
  return base
}

/**
 * The hand-maintenance header written into every identity.yaml.
 *
 * #123 first stated plainly what the README only implied — this file is meant to be
 * HAND-MAINTAINED after the first `dna start`. But what it then promised was wrong, and
 * got wronger: it said a full re-extraction "does not merge with your prior edits". That
 * was already false after #139 (`dna allow` entries survive) and #158 (any provenance
 * other than `code` survives), and #201 makes it false for hand-written reasons and
 * hand-written comments too. A maintainer reading the file itself was being told their
 * edits would be destroyed by a command that in fact preserves most of them — and, worse,
 * being told nothing about the one case that genuinely is not preserved.
 *
 * So this now states the real guarantee, both halves, as specifically as the code
 * behaves. It is the first thing a maintainer reads, and the README `--force` paragraph
 * and `core/lint.mjs`'s stale-identity warning say the same thing in the same terms —
 * three surfaces, one promise.
 */
export const IDENTITY_HEADER_LINES = [
  '# THIS FILE IS HAND-MAINTAINED after the first `dna start`. `dna start --force` is a',
  '# full re-extraction that MERGES with what is already here — it does not start blank:',
  '#   • VALUES are always re-derived from source. A value you edited by hand while',
  '#     leaving the entry `from: code` is recomputed away — change `from` when you',
  '#     change a value by hand (and add an `at` and a `reason`) to make it durable.',
  '#   • `at` is stable: an entry whose value did not change keeps the date it was set.',
  '#   • `from` is free text. `from: code` (or none) is re-derived from source. Any',
  '#     other `from` — `dna allow`, `figma`, `design`, anything you type — is kept',
  '#     verbatim, value included, even when a fresh scan no longer sees the value —',
  '#     unless a seed rule governs the entry (below). `dna check` and `dna doctor`',
  '#     warn while a kept value differs from the code. The observed scales',
  '#     (`spacingObserved`, `fontSizeObserved`) are the exception: they record what',
  '#     the code does, so they are always `from: code` — a `from` typed there is',
  '#     turned back and no seed rule applies to them; record a decision with',
  '#     `dna allow` instead.',
  '#   • Hand-written `reason:` text and hand-written trailing `# comments` survive: on',
  '#     every entry and list item, on a block\'s key line (`type:`, `allowed: []`), on',
  '#     the `spacingScale` array and on `forbidden` items. A generated note is appended',
  '#     after your comment with ` · `, never in place of it.',
  '#   • `intent:` is yours. Every line under it is written back exactly as you typed it.',
  '#   • A `provenanceSeed` rule governs an entry while the entry holds what the rule',
  '#     stamps: its VALUE is then re-derived from source and its provenance from the',
  '#     seed file. Under an EXACT rule the stamp is `from`, `at` (where the rule gives',
  '#     one) and `reason`: change any of them and the entry is your hand fix. Under a',
  '#     GLOB the stamp is `from` alone: a glob gives a token it newly matches its',
  '#     `from` and no `at` or reason of its own (the date is that day\'s when the',
  '#     `from` changes, else the one recorded; an entry an earlier dna wrote with',
  '#     the glob\'s full stamp keeps it), so a reason on the entry is yours and is',
  '#     kept, and only a changed `from` makes a hand fix. A hand fix is kept, value',
  '#     included, the rule not applied, and the diff says so.',
  '# Every `--force` run prints a diff of what it added, removed, re-valued, re-attributed',
  '# and re-annotated, and says "identity unchanged" out loud when it changed nothing.',
  '# What it cannot keep — a field or a line dna does not read, text after an entry\'s',
  '# closing brace — it lists with the line number and the text. Nothing goes unnamed.',
]

/**
 * Every line this tool has EVER written into the identity file's leading header block.
 *
 * Issue #217 — the byte guard's `bodyOf` skipped the whole leading run of comment/blank
 * lines as "dna's own header", which is true of a file dna alone has touched and false the
 * moment a human adds a note above the first section. `--force` deleted such a note,
 * compared nothing in that region, found the rest byte-identical, and printed
 * "identity unchanged (header text updated to the current dna wording)" — a destructive
 * write announced as a no-op, with an invented explanation attached. It is the exact
 * failure #201 fixed for the `}# note` case, in the one region #201's fix did not reach.
 *
 * A leading line is the tool's only if the tool wrote it, so that question is answered
 * from a registry rather than from the line's position. Same shape, and same reason, as
 * `GENERATED_ANNOTATIONS` in core/identity.mjs: SUPERSEDED WORDINGS STAY HERE FOREVER —
 * an identity written by an older dna carries the old header, and dropping its lines would
 * promote them to "a human wrote this", making every upgrading user's first `--force`
 * report data loss that did not happen. The mirror error is the dangerous one, so the two
 * generated-text registries are governed by one rule, stated in both places.
 *
 * The date-stamped first line and the three provenance lines under it are matched by shape
 * rather than listed: their text is parameterised (the date; the `(no seed configured)`
 * suffix), so an exact list could never hold them.
 */
const HEADER_SHAPES = [
  /^# \.dna\/identity\.yaml — generated by `dna start` on \d{4}-\d{2}-\d{2}$/,
  /^# Per-rule provenance: \{ value, from, at \} — which side held authority when the$/,
  /^# value was set\. Values extracted from code are from: code; entries matching the$/,
  /^# provenance seed keep their recorded authority\.( \(no seed configured\))?$/,
  /^#$/,
]
// The pre-#201 four-line wording, then the three lines #259 reworded (the comment
// promise grew to key lines, the `spacingScale` array and `forbidden` items). Kept
// verbatim, forever, for the reason above.
const SUPERSEDED_HEADER_LINES = [
  // #444 — the `from` promise before it named the observed scales' exception
  '#     warn while a kept value differs from the code.',
  // #444 — before it said no seed rule applies (written only by an unmerged build of the #444
  // branch; kept so such a file migrates cleanly)
  '#     the code does, so they are always `from: code` and a `from` typed there is',
  '#     turned back — record a decision with `dna allow` instead.',
  // #410 review round 1 — the glob sentence before its date exceptions were stated (written
  // only by unmerged builds of the #409/#410 branch; kept so such a file migrates cleanly)
  '#     GLOB the stamp is `from` alone — a glob gives a token its `from` and that',
  '#     day\'s date, never an `at` or reason of its own, so a reason on the entry is',
  '#     yours and is kept — and only a changed `from` makes a hand fix. A hand fix is',
  '#     kept, value included, the rule not applied, and the diff says so.',
  // #410 — the seed promise before a glob's stamp became its `from` alone
  '#   • A `provenanceSeed` rule governs an entry while its `from`, `at` and `reason`',
  '#     are what the rule stamps: its VALUE is then re-derived from source and its',
  '#     provenance from the seed file. To keep a value you set by hand, change its',
  '#     `from` or `reason` (or its `at`, where the rule stamped one — not under a',
  '#     rule with no `at`, nor on a token a glob stamped) and it is your hand fix:',
  '#     kept, the rule not applied, the diff says so. A glob rule stamps a token it',
  '#     newly matches with that day\'s date and no reason, never its own.',
  // #362 — the provenance and seed promises before hand fixes won over seed rules
  '#   • PROVENANCE other than `from: code` survives verbatim — `dna allow` adoptions,',
  '#     `from: figma`, `from: design`, anything you recorded by hand — value included,',
  '#     even when a fresh scan no longer sees the value in source.',
  '#   • Seed rules re-apply from the live `provenanceSeed` file on every extraction, so',
  '#     a seed-governed entry tracks that file rather than this one — including its',
  '#     `reason`, which replaces any reason recorded here (the diff names both).',
  '#   • Hand-written `reason:` text and hand-written trailing `# comments` survive, on',
  '#     every axis and on `families.allowed` items. A generated review note is appended',
  '#     after your comment with ` · `, never in place of it.',
  '# THIS FILE IS HAND-MAINTAINED after the first `dna start`. Promoting a value here',
  '# (e.g. moving a size out of an observed/review-annotated entry into a real scale)',
  '# is durable ONLY if you do not re-run `dna start --force` — a full re-extraction',
  '# recomputes everything from source and does not merge with your prior edits.',
]
/** Did dna write this leading line, in this or any earlier version? */
export function isGeneratedHeaderLine(line) {
  const s = String(line ?? '')
  if (s.trim() === '') return true
  return HEADER_SHAPES.some((re) => re.test(s)) ||
    IDENTITY_HEADER_LINES.includes(s) ||
    SUPERSEDED_HEADER_LINES.includes(s)
}

/**
 * ---------------------------------------------------------------------------
 * Issue #259 — comments on the lines that carry no entry.
 * ---------------------------------------------------------------------------
 * #201 and #217 kept a hand comment on an entry line and above a block's first entry. A
 * comment on any OTHER line the writer re-renders — a block's key line (`  type:`,
 * `palette:`, `  allowed: []`), the `spacingScale: [...]` array, a `- pattern:` item —
 * had no entry to travel with and was written away, with at best a count to show for it.
 * `parseIdentityText` now reports those lines (`keyLines`), and the writer puts the
 * comment back through `composeKeyLineComment`.
 *
 * Some key lines also carry a note of dna's own. `KEY_LINE_NOTES` is the one place that
 * text lives: the writer emits it from here and the reader side recognises it from here,
 * so the two cannot disagree about which half of a comment is the tool's (design-law
 * test 4 — the same reason `GENERATED_ANNOTATIONS` is one list). A wording that is
 * replaced moves to `SUPERSEDED_KEY_LINE_NOTES` and STAYS there: a file written by an
 * older dna carries the old text, and without its entry that text would be read as a
 * human's and pinned beside the new one forever.
 */
export const KEY_LINE_NOTES = {
  'scales.spacingScaleAdopted': 'spacing values adopted via `dna allow spacing` — value already folded into spacingScale above; this block preserves their provenance verbatim across `dna start --force`',
  'scales.spacingObserved': 'spacing values seen in usage — Tailwind classes (arbitrary or plain-numeric) and real CSS padding/margin/gap declarations, merged — review only, not enforced',
  'scales.fontSizeObserved': 'JS/TS Tailwind font-size values seen in usage (arbitrary or plain-numeric) — review only, not enforced',
  'scales.declaredScale': 'CSS custom properties that are real lengths, not colors (e.g. a plain-CSS spacing/radius scale) — used as a fallback for off-grid-spacing\'s mode: scale, below identity.scales.spacingScale',
  'scales.radiusIdioms': 'pill/circle idiom values — ALWAYS legal, regardless of scale membership (auto-detected: values >= 100px or %-based are never a grid step; seeded with the 3 industry-standard defaults even when unobserved)',
  intent: 'recorded, never enforced — add design intent here with reasons',
  history: 'inherited provenance seed, verbatim',
}
const SUPERSEDED_KEY_LINE_NOTES = {
  // the pre-#131 wording, before CSS declarations were merged into this block
  'scales.spacingObserved': ['JS/TS Tailwind spacing values seen in usage (arbitrary or plain-numeric) — review only, not enforced'],
}
/** The patterns the writer emits under `forbidden:`. Nothing reads the block to enforce. */
const FORBIDDEN_PATTERNS = ['raw-color-literal', 'off-grid-spacing', 'arbitrary-values']
/**
 * The comment a key line is written with, given the one it had: `{ text, human }`.
 *
 * `human` is the part dna did not write. A segment (split on ` · `, as on entry lines)
 * that STARTS with one of this line's notes is that note, and whatever follows it in the
 * segment is hand text appended to it (`# recorded, never enforced — … — see the wiki`;
 * nothing follows when the segment is the note alone); any other segment is the human's
 * whole. `text` is what is
 * written: the human segments, then the current note with any appended text still
 * attached to it. Writing `text` back and reading it again gives the same `text`.
 *
 * A line with no note of its own (`type:`, `spacingScale: [...]`) keeps its comment
 * byte for byte — there is nothing to tell apart.
 */
export function composeKeyLineComment(rule, prior) {
  const own = KEY_LINE_NOTES[rule] ?? ''
  const known = [own, ...(SUPERSEDED_KEY_LINE_NOTES[rule] ?? [])].filter(Boolean)
  const was = prior == null || String(prior).trim() === '' ? null : String(prior).trim()
  if (!known.length) return { text: was, human: was }
  const human = [], tails = []
  for (const seg of String(was ?? '').split(HUMAN_NOTE_SEP).map((x) => x.trim()).filter(Boolean)) {
    const g = known.find((k) => seg.startsWith(k))
    if (g) tails.push(seg.slice(g.length))
    else human.push(seg)
  }
  const text = [...human, own + tails.join('')].join(HUMAN_NOTE_SEP)
  const mine = [...human, ...tails.map((t) => t.trim()).filter(Boolean)]
  return { text, human: mine.length ? mine.join(HUMAN_NOTE_SEP) : null }
}

// Same regex scan the type-extraction fallback below has always used, factored out so it
// can ALSO run unconditionally (issue #139) as the "is this value still genuinely
// observed in source" signal for adopted type entries — independent of
// model.fontTokens, which (per model.mjs) unions the identity's OWN prior `scales.type`
// entries back in, and so cannot by itself distinguish a genuinely fresh observation from
// mere self-perpetuation of what was already on disk.
// Issue #234 — reads every stylesheet `dna check` lints (`lintsAsStylesheet`), not just
// `.css`, and a file the checker cannot parse lands in the `parse-error` bucket instead
// of contributing values.
// Issue #238 — `.css` too is read through the parser (`parseStylesheet`, the checker's
// own); #234 had kept a raw-text regex for it, which counted `/* font-size: 99px */` and
// `content: "font-size: 99px"` as usage. Only a real declaration counts, matched the way
// the regex matched it: a property NAME ending in `font-size` (so `--h1-font-size: 2rem`
// still counts, as it always did) whose value starts with a px/rem length.
function scanCssFontSizeCounts(ROOT, cfg, skips, onUsage = null) {
  const counts = new Map()
  for (const fp of includeWalk(ROOT, cfg)) {
    if (lintsAsStylesheet(path.relative(ROOT, fp), cfg)) {
      const txt = safeRead(ROOT, fp, skips)
      if (txt == null) continue
      let cssRoot
      try { cssRoot = parseStylesheet(fp, txt) }
      catch (err) { skips.push({ file: path.relative(ROOT, fp), reason: 'parse-error', detail: err.message }); continue }
      walkStyleDecls(fp, cssRoot, (decl) => {
        if (!/font-size$/.test(decl.prop)) return
        if (hasInterpolation(fp, decl.value)) return // #237: not a literal
        const m = /^([\d.]+)(px|rem|em)/.exec(decl.value)
        if (!m) return
        const px = toPx(m[0]) // #291: the one converter — an `em` size is not a px size
        if (px) { counts.set(px, (counts.get(px) || 0) + 1); onUsage?.(px, path.relative(ROOT, fp), txt, decl) } // #359: each usage counted is a usage the review rule asks about
      })
    }
  }
  return counts
}

/**
 * Tier inference — from the RESOLUTION GRAPH, never a field users fill in:
 *   resolves through another token (var(--x))            → semantic (+ resolved value)
 *   literal referenced by other token definitions        → primitive
 *   literal, role-prefixed AND consumed by component code → semantic
 *   anything else                                        → no tier at all (never guess)
 * A flat project hits only the last case everywhere: no tier fields are emitted, no
 * message mentions tiers, behaviour is identical. Naming conventions are read as a
 * SIGNAL only — never required, never warned about, never suggested.
 */
const ROLE_PREFIX = /^(text|surface|bg|border|icon|fg)-/
// Issue #328 — `refsOf(value)` is every token name a value refers to, the first being the
// one it resolves through: a CSS `var()` here (the default, unchanged), a DTCG alias for the
// DTCG graph (`dtcgTierValues` below), so the two graphs are read by this one rule.
const cssRefsOf = (v) => varRefNames(sanitizeValueForColorScan(stripCssComments(v, { remove: true })))
function inferTiers(varValues, consumedInCode, refsOf = cssRefsOf) {
  const referenced = new Set()
  for (const v of Object.values(varValues)) for (const ref of refsOf(v)) referenced.add(ref)
  const resolve = (name, seen = new Set()) => {
    if (seen.has(name)) return null // cycle
    seen.add(name)
    const v = varValues[name]
    if (v == null) return null
    const ref = refsOf(v)[0] ?? null
    return ref != null ? resolve(ref, seen) : v
  }
  const out = nameKeyed() // #263: `tiers['constructor']` on a `{}` was Object's own constructor
  for (const [name, v] of Object.entries(varValues)) {
    if ((refsOf(v)[0] ?? null) != null) {
      const r = resolve(name)
      out[name] = { tier: 'semantic', resolves: r ?? undefined }
    } else if (referenced.has(name)) out[name] = { tier: 'primitive' }
    else if (ROLE_PREFIX.test(name) && consumedInCode.has(name)) out[name] = { tier: 'semantic' }
    // else: omit entirely rather than guess
  }
  return out
}

// Issue #328 — one `dtcg.alsoDeclared` record as a line: which source is recorded and which
// also declares the name.
const sourceText = (x) => (x.kind === 'css' ? `the CSS custom property ${x.prop} (${x.file}:${x.line})` : x.kind === 'theme' ? `${x.key} in ${x.file}` : `DTCG token ${x.path} in ${x.file}`)
export function alsoDeclaredLine(a) {
  return a.also.why
    ? `${a.name}: recorded from ${sourceText(a.recorded)}; ${sourceText(a.also)} also declares it (${JSON.stringify(a.also.value)}), and ${a.also.why}`
    : `${a.name}: recorded from ${sourceText(a.recorded)}; ${sourceText(a.also)} declares the same value`
}

// Issue #328 — what the DTCG token files gave this run: every token the identity records,
// with the rule it is recorded under (`palette.<name>`, `scales.type.<name>`,
// `scales.radius.<name>`, `fonts.<entry>`, or `scales.spacingScale` for a spacing step, which
// the identity keeps as a number; its name is read from the token file by `dna check` and
// `dna resolve`), counted per axis; the files and whether each was read; the `tokenAxes` key.
function dtcgReportOf(dtcg, { palette, radius, model, typeFinal, fontEntriesFinal }) {
  const recorded = []
  const rec = (t, rule) => recorded.push({ name: t.name, path: t.path, file: t.file, axis: t.axis, rule })
  const typeNames = new Map(typeFinal.map(([n, px]) => [n, px]))
  const fontEntryOf = new Map(fontEntriesFinal.map(([name, family]) => [fontKey(family), name]))
  const paletteNames = new Set(palette.map((t) => t.name)), radiusNames = new Set(radius.map((t) => t.name))
  for (const t of dtcg.tokens) {
    if (model.dtcgTokens.get(t.name) !== t) continue
    if (t.axis === 'palette' && paletteNames.has(t.name)) rec(t, 'palette.' + t.name)
    else if (t.axis === 'radius' && radiusNames.has(t.name)) rec(t, 'scales.radius.' + t.name)
    else if (t.axis === 'type' && typeNames.get(t.name) === t.px) rec(t, 'scales.type.' + t.name)
    else if (t.axis === 'spacing') rec(t, 'scales.spacingScale')
    else if (t.axis === 'fonts' && fontEntryOf.has(fontKey(t.family))) rec(t, 'fonts.' + fontEntryOf.get(fontKey(t.family)))
  }
  const byAxis = {}
  for (const r of recorded) byAxis[r.axis] = (byAxis[r.axis] || 0) + 1
  const ta = dtcg.tokenAxes
  return {
    spec: DTCG_SPEC,
    files: dtcg.files,
    recorded,
    byAxis,
    alsoDeclared: dtcg.alsoDeclared,
    modes: dtcg.modes,
    ...(ta.configured ? { tokenAxes: { entries: ta.entries.map((e) => e.text), problems: ta.problems, unmatched: ta.unmatched } } : {}),
  }
}

// The starter `ds-lint.config.json` for a project with none (see the call sites).
export function starterConfigFor(cfg, inventoryDirs) {
  return {
    includePaths: cfg.includePaths,
    excludePaths: [],
    tokenSources: cfg.tokenSources,
    scale: cfg.scale ?? 4,
    resolvers: 'auto',
    // Issue #198 — the starter config used to inline the ENTIRE default rule table.
    // Under the old replace semantics it had to (anything omitted was off), but it
    // also froze this release's defaults into the consumer's file forever: every rule
    // added later arrived pre-disabled, and every default severity/reason we later
    // improved was shadowed by a stale copy. `rules` now merges per rule, so the
    // starter only needs the rules that actually CARRY project configuration; the
    // rest flow through from the defaults, and the effective severities are identical
    // to what the full table produced. Both entries keep their default severity — the
    // keys are here as the place to fill in, not as an override.
    rules: {
      // where `allowedFamilies` goes, if the identity's own `families` list is ever removed
      'color-family-allowlist': { ...DEFAULT_CONFIG.rules['color-family-allowlist'] },
      // where `allowFiles` goes — the files that ARE your type primitives. Shared by
      // `typography-role` and `builtin-type-size`; both stay quiet about those files.
      'typography-role': { ...DEFAULT_CONFIG.rules['typography-role'], allowFiles: [] },
    },
    // best-guess component directories (naming-convention signal — see
    // discoverComponentDirs above); omitted entirely when nothing plausible was
    // found, never a fabricated guess, so `dna inventory`/`dna similar` stay honest
    // no-ops on projects where this can't be inferred, same as today.
    ...(inventoryDirs.length ? { inventory: { dirs: inventoryDirs } } : {}),
  }
}

// #329 — no `ds-lint.config.json` file (and none named with `--config`): `dna start`
// discovers its sources and proposes a starter config on every run until one exists.
function noConfigFile(ROOT, configPath) {
  return configPath === undefined && !fs.existsSync(path.join(ROOT, 'ds-lint.config.json'))
}

// The first-run discovery: which top-level dirs hold resolvable sources, which CSS
// defines tokens, which folders hold components. `null` when there are no sources.
export function discoverStarterSources(ROOT, skips) {
  const probe = structuredClone(DEFAULT_CONFIG)
  const dirs = discoverDirs(ROOT, probe)
  if (!dirs.length) return null
  const inventoryDirs = discoverComponentDirs(ROOT, dirs, probe)
  // tokenSources must be the files that DEFINE tokens, not all CSS — token files are
  // exempt from value-linting, so a broad glob would silently unlint every stylesheet.
  // #385 — in project path order (core/path-order.mjs): each becomes a `tokenSources` entry, and
  // that order decides which of two declarations of one custom property is the one recorded
  const defFiles = []
  for (const d of dirs) {
    const walk = (dir) => {
      for (const e of readdirSorted(dir)) {
        const fp = path.join(dir, e.name)
        if (e.isDirectory()) walk(fp)
        else if (lintsAsStylesheet(path.relative(ROOT, fp), probe)) {
          // Issue #234 — every stylesheet type `dna check` lints, read through the
          // checker's parser: a file counts only when a real declaration is a custom
          // property (an SCSS `$var` is not one), and a file that parser rejects is a
          // named `parse-error` skip, not a token source. Issue #238 — `.css` included;
          // its old raw-text test made a file whose only `--x:` sat in a comment or a
          // string a token source (and so exempt from value-linting).
          const txt = safeRead(ROOT, fp, skips)
          if (txt == null) continue
          let cssRoot
          try { cssRoot = parseStylesheet(fp, txt) }
          catch (err) { skips.push({ file: path.relative(ROOT, fp), reason: 'parse-error', detail: err.message }); continue }
          let declares = false
          // Issue #262 — any `--…` declaration, not only a name dna carries: a file whose
          // only custom property has an unsupported name must still be read as a token
          // source, or that property would be reported by nothing at all.
          walkStyleDecls(fp, cssRoot, (decl) => { if (isCustomPropDecl(decl.prop)) declares = true })
          if (declares) defFiles.push(path.relative(ROOT, fp))
        }
      }
    }
    walk(path.join(ROOT, d))
  }
  const dtcgFiles = discoverDtcgFiles(ROOT, skips) // #328
  // #328 — files that are two modes of one token set: each is listed by path (as every
  // discovered file is), in path order, so the user can reorder them; neither is dropped, and
  // the line says which is the base and how to swap. dna does not guess which mode is the base.
  const dtcgModes = dtcgFiles.length > 1 ? systemSource('dtcg').load(ROOT, { files: dtcgFiles.map((f) => path.join(ROOT, f)), cfg: { tokenSources: dtcgFiles } }).modes : [] // #520: through the DTCG system source
  return { dirs, inventoryDirs, tokenSources: [...defFiles, ...dtcgFiles, 'tailwind.config.*'], dtcgFiles, dtcgModes }
}

// Issue #328 — W3C design token (DTCG) files for the starter config: the spec's extensions
// (`*.tokens.json`, `*.tokens`) and `tokens.json` / `tokens/**/*.json`, anywhere in the
// project but dot-directories, `node_modules`, `dist` and `build`, each read through
// `JSON.parse` (core/dtcg.mjs `dtcgFileKind`). Only one that holds a DTCG token is a token
// source; any other candidate is named (`not-dtcg`, `dtcg-resolver-not-read`, `parse-error`,
// `unreadable`) and not read. Walked and listed in path order (#406), so the starter config and
// the skip lines are the same on every filesystem.
function discoverDtcgFiles(ROOT, skips) {
  const found = []
  const walk = (dir) => {
    let entries
    try { entries = readdirSorted(dir) } catch { return } // #406 — path order, so the skip lines are too
    for (const e of entries) {
      const fp = path.join(dir, e.name)
      if (e.isDirectory()) { if (!e.name.startsWith('.') && e.name !== 'node_modules' && e.name !== 'dist' && e.name !== 'build') walk(fp); continue }
      const rel = path.relative(ROOT, fp).split(path.sep).join('/')
      if (!e.isFile() || !DTCG_DISCOVERY_RE.test(rel)) continue
      const txt = safeRead(ROOT, fp, skips)
      if (txt == null) continue
      const k = dtcgFileKind(txt)
      if (k.kind === 'dtcg') found.push(rel)
      else skips.push({ file: rel, reason: k.kind, detail: `${k.detail}; not added to tokenSources` })
    }
  }
  walk(ROOT)
  return found.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
}

/**
 * computeIdentity — the extraction half of `dna start`, with the write step removed.
 * Reads the codebase and returns the would-be `.dna/identity.yaml` text (and starter
 * `ds-lint.config.json`, if one would be written) as data, plus a `structured` view of
 * the same draft for programmatic consumers (see ../mcp/tools/start-tools.mjs, the
 * `dna_start_preview` MCP tool). This function performs NO writes — no
 * `fs.writeFileSync`, no `fs.mkdirSync` — only reads. `runStart` below is now a thin
 * wrapper around it: call this, then perform the exact same writes/`console.log` calls
 * it always did. Splitting it out changes no CLI-facing behavior — same messages, same
 * exit codes, same files written, same conditions for writing them.
 */
// Issue #330 — run with the typescript looked up for `root` (core/ts-capability.mjs).
export async function computeIdentity(opts = {}) {
  return withParseCache(() => withProjectTypescript(opts.root ?? process.cwd(), () => withReadGuard(opts.root ?? process.cwd(), () => computeIdentityIn(opts))), { readsOnce: true }) // #542: one read of each file
}

// #356 — a ds-lint config that is not valid JSON: one named line, before anything is read
// or written. The same result from the backfill probe and from `loadConfig`.
function invalidConfigResult(e) {
  const message = `${e.message} — nothing was written`
  console.error(`✗ ${message}`)
  return { status: 'error', message }
}

async function computeIdentityIn({ root = process.cwd(), force = false, configPath } = {}) {
  const ROOT = root
  const identityPath = path.join(ROOT, '.dna/identity.yaml')
  // Extraction-wide skip accounting (issue #107) — see safeRead()'s comment above.
  // Every readFileSync in the extraction pipeline below goes through safeRead() /
  // buildModel's onUnreadable callback, appending here instead of throwing, so one
  // unreadable file degrades the draft rather than crashing the whole command.
  const skips = []
  // Computed up front, independent of whether identity generation itself proceeds or
  // short-circuits below — this backfill fixes a gap in an EXISTING config file, not the
  // identity file, so it applies on every `dna start` invocation (plain or --force),
  // including the common case where identity already exists and the run is otherwise a
  // no-op. See computeInventoryDirsBackfill's own comment for the absent-vs-empty rule.
  let inventoryProbe
  try { inventoryProbe = computeInventoryDirsBackfill(ROOT, configPath) } catch (e) {
    if (e instanceof ConfigInvalidError) return invalidConfigResult(e)
    throw e
  }
  const inventoryBackfill = inventoryProbe?.updatedConfig ? inventoryProbe : null
  // #331 — the existing config has no `inventory` key and no folder named components/ was
  // found: `{ searched, configFile }`, printed by `runStart` as one line; absent otherwise.
  const inventoryDirsNotFoundExtra = inventoryProbe?.notFound ? { inventoryDirsNotFound: inventoryProbe.notFound } : {}
  // #523 — before anything is looked at: `.dna` a link leading outside, dangling or a loop (check refuses it, so does start)
  const stateIssue = dnaStateIssue(ROOT)
  if (stateIssue) return invalidConfigResult(new StateLinkError(configPath ?? 'ds-lint.config.json', stateIssue.problem, stateIssue.fix))
  if (fs.existsSync(identityPath) && !force) {
    // #329 — still no config file: the starter config is proposed here too, from the same
    // discovery (its skips belong to an extraction this run does not do, so not reported)
    const found = noConfigFile(ROOT, configPath) ? discoverStarterSources(ROOT, []) : null
    const starter = found ? starterConfigFor({ ...structuredClone(DEFAULT_CONFIG), includePaths: found.dirs, tokenSources: found.tokenSources }, found.inventoryDirs) : null
    return {
      status: 'no-op',
      message: `identity already exists — ${path.relative(ROOT, identityPath)} (use --force to regenerate; it is a record, not derived output)`,
      inventoryBackfill,
      ...inventoryDirsNotFoundExtra,
      ...(starter ? { starterConfig: starter, ...(found.dtcgModes.length ? { starterTokenModes: found.dtcgModes } : {}), starterConfigPath: path.join(ROOT, 'ds-lint.config.json'), ...(found.inventoryDirs.length ? {} : { inventoryDirsNotFound: { searched: found.dirs, configFile: 'ds-lint.config.json' } }) } : {}),
    }
  }

  // #225 — an explicit `--config` path that doesn't exist fails loudly and by name, the
  // same as `dna check`/`dna doctor` (`ConfigNotFoundError`, core/lint.mjs), instead of
  // throwing uncaught out of this function.
  let cfg
  try {
    cfg = loadConfig(ROOT, configPath)
  } catch (e) {
    if (e instanceof ConfigNotFoundError) {
      const message = e.message // #399: the default path's directory has its own wording
      console.error(`✗ ${message}`)
      return { status: 'error', message }
    }
    if (e instanceof ConfigInvalidError) return invalidConfigResult(e)
    throw e
  }
  // #329 — whether there is a starter config to propose is decided by the config FILE,
  // not by `loadConfig`'s result: once an identity exists `loadConfig` returns the
  // built-in defaults plus that identity even with no file, so a project that declined (or
  // was never asked about) the starter config used to be read from the defaults by every
  // later run, and nothing could create the file again. With no file, every run
  // discovers its sources the way the first run does and proposes the starter config.
  const hadConfig = !noConfigFile(ROOT, configPath)
  let inventoryDirs = []
  let starterTokenModes = [] // #328
  if (!hadConfig) {
    const found = discoverStarterSources(ROOT, skips)
    if (!found) {
      return {
        status: 'no-op',
        message: 'No sources found to extract an identity from (no CSS/JS/TS under any top-level directory).',
      }
    }
    inventoryDirs = found.inventoryDirs
    starterTokenModes = found.dtcgModes
    // #331 — the starter config gets no `inventory` key: said by `runStart`, never silent
    if (!inventoryDirs.length) Object.assign(inventoryDirsNotFoundExtra, { inventoryDirsNotFound: { searched: found.dirs, configFile: 'ds-lint.config.json' } })
    // the defaults (and, after a first run, the identity and its gated rules) that
    // `loadConfig` gave, with the discovered sources — what the starter config will say
    cfg = { ...(cfg ?? structuredClone(DEFAULT_CONFIG)), includePaths: found.dirs, tokenSources: found.tokenSources }
  }

  const model = await buildModel(cfg, ROOT, {
    onUnreadable: (f, e) => skips.push({ file: path.relative(ROOT, f), reason: 'unreadable', detail: e.message }),
    // #238 — a token source the parser rejects; `cssVarValues` reaches the same file and
    // `skippedResult` keeps one entry per file, so it is named once.
    onParseError: (f, e) => skips.push({ file: path.relative(ROOT, f), reason: 'parse-error', detail: e.message }),
  })
  // #253 — the theme config (`tailwind.config.*`) exists and could not be executed. A
  // named skip like the two above, so it reaches the headline (`⚠`, never `✓`), the
  // summary line's skip count and a `⚠ config-load-error: <file> — <error>` line on
  // every branch, a fresh `dna start` included. What it means for the entries that
  // only that config can supply is decided below (`themeConfigFailed`).
  // #261 — read from the model (`themeConfigSkips`, the one account every command
  // reports) rather than a callback, and that account also names a further theme config
  // that matched the token sources and was not the one executed (`config-not-read`): the
  // same kind of named skip, on the same lines.
  // #277 — a section record is named by file AND section (`tailwind.config.js theme.spacing`):
  // the skip list keeps one entry per name, and a config can have more than one such section.
  for (const c of themeConfigSkips(model)) {
    skips.push({ file: c.section ? `${c.file} ${c.section}` : c.file, reason: c.reason, detail: c.reason === CONFIG_LOAD_ERROR ? `${c.detail} — its theme (colours, radius, type scale, spacing scale) was not read; nothing it declares is in this extraction` : c.detail })
  }
  // Issue #277 — a theme spacing / fontSize value that is not a length dna reads as px
  // (`calc()`, `%`, `var()`, `vh`, `em`): not a scale step, and now named, one per entry —
  // the same `unclassified-value` a custom property that is neither a colour nor a length
  // gets. Named by its theme path, like a custom property by its name.
  const themeValueText = (v) => { if (typeof v === 'function') return 'a function'; try { return JSON.stringify(v) ?? String(v) } catch { return `a ${typeof v}` } }
  for (const v of model.themeValuesNotRead || []) {
    skips.push({ file: `${v.section}.${v.key}`, reason: 'unclassified-value', detail: `${model.tokenConfig.file} declares ${themeValueText(v.value)}, which is not a length dna reads as px (px, rem, pt or a bare number) — not a ${v.section === 'theme.spacing' ? 'spacing scale step' : v.section === 'theme.borderRadius' ? 'radius step' : 'type scale step'}` })
  }
  // Issue #328 — the W3C design token (DTCG) files among the token sources (core/dtcg.mjs, read
  // by `buildModel`): every file it did not read and every token it did not record is a
  // named skip, file and token path in `file`, on every branch. Null without such a file.
  const dtcg = model.dtcg
  for (const sk of dtcg?.skips ?? []) skips.push(sk)
  // the tokens this run records: every one the model declares (a name a CSS custom property
  // or the theme also declares is that entry, never a second one — core/model.mjs)
  const dtcgRecordable = (dtcg?.tokens ?? []).filter((t) => model.dtcgTokens.get(t.name) === t)
  // a token source of a type no reader takes (core/model.mjs `unsupportedTokenSources`)
  for (const u of model.unsupportedTokenSources ?? []) skips.push(u)
  // #253 — set only when a theme config is among the token sources AND did not load.
  // `null` covers both "no config" and "loaded" (a config that loaded and declares no
  // fontSize is `loaded`, and its absent steps are removed exactly as #240 intends).
  const themeConfigFailed = model.tokenConfig && !model.tokenConfig.loaded ? model.tokenConfig : null
  // Issue #277 — the same question per axis. A config that loaded can still leave ONE theme
  // key unread (a section written as a function dna could not evaluate exactly: core/theme-
  // sections.mjs), and that key then contributes nothing — "not read", not "declares
  // nothing", exactly as for a config that did not load, but only on its own axis. Each axis
  // below asks `themeUnread[axis]` where #253 asked `themeConfigFailed`: the record of the
  // failed config, or of the unread section (`{ file, section, reason, detail }`), or null.
  // With every section read this is `themeConfigFailed` on every axis, as before.
  const themeSectionUnread = (key) => themeConfigSkips(model).find((s) => s.reason === THEME_SECTION_NOT_READ && s.section === `theme.${key}`) ?? null
  const themeSectionsNotRead = themeConfigSkips(model).filter((s) => s.reason === THEME_SECTION_NOT_READ)
  // Issue #324 (item 2) — theme keys dna does not read whose function fails as Tailwind calls
  // it: named once (`runStart`, the draft, `structured`), never a skip.
  const keysFailing = themeKeysFailing(model)
  const themeUnread = { type: themeConfigFailed ?? themeSectionUnread('fontSize'), spacing: themeConfigFailed ?? themeSectionUnread('spacing'), fonts: themeConfigFailed ?? themeSectionUnread('fontFamily'), palette: themeConfigFailed ?? themeSectionUnread('colors'), radius: themeConfigFailed ?? themeSectionUnread('borderRadius') } // #663: + palette, radius
  // Issue #139 — an identity-INDEPENDENT rebuild of the model, used purely as the
  // "genuinely observed in fresh source, not merely self-perpetuated via the existing
  // identity" signal for type/spacingScale (the two axes model.mjs's buildModel folds
  // cfg.identity back into). radius/palette need no such second build — their
  // extraction below never reads cfg.identity as a fallback in the first place.
  const modelNoIdentity = cfg.identity ? await buildModel({ ...cfg, identity: null }, ROOT, {}) : model // config-load: reported from `model` above — the same token sources, and the same verdict: a theme config's outcome is fixed per content for the life of a process (core/config-import.mjs `loaded`; Node's own module cache for a config it imports directly)
  const tokenScopes = readTokenScopes(cfg) // #288 — opt-in; `prefer` is empty without the key
  const { values: varValues, parseFailedNames, interpolated: interpolatedVars, definitions: varDefinitions, chosen: varChosen } = cssVarValues(ROOT, cfg.tokenSources || [], skips, tokenScopes.prefer, model.darkVariant)
  // Issue #262 — a `--…` declaration whose name dna does not carry (an escape, a bare
  // `--`, a character outside the grammar: core/custom-props.mjs). It was dropped with no
  // trace; it is now a NAMED skip — one per property as written, every place it is
  // declared listed with its value — so the summary's skip count reconciles with what the
  // token sources declare. From the model's own walk of the same files, so `dna start`
  // and `dna check --audit` name the same set.
  for (const u of model.unsupportedCustomProps || []) skips.push({ file: u.prop, reason: u.reason, detail: `declared in ${describeDeclarations(u.declarations)}; ${u.detail} — not recorded in the identity` })
  // Issue #151 — shadcn/Tailwind HSL-channel recognition, corroborated (never fabricated).
  // A custom property holding bare HSL channels (`--primary: 142 71% 29%`) is only a
  // colour once the source actually composes it via `hsl(var(--primary))`. We rewrite such
  // a value IN PLACE to its composed `hsl(H S% L%)` form ONLY when BOTH hold: (1) it is
  // shaped like HSL channels (HSL_CHANNELS_RE — `%` on S and L required, so `--x: 1 2 3`
  // never qualifies), AND (2) its name is genuinely composed via `hsl(var(--name))`
  // somewhere in scanned source (the corroboration set). The composed form is a real
  // recognized colour (`isColorForm`/`isValidColorValue`), so it flows through the
  // EXISTING palette path unchanged and `model.mjs` resolves it to a canonical hex (via
  // `normColor`'s new hsl→hex support) into paletteValues/paletteNameByValue — no second
  // colour path. A bare-channel value whose name is NOT corroborated is left byte-for-byte
  // as-is and still lands in `unclassified-value` below: the zero-FP guarantee is
  // structural, not a tuning knob.
  const hslChannelVars = scanHslVarCorroboration(ROOT, cfg, skips)
  const composeHslChannels = (name, val) => (hslChannelVars.has(name) ? hslChannelsAsColor(val) ?? val : val)
  for (const [name, val] of Object.entries(varValues)) varValues[name] = composeHslChannels(name, val)
  // Issue #175 — canonicalize the modern colour functions (oklch/oklab/lch/lab/hwb/
  // color) to the ONE documented normalisation (core/color-forms.mjs: lowercase,
  // collapsed whitespace, ` / ` alpha separator) at the moment they are captured, so the
  // string written into identity.yaml is the same string every later comparison uses —
  // `OKLCH( 0.70  0.10 150 / 50% )` and `oklch(0.70 0.10 150 / 50%)` are one token, not
  // two. Nothing else is touched: `normalizeColorFn` returns null for hex and for
  // rgb()/hsl(), which keep byte-for-byte the treatment they had before this issue.
  for (const [name, val] of Object.entries(varValues)) {
    const canon = normalizeColorFn(val)
    if (canon) varValues[name] = canon
  }
  // Issue #262 — a custom property defined MORE THAN ONCE with different values (a theme
  // override under `.dark`, a media query, a second file, a fallback pair in one block).
  // `varValues` holds one value per name, the last declared, exactly as before — it is
  // what every axis below reads, so no existing identity moves. The other values used to
  // be invisible: nothing said the identity recorded one theme's value out of several, or
  // that an earlier definition was an alias `dna check`'s alias scan still counts. Each
  // such name is recorded here with every OTHER value and where it is declared, and
  // reported on the summary line, in a named block (`runStart`) and as
  // `structured.redefinedTokens`. Values are compared the way the identity diff compares
  // them (`valuesRenderEquivalent`), after the same two rewrites `varValues` gets above,
  // so `#FFF` re-declared as `#ffffff` — or the same value under five selectors — is not
  // a second value and is not reported. Issue #263 — and two declarations that differ only
  // in spelling are not two values either: `var(--x)` / `var( --x )`, `red` / `RED`
  // (`declaredValuesEquivalent`, core/identity.mjs — which claims nothing dna's existing
  // normalisation does not: `rgb(255, 0, 0)` and `#ff0000` are still two values here, as
  // they are for `dna check` and `dna resolve`). Whatever the name becomes below (a palette entry,
  // a scale step, a skip), the report is the same: it is about the declarations.
  // Issue #288 — "the value read" is the definition `chooseDefinition` picked: the last
  // declared, or the one a `tokenScopes.prefer` scope declares. Every OTHER definition is
  // still compared and listed. With the key set each record also says which rule chose
  // (`reason`, and `preferred`: the entry that matched); without it the records are
  // exactly what they were.
  const asRecorded = (name, def) => {
    if (def.interpolated) return def.value
    const composed = composeHslChannels(name, def.value)
    return normalizeColorFn(composed) || composed
  }
  // (#349: the grouping is `redefinedRecords`, core/token-scopes.mjs — the one `dna doctor`'s
  // `token-scopes` line reads too)
  // Issue #358 — `darkApplied`: the dark-mode rule changed the choice of at least one property
  // (its last definition sits under the declared dark-mode variant and another does not), so
  // the reports state that rule and each such row says which value it passed over. Without
  // that, every report is exactly what it was (no dark variant, or no property defined both
  // in and out of it).
  const darkVariant = model.darkVariant
  const darkApplied = [...varChosen].some(([name, c]) => c.reason === OUTSIDE_DARK_MODE && !parseFailedNames.has(name))
  const redefinedTokens = redefinedRecords(varDefinitions, { choose: (name) => varChosen.get(name), key: asRecorded, same: declaredValuesEquivalent, skip: (name) => parseFailedNames.has(name) })
    .map(({ name, value, context, file, line, reason, entry, passed, others }) => ({ name, value, context, file, line, ...(tokenScopes.configured || darkApplied ? { reason, ...(entry ? { preferred: entry } : {}), ...(passed ? { passed } : {}) } : {}), others }))
  redefinedTokens.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
  // Issue #358 — what the dark-mode rule did, when it did something or when a redefined
  // property's choice could depend on a `darkMode` dna could not read: `{ variant, selector,
  // config, declared, notRead, applied }`. Absent otherwise.
  const darkModeReport = darkApplied || (darkVariant?.notRead && redefinedTokens.length)
    ? { variant: darkModeVariantText(darkVariant), selector: darkVariant.selector, config: darkVariant.config, declared: darkVariant.declared, notRead: darkVariant.notRead, applied: darkApplied }
    : null
  // Issue #349 — with no `tokenScopes` key the warning and `structured.tokenScopesHint` name
  // the exact config that would read another value (`preferSuggestions`): each entry with the
  // properties it changes, each value no one-entry list reads, and the entry that keeps the
  // values read now. Absent with the key set (the key's own report says what it does) and
  // when nothing is redefined.
  const tokenScopesHint = !tokenScopes.configured && redefinedTokens.length
    ? preferSuggestions(redefinedTokens, varDefinitions, { current: (name) => varChosen.get(name).def, key: asRecorded, same: declaredValuesEquivalent, dark: darkVariant })
    : null
  const tokenScopesHintOut = tokenScopesHint ? { ...tokenScopesHint, lines: tokenScopesHintLines(tokenScopesHint, hintWhere(configPath)) } : null
  // Issue #288 — what the `tokenScopes` key did, so none of it is silent (absent without
  // the key): the entries in use; `problems`, each part of the key that cannot do what
  // its author meant; `unmatched`, each entry no declaration in the token sources sits
  // in; and `outsidePreferred`, each property NO preferred scope declares — it is still
  // read, as its last declaration, and named here with where that is.
  const pathWarnings = scopeProblems(ROOT, cfg) // #299
  const tokenScopesReport = tokenScopes.configured ? {
    prefer: tokenScopes.prefer.map((e) => e.text),
    problems: tokenScopes.problems,
    unmatched: tokenScopes.prefer.filter((e) => ![...varDefinitions.values()].some((defs) => defs.some((d) => scopeMatches(d.segments, e)))).map((e) => e.text),
    outsidePreferred: !tokenScopes.prefer.length ? [] : [...varChosen].filter(([name, c]) => c.reason !== TOKEN_SCOPES_PREFER && !parseFailedNames.has(name))
      .map(([name, c]) => ({ name, context: c.def.context, file: c.def.file, line: c.def.line, ...(darkApplied ? { reason: c.reason, ...(c.passed ? { passed: c.passed } : {}) } : {}) })).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)),
  } : null
  // Fabrication guard (issue #111, bug 1): a candidate palette entry whose value isn't a
  // real recognized color form never enters `palette` — it's reported as a skip (the
  // existing #105/#107/#109 mechanism, same `{ file, reason, detail }` shape, `file` here
  // being the token name since extraction has no per-declaration source file to point at
  // once values are merged across tokenSources) rather than written to identity.yaml
  // looking like a verified token.
  // Issue #124 — declared scale (spacing/radius) bucket: a custom property that
  // correctly fails `isValidColorValue` (per #111) but IS a real, well-formed length
  // (px/rem/pt/unitless — `isValidLengthValue`, reusing `toPx()`) is DECLARATION-
  // origin data, same as a palette entry, so it gets its own correctly-typed home rather
  // than being discarded as a color-rejection. Collected alongside the palette filter
  // below (same source loop, same `model.colorTokens ∩ model.varDefs` candidate set —
  // every custom property is a palette candidate per model.mjs's "custom-property names
  // double as valid color token names" comment) so a value is captured into exactly one
  // bucket: palette (valid color), declaredScale (valid length, not a color), or skipped
  // (neither — genuinely unclassifiable, e.g. a font-family string or a keyword).
  const declaredScale = []
  // Issue #140 — routed lengths, collected here (name-prefix decides WHICH scale) and
  // merged into the real `type`/spacing/radius extraction below, at the point each of
  // those sections is actually built. `routedRadius` merges into `mergedRadiusPxCounts`
  // BEFORE that map's idiom-vs-scale threshold split runs (below), so a routed value
  // like `--border-radius-full: var(--scale-full)` (999px) is credited as a genuinely
  // OBSERVED idiom rather than falling back to "seeded default — not observed" — the
  // sub-bug this issue also reports, which was really just a symptom of the value never
  // reaching this code path at all.
  const routedType = []       // [name, px]
  const routedSpacingPx = []  // px
  const routedRadius = []     // [name, px]
  const palette = [...model.colorTokens].filter((n) => model.varDefs.has(n)).filter((n) => {
    // Issue #200 (item 2) — this name's OWN declaration lived in a file whose parse
    // failed; there is no real value to report, and the `var(--n)` fallback below exists
    // for a genuinely different case (an out-of-scope reference), not this one. Already
    // recorded in the `parse-error` skip bucket by `cssVarValues` — no second skip here.
    if (parseFailedNames.has(n)) return false
    // Issue #237 — declared with a preprocessor-interpolated value: no literal to classify.
    if (interpolatedVars.has(n)) {
      skips.push({ file: `--${n}`, reason: 'unclassified-value', detail: `preprocessor interpolation, known only after compilation: ${JSON.stringify(interpolatedVars.get(n))}` })
      return false
    }
    const v = varValues[n] ?? `var(--${n})`
    // Issue #140 — classify by the RESOLVED (terminal) value, not by reference syntax:
    // `isValidColorValue(v)` alone would accept ANY `var(--x)` unconditionally, which is
    // exactly the bug (a length-valued alias written as a var() reference was always
    // misclassified as a color). `resolveAlias` walks the chain to what the value
    // actually resolves to; `isValidColorValue(terminal)` then covers three cases
    // correctly: a literal color, a chain that resolves all the way to a literal color,
    // and a reference that couldn't be resolved in scope (still in `var(...)` form,
    // matched by `VAR_REF_RE`) — preserving the old "can't prove otherwise" fallback for
    // aliases pointing outside the scanned tokenSources.
    const terminal = resolveAlias(v, varValues)
    if (isValidColorValue(terminal)) return true
    // #663 — a Tailwind 4 `@theme` type size or radius step (`--text-sm`, `--radius-lg`): recorded on
    // its axis under its theme key (a type token of the model; a declared radius step, below), not
    // routed by its name as a usage-counted value
    const px = model.declaredLength(n, terminal) // #3: a plain length, or a constant `calc()`
    if (model.theme4Lengths?.has(n) && px != null) return false
    if (px != null) {
      const target = routeLengthByName(n)
      if (target === 'type') { routedType.push([n, px]); return false }
      if (target === 'spacing') { routedSpacingPx.push(px); return false }
      if (target === 'radius') { routedRadius.push([n, px]); return false }
      // No known name prefix — falls through to the existing declaredScale fallback
      // (issue #124) rather than being guessed into a scale it might not belong to.
      declaredScale.push([n, isValidLengthValue(terminal) ? terminal : `${px}px`, px])
      return false
    }
    // Issue #275 — relative colour syntax is computed, never a palette value. A paren-free
    // one (`--x: rgb(from #123456 r g b)`) used to pass the colour test and enter the palette;
    // it is now this skip, and its reason says what it is rather than "not a colour".
    if (isRelativeColorSyntax(stripCssComments(terminal))) { // #320: a comment inside it is not part of it
      skips.push({ file: `--${n}`, reason: 'unclassified-value', detail: `relative colour syntax (${RELATIVE_COLOR_REASON}) — a colour computed from another colour, never a palette value: ${JSON.stringify(v)}` })
      return false
    }
    // Neither a valid color NOR a valid length — genuinely unclassifiable (issue #124):
    // a font-family string, a keyword, `calc()`, etc. Distinct reason from
    // 'invalid-color-value' so the report doesn't imply "this should have been a color
    // and wasn't" for a value that was never a color candidate in the first place.
    skips.push({ file: `--${n}`, reason: 'unclassified-value', detail: `not a recognized color form or length: ${JSON.stringify(v)}` })
    return false
  })

  // Issue #328 — DTCG colour tokens: declared palette entries of their own, never CSS custom
  // properties (`varValues`, `varDefs` and every CSS rule above stay CSS-only). A name a CSS
  // custom property also declares is not among `dtcgRecordable` (core/model.mjs): that one
  // entry is the CSS one, noted or named as a conflict there.
  const dtcgPalette = dtcgRecordable.filter((t) => t.axis === 'palette')
  // (the model records the DTCG token when the custom property's own value is not one it reads
  // — bare HSL channels, say; when this run composes it into a colour, the name is still ONE
  // entry: the DTCG one, as `dna check` reads it)
  for (const t of dtcgPalette) { const i = palette.indexOf(t.name); if (i !== -1) palette.splice(i, 1) }
  // Issue #663 — the Tailwind theme's colours and radius steps (core/theme-tokens.mjs): declared
  // entries under their theme keys, recorded the way a DTCG token is, so they join `dtcgPalette` /
  // `dtcgRadius` (each carries `theme: true`; the DTCG report and counts leave them out). A name a
  // CSS custom property or a DTCG token already records is that entry, and the theme value is
  // named. While the config is not loaded (or the section not read), the theme entries the previous
  // identity recorded are carried forward (#253's rule), flagged, never removed.
  const themeTokens = themeDeclaredTokens(model, { palette: new Set([...palette, ...dtcgPalette.map((t) => t.name)]), radius: new Set(dtcgRecordable.filter((t) => t.axis === 'radius').map((t) => t.name)) })
  const themeCarried = [
    ...(themeUnread.palette ? carriedThemeTokens(cfg.identity, 'palette', themeUnread.palette.file).filter((t) => !palette.includes(t.name) && !dtcgPalette.some((d) => d.name === t.name)) : []),
    ...(themeUnread.radius ? carriedThemeTokens(cfg.identity, 'radius', themeUnread.radius.file).filter((t) => !dtcgRecordable.some((d) => d.axis === 'radius' && d.name === t.name) && !themeTokens.radius.some((r) => r.name === t.name)) : []),
  ]
  dtcgPalette.push(...themeTokens.palette, ...themeCarried.filter((t) => t.axis === 'palette'))

  // OBSERVED colours — the same shape as type extraction, because the two extractors
  // must agree about what a source is: palette-from-declarations-only + type-from-usage
  // meant a colour used twice but declared nowhere (#fff, on nearly every real project)
  // never entered the palette and was then flagged in the code it was extracted from.
  // Surface, never drop: observed colours enter the draft annotated for review.
  const declaredValues = new Set(Object.values(varValues).filter((v) => /^#/.test(v)).map((v) => v.toLowerCase()).map((v) => v.length === 4 ? '#' + [...v.slice(1)].map((c) => c + c).join('') : v))
  // Issue #229 — "already declared" is asked on the NORMALIZED colour form (`normColor`,
  // the comparison every other colour check in this file uses: case, short-hex expansion,
  // hsl→hex), over each declared value's resolved terminal, in addition to the raw-hex set
  // above. A palette entry declared as `hsl(…)`/`#ABC` and used literally as its hex was
  // otherwise re-listed as "declared nowhere". And it is no longer silent: every observed
  // value skipped because the palette already holds it is COUNTED (`coveredByDeclared`),
  // reported on the summary line and in the structured output — see `observedCovered`.
  const declaredNormByValue = new Map()
  for (const n of palette) {
    const terminal = resolveAlias(varValues[n] ?? `var(--${n})`, varValues)
    if (!isColorForm(terminal)) continue
    const norm = colorKey(terminal)
    if (!declaredNormByValue.has(norm)) declaredNormByValue.set(norm, n)
  }
  for (const t of dtcgPalette) { const norm = colorKey(t.resolves); if (!declaredNormByValue.has(norm)) declaredNormByValue.set(norm, t.name) } // #328
  const isDeclaredValue = (full) => declaredValues.has(full) || declaredNormByValue.has(colorKey(full))
  const coveredByDeclared = new Set()
  // Issue #158 — the seed must be loaded BEFORE the per-axis preservation lookups further
  // down, since rule 2 of `adoptedEntriesOf` asks whether a live seed rule governs each
  // prior entry. Issue #230 — loaded here, ahead of the observed-colour scans (read-only,
  // pushes no skip), so a NON-hex observed value can be checked against the adopted
  // palette at the moment it is routed: one that `dna allow` already adopted is counted as
  // covered, not reported as a skip telling the human to adopt what they already adopted.
  // Issue #399 — a configured seed that is a directory or cannot be read stops the run here, by
  // name, before anything is written (`runStart` writes only from a draft); one that does not
  // exist goes on with no seed rules and is named (`seedMissing`, `logSeedWarnings`).
  let seedRead
  try { seedRead = loadSeed(ROOT, cfg.provenanceSeed) } catch (e) {
    if (!(e instanceof SeedUnreadableError)) throw e
    const message = `${e.message} — nothing was written`
    console.error(`✗ ${message}`)
    return { status: 'error', message }
  }
  const { entries: seed, malformed: seedMalformedLines, invalid: seedInvalidLines = [], missing: seedMissing } = seedRead
  // Issue #362 — the seed the identity on disk was written under (its `history` block): an
  // entry holding THAT seed's stamp is still the seed's after the seed file is edited.
  const priorSeed = historySeed(cfg.identity)
  const adoptedColorEntries = adoptedEntriesOf(cfg.identity?.palette, seed, 'palette.', priorSeed)
  const adoptedColorNames = new Set(adoptedColorEntries.map(([n]) => n))
  const adoptedNormByValue = new Map()
  // Issue #275 — an adopted entry holding relative colour syntax (`dna allow color` accepted a
  // paren-free one before #275). It is kept — nothing removes an adopted entry — but it is no
  // palette value any more (core/model.mjs leaves it out), so it legalises nothing: said here
  // by name, and on the entry's line (`RELATIVE_ENTRY_NOTE`).
  for (const [n, e] of adoptedColorEntries) if (isRelativeColorSyntax(String(e.value)))
    skips.push({ file: `palette.${n}`, reason: 'unclassified-value', detail: `adopted value ${JSON.stringify(String(e.value))} is relative colour syntax (${RELATIVE_COLOR_REASON}) — a colour computed from another colour, never a palette value: it matches nothing and legalises nothing. Kept because it is adopted; delete the entry` })
  // #692 — only an adopted entry legal in every file covers a value: one scoped to some files
  // (`in: "<paths>"`) never removes the entry that keeps the value legal everywhere else
  for (const [n, e] of adoptedColorEntries) {
    if (scopeOfEntry(e)?.paths) continue
    const norm = colorKey(String(e.value))
    if (!adoptedNormByValue.has(norm)) adoptedNormByValue.set(norm, n)
  }
  // Issue #757 — and it is not made legal in every file either. A value only a scoped entry holds,
  // seen in usage, gets no entry of its own (that one has no `in`): `heldInSomeFiles` says so, and
  // records it for the report. Not for a value the previous identity holds for every file (#692),
  // nor for one any definition in the token sources holds (core/declared-values.mjs): only a value
  // that comes from usage alone is left out, and in doubt it is recorded.
  const writtenBack = new Set([
    ...adoptedColorEntries.map(([n]) => 'palette.' + n),
    ...[['scales.type.', cfg.identity?.typeEntries], ['scales.radius.', cfg.identity?.radiusEntries], ['fonts.', cfg.identity?.fonts]].flatMap(([prefix, map]) => adoptedEntriesOf(map, seed, prefix, priorSeed).map(([n]) => prefix + n)),
    ...adoptedEntriesOf(cfg.identity?.spacingScaleAdopted, [], 'scales.spacingObserved.', []).map(([n]) => 'scales.spacingScaleAdopted.' + n),
  ])
  const scopedKept = scopedEntries(cfg.identity).filter((e) => writtenBack.has(e.rule))
  const scopedHoldersOf = scopedOnlyHolders(cfg.identity, scopedKept)
  const bareUsageFiles = new Map() // `axis:key` (as `reviewTally`) → the files using it on a line no ignore covers
  const scopedNotRecorded = new Map() // `axis:key` → { axis, value, allowedBy, usedOutside }
  let declaredHere = null
  const heldInSomeFiles = (block, value, key, moreFiles = []) => {
    const entries = scopedHoldersOf(block, value)
    if (!entries.length) return false
    declaredHere ??= declaredInSources({ files: expandTokenSources(cfg.tokenSources, ROOT).files, root: ROOT, model: modelNoIdentity, cfg, unread: themeUnread })
    if (declaredHere(entries[0].axis, value)) return false
    if (!scopedNotRecorded.has(key)) {
      const files = new Set([...(bareUsageFiles.get(key) ?? []), ...moreFiles].map((f) => f.split(path.sep).join('/')))
      scopedNotRecorded.set(key, {
        axis: entries[0].axis, value,
        allowedBy: entries.map((e) => ({ rule: e.rule, name: e.name, in: e.paths })),
        usedOutside: [...files].filter((f) => !entriesCovering(entries, f).length).sort(),
      })
    }
    return true
  }
  const coveredByAdopted = new Set()
  const observed = new Map()
  // Issue #316 — observed hex values grouped by `colorKey`, so the opaque spellings of one colour
  // (`#336699`, `#336699FF`, `#369f`) are ONE observed entry, as they are one colour to `dna
  // check`. `colorKey` → (spelling → count), spellings in the order first seen. `observed`
  // (spelling → count) is built from it once every scan has run: each group's stored spelling
  // is its most frequent one, on a tie the smallest by code unit (never the walk order, which
  // differs between filesystems); the count is the group's total; the other
  // spellings are named on the entry (`observedSpellings`). Translucent spellings have keys of
  // their own and stay separate entries.
  const observedGroups = new Map()
  const observedSpellings = new Map() // stored spelling → the other spellings it stands for
  // Issue #316 — an `unnamable-observed-color` skip whose value is an opaque spelling of an
  // OBSERVED hex (`rgb(51,102,153)` beside a used `#336699`): settled after the scans, when the
  // observed hexes are known — the skip is taken back and the value counted as covered.
  const unnamableSkip = new Map() // value → its skip record
  const coveredByObserved = new Map() // value → the stored spelling of the observed entry
  // Issue #230 — ONE routing decision for an observed colour value, shared by the CSS scan
  // and the JS/TS pass below, so the two extractors cannot treat the same value
  // differently. Already declared → counted as covered. Not a recognized colour form →
  // never enters the artifact (#111/#113 layer 3). Hex → an observed palette candidate
  // (named further down). Non-hex (`rgba()`, `oklch()`, …) → never auto-named (#175: a
  // hue name is read from hex channels); counted as covered when an adopted entry already
  // holds it, otherwise a named `unnamable-observed-color` skip the headline reports —
  // `dna check` keeps flagging the literal in its source, so nothing about it is silent.
  // (An adopted HEX value still enters `observed` and is filtered out below: `observed` is
  // also the "still observed in source" signal for the adopted entries' annotation.)
  const siteOf = makeSiteReader(cfg, model)
  // Issue #359 — the review rule's usage half (core/backlog.mjs): every usage this run counts
  // for a `seen N×` note is told to `seeUsage` where it is counted, with whether a ds-lint-ignore
  // WITH a reason covers it for a rule that flags it. Asked as `dna doctor` asks it: of the
  // project as recorded (`model`, the identity on disk, if any) and as it is with no
  // observation recorded (`modelNoIdentity`; `fontFamilies` empty, so a font usage is judged by
  // `font-family-allowlist` as it is before its family is recorded; families as the config
  // lists them). A usage handed no item (a routed custom property) is never decided.
  const FONT_RULE = 'font-family-allowlist'
  const reviewRules = { ...cfg.rules, [FONT_RULE]: cfg.rules?.[FONT_RULE] ?? DEFAULT_CONFIG.rules[FONT_RULE] }
  const configuredFamilyList = cfg.rules?.['color-family-allowlist']?.allowedFamilies ?? []
  const ruleBase = { ...cfg, typographyAllow: cfg.rules?.['typography-role']?.allowFiles ?? [], hasTypeScale: Object.keys(cfg.identity?.type ?? {}).length > 0 }
  const cfgRecorded = { ...ruleBase, allowedFamilies: new Set(cfg.identity?.families?.length ? cfg.identity.families : configuredFamilyList) }
  resolveSpacingRule(cfgRecorded, model)
  const modelUnrecorded = { ...modelNoIdentity, readFonts: true, fontFamilies: new Map() }
  const cfgUnrecorded = { ...ruleBase, rules: reviewRules, allowedFamilies: new Set(configuredFamilyList) }
  resolveSpacingRule(cfgUnrecorded, modelUnrecorded)
  const decideUsage = makeDecisionReader(makeSiteReader, [{ cfg: cfgRecorded, model }, { cfg: cfgUnrecorded, model: modelUnrecorded }])
  const reviewTally = new Map() // `axis:key` → { seen, decided, reasons }
  // A count with no checker item behind it — a routed custom property (`--spacing-xs:
  // var(--scale13)`, a declaration), a `--h1-font-size` definition — is no usage the checker
  // reads, so `dna doctor` (which counts the checker's items) cannot see it: it is not asked
  // here either, and the two count the same usages. The note's `seen N×` still counts it.
  // #692 (E6) — a first `dna start` with no config reads with the old engine's built-in rules, so on
  // the learned engine no rule it runs flags the value and no ignore is seen as covering it: there,
  // an ignore naming a rule of the usage's axis (or every rule) covers it, as `dna check` will read it
  const ignoreFallback = currentEngine(cfg) === 'learned' && (cfg.rules?.[UNUSUAL]?.severity ?? 'off') === 'off'
  const ignoreNamesOf = (kind) => [NEAR_MISS, UNUSUAL, RAW_VALUE, 'prefer-token-class', ...Object.keys(OLD_RULE_AXES).filter((r) => OLD_RULE_AXES[r].includes(kind))]
  const ignoreTexts = new Map() // file → { lines, blocks } | null (no ignore in it)
  const onIgnoredLine = (file, src, it) => {
    if (!ignoreTexts.has(file)) { const lines = src.includes('ds-lint-ignore') ? src.split('\n') : null; ignoreTexts.set(file, lines && { lines, blocks: parseBlocks(lines).blocks }) }
    const f = ignoreTexts.get(file)
    if (!f || it.line == null) return false
    const names = ignoreNamesOf(it.kind)
    return !!(matchIgnore(names, f.lines[it.line - 1] || '', f.lines[it.line - 2] || '') || matchBlock(names, it.line, f.blocks))
  }
  const seeUsage = (key, file, src, it) => {
    if (!it) return
    const v = decideUsage(file, src, it)
    const verdict = v.ignored || !ignoreFallback ? v : { ...v, ignored: onIgnoredLine(file, src, it) }
    tallyUsage(reviewTally, key, verdict)
    if (scopedKept.length && !verdict.ignored) { if (!bareUsageFiles.has(key)) bareUsageFiles.set(key, new Set()); bareUsageFiles.get(key).add(file) } // #757
  }
  // Issue #692 (E6) — a value seen ONLY where a ds-lint-ignore covers it (every counted usage
  // tallied, and every one ignored — with a reason or without) is not recorded: an ignore is a
  // one-line exception, and an identity entry made from it would make the value legal in every
  // file. Named as a skip (`IGNORED_ONLY`), with the command that keeps it for the files that
  // use it. A value with one usage no ignore covers is recorded as before.
  const ignoredOnly = (key, count) => { const t = reviewTally.get(key); return !!t && count > 0 && t.seen > 0 && t.ignored === t.seen && t.seen >= count }
  const notRecordedIgnored = (shown, keep, count) => skips.push({
    file: shown,
    reason: IGNORED_ONLY,
    detail: `seen ${count === 1 ? 'once' : `${count}×`} in usage, every use on a line a ds-lint-ignore covers — not recorded: an ignore is a one-line exception and never adds to the identity (an entry made from it would be legal in every file). To keep it for the files that use it: ${keep}`,
  })
  const unnamableSites = new Map() // #289 — non-hex observed value → every site it was seen at
  // Issue #275 — a relative colour seen in usage that HOLDS a colour literal (its origin
  // `#123456`, a `var()` fallback, a colour call as its origin). Before #275 that literal was
  // observed as a colour of its own (an observed palette entry, or an unnamable skip), and
  // `dna check` flagged it; now nothing inside a relative colour is a literal, for either
  // tool. So the value that stopped being observed is named, once per distinct text, with
  // where it was seen — never just gone from the palette on the next `--force`. A relative
  // colour holding no literal (`oklch(from var(--b) l c h)`, `rgb(from red r g b)`) was never
  // observed and is not listed: `dna check` accounts for every one under relative-color-syntax.
  const relativeSeen = new Map()
  const routeRelativeColor = (text, file, line) => {
    const held = [...new Set(colorLiteralsHeldBy(text))] // at any depth: a nested relative colour's origin too
    if (!held.length) return
    const sites = relativeSeen.get(text)
    if (sites) { if (!sites.includes(`${file}:${line}`)) sites.push(`${file}:${line}`); return } // each site once
    const list = [`${file}:${line}`]
    relativeSeen.set(text, list)
    skips.push({
      file: text,
      reason: RELATIVE_COLOR_REASON,
      get detail() { return `seen in usage (${list.slice(0, 3).join(', ')}${list.length > 3 ? ` and ${list.length - 3} more` : ''}) — a colour computed from another colour, so dna records no value for it, and ${held.join(', ')} inside it is not an observed colour either; \`dna check\` reports it under ${RELATIVE_COLOR_REASON}` },
    })
  }
  const routeObservedColor = (full, site) => {
    if (isDeclaredValue(full)) { coveredByDeclared.add(full); return }
    if (!isValidColorValue(full)) return
    if (!isHexColor(full)) {
      if (adoptedNormByValue.has(colorKey(full))) { coveredByAdopted.add(full); return }
      const sites = unnamableSites.get(full) ?? []
      unnamableSites.set(full, sites)
      if (site) sites.push(site)
      const adopt = `adopt it deliberately with \`dna allow color ${JSON.stringify(full)} --as <name> --why <reason>\``
      const skip = {
        file: full,
        reason: 'unnamable-observed-color',
        detail: `observed in usage but dna cannot derive a colour name from it (no conversion to hex — see README "Colour forms"); ${adopt}`,
        adopt, sites,
      }
      skips.push(skip)
      unnamableSkip.set(full, skip)
      return
    }
    const key = colorKey(full)
    const group = observedGroups.get(key) ?? new Map()
    observedGroups.set(key, group)
    group.set(full, (group.get(full) || 0) + 1)
  }
  const outsideSourceProps = new Map() // #674 — name → its definitions in stylesheets no token source covers
  for (const fp of includeWalk(ROOT, cfg)) {
    if (lintsAsStylesheet(path.relative(ROOT, fp), cfg)) { // #234: every stylesheet type `dna check` lints, not `.css` alone
      // usage only: an AST walk, not a text scan (issue #113 — the same fabrication
      // class #111 fixed for the declared side). A raw-text hex regex over the whole
      // file matches comments, `url(#id)` SVG fragment ids, and quoted string
      // contents as if they were real color usage — none of them are. Mirrors
      // cssVarValues's postcss.parse()-then-walkDecls() pattern exactly.
      const txt = safeRead(ROOT, fp, skips)
      if (txt == null) continue
      let cssRoot
      try { cssRoot = parseStylesheet(fp, txt) }
      catch (err) { skips.push({ file: path.relative(ROOT, fp), reason: 'parse-error', detail: err.message }); continue }
      // Issue #674 — a custom property this stylesheet defines that NO token source declares is
      // neither a declaration dna reads nor usage: kept here, so a theme `var()` naming it and a
      // previous palette entry it still holds are named, never dropped in silence (TL-210)
      for (const def of customPropDefinitions(fp, cssRoot, path.relative(ROOT, fp))) {
        if (model.propDefinitions && !model.propDefinitions.has(def.name)) { if (!outsideSourceProps.has(def.name)) outsideSourceProps.set(def.name, []); outsideSourceProps.get(def.name).push(def) }
      }
      walkStyleDecls(fp, cssRoot, (decl) => {
        if (isCustomPropDecl(decl.prop)) return // declared palette, not usage — handled by cssVarValues above
        if (hasInterpolation(fp, decl.value)) return // #237: an interpolated value is not a literal
        if (COLOR_UNSAFE_PROPS.has(decl.prop.toLowerCase())) return
        const hexSeen = new Map()
        const hexRouted = [] // #359 — each hex usage, in order, for the review tally below
        // Issue #242 — only a hex that is a colour LITERAL: an operand of colour
        // arithmetic (`(#ff001c + #111)`, `@a + #111`), an argument of a preprocessor
        // colour function (`darken(#123, 10%)`) or of a colour function carrying a
        // preprocessor variable (`rgba(#fff, $a)`) is not the colour used here.
        // Issue #247 — the hex literals come from `colorLiteralOccurrences`, the very
        // function `dna check`'s classifier takes its colour literals from (url() bodies
        // and quoted strings masked, expressions excluded), in source order as before.
        // An invalid-length hex (`#12345`) is no longer matched here at all; it never
        // entered `observed` before either (`routeObservedColor` rejects it).
        for (const occ of colorLiteralOccurrences(decl.value)) {
          if (occ.text[0] !== '#') continue
          const hex = occ.text.toLowerCase()
          const full = hex.length === 4 ? '#' + [...hex.slice(1)].map((c) => c + c).join('') : hex
          hexSeen.set(full, (hexSeen.get(full) || 0) + 1)
          // Layer 3, the general guard (inside `routeObservedColor`): even after the AST
          // walk + sanitization, only a recognized color form ever enters the observed
          // collection — this is what protects against a currently-unforeseen fifth vector.
          routeObservedColor(full)
          hexRouted.push(full)
        }
        // Issue #230 — the hex text scan above only ever saw `#…`, so a non-hex colour
        // literal (`color: rgba(…)`, an `rgba()` in a `border`/`box-shadow` layer, an
        // `hsl()`/`oklch()` gradient stop) vanished here while `dna check` flagged it.
        // The declaration is now ALSO classified by the checker's own code
        // (`classifyCssDecl`, the per-declaration step of the postcss resolver), and
        // every colour literal it yields is routed like any other observed value.
        // No double counting: per declaration, a value is routed only as many times
        // as the checker saw it BEYOND what the hex scan already routed, so a hex the
        // two both see counts once, and a hex-only project's counts (and therefore its
        // identity and output) are exactly what they were. The hex pass is kept ahead
        // of the classifier's items so the order in which hex values enter `observed`
        // (source order) is unchanged. Issue #247 — the checker now reads a colour
        // literal in every property and position this pass sees one (both read
        // `colorLiteralOccurrences`), so nothing this pass routes is unread by
        // `dna check`; test/check-colour-coverage.test.mjs asserts the two sets equal.
        const checkerSeen = new Map()
        for (const it of classifyCssDecl(decl.prop, decl.value, model, { file: path.relative(ROOT, fp), line: decl.source?.start?.line ?? 1 })) {
          if (it.kind === 'color' && it.hex) checkerSeen.set(it.hex, [...(checkerSeen.get(it.hex) || []), it])
          if (it.computed === RELATIVE_COLOR_REASON) routeRelativeColor(it.value, it.file, it.line)
        }
        // #359 — the n-th hex usage of a value is the checker's n-th item for it (the two read
        // the same literals, #247); a hex the checker has no item for is a usage no ignore reaches
        const nth = new Map()
        for (const full of hexRouted) {
          const i = nth.get(full) ?? 0
          nth.set(full, i + 1)
          seeUsage(`palette:${colorKey(full)}`, path.relative(ROOT, fp), txt, checkerSeen.get(full)?.[i] ?? null)
        }
        for (const [full, items] of checkerSeen) for (let i = hexSeen.get(full) || 0; i < items.length; i++) {
          routeObservedColor(full, isHexColor(full) ? null : siteOf(path.relative(ROOT, fp), txt, items[i]))
          if (isHexColor(full)) seeUsage(`palette:${colorKey(full)}`, path.relative(ROOT, fp), txt, items[i])
        }
      })
    }
  }
  // JS/TS extraction (issue #115) — single pass over JS/TS/JSX/TSX source for the full IR
  // the resolver already returns, not just Tailwind color families (see
  // jsTsExtractedItems's comment). Colors without a family route into the SAME `observed`
  // map/`declaredValues`/`isValidColorValue` gate the CSS scan above just populated, so a
  // color declared in CSS and also used as a Tailwind arbitrary literal is counted once
  // (declaredValues.has(full) already skips it), and a color observed in both CSS and
  // JS/TS usage merges into one entry with a combined count rather than two separate rows.
  const fontModel = { ...model, readFonts: true } // #284: this scan reads font usages whether or not the identity has a `fonts` block yet
  const jsts = jsTsExtractedItems(ROOT, cfg, fontModel, skips, siteOf, seeUsage)
  for (const it of jsts.relativeItems) routeRelativeColor(it.value, it.file, it.line)
  for (const it of jsts.colorItems) {
    const full = it.hex
    if (!full) continue
    // Issue #175 — an OBSERVED colour is given a readable name (`green-dark`) so the
    // human's review pass is a one-second decision, and that name is derived from the
    // colour's channels, which `hueName` reads straight out of a HEX string. A non-hex
    // literal (`bg-[oklch(0.7_0.1_150)]`, and equally `bg-[rgb(0_0_0)]` — this was
    // already wrong before the modern forms were recognized) has no hex dna will claim,
    // so naming it would fabricate a hue out of `NaN` — it produced entries like
    // `red: { value: "oklch(0.7 0.1 150)" }` for a green. The value is NOT dropped
    // silently, which would be the opposite failure: it is recorded as a named skip the
    // headline reports, and `dna check` still flags the literal in the source it came
    // from, so nothing about it is invisible. Since #230 that decision lives in
    // `routeObservedColor`, shared with the CSS scan above.
    routeObservedColor(full, jsts.colorSites.get(it))
  }
  // (Observed colours are NAMED further down, once the adopted palette entries are known —
  // issue #229: the names must avoid every key the palette block will hold.)
  // Issue #140 — routed length-valued semantic aliases (e.g. `--font-size-body-md:
  // var(--scale400)`) merge in here, alongside the Tailwind-theme-sourced entries —
  // same [name, px] shape, so the rest of the type pipeline (typeFinal filter, YAML
  // render, structured.typeScale) needs no further changes to pick them up.
  //
  // Issue #229 — merged BY NAME. On a `--force` run `model.fontTokens` already holds the
  // previous identity's `scales.type` entries (buildModel folds them back in), so a routed
  // entry written last run arrived twice and was rendered twice: a duplicate key in the
  // file, the exact shape this issue makes the parser report. A routed value replaces a
  // same-named entry that came only from that fold (the fresh declaration is the source of
  // truth for a `from: code` value); an identical fresh duplicate collapses to one; two
  // DIFFERENT fresh values for one name keep the first and record the other as a named
  // skip — never a second key, never silently dropped.
  //
  // Issue #240 — the base map is `modelNoIdentity.fontTokens`, not `model.fontTokens`.
  // The latter carries the previous identity's whole `scales.type` (the fold-in `dna check`
  // relies on, which is unchanged), so on `--force` `type` was never empty, the CSS usage
  // scan below never filled it, and a `from: code` step from deleted CSS persisted forever
  // while the diff said `type: unchanged`. Values are now re-derived from source on every
  // run, as on every other axis, and a routed entry can no longer meet a fold-only entry
  // here. With no prior identity the two models are the same object, so a fresh
  // `dna start` is untouched. Adopted (non-`code`, non-seed) entries are preserved by
  // `adoptedTypeEntries` below. A seed-governed step is re-derived like any other: when
  // source still uses it the live seed's provenance is applied by `provLine`; when it does
  // not, it disappears and the diff names it, as on the palette and radius axes.
  const typeByName = new Map(modelNoIdentity.fontTokens)
  for (const [n, px] of routedType) {
    if (!typeByName.has(n) || !modelNoIdentity.fontTokens.has(n)) typeByName.set(n, px)
    else if (typeByName.get(n) !== px) skips.push({ file: `--${n}`, reason: 'duplicate-type-name', detail: `type step "${n}" is ${typeByName.get(n)}px in the type scale config but ${px}px as a CSS custom property — kept ${typeByName.get(n)}px; rename one of them so both can be recorded` })
  }
  // Issue #253 — the theme config did not load, so `modelNoIdentity.fontTokens` holds no
  // theme step at all. That is "not read", not "declares nothing", and #240's rule (a step
  // source no longer declares is removed) must not fire on it: it deleted every
  // theme-sourced step, the CSS usage scan below then filled the empty scale with
  // `step-<px>` for every size in use, and `dna check` passed. So the steps the previous
  // identity recorded that this run could not re-derive are CARRIED FORWARD, value
  // unchanged, in the order the file had them — and recorded in `carriedType`, because a
  // carried step is not a verified one and is never reported as one (`carriedForward`
  // below: the summary line, a `⚠` line, the structured output).
  //
  // Which steps: every previous step that is not adopted (those survive on their own,
  // `adoptedTypeEntries`) and that this run did not re-derive. The identity does not
  // record whether a `from: code` step came from the theme, from a routed custom property
  // or from the CSS usage scan, and with the config unread NONE of those can be ruled
  // out — so nothing is removed on a guess (review of #253: a theme whose own steps are
  // named `step-16`/`step-40`/`step-64` looks exactly like the usage scan's output, and
  // deciding by that name shape deleted `step-64`). A step that is in truth just a stale
  // usage step is therefore kept too, flagged, until the config loads and can say so.
  //
  // The name shape decides one thing only — whether the usage scan RUNS. A theme or
  // routed step suppresses that scan on a normal run, so:
  //   - a previous scale holding any other name was declared → carried whole, here, and
  //     the scan stays suppressed exactly as it would be with the theme loaded;
  //   - a previous scale made only of the scan's own `step-<px>` names (name and value
  //     agreeing) may have come from usage → the scan runs as on any other run, and the
  //     previous steps whose size it did not reproduce are carried after it (below).
  const carriedType = []
  let carryAfterUsageScan = []
  // Issue #673 — a Tailwind 4 `@theme` `--text-*` step (#663) is a declared type token, but it
  // never stood in for the sizes the CSS uses: before #663 those steps were not type tokens and
  // the usage scan below ran. A scale made only of them still runs it (below), so the sizes in
  // use stay observed, next to the declared ones. A theme config's `theme.fontSize`, a DTCG type
  // token or a routed custom property keeps suppressing it, as before.
  const theme4TypeNames = modelNoIdentity.theme4TypeNames ?? new Set()
  const onlyTheme4Type = (names) => [...names].every((n) => theme4TypeNames.has(n))
  if (themeUnread.type && cfg.identity) {
    const adoptedNames = new Set(adoptedEntriesOf(cfg.identity.typeEntries, seed, 'scales.type.', priorSeed).map(([n]) => n))
    const priorSteps = Object.entries(cfg.identity.type || {}).filter(([n]) => !adoptedNames.has(n))
    const notRederived = priorSteps.filter(([n]) => !typeByName.has(n))
    const usageScanName = ([n, px]) => { const m = /^step-(\d+(?:\.\d+)?)(?:-\d+)?$/.exec(n); return !!m && Number(m[1]) === px }
    if (notRederived.length && onlyTheme4Type(typeByName.keys()) && notRederived.every(usageScanName)) { // #673: or only `@theme` steps
      carryAfterUsageScan = notRederived
    } else if (notRederived.length) {
      carriedType.push(...notRederived)
      const rederived = new Map(typeByName)
      typeByName.clear()
      for (const [n, px] of priorSteps) typeByName.set(n, rederived.has(n) ? rederived.get(n) : px)
      for (const [n, px] of rederived) if (!typeByName.has(n)) typeByName.set(n, px)
    }
  }
  let type = [...typeByName.entries()]
  // Issue #139 — run unconditionally (not just when `!type.length`): its result also
  // doubles as the identity-independent "genuinely observed" signal the adopted-type
  // preservation logic below needs, since model.fontTokens folds cfg.identity.type back
  // in and so can't by itself distinguish a fresh observation from self-perpetuation.
  // #359 — the item the checker reads at each counted size, for the review tally
  const declItem = (rel, decl, test) => classifyCssDecl(decl.prop, decl.value, model, { file: rel, line: decl.source?.start?.line ?? 1 }).find(test) ?? null
  const cssFontSizeCountsAll = scanCssFontSizeCounts(ROOT, cfg, skips, (px, rel, txt, decl) => seeUsage(`type:${px}`, rel, txt, declItem(rel, decl, (i) => i.kind === 'fontSize' && i.px === px)))
  // plain-CSS projects have no Tailwind fontSize config — the type scale in use lives
  // in the font-size declarations themselves. Extract the distinct sizes as the scale.
  const typeFromUsage = !type.length // #240: this run's scale is the CSS usage scan below
  // #673 — the names the usage scan below gives (`step-<px>`), and the sizes in use a declared
  // `@theme` step already holds (counted, listed in `typeObservedCovered`, not re-listed)
  const usageTypeNames = new Set()
  const typeCoveredByDeclared = []
  if (onlyTheme4Type(type.map(([n]) => n))) { // #673: none, or only `@theme` steps
    // the extractor CLASSIFIES and SURFACES, never silently excludes: every observed
    // size enters the draft, annotated with confidence (recurring vs seen-once). The
    // human deletes outliers in the review pass — that's where that judgment belongs;
    // silently dropping a value means the human never sees what was removed, and every
    // legitimate seen-once value would become a first-run violation.
    const declaredType = type
    const declaredNameByPx = new Map()
    for (const [n, px] of declaredType) if (!declaredNameByPx.has(px)) declaredNameByPx.set(px, n)
    const takenNames = new Set(declaredType.map(([n]) => n))
    let scanned = []
    for (const px of [...cssFontSizeCountsAll.keys()].sort((a, b) => a - b)) {
      if (declaredNameByPx.has(px)) { typeCoveredByDeclared.push({ value: px, coveredBy: 'declared', name: declaredNameByPx.get(px) }); continue }
      if (ignoredOnly(`type:${px}`, cssFontSizeCountsAll.get(px))) { notRecordedIgnored(`${px}px`, `dna allow type ${px} --why "…"`, cssFontSizeCountsAll.get(px)); continue } // #692 (E6)
      if (heldInSomeFiles('type', px, `type:${px}`)) continue // #757
      const name = freeName(`step-${px}`, takenNames) // (an `@theme` step may be named `step-<px>` itself)
      takenNames.add(name)
      usageTypeNames.add(name)
      scanned.push([name, px, cssFontSizeCountsAll.get(px)])
    }
    // Issue #253 — the previous `step-<px>` steps this scan did not reproduce, kept because
    // the unread config may be what declares them (see `carryAfterUsageScan` above).
    // Matched by SIZE, the thing a scan name is derived from, and merged in px order, the
    // order the scan writes. Each carries no count of its own.
    const scannedPx = new Set([...cssFontSizeCountsAll.keys()])
    for (const [n, px] of carryAfterUsageScan) {
      if (scannedPx.has(px)) continue
      carriedType.push([n, px])
      scanned.push([n, px])
    }
    if (carriedType.length) scanned = scanned.sort((a, b) => a[1] - b[1])
    type = [...declaredType, ...scanned]
  }
  const carriedTypeNames = new Set(carriedType.map(([n]) => n))
  // Tailwind color families actually used in source — additive to (never a replacement
  // for) the CSS-custom-property palette above; a project can have both. This is what
  // makes a Tailwind-only project (zero CSS custom properties) produce a real identity
  // instead of "nothing to extract".
  const existingFamilies = cfg.rules?.['color-family-allowlist']?.allowedFamilies ?? []
  const newFamilies = [...jsts.familyCounts.entries()].filter(([f]) => !existingFamilies.includes(f)).sort((a, b) => b[1] - a[1])
    .filter(([f, count]) => !(ignoredOnly(`families:${f}`, count) && notRecordedIgnored(f, `dna allow family ${f} --why "…"`, count))) // #692 (E6)
  // Observed spacing scale, CSS-DECLARATION side (issue #131) — parallel to how `type`
  // above frequency-ranks real `font-size:` declarations when no Tailwind fontSize theme
  // is declared, this frequency-ranks real px/rem values actually used in
  // padding/margin/gap declarations. This is a THIRD, distinct spacing source, not to be
  // confused with the other two: `declaredScale` (#124) is CSS CUSTOM-PROPERTY
  // *definitions* (`--x: 8px`), and JS/TS's `spacingCounts` (#115, below) is Tailwind
  // arbitrary/numeric CLASS usage (`p-[8px]`, `p-2`) — neither captures a plain CSS rule
  // like `padding: 28px;`, which is exactly the gap the issue's real consumer app hit
  // (13 raw spacing values, zero Tailwind config, zero CSS custom properties for them).
  const cssSpacingCounts = new Map()
  for (const fp of includeWalk(ROOT, cfg)) {
    if (lintsAsStylesheet(path.relative(ROOT, fp), cfg)) { // #234: every stylesheet type `dna check` lints
      const txt = safeRead(ROOT, fp, skips)
      if (txt == null) continue
      let cssRoot
      try { cssRoot = parseStylesheet(fp, txt) }
      catch (err) { skips.push({ file: path.relative(ROOT, fp), reason: 'parse-error', detail: err.message }); continue }
      walkStyleDecls(fp, cssRoot, (decl) => {
        // Issue #281 — the property test and the value splitter are `dna check`'s own
        // (`isSpacingProp` / `spacingLengths`, css-values.mjs), so this scan and the
        // checker read the same lengths from the same declarations. A custom
        // property is a token DEFINITION (`declaredScale`, above), never usage.
        if (isCustomPropDecl(decl.prop) || !isSpacingProp(decl.prop)) return
        if (hasInterpolation(fp, decl.value)) return // #237: not a literal
        // shorthand-aware: `padding: 8px 16px;` carries two real steps, not one.
        // Observed by magnitude — `margin: -3px 4px` is usage of 3 and 4, which is
        // how `off-grid-spacing` judges it — and `0` is no step.
        for (const { px } of spacingLengths(decl.value).lengths) {
          if (px === 0) continue
          cssSpacingCounts.set(Math.abs(px), (cssSpacingCounts.get(Math.abs(px)) || 0) + 1)
          const rel = path.relative(ROOT, fp) // #359 — each counted length, at the checker's item for it
          seeUsage(`spacing:${Math.abs(px)}`, rel, txt, declItem(rel, decl, (i) => i.kind === 'spacing' && i.px != null && Math.abs(i.px) === Math.abs(px)))
        }
      })
    }
  }
  // JS/TS spacing/font-size observed candidates (issue #115) — genuinely new aggregation;
  // no equivalent structure existed on the JS/TS side before (unlike colors, which had the
  // `observed` map to route into). Same "review-annotated, never silently gating"
  // convention as the CSS-side `type` scale extraction above: distinct px values seen in
  // Tailwind spacing/font-size classes (arbitrary-bracket like `text-[15px]`/`gap-[10px]`
  // AND plain numeric-scale utilities like `p-2.5`) become candidates, annotated with how
  // often each was seen. fontSize stays JS/TS-only (out of this issue's scope); spacing
  // merges with the CSS-declaration source directly below (issue #131) into ONE
  // reviewable scale, per the issue's explicit "don't ship two disconnected lists" ask.
  const jsFontSizesSeen = [...jsts.fontSizeCounts.entries()].sort((a, b) => a[0] - b[0])
  const jsFontSizeCandidates = jsFontSizesSeen.filter(([px]) => !heldInSomeFiles('fontSizeObserved', px, `type:${px}`)) // #757
  // Issue #218 — font-size px values that reached the extractor ONLY through a built-in
  // Tailwind size utility, and therefore only through dialect-tailwind.mjs's own default table.
  // Never entries (see the map's comment in `jsTsExtractedItems`); reported by name so the
  // exclusion is visible rather than a silent filter. A px that a built-in utility AND a
  // real arbitrary/plain-numeric usage both produced is a genuinely project-observed value
  // and stays an entry above, carrying only its non-built-in count — the count says how
  // often the project actually wrote that number, and folding the built-in usages in would
  // inflate a `seen N×` readout with occurrences of a value the project never typed. Such
  // an entry gets no annotation: the built-in half is reported on the line below and, when
  // a type scale exists, by `builtin-type-size` on every usage.
  const builtinFontSizes = [...jsts.builtinFontSizeCounts.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([px, e]) => ({ px, count: e.count, classes: [...e.names].sort().map((n) => `${model.classPrefix ?? ''}text-${n}`), alsoObserved: jsFontSizeCandidates.some(([p]) => p === px) }))
  // Merge design (issue #131): dedup by px VALUE across both sources — the same 8px step
  // used once in a `padding: 8px` CSS rule and three times as `p-[8px]`/`gap-2` in JS/TS
  // is one real step, seen 4× total, not two separate rows a human has to reconcile by
  // hand. Counts are SUMMED (not maxed) because both sources are independent positive
  // evidence of the same step being real — summing keeps the frequency-ranking
  // meaningful ("seen 4×" outranks "seen once") the same way it already does within a
  // single source. Written under identity.yaml's existing `spacingObserved` key so the
  // (already-shipped, #129) model/rule-matching code that reads it needs zero changes —
  // it merely gains a second, larger set of candidates to draw from. Entry names drop
  // the old `js-spacing-` source prefix (`spacing-{px}`) since a name can no longer claim
  // to be single-source once merged.
  const mergedSpacingCounts = new Map()
  for (const [px, count] of cssSpacingCounts) mergedSpacingCounts.set(px, (mergedSpacingCounts.get(px) || 0) + count)
  for (const [px, count] of jsts.spacingCounts) mergedSpacingCounts.set(px, (mergedSpacingCounts.get(px) || 0) + count)
  // Issue #140 — routed length-valued semantic aliases (e.g. `--spacing-xs:
  // var(--scale200)`) count as one more real observation of that px step, same as a CSS
  // declaration or JS/TS usage would.
  for (const px of routedSpacingPx) mergedSpacingCounts.set(px, (mergedSpacingCounts.get(px) || 0) + 1)
  const spacingObservedMerged = [...mergedSpacingCounts.entries()].sort((a, b) => a[0] - b[0])
    .filter(([px, count]) => !(ignoredOnly(`spacing:${px}`, count) && notRecordedIgnored(`${px}px`, `dna allow spacing ${px} --why "…"`, count))) // #692 (E6)
  // declaredScale (issue #124), sorted by px — same "seen once — REVIEW" style annotation
  // convention as type/spacingObserved above, since this is raw CSS custom-property
  // extraction (may include both spacing and radius steps mixed together) that a human
  // should skim before it's trusted, even though it's declaration- not usage-origin.
  const declaredScaleSorted = [...declaredScale].sort((a, b) => a[2] - b[2])
  // spacingScale — the DECLARED spacing scale array, distinct from the plain grid
  // number (`spacing:`, below). Only populated when the codebase itself declared one
  // (a real Tailwind theme.spacing/extend.spacing config — see model.mjs's comment on
  // why that's a genuine declaration, not a guess); absent everywhere else, so a
  // project that never opted in gets no `spacingScale` line at all and `off-grid-
  // spacing` stays on pure grid-divisibility, unchanged.
  //
  // Issue #258 — when the loaded theme declares a spacing scale, THAT is the base, not
  // `model.spacingScale`. The latter is the previous identity's own array whenever one
  // exists (the fold-in `dna check` relies on, which is unchanged — see model.mjs), so on
  // `--force` a `theme.spacing` step changed from 28px to 36px was never read: the array
  // stayed `[12, 28]` and the diff said `spacing: unchanged`. #240's fix, on this axis.
  // Adopted values are unioned back in below (`spacingScaleFinal`), so they survive
  // whether or not the theme holds them. With no prior identity the two models are the
  // same object, so a fresh `dna start` is untouched.
  //
  // The previous array stays the base in exactly two cases, both because there is no
  // declaration to follow:
  //   - the theme config did not load (`modelNoIdentity.spacingScale` is null then: a
  //     failed load contributes nothing) — #253's carry-forward, flagged and counted
  //     below, unchanged;
  //   - no loaded theme declares a spacing scale at all. The array is then hand-authored
  //     (promoted from `spacingObserved`, the documented route for a project without
  //     `theme.spacing`) and/or adopted. It is a bare number list with no per-value
  //     `from`, so nothing here can tell a promoted value from one a since-deleted
  //     `theme.spacing` block left behind — and nothing is removed on a guess.
  // Where a theme scale IS declared it is the source of the whole array: a previous
  // value it does not declare and no `spacingScaleAdopted` entry holds is removed, and
  // the diff names it. `dna allow spacing <px>` is what makes a value durable — and it
  // records the adoption for a px that is ALREADY in the array (a theme step, or one
  // typed in), where it used to answer "already legal" and write nothing (core/allow.mjs).
  // Issue #328 — DTCG spacing tokens are declared steps too (core/model.mjs folds them in as
  // it folds `theme.spacing`). With the theme's spacing unread, the previous array is still
  // the base (#253) and the DTCG steps are added to it: a DTCG step must not stand in for
  // the theme's, nor be lost because the theme was not read.
  const dtcgSpacingPx = new Set(dtcgRecordable.filter((t) => t.axis === 'spacing').map((t) => t.px))
  const spacingScaleBase = themeUnread.spacing && dtcgSpacingPx.size && model.spacingScale
    ? new Set([...model.spacingScale, ...dtcgSpacingPx])
    : modelNoIdentity.spacingScale || model.spacingScale
  const spacingScaleSorted = spacingScaleBase ? [...spacingScaleBase].sort((a, b) => a - b) : []

  // Radius extraction (issue #135) — same frequency-rank-then-review-annotate shape as
  // `type`'s plain-CSS scale extraction above and #131's spacing-declaration extraction:
  // real `border-radius:`/`border-*-radius:` declarations (all four corner longhands
  // plus the shorthand — shorthand is space-split, same "each token that's itself a bare
  // length counts as its own step" treatment #131 gives `padding: 8px 16px`), merged with
  // JS/TS Tailwind `rounded-[Npx]` arbitrary-class usage (jsts.radiusCounts, above).
  // Unlike spacing, radius has no curated Tailwind theme.borderRadius scan feeding a
  // separate "declared scale" — this issue scopes radius extraction to CSS + JS/TS usage
  // only, same plain-usage-only shape `type`'s fallback extraction already uses.
  //
  // Idiom auto-detection — the deliberate call this issue asks Builder to make: a radius
  // value >= RADIUS_IDIOM_PX_THRESHOLD, or expressed as a percentage, is auto-classified
  // as a likely pill/circle IDIOM (written to `scales.radiusIdioms`) instead of a scale
  // STEP (`scales.radius`). Reasoning: real radius scales in practice stay well under
  // 100px (4/8/12/16/24/32 is a typical full range) — a value at or above that threshold
  // is essentially never "one more grid step," it's the pill/circle idiom in disguise,
  // and percent-based radii (`50%`) are categorically never a px scale step at all. This
  // auto-detection is what actually closes the bug this issue reports: the real-world
  // case was 999px used ~800 times in one file — requiring a human to hand-type that into
  // an `idioms` config before `dna check` would stop erroring is exactly the friction a
  // value already sitting in the codebase, observed hundreds of times, shouldn't require.
  // The three industry-standard idiom literals (999px, 9999px, 50%) are ALWAYS seeded
  // into `radiusIdioms` even when never observed in this codebase, so a project that
  // introduces the idiom for the first time tomorrow already has a legal path today.
  const RADIUS_IDIOM_PX_THRESHOLD = 100
  const RADIUS_DEFAULT_IDIOMS = ['999px', '9999px', '50%']
  const RADIUS_DECL_PROP = /^border(?:-(?:top|bottom)-(?:left|right))?-radius$/
  const cssRadiusCounts = new Map()    // px -> count
  const cssRadiusPctCounts = new Map() // "N%" label -> count
  for (const fp of includeWalk(ROOT, cfg)) {
    if (lintsAsStylesheet(path.relative(ROOT, fp), cfg)) { // #234: every stylesheet type `dna check` lints
      const txt = safeRead(ROOT, fp, skips)
      if (txt == null) continue
      let cssRoot
      try { cssRoot = parseStylesheet(fp, txt) }
      catch (err) { skips.push({ file: path.relative(ROOT, fp), reason: 'parse-error', detail: err.message }); continue }
      walkStyleDecls(fp, cssRoot, (decl) => {
        if (!RADIUS_DECL_PROP.test(decl.prop.toLowerCase())) return
        if (hasInterpolation(fp, decl.value)) return // #237: not a literal
        // shorthand-aware, same as #131's spacing extraction: `border-radius: 4px 8px`
        // carries two real steps, not one. #291 — split by the checker's own reading of
        // the value (`radiusValues`, css-values.mjs: paren-aware, `/` a separator), so this
        // scan and `dna check` cannot disagree about which values a declaration holds.
        for (const v of radiusValues(decl.value).values) {
          if (v.px == null) { cssRadiusPctCounts.set(v.text, (cssRadiusPctCounts.get(v.text) || 0) + 1); continue }
          if (!/^[\d.]+(px|rem)$/.test(v.text)) continue // a unit this scan has always asked for
          if (v.px > 0) {
            cssRadiusCounts.set(v.px, (cssRadiusCounts.get(v.px) || 0) + 1)
            const rel = path.relative(ROOT, fp) // #359 — each counted radius, at the checker's item for it
            seeUsage(`radius:${v.px}`, rel, txt, declItem(rel, decl, (i) => i.kind === 'radius' && i.px === v.px))
          }
        }
      })
    }
  }
  // Merge CSS-declaration + JS/TS sources — same by-value dedup/sum design as #131's
  // mergedSpacingCounts above (one real step, counted once, summed across sources).
  const mergedRadiusPxCounts = new Map()
  for (const [px, count] of cssRadiusCounts) mergedRadiusPxCounts.set(px, (mergedRadiusPxCounts.get(px) || 0) + count)
  for (const [px, count] of jsts.radiusCounts) mergedRadiusPxCounts.set(px, (mergedRadiusPxCounts.get(px) || 0) + count)
  // Issue #140 — routed length-valued semantic aliases (e.g. `--border-radius-full:
  // var(--scale-full)`, 999px) merge in HERE, before the idiom-vs-scale threshold split
  // below runs — this is what fixes the idiom-crediting sub-bug: the value now reaches
  // this code path at all, so it's counted as a genuinely OBSERVED idiom (or scale step,
  // if under the threshold) instead of being trapped in the palette-candidate path and
  // reported as a "seeded default — not observed" idiom.
  for (const [, px] of routedRadius) mergedRadiusPxCounts.set(px, (mergedRadiusPxCounts.get(px) || 0) + 1)
  const mergedRadiusPctCounts = new Map()
  for (const [pct, count] of cssRadiusPctCounts) mergedRadiusPctCounts.set(pct, (mergedRadiusPctCounts.get(pct) || 0) + count)
  for (const [pct, count] of jsts.radiusPctCounts) {
    const label = `${pct}%`
    mergedRadiusPctCounts.set(label, (mergedRadiusPctCounts.get(label) || 0) + count)
  }
  // split by the idiom threshold — below it, a real named scale step; at/above it (or
  // any percent), an idiom candidate.
  const radiusScaleEntries = []  // [name, px, count]
  const radiusIdiomCounts = new Map() // label -> count, observed idioms only (defaults added separately below)
  for (const [px, count] of [...mergedRadiusPxCounts.entries()].sort((a, b) => a[0] - b[0])) {
    if (ignoredOnly(`radius:${px}`, count)) { notRecordedIgnored(`${px}px`, `dna allow radius ${px} --as <name> --why "…"`, count); continue } // #692 (E6)
    if (!RADIUS_DEFAULT_IDIOMS.includes(`${px}px`) && heldInSomeFiles('radius', px, `radius:${px}`)) continue // #757
    if (px >= RADIUS_IDIOM_PX_THRESHOLD) radiusIdiomCounts.set(`${px}px`, count)
    else radiusScaleEntries.push([`radius-${px}`, px, count])
  }
  for (const [label, count] of mergedRadiusPctCounts) radiusIdiomCounts.set(label, count)
  // final idiom list — every observed idiom candidate, PLUS the three seeded defaults
  // (never observed here, annotated as such, rather than omitted — see the reasoning
  // above on why the guarantee must hold even for a project with none of them yet).
  const radiusIdiomLabels = [...new Set([...radiusIdiomCounts.keys(), ...RADIUS_DEFAULT_IDIOMS])]
    .sort((a, b) => (radiusIdiomCounts.get(b) || 0) - (radiusIdiomCounts.get(a) || 0) || a.localeCompare(b))

  // Issue #139 — pull every ADOPTED entry (non-"code" provenance: `dna allow`, a
  // hand-authored value, a provenance-seed name) off the identity that's about to be
  // overwritten, one lookup per axis, all through the same `adoptedEntriesOf` rule.
  // Fresh, code-derived entries that collide BY NAME with an adopted one are suppressed
  // below (the adopted entry already carries that name and wins) so no duplicate key is
  // ever emitted; every adopted entry is then re-rendered verbatim, annotated with
  // whether it's still genuinely observed in this fresh scan.
  // Issue #158 — the seed (and with it the adopted palette entries) is loaded BEFORE these
  // per-axis preservation lookups; since #230 that happens above the observed-colour scans.
  // Issue #230 — a non-hex value an adopted entry covers never enters `observed` (it is
  // never auto-named), but it WAS seen in source, so it is part of the "still observed"
  // signal; without it an adopted `rgba()` in use would be annotated "not seen by the
  // static scan" in the same run that counted it as covered. Before this loop, the set
  // holds only such non-hex values (hex coverage by adopted entries is decided below).
  // #316 — the observed entries, one per colour (see `observedGroups`)
  for (const group of observedGroups.values()) {
    let stored = null, total = 0
    for (const [spelling, n] of group) { total += n; if (stored === null || n > group.get(stored) || (n === group.get(stored) && spelling < stored)) stored = spelling }
    observed.set(stored, total)
    if (group.size > 1) observedSpellings.set(stored, [...group.keys()].filter((v) => v !== stored).sort())
  }
  for (const [value, skip] of unnamableSkip) {
    const group = observedGroups.get(colorKey(value))
    if (!group) continue
    skips.splice(skips.indexOf(skip), 1)
    coveredByObserved.set(value, [...observed.keys()].find((v) => group.has(v)))
  }
  const freshColorValueSet = new Set([
    ...dtcgPalette.map((t) => colorKey(t.resolves)), // #328
    ...palette.map((n) => colorKey(varValues[n] ?? `var(--${n})`)),
    ...[...observed.keys()].map((v) => colorKey(v)), // #316 — compared by `colorKey`, like the entry values asked of it
    ...[...coveredByAdopted].map((v) => colorKey(v)),
  ])
  const paletteFinal = palette.filter((n) => !adoptedColorNames.has(n))
  const dtcgPaletteFinal = dtcgPalette.filter((t) => !adoptedColorNames.has(t.name)) // #328
  // Issue #250 — a DECLARED name an adopted entry also holds. The adopted entry keeps the
  // name (#139: a recorded decision survives `--force` verbatim, and renaming a real
  // source identifier is not this tool's call), so the declared one is not written. That
  // was silent: nothing on the summary line, nothing in the structured output, and when
  // the two values differ the value the source actually declares was simply absent from
  // the identity. Recorded here with BOTH values and reported by name (`runStart`), on
  // the summary line, and as `structured.declaredShadowed`. Behaviour is unchanged.
  const adoptedColorByName = new Map(adoptedColorEntries)
  // Issue #362 — a custom property is compared as `dna check` and `dna doctor` compare a pinned
  // value (`pinnedComparison`, core/pinned.mjs): with the definition this run reads, and, when
  // they differ, which other declaration (if any) the adopted value is — `declaredAt` and
  // `adoptedMatches` — so the line never says a value is "not in the identity" while the
  // identity holds the very value another declaration of the same property gives.
  const declaredShadowed = palette.filter((n) => adoptedColorNames.has(n)).sort().map((n) => {
    const declaredValue = varValues[n] ?? `var(--${n})`
    const adopted = adoptedColorByName.get(n)
    const c = varDefinitions.has(n) ? pinnedComparison(adopted, varDefinitions.get(n), { definitions: varDefinitions, prefer: tokenScopes.prefer, dark: model.darkVariant }) : null
    const where = (d) => ({ context: d.context, file: d.file, line: d.line })
    return { rule: 'palette.' + n, axis: 'palette', name: n, declaredValue, adoptedValue: String(adopted.value), adoptedFrom: adopted.from, sameValue: c?.compared ? c.same : valuesRenderEquivalent(declaredValue, adopted.value), ...(c?.compared && !c.same ? { declaredAt: where(c.def), ...(c.other ? { adoptedMatches: where(c.other) } : {}) } : {}) }
  })
  // #328 — a DTCG colour token whose name an adopted entry holds: the same record
  for (const t of dtcgPalette.filter((x) => adoptedColorNames.has(x.name))) {
    const adopted = adoptedColorByName.get(t.name)
    declaredShadowed.push({ rule: 'palette.' + t.name, axis: 'palette', name: t.name, declaredValue: t.resolves, adoptedValue: String(adopted.value), adoptedFrom: adopted.from, sameValue: pinnedColorSame(adopted, t.resolves) }) // #362: the pinned comparison
  }
  // Issue #229 (bug 2) — an observed value the palette ALREADY holds through an adopted /
  // preserved non-`code` entry (`dna allow`, `from: figma`, …) is not re-listed as
  // "declared nowhere — REVIEW". The CSS/JS scans above only knew the declared values, so
  // every adopted colour still in use came back as a fresh observed entry under an
  // auto-name — and that re-listing is what produced bug 1's colliding names. Compared on
  // `normColor`, the same normalisation `freshColorValueSet` (still-observed) uses. Counted,
  // never silent (`coveredByAdopted`). `observed` itself is left whole: it is also the
  // "still observed in source" signal for the adopted entries' own annotation.
  // (`adoptedNormByValue` / `coveredByAdopted` are built above the observed scans — #230.)
  const observedUncovered = [...observed.entries()].filter(([hex, count]) => {
    if (adoptedNormByValue.has(colorKey(hex))) { coveredByAdopted.add(hex); return false }
    if (ignoredOnly(`palette:${colorKey(hex)}`, count)) { notRecordedIgnored(hex, `dna allow color ${hex} --as <name> --why "…"`, count); return false } // #692 (E6)
    // #757 — with the files that write it another way (`rgb(18,52,86)`), which `coveredByObserved` holds
    const otherSites = [...coveredByObserved].filter(([, h]) => h === hex).flatMap(([v]) => unnamableSites.get(v) ?? [])
    if (heldInSomeFiles('palette', hex, `palette:${colorKey(hex)}`, otherSites.filter((s) => !s.ignored).map((s) => s.file))) {
      for (const [v, h] of coveredByObserved) if (h === hex) coveredByObserved.delete(v)
      return false
    }
    return true
  })
  // readable names for observed colours — this lands in the file at the moment that
  // matters most, the human's review pass. "green-dark: seen 12×" is a one-second
  // decision; "c-2e7d32" opens a colour picker. Nearest hue + light/dark qualifier;
  // collisions get a numeric suffix; pure white/black keep their names. Factored out to
  // `autoColorName`/`hueName` (exported below) so `dna allow color`'s optional `--as`
  // fallback (issue #136) reuses this exact naming logic instead of re-deriving it.
  //
  // Issue #229 (bug 1) — the taken set is SEEDED with every key the palette block will
  // hold besides the observed ones: the declared names and the adopted/preserved names.
  // It used to start empty, so an observed colour whose hue name equalled a declared key
  // (`green` beside a declared `--green`) was written as a second `green:` line, and the
  // reader's last-wins handed the declared brand colour's name to the observed value. A
  // colliding name now takes the next free suffix (`green-2`); a non-colliding name is
  // exactly what it was. The old name-collision filter against adopted names is gone with
  // it: it silently DROPPED an observed colour whose auto-name happened to equal an
  // adopted key, and with a seeded taken set that collision can no longer occur.
  const takenColorNames = new Set([...palette, ...dtcgPalette.map((t) => t.name), ...adoptedColorNames])
  // Issue #334 — most used first; colours used equally often in colour-value order (`colorKey`,
  // smallest by code unit first: `#2244aa` is `blue`, `#3355cc` is `blue-2`). The tie used to
  // follow the order the scans first saw them in — `readdirSync`'s, which differs between
  // filesystems — so two machines could name the same colours differently, and each
  // `--force` swap them. `colorKey` is one per entry here (one observed entry per colour, #316).
  const observedEntriesFinal = observedUncovered.sort((a, b) => b[1] - a[1] || (colorKey(a[0]) < colorKey(b[0]) ? -1 : colorKey(a[0]) > colorKey(b[0]) ? 1 : 0))
    .map(([hex, count]) => {
      // #316 — a 4-digit hex is named from the 8-digit (or, opaque, 6-digit) hex it spells:
      // its channels read as written gave `#369f` the hue of red
      const name = autoColorName(hex.length === 5 ? colorKey(hex) : hex, takenColorNames)
      takenColorNames.add(name)
      return [name, hex, count]
    })
  // Observed values not re-listed because a palette entry already holds them — one record
  // per distinct value, naming the entry that covers it.
  const observedCovered = [
    ...[...coveredByDeclared].map((value) => ({ value, coveredBy: 'declared', name: declaredNormByValue.get(colorKey(value)) ?? null })),
    ...[...coveredByAdopted].map((value) => ({ value, coveredBy: 'adopted', name: adoptedNormByValue.get(colorKey(value)) ?? null })),
    // #316 — an opaque non-hex spelling of an observed hex; named by the entry it joins. A
    // value the adopted palette also holds was covered by it at routing time, so this is
    // only ever an entry `observedEntriesFinal` lists.
    ...[...coveredByObserved].map(([value, hex]) => ({ value, coveredBy: 'observed', name: observedEntriesFinal.find(([, h]) => h === hex)?.[0] ?? null })),
  ]
  // Issue #674 — a `from: code` palette entry of the previous identity that this run would DROP
  // although the code still holds its colour: a custom property no token source declares
  // (`outsideSourceProps`; the value read as `dna start` reads a declared one — `tokenScopes`, then
  // never the dark theme) defines it. Team-scenario b2, TL-210: the colours moved from usage into
  // `--page`, `--brand`, … in a stylesheet that was not a token source, and `--force` wrote an
  // empty palette. Such an entry is KEPT under its name and value, with a REVIEW note naming the
  // property and the file (and the ⚠ line says how to record it as a token instead).
  const keptColorEntries = [] // [name, value, { prop, file, line }]
  {
    const outsideByColour = new Map()
    for (const [name, defs] of outsideSourceProps) {
      const { def } = chooseDefinition(defs, tokenScopes.prefer, model.darkVariant ?? null)
      if (def.interpolated || !isColorForm(def.value) || isRelativeColorSyntax(def.value)) continue
      const k = colorKey(def.value)
      if (k != null && !outsideByColour.has(k)) outsideByColour.set(k, { prop: name, file: def.file, line: def.line })
    }
    const newNames = new Set([...paletteFinal, ...dtcgPaletteFinal.map((t) => t.name), ...observedEntriesFinal.map(([n]) => n), ...adoptedColorNames])
    const newKeys = new Set([...freshColorValueSet, ...adoptedColorEntries.map(([, e]) => colorKey(String(e.value)))])
    // only an entry the previous run OBSERVED (its note: `seen N× in usage`) or kept this way: a
    // declared token whose stylesheet left the token sources is the human's narrowing, dropped as before
    const priorObserved = (name) => noteFacts(cfg.identity, 'palette.' + name).inUsage || generatedAnnotation(cfg.identity.annotations?.['palette.' + name], { rule: 'palette.' + name }).split(HUMAN_NOTE_SEP).some((n) => n.trim().startsWith('kept from the previous identity: '))
    if (outsideByColour.size) for (const [name, raw] of Object.entries(cfg.identity?.palette ?? {})) {
      const e = typeof raw === 'string' ? { value: raw } : raw
      if (e?.value == null || (e.from != null && e.from !== 'code') || newNames.has(name) || !isColorForm(String(e.value)) || !priorObserved(name)) continue
      const k = colorKey(String(e.value))
      const at = outsideByColour.get(k)
      if (!at || newKeys.has(k)) continue
      newKeys.add(k)
      newNames.add(name)
      keptColorEntries.push([name, String(e.value), at])
    }
    keptColorEntries.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
  }
  // #674 — a theme `var()` naming a property no token source declares: the stylesheets that do
  for (const t of themeTokens.notRecorded) {
    if (t.reason !== NOT_RECORDED.varUndeclared) continue
    const files = [...new Set((t.props ?? []).flatMap((n) => (outsideSourceProps.get(n) ?? []).map((d) => d.file)))].sort()
    if (files.length) t.declaredIn = files
  }

  const adoptedTypeEntries = adoptedEntriesOf(cfg.identity?.typeEntries, seed, 'scales.type.', priorSeed)
  const adoptedTypeNames = new Set(adoptedTypeEntries.map(([n]) => n))
  // Issue #139 revision: freshFontPxSet must also include the JS/TS-observed font-size
  // source (jsFontSizeCandidates, built above from jsts.fontSizeCounts, #115/#129) —
  // not just CSS declarations — same "merge every observed source" pattern radius/color
  // already use, otherwise a value adopted purely from Tailwind arbitrary-class usage
  // (e.g. `text-[31px]`, never declared in CSS) is wrongly reported as no longer observed.
  const freshFontPxSet = new Set([...modelNoIdentity.fontTokens.values(), ...cssFontSizeCountsAll.keys(), ...jsFontSizesSeen.map(([px]) => px)])
  // Issue #240 — #229's palette rule, on the type axis: a size observed in CSS usage (the
  // `step-<px>` fallback scan; a theme or routed step is a declared name, never covered)
  // whose value an adopted entry already holds is not listed a second time. It is not
  // silently skipped either: counted on the summary line and listed in
  // `structured.typeObservedCovered`. The adopted entry stays still-observed
  // (`freshFontPxSet` reads the scan itself, not this list).
  const adoptedTypeNameByPx = new Map()
  for (const [n, e] of adoptedTypeEntries) { if (scopeOfEntry(e)?.paths) continue; const px = entryPx(e.value); if (!adoptedTypeNameByPx.has(px)) adoptedTypeNameByPx.set(px, n) } // #692: a scoped entry covers nothing
  const typeObservedCovered = [...typeCoveredByDeclared] // #673: + a size an `@theme` step holds
  const adoptedTypeByName = new Map(adoptedTypeEntries)
  const typeUncovered = type.filter(([n, px]) => {
    // (#253 — a carried step was not observed by this scan, so it is not an "observed value
    // already covered"; it stays an entry, flagged as carried. #673 — a usage-scan step, also
    // beside `@theme` steps.)
    if (usageTypeNames.has(n) && adoptedTypeNameByPx.has(px)) { typeObservedCovered.push({ value: px, coveredBy: 'adopted', name: adoptedTypeNameByPx.get(px) }); return false }
    // A theme- or custom-property-declared step whose name an adopted entry also holds:
    // the adopted entry wins that name (#139). Only a usage-scan step is auto-named, and
    // that name is renamed below rather than dropped.
    // Issue #250 — and it is reported, with both values (see `declaredShadowed` above).
    if (!typeFromUsage && !usageTypeNames.has(n) && adoptedTypeNames.has(n)) {
      const adopted = adoptedTypeByName.get(n)
      declaredShadowed.push({ rule: 'scales.type.' + n, axis: 'type', name: n, declaredValue: px, adoptedValue: entryPx(adopted.value), adoptedFrom: adopted.from, sameValue: pinnedStepSame(adopted, px) }) // #362: the pinned comparison
      return false
    }
    return true
  })
  // Issue #244 — a usage-scan step whose `step-<px>` auto-name equals an adopted entry's
  // name holding a DIFFERENT value (the same value was counted as covered just above) used
  // to be filtered out by that name: omitted from the file with no count and no skip. It
  // now takes the next free suffix (`step-20-2`), #229's colour rule, with the taken set
  // seeded with every key the type block will hold. A step that collides with nothing keeps
  // exactly its old name.
  const takenTypeNames = new Set([...typeUncovered.map(([n]) => n), ...adoptedTypeNames])
  const typeFinal = typeUncovered.map((entry) => {
    if (!adoptedTypeNames.has(entry[0])) return entry
    const name = freeName(entry[0], takenTypeNames)
    takenTypeNames.add(name)
    return [name, ...entry.slice(1)]
  })

  const adoptedRadiusEntries = adoptedEntriesOf(cfg.identity?.radiusEntries, seed, 'scales.radius.', priorSeed)
  const adoptedRadiusNames = new Set(adoptedRadiusEntries.map(([n]) => n))
  // Issue #244 — #229's palette rule and #240's type rule on the radius axis. An observed
  // step whose px an adopted radius entry already holds (`card-r: 7` beside an observed 7)
  // is not re-listed as `radius-7`; it is counted on the summary line and listed in
  // `structured.radiusObservedCovered`. The adopted entry stays still-observed
  // (`mergedRadiusPxCounts` is the scan itself, not this list). Only adopted entries can
  // cover a radius: the axis has no declared source of its own.
  const adoptedRadiusNameByPx = new Map()
  for (const [n, e] of adoptedRadiusEntries) { if (scopeOfEntry(e)?.paths) continue; const px = entryPx(e.value); if (!adoptedRadiusNameByPx.has(px)) adoptedRadiusNameByPx.set(px, n) } // #692: a scoped entry covers nothing
  const radiusObservedCovered = []
  // Issue #328 — DTCG radius tokens are declared steps, under their own names. A usage step
  // whose px one of them holds is covered (`coveredBy: 'declared'`), as an adopted entry
  // covers one; a name an adopted entry holds is the adopted entry's (#139), reported.
  const dtcgRadius = [...dtcgRecordable.filter((t) => t.axis === 'radius'), ...themeTokens.radius, ...themeCarried.filter((t) => t.axis === 'radius')] // #663: + the theme's
  const dtcgRadiusFinal = []
  for (const t of dtcgRadius) {
    const adopted = adoptedRadiusEntries.find(([n]) => n === t.name)?.[1]
    if (adopted) { declaredShadowed.push({ rule: 'scales.radius.' + t.name, axis: 'radius', name: t.name, declaredValue: t.px, adoptedValue: entryPx(adopted.value), adoptedFrom: adopted.from, sameValue: pinnedStepSame(adopted, t.px) }); continue }
    dtcgRadiusFinal.push(t)
  }
  const dtcgRadiusNameByPx = new Map()
  for (const t of dtcgRadiusFinal) if (!dtcgRadiusNameByPx.has(t.px)) dtcgRadiusNameByPx.set(t.px, t.name)
  const radiusUncovered = radiusScaleEntries.filter(([, px]) => {
    if (adoptedRadiusNameByPx.has(px)) { radiusObservedCovered.push({ value: px, coveredBy: 'adopted', name: adoptedRadiusNameByPx.get(px) }); return false }
    if (dtcgRadiusNameByPx.has(px)) { radiusObservedCovered.push({ value: px, coveredBy: 'declared', name: dtcgRadiusNameByPx.get(px) }); return false }
    return true
  })
  // Issue #244 — an observed `radius-<px>` whose name an adopted entry holds with a
  // DIFFERENT value used to be filtered out by name, silently. It takes the next free
  // suffix instead (`radius-8-2`), as on the palette and type axes.
  const takenRadiusNames = new Set([...radiusUncovered.map(([n]) => n), ...adoptedRadiusNames, ...dtcgRadiusFinal.map((t) => t.name)])
  const radiusScaleEntriesFinal = radiusUncovered.map((entry) => {
    if (!adoptedRadiusNames.has(entry[0]) && !dtcgRadiusFinal.some((t) => t.name === entry[0])) return entry // #328: or a DTCG radius name
    const name = freeName(entry[0], takenRadiusNames)
    takenRadiusNames.add(name)
    return [name, ...entry.slice(1)]
  })

  // Font families (issue #284) — the `fonts` block. Read from the very items `dna check`
  // judges (`kind: 'fontFamily'`, the style dialects: `font-family` / `font` declarations,
  // `@font-face`, `fontFamily` in a style object, an arbitrary `font-['…']` class, a
  // `next/font/google` named import), through the functions it judges them with
  // (core/fonts.mjs), so the two cannot disagree about what a font usage is. One entry per
  // family (`fontKey`), holding the spelling first seen:
  //   - DECLARED — a custom property that is a font stack (`fontStackProps`: a usage or the
  //     theme reaches its primary family through it), a key of the theme's `fontFamily`, or
  //     an `@font-face`. Annotated `declared`, with the usage count when it is used.
  //   - OBSERVED — named only in usage. Annotated `seen N× in usage — REVIEW`, like an
  //     observed Tailwind colour family.
  // A stack's fallbacks, a generic, and a `var()` dna cannot resolve are none of these.
  const fontItems = [...jsts.fontItems]
  for (const fp of includeWalk(ROOT, cfg)) {
    const rel = path.relative(ROOT, fp)
    if (!lintsAsStylesheet(rel, cfg)) continue
    const txt = safeRead(ROOT, fp, skips)
    if (txt == null) continue
    let items
    try { items = resolverFor(rel, cfg).resolve(rel, txt, fontModel) }
    catch (err) { skips.push({ file: rel, reason: 'parse-error', detail: err.message }); continue }
    for (const it of items) if (it.kind === 'fontFamily') { fontItems.push(it); seeFontUsage(seeUsage, model, rel, txt, it) } // #359
  }
  // #3: a family Tailwind 4's `@theme` declares is used through its class (`font-inter`), so the theme
  // itself is what reaches it
  const themeFonts = [...model.themeFontStacks, ...model.theme4Fonts.map((f) => ({ key: f.name, stack: fontStack(`var(--${f.prop})`) }))]
  const fontProps = fontStackProps(fontItems, themeFonts, model.fontProps)
  // A custom property that IS a font stack, read through, is no longer a value dna could
  // not classify (the palette filter above, which runs before any usage is read, reported
  // it as one). One whose stack leads to a `var()` dna cannot resolve stays reported.
  for (let i = skips.length - 1; i >= 0; i--) if (skips[i].reason === 'unclassified-value' && String(skips[i].file).startsWith('--') && fontProps.reached.has(skips[i].file.slice(2))) skips.splice(i, 1)
  const fontsSeen = new Map() // fontKey → { family, declared, count }
  const seeFont = (family, declared) => {
    const r = fontsSeen.get(fontKey(family)) ?? { family, declared: false, count: 0 }
    if (declared) r.declared = true; else r.count++
    fontsSeen.set(fontKey(family), r)
  }
  for (const family of fontProps.families.values()) seeFont(family, true)
  for (const t of [...model.themeFontStacks, ...model.theme4Fonts]) { const p = primaryFamily(t.stack, model.fontProps); if (p?.family != null) seeFont(p.family, true) }
  for (const it of fontItems) { const p = primaryFamily(it.stack, model.fontProps); if (p?.family != null) seeFont(p.family, !!it.declared) }
  // #328 — a DTCG font family token (or typography part) declares its family, and the entry
  // takes the first such token's name
  for (const t of dtcgRecordable) if (t.axis === 'fonts') { seeFont(t.family, true); const r = fontsSeen.get(fontKey(t.family)); if (!r.dtcg || (r.dtcg.part && !t.part)) r.dtcg = t }
  // #692 (E6) — a family seen only on lines a ds-lint-ignore covers is not recorded
  for (const [k, r] of [...fontsSeen]) if (!r.declared && ignoredOnly(`fonts:${k}`, r.count)) { fontsSeen.delete(k); notRecordedIgnored(r.family, `dna allow font ${JSON.stringify(r.family)} --why "…"`, r.count) }
  // Adopted entries (`dna allow font`, or any provenance other than `code`) are preserved
  // and cover a family seen in source, as on the radius axis (#244); an auto-name an
  // adopted entry holds for a different family takes the next free suffix.
  const adoptedFontEntries = adoptedEntriesOf(cfg.identity?.fonts, seed, 'fonts.', priorSeed)
  // Issue #253's rule, on this axis: with the theme config unread, a family the previous
  // identity recorded that this run did not find may be one only the theme's `fontFamily`
  // declares (or reaches a custom property for). "Not read" is not "declares nothing", so
  // it is carried forward under its own name, flagged (`carriedForward`), never removed.
  const carriedFonts = []
  if (themeUnread.fonts && cfg.identity?.fonts) {
    for (const [n, e] of Object.entries(cfg.identity.fonts)) {
      if (adoptedFontEntries.some(([a]) => a === n) || fontsSeen.has(fontKey(e.value))) continue
      fontsSeen.set(fontKey(e.value), { family: String(e.value), declared: true, count: 0, carried: n })
      carriedFonts.push([n, String(e.value)])
    }
  }
  const adoptedFontNameByKey = new Map()
  for (const [n, e] of adoptedFontEntries) if (!scopeOfEntry(e)?.paths && !adoptedFontNameByKey.has(fontKey(e.value))) adoptedFontNameByKey.set(fontKey(e.value), n) // #692: a scoped entry covers nothing
  const fontObservedCovered = []
  const takenFontNames = new Set(adoptedFontEntries.map(([n]) => n))
  const fontEntriesFinal = [...fontsSeen.values()]
    .filter((r) => {
      const name = adoptedFontNameByKey.get(fontKey(r.family))
      if (name != null) fontObservedCovered.push({ value: r.family, coveredBy: 'adopted', name })
      return name == null && (r.declared || !heldInSomeFiles('fonts', r.family, `fonts:${fontKey(r.family)}`)) // #757
    })
    .map((r) => ({ ...r, slug: r.carried ?? r.dtcg?.name ?? fontEntryName(r.family) }))
    // declared first, by name; then observed, most used first
    .sort((a, b) => (b.declared - a.declared) || (a.declared ? 0 : b.count - a.count) || a.slug.localeCompare(b.slug) || a.family.localeCompare(b.family))
    .map((r) => { const name = freeName(r.slug, takenFontNames); takenFontNames.add(name); return [name, r.family, r] })

  // The observed-spacing block renders through `provLine` under `scales.spacingObserved.*`,
  // so that is the rule namespace a seed rule would have to use to govern one of these
  // values — see `adoptedEntriesOf` rule 2. (The adopted entries' own names are whatever
  // `dna allow spacing` wrote: `step-<px>`, or the `--as` name since #250.)
  // #444 — an adopted spacing entry consults NO seed: its rule key has the observed scale's
  // namespace (`scales.spacingObserved.<name>`), where no seed rule applies (always from: code), so
  // every non-code `from` on it is kept as written. `allow.mjs` asks the same (`seedsFor`).
  const adoptedSpacingEntries = adoptedEntriesOf(cfg.identity?.spacingScaleAdopted, [], 'scales.spacingObserved.', [])
  // Issue #276 — the `scales.spacing` grid line, asked the same question (rule key
  // `scales.spacing`, the one `provLine` renders it under). `null` unless it is preserved.
  const adoptedGrid = adoptedEntriesOf({ spacing: cfg.identity?.entriesByRule?.['scales.spacing'] }, seed, 'scales.', priorSeed)[0]?.[1] ?? null
  // Issue #139 revision: freshSpacingPxSet was only checking the DECLARED spacing scale
  // (modelNoIdentity.spacingScale, from a Tailwind theme.spacing config) — never actual
  // observed usage. Must also union in spacingObservedMerged (built above, #131 — the
  // merged CSS-declaration + JS/TS-usage spacing set), same "merge every observed source"
  // pattern radius/color already use, otherwise a value adopted purely from Tailwind
  // arbitrary-class usage (e.g. `p-[31px]`, never in a declared scale) is wrongly reported
  // as no longer observed.
  const freshSpacingPxSet = new Set([
    ...(modelNoIdentity.spacingScale || []),
    ...spacingObservedMerged.map(([px]) => px),
  ])
  // spacingScale's bare enforcement array has no per-item provenance to preserve — it's
  // just numbers — so an adopted spacing value's VALUE is unioned straight into it
  // (surviving --force regardless of source re-observation, same guarantee as every
  // other axis); its provenance lives in the new spacingScaleAdopted block rendered
  // below, verbatim, alongside it.
  // #692 — not a step adopted for some files only (`in: "<paths>"`): the array is every file's
  const spacingScaleFinal = [...new Set([...(spacingScaleSorted || []), ...adoptedSpacingEntries.filter(([, e]) => !scopeOfEntry(e)?.paths).map(([, e]) => entryPx(e.value)).filter((px) => px != null)])].sort((a, b) => a - b)
  // Issue #253 — the same fact on the spacing axis. With the config unread,
  // `spacingScaleSorted` is the previous identity's own array (`model.spacingScale`, see
  // model.mjs, and #258's note where it is built), so an unloadable config never removes
  // these values; but `theme.spacing` is the source that
  // declares them and it was not read, so they are counted as carried, not as verified.
  // Adopted values are excluded — they are recorded decisions, kept on their own terms.
  const adoptedSpacingValues = new Set(adoptedSpacingEntries.map(([, e]) => entryPx(e.value)))
  const carriedSpacing = themeUnread.spacing && cfg.identity?.spacingScale?.length
    ? spacingScaleFinal.filter((px) => !adoptedSpacingValues.has(px) && !dtcgSpacingPx.has(px))
    : []
  // Issue #277 — Lead decision 2 of #258 (no loaded theme declares a spacing scale: the
  // previous array stays the base, nothing removed on a guess) is unchanged, and now SAID.
  // The array was kept under a green tick even when the theme's whole `spacing` block had
  // been deleted, and nothing told the reader those values are no longer declared
  // anywhere. Every value of the previous array that no `spacingScaleAdopted` entry holds
  // is listed (`runStart` prints a `⚠` line under the diff; `structured` and the draft
  // carry it), with the two ways out. Not set when the theme's spacing was not READ (that
  // is `carriedSpacing` above), and empty on a project whose array is all adopted.
  const spacingScaleUndeclared = !themeUnread.spacing && !modelNoIdentity.spacingScale && cfg.identity?.spacingScale?.length
    ? { values: spacingScaleFinal.filter((px) => !adoptedSpacingValues.has(px)), themeConfig: model.tokenConfig?.file ?? null }
    : null
  // Issue #244 — the covered-value rule on `spacingObserved`: an observed px an adopted
  // spacing entry already holds (`dna allow spacing 12` → `step-12`) is not re-listed as
  // `spacing-12`, which only repeated a value `spacingScale` already enforces. Counted on
  // the summary line and listed in `structured.spacingObservedCovered`. The adopted entry
  // stays still-observed: `freshSpacingPxSet` above reads the unfiltered scan.
  // Only ADOPTED entries cover, as on type and radius. A Tailwind-theme `spacingScale`
  // value does not: listing usage of a theme step is what `spacingObserved` has always
  // done on projects that adopted nothing (and without a loaded theme scale the array is
  // the identity's own previous one, which cannot tell a declaration from last run's
  // output).
  // No name collision is possible here: adopted entries live in `spacingScaleAdopted`, a
  // separate block from `spacingObserved`, so an auto-name never shares a map with them.
  const adoptedSpacingNameByPx = new Map()
  for (const [n, e] of adoptedSpacingEntries) { if (scopeOfEntry(e)?.paths) continue; const px = entryPx(e.value); if (!adoptedSpacingNameByPx.has(px)) adoptedSpacingNameByPx.set(px, n) } // #692: a scoped entry covers nothing
  const spacingObservedCovered = []
  const spacingObservedFinal = spacingObservedMerged.filter(([px]) => {
    if (adoptedSpacingNameByPx.has(px)) { spacingObservedCovered.push({ value: px, coveredBy: 'adopted', name: adoptedSpacingNameByPx.get(px) }); return false }
    if (heldInSomeFiles('spacingObserved', px, `spacing:${px}`)) return false // #757
    return true
  })

  if (!paletteFinal.length && !typeFinal.length && !observedEntriesFinal.length && !keptColorEntries.length && !Object.keys(varValues).length && !newFamilies.length && !spacingScaleFinal.length && !spacingObservedMerged.length && !jsFontSizeCandidates.length && !declaredScaleSorted.length && !radiusScaleEntriesFinal.length && !radiusIdiomCounts.size && !adoptedColorEntries.length && !adoptedTypeEntries.length && !adoptedRadiusEntries.length && !adoptedSpacingEntries.length && !fontEntriesFinal.length && !adoptedFontEntries.length && !dtcgPaletteFinal.length && !dtcgRadiusFinal.length) {
    return {
      status: 'no-op',
      message: 'No identity to extract — sources found, but no CSS custom properties, no type scale, and no Tailwind color-family usage.',
      inventoryBackfill,
      ...(hadConfig ? inventoryDirsNotFoundExtra : {}), // (no starter config is written on this path)
      skipped: skippedResult(skips),
      // Issue #253 — nothing to extract AND the theme config was not read: say which.
      ...(themeConfigFailed ? { themeConfigNotLoaded: { file: themeConfigFailed.file, reason: themeConfigFailed.reason, detail: themeConfigFailed.detail } } : {}),
      ...(keysFailing.length ? { themeKeysFailing: keysFailing } : {}), // #324 (item 2)
      // Issue #218 — a project whose ONLY font-size signal is `text-sm` now correctly has
      // nothing to extract (Tailwind's default table is not this project's scale), and
      // that is exactly the run where the built-ins it DID see must still be named.
      builtinFontSizes,
    }
  }
  // Issue #159 — every seed entry an actual `provLine` lookup hits (across every axis:
  // palette declared/observed, scales.type, scales.spacing, scales.spacingObserved,
  // scales.fontSizeObserved, scales.declaredScale, scales.radius) is recorded here so a
  // rule that matched nothing can be reported below, without changing which entry
  // `seedFor` picks. Adopted entries (rendered via `adoptedProvLine`) bypass seed lookup
  // entirely and are reconciled separately below.
  const matchedSeedEntries = new Set()
  const seedObservedSkipped = new Map() // #444: seed rules not applied to the observed scales (`observedSeed`)
  // Issue #200 (item 1) — a true specificity tie between two seed rules, keyed by the
  // lookup rule text (e.g. "palette.brand-blue"); populated by `seedFor` via `matched`.
  matchedSeedEntries.ambiguousSeedRules = new Map()

  // -------------------------------------------------------------------------
  // Issue #201 — the carry-forward context: what the identity file THIS RUN IS ABOUT TO
  // OVERWRITE recorded, read back through `parseIdentityText` (the one parser every
  // other consumer uses — a second, writer-private reader is design-law test 4's exact
  // failure). Read from disk rather than from `cfg.identity`: `loadConfig` may have been
  // handed an identity from elsewhere, and what must be preserved is specifically the
  // bytes about to be replaced.
  //
  // It is only ever consulted for `at`, hand-written `reason` text and hand-written
  // trailing comments. Values, `from` and seed authority are re-derived exactly as
  // before, so a plain first `dna start` (no file on disk) is bit-for-bit unaffected.
  // -------------------------------------------------------------------------
  // Issue #276 — read as LF; `priorEol` says how the file is written back (`splitEol`).
  const priorRaw = fs.existsSync(identityPath) ? safeRead(ROOT, identityPath, skips) : null
  const priorEol = priorRaw != null ? splitEol(priorRaw) : null
  const priorText = priorEol?.text ?? null
  const priorParsed = priorText != null ? parseIdentityText(priorText) : null
  const priorContext = {
    entries: priorParsed?.entriesByRule ?? {},
    annotations: priorParsed?.annotations ?? {},
    // Issue #259 — where each entry was in the file on disk, so text that is replaced or
    // not carried is named with its line number as well as its words.
    lines: priorParsed?.entryLines ?? {},
    reasonConflicts: [],
    // Issue #362 — the seed the identity recorded (`priorSeed`, above), for `seedStamp`'s
    // new-token test; and every token a glob seed rule newly matched this run, for the report.
    priorSeed,
    globNewlyMatched: [],
  }
  // Issue #362 (ADR-0005) — every recorded entry a live seed rule matches but that no longer
  // holds the rule's stamp: a hand fix, kept verbatim by `adoptedEntriesOf` (rendered with the
  // adopted entries). Each is named — the diff and a first run print `seedRuleLines` — with
  // the stamp the rule would have written, never left to look like an unexercised rule.
  const seedNotApplied = [
    ...handFixesOf(cfg.identity?.palette, seed, 'palette.', priorSeed, matchedSeedEntries),
    ...handFixesOf(cfg.identity?.typeEntries, seed, 'scales.type.', priorSeed, matchedSeedEntries),
    ...handFixesOf(cfg.identity?.radiusEntries, seed, 'scales.radius.', priorSeed, matchedSeedEntries),
    // (#444: adopted spacing entries consult no seed — see `adoptedSpacingEntries`)
    ...handFixesOf(cfg.identity?.spacingScaleAdopted, [], 'scales.spacingObserved.', [], matchedSeedEntries),
    ...handFixesOf(cfg.identity?.fonts, seed, 'fonts.', priorSeed, matchedSeedEntries),
    ...handFixesOf({ spacing: cfg.identity?.entriesByRule?.['scales.spacing'] }, seed, 'scales.', priorSeed, matchedSeedEntries),
  ].map((h) => ({ ...h, line: priorContext.lines[h.rule] ?? null }))
  // Every trailing comment this file writes goes through here. `rule` is the same key
  // `provLine` uses, so the human half of that line's previous comment is found by the
  // same identity on both sides; `generated` is the fresh tool-generated note (possibly
  // empty). Human half first, generated note appended after ` · ` — the human half is
  // the one that cannot be regenerated, and `humanAnnotation` strips the generated half
  // back out on the next read, so re-running never accumulates duplicate notes.
  // `{ rule, generated }` is passed through so `humanAnnotation` can apply the one
  // rule-scoped pattern (`scales.declaredScale.*`'s `# 16px` readout) that is only a
  // generated note on that axis and only when it matches what this entry is about to be
  // stamped with. Everywhere else it is inert.
  // Rules whose annotation changes `identityDiff` already reports on one of its five
  // axes. Everything else annotatable — declaredScale, spacingObserved, fontSizeObserved,
  // radiusIdioms — has no axis, so a change to its comment was invisible to the diff and
  // fell through to the byte-level "identity rewritten" fallback, which then guessed at a
  // cause. Those changes are now reported as what they are.
  //
  // Issue #217 — asked of `axisOfRule`, the differ's own answer, instead of a second list
  // of prefixes kept here by hand. With every block now on an axis the two lists would
  // have been identical at birth and free to drift at the first new block, and either
  // direction is a real defect: a rule in both channels is reported twice, a rule in
  // neither is the invisible change this issue exists to end. `DIFF_AXIS_NAMESPACES` is
  // what the differ can label, so a namespace missing from it is exactly a rule with no
  // axis — and that is the only thing this channel should still be catching.
  const AXIS_COVERED = (rule) => hasDiffAxis(rule)
  const offAxisAnnotationChanged = []
  // Lines whose ONLY change is one of this tool's own review counts being re-derived
  // (`# seen 2×` → `# seen 3×`), with no human note on either side. That happens whenever
  // someone uses an existing token once more — most runs on a living project. It is not an
  // entry change, so the diff correctly says nothing about it and stays free of count
  // noise; but that left the byte-level fallback seeing an unexplained differing line and
  // asserting "a note that was not recognised as a comment may have been dropped" when
  // nothing of the kind occurred — the "never invent" half of the design law, and strictly
  // worse than the calm "identity unchanged" this path used to print. Recorded here, where
  // the writer KNOWS it re-derived a count, so the fallback can account for those lines
  // instead of guessing at them. Deliberately NOT a diff category.
  const generatedNoteChurn = []
  // ONE context builder for every annotation classification in this function, so the two
  // callers below cannot drift apart about what an entry's prior state was. `priorValue`
  // is what `scales.declaredScale.*` needs to recognise the readout the PREVIOUS run
  // wrote once the value has moved (see `isScopedGeneratedAnnotation`, F7); every other
  // rule ignores it.
  // Issue #281 — a NEGATIVE observed spacing step (`spacing--8`, written before spacing
  // was observed by magnitude) is folded into the magnitude entry that replaces it. What a
  // human wrote on it is moved, in this view of the file on disk, to that entry's key, and
  // from there the ordinary carry-forward (`annotate` / `provLine`, below) keeps it: the
  // hand note is appended to the entry's own, attributed (`(from spacing--8) …`), never in
  // place of it; a hand-written `reason` is carried when the entry has none, and becomes
  // an attributed note when it has. Only when the magnitude entry is written this run —
  // otherwise the legacy entry is a plain removal, named with its note as before, and so
  // is a `spacing-0` (no step replaces a zero). `from` is not carried: an observed entry's
  // authority is re-derived from the seed on every run, for every entry.
  // The entries a note was moved to: their change is reported by the entry diff, against
  // the comment that really was on disk, and not a second time by `annotate` below against
  // this view's composed one (text that was never in the file).
  const foldedNoteRules = new Set()
  {
    const OBS = 'scales.spacingObserved.'
    const written = new Set(spacingObservedFinal.map(([px]) => px))
    const ctxOf = (rule) => ({ rule, generated: '', priorValue: priorContext.entries[rule]?.value })
    for (const [rule, e] of Object.entries(priorContext.entries)) {
      const px = entryPx(e?.value)
      // ...or into the ADOPTED entry that holds the magnitude (`dna allow spacing 13`
      // covers the observed 13, so no `spacing-13` is written): its line carries a comment
      // through the same `annotate`. An adopted entry is written back verbatim, `reason`
      // included, so there a legacy reason always becomes an attributed note.
      const adoptedName = adoptedSpacingNameByPx.get(-px)
      if (!rule.startsWith(OBS) || !(px < 0) || !(written.has(-px) || adoptedName != null)) continue
      const into = written.has(-px) ? `${OBS}spacing-${-px}` : `scales.spacingScaleAdopted.${adoptedName}`
      const tag = `(from ${rule.slice(OBS.length)})`
      const target = priorContext.entries[into]
      const moved = [humanAnnotation(priorContext.annotations[rule], ctxOf(rule))]
      if (e.reason && (e.from ?? 'code') === 'code') {
        if (!written.has(-px)) moved.push(`reason: ${e.reason}`)
        else if (target && !target.reason) priorContext.entries[into] = { ...target, reason: e.reason }
        else if (!target) priorContext.entries[into] = { value: String(-px), from: 'code', reason: e.reason }
        else if (target.reason !== e.reason) moved.push(`reason: ${e.reason}`)
      }
      const cur = priorContext.annotations[into] ?? null
      const own = humanAnnotation(cur, ctxOf(into))
      const add = moved.filter(Boolean).map((t) => `${tag} ${t}`).filter((t) => !(own ?? '').split(HUMAN_NOTE_SEP).includes(t))
      if (add.length) { priorContext.annotations[into] = [own, ...add, generatedAnnotation(cur, ctxOf(into))].filter(Boolean).join(HUMAN_NOTE_SEP); foldedNoteRules.add(into) }
      delete priorContext.annotations[rule]
    }
  }
  const annCtx = (rule, generated = '') => ({ rule, generated, priorValue: priorContext.entries[rule]?.value })
  // Issue #253 — "still observed" for an adopted type or spacing entry is partly answered
  // by the theme (a value `theme.fontSize` / `theme.spacing` declares counts as observed).
  // With the theme unread that half of the answer is unknown, and stamping the entry
  // "not seen by the static scan" would be a finding this run did not make. The entry
  // keeps the state the previous run recorded: unmarked stays unmarked, marked stays
  // marked. Inert unless the config failed to load over an existing identity.
  const observedStateUnverifiable = (rule, axis) => {
    if (!themeUnread[axis] || !priorParsed || !(rule in priorContext.entries)) return false
    return !/(^| · )adopted[;,] /.test(generatedAnnotation(priorContext.annotations[rule], annCtx(rule)) ?? '')
  }
  //
  // Issue #261 — which leaves a note that is the PREVIOUS run's, on a line this run wrote:
  // an entry left unmarked may no longer be declared anywhere, and one left marked may be
  // declared by the very config that did not load. Re-wording the note in the file would
  // break what #253 guarantees (a failing run that changes nothing else leaves
  // identity.yaml byte-identical), so the file keeps it and the OUTPUT says so: every
  // adopted type / spacing entry this run's scan did not see is recorded here, with
  // whether its line carries the note, and reported by name (`notesNotReevaluated`: a `⚠`
  // line from `runStart`, the draft, `structured`). Empty unless the config failed.
  const notesNotReevaluated = []
  const adoptedStillObserved = (rule, axis, name, entry, seenFresh) => {
    if (seenFresh) return true
    const kept = observedStateUnverifiable(rule, axis)
    // (asked once for the file and once for `structured`: one record per entry)
    if (themeUnread[axis] && !notesNotReevaluated.some((n) => n.rule === rule)) notesNotReevaluated.push({ rule, axis, name, value: entryPx(entry.value), note: kept ? 'absent' : 'present' })
    return kept
  }
  // #291 — the note on a preserved type / radius / spacing entry: none when the scan saw
  // its value, `ADOPTED_NOTE` when it did not — and, for a value with no px at all
  // (`"50%"`), `UNREAD_VALUE_NOTE`: such an entry is kept (it is the human's) but is no
  // step, and "not seen by the static scan" would say it is one that went unobserved.
  const adoptedNote = (entry, stillObserved) => (entryPx(entry.value) == null ? UNREAD_VALUE_NOTE : stillObserved ? '' : ADOPTED_NOTE)
  const typeStillObserved = (name, entry) => adoptedStillObserved('scales.type.' + name, 'type', name, entry, freshFontPxSet.has(entryPx(entry.value)))
  const spacingStillObserved = (name, entry) => adoptedStillObserved('scales.spacingScaleAdopted.' + name, 'spacing', name, entry, freshSpacingPxSet.has(entryPx(entry.value)))
  // Issue #217 — lines whose generated note changed only because a count carried over
  // from the previous scan was MARKED as such (`# seen 2×` → `# seen 2× (prior scan)`).
  // Kept apart from `generatedNoteChurn` above: that bucket's honesty line says "N review
  // counts re-derived", and a carried count is precisely one that was NOT re-derived.
  // Folding the two together would make the sentence that exists to be accurate untrue.
  const carriedCountMarks = []
  const annotate = (rule, generated = '', { carried = false } = {}) => {
    const ctx = annCtx(rule, generated)
    const priorComment = priorContext.annotations[rule] ?? null
    const merged = mergeAnnotation(humanAnnotation(priorComment, ctx), generated)
    // Same event, same tally, on every axis — the fallback is axis-blind, so this must be
    // too. (The off-axis channel below is a different question: what the DIFF reports.)
    if (priorParsed && priorComment !== merged && humanAnnotation(priorComment, ctx) == null && humanAnnotation(merged, ctx) == null) {
      (carried ? carriedCountMarks : generatedNoteChurn).push({ rule, name: rule.slice(rule.lastIndexOf('.') + 1) })
    }
    // Report an off-axis comment change when the HUMAN half moved, or when the human half
    // exists and the line is being re-composed around it (the `# 12px` → `# 12px · 16px`
    // merge: the note is intact but the line genuinely changes, and reporting it here is
    // what keeps it out of the byte-level fallback). A purely generated note changing its
    // own count (`seen 2×` → `seen 3×`) has no human half and is not reported — the same
    // noise rule the axis diff uses.
    //
    // Issue #217 split the two halves of that condition, because they are answered by
    // different places. A MOVED human half is an entry-level annotation change, which the
    // axis diff reports itself — so this channel only takes it when the rule has no axis,
    // exactly as before. A RE-COMPOSED line whose human half is intact is invisible to the
    // axis diff on every axis, not just the off-axis ones: both sides parse to the same
    // note, so nothing there can see that the bytes moved. Before #217 that case was
    // caught here only because `declaredScale` happened to have no axis; giving it one
    // silently handed the case back to the byte-level fallback, which then announced a
    // possible dropped note on an intended merge. It is reported here on every axis now —
    // which also closes the same hole on palette/type/radius, where it was never covered.
    if (priorParsed) {
      const wasHuman = humanAnnotation(priorComment, ctx)
      const nowHuman = humanAnnotation(merged, ctx)
      const humanMoved = wasHuman !== nowHuman
      const recomposedOnly = !humanMoved && wasHuman != null && priorComment !== merged
      if (!foldedNoteRules.has(rule) && (recomposedOnly || (humanMoved && !AXIS_COVERED(rule)))) {
        offAxisAnnotationChanged.push({ rule, from: priorComment, to: merged })
      }
    }
    return merged ? `   # ${merged}` : ''
  }
  // The GENERATED half of a line's previous comment — the exact complement of
  // `humanAnnotation`. Used only where this pass has NO count to report and the previous
  // pass did: a `scales.type` step with `count == null`. Before #240 that was every step
  // on any run where an identity already existed (start re-used model.mjs's fold of the
  // identity's own `scales.type`, and a folded-in entry carries no observation count);
  // since #240 it is only a theme-sourced step (never counted), which carries a previous
  // count only when a usage-derived step of the same name preceded it. Rendering `''`
  // there deleted a `# seen 2×` the
  // tool itself had written one run earlier — the quirk #158 documented and left alone,
  // which made this the only thing standing between a no-hand-edits project and a
  // byte-identical `--force` until #240. Carrying the
  // note forward reports what was last actually observed rather than silently erasing it;
  // it is never synthesised, only re-emitted.
  //
  // Issue #217 — and re-emitted verbatim it read as THIS run's finding. `# seen 2×` is
  // written in the present tense; a project that has since dropped to one usage was shown
  // a two-run-old number with nothing to say so, which is the "never invent" law in its
  // quietest form: not a fabricated value, a fabricated tense. The count itself is real
  // and the last one actually observed, so deleting it would be the omission half of the
  // same law. It is re-emitted with the one missing fact — which scan produced it. The
  // marked form is registered in `GENERATED_ANNOTATIONS` (core/identity.mjs), so the next
  // read still classifies it as this tool's own note rather than promoting it to a
  // hand-written one, and marking an already-marked note is a no-op (the count pattern no
  // longer matches), so the suffix can never accumulate.
  //
  // Issue #261 — `seen once — REVIEW: …` is a count too, and was left out: a step CARRIED
  // because the theme config did not load (`carriedTypeNames`) is by definition one this
  // run's scan did not see, yet it kept a present-tense "seen once" beside a sibling that
  // read "seen 2× (prior scan)". It gets the same mark, on such a step only (`once`): the
  // step is only ever carried when the scan stopped reproducing it, so the file is already
  // changing on that run and #253's byte-identity (a failing run that changes nothing
  // else) is untouched — and a project whose config loads never reaches this.
  const markCarriedCounts = (note, { once = false } = {}) => String(note)
    .split(HUMAN_NOTE_SEP)
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => s.replace(/^seen (\d+)×((?: — REVIEW: delete if outlier, keep if real step| — decided by ds-lint-ignore: ".*")?)$/, 'seen $1× (prior scan)$2'))
    .map((s) => (once ? s.replace(/^seen once((?: — REVIEW: delete if outlier, keep if real step| — decided by ds-lint-ignore: ".*")?)$/, 'seen once (prior scan)$1') : s))
    .join(HUMAN_NOTE_SEP)
  const priorGenerated = (rule, opts) => markCarriedCounts(generatedAnnotation(priorContext.annotations[rule], annCtx(rule)), opts)
  // Human annotations on entries the fresh extraction did NOT reproduce would otherwise
  // vanish with the line that carried them. Each rule rendered below is struck off this
  // set; whatever is left is reported by name in the diff (see `handNotesDropped`).
  // Issue #217 — standalone `# …` comment lines a human wrote between a block's key line
  // and that block's first entry. The writer re-renders every line from scratch, so a
  // comment that is not on an entry line had nowhere to survive: `--force` deleted it.
  // `parseIdentityText` now attributes such a run to the block it opens (see
  // `blockComments` there), and `blockLead` re-emits it in the same place, at the block's
  // own indent. Entries below it may be added, removed or reordered by the fresh
  // extraction — the comment is about the block, so it stays at the top of the block.
  //
  // A block the fresh extraction no longer writes at all (its axis became empty) has
  // nowhere to put its comment. That is the one case this cannot preserve, so it is
  // reported by name instead — the same treatment `handNotesDropped` gives a trailing
  // note whose entry disappeared. Nothing is both unkept and unreported.
  const unrenderedBlockComments = new Map(Object.entries(priorParsed?.blockComments ?? {}))
  const blockLead = (blockRule, indent) => {
    const lines = unrenderedBlockComments.get(blockRule)
    if (!lines) return
    unrenderedBlockComments.delete(blockRule)
    for (const c of lines) L.push(`${' '.repeat(indent)}# ${c}`)
  }
  const unrenderedHandNotes = new Map()
  for (const [rule, comment] of Object.entries(priorContext.annotations)) {
    // Asked WITH the entry's context, as every other classification in this function is
    // (`annCtx`). Without it the one generated note whose text is not self-identifying —
    // `scales.declaredScale`'s `# 12px` readout — counted as a human's, so removing such
    // an entry printed "entry no longer extracted (had a hand-written note: "12px")"
    // about a note dna itself had written (#259: a false report of lost hand text is the
    // same defect as a missing one).
    const human = humanAnnotation(comment, annCtx(rule))
    if (human) unrenderedHandNotes.set(rule, human)
  }
  const rendered = (rule) => { unrenderedHandNotes.delete(rule); return rule }
  // Issue #259 — the comment on a line that carries no entry (see `KEY_LINE_NOTES`). The
  // first line holding a key is the one whose comment is written back; a key line the
  // file had twice, and a key line this run no longer writes, have nowhere to put theirs,
  // and both are named in `dropped` below instead.
  const priorKeyLines = new Map(), extraKeyLines = []
  for (const k of priorParsed?.keyLines ?? []) { if (priorKeyLines.has(k.rule)) extraKeyLines.push(k); else priorKeyLines.set(k.rule, k) }
  const unrenderedKeyLines = new Map(priorKeyLines)
  // Key lines whose comment changed with no hand text on either side: dna's own note
  // written for the first time, or re-worded. The byte guard's accounting reads this the
  // way it reads `generatedNoteChurn` — the writer saying what it did, not a guess.
  const keyNoteUpdates = []
  const keyNote = (rule) => {
    const was = priorKeyLines.get(rule)
    unrenderedKeyLines.delete(rule)
    const { text, human } = composeKeyLineComment(rule, was?.comment)
    if (was && text !== was.comment) {
      // hand text kept, the line re-composed around it: said in the diff, like any other
      // comment that moved. No hand text: bookkeeping.
      if (human != null) offAxisAnnotationChanged.push({ rule, from: was.comment, to: text })
      else keyNoteUpdates.push({ rule })
    }
    return text ? `   # ${text}` : ''
  }

  // -------------------------------------------------------------------------
  // Issue #359 — ONE rule for REVIEW, shared with `dna doctor` (core/backlog.mjs). The
  // entries about to be written, in the shape `identityRows` reads back from the file:
  // `observed` is what the written line will say — `from: code` (a seed rule may stamp
  // another authority) and recorded from usage, not declared or adopted. The criterion
  // (`reviewCandidates`) is asked against the identity as it will be read: this run's grid,
  // adopted spacing values, spacing scale, declared scale and radius idioms. A candidate
  // whose every counted usage a reasoned ds-lint-ignore covers (`reviewTally`) carries that
  // reason in place of REVIEW; an entry that is no candidate carries its plain count.
  // -------------------------------------------------------------------------
  const fromCode = (rule) => String(seedFor(seed, rule, null)?.from ?? 'code') === 'code'
  const dtcgTypeTok = (n, px) => (model.dtcgTokens.get(n)?.axis === 'type' && model.dtcgTokens.get(n).px === px && !carriedTypeNames.has(n) ? model.dtcgTokens.get(n) : null)
  const reviewRows = {
    // #444 — the observed scales are observations whatever `from` says (always `from: code`: no seed
    // rule applies to them, `observedSeed`; a decision is `dna allow`): `entriesOf` (core/backlog.mjs) reads them so
    spacing: spacingObservedFinal.map(([px, count]) => ({ rule: `scales.spacingObserved.spacing-${px}`, px, count, observed: true })),
    radius: [
      ...dtcgRadiusFinal.map((t) => ({ rule: 'scales.radius.' + t.name, px: t.px, count: null, observed: false })),
      ...radiusScaleEntriesFinal.map(([n, px, count]) => ({ rule: 'scales.radius.' + n, px, count, observed: fromCode('scales.radius.' + n) })),
      ...adoptedRadiusEntries.map(([n, e]) => ({ rule: 'scales.radius.' + n, px: entryPx(e.value), count: null, observed: false })),
    ].filter((e) => Number.isFinite(e.px)),
    type: [
      ...typeFinal.map(([n, px, count]) => {
        const rule = 'scales.type.' + n
        if (dtcgTypeTok(n, px)) return { rule, px, count: null, observed: false }
        // a step with no count of this run's carries the previous note (`priorGenerated`), read as doctor reads it
        const c = count == null ? noteFacts({ annotations: { [rule]: priorGenerated(rule, { once: carriedTypeNames.has(n) }) } }, rule).count : count
        return { rule, px, count: c, observed: fromCode(rule) }
      }),
      ...adoptedTypeEntries.map(([n, e]) => ({ rule: 'scales.type.' + n, px: entryPx(e.value), count: null, observed: false })),
    ].filter((e) => Number.isFinite(e.px)),
    fontSizeObserved: jsFontSizeCandidates.map(([px, count]) => ({ rule: `scales.fontSizeObserved.js-fontSize-${px}`, px, count, observed: true })),
    palette: [
      ...observedEntriesFinal.map(([name, hex, count]) => ({ rule: 'palette.' + name, value: hex, count, observed: fromCode('palette.' + name) })),
      ...adoptedColorEntries.map(([n, e]) => ({ rule: 'palette.' + n, value: String(e.value), count: null, observed: false })),
    ],
    families: newFamilies.map(([f, count]) => ({ rule: 'families.allowed.' + f, value: f, count, observed: true })),
    fonts: [
      ...fontEntriesFinal.map(([name, family, r]) => ({ rule: 'fonts.' + name, value: family, count: r.count, observed: !r.declared && r.carried == null && fromCode('fonts.' + name) })),
      ...adoptedFontEntries.map(([n, e]) => ({ rule: 'fonts.' + n, value: String(e.value), count: null, observed: false })),
    ],
  }
  const reviewModel = {
    scale: adoptedGrid ? Number(adoptedGrid.value) : model.scale,
    spacingAdopted: new Set(adoptedSpacingEntries.map(([, e]) => entryPx(e.value)).filter((px) => px != null).map(Math.abs)),
    radiusIdioms: new Set(radiusIdiomLabels),
  }
  const reviewCfg = { ...cfg, rules: reviewRules }
  resolveSpacingRule(reviewCfg, {
    spacingScale: spacingScaleFinal.length ? new Set(spacingScaleFinal) : null,
    declaredScale: declaredScaleSorted.length ? new Set(declaredScaleSorted.map(([, , px]) => px)) : null,
  })
  const reviewOf = new Map(reviewCandidates(reviewRows, reviewModel, reviewCfg).map((v) => [v.entry, { ...v, reasons: ignoreDecision(reviewTally.get(`${v.axis}:${v.key}`)) }]))
  // The note on an observed entry's line (`reviewNoteText`): its count, and REVIEW or the
  // reasons of the ignores that decided it, as the rule says. Every line it is asked about
  // whose state differs from the note on disk is recorded for the `--force` report.
  const reviewNoteChanges = []
  const reviewState = (note) => (REVIEW_MARK.test(note) ? 'review' : / — decided by ds-lint-ignore: /.test(note) ? 'decided' : 'none')
  const reviewNote = (rule, kind, count, also = null) => {
    const r = reviewOf.get(rule)
    const state = !r ? 'none' : r.reasons ? 'decided' : 'review'
    if (priorParsed && (rule in priorContext.annotations || priorParsed.entryLines?.[rule] != null)) {
      const wasNote = generatedAnnotation(priorContext.annotations[rule], annCtx(rule))
      const was = reviewState(wasNote)
      // Named whenever the state moved (#411: whether or not the count moved with it)
      if (was !== state) reviewNoteChanges.push({ rule, name: rule.slice(rule.lastIndexOf('.') + 1), from: was, to: state, ...(r ? { why: r.why } : {}), ...(r?.reasons ? { reasons: r.reasons } : {}) })
    }
    return reviewNoteText(kind, state, count, { also, reasons: r?.reasons ?? [] })
  }

  const L = []
  L.push(`# .dna/identity.yaml — generated by \`dna start\` on ${today()}`)
  L.push('# Per-rule provenance: { value, from, at } — which side held authority when the')
  L.push('# value was set. Values extracted from code are from: code; entries matching the')
  L.push(`# provenance seed keep their recorded authority.${seed.length ? '' : ' (no seed configured)'}`)
  L.push('#')
  for (const h of IDENTITY_HEADER_LINES) L.push(h)
  // consumption scan (for role-prefixed literals): which vars does component code use?
  const consumedInCode = new Set()
  for (const fp of includeWalk(ROOT, cfg)) {
    if (lintsAsStylesheet(path.relative(ROOT, fp), cfg)) { // #234: + `.pcss` (every stylesheet type `dna check` lints)
      // Issue #238 — parsed declarations only, as every other stylesheet scan here.
      // The raw-text regex this replaces counted `var(--x)` inside a comment or a
      // quoted string as consumption, and its definition-stripping pattern
      // (`--x: …;`) could run past a `}` when the last declaration in a block had no
      // `;`. Usage only — a custom-property definition is not consumption — and
      // quoted strings / `url(...)` contents are dropped from the value first.
      const txt = safeRead(ROOT, fp, skips)
      if (txt == null) continue
      let cssRoot
      try { cssRoot = parseStylesheet(fp, txt) }
      catch (err) { skips.push({ file: path.relative(ROOT, fp), reason: 'parse-error', detail: err.message }); continue }
      walkStyleDecls(fp, cssRoot, (decl) => {
        if (isCustomPropDecl(decl.prop)) return
        for (const ref of varRefNames(sanitizeValueForColorScan(stripCssComments(decl.value, { remove: true })))) consumedInCode.add(ref)
      })
    } else if (VAR_REF_JS_RE.test(fp)) {
      // usage only — definitions don't count as consumption
      const txt = safeRead(ROOT, fp, skips)
      if (txt == null) continue
      for (const ref of varRefNames(stripDeclsInText(txt))) consumedInCode.add(ref)
    }
  }
  const tiers = inferTiers(varValues, consumedInCode)
  // Issue #328 — the DTCG alias graph, read by the same rule: an alias is semantic (and
  // resolves to the colour its chain ends at), a token another token refers to is a
  // primitive, anything else has no tier. No consumption signal (dna does not invent the
  // CSS variable a build would emit), so a flat DTCG file gets no tier at all.
  const dtcgTierValues = nameKeyed()
  for (const t of dtcg?.tokens ?? []) dtcgTierValues[t.name] = t.refs.length ? { ref: t.refs[0] } : (t.resolves ?? t.px ?? t.family)
  const dtcgTiers = dtcg ? inferTiers(dtcgTierValues, new Set(), (v) => (v && typeof v === 'object' ? [v.ref] : [])) : nameKeyed()
  const dtcgTierExtra = (n) => {
    const t = dtcgTiers[n]
    if (!t) return ''
    return `, tier: ${t.tier}${t.resolves ? `, resolves: ${yq(t.resolves)}` : ''}`
  }
  const tierExtra = (n) => {
    const t = tiers[n]
    if (!t) return ''
    return `, tier: ${t.tier}${t.resolves ? `, resolves: ${yq(t.resolves)}` : ''}`
  }
  L.push(`palette:${keyNote('palette')}`)
  blockLead('palette', 2)
  // #328 — CSS-declared and DTCG-declared entries, one list in name order (a project without
  // DTCG tokens gets exactly the CSS list it always had)
  const declaredRows = [...paletteFinal.sort().map((n) => ({ n })), ...dtcgPaletteFinal.map((t) => ({ n: t.name, t }))].sort((a, b) => (a.n < b.n ? -1 : a.n > b.n ? 1 : 0))
  for (const { n, t } of declaredRows) {
    if (t) L.push(`  ${n}: ${provLine('palette.' + n, t.value, seed, t.theme ? '' : dtcgTierExtra(n), matchedSeedEntries, priorContext)}${annotate(rendered('palette.' + n), t.theme ? themeTokenNote(t) : dtcgNote(t))}`)
    else L.push(`  ${n}: ${provLine('palette.' + n, varValues[n] ?? `var(--${n})`, seed, tierExtra(n), matchedSeedEntries, priorContext)}${annotate(rendered('palette.' + n), 'declared')}`)
  }
  for (const [name, hex, count] of observedEntriesFinal) {
    // #316 — an entry standing for more than one spelling of its colour names the others
    const note = reviewNote('palette.' + name, REVIEW_NOTES.palette, count, observedSpellings.get(hex) ?? null)
    L.push(`  ${name}: ${provLine('palette.' + name, hex, seed, '', matchedSeedEntries, priorContext)}${annotate(rendered('palette.' + name), note)}`)
  }
  // Issue #674 — previous entries kept because a custom property outside the token sources holds them
  for (const [name, value, at] of keptColorEntries) {
    L.push(`  ${name}: ${provLine('palette.' + name, value, seed, '', matchedSeedEntries, priorContext)}${annotate(rendered('palette.' + name), keptColorNote(at))}`)
  }
  // Issue #139 — adopted (non-code-provenance) palette entries, carried through
  // verbatim regardless of whether they collided with a fresh declared/observed entry
  // above (already suppressed there by name) or were never re-observed at all.
  for (const [name, entry] of adoptedColorEntries.sort((a, b) => a[0].localeCompare(b[0]))) {
    const stillObserved = freshColorValueSet.has(colorKey(entry.value))
    L.push(`  ${name}: ${adoptedProvLine(entry)}${annotate(rendered('palette.' + name), isRelativeColorSyntax(String(entry.value)) ? RELATIVE_ENTRY_NOTE : stillObserved ? '' : ADOPTED_NOTE)}`)
  }
  L.push(`scales:${keyNote('scales')}`)
  L.push(`  type:${keyNote('scales.type')}`)
  blockLead('scales.type', 4)
  for (const [n, px, count] of typeFinal) {
    // count == null → this pass has no observation count for the step (see priorGenerated)
    // #328 — a step a DTCG token declares says so (it has no observation count either)
    const dtcgTok = dtcgTypeTok(n, px)
    const carried = count == null && !dtcgTok
    const note = dtcgTok ? dtcgNote(dtcgTok) : carried ? priorGenerated('scales.type.' + n, { once: carriedTypeNames.has(n) }) : reviewNote('scales.type.' + n, REVIEW_NOTES.step, count)
    L.push(`    ${n}: ${provLine('scales.type.' + n, px, seed, '', matchedSeedEntries, priorContext)}${annotate(rendered('scales.type.' + n), note, { carried })}`)
  }
  for (const [name, entry] of adoptedTypeEntries.sort((a, b) => a[0].localeCompare(b[0]))) {
    const stillObserved = typeStillObserved(name, entry)
    L.push(`    ${name}: ${adoptedProvLine(entry)}${annotate(rendered('scales.type.' + name), adoptedNote(entry, stillObserved))}`)
  }
  // Issue #276 — the grid line follows the same survival rule as every other entry
  // (`adoptedEntriesOf`): a `from` other than `code` that no live seed rule governs is the
  // human's record and is written back verbatim, value and provenance. It used to go through
  // `provLine` unconditionally, so a hand-recorded `from: design` was re-derived to `from:
  // code` on the next `--force`, against the header's own promise.
  if (adoptedGrid) L.push(`  spacing: ${adoptedProvLine(adoptedGrid)}${annotate(rendered('scales.spacing'))}`)
  else L.push(`  spacing: ${provLine('scales.spacing', model.scale, seed, '', matchedSeedEntries, priorContext)}${annotate(rendered('scales.spacing'))}`)
  // no per-item provenance in the bare array itself — see spacingScaleAdopted below,
  // which is where an adopted spacing value's from/at/reason actually lives.
  // (#291 — an adopted value is written in the array as its entry spells it, so an entry
  // recorded before the rounding, `6.666666666666666`, does not have its array line
  // rewritten: both spellings are read as the same 6.67 step.)
  const adoptedSpacingSpelling = new Map(adoptedSpacingEntries.map(([, e]) => [entryPx(e.value), Number(e.value)]).filter(([px, raw]) => px != null && Number.isFinite(raw)))
  if (spacingScaleFinal.length) L.push(`  spacingScale: [${spacingScaleFinal.map((px) => adoptedSpacingSpelling.get(px) ?? px).join(', ')}]${keyNote('scales.spacingScale')}`)
  // spacingScaleAdopted (issue #139) — named, full-provenance record for spacing values
  // adopted via `dna allow spacing`. The bare spacingScale array above already carries
  // every adopted value too (unioned in above, regardless of source re-observation) —
  // this block exists purely so that value's from/at/reason survives `dna start --force`
  // verbatim, the same guarantee every other axis gets from its own named entries.
  if (adoptedSpacingEntries.length) {
    L.push(`  spacingScaleAdopted:${keyNote('scales.spacingScaleAdopted')}`)
    blockLead('scales.spacingScaleAdopted', 4)
    for (const [name, entry] of adoptedSpacingEntries.sort((a, b) => a[0].localeCompare(b[0]))) {
      const stillObserved = spacingStillObserved(name, entry)
      L.push(`    ${name}: ${adoptedProvLine(entry)}${annotate(rendered('scales.spacingScaleAdopted.' + name), adoptedNote(entry, stillObserved))}`)
    }
  }
  // Merged observed-spacing candidates (issues #115 + #131) — omitted entirely when
  // empty, same "no key at all when nothing found" convention as spacingScale above;
  // review-only, never enforced on its own (see forbidden: below — unchanged), though
  // `prefer-token-class` (core/rules.mjs, #129) does match arbitrary class usage against
  // it. ONE list, both sources (Tailwind class usage + real CSS padding/margin/gap
  // declarations) merged by px value — see the mergedSpacingCounts comment above.
  // Issue #444 — the observed scales are always `from: code`: no seed rule applies to them. A rule
  // that would stamp one of their entries (the one `seedFor` picks, exact or glob) is skipped
  // there and named once (`seedObservedSkipped`); a glob that matches other blocks too still
  // applies to those. Marked as matched, so it is not also reported as a dead rule.
  const observedSeed = (rule) => {
    const hit = seedFor(seed, rule, null)
    if (hit) { matchedSeedEntries.add(hit); if (!seedObservedSkipped.has(String(hit.rule))) seedObservedSkipped.set(String(hit.rule), { rule: String(hit.rule), line: hit.__line ?? null }) }
    return []
  }
  if (spacingObservedFinal.length) {
    L.push(`  spacingObserved:${keyNote('scales.spacingObserved')}`)
    blockLead('scales.spacingObserved', 4)
    for (const [px, count] of spacingObservedFinal) {
      const note = reviewNote('scales.spacingObserved.spacing-' + px, REVIEW_NOTES.step, count)
      L.push(`    spacing-${px}: ${provLine('scales.spacingObserved.spacing-' + px, px, observedSeed('scales.spacingObserved.spacing-' + px), '', matchedSeedEntries, priorContext)}${annotate(rendered('scales.spacingObserved.spacing-' + px), note)}`)
    }
  }
  if (jsFontSizeCandidates.length) {
    L.push(`  fontSizeObserved:${keyNote('scales.fontSizeObserved')}`)
    blockLead('scales.fontSizeObserved', 4)
    for (const [px, count] of jsFontSizeCandidates) {
      const rule = 'scales.fontSizeObserved.js-fontSize-' + px
      const note = reviewNote(rule, REVIEW_NOTES.step, count)
      L.push(`    js-fontSize-${px}: ${provLine(rule, px, observedSeed(rule), '', matchedSeedEntries, priorContext)}${annotate(rendered('scales.fontSizeObserved.js-fontSize-' + px), note)}`)
    }
  }
  // declaredScale (issue #124) — CSS custom properties that are real, well-formed lengths
  // rather than colors (e.g. a plain-CSS spacing/radius scale: `--scale00: 0px`). Same
  // "no key at all when nothing found" convention as spacingScale/spacingObserved above.
  // This IS a fallback source for `off-grid-spacing`'s `mode: "scale"` precedence chain
  // (see core/lint.mjs), one rung below spacingScale — it's declaration-origin data, so
  // unlike spacingObserved/fontSizeObserved (usage-origin, informational only) it can
  // genuinely feed enforcement, not just review.
  if (declaredScaleSorted.length) {
    L.push(`  declaredScale:${keyNote('scales.declaredScale')}`)
    blockLead('scales.declaredScale', 4)
    for (const [n, v, px] of declaredScaleSorted) L.push(`    ${n}: ${provLine('scales.declaredScale.' + n, v, seed, '', matchedSeedEntries, priorContext)}${annotate(rendered('scales.declaredScale.' + n), `${px}px`)}`)
  }
  // radius (issue #135) — the enforced MEMBERSHIP scale, same "extracted = immediately
  // authoritative for enforcement" shape `type` above already has (unlike
  // spacingScale/spacingObserved's staged observed→promoted split, radius follows type's
  // simpler direct-membership model — see rules.mjs/model.mjs). Omitted entirely when
  // empty, same "no key at all when nothing found" convention as spacingScale above.
  if (radiusScaleEntriesFinal.length || adoptedRadiusEntries.length || dtcgRadiusFinal.length) {
    L.push(`  radius:${keyNote('scales.radius')}`)
    blockLead('scales.radius', 4)
    // #328 — DTCG radius tokens first, in the order their files declare them
    for (const t of dtcgRadiusFinal) L.push(`    ${t.name}: ${provLine('scales.radius.' + t.name, t.px, seed, '', matchedSeedEntries, priorContext)}${annotate(rendered('scales.radius.' + t.name), t.theme ? themeTokenNote(t) : dtcgNote(t))}`)
    for (const [n, px, count] of radiusScaleEntriesFinal) {
      const note = reviewNote('scales.radius.' + n, REVIEW_NOTES.step, count)
      L.push(`    ${n}: ${provLine('scales.radius.' + n, px, seed, '', matchedSeedEntries, priorContext)}${annotate(rendered('scales.radius.' + n), note)}`)
    }
    // Issue #139 — adopted radius entries, carried through verbatim regardless of
    // whether the value is re-observed in this fresh scan (mergedRadiusPxCounts covers
    // every radius px seen, scale-step AND idiom-threshold alike).
    for (const [name, entry] of adoptedRadiusEntries.sort((a, b) => a[0].localeCompare(b[0]))) {
      const stillObserved = mergedRadiusPxCounts.has(entryPx(entry.value))
      L.push(`    ${name}: ${adoptedProvLine(entry)}${annotate(rendered('scales.radius.' + name), adoptedNote(entry, stillObserved))}`)
    }
  }
  // radiusIdioms (issue #135) — the always-legal pill/circle idiom list. Plain string
  // list (not per-item provenance flow-maps like palette/type/radius above) since an
  // idiom label ("999px", "50%") isn't an independently-authored named entry the way a
  // scale step is — same "bare array" convention families.allowed's single-line form
  // uses, but kept multi-line here (one idiom per line) so each can carry its own
  // observed-count/seeded-default review annotation, the same annotation style every
  // other extracted list in this file uses.
  L.push(`  radiusIdioms:${keyNote('scales.radiusIdioms')}`)
  blockLead('scales.radiusIdioms', 4)
  for (const label of radiusIdiomLabels) {
    const count = radiusIdiomCounts.get(label)
    const note = count == null
      ? 'seeded default — not observed in this codebase'
      : reviewNote('scales.radiusIdioms.' + label, REVIEW_NOTES.idiom, count) // #359: an idiom is always legal — never questioned
    L.push(`    - ${label}${annotate(rendered('scales.radiusIdioms.' + label), note)}`)
  }
  L.push(`families:${keyNote('families')}`)
  if (existingFamilies.length || newFamilies.length) {
    L.push(`  allowed:${keyNote('families.allowed')}`)
    blockLead('families.allowed', 4)
    for (const f of existingFamilies) L.push(`    - ${f}${annotate(rendered('families.allowed.' + f))}`)
    // surfaced, never silently dropped — same "seen N× — REVIEW" pattern as observed hex
    // colours above: every Tailwind color family actually used reaches the human,
    // frequency-ranked, annotated for a keep/drop decision rather than pre-filtered.
    for (const [f, count] of newFamilies) L.push(`    - ${f}${annotate(rendered('families.allowed.' + f), reviewNote('families.allowed.' + f, REVIEW_NOTES.usage, count))}`)
  } else {
    L.push(`  allowed: []${keyNote('families.allowed')}`)
  }
  // fonts (issue #284) — written when a family was found or one is adopted, and kept (even
  // empty) once the file has the key: the block's presence is what switches
  // `font-family-allowlist` on, so this run never removes it. Omitted otherwise, like
  // every other block with nothing in it.
  const writesFontsBlock = !!(fontEntriesFinal.length || adoptedFontEntries.length || priorParsed?.fonts != null) // #538: the usage counts read fonts by it
  if (writesFontsBlock) {
    L.push(`fonts:${keyNote('fonts')}`)
    blockLead('fonts', 2)
    for (const [name, family, { declared, count, carried, dtcg: dtcgTok }] of fontEntriesFinal) {
      // a carried entry (#253) has no finding of this run's: the previous run's note is kept
      const declaredNote = dtcgTok ? dtcgNote(dtcgTok) : 'declared' // #328
      const note = carried != null ? priorGenerated('fonts.' + name) : !declared ? reviewNote('fonts.' + name, REVIEW_NOTES.usage, count) : count ? mergeAnnotation(declaredNote, `seen ${count}×`) : declaredNote
      L.push(`  ${name}: ${provLine('fonts.' + name, family, seed, '', matchedSeedEntries, priorContext)}${annotate(rendered('fonts.' + name), note, { carried: carried != null })}`)
    }
    for (const [name, entry] of adoptedFontEntries.sort((a, b) => a[0].localeCompare(b[0]))) {
      L.push(`  ${name}: ${adoptedProvLine(entry)}${annotate(rendered('fonts.' + name), fontsSeen.has(fontKey(entry.value)) ? '' : ADOPTED_NOTE)}`)
    }
  }
  L.push(`forbidden:${keyNote('forbidden')}`)
  for (const pattern of FORBIDDEN_PATTERNS) L.push(`  - pattern: ${pattern}${keyNote('forbidden.' + pattern)}`)
  // Issue #259 — `intent:` is the one block that is entirely the human's. The writer used
  // to emit `intent: []` unconditionally, so anything written under it was deleted by the
  // next `--force` and nothing said so. It is now written back as it was read: the key
  // line as typed (`intent: []` on a file that has none yet), then every line under it,
  // byte for byte — items, their trailing comments, comment lines, continuation lines.
  // Not interpreted, so there is nothing here that can re-spell or re-order it.
  const intentInline = priorParsed?.intentInline
  L.push(`intent:${intentInline == null ? ' []' : intentInline}${keyNote('intent')}`)
  for (const line of priorParsed?.intentLines ?? []) L.push(line)
  // Issue #285 — `pairs:` (contrast pairs) is the human's too, and is written back the same
  // way: key line as typed, every line under it byte for byte. Nothing is written for an
  // identity without the block. It goes after `intent:`, or after `history:` when it sat
  // below it; `dna start` never creates it.
  const pairsAt = (after) => {
    if (priorParsed?.pairsKeyLine == null || priorParsed.pairsAfterHistory !== after) return
    keyNote('pairs') // the key line is written as typed, so its comment is not "dropped"
    L.push(priorParsed.pairsKeyLine)
    for (const line of priorParsed.pairsLines) L.push(line)
  }
  pairsAt(false)
  // A comment on a `history` line travels with THAT LINE — matched by the line's own
  // text, which the writer reproduces from the seed (`JSON.stringify`). Round 1 of #259
  // keyed it by seed rule, as `annotations` does, and two seed lines can share a rule: a
  // second `dna allow spacing` appends another `scales.spacingScale` line, and the
  // comment on the first, a line that had not changed, could no longer be placed. Only
  // when the text no longer matches (the seed line was edited) is the rule asked, and
  // then only if it names one line on each side. A comment that still finds no line is
  // named in `dropped`. Carried whole: nothing dna generates is ever on these lines.
  const seedRuleOf = (x) => (x && x.rule != null ? String(x.rule) : JSON.stringify(x))
  const countBy = (items, keyOf) => { const m = new Map(); for (const i of items) m.set(keyOf(i), (m.get(keyOf(i)) ?? 0) + 1); return m }
  const priorHistory = priorParsed?.historyLines ?? []
  const seedRuleCount = countBy(seed, seedRuleOf), priorHistoryRuleCount = countBy(priorHistory, (h) => h.rule)
  const seedBodies = new Set(seed.map((x) => JSON.stringify(x)))
  const placedHistory = new Set()
  const historyNote = (x) => {
    const body = JSON.stringify(x), rule = seedRuleOf(x)
    // the line IS written, so its comment is not an entry "no longer extracted"
    rendered('history.' + rule)
    const was = priorHistory.find((h) => !placedHistory.has(h) && h.body === body) ??
      (seedRuleCount.get(rule) === 1 && priorHistoryRuleCount.get(rule) === 1 ? priorHistory.find((h) => !placedHistory.has(h) && h.rule === rule && !seedBodies.has(h.body)) : undefined)
    if (!was) return ''
    placedHistory.add(was)
    return was.comment ? `   # ${was.comment}` : ''
  }
  if (seed.length) {
    L.push(`history:${keyNote('history')}`)
    for (const x of seed) L.push(`  - ${JSON.stringify(x)}${historyNote(x)}`)
  }
  pairsAt(true)
  let identityContent = L.join('\n') + '\n'
  // Issue #229 — the writer's own invariant, checked through the one parser every reader
  // uses: no block of the file this run writes may carry a key twice. The naming and
  // merging above are what keep it true; this is what makes a future regression loud
  // instead of a file whose second key silently loses (or, before #229, silently wins).
  // Nothing is written and the offending keys are named — the same refusal shape as an
  // explicit `--config` that does not exist.
  const writtenParsed = parseIdentityText(identityContent)
  const writtenDuplicateKeys = writtenParsed.duplicateKeys
  if (writtenDuplicateKeys.length) {
    const message = `refusing to write .dna/identity.yaml — the extracted identity would contain a duplicate key (this is a dna bug; please report it at https://github.com/thedeepadalja/dna/issues): ${writtenDuplicateKeys.map((d) => `${d.rule} (${d.occurrences.map((o) => jsonForDisplay(o.value)).join(' vs ')})`).join('; ')}`
    console.error(`✗ ${message}`)
    return { status: 'error', message, duplicateKeys: writtenDuplicateKeys }
  }
  // Issue #201 — the "generated on <date>" stamp is the last date in this file that moved
  // on its own. With `at` now stable, a re-extraction of an unchanged project produces an
  // identical body but a different first line, so `--force` would still not be
  // byte-identical across a day boundary — the property the issue asks for and the one a
  // `git diff` actually shows. The stamp records when this content was derived, so
  // content that did not change did not get re-derived into anything new: the previous
  // date is the true one and is kept. Any real change anywhere in the body re-stamps it.
  if (priorText != null) {
    const restamp = (s) => s.replace(/^# \.dna\/identity\.yaml — generated by `dna start` on \d{4}-\d{2}-\d{2}$/m, 'GENERATED-ON')
    if (restamp(priorText) === restamp(identityContent)) identityContent = priorText
  }
  // Issue #217 — comment lines above the first section that this run did not carry
  // forward and this tool never wrote. The region above the first top-level key is the
  // generated file header, so `parseIdentityText` deliberately collects no standalone
  // comments there (it cannot tell a human's line from dna's); `isGeneratedHeaderLine`
  // can, from the registry of every header line dna has emitted, so the question is
  // answered here — once, for both the diff and the byte guard, which must not reach
  // different conclusions about whether a human's line survived.
  const leadingOf = (text) => {
    const lines = String(text).split('\n')
    let i = 0
    while (i < lines.length && (lines[i].trim() === '' || lines[i].trimStart().startsWith('#'))) i++
    return lines.slice(0, i)
  }
  const newLeading = new Set(leadingOf(identityContent))
  const lostLeading = priorText == null ? []
    : leadingOf(priorText).map((text, i) => ({ text, line: i + 1 })).filter((l) => !isGeneratedHeaderLine(l.text) && !newLeading.has(l.text))
  const lostLeadingComments = lostLeading.map((l) => l.text)
  // Hand-written annotations on entries this extraction did NOT reproduce. They are lost
  // with the lines that carried them — unavoidable, since the entry itself is gone — but
  // never silently: each is reported by name in the diff (`formatIdentityDiff`), the
  // design law's "every candidate reaches the human, even as a line marked for deletion".
  const handNotesDropped = [...unrenderedHandNotes].map(([rule, note]) => ({ rule, note, line: priorContext.lines[rule] ?? null }))
  // Issue #259 — everything in the file on disk that this run does not write back and
  // that no entry-level report covers, each with its line number THERE and its text.
  // Nothing is inferred from comparing the two files: every record comes from the parse
  // of the old one (what the reader did not take in) or from the writer's own state
  // (which key lines it did not write), so a line that merely moved, was re-spelled or
  // gained a count cannot land here.
  const dropped = []
  if (priorParsed && identityContent !== priorText) {
    for (const u of priorParsed.unreadLines) dropped.push({ line: u.line, kind: 'unread-line', text: u.text.trim() })
    // (#291 — a value with no px on an entry this run wrote back, a hand-recorded one, is
    // still in the file: it was not dropped, and is not named as if it had been.)
    const stillWritten = new Set(writtenParsed.fragments.filter((f) => f.kind === 'value-not-px').map((f) => `${f.rule}\n${f.text}`))
    for (const f of priorParsed.fragments) if (!(f.kind === 'value-not-px' && stillWritten.has(`${f.rule}\n${f.text}`))) dropped.push({ line: f.line, rule: f.rule, kind: f.kind, text: f.text, ...(f.kept ? { kept: f.kept } : {}) })
    // a `forbidden` pattern that is not one of the three the writer emits
    for (const f of priorParsed.forbidden) if (!FORBIDDEN_PATTERNS.includes(f.pattern)) dropped.push({ line: f.line, rule: 'forbidden', kind: 'forbidden-pattern', text: f.text.trim() })
    const wholeLineNamed = new Set(dropped.filter((d) => d.kind === 'forbidden-pattern').map((d) => d.line))
    // a hand comment on a key line this run does not write, or on the second of two
    for (const [k, why] of [...[...unrenderedKeyLines.values()].map((k) => [k, 'line-not-written']), ...extraKeyLines.map((k) => [k, 'key-written-twice'])]) {
      if (wholeLineNamed.has(k.line)) continue
      const { human } = composeKeyLineComment(k.rule, k.comment)
      if (human) dropped.push({ line: k.line, rule: k.rule, kind: 'comment', why, text: human })
    }
    // a comment on a `history` line the writer found no line for (see `historyNote`). A
    // rule that left the seed altogether, and had one line, is a removed entry: the
    // diff's own `- <rule> … (had a hand-written note: …)` line names the comment.
    for (const h of priorHistory) {
      if (placedHistory.has(h) || !h.comment) continue
      if (!seedRuleCount.has(h.rule) && priorHistoryRuleCount.get(h.rule) === 1 && humanAnnotation(h.comment) != null) continue
      dropped.push({ line: h.line, rule: 'history.' + h.rule, kind: 'comment', why: 'line-not-written', text: h.comment })
    }
    // the later line of a key written twice (#229) is never in effect; its value is
    // named by the duplicate-key report. A `reason`, or a provenance other than `code`,
    // on that line is in neither file after the rewrite, so the line is named here too.
    const priorLines = priorText.split('\n')
    for (const d of priorParsed.duplicateKeys ?? []) {
      for (const o of d.occurrences.slice(1)) {
        const e = parseEntryLine(priorLines[o.line - 1] ?? '')?.entry
        if (e && (e.reason || (e.from && e.from !== 'code'))) dropped.push({ line: o.line, rule: d.rule, kind: 'duplicate-key', text: priorLines[o.line - 1].trim() })
      }
    }
    dropped.sort((x, y) => x.line - y.line)
  }

  // Issue #159 — every seed rule (other than the global `*`, which is never looked up
  // per-entry) that no `provLine` lookup above matched is a rule protecting nothing.
  // Reporting only: dead rules still render into `history` verbatim above, matching
  // semantics are untouched, and the run never fails on this.
  //
  // Adopted entries (`dna allow`) bypass seed lookup entirely (`adoptedProvLine`, #139)
  // — a rule that would only ever have matched one of those is not exercised by the
  // normal path above, but it isn't truly dead either: the entry it targets already has
  // its own self-preserving provenance (see adoptedEntriesOf's comment), so the rule is
  // seed-independent, not a broken pointer. Reported as `adopted-only`, not `dead`, so a
  // human doesn't waste time "fixing" a rule that was never going to do anything by
  // design.
  //
  // Issue #158 left this exactly as it was. Preservation now also covers hand-recorded
  // provenance, but a seed rule can only ever be `adopted-only` against a `dna allow`
  // entry — the one class that bypasses seed lookup unconditionally (`adoptedEntriesOf`
  // rule 1b). For any other hand-recorded entry a matching seed rule governs it, so the
  // rule IS exercised and is not reported here at all. Issue #362 — or the entry is a hand
  // fix the rule does not overwrite: `handFixesOf` marks the rule as exercised and
  // `seedRuleLines` names it as not applied, so it is never reported here either.
  const adoptedRuleCandidates = [
    ...adoptedColorEntries.map(([n]) => 'palette.' + n),
    ...adoptedTypeEntries.map(([n]) => 'scales.type.' + n),
    ...adoptedRadiusEntries.map(([n]) => 'scales.radius.' + n),
    ...adoptedSpacingEntries.map(([n]) => 'scales.spacingScale.' + n),
    ...adoptedFontEntries.map(([n]) => 'fonts.' + n),
    ...(adoptedGrid ? ['scales.spacing'] : []),
  ]
  // #360 — `dna allow family` writes a seed line for the family it adds to the config. The
  // config's list is what keeps that family, never a seed, so the rule is not a broken pointer:
  // reported as `adopted-only`, with what keeps the family.
  const familyRuleCandidates = (Array.isArray(existingFamilies) ? existingFamilies : []).map((f) => 'families.allowed.' + f)
  const matchesAny = (ruleText, candidates) => {
    const re = new RegExp('^' + String(ruleText).replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$')
    return candidates.some((c) => re.test(c))
  }
  // AXIS-only rule text (no name segment) that a real `provLine` call site never uses
  // bare — e.g. `scales.type`/`scales.radius` instead of `scales.type.*`. `scales.spacing`
  // is deliberately excluded: that IS a real, exact call-site rule (the single spacing
  // grid entry), not a truncated axis root.
  const AXIS_ONLY_RULES = new Set(['palette', 'scales.type', 'scales.radius', 'scales.spacingObserved', 'scales.fontSizeObserved', 'scales.declaredScale', 'fonts'])
  const deadSeedRules = seed
    .filter((s) => s.rule !== '*' && !matchedSeedEntries.has(s))
    .map((s) => {
      const ruleText = String(s.rule)
      const familyOnly = !matchesAny(ruleText, adoptedRuleCandidates) && matchesAny(ruleText, familyRuleCandidates)
      const adoptedOnly = familyOnly || matchesAny(ruleText, adoptedRuleCandidates)
      let hint
      if (/[/+()]|\s/.test(ruleText)) hint = 'not rule syntax: one entry per line, or a `*` glob'
      else if (AXIS_ONLY_RULES.has(ruleText)) hint = `axis-level rule matches nothing — use \`${ruleText}.*\``
      else hint = 'matches no identity entry'
      return {
        rule: ruleText,
        line: s.__line,
        kind: adoptedOnly ? 'adopted-only' : 'dead',
        hint: familyOnly ? 'matches only a colour family the config\'s allowedFamilies lists (`dna allow family`) — seed-independent: the config keeps the family, not the seed'
          : adoptedOnly ? 'matches only an adopted (`dna allow`) entry — seed-independent, its provenance is already preserved verbatim, not seed-derived' : hint,
      }
    })

  const starterConfig = hadConfig ? null : starterConfigFor(cfg, inventoryDirs)

  const skipped = skippedResult(skips)
  const skippedReasonSummary = skipped ? Object.entries(skipped.byReason).map(([r, n]) => `${n} ${r}`).join(', ') : ''
  // Issue #140 — the skip unit word must match what's actually being counted.
  // 'unclassified-value' is a per-TOKEN skip (one CSS custom property's value didn't
  // parse as a color or a length) — several of those in ONE file previously read as
  // "N file(s) skipped", implying N separate unreadable/unparseable files, when it's
  // really N tokens in a single file. 'parse-error'/'unreadable'/'no-resolver' remain
  // genuinely file-level, so they keep 'file(s)'.
  // Issue #263 — counted PER UNIT. The label used to be one word for the whole bucket:
  // "token" when every reason was token-level, otherwise "file" — so five observed colour
  // VALUES dna could not name read "5 file(s) skipped (5 unnamable-observed-color)", and
  // one unparseable file beside two unclassified tokens read "3 file(s) skipped". Each
  // entry is now counted under what it is — a file, a declared token, an observed value —
  // and only the units that occur are named: "1 file(s), 2 token(s) and 5 value(s)
  // skipped (…)". A bucket of one unit reads exactly as it did ("3 token(s) skipped (…)",
  // "1 file(s) skipped (…)"). A reason `SKIP_UNIT_OF_REASON` does not list counts as a
  // file, the conservative reading; test/start-skip-units.test.mjs fails on a reason this
  // file pushes that the table and the test have not been told about.
  const skipUnitLabel = skipped ? skipUnitsLabel(skipped.files) : ''
  const adoptedTotal = adoptedColorEntries.length + adoptedTypeEntries.length + adoptedRadiusEntries.length + adoptedSpacingEntries.length + adoptedFontEntries.length + (adoptedGrid ? 1 : 0)
  const deadCount = deadSeedRules.filter((r) => r.kind === 'dead').length
  const adoptedOnlyCount = deadSeedRules.filter((r) => r.kind === 'adopted-only').length
  // Issue #229 — observed values the palette already holds are not re-listed, and not
  // silently skipped either: counted here (only when there are any, so a project with
  // none prints exactly the line it always did) and listed in `structured.observedCovered`.
  const coveredDeclaredCount = observedCovered.filter((c) => c.coveredBy === 'declared').length
  const coveredObservedCount = observedCovered.filter((c) => c.coveredBy === 'observed').length
  const coveredAdoptedCount = observedCovered.length - coveredDeclaredCount - coveredObservedCount
  const observedCoveredSummary = observedCovered.length
    ? ` (${observedCovered.length} observed value(s) already covered by palette entries — ${coveredDeclaredCount} declared, ${coveredAdoptedCount} adopted${coveredObservedCount ? `, ${coveredObservedCount} observed` : ''} — not re-listed)`
    : ''
  // Issue #240 — the same for the type axis (adopted entries, and since #673 a Tailwind 4
  // `@theme` step: `declared`).
  const typeCoveredDeclared = typeObservedCovered.filter((c) => c.coveredBy === 'declared').length
  const typeCoveredAdopted = typeObservedCovered.length - typeCoveredDeclared
  const typeObservedCoveredSummary = typeObservedCovered.length
    ? ` (${typeObservedCovered.length} observed value(s) already covered by type entries — ${[typeCoveredAdopted || !typeCoveredDeclared ? `${typeCoveredAdopted} adopted` : '', typeCoveredDeclared ? `${typeCoveredDeclared} declared` : ''].filter(Boolean).join(', ')} — not re-listed)`
    : ''
  // Issue #244 — spacingObserved and radius. The axis's own segment is printed when it has
  // entries OR covered values, so a project whose every observed step is covered still
  // gets its count on the line instead of losing the segment it would have hung from.
  const spacingObservedCoveredSummary = spacingObservedCovered.length
    ? ` (${spacingObservedCovered.length} observed value(s) already covered by spacing entries — ${spacingObservedCovered.length} adopted — not re-listed)`
    : ''
  // (#328 — or by a DTCG radius token: `declared`)
  const radiusCoveredDeclared = radiusObservedCovered.filter((c) => c.coveredBy === 'declared').length
  const radiusCoveredAdopted = radiusObservedCovered.length - radiusCoveredDeclared
  const radiusObservedCoveredSummary = radiusObservedCovered.length
    ? ` (${radiusObservedCovered.length} observed value(s) already covered by radius entries — ${[radiusCoveredAdopted ? `${radiusCoveredAdopted} adopted` : '', radiusCoveredDeclared ? `${radiusCoveredDeclared} declared` : ''].filter(Boolean).join(', ')} — not re-listed)`
    : ''
  // Issue #328 — what the DTCG token files gave, on its own segment (only with such a file):
  // the files read, the tokens recorded per axis, and the `tokenAxes` entries that do nothing.
  const dtcgReport = dtcg ? dtcgReportOf(dtcg, { palette: dtcgPaletteFinal.filter((t) => !t.theme), radius: dtcgRadiusFinal.filter((t) => !t.theme), model, typeFinal, fontEntriesFinal }) : null
  const dtcgSummary = dtcgReport ? ` · DTCG tokens: ${dtcgReport.recorded.length} recorded from ${dtcgReport.files.filter((f) => f.read).length} of ${dtcgReport.files.length} token file(s)${dtcgReport.recorded.length ? ` (${Object.entries(dtcgReport.byAxis).map(([a, n]) => `${a} ${n}`).join(', ')})` : ''}` : ''
  const alsoDeclaredSummary = dtcg?.alsoDeclared.length ? ` · ${dtcg.alsoDeclared.length} token name(s) declared by more than one source — one entry each (see the lines below)` : ''
  const tokenAxesDud = dtcg?.tokenAxes.configured ? dtcg.tokenAxes.problems.length + dtcg.tokenAxes.unmatched.length : 0
  const tokenAxesSummary = tokenAxesDud ? ` · tokenAxes: ${tokenAxesDud} problem(s) — see warnings` : ''
  // Issue #253 — entries kept from the previous identity because the theme config, their
  // source, was not loaded. One record per entry (`{ rule, axis, name, value }`; a bare
  // `spacingScale` value has no name). Counted on the summary line beside the axis it
  // belongs to, named on a `⚠` line by `runStart`, and returned as
  // `structured.carriedForward` — everywhere the entry itself is shown, so it is never
  // presented as freshly extracted. Empty unless the config failed over an existing
  // identity, and then every string below is '' and the summary line is what it was.
  const carriedForward = [
    ...typeFinal.filter(([n]) => carriedTypeNames.has(n)).map(([n, px]) => ({ rule: 'scales.type.' + n, axis: 'type', name: n, value: px })),
    ...carriedSpacing.map((px) => ({ rule: 'scales.spacingScale', axis: 'spacing', name: null, value: px })),
    ...carriedFonts.map(([n, family]) => ({ rule: 'fonts.' + n, axis: 'fonts', name: n, value: family })),
    // #663 — the theme's colours and radius steps kept while its config is not loaded
    ...dtcgPaletteFinal.filter((t) => t.carried).map((t) => ({ rule: 'palette.' + t.name, axis: 'palette', name: t.name, value: t.value })),
    ...dtcgRadiusFinal.filter((t) => t.carried).map((t) => ({ rule: 'scales.radius.' + t.name, axis: 'radius', name: t.name, value: t.px })),
  ]
  const carriedTypeCount = carriedForward.filter((c) => c.axis === 'type').length
  const carriedNote = (n, axis) => (n ? ` (${n} carried forward, not re-verified — ${themeConfigFailed ? `${themeConfigFailed.file} not loaded` : `${themeUnread[axis].file} ${themeUnread[axis].section} not read`})` : '')
  // Issue #284 — the font families: its own segment, only when a family was found or covered.
  const fontDeclaredCount = fontEntriesFinal.filter(([, , r]) => r.declared).length
  const fontsSummary = fontEntriesFinal.length || fontObservedCovered.length
    ? ` · fonts: ${fontDeclaredCount} declared + ${fontEntriesFinal.length - fontDeclaredCount} observed-in-usage famil${fontEntriesFinal.length === 1 ? 'y' : 'ies'} (review-annotated)${carriedNote(carriedFonts.length, 'fonts')}${fontObservedCovered.length ? ` (${fontObservedCovered.length} observed value(s) already covered by fonts entries — ${fontObservedCovered.length} adopted — not re-listed)` : ''}`
    : ''
  // #663 — the theme's own entries ride in the DTCG lists (`theme: true`) and are counted apart
  const themePaletteCount = dtcgPaletteFinal.filter((t) => t.theme).length, dtcgPaletteCount = dtcgPaletteFinal.length - themePaletteCount
  const themeRadiusCount = dtcgRadiusFinal.filter((t) => t.theme).length, dtcgRadiusCount = dtcgRadiusFinal.length - themeRadiusCount
  const paletteSources = dtcgPaletteFinal.length ? ` (${[`${paletteFinal.length} from CSS custom properties`, ...(dtcgPaletteCount || !themePaletteCount ? [`${dtcgPaletteCount} from DTCG tokens`] : []), ...(themePaletteCount ? [`${themePaletteCount} from the Tailwind theme`] : [])].join(', ')})` : ''
  const radiusTokensSummary = !dtcgRadiusFinal.length ? '' : !themeRadiusCount ? ` · radius tokens: ${dtcgRadiusCount} declared as DTCG tokens` : ` · radius tokens: ${dtcgRadiusFinal.length} declared (${[...(dtcgRadiusCount ? [`${dtcgRadiusCount} as DTCG tokens`] : []), `${themeRadiusCount} in the Tailwind theme`].join(', ')})`
  const summaryLine = `palette: ${paletteFinal.length + dtcgPaletteFinal.length} declared${paletteSources} + ${observedEntriesFinal.length} observed-in-usage (review-annotated)${keptColorEntries.length ? ` + ${keptColorEntries.length} kept from the previous identity (held only outside the token sources — see warnings)` : ''}${observedCoveredSummary} · type scale: ${typeFinal.length} step(s)${carriedNote(carriedTypeCount, 'type')}${typeObservedCoveredSummary} · spacing grid: ${model.scale}px${spacingScaleFinal.length ? ` · spacing scale: [${spacingScaleFinal.join(', ')}]${carriedNote(carriedSpacing.length, 'spacing')}` : ''}${spacingObservedFinal.length || spacingObservedCovered.length ? ` · spacing observed: ${spacingObservedFinal.length} candidate step(s) from CSS declarations + JS/TS usage, merged (review-annotated)${spacingObservedCoveredSummary}` : ''}${declaredScaleSorted.length ? ` · declared scale: ${declaredScaleSorted.length} value(s) captured from CSS custom properties (review-annotated)` : ''}${radiusScaleEntriesFinal.length || radiusObservedCovered.length ? ` · radius scale: ${radiusScaleEntriesFinal.length} step(s) from CSS declarations + JS/TS usage, merged (review-annotated)${radiusObservedCoveredSummary}` : ''}${radiusTokensSummary} · radius idioms: [${radiusIdiomLabels.join(', ')}]${radiusIdiomCounts.size ? ` (${radiusIdiomCounts.size} observed)` : ' (all seeded defaults)'}${newFamilies.length ? ` · ${newFamilies.length} Tailwind color famil${newFamilies.length === 1 ? 'y' : 'ies'} observed (review-annotated)` : ''}${fontsSummary}${dtcgSummary}${alsoDeclaredSummary}${tokenAxesSummary}${seed.length ? ` · provenance seed: ${seed.length} inherited entr${seed.length === 1 ? 'y' : 'ies'}` : ''}${adoptedTotal ? ` · ${adoptedTotal} recorded-provenance entr${adoptedTotal === 1 ? 'y' : 'ies'} (\`dna allow\` or hand-recorded, not seed-governed) preserved verbatim across axes` : ''}${deadCount ? ` · ${deadCount} seed rule(s) matched nothing — see warnings` : ''}${adoptedOnlyCount ? ` · ${adoptedOnlyCount} seed rule(s) match only an adopted entry (seed-independent)` : ''}${matchedSeedEntries.ambiguousSeedRules.size ? ` · ${matchedSeedEntries.ambiguousSeedRules.size} ambiguous seed rule tie(s) — see warnings` : ''}${seedMalformedLines.length + seedInvalidLines.length ? ` · ${seedMalformedLines.length + seedInvalidLines.length} malformed seed line(s) — see warnings` : ''}${skipped ? ` · ${skipUnitLabel} skipped (${skippedReasonSummary}) — see warnings` : ''}${builtinFontSizes.length ? ` · ${builtinFontSizes.length} built-in Tailwind size utilit${builtinFontSizes.length === 1 ? 'y' : 'ies'} not recorded as project-observed — see warnings` : ''}${declaredShadowed.length ? ` · ${declaredShadowed.length} declared name(s) shadowed by an adopted entry — see warnings` : ''}${redefinedTokens.length ? ` · ${redefinedTokens.length} custom propert${redefinedTokens.length === 1 ? 'y' : 'ies'} declared with more than one value (${tokenScopes.prefer.length ? 'read per tokenScopes.prefer' : darkApplied ? 'the last outside the dark-mode variant is read' : 'the last is read'}) — see warnings` : ''}${tokenScopesReport?.problems.length || tokenScopesReport?.unmatched.length ? ` · tokenScopes: ${tokenScopes.prefer.length ? `${tokenScopesReport.problems.length + tokenScopesReport.unmatched.length} entr${tokenScopesReport.problems.length + tokenScopesReport.unmatched.length === 1 ? 'y does' : 'ies do'} nothing` : 'the key does nothing'} — see warnings` : ''}${scopedNotRecorded.size ? ` · ${scopedNotRecorded.size} value(s) allowed in some files only, not recorded for every file — see below` : ''}`

  const ambiguousSeedRules = [...matchedSeedEntries.ambiguousSeedRules.values()]

  // Issue #538 — learned engine only: the usage counts, read as `dna check` reads the project
  // (core/usage.mjs), carried on the draft for `runStart` to write as `.dna/usage.json`. Never
  // written here: this function writes nothing (the MCP preview calls it too). Fonts are read
  // exactly when the identity this run writes has a `fonts` block, as the next `dna check` will
  // (core/model.mjs `readFonts`), so start and `check --audit` count the same facts.
  const usage = currentEngine(cfg) === 'learned' ? collectUsage(ROOT, cfg, { ...model, readFonts: writesFontsBlock }) : null
  // Issue #539 — and the learned system of those counts: their tiers against what the model
  // declares, and the grid (core/learn-tiers.mjs). A `.dna/usage.json` that was not read is
  // carried too: this run replaces it, and says so.
  const learned = usage ? learnedSystem(model, cfg, usage) : null

  return {
    status: 'draft',
    ...(usage ? { usage, learned, ...(model.usageProblem ? { usageProblem: model.usageProblem } : {}) } : {}), // #538, #539 — learned engine only
    ...(model.tsThemes ? { tsThemes: model.tsThemes } : {}), // #570 — learned engine only: the TS/JS themes read, and what was not
    ...(model.styleVariables ? { styleVariables: model.styleVariables } : {}), // #599 — learned engine only: the SCSS/Less variables read, and what was not
    ...(deadSeedRules.length ? { deadSeedRules } : {}),
    ...(seedObservedSkipped.size ? { seedObservedSkipped: [...seedObservedSkipped.values()] } : {}), // #444
    ...(ambiguousSeedRules.length ? { ambiguousSeedRules } : {}),
    ...(seedMalformedLines.length ? { seedMalformedLines } : {}),
    ...(seedInvalidLines.length ? { seedInvalidLines } : {}), // #409: lines that parse but are no seed rule
    ...(seedMissing != null ? { seedMissing } : {}), // #399
    // #444 — a missing seed outside the project (through a symlink too): its real path, since
    // `dna allow` will not create it there
    ...(seedMissing != null && seedPlace(ROOT, cfg.provenanceSeed)?.outside ? { seedMissingOutside: seedPlace(ROOT, cfg.provenanceSeed).real } : {}),
    // Issue #362 — hand fixes a live seed rule did not overwrite, and tokens a glob seed rule
    // newly matched (`seedRuleLines` names both); each absent when empty.
    ...(seedNotApplied.length ? { seedNotApplied } : {}),
    ...(priorContext.globNewlyMatched.length ? { globNewlyMatched: priorContext.globNewlyMatched } : {}),
    ...(seedNotApplied.length || priorContext.globNewlyMatched.length ? { seedFile: String(cfg.provenanceSeed) } : {}),
    identityPath,
    // #472 — the ledger's legacy severity reasons, rewritten in place by the write below and
    // named under the `--force` diff (`ledgerReasonLines`); absent when there are none
    ...ledgerReasonsOf(ROOT, cfg),
    skipped,
    // Issue #218 — built-in Tailwind size utilities whose px is Tailwind's default, not a
    // value this project chose. Excluded from `scales.fontSizeObserved`; carried here so
    // `runStart` can name every one of them instead of dropping them silently.
    builtinFontSizes,
    // Issue #250 — declared palette/type names not written because an adopted entry holds
    // the name. Carried here for `runStart`'s named line; the same records are in
    // `structured.declaredShadowed`.
    declaredShadowed,
    // Issue #262 — custom properties declared with more than one value. Carried here for
    // `runStart`'s named block; the same records are in `structured.redefinedTokens` (the
    // top-level `redefinedTokens` of the `dna_start_preview` payload).
    redefinedTokens,
    // Issue #349 — with no `tokenScopes` key, the config that would read another value of
    // those properties; absent with the key or with nothing redefined.
    ...(tokenScopesHintOut ? { tokenScopesHint: tokenScopesHintOut } : {}),
    // Issue #288 — what the `tokenScopes` config key did; absent when it is not set.
    ...(tokenScopesReport ? { tokenScopes: tokenScopesReport } : {}),
    // Issue #358 — what the dark-mode rule did; absent when it did nothing.
    ...(darkModeReport ? { darkModeVariant: darkModeReport } : {}),
    // Issue #299 — include / exclude entries that cannot work (`scopeProblems`, the
    // sentences `dna check` prints); absent when every entry does.
    ...(pathWarnings.length ? { pathWarnings } : {}),
    // Issue #328 — what the DTCG token files gave (`dtcgReportOf`); absent without one.
    ...(dtcgReport ? { dtcg: dtcgReport } : {}),
    // Issue #253 — the theme config that could not be loaded (`{ file, reason, detail }`),
    // and the entries kept from the previous identity because of it. Both absent when the
    // config loaded or there is none.
    ...(themeConfigFailed ? { themeConfigNotLoaded: { file: themeConfigFailed.file, reason: themeConfigFailed.reason, detail: themeConfigFailed.detail } } : {}),
    // Issue #277 — the theme sections of a config that loaded and were not read, and the
    // spacing-scale values no loaded theme declares (see where each is built).
    ...(themeSectionsNotRead.length ? { themeSectionsNotRead } : {}),
    ...(keysFailing.length ? { themeKeysFailing: keysFailing } : {}),
    ...(carriedForward.length ? { carriedForward } : {}),
    ...(notesNotReevaluated.length ? { notesNotReevaluated } : {}),
    ...(spacingScaleUndeclared?.values.length ? { spacingScaleUndeclared } : {}),
    // Issue #663 — the theme values not recorded as entries (`{ axis, name, key, file, why }`)
    ...(themeTokens.notRecorded.length ? { themeTokensNotRecorded: themeTokens.notRecorded } : {}),
    // #674 — previous palette entries kept because a custom property outside the token sources holds them
    ...(keptColorEntries.length ? { keptColorEntries: keptColorEntries.map(([name, value, at]) => ({ name, value, prop: at.prop, file: at.file, line: at.line })) } : {}),
    // Issue #757 — the values seen in usage that only a scoped `dna allow` holds, not recorded
    ...(scopedNotRecorded.size ? { scopedNotRecorded: [...scopedNotRecorded.values()] } : {}),
    // Issue #359 — `{ rule, name, from, to, why?, reasons? }` per entry whose REVIEW state
    // (`review`, `decided`, `none`) differs from the note on disk; absent otherwise
    ...(reviewNoteChanges.length ? { reviewNoteChanges } : {}),
    identityContent,
    // Issue #276 — `identityContent` is LF; `runStart` writes it with `eol` (CRLF only when
    // every line break of the file on disk was CRLF; CR only when every one was a lone CR,
    // #322) and states `eolNormalised` (the CRLF
    // endings of a file that mixed the two, written as LF).
    // (and `fileForm` the rest of how it was framed — a BOM, no final newline — which
    // `runStart` keeps: `withEol`)
    fileForm: priorEol ? { eol: priorEol.eol, bom: priorEol.bom, finalNewline: priorEol.finalNewline } : {},
    eolNormalised: priorEol?.mixed ?? 0,
    // Issue #201 — annotation bookkeeping the textual before/after diff cannot infer on
    // its own: which hand-written notes lost their entry, and which recorded `reason`
    // was replaced by which live seed rule. Empty arrays on a first `dna start`.
    handNotesDropped,
    // #334 — which palette names this run OBSERVED, for the `--force` diff's rename claim
    // (`identityDiff`): decided from the scan, never from comments
    observedPaletteNames: observedEntriesFinal.map(([n]) => n),
    reasonConflicts: priorContext.reasonConflicts,
    offAxisAnnotationChanged,
    generatedNoteChurn,
    // Issue #259 — see `dropped` and `keyNoteUpdates` above.
    dropped,
    keyNoteUpdates,
    // Issue #217 — standalone comment lines the prior file carried that this content does
    // not. `blockCommentsDropped`: a block-leading comment whose block is no longer
    // written. `unattributedComments`: comment lines the parser could attribute to no
    // block at all (above a block's key line, between blocks, trailing the file) — never
    // preserved, and previously not counted either, so the byte guard was left inventing a
    // cause for a line it could not explain. Reported as the facts they are.
    blockCommentsDropped: [...unrenderedBlockComments].map(([block, comments]) => ({ block, comments, lines: priorParsed?.blockCommentLines?.[block] ?? [] })),
    unattributedComments: priorParsed?.unattributedComments ?? [],
    lostLeadingComments,
    // Issue #259 — the line numbers (in the file on disk) of the two lists above, index
    // for index. Beside them rather than inside them: both are arrays of text that other
    // code and the diff's consumers already read as text.
    unattributedCommentLines: priorParsed?.unattributedCommentLines ?? [],
    lostLeadingCommentLines: lostLeading.map((l) => l.line),
    carriedCountMarks,
    starterConfig,
    ...(starterConfig && starterTokenModes.length ? { starterTokenModes } : {}),
    starterConfigPath: hadConfig ? null : path.join(ROOT, 'ds-lint.config.json'),
    hadConfig,
    inventoryBackfill,
    ...inventoryDirsNotFoundExtra,
    summaryLine,
    // structured view — the same draft data the YAML lines above render, kept in sync
    // by construction (both loops read the same arrays/maps), for consumers that want
    // fields rather than parsing the generated YAML back out.
    structured: {
      palette: [
        ...paletteFinal.sort().map((n) => ({
          name: n,
          value: varValues[n] ?? `var(--${n})`,
          declared: true,
          tier: tiers[n]?.tier,
          resolves: tiers[n]?.resolves,
          provenance: provenanceOf('palette.' + n, seed, priorContext),
        })),
        // #328 — DTCG colour tokens: `dtcg` names the file and token path
        ...dtcgPaletteFinal.map((t) => ({
          name: t.name,
          value: t.value,
          declared: true,
          tier: t.theme ? undefined : dtcgTiers[t.name]?.tier,
          resolves: t.theme ? undefined : dtcgTiers[t.name]?.resolves,
          ...(t.theme ? { theme: { file: t.file, key: t.key }, ...(t.carried ? { carried: true } : {}) } : { dtcg: { file: t.file, path: t.path } }), // #663
          provenance: provenanceOf('palette.' + t.name, seed, priorContext),
        })),
        ...observedEntriesFinal.map(([name, hex, count]) => ({
          name,
          value: hex,
          declared: false,
          observedCount: count,
          ...(observedSpellings.has(hex) ? { alsoWritten: observedSpellings.get(hex) } : {}), // #316
          provenance: provenanceOf('palette.' + name, seed, priorContext),
        })),
        ...adoptedColorEntries.map(([name, entry]) => ({
          name,
          value: entry.value,
          declared: false,
          adopted: true,
          stillObserved: freshColorValueSet.has(colorKey(entry.value)),
          provenance: { from: entry.from, at: entry.at, reason: entry.reason ?? null },
        })),
      ],
      typeScale: [
        // #253 — `carried: true` only on a step kept from the previous identity because the
        // theme config was not loaded; the key is absent on every other step.
        ...typeFinal.map(([n, px, count]) => ({ name: n, px, count: count ?? null, ...(carriedTypeNames.has(n) ? { carried: true } : {}), ...(model.dtcgTokens.get(n)?.axis === 'type' && model.dtcgTokens.get(n).px === px && !carriedTypeNames.has(n) ? { dtcg: { file: model.dtcgTokens.get(n).file, path: model.dtcgTokens.get(n).path } } : {}), provenance: provenanceOf('scales.type.' + n, seed, priorContext) })),
        ...adoptedTypeEntries.map(([n, entry]) => ({ name: n, px: entryPx(entry.value), count: null, adopted: true, stillObserved: typeStillObserved(n, entry), provenance: { from: entry.from, at: entry.at, reason: entry.reason ?? null } })),
      ],
      spacing: {
        grid: model.scale,
        // #276 — a preserved grid line reports its own recorded provenance
        provenance: adoptedGrid ? { from: adoptedGrid.from, at: adoptedGrid.at, reason: adoptedGrid.reason ?? null } : provenanceOf('scales.spacing', seed, priorContext),
        scale: spacingScaleFinal,
        adopted: adoptedSpacingEntries.map(([n, entry]) => ({ name: n, px: entryPx(entry.value), stillObserved: spacingStillObserved(n, entry), provenance: { from: entry.from, at: entry.at, reason: entry.reason ?? null } })),
      },
      declaredScale: declaredScaleSorted.map(([n, v, px]) => ({ name: n, value: v, px, provenance: provenanceOf('scales.declaredScale.' + n, seed, priorContext) })),
      spacingObserved: spacingObservedFinal.map(([px, count]) => ({ name: 'spacing-' + px, px, count, provenance: provenanceOf('scales.spacingObserved.spacing-' + px, seed, priorContext) })),
      fontSizeObserved: jsFontSizeCandidates.map(([px, count]) => ({ name: 'js-fontSize-' + px, px, count, provenance: provenanceOf('scales.fontSizeObserved.js-fontSize-' + px, seed, priorContext) })),
      radiusScale: [
        ...dtcgRadiusFinal.map((t) => ({ name: t.name, px: t.px, count: null, ...(t.theme ? { theme: { file: t.file, key: t.key }, ...(t.carried ? { carried: true } : {}) } : { dtcg: { file: t.file, path: t.path } }), provenance: provenanceOf('scales.radius.' + t.name, seed, priorContext) })), // #328, #663
        ...radiusScaleEntriesFinal.map(([n, px, count]) => ({ name: n, px, count: count ?? null, provenance: provenanceOf('scales.radius.' + n, seed, priorContext) })),
        ...adoptedRadiusEntries.map(([n, entry]) => ({ name: n, px: entryPx(entry.value), count: null, adopted: true, stillObserved: mergedRadiusPxCounts.has(entryPx(entry.value)), provenance: { from: entry.from, at: entry.at, reason: entry.reason ?? null } })),
      ],
      radiusIdioms: radiusIdiomLabels.map((label) => ({ label, count: radiusIdiomCounts.get(label) ?? null, seededDefault: !radiusIdiomCounts.has(label) })),
      families: {
        allowed: existingFamilies,
        observed: newFamilies.map(([family, count]) => ({ family, count })),
      },
      // Issue #229 — observed colour values NOT listed as observed palette entries because
      // a declared or adopted entry already holds them: `{ value, coveredBy, name }` per
      // distinct value. Absent when there are none (same convention as the other optional
      // fields), so a project without any keeps exactly its previous structured shape.
      ...(observedCovered.length ? { observedCovered } : {}),
      // Issue #240 — observed type sizes not listed as steps because an adopted type entry
      // already holds them: `{ value, coveredBy, name }` per distinct size, as above.
      // Absent when there are none.
      ...(typeObservedCovered.length ? { typeObservedCovered } : {}),
      // Issue #244 — the same on the spacingObserved and radius axes: `{ value, coveredBy,
      // name }` per distinct px an adopted entry already holds. Absent when there are none.
      ...(spacingObservedCovered.length ? { spacingObservedCovered } : {}),
      ...(radiusObservedCovered.length ? { radiusObservedCovered } : {}),
      // Issue #284 — the font families, in the order the `fonts` block lists them:
      // `{ name, family, declared, count, provenance }`, then the adopted entries with
      // `adopted: true` and `stillObserved`. `fontObservedCovered` as on the axes above.
      // Both absent when there is nothing to list, so a project with no font family keeps
      // its structured shape.
      ...(fontEntriesFinal.length || adoptedFontEntries.length ? { fonts: [
        ...fontEntriesFinal.map(([name, family, r]) => ({ name, family, declared: r.declared, count: r.count, ...(r.dtcg ? { dtcg: { file: r.dtcg.file, path: r.dtcg.path } } : {}), provenance: provenanceOf('fonts.' + name, seed, priorContext) })),
        ...adoptedFontEntries.map(([name, entry]) => ({ name, family: String(entry.value), declared: false, count: null, adopted: true, stillObserved: fontsSeen.has(fontKey(entry.value)), provenance: { from: entry.from, at: entry.at, reason: entry.reason ?? null } })),
      ] } : {}),
      ...(fontObservedCovered.length ? { fontObservedCovered } : {}),
      // Issue #250 — declared names (a CSS custom property, a theme type step) left out of
      // the identity because an adopted entry already holds that name (#139): `{ rule,
      // axis, name, declaredValue, adoptedValue, adoptedFrom, sameValue }` per name. The
      // adopted entry is the one written; this is where the declared value still shows.
      // Absent when there are none, like the covered-value fields above.
      ...(declaredShadowed.length ? { declaredShadowed } : {}),
      // Issue #362 — `seedNotApplied`: `{ rule, name, entry, seedRule, seedLine, stamp, line }`
      // per hand fix a live seed rule did not overwrite; `globNewlyMatched`: `{ rule, seedRule,
      // seedLine, from, at, seedAt?, seedReason? }` per token a glob rule matched while new.
      // Each absent when empty.
      ...(seedNotApplied.length ? { seedNotApplied } : {}),
      ...(priorContext.globNewlyMatched.length ? { globNewlyMatched: priorContext.globNewlyMatched } : {}),
      // Issue #262 — custom properties declared with more than one value: `{ name, value,
      // context, file, line, others: [{ value, definitions: [{ context, file, line }] }] }`
      // per name. `value` is the LAST one declared — the one every axis reads — with the
      // selector/at-rule context, file and line it is declared at; `others` is each
      // different value and every place it is declared. The other values are in no entry.
      // Absent when there are none.
      // Issue #288 — with the `tokenScopes` config key set, `value` is instead the one
      // `tokenScopes.prefer` chose where a preferred scope declares the name, and each
      // record adds `reason` (`'tokenScopes.prefer'` | `'last-declared'`) and, for the
      // former, `preferred` (the entry that matched).
      ...(redefinedTokens.length ? { redefinedTokens } : {}),
      // Issue #349 — `tokenScopesHint`: `{ suggestions: [{ entry, snippet, count, names,
      // contexts }], keep: { entry, snippet } | null, unreachable: [{ name, value, context, file,
      // line, instead }], unspellable: [context], lines: [string] }`
      // when properties are redefined and the config sets no `tokenScopes` key. Each
      // suggestion is a one-entry `prefer` list (`snippet`, the config member to add) and the
      // properties whose value it changes (`contexts`: where it reads them from); `keep` the
      // entry that keeps every value read now; `unreachable` each value no one-entry list
      // reads, with what is read `instead`; `unspellable` each context no entry can name;
      // `lines` the text `dna start` prints.
      ...(tokenScopesHintOut ? { tokenScopesHint: tokenScopesHintOut } : {}),
      // Issue #288 — `tokenScopes`: `{ prefer: [entry], problems: [string], unmatched:
      // [entry], outsidePreferred: [{ name, context, file, line }] }` when the config sets
      // the key — the entries in use, the parts of the key that do nothing, the entries no
      // declaration sits in, and the properties no preferred scope declares (read as last
      // declared). Absent when the key is not set.
      ...(tokenScopesReport ? { tokenScopes: tokenScopesReport } : {}),
      // Issue #358 — `darkModeVariant`: `{ variant, selector, config, declared, notRead,
      // applied }` when the dark-mode rule changed which definition of a property is read
      // (`applied`), or when properties are redefined and the theme config's `darkMode` could
      // not be read (`notRead`, the sentence saying why). `variant` is the text the reports
      // print, `selector` the one `darkMode` names (null: only the media query counts),
      // `config` / `declared` where it is set and how. With `applied`, each `redefinedTokens`
      // record (and each `tokenScopes.outsidePreferred` one) carries `reason` — then also
      // `"last-declared-outside-dark-mode"` — and `passed` (`[{ context, file, line, how:
      // "selector" | "media" }]`, the later definitions passed over). Absent otherwise.
      ...(darkModeReport ? { darkModeVariant: darkModeReport } : {}),
      // Issue #253 — `themeConfigNotLoaded`: `{ file, reason: 'config-load-error', detail }`
      // when a `tailwind.config.*` among the token sources could not be executed, so
      // nothing it declares is in this draft. `carriedForward`: `{ rule, axis, name, value }`
      // per entry kept unchanged from the existing identity for that reason (type steps;
      // bare `spacingScale` values, with `name: null`) — present in the draft, NOT
      // re-verified. Both absent otherwise, like the fields above.
      // Issue #261 — `notesNotReevaluated`: `{ rule, axis, name, value, note }` per adopted
      // type / spacing entry this run's scan did not see while that config was unread.
      // Whether such an entry is still declared is partly the theme's to answer, so the
      // "not seen by the static scan" note on its line (`note: 'present'`) or its absence
      // (`note: 'absent'`) is the previous run's, kept as it was — not this run's finding.
      ...(themeConfigFailed ? { themeConfigNotLoaded: { file: themeConfigFailed.file, reason: themeConfigFailed.reason, detail: themeConfigFailed.detail } } : {}),
      // Issue #277 — `themeSectionsNotRead`: `{ file, section, reason: 'theme-section-not-read',
      // detail }` per read theme key of a config that loaded, written as a function dna could
      // not evaluate exactly as Tailwind does; that key contributed nothing, and its axis is
      // carried forward like a config that did not load (`carriedForward`,
      // `notesNotReevaluated`). `spacingScaleUndeclared`: `{ values, themeConfig }` — values
      // of the previous `scales.spacingScale` kept although no loaded theme declares a
      // spacing scale and no `spacingScaleAdopted` entry holds them (`themeConfig` is the
      // config that loaded, or null when there is none). Both absent otherwise.
      ...(themeSectionsNotRead.length ? { themeSectionsNotRead } : {}),
      // Issue #324 (item 2) — `themeKeysFailing`: `{ file, section, reason, detail }` (reason `theme-key-fails`)
      // per theme key dna does not read whose function fails as Tailwind calls it.
      // Nothing in this draft depends on it. Absent otherwise.
      ...(keysFailing.length ? { themeKeysFailing: keysFailing } : {}),
      ...(carriedForward.length ? { carriedForward } : {}),
      ...(notesNotReevaluated.length ? { notesNotReevaluated } : {}),
      ...(spacingScaleUndeclared?.values.length ? { spacingScaleUndeclared } : {}),
      // Issue #663 — `themeTokensNotRecorded`: `{ axis, name, key, file, why }` per Tailwind theme
      // colour or radius step not recorded as an entry (a `var()` reference, a name a custom
      // property already records, …). Absent otherwise.
      ...(themeTokens.notRecorded.length ? { themeTokensNotRecorded: themeTokens.notRecorded } : {}),
      // Issue #674 — `keptColorEntries`: `{ name, value, prop, file, line }` per previous palette entry
      // kept because a custom property no token source declares still holds its colour.
      ...(keptColorEntries.length ? { keptColorEntries: keptColorEntries.map(([name, value, at]) => ({ name, value, prop: at.prop, file: at.file, line: at.line })) } : {}),
      // Issue #757 — `scopedNotRecorded`: `{ axis, value, allowedBy: [{ rule, name, in }], usedOutside }`
      // per value seen in usage that only scoped `dna allow` entries hold. It gets no entry of its
      // own, which would be legal in every file; `usedOutside` lists the files outside every `in`.
      ...(scopedNotRecorded.size ? { scopedNotRecorded: [...scopedNotRecorded.values()] } : {}),
      // Issue #359 — `reviewNoteChanges`: the entries whose REVIEW note this run adds, removes
      // or replaces with a decision's reason (see the draft). Absent otherwise.
      ...(reviewNoteChanges.length ? { reviewNoteChanges } : {}),
      // Issue #328 — the DTCG token files: `{ spec, files, recorded, byAxis, tokenAxes }`
      // (`dtcgReportOf`). Absent without a JSON token file among the token sources.
      ...(dtcgReport ? { dtcg: dtcgReport } : {}),
      forbidden: ['raw-color-literal', 'off-grid-spacing', 'arbitrary-values'],
      provenanceSeedCount: seed.length,
    },
  }
}

// ---------------------------------------------------------------------------
// Issue #158 — the `--force` identity diff.
//
// `--force` is the one destructive write this tool makes to a file a human
// hand-maintains (`packages/dna/CLAUDE.md`: a destructive write is the sharpest case of
// the design law). Preserving recorded decisions is half the answer; the other half is
// that whatever DID change must reach the human, not be discoverable only by running
// `git diff` afterwards. So every `--force` run over an existing identity reports what
// the re-extraction added, removed, re-valued, and re-attributed — and says so
// explicitly when it changed nothing at all, rather than printing silence that could
// equally mean "no diff" or "diff not computed" (tri-state: the middle is never green).
//
// Computed from the PARSED identity on both sides — `parseIdentityText`, the same parser
// every other consumer reads identity.yaml through — never from raw text lines, so a
// reordered or recommented line is not reported as a change and a real value change
// buried in a rewritten line is not missed.
// ---------------------------------------------------------------------------

/**
 * ---------------------------------------------------------------------------
 * Axes — issue #217. The diff's axis list is DERIVED from the file, not declared here.
 * ---------------------------------------------------------------------------
 * Before this, `axisMaps` hand-built five axes (palette/type/radius/spacing/families).
 * The writer emits ten blocks. `scales.declaredScale` — which genuinely feeds enforcement
 * through `off-grid-spacing`'s `mode: "scale"` chain — could change its value from `12px`
 * to `20px` and the diff said "no entry changes"; the byte guard then reported "1 line
 * differs … a note that was not recognised as a comment may have been dropped", inventing
 * a cause for the one thing it should have named. `spacingObserved`, `fontSizeObserved`,
 * `radiusIdioms` and `history` were equally silent. A diff that exists so that no axis can
 * change invisibly had five axes that could.
 *
 * So the axes come from `parseIdentityText`'s own rule keys. `AXIS_OF_NAMESPACE` supplies
 * a display LABEL for each namespace the writer is known to emit — and nothing more: a
 * namespace with no label still gets its own axis, named by the namespace itself, so a
 * block added to the writer tomorrow is reported from its first run rather than waiting
 * for someone to remember this map. `test/force-preserves-provenance.test.mjs`'s axis
 * guard fails when the writer emits a namespace this map does not label, so the reporting
 * stays readable as well as complete.
 */
const SPACING_SINGLETON = 'scales.spacing'
const AXIS_OF_NAMESPACE = new Map([
  ['palette', 'palette'],
  ['scales.type', 'type'],
  ['scales.radius', 'radius'],
  // the single grid number, the bare `spacingScale` array and the adopted named entries
  // are three spellings of one axis — merged, as they have been since #158.
  [SPACING_SINGLETON, 'spacing'],
  ['scales.spacingScaleAdopted', 'spacing'],
  ['scales.declaredScale', 'declaredScale'],
  ['scales.spacingObserved', 'spacingObserved'],
  ['scales.fontSizeObserved', 'fontSizeObserved'],
  ['scales.radiusIdioms', 'radiusIdioms'],
  ['families.allowed', 'families'],
  ['fonts', 'fonts'],
  ['history', 'history'],
])
// Longest first: `scales.spacingScaleAdopted.x` must not be read as `scales.spacing`'s.
const KNOWN_NAMESPACES = [...AXIS_OF_NAMESPACE.keys()].sort((a, b) => b.length - a.length)
/**
 * Split a rule key into its namespace and the entry name within it.
 *
 * The name is the WHOLE remainder, not the last dotted segment: a `history.*` rule key
 * embeds a seed rule that contains dots of its own (`history.palette.*`), and splitting on
 * the last dot would file two different seed rules under one name and report one of them
 * as the other's value change.
 */
function splitRule(rule) {
  if (rule === SPACING_SINGLETON) return { ns: SPACING_SINGLETON, name: 'grid' }
  for (const ns of KNOWN_NAMESPACES) if (rule.startsWith(ns + '.')) return { ns, name: rule.slice(ns.length + 1) }
  const i = rule.lastIndexOf('.')
  return i === -1 ? { ns: rule, name: rule } : { ns: rule.slice(0, i), name: rule.slice(i + 1) }
}
/** The diff axis a rule key belongs to — ONE answer, read by the differ AND by
 *  `computeIdentity`'s off-axis annotation channel, so the two cannot disagree about
 *  whether a comment change is already being reported somewhere (design-law test 4). */
export function axisOfRule(rule) {
  const { ns } = splitRule(rule)
  return AXIS_OF_NAMESPACE.get(ns) ?? ns
}
/** The namespaces the diff knows how to label — the axis guard test reads this. */
export const DIFF_AXIS_NAMESPACES = [...AXIS_OF_NAMESPACE.keys()]
/** The distinct axis labels those namespaces produce — every one gets a line in the
 *  rendered diff, "unchanged" included, so the guard test can count them. */
export const DIFF_AXES = [...new Set(AXIS_OF_NAMESPACE.values())]
/** Does this rule key land on a LABELLED diff axis? The off-axis annotation channel in
 *  `computeIdentity` asks this rather than keeping a second list of covered prefixes. */
export function hasDiffAxis(rule) {
  return AXIS_OF_NAMESPACE.has(splitRule(rule).ns)
}

/**
 * Issue #411 — an entry's REVIEW STATE as its generated note records it: whether the value is
 * `declared` or only `seen` in usage (`base`, null when the note says neither), and whether
 * it carries a REVIEW note or is `decided` by a ds-lint-ignore (`flag`, null for neither).
 * A change in it is an annotation change the diff names; a change in the `seen N×` count
 * alone is not (it is the re-derived count it always was). One reader for both sides of the
 * diff and every axis, so the two cannot disagree about what a note says.
 */
function reviewStateOf(parsed, rule, value) {
  const generated = generatedAnnotation(parsed.annotations?.[rule], { rule, priorValue: value })
  const f = noteFacts(parsed, rule)
  return {
    base: f.declared ? 'declared' : f.count != null ? 'seen' : null,
    flag: REVIEW_MARK.test(generated) ? 'review' : / — decided by ds-lint-ignore: /.test(generated) ? 'decided' : null,
  }
}
const REVIEW_LABEL = { declared: 'declared', seen: 'seen in usage', review: 'REVIEW', decided: 'decided by a ds-lint-ignore' }
/** The change between two review states as the diff names it, or null when there is none.
 *  `rec` is the writer's record of why (`reviewNoteChanges`), when it made one. */
function reviewChange(from, to, rec = null) {
  if (!from || !to) return null
  const baseMoved = from.base != null && to.base != null && from.base !== to.base
  if (!baseMoved && from.flag === to.flag) return null
  const label = (s) => [s.base && REVIEW_LABEL[s.base], s.flag && REVIEW_LABEL[s.flag]].filter(Boolean).join(', ') || 'no note'
  let text
  if (baseMoved) text = `${label(from)} → ${label(to)}`
  else if (from.flag == null && to.flag === 'review') text = 'REVIEW note added'
  else if (from.flag === 'review' && to.flag == null) text = 'REVIEW note removed'
  else text = `${from.flag ? REVIEW_LABEL[from.flag] : 'no REVIEW'} → ${to.flag ? REVIEW_LABEL[to.flag] : 'no REVIEW'}`
  // why: the review rule's grounds, or the reason of the ignore that decided it (#359)
  if (rec && to.flag === 'review' && rec.why) text += ` (${rec.why})`
  else if (rec && to.flag === 'decided' && rec.reasons) text += ` (${rec.reasons.map((r) => JSON.stringify(r)).join('; ')})`
  else if (rec && from.flag === 'review' && to.flag == null) text += ' (nothing for dna to question: not listed by `dna doctor`)'
  return { from: label(from), to: label(to), text }
}

/** One name -> entry map per axis, enumerated from a parsed identity's own rule keys. */
function axisMaps(parsed) {
  // Issue #201 — each entry also carries the hand-written half of its trailing comment,
  // so the diff can report a comment that was changed or lost. Sourced from
  // `parseIdentityText`'s `annotations` map (one parser, both sides, design-law test 4)
  // via `humanAnnotation`, which drops the tool's own generated notes: a `# seen 3×`
  // becoming `# seen 4×` is not a change a human needs to be told about, and reporting
  // it would rebuild exactly the noise this issue removes from the `at` field.
  //
  // Issue #217 — now with the ctx the classifier needs. `scales.declaredScale`'s `# 16px`
  // readout is the one generated note whose text is not self-identifying, so it is
  // recognised only against the entry's own value (`isScopedGeneratedAnnotation`,
  // core/identity.mjs). Called ctx-free, as it was before, every declaredScale readout
  // counts as a hand-written note — so bringing that axis into the diff without this
  // would report the tool's own `# 12px` → `# 20px` as a human comment a human changed.
  const note = (rule, entry) => humanAnnotation(parsed.annotations?.[rule], { rule, priorValue: entry?.value }) ?? null
  // Issue #259 — the line each entry is on, so a removed or re-annotated one is named with
  // where it was in the file on disk.
  const lineOf = (rule) => parsed.entryLines?.[rule] ?? null
  // Issue #411 — the review state of the note `dna start` wrote on the entry (hand text never read)
  const review = (rule, entry) => reviewStateOf(parsed, rule, entry?.value)
  const axes = {}
  // #263: each axis map is keyed by entry name, and `identityDiff` asks `name in map`
  const put = (axis, name, entry) => { (axes[axis] ??= nameKeyed())[name] = entry }
  // Every named, provenance-carrying entry in the file — palette, type, radius, the
  // spacing grid, adopted spacing, declaredScale, spacingObserved, fontSizeObserved and
  // history alike. One loop; the axis list is whatever the file turns out to contain.
  for (const [rule, e] of Object.entries(parsed.entriesByRule || {})) {
    put(axisOfRule(rule), splitRule(rule).name, { ...e, note: note(rule, e), review: review(rule, e), rule, line: lineOf(rule) })
  }
  // The list-shaped axes: their items are not flow maps, so they are not in
  // `entriesByRule`. They enter as pseudo-entries whose value is the label itself, purely
  // so an item added, dropped, or stripped of its hand-written comment is reported like
  // anything else. Issue #201: the reported `families.allowed` case lives here.
  for (const f of parsed.families || []) put('families', f, { value: f, note: note('families.allowed.' + f), review: review('families.allowed.' + f), rule: 'families.allowed.' + f, line: lineOf('families.allowed.' + f) })
  for (const label of parsed.radiusIdioms || []) put('radiusIdioms', label, { value: label, note: note('scales.radiusIdioms.' + label), review: review('scales.radiusIdioms.' + label), rule: 'scales.radiusIdioms.' + label, line: lineOf('scales.radiusIdioms.' + label) })
  // `spacingScale` is a bare array with no per-item provenance or rule key of its own — it
  // still belongs in the diff as value add/remove, so it enters as pseudo-entries.
  const arrayLine = (parsed.keyLines || []).find((k) => k.rule === 'scales.spacingScale')?.line ?? null
  for (const px of parsed.spacingScale || []) put('spacing', `scale-${px}`, { value: px, note: null, rule: SPACING_SINGLETON, line: arrayLine })
  // An axis the writer can emit is reported as "unchanged" rather than omitted when it is
  // empty on both sides — a missing line reads as "not checked", which is the one thing
  // this diff exists not to do.
  for (const axis of new Set(AXIS_OF_NAMESPACE.values())) axes[axis] ??= nameKeyed()
  return axes
}

// Issue #217 review — a `families.allowed` item and a `radiusIdioms` label are LIST items,
// not flow maps: they carry no `from` and no `at`, and nothing on disk records an authority
// for them. Rendering the `from: code, at: —` default for those printed an authority the
// file never stated, on the one surface whose job is to report what the file says. Same
// class as any other invented value, in prose rather than in an artifact. An entry with no
// recorded provenance now renders none, and `hasProvenance` is what both call sites ask.
const hasProvenance = (e) => e.from != null || e.at != null || e.reason != null
const provOf = (e) => (hasProvenance(e) ? `from: ${e.from ?? 'code'}, at: ${e.at ?? '—'}${e.reason ? `, reason: ${e.reason}` : ''}` : null)
// Provenance for CHANGE DETECTION excludes `reason`: a reason change is an annotation
// change (its own category below), not a re-attribution. `provOf` above still renders
// the full thing for added/removed entries, where the reason is context, not a delta.
const attributionOf = (e) => `from: ${e.from ?? 'code'}, at: ${e.at ?? '—'}`
// Issue #444 — the observed scales (`scales.spacingObserved`, `scales.fontSizeObserved`) record
// what the code does: they are always `from: code`, and a `from` typed there is turned back. The
// `--force` line that turns one back says so, with the `dna allow` that records a decision
// instead: `{ observedScale: { keep } }` on the provenance change, or nothing.
const OBSERVED_SCALE_KEEP = { 'scales.spacingObserved.': (px) => `dna allow spacing ${Math.abs(px)} --why "…"`, 'scales.fontSizeObserved.': (px) => `dna allow type ${px} --why "…"` }
export const OBSERVED_SCALES_ALWAYS_CODE = 'observed scales are always from: code — record a decision with dna allow instead'
function observedScaleReset(e, f) {
  const prefix = Object.keys(OBSERVED_SCALE_KEEP).find((x) => String(f.rule ?? '').startsWith(x))
  if (!prefix || String(e.from ?? 'code') === 'code' || String(f.from ?? 'code') !== 'code') return {}
  const px = entryPx(f.value)
  return { observedScale: { keep: Number.isFinite(px) ? OBSERVED_SCALE_KEEP[prefix](px) : null } }
}

/**
 * Structured before/after identity diff, per axis.
 *
 * `extra` (issue #201, optional) carries what the two texts alone cannot show:
 * `handNotesDropped` (hand-written notes whose entry the fresh extraction did not
 * reproduce) and `reasonConflicts` (a recorded reason replaced by a live seed rule).
 * Both come from `computeIdentity`. Omitted, the diff is exactly the textual one.
 */
export function identityDiff(beforeText, afterText, extra = {}) {
  const beforeParsed = parseIdentityText(beforeText)
  const afterParsed = parseIdentityText(afterText)
  const before = axisMaps(beforeParsed)
  const after = axisMaps(afterParsed)
  const axes = {}
  let total = 0
  for (const axis of Object.keys(before)) {
    const b = before[axis], a = after[axis]
    const added = [], removed = [], valueChanged = [], valueReformatted = [], provenanceChanged = [], annotationChanged = []
    for (const [n, e] of Object.entries(a)) if (!(n in b)) added.push({ name: n, value: String(e.value), provenance: provOf(e) })
    for (const [n, e] of Object.entries(b)) if (!(n in a)) removed.push({ name: n, value: String(e.value), provenance: provOf(e), note: e.note ?? null, rule: e.rule, line: e.line ?? null })
    for (const [n, e] of Object.entries(b)) {
      if (!(n in a)) continue
      const f = a[n]
      // Issue #217 — a spelling change that renders identically is its own category, not
      // a value change and not nothing. `provLine` keeps `at` across it (the value was
      // not set that day), so calling it a value change here would have the writer and
      // the differ contradicting each other in one run; dropping it instead would let the
      // file's recorded text change with nothing said, which is the law this file is about.
      // `valuesRenderEquivalent` is the single shared definition both sides ask.
      const spellingMoved = String(e.value) !== String(f.value)
      const reformatOnly = spellingMoved && valuesRenderEquivalent(e.value, f.value)
      if (reformatOnly) valueReformatted.push({ name: n, from: String(e.value), to: String(f.value) })
      // Everything below still runs on a reformatted entry: a reformat can coincide with
      // a real re-attribution (an edited seed rule's `at`) or a comment change, and those
      // are separate facts that must not be swallowed by the spelling one.
      const valueMoved = spellingMoved && !reformatOnly
      if (valueMoved) {
        // A preserved reason on an entry whose value just changed is the one case where
        // preservation can itself mislead: the note describes the old value. Kept (never
        // silently deleted), flagged here so the human decides.
        valueChanged.push({ name: n, from: String(e.value), to: String(f.value), reasonMayBeStale: !!(f.reason && f.reason === e.reason) })
      }
      if (attributionOf(e) !== attributionOf(f)) provenanceChanged.push({ name: n, from: provOf(e), to: provOf(f), ...observedScaleReset(e, f) })
      if ((e.reason ?? null) !== (f.reason ?? null)) annotationChanged.push({ line: e.line ?? null, name: n, kind: 'reason', from: e.reason ?? null, to: f.reason ?? null })
      if ((e.note ?? null) !== (f.note ?? null)) annotationChanged.push({ line: e.line ?? null, name: n, kind: 'comment', from: e.note ?? null, to: f.note ?? null })
      // Issue #262 — an entry's inferred `tier` / `resolves` moving is a change to the
      // file like any other, and it was the one the diff could not name (it surfaced only
      // as "1 other line differs that neither the entry diff above nor this accounting
      // explains"). A custom property this version newly reads can make an existing entry
      // a `primitive` (something now references it), so the gap would have opened on the
      // first `--force` after upgrading. Reported with the other annotation changes.
      if ((e.tier ?? null) !== (f.tier ?? null)) annotationChanged.push({ line: e.line ?? null, name: n, kind: 'tier', from: e.tier ?? null, to: f.tier ?? null })
      if ((e.resolves ?? null) !== (f.resolves ?? null)) annotationChanged.push({ line: e.line ?? null, name: n, kind: 'resolves', from: e.resolves ?? null, to: f.resolves ?? null })
      // Issue #411 — declared ↔ seen in usage, a REVIEW note added or removed, a decision made
      // or undone: a change in what the entry asks of the human, on every axis that carries
      // one. Not the `seen N×` count, which stays a re-derived count.
      const rc = reviewChange(e.review, f.review, (extra.reviewNoteChanges ?? []).find((c) => c.rule === f.rule))
      if (rc) annotationChanged.push({ line: e.line ?? null, name: n, kind: 'review', from: rc.from, to: rc.to, text: rc.text, rule: f.rule })
    }
    // Issue #334 — a palette name whose colour moved to ANOTHER name (an observed colour
    // renamed: the tie rule, or a change in which colour is used most) is a rename, and the
    // value-change line says where the old colour went, so it never reads as a colour lost.
    // Only between OBSERVED entries (dna's own names): a declared token re-valued by a human
    // is not a rename, and a name that already held the old colour did not receive it.
    // Review round 2 — observed-ness comes from the scan (`extra.observedPaletteNames`: the
    // names this run gave observed colours), never from comment text, which is the human's
    // to edit. The changed name must be one of them now (so never a token the source
    // declares) and a `from: code` entry before; so must the name the colour moved to.
    // A name whose declaration was deleted from source is a `from: code` entry before and
    // can be observed now, so a swap it takes part in is named as a rename (true: it says
    // where the colour went). Without the list (a caller with only the texts) no claim.
    if (axis === 'palette' && extra.observedPaletteNames) {
      const observedNow = new Set(extra.observedPaletteNames)
      for (const c of valueChanged) {
        if ((b[c.name].from ?? 'code') !== 'code' || !observedNow.has(c.name)) continue
        // (last condition: reached only via a hand-written duplicate observed line; tested)
        const to = Object.keys(a).find((m) => m !== c.name && valuesRenderEquivalent(a[m].value, c.from) && observedNow.has(m) && !(m in b && valuesRenderEquivalent(b[m].value, c.from)))
        if (to != null) c.renamedTo = to
      }
    }
    // Issue #281 — a negative observed spacing step whose magnitude entry is in the
    // rewritten file was FOLDED into it, not just removed; `noteCarried` when that entry
    // now holds the attributed note. Read from the two texts, like everything above.
    if (axis === 'spacingObserved') for (const r of removed) {
      if (!(Number(r.value) < 0)) continue
      const m = -Number(r.value)
      const rules = afterParsed.entriesByRule || {}
      const into = `scales.spacingObserved.spacing-${m}` in rules ? `scales.spacingObserved.spacing-${m}`
        : Object.keys(rules).find((k) => k.startsWith('scales.spacingScaleAdopted.') && Number(rules[k]?.value) === m)
      if (!into) continue
      r.foldedInto = into.startsWith('scales.spacingObserved.') ? into.slice('scales.spacingObserved.'.length) : into
      r.noteCarried = !!r.note && String(afterParsed.annotations?.[into] ?? '').includes(`(from ${r.name}) `)
    }
    axes[axis] = { added, removed, valueChanged, valueReformatted, provenanceChanged, annotationChanged }
    total += added.length + removed.length + valueChanged.length + valueReformatted.length + provenanceChanged.length + annotationChanged.length
  }
  // A hand note whose entry is on a diffed axis is already reported on that axis's
  // `- <name> … (had a hand-written note: …)` line. `handNotesDropped` exists for anything
  // whose line the fresh extraction did not reproduce at all. Reported once, never twice.
  //
  // Issue #217 — the rule key now travels ON the removed entry, put there by `axisMaps`
  // from the parsed file. It used to be rebuilt here from the axis label and the entry
  // name, which is the same rule key derived a second way: with every axis now in the diff
  // that reconstruction would have had to grow a branch per axis and could disagree with
  // the parser's own key on any of them, double-reporting or hiding a dropped note.
  const alreadyOnAnAxis = new Set()
  for (const d of Object.values(axes)) for (const e of d.removed) if (e.note && e.rule) alreadyOnAnAxis.add(e.rule)
  const handNotesDropped = (extra.handNotesDropped ?? []).filter((h) => !alreadyOnAnAxis.has(h.rule))
  const reasonConflicts = extra.reasonConflicts ?? []
  const offAxisAnnotationChanged = extra.offAxisAnnotationChanged ?? []
  // Issue #217 — standalone comment lines that could not be carried forward. A block's
  // leading comment whose block is no longer written, and comment lines the parser could
  // attribute to no block at all. Both are real text a human typed and this run removed;
  // both are now named here instead of surfacing as an unexplained differing line.
  const blockCommentsDropped = extra.blockCommentsDropped ?? []
  const unattributedComments = extra.unattributedComments ?? []
  // …and the same for the file's leading region, which the parser cannot classify on its
  // own (there, a human's line and dna's own header look alike — see `leadingOf` /
  // `isGeneratedHeaderLine` in computeIdentity, which is where the answer is worked out).
  const lostLeadingComments = extra.lostLeadingComments ?? []
  // Issue #259 — where each of those lines was (index for index; absent when the caller
  // has only the two texts, and then no number is printed).
  const unattributedCommentLines = extra.unattributedCommentLines ?? []
  const lostLeadingCommentLines = extra.lostLeadingCommentLines ?? []
  // Issue #229 — keys the file on disk carried more than once. Both sides are parsed
  // first-occurrence-wins, so the axes above compare the entry that was actually IN EFFECT
  // with what replaced it (no fabricated `~ value` line for an unchanged declared entry);
  // the later occurrences were never in effect, so they are not on any axis. They are
  // named here instead: which key, which lines and values, which one was kept. A key still
  // duplicated after the rewrite is not "repaired" and is reported as such.
  const afterDupRules = new Set((afterParsed.duplicateKeys ?? []).map((d) => d.rule))
  // Round 2 — for every occurrence that was NOT in effect, say where its value lives in
  // the rewritten file, read from the rewritten file itself: the key in the same block now
  // holding an equivalent value (`valuesRenderEquivalent` — normColor for colours, the same
  // equivalence the diff uses everywhere else), or `null` when no key holds it. Claiming
  // "it is listed under its own name above" without looking was wrong whenever the value
  // was covered by an adopted entry instead (#229 bug 2) — an invented statement.
  const heldIn = (block, value) => {
    for (const [rule, e] of Object.entries(afterParsed.entriesByRule || {})) {
      if (!rule.startsWith(block + '.')) continue
      if (e && valuesRenderEquivalent(e.value, value)) return rule.slice(block.length + 1)
    }
    return null
  }
  const duplicateKeysRepaired = (beforeParsed.duplicateKeys ?? [])
    .filter((d) => !afterDupRules.has(d.rule))
    .map((d) => ({ ...d, occurrences: d.occurrences.map((o, i) => (i === 0 ? o : { ...o, heldBy: heldIn(d.block, o.value) })) }))
  const duplicateKeysRemaining = afterParsed.duplicateKeys ?? []
  // Issue #259 — text in the file on disk that the rewrite does not carry and that none of
  // the categories above covers: `{ line, rule?, kind, text }`, the line number being the
  // one in the file that was on disk. Worked out by `computeIdentity` (see `dropped`
  // there); each one is a change to the file, so a run that has any is not "unchanged".
  const dropped = extra.dropped ?? []
  total += handNotesDropped.length + reasonConflicts.length + offAxisAnnotationChanged.length +
    blockCommentsDropped.length + unattributedComments.length + lostLeadingComments.length +
    duplicateKeysRepaired.length + duplicateKeysRemaining.length + dropped.length
  return { changed: total > 0, total, axes, handNotesDropped, reasonConflicts, offAxisAnnotationChanged, blockCommentsDropped, unattributedComments, lostLeadingComments, unattributedCommentLines, lostLeadingCommentLines, duplicateKeysRepaired, duplicateKeysRemaining, dropped }
}

const DIFF_LIST_CAP = 8
// Issue #349 — where the `tokenScopes` hint says the key goes, and what re-reads the values:
// the config `dna start` reads (`--config`, or `ds-lint.config.json`). `--force`: by the time
// the hint is acted on there is an identity — the run that printed it wrote one.
const hintWhere = (configPath) => ({ config: configPath ?? 'ds-lint.config.json', command: `dna start --force${configPath ? ` --config=${configPath}` : ''}` })
// Issue #289 — what the redefined-properties and outside-preferred "… and N more" lines
// point at. By the time they print, the run has written an identity, so the repeat that
// lists everything is a `--force` one (a bare `dna start` over an existing identity is a
// no-op), and the MCP preview answers `no-op` over an existing identity unless it is
// called with `force: true`. The DIFF cap line cannot say that: the repeat would compare
// the file this run just wrote with itself and show no rows, so it says where the rest is.
const FULL_LIST_HINT = '`dna start --force --all` lists them all'
const FULL_LIST_MCP = (field) => `the same in \`${field}\` of the MCP \`dna_start_preview\` tool, called with \`force: true\``

/** Human-readable rendering of `identityDiff`, as an array of lines. */
export function formatIdentityDiff(diff, { all = false } = {}) {
  if (!diff.changed) return ['  identity unchanged — this re-extraction reproduced the previous identity.yaml exactly (0 entries added, removed, re-valued, re-attributed or re-annotated)']
  const out = ['  identity diff (--force re-extraction):']
  const cap = (items, render) => capRows(items, render, { all })
  // #276 — a reason can hold a tab, a newline or a carriage return now that escapes are
  // read back exactly; printed raw, one would break the line it is quoted on.
  const q = (s) => (s == null ? '(none)' : quoteForDisplay(s))
  // Issue #259 — where the text was in the file on disk (the `-` side of a `git diff`),
  // on every line that reports an entry removed or hand text replaced or not carried.
  const was = (line) => (line ? ` — line ${line} on disk` : '')
  const at = (line) => (line ? `line ${line}: ` : '')
  // #322 — identity text printed UNQUOTED (a name, a value, a provenance): invisible
  // characters escaped, no quotes added (`escapeInvisible`)
  const v = (x) => (x == null ? x : escapeInvisible(x))
  for (const [axis, d] of Object.entries(diff.axes)) {
    const n = d.added.length + d.removed.length + d.valueChanged.length + d.valueReformatted.length + d.provenanceChanged.length + d.annotationChanged.length
    if (!n) { out.push(`    ${axis}: unchanged`); continue }
    out.push(`    ${axis}: ${d.added.length} added, ${d.removed.length} removed, ${d.valueChanged.length} value changed, ${d.valueReformatted.length} value reformatted, ${d.provenanceChanged.length} provenance changed, ${d.annotationChanged.length} annotation changed`)
    out.push(...cap(d.added, (e) => `      + ${v(e.name)}: ${v(e.value)}${e.provenance ? `   (${v(e.provenance)})` : ''}`))
    // An entry that disappeared while carrying a hand-written note names the note. The
    // entry is gone either way — what must not happen is the human learning only later,
    // from `git diff`, that a sentence they wrote is no longer in the file.
    out.push(...cap(d.removed, (e) => `      - ${v(e.name)}: ${v(e.value)}${e.provenance ? `   (${v(e.provenance)})` : ''}${e.foldedInto ? `  — folded into ${v(e.foldedInto)} (spacing is observed by magnitude)` : ''}${e.note ? (e.noteCarried ? `  (its hand-written note is carried there: ${q(e.note)})` : `  (had a hand-written note: ${q(e.note)})`) : ''}${was(e.line)}`))
    out.push(...cap(d.valueChanged, (e) => `      ~ ${v(e.name)}: value ${v(e.from)} → ${v(e.to)}${e.renamedTo != null ? ` — ${v(e.from)} is now ${v(e.renamedTo)} (renamed)` : ''}${e.reasonMayBeStale ? '   — value changed — reason may be out of date' : ''}`))
    // Issue #217 — the recorded text changed, the colour or length it names did not. Said
    // plainly, so the human can see why `at` did not move with it.
    out.push(...cap(d.valueReformatted, (e) => `      ~ ${v(e.name)}: value reformatted (equivalent): ${v(e.from)} → ${v(e.to)}   — renders the same, \`at\` and provenance kept`))
    out.push(...cap(d.provenanceChanged, (e) => `      ~ ${v(e.name)}: ${v(e.from)} → ${v(e.to)}${e.observedScale ? ` — ${OBSERVED_SCALES_ALWAYS_CODE}${e.observedScale.keep ? ` (\`${e.observedScale.keep}\`)` : ''}` : ''}`))
    out.push(...cap(d.annotationChanged, (e) => (e.kind === 'review' ? `      ~ ${v(e.name)}: ${e.text}${was(e.line)}` : `      ~ ${v(e.name)}: ${e.kind} ${q(e.from)} → ${q(e.to)}${was(e.line)}`)))
  }
  for (const h of diff.reasonConflicts ?? []) {
    out.push(`    ! ${v(h.rule)}: recorded reason ${q(h.replaced)} replaced by provenance-seed rule "${h.seedRule}" → ${q(h.seedReason)} (the seed file is authoritative for entries it governs)${was(h.line)}`)
  }
  for (const h of diff.offAxisAnnotationChanged ?? []) {
    out.push(`    ~ ${v(h.rule)}: comment ${q(h.from)} → ${q(h.to)}`)
  }
  for (const h of diff.handNotesDropped ?? []) {
    out.push(`    - ${v(h.rule)}: entry no longer extracted (had a hand-written note: ${q(h.note)})${was(h.line)}`)
  }
  for (const h of diff.blockCommentsDropped ?? []) {
    out.push(`    - ${v(h.block)}: block no longer written — ${h.comments.length} leading comment line${h.comments.length === 1 ? '' : 's'} not carried forward${h.lines?.length ? ` (line${h.lines.length === 1 ? '' : 's'} ${h.lines.join(', ')} on disk)` : ''}: ${h.comments.map(q).join(', ')}`)
  }
  // (#276 — capped like every other list here: a file of them is not a screen of them)
  out.push(...capRows([...(diff.unattributedComments ?? []).entries()], ([i, c]) => `    - ${at(diff.unattributedCommentLines?.[i])}comment line not carried forward (it belongs to no entry or block dna re-writes): ${q(c)} — move it above a block's first entry to keep it`, { all, indent: '    ' }))
  out.push(...capRows([...(diff.lostLeadingComments ?? []).entries()], ([i, c]) => `    - ${at(diff.lostLeadingCommentLines?.[i])}comment line above the first section not carried forward: ${q(c)} — move it above a block's first entry to keep it`, { all, indent: '    ' }))
  // Issue #229 — every later occurrence of a duplicated key is named with its line and
  // value (and any comment it carried), so nothing on those lines disappears unreported.
  const occ = (o) => `line ${o.line} ${q(String(o.value))}${o.comment ? ` (comment: ${q(o.comment)})` : ''}`
  for (const d of diff.duplicateKeysRepaired ?? []) {
    const [kept, ...dropped] = d.occurrences
    out.push(`    ! ${v(d.rule)}: duplicate key repaired — the file on disk had it ${d.occurrences.length}× (${d.occurrences.map((o) => `line ${o.line}`).join(', ')}); ${occ(kept)} was the one in effect and is what the diff above compares; ${dropped.map(occ).join(', ')} ${dropped.length === 1 ? 'was' : 'were'} never in effect and ${dropped.length === 1 ? 'is' : 'are'} not carried under this key — ${dropped.map((o) => o.heldBy ? `${v(String(o.value))} is held by ${v(o.heldBy)}` : `${v(String(o.value))} is not in the rewritten file (re-add it by hand if you want it)`).join('; ')}`)
  }
  for (const d of diff.duplicateKeysRemaining ?? []) {
    out.push(`    ! ${v(d.rule)}: key still written ${d.occurrences.length}× in the rewritten file (${d.occurrences.map(occ).join(', ')}) — first occurrence is in effect`)
  }
  out.push(...formatDropped(diff.dropped ?? [], { all }))
  return out
}

/**
 * The first `DIFF_LIST_CAP` rows of a list, then `… and N more` saying where the rest is —
 * the one cap every list of the `--force` diff uses (issue #276 extended it to the lists
 * #259 had left uncapped: a fully tab-indented file printed 73 "not carried forward" rows).
 * `all` (`--all`) lists every row.
 */
function capRows(items, render, { all = false, indent = '      ' } = {}) {
  const lines = (all ? items : items.slice(0, DIFF_LIST_CAP)).map(render)
  if (!all && items.length > DIFF_LIST_CAP) lines.push(`${indent}… and ${items.length - DIFF_LIST_CAP} more (\`--all\` on this run lists every row; this run has replaced .dna/identity.yaml, so repeating it now shows no differences — compare the file with its previous version in version control for the rest)`)
  return lines
}
// (`quoteForDisplay` — `"text"`, or its escaped spelling — is core/identity.mjs's, shared
// with `dna check` / `dna doctor`; #322: invisible characters are escaped too)

/**
 * Issue #259 — the lines that name what a `--force` run did not carry forward. One line
 * per piece of text, never a count alone: the number is the line in the file that was on
 * disk (the one a `git diff` shows on its `-` side), the quoted text is what was there.
 * The wording is `describeUnreadText` (core/identity.mjs), which `dna check` and `dna
 * doctor` print too (#276). Capped at `DIFF_LIST_CAP` rows with the count of the rest
 * (#276), unless `all`; the heading line always carries the full count.
 */
export function formatDropped(dropped, { all = false } = {}) {
  if (!dropped.length) return []
  const out = [`    not carried forward — ${dropped.length} piece${dropped.length === 1 ? '' : 's'} of text in the file on disk that this run did not write back (line numbers are in the file as it was on disk):`]
  out.push(...capRows(dropped, (d) => `      - ${describeUnreadText(d)}`, { all }))
  return out
}

/**
 * ---------------------------------------------------------------------------
 * Issue #250 — telling a RE-FORMAT apart from a loss, in the byte-level fallback.
 * ---------------------------------------------------------------------------
 * `runStart`'s byte guard fires when the parsed diff found nothing and the bytes still
 * differ. It compared the two files position by position and, for any entry line that
 * did not match, hedged that "a note that was not recognised as a comment may have been
 * dropped". Three ordinary situations produce exactly that with nothing dropped:
 *
 *   - a line that MOVED. The writer emits entries in its own order; a hand-added entry
 *     placed anywhere else, or a block an older `dna allow` wrote in the wrong place, is
 *     put back in writer order. Every byte of the line survives, at another position.
 *   - a line that was RE-QUOTED. The writer has one spelling for a flow map
 *     (`from: code` unquoted, a preserved `from: "figma"` quoted, one space after each
 *     comma). A hand-written `from: figma`, `from: "code"`, `value: 14` or
 *     `{value: "x",from: code}` is the same entry and is re-spelled.
 *   - both at once.
 *
 * A warning that fires on those teaches people to ignore the one case it exists for. So
 * the differing lines are accounted for here, and only what is left over is unexplained.
 *
 * The accounting must not be able to explain away a real loss, so it is deliberately
 * narrow. `canonicalLineCode` re-spells a line ONLY when the whole of it is understood:
 * a key, one flow map, and nothing after the closing brace. Anything else — text glued
 * after the `}` (the `}# note` case #201 added this guard for), a field written twice
 * with two different values, a segment that is not `key: value` — is returned
 * byte-for-byte, so it can only ever match an identical line. And every field is kept in the canonical
 * form, including ones the writer does not carry (`owner: "x"`, an invalid `tier:`): a
 * line that lost one of those does not match its rewritten self and stays unexplained.
 */
export function canonicalLineCode(code) {
  const s = String(code).trimEnd()
  const open = s.indexOf('{')
  if (open === -1) {
    // `spacingScale: [8,4]` — a bare number array is a membership set; the writer sorts it
    // and spaces it `[4, 8]`. Nothing else is re-spelled.
    const m = s.match(/^(\s*[\w.-]+):\s*\[([^\]]*)\]$/)
    if (m) {
      const items = m[2].split(',').map((x) => x.trim())
      if (items.length && items.every((x) => /^-?\d+(\.\d+)?$/.test(x))) return `${m[1]}: [${items.map(Number).sort((a, b) => a - b).join(',')}]`
    }
    return s
  }
  const head = s.slice(0, open).match(/^(\s*)(\S[^:]*?)\s*:\s*$/)
  if (!head) return s
  // Issue #259 (review round 2) — the walk is `flowSegments` (core/identity.mjs), the one
  // `flowFields` and `flowLoss` read, instead of a third copy of it here. The rule that
  // falls out: a line is re-spelled exactly when `flowLoss` has nothing to report for it,
  // so the byte guard cannot call a line "no content change" that the reader calls a loss,
  // nor the reverse.
  //   - text after the closing brace → not understood, returned as is;
  //   - a segment that is not `key: value` → the same (a blank one — a trailing comma —
  //     is nothing);
  //   - an EMPTY field records nothing and is not kept — but only a field the model has.
  //     An empty field it does NOT have (`owner:`) stays in the canonical form like any
  //     other unknown field, so the line does not match its rewritten self;
  //   - a field written twice with one value (`reason: "x", reason: x`) is that field
  //     once; with two different values the line is returned as is.
  // A map with NO closing brace is not understood either, and is returned as is. The
  // reader does take its fields in (to the end of the line), so nothing in it is lost —
  // but the writer closes it, and an unterminated quote in it will have swallowed the
  // rest of the line, trailing comment included. That is a repair of a malformed line,
  // not a re-spelling: unmatched here, it reaches the last resort, which prints the line
  // as it was and as it is now. (Round 2 of #259 read such a map to end of line here too,
  // and the repair was reported as nothing at all.)
  const walk = flowSegments(s)
  if (!walk.closed || walk.after !== '') return s
  const fields = new Map()
  for (const seg of walk.segs) {
    if (seg.key == null) { if (seg.text === '') continue; return s }
    if (seg.value === '' && ENTRY_FIELD_NAMES.has(seg.key)) continue
    if (fields.has(seg.key) && fields.get(seg.key) !== seg.value) return s
    fields.set(seg.key, seg.value)
  }
  return `${head[1]}${head[2]}: {${[...fields].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([k, v]) => `${k}=${JSON.stringify(v)}`).join(',')}}`
}

/**
 * Account for every line that differs between two identity bodies.
 *
 * Lines are matched as a multiset, not by position, and always WITHIN their block (the
 * chain of less-indented keys above them), so an entry that moved inside `scales.type`
 * is a re-order while the same text appearing under another block is not a match at all.
 * In order, each line of the old body is claimed by a line of the new one that is:
 *
 *   1. byte-identical                       → unchanged
 *   2. the same canonical code + comment    → `requoted`
 *   3. the same canonical code, another comment, on an entry the WRITER recorded as
 *      review-count churn / a carried count → `churn` / `carried`. Matched on the
 *      entry's rule key (block + name), where the positional pass before #250 matched
 *      the bare name.
 *
 * and any claimed line that left its place relative to the others is `reordered` (or
 * `both`, when it was re-quoted too). `blank` is how many blank lines the old body had that
 * the new one does not (the writer never emits one).
 *
 * Whatever no rule claims is `unexplained` — one record per changed line (an old and a
 * new line under the same key are one change, not two).
 *
 * Exported for test/allow-force-roundtrip.test.mjs only: the block-scoping above cannot be
 * reached through `runStart` (a line that changes block is an entry change, which the
 * parsed diff reports before this is ever consulted), so it is pinned directly.
 */
export function explainBodyDifference(beforeLines, afterLines, { churnRules = new Set(), carriedRules = new Set(), noteRules = new Set() } = {}) {
  const describe = (lines) => {
    const stack = []
    const out = []
    lines.forEach((raw, index) => {
      if (raw.trim() === '') return
      const { code, comment } = splitLineComment(raw)
      const indent = raw.match(/^ */)[0].length
      const content = code.trim() !== ''
      let ctx
      if (content) {
        while (stack.length && stack[stack.length - 1].indent >= indent) stack.pop()
        ctx = stack.map((e) => e.key).join('/')
      } else {
        ctx = stack.filter((e) => e.indent < indent).map((e) => e.key).join('/')
      }
      const body = code.trim().replace(/^-\s*/, '')
      const key = content ? (body.includes(':') ? body.slice(0, body.indexOf(':')).trim() : body) : ''
      if (content) stack.push({ indent, key })
      out.push({ raw, index, ctx, key, content, canon: content ? canonicalLineCode(code) : '', comment: comment ?? null })
    })
    return out
  }
  const B = describe(beforeLines), A = describe(afterLines)
  const blank = Math.max(0, beforeLines.filter((l) => l.trim() === '').length - afterLines.filter((l) => l.trim() === '').length)
  // Claim lines of B for lines of A that share `keyOf`, first come first served.
  const claim = (bs, as, keyOf, onPair) => {
    const pool = new Map()
    for (const b of bs) { const k = keyOf(b); if (!pool.has(k)) pool.set(k, []); pool.get(k).push(b) }
    const restA = []
    const taken = new Set()
    for (const a of as) {
      const q = pool.get(keyOf(a))
      if (q && q.length) { const b = q.shift(); taken.add(b); onPair(b, a) } else restA.push(a)
    }
    return [bs.filter((b) => !taken.has(b)), restA]
  }
  const SEP = '\u0000'
  // Every claimed pair, with what explains it — `moved` is worked out for all of them at
  // the end, since a re-quoted line or a churn line can have moved as well.
  const pairs = []
  // 1. byte-identical lines.
  let [restB, restA] = claim(B, A, (l) => l.ctx + SEP + l.raw, (b, a) => pairs.push({ b, a, kind: 'same' }))
  // 2. same entry, same comment, other spelling.
  ;[restB, restA] = claim(restB, restA, (l) => l.ctx + SEP + l.canon + SEP + (l.comment == null ? 'none' : 'c:' + l.comment), (b, a) => pairs.push({ b, a, kind: 'requoted' }))
  // 3. same entry, the comment moved: explained only by the writer's own record.
  const unexplained = []
  ;[restB, restA] = claim(restB, restA, (l) => l.ctx + SEP + l.canon, (b, a) => {
    // Looked up by the entry's full RULE key (block + name — `scales.type.step-16`), the
    // key the writer recorded it under, never by the bare name: a comment that changed on
    // `scales.type.a` is not explained by the writer having re-derived a count on
    // `scales.radius.a`. Anything the writer did not record stays unexplained — the
    // final `else` is what stands between a comment that changed with no record of why
    // and "no content change". (Since #259 a hand comment on a block header,
    // `allowed: []`, `spacingScale: [...]` or a `- pattern:` item is carried, so those
    // lines match byte for byte in pass 1 and never reach here.)
    const rule = (a.ctx ? a.ctx.split('/').join('.') + '.' : '') + a.key
    if (churnRules.has(rule)) pairs.push({ b, a, kind: 'churn' })
    else if (carriedRules.has(rule)) pairs.push({ b, a, kind: 'carried' })
    // Issue #259 — a key line whose own generated note the writer recorded writing or
    // re-wording (`keyNoteUpdates`), with no hand text on either side.
    else if (noteRules.has(rule)) pairs.push({ b, a, kind: 'note' })
    else unexplained.push({ before: b, after: a })
  })
  // 4. nothing accounts for the rest. Same key in the same block = one changed line.
  ;[restB, restA] = claim(restB, restA, (l) => l.ctx + SEP + l.key, (b, a) => unexplained.push({ before: b, after: a }))
  for (const b of restB) unexplained.push({ before: b, after: null })
  for (const a of restA) unexplained.push({ before: null, after: a })
  // Which explained lines MOVED: those off the longest run that kept its relative order
  // (a longest increasing subsequence of old positions, read in new-file order).
  pairs.sort((x, y) => x.a.index - y.a.index)
  const tails = [], prev = new Array(pairs.length).fill(-1)
  pairs.forEach((p, i) => {
    let lo = 0, hi = tails.length
    while (lo < hi) { const mid = (lo + hi) >> 1; if (pairs[tails[mid]].b.index < p.b.index) lo = mid + 1; else hi = mid }
    if (lo > 0) prev[i] = tails[lo - 1]
    tails[lo] = i
  })
  const inOrder = new Set()
  for (let i = tails.length ? tails[tails.length - 1] : -1; i !== -1; i = prev[i]) inOrder.add(i)
  let reordered = 0, requoted = 0, both = 0, churn = 0, carried = 0, notes = 0
  pairs.forEach((p, i) => {
    const moved = !inOrder.has(i)
    if (p.kind === 'requoted') { if (moved) both++; else requoted++ } else if (moved) reordered++
    if (p.kind === 'churn') churn++
    if (p.kind === 'carried') carried++
    if (p.kind === 'note') notes++
  })
  return { reordered, requoted, both, blank, churn, carried, notes, unexplained }
}

/**
 * Issue #259 — one printed line per differing line that nothing accounts for: where it
 * was in the file on disk, what it said, and what the rewritten file has in its place.
 * The last resort behind every named category — reached only by a line the reader took
 * in, the diff saw no change in, and the re-format accounting could not match.
 */
export function formatUnexplained(lines, { all = false } = {}) {
  return capRows(lines, (u) => (u.before == null
    ? `      + line ${u.afterLine} of the rewritten file is new: ${jsonForDisplay(u.after)}`
    : `      line ${u.line} on disk: ${jsonForDisplay(u.before)} → ${u.after == null ? 'not in the rewritten file' : `now ${jsonForDisplay(u.after)}`}`), { all })
}

/** provenance for a rule key, as data — the same lookup `provLine` uses to render `from`/`at`/`reason`. */
export function provenanceOf(rule, seed, prior) {
  const st = seedStamp(rule, seed, null, prior) // #362: a glob's stamp on a new token included
  return { from: st.from, at: st.at ?? today(), reason: st.reason }
}

// ---------------------------------------------------------------------------
// Bookkeeping clauses — what a `--force` run rewrote that is NOT an entry change.
//
// Three things move bytes in identity.yaml without touching an entry: a review count
// re-derived (`# seen 2×` → `# seen 3×`), a line put back in writer order or re-spelled in
// the writer's form, and the header's "generated on" date. Until #253 they were only ever
// stated on the "identity unchanged (…)" line, i.e. only when NOTHING else changed. A run
// that also added or removed one entry printed the entry diff and nothing else, so ten
// lines that had gained a count, or a block that had been moved and re-sorted, were
// rewritten with no word about it. The wording lives here so both paths say the same
// thing in the same words.
// ---------------------------------------------------------------------------
const GENERATED_ON_STAMP = /^# \.dna\/identity\.yaml — generated by `dna start` on (\d{4}-\d{2}-\d{2})$/
/** Split identity text into its leading comment/blank region and the body below it. */
function splitIdentityHeader(text) {
  const lines = text.split('\n')
  let i = 0
  while (i < lines.length && (lines[i].trim() === '' || lines[i].trimStart().startsWith('#'))) i++
  return { header: lines.slice(0, i), lines: lines.slice(i), offset: i }
}
/** How the generated header moved: its wording, or only its date stamp. */
function headerChange(headerBefore, headerAfter) {
  const masked = (lines) => lines.map((l) => l.replace(GENERATED_ON_STAMP, 'GENERATED-ON')).join('\n')
  const stampOf = (lines) => lines.map((l) => l.match(GENERATED_ON_STAMP)?.[1]).find(Boolean) ?? null
  const wordingChanged = masked(headerBefore) !== masked(headerAfter)
  const from = stampOf(headerBefore), to = stampOf(headerAfter)
  // Issue #259 — both are stated when both happen. The date used to be reported only
  // when the wording had NOT changed, so the first `--force` after an upgrade that
  // re-words the header said "header text updated" and nothing about the stamp it had
  // also moved. A header with no stamp on either side has no date to report.
  return { wordingChanged, dateChanged: from !== to, from, to }
}
/** `N lines re-formatted (…), no content change`, or '' when nothing was. */
function reformattedClause(ex) {
  const n = ex.reordered + ex.requoted + ex.both + ex.blank
  if (!n) return ''
  const kinds = [
    ex.reordered ? `${ex.reordered} re-ordered` : '',
    ex.requoted ? `${ex.requoted} re-quoted or re-spaced` : '',
    ex.both ? `${ex.both} re-ordered and re-quoted` : '',
    ex.blank ? `${ex.blank} blank line${ex.blank === 1 ? '' : 's'} removed` : '',
  ].filter(Boolean).join(', ')
  return `${n} line${n === 1 ? '' : 's'} re-formatted (${kinds}), no content change`
}
/** The clauses, in the one order both paths print them. */
// Issue #359 — a line whose generated note changed only because its REVIEW state moved (the
// one review rule, or a decision) is no count re-derived: of the churn lines, those the writer
// recorded in `reviewNoteChanges` are said as what they are, and named below the diff.
const reviewChurn = (draft, churnLines) => {
  const churn = new Set((draft.generatedNoteChurn ?? []).map((c) => c.rule))
  return Math.min(churnLines, (draft.reviewNoteChanges ?? []).filter((c) => churn.has(c.rule)).length)
}
function bookkeepingClauses({ header, reformatted, churnLines, carriedLines, noteLines = 0, eolNormalised = 0, reviewLines = 0 }) {
  const parts = []
  churnLines -= reviewLines
  if (header.wordingChanged) parts.push('header text updated to the current dna wording')
  if (header.dateChanged) parts.push(`header "generated on" date moved from ${header.from ?? 'none'} to ${header.to ?? 'none'}`)
  // #276 — a file that mixed CRLF and LF is written back as LF: said, never silent
  if (eolNormalised) parts.push(eolClause(eolNormalised))
  if (reformatted) parts.push(reformatted)
  if (churnLines) parts.push(`${churnLines} review count${churnLines === 1 ? '' : 's'} re-derived`)
  if (reviewLines) parts.push(`${reviewLines} REVIEW note${reviewLines === 1 ? '' : 's'} changed (named below)`)
  if (carriedLines) parts.push(`${carriedLines} review count${carriedLines === 1 ? '' : 's'} marked as carried forward from the prior scan`)
  if (noteLines) parts.push(`${noteLines} block note${noteLines === 1 ? '' : 's'} written in the current dna wording`)
  return parts
}
/**
 * Issue #253 — the same accounting for a run whose entry diff is NOT empty. Positions mean
 * nothing here (an added or removed entry shifts every line below it), so the lines are
 * matched as a multiset within their block by `explainBodyDifference`, the matcher #250
 * built for exactly this, with the writer's own churn/carried records.
 *
 * What that matcher positively explains is reported in the clauses the unchanged path
 * uses. What it leaves unexplained is, on this path, MOSTLY the entry diff itself (an
 * added, removed, re-valued or re-annotated line) — but not necessarily all of it: text
 * glued after an entry's closing brace (`}# note`, not a comment in this grammar) is
 * dropped by the writer on a line the parsed diff sees no change in, and the dropped-note
 * warning that catches it only runs when no entry changed. So when `diff` is given, the
 * unexplained lines are sorted into "belongs to something the diff names" and "does not",
 * and the second group is COUNTED in a final clause, so this line can never read as a
 * complete accounting when it is not one. It says how many and to compare the file; it
 * does not guess a cause.
 *
 * Issue #259 — that count had two documented misses, and showed no text. Both misses are
 * closed at their source rather than here: a hand comment on a block's key line is now
 * carried (`keyNote`), and text the reader does not take in — the `}# note` above, on any
 * entry, named by the diff or not — is reported by the reader itself and listed by the
 * diff with its line and text (`dropped`). A line that list names is not counted again.
 * What is still left over is NAMED as well: the clause array carries an `unexplained`
 * property (`[{ line, before, after }]`, line numbers in the file on disk) that
 * `runStart` prints under the clause.
 *
 * A line belongs to the diff when its rule key (block + name, as the parser keys it):
 *   - is an entry the diff reports on any axis, or in its `!`/`~`/`-` trailer lines;
 *   - is an ancestor of one (a block's own key line, which appears, disappears or is
 *     re-spelled with its entries — `families.allowed: []` ↔ the block form);
 *   - is the bare `scales.spacingScale` array and the spacing axis changed;
 *   - sits in `history` and the history axis changed (those lines have no key of their
 *     own to match on).
 * Comment-only lines are not counted: a standalone comment that was not carried forward
 * is named by the diff itself (#217). A line the diff names is never counted here; if it
 * ALSO lost glued text, that text is in the diff's `dropped` list (#259).
 *
 * Returns the clauses, possibly none. Exported for the regression test only.
 */
export function diffPathBookkeeping(priorText, newText, { generatedNoteChurn = [], carriedCountMarks = [], keyNoteUpdates = [], eolNormalised = 0, reviewNoteChanges = [] } = {}, diff = null) {
  if (priorText === newText) return eolNormalised ? [eolClause(eolNormalised)] : []
  const b = splitIdentityHeader(priorText), a = splitIdentityHeader(newText)
  // Issue #411 — a line whose review state the diff names is that entry's change, not a count
  // re-derived: it leaves the churn set and is accounted for as the diff's own line.
  const reviewNamed = new Set(Object.values(diff?.axes ?? {}).flatMap((d) => (d.annotationChanged ?? []).filter((c) => c.kind === 'review').map((c) => c.rule)))
  const ex = explainBodyDifference(b.lines, a.lines, {
    churnRules: new Set(generatedNoteChurn.map((c) => c.rule).filter((r) => !reviewNamed.has(r))),
    carriedRules: new Set(carriedCountMarks.map((c) => c.rule)),
    noteRules: new Set(keyNoteUpdates.map((c) => c.rule)),
  })
  // The header is compared over the lines dna itself wrote. A human's comment line above
  // the first section that this run did not carry forward is an entry-diff item (named
  // there, with its text) — it is not the tool's header changing, and must not be
  // reported as "header text updated".
  const own = (lines) => lines.filter(isGeneratedHeaderLine)
  const parts = bookkeepingClauses({ header: headerChange(own(b.header), own(a.header)), reformatted: reformattedClause(ex), churnLines: ex.churn, carriedLines: ex.carried, noteLines: ex.notes, eolNormalised, reviewLines: reviewChurn({ generatedNoteChurn, reviewNoteChanges }, ex.churn) })
  if (diff) {
    const before = axisMaps(parseIdentityText(priorText)), after = axisMaps(parseIdentityText(newText))
    const named = new Set()
    const changedAxes = new Set()
    for (const [axis, d] of Object.entries(diff.axes || {})) {
      for (const list of [d.added, d.removed, d.valueChanged, d.valueReformatted, d.provenanceChanged, d.annotationChanged]) {
        for (const item of list || []) {
          changedAxes.add(axis)
          const rule = item.rule ?? after[axis]?.[item.name]?.rule ?? before[axis]?.[item.name]?.rule
          if (rule) named.add(rule)
        }
      }
    }
    for (const h of [...(diff.reasonConflicts || []), ...(diff.offAxisAnnotationChanged || []), ...(diff.handNotesDropped || []), ...(diff.duplicateKeysRepaired || []), ...(diff.duplicateKeysRemaining || [])]) if (h.rule) named.add(h.rule)
    for (const h of diff.blockCommentsDropped || []) if (h.block) named.add(h.block)
    const namedList = [...named]
    const ruleOf = (l) => (l.ctx ? l.ctx.split('/').join('.') + '.' : '') + l.key
    const byDiff = (l) => {
      if (!l || !l.content) return false
      const rule = ruleOf(l)
      if (named.has(rule) || namedList.some((n) => n.startsWith(rule + '.'))) return true
      if (rule === 'scales.spacingScale' && changedAxes.has('spacing')) return true
      if ((l.ctx === 'history' || rule === 'history') && changedAxes.has('history')) return true
      return false
    }
    // Only a line that was IN the file on disk can have lost something. A line that merely
    // appears (the writer's fixed skeleton filling in an older or hand-started file —
    // `forbidden:`, an empty `type:`, a block's key line) has no "before" and is not counted.
    // Nor is a line whose code is untouched and which had no comment before: it only GAINED
    // one (a hand-written block key line receiving the writer's own block note).
    const onlyGainedComment = (u) => u.after && u.before.comment == null && u.before.canon === u.after.canon
    // Issue #259 — a line the diff's own "not carried forward" list names (by its line
    // number on disk) is accounted for there, with its text, and is not counted again.
    const droppedLines = new Set((diff.dropped || []).map((d) => d.line))
    const diskLine = (l) => b.offset + l.index + 1
    // Issue #276 — a flow map with no closing brace is REPAIRED by the rewrite (closed, and
    // whatever an unterminated quote swallowed is gone). That is never what an entry diff
    // names: a comment re-composed on the same line put the entry in the diff, and the
    // repair was then passed off as part of it. Such a line is always printed here.
    const unclosed = (l) => flowSegments(splitLineComment(l.raw).code)?.closed === false
    const others = ex.unexplained.filter((u) => u.before?.content && !onlyGainedComment(u) && (unclosed(u.before) || (!droppedLines.has(diskLine(u.before)) && !byDiff(u.before) && !byDiff(u.after))))
    const other = others.length
    if (other) parts.push(`${other} other line${other === 1 ? ' differs' : 's differ'} that neither the entry diff above nor this accounting explains — compare the file diff before committing`)
    // ...and those are NAMED, not only counted: `runStart` prints one line each under
    // the clause. Kept off the clause array itself so the clauses stay one sentence.
    Object.defineProperty(parts, 'unexplained', { value: others.map((u) => ({ line: diskLine(u.before), before: u.before.raw, after: u.after ? u.after.raw : null })), enumerable: false })
  }
  return parts
}

/** #331 — `dna start` looked for a component folder for `inventory.dirs` (by name only:
 *  `component`/`components`) and found none. Exported for tests. */
export function inventoryDirsNotFoundLine({ searched, configFile }) {
  return `  inventory.dirs not set — no folder named components/ found under ${searched.join(', ')}. Set "inventory": { "dirs": [...] } in ${configFile} to enable \`dna inventory\` / \`dna similar\`.`
}

/** `dna start` for `root`. Issue #330 — with the typescript looked up for that root. */
export async function runStart(opts = {}) {
  return withParseCache(() => withProjectTypescript(opts.root ?? process.cwd(), () => withReadGuard(opts.root ?? process.cwd(), () => startIn(opts))), { readsOnce: true }) // #542: one read of each file
}

// Issue #329 / ADR-0002 — every file `dna start` would change outside `.dna/`, as a
// proposal (core/consent.mjs): the starter config or the `inventory.dirs` backfill, the
// agent-instruction block, the `.gitignore` entries. Built from the same functions that
// used to write them, so `--yes` writes exactly what was written before (the backfill now
// keeps the file's own formatting — core/config-edit.mjs).
function setupProposals(ROOT, draft, opts) {
  // #653 — every file written here is contained in the repository (core/consent.mjs `writeRefusal`);
  // the config the user named with --config is theirs when it lies outside the repository as written
  // #683 — `dna init` makes the agent block its own step (`dna agent-block`): `skipProposals` names the kinds left out here
  const skip = new Set(opts.skipProposals ?? [])
  return setupProposalsOf(ROOT, draft, opts).filter((p) => !skip.has(p.kind)).map((p) => ({ ...p, root: ROOT, userPath: p.kind === 'inventory-dirs' && opts.configPath !== undefined }))
}
function setupProposalsOf(ROOT, draft, { configPath, identityWritten }) {
  const proposals = []
  const again = (extra) => `dna start ${extra}${configPath ? ` --config=${configPath}` : ''}`
  // Existing-config inventory.dirs backfill (issue #76) — independent of the identity
  // no-op/draft branches, since it patches a gap in a config file that already exists,
  // not the identity file itself. Only the `inventory` key is added.
  const b = draft.inventoryBackfill
  if (b) {
    const file = path.relative(ROOT, b.configFilePath)
    const dirsText = `[${b.updatedConfig.inventory.dirs.map((d) => JSON.stringify(d)).join(', ')}]`
    const member = `"inventory": { "dirs": ${dirsText} }`
    const hasInventory = Object.prototype.hasOwnProperty.call(parseJsonText(b.rawText), 'inventory')
    proposals.push({
      kind: 'inventory-dirs', file, abs: b.configFilePath, before: b.rawText, after: b.updatedText,
      summary: `add ${hasInventory ? `"dirs": ${dirsText} to its "inventory" object` : member}, so \`dna inventory\` / \`dna similar\` have something to check`,
      question: `Add inventory.dirs to ${file}?`,
      apply: `${again('--yes')} (on a project that already has an identity, this changes only ${file}), or add the lines above by hand`,
      // (only when the key cannot be added as text: `"inventory"` is already there without `dirs`)
      snippet: hasInventory ? [`"dirs": ${dirsText}   (inside the existing "inventory" object)`] : [member],
      written: `  inventory.dirs backfilled — ${file} (inventory.dirs: [${b.updatedConfig.inventory.dirs.join(', ')}]). \`dna inventory\`/\`dna similar\` now have something to check.`,
      upToDate: null,
    })
  }
  // (#329: proposed on every run while there is no config file, the no-op path included)
  if (draft.starterConfig) {
    const inv = draft.starterConfig.inventory?.dirs
    const dtcgSources = (draft.starterConfig.tokenSources || []).filter((f) => DTCG_FILE_RE.test(f)) // #328
    // #407 — on a run that wrote the identity, each mode pair was already said, in full, on its
    // `ℹ token modes` line (`logTokenAxes`); here only how many, and that line is above. Said in
    // full as before wherever that line is not printed (the no-op branch), or does not say the
    // same pairs.
    const starterModes = draft.starterTokenModes ?? []
    const modePairsSaid = identityWritten && starterModes.length > 0 && (draft.dtcg?.modes ?? []).length === starterModes.length
    const modeClause = modePairsSaid
      ? `; token modes: ${starterModes.length} pair${starterModes.length === 1 ? '' : 's'}, see above`
      : starterModes.map((m) => `; token modes: ${m.base} and ${m.other} declare the same tokens with different values — ${m.base} is the base (listed first), to use ${m.other} instead list it first in tokenSources`).join('')
    const abs = draft.starterConfigPath
    const file = path.relative(ROOT, abs)
    proposals.push({
      kind: 'starter-config', file, abs, before: fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : null, after: JSON.stringify(draft.starterConfig, null, 2) + '\n',
      // (#329: without it `dna check` reads dna's built-in defaults instead of the folders and
      // token files found here — said, not left implied. `dna start` finds them again on
      // every run while there is no config file, so the apply command below is true.)
      summary: `a starter config naming what the identity is read from (includePaths: [${draft.starterConfig.includePaths.join(', ')}], tokenSources: [${(draft.starterConfig.tokenSources || []).join(', ')}]) — without it, \`dna check\` reads dna's built-in defaults instead`,
      question: `Create ${file}?`,
      apply: `dna start --yes (with an identity already in .dna/, this writes only ${file}), or create ${file} with the lines above`,
      written: `  starter config written — ${file} (includePaths: [${draft.starterConfig.includePaths.join(', ')}]${inv?.length ? `, inventory.dirs: [${inv.join(', ')}]` : ''}${dtcgSources.length ? `, DTCG token files in tokenSources: [${dtcgSources.join(', ')}]` : ''}${modeClause}). \`dna check\`${inv?.length ? ', `dna inventory`, `dna similar`' : ''} now ha${inv?.length ? 've' : 's'} something to check.`,
      upToDate: `  starter config already up to date — ${file} (not written)`,
    })
  }
  if (!identityWritten) return proposals
  // Agent-instruction block (issue #61) — into the consumer project's own
  // CLAUDE.md/AGENTS.md, delimiter-scoped so `--force` updates it in place rather than
  // duplicating it. See agent-instructions.mjs for the full rationale.
  const a = planAgentInstructions(ROOT, fs, path)
  proposals.push({
    kind: 'agent-block', ...a,
    summary: a.hadBlock
      ? 'refresh the dna agent-instruction block (only the lines between its markers change)'
      : `${a.before == null ? 'the' : 'append the'} dna agent-instruction block, which asks a coding agent here to call dna_inventory/dna_similar/dna_check`,
    question: a.hadBlock ? `Update the dna agent-instruction block in ${a.file}?` : a.before == null ? `Create ${a.file} with the dna agent-instruction block?` : `Add the dna agent-instruction block to ${a.file}?`,
    apply: 'dna agent-block',
    written: `  agent instructions written — ${a.file} (dna_inventory/dna_similar/dna_check via \`dna mcp\`, if configured)`,
    upToDate: `  agent instructions already up to date — ${a.file} (the dna block is unchanged; not written)`,
  })
  // .gitignore for the two local-only ledger files (issue #93; `.dna/log.jsonl` and
  // `.dna/state.json` unless the config moves them, #354). See gitignore.mjs for why this
  // doesn't ignore the whole `.dna/` directory: identity.yaml and decisions.jsonl are meant
  // to be committed.
  let ledgerCfg = {}
  try { ledgerCfg = loadConfig(ROOT, configPath) ?? {} } catch { /* the identity run above read the same config */ }
  const g = planGitignoreEntries(ROOT, fs, path, ledgerCfg)
  const have = new Set((g.before ?? '').split('\n').map((l) => l.trim()))
  const missing = g.entries.filter((e) => !have.has(e))
  const named = g.entries.join(' and ')
  // a ledger file outside the project cannot be a line of this `.gitignore`: named, not proposed
  const outsideNote = g.outside.length ? ` — ${g.outside.join(' and ')} ${g.outside.length === 1 ? 'is' : 'are'} outside the project, so ${g.outside.length === 1 ? 'it is' : 'they are'} not proposed for this .gitignore` : ''
  if (!g.entries.length) {
    proposals.push({
      kind: 'gitignore', file: g.file, abs: g.abs, before: g.before ?? '', after: g.before ?? '',
      upToDate: `  .gitignore not changed — ${g.file} (the ledger files ${g.outside.join(' and ')} ${g.outside.length === 1 ? 'is' : 'are'} outside the project, so nothing is proposed for it)`,
    })
    return proposals
  }
  proposals.push({
    kind: 'gitignore', ...g,
    summary: `ignore ${missing.join(' and ')} (local-only; identity.yaml and decisions.jsonl are meant to be committed)${outsideNote}`,
    question: g.before == null ? `Create ${g.file} ignoring ${missing.join(' and ')}?` : `Add ${missing.join(' and ')} to ${g.file}?`,
    apply: g.before == null ? `create ${g.file} with the lines above` : `add the lines above to ${g.file}`,
    written: `  .gitignore updated — ${g.file} (${g.entries.join(', ')} ignored; identity.yaml and decisions.jsonl are meant to be committed)${outsideNote}`,
    upToDate: `  .gitignore already up to date — ${g.file} (${named} already ignored; not written)${outsideNote}`,
  })
  return proposals
}

/**
 * #687 — `dna init` over an identity that exists: the changes outside .dna/ that `dna start` makes
 * for it — the starter config while there is no config file, the inventory.dirs backfill, and the
 * .gitignore lines for the ledger files (which `dna start` proposes only on a run that writes the
 * identity) — settled as `dna start` settles them: asked in a terminal (`ask`), made with `yes`,
 * otherwise printed with the command that applies each. The identity is never read for a new
 * draft, never written. → `{ setup: [{ file, change, outcome }] }`, or `{ status: 'error', message }`.
 */
export async function settleExistingIdentitySetup({ root = process.cwd(), configPath, yes = false, ask = null } = {}) {
  return withParseCache(() => withProjectTypescript(root, () => withReadGuard(root, async () => {
    const draft = await computeIdentity({ root, configPath })
    if (draft.status === 'error') return { status: 'error', message: draft.message }
    if (draft.status !== 'no-op') return { setup: [] }
    return { setup: await settleSetup(setupProposals(root, draft, { configPath, identityWritten: true, skipProposals: ['agent-block'] }), { yes, ask }) }
  })), { readsOnce: true })
}

/** #687 — is any file `dna check` reads in scope (includePaths, a resolver for it)? null when the config cannot be read (its own error says why). */
export function anyFileInScope(root, configPath) {
  let cfg
  try { cfg = loadConfig(root, configPath) } catch { return null }
  if (!cfg) return null
  try { for (const f of scanFiles(root, cfg)) if (resolverFor(f, cfg)) return true } catch { return null }
  return false
}

/**
 * #5: the last lines of a `dna start` / `dna init` that could not ask (no terminal, no `--yes`) and
 * so left the project with no config, where the built-in includePaths match no file: `dna check`
 * would exit 2. They name the folders found and end with the one command that writes the config.
 * `setup`: how the proposals were settled. Nothing is written. → `[]` in every other case.
 */
export function nothingInScopeLines({ root, configPath, setup, command }) {
  if (!setup?.some((s) => s.change === 'starter-config' && s.outcome === 'proposed') || anyFileInScope(root, configPath) !== false) return []
  const found = discoverStarterSources(root, [])
  if (!found) return []
  const list = (dirs) => `[${dirs.map((d) => shownName(JSON.stringify(d))).join(', ')}]`
  return [
    '',
    `⚠ \`dna check\` has no file to check yet: there is no ds-lint.config.json, and the built-in "includePaths" ${list(DEFAULT_CONFIG.includePaths)} match nothing here.`,
    `  Found in this project: "includePaths": ${list(found.dirs)}`,
    '  To write ds-lint.config.json with them, run:',
    '',
    `  ${command}${execConfigEnabled() ? '' : ' --no-exec-config'}`,
  ]
}

/** #498 — a file `dna start` was told to write and would not (a link leading outside the project) makes the run exit 1; what it did write stays written. */
const setupRefused = (setup) => setup.some((r) => r.outcome === 'refused')

/** Issue #329 — settle `proposals` (asking, if `ask`) and print one line per outcome. */
async function settleSetup(proposals, { yes, ask }) {
  if (!proposals.length) return []
  if (ask && !yes && proposals.some((p) => p.after != null && p.before !== p.after)) console.log('  dna start would also change these files outside .dna/ (each defaults to no):')
  const results = await settleProposals(proposals, { yes, ask })
  for (const r of results) {
    if (r.outcome === 'written') console.log(r.written)
    else if (r.outcome === 'up-to-date' && r.upToDate) console.log(r.upToDate)
    else if (r.outcome === 'refused') console.log(`  ✗ not written — ${r.refused}`) // #498
    else if (r.outcome === 'declined' && r.changed) console.log(`  not changed — ${r.file} (it changed on disk after dna read it, so the change shown no longer applies to it; nothing written): ${r.summary}. To apply it to the file as it is now: ${r.apply}`)
    else if (r.outcome === 'declined') console.log(`  not changed — ${r.file} (${r.eof ? 'input closed' : 'you answered no'}): ${r.summary}. To apply it later: ${r.apply}`)
  }
  for (const line of proposedReport(results)) console.log(line)
  return results.map((r) => ({ file: r.file, change: r.kind, outcome: r.outcome }))
}

async function startIn({ root = process.cwd(), force = false, configPath, all = false, yes = false, ask = null, skipProposals = [], inInit = false } = {}) {
  const ROOT = root
  // #5: printed last, after every other line (`dna init` prints its own, after its summary)
  const logNothingInScope = (setup) => { if (!inInit) for (const l of nothingInScopeLines({ root: ROOT, configPath, setup, command: 'dna start --yes' })) console.log(l) }
  const draft = await computeIdentity({ root: ROOT, force, configPath })
  // #331 — the same backfill looked and found no component folder: one line, not silence.
  // (A starter config's own line is printed with the starter-config line below.)
  if (draft.inventoryDirsNotFound && !draft.starterConfig) console.log(inventoryDirsNotFoundLine(draft.inventoryDirsNotFound))

  // Skip report (issue #107) — printed whenever anything was skipped, regardless of
  // which branch (no-op or draft) fires below, same "never let a partial scan look
  // complete" rule #105 applied to `dna check`'s coverage report.
  const logSkips = () => {
    if (!draft.skipped) return
    // Issue #330 — the JS/TS files typescript could not read, said once with the reason
    // (which names the fix) and then each by name, so 87 files are not 87 copies of it.
    const unread = draft.skipped.files.filter((s) => s.reason === 'resolver-unavailable')
    if (unread.length) console.log(`  ⚠ ${unread.length} JS/TS file${unread.length === 1 ? '' : 's'} not read (${unread[0].detail}) — nothing used in ${unread.length === 1 ? 'it' : 'them'} is in this identity:`)
    // #298 — a long list of ignored sites is cut to its first few unless `--all` (`ignoredDetail`)
    // #328 — a design token dna did not record is printed in a group per reason (and, for a size
    // on no axis, per suggested `tokenAxes` entry, which is printed once): a large export has
    // hundreds. A group of one is the line it always was; a longer one is its count, then the
    // first `DIFF_LIST_CAP` tokens and how many more — `--all` prints every one. Every token is
    // counted on the summary line either way.
    const groupOf = (s) => (Object.hasOwn(DTCG_SKIP_UNITS, s.reason) ? `${s.reason}\n${s.group ?? ''}` : null)
    const groups = new Map()
    for (const s of draft.skipped.files) { const g = groupOf(s); if (g != null) groups.set(g, [...(groups.get(g) ?? []), s]) }
    const printed = new Set()
    for (const s of draft.skipped.files) {
      const g = groupOf(s)
      if (g == null || groups.get(g).length === 1) { console.log(s.reason === 'resolver-unavailable' ? `  ⚠ ${s.reason}: ${s.file}` : `  ⚠ ${s.reason}: ${s.detail?.endsWith?.(' — not read') ? shownName(s.file) : s.file} — ${all ? s.detail : s[CAPPED_DETAIL] ?? s.detail}`); continue } // #613: a file the guard did not read is named escaped
      if (printed.has(g)) continue
      printed.add(g)
      const list = groups.get(g)
      console.log(`  ⚠ ${s.reason}: ${list.length} tokens${s.group ? ` — to place them, ${s.group}` : ''}:`)
      for (const x of all ? list : list.slice(0, DIFF_LIST_CAP)) console.log(`      ${x.file} — ${x.group ? x.brief : x.detail}`)
      if (!all && list.length > DIFF_LIST_CAP) console.log(`      … and ${list.length - DIFF_LIST_CAP} more (${FULL_LIST_HINT}; ${FULL_LIST_MCP('skipped')})`)
    }
  }

  // Issue #218 — built-in Tailwind size utilities, named rather than filtered. The px is
  // Tailwind's published default for that class name, not a measurement of this project
  // (a project that overrode `theme.fontSize` renders something else, and dna does not
  // read their Tailwind config), so it is never written into `scales.fontSizeObserved` as
  // a project-observed value — and never silently discarded either. Printed on every
  // branch, the same "a partial picture must never look complete" rule as `logSkips`.
  const logBuiltinFontSizes = () => {
    for (const b of draft.builtinFontSizes || []) {
      const where = b.classes.length ? b.classes.join(', ') : `text-* (${b.px}px)`
      console.log(`  ⚠ built-in Tailwind size utility: ${where} — seen ${b.count}×; ${b.px}px is Tailwind's default for that class, not a value this project declared, so it is ${b.alsoObserved ? 'not counted toward' : 'not recorded in'} scales.fontSizeObserved${b.alsoObserved ? ` (the ${b.px}px entry there comes from real arbitrary/plain-numeric usage)` : ''}. ${draft.usage ? '`dna check` (learned engine) judges it as the value it is: legal when your system declares the size or it is a convention, else a near miss or an unusual value.' : '`builtin-type-size` governs it once a type scale exists.'}`)
    }
  }

  // Issue #250 — a declared name the identity does not list because an adopted entry holds
  // it. Named with both values, every run, the same way the built-in size utilities are:
  // the adopted entry keeps the name by design (#139), and the human is the only one who
  // can say whether the two are the same token or two things sharing a name.
  const logDeclaredShadowed = () => {
    for (const d of draft.declaredShadowed || []) {
      const unit = d.axis === 'type' ? 'px' : ''
      // (#322: the adopted entry's provenance and value are identity text, escaped for reading;
      // the name is one source declares, and the declared value is source text: as written)
      if (d.sameValue) {
        console.log(`  ⚠ declared name shadowed by an adopted entry: ${d.rule} — declared in source as ${d.declaredValue}${unit} and held by an adopted entry (from: ${escapeInvisible(d.adoptedFrom)}) with the same value — written once, as the adopted entry; it is not listed as declared. The adopted entry keeps the name across \`--force\`; delete or rename it in .dna/identity.yaml if the declared one should be listed.`)
        continue
      }
      // Issue #362 — where the value read is declared, and, when the adopted value is another
      // declaration of the same property (the `:root` one while `.dark` is read), that one by
      // name: "the declared value is NOT in the identity" was false there.
      const read = d.declaredAt ? ` (the value read: ${d.declaredAt.context}, ${d.declaredAt.file}:${d.declaredAt.line})` : ''
      const held = d.adoptedMatches
        ? `— the value declared in ${d.adoptedMatches.context} (${d.adoptedMatches.file}:${d.adoptedMatches.line}), not the one read; the value read is not in the identity`
        : '— the declared value is NOT in the identity'
      console.log(`  ⚠ declared name shadowed by an adopted entry: ${d.rule} — declared in source as ${d.declaredValue}${unit}${read}, but the identity's "${d.name}" is an adopted entry (from: ${escapeInvisible(d.adoptedFrom)}) holding ${escapeInvisible(d.adoptedValue)}${unit} ${held}. The adopted entry keeps its name and value across \`--force\`${d.declaredAt ? ' (`dna check` and `dna doctor` warn while the two differ)' : ''}; set its \`from:\` to \`code\` in .dna/identity.yaml to record the declared value, or delete or rename it if the declared one should be listed beside it.`)
    }
  }

  // Issue #262 — custom properties declared with more than one value, as one block: a
  // header, then a row per property with the value that is read and every other value,
  // each with its selector/at-rule context and file:line. One `⚠` for the block rather
  // than one per row — a themed project redefines most of its palette under one selector,
  // and that is ordinary source, not thirty separate problems.
  const logRedefinedTokens = () => {
    const list = draft.redefinedTokens || []
    if (!list.length) return
    const at = (d) => `${d.context} (${d.file}:${d.line})`
    // Issue #288 — with `tokenScopes.prefer` in use the header states that rule instead,
    // and each row says which rule chose its value. Without the key: the text below, as ever.
    // Issue #358 — when the dark-mode rule changed a choice, the header states it with the
    // variant and where it is declared, and each row it changed names the value passed over.
    const dm = draft.darkModeVariant
    const last = dm?.applied ? `the last one declared outside the dark-mode variant ${dm.variant}` : 'the LAST one declared'
    const rule = draft.tokenScopes?.prefer.length
      ? `dna reads the one declared in a tokenScopes.prefer scope (${draft.tokenScopes.prefer.map((e) => JSON.stringify(e)).join(', ')}${draft.tokenScopes.prefer.length > 1 ? ' — a later entry overrides an earlier one, and within a scope' : ' — within the scope'} the last declared is read), and ${last} where no preferred scope declares the property`
      : `dna reads ${last}`
    const why = (t) => {
      const dark = t.reason === OUTSIDE_DARK_MODE ? darkModeReason(t.passed) : ''
      if (!draft.tokenScopes?.prefer.length) return dark ? ` (${dark})` : ''
      if (t.reason === TOKEN_SCOPES_PREFER) return ` (${TOKEN_SCOPES_PREFER})`
      return dark ? ` (last declared outside the dark-mode variant: in no tokenScopes.prefer scope; ${dark})` : ' (last declared: in no tokenScopes.prefer scope)'
    }
    console.log(`  ⚠ ${list.length} custom propert${list.length === 1 ? 'y is' : 'ies are'} declared with more than one value — ${rule}; the other value${list.length === 1 && list[0].others.length === 1 ? ' is' : 's are'} in no identity entry:`)
    // Issue #358 — a `darkMode` dna could not read: said once, before the rows it may concern
    if (dm?.notRead) console.log(`      ${darkModeNotReadLine(dm)}`)
    // Issue #263 — capped like the identity diff's lists (`DIFF_LIST_CAP` rows, then how
    // many more): a themed project redefines most of its palette, and 22 rows of ordinary
    // source pushed everything else off the screen. The header still states the full
    // count, and every row is in `redefinedTokens` (this run's result and the
    // `dna_start_preview` draft) — the cap shortens the printout, not the record.
    for (const t of all ? list : list.slice(0, DIFF_LIST_CAP)) {
      const others = t.others.map((o) => `${JSON.stringify(o.value)} in ${o.definitions.map(at).join(', ')}`).join('; ')
      console.log(`      --${t.name}: reads ${JSON.stringify(t.value)} in ${at(t)}${why(t)} — ${t.others.length} other value${t.others.length === 1 ? '' : 's'}: ${others}`)
    }
    if (!all && list.length > DIFF_LIST_CAP) console.log(`      … and ${list.length - DIFF_LIST_CAP} more (${FULL_LIST_HINT}; ${FULL_LIST_MCP('redefinedTokens')})`)
    // Issue #349 — with no `tokenScopes` key, the config that reads the other value
    // (`structured.tokenScopesHint.lines`; with `--all`, every name in full)
    const hint = draft.tokenScopesHint
    if (hint) for (const l of all ? tokenScopesHintLines(hint, { ...hintWhere(configPath), cap: Infinity }) : hint.lines) console.log(`      ${l}`)
  }

  // Issue #288 — what the `tokenScopes` config key did that a reader would otherwise have
  // to guess: each part of it that does nothing, each `prefer` entry no declaration sits
  // in, and the properties no preferred scope declares (still read, as last declared —
  // capped like the block above, the full list in `tokenScopes.outsidePreferred`).
  // Prints nothing when the key is not set.
  const logTokenScopes = () => {
    const ts = draft.tokenScopes
    if (!ts) return
    for (const p of ts.problems) console.log(`  ⚠ tokenScopes: ${p}`)
    for (const e of ts.unmatched) console.log(`  ⚠ tokenScopes: "tokenScopes.prefer" entry ${JSON.stringify(e)} matches no custom-property declaration in the token sources — it does nothing (an entry is a context as the lines here print it; \`dna doctor\` lists this too)`)
    // #358 — the properties the dark-mode rule decided get a line of their own, so the
    // properties read as plainly last declared (a `.dark`-only one among them) are never
    // described as read outside the dark-mode variant. Without the rule: one line, as before.
    const out = ts.outsidePreferred
    const byRule = out.filter((o) => o.reason === OUTSIDE_DARK_MODE)
    const plain = out.filter((o) => o.reason !== OUTSIDE_DARK_MODE)
    const listed = (list) => `${(all ? list : list.slice(0, DIFF_LIST_CAP)).map((o) => `--${o.name} in ${o.context} (${o.file}:${o.line})`).join(', ')}${!all && list.length > DIFF_LIST_CAP ? `, … and ${list.length - DIFF_LIST_CAP} more (${FULL_LIST_HINT}; ${FULL_LIST_MCP('tokenScopes.outsidePreferred')})` : ''}`
    const props = (n) => `${n} custom propert${n === 1 ? 'y is' : 'ies are'} declared in no tokenScopes.prefer scope and ${n === 1 ? 'is' : 'are'}`
    if (plain.length) console.log(`  ⚠ tokenScopes: ${props(plain.length)} read as last declared: ${listed(plain)}`)
    if (byRule.length) console.log(`  ⚠ tokenScopes: ${props(byRule.length)} read as the last declared outside the dark-mode variant ${draft.darkModeVariant.variant}: ${listed(byRule)}`)
  }

  // Issue #328 — the `tokenAxes` config key: each part of it that does nothing, and each
  // entry that matches no DTCG size token. Prints nothing when the key is not set.
  const logTokenAxes = () => {
    // a token declared again under the same name with the same value: one entry, said here
    for (const m of draft.dtcg?.modes ?? []) console.log(`  ℹ token modes: ${tokenModeLine(m)}`)
    const list = draft.dtcg?.alsoDeclared ?? []
    if (list.length) {
      console.log(`  ℹ ${list.length} token name(s) declared by more than one source — one entry each, never two:`)
      for (const a of all ? list : list.slice(0, DIFF_LIST_CAP)) console.log(`      ${alsoDeclaredLine(a)}`)
      if (!all && list.length > DIFF_LIST_CAP) console.log(`      … and ${list.length - DIFF_LIST_CAP} more (${FULL_LIST_HINT}; ${FULL_LIST_MCP('dtcg.alsoDeclared')})`)
    }
    const ta = draft.dtcg?.tokenAxes
    if (!ta) return
    for (const p of ta.problems) console.log(`  ⚠ tokenAxes: ${p}`)
    for (const e of ta.unmatched) console.log(`  ⚠ tokenAxes: entry ${JSON.stringify(e)} matches no colour, dimension or number token in the DTCG token sources — it does nothing (a path is a glob over the dotted token path: * inside one segment, ** across segments)`)
  }

  // Issue #277 — "tailwind.config.js theme.spacing", for the two lines below. Issue #324
  // (item 4) — only the unread sections that feed the axes of `entries` (each carries its
  // `axis`): a `theme.colors` that was not read feeds no carried axis, and was listed anyway.
  const AXIS_SECTION = { type: 'theme.fontSize', spacing: 'theme.spacing', fonts: 'theme.fontFamily', palette: 'theme.colors', radius: 'theme.borderRadius' } // #663: + palette, radius
  const unreadSections = (entries) => {
    const feeding = new Set(entries.map((e) => AXIS_SECTION[e.axis]))
    return (draft.themeSectionsNotRead || []).filter((s) => feeding.has(s.section)).map((s) => `${s.file} ${s.section}`).join(', ')
  }

  // Issue #277 — the previous `scales.spacingScale` kept with no loaded theme declaring a
  // spacing scale (Lead decision 2 of #258), said rather than left under a green tick.
  const logSpacingScaleUndeclared = () => {
    const u = draft.spacingScaleUndeclared
    if (!u?.values.length) return
    const n = u.values.length
    const source = u.themeConfig ? `${u.themeConfig} loaded and declares no spacing scale (theme.spacing / theme.extend.spacing)` : 'no theme config is among the token sources'
    console.log(`  ⚠ spacing scale not declared by any loaded theme: scales.spacingScale ${n === 1 ? 'value' : 'values'} ${u.values.join(', ')} — ${source}, so ${n === 1 ? 'it was' : 'they were'} kept as the previous identity recorded ${n === 1 ? 'it' : 'them'}, and \`dna check\` still enforces ${n === 1 ? 'it' : 'them'}. dna cannot tell a value typed into the array from one a since-removed spacing block left behind: keep one with \`dna allow spacing <px> --why "<reason>"\`, and delete the others from the array by hand.`)
  }

  // Issue #663 — the Tailwind theme values `dna start` did not record as entries: one ℹ line per
  // reason, the first names and a count (`--json` / the MCP preview list each, with why, in
  // `themeTokensNotRecorded`). A stock shadcn config has dozens of `var()` references: one short line.
  const logThemeNotRecorded = () => {
    const n = draft.themeTokensNotRecorded || []
    if (!n.length) return
    const PHRASE = {
      [NOT_RECORDED.varReference]: ['is a var() reference', 'are var() references', 'recorded through the custom properties they name'],
      [NOT_RECORDED.notLiteral]: ['is not a colour literal', 'are not colour literals', 'not recorded'],
      [NOT_RECORDED.name]: ['has a name the identity cannot hold as a key', 'have names the identity cannot hold as keys', 'not recorded'],
      [NOT_RECORDED.taken]: ['has a name another source already records', 'have names another source already records', 'that entry is the one recorded'],
    }
    // #674 — named with the stylesheets that declare the properties, and the fix
    const where = (list) => {
      const files = [...new Set(list.flatMap((t) => t.declaredIn ?? []))].sort()
      const config = configPath ?? 'ds-lint.config.json'
      return files.length
        ? `${files.map((f) => shownName(f)).join(', ')} ${files.length === 1 ? 'declares' : 'declare'} them but ${files.length === 1 ? 'is' : 'are'} not among the token sources — add ${files.map((f) => JSON.stringify(f)).join(', ')} to "tokenSources" in ${config}, then run \`dna start --force\``
        : `no scanned stylesheet declares them either — add the file that declares them to "tokenSources" in ${config}, then run \`dna start --force\``
    }
    PHRASE[NOT_RECORDED.varUndeclared] = ['names a custom property no token source declares', 'name custom properties no token source declares', null]
    const SHOWN = 3
    const groups = new Map()
    for (const t of n) { if (!groups.has(t.reason)) groups.set(t.reason, []); groups.get(t.reason).push(t) }
    for (const [reason, list] of groups) {
      const [one, many, tail] = PHRASE[reason] ?? ['is not recorded', 'are not recorded', 'see themeTokensNotRecorded']
      const names = list.slice(0, SHOWN).map((t) => shownName(t.name)).join(', ') + (list.length > SHOWN ? ', …' : '')
      if (reason === NOT_RECORDED.varUndeclared) { console.log(`  ⚠ ${list.length} Tailwind theme value${list.length === 1 ? ` ${one}` : `s ${many}`} (${names}), so no identity entry records ${list.length === 1 ? 'it' : 'them'}: ${where(list)}`); continue }
      console.log(`  ℹ ${list.length} Tailwind theme value${list.length === 1 ? ` ${one}` : `s ${many}`} (${names}): ${tail}`)
    }
  }

  // Issue #674 — the previous palette entries kept because only a custom property outside the
  // token sources holds their colours now: never dropped in silence, never presented as re-read.
  const logKeptColours = () => {
    const kept = draft.keptColorEntries || []
    if (!kept.length) return
    const files = [...new Set(kept.map((k) => k.file))].sort()
    const shown = kept.slice(0, 3).map((k) => `${shownName(k.name)} ${shownName(k.value)} (--${shownName(k.prop)})`).join(', ') + (kept.length > 3 ? `, … ${kept.length - 3} more` : '')
    console.log(`  ⚠ ${kept.length} palette entr${kept.length === 1 ? 'y' : 'ies'} kept from the previous identity: ${shown} — the code no longer uses ${kept.length === 1 ? 'its colour' : 'these colours'} directly; only custom properties in ${files.map((f) => shownName(f)).join(', ')} hold ${kept.length === 1 ? 'it' : 'them'}, and ${files.length === 1 ? 'that file is' : 'those files are'} not among the token sources. To record those properties as tokens, add ${files.map((f) => JSON.stringify(f)).join(', ')} to "tokenSources" in ${configPath ?? 'ds-lint.config.json'}, then run \`dna start --force\`; otherwise delete the entries you no longer want`)
  }

  // Issue #757 — the values only a scoped `dna allow` holds, which this run did not record for every
  // file: each one used outside its files, with the command that allows it there; the rest on one line.
  const logScopedNotRecorded = () => {
    const list = draft.scopedNotRecorded || []
    const VALUES = 5, FILES = 3
    const cut = (xs, n, f) => `${(all ? xs : xs.slice(0, n)).map(f).join(', ')}${!all && xs.length > n ? ` and ${xs.length - n} more` : ''}`
    const shownValue = (v) => (v.axis === 'color' || v.axis === 'font' ? shownName(v.value) : `${v.value}px (${v.axis})`)
    const outside = list.filter((v) => v.usedOutside.length), inside = list.filter((v) => !v.usedOutside.length)
    if (outside.length) {
      console.log(`  ⚠ ${outside.length} value${outside.length === 1 ? ' is' : 's are'} allowed in some files only and used in others — not recorded for every file, so \`dna check\` judges ${outside.length === 1 ? 'it' : 'them'} there as before. To allow one in the files named, run its command (with --everywhere in place of --in …: in every file):`)
      for (const v of all ? outside : outside.slice(0, VALUES)) {
        const files = all ? v.usedOutside : v.usedOutside.slice(0, FILES)
        const { command, unnamed } = allowInCommand({ axis: v.axis, value: v.value, name: v.allowedBy[0].name }, files)
        console.log(`      ${shownValue(v)} — allowed in ${cut(v.allowedBy, FILES, (e) => `${e.in.length ? cut(e.in, FILES, shownName) : 'no file (its `in` paths are not valid — `dna doctor`)'} (${escapeInvisible(e.rule)})`)}; also used in ${cut(v.usedOutside, FILES, shownName)}`)
        if (command) console.log(`        ${command}`)
        if (command && unnamed.length) console.log(`        (not in the command, --in cannot name ${unnamed.length === 1 ? 'it' : 'them'}: ${unnamed.map(shownName).join(', ')})`)
      }
      if (!all && outside.length > VALUES) console.log(`      … and ${outside.length - VALUES} more (${FULL_LIST_HINT}; ${FULL_LIST_MCP('scopedNotRecorded')})`)
    }
    if (inside.length) console.log(`  ℹ ${inside.length} value${inside.length === 1 ? ' is' : 's are'} allowed in some files only and needed in no other — not recorded for every file: ${cut(inside, VALUES, (v) => `${shownValue(v)} (${escapeInvisible(v.allowedBy[0].rule)})`)}`)
  }

  // Issue #253 — see the call site, under the `--force` diff.
  const logCarriedForward = () => {
    const carried = draft.carriedForward || []
    if (!carried.length) return
    const steps = carried.filter((c) => c.axis === 'type')
    const spacing = carried.filter((c) => c.axis === 'spacing')
    const fonts = carried.filter((c) => c.axis === 'fonts')
    const colours = carried.filter((c) => c.axis === 'palette'), radii = carried.filter((c) => c.axis === 'radius') // #663
    const whatRaw = [
      steps.length ? `${steps.length} scales.type step${steps.length === 1 ? '' : 's'} (${steps.map((c) => c.name).join(', ')})` : '',
      spacing.length ? `${spacing.length} scales.spacingScale value${spacing.length === 1 ? '' : 's'} (${spacing.map((c) => c.value).join(', ')})` : '',
      fonts.length ? `${fonts.length} fonts entr${fonts.length === 1 ? 'y' : 'ies'} (${fonts.map((c) => c.name).join(', ')})` : '',
      colours.length ? `${colours.length} palette entr${colours.length === 1 ? 'y' : 'ies'} (${colours.map((c) => c.name).join(', ')})` : '',
      radii.length ? `${radii.length} scales.radius step${radii.length === 1 ? '' : 's'} (${radii.map((c) => c.name).join(', ')})` : '',
    ].filter(Boolean).join(' and ')
    // (#322: names from the identity, printed unquoted — invisible characters escaped)
    const what = escapeInvisible(whatRaw)
    // #277 — carried because a theme SECTION was not read (the config itself loaded)
    if (!draft.themeConfigNotLoaded) {
      console.log(`  ⚠ carried forward, not re-verified: ${what} — ${unreadSections(carried)} could not be read (${THEME_SECTION_NOT_READ}, above), so ${carried.length === 1 ? 'this entry, which this run could not re-derive from source and which that section may declare, was' : 'these entries, which this run could not re-derive from source and which that section may declare, were'} kept exactly as the previous identity recorded ${carried.length === 1 ? 'it' : 'them'} rather than removed. ${carried.length === 1 ? 'It is' : 'They are'} NOT confirmed against the current config, and an entry that is simply no longer used is kept as well until the section is read: fix what the ${THEME_SECTION_NOT_READ} line names and re-run \`dna start --force\`.`)
      return
    }
    console.log(`  ⚠ carried forward, not re-verified: ${what} — ${draft.themeConfigNotLoaded.file} could not be loaded, so ${carried.length === 1 ? 'this entry, which this run could not re-derive from source and which the config may declare, was' : 'these entries, which this run could not re-derive from source and which the config may declare, were'} kept exactly as the previous identity recorded ${carried.length === 1 ? 'it' : 'them'} rather than removed. ${carried.length === 1 ? 'It is' : 'They are'} NOT confirmed against the current config, and an entry that is simply no longer used is kept as well until the config loads: fix the config-load-error above and re-run \`dna start --force\`.`)
  }

  // Issue #261 — see `notesNotReevaluated` in `computeIdentity`. Printed with the carried
  // entries: both are things this run kept as they were because it could not check them.
  const logNotesNotReevaluated = () => {
    const notes = draft.notesNotReevaluated || []
    if (!notes.length) return
    const present = notes.filter((n) => n.note === 'present'), absent = notes.filter((n) => n.note === 'absent')
    const list = (ns) => ns.map((n) => `${escapeInvisible(n.rule)} (${n.value}px)`).join(', ') // (#322: the adopted entry's name, escaped for reading)
    const parts = [
      present.length ? `${list(present)} ${present.length === 1 ? 'keeps' : 'keep'} the note "adopted; not seen by the static scan"` : '',
      absent.length ? `${list(absent)} ${absent.length === 1 ? 'stays' : 'stay'} without it` : '',
    ].filter(Boolean).join('; ')
    if (!draft.themeConfigNotLoaded) { // #277 — a theme section, not the config, was not read
      console.log(`  ⚠ notes not re-evaluated: ${notes.length} adopted entr${notes.length === 1 ? 'y' : 'ies'} this run's scan did not see — ${parts}. Whether ${notes.length === 1 ? 'it is' : 'each is'} still declared is partly answered by ${unreadSections(notes)}, which could not be read, so ${notes.length === 1 ? 'that is' : 'those are'} the previous run's finding, left exactly as recorded — not this run's. Fix what the ${THEME_SECTION_NOT_READ} line names and re-run \`dna start --force\`.`)
      return
    }
    console.log(`  ⚠ notes not re-evaluated: ${notes.length} adopted entr${notes.length === 1 ? 'y' : 'ies'} this run's scan did not see — ${parts}. Whether ${notes.length === 1 ? 'it is' : 'each is'} still declared is partly answered by ${draft.themeConfigNotLoaded.file}, which could not be loaded, so ${notes.length === 1 ? 'that is' : 'those are'} the previous run's finding, left exactly as recorded — not this run's. Fix the config-load-error above and re-run \`dna start --force\`.`)
  }

  // Issue #159 — surface dead seed rules and malformed seed lines the same way skipped
  // files are surfaced above: reporting only, never a failure, never silent.
  const logSeedWarnings = () => {
    for (const r of draft.deadSeedRules || []) {
      const label = r.kind === 'adopted-only' ? 'adopted-only seed rule' : 'dead seed rule'
      console.log(`  ⚠ ${label} (line ${r.line}): "${r.rule}" — ${r.hint}`)
    }
    // Issue #444 — a seed rule that would stamp an observed-scale entry: not applied there
    for (const r of draft.seedObservedSkipped || []) console.log(`  ⚠ seed rule ${JSON.stringify(r.rule)} does not apply to observed scales (always from: code) — record a decision with dna allow instead`)
    // Issue #200 (item 1) — a true specificity tie: both rules genuinely match, so
    // neither is reported dead; named here instead so the human resolves it explicitly.
    for (const a of draft.ambiguousSeedRules || []) {
      const names = a.tied.map((r) => `"${r}"`)
      const list = names.length === 2 ? names.join(' and ') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
      console.log(`  ⚠ ambiguous seed rules for ${a.rule}: ${list} match with equal specificity — "${a.used}" was used`)
    }
    // Issue #399 — a configured seed file that does not exist: no seed rule was applied
    if (draft.seedMissing != null) console.log(escapeName(`  ⚠ provenanceSeed ${JSON.stringify(draft.seedMissing)} does not exist — no seed rules were applied; create the file, or correct the path in your ds-lint config${draft.seedMissingOutside != null ? ` (it is outside the project, at ${draft.seedMissingOutside}: \`dna allow\` will not create it there — create it yourself or point it inside the project)` : ''}`)) // #653 review: a config's path, escaped
    for (const line of draft.seedMalformedLines || []) console.log(`  ⚠ malformed seed line (line ${line}): not valid JSON — skipped`)
    // Issue #409 — a line that parses but is no seed rule (a `reason` that is a number…): not applied, named
    for (const x of draft.seedInvalidLines || []) console.log(`  ⚠ seed line ${x.line}: ${x.problem} — line not applied; ${x.fix}`)
  }

  // Issue #161 — `dna start` never mentioned the pre-commit hook, so consumers learned
  // it existed months later from the README. One closing hint line, only when it's
  // actually actionable: a real git repo (nothing to hook otherwise) that doesn't
  // already have a dna-managed hook (upgrading an existing one is `dna hook install`'s
  // own job, not something to nag about here).
  const logHookHint = () => {
    if (isGitRepo(ROOT) && !hasDnaPreCommitHook(ROOT)) {
      console.log('  tip: `dna hook install` wires the lint+cn gate into pre-commit so drift is caught before it lands, not discovered later.')
    }
  }

  // #225 — an explicit `--config` path that doesn't exist: `computeIdentity` already
  // printed the named error above, nothing was written, stop here (never fall through
  // to the no-op/write branches below, which assume a real draft).
  if (draft.status === 'error') return { code: 1, status: 'error', message: draft.message }

  if (draft.status === 'no-op') {
    console.log(draft.message)
    logSkips()
    for (const k of draft.themeKeysFailing || []) console.log(`  ${themeConfigLine(k)}`) // #324 (item 2)
    logBuiltinFontSizes()
    const setup = await settleSetup(setupProposals(ROOT, draft, { configPath, identityWritten: false, skipProposals }), { yes, ask })
    if (draft.starterConfig && draft.inventoryDirsNotFound) console.log(inventoryDirsNotFoundLine(draft.inventoryDirsNotFound)) // #331
    logHookHint()
    logNothingInScope(setup)
    return { code: setupRefused(setup) ? 1 : 0, status: 'no-op', ...(setup.length ? { setup } : {}), skipped: draft.skipped ?? null, ...(draft.themeConfigNotLoaded ? { themeConfigNotLoaded: draft.themeConfigNotLoaded } : {}), ...(draft.themeKeysFailing ? { themeKeysFailing: draft.themeKeysFailing } : {}) }
  }

  // Issue #158 — capture the identity this run is about to overwrite, BEFORE the write,
  // so the diff below compares what was actually on disk against what actually replaced
  // it. Only meaningful on `--force` (the sole path that overwrites an existing identity
  // — a plain `dna start` over an existing file already returned early as a no-op).
  // Issue #276 — compared as LF (a CRLF file is the same identity), written back with the
  // file's own line endings, BOM and final newline (`draft.fileForm`); a mixed file's
  // change of endings is stated (`eolNormalised`).
  const priorIdentityText = force ? priorIdentityTextOf(draft) : null

  makeDirFor(ROOT, draft.identityPath) // #653: contained in the repository, never through a link at the final name
  writeFileSafe(ROOT, draft.identityPath, withEol(draft.identityContent, draft.fileForm))
  writeLedgerReasons(ROOT, draft) // #472 — named with the diff below
  // Issue #538 — learned engine only: the usage counts beside the identity, never in it
  const usageWrite = draft.usage ? writeUsage(ROOT, draft.usage) : null
  // Issue #329 — the starter config, the agent block and the `.gitignore` entries are
  // settled (asked about, or only printed) below, after the identity's own report.

  // Issue #352 — over an identity that already existed (`--force`), what happened is a
  // re-extraction, not a creation; the diff below says what it changed. The ⚠/✓ is unchanged.
  console.log(`${draft.skipped ? '⚠' : '✓'} identity ${priorIdentityText != null ? 're-extracted' : 'created'} — ${path.relative(ROOT, draft.identityPath)}`)
  console.log(`  ${draft.summaryLine}`)
  // Issue #330 — the project's typescript could not be used and dna's own was: said, never silent
  logTypescriptNote(activeTypescript(), console.log)
  logSkips()
  // #324 (item 2) — a theme key dna does not read, on which the project's own build fails
  for (const k of draft.themeKeysFailing || []) console.log(`  ${themeConfigLine(k)}`)
  logThemeNotRecorded() // #663
  logKeptColours() // #674
  logScopedNotRecorded() // #757
  logBuiltinFontSizes()
  // #538 — the usage counts written (or why not), and the small-repo line
  if (usageWrite?.written) console.log(`  ℹ ${usageWrittenLine(draft.usage)}`)
  else if (usageWrite) console.log(`  ⚠ usage counts not written — ${usageWrite.problem}`)
  // #539 — the learned system: the small-repo line (#538), the tiers, the near misses, the grid
  if (draft.learned) for (const l of learnedLines(draft.learned, draft.usage, { problem: usageWrite?.written ? draft.usageProblem : null, rewritten: true })) console.log(`  ${l.mark} ${l.text}`)
  for (const l of tsThemeLines(draft.tsThemes)) console.log(`  ${l.mark} ${l.text}`) // #570 — the lines `dna check` prints
  for (const l of styleVariableLines(draft.styleVariables)) console.log(`  ${l.mark} ${l.text}`) // #599 — the lines `dna check` prints
  logDeclaredShadowed()
  logRedefinedTokens()
  logTokenScopes()
  logTokenAxes()
  // #299 — an include or exclude entry that reads or excludes nothing is said here too
  for (const w of draft.pathWarnings || []) console.log(`  ⚠ ${w}`)
  logSeedWarnings()
  // Issue #362 — on a first run (no identity on disk, so no diff below) the tokens a glob
  // seed rule newly matched are named here; over an existing identity the diff names them.
  if (priorIdentityText == null) for (const line of [...seedRuleLines(draft, { all }), ...ledgerReasonLines(draft)]) console.log(line)
  // Issue #158 — nothing this re-extraction changed goes unreported, and an unchanged
  // re-extraction says so out loud rather than printing nothing.
  let diff = null
  if (priorIdentityText != null) {
    let lines
    const legalised = await legalisedByRefresh({ root: ROOT, configPath, priorText: priorIdentityText, newText: draft.identityContent, observedPaletteNames: draft.observedPaletteNames }) // #674
    ;({ diff, lines } = forceDiffReport(draft, priorIdentityText, { root: ROOT, all, legalised }))
    for (const line of lines) console.log(line)
    // Issue #253 — entries the lines above count as unchanged (or do not mention) that
    // were not re-extracted at all: the theme config that declares them did not load, so
    // they were kept as the previous identity recorded them. Printed directly under the
    // diff, on every path, because "identity unchanged" and "type: unchanged" are claims
    // this qualifies.
    logCarriedForward()
    logNotesNotReevaluated()
    logSpacingScaleUndeclared()
  }
  // Issue #329 / ADR-0002 — the changes outside `.dna/`: written with `--yes` or a yes at
  // the prompt, otherwise named with the command that applies each.
  const setup = await settleSetup(setupProposals(ROOT, draft, { configPath, identityWritten: true, skipProposals }), { yes, ask })
  if (draft.starterConfig && draft.inventoryDirsNotFound) console.log(inventoryDirsNotFoundLine(draft.inventoryDirsNotFound)) // #331
  // #283 — the identity just written, read for its shape (core/health.mjs): one pointer
  // line, only when there is a note nobody acknowledged. The notes are `dna doctor`'s.
  try {
    const health = identityHealth(parseIdentityText(draft.identityContent), loadConfig(ROOT, configPath) ?? {})
    if (health.notes.length) console.log(`  ℹ ${healthSummary(health)} — run \`dna doctor\``)
  } catch { /* advisory: never fails a start that has written its identity */ }
  // #286 — style-bearing files outside what was just read (core/unscanned.mjs): one pointer
  // line, only when there is one nobody acknowledged. The list is `dna doctor`'s.
  try {
    const unscanned = unscannedStyles(ROOT, loadConfig(ROOT, configPath) ?? {})
    if (unscanned.files.length + unscanned.notRead.length) console.log(`  ℹ ${unscannedSummary(unscanned)} — run \`dna doctor\``)
  } catch { /* advisory, as above */ }
  logHookHint()
  logNothingInScope(setup)
  return { code: setupRefused(setup) ? 1 : 0, status: 'pass', setup, skipped: draft.skipped ?? null, ...(diff ? { diff } : {}), ...(usageWrite ? { learnedUsage: { styleBearingFiles: draft.usage.styleBearingFiles, uses: draft.usage.uses, values: draft.usage.entries.size, conventionTier: draft.learned.conventionTier, file: usageWrite.path, written: usageWrite.written, ...(usageWrite.problem ? { problem: usageWrite.problem } : {}) }, ...(draft.learned ? { learnedSystem: learnedSummary(draft.learned, { counts: 'this run', ...(draft.usageProblem ? { usageProblem: draft.usageProblem } : {}), ...(tsThemesResult(draft.tsThemes) ? { tsThemes: tsThemesResult(draft.tsThemes) } : {}), ...(styleVariablesResult(draft.styleVariables) ? { styleVariables: styleVariablesResult(draft.styleVariables) } : {}) }) } : {}) } : {}), ...(draft.scopedNotRecorded ? { scopedNotRecorded: draft.scopedNotRecorded } : {}), ...(draft.declaredShadowed?.length ? { declaredShadowed: draft.declaredShadowed } : {}), ...(draft.redefinedTokens?.length ? { redefinedTokens: draft.redefinedTokens } : {}), ...(draft.tokenScopesHint ? { tokenScopesHint: draft.tokenScopesHint } : {}), ...(draft.tokenScopes ? { tokenScopes: draft.tokenScopes } : {}), ...(draft.darkModeVariant ? { darkModeVariant: draft.darkModeVariant } : {}), ...(draft.pathWarnings ? { pathWarnings: draft.pathWarnings } : {}), ...(draft.themeConfigNotLoaded ? { themeConfigNotLoaded: draft.themeConfigNotLoaded } : {}), ...(draft.carriedForward?.length ? { carriedForward: draft.carriedForward } : {}), ...(draft.notesNotReevaluated?.length ? { notesNotReevaluated: draft.notesNotReevaluated } : {}), ...(draft.themeSectionsNotRead ? { themeSectionsNotRead: draft.themeSectionsNotRead } : {}), ...(draft.themeKeysFailing ? { themeKeysFailing: draft.themeKeysFailing } : {}), ...(draft.spacingScaleUndeclared ? { spacingScaleUndeclared: draft.spacingScaleUndeclared } : {}) }
}

/** #472 — `{ ledgerReasons }` when the decision ledger has severity lines with a legacy
 *  built-in reason (`planLedgerReasonUpdates`), or names why it could not be read; `{}`
 *  otherwise. `label` is the ledger as printed. */
function ledgerReasonsOf(ROOT, cfg) {
  const p = resolveLedgerPath(ROOT, cfg.decisionsFile || `${cfg.ledgerDir || '.dna'}/decisions.jsonl`)
  const label = ledgerLabel(ROOT, cfg, p)
  try {
    const plan = planLedgerReasonUpdates(p)
    return plan ? { ledgerReasons: { ...plan, label } } : {}
  } catch (e) { return { ledgerReasons: { path: p, label, problem: writeErrorDetail(ROOT, e) } } }
}

/** #472 — writes the ledger update `draft.ledgerReasons` planned, only when the file is still
 *  what was read; records the outcome on it for `ledgerReasonLines`. Exported for its test. */
export function writeLedgerReasons(ROOT, draft) {
  const lr = draft.ledgerReasons
  if (!lr || lr.problem || !lr.updated.length) return
  try {
    if (fs.readFileSync(lr.path, 'utf8') !== lr.before) { lr.outcome = 'changed'; return }
    writeFileAtomic(lr.path, lr.after, { root: ROOT }) // #653: contained (or the user's ledger directory)
    lr.outcome = 'written'
  } catch (e) { lr.outcome = 'failed'; lr.detail = writeErrorDetail(ROOT, e) }
}

/** #472 — the line(s) naming the ledger reason update, under the `--force` diff (and after a
 *  first `dna start`'s report). Nothing when the ledger has no legacy reason. */
export function ledgerReasonLines(draft) {
  const lr = draft.ledgerReasons
  if (!lr) return []
  const again = 're-run `dna start --force` to update it (nothing else depends on it)'
  if (lr.problem) return [`  ⚠ ledger not read — ${lr.label}: ${lr.problem}; a severity line that still says "new in 0.2.x" was not updated; ${again}`]
  if (lr.outcome === 'changed') return [`  ⚠ ledger reason not updated — ${lr.label} changed on disk after dna read it, so it was not written; ${again}`]
  if (lr.outcome === 'failed') return [`  ⚠ ledger reason not updated — ${lr.label} could not be written: ${lr.detail}; ${again}`]
  const refusedLine = lr.refused?.length ? [`  ⚠ ledger reason not updated — ${lr.label} line${lr.refused.length === 1 ? '' : 's'} ${lr.refused.map((r) => `${r.line} (${r.rule})`).join(', ')}: the reason says "new in 0.2.x" but is not written the way dna writes it (an escape, or the text twice), so dna left ${lr.refused.length === 1 ? 'it' : 'them'} byte for byte; to update by hand, write ${lr.refused.map((r) => `"${DEFAULT_CONFIG.rules[r.rule].severityReason.match(/^new in \S+/)[0]}" for ${r.rule}`).join(', ')} in place of "new in 0.2.x" (nothing else depends on it)`] : []
  return [...(lr.updated.length ? [ledgerReasonLine(lr, lr.label)] : []), ...refusedLine]
}

/** The identity on disk that a `--force` write of `draft` would replace, read as LF
 *  (`splitEol`, #276) — `null` when there is none. What `forceDiffReport` compares against. */
export function priorIdentityTextOf(draft) {
  return fs.existsSync(draft.identityPath) ? splitEol(readProjectText(draft.identityPath)).text : null
}

/** Issue #674 — the note on a previous palette entry kept because `--<prop>` in `file` (a stylesheet
 *  no token source covers) still holds its colour (registered in core/identity.mjs
 *  `GENERATED_ANNOTATIONS`). */
// (#674 review: the prop and the file are project text — escaped by `noteText`, so no line break,
// control character or note separator in a file name can end the note or start a YAML line)
const noteText = (x) => shownName(String(x)).replace(/ · /g, ' \\u00b7 ')
export const keptColorNote = (at) => `kept from the previous identity: --${noteText(at.prop)} holds it in ${noteText(at.file)}, which is not a token source — REVIEW: add that file to "tokenSources", or delete`

/**
 * Issue #674 — the CANDIDATES a `--force` could make legal: a value this run records as an
 * OBSERVED entry (a palette colour seen in usage, a `spacingObserved` / `fontSizeObserved` step,
 * a type or radius step seen in usage) that the previous identity held on no entry of that axis —
 * a palette entry whose name routes it to a length axis (`radius-*`, `spacing-*`, `font-size-*`,
 * `routeLengthByName`) counts on that axis, `declaredScale` on spacing, the grid's multiples on
 * spacing. An entry a reasoned ds-lint-ignore decides (its note says so) is not one. Declared
 * entries and recorded decisions (`dna allow`, any `from` other than `code`) never are. Read from
 * the two identity texts with the one parser and `dna start`'s own notes, never from hand text.
 * Whether a candidate is really made legal is `legalisedByRefresh`'s question (a lint of both).
 * → `[{ axis, rule, name, value }]` in axis then file order (`axis`: palette | spacing | type | radius).
 */
export function wouldMakeLegal(priorText, newText, { observedPaletteNames = null } = {}) {
  if (priorText == null || newText == null) return []
  const before = parseIdentityText(priorText), after = parseIdentityText(newText)
  const pxOf = (v) => { const n = entryPx(v); return n == null ? null : Math.abs(n) }
  const held = { palette: new Set(), spacing: new Set(), type: new Set(), radius: new Set() }
  const AXIS_BY_PREFIX = [['palette.', 'palette'], ['scales.spacingObserved.', 'spacing'], ['scales.spacingScaleAdopted.', 'spacing'], ['scales.fontSizeObserved.', 'type'], ['scales.type.', 'type'], ['scales.radius.', 'radius']]
  const axisOf = (rule) => AXIS_BY_PREFIX.find(([p]) => rule.startsWith(p))?.[1] ?? null
  const keyOf = (axis, v) => (axis === 'palette' ? (isColorForm(String(v)) ? colorKey(String(v)) : null) : pxOf(v))
  for (const [rule, e] of Object.entries(before.entriesByRule || {})) {
    let axis = axisOf(rule)
    if (!axis || e?.value == null) continue
    // (a palette entry holding a length is held on the axis its name routes it to)
    if (axis === 'palette' && !isColorForm(String(e.value))) axis = routeLengthByName(rule.slice('palette.'.length))
    const k = axis ? keyOf(axis, e.value) : null
    if (k != null) held[axis].add(k)
  }
  for (const px of [...(before.spacingScale || []), ...(before.declaredScale || [])]) { const n = pxOf(px); if (n != null) held.spacing.add(n) }
  for (const label of before.radiusIdioms || []) { const n = pxOf(label); if (n != null) held.radius.add(n) }
  const grid = Number(before.spacing?.value ?? before.spacing)
  const onGrid = (n) => Number.isFinite(grid) && grid > 0 && n % grid === 0
  const observedNow = observedPaletteNames ? new Set(observedPaletteNames) : null
  const decided = (rule) => / — decided by ds-lint-ignore: /.test(generatedAnnotation(after.annotations?.[rule], { rule }))
  const out = [], listed = new Set()
  for (const [rule, e] of Object.entries(after.entriesByRule || {})) {
    const axis = axisOf(rule)
    if (!axis || e?.value == null || (e.from != null && e.from !== 'code')) continue
    const facts = noteFacts(after, rule)
    const observed = rule.startsWith('palette.') && observedNow ? observedNow.has(rule.slice('palette.'.length)) : facts.count != null && !facts.declared
    if (!observed || decided(rule)) continue
    const k = keyOf(axis, e.value)
    if (k == null || held[axis].has(k) || (axis === 'spacing' && onGrid(k)) || listed.has(`${axis}\0${k}`)) continue
    listed.add(`${axis}\0${k}`)
    out.push({ axis, rule, name: rule.slice(rule.indexOf('.', rule.startsWith('scales.') ? 7 : 0) + 1), value: String(e.value) })
  }
  const ORDER = ['palette', 'spacing', 'type', 'radius']
  return out.sort((a, b) => ORDER.indexOf(a.axis) - ORDER.indexOf(b.axis))
}

// The colour keys and px lengths a finding's value names (`text-[#3b82f5]`, `p-[18px]`, `18px`, `13`).
// Linear: the number pattern is #659's, tried from the start of a run of digits only.
const FINDING_PX = /(?<![\d.])(\d+(?:\.\d+)?|\.\d+)px/g
function findingKeys(value) {
  const v = String(value ?? '')
  const colours = new Set(colorLiteralOccurrences(v).map((o) => colorKey(o.text)).filter((k) => k != null))
  const lengths = new Set([...v.matchAll(FINDING_PX)].map((m) => Number(m[1])))
  if (!lengths.size && /^\d+(?:\.\d+)?$/.test(v.trim())) lengths.add(Number(v.trim()))
  return { colours, lengths }
}

/**
 * Issue #674 (review) — what a refresh REALLY makes legal: `dna check --audit` (`runLint`, in
 * process, `pure`: nothing written, nothing printed) under the identity on disk and under the one
 * this run writes; an error under the first that is not an error under the second (same file,
 * line, rule and value) is silenced by the refresh. A candidate (`wouldMakeLegal`) is listed only
 * when a silenced error names its value — so a value the check never flagged (clean already, or
 * decided by an ignore) and a value the check still flags are never listed.
 * → `{ list: [{ axis, rule, name, value, errors }], silenced }`, or `{ list: [], error }` when the
 * comparison could not run (said by the caller, never read as "nothing").
 */
export async function legalisedByRefresh({ root, configPath, priorText, newText, observedPaletteNames = null }) {
  const candidates = wouldMakeLegal(priorText, newText, { observedPaletteNames })
  if (!candidates.length) return { list: [], silenced: 0 }
  const quiet = { log: console.log, error: console.error, warn: console.warn }
  const errorsUnder = async (identityText) => {
    const r = await withOutputSink(() => {}, () => runLint({ root, configPath, audit: true, ledger: false, identityText, pure: true }))
    if (!Array.isArray(r?.errors)) throw new Error(r?.error ?? `the check did not run (${r?.status ?? 'no result'})`)
    return r.errors
  }
  let before, after
  try {
    console.log = console.error = console.warn = () => {}
    before = await errorsUnder(priorText)
    after = await errorsUnder(newText)
  } catch (e) {
    return { list: [], error: String(e?.message ?? e) }
  } finally {
    Object.assign(console, quiet)
  }
  const id = (f) => `${f.file}\0${f.line}\0${f.rule}\0${f.value}`
  const still = new Set(after.map(id))
  const silenced = before.filter((f) => !still.has(id(f)))
  const keys = silenced.map((f) => findingKeys(f.value))
  const list = []
  for (const c of candidates) {
    const k = c.axis === 'palette' ? colorKey(c.value) : entryPx(c.value)
    const errors = keys.filter((fk) => (c.axis === 'palette' ? fk.colours.has(k) : fk.lengths.has(Math.abs(k)))).length
    if (errors) list.push({ ...c, errors })
  }
  return { list, silenced: silenced.length }
}

/** The lead every report of the list uses, and the line `dna start --force` prints for it
 *  (escaped values; at most `WOULD_MAKE_LEGAL_SHOWN` per axis unless `all`). */
export const WOULD_MAKE_LEGAL = 'would make legal'
const WOULD_MAKE_LEGAL_SHOWN = 8
export function wouldMakeLegalLines(list, { all = false, error = null } = {}) {
  if (error) return [`  ⚠ ${WOULD_MAKE_LEGAL}: not worked out — the check with the previous and the new identity could not run (${shownName(error)}); before committing .dna/identity.yaml, compare \`dna check --audit\` with the previous identity and with this one`]
  if (!list?.length) return []
  const errs = list.reduce((n, w) => n + (w.errors ?? 0), 0)
  const byAxis = new Map()
  for (const w of list) { if (!byAxis.has(w.axis)) byAxis.set(w.axis, []); byAxis.get(w.axis).push(w) }
  const unit = (w) => (w.axis === 'palette' ? shownName(w.value) : `${shownName(w.value)}px`)
  const parts = [...byAxis].map(([axis, ws]) => {
    const shown = all ? ws : ws.slice(0, WOULD_MAKE_LEGAL_SHOWN)
    const items = shown.map((w) => (w.axis === 'palette' ? `${shownName(w.name)} ${unit(w)}` : unit(w))).join(', ')
    return `${axis} ${items}${ws.length > shown.length ? `, … ${ws.length - shown.length} more (\`--all\`)` : ''}`
  })
  return [
    `  ⚠ ${WOULD_MAKE_LEGAL}: ${parts.join('; ')} — \`dna check --audit\` reports ${errs === 1 ? 'an error' : `${errs} errors`} on ${list.length === 1 ? 'this value' : `these ${list.length} values`} under the previous identity, and none under this one, which records ${list.length === 1 ? 'it as an observed entry' : 'them as observed entries'} (the findings become warnings or pass).`,
    '    Read each one before committing .dna/identity.yaml: a value that is a mistake → fix the code and run `dna start --force` again (or delete its entry); a deliberate value → keep it and record why with `dna allow <axis> <value> --why "<reason>"`.',
  ]
}

/**
 * The `--force` identity diff, as `dna start --force` prints it: `{ diff, lines }` —
 * `diff` the structured `identityDiff` (also on the `runStart` result), `lines` every line
 * the run prints for it, in order (the entry diff, or "identity unchanged (…)", or the
 * named lines nothing accounts for; then what else was rewritten). `priorIdentityText` is
 * the identity on disk before the write, read as LF (`splitEol`). Writes and prints
 * nothing. Issue #278 (item 4) — ONE computation: `runStart` prints these lines and the
 * `dna_start_preview` MCP tool returns them, so the preview of `--force` shows exactly the
 * diff `--force` would print, never a second rendition of it.
 */
export function forceDiffReport(draft, priorIdentityText, { root = process.cwd(), all = false, legalised = null } = {}) {
  const lines = []
  const diff = identityDiff(priorIdentityText, draft.identityContent, {
    handNotesDropped: draft.handNotesDropped,
    observedPaletteNames: draft.observedPaletteNames,
    reasonConflicts: draft.reasonConflicts,
    offAxisAnnotationChanged: draft.offAxisAnnotationChanged,
    blockCommentsDropped: draft.blockCommentsDropped,
    unattributedComments: draft.unattributedComments,
    lostLeadingComments: draft.lostLeadingComments,
    unattributedCommentLines: draft.unattributedCommentLines,
    lostLeadingCommentLines: draft.lostLeadingCommentLines,
    dropped: draft.dropped,
    reviewNoteChanges: draft.reviewNoteChanges,
  })
  // Issue #411 — an entry whose review state the diff names is not also named by the #359
  // block below, nor counted as a re-derived count; what the diff does not name still is.
  const reviewNamed = new Set(Object.values(diff.axes).flatMap((d) => d.annotationChanged.filter((c) => c.kind === 'review').map((c) => c.rule)))
  if (reviewNamed.size) draft = { ...draft, reviewNoteChanges: (draft.reviewNoteChanges ?? []).filter((c) => !reviewNamed.has(c.rule)) }
  // Issue #201 review — "identity unchanged" is a claim about the FILE, so it may only
  // be printed when the file really is byte-identical to what was on disk.
  //
  // The diff is computed from the two PARSED identities, which is right for reporting
  // what moved but is structurally blind to anything the parser does not model. The
  // found case: a trailing note written as `}# note`, with no space before the `#`, is
  // not a comment under this file's grammar (deliberately — an unquoted `url(#id)` must
  // not become one), so those bytes are simply not carried forward. Nothing in the
  // parsed view changed, and the run reported "identity unchanged" while having just
  // deleted something a human typed: a silent destructive write, announced as a no-op.
  //
  // The grammar is not the thing to change — widening it would break the `url(#id)`
  // case and is a far larger blast radius than the honesty problem. What must change is
  // the claim. A byte comparison is cheap, exact, and covers every future instance of
  // this class, including ones nobody has thought of yet.
  const bytesIdentical = draft.identityContent === priorIdentityText
  // (#276 — a mixed-ending file written back as LF is not byte-identical either)
  if (!diff.changed && (!bytesIdentical || draft.eolNormalised)) {
    // The BODY only. Everything above the first non-comment, non-blank line is this
    // tool's own generated header, which it rewrites whenever its wording changes —
    // including once for every existing user on their first `--force` after upgrading
    // to this version, since #201 replaces the header wholesale. Counting that as
    // "lines differ … a note may have been dropped" told every upgrading user they had
    // lost data, on a run where nothing of theirs moved at all. The header is never
    // evidence of anything about the user's content, so it is not compared.
    const bodyOf = (text) => {
      const lines = text.split('\n')
      let i = 0
      while (i < lines.length && (lines[i].trim() === '' || lines[i].trimStart().startsWith('#'))) i++
      return { lines: lines.slice(i), offset: i }
    }
    const b = bodyOf(priorIdentityText), a = bodyOf(draft.identityContent)
    // Issue #217 — the leading region is NOT automatically dna's. Lines there that this
    // tool never wrote are a human's, and one that is gone from the new file is a
    // deletion, not a header rewrite. Computed once in `computeIdentity` (the writer
    // holds both texts) and read here, so the diff and this guard cannot disagree about
    // whether a human's line survived.
    const lostLeading = draft.lostLeadingComments ?? []
    // Real mismatches, not "everything from the first difference to EOF" — a single
    // changed line near the top previously reported as 25, 16 or 43 lines differing.
    // Comparing over the union of indices counts a length delta too, since a missing
    // line compares as `undefined !== "…"`.
    // A differing line is accounted for as review-count churn when the writer recorded
    // re-deriving that entry's count AND the two lines are identical apart from their
    // trailing comment. Both halves are required: the writer's own record says what it
    // did, the positional check says this is the line it did it to. Neither side
    // re-decides what churn is, so there is no second opinion to disagree with.
    const churnNames = new Set((draft.generatedNoteChurn ?? []).map((c) => c.name))
    // Issue #217 — the same treatment for a count the writer CARRIED FORWARD and marked
    // (`# seen 2×` → `# seen 2× (prior scan)`). Accounted for like churn, tallied apart
    // from it: "re-derived" and "carried from the prior scan" are opposite claims, and
    // the honesty line's only job is to be exactly right about which one happened.
    const carriedNames = new Set((draft.carriedCountMarks ?? []).map((c) => c.name))
    const keyOf = (l) => {
      const code = splitLineComment(l ?? '').code.trim().replace(/^-\s*/, '')
      return code.includes(':') ? code.slice(0, code.indexOf(':')).trim() : code
    }
    // Same code, comment aside — the positional half of the check both buckets share.
    // Issue #240 — compared without trailing whitespace: `splitLineComment` keeps the
    // spaces before a `#` in `code`, so a line that GAINED its first generated note
    // (`step-10: {…}` → `step-10: {…}   # seen 42×`, which #240 produces on the first
    // `--force` of an identity whose type steps carry no count) never matched, and the
    // run warned that a note "may have been dropped" when one had only been added.
    const noteOnlyChange = (before, after) => before != null && after != null &&
      splitLineComment(before).code.trimEnd() === splitLineComment(after).code.trimEnd()
    const isChurnLine = (before, after) => noteOnlyChange(before, after) && churnNames.has(keyOf(after))
    const isCarriedLine = (before, after) => noteOnlyChange(before, after) && carriedNames.has(keyOf(after))
    let differing = 0, churnLines = 0, carriedLines = 0
    for (let i = 0; i < Math.max(b.lines.length, a.lines.length); i++) {
      if (b.lines[i] === a.lines[i]) continue
      if (isChurnLine(b.lines[i], a.lines[i])) { churnLines++; continue }
      if (isCarriedLine(b.lines[i], a.lines[i])) { carriedLines++; continue }
      differing++
    }
    // Issue #244 — the header's "generated on <date>" stamp moves whenever the body
    // changed at all, review-count churn included (see the restamp in
    // `computeIdentity`). A header whose ONLY difference is that stamp was reported as
    // "header text updated to the current dna wording", which names a change that did
    // not happen. The two are told apart: the wording is compared with the date masked,
    // and a date-only change is stated as exactly that, with both dates.
    const header = headerChange(priorIdentityText.split('\n').slice(0, b.offset), draft.identityContent.split('\n').slice(0, a.offset))
    // Issue #250 — before any line is called unexplained, ask whether it merely MOVED
    // or was RE-SPELLED (see `explainBodyDifference`). Only consulted when the
    // positional pass above found something; its accounting then replaces the
    // positional one wholesale — positions mean nothing once a line has moved, and a
    // churn line that also moved was not recognised by the positional check at all.
    // Issue #259 — that is now so whenever the positional pass found anything, not only
    // when the matcher saw a line move: it is the one that knows a key line's own note
    // being written (`keyNoteUpdates`), and its `unexplained` records are what let the
    // lines below be NAMED instead of counted.
    let reformatted = '', noteLines = 0, unexplained = []
    if (differing > 0) {
      const ex = explainBodyDifference(b.lines, a.lines, {
        churnRules: new Set((draft.generatedNoteChurn ?? []).map((c) => c.rule)),
        carriedRules: new Set((draft.carriedCountMarks ?? []).map((c) => c.rule)),
        noteRules: new Set((draft.keyNoteUpdates ?? []).map((c) => c.rule)),
      })
      reformatted = reformattedClause(ex)
      churnLines = ex.churn
      carriedLines = ex.carried
      noteLines = ex.notes
      // Every line the matcher could not account for, comment-only lines included (a
      // block's leading comment re-emitted at another indent is a changed line too).
      // Blank lines the old file had and the new one does not are in `ex.blank`.
      unexplained = ex.unexplained
      differing = unexplained.length
    }
    if (differing === 0 && lostLeading.length === 0) {
      // Everything that moved is this tool's own bookkeeping. Factual, never a warning.
      const parts = bookkeepingClauses({ header, reformatted, churnLines, carriedLines, noteLines, eolNormalised: draft.eolNormalised, reviewLines: reviewChurn(draft, churnLines) })
      lines.push(parts.length ? `  identity unchanged (${parts.join('; ')})` : '  identity unchanged')
    } else {
      // Lines that differ and that NOTHING accounts for: not an entry change, not text
      // the reader reported as unread (that is in the diff, and the diff is empty
      // here), not a re-order, a re-spelling or a count. Issue #259 — each is printed
      // with its line number in the file that was on disk and what was there, beside
      // what the line is now. Before this the run gave a count and one line number, and
      // guessed that "a note … may have been dropped".
      const total = differing + lostLeading.length
      const where = total === 1 ? '1 line differs from the file on disk' : `${total} lines differ from the file on disk`
      const lead = lostLeading.length
        ? `; ${lostLeading.length} comment line${lostLeading.length === 1 ? '' : 's'} above the first section not carried forward: ${lostLeading.map((l) => JSON.stringify(l)).join(', ')}`
        : ''
      // Issue #250 — lines that only moved or were re-spelled are not part of the count
      // above and not evidence of a loss; said separately so the number that carries the
      // warning is only the lines nothing accounts for.
      const also = bookkeepingClauses({ header, reformatted: reformatted.replace(/^(\d+) line/, '$1 other line'), churnLines, carriedLines, noteLines, eolNormalised: draft.eolNormalised, reviewLines: reviewChurn(draft, churnLines) })
      lines.push(`  identity rewritten — ${path.relative(root, draft.identityPath)}: no entry changes, but ${where} and nothing dna records accounts for ${total === 1 ? 'it' : 'them'} — compare before committing${lead}${also.length ? `; ${also.join('; ')}` : ''}`)
      for (const line of formatUnexplained(unexplained.map((u) => ({ line: u.before ? b.offset + u.before.index + 1 : null, before: u.before?.raw ?? null, after: u.after?.raw ?? null, afterLine: u.after ? a.offset + u.after.index + 1 : null })), { all })) lines.push(line)
    }
  } else {
    for (const line of formatIdentityDiff(diff, { all })) lines.push(line)
    // Issue #253 — an entry changed, AND the run may have re-derived review counts,
    // re-ordered or re-spelled lines and moved the header date. Those were stated only
    // on the "identity unchanged (…)" path above; here they were rewritten in silence.
    // Same clauses, same words, after the entry diff. Nothing is printed when the entry
    // changes are all that moved.
    if (diff.changed) {
      const also = diffPathBookkeeping(priorIdentityText, draft.identityContent, draft, diff)
      if (also.length) lines.push(`    also rewritten, not an entry change: ${also.join('; ')}`)
      // Issue #259 — the "N other lines differ" clause names its lines.
      for (const line of formatUnexplained(also.unexplained ?? [], { all })) lines.push(line)
    }
  }
  // Issue #359 — a REVIEW note is a claim (`dna doctor` lists exactly these values), so one
  // this run adds, removes or replaces with a decision is named, never only re-counted.
  for (const line of formatReviewNoteChanges(draft.reviewNoteChanges ?? [], { all })) lines.push(line)
  // Issue #362 — what a seed rule did not do: a hand fix it left alone, a token a glob newly matched
  for (const line of seedRuleLines(draft, { all })) lines.push(line)
  // #472 — the ledger's legacy severity reasons, rewritten in place (not part of the identity)
  for (const line of ledgerReasonLines(draft)) lines.push(line)
  // Issue #674 — never silently legalise: the off-system values this refresh records as observed
  // (worked out by `legalisedByRefresh` before this call: `legalised`; absent → nothing listed)
  if (legalised) {
    diff.wouldMakeLegal = legalised.list
    if (legalised.error) diff.wouldMakeLegalError = legalised.error
    for (const line of wouldMakeLegalLines(legalised.list, { all, error: legalised.error })) lines.push(line)
  }
  return { diff, lines }
}

/** Issue #362 (ADR-0005) — the lines naming what a seed rule did NOT do this run: each hand
 *  fix it left alone (its own provenance, the stamp the rule would have written, and how to
 *  hand the entry back), and each token a glob rule newly matched (the rule's `from`,
 *  today's date and no reason — never the glob's date or reason). Printed under the
 *  `--force` diff on every run that meets one (a kept hand fix is not a change, so it does
 *  not make the diff "changed"), and with the seed warnings of a first `dna start`.
 *  Nothing when there is neither. */
export function seedRuleLines(draft, { all = false } = {}) {
  const fixes = draft.seedNotApplied ?? [], fresh = draft.globNewlyMatched ?? []
  const out = []
  const q = (s) => (s == null ? '(none)' : quoteForDisplay(s))
  const v = (x) => escapeInvisible(String(x))
  const where = (line) => (line ? ` (${draft.seedFile} line ${line})` : '')
  const prov = (e) => `from: ${v(e.from ?? 'code')}, at: ${e.at == null ? "dna's own date" : v(e.at)}, reason: ${q(e.reason || null)}`
  if (fixes.length) {
    // Issue #410 — under a glob only the `from` is the rule's stamp (`seedGovernance`); said when one is
    const underGlob = fixes.some((h) => isGlobRule(h.seedRule)) ? ' (under a glob rule, only its from: a glob stamps no at or reason of its own)' : ''
    out.push(`  ${fixes.length} hand fix${fixes.length === 1 ? '' : 'es'} kept — a seed rule governs an entry only while its from, its at (where the rule stamped one) and its reason are what the rule stamps${underGlob}; ${fixes.length === 1 ? 'this entry was' : 'these entries were'} edited, so the rule is not applied and the entry is kept as recorded:`)
    out.push(...capRows(fixes, (h) => `      ${v(h.rule)}: kept your hand fix (${prov(h.entry)})${h.line ? ` — line ${h.line} on disk` : ''}; seed rule "${v(h.seedRule)}"${where(h.seedLine)} not applied — it would stamp ${isGlobRule(h.seedRule) ? `from: ${v(h.stamp.from ?? 'code')} (a glob stamps no at or reason of its own)` : prov(h.stamp)}`, { all }))
    out.push('      to hand an entry back to its seed rule, set its `from:` to `code` in .dna/identity.yaml and run `dna start --force`')
  }
  // Issue #409 — each heading says what happened to its tokens: new on this run, or recorded
  // `from: code` before and now governed by the glob (which keeps its date when the `from`
  // does not change, so "today's date" would not be true of it).
  const freshRow = (g) => `      ${v(g.rule)}: glob "${v(g.seedRule)}"${where(g.seedLine)} → from: ${v(g.from)}, at: ${g.at}${g.reason ? `, reason: ${q(g.reason)} (the entry's own, kept)` : ''}${g.seedAt != null || g.seedReason != null ? ` (not the rule's${g.seedAt != null ? ` at: ${v(g.seedAt)}` : ''}${g.seedAt != null && g.seedReason != null ? ',' : ''}${g.seedReason != null ? ` reason: ${q(g.seedReason)}` : ''})` : ''}`
  const freshNew = fresh.filter((g) => g.kind !== 'claimed'), freshClaimed = fresh.filter((g) => g.kind === 'claimed')
  if (freshNew.length) {
    out.push(`  ${freshNew.length} token${freshNew.length === 1 ? '' : 's'} newly matched by a glob seed rule — recorded with the rule's from, today's date and no reason (a glob rule never back-dates a token that is new on this run):`)
    out.push(...capRows(freshNew, freshRow, { all }))
  }
  if (freshClaimed.length) {
    out.push(`  ${freshClaimed.length} token${freshClaimed.length === 1 ? '' : 's'} newly matched by a glob seed rule — recorded \`from: code\` before, now governed by the glob: given the rule's from and none of its at or reason (the date moves to today only when the from changes; a reason written on the entry is kept):`)
    out.push(...capRows(freshClaimed, freshRow, { all }))
  }
  if (fresh.length) {
    out.push(`      to give one the rule's date and reason, add an exact seed rule for it to ${draft.seedFile} (\`{"rule":"${v(fresh[0].rule)}","from":…,"at":…,"reason":…}\`) and run \`dna start --force\``)
  }
  return out
}

/** Issue #359 — the `--force` lines naming every entry whose REVIEW note changed: one per
 *  entry, what it was and what it is now, and why (the review rule's grounds, or the reason
 *  of the ignore that decided it). Nothing when nothing changed. */
export function formatReviewNoteChanges(changes, { all = false } = {}) {
  if (!changes.length) return []
  const label = { review: 'REVIEW', decided: 'decided by a ds-lint-ignore', none: 'no REVIEW' }
  const why = (c) => (c.to === 'review' ? ` (${c.why})` : c.to === 'decided' ? ` (${c.reasons.map((r) => JSON.stringify(r)).join('; ')})` : c.from === 'review' ? ' (nothing for dna to question: not listed by `dna doctor`)' : '')
  return [
    `  ${changes.length} REVIEW note${changes.length === 1 ? '' : 's'} changed — a REVIEW note now marks exactly the values \`dna doctor\` lists under unreviewed-values:`,
    ...capRows(changes, (c) => `      ${escapeInvisible(c.rule)}: ${label[c.from]} → ${label[c.to]}${why(c)}`, { all }),
  ]
}
