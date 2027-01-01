/**
 * Issue #723 (2) — a decision ledger left at a place a ds-lint config used to choose.
 *
 * #685 stopped dna honouring the config's ledger keys (`ledgerDir`, `decisionsFile`, …): a committed
 * config had pointed dna's appends at `.git/hooks/pre-commit`, and a file named `$(cmd).tsx` then ran
 * its command at the next commit. The ledger is `.dna/decisions.jsonl` now (or the user's own
 * --ledger-dir). A project whose config said `"ledgerDir": ".ds-lint"` keeps its committed decisions
 * in `.ds-lint/decisions.jsonl`, which nothing reads any more: `dna doctor` then reported "allows
 * with no ledger decision" for families whose decisions are right there.
 *
 * `oldLedgerOf` names that file and its entry count (doctor's `ledger-paths` line, and its
 * `decisions` line explains an allow whose decision is there); `runLedgerCopy` (`dna ledger copy`)
 * COPIES its decisions into the ledger dna reads, on the user's explicit command only — never
 * automatically, never a move: the old file is not touched.
 *
 * The same rules as #685, for the file read and for the file written:
 *   - the old file is inside the repository, no name on its way is a link (`projectWriteProblem`,
 *     core/safe-write.mjs: the rule every dna write follows, asked here of a read), nothing is in the
 *     git directory, and it is a regular file — anything else is named and nothing is copied;
 *   - it is opened once, never through a link and never waiting on a FIFO, and everything else is asked
 *     of that open descriptor (`readOldLedger`): a regular file, with one name only (a hard link can be
 *     `.git/hooks/pre-commit` under another name), within `MAX_OLD_LEDGER_BYTES`. The bytes come from
 *     the same descriptor, and the path is checked again once it is open and must still name that file;
 *   - each line goes through the parser every ledger read uses (`parseJsonlTolerant`, core/lint.mjs:
 *     one JSON object with a string "type" per line); a line that is not one is named and not copied,
 *     and each copied decision is written as `JSON.stringify` of what was parsed (one line, data
 *     only: a ledger is never run, and nothing in it is passed to a shell);
 *   - the write is `appendLinesChunked` with the project root, so the target is contained, never
 *     reached through a link and never in `.git` (core/safe-write.mjs `writeTarget`).
 *
 * Merging (the target already holds decisions): append-only, as every ledger write — a decision
 * whose key (`type`, `rule`, `scope`, `reason`: the key `dna check` and `dna allow` de-duplicate
 * by) is already there is not copied again, so a second `dna ledger copy` copies nothing. The ledger
 * is read as a set of decisions by every reader except one: doctor's `allow-scope` line takes the
 * LAST `allow` decision of a rule that records an `in`. An old `allow` with an `in` appended after a
 * newer one of the same rule would win there, so that one case is refused and named (merge those
 * lines by hand); every other merge is safe.
 */
import fs from 'node:fs'
import path from 'node:path'
import { IGNORED_LEDGER_KEYS, readJsonlTolerant, parseJsonlTolerant, resolveLedgerPath, ledgerLabel, appendLinesChunked, loadConfig, writeErrorDetail } from './lint.mjs'
import { projectWriteProblem, IN_GIT_DIR, makeDirFor, writeFailureText } from './safe-write.mjs'
import { repoTop, escapeName, projectName } from './safe-read.mjs'

const keyOf = (d) => [d.type, d.rule, d.scope, d.reason].join('|')
/** The decisions file dna reads and writes now. */
export const activeDecisionsPath = (root, cfg) => resolveLedgerPath(root, cfg.decisionsFile || `${cfg.ledgerDir || '.dna'}/decisions.jsonl`)
const sameFile = (a, b) => { try { const x = fs.statSync(a), y = fs.statSync(b); return x.dev === y.dev && x.ino === y.ino } catch { return false } }
const lexicallyOutside = (top, abs) => { const rel = path.relative(top, abs); return rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel) }

/** Why the old ledger at `abs` is not read (a phrase), or null. */
export function oldLedgerProblem(root, abs) {
  const top = repoTop(root)
  if (lexicallyOutside(top, abs)) return 'is outside the repository — dna reads no ledger outside it'
  const p = projectWriteProblem(top, abs)
  if (p === IN_GIT_DIR) return 'is inside the git directory (.git) — not read'
  if (p) return `${p.replace(/ — dna writes nothing through a link.*$/, '')} — dna reads no ledger through a link (a committed link could point it at any file)`
  let st
  try { st = fs.lstatSync(abs) } catch { return null }
  if (!st.isFile()) return `is ${st.isDirectory() ? 'a directory' : 'not a regular file'} — not read`
  return null
}

/** The most bytes dna reads from an old ledger (10 MiB: tens of thousands of decisions). */
export const MAX_OLD_LEDGER_BYTES = 10 * 1024 * 1024
const OVER_CAP = `over the ${MAX_OLD_LEDGER_BYTES / (1024 * 1024)} MiB dna reads from an old ledger, so it is not read`

