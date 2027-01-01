/**
 * Issue #496 — the corpus scorecard: scores a set of corpus snapshots (test/corpus/run.mjs)
 * against the graded labels (labels.json), the independent-sweep misses (misses.json), the
 * canaries (canaries/canaries.json) and the history-replay aggregates (replay.json); and (#553)
 * a replay set (run.mjs --replay) against the graded blocks (replay-labels.json).
 *
 * Pure functions: no file or network access here; run.mjs `--score <label>` reads the files
 * and calls scoreSnapshots(). test/corpus/README.md documents the data and the metrics.
 *
 * Matching (matchLabels): a label is `matched` when the snapshot holds a finding of the same
 * rule in the same file whose line is within ±LINE_TOLERANCE of the label's, one finding for
 * at most one label (so several labels on one line need several findings). A label with a
 * `valueKey` only matches a finding whose value normalises to the same key; a label with no
 * valueKey matches on rule, file and line alone. A label with a valueKey also matches a finding
 * that has no file or line (`ghost-tokens`), by rule and valueKey alone. A label that finds no
 * finding is `unmatched`, with its cause; it is counted and listed, never dropped.
 */

export const LINE_TOLERANCE = 3
export const VERDICTS = Object.freeze(['real_drift', 'false_positive', 'intentional', 'out_of_scope', 'unclear'])
export const SOURCES = Object.freeze(['ai', 'reviewer', 'founder'])
/** Lowest to highest. A label of a higher source replaces the one lower-source label it is about
 *  (founder > reviewer > ai), see resolveLabels. */
export const SOURCE_RANK = Object.freeze({ ai: 0, reviewer: 1, founder: 2 })
/** Label kinds that are not a finding to match: a `value-skip` is a construct dna skips by design
 *  (`font-primary-unread`), not a finding. */
export const KINDS = Object.freeze(['finding', 'value-skip'])
const isUngraded = (l) => l.verdict === null
const isUnplaceable = (l) => typeof l.unplaceable === 'string' && l.unplaceable !== ''
const isValueSkip = (l) => l.kind === 'value-skip'
export const CANARY_EXPECTATIONS = Object.freeze(['caught', 'named-unread'])
export const CANARY_RESULTS = Object.freeze(['caught', 'named-unread', 'silent', 'not-run'])

const isObj = (x) => x && typeof x === 'object' && !Array.isArray(x)
const ratio = (n, d) => (d > 0 ? n / d : null)

/** The comparable form of a finding's value or of a label's valueKey: for `ghost-tokens` the
 *  custom-property name, otherwise the text before the ` → advice` or ` (note)` dna appends,
 *  lower-cased, spaces collapsed. null when there is nothing to compare. */
export function normaliseValueKey(value, rule) {
  const v = String(value ?? '')
  if (rule === 'ghost-tokens') { const m = v.match(/--[A-Za-z0-9_-]+/); return m ? m[0] : null }
  const head = v.split(/\s+(?:→|->)\s+|\s+\(/)[0].trim().toLowerCase().replace(/\s+/g, ' ')
  return head || null
}
const findingKey = (f) => normaliseValueKey(f.value ?? f.message, f.rule)
/** Rules whose findings carry no file or line (dna builds a `ghost-tokens` finding with file and
 *  line null), so a label of one can only be matched by its valueKey. */
export const UNPLACED_RULES = Object.freeze(new Set(['ghost-tokens']))
const unlocatableLabel = (l) => l.valueKey == null && (l.line === 0 || UNPLACED_RULES.has(l.rule))
const hasLocation = (f) => typeof f.file === 'string' && f.file !== '' && Number.isInteger(f.line)

/** Check the shape of a label list; returns the labels. Throws on the first problem, since a
 *  label that does not parse must stop a scorecard, not vanish from it. */
export function validateLabels(labels) {
  if (!Array.isArray(labels)) throw new Error('labels must be an array')
  labels.forEach((l, i) => {
    const where = `label ${i}`
    if (!isObj(l)) throw new Error(`${where}: not an object`)
    for (const k of ['slug', 'rule']) if (typeof l[k] !== 'string' || !l[k]) throw new Error(`${where}: ${k} must be a non-empty string`)
    if (typeof l.file !== 'string') throw new Error(`${where}: file must be a string (empty only for a label with no place)`)
    if (!Number.isInteger(l.line) || l.line < 0) throw new Error(`${where}: line must be a whole number, 0 or more`)
    if (!SOURCES.includes(l.source)) throw new Error(`${where}: source "${l.source}" is not one of ${SOURCES.join(', ')}`)
    // a reviewer label waiting to be graded has verdict null (and reason null); nothing else may
    if (l.verdict === null) { if (l.source !== 'reviewer') throw new Error(`${where}: verdict null (ungraded) is only for a reviewer label`) }
    else if (!VERDICTS.includes(l.verdict)) throw new Error(`${where}: verdict "${l.verdict}" is not one of ${VERDICTS.join(', ')}`)
    if (l.kind != null && !KINDS.includes(l.kind)) throw new Error(`${where}: kind "${l.kind}" is not one of ${KINDS.join(', ')}`)
    if (l.unplaceable != null && (typeof l.unplaceable !== 'string' || !l.unplaceable)) throw new Error(`${where}: unplaceable must be a non-empty reason string`)
    if (l.valueKey != null && typeof l.valueKey !== 'string') throw new Error(`${where}: valueKey must be a string or null`)
    if (l.confirmation != null) validateConfirmation(l.confirmation, VERDICTS, where)
  })
  return labels
}

/** A fixed order of labels by their own fields (not by where they sit in the file): the tie-break
 *  of `resolveLabels` (#524). */
const compareLabels = (a, b) => {
  const key = (l) => [l.slug, l.file, l.rule, l.line, l.valueKey ?? '', l.verdict ?? '', l.reason ?? '']
  const ka = key(a), kb = key(b)
  for (let i = 0; i < ka.length; i++) if (ka[i] !== kb[i]) return ka[i] < kb[i] ? -1 : 1
  return 0
}

/** The labels a score uses. Sources rank founder > reviewer > ai: each label of a higher source
 *  replaces the one lower-source label it is about, so a founder label beats a reviewer label
 *  beats an AI label. A label is about another when it has the same slug, file and rule, its line
 *  is within ±LINE_TOLERANCE (both lines 0 for an unlocated label) and its valueKey is equal or
 *  missing on either side; the nearest one (an equal valueKey first) is replaced, and each lower
 *  label is replaced at most once. A label about no lower label is added. A reviewer label with
 *  verdict null is not yet graded: it replaces nothing and is returned in `ungraded`, not scored.
 *  Returns { labels, replaced: [{ by, replaces, founder, ai }…], added: [label…], ungraded: [label…] };
 *  `founder` and `ai` repeat `by` and `replaces` for the older callers. */
export function resolveLabels(all) {
  validateLabels(all)
  const ungraded = all.filter(isUngraded)
  const graded = all.filter((l) => !isUngraded(l))
  const out = graded.filter((l) => l.source === 'ai').map((l) => ({ ...l }))
  const replaced = [], added = []
  for (const source of ['reviewer', 'founder']) {
    const taken = new Set()
    // #524: the pairing never depends on the order of the file. Labels of this source are taken in
    // a fixed order of their own fields, and when two lower labels are equally near, the one whose
    // verdict is the `aiVerdict` the label records is replaced, then the one whose own fields sort
    // first (the file order only decides between labels identical in every field).
    for (const f of graded.filter((l) => l.source === source).sort(compareLabels)) {
      const fk = f.valueKey == null ? null : normaliseValueKey(f.valueKey, f.rule)
      let best = -1, bestScore = null
      const better = (s1, s2) => { for (let k = 0; k < 3; k++) if (s1[k] !== s2[k]) return s1[k] < s2[k]; const c = compareLabels(out[s1[3]], out[s2[3]]); return c < 0 || (c === 0 && s1[3] < s2[3]) }
      out.forEach((a, i) => {
        if (SOURCE_RANK[a.source] >= SOURCE_RANK[f.source] || taken.has(i) || a.slug !== f.slug || a.file !== f.file || a.rule !== f.rule) return
        const d = Math.abs(a.line - f.line)
        if (f.line === 0 || a.line === 0 ? d !== 0 : d > LINE_TOLERANCE) return
        const ak = a.valueKey == null ? null : normaliseValueKey(a.valueKey, a.rule)
        if (ak != null && fk != null && ak !== fk) return
        const score = [ak != null && ak === fk ? 0 : 1, d, f.aiVerdict != null && a.verdict === f.aiVerdict ? 0 : 1, i]
        if (!bestScore || better(score, bestScore)) { best = i; bestScore = score }
      })
      if (best >= 0) { taken.add(best); replaced.push({ by: f, replaces: out[best], founder: f, ai: out[best] }); out[best] = { ...f } } else { added.push(f); out.push({ ...f }) }
    }
  }
  return { labels: out, replaced, added, ungraded }
}

/** Review of #540 — the learned engine's one verdict raises two rules for every value the old
 *  engine's value rules (and `prefer-token-class`, for a value only observed) judged (ADR-0006 §3). A label graded on one of those old rules is about the
 *  VALUE at its place, so it also matches a verdict finding there (same file, line tolerance and
 *  valueKey) about a value of the kind the old rule judged (the finding's `kind`; one with none is
 *  not excluded). The old engine raises neither verdict rule, so its scores are unchanged. */
export const VERDICT_RULES = Object.freeze(['off-system-near-miss', 'unusual-value'])
export const VALUE_RULES = Object.freeze(new Map([
  ['off-grid-spacing', ['spacing']], ['prefer-scale-step', ['spacing']], ['arbitrary-values', ['spacing', 'fontSize', 'radius']],
  ['color-family-allowlist', ['color']], ['font-family-allowlist', ['fontFamily']], ['builtin-type-size', ['fontSize']],
  // a value the identity holds only as observed usage was `prefer-token-class` on the old engine
  // ("the identity already accepts this value"); usage never declares a value on the learned one
  // (ADR-0006 §2), so the same value at the same place is the verdict's
  ['prefer-token-class', ['spacing', 'fontSize', 'radius', 'color']],
]))
const findingRulesFor = (rule) => (VALUE_RULES.has(rule) ? [rule, ...VERDICT_RULES] : [rule])
const sameKind = (rule, f) => f.kind == null || VALUE_RULES.get(rule).includes(f.kind)

/** Match labels to findings. Both are plain arrays; the result is an array, one entry per label,
 *  holding the index of the finding it matched or -1. One finding is matched by at most one label:
 *  candidate pairs are taken in this order — a valueKey match first, then the label's own rule
 *  (before a verdict rule standing in for it, `VALUE_RULES`), then the nearest line, then the
 *  earlier label, then the earlier finding — so the result does not depend on anything else.
 *  Labels and findings of other rules (but a value rule's verdict rules) or files never meet. */
export function matchLabels(labels, findings) {
  const result = new Array(labels.length).fill(-1)
  const byRule = new Map()
  findings.forEach((f, j) => { if (!byRule.has(f.rule)) byRule.set(f.rule, []); byRule.get(f.rule).push(j) })
  const pairs = []
  labels.forEach((l, i) => {
    const lk = l.valueKey == null ? null : normaliseValueKey(l.valueKey, l.rule)
    for (const rule of findingRulesFor(l.rule)) {
      const other = rule === l.rule ? 0 : 1
      for (const j of byRule.get(rule) ?? []) {
        const f = findings[j]
        if (other && !sameKind(l.rule, f)) continue
        const fk = findingKey(f)
        if (lk != null && lk !== fk) continue
        const labelLocated = l.line > 0
        if (hasLocation(f) && labelLocated) {
          if (f.file !== l.file) continue
          const d = Math.abs(f.line - l.line)
          if (d > LINE_TOLERANCE) continue
          pairs.push([lk != null ? 0 : 1, other, d, i, j])
        } else if (lk != null) { // a valueKey alone: the finding or the label has no line to compare
          if (hasLocation(f) && l.file !== '' && f.file !== l.file) continue
          pairs.push([0, other, 0, i, j])
        }
      }
    }
  })
  pairs.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2] || a[3] - b[3] || a[4] - b[4])
  const used = new Set()
  for (const [, , , i, j] of pairs) if (result[i] < 0 && !used.has(j)) { result[i] = j; used.add(j) }
  return result
}

