#!/usr/bin/env node
/**
 * Issue #605 — merges the blind graders' results into labels.json and replay-labels.json as each
 * entry's `confirmation` (score.mjs, "confirmed grading"), and reports the agreement.
 *
 *   node test/corpus/grade-merge.mjs --a <A.jsonl> --b <B.jsonl> [--report <file.md>] [--dry-run]
 *   node test/corpus/grade-merge.mjs --a <A.jsonl> --b <B.jsonl> --c <C.jsonl> --seed <n> …   # with the audit
 *   node test/corpus/grade-merge.mjs --a <A.jsonl> --b <B.jsonl> --adopt <id,id…>            # a deliberate verdict change
 *   node test/corpus/grade-merge.mjs --a <A.jsonl> --b <B.jsonl> --settle <S.jsonl>          # the founder's verdicts (#621)
 *
 * A result file is JSONL, one `{ "id", "verdict", "reason" }` per line and nothing else, the ids of
 * grade-packets.mjs. Refused (exit 1, nothing written): an id that is in neither file, a verdict
 * not of the id's kind (labels: real_drift, false_positive, intentional, out_of_scope, unclear;
 * replay: justified, partly, false), an id twice in one file, any other key, a reason that is not
 * one line of 1-300 characters. Ids graded by only one of A and B are counted and left alone.
 *
 * For every id graded by both, each entry it stands for gets
 *   - `confirmed` when A and B agree on its current verdict;
 *   - `disputed` when they differ, or agree on another verdict (`agreed`). The verdict is never
 *     changed here unless the id is passed to `--adopt`: then the agreed verdict replaces it, the
 *     old one is kept in `adoptedFrom` and the entry is `confirmed`.
 * The entries an id stands for are the ones the scorecard uses (grade-packets.mjs `idIndex`): a
 * label of that key that a higher-source label replaces is never scored and never touched, and an
 * id whose every label is replaced is counted as `superseded` and left alone.
 * A founder entry (source or grader `founder`, or status `founder`) is never touched. A merge is
 * repeatable: it recomputes each status from A, B and the current verdict (an existing `audit` and
 * `note` stay).
 *
 * `--settle <file>` (#621): the founder's decisions on disputes. JSONL, one `{ "id", "verdict",
 * "note" }` per line and nothing else. Each entry of the id becomes founder-settled: the verdict is
 * set (any verdict of the id's kind, not only one A and B gave), `confirmation.status` is `founder`,
 * A and B are kept, the old verdict goes to `adoptedFrom` when it changes (with the reason of the
 * grader who gave the new verdict), and `note` is stored. Refused (exit 1, nothing written): an
 * unknown id, a verdict not of the id's kind, an id twice, another key, a note that is not one line
 * of 1-300 characters, an id A and B did not both grade, a superseded id (it stands for no label the
 * scorecard uses), an id also passed to `--adopt`, and an entry the founder already holds with
 * another verdict (one with the same verdict is left alone, so a settlement is repeatable).
 *
 * `--c` with `--seed`: the 10% audit (grade-packets.mjs --sample 10 --seed <n>). Each of its ids
 * must be `confirmed` after this merge; its grade is stored as `audit` with the seed. The audit
 * disagreement rate is C's verdict differing from the confirmed one.
 *
 * Output: agreement rates (overall and per kind), the founder table (Markdown: file:line, both
 * verdicts and reasons, the current verdict, an empty recommendation column), the audit's
 * disagreement rate and table. `--report` writes the same to a file.
 */
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { validateLabels, validateReplayLabels, confirmationState, CONFIRMATION_REASON_MAX } from './score.mjs'
import { idIndex, ITEM_VERDICTS, DEFAULT_LABELS, DEFAULT_REPLAY_LABELS } from './grade-packets.mjs'

const REPLAY_REASON_MAX = 200
const RESULT_KEYS = new Set(['id', 'verdict', 'reason'])

