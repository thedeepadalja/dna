/**
 * #665 — the size of the `dna_check` MCP result. The document `buildCheckDocument` builds can
 * hold 1,000 findings of each severity (60-90k characters on a messy diff), which a client
 * truncates or refuses, so an agent worked blind. `pageCheckDocument` turns it into a result
 * that fits a character budget (about 8,000 by default) and lets the agent fetch the rest:
 *
 *   - at the top, where truncation cannot cut them: `status`, `exitCode`, `summary` (the
 *     blocking counts), `identityOutOfDate` (its list of changed values cut to a few, the count
 *     whole), then `counts` (by rule and by file) and `page`;
 *   - `findings`: errors first, then warnings, each in file order; in the overview (no `file`)
 *     the first `perFile` findings of each file; with `file`, all of that file's findings;
 *     `offset` is the position in that list. `page.next` says what to call for the next page;
 *     `page.moreInFile` names the files whose findings the overview cut;
 *   - every other field of the document that is small is carried as it is; a large one is named
 *     in `omittedFields` (its size) and returned whole when listed in `include`.
 *
 * Nothing disappears silently: whatever is not in the result is named, with how to get it.
 * The CLI (`dna check`, `dna check --json`) is unchanged and prints the whole document.
 */
import { escapeName } from '../core/safe-read.mjs'

export const DEFAULT_BUDGET = 8000
export const MIN_BUDGET = 2000
export const MAX_BUDGET = 60000
export const PER_FILE = 3
export const MAX_PER_FILE = 100000
const HEAD_FILES = 15 // files named in counts.byFile
const HEAD_RULES = 25
const IDENTITY_CHANGED_SHOWN = 5
const SMALL_FIELD = 1200 // a field up to this many characters is carried when the budget has room
// kept whatever the budget: what an agent reads first
const HEAD_FIXED = new Set(['schema', 'status', 'exitCode', 'mode', 'summary', 'message', 'nothingChecked', 'identityOutOfDate', 'stepResults', 'counts', 'page', 'findings', 'ledger'])
const OMITTED_HINT = 'these fields are left out to keep the result small: call dna_check again with the same inputs and include set to the field names you need'
const HEAD_KEYS = ['schema', 'status', 'exitCode', 'mode', 'summary', 'message', 'nothingChecked']

/** Why `offset`, `file` or `include` cannot be used, or null. `doc` is the whole document. */
export function pageProblem(doc, { offset, file, include, budget, perFile } = {}) {
  if (perFile !== undefined && (!Number.isSafeInteger(perFile) || perFile < 0 || perFile > MAX_PER_FILE)) return `perFile must be a whole number from 0 (counts only) to ${MAX_PER_FILE} (got ${escapeName(String(perFile)).slice(0, 40)})`
  if (offset !== undefined && (!Number.isSafeInteger(offset) || offset < 0)) return `offset must be a whole number, 0 or more (got ${escapeName(String(offset)).slice(0, 40)})`
  if (budget !== undefined && (!Number.isSafeInteger(budget) || budget < MIN_BUDGET || budget > MAX_BUDGET)) return `maxChars must be a whole number from ${MIN_BUDGET} to ${MAX_BUDGET} (got ${escapeName(String(budget)).slice(0, 40)})`
  if (file !== undefined && !filesOf(doc).has(file)) {
    const known = [...filesOf(doc)].sort()
    return `file ${JSON.stringify(escapeName(file).slice(0, 200))} is not a file with findings in this result${known.length ? ` (${known.length} are: ${known.slice(0, 5).map((f) => escapeName(f)).join(', ')}${known.length > 5 ? ', …' : ''})` : ''}`
  }
  const keys = new Set(Object.keys(doc))
  for (const k of include ?? []) {
    if (k === '*') continue
    if (k === 'findings') return 'include "findings" is not available: use offset and file to page the findings'
    if (!keys.has(k)) return `include ${JSON.stringify(escapeName(k).slice(0, 80))} is not a field of this result`
  }
  return null
}

const filesOf = (doc) => new Set((Array.isArray(doc.findings) ? doc.findings : []).map((f) => f.file).filter((f) => typeof f === 'string'))
const len = (v) => JSON.stringify(v).length
const bump = (map, key, sev) => { const e = map.get(key) ?? { errors: 0, warnings: 0 }; e[sev === 'error' ? 'errors' : 'warnings']++; map.set(key, e) }
const byWeight = (a, b) => b.errors - a.errors || b.warnings - a.warnings || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)

/** The ordered findings (errors first, then each file in path order, each file in the order found). */
function orderFindings(findings) {
  return findings
    .map((f, i) => ({ f, i }))
    .sort((a, b) => (a.f.severity === 'error' ? 0 : 1) - (b.f.severity === 'error' ? 0 : 1) || cmp(a.f.file, b.f.file) || a.i - b.i)
    .map((x) => x.f)
}
const cmp = (a, b) => ((a ?? '') < (b ?? '') ? -1 : (a ?? '') > (b ?? '') ? 1 : 0)