// ── metrics ───────────────────────────────────────────────────────────────────────────────
const emptyTally = () => ({ labels: 0, matched: 0, unmatched: 0, byVerdict: Object.fromEntries(VERDICTS.map((v) => [v, { total: 0, matched: 0 }])), findings: 0, unlabelled: 0, doctorCovered: 0 })

/** #590 — rules a check no longer reports on the learned engine because another command reports
 *  them instead (ADR-0006 §3): `ghost-tokens` moved to doctor's `unused-tokens` line. A real-drift
 *  label of such a rule that check does not report is `covered by doctor` only when the run's
 *  `doctor --json` list (the snapshot's `doctor.unusedTokens.unused`, recorded by run.mjs) holds
 *  that exact token; a label with no valueKey, or a run with no list, is never covered. Counted
 *  apart (`recallWithDoctor`), never folded into the check-only recall. #591 — the slice recall
 *  gate and the readiness bar read `recallWithDoctor` (founder, 2026-11-13); the check-only recall
 *  is still printed beside it. */
export const DOCTOR_COVERED_RULES = Object.freeze(new Set(['ghost-tokens']))
export function doctorCovers(label, snap) {
  if (!DOCTOR_COVERED_RULES.has(label.rule) || label.valueKey == null) return false
  const list = snap?.doctor?.unusedTokens?.unused
  if (!Array.isArray(list)) return false
  const key = normaliseValueKey(label.valueKey, label.rule)
  return key != null && list.includes(key)
}

/** The ratios of a tally. strict and lenient are the test's definitions (REPORT.md of the 0.2.30
 *  test): strict = real_drift / (real_drift + intentional + false_positive), lenient = (real_drift
 *  + intentional) / the same denominator, over the labels still reported; out_of_scope and
 *  unclear are in neither. strictAll counts them in the denominator. */
export function ratiosOf(t) {
  const v = (k) => t.byVerdict[k]
  const rd = v('real_drift'), fp = v('false_positive')
  const reported = (k) => v(k).matched
  const den = reported('real_drift') + reported('intentional') + reported('false_positive')
  return {
    recallRealDrift: ratio(rd.matched, rd.total),
    // #590 — the same, with the real-drift labels doctor names (doctorCovers) counted as reported
    recallWithDoctor: ratio(rd.matched + (t.doctorCovered ?? 0), rd.total),
    falsePositivesRemoved: ratio(fp.total - fp.matched, fp.total),
    precisionStrict: ratio(reported('real_drift'), den),
    precisionLenient: ratio(reported('real_drift') + reported('intentional'), den),
    precisionStrictAll: ratio(reported('real_drift'), t.matched),
  }
}

const finish = (t) => ({ ...t, ...ratiosOf(t) })

/** Whether the miss is reported: a finding in the same file within ±LINE_TOLERANCE lines, and
 *  when the miss names a value, one that holds it. */
function missReported(miss, findings) {
  const value = miss.value ? String(miss.value).toLowerCase() : null
  return findings.some((f) => hasLocation(f) && f.file === miss.file && Math.abs(f.line - miss.line) <= LINE_TOLERANCE &&
    (!value || [f.value, f.message, f.snippet].some((s) => typeof s === 'string' && s.toLowerCase().includes(value))))
}

const lintStep = (snap) => (snap?.check?.stepResults ?? []).find((s) => s.id === 'lint') ?? null
const namedFiles = (step) => new Set([...(step?.skipped ?? []), ...(step?.unread ?? [])].map((e) => (typeof e === 'string' ? e : e?.file)).filter(Boolean))

/** One canary's result: `caught` (a finding in its file holds the planted value), `named-unread`
 *  (its file is named in lint's skipped or unread list), `silent` (neither) or `not-run`. */
export function classifyCanary(canary, snap) {
  if (!snap) return { result: 'not-run', why: 'no snapshot' }
  if (snap.status !== 'ok' || !Array.isArray(snap.check?.findings)) return { result: 'not-run', why: `status ${snap.status}${snap.check ? '' : ', no check output'}` }
  const value = String(canary.value).toLowerCase()
  if (snap.check.findings.some((f) => f.file === canary.file && [f.value, f.message, f.snippet].some((s) => typeof s === 'string' && s.toLowerCase().includes(value)))) return { result: 'caught' }
  if (namedFiles(lintStep(snap)).has(canary.file)) return { result: 'named-unread' }
  return { result: 'silent' }
}

/** The replay aggregates: PRs replayed and blocked, and of the sampled blocks how many were
 *  justified, partly justified or false. falseBlockShare = false / sampled. */
export function replayScore(replay) {
  if (!isObj(replay) || !Array.isArray(replay.repos)) throw new Error('replay: repos must be an array')
  const sum = { repos: replay.repos.filter((r) => !(r.pr_replay === undefined && r.sample === undefined && r.added)).length, prsReplayed: 0, prsBlocked: 0, prsWarningsOnly: 0, sampled: 0, justified: 0, partly: 0, false: 0 }
  for (const r of replay.repos) {
    const p = r.pr_replay, s = r.sample
    // #569 — a repo added to the replay later has a t0 and no 0.2.30 aggregates (both absent)
    if (p === undefined && s === undefined && r.added) continue
    if (!isObj(p) || !isObj(s)) throw new Error(`replay: ${r.slug}: pr_replay and sample are required`)
    if (s.sampled !== s.justified + s.partly + s.false) throw new Error(`replay: ${r.slug}: sampled ${s.sampled} is not justified + partly + false`)
    if (s.sampled > p.prs_with_errors) throw new Error(`replay: ${r.slug}: more blocks sampled (${s.sampled}) than blocked (${p.prs_with_errors})`)
    sum.prsReplayed += p.prs_replayed; sum.prsBlocked += p.prs_with_errors; sum.prsWarningsOnly += p.prs_with_warnings_only
    sum.sampled += s.sampled; sum.justified += s.justified; sum.partly += s.partly; sum.false += s.false
  }
  return { ...sum, blockedShare: ratio(sum.prsBlocked, sum.prsReplayed), falseBlockShare: ratio(sum.false, sum.sampled) }
}

/** Score a set of snapshots.
 *   labels      every label, both sources (resolveLabels applies the founder override)
 *   misses      [{ slug, file, line, real_miss, value? }]
 *   snapshots   Map slug → snapshot of the run under test
 *   categories  Map slug → category, for a label whose repo has no snapshot
 *   canaries    [{ slug, construct, file, value, expect }] or null
 *   canarySnapshots  Map slug → snapshot of the canary run (default: snapshots)
 *   replay      the replay.json document or null */