/** What the open descriptor `st` says is wrong with an old ledger (a phrase), or null. */
function openedProblem(st) {
  if (!st.isFile()) return `is ${st.isDirectory() ? 'a directory' : 'not a regular file'}, so it is not read`
  // (Windows: the link count of some file systems is not one to rely on)
  if (process.platform !== 'win32' && st.nlink > 1) return `is a hard link (${st.nlink} names for one file), and the other name could be any file, one in .git included`
  if (st.size > MAX_OLD_LEDGER_BYTES) return `is ${st.size} bytes, ${OVER_CAP}`
  return null
}

/** The old ledger at `abs`, opened once: `{ text }`, or `{ problem }` (a phrase). Throws the system
 *  error of a file that cannot be opened or read. */
function readOldLedger(root, abs) {
  const problem = oldLedgerProblem(root, abs)
  if (problem) return { problem }
  let fd
  // O_NOFOLLOW: a link put there since is not followed; O_NONBLOCK: a FIFO put there since is not waited on
  try { fd = fs.openSync(abs, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0)) } catch (e) {
    if (e.code === 'ELOOP') return { problem: 'is a link, so it is not read' }
    throw e
  }
  try {
    const st = fs.fstatSync(fd)
    // asked again now that it is open: a directory on the way swapped for a link is seen here
    const bad = openedProblem(st) ?? oldLedgerProblem(root, abs)
    if (bad) return { problem: bad }
    // and swapped back before that: the path then names another file than the one opened
    const at = fs.lstatSync(abs)
    if (at.dev !== st.dev || at.ino !== st.ino) return { problem: 'changed while dna opened it, so it is not read' }
    const buf = Buffer.alloc(st.size + 1) // one byte more than it said, to see it grow
    let n = 0
    for (let r; n < buf.length && (r = fs.readSync(fd, buf, n, buf.length - n, null)) > 0;) n += r
    if (n > st.size) return { problem: 'grew while dna read it, so it is not read' }
    return { text: buf.toString('utf8', 0, n) }
  } finally { fs.closeSync(fd) }
}

/**
 * The ledger a ds-lint config's ignored ledger key names (`decisionsFile`, else `ledgerDir` +
 * `/decisions.jsonl`), when a file is there and it is not the ledger dna uses: `{ key, value, file,
 * abs, target, entries, malformed, missing, problem? }` — `file` / `target` as a line prints them,
 * `entries` its decisions, `malformed` the lines that are not one, `missing` the decisions the
 * ledger dna reads does not hold (what `dna ledger copy` would copy). Null otherwise. Reads only.
 */
export function oldLedgerOf(root, cfg) {
  const found = cfg?.[IGNORED_LEDGER_KEYS] ?? []
  const pick = found.find((f) => f.key === 'decisionsFile' && typeof f.value === 'string' && f.value) ?? found.find((f) => f.key === 'ledgerDir' && typeof f.value === 'string' && f.value)
  if (!pick) return null
  const abs = resolveLedgerPath(root, pick.key === 'decisionsFile' ? pick.value : `${pick.value}/decisions.jsonl`)
  const activeAbs = activeDecisionsPath(root, cfg)
  if (path.resolve(abs) === path.resolve(activeAbs)) return null
  let there = false
  try { fs.lstatSync(abs); there = true } catch { /* nothing left there */ }
  if (!there) return null
  // the same file under another spelling (a case-insensitive disk: ".DNA" is .dna; a hard link; a link
  // to it) is the ledger dna reads — never an old one, and never one to delete
  if (sameFile(abs, activeAbs)) return null
  const file = escapeName(projectName(root, abs))
  const target = ledgerLabel(root, cfg, activeAbs).split(path.sep).join('/')
  const base = { key: pick.key, value: pick.value, file, abs, target, targetAbs: activeAbs }
  let got
  try { got = readOldLedger(root, abs) } catch (e) { return { ...base, problem: `could not be read (${writeErrorDetail(root, e)})` } }
  if (got.problem) return { ...base, problem: got.problem }
  const old = parseJsonlTolerant(got.text, { withLines: true })
  let have = null
  try { have = new Set(readJsonlTolerant(activeAbs).entries.map(keyOf)) } catch { /* named by the copy */ }
  const missing = have ? old.entries.filter((d) => !have.has(keyOf(d))) : old.entries
  return { ...base, entries: old.entries, lines: old.lines, malformed: old.malformed, missing }
}

/** The sentence doctor's `ledger-paths` line adds for an old ledger. */
export function oldLedgerText(o) {
  if (!o) return ''
  if (o.problem) return `; a ledger is still at ${o.file}, but it ${o.problem}, so its decisions are not read and \`dna ledger copy\` will not copy them`
  const n = o.entries.length
  const bad = o.malformed.length ? ` (and ${o.malformed.length} line${o.malformed.length === 1 ? '' : 's'} that ${o.malformed.length === 1 ? 'is' : 'are'} not a decision)` : ''
  if (!o.missing.length) return `; ${o.file} still holds ${n} decision${n === 1 ? '' : 's'}${bad}, all of them in ${o.target} too — it can be deleted`
  return `; ${o.file} holds ${n} decision${n === 1 ? '' : 's'}${bad} dna no longer reads — ${o.missing.length} of them ${o.missing.length === 1 ? 'is' : 'are'} not in ${o.target}: \`dna ledger copy\` copies ${o.missing.length === 1 ? 'it' : 'them'} there (the old file is left as it is)`
}

