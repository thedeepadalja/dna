/**
 * dna allow — adopt a value directly into the ENFORCED section of `.dna/identity.yaml`,
 * with immediate effect on the next `dna check` (no `dna start`/`--force` re-run needed).
 *
 * Until this command existed, the only way to move a value from "observed, unreviewed"
 * (or simply absent) into the section that actually makes `dna check` treat it as legal
 * was hand-editing `identity.yaml` directly — and nothing in the tool told a user WHICH
 * section does that for a given axis (varies: `palette` for color, `scales.type` for
 * type, `scales.radius` for radius (#135), `scales.spacingScale` for spacing (#131),
 * `fonts` for a font family (#284)).
 *
 * Design choices, and why:
 *
 *   - Provenance shape: reuses the identity's existing `{ value, from, at, reason }` flow
 *     map verbatim (see start.mjs's `provLine`) rather than inventing a `by` field —
 *     `from` already IS the "who/what set authority" slot (start.mjs's seed mechanism
 *     already puts free text like "design" there), so `from: "dna allow"` marks the
 *     origin without adding a field nothing else reads. `reason` carries the required
 *     `--why` text — never a comment, so `dna check`/future tooling can read it back
 *     (see #130's finding that comment-only distinctions are invisible to the tool).
 *
 *   - decisions.jsonl: reuses `.dna/decisions.jsonl` directly — the SAME ledger
 *     `core/lint.mjs`'s `decide()` appends to, same `{ type: 'allow', rule, scope,
 *     reason }` shape severity-changes/ghost-token allows already use (see lint.mjs),
 *     same dedupe-by-`[type,rule,scope,reason]` key. No second ledger.
 *
 *   - `--force` survival — issue #139 fix, verified DIRECTLY per axis (see
 *     test/allow.test.mjs and test/force-preserve.test.mjs), not assumed: EVERY axis now
 *     behaves the same way, uniformly. An identity entry whose provenance is
 *     `from: "dna allow"` (or any non-"code" origin) is authoritative and is carried
 *     through `dna start --force` VERBATIM — both value AND full provenance
 *     (from/at/reason) — regardless of whether it's re-observed in the fresh source scan
 *     at re-extraction time, and independent of whether `provenanceSeed` is configured
 *     (see `core/start.mjs`'s `adoptedEntriesOf`/`adoptedProvLine`, which read this back
 *     off the identity file itself, not off any seed). If a value is genuinely no longer
 *     found in source, it still isn't discarded and isn't silently relabeled as a fresh
 *     `from: code` observation — it's kept and annotated with `ADOPTED_NOTE`
 *     (core/identity.mjs), so a human reviews the call rather than the tool making it
 *     silently in either direction. That note deliberately does not claim the value is
 *     unused: a static scan cannot see a colour held as data and rendered dynamically
 *     (issue #201). Confirmed directly across two consecutive
 *     `--force` runs (a genuine fixed point, not a one-time carry-over artifact).
 *
 *     Before this fix, this was NOT uniform: type/spacingScale's VALUE survived `--force`
 *     but its provenance silently reset to `from: code` (losing the `reason`), while
 *     radius/color's entry vanished entirely unless independently re-observed in source.
 *     Both gaps are closed the same way now, for all four axes.
 *
 *     spacingScale is the one axis whose bare `[a, b, c]` array literal has no room for
 *     per-value provenance — an adopted spacing value's from/at/reason lives in a
 *     sibling `scales.spacingScaleAdopted` block instead (same verbatim-survival
 *     guarantee); the array itself keeps its existing shape unchanged.
 *
 *   - `--as` and placement — issue #250. `--as <name>` names the entry on every axis
 *     (spacing included: it is the key in `spacingScaleAdopted`; `step-<px>` when
 *     omitted), a name already holding a different value is refused on every axis, and a
 *     run that writes nothing says the name was not applied. Every entry is inserted
 *     where `dna start` renders it (`writerInsertIndex`), in the writer's own spelling, so
 *     the next `--force` reproduces the file rather than moving the line.
 */
import { readProjectText, escapeName } from './safe-read.mjs'
import { makeDirFor, writeFileSafe } from './safe-write.mjs' // #653
import fs from 'node:fs'
import path from 'node:path'
import { RULE_SEVERITIES, loadConfig, ConfigNotFoundError, ConfigInvalidError, readJsonlTolerant, resolveLedgerPath, ledgerLabel, appendLinesChunked, createWriteGuard, writeErrorDetail, DEFAULT_CONFIG } from './lint.mjs'
import { readIdentity, parseIdentityText, entryPx, ADOPTED_NOTE, parseEntryLine, humanAnnotation, generatedAnnotation, mergeAnnotation, HUMAN_NOTE_SEP, splitLineComment, quoteValue, splitEol, withEol, eolClause, jsonForDisplay, escapeInvisible } from './identity.mjs'
// Issue #360 — `dna allow family`: the families a class resolves to, the config edit that
// keeps the file's formatting, the ADR-0002 consent flow, and the starter config `dna start`
// proposes when there is no config file.
import { COLOR_FAMILY_NAMES } from './resolvers.mjs'
import { appendToNestedArray } from './config-edit.mjs'
import { currentEngine } from './engine.mjs'
import { colourOpenByDefault } from './closed-axes.mjs' // #721 review
import { parseJsonText } from './json-text.mjs'
import { settleProposals, changedLines } from './consent.mjs'
import { configuredFamilies } from './backlog.mjs'
// #322 — identity text (an entry's name, a rule key, a value) printed for reading: invisible
// characters escaped. Text typed on this command line, and any command printed to copy, as written.
const shown = (x) => (x == null ? x : escapeInvisible(String(x)))
// Issue #250 — `dna allow` writes an entry WHERE `dna start` would render it, so the next
// `--force` reproduces the file instead of moving lines. Which entries the writer renders
// in its trailing "preserved" run is decided by `adoptedEntriesOf` against the live
// provenance seed; asking that same function (rather than re-deriving "is this adopted?"
// here) is what keeps the two from disagreeing about the order.
import { adoptedEntriesOf, loadSeed, KEY_LINE_NOTES, discoverStarterSources, starterConfigFor } from './start.mjs'
import { historySeed, SeedUnreadableError, seedPlace } from './seed.mjs'
// Issue #175 — the colour-form vocabulary is defined once, in core/color-forms.mjs. This
// file used to carry a byte-identical COPY of start.mjs's two regexes, which is exactly
// how `dna allow color` would have kept rejecting a form the extractor had learned.
import { isColorForm, isRelativeColorSyntax, RELATIVE_COLOR_REASON, COLOR_FORMS_HELP } from './color-forms.mjs'
import { colorKey, roundPx, DEFAULT_RADIUS_IDIOMS } from './model.mjs'
import { customPropName } from './custom-props.mjs'
import { fontStack, fontKey, fontEntryName } from './fonts.mjs'
// Issue #692 — where an allowed value is legal (`in`), read and written by one module
import { scopeArg, scopeOfEntry, filesUsingValue, inText, IN_FIELD, pathCovers } from './allow-scope.mjs'
import { flowSegments } from './identity.mjs'

const today = () => new Date().toISOString().slice(0, 10)
// #276 — the one quoting rule, shared with core/start.mjs and read back by `unquoteValue`
const yq = quoteValue
const indentOf = (line) => line.match(/^ */)[0].length

const AXES = new Set(['type', 'radius', 'color', 'spacing', 'font', 'family'])
// Issue #263 — an `--as` name is an identity KEY, and identity keys are token names: the
// rule is the ONE custom-property name rule (core/custom-props.mjs), the same one `dna
// start` writes keys with. This file used to have its own (`/^[a-z][a-z0-9-]*$/i`), so
// `--as my_token` was refused although `dna start` writes `my_token:` for `--my_token`
// (#262), and a declared `9lives` could never be re-adopted under its own name. One
// addition the shared rule does not make: a key may not START with `-`. `--as` is a
// separate shell argument, so a leading dash is far more often a mistyped flag than a
// name (`--as --why`), and no `dna allow` before this accepted one.
const validAsName = (name) => customPropName(`--${name}`) != null && !String(name).startsWith('-')
const AS_NAME_RULE = 'letters, digits, `_` and `-` (non-ASCII letters too), not starting with `-` — the names `dna start` writes as identity keys'

function fail(message) {
  return { code: 1, status: 'error', message }
}

// Issue #399 — a configured `provenanceSeed` that is a directory (or another non-file) or
// cannot be read: the failure, named, or null to go ahead. Asked BEFORE anything is written —
// the seed line is appended after identity.yaml, so finding out then would leave the adoption
// written and the seed unable to take its line. A seed file that does not exist is not a
// failure here (the append creates it, as it always did; the line it prints names the file).
function seedFailure(ROOT, cfg) {
  try { loadSeed(ROOT, cfg.provenanceSeed) } catch (e) {
    if (e instanceof SeedUnreadableError) return fail(`✗ ${e.message} — nothing was written`)
    throw e
  }
  return null
}

// Issue #444 — a configured seed file that does not exist and is OUTSIDE the project (`../x.jsonl`,
// or a path inside it that a symlink takes outside) is not created: dna writes inside the project
// only. Asked right before the first write of a run that is about to append a seed line (with the
// ledger check), so a run that writes nothing ("already legal") or no seed line (a lost decision
// recorded) is not stopped by it. #653: one that exists there is refused too — `provenanceSeed`
// comes from the config, a repository file, and a repository file cannot send dna's writes
// outside the repository (it is still READ there). The failure, or null to go ahead.
function outsideSeedRefusal(ROOT, cfg) {
  const place = seedPlace(ROOT, cfg.provenanceSeed)
  if (!place?.outside) return null
  // "through a symlink" only for a path that is inside the project as written
  const lexical = path.relative(path.resolve(ROOT), path.resolve(ROOT, cfg.provenanceSeed))
  const written = lexical === '..' || lexical.startsWith(`..${path.sep}`) || path.isAbsolute(lexical)
  const via = written ? ` (${escapeName(place.real)})` : ` (through a symlink: it resolves to ${escapeName(place.real)})`
  if (place.exists) return fail(`✗ provenanceSeed ${escapeName(JSON.stringify(cfg.provenanceSeed))} is outside the project${via} — dna will not append to it: a path in the config cannot send dna's writes outside the repository; copy the seed into the project and point provenanceSeed there\n  Nothing was written: .dna/identity.yaml, the decision ledger and the seed are unchanged.`)
  return fail(`✗ provenanceSeed ${escapeName(JSON.stringify(cfg.provenanceSeed))} is outside the project — dna will not create it; create it yourself or point it inside the project\n  The file does not exist${via}. Nothing was written: .dna/identity.yaml, the decision ledger and the seed are unchanged.`)
}

// Issue #263 — the last check before `dna allow` writes identity.yaml: the text about to
// be written is read with the identity's own parser, and the entry must come back under
// the rule it was written as. The name rule above is what makes this pass; this is what
// makes "allow never writes a key the reader cannot read back" a property of the code
// rather than of two rules staying in step. Returns the failure, or null to go ahead.
export function unreadableKey(lines, rule, name) {
  if (Object.hasOwn(parseIdentityText(lines.join('\n')).entriesByRule, rule)) return null
  return fail(`✗ dna allow: the identity reader does not read "${name}" back as the key of ${rule} — nothing was written. Pick a different --as name.`)
}