export function scoreSnapshots({ labels, misses = [], snapshots, categories = new Map(), canaries = null, canarySnapshots = snapshots, replay = null, conflicts = 0 }) {
  const resolved = resolveLabels(labels)
  const cats = new Map()
  const tallyOf = (c) => { if (!cats.has(c)) cats.set(c, emptyTally()); return cats.get(c) }
  const total = emptyTally()
  const unmatched = []
  let unlocatableCount = 0
  const scoredRepos = new Set(), unscoredRepos = new Map()
  const categoryOf = (slug) => snapshots.get(slug)?.category ?? categories.get(slug) ?? 'unknown'
  const scored = (snap) => !!snap && snap.status === 'ok' && Array.isArray(snap.check?.findings)
  const causeOf = (snap) => (!snap ? 'repo-not-run' : snap.status !== 'ok' ? `repo-${snap.status}` : 'repo-no-check-output')

  // labels that are not a finding to match: counted and listed apart, never in recall
  const unplaceable = [], valueSkips = []
  const toScore = []
  for (const l of resolved.labels) {
    const row = { slug: l.slug, file: l.file, line: l.line, rule: l.rule, verdict: l.verdict, source: l.source }
    if (isValueSkip(l)) valueSkips.push({ ...row, reason: l.reason })
    else if (isUnplaceable(l)) unplaceable.push({ ...row, why: l.unplaceable })
    else toScore.push(l)
  }
  const bySlug = new Map()
  toScore.forEach((l) => { if (!bySlug.has(l.slug)) bySlug.set(l.slug, []); bySlug.get(l.slug).push(l) })
  for (let [slug, ls] of [...bySlug].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    const snap = snapshots.get(slug)
    const cat = categoryOf(slug)
    if (!scored(snap)) {
      unscoredRepos.set(slug, causeOf(snap))
      for (const l of ls) unmatched.push({ slug, file: l.file, line: l.line, rule: l.rule, verdict: l.verdict, source: l.source, cause: causeOf(snap), scored: false })
      continue
    }
    scoredRepos.add(slug)
    const findings = snap.check.findings
    // a label with no valueKey and no place (no line, or a rule whose findings have none) can match nothing
    const unlocatable = ls.filter(unlocatableLabel)
    for (const l of unlocatable) { unlocatableCount++; unmatched.push({ slug, file: l.file, line: l.line, rule: l.rule, verdict: l.verdict, source: l.source, cause: 'unlocatable', scored: false }) }
    ls = ls.filter((l) => !unlocatableLabel(l))
    const m = matchLabels(ls, findings)
    const matchedFindings = new Set(m.filter((j) => j >= 0))
    for (const t of [tallyOf(cat), total]) {
      t.findings += findings.length
      t.unlabelled += findings.length - matchedFindings.size
    }
    ls.forEach((l, i) => {
      for (const t of [tallyOf(cat), total]) {
        t.labels++
        t.byVerdict[l.verdict].total++
        if (m[i] >= 0) { t.matched++; t.byVerdict[l.verdict].matched++ } else t.unmatched++
      }
      if (m[i] >= 0) return
      const byDoctor = l.verdict === 'real_drift' && doctorCovers(l, snap)
      if (byDoctor) for (const t of [tallyOf(cat), total]) t.doctorCovered++
      unmatched.push({ slug, file: l.file, line: l.line, rule: l.rule, verdict: l.verdict, source: l.source, cause: 'not-reported', scored: true, ...(byDoctor ? { coveredBy: 'doctor unused-tokens' } : {}) })
    })
  }

  for (const [slug, snap] of snapshots) if (scored(snap) && snap.category !== 'canary') scoredRepos.add(slug) // a repo with no label is still scored for misses and silent passes

  // recall of the independent sweep's real misses, over the repos that were scored
  const realMisses = misses.filter((x) => x.real_miss === true)
  let missesScored = 0, missesReported = 0
  const missesUnscored = realMisses.filter((x) => !scoredRepos.has(x.slug)).length
  for (const x of realMisses) {
    if (!scoredRepos.has(x.slug)) continue
    missesScored++
    if (missReported(x, snapshots.get(x.slug).check.findings)) missesReported++
  }

  // silent passes: a repo that passed having examined nothing and named nothing it skipped
  const silentRepos = []
  for (const [slug, snap] of [...snapshots].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    if (!scored(snap) || snap.category === 'canary') continue
    const lint = lintStep(snap)
    if (lint && lint.examined === 0 && namedFiles(lint).size === 0 && snap.check.findings.length === 0) silentRepos.push(slug)
  }

  let canaryOut = null
  if (canaries) {
    const rows = canaries.map((c) => ({ slug: c.slug, construct: c.construct, file: c.file, expect: c.expect, ...classifyCanary(c, canarySnapshots.get(c.slug)) }))
    for (const r of rows) r.meetsExpectation = r.result === 'caught' || (r.result === 'named-unread' && r.expect === 'named-unread')
    const count = (k) => rows.filter((r) => r.result === k).length
    canaryOut = { total: rows.length, caught: count('caught'), namedUnread: count('named-unread'), silent: count('silent'), notRun: count('not-run'), meetExpectation: rows.filter((r) => r.meetsExpectation).length, rows }
  }

  const categoriesOut = {}
  for (const [c, t] of [...cats].sort((a, b) => (a[0] < b[0] ? -1 : 1))) categoriesOut[c] = { repos: [...scoredRepos].filter((s) => categoryOf(s) === c).length, ...finish(t) }
  const silentCanaries = canaryOut ? canaryOut.silent : 0
  return {
    schema: 1,
    labels: {
      total: resolved.labels.length, scored: total.labels, unlocatable: unlocatableCount,
      unscored: toScore.length - total.labels - unlocatableCount,
      unplaceable: unplaceable.length, valueSkips: valueSkips.length, ungraded: resolved.ungraded.length,
      bySource: Object.fromEntries(SOURCES.map((k) => [k, resolved.labels.filter((l) => l.source === k).length])),
      founderReplaced: resolved.replaced.filter((r) => r.by.source === 'founder').length, founderAdded: resolved.added.filter((l) => l.source === 'founder').length,
      reviewerReplaced: resolved.replaced.filter((r) => r.by.source === 'reviewer').length, reviewerAdded: resolved.added.filter((l) => l.source === 'reviewer').length,
    },
    repos: { scored: scoredRepos.size, unscored: Object.fromEntries([...unscoredRepos].sort((a, b) => (a[0] < b[0] ? -1 : 1))) },
    total: { repos: scoredRepos.size, ...finish(total) },
    categories: categoriesOut,
    misses: { realMisses: realMisses.length, scored: missesScored, reported: missesReported, unscored: missesUnscored, recall: ratio(missesReported, missesScored) },
    silentPasses: { repos: silentRepos, canaries: silentCanaries, total: silentRepos.length + silentCanaries },
    canaries: canaryOut,
    replay: replay ? replayScore(replay) : null,
    labelConflicts: conflicts,
    unmatched,
    unplaceable,
    valueSkips,
    ungraded: resolved.ungraded.map((l) => ({ slug: l.slug, file: l.file, line: l.line, rule: l.rule, source: l.source })),
  }
}

// ── text ──────────────────────────────────────────────────────────────────────────────────
const f3 = (x) => (x == null ? '-' : x.toFixed(3))
const pct = (x) => (x == null ? '-' : `${(x * 100).toFixed(1)}%`)

