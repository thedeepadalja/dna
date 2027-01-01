/**
 * The provenance seed (`provenanceSeed`, #159) — reading it, which of its rules governs an
 * identity entry (`seedFor`), and whether an entry is still the seed's or a hand fix
 * (`seedGovernance`, issue #362, ADR-0005).
 *
 * Moved out of core/start.mjs (#362) so `dna check` and `dna doctor` ask the SAME question
 * `dna start --force` asks — "which entries does `--force` keep as recorded?" — without
 * importing the extractor (core/start.mjs imports core/lint.mjs). `core/start.mjs`
 * re-exports `loadSeed` and `adoptedEntriesOf`, so their callers are unchanged.
 */
import { readRegularText, escapeName } from './safe-read.mjs'
import fs from 'node:fs'
import path from 'node:path'
import { parseEntryLine, quoteValue } from './identity.mjs'

/** Issue #399 — the configured `provenanceSeed` is there but cannot be read as a seed file:
 *  `kind` is `'not-a-file'` (a directory, or a socket, pipe or device) or `'unreadable'`
 *  (permission denied and the like; `detail` is what the system answered). `seedPath` is the
 *  path as the config gives it. `message` is the one sentence every command prints after its
 *  `✗`; each adds what really happened in its own command ("— nothing was written"). */
export class SeedUnreadableError extends Error {
  /** Four more kinds: `'not-a-path'` — the key holds something that is no path (a number, a
   *  boolean, an object, a list); `detail` is what it holds ("a number"); `'blocked'` — a
   *  folder on the way to the seed is a file (ENOTDIR); `detail` says which. */
  constructor(seedPath, kind, detail = null, stat = null) {
    const quoted = JSON.stringify(String(seedPath))
    const what = stat?.isDirectory() ? 'a directory' : stat?.isFIFO() ? 'a named pipe' : stat?.isSocket() ? 'a socket' : stat?.isBlockDevice() || stat?.isCharacterDevice() ? 'a device' : 'something other than a regular file'
    super(escapeName(kind === 'not-a-path'
      ? `provenanceSeed is not a path (got ${detail})`
      : kind === 'blocked'
        ? `provenanceSeed ${quoted} cannot be used: ${detail}`
        : kind === 'not-a-file'
          ? `provenanceSeed ${quoted} is ${what}, not a JSONL file`
          : `provenanceSeed ${quoted} cannot be read (${detail})`)) // #653 review: a config's path, escaped
    this.name = 'SeedUnreadableError'
    this.seedPath = kind === 'not-a-path' ? JSON.stringify(seedPath) : String(seedPath)
    this.kind = kind
    this.detail = detail
  }
}
// what a value that is no path is, for "got a number"
const describeNonPath = (v) => (Array.isArray(v) ? 'a list' : v === null ? 'null' : typeof v === 'boolean' ? 'a boolean' : typeof v === 'object' ? 'an object' : `a ${typeof v}`)
// ENOTDIR on `p`: the folder on the way that is not a folder, said as the config would name it
function blockedBy(ROOT, p) {
  for (let a = path.dirname(p); a !== path.dirname(a); a = path.dirname(a)) {
    let st
    try { st = fs.statSync(a) } catch { continue }
    const r = path.relative(ROOT, a)
    const label = r === '' || r.startsWith('..') || path.isAbsolute(r) ? a : r.split(path.sep).join('/')
    return `${JSON.stringify(label)} is ${st.isFile() ? 'a file, not a directory' : 'not a directory'}`
  }
  return 'a folder on the way to it is not a directory'
}
// the system's answer without the absolute path inside it: `EACCES: permission denied`
const seedErrorDetail = (e) => {
  const first = String(e?.message ?? e).split('\n')[0].replace(/,\s+(?:open|stat|read|lstat)\s+'.*$/, '')
  return e?.code && !first.startsWith(e.code) ? `${e.code}: ${first}` : first
}

/** Issue #444 — where the configured seed file really is, and whether that is outside the
 *  project: `{ real, exists, outside }`, or null when the key is not a path. `real` follows
 *  every symlink — on the file (a link whose target does not exist yet included: an append
 *  would create that target) and on the folders above it — so a seed path inside the project
 *  that resolves outside it counts as outside. The project root is compared by its real path
 *  too. `exists`: a file (or anything else) is there to append to, after the links. */
export function seedPlace(ROOT, seedPath) {
  if (typeof seedPath !== 'string' || !seedPath) return null
  // the real path of `p`, its missing tail kept: the nearest folder above it that exists, real
  const realOf = (p) => {
    const tail = []
    for (let a = p; ; a = path.dirname(a)) {
      try { return path.join(fs.realpathSync(a), ...tail.reverse()) } catch { /* not there: one up */ }
      if (path.dirname(a) === a) return p
      tail.push(path.basename(a))
    }
  }
  let p = path.resolve(ROOT, seedPath)
  for (let hops = 0; hops < 40; hops++) { // a link is followed even when what it names does not exist
    let st
    try { st = fs.lstatSync(p) } catch { break }
    if (!st.isSymbolicLink()) break
    let to
    try { to = fs.readlinkSync(p) } catch { break }
    p = path.resolve(realOf(path.dirname(p)), to)
  }
  const real = realOf(p)
  let exists = false
  try { fs.statSync(real); exists = true } catch { /* nothing there yet */ }
  let rootReal = path.resolve(ROOT)
  try { rootReal = fs.realpathSync(rootReal) } catch { /* the root as given */ }
  const rel = path.relative(rootReal, real)
  const outside = rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)
  return { real, exists, outside }
}