/** `dna ledger copy [--dry-run]` → `{ code, status, message, copied?, kept? }`. */
export function runLedgerCopy({ root = process.cwd(), configPath, dryRun = false } = {}) {
  let cfg
  try { cfg = loadConfig(root, configPath) } catch (e) { return { code: 1, status: 'error', message: `✗ dna ledger copy: the ds-lint config could not be read — ${e.message}. Nothing copied.` } }
  const o = oldLedgerOf(root, cfg)
  if (!o) {
    const keys = cfg?.[IGNORED_LEDGER_KEYS] ?? []
    const why = keys.length ? `the ledger location ${keys.map((k) => `"${k.key}"`).join(', ')} in the config names no decisions file that exists, other than the one dna reads` : 'the ds-lint config names no old ledger location ("ledgerDir" or "decisionsFile")'
    return { code: 0, status: 'no-op', message: `dna ledger copy: nothing to copy — ${why}.` }
  }
  if (o.problem) return { code: 1, status: 'error', message: `✗ dna ledger copy: ${o.file} ${o.problem}. Nothing copied. Copy the decisions by hand if you trust the file: each line is one JSON object with a "type".` }
  let target
  try { target = readJsonlTolerant(o.targetAbs) } catch (e) { return { code: 1, status: 'error', message: `✗ dna ledger copy: ${o.target} could not be read (${writeErrorDetail(root, e)}) — without its decisions dna cannot tell which are already there. Nothing copied.` } }
  const malformedNote = o.malformed.length ? `\n  ${o.malformed.length} line${o.malformed.length === 1 ? '' : 's'} of ${o.file} ${o.malformed.length === 1 ? 'is' : 'are'} not a decision and ${o.malformed.length === 1 ? 'is' : 'are'} not copied: line ${o.malformed.slice(0, 8).map((m) => m.line).join(', ')}${o.malformed.length > 8 ? ', …' : ''}` : ''
  // de-duplicated against the target and within the old file itself
  const queued = new Set(target.entries.map(keyOf))
  const copy = []
  for (const d of o.entries) { const k = keyOf(d); if (queued.has(k)) continue; queued.add(k); copy.push(d) }
  const already = o.entries.length - copy.length
  if (!copy.length) return { code: 0, status: 'no-op', copied: 0, kept: already, message: `dna ledger copy: every decision of ${o.file} (${o.entries.length}) is already in ${o.target} — nothing copied.${malformedNote}\n  ${o.file} is no longer read: delete it, and remove "${o.key}" from ${escapeName(cfg.configFile?.path ?? 'ds-lint.config.json')}.` }
  // the one order-sensitive reader (doctor's allow-scope line takes the last `allow` with an `in`)
  const scoped = (d) => d.type === 'allow' && typeof d.in === 'string'
  const clash = copy.filter((d) => scoped(d) && target.entries.some((t) => scoped(t) && t.rule === d.rule))
  if (clash.length) return { code: 1, status: 'error', message: `✗ dna ledger copy: ${o.target} already records where ${clash.map((d) => escapeName(String(d.rule))).join(', ')} ${clash.length === 1 ? 'is' : 'are'} allowed (\`in\`), and so does ${o.file}; appended after it, the old line would become the one dna reads. Nothing copied. Merge those lines by hand (keep the newer one last), then run \`dna ledger copy\` again.` }
  const lines = copy.map((d) => JSON.stringify(d))
  const what = `${copy.length} decision${copy.length === 1 ? '' : 's'} from ${o.file} into ${o.target}${already ? ` (${already} already there, not copied again)` : ''}`
  if (dryRun) return { code: 0, status: 'no-op', copied: 0, wouldCopy: copy.length, kept: already, message: `dna ledger copy --dry-run: would copy ${what}. Nothing written.${malformedNote}` }
  try {
    makeDirFor(root, o.targetAbs) // contained, never through a link, never in .git (#653, #685)
    appendLinesChunked(o.targetAbs, lines, undefined, { root })
  } catch (e) {
    return { code: 1, status: 'error', message: `✗ dna ledger copy: ${o.target} could not be written (${e?.code === 'EDNAUNSAFEWRITE' ? writeFailureText(e) : writeErrorDetail(root, e)})${e?.linesWritten ? ` — ${e.linesWritten} of the ${lines.length} lines reached it; run \`dna ledger copy\` again to copy the rest` : ' — nothing copied'}.` }
  }
  return { code: 0, status: 'pass', copied: copy.length, kept: already, message: `✓ dna ledger copy: copied ${what}.${malformedNote}\n  ${o.file} is left as it was (a copy, never a move): once ${o.target} is committed, delete it and remove "${o.key}" from ${escapeName(cfg.configFile?.path ?? 'ds-lint.config.json')}.` }
}