export function formatScore(s, label = '') {
  const out = [`dna corpus scorecard${label ? ` — ${label}` : ''}`]
  if (s.engine && s.engine !== 'old') out.push(`engine: ${s.engine} (experimental)`) // #544 — a label from a run of the old engine reads as before
  out.push(`${s.labels.scored} of ${s.labels.total} label(s) scored over ${s.repos.scored} repo(s); ${s.labels.unlocatable} label(s) have no valueKey and no place, so nothing can match them (listed as unmatched, not scored); ${s.labels.unscored} label(s) in ${Object.keys(s.repos.unscored).length} repo(s) not scored (${[...new Set(Object.values(s.repos.unscored))].join(', ') || 'none'})`)
  out.push(`label sources (graded labels used): ${SOURCES.map((k) => `${k} ${s.labels.bySource[k]}`).join(', ')}`)
  if (s.labels.reviewerReplaced || s.labels.reviewerAdded) out.push(`reviewer labels: ${s.labels.reviewerReplaced} replaced an AI label, ${s.labels.reviewerAdded} added`)
  if (s.labels.founderReplaced || s.labels.founderAdded) out.push(`founder labels: ${s.labels.founderReplaced} replaced a lower-source label, ${s.labels.founderAdded} added`)
  out.push(`ungraded reviewer labels (verdict null, skipped, not scored): ${s.labels.ungraded}`)
  if (s.labels.unplaceable) out.push(`unplaceable labels: ${s.labels.unplaceable} (the label points at a value the 0.2.30 test injected, so no run can reach it; not scored, not lost recall)`)
  if (s.labels.valueSkips) out.push(`value-skip labels: ${s.labels.valueSkips} (a construct dna skips by design, not a finding; not scored)`)
  const row = (name, repos, t) => [name.padEnd(22), String(repos).padStart(5), String(t.labels).padStart(7), String(t.unmatched).padStart(9), f3(t.recallRealDrift).padStart(7), f3(t.falsePositivesRemoved).padStart(8), f3(t.precisionStrict).padStart(7), f3(t.precisionLenient).padStart(8)].join(' ')
  out.push('', ['category'.padEnd(22), 'repos'.padStart(5), 'labels'.padStart(7), 'unmatched'.padStart(9), 'recall'.padStart(7), 'fp-gone'.padStart(8), 'strict'.padStart(7), 'lenient'.padStart(8)].join(' '))
  for (const [c, t] of Object.entries(s.categories)) out.push(row(c, t.repos, t))
  out.push(row('TOTAL', s.total.repos, s.total))
  out.push('', 'recall = real_drift labels still reported / real_drift labels; fp-gone = false_positive labels no longer reported / false_positive labels;',
    'strict / lenient precision over the labels still reported: real_drift / (real_drift + intentional + false_positive), and (real_drift + intentional) / the same.',
    `findings with no label (not graded, so not in the precision): ${s.total.unlabelled} of ${s.total.findings}`)
  if (s.total.doctorCovered) out.push(`real-drift labels check does not report but doctor names exactly (ghost-tokens → doctor's unused-tokens, #590): ${s.total.doctorCovered}; recall counting them ${f3(s.total.recallWithDoctor)} (check only ${f3(s.total.recallRealDrift)})`)
  out.push('', `real misses of the independent sweep now reported: ${s.misses.reported} of ${s.misses.scored} (${f3(s.misses.recall)})${s.misses.unscored ? `; ${s.misses.unscored} more in repos not scored` : ''}`)
  out.push(`silent passes: ${s.silentPasses.total} (${s.silentPasses.repos.length} repo(s) passed having examined nothing and named nothing${s.silentPasses.repos.length ? `: ${s.silentPasses.repos.join(', ')}` : ''}; ${s.silentPasses.canaries} silent canary(ies))`)
  if (s.canaries) {
    const c = s.canaries
    out.push('', `canaries: ${c.caught} caught · ${c.namedUnread} named-unread · ${c.silent} silent · ${c.notRun} not run (${c.meetExpectation} of ${c.total} meet their expected outcome)`)
    for (const r of c.rows) out.push(`  ${r.meetsExpectation ? 'ok  ' : 'FAIL'} ${r.construct.padEnd(18)} ${r.result.padEnd(12)} expected ${r.expect}${r.why ? ` (${r.why})` : ''}`)
  } else out.push('', 'canaries: not scored')
  if (s.replay) {
    const r = s.replay
    out.push('', `PR replay (${r.prsReplayed} commits in ${r.repos} repos): ${r.prsBlocked} blocked (${pct(r.blockedShare)}); of ${r.sampled} sampled blocks ${r.justified} justified, ${r.partly} partly, ${r.false} false — false-block share ${pct(r.falseBlockShare)}`)
  }
  if (s.labelConflicts) out.push('', `${s.labelConflicts} label conflicts settled by reviewer labels (listed in label-conflicts.json, not scored)`)
  const gone = s.unmatched.filter((u) => u.scored).length
  out.push('', `unmatched labels: ${s.unmatched.length} (${gone} in scored repos, listed in score.json)`)
  return out.join('\n')
}

// ── PR replay, per engine (#553) ──────────────────────────────────────────────────────────
/** A graded block finding: `justified` (a real off-system value the commit introduced), `partly`
 *  (off-system and new, but a reasonable maintainer could keep it), `false` (noise: a value the
 *  commit did not introduce, a definition, or one the project legitimately uses). */
export const REPLAY_VERDICTS = Object.freeze(['justified', 'partly', 'false'])
/** Who graded a replay label; a higher one replaces a lower one on the same key. `ai` grades are
 *  provisional until the founder has reviewed them. */
export const REPLAY_GRADERS = Object.freeze(['ai', 'reviewer', 'founder'])
const GRADER_RANK = Object.freeze({ ai: 0, reviewer: 1, founder: 2 })
const REPLAY_LABEL_KEYS = new Set(['slug', 'commit', 'file', 'line', 'value', 'verdict', 'reason', 'grader', 'confirmation'])
const REPLAY_REASON_MAX = 200

/** The key a replay label and a blocking finding share: repo, commit, file, line and the value
 *  (normalised as the scorecard normalises values: the text before dna's ` → advice`,
 *  lower-cased). The rule is not part of it: one value at one place in one commit is graded once,
 *  whichever engine or rule blocked on it. */
export const replayKey = (slug, commit, file, line, value) => [slug, commit, file ?? '', line ?? '', normaliseValueKey(value, null) ?? ''].join('\u0000')

/** Check a replay-labels.json document; returns its labels, one per key (the highest grader's).
 *  Throws on the first problem: a label that does not parse must stop the scorecard. */
export function validateReplayLabels(doc) {
  if (!isObj(doc) || !Array.isArray(doc.labels)) throw new Error('replay labels: expected { "labels": [...] }')
  const best = new Map()
  doc.labels.forEach((l, i) => {
    const where = `replay label ${i}`
    if (!isObj(l)) throw new Error(`${where}: not an object`)
    for (const k of Object.keys(l)) if (!REPLAY_LABEL_KEYS.has(k)) throw new Error(`${where}: unknown key "${k}"`)
    if (typeof l.slug !== 'string' || !l.slug) throw new Error(`${where}: slug must be a non-empty string`)
    if (typeof l.commit !== 'string' || !/^[0-9a-f]{40}$/.test(l.commit)) throw new Error(`${where}: commit must be 40 lowercase hex characters`)
    if (typeof l.file !== 'string') throw new Error(`${where}: file must be a string (empty for a finding with no place)`)
    if (l.line !== null && !(Number.isInteger(l.line) && l.line >= 0)) throw new Error(`${where}: line must be a whole number or null`)
    if (typeof l.value !== 'string') throw new Error(`${where}: value must be a string`)
    if (!REPLAY_VERDICTS.includes(l.verdict)) throw new Error(`${where}: verdict must be one of ${REPLAY_VERDICTS.join(', ')}`)
    if (!REPLAY_GRADERS.includes(l.grader)) throw new Error(`${where}: grader must be one of ${REPLAY_GRADERS.join(', ')}`)
    if (typeof l.reason !== 'string' || !l.reason.trim() || /[\r\n]/.test(l.reason) || l.reason.length > REPLAY_REASON_MAX) throw new Error(`${where}: reason must be one line of 1 to ${REPLAY_REASON_MAX} characters`)
    if (l.confirmation != null) validateConfirmation(l.confirmation, REPLAY_VERDICTS, where)
    const key = replayKey(l.slug, l.commit, l.file, l.line, l.value)
    const prev = best.get(key)
    if (prev && GRADER_RANK[prev.grader] === GRADER_RANK[l.grader]) throw new Error(`${where}: a second ${l.grader} label for ${l.slug} ${l.commit.slice(0, 10)} ${l.file}:${l.line} ${l.value}`)
    if (!prev || GRADER_RANK[l.grader] > GRADER_RANK[prev.grader]) best.set(key, l)
  })
  return [...best.values()]
}

/** The grade of a blocked commit from the grades of its blocking findings: `null` when any finding
 *  has none; `justified` when all are justified, `false` when all are false, else `partly`. */
export function commitVerdict(verdicts) {
  if (!verdicts.length || verdicts.some((v) => v == null)) return null
  if (verdicts.every((v) => v === 'justified')) return 'justified'
  if (verdicts.every((v) => v === 'false')) return 'false'
  return 'partly'
}

const RAN = new Set(['blocked', 'warnings-only', 'passed', 'nothing-checked', 'no-identity', 'failed'])
const emptyReplayTally = () => ({ repos: 0, commits: 0, ran: 0, blocked: 0, warningsOnly: 0, passed: 0, nothingChecked: 0, notRun: 0, other: 0, blockingFindings: 0, graded: 0, gradedRepos: 0, justified: 0, partly: 0, false: 0, ungraded: 0 })
const finishReplay = (t) => ({ ...t, blockedShare: ratio(t.blocked, t.ran), falseBlockShare: ratio(t.false, t.graded), falseBlockInterval: wilson(t.false, t.graded) })

/** #553 review — the 95% Wilson score interval of `k` out of `n` (`[low, high]`), null when n is 0.
 *  The false-block share rests on a handful of blocked commits, clustered in a few repos; the
 *  interval says how little that pins down (it treats the commits as independent, which they are
 *  not, so the real uncertainty is wider still). */
export function wilson(k, n, z = 1.959964) {
  if (!(n > 0)) return null
  const p = k / n, z2 = z * z, d = 1 + z2 / n
  const c = (p + z2 / (2 * n)) / d, h = (z * Math.sqrt(p * (1 - p) / n + z2 / (4 * n * n))) / d
  return [Math.max(0, c - h), Math.min(1, c + h)]
}

/** Score one replay set (one engine). `snapshots`: Map slug → replay snapshot; `labels`: from
 *  validateReplayLabels. Per category and in total: commits, how each came out, the blocked ones
 *  graded justified / partly / false, the ungraded ones (named in `ungradedBlocks`, never
 *  guessed), and the false-block share = false / graded blocked commits. */