/**
 * `doc` (the check document) as a result within `budget` characters. `offset`, `file`,
 * `include` and `budget` must have passed `pageProblem`.
 */
export function pageCheckDocument(doc, { offset = 0, file, include = [], budget = DEFAULT_BUDGET, perFile = PER_FILE } = {}) {
  const all = Array.isArray(doc.findings) ? doc.findings : null
  const out = {}
  for (const k of HEAD_KEYS) if (doc[k] !== undefined) out[k] = doc[k]
  const wantsIdentity = include.includes('*') || include.includes('identityOutOfDate')
  if (doc.identityOutOfDate) out.identityOutOfDate = wantsIdentity ? doc.identityOutOfDate : trimIdentity(doc.identityOutOfDate)
  if (doc.ledger) out.ledger = doc.ledger
  if (Array.isArray(doc.stepResults)) out.stepResults = include.includes('*') || include.includes('stepResults') ? doc.stepResults : doc.stepResults.map((s) => ({ id: s.id, status: s.status, ...(s.reason ? { reason: s.reason } : {}), examined: s.examined }))
  if (!all) {
    // no step produced findings: the document is already small; whatever is large is named
    return fit(finish(out, doc, [], include, budget, null), doc, include, budget)
  }
  const ordered = orderFindings(all)
  const byRule = new Map(), byFile = new Map()
  for (const f of all) { bump(byRule, f.rule ?? '(none)', f.severity); bump(byFile, f.file ?? '(no file)', f.severity) }
  const rules = [...byRule].map(([name, c]) => ({ name, ...c })).sort(byWeight)
  const files = [...byFile].map(([name, c]) => ({ name, ...c })).sort(byWeight)
  out.counts = {
    covers: doc.findingsTruncated ? `the ${all.length} findings in this result (summary counts all of them; ${doc.findingsTruncated.message ?? 'some findings are not in the result'})` : `all ${all.length} findings`,
    byRule: rules.slice(0, HEAD_RULES).map(({ name, errors, warnings }) => ({ rule: name, errors, warnings })),
    ...(rules.length > HEAD_RULES ? { moreRules: rules.length - HEAD_RULES } : {}),
    byFile: files.slice(0, HEAD_FILES).map(({ name, errors, warnings }) => ({ file: name, errors, warnings })),
    ...(files.length > HEAD_FILES ? { moreFiles: files.length - HEAD_FILES } : {}),
  }
  // the list being paged
  let list, shownPerFile = null
  if (file !== undefined) list = ordered.filter((f) => f.file === file)
  else {
    const seen = new Map()
    list = ordered.filter((f) => { const n = (seen.get(f.file) ?? 0) + 1; seen.set(f.file, n); return n <= perFile })
    shownPerFile = seen
  }
  const total = list.length
  const start = Math.min(offset, total)
  // the small fields come before the findings; they take at most 40% of the budget
  const extraRoom = Math.floor(budget * 0.4)
  const base = { ...out }
  const extras = {}
  const omitted = []
  const wanted = new Set(include)
  for (const [k, v] of Object.entries(doc)) {
    if (k in out || k === 'findings' || v === undefined) continue
    if (wanted.has(k) || wanted.has('*')) { extras[k] = v; continue }
    const n = len(v)
    if (n <= SMALL_FIELD && len(extras) + n <= extraRoom) extras[k] = v
    else omitted.push({ field: k, chars: n })
  }
  // the page: findings while the budget has room (at least one, so a page always moves on)
  const page = []
  const reserve = 420 // page, omittedFields and the hints written after the findings
  let used = len({ ...base, ...extras, findings: [] }) + reserve
  for (let i = start; i < total; i++) {
    const n = len(list[i]) + 1
    if (page.length && used + n > budget) break
    page.push(list[i]); used += n
  }
  // assembled, then trimmed (never below one finding) until it is within the budget
  const build = (n) => {
    const shown = page.slice(0, n)
    const next = start + shown.length < total ? start + shown.length : null
    const pageInfo = { offset: start, returned: shown.length, total, next, ...(file !== undefined ? { file } : { perFile }) }
    const moreInFile = shownPerFile
      ? [...byFile].filter(([, c]) => c.errors + c.warnings > perFile).map(([name, c]) => ({ file: name, total: c.errors + c.warnings })).sort((a, b) => b.total - a.total || cmp(a.file, b.file))
      : []
    const hints = []
    if (next !== null) hints.push(`more findings: call dna_check again with the same inputs and offset ${next}${file !== undefined ? ` and file ${JSON.stringify(escapeName(file))}` : ''}`)
    if (moreInFile.length && file === undefined && perFile === 0) hints.push(`perFile 0 lists no findings (counts only: counts.byFile has each file's total): call with file set to one file to read its findings`)
    else if (moreInFile.length) hints.push(`${moreInFile.length} file(s) have more findings than the ${perFile} shown each (the most: ${moreInFile.slice(0, 3).map((m) => `${escapeName(m.file)} ${m.total}`).join(', ')}): call with file set to one of them`)
    if (shown.length === 0 && total > 0) hints.push(`offset ${offset} is past the end (${total} findings in this list)`)
    if (hints.length) pageInfo.hint = hints.join('; ')
    return finish({ ...out, page: pageInfo, findings: shown }, doc, omitted.map((o) => ({ ...o })), include, budget, extras)
  }
  let n = page.length
  let result = build(n)
  while (n > 1 && len(result) > budget) result = build(--n)
  return fit(result, doc, include, budget)
}