/** Parse one grader's JSONL against the id index; throws on the first problem (with file:line). */
export function readResults(text, index, name) {
  const out = new Map()
  String(text).split('\n').forEach((raw, i) => {
    const line = raw.trim()
    if (!line) return
    const where = `${name}:${i + 1}`
    let r
    try { r = JSON.parse(line) } catch { throw new Error(`${where}: not one JSON object`) }
    if (!r || typeof r !== 'object' || Array.isArray(r)) throw new Error(`${where}: not one JSON object`)
    for (const k of Object.keys(r)) if (!RESULT_KEYS.has(k)) throw new Error(`${where}: unknown key "${k}" (a result is { id, verdict, reason })`)
    if (typeof r.id !== 'string' || !index.has(r.id)) throw new Error(`${where}: unknown id ${JSON.stringify(r.id)} (not an id of labels.json or replay-labels.json)`)
    const kind = index.get(r.id).kind
    if (!ITEM_VERDICTS[kind].includes(r.verdict)) throw new Error(`${where}: verdict ${JSON.stringify(r.verdict)} is not a ${kind} verdict (${ITEM_VERDICTS[kind].join(', ')})`)
    if (typeof r.reason !== 'string' || !r.reason.trim() || /[\r\n]/.test(r.reason) || r.reason.length > CONFIRMATION_REASON_MAX) throw new Error(`${where}: reason must be one line of 1 to ${CONFIRMATION_REASON_MAX} characters`)
    if (out.has(r.id)) throw new Error(`${where}: id ${r.id} is graded twice in ${name}`)
    out.set(r.id, { verdict: r.verdict, reason: r.reason.trim() })
  })
  return out
}

const isFounder = (l) => confirmationState(l) === 'founder'
const SETTLE_KEYS = new Set(['id', 'verdict', 'note'])

/** Parse the founder's settlements (--settle, #621): JSONL `{ id, verdict, note }`; throws on the
 *  first problem (with file:line). Whether an id may be settled is checked by mergeGrades. */
export function readSettlements(text, index, name) {
  const out = new Map()
  String(text).split('\n').forEach((raw, i) => {
    const line = raw.trim()
    if (!line) return
    const where = `${name}:${i + 1}`
    let r
    try { r = JSON.parse(line) } catch { throw new Error(`${where}: not one JSON object`) }
    if (!r || typeof r !== 'object' || Array.isArray(r)) throw new Error(`${where}: not one JSON object`)
    for (const k of Object.keys(r)) if (!SETTLE_KEYS.has(k)) throw new Error(`${where}: unknown key "${k}" (a settlement is { id, verdict, note })`)
    if (typeof r.id !== 'string' || !index.has(r.id)) throw new Error(`${where}: unknown id ${JSON.stringify(r.id)} (not an id of labels.json or replay-labels.json)`)
    const kind = index.get(r.id).kind
    if (!ITEM_VERDICTS[kind].includes(r.verdict)) throw new Error(`${where}: verdict ${JSON.stringify(r.verdict)} is not a ${kind} verdict (${ITEM_VERDICTS[kind].join(', ')})`)
    if (typeof r.note !== 'string' || !r.note.trim() || /[\r\n]/.test(r.note) || r.note.length > CONFIRMATION_REASON_MAX) throw new Error(`${where}: note must be one line of 1 to ${CONFIRMATION_REASON_MAX} characters`)
    if (out.has(r.id)) throw new Error(`${where}: id ${r.id} is settled twice in ${name}`)
    out.set(r.id, { verdict: r.verdict, note: r.note.trim() })
  })
  return out
}

/** Write A and B (and the audit C) into the entries; returns what happened, per id. Mutates the
 *  entries in place (they are the objects of the two documents). */