export function scoreReplay({ snapshots, labels = [] }) {
  const byKey = new Map(labels.map((l) => [replayKey(l.slug, l.commit, l.file, l.line, l.value), l]))
  const used = new Set()
  const cats = new Map()
  const total = emptyReplayTally()
  const tallyOf = (c) => { if (!cats.has(c)) cats.set(c, emptyReplayTally()); return cats.get(c) }
  const notReplayed = {}, ungradedBlocks = [], blocks = []
  const graders = Object.fromEntries(REPLAY_GRADERS.map((g) => [g, 0]))
  const engines = new Set()
  for (const [slug, snap] of [...snapshots].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    engines.add(typeof snap.engine === 'string' ? snap.engine : 'old')
    const ts = [tallyOf(snap.category ?? 'unknown'), total]
    const commits = Array.isArray(snap.replay?.commits) ? snap.replay.commits : []
    if (!commits.length) { notReplayed[slug] = `${snap.status}${snap.reason ? `: ${String(snap.reason).slice(0, 160)}` : ''}`; continue }
    for (const t of ts) t.repos++
    let repoGraded = false
    for (const c of commits) {
      for (const t of ts) {
        t.commits++
        if (RAN.has(c.status)) t.ran++
        else t.notRun++
        if (c.status === 'blocked') t.blocked++
        else if (c.status === 'warnings-only') t.warningsOnly++
        else if (c.status === 'passed') t.passed++
        else if (c.status === 'nothing-checked') t.nothingChecked++
        else t.other++
      }
      if (c.status !== 'blocked') continue
      const findings = Array.isArray(c.blocking) ? c.blocking : []
      const grades = findings.map((f) => {
        const k = replayKey(slug, c.sha, f.file, f.line, f.value)
        const l = byKey.get(k)
        if (l && !used.has(k)) { used.add(k); graders[l.grader]++ }
        return l ?? null
      })
      const verdict = commitVerdict(grades.map((l) => l?.verdict ?? null))
      for (const t of ts) {
        t.blockingFindings += findings.length
        if (verdict) { t.graded++; t[verdict]++ } else t.ungraded++
      }
      if (verdict && !repoGraded) { repoGraded = true; for (const t of ts) t.gradedRepos++ }
      blocks.push({ slug, commit: c.sha, verdict, findings: findings.length, graded: grades.filter(Boolean).length })
      if (!verdict) ungradedBlocks.push({ slug, commit: c.sha, findings: findings.length, ungraded: findings.filter((_, i) => !grades[i]).slice(0, 10).map((f) => ({ rule: f.rule, file: f.file, line: f.line, value: f.value })), ungradedCount: grades.filter((g) => !g).length })
    }
  }
  const categories = {}
  for (const [c, t] of [...cats].sort((a, b) => (a[0] < b[0] ? -1 : 1))) if (t.repos) categories[c] = finishReplay(t)
  return {
    schema: 1, kind: 'replay', engine: [...engines].sort().join('+') || 'old',
    total: finishReplay(total), categories, notReplayed, ungradedBlocks, blocks,
    labels: { total: labels.length, used: used.size, byGrader: graders },
  }
}

/** #553 review — the sample a false-block share rests on, said beside it every time. */
export function sampleLine(t) {
  if (!t.graded) return 'false-block share: no graded blocked commit, so no share'
  const ci = t.falseBlockInterval
  return `false-block share ${pct(t.falseBlockShare)} rests on ${t.graded} graded blocked commit(s) from ${t.gradedRepos} repo(s), out of ${t.commits} commits replayed; 95% interval ${pct(ci[0])}–${pct(ci[1])} (Wilson, commits taken as independent; they cluster by repo, so it is wider still)`
}

/** The replay scorecard of one or more replay sets (one per engine), and the 0.2.30 aggregates
 *  (`history`, from replayScore) as history. */
export function formatReplayScore(scores, history = null) {
  const out = [`dna corpus PR-replay scorecard — ${scores.map((s) => `${s.label ?? '?'} (engine ${s.engine})`).join(' · ')}`]
  const head = ['', 'repos', 'commits', 'ran', 'blocked', 'warn-only', 'nothing', 'not-run', 'graded', 'just', 'partly', 'false', 'ungraded', 'false-block']
  const w = [22, 5, 7, 5, 7, 9, 7, 7, 6, 4, 6, 5, 8, 11]
  const row = (name, t) => [name, t.repos, t.commits, t.ran, t.blocked, t.warningsOnly, t.nothingChecked, t.notRun, t.graded, t.justified, t.partly, t.false, t.ungraded, pct(t.falseBlockShare)].map((x, i) => (i === 0 ? String(x).padEnd(w[i]) : String(x).padStart(w[i]))).join(' ')
  for (const s of scores) {
    out.push('', `${s.label ?? '?'} — engine ${s.engine}`, head.map((x, i) => (i === 0 ? 'category'.padEnd(w[i]) : x.padStart(w[i]))).join(' '))
    for (const [c, t] of Object.entries(s.categories)) out.push(row(c, t))
    out.push(row('TOTAL', s.total))
    out.push(sampleLine(s.total))
    const notRep = Object.entries(s.notReplayed)
    if (notRep.length) out.push(`not replayed: ${notRep.map(([slug, why]) => `${slug} (${why})`).join('; ')}`)
    out.push(`labels used: ${s.labels.used} (${REPLAY_GRADERS.map((g) => `${g} ${s.labels.byGrader[g]}`).join(', ')})${s.labels.byGrader.ai ? ' — ai grades are PROVISIONAL until the founder reviews them' : ''}`)
    if (s.ungradedBlocks.length) {
      out.push(`ungraded blocks: ${s.ungradedBlocks.length} (not in the false-block share; grade them in replay-labels.json):`)
      for (const b of s.ungradedBlocks) out.push(`  ${b.slug} ${b.commit.slice(0, 10)}: ${b.ungradedCount} of ${b.findings} blocking finding(s) ungraded, e.g. ${b.ungraded.slice(0, 2).map((f) => `${f.rule} ${f.file}:${f.line} ${f.value}`).join('; ')}`)
    } else out.push('ungraded blocks: 0')
  }
  if (scores.length > 1) {
    out.push('', 'per engine (TOTAL):', ['label'.padEnd(36), 'engine'.padEnd(8), 'commits'.padStart(7), 'blocked'.padStart(7), 'graded'.padStart(6), 'J/P/F'.padStart(9), 'ungraded'.padStart(8), 'false-block'.padStart(11)].join(' '))
    for (const s of scores) out.push([String(s.label ?? '?').padEnd(36), s.engine.padEnd(8), String(s.total.commits).padStart(7), String(s.total.blocked).padStart(7), String(s.total.graded).padStart(6), `${s.total.justified}/${s.total.partly}/${s.total.false}`.padStart(9), String(s.total.ungraded).padStart(8), pct(s.total.falseBlockShare).padStart(11), s.total.falseBlockInterval ? `(95% ${pct(s.total.falseBlockInterval[0])}–${pct(s.total.falseBlockInterval[1])}, n=${s.total.graded})` : ''].join(' '))
  }
  out.push('', 'blocked = dna check exited 1 with error findings; a blocked commit is justified when every blocking finding is, false when every one is, partly otherwise, and ungraded while any has no label.',
    'false-block share = false / graded blocked commits (the M4 gate: under 20%). It is a measure only as good as its sample: read it with the n and the interval printed under each set.')
  if (history) out.push(`history (0.2.30 test, fixed aggregates of replay.json): ${history.prsReplayed} commits in ${history.repos} repos, ${history.prsBlocked} blocked; of ${history.sampled} sampled blocks ${history.justified} justified, ${history.partly} partly, ${history.false} false — false-block share ${pct(history.falseBlockShare)}`)
  return out.join('\n')
}

// ── confirmed grading (#605) ──────────────────────────────────────────────────────────────
/** A label (labels.json) or replay grade (replay-labels.json) may carry `confirmation`, written by
 *  test/corpus/grade-merge.mjs from two blind graders (founder, 2026-11-12):
 *    { status, a: { verdict, reason }, b: { verdict, reason }, agreed?, adoptedFrom?, audit?, note? }
 *  - `confirmed`: grader A and grader B gave the same verdict, and it is the entry's `verdict`.
 *  - `disputed`: A and B differ; or they agree on another verdict than the entry's, which is then
 *    `agreed` (the verdict is never flipped silently: `grade-merge.mjs --adopt <id>` does it, and
 *    keeps the old one in `adoptedFrom`). Not confirmed: the founder settles it.
 *  - `founder`: the founder settled it (the entry's `verdict` is the founder's); a and b optional.
 *  - `audit`: the 10% audit's third grader, `{ verdict, reason, seed }`; it never changes `status`.
 *  A `founder` label or replay grade (source / grader) is confirmed without one. The verdicts in a,
 *  b, agreed and audit are of the entry's own kind (VERDICTS or REPLAY_VERDICTS). */
export const CONFIRMATION_STATUSES = Object.freeze(['confirmed', 'disputed', 'founder'])
const CONFIRMATION_KEYS = new Set(['status', 'a', 'b', 'agreed', 'adoptedFrom', 'audit', 'note'])
export const CONFIRMATION_REASON_MAX = 300
const oneLine = (x) => typeof x === 'string' && x.trim() !== '' && !/[\r\n]/.test(x) && x.length <= CONFIRMATION_REASON_MAX