function finish(out, doc, omitted, include, budget, extras) {
  const result = { ...out, ...(extras ?? {}) }
  if (extras === null) {
    // no findings in the document: every other field that is small is carried
    for (const [k, v] of Object.entries(doc)) {
      if (k in result || v === undefined) continue
      if (include.includes(k) || include.includes('*') || len(v) <= SMALL_FIELD) result[k] = v
      else omitted.push({ field: k, chars: len(v) })
    }
  }
  if (omitted.length) result.omittedFields = { fields: omitted, hint: OMITTED_HINT }
  return result
}

/** The head must fit too (#665 review): when `result` is over `budget` after the findings are cut to
 *  one, the largest parts are named in omittedFields, never silently cut — identityOutOfDate's lists
 *  first (count, refresh and message stay), then the optional fields largest first, then the
 *  by-rule and by-file counts. */
function fit(result, doc, include, budget) {
  if (include.length || len(result) <= budget) return result // an explicit include is asked for whole
  const omitted = result.omittedFields?.fields ?? []
  const note = () => { result.omittedFields = { fields: omitted, hint: OMITTED_HINT } }
  const all = include.includes('*')
  if (result.identityOutOfDate && !all && !include.includes('identityOutOfDate')) {
    const before = len(result.identityOutOfDate)
    result.identityOutOfDate = trimIdentity(doc.identityOutOfDate, 0) // from the whole list: the omitted counts are the true ones
    if (len(result.identityOutOfDate) < before) omitted.push({ field: 'identityOutOfDate', chars: len(doc.identityOutOfDate), note: 'its lists are cut to none; count, refresh and message are kept' })
    note()
  }
  const optional = Object.keys(result).filter((k) => !HEAD_FIXED.has(k) && k !== 'omittedFields' && !include.includes(k) && !all).sort((a, b) => len(result[b]) - len(result[a]))
  for (const k of optional) {
    if (len(result) <= budget) break
    omitted.push({ field: k, chars: len(result[k]) })
    delete result[k]
    note()
  }
  // still over: fewer counts, then none, then no findings, down to the core head
  // (status, summary, identityOutOfDate count/message/refresh, page, omittedFields)
  for (const n of [3, 1, 0]) {
    if (len(result) <= budget || !result.counts) break
    result.counts = { ...result.counts, byRule: result.counts.byRule.slice(0, n), byFile: result.counts.byFile.slice(0, n) }
  }
  if (len(result) > budget && result.counts) { omitted.push({ field: 'counts.byRule/byFile', chars: len(result.counts) }); note() }
  if (len(result) > budget && Array.isArray(result.findings) && result.findings.length) {
    const dropped = result.findings.length
    result.findings = []
    result.page = { ...result.page, returned: 0, next: result.page.offset, hint: `maxChars is too small for a finding next to the head: ${dropped} left out; raise maxChars` }
  }
  if (len(result) > budget && result.stepResults) { omitted.push({ field: 'stepResults', chars: len(result.stepResults) }); delete result.stepResults; note() }
  if (len(result) > budget) result.budgetExceeded = { maxChars: budget, chars: len(result), why: 'the core head alone (status, summary, identityOutOfDate count/message/refresh, page) is larger than maxChars' }
  return result
}

/** `identityOutOfDate` with each of its lists (`changed`, `added`) cut to `n` entries; the cut
 *  list says `<list>Shown` and `<list>Omitted`. `count`, `refresh` and `message` stay whole. */
function trimIdentity(ioo, n = IDENTITY_CHANGED_SHOWN) {
  if (!ioo) return ioo
  let out = ioo
  for (const k of ['changed', 'added', 'notCompared']) {
    if (Array.isArray(ioo[k]) && ioo[k].length > n && (out[`${k}Shown`] ?? Infinity) > n) out = { ...out, [k]: ioo[k].slice(0, n), [`${k}Shown`]: n, [`${k}Omitted`]: ioo[k].length - n }
  }
  return out
}