export function mergeGrades({ index, A, B, C = null, seed = null, adopt = new Set(), settle = new Map() }) {
  for (const id of adopt) {
    if (!index.has(id)) throw new Error(`--adopt: unknown id ${id}`)
    const a = A.get(id), b = B.get(id)
    if (!a || !b || a.verdict !== b.verdict) throw new Error(`--adopt ${id}: A and B must both grade it, with one verdict`)
  }
  for (const [id, s] of settle) {
    if (!index.has(id)) throw new Error(`--settle: unknown id ${id}`)
    const { kind, entries } = index.get(id)
    if (!ITEM_VERDICTS[kind].includes(s.verdict)) throw new Error(`--settle ${id}: verdict "${s.verdict}" is not a ${kind} verdict`)
    if (!entries.length) throw new Error(`--settle ${id}: superseded, it stands for no label the scorecard uses (every label of its key is replaced by a higher-source one)`)
    if (!A.get(id) || !B.get(id)) throw new Error(`--settle ${id}: A and B must both grade it (the founder settles their dispute)`)
    if (adopt.has(id)) throw new Error(`--settle ${id}: also passed to --adopt; an id is adopted or settled, not both`)
    for (const l of entries) if (isFounder(l) && l.verdict !== s.verdict) throw new Error(`--settle ${id}: already the founder's, with verdict "${l.verdict}"`)
  }
  const rows = []
  const ids = [...new Set([...A.keys(), ...B.keys()])].sort()
  for (const id of ids) {
    const { kind, entries } = index.get(id)
    const a = A.get(id), b = B.get(id)
    if (!a || !b) { rows.push({ id, kind, entries, a, b, outcome: 'half' }); continue }
    if (!entries.length) { rows.push({ id, kind, entries, a, b, outcome: 'superseded' }); continue }
    const agree = a.verdict === b.verdict
    const before = entries.map((l) => l.verdict)
    const s = settle.get(id)
    const outcomes = entries.map((l) => {
      if (isFounder(l)) return 'founder'
      const prev = l.confirmation ?? {}
      if (s) {
        const c = { status: 'founder', a, b }
        if (l.verdict !== s.verdict) {
          const by = [a, b].find((g) => g.verdict === s.verdict)
          // #631: on the practice set the earlier grade is A's own, so "all differ" is said only
          // when it is true; otherwise the verdict is the settlement rule's (no majority).
          const allDiffer = new Set([a.verdict, b.verdict, l.verdict]).size === 3
          const why = `Settled by the founder: ${by ? by.reason : allDiffer ? `A (${a.verdict}), B (${b.verdict}) and the earlier grade (${l.verdict}) all differ` : `neither A (${a.verdict}) nor B (${b.verdict}) gave it; no majority, so the settlement rule's verdict`}`
          c.adoptedFrom = l.verdict
          l.verdict = s.verdict
          l.reason = kind === 'replay' ? why.slice(0, REPLAY_REASON_MAX) : why
        }
        if (prev.audit) c.audit = prev.audit
        c.note = s.note
        l.confirmation = c
        return 'settled'
      }
      const c = { status: 'disputed', a, b }
      if (agree && l.verdict === a.verdict) c.status = 'confirmed'
      else if (agree && adopt.has(id)) {
        c.status = 'confirmed'
        c.adoptedFrom = l.verdict
        l.verdict = a.verdict
        const why = `Adopted (#605, both graders): ${a.reason}`
        l.reason = kind === 'replay' ? why.slice(0, REPLAY_REASON_MAX) : why
      } else if (agree) c.agreed = a.verdict
      if (prev.adoptedFrom && c.status === 'confirmed' && !c.adoptedFrom) c.adoptedFrom = prev.adoptedFrom
      if (prev.audit) c.audit = prev.audit
      if (prev.note) c.note = prev.note
      l.confirmation = c
      return c.status === 'confirmed' ? (c.adoptedFrom && adopt.has(id) ? 'adopted' : 'confirmed') : agree ? 'agreed-other' : 'disputed'
    })
    rows.push({ id, kind, entries, a, b, before, outcomes, agree })
  }
  const audit = []
  if (C) {
    if (seed == null || seed === '') throw new Error('--c needs --seed: the audit records the seed it was drawn with')
    for (const [id, c] of C) {
      const { kind, entries } = index.get(id)
      if (!entries.length) throw new Error(`audit id ${id} stands for no label the scorecard uses (every label of its key is replaced by a higher-source one); the audit samples confirmed entries only`)
      const notConfirmed = entries.filter((l) => confirmationState(l) !== 'confirmed')
      if (notConfirmed.length) throw new Error(`audit id ${id} is not confirmed by A and B (${notConfirmed.map(confirmationState).join(', ')}); the audit samples confirmed entries only`)
      for (const l of entries) l.confirmation.audit = { verdict: c.verdict, reason: c.reason, seed }
      audit.push({ id, kind, entries, c, agrees: entries.every((l) => l.verdict === c.verdict) })
    }
  }
  return { rows, audit }
}

const pctOf = (k, n) => (n ? `${((100 * k) / n).toFixed(1)}%` : '-')
const cell = (x) => String(x ?? '').replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim()
const placeOf = (l, kind) => `${l.slug} ${kind === 'replay' ? `${l.commit.slice(0, 10)} ` : ''}${l.file || '(no file)'}:${l.line ?? '-'}`
const whatOf = (l, kind) => (kind === 'replay' ? l.value : `${l.rule}${l.valueKey ? ` ${l.valueKey}` : ''}`)