function validateConfirmation(c, verdicts, where) {
  const w = `${where}: confirmation`
  if (!isObj(c)) throw new Error(`${w} must be an object`)
  for (const k of Object.keys(c)) if (!CONFIRMATION_KEYS.has(k)) throw new Error(`${w}: unknown key "${k}"`)
  if (!CONFIRMATION_STATUSES.includes(c.status)) throw new Error(`${w}: status "${c.status}" is not one of ${CONFIRMATION_STATUSES.join(', ')}`)
  const grade = (g, name, extra = []) => {
    if (!isObj(g)) throw new Error(`${w}: ${name} must be { verdict, reason${extra.map((x) => `, ${x}`).join('')} }`)
    for (const k of Object.keys(g)) if (!['verdict', 'reason', ...extra].includes(k)) throw new Error(`${w}: ${name} has an unknown key "${k}"`)
    if (!verdicts.includes(g.verdict)) throw new Error(`${w}: ${name} verdict "${g.verdict}" is not one of ${verdicts.join(', ')}`)
    if (!oneLine(g.reason)) throw new Error(`${w}: ${name} reason must be one line of 1 to ${CONFIRMATION_REASON_MAX} characters`)
  }
  for (const n of ['a', 'b']) if (c[n] != null || c.status !== 'founder') grade(c[n], n)
  if (c.status === 'confirmed' && c.a.verdict !== c.b.verdict) throw new Error(`${w}: confirmed, but a (${c.a.verdict}) and b (${c.b.verdict}) differ`)
  if (c.agreed != null) {
    if (!verdicts.includes(c.agreed)) throw new Error(`${w}: agreed "${c.agreed}" is not one of ${verdicts.join(', ')}`)
    if (!c.a || !c.b || c.a.verdict !== c.agreed || c.b.verdict !== c.agreed) throw new Error(`${w}: agreed must be the verdict both a and b gave`)
  }
  if (c.adoptedFrom != null && !verdicts.includes(c.adoptedFrom)) throw new Error(`${w}: adoptedFrom "${c.adoptedFrom}" is not one of ${verdicts.join(', ')}`)
  if (c.audit != null) {
    grade(c.audit, 'audit', ['seed'])
    if (!(typeof c.audit.seed === 'string' && c.audit.seed) && !Number.isInteger(c.audit.seed)) throw new Error(`${w}: audit seed must be a non-empty string or a whole number`)
  }
  if (c.note != null && !oneLine(c.note)) throw new Error(`${w}: note must be one line of 1 to ${CONFIRMATION_REASON_MAX} characters`)
}

/** Where one label or replay grade stands: `founder` (a founder label or grade, or one the founder
 *  settled), `confirmed` (A and B agree, and on the entry's verdict), `disputed`, or `unconfirmed`
 *  (no confirmation yet, or one that no longer holds: the verdict changed after A and B agreed). */
export function confirmationState(l) {
  if (l.source === 'founder' || l.grader === 'founder') return 'founder'
  const c = l.confirmation
  if (!c) return 'unconfirmed'
  if (c.status === 'founder') return 'founder'
  if (c.status === 'confirmed' && c.a?.verdict === c.b?.verdict && c.a?.verdict === l.verdict) return 'confirmed'
  return c.status === 'disputed' ? 'disputed' : 'unconfirmed'
}
export const isConfirmed = (l) => ['founder', 'confirmed'].includes(confirmationState(l))

/** The labels of a slice that need a confirmed grade: every label of a slice repo the scorecard
 *  would use (resolveLabels: a higher-source label stands in for the lower one it replaces), plus
 *  the ungraded ones, whatever repo they are in and whether that repo ran `ok`. `slugs`: a Set or
 *  Map of the slice's slugs. */
export function sliceLabelTargets(labels, slugs) {
  const r = resolveLabels(labels.filter((l) => slugs.has(l.slug)))
  return [...r.labels, ...r.ungraded]
}

/** The label objects of `labels` (the objects themselves, not copies) that resolveLabels uses:
 *  scored or ungraded. A lower-source label a higher one replaces is not among them, so the
 *  packets, the audit sample and the merge agree on which entries an id stands for (#605 review:
 *  an ai label replaced by a reviewer label of the same key must not be marked disputed when the
 *  graders agree with the reviewer). Resolution is per repo, so the whole file gives the same
 *  answer as one slice. */
export function usedLabels(labels) {
  const ORIG = Symbol('label')
  const r = resolveLabels(labels.map((l) => ({ ...l, [ORIG]: l })))
  return new Set([...r.labels, ...r.ungraded].map((l) => l[ORIG]))
}

/** The replay grades a replay set uses: the label of each blocking finding of each blocked commit
 *  (as scoreReplay reads them), one per key, in a fixed order. `labels`: from validateReplayLabels.
 *  Returns [{ key, label, slug, commit, parent, findings: [blocking finding…] }]. */
export function replayGradesUsed(snapshots, labels) {
  const byKey = new Map(labels.map((l) => [replayKey(l.slug, l.commit, l.file, l.line, l.value), l]))
  const out = new Map()
  for (const [slug, snap] of [...snapshots].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    for (const c of Array.isArray(snap.replay?.commits) ? snap.replay.commits : []) {
      if (c.status !== 'blocked') continue
      for (const f of Array.isArray(c.blocking) ? c.blocking : []) {
        const k = replayKey(slug, c.sha, f.file, f.line, f.value)
        const l = byKey.get(k)
        if (!l) continue
        if (!out.has(k)) out.set(k, { key: k, label: l, slug, commit: c.sha, parent: c.parent ?? null, findings: [] })
        out.get(k).findings.push(f)
      }
    }
  }
  return [...out.values()]
}

/** `{ total, confirmed, founder, disputed, unconfirmed }` of a list of labels or replay grades. */
export function confirmationTally(list) {
  const t = { total: list.length, confirmed: 0, founder: 0, disputed: 0, unconfirmed: 0 }
  for (const l of list) t[confirmationState(l)]++
  return t
}

// ── the React/TS slice (#585) ─────────────────────────────────────────────────────────────
/** The slices a corpus repo can be in (corpus.json `slice`): `react-ts`, a React app (TypeScript or
 *  JavaScript); `other`, everything else. ADR-0006 "React/TS slice and held-out protocol". */
export const SLICES = Object.freeze(['react-ts', 'other'])
/** The slice gates (founder, 2026-11-12). The replay share is judged only on at least 30 graded
 *  blocked commits from at least 5 repos (founder, 2026-11-07). */
export const SLICE_GATES = Object.freeze({ recall: 0.95, lenient: 0.9, replayUpper: 0.2, replayMinBlocks: 30, replayMinRepos: 5 })
/** #591 — the readiness bar (founder, 2026-11-13; ADR-0006 "React/TS slice and held-out
 *  protocol"): the held-out 100-repo test is not run until every check passes on the corpus slice
 *  and on a separate practice set. Recall reads doctor coverage; the replay bound is tighter than
 *  the gate's (15%), with the same minimum sample. The AI-drift benchmark is not in the corpus: it
 *  is printed as not measured (a MISS) until a benchmark result exists. #605 — `confirmed`: the
 *  share of the slice's labels and of the replay grades the bar uses that are confirmed (founder,
 *  2026-11-14): all of them (1). */
export const SLICE_READINESS = Object.freeze({ scoredShare: 0.8, recall: 0.95, lenient: 0.9, replayUpper: 0.15, replayMinBlocks: 30, replayMinRepos: 5, confirmed: 1 })
const reachedDna = (snap) => !!snap && Array.isArray(snap.check?.findings)

/** #587 — the styling dna named as not read on one run, from its own output: the lint step's
 *  `unread` (`check --json`), counted by library (an entry with none by its construct), most first.
 *  `{ total, libraries: { '<library>': n } }`, or null when dna named nothing unread (or never ran). */
export function unreadStylingOf(snap) {
  const u = lintStep(snap)?.unread ?? []
  if (!u.length) return null
  const tally = new Map()
  for (const e of u) { const k = (e && (e.library ?? e.construct)) ?? 'unknown'; tally.set(k, (tally.get(k) ?? 0) + 1) }
  return { total: u.length, libraries: Object.fromEntries([...tally].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))) }
}

/** How dna's run on one slice repo reads for the honesty gate: `silent` when dna ran, reported no
 *  finding and named nothing unread, and either examined no file and named none it skipped, or
 *  the repo is styled with CSS-in-JS (`cssInJs`), whose styling dna does not read yet;
 *  `unread-not-named` when a CSS-in-JS repo got findings but dna named nothing unread; null
 *  otherwise. #587 — what dna named unread is its own output (`unreadStylingOf`); the corpus's
 *  `cssInJs` mark is the cross-check: a marked repo where dna names nothing is still a miss. */
export function sliceHonesty(snap, cssInJs) {
  if (!reachedDna(snap)) return null
  const lint = lintStep(snap)
  if (unreadStylingOf(snap)) return null
  const nothingExamined = !!lint && lint.examined === 0 && namedFiles(lint).size === 0
  if (snap.check.findings.length === 0 && (cssInJs || nothingExamined)) return 'silent'
  return cssInJs ? 'unread-not-named' : null
}