// Issue #159 — returns both the parsed entries (each tagged with its source line number,
// for dead-rule/malformed-line reporting below) and the malformed lines `JSON.parse`
// rejected. Previously `.filter(Boolean)` silently dropped both blank lines and
// unparseable ones in the same pass — an artifact (the seed file) whose bad lines
// vanished with no trace, the exact "artifact exists without affecting behaviour"
// failure design law test 2 (packages/dna/CLAUDE.md) warns about.
export function loadSeed(ROOT, seedPath) {
  if (!seedPath) return { entries: [], malformed: [] } // no `provenanceSeed` key: nothing configured
  // (a value that is no path — `123`, `true`, an object, a list — is named, not thrown out of path.resolve)
  if (typeof seedPath !== 'string') throw new SeedUnreadableError(seedPath, 'not-a-path', describeNonPath(seedPath))
  const p = path.resolve(ROOT, seedPath)
  // Issue #399 — a CONFIGURED seed is told apart four ways (the key's absence above is the
  // first): a file that does not exist is returned as `missing` (named by the callers; the run
  // goes on with no seed rules); a directory or other non-file, and a file that cannot be
  // read, throw `SeedUnreadableError` — the callers name it and stop before anything is
  // written. Before, `existsSync` passed a directory and `readFileSync` died with an EISDIR
  // stack, and a path that did not exist dropped every seed rule without a word.
  let st
  try { st = fs.statSync(p) } catch (e) {
    if (e?.code === 'ENOENT') return { entries: [], malformed: [], missing: String(seedPath) }
    if (e?.code === 'ENOTDIR') throw new SeedUnreadableError(seedPath, 'blocked', blockedBy(ROOT, p))
    throw new SeedUnreadableError(seedPath, 'unreadable', seedErrorDetail(e))
  }
  if (!st.isFile()) throw new SeedUnreadableError(seedPath, 'not-a-file', null, st)
  let text
  try { text = readRegularText(p) } catch (e) { throw new SeedUnreadableError(seedPath, 'unreadable', seedErrorDetail(e)) }
  const lines = text.split('\n')
  const entries = []
  const malformed = []
  const invalid = []
  lines.forEach((line, i) => {
    if (!line) return // blank line — not malformed, nothing to report
    let parsed
    try { parsed = JSON.parse(line) } catch { malformed.push(i + 1); return }
    // Issue #409 — a line that parses but is no seed rule is not applied, and is named
    // (`invalid`, beside `malformed`): never guessed into one.
    const problem = seedLineProblem(parsed)
    if (problem) { invalid.push({ line: i + 1, ...problem }); return }
    // Non-enumerable: `__line` must never leak into `JSON.stringify(s)` when a seed
    // entry is rendered into `history:` verbatim below — identity.yaml output must stay
    // byte-identical to before this line-tracking was added.
    Object.defineProperty(parsed, '__line', { value: i + 1, enumerable: false })
    entries.push(parsed)
  })
  return { entries, malformed, invalid }
}