// Find the first line at or below `atOrBelowIndent` after `start` — i.e. "where does
// this block end" — skipping blank lines (which carry no indentation signal).
function blockEnd(lines, start, atOrBelowIndent) {
  for (let i = start + 1; i < lines.length; i++) {
    if (!lines[i].trim()) continue
    if (indentOf(lines[i]) <= atOrBelowIndent) return i
  }
  return lines.length
}
// Issue #259 — a top-level key line may carry a trailing comment (`scales:   # ours`):
// `dna start --force` now writes a hand comment there back, so this must find the line
// with one on it. Matched through the same comment split the parser uses.
function findTopLevel(lines, key) {
  return lines.findIndex((l) => indentOf(l) === 0 && splitLineComment(l).code.trim() === `${key}:`)
}
// A key at `indent` inside [start, end) — e.g. `scales.type:` (indent 2) or
// `scales.radius:` (indent 2), matching either `key:` alone or `key:   # trailing note`.
function findKeyIn(lines, start, end, indent, key) {
  for (let i = start + 1; i < end; i++) {
    if (indentOf(lines[i]) !== indent) continue
    const trimmed = lines[i].trim()
    if (trimmed === `${key}:` || trimmed.startsWith(`${key}:`) && /^\s*#/.test(trimmed.slice(key.length + 1))) return i
  }
  return -1
}

// A key at `indent` inside [start, end) written INLINE, e.g. `  spacingScale: [4, 8, 16]`
// — distinct from findKeyIn, which only matches a bare block-header `key:` (optionally
// followed by a trailing `# comment`) and deliberately does NOT match `key: <value>` on
// the same line. `dna start` always writes spacingScale as a single inline array literal
// (see start.mjs), never as a block header, so this is the correct matcher for it. Kept
// separate from findKeyIn rather than folded in, since findKeyIn's block-header-only
// contract is relied on elsewhere (scales.type/scales.radius/palette) and must not change.
function findInlineArrayKeyIn(lines, start, end, indent, key) {
  for (let i = start + 1; i < end; i++) {
    if (indentOf(lines[i]) !== indent) continue
    const trimmed = lines[i].trim()
    if (trimmed.startsWith(`${key}: [`)) return i
  }
  return -1
}

// A key at `indent` inside [start, end) written as an inline ENTRY — `  spacing: { value:
// "4", … }` — which neither matcher above finds: `findKeyIn` wants a bare block header and
// `findInlineArrayKeyIn` wants `key: [`. Issue #250: the spacing branch looked the grid
// line up with `findKeyIn`, never found it, and fell back to the END of the `scales:`
// block — so `spacingScale`/`spacingScaleAdopted` landed below `radiusIdioms` instead of
// right under `spacing:`, where `dna start` writes them.
function findInlineEntryKeyIn(lines, start, end, indent, key) {
  for (let i = start + 1; i < end; i++) {
    if (indentOf(lines[i]) !== indent) continue
    if (parseEntryLine(lines[i])?.key === key) return i
  }
  return -1
}

// Issue #250 — where `dna start` would render a preserved entry named `name` inside the
// block whose entry lines sit at `indent` in (blockIdx, blockEndIdx). The writer emits a
// block as: freshly extracted entries first, then every preserved (non-`code`, not
// seed-governed) entry sorted by `localeCompare` (core/start.mjs). `dna allow` used to
// append at the end of the block, which is the writer's position only for the name that
// sorts last — any other name was moved by the next `--force`, and the moved line was
// then reported as a possible dropped note. `preservedNames` is the writer's own answer
// (`adoptedEntriesOf`) to which of the block's entries belong to that trailing run.
function writerInsertIndex(lines, blockIdx, blockEndIdx, indent, name, preservedNames) {
  for (let i = blockIdx + 1; i < blockEndIdx; i++) {
    if (indentOf(lines[i]) !== indent) continue
    const key = parseEntryLine(lines[i])?.key
    if (key != null && preservedNames.has(key) && key.localeCompare(name) > 0) return i
  }
  return blockEndIdx
}

// Issue #250 — `--as` on a run that writes nothing. The value is already legal, so no
// entry is written and the name the user asked for is not recorded anywhere. That used to
// be silent; it is now stated, with the name that does hold the value when there is one.
function asNotApplied(as, holder, where) {
  if (as == null || as === holder) return ''
  return `\n  --as "${as}" was not applied: ${holder != null ? `the value is already recorded as "${shown(holder)}" in ${where}` : `the value is already in ${where}, which carries no name for it`}. Rename that entry by hand in .dna/identity.yaml if you want a different name.`
}

// Issue #258 — "already legal" used to mean "the value is somewhere on the axis", and
// then `dna allow` wrote nothing. That was the right answer only while a value on the
// scale stayed there. Since #240 (type) and #258 (spacing) every extracted value is
// re-derived on `--force`, as palette and radius always were — so a value that is on the
// scale only because source declares or uses it today (or because someone typed it into
// the bare `spacingScale` array) is removed the day source stops, and the one command
// documented as "make this value durable" refused to record it. The no-op is now kept
// for exactly one case: a PRESERVED entry already holds the value (`adoptedEntriesOf` —
// the same question `dna start` asks when it decides what survives). Anything else is
// recorded as an adoption, and the message says the value was on the scale without one.
function heldWithoutAdoption(what, where, holder) {
  return `\n  ${what} was already ${where}${holder != null ? ` (as "${shown(holder)}")` : ''}, but without an adoption — only as an extracted or hand-typed value, which a \`dna start --force\` removes once source no longer declares or uses it. It is recorded as adopted now.`
}

// An extracted entry that already carries the requested name AND the requested value
// becomes the adopted entry: its line is taken out of the block and handed back
// re-attributed (`from: "dna allow"`, today's date, the given reason), for the caller to
// insert where the writer renders adopted entries. A tier annotation and a hand-written
// trailing comment are kept; a generated review note (`# seen 3×`, `# declared`) is not —
// it described an extracted entry, and the next `dna start --force` writes the right one.
// #692 review — an allow never makes a value less legal than it was: an entry taken here is legal
// in every file (recorded from the code, declared, or adopted with no `in` / `in: "*"`), so with no
// `--in` it stays every file (`kept`); only an explicit `--in` narrows it (`narrowed`), said.
function takeForAdoption(lines, blockIdx, blockEndIdx, indent, name, why, req = null) {
  for (let i = blockIdx + 1; i < blockEndIdx; i++) {
    if (indentOf(lines[i]) !== indent) continue
    const parsed = parseEntryLine(lines[i])
    if (parsed?.key !== name || !parsed.entry) continue
    const e = parsed.entry
    const tier = e.tier ? `, tier: ${e.tier}${e.resolves ? `, resolves: ${yq(String(e.resolves))}` : ''}` : ''
    const note = humanAnnotation(parsed.comment)
    const everyFile = !scopeOfEntry(e)?.paths
    const kept = everyFile && !!req && !req.explicit
    const scope = kept ? { everywhere: true } : req?.scope ?? null
    lines.splice(i, 1)
    return {
      line: `${' '.repeat(indent)}${name}: { value: ${yq(String(e.value))}${tier}, from: ${yq('dna allow')}, at: ${today()}, reason: ${yq(why)}${inField(scope)} }${note ? `   # ${note}` : ''}`,
      scope,
      kept: kept ? { from: e.from ?? 'code' } : null,
      narrowed: everyFile && !!req?.explicit && !!req.scope?.paths,
      // What the entry said before — the `from`/`at`/`reason` this adoption overwrites.
      replaced: { from: e.from ?? null, at: e.at != null ? String(e.at) : null, reason: e.reason ?? null },
    }
  }
  return null
}

// What an in-place adoption did, said in the command's own output — it rewrites a line
// the human already had, and a rewrite that is not named is a silent one.
//   - Always: the entry was re-attributed rather than written twice.
//   - On the axes where source can declare a name (palette, type — `declarable`): what
//     that means when it does (the entry stops following the declaration, and
//     `dna start --force` reports the name as shadowed from then on), with the way out.
//   - When the entry carried a `reason`, or a `from` other than `code` (recorded by hand,
//     or stamped by a provenance-seed rule): the provenance this adoption replaced, both
//     sides named, in the wording `dna start --force` uses when a seed rule replaces a
//     recorded reason. The same three fields go into the decisions-ledger entry
//     (`replaced`), so the committed record holds them after the file no longer does.
function inPlaceNote(rule, taken, why, { declarable = false } = {}) {
  if (!taken) return ''
  const r = taken.replaced
  const q = jsonForDisplay // (#322: an invisible character in a reason is printed escaped)
  const had = [`from: ${r.from ?? 'code'}`, r.at ? `at: ${r.at}` : null, r.reason != null ? `reason: ${q(r.reason)}` : null].filter(Boolean).join(', ')
  const notable = r.reason != null || (r.from != null && r.from !== 'code')
  return `\n  ${shown(rule)} already held this value: that entry was re-attributed in place, not written a second time.` +
    (notable ? `\n    ! ${shown(rule)}: recorded provenance { ${had} } replaced by this adoption → { from: "dna allow", at: ${today()}, reason: ${q(why)} } (the previous values are kept in the decisions ledger entry, under \`replaced\`)` : '') +
    (!declarable ? '' : `\n  If source declares this name, the entry no longer follows that declaration — an adopted entry keeps its recorded value — and every later \`dna start --force\` reports it as a declared name shadowed by an adopted entry. To keep both the declared token and a durable copy, adopt under a different \`--as\` name instead.`)
}
const replacedField = (taken) => (taken ? { replaced: taken.replaced } : {})

function provenanceLine(name, value, indent, by, why, scope = null) {
  const pad = ' '.repeat(indent)
  return `${pad}${name}: { value: ${yq(String(value))}, from: ${yq(by)}, at: ${today()}, reason: ${yq(why)}${inField(scope)} }`
}

// ---------------------------------------------------------------------------------------
// Issue #692 — the files an allowed value is legal in (core/allow-scope.mjs).
//
//   - `--in <file or folder>` (repeatable, or comma-separated): those paths, each checked to
//     exist inside the project;
//   - `--everywhere`: every file, written as `in: "*"` so the choice is on the line;
//   - neither: the files `dna check` scans that use the value now — the files of the findings.
//     None: refused, with the two flags. A one-off exception is the common case, so the default
//     is scoped.
//
// An entry that already holds the value keeps it once: a request its `in` already covers writes
// nothing (said, with where it is legal); one it does not cover widens the entry's `in` in place
// (the union, or `*`), and the decision ledger records the widening with its reason.
// ---------------------------------------------------------------------------------------
const inField = (scope) => (scope ? `, ${IN_FIELD}: ${yq(inText(scope))}` : '')
const whereText = (scope) => (scope.everywhere ? 'every file' : scope.paths.join(', '))
const scopeData = (scope) => ({ [IN_FIELD]: inText(scope) })
// (the scope lines go right under the command's first line, never at the end of a long message)
const withScopeLines = (msg, req) => { if (!req) return msg; const i = msg.indexOf('\n'); return i === -1 ? `${msg}${scopeClause(req)}` : `${msg.slice(0, i)}${scopeClause(req)}${msg.slice(i)}` }
// #692 review — the two lines for an entry that was legal in every file before this allow
const keptLine = ({ rule, from }) => `${shown(rule)} was legal in every file (${from === 'code' ? 'recorded from the code' : from === 'dna allow' ? 'an allow for every file' : `from: ${from}`}), so it stays legal in every file (\`in: "*"\`): an allow never makes a value less legal. To limit it to some files, run this again with --in <file or folder>.`
const tightenLine = (rule, scope, outside) => `⚠ this tightens ${shown(rule)}: it was legal in every file, and is now legal only in ${whereText(scope)}. ${outside == null ? 'Other files using it will now be findings.' : outside.length ? `${outside.length} other file${outside.length === 1 ? '' : 's'} using it will now be findings: ${outside.slice(0, 5).join(', ')}${outside.length > 5 ? ` and ${outside.length - 5} more` : ''}.` : 'No other file uses it now.'}`
// the files that use the value now (a use on an ignored line does not count) and `scope` does not cover; null when not read
async function outsideOf(ROOT, cfg, axis, value, scope) {
  try {
    const { using } = await filesUsingValue(ROOT, cfg, axis, value)
    return using.filter((f) => !scope.paths.some((p) => pathCovers(p, f)))
  } catch { return null }
}
const BASIS_WORDS = { staged: 'the staged files that use it', changed: 'the changed files that use it', all: 'the files that use it now' }
const scopeClause = (req) => {
  const { scope, defaulted = null, missing = [], outsideChange = [], ignoredOnly = [], kept = null, tighten = null } = req
  const lines = []
  if (kept) return `\n  ${keptLine(kept)}`
  if (scope.everywhere) lines.push('legal in every file (--everywhere: `in: "*"` on the entry).')
  else lines.push(`legal in ${whereText(scope)} only${defaulted ? ` — ${BASIS_WORDS[defaulted]}` : ''} (\`in\` on the entry); in any other file it stays a finding that names where it is allowed. To allow it in more files: --in <file or folder>; in every file: --everywhere.`)
  if (tighten) lines.push(tighten)
  // #692 review — what the default took in beyond the change, and what it left out, each on its own line
  if (outsideChange.length) lines.push(`⚠ no staged or changed file uses it, so the default took every file that does — none of them is in a change: ${outsideChange.join(', ')}. If that is wider than meant, run it again with --in <file>.`)
  if (ignoredOnly.length) lines.push(`not included: ${ignoredOnly.join(', ')} (every use there is on a line a ds-lint-ignore covers)`)
  if (missing.length) lines.push(`not in the project yet (recorded as given): ${missing.join(', ')}`)
  return lines.map((l) => `\n  ${l}`).join('')
}

async function requestedScope(ROOT, cfg, { axis, value, shown: shownValue, inPaths, everywhere }) {
  const given = (inPaths ?? []).flatMap((x) => String(x).split(',')).map((x) => x.trim())
  if (everywhere && given.length) return { failure: fail(`✗ dna allow ${axis} ${shownValue}: --in and --everywhere both given — name the files (--in) or every file (--everywhere), not both. Nothing written.`) }
  if (everywhere) return { scope: { everywhere: true }, explicit: true }
  if (given.length) {
    const paths = [], missing = []
    for (const raw of given) {
      const r = scopeArg(ROOT, raw)
      if (r.problem) return { failure: fail(`✗ dna allow ${axis} ${shownValue}: ${r.problem}. Nothing written.`) }
      if (!paths.includes(r.path)) paths.push(r.path)
      if (r.missing) missing.push(r.path)
    }
    return { scope: { paths }, missing, explicit: true }
  }
  const { files, basis, outsideChange, ignoredOnly, notRead } = await filesUsingValue(ROOT, cfg, axis, value)
  const unread = notRead.length ? ` (${notRead.length} file${notRead.length === 1 ? '' : 's'} could not be read: ${notRead.slice(0, 3).map((n) => n.file).join(', ')}${notRead.length > 3 ? ', …' : ''})` : ''
  const onlyIgnored = ignoredOnly.length ? ` (${ignoredOnly.join(', ')} use${ignoredOnly.length === 1 ? 's' : ''} it only on lines a ds-lint-ignore covers)` : ''
  if (!files.length) return { failure: fail(`✗ dna allow ${axis} ${shownValue}: no file dna checks uses it now${onlyIgnored}${unread}, so there is no file to allow it in by default. Name where it is allowed: --in <file or folder> (repeat it for more), or allow it in every file: --everywhere. Nothing written.`) }
  return { scope: { paths: files }, defaulted: basis, outsideChange, ignoredOnly }
}

/** What to do with an entry that already holds the value: `{ held }` (its `in` covers the
 *  request: `everywhere` or the scope) or `{ widen, was }` (the `in` to write). */
function scopeDecision(entry, reqFull) {
  const req = { ...reqFull.scope, explicit: reqFull.explicit }
  const hs = scopeOfEntry(entry)
  if (!hs || hs.everywhere) return reqFull.explicit && reqFull.scope.paths ? { narrow: reqFull.scope, was: { everywhere: true } } : { held: { everywhere: true }, legacy: !hs }
  if (req.everywhere) return { widen: { everywhere: true }, was: hs }
  const covered = (p) => hs.paths.some((h) => h === p || (h.endsWith('/') && p.startsWith(h)))
  const missing = req.paths.filter((p) => !covered(p))
  if (!missing.length) return { held: { paths: hs.paths } }
  return { widen: { paths: [...hs.paths, ...missing] }, was: hs }
}

/** `line` with its `in` field set to `text` (the other fields and the comment as they were), or
 *  null when the line is not one flow map dna can rewrite. */
function withInField(line, text) {
  const { code, comment } = splitLineComment(line)
  const c = code.trimEnd()
  const walk = flowSegments(c)
  if (!walk?.closed || walk.after !== '') return null
  const parts = walk.segs.filter((g) => g.text !== '' && g.key !== IN_FIELD).map((g) => g.text)
  return `${c.slice(0, c.indexOf('{'))}{ ${[...parts, `${IN_FIELD}: ${yq(text)}`].join(', ')} }${comment != null ? `   # ${comment}` : ''}`
}

/** Widen the `in` of the entry `name` under `rule` (it holds the value) to `d.widen`: the line
 *  rewritten in place, read back, and the decision recorded. */
async function widenScope({ ROOT, cfg, identity, lines, writeIdentity, rule, ledgerRule, scopeValue, what, why, d, asNote = '', axis, value }) {
  const lineNo = identity.entryLines?.[rule]
  const to = d.widen ?? d.narrow
  const text = inText(to)
  const next = lineNo != null ? withInField(lines[lineNo - 1], text) : null
  if (next == null) return fail(`✗ dna allow: ${shown(rule)} already holds ${what} for ${whereText(d.was)}, and its line in .dna/identity.yaml is not one dna can rewrite — add the files to its \`in\` by hand (\`in: "${text}"\`). Nothing written.`)
  lines[lineNo - 1] = next
  const back = parseIdentityText(lines.join('\n')).entriesByRule?.[rule]
  if (back?.[IN_FIELD] !== text) return fail(`✗ dna allow: the identity reader does not read ${shown(rule)}'s \`in\` back as written — nothing was written. Edit its \`in\` by hand: \`in: "${text}"\`.`)
  const ledgerBlocked = ledgerProblem(ROOT, cfg)
  if (ledgerBlocked) return ledgerBlocked
  writeIdentity()
  const recorded = appendDecision(ROOT, cfg, { type: 'allow', rule: ledgerRule, scope: scopeValue, reason: why, ...scopeData(to), ...(d.narrow ? { narrowed: inText(d.was) } : { widened: inText(d.was) }) }, { held: `${shown(rule)}'s \`in\` was ${d.narrow ? 'narrowed' : 'widened'} in .dna/identity.yaml` })
  if (recorded.failure) return recorded.failure
  // #692 review — narrowing is asked for with --in only, and said plainly, with the files it leaves out
  if (d.narrow) return { code: 0, status: 'pass', message: `✓ narrowed — ${shown(rule)} = ${what}, by --in (immediate effect on \`dna check\`).\n  ${tightenLine(rule, d.narrow, await outsideOf(ROOT, cfg, axis, value, d.narrow))}${asNote}\n  decision recorded → ${ledgerLabel(ROOT, cfg, recorded.path)}` }
  const dropped = d.was.problems?.length ? `\n  ! its \`in\` held ${d.was.problems.length} path${d.was.problems.length === 1 ? '' : 's'} dna does not read (${d.was.problems.map((x) => JSON.stringify(x.path)).join(', ')}): not written back.` : ''
  return { code: 0, status: 'pass', message: `✓ widened — ${shown(rule)} already held ${what} for ${whereText(d.was)}; it is now legal in ${whereText(d.widen)} (immediate effect on \`dna check\`).${dropped}${asNote}\n  decision recorded → ${ledgerLabel(ROOT, cfg, recorded.path)}` }
}

/** The no-op answer for an entry whose `in` already covers the request. */
const heldScopeText = (d) => (d.held.everywhere ? `\n  It is legal in every file${d.legacy ? ' (the entry has no `in`: it predates 0.2.43, when every allow was for every file — `dna doctor` lists these)' : ''}.` : `\n  It is legal in ${whereText(d.held)} (\`in\` on the entry), which covers the files asked for.`)

// Append a matching seed entry (issue #136's `--force`-survival mitigation) when the
// project has opted into `provenanceSeed` — see module comment above for exactly what
// this does and does not guarantee.
// Issue #334 — written through `dna check`'s write guard (#279, `createWriteGuard`), and
// APPENDED (`appendLinesChunked`: the same bytes the whole-file rewrite produced, a newline
// first when the file ends part-way through a line) so a failed write can never leave the
// human's seed file shorter than it was. Returns null, or the failure as `{ label, detail,
// line }` for the caller to name — the run then exits 1 and never claims the seed was written.
// Issue #351 — and a seed line that WAS written is named too: `{ written: label }`, said by
// `seedWrittenLine` under the ledger line (a seed append nobody was told about is a silent
// write). `null` only when no seed is configured.
function appendSeedIfConfigured(ROOT, cfg, rule, why) {
  if (!cfg.provenanceSeed) return null
  const p = path.resolve(ROOT, cfg.provenanceSeed)
  const entry = JSON.stringify({ rule, from: 'dna allow', at: today(), reason: why })
  const guard = createWriteGuard(ROOT)
  const r = path.relative(ROOT, p)
  // #444 — a seed outside the project (through a symlink too) is named by its real path, and as outside
  const place = seedPlace(ROOT, cfg.provenanceSeed)
  const label = place?.outside ? place.real : r.startsWith('..') || path.isAbsolute(r) ? p : r
  const existed = fs.existsSync(p) // #399 — a configured seed that was not there is created by the append: said
  if (guard.write(p, 'seed', () => appendLinesChunked(p, [entry], undefined, { root: ROOT }))) return { written: label, ...(existed ? {} : { created: true }), ...(place?.outside ? { outside: String(cfg.provenanceSeed) } : {}) }
  const w = guard.failures[0]
  return { label, detail: w.detail, line: entry, bytesAdded: w.bytesAdded, partialLine: w.partialLine, linesWritten: w.linesWritten }
}
// Issue #351 — the line naming a seed append that worked, under `decision recorded → …`
// ('' when no seed is configured or the append failed: that has its own named failure).
const seedWrittenLine = (seed) => seed?.written != null ? `\n  seed line appended → ${seed.written}${seed.created ? ' (the file did not exist, so it was created with this one line)' : ''}${seed.outside != null ? ` (outside the project: provenanceSeed ${JSON.stringify(seed.outside)})` : ''}` : ''
// The failed seed write, said after what DID happen (the adoption, and the decision when it
// was recorded): one named line saying what reached the seed, then the line to add by hand.
// Review round 1 — a full disk can take PART of the line: the file then ends in those bytes
// with no newline, and appending the line straight on would glue the two into one
// malformed line. Said in `appendDecision`'s words for the same case.
function seedFailureText(f, recorded) {
  const n = f.bytesAdded
  const where = f.partialLine && n
    ? `The failed write left ${n} byte${n === 1 ? '' : 's'} of the line at the end of ${f.label}, a partial line with no newline: add the line below on a NEW line after it (or replace that partial line with it), so the two are not glued into one malformed line.`
    : f.linesWritten >= 1
      ? `The line may have reached ${f.label} in full before the write failed: check its last line, and add the line below only if it is not there.`
      : `No part of the line was written to ${f.label}${n ? ' (only the newline put before it, after a last line that had none)' : ''}: add the line below to it by hand.`
  return `✗ dna allow: the value was adopted in .dna/identity.yaml${recorded ? ` and the decision recorded in ${recorded}` : ''}, but the provenance seed ${f.label} could not be written (${f.detail}). ${where} The adopted entry survives \`dna start --force\` without the seed line. The line:\n  ${f.line}`
}

// The run's result once the seed append has been tried: unchanged when it worked (or no seed
// is configured); otherwise exit 1, with what did happen kept and the seed failure named last.
// Issue #351 — when the seed line was written but the decision could not be recorded (the
// result is already an error), the seed line is named after that error.
const withSeedFailure = (result, seed, recorded) =>
  seed && seed.written == null ? { ...result, code: 1, status: 'error', message: `${result.message}\n${seedFailureText(seed, recorded)}` }
    : seed?.written != null && result.code !== 0 ? { ...result, message: `${result.message}${seedWrittenLine(seed)}` }
      : result

const decisionsPathOf = (ROOT, cfg) => resolveLedgerPath(ROOT, cfg.decisionsFile || `${cfg.ledgerDir || '.dna'}/decisions.jsonl`)
const ioDetail = writeErrorDetail // (#334: the one formatting of a failed write, core/lint.mjs)

/** Issue #334 — "already legal" because a preserved entry holds the value. When that entry
 *  was written by `dna allow` (`from: "dna allow"`) and the decision ledger holds no `allow`
 *  decision for its rule, the decision was lost (#279: the ledger append failed after
 *  identity.yaml was written, or the line was removed since). The re-run records it, with the
 *  reason identity.yaml holds for the entry, and says so — instead of answering "already
 *  legal" with nothing written. Ledgers are keyed by `[type, rule, scope, reason]`; "has a
 *  decision" here asks only `type` and `rule` (and, for spacing, whose one rule covers every
 *  px, the px), so a re-run with a different `--why` never writes a second decision for an
 *  adoption the ledger already records. Returns null when there is nothing to do (the
 *  ledger has the decision, the entry was not written by `dna allow`), else `{ result }`. */
function recordLostDecision(ROOT, cfg, { rule, scope, entry, why, sameScope, legal, asNote }) {
  if (entry?.from !== 'dna allow') return null
  const decisionsPath = decisionsPathOf(ROOT, cfg)
  const label = ledgerLabel(ROOT, cfg, decisionsPath)
  let existing
  try { existing = readJsonlTolerant(decisionsPath).entries } catch (e) {
    return { result: { code: 0, status: 'no-op', message: `${legal} No entry written.${asNote}\n  ⚠ could not read ${label} (${ioDetail(ROOT, e)}) to check that this adoption's decision is recorded there.` } }
  }
  if (existing.some((d) => d.type === 'allow' && d.rule === rule && (!sameScope || sameScope(d.scope)))) return null
  const blocked = ledgerProblem(ROOT, cfg, { adoptedRule: rule })
  if (blocked) return { result: blocked }
  const reason = entry.reason != null ? String(entry.reason) : why
  const recorded = appendDecision(ROOT, cfg, { type: 'allow', rule, scope, reason, ...(entry.at != null ? { adoptedAt: String(entry.at) } : {}) })
  if (recorded.failure) return { result: recorded.failure }
  const otherWhy = reason !== why ? `\n  It is recorded with the reason .dna/identity.yaml holds for ${shown(rule)} (${jsonForDisplay(reason)}); the --why given here was not used. To change the reason, edit the entry's \`reason\` by hand.` : ''
  return { result: { code: 0, status: 'pass', message: `${legal} No entry written to .dna/identity.yaml.${asNote}\n  ${shown(rule)} was adopted by \`dna allow\`, but ${label} held no decision for it (an earlier \`dna allow\` could not record it, or the line was removed): the decision is recorded now → ${label}${otherWhy}` } }
}

/** Issue #279 (review F5) — the decision ledger checked BEFORE identity.yaml is touched: it
 *  must be readable (its entries de-duplicate the new one) and writable. A ledger that is
 *  not is one named line and exit 1, and nothing is adopted — an adoption whose reason
 *  cannot be recorded is exactly the invisible decision `--why` exists to prevent. `null`
 *  when the ledger is fine (or does not exist yet and its directory can be made). */
function ledgerProblem(ROOT, cfg, { adoptedRule = null, heldBy = null } = {}) {
  const decisionsPath = decisionsPathOf(ROOT, cfg)
  const label = ledgerLabel(ROOT, cfg, decisionsPath)
  // #334 review — on the re-run that records a lost decision the value IS adopted (by the
  // earlier run), so "nothing was adopted" would be false: that path says what is true.
  // #361 — `heldBy` says it for a family, which the config holds, not the identity.
  const refuse = (verb, e) => ({ code: 1, status: 'error', message: adoptedRule != null || heldBy != null
    ? `✗ dna allow: ${heldBy ?? `the value is already adopted in .dna/identity.yaml (${shown(adoptedRule)})`}, but its missing decision could not be recorded: could not ${verb} ${label} (${ioDetail(ROOT, e)}). Nothing was written. Make the ledger readable and writable, then run the same command again.`
    : `✗ dna allow: could not ${verb} ${label} (${ioDetail(ROOT, e)}) — nothing was adopted and nothing recorded; .dna/identity.yaml is unchanged. Make the ledger readable and writable, then run the same command again.` })
  try { makeDirFor(ROOT, decisionsPath) } catch (e) { return refuse('write', e) } // #653: contained (or the user's ledger directory)
  try { readJsonlTolerant(decisionsPath) } catch (e) { return refuse('read', e) }
  try { fs.accessSync(fs.existsSync(decisionsPath) ? decisionsPath : path.dirname(decisionsPath), fs.constants.W_OK) } catch (e) { return refuse('write', e) }
  return null
}

/** `{ path }`, or `{ failure }` when the append itself failed after the check above passed
 *  (a disk filling up): identity.yaml has the adoption by then, so the failure says so and
 *  hands over the exact line to add — the decision is never claimed as recorded.
 *  Review F6 — and it says what the failed append left behind: a ledger whose size changed
 *  now ends in part of a line, and the line handed over must go on a new line after it, or
 *  the two are glued into one malformed line. Issue #334 — re-running the same `dna allow`
 *  records it (`recordLostDecision`), and the message says so. */
function appendDecision(ROOT, cfg, entry, { held = 'the value was adopted in .dna/identity.yaml' } = {}) {
  const decisionsPath = decisionsPathOf(ROOT, cfg)
  const keyOf = (d) => [d.type, d.rule, d.scope, d.reason].join('|')
  const line = JSON.stringify({ ts: new Date().toISOString(), ...entry })
  const sizeOf = () => { try { return fs.statSync(decisionsPath).size } catch { return null } }
  const before = sizeOf()
  try {
    // Issue #197 — same shared tolerant reader as core/lint.mjs: a malformed line (git
    // conflict marker, hand-edit) must not crash `dna allow`, and dedupe runs over the
    // parseable entries only. The malformed line itself is left untouched in the file —
    // `dna allow` only ever appends here, never rewrites.
    const { entries: existing } = readJsonlTolerant(decisionsPath)
    const known = new Set(existing.map(keyOf))
    if (known.has(keyOf(entry))) return { path: decisionsPath } // already recorded, don't duplicate
    // #279 — the same append as `dna check`'s: a ledger ending part-way through a line gets
    // a newline first, so the new entry is never glued onto it
    appendLinesChunked(decisionsPath, [line], undefined, { root: ROOT }) // #653
    return { path: decisionsPath }
  } catch (e) {
    const after = sizeOf()
    const left = before != null && after != null && after > before ? after - before : 0
    const label = ledgerLabel(ROOT, cfg, decisionsPath)
    const where = left
      ? `The failed write left ${left} byte${left === 1 ? '' : 's'} of it at the end of ${label}, a partial line with no newline: add the line below on a NEW line after it (or replace that partial line with it), so the two are not glued into one malformed line.`
      : `Nothing was written to ${label}: add the line below to it by hand.`
    // (#361: on every axis now, `family` included — a family the config lists with no decision
    // in the ledger is recorded by the re-run)
    const rerun = ' Or run the same `dna allow` again once the ledger can be written: it finds the adoption with no decision and records it.'
    return { failure: { code: 1, status: 'error', message: `✗ dna allow: ${held}, but the decision could not be recorded in ${label} (${ioDetail(ROOT, e)}). ${where}${rerun} The line, with its reason:\n  ${line}` } }
  }
}

export async function runAllow(opts = {}) {
  // Issue #276 — a file that mixed CRLF and LF line endings is written back as LF; the
  // command says so (an all-CRLF file keeps CRLF, an all-LF file keeps LF: nothing to say).
  const io = { mixedEol: 0 }
  const result = await allowOnce(opts, io)
  if (io.mixedEol && result?.message) result.message += `\n  ⚠ .dna/identity.yaml: ${eolClause(io.mixedEol)}`
  return result
}

async function allowOnce({ root = process.cwd(), axis, valueArg, as, why, configPath, yes = false, ask = null, log = console.log, inPaths = [], everywhere = false } = {}, io) {
  const ROOT = root

  if (!axis || !AXES.has(axis)) return fail(`✗ usage: dna allow <type|radius|color|spacing|font|family> <value> [--as <name>] --why "<reason>"\n  unknown axis: ${JSON.stringify(axis)}`)
  if (valueArg == null || valueArg === '') return fail(`✗ dna allow ${axis}: missing <value> argument`)
  // #136's own design law, restated from decisions.jsonl's rationale (MAINTAINERS.md
  // §8): a trust decision without a reason is invisible context to the next person who
  // reads it. Required, not merely encouraged — fail safely, no partial write.
  if (!why || !why.trim()) return fail(`✗ dna allow ${axis} ${valueArg}: --why is required — a trust decision without a reason is invisible to the next person who reads identity.yaml.\n  example: dna allow ${axis} ${valueArg} --why "explain why this is an intentional, adopted value"`)
  // #291 — the `--why "…"` a finding or a doctor line prints is a placeholder to replace.
  if (/^["'“]?(?:…|\.\.\.)["'”]?$/.test(why.trim())) return fail(`✗ dna allow ${axis} ${valueArg}: --why "${why.trim()}" is the placeholder, not a reason — say why this value is intentional.`)
  // #692 — a colour family is kept by the config's allowedFamilies, which every file reads: no `in`
  if (axis === 'family' && inPaths?.length) return fail(`✗ dna allow family ${valueArg}: --in does not apply to a colour family — it is kept in the ds-lint config's allowedFamilies, which every file reads. Allow the shade's colour instead (dna allow color <value> --as <name> --in <file>), or allow the family in every file without --in. Nothing written.`)
  if (axis === 'family') return allowFamily({ ROOT, valueArg, as, why, configPath, yes, ask, log }, io)
  if ((axis === 'radius' || axis === 'color') && !as) return fail(`✗ dna allow ${axis} ${valueArg}: --as <name> is required for ${axis} — this axis is keyed by name (identity.${axis === 'color' ? 'palette' : 'scales.radius'}.<name>).`)
  if (as != null && !validAsName(as)) return fail(`✗ dna allow ${axis} ${valueArg}: --as "${as}" is not a valid name (${AS_NAME_RULE}).`)

  const identityPath = path.join(ROOT, '.dna/identity.yaml')
  if (!fs.existsSync(identityPath)) return fail(`✗ no identity found — ${path.relative(ROOT, identityPath)} does not exist.\n  Run \`dna start\` first: dna allow adopts values INTO an existing identity, it does not create one.`)

  // #225 — an explicit `--config` path that doesn't exist fails loudly and by name, the
  // same as `dna check`/`dna doctor` (`ConfigNotFoundError`, core/lint.mjs), instead of
  // throwing uncaught out of this function.
  let cfg
  try {
    cfg = loadConfig(ROOT, configPath) || {}
  } catch (e) {
    if (e instanceof ConfigNotFoundError) return fail(`✗ ${e.message}`)
    if (e instanceof ConfigInvalidError) return fail(`✗ ${e.message} — nothing was changed`) // #356
    throw e
  }
  const identity = readIdentity(ROOT)
  // #276 — read as LF, written back with the file's own line endings (`splitEol`)
  const form = splitEol(readProjectText(identityPath))
  const lines = form.text.split('\n')
  // (also a BOM and a missing final newline, kept as the file had them)
  const writeIdentity = () => { writeFileSafe(ROOT, identityPath, withEol(lines.join('\n'), form)); io.mixedEol = form.mixed } // #653: contained, never through a link at the final name
  // The names `dna start` renders in a block's trailing preserved run — see
  // `writerInsertIndex`. Read-only: `loadSeed` returns `[]` when no seed is configured.
  // #399 — and a configured seed that is a directory or cannot be read stops the run here,
  // before any write: the seed line is appended only once the identity is written, so a seed
  // that cannot take it must be found now, not after the adoption.
  const seedProblem = seedFailure(ROOT, cfg)
  if (seedProblem) return seedProblem
  const { entries: seed } = loadSeed(ROOT, cfg.provenanceSeed)
  // #362 — and the seed the identity recorded (its `history`), as `dna start` asks it
  const priorSeed = historySeed(identity)
  // #444 — adopted spacing entries (`scales.spacingObserved.` keys) consult no seed, as `dna start` asks
  const seedsFor = (rulePrefix) => (rulePrefix === 'scales.spacingObserved.' ? [[], []] : [seed, priorSeed])
  const preservedNamesOf = (entries, rulePrefix) => new Set(adoptedEntriesOf(entries, seedsFor(rulePrefix)[0], rulePrefix, seedsFor(rulePrefix)[1]).map(([n]) => n))
  const nameHolding = (map, same) => Object.keys(map || {}).find((n) => same(map[n])) ?? null
  // #258 — the PRESERVED entry holding a value, if any (see `heldWithoutAdoption`).
  const adoptedHolding = (entries, rulePrefix, same) => adoptedEntriesOf(entries, seedsFor(rulePrefix)[0], rulePrefix, seedsFor(rulePrefix)[1]).find(([, e]) => same(e))?.[0] ?? null
  // #692 — the files the value is asked to be legal in (`requestedScope`), and the answer for an
  // entry that already holds it
  const scopeFor = (value, shownValue) => requestedScope(ROOT, cfg, { axis, value, shown: shownValue, inPaths, everywhere })
  const widen = (rule, ledgerRule, scopeValue, what, d, asNote = '', value = null) => widenScope({ ROOT, cfg, identity, lines, writeIdentity, rule, ledgerRule, scopeValue, what, why, d, asNote, axis, value })
  // #692 review — the scope as written: an entry taken in place that stays every file, or one --in narrows (with the files it leaves out)
  const effective = async (req, taken, rule, value, alsoHeldBy = null) => {
    // (an entry recorded from the code under another name keeps holding the value for every file)
    if (!taken && alsoHeldBy != null && req.scope.paths) return { ...req, tighten: `${shown(alsoHeldBy)} still holds this value for every file (recorded from the code), so it stays legal everywhere while the code declares or uses it.` }
    if (taken?.kept) return { ...req, scope: { everywhere: true }, kept: { rule, from: taken.kept.from } }
    if (taken?.narrowed) return { ...req, tighten: tightenLine(rule, taken.scope, await outsideOf(ROOT, cfg, axis, value, taken.scope)) }
    return req
  }

  if (axis === 'type') {
    const px = roundPx(Number(valueArg)) // #291: the px a source length is read as
    if (!Number.isFinite(px) || px <= 0) return fail(`✗ dna allow type: "${valueArg}" is not a valid positive px number`)
    const name = as || `step-${px}`
    const req = await scopeFor(px, String(valueArg)) // #692
    if (req.failure) return req.failure
    const holder = adoptedHolding(identity.typeEntries, 'scales.type.', (e) => entryPx(e.value) === px)
    if (holder != null) {
      const d = scopeDecision(identity.typeEntries?.[holder], req)
      if (d.widen || d.narrow) return widen(`scales.type.${holder}`, `scales.type.${holder}`, String(px), `${px}px`, d, asNotApplied(as, holder, 'scales.type'), px)
      const legal = `✓ ${px}px is already legal — present in scales.type.`, asNote = asNotApplied(as, holder, 'scales.type'), held = heldScopeText(d)
      const lost = recordLostDecision(ROOT, cfg, { rule: `scales.type.${holder}`, scope: String(px), entry: identity.typeEntries?.[holder], why, legal, asNote })
      if (lost) return lost.result.code === 0 ? { ...lost.result, message: `${lost.result.message}${held}` } : lost.result
      return { code: 0, status: 'no-op', message: `${legal} No entry written.${asNote}${held}` }
    }
    // #258 — on the scale, but only as an extracted step: record the adoption.
    const extractedHolder = nameHolding(identity.type, (v) => v === px)
    if (identity.type && Object.prototype.hasOwnProperty.call(identity.type, name) && identity.type[name] !== px)
      return fail(`✗ scales.type already has an entry named "${name}" with a different value (${identity.type[name]}px) — pick a different --as name.`)
    const scalesIdx = findTopLevel(lines, 'scales')
    if (scalesIdx === -1) return fail('✗ identity.yaml has no `scales:` section — cannot write scales.type here (identity file looks malformed/hand-edited past recognition).')
    const scalesEnd = blockEnd(lines, scalesIdx, 0)
    const typeIdx = findKeyIn(lines, scalesIdx, scalesEnd, 2, 'type')
    if (typeIdx === -1) return fail('✗ identity.yaml has no `scales.type:` section to write into.')
    const taken = takeForAdoption(lines, typeIdx, blockEnd(lines, typeIdx, 2), 4, name, why, req)
    const typeEnd = blockEnd(lines, typeIdx, 2)
    lines.splice(writerInsertIndex(lines, typeIdx, typeEnd, 4, name, preservedNamesOf(identity.typeEntries, 'scales.type.')), 0, taken?.line ?? provenanceLine(name, px, 4, 'dna allow', why, req.scope))
    const rule = `scales.type.${name}`
    const unreadable = unreadableKey(lines, rule, name)
    if (unreadable) return unreadable
    // #279 (review F5) — the ledger must be readable and writable BEFORE anything is adopted
    const ledgerBlocked = ledgerProblem(ROOT, cfg)
    if (ledgerBlocked) return ledgerBlocked
    const seedOutside = outsideSeedRefusal(ROOT, cfg) // #444: this run appends a seed line
    if (seedOutside) return seedOutside
    writeIdentity()
    const seed = appendSeedIfConfigured(ROOT, cfg, rule, why)
    const eff = await effective(req, taken, `scales.type.${name}`, px, extractedHolder != null ? `scales.type.${extractedHolder}` : null) // #692 review: kept every file, or narrowed by --in (said)
    const recorded = appendDecision(ROOT, cfg, { type: 'allow', rule, scope: String(px), reason: why, ...scopeData(eff.scope), ...replacedField(taken) })
    if (recorded.failure) return withSeedFailure(recorded.failure, seed, null)
    const decisionsPath = recorded.path
    return withSeedFailure({ code: 0, status: 'pass', message: forceSurvivesNote(`✓ ${extractedHolder != null ? 'recorded as adopted' : 'adopted'} — scales.type.${name} = ${px}px (immediate effect on \`dna check\`).${extractedHolder != null ? heldWithoutAdoption(`${px}px`, 'in scales.type', extractedHolder) : ''}${inPlaceNote(rule, taken, why, { declarable: true })}\n  decision recorded → ${ledgerLabel(ROOT, cfg, decisionsPath)}${seedWrittenLine(seed)}`, 'type', seed, eff) }, seed, ledgerLabel(ROOT, cfg, decisionsPath))
  }

  if (axis === 'radius') {
    const px = roundPx(Number(valueArg)) // #291: the px a source length is read as
    if (!Number.isFinite(px) || px <= 0) return fail(`✗ dna allow radius: "${valueArg}" is not a valid positive px number`)
    const label = `${px}px`
    const req = await scopeFor(px, String(valueArg)) // #692
    if (req.failure) return req.failure
    const holder = adoptedHolding(identity.radiusEntries, 'scales.radius.', (e) => entryPx(e.value) === px)
    const radiusHeld = holder != null ? scopeDecision(identity.radiusEntries?.[holder], req) : null
    if (radiusHeld?.widen || radiusHeld?.narrow) return widen(`scales.radius.${holder}`, `scales.radius.${holder}`, String(px), `${px}px`, radiusHeld, asNotApplied(as, holder, 'scales.radius'), px)
    const alreadyScale = holder != null
    // Issue #277 — an idiom answers "already legal" only when it is one of the three seeded
    // defaults, which `dna start` writes on every run. Any other idiom in the list was
    // OBSERVED (a radius of 100px or more seen in source) or typed in, and `dna start --force`
    // rewrites the list from source: the idiom, and the legality it gave, went the day
    // source stopped using the value — while this command, the one documented to make a
    // value durable, had answered "already legal" and written nothing. Such a value is now
    // recorded as an adopted `scales.radius` entry (#258's rule for a value on the axis
    // without an adoption), and the message says it was an idiom without one.
    const listedIdiom = (identity.radiusIdioms || []).includes(label)
    const alreadyIdiom = listedIdiom && DEFAULT_RADIUS_IDIOMS.includes(label)
    if (alreadyScale || alreadyIdiom) {
      const legal = `✓ ${px}px is already legal — ${alreadyIdiom ? `covered by the "${label}" radius idiom` : 'present in scales.radius'}.`, asNote = alreadyScale ? asNotApplied(as, holder, 'scales.radius') : asNotApplied(as, null, 'scales.radiusIdioms'), held = alreadyScale ? heldScopeText(radiusHeld) : ''
      const lost = alreadyScale ? recordLostDecision(ROOT, cfg, { rule: `scales.radius.${holder}`, scope: String(px), entry: identity.radiusEntries?.[holder], why, legal, asNote }) : null
      if (lost) return lost.result.code === 0 ? { ...lost.result, message: `${lost.result.message}${held}` } : lost.result
      return { code: 0, status: 'no-op', message: `${legal} No entry written.${asNote}${held}` }
    }
    // #258 — on the scale, but only as an observed step: record the adoption.
    const extractedHolder = nameHolding(identity.radius, (v) => v === px)
    if (identity.radius && Object.prototype.hasOwnProperty.call(identity.radius, as) && identity.radius[as] !== px)
      return fail(`✗ scales.radius already has an entry named "${as}" with a different value (${identity.radius[as]}px) — pick a different --as name.`)
    const scalesIdx = findTopLevel(lines, 'scales')
    if (scalesIdx === -1) return fail('✗ identity.yaml has no `scales:` section — cannot write scales.radius here.')
    const scalesEnd = blockEnd(lines, scalesIdx, 0)
    let radiusIdx = findKeyIn(lines, scalesIdx, scalesEnd, 2, 'radius')
    let taken = null
    if (radiusIdx === -1) {
      // No `scales.radius:` section yet (identity predates #135, or never observed a
      // scale step) — create it. Insert right before `radiusIdioms:` (always present
      // per #135) to match dna start's own emission order; failing that, at the end of
      // the scales block.
      const radiusIdiomsIdx = findKeyIn(lines, scalesIdx, scalesEnd, 2, 'radiusIdioms')
      const insertAt = radiusIdiomsIdx !== -1 ? radiusIdiomsIdx : scalesEnd
      lines.splice(insertAt, 0, '  radius:', provenanceLine(as, px, 4, 'dna allow', why, req.scope))
    } else {
      taken = takeForAdoption(lines, radiusIdx, blockEnd(lines, radiusIdx, 2), 4, as, why, req)
      const radiusEnd = blockEnd(lines, radiusIdx, 2)
      lines.splice(writerInsertIndex(lines, radiusIdx, radiusEnd, 4, as, preservedNamesOf(identity.radiusEntries, 'scales.radius.')), 0, taken?.line ?? provenanceLine(as, px, 4, 'dna allow', why, req.scope))
    }
    const rule = `scales.radius.${as}`
    const unreadable = unreadableKey(lines, rule, as)
    if (unreadable) return unreadable
    // #279 (review F5) — the ledger must be readable and writable BEFORE anything is adopted
    const ledgerBlocked = ledgerProblem(ROOT, cfg)
    if (ledgerBlocked) return ledgerBlocked
    const seedOutside = outsideSeedRefusal(ROOT, cfg) // #444: this run appends a seed line
    if (seedOutside) return seedOutside
    writeIdentity()
    const seed = appendSeedIfConfigured(ROOT, cfg, rule, why)
    const eff = await effective(req, taken, `scales.radius.${as}`, px, extractedHolder != null ? `scales.radius.${extractedHolder}` : null) // #692 review: kept every file, or narrowed by --in (said)
    const recorded = appendDecision(ROOT, cfg, { type: 'allow', rule, scope: String(px), reason: why, ...scopeData(eff.scope), ...replacedField(taken) })
    if (recorded.failure) return withSeedFailure(recorded.failure, seed, null)
    const decisionsPath = recorded.path
    const heldAsIdiom = extractedHolder == null && listedIdiom
    return withSeedFailure({ code: 0, status: 'pass', message: forceSurvivesNote(`✓ ${extractedHolder != null || heldAsIdiom ? 'recorded as adopted' : 'adopted'} — scales.radius.${as} = ${px}px (immediate effect on \`dna check\`).${extractedHolder != null ? heldWithoutAdoption(`${px}px`, 'in scales.radius', extractedHolder) : heldAsIdiom ? heldWithoutAdoption(`${px}px`, `a "${label}" radius idiom in scales.radiusIdioms`, null) : ''}${inPlaceNote(rule, taken, why)}\n  decision recorded → ${ledgerLabel(ROOT, cfg, decisionsPath)}${seedWrittenLine(seed)}`, 'radius', seed, eff) }, seed, ledgerLabel(ROOT, cfg, decisionsPath))
  }

  if (axis === 'color') {
    const hex = valueArg.trim()
    // Issue #275 — relative colour syntax is computed, never a value (#218): it can match no
    // literal, `dna check` reports it under relative-color-syntax and flags nothing, and an
    // adopted one would be a palette entry that legalises nothing. Refused by name, well-formed
    // or not, before the generic form test (which refuses it too) can call it unrecognized.
    if (isRelativeColorSyntax(hex)) return fail(`✗ dna allow color: "${hex}" is relative colour syntax (${RELATIVE_COLOR_REASON}) — a colour computed from another colour, not a value, so it cannot be adopted: it would match nothing. \`dna check\` reports it under ${RELATIVE_COLOR_REASON} and does not flag it; there is nothing to allow.`)
    if (!isColorForm(hex)) return fail(`✗ dna allow color: "${hex}" is not a recognized color form (${COLOR_FORMS_HELP})`)
    // Compare through the model's own normalizer (#175), so an already-present token
    // written with different spacing or casing is recognized as already legal rather
    // than adopted a second time under a new name. #275 — by `colorKey`, the comparison
    // `dna check` makes: the separator spelling of a legacy `rgba(#abc,.5)` is folded too.
    const norm = colorKey(hex)
    const req = await scopeFor(hex, hex) // #692
    if (req.failure) return req.failure
    const holder = adoptedHolding(identity.palette, 'palette.', (e) => colorKey(String(e.value)) === norm)
    if (holder != null) {
      const entry = identity.palette?.[holder]
      const d = scopeDecision(entry, req)
      if (d.widen || d.narrow) return widen(`palette.${holder}`, `palette.${holder}`, String(entry?.value ?? hex), hex, d, asNotApplied(as, holder, 'palette'), hex)
      const legal = `✓ ${hex} is already legal — present in palette.`, asNote = asNotApplied(as, holder, 'palette'), held = heldScopeText(d)
      const lost = recordLostDecision(ROOT, cfg, { rule: `palette.${holder}`, scope: String(entry?.value ?? hex), entry, why, legal, asNote })
      if (lost) return lost.result.code === 0 ? { ...lost.result, message: `${lost.result.message}${held}` } : lost.result
      return { code: 0, status: 'no-op', message: `${legal} No entry written.${asNote}${held}` }
    }
    // #258 — in the palette, but only as a declared or observed entry: record the adoption.
    const extractedHolder = nameHolding(identity.palette, (e) => colorKey(String(e.value)) === norm)
    // `--as` is already required for the colour axis above (it is keyed by name), for
    // every form alike — so there is no name for this command to synthesize, and no
    // `hueName` call here that could invent a hue from a value whose channels dna does
    // not know. (`dna start`'s observed-colour path is where that naming really happens,
    // and where #175's fabrication fix lives.)
    const name = as
    if (identity.palette && Object.prototype.hasOwnProperty.call(identity.palette, name) && colorKey(String(identity.palette[name].value)) !== norm)
      return fail(`✗ palette already has an entry named "${name}" with a different value (${shown(identity.palette[name].value)}) — pick a different --as name.`)
    const paletteIdx = findTopLevel(lines, 'palette')
    if (paletteIdx === -1) return fail('✗ identity.yaml has no `palette:` section to write into.')
    const taken = takeForAdoption(lines, paletteIdx, blockEnd(lines, paletteIdx, 0), 2, name, why, req)
    const paletteEnd = blockEnd(lines, paletteIdx, 0)
    lines.splice(writerInsertIndex(lines, paletteIdx, paletteEnd, 2, name, preservedNamesOf(identity.palette, 'palette.')), 0, taken?.line ?? provenanceLine(name, hex, 2, 'dna allow', why, req.scope))
    const rule = `palette.${name}`
    const unreadable = unreadableKey(lines, rule, name)
    if (unreadable) return unreadable
    // #279 (review F5) — the ledger must be readable and writable BEFORE anything is adopted
    const ledgerBlocked = ledgerProblem(ROOT, cfg)
    if (ledgerBlocked) return ledgerBlocked
    const seedOutside = outsideSeedRefusal(ROOT, cfg) // #444: this run appends a seed line
    if (seedOutside) return seedOutside
    writeIdentity()
    const seed = appendSeedIfConfigured(ROOT, cfg, rule, why)
    const eff = await effective(req, taken, `palette.${name}`, hex, extractedHolder != null ? `palette.${extractedHolder}` : null) // #692 review: kept every file, or narrowed by --in (said)
    const recorded = appendDecision(ROOT, cfg, { type: 'allow', rule, scope: hex, reason: why, ...scopeData(eff.scope), ...replacedField(taken) })
    if (recorded.failure) return withSeedFailure(recorded.failure, seed, null)
    const decisionsPath = recorded.path
    return withSeedFailure({ code: 0, status: 'pass', message: forceSurvivesNote(`✓ ${extractedHolder != null ? 'recorded as adopted' : 'adopted'} — palette.${name} = ${hex} (immediate effect on \`dna check\`).${extractedHolder != null ? heldWithoutAdoption(hex, 'in the palette', extractedHolder) : ''}${inPlaceNote(rule, taken, why, { declarable: true })}\n  decision recorded → ${ledgerLabel(ROOT, cfg, decisionsPath)}${seedWrittenLine(seed)}`, 'color', seed, eff) }, seed, ledgerLabel(ROOT, cfg, decisionsPath))
  }

  // Issue #284 — `dna allow font "<family>"`: one entry in the `fonts` block, keyed by
  // `--as` or by the name `dna start` would give the family. The value is ONE family name
  // (quotes optional), matched as `font-family-allowlist` matches it (`fontKey`). The
  // block itself is `dna start --force`'s to write: creating it here, with one entry,
  // would switch the rule on with every other family in the code outside the list.
  if (axis === 'font') {
    const items = fontStack(valueArg)?.items ?? []
    if (items.length !== 1 || items[0].type !== 'family') return fail(`✗ dna allow font: ${JSON.stringify(valueArg)} is not one font family name${items.length === 1 && items[0].type === 'generic' ? ' — a generic family or a CSS-wide keyword is always legal and is never an identity entry' : items.length > 1 ? ' — give the one family to adopt, not a stack (fallbacks are never checked)' : ''}.`)
    const family = items[0].name
    const key = fontKey(family)
    if (identity.fonts == null) return fail(`✗ dna allow font: .dna/identity.yaml has no \`fonts:\` block, so font-family-allowlist is not running and there is nothing to adopt into.\n  Run \`dna start --force\` first: it writes the block from the families this codebase already uses.\n  If it finds no family it writes no block: add a line \`fonts:\` to .dna/identity.yaml yourself, which opens it.`)
    const req = await scopeFor(family, JSON.stringify(family)) // #692
    if (req.failure) return req.failure
    const holder = adoptedHolding(identity.fonts, 'fonts.', (e) => fontKey(e.value) === key)
    if (holder != null) {
      const entry = identity.fonts?.[holder]
      const d = scopeDecision(entry, req)
      if (d.widen || d.narrow) return widen(`fonts.${holder}`, `fonts.${holder}`, String(entry?.value ?? family), `"${family}"`, d, asNotApplied(as, holder, 'fonts'), family)
      const legal = `✓ "${family}" is already legal — present in fonts.`, asNote = asNotApplied(as, holder, 'fonts'), held = heldScopeText(d)
      const lost = recordLostDecision(ROOT, cfg, { rule: `fonts.${holder}`, scope: String(entry?.value ?? family), entry, why, legal, asNote })
      if (lost) return lost.result.code === 0 ? { ...lost.result, message: `${lost.result.message}${held}` } : lost.result
      return { code: 0, status: 'no-op', message: `${legal} No entry written.${asNote}${held}` }
    }
    // in the block, but only as an extracted entry: record the adoption (#258)
    const extractedHolder = nameHolding(identity.fonts, (e) => fontKey(e.value) === key)
    const name = as || extractedHolder || fontEntryName(family)
    if (Object.prototype.hasOwnProperty.call(identity.fonts, name) && fontKey(identity.fonts[name].value) !== key)
      return fail(`✗ fonts already has an entry named "${name}" with a different value (${shown(identity.fonts[name].value)}) — pick a different --as name.`)
    const fontsIdx = findTopLevel(lines, 'fonts')
    if (fontsIdx === -1) return fail('✗ identity.yaml has no `fonts:` section to write into.')
    const taken = takeForAdoption(lines, fontsIdx, blockEnd(lines, fontsIdx, 0), 2, name, why, req)
    const fontsEnd = blockEnd(lines, fontsIdx, 0)
    lines.splice(writerInsertIndex(lines, fontsIdx, fontsEnd, 2, name, preservedNamesOf(identity.fonts, 'fonts.')), 0, taken?.line ?? provenanceLine(name, family, 2, 'dna allow', why, req.scope))
    const rule = `fonts.${name}`
    const unreadable = unreadableKey(lines, rule, name)
    if (unreadable) return unreadable
    // #279 (review F5) — the ledger must be readable and writable BEFORE anything is adopted
    const ledgerBlocked = ledgerProblem(ROOT, cfg)
    if (ledgerBlocked) return ledgerBlocked
    const seedOutside = outsideSeedRefusal(ROOT, cfg) // #444: this run appends a seed line
    if (seedOutside) return seedOutside
    writeIdentity()
    const seed = appendSeedIfConfigured(ROOT, cfg, rule, why)
    const eff = await effective(req, taken, `fonts.${name}`, family, extractedHolder != null ? `fonts.${extractedHolder}` : null) // #692 review: kept every file, or narrowed by --in (said)
    const recorded = appendDecision(ROOT, cfg, { type: 'allow', rule, scope: family, reason: why, ...scopeData(eff.scope), ...replacedField(taken) })
    if (recorded.failure) return withSeedFailure(recorded.failure, seed, null)
    const decisionsPath = recorded.path
    return withSeedFailure({ code: 0, status: 'pass', message: forceSurvivesNote(`✓ ${extractedHolder != null ? 'recorded as adopted' : 'adopted'} — fonts.${shown(name)} = "${family}" (immediate effect on \`dna check\`).${extractedHolder != null ? heldWithoutAdoption(`"${family}"`, 'in fonts', extractedHolder) : ''}${inPlaceNote(rule, taken, why)}\n  decision recorded → ${ledgerLabel(ROOT, cfg, decisionsPath)}${seedWrittenLine(seed)}`, 'font', seed, eff) }, seed, ledgerLabel(ROOT, cfg, decisionsPath))
  }

  if (axis === 'spacing') {
    const px = roundPx(Number(valueArg)) // #291: the px a source length is read as
    if (!Number.isFinite(px) || px <= 0) return fail(`✗ dna allow spacing: "${valueArg}" is not a valid positive px number`)
    // Issue #250 — `--as` names the adopted entry, as on every other axis. It used to be
    // accepted and discarded: the entry was always written as `step-<px>` and nothing said
    // the name had been ignored. `step-<px>` is still the default when no name is given.
    const name = as || `step-${px}`
    const adopted = identity.spacingScaleAdopted || {}
    // #258 — the entry `dna start` would PRESERVE for this px, the same test it applies
    // (`adoptedEntriesOf`): a `from: code` line someone left in the block does not count.
    const req = await scopeFor(px, String(valueArg)) // #692
    if (req.failure) return req.failure
    const holder = adoptedHolding(adopted, 'scales.spacingObserved.', (e) => entryPx(e.value) === px)
    const inArray = (identity.spacingScale || []).includes(px)
    // #692 — an adopted step that holds the px for some files only: widened, or already covering
    // the request (the array, every file's, is not where such a step lives)
    const spacingHeld = holder != null ? scopeDecision(adopted[holder], req) : null
    if (spacingHeld?.widen || spacingHeld?.narrow) return widen(`scales.spacingScaleAdopted.${holder}`, 'scales.spacingScale', String(px), `${px}px`, spacingHeld, asNotApplied(as, holder, 'scales.spacingScaleAdopted'), px)
    const heldScoped = !!spacingHeld?.held?.paths
    if ((inArray || heldScoped) && holder != null) {
      const legal = `✓ ${px}px is already legal — ${heldScoped ? `scales.spacingScaleAdopted.${shown(holder)} holds it` : 'present in scales.spacingScale'}.`, asNote = asNotApplied(as, holder, 'scales.spacingScaleAdopted'), held = heldScopeText(spacingHeld)
      // (every spacing adoption is recorded under the one rule `scales.spacingScale`, keyed by its px)
      const lost = recordLostDecision(ROOT, cfg, { rule: 'scales.spacingScale', scope: String(px), entry: adopted[holder], why, sameScope: (s) => Number(s) === px, legal, asNote })
      if (lost) return lost.result.code === 0 ? { ...lost.result, message: `${lost.result.message}${held}` } : lost.result
      return { code: 0, status: 'no-op', message: `${legal} No entry written.${asNote}${held}` }
    }
    // In the array with no adoption behind it — a theme step, or a value typed into the
    // array. The array is left as it is and the adopted entry is written below: that
    // entry is what keeps the value when the array is re-derived from the theme.
    const onScaleUnadopted = inArray && holder == null
    // Same refusal as type/radius/color: a name that already holds a DIFFERENT value is
    // never overwritten and never written a second time (a duplicate key).
    if (Object.prototype.hasOwnProperty.call(adopted, name) && entryPx(adopted[name].value) !== px)
      return fail(`✗ scales.spacingScaleAdopted already has an entry named "${name}" with a different value (${shown(adopted[name].value)}px) — pick a different --as name.`)
    const scalesIdx = findTopLevel(lines, 'scales')
    if (scalesIdx === -1) return fail('✗ identity.yaml has no `scales:` section — cannot write scales.spacingScale here.')
    const scalesEnd = blockEnd(lines, scalesIdx, 0)
    // #276 review — the array line is the one the PARSER reads (`keyLines`, last of two wins),
    // wherever its brackets are on it (`spacingScale: pre [14, 6] post`). A text match for
    // `spacingScale: [` missed that shape, and a second `spacingScale: [18]` line was written
    // that nothing read, under a message saying 18 was now in the scale. A `spacingScale:`
    // line the parser does not read at all (no `[…]`) cannot be updated safely: refused.
    const readLine = (identity.keyLines || []).find((k) => k.rule === 'scales.spacingScale')?.line
    const spacingScaleIdx = readLine != null ? readLine - 1 : -1
    if (spacingScaleIdx === -1) {
      // (#276 review 2 — ANY `spacingScale:` line the parser does not read: a tab or a deeper
      // indent puts it outside what the parser reads, and outside the block a space count sees.)
      // Issue #322 — found among the lines the PARSER says it does not read (`unreadLines`),
      // not by a text search: a column-0 `spacingScale:` line (an unknown top-level key) was
      // missed by the old indented-only pattern, and a second line written under `scales:`;
      // and a `spacingScale:` line inside `intent:` prose — the human's free text, kept
      // verbatim and never a setting (`intentLines`) — was refused. The `pairs:` block is
      // free text the same way (`pairsLines`), and so are the lines under a second `pairs:`
      // key (`pairsRepeated`, read by nobody, but pairs, not a misplaced setting).
      const pairsText = new Set((identity.pairsRepeated || []).map((p) => p.line))
      const unread = (identity.unreadLines || []).find((u) => !pairsText.has(u.line) && /^[ \t]*spacingScale\s*:/.test(lines[u.line - 1] ?? ''))
      const unreadIdx = unread ? unread.line - 1 : -1
      if (unreadIdx !== -1) return fail(`✗ dna allow spacing ${valueArg}: line ${unreadIdx + 1}, ${jsonForDisplay(lines[unreadIdx])}, is a \`spacingScale:\` line dna does not read — write it directly under \`scales:\`, indented by two spaces, as \`  spacingScale: [4, 8, …]\`, or delete it, then re-run. Nothing written.`)
    }
    let respelled = ''
    if (req.scope.paths) {
      // #692 — a step for some files only: `scales.spacingScale` is every file's, so it is not written
    } else if (inArray) {
      // #258 — already a member: the array line is not rewritten at all.
    } else if (spacingScaleIdx !== -1) {
      // Issue #259 — only the array is rewritten; a hand comment on the line stays on it
      // (it was dropped here, silently, before `--force` ever saw it).
      // Issue #276 — and so does every other piece of text on the line: an item that is not
      // a number (kept after the numbers, as typed) and text outside the brackets. They were
      // dropped here with nothing said. `dna check` does not read them either way, and
      // `dna doctor` and `dna start --force` name them; this command only adds a number.
      const { code, comment: arrayComment } = splitLineComment(lines[spacingScaleIdx])
      // (the line the parser reads always has its `[…]`: the same first one it reads)
      const m = code.match(/\[([^\]]*)\]/)
      const items = m[1].trim() !== '' ? m[1].split(',').map((x) => x.trim()) : []
      const numericItems = items.filter((x) => !Number.isNaN(parseFloat(x)))
      const numeric = numericItems.map((x) => parseFloat(x))
      const text = items.filter((x) => x !== '' && Number.isNaN(parseFloat(x)))
      const arr = [...[...new Set([...numeric, px])].sort((a, b) => a - b), ...text]
      lines[spacingScaleIdx] = `${code.slice(0, m.index)}[${arr.join(', ')}]${code.slice(m.index + m[0].length).trimEnd()}${arrayComment ? `   # ${arrayComment}` : ''}`
      // #276 review — the numbers are written as dna reads them; say which ones that changed
      const seen = new Set(), changed = [], dupes = []
      for (const x of numericItems) {
        const n = parseFloat(x)
        if (seen.has(n)) dupes.push(x)
        else if (String(n) !== x) changed.push(`${JSON.stringify(x)} → ${n}`)
        seen.add(n)
      }
      if (changed.length || dupes.length) respelled = `\n  note: scales.spacingScale on line ${spacingScaleIdx + 1} is written as dna reads it — ${[changed.length ? `re-spelled ${changed.join(', ')}` : '', dupes.length ? `duplicate${dupes.length === 1 ? '' : 's'} removed: ${dupes.map((x) => JSON.stringify(x)).join(', ')}` : ''].filter(Boolean).join('; ')}`
    } else {
      // No spacingScale array yet — insert right after `spacing:` (the plain grid
      // number, always present) so it lands in the same position `dna start` itself
      // would put it. Issue #250: `spacing:` is an inline ENTRY (`spacing: { value: … }`),
      // which `findKeyIn` (bare block headers only) never matched, so this always fell
      // through to the end of the `scales:` block.
      const spacingIdx = findInlineEntryKeyIn(lines, scalesIdx, scalesEnd, 2, 'spacing')
      const insertAt = spacingIdx !== -1 ? spacingIdx + 1 : scalesEnd
      lines.splice(insertAt, 0, `  spacingScale: [${px}]`)
    }
    // Issue #139 — spacingScaleAdopted: a named, full-provenance sibling entry, since
    // the bare spacingScale array above has no room for per-value from/at/reason. This is
    // what makes this adoption's provenance (not just its value) survive `dna start
    // --force` verbatim, the same guarantee every other axis gets from its own named
    // entries — see start.mjs's adoptedEntriesOf/adoptedProvLine.
    const scalesEnd2 = blockEnd(lines, scalesIdx, 0)
    const arrayLineIdx = spacingScaleIdx !== -1 ? spacingScaleIdx : findInlineArrayKeyIn(lines, scalesIdx, scalesEnd2, 2, 'spacingScale')
    const adoptedIdx = findKeyIn(lines, scalesIdx, scalesEnd2, 2, 'spacingScaleAdopted')
    let written = name
    let taken = null
    if (adoptedIdx === -1) {
      // (#692 — a scoped step writes no array: the block then goes under `spacing:`, else at the end of `scales:`)
      const spacingLine = findInlineEntryKeyIn(lines, scalesIdx, scalesEnd2, 2, 'spacing')
      const after = arrayLineIdx !== -1 ? arrayLineIdx : spacingLine !== -1 ? spacingLine : scalesEnd2 - 1
      lines.splice(after + 1, 0,
        `  spacingScaleAdopted:   # ${KEY_LINE_NOTES['scales.spacingScaleAdopted']}`,
        provenanceLine(name, px, 4, 'dna allow', why, req.scope))
    } else if (holder != null) {
      // The adopted block already records this px (the array had lost it — a hand edit);
      // the array is repaired above and no second entry is written for the same value.
      written = holder
    } else {
      const adoptedEnd = blockEnd(lines, adoptedIdx, 2)
      taken = takeForAdoption(lines, adoptedIdx, adoptedEnd, 4, name, why, req)
      lines.splice(writerInsertIndex(lines, adoptedIdx, blockEnd(lines, adoptedIdx, 2), 4, name, preservedNamesOf(adopted, 'scales.spacingObserved.')), 0, taken?.line ?? provenanceLine(name, px, 4, 'dna allow', why, req.scope))
    }
    const unreadable = unreadableKey(lines, `scales.spacingScaleAdopted.${written}`, written)
    if (unreadable) return unreadable
    // #279 (review F5) — the ledger must be readable and writable BEFORE anything is adopted
    const ledgerBlocked = ledgerProblem(ROOT, cfg)
    if (ledgerBlocked) return ledgerBlocked
    const seedOutside = outsideSeedRefusal(ROOT, cfg) // #444: this run appends a seed line
    if (seedOutside) return seedOutside
    writeIdentity()
    const rule = 'scales.spacingScale'
    const seed = appendSeedIfConfigured(ROOT, cfg, rule, why)
    const eff = await effective(req, taken, `scales.spacingScaleAdopted.${written}`, px) // #692 review: kept every file, or narrowed by --in (said)
    const recorded = appendDecision(ROOT, cfg, { type: 'allow', rule, scope: String(px), reason: why, ...scopeData(eff.scope), ...replacedField(taken) })
    if (recorded.failure) return withSeedFailure(recorded.failure, seed, null)
    const decisionsPath = recorded.path
    let msg = eff.scope.paths
      ? `✓ adopted — scales.spacingScaleAdopted.${shown(written)} = ${px}px (immediate effect on \`dna check\`; scales.spacingScale, every file's, is unchanged).\n  decision recorded → ${ledgerLabel(ROOT, cfg, decisionsPath)}${seedWrittenLine(seed)}`
      : onScaleUnadopted
      ? `✓ recorded as adopted — scales.spacingScaleAdopted.${written} = ${px}px; scales.spacingScale is unchanged.${heldWithoutAdoption(`${px}px`, 'in scales.spacingScale', null)}${inPlaceNote(`scales.spacingScaleAdopted.${written}`, taken, why)}\n  decision recorded → ${ledgerLabel(ROOT, cfg, decisionsPath)}${seedWrittenLine(seed)}`
      : `✓ adopted — scales.spacingScale now includes ${px}px, recorded as scales.spacingScaleAdopted.${shown(written)} (immediate effect on \`dna check\`: ${px}px is legal to off-grid-spacing, in a CSS declaration and as a scale class, in grid mode and in scale mode; an arbitrary class is downgraded to prefer-token-class).\n  decision recorded → ${ledgerLabel(ROOT, cfg, decisionsPath)}${seedWrittenLine(seed)}`
    if (!onScaleUnadopted || eff.scope.paths) msg += inPlaceNote(`scales.spacingScaleAdopted.${written}`, taken, why)
    if (written !== name) msg += asNotApplied(as, written, 'scales.spacingScaleAdopted')
    msg += respelled
    return withSeedFailure({ code: 0, status: 'pass', message: forceSurvivesNote(msg, 'spacing', seed, eff) }, seed, ledgerLabel(ROOT, cfg, decisionsPath))
  }
}

// ---------------------------------------------------------------------------------------
// Issue #360 / ADR-0005 — `dna allow family <name> --why "<reason>"`.
//
// A Tailwind colour family is kept by the ds-lint config's
// `rules["color-family-allowlist"].allowedFamilies`: that is the list `dna start` writes into
// the identity's `families.allowed` without REVIEW, and the list the review rule
// (core/backlog.mjs) counts as decided. So the config entry IS the decision, and it is a file
// outside `.dna/`: it goes through ADR-0002's consent flow (asked in a terminal, default No;
// `--yes` accepts; not interactive → nothing written, the change and its command printed).
// The identity line, the ledger line and the seed line follow the config: written only when
// the config change is, so a decision is never half made (an identity line with no REVIEW that
// the next `dna start --force` would put REVIEW back on, a ledger reason for a family the config
// does not keep).
//
// What is written, when the config change is:
//   - the config: the family appended to `allowedFamilies` (core/config-edit.mjs
//     `appendToNestedArray`: the missing `rules` / rule object / list are created, the file's
//     own formatting, BOM and line endings kept). No config file: the starter config
//     `dna start` proposes, with the family in it — a config holding only `rules` would make
//     `dna start` stop discovering the project's sources (it does that only with no file);
//   - `.dna/identity.yaml`: the family's `families.allowed` line, its generated note (the
//     count and REVIEW) replaced by `dna allow: "<reason>"`, a note of the human's (kept by
//     `dna start --force` on a family the config lists), at the place `dna start` writes it —
//     after the families the config already listed — so the next `--force` reproduces it;
//   - the decision ledger `allow` line (`rule: families.allowed.<name>`), and the seed line
//     when `provenanceSeed` is configured (#351), each named.
// ---------------------------------------------------------------------------------------
const FAMILY_RULE = 'color-family-allowlist'
const FAMILY_KEYS = ['rules', FAMILY_RULE, 'allowedFamilies']
const FAMILY_PATH = `rules["${FAMILY_RULE}"].allowedFamilies`
// The note the identity line carries: the reason, quoted as JSON (a newline or a quote in it
// stays on the line), its ` · ` written as ` - ` (that is the separator between a human
// note and a generated one; IGNORE_DECIDED in core/start.mjs does the same).
const FAMILY_NOTE_PREFIX = 'dna allow: '
const familyNote = (why) => `${FAMILY_NOTE_PREFIX}${JSON.stringify(String(why).split(HUMAN_NOTE_SEP).join(' - '))}`
// A command printed to copy: the reason quoted for a POSIX shell.
const shellArg = (s) => (/^[A-Za-z0-9 _.,:/@%+=-]*$/.test(s) ? `"${s}"` : !s.includes("'") ? `'${s}'` : `"${s.replace(/["\\$`]/g, '\\$&')}"`)