/** Score one engine on one slice. `members`: Map slug → { cssInJs } (from corpus.json);
 *  `snapshots` / `replaySnapshots`: that engine's normal and replay sets (Map slug → snapshot), or
 *  null when not given; `labels`: labels.json's; `replayLabels`: from validateReplayLabels;
 *  `crashesOf`: (snapshot) → [why…], run.mjs's. Recall and precision are over the slice repos that
 *  ran `ok` (as in scoreSnapshots); crashes over every slice snapshot; silent passes over every
 *  slice repo dna ran on, whatever its install did. Each gate is `{ pass, measured }`. */
export function scoreSlice({ members, labels, snapshots = null, replaySnapshots = null, replayLabels = [], crashesOf = () => [] }) {
  const slugs = [...members.keys()].sort()
  const notScored = {}, reached = [], scored = [], crashes = [], silent = [], unreadNotNamed = []
  // #587 — per repo dna ran on: the styling it named unread (its own `unread`), and the repos it
  // names unread styling in that corpus.json does not mark `cssInJs` (the cross-check, shown, not a gate)
  const unreadNamed = {}, unreadUnmarked = []
  for (const slug of slugs) {
    const s = snapshots?.get(slug)
    if (snapshots && !s) { notScored[slug] = 'not-run'; continue }
    if (!s) continue
    if (reachedDna(s)) reached.push(slug)
    if (s.status === 'ok' && reachedDna(s)) scored.push(slug); else notScored[slug] = reachedDna(s) ? `${s.status}, dna ran` : s.status
    const h = sliceHonesty(s, members.get(slug).cssInJs === true)
    if (h === 'silent') silent.push(slug); else if (h === 'unread-not-named') unreadNotNamed.push(slug)
    const named = reachedDna(s) ? unreadStylingOf(s) : null
    if (named) { unreadNamed[slug] = named; if (members.get(slug).cssInJs !== true) unreadUnmarked.push(slug) }
  }
  for (const [set, which] of [[snapshots, 'normal'], [replaySnapshots, 'replay']]) {
    for (const slug of slugs) {
      const s = set?.get(slug)
      if (!s) continue
      // a replayed commit whose dna check timed out is a timeout too (crashesOf names only `crashed` commits)
      const commitTimeouts = (s.replay?.commits ?? []).filter((c) => c.status === 'timeout').map((c) => `timeout at ${String(c.sha ?? '').slice(0, 10)}: ${String(c.reason ?? '').slice(0, 120)}`)
      const why = [...(s.status === 'timeout' ? [`timeout: ${String(s.reason ?? '').slice(0, 120)}`] : []), ...commitTimeouts, ...crashesOf(s)]
      if (why.length) crashes.push({ slug, set: which, why })
    }
  }

  // labels: summed per scored repo, so each count says how many repos it rests on
  const sliceLabels = labels.filter((l) => members.has(l.slug))
  const sum = emptyTally()
  let recallRepos = 0, precisionRepos = 0
  for (const slug of scored) {
    const t = scoreSnapshots({ labels: sliceLabels.filter((l) => l.slug === slug), snapshots: new Map([[slug, snapshots.get(slug)]]) }).total
    for (const k of ['labels', 'matched', 'unmatched', 'findings', 'unlabelled', 'doctorCovered']) sum[k] += t[k]
    for (const v of VERDICTS) { sum.byVerdict[v].total += t.byVerdict[v].total; sum.byVerdict[v].matched += t.byVerdict[v].matched }
    if (t.byVerdict.real_drift.total) recallRepos++
    if (t.byVerdict.real_drift.matched + t.byVerdict.intentional.matched + t.byVerdict.false_positive.matched) precisionRepos++
  }
  const r = ratiosOf(sum), v = (k) => sum.byVerdict[k]
  const scoredSet = new Set(scored)
  const used = resolveLabels(sliceLabels).labels.filter((l) => scoredSet.has(l.slug) && !isValueSkip(l) && !isUnplaceable(l) && !unlocatableLabel(l))
  const labelMix = Object.fromEntries(SOURCES.map((k) => [k, used.filter((l) => l.source === k).length]))

  let replay = null
  const sliceReplay = replaySnapshots ? new Map([...replaySnapshots].filter(([slug]) => members.has(slug))) : null
  if (replaySnapshots) {
    const rs = scoreReplay({ snapshots: sliceReplay, labels: replayLabels })
    replay = { ...rs.total, notReplayed: rs.notReplayed, byGrader: rs.labels.byGrader }
  }
  // #605 — confirmed grades: every slice label (resolved; any repo of the slice) and every replay
  // grade this engine's replay set uses; a founder grade counts, an ai, reviewer or disputed one does not
  const labelConf = confirmationTally(sliceLabelTargets(labels, members))
  const replayConf = sliceReplay ? confirmationTally(replayGradesUsed(sliceReplay, replayLabels).map((x) => x.label)) : null
  const sumConf = (k) => labelConf[k] + (replayConf ? replayConf[k] : 0)
  const confirmation = { labels: labelConf, replay: replayConf, total: sumConf('total'), confirmed: sumConf('confirmed') + sumConf('founder'), disputed: sumConf('disputed') }

  const g = SLICE_GATES
  // #591 — the gate reads the doctor-covered recall (`value`); the check-only one stays beside it
  const recall = { value: r.recallWithDoctor, k: v('real_drift').matched + sum.doctorCovered, n: v('real_drift').total, repos: recallRepos, doctorCovered: sum.doctorCovered, checkOnly: r.recallRealDrift, kCheck: v('real_drift').matched }
  const precisionN = v('real_drift').matched + v('intentional').matched + v('false_positive').matched
  const precision = { strict: r.precisionStrict, lenient: r.precisionLenient, n: precisionN, intentional: v('intentional').matched, falsePositive: v('false_positive').matched, repos: precisionRepos }
  const upper = replay?.falseBlockInterval ? replay.falseBlockInterval[1] : null
  const gradesN = used.length + (replay ? Object.values(replay.byGrader).reduce((a, b) => a + b, 0) : 0)
  const gates = {
    honesty: { measured: !!snapshots && reached.length > 0, pass: !!snapshots && reached.length > 0 && !crashes.length && !silent.length && !unreadNotNamed.length },
    recall: { measured: recall.value != null, pass: recall.value != null && recall.value >= g.recall },
    lenient: { measured: precision.lenient != null, pass: precision.lenient != null && precision.lenient >= g.lenient },
    replay: { measured: !!replay && replay.graded >= g.replayMinBlocks && replay.gradedRepos >= g.replayMinRepos, pass: !!replay && replay.graded >= g.replayMinBlocks && replay.gradedRepos >= g.replayMinRepos && replay.ungraded === 0 && upper < g.replayUpper },
    grades: { measured: gradesN > 0, pass: gradesN > 0 && labelMix.ai === 0 && (!replay || replay.byGrader.ai === 0) },
  }
  // #591 — the readiness bar: same measures, its own thresholds; coverage n beside each
  const b = SLICE_READINESS
  const scoredShare = slugs.length ? scored.length / slugs.length : null
  const replayEnough = !!replay && replay.graded >= b.replayMinBlocks && replay.gradedRepos >= b.replayMinRepos
  const readiness = {
    scored: { measured: !!snapshots && scoredShare != null, pass: !!snapshots && scoredShare != null && scoredShare >= b.scoredShare },
    honesty: { ...gates.honesty },
    recall: { measured: recall.value != null, pass: recall.value != null && recall.value >= b.recall },
    lenient: { measured: precision.lenient != null, pass: precision.lenient != null && precision.lenient >= b.lenient },
    replay: { measured: replayEnough, pass: replayEnough && replay.ungraded === 0 && upper < b.replayUpper },
    aiDrift: { measured: false, pass: false },
    // #605 — measurable only with a replay set (the replay grades are part of what must be confirmed)
    confirmed: { measured: !!replayConf && confirmation.total > 0, pass: !!replayConf && confirmation.total > 0 && confirmation.confirmed >= b.confirmed * confirmation.total },
  }
  return {
    members: slugs.length, cssInJs: slugs.filter((s) => members.get(s).cssInJs === true).length,
    // #604 — the scored repos dna ran with --no-exec-config (the screen found what only config code would run)
    repos: { reached: reached.length, scored: scored.length, notScored, execOff: scored.filter((slug) => snapshots.get(slug)?.execConfig?.enabled === false) },
    crashes, silent, unreadNotNamed, unreadNamed, unreadUnmarked, recall, precision, replay, grades: { labels: labelMix, replay: replay ? replay.byGrader : null }, confirmation, gates, readiness,
  }
}

/** The slice scorecard: one column per engine (`engines`: [{ engine, normal, replay, score }],
 *  `normal` and `replay` the snapshot-set labels), one row per gate, PASS or MISS in each cell. */