/** The report, as Markdown. */
export function formatReport({ rows, audit }, { seed = null } = {}) {
  const both = rows.filter((r) => r.outcome !== 'half' && r.outcome !== 'superseded')
  const out = ['# #605 confirmed grading — merge report', '']
  out.push('## Agreement (A and B, per item)', '', '| kind | graded by both | agree | rate | only one grader |', '|---|---|---|---|---|')
  for (const k of ['label', 'replay', 'all']) {
    const rs = both.filter((r) => k === 'all' || r.kind === k), half = rows.filter((r) => r.outcome === 'half' && (k === 'all' || r.kind === k))
    out.push(`| ${k} | ${rs.length} | ${rs.filter((r) => r.agree).length} | ${pctOf(rs.filter((r) => r.agree).length, rs.length)} | ${half.length} |`)
  }
  const tally = {}
  for (const r of both) for (const o of r.outcomes) tally[o] = (tally[o] ?? 0) + 1
  const superseded = rows.filter((r) => r.outcome === 'superseded').length
  out.push('', `Entries written: ${Object.entries(tally).map(([k, v]) => `${k} ${v}`).join(', ') || 'none'} (confirmed = A and B agree on the current verdict; agreed-other = they agree on another verdict, not adopted, so disputed; founder = left as the founder's).${superseded ? ` Ids left alone because every label of their key is replaced by a higher-source label (never scored): ${superseded}.` : ''}${tally.settled ? ' settled = set by the founder (--settle), now founder-settled.' : ''}`)
  const settled = both.filter((r) => r.outcomes.includes('settled'))
  if (settled.length) {
    const changed = settled.reduce((n, r) => n + r.entries.filter((l, i) => r.outcomes[i] === 'settled' && l.verdict !== r.before[i]).length, 0)
    out.push('', `## Settled by the founder (${settled.length})`, '', `Each entry is founder-settled (\`confirmation.status\` \`founder\`, A and B kept); ${changed} verdict(s) changed, the old one kept in \`adoptedFrom\`.`, '', '| id | kind | file:line | value / rule | before | A verdict | B verdict | settled verdict | note |', '|---|---|---|---|---|---|---|---|---|')
    for (const r of settled) {
      const l = r.entries[0]
      out.push(`| ${r.id} | ${r.kind} | ${cell(placeOf(l, r.kind))}${r.entries.length > 1 ? ` (${r.entries.length} entries)` : ''} | ${cell(whatOf(l, r.kind))} | ${cell([...new Set(r.before)].join(' / '))} | ${r.a.verdict} | ${r.b.verdict} | ${l.verdict} | ${cell(l.confirmation.note)} |`)
    }
  }
  const table = (title, list, note) => {
    out.push('', `## ${title} (${list.length})`, '', note, '', '| id | kind | file:line | value / rule | current verdict | A verdict | A reason | B verdict | B reason | recommendation |', '|---|---|---|---|---|---|---|---|---|---|')
    for (const r of list) {
      const l = r.entries[0]
      const cur = [...new Set(r.before)].join(' / ')
      out.push(`| ${r.id} | ${r.kind} | ${cell(placeOf(l, r.kind))}${r.entries.length > 1 ? ` (${r.entries.length} entries)` : ''} | ${cell(whatOf(l, r.kind))} | ${cell(cur)} | ${r.a.verdict} | ${cell(r.a.reason)} | ${r.b.verdict} | ${cell(r.b.reason)} |  |`)
    }
  }
  table('For the founder: A and B disagree', both.filter((r) => !r.agree && r.outcomes.some((o) => o !== 'founder' && o !== 'settled')), 'Marked `disputed`; not confirmed until the founder settles it (set the verdict, and `confirmation.status` to `founder`).')
  table('For the founder: A and B agree on another verdict than the current one', both.filter((r) => r.agree && r.outcomes.includes('agreed-other')), 'Marked `disputed` with `agreed`. The verdict was NOT changed: `--adopt <id>` changes it deliberately (the old verdict is kept in `adoptedFrom`).')
  if (audit.length) {
    const dis = audit.filter((x) => !x.agrees)
    out.push('', `## Audit (grader C, seed ${seed})`, '', `${audit.length} confirmed item(s) audited; C disagrees on ${dis.length}: disagreement rate ${pctOf(dis.length, audit.length)} (label ${pctOf(dis.filter((x) => x.kind === 'label').length, audit.filter((x) => x.kind === 'label').length)}, replay ${pctOf(dis.filter((x) => x.kind === 'replay').length, audit.filter((x) => x.kind === 'replay').length)}).`)
    if (dis.length) {
      out.push('', '| id | kind | file:line | value / rule | confirmed verdict | C verdict | C reason | recommendation |', '|---|---|---|---|---|---|---|---|')
      for (const x of dis) { const l = x.entries[0]; out.push(`| ${x.id} | ${x.kind} | ${cell(placeOf(l, x.kind))} | ${cell(whatOf(l, x.kind))} | ${l.verdict} | ${x.c.verdict} | ${cell(x.c.reason)} |  |`) }
    }
  }
  return out.join('\n') + '\n'
}