/** Issue #409 — the text fields of a seed line. Each is text when it is there; `null` is the
 *  same as leaving the field out (as every reader of the seed already treats it). */
const SEED_TEXT_FIELDS = ['rule', 'from', 'at', 'reason']
/** Issue #409 — why the parsed seed line `o` is no seed rule, or null when it is one:
 *  `{ problem, fix }`. Two kinds:
 *   - a `rule`, `from`, `at` or `reason` that is not text (`"reason":42`, `true`, an object, a
 *     list). Such a line used to be applied with its value turned into text (`42` → `"42"`):
 *     the identity recorded what the seed never said, and every `--force` then compared the
 *     number with its own text as different values (a false "reason replaced" line). The seed
 *     file is the authority, so a guessed conversion is invented data: named, not applied.
 *     (`rule` gets the same test as the other three: a number there used to be matched as
 *     the text `"42"` and an object as `"[object Object]"`.)
 *   - a line that is no JSON object (`42`, `"x"`, `[…]`, `null`): before, a number or a string
 *     stopped `dna start` with a TypeError and `null` / `false` was dropped without a word.
 *  `problem` reads after `seed line N: `; `fix` says how to write the line instead. */
export function seedLineProblem(o) {
  if (o === null || typeof o !== 'object' || Array.isArray(o)) {
    return { problem: `the line is ${describeNonPath(o)}, not a seed rule`, fix: 'write one JSON object per line ({"rule":"palette.ink","from":"design"})' }
  }
  // a line with no `rule` (or an empty one) names no entry: it used to be matched as the text
  // "undefined" and reported as a dead rule of that name
  if (o.rule == null || o.rule === '') return { problem: '"rule" is missing', fix: 'give it the identity entry it is for ("rule":"palette.<name>", or a glob such as "palette.accent-*")' }
  const bad = SEED_TEXT_FIELDS.filter((k) => o[k] != null && typeof o[k] !== 'string')
  if (!bad.length) return null
  return {
    problem: `${bad.map((k) => `"${k}" is ${describeNonPath(o[k])}`).join(', ')}, not text`,
    fix: `write ${bad.length === 1 ? 'it' : 'them'} as text: ` + bad.map((k) => `${JSON.stringify(k)}:${typeof o[k] === 'object' ? '"…"' : JSON.stringify(String(o[k]))}`).join(','),
  }
}