function familyNameProblem(raw) {
  const v = String(raw).trim()
  if (COLOR_FAMILY_NAMES.includes(v)) return null
  const lower = v.toLowerCase()
  const shade = /^([a-z]+)-\d{2,3}$/.exec(lower)
  const hint = COLOR_FAMILY_NAMES.includes(lower) ? ` — family names are lowercase: ${lower}`
    : shade && COLOR_FAMILY_NAMES.includes(shade[1]) ? ` — a family is named without its shade: ${shade[1]}`
      : ''
  return `✗ dna allow family: ${JSON.stringify(v)} is not a colour family dna knows${hint}. The families \`${FAMILY_RULE}\` checks are Tailwind's built-in ones: ${COLOR_FAMILY_NAMES.join(', ')}. Nothing written.`
}

/** The identity text with `name`'s `families.allowed` line carrying `note`, placed where
 *  `dna start` writes a family the config lists: after the last family the config already
 *  listed (`cfgBefore`), else first. → `{ lines, filled }` (`filled`: the config's families
 *  written into a list that was empty — `dna check` read them from the config while it was),
 *  or `{ error }` with nothing changed. */
function familyIdentityEdit(lines, identity, name, note, cfgBefore) {
  const rule = 'families.allowed.' + name
  const keyLine = (r) => (identity.keyLines || []).filter((k) => k.rule === r).at(-1) ?? null
  const famKey = keyLine('families')
  if (!famKey) return { error: `✗ dna allow family ${name}: .dna/identity.yaml has no \`families:\` section to write into — run \`dna start --force\` first (it writes the section). Nothing written.` }
  const allowedKey = keyLine('families.allowed')
  const rawListed = identity.families || []
  // the hand-written part of the line's note is kept; an earlier `dna allow: "…"` is replaced
  const human = (humanAnnotation(identity.annotations?.[rule]) ?? '').split(HUMAN_NOTE_SEP).filter((p) => p && !p.startsWith(FAMILY_NOTE_PREFIX + '"')).join(HUMAN_NOTE_SEP)
  const newLine = `    - ${name}   # ${mergeAnnotation(human || null, note)}`
  const out = [...lines]
  const inlineForm = allowedKey != null && (() => { const code = splitLineComment(out[allowedKey.line - 1]).code; return code.slice(code.indexOf(':') + 1).trim() !== '' })()
  // Issue #411 — the items of an inline list are YAML scalars: `"blue"` and `'blue'` are blue (the
  // reader keeps their quotes), so they are compared and rewritten unquoted
  const listed = inlineForm ? rawListed.map((f) => f.replace(/^(["'])(.*)\1$/, '$2')) : rawListed
  let filled = []
  let rewrittenInline = false
  if (allowedKey && !inlineForm && listed.length) {
    // the block form `dna start` writes: one `    - name` line per family
    const idxOf = (f) => identity.entryLines['families.allowed.' + f] - 1
    const own = listed.includes(name) ? idxOf(name) : -1
    const others = listed.filter((f) => f !== name)
    const anchor = others.filter((f) => cfgBefore.includes(f)).map(idxOf).sort((a, b) => a - b).at(-1)
    if (own !== -1) out.splice(own, 1)
    const adj = (i) => (own !== -1 && i > own ? i - 1 : i)
    const at = anchor != null ? adj(anchor) + 1 : others.length ? adj(Math.min(...others.map(idxOf))) : own
    out.splice(at, 0, newLine)
  } else {
    // `allowed: []`, `allowed: [a, b]`, an `allowed:` with no item, or no `allowed:` at all:
    // written as the block `dna start` writes. An empty list is not the enforced one (`dna
    // check` reads the config's while it is empty), so the config's families are written into
    // it too — otherwise this one line would become the whole enforced list.
    // Issue #411 — an inline list keeps its order, a family it already holds in place. A list
    // item has no note of its own on one line (the reader takes a note from the item's own
    // line), so holding the reason means the block form, and the run says so.
    if (inlineForm && listed.length) rewrittenInline = true
    const keepInPlace = rewrittenInline && listed.includes(name)
    const items = keepInPlace ? [...listed] : listed.length ? listed.filter((f) => f !== name) : cfgBefore.filter((f) => f !== name)
    if (!listed.length) filled = [...items]
    if (!keepInPlace) {
      const lastCfg = items.map((f, i) => (cfgBefore.includes(f) ? i : -1)).filter((i) => i >= 0).at(-1)
      items.splice(lastCfg != null ? lastCfg + 1 : 0, 0, name)
    }
    const block = [`  allowed:${allowedKey?.comment ? `   # ${allowedKey.comment}` : ''}`, ...items.map((f) => (f === name ? newLine : `    - ${f}`))]
    if (allowedKey) out.splice(allowedKey.line - 1, 1, ...block)
    else out.splice(famKey.line, 0, ...block)
  }
  // read back with the identity's own parser: the list is the one intended, and the line's note is ours
  const back = parseIdentityText(out.join('\n'))
  const want = new Set([...(listed.length ? listed : cfgBefore), name])
  const got = new Set(back.families)
  if (got.size !== want.size || [...want].some((f) => !got.has(f)) || !(humanAnnotation(back.annotations?.[rule]) ?? '').includes(note))
    return { error: `✗ dna allow family ${name}: the identity reader does not read .dna/identity.yaml's families.allowed back as intended after the edit — nothing was written. Run \`dna start --force\` to rewrite the section, then run this again.` }
  return { lines: out, filled, rewrittenInline, held: listed.includes(name) }
}

/** What stops the config edit, said in words, with the text to add by hand. */
function familyConfigProblem(problem, parsed, name) {
  const at = (keys) => keys.map((k) => `[${JSON.stringify(k)}]`).join('')
  const valueAt = (keys) => keys.reduce((v, k) => (v == null ? v : v[k]), parsed)
  if (problem.kind === 'not-object' && problem.keys.length === 2) {
    const v = valueAt(problem.keys)
    // #502 — a string entry is the short form of `{ "severity": <v> }`: the snippet keeps that severity
    if (typeof v === 'string' && RULE_SEVERITIES.includes(v)) {
      return { why: `its "${FAMILY_RULE}" rule entry is ${JSON.stringify(v)}, not an object (dna reads a string as the short form of { "severity": ${JSON.stringify(v)} }, so the rule ${v === 'off' ? 'is off' : `runs at ${v}`}; an allowedFamilies list needs an object)`, snippet: [`"${FAMILY_RULE}": { "severity": ${JSON.stringify(v)}, "allowedFamilies": [${JSON.stringify(name)}] }   (in place of ${JSON.stringify(v)}; ${v === 'off' ? 'it stays off — set "severity" to "error" or "warn" to check families' : `the rule keeps running at ${v}`})`] }
    }
    return { why: `its "${FAMILY_RULE}" rule entry is ${JSON.stringify(v)}, not an object (dna reads a rule entry that is not an object as off, and warns about it)`, snippet: [`"${FAMILY_RULE}": { "severity": "off", "allowedFamilies": [${JSON.stringify(name)}] }   (in place of ${JSON.stringify(v)}; it stays off — set "severity" to "error" or "warn" to check families)`] }
  }
  if (problem.kind === 'not-object') return { why: `${problem.keys.length ? `"${problem.keys.at(-1)}"` : 'the file'} is not an object`, snippet: [`"rules": { "${FAMILY_RULE}": { "allowedFamilies": [${JSON.stringify(name)}] } }`] }
  if (problem.kind === 'not-array') {
    const v = valueAt(problem.keys)
    return { why: `its ${at(problem.keys)} is ${JSON.stringify(v)}, not a list`, snippet: [`"allowedFamilies": [${JSON.stringify(name)}]   (inside "${FAMILY_RULE}", in place of ${JSON.stringify(v)})`] }
  }
  return { why: 'the edited file would not read back as exactly this one change', snippet: [`${JSON.stringify(name)}   (added to ${FAMILY_PATH})`] }
}

async function allowFamily({ ROOT, valueArg, as, why, configPath, yes, ask, log }, io) {
  const bad = familyNameProblem(valueArg)
  if (bad) return fail(bad)
  const name = String(valueArg).trim()
  if (as != null) return fail(`✗ dna allow family ${name}: --as does not apply to a family — a family is recorded by its own name. Nothing written.`)
  const identityPath = path.join(ROOT, '.dna/identity.yaml')
  if (!fs.existsSync(identityPath)) return fail(`✗ no identity found — ${path.relative(ROOT, identityPath)} does not exist.\n  Run \`dna start\` first: dna allow adopts values INTO an existing identity, it does not create one.`)
  let cfg
  try {
    cfg = loadConfig(ROOT, configPath) || {}
  } catch (e) {
    if (e instanceof ConfigNotFoundError) return fail(`✗ ${e.message}`)
    if (e instanceof ConfigInvalidError) return fail(`✗ ${e.message} — nothing was changed`) // #356
    throw e
  }
  const seedProblem = seedFailure(ROOT, cfg) // #399
  if (seedProblem) return seedProblem
  const identity = readIdentity(ROOT)
  const rule = 'families.allowed.' + name
  // (a value that is not a list keeps nothing here: the config edit below names it)
  const cfgBefore = [configuredFamilies(cfg)].filter(Array.isArray).flat()
  const configAbs = path.resolve(ROOT, cfg.configFile?.path ?? 'ds-lint.config.json')
  const relConfig = path.relative(ROOT, configAbs)
  const configLabel = relConfig.startsWith('..') || path.isAbsolute(relConfig) ? configAbs : relConfig
  const listed = identity.families || []
  const generated = generatedAnnotation(identity.annotations?.[rule])

  // Already allowed: the config lists it. The config and the identity are not written; what the
  // identity still says is named. #361 — the decision ledger is: a family the config lists with no
  // decision there (listed by hand, a ledger write that failed, an identity edited while the
  // question was open) gets its decision recorded now, as a lost decision is on the other axes (#334).
  if (cfgBefore.includes(name)) {
    const notInIdentity = listed.length && !listed.includes(name)
    const stale = notInIdentity
      ? `\n  ⚠ .dna/identity.yaml's families.allowed does not list it, and \`dna check\` enforces that list while it is not empty, so "${name}" is still flagged there. \`dna start --force\` rewrites the list from the config.`
      : / — REVIEW: /.test(generated) ? `\n  Its line in .dna/identity.yaml still says REVIEW; the next \`dna start --force\` writes it without (the config's list is the decision). \`dna doctor\` already counts it as decided.` : ''
    const already = `✓ "${name}" is already allowed — ${configLabel} lists it in ${FAMILY_PATH}.`
    const decisionsPath = decisionsPathOf(ROOT, cfg)
    const label = ledgerLabel(ROOT, cfg, decisionsPath)
    let existing
    try { existing = readJsonlTolerant(decisionsPath).entries } catch (e) {
      return { code: 0, status: 'no-op', message: `${already} Nothing written.${stale}\n  ⚠ could not read ${label} (${ioDetail(ROOT, e)}) to check that its decision is recorded there.` }
    }
    if (existing.some((d) => d.type === 'allow' && d.rule === rule)) return { code: 0, status: 'no-op', message: `${already} Nothing written.${stale}` }
    const blocked = ledgerProblem(ROOT, cfg, { heldBy: `"${name}" is already allowed (${configLabel} lists it)` })
    if (blocked) return blocked
    // the reason an earlier `dna allow family` wrote on the identity line, when there is one
    const noted = (humanAnnotation(identity.annotations?.[rule]) ?? '').split(HUMAN_NOTE_SEP).find((p) => p.startsWith(FAMILY_NOTE_PREFIX + '"'))
    let reason = why
    if (noted) { try { reason = JSON.parse(noted.slice(FAMILY_NOTE_PREFIX.length)) } catch { /* not ours as written: --why */ } }
    const recorded = appendDecision(ROOT, cfg, { type: 'allow', rule, scope: name, reason }, { held: `"${name}" is already allowed (${configLabel} lists it)` })
    if (recorded.failure) return recorded.failure
    const otherWhy = reason !== why ? `\n  It is recorded with the reason .dna/identity.yaml holds on its line (${jsonForDisplay(reason)}); the --why given here was not used.` : ''
    return { code: 0, status: 'pass', message: `${already} ${configLabel} and .dna/identity.yaml are not written.\n  ${label} held no decision for it (it was listed by hand, or an earlier \`dna allow family\` could not record one): the decision is recorded now → ${label}${otherWhy}${stale}` }
  }

  // Everything is worked out before anything is asked or written.
  const identityText = readProjectText(identityPath)
  const form = splitEol(identityText)
  const edit = familyIdentityEdit(form.text.split('\n'), identity, name, familyNote(why), cfgBefore)
  if (edit.error) return fail(edit.error)
  // #279 (review F5) — the ledger must be readable and writable before anything is written
  const ledgerBlocked = ledgerProblem(ROOT, cfg)
  if (ledgerBlocked) return ledgerBlocked
  const seedOutside = outsideSeedRefusal(ROOT, cfg) // #444: this run appends a seed line
  if (seedOutside) return seedOutside
  try { fs.accessSync(identityPath, fs.constants.W_OK) } catch (e) { return fail(`✗ dna allow family ${name}: .dna/identity.yaml cannot be written (${ioDetail(ROOT, e)}) — nothing was written.`) }

  const configExists = cfg.configFile?.path != null
  // #721 review — on the learned engine, a family listed in allowedFamilies closes the colour axis
  // (core/closed-axes.mjs): said before the change is made, and after, when the axis is open now
  const closesPalette = currentEngine(cfg) === 'learned' && colourOpenByDefault(cfg)
  const closesText = `this closes the colour axis (learned engine): with a family in ${FAMILY_PATH}, a framework colour family that is not listed (and not declared by the project) is a finding, as on the old engine. To keep the palette open, allow one colour instead (dna allow color <value> --as <name>), or write "learn": { "closed": { "color": false } } in ${configExists ? configLabel : 'the config'}`
  const apply = `dna allow family ${name} --why ${shellArg(why)} --yes${configPath != null ? ` --config=${shellArg(configPath)}` : ''}`
  let before = null, after, summary
  if (configExists) {
    before = fs.readFileSync(configAbs, 'utf8')
    const r = appendToNestedArray(before, FAMILY_KEYS, name)
    if (r.problem) {
      const p = familyConfigProblem(r.problem, parseJsonText(before), name)
      return fail(`✗ dna allow family ${name}: nothing written — dna cannot add "${name}" to ${FAMILY_PATH} in ${configLabel} without rewriting what is there: ${p.why}. Add it by hand:\n${p.snippet.map((l) => `      ${l}`).join('\n')}\n  then run \`dna start --force\`: it writes "${name}" into .dna/identity.yaml from the config, with no REVIEW. .dna/identity.yaml and the decision ledger are written only together with the config change, so neither was touched (and the decision ledger will not hold this reason).`)
    }
    after = r.text
    summary = `add "${name}" to ${FAMILY_PATH}${closesPalette ? ` — ${closesText}` : ''}`
  } else {
    // No config file: the starter config `dna start` proposes, with the family in it.
    const found = discoverStarterSources(ROOT, [])
    const starter = starterConfigFor(found ? { ...structuredClone(DEFAULT_CONFIG), includePaths: found.dirs, tokenSources: found.tokenSources } : structuredClone(DEFAULT_CONFIG), found?.inventoryDirs ?? [])
    starter.rules[FAMILY_RULE] = { ...starter.rules[FAMILY_RULE], allowedFamilies: [name] }
    after = JSON.stringify(starter, null, 2) + '\n'
    summary = `the starter config \`dna start\` proposes (includePaths: [${starter.includePaths.join(', ')}], tokenSources: [${(starter.tokenSources || []).join(', ')}]), with "${name}" in ${FAMILY_PATH} — from then on \`dna check\` and \`dna start\` read it instead of dna's built-in defaults${closesPalette ? ` — ${closesText}` : ''}`
  }
  const proposal = { root: ROOT, userPath: cfg.configFile?.source === 'explicit', file: configLabel, abs: configAbs, before, after, summary, question: configExists ? `Add "${name}" to ${FAMILY_PATH} in ${configLabel}?` : `Create ${configLabel}?`, apply }
  if (ask && !yes) log(`  dna allow family ${name} changes a file outside .dna/ (default no):`)
  let settled
  try {
    [settled] = await settleProposals([proposal], { yes, ask, log })
  } catch (e) {
    return fail(`✗ dna allow family ${name}: could not write ${configLabel} (${ioDetail(ROOT, e)}) — nothing was written.`)
  }
  const follow = `.dna/identity.yaml${cfg.provenanceSeed ? ', the decision ledger and the provenance seed are' : ' and the decision ledger are'} written only together with the config change, so nothing was written`
  if (settled.outcome === 'proposed') {
    const shown = changedLines(before, after).map((l) => `        ${l}`).join('\n')
    // #500 — the command was asked to allow the family and did not: exit 1 (the change and the
    // command that applies it are printed), never a 0 a script reads as done
    return { code: 1, status: 'no-op', message: `not changed — "${name}" is not allowed: not an interactive terminal, so dna did not ask, and nothing outside .dna/ is changed without a yes. The change:\n    ${configLabel} (${before == null ? 'create' : 'edit'}) — ${summary}:\n${shown}\n  ${follow}; "${name}" stays unreviewed.\n  apply: ${apply}` }
  }
  // #653 — dna would not write the config (its real path leaves the repository): named, nothing written
  if (settled.outcome === 'refused') return fail(`✗ dna allow family ${name}: ${settled.refused} — nothing was written (.dna/identity.yaml and the decision ledger follow the config change, so neither was touched).`)
  if (settled.outcome === 'declined') {
    const said = settled.changed ? `it changed on disk after dna read it, so the change shown no longer applies to it` : settled.eof ? 'input closed' : 'you answered no'
    return { code: 0, status: 'no-op', message: `not changed — ${configLabel} (${said}): ${summary}. ${follow[0].toUpperCase()}${follow.slice(1)}; "${name}" stays unreviewed. To apply it later: ${apply}` }
  }

  // The config now lists the family (`written`). The identity, the ledger and the seed follow.
  const configLine = configExists ? `  ${configLabel} — "${name}" added to ${FAMILY_PATH}` : `  ${configLabel} — created: ${summary}`
  // the identity may have been edited while the question was open: then it is not overwritten
  let identityNow
  try { identityNow = readProjectText(identityPath) } catch { identityNow = null }
  // #361 — the reason given is printed back with the command that records it: run again, the
  // config lists the family and the missing decision is recorded (the "already allowed" path)
  const record = `dna allow family ${name} --why ${shellArg(why)}${configPath != null ? ` --config=${shellArg(configPath)}` : ''}`
  const finish = `Run \`dna start --force\`: it writes "${name}" into the identity from the config. Then record the decision (your reason, ${JSON.stringify(why)}, is not written anywhere yet): ${record} — with the config listing "${name}", it records only the decision.`
  if (identityNow !== identityText) return fail(`✗ dna allow family ${name}: ${configLabel} was changed ("${name}" added to ${FAMILY_PATH}), but .dna/identity.yaml changed on disk after dna read it, so it was not written, and no decision was recorded. ${finish}`)
  try {
    writeFileSafe(ROOT, identityPath, withEol(edit.lines.join('\n'), form)); io.mixedEol = form.mixed // #653
  } catch (e) {
    return fail(`✗ dna allow family ${name}: ${configLabel} was changed ("${name}" added to ${FAMILY_PATH}), but .dna/identity.yaml could not be written (${ioDetail(ROOT, e)}), and no decision was recorded. ${finish}`)
  }
  const seed = appendSeedIfConfigured(ROOT, cfg, rule, why)
  const recorded = appendDecision(ROOT, cfg, { type: 'allow', rule, scope: name, reason: why }, { held: `"${name}" was added to ${FAMILY_PATH} in ${configLabel} and .dna/identity.yaml was written` })
  const doneLines = `${configLine}\n  .dna/identity.yaml — families.allowed: ${name}${edit.held ? (/ — REVIEW: /.test(generated) ? ', its REVIEW note replaced by the reason' : ', the reason written as its note') : ' added, with the reason as its note'}${edit.filled.length ? ` (the list was empty, so \`dna check\` read the config's; it now holds the config's ${edit.filled.join(', ')} as well)` : ''}${edit.rewrittenInline ? '\n  .dna/identity.yaml — families.allowed rewritten from an inline list to one item per line, to hold the note' : ''}`
  if (recorded.failure) return withSeedFailure({ ...recorded.failure, message: `${recorded.failure.message}\n${doneLines}` }, seed, null)
  const off = (cfg.rules?.[FAMILY_RULE]?.severity ?? 'off') === 'off'
  const effect = off ? `\`${FAMILY_RULE}\` is off in ${configExists ? configLabel : 'the config'}, so \`dna check\` does not check colour families until it is switched on` : 'immediate effect on `dna check`'
  const message = `✓ allowed — colour family "${name}" (${effect}).\n${doneLines}\n  decision recorded → ${ledgerLabel(ROOT, cfg, recorded.path)}${seedWrittenLine(seed)}\n  The next \`dna start --force\` keeps "${name}" with that note and no REVIEW: it writes every family the config lists.\n  every ${shown(name)}-* shade is now legal${closesPalette ? `\n  ⚠ ${closesText}` : ''}`
  return withSeedFailure({ code: 0, status: 'pass', message }, seed, ledgerLabel(ROOT, cfg, recorded.path))
}

// Issue #139 fix — uniform across all four axes now (type/radius/color/spacing alike):
// an adopted entry's provenance (`from: "dna allow"`, `reason`) is self-preserving,
// independent of `provenanceSeed` (that mechanism is for importing authorship into
// freshly-OBSERVED entries, a different job — see start.mjs's module comment). This
// replaces the old asymmetric forceSurvivesNote/forceDropsNote pair: before this fix,
// type/spacing's VALUE survived `--force` but its provenance was silently overwritten to
// `from: code`, and radius/color's entry vanished entirely unless independently
// re-observed in source. Both gaps are closed the same way for every axis, so one
// message now accurately describes all four.
// Issue #351 — on a run that appended the seed line the "independent of whether
// `provenanceSeed` is configured" clause would read as if no seed were involved right under
// the line saying one was written: it says what is true there instead (the entry carries
// its own provenance, so the seed line is not what keeps it). Every other run is unchanged.
function forceSurvivesNote(msg, axis, seed = null, req = null) {
  const seedClause = seed?.written != null ? `the entry carries that provenance itself, so it does not depend on the seed line just appended to ${seed.written}` : 'independent of whether \`provenanceSeed\` is configured'
  return `${withScopeLines(msg, req)}\n  ✓ this ${axis} entry SURVIVES \`dna start --force\` with its value AND full provenance (from: "dna allow", reason) intact, verbatim — regardless of whether ${axis === 'spacing' ? 'this exact px' : 'the value'} is re-observed in source at re-extraction time, and ${seedClause}. If it's genuinely no longer found in source on a future --force, it stays (never silently discarded, never silently relabeled as a fresh \`from: code\` observation) and is annotated "${ADOPTED_NOTE}" so you can review and decide.`
}