/** labels.json as it is written (JSON, one space of indent) and replay-labels.json (one grade per line). */
export const serialiseLabels = (doc) => JSON.stringify(doc, null, 1) + '\n'
export function serialiseReplayLabels(doc) {
  const one = (o) => '{' + Object.entries(o).map(([k, v]) => `${JSON.stringify(k)}: ${JSON.stringify(v)}`).join(', ') + '}'
  const head = JSON.stringify({ ...doc, labels: [] }, null, 1)
  if (!/"labels": \[\]\n\}$/.test(head)) throw new Error('replay-labels.json: "labels" must be its last key')
  return head.replace(/"labels": \[\]\n\}$/, `"labels": [\n${doc.labels.map((l) => `  ${one(l)}`).join(',\n')}\n ]\n}`) + '\n'
}

const USAGE = `usage: node test/corpus/grade-merge.mjs --a <A.jsonl> --b <B.jsonl> [--c <C.jsonl> --seed <n>] [--adopt <id,…>] [--settle <S.jsonl>] [--report <file.md>] [--dry-run] [--labels <file>] [--replay-labels <file>]`

export async function main(argv = process.argv.slice(2), log = console.log) {
  const o = { a: null, b: null, c: null, seed: null, adopt: new Set(), settle: null, report: null, dryRun: false, labels: DEFAULT_LABELS, replayLabels: DEFAULT_REPLAY_LABELS }
  try {
    for (let i = 0; i < argv.length; i++) {
      const a = argv[i], v = () => { if (i + 1 >= argv.length) throw new Error(`${a} needs a value`); return argv[++i] }
      switch (a) {
        case '--a': o.a = v(); break
        case '--b': o.b = v(); break
        case '--c': o.c = v(); break
        case '--seed': o.seed = v(); break
        case '--adopt': for (const id of v().split(',').filter(Boolean)) o.adopt.add(id); break
        case '--settle': o.settle = v(); break
        case '--report': o.report = v(); break
        case '--dry-run': o.dryRun = true; break
        case '--labels': o.labels = v(); break
        case '--replay-labels': o.replayLabels = v(); break
        case '-h': case '--help': log(USAGE); return 0
        default: throw new Error(`unknown argument ${a}`)
      }
    }
    if (!o.a || !o.b) throw new Error('--a and --b are both required')
    if (!!o.c !== (o.seed != null)) throw new Error('--c and --seed go together')
  } catch (e) { console.error(`✗ ${e.message}\n${USAGE}`); return 1 }
  try {
    const labelsDoc = JSON.parse(fs.readFileSync(o.labels, 'utf8')), replayDoc = JSON.parse(fs.readFileSync(o.replayLabels, 'utf8'))
    const index = idIndex(labelsDoc, replayDoc)
    const read = (f, n) => readResults(fs.readFileSync(f, 'utf8'), index, `${n} ${path.basename(f)}`)
    const A = read(o.a, 'A'), B = read(o.b, 'B'), C = o.c ? read(o.c, 'C') : null
    const settle = o.settle ? readSettlements(fs.readFileSync(o.settle, 'utf8'), index, `settle ${path.basename(o.settle)}`) : undefined
    const res = mergeGrades({ index, A, B, C, seed: o.seed, adopt: o.adopt, settle })
    validateLabels(labelsDoc.labels)
    validateReplayLabels(replayDoc)
    const report = formatReport(res, { seed: o.seed })
    log(report)
    if (o.report) fs.writeFileSync(o.report, report)
    if (o.dryRun) { log('dry run: nothing written'); return 0 }
    fs.writeFileSync(o.labels, serialiseLabels(labelsDoc))
    fs.writeFileSync(o.replayLabels, serialiseReplayLabels(replayDoc))
    log(`written: ${o.labels}, ${o.replayLabels}`)
    return 0
  } catch (e) { console.error(`✗ ${e.message}`); return 1 }
}

if (process.argv[1] && pathToFileURL(fs.realpathSync(process.argv[1])).href === import.meta.url) process.exitCode = await main()