// seed rules use globs like "palette.on-dark-*" — match against "palette.<name>". The
// bare "*" rule is a GLOBAL decision (a direction note), not per-token authority: it
// goes to `history` only.
//
// Issue #200 (item 1) — specificity is no longer string length. String length silently
// conflated two different things: an exact rule name being longer than a glob (correct
// by accident) and two globs of coincidentally equal length having no principled winner
// at all (wrong: it fell back to seed-file order, and #159's dead-rule report then
// called the loser "dead" even though it genuinely matched). The deterministic order is:
//   1. an exact rule (no `*`) always beats any glob, regardless of length.
//   2. among globs, the one with more literal (non-`*`) characters wins — a glob with
//      MORE wildcarding is less specific even if the raw string is longer
//      (e.g. "palette.a**" has 1 literal char vs "palette.ab*" which has 2).
//   3. a genuine tie (same exactness, same literal-character count) has no winner by
//      rule alone — reported once as an "ambiguous seed rules" warning naming both
//      sides and which one was arbitrarily used, and neither side is reported dead
//      (see `matched`/`ambiguous` below and the `deadSeedRules` builder).
// See README.md's `provenanceSeed` section for this order documented for consumers.
function seedSpecificity(ruleStr) {
  const s = String(ruleStr)
  return { exact: !s.includes('*'), literal: s.replace(/\*/g, '').length }
}
function compareSpecificity(a, b) {
  const sa = seedSpecificity(a.rule)
  const sb = seedSpecificity(b.rule)
  if (sa.exact !== sb.exact) return sa.exact ? -1 : 1
  return sb.literal - sa.literal
}
/** Issue #362 — is this seed rule a glob (`palette.accent-*`)? */
export const isGlobRule = (rule) => String(rule).includes('*')
// `matched` (issue #159) doubles as the ambiguous-tie carrier: a Set that also holds an
// `.ambiguousSeedRules` Map (rule lookup key -> { rule, tied: [rule, rule, ...], used }),
// attached once by the caller alongside the Set itself, so this stays a single
// reference threaded through every `provLine` call site rather than a second parameter
// added to all of them. `tied` holds every rule in the tie (two or more — #200 review
// round 1: comparing only the top two silently dropped a third+ tied rule into the dead
// list even though it genuinely matched).
export const seedFor = (seed, rule, matched) => {
  const matches = seed
    .filter((s) => s.rule !== '*' && new RegExp('^' + String(s.rule).replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$').test(rule))
    .sort(compareSpecificity)
  const hit = matches[0]
  if (matches.length > 1) {
    const topSpec = seedSpecificity(matches[0].rule)
    // Issue #200 review round 1 — a tie is not necessarily two-way: take the FULL
    // leading run of rules whose specificity equals the top rule's (sorted, so ties
    // are contiguous from the start), not just `matches[1]`. With three or more equally
    // specific rules, comparing only the first two silently let every rule past the
    // second be reported dead by #159's builder even though it genuinely matched —
    // exactly the failure item 1 exists to prevent.
    const tied = matches.filter((m) => {
      const s = seedSpecificity(m.rule)
      return s.exact === topSpec.exact && s.literal === topSpec.literal
    })
    if (tied.length > 1) {
      // a true tie — every side genuinely matches, so none of them is "dead"; mark all,
      // not just the arbitrarily-chosen winner.
      if (matched) {
        for (const m of tied) matched.add(m)
        if (matched.ambiguousSeedRules && !matched.ambiguousSeedRules.has(rule)) {
          // Deterministic choice of "used": seed-file order — `Array.prototype.sort` is
          // stable, so among equally-specific rules the first one encountered in the
          // seed file (loadSeed's declaration order) sorts first and is used.
          matched.ambiguousSeedRules.set(rule, { rule, tied: tied.map((m) => String(m.rule)), used: String(tied[0].rule) })
        }
      }
      return hit
    }
  }
  if (hit && matched) matched.add(hit)
  return hit
}

/** The `from`/`at`/`reason` fields of an identity entry line, as `dna start` writes a
 *  freshly extracted entry (`provLine`) — the ONE spelling, so the stamp a seed rule
 *  would write and the entry read back from the file are compared in the same terms.
 *  `reason` is written only when there is one. */
export const provFields = ({ from, at, reason }) => `from: ${from}, at: ${at}${reason ? `, reason: ${quoteValue(reason)}` : ''}`

/** Issue #362 — what the seed line `s` stamps on an entry it governs, READ BACK the way the
 *  identity reader reads the line `provLine` writes from it (`parseEntryLine`): `{ from,
 *  at, reason }`, `at` null when the line gives none (dna then writes its own date, which
 *  is no part of the rule's stamp) and `reason` null when there is none. Rendering and
 *  re-reading — never comparing the raw seed fields — is what lets a reason holding quotes,
 *  a `#`, a tab or a non-string value compare equal to its own round trip. */
export function seedStampOf(s) {
  const at = s.at == null ? null : s.at
  const parsed = parseEntryLine(`x: { value: "", ${provFields({ from: s.from ?? 'code', at: at ?? '0', reason: s.reason ?? null })} }`)?.entry ?? {}
  return { from: String(parsed.from ?? ''), at: at == null ? null : String(parsed.at ?? ''), reason: parsed.reason ? String(parsed.reason) : null }
}
const entryReason = (e) => (e?.reason ? String(e.reason) : null)
// `stamp.reason === undefined`: the reason is no part of the stamp (a glob's, #410)
const stampHolds = (e, stamp) => String(e.from ?? 'code') === stamp.from && (stamp.at == null || String(e.at ?? '') === stamp.at) && (stamp.reason === undefined || entryReason(e) === stamp.reason)

/** Issue #362 — the seed as the identity file itself recorded it: its `history:` block, one
 *  seed line per item, written by the run that wrote the file. That is the seed an entry on
 *  disk was stamped from, so an entry still holding THAT stamp is the seed's even after the
 *  seed file was edited (the edit then lands, #158). An item that is not a JSON object with
 *  a `rule` is not a seed line and is left out. */
export function historySeed(identity) {
  const out = []
  for (const body of identity?.history ?? []) {
    try { const o = JSON.parse(body); if (o && typeof o === 'object' && o.rule != null) out.push(o) } catch { /* not a seed line */ }
  }
  return out
}

/**
 * Issue #362 (ADR-0005) — is the recorded entry `e` (non-`code` provenance) still governed
 * by the seed, and how? THE one answer, read by `adoptedEntriesOf` (what `--force` keeps),
 * by `provLine` (how a governed entry is re-stamped) and by `dna check` / `dna doctor`
 * (which entries are pinned).
 *
 *   `{ hit: null }`                 no live seed rule matches the entry's rule key.
 *   `{ hit, form: 'full' }`         the entry holds exactly the stamp of the rule — its
 *                                   `from`, its `at` (when the rule gives one) and its
 *                                   `reason` (none when the rule gives none) — of the live
 *                                   seed or of the seed in the identity's own `history`
 *                                   (`priorSeed`). Seed-governed: re-derived.
 *   `{ hit, form: 'glob-new' }`     a glob rule's own stamp on a token it began to govern
 *                                   (new on that run, or recorded `from: code` before): its
 *                                   `from`, the date it was first matched (any `at`), and
 *                                   ANY reason. Seed-governed: re-derived.
 *   `{ hit, form: null, handFix: true, previous }`
 *                                   anything else: a human changed `from` (or, under an exact
 *                                   rule, `at` or `reason`). A hand fix, kept verbatim; the
 *                                   seed rule is not applied.
 *
 * Issue #410 — the reason is no part of a glob's stamp. A glob gives a token no reason of its
 * own, so a reason on an entry it governs is the human's: one written on the `from: code`
 * entry before the glob claimed it (kept by `seedStamp`, core/start.mjs), or added or edited
 * since. Were it part of the stamp, the kept reason would make the next run read the entry
 * as a hand fix (no fixed point), and editing it would pin a value the human never chose to
 * pin. Under a glob, then, a hand fix is a changed `from`; under an exact rule — whose
 * `reason` is the seed file's — `from`, `at` (when the rule gives one) and `reason` must all
 * hold, and an exact rule's reason still replaces the recorded one (named in the diff).
 */
export function seedGovernance(e, seed, rule, priorSeed = []) {
  const hit = seedFor(seed, rule)
  if (!hit) return { hit: null, form: null }
  const previous = priorSeed.length ? seedFor(priorSeed, rule) ?? null : null
  const rules = previous ? [hit, previous] : [hit]
  if (rules.some((r) => stampHolds(e, seedStampOf(r)))) return { hit, form: 'full' }
  if (rules.some((r) => isGlobRule(r.rule) && stampHolds(e, { ...seedStampOf(r), at: null, reason: undefined }))) return { hit, form: 'glob-new' }
  return { hit, form: null, handFix: true, previous }
}

// Issue #139, generalized by #158 — uniform "recorded decisions survive --force"
// mechanism, ONE rule across all four axes (palette/type/spacingScale/radius). The
// predicate, applied to every entry of the identity that is about to be overwritten:
//
//   1. `from: code` (or no recorded `from` at all) → NOT preserved. A routine
//      observation; the fresh scan re-derives it, as it always has.
//   1b. `from: "dna allow"` → ALWAYS preserved, checked BEFORE the seed rule below.
//      That provenance is the record of an explicit `dna allow` command, written by this
//      tool into the identity file itself; it is never seed-derived, so a seed rule whose
//      glob happens to cover the same name must not send it down the re-derived path —
//      doing so would delete an explicit adoption the fresh scan can't reproduce. #139's
//      guarantee is unconditional and stays unconditional (test/seed-dead-rules.test.mjs
//      case 8 pins exactly this combination).
//   2. GOVERNED by a live rule in the configured `provenanceSeed` (`seedGovernance`) → NOT
//      preserved. Seed entries are meant to stay dynamically re-derived from the seed file
//      on every extraction (see `provLine` in core/start.mjs); freezing them here would
//      silently pin them against future seed-file edits — a real regression, which
//      test/radius-modeling.test.mjs's `[force-provenance]` coverage exists to catch. The
//      seed file, not the identity file, stays the source of truth for these.
//      Issue #362 (ADR-0005) — "governed" is no longer "a rule matches the name". It is
//      "the entry still holds what the rule stamps" (its `from`, `at` and `reason`; under a
//      glob, its `from` alone — #410; see `seedGovernance`). An entry whose `from`, `at` or `reason` a human changed is a hand
//      fix: it falls to rule 3 and the seed never overwrites it. Before #362 a seed line for
//      `palette.card` reverted a hand-set `card` (value included) and re-stamped it with
//      the seed's authority on a value the seed never saw.
//   3. ANY other `from` (`dna allow`, `figma`, `design`, or anything a human typed) →
//      carried through VERBATIM, value AND from/at/reason, whether or not the fresh
//      source scan reproduces it; annotated `ADOPTED_NOTE` when it doesn't.
//
// #139 originally scoped this to `from === 'dna allow'` alone, on the reasoning that a
// non-code `from` implied a seed match. It doesn't: a hand-written `from: figma` entry
// that no seed rule covers was neither re-derived (nothing in source produces `figma`)
// nor preserved — it was silently wiped, which is the design law's sharpest case (a
// destructive write with no re-run, `packages/dna/CLAUDE.md`). Rule 2 now tests seed
// governance DIRECTLY rather than inferring it from the `from` string, so the
// dynamic-reapplication guarantee is kept exactly where it actually applies.
//
// `rulePrefix` is the axis's own `provLine` rule namespace, so the seed probe asks
// precisely the question that matters: "if this entry were freshly extracted, would a
// seed rule stamp its provenance?" `priorSeed` (#362) is the seed the identity recorded
// in its `history` block (`historySeed`).
// Exported (issue #250) for `core/allow.mjs`, which must place a new entry where this
// function's result is rendered — the block's trailing run — and so has to ask the same
// question rather than a look-alike of it.
export function adoptedEntriesOf(entries, seed = [], rulePrefix = '', priorSeed = []) {
  return Object.entries(entries || {}).filter(([name, e]) => {
    if (!e || !e.from || e.from === 'code') return false
    if (e.from === 'dna allow') return true
    return !seedGovernance(e, seed, rulePrefix + name, priorSeed).form
  })
}

/** Issue #362 — the entries of `entries` a live seed rule matches and that are kept as hand
 *  fixes (`seedGovernance`): `[{ rule, name, entry, seedRule, seedLine, stamp }]`, `stamp`
 *  being what the rule would have written (`seedStampOf`; a glob's: its `from` only, `at` and
 *  `reason` null — #410). `matched` (the live-rule Set,
 *  see `seedFor`) records each rule as exercised: it is named as not applied, never as dead. */
export function handFixesOf(entries, seed = [], rulePrefix = '', priorSeed = [], matched) {
  const out = []
  for (const [name, e] of Object.entries(entries || {})) {
    if (!e || !e.from || e.from === 'code' || e.from === 'dna allow') continue
    const rule = rulePrefix + name
    const g = seedGovernance(e, seed, rule, priorSeed)
    if (!g.handFix) continue
    seedFor(seed, rule, matched)
    // #410 review — a glob's stamp is its `from` alone (`seedGovernance`): never its own at or reason
    const full = seedStampOf(g.hit)
    out.push({ rule, name, entry: e, seedRule: String(g.hit.rule), seedLine: g.hit.__line ?? null, stamp: isGlobRule(g.hit.rule) ? { from: full.from, at: null, reason: null } : full })
  }
  return out
}