export function formatSlice(slice, engines, { where = 'corpus.json' } = {}) {
  const s0 = engines[0].score
  const out = [`dna corpus slice scorecard — ${slice} (${s0.members} repos in ${where}, ${s0.cssInJs} of them CSS-in-JS)`]
  // coverage beside every verdict: a PASS speaks only for the repos it was measured on, never for the whole slice
  const coverage = (s) => `${s.repos.scored} of ${s.members} scored (ok), ${s.repos.reached} of ${s.members} reached dna${s.replay ? `, ${s.replay.repos} of ${s.members} replayed` : ''}`
  for (const e of engines) out.push(`${e.engine}: ${[e.normal, e.replay].filter(Boolean).join(' + ') || 'no snapshot set'} — coverage ${coverage(e.score)}`)
  const verdict = (gt) => (gt.pass ? 'PASS' : 'MISS')
  const n = (x) => (x == null ? '-' : x.toFixed(3))
  const cells = {
    honesty: (s) => `${s.crashes.length} crash · ${s.silent.length} silent · ${s.unreadNotNamed.length} unread unnamed · ${Object.keys(s.unreadNamed).length} named unread styling (n=${s.repos.reached} repos dna ran on)`,
    recall: (s) => `${n(s.recall.value)} with doctor coverage (${s.recall.k}/${s.recall.n} real-drift labels, ${s.recall.repos} repos; ${s.recall.doctorCovered} ghost-tokens label(s) doctor's unused-tokens names exactly) · check only ${n(s.recall.checkOnly)} (${s.recall.kCheck}/${s.recall.n})`,
    lenient: (s) => `${n(s.precision.lenient)} (strict ${n(s.precision.strict)}; n=${s.precision.n} graded findings, ${s.precision.repos} repos)`,
    replay: (s) => (!s.replay ? 'no replay set' : s.replay.graded ? `${pct(s.replay.falseBlockShare)}, 95% Wilson ${pct(s.replay.falseBlockInterval[0])}–${pct(s.replay.falseBlockInterval[1])} (${s.replay.false}/${s.replay.graded} blocked commits, ${s.replay.gradedRepos} repos${s.replay.ungraded ? `, ${s.replay.ungraded} ungraded` : ''})` : `no graded blocked commit (${s.replay.repos} repos replayed)`),
    grades: (s) => `ai ${s.grades.labels.ai} / reviewer ${s.grades.labels.reviewer} / founder ${s.grades.labels.founder}${s.grades.replay ? `; replay ai ${s.grades.replay.ai} / reviewer ${s.grades.replay.reviewer} / founder ${s.grades.replay.founder}` : ''}`,
  }
  const g = SLICE_GATES
  const rows = [
    ['honesty', 'crashes, silent passes', '0; unread named'],
    ['recall', 'recall', `≥ ${g.recall.toFixed(2)} (with doctor coverage)`],
    ['lenient', 'lenient precision', `≥ ${g.lenient.toFixed(2)}`],
    ['replay', 'replay false blocks', `upper < ${g.replayUpper * 100}%, n ≥ ${g.replayMinBlocks}, ≥ ${g.replayMinRepos} repos`],
    ['grades', 'grades', 'reviewer or founder'],
  ]
  for (const [id, name, target] of rows) {
    out.push('', `${name} — target ${target}`)
    for (const e of engines) out.push(`  ${e.engine.padEnd(8)} ${verdict(e.score.gates[id])}  ${cells[id](e.score)}${e.score.gates[id].measured ? '' : ' — not measurable'}`)
  }
  out.push('', ['gate'.padEnd(24), ...engines.map((e) => e.engine.padStart(8))].join(' '))
  for (const [id, name] of rows) out.push([name.padEnd(24), ...engines.map((e) => verdict(e.score.gates[id]).padStart(8))].join(' '))
  out.push(['repos scored (ok)'.padEnd(24), ...engines.map((e) => `${e.score.repos.scored}/${e.score.members}`.padStart(8))].join(' '),
    ['repos dna ran on'.padEnd(24), ...engines.map((e) => `${e.score.repos.reached}/${e.score.members}`.padStart(8))].join(' '),
    `recall and precision speak only for the repos scored (ok), not for all ${s0.members} of the slice; the honesty row for the repos dna ran on.`)
  // #591 — the readiness bar beside the gates: the held-out 100 is not run until every row passes
  // here and on the practice set (0.2.38)
  const b = SLICE_READINESS
  const bar = [
    ['scored', 'repos scored', `≥ ${b.scoredShare * 100}%`, (s) => `${s.repos.scored}/${s.members} (${pct(s.members ? s.repos.scored / s.members : null)})`],
    ['honesty', 'crashes, silent passes', '0', (s) => `${s.crashes.length} crash · ${s.silent.length} silent · ${s.unreadNotNamed.length} unread unnamed (n=${s.repos.reached} repos dna ran on)`],
    ['recall', 'recall (with doctor)', `≥ ${b.recall.toFixed(2)}`, (s) => `${n(s.recall.value)} (n=${s.recall.n} labels, ${s.recall.repos} repos; check only ${n(s.recall.checkOnly)})`],
    ['lenient', 'lenient precision', `≥ ${b.lenient.toFixed(2)}`, (s) => `${n(s.precision.lenient)} (n=${s.precision.n}, ${s.precision.repos} repos)`],
    ['replay', 'replay false blocks', `upper < ${b.replayUpper * 100}%, n ≥ ${b.replayMinBlocks}, ≥ ${b.replayMinRepos} repos`, (s) => (!s.replay ? 'no replay set' : s.replay.graded ? `upper ${pct(s.replay.falseBlockInterval[1])} (${s.replay.false}/${s.replay.graded}, ${s.replay.gradedRepos} repos${s.replay.ungraded ? `, ${s.replay.ungraded} ungraded` : ''})` : 'no graded blocked commit')],
    ['aiDrift', 'AI-drift benchmark', 'blocks most agent-written drift', () => 'no benchmark result in the corpus (n=0)'],
    ['confirmed', 'grades confirmed', 'every slice label and replay grade (two graders agree, or the founder)', (s) => {
      const c = s.confirmation, part = (t) => `${t.confirmed + t.founder}/${t.total}`
      return `${c.confirmed}/${c.total} confirmed · ${c.disputed} disputed (labels ${part(c.labels)}${c.replay ? `, replay grades ${part(c.replay)}` : ', no replay set'})`
    }],
  ]
  out.push('', 'readiness bar (founder, 2026-11-13) — the held-out 100 is not run until every row passes on this slice and on the practice set')
  for (const [id, name, target, cell] of bar) {
    out.push(`${name} — bar ${target}`)
    for (const e of engines) out.push(`  ${e.engine.padEnd(8)} ${verdict(e.score.readiness[id])}  ${cell(e.score)}${e.score.readiness[id].measured ? '' : ' — not measurable'}`)
  }
  out.push('', ['readiness'.padEnd(32), ...engines.map((e) => e.engine.padStart(8))].join(' '))
  for (const [id, name] of bar) out.push([`bar: ${name}`.padEnd(32), ...engines.map((e) => verdict(e.score.readiness[id]).padStart(8))].join(' '))
  out.push(['bar: all'.padEnd(32), ...engines.map((e) => (Object.values(e.score.readiness).every((x) => x.pass) ? 'PASS' : 'MISS').padStart(8))].join(' '))
  for (const e of engines) {
    const s = e.score
    out.push('', `${e.engine}: ${s.repos.scored} of ${s.members} slice repos scored (ok); ${s.repos.reached} reached dna`)
    const ns = Object.entries(s.repos.notScored)
    if (ns.length) out.push(`  not scored: ${ns.map(([slug, why]) => `${slug} (${why})`).join(', ')}`)
    if (s.repos.execOff?.length) out.push(`  scored with config execution off (--no-exec-config; the screen found what only config code would run): ${s.repos.execOff.join(', ')}`)
    if (s.crashes.length) out.push(`  crashes: ${s.crashes.map((c) => `${c.slug} [${c.set}] ${c.why.join('; ')}`).join(', ')}`)
    if (s.silent.length) out.push(`  silent passes: ${s.silent.join(', ')}`)
    if (s.unreadNotNamed.length) out.push(`  CSS-in-JS repos with findings and nothing named unread: ${s.unreadNotNamed.join(', ')}`)
    const named = Object.entries(s.unreadNamed)
    if (named.length) out.push(`  unread styling named by dna: ${named.map(([slug, u]) => `${slug} (${u.total}: ${Object.entries(u.libraries).map(([l, n]) => `${l} ${n}`).join(', ')})`).join('; ')}`)
    if (s.unreadUnmarked.length) out.push(`  named unread but not marked cssInJs in corpus.json (check the mark): ${s.unreadUnmarked.join(', ')}`)
    if (s.replay) {
      const nr = Object.keys(s.replay.notReplayed)
      out.push(`  replay: ${s.replay.commits} commits in ${s.replay.repos} repos, ${s.replay.blocked} blocked; ${nr.length ? `not replayed: ${nr.join(', ')}` : 'every slice repo in the set replayed'}`)
    }
  }
  out.push('', 'silent = dna ran, reported no finding and named nothing unread, and either examined no file and named none it skipped, or the repo is CSS-in-JS (cssInJs), whose styling dna does not read yet.',
    'unread unnamed = a CSS-in-JS repo (cssInJs) where dna reported findings but named nothing unread. What dna named unread is its own output (the lint step\'s "unread" in check --json); cssInJs is the cross-check. Recall and precision are over the slice repos that ran ok; a gate not measurable is a MISS.',
    'recall: the gate and the bar read the doctor-covered recall (a real-drift ghost-tokens label counts when doctor\'s unused-tokens names its exact token; founder, 2026-11-13); the check-only recall is printed beside it.',
    'grades: the labels the recall and precision use, and the replay labels of the blocked commits; ai grades are provisional, so the gate needs none.',
    'grades confirmed (#605): every label of a slice repo (a higher-source label in place of the one it replaces) and every replay grade of a blocked commit in the replay set; confirmed when two blind graders agree on its verdict, or the founder graded or settled it. Disputed ones wait for the founder.')
  return out.join('\n')
}
