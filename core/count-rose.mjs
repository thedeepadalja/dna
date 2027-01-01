/**
 * Issue #554 (M4, ADR-0006 §4) — "new" means the value count rose. Learned engine, diff and hook
 * mode only (`dna check --base=<ref>`, the pre-commit hook's `dna check`).
 *
 * A finding on a changed line is counted under its key `(rule, kind, prop, normalised value)`: the
 * rule that raised it and the usage key of the fact it was raised on (core/learn.mjs `usageKey`,
 * the key `.dna/usage.json` counts under). For each changed file, the findings of the whole file
 * are counted at the base and at the head, judged by the same system (the recorded one, #540):
 *
 *   rise(key) = max(0, head count − base count)
 *
 * and of the findings of that key on the changed lines, `rise(key)` are NEW (they block, as every
 * finding did before); the others are EXISTING: reported, logged, never blocking. A finding with
 * no key (an item no reader fact made, a value that does not normalise) is new, as before.
 *
 * The base is the merge base of `--base` and HEAD in diff mode; HEAD in the hook (whose base is
 * HEAD). Only the changed files that hold a keyed finding on a changed line are compared (a file
 * with none has nothing to decide), so a commit with no such finding runs no git call here. Their
 * base content is read from git (one `git ls-tree -l`, then one `git cat-file --batch` for all of
 * them), and parsed through the same reader and the run's parse cache (core/parse-cache.mjs) as the
 * head. A link or a submodule at the base is never read: the file is named as not compared.
 *
 * Which of a key's findings are new when fewer rose than are on changed lines (`rankOf`): first a
 * line the diff only added (a hunk that removed nothing, or #556 an added line of a mixed hunk no
 * removed line is the edit of: `unpairedAdded`) whose text (trimmed) appears nowhere in the base
 * file, then an edited line whose text is not in the base, then the rest; in line order within
 * each. A tie-break only: the count decides how many block, never the text.
 *
 * Issue #555 — repo-wide and rename-aware. A renamed file (git's rename detection, `--find-renames`
 * on the diff) is compared with its OLD path's base content. Then the rises are netted across the
 * changed files: a key's budget is its rise in the file, and no more in all than
 *
 *   net(key) = max(0, Σ over the compared changed files of (head count − base count))
 *
 * where a file's fall counts only as far as its uses fell, ignored ones included (`fellBy`): a use
 * newly ignored did not move. #576: within one file too, an ignore added in the change is never room
 * for a new use (`countsOf`).
 *
 * so a key that rose in one changed file and fell by as much in another is a MOVE, not new. Only
 * changed files take part (an unchanged file's count did not change, so this is the repo's own
 * rise). The files a key may have fallen in are the changed files that lost lines (a deleted file
 * among them); they are counted only when a key rose somewhere, only for the keys that rose, and
 * their base is read in the same `git cat-file --batch`. The ones netted are reported as moved
 * (`movedFindings`), the renames as renamed, one line each.
 */
import { gitTry, GIT_MAX_BUFFER } from './git.mjs'
import { FACT } from './fact.mjs'
import { normalisedValue, usageKey } from './learn.mjs'

const SEP = '\u0000'

/** The key a finding of `rule` on bound fact `d` is counted under, or null (no fact, no value). */
export function findingKey(rule, d) {
  const f = d?.[FACT]
  if (!f || typeof rule !== 'string') return null
  const k = usageKey(f.kind, f.prop, normalisedValue(f.value, f.unit))
  return k == null ? null : `${rule}${SEP}${k}`
}

/** The usage key of bound fact `d` (the part of `findingKey` after the rule), or null. */
export function factKey(d) {
  const f = d?.[FACT]
  return f ? usageKey(f.kind, f.prop, normalisedValue(f.value, f.unit)) : null
}

/** The usage key part of a finding key. */
export const usagePart = (key) => key.slice(key.indexOf(SEP) + 1)

/** Keys → `Map<key, count>` (null keys are not counted). */
export function countKeys(keys) {
  const m = new Map()
  for (const k of keys) if (k != null) m.set(k, (m.get(k) ?? 0) + 1)
  return m
}

/** The commit the counts are compared with: the merge base of `base` and HEAD (HEAD itself when
 *  `base` is HEAD). `{ rev }` or `{ problem }` — a sentence naming why there is none. */
export function baseRevision(ROOT, base) {
  const r = gitTry(['merge-base', base, 'HEAD'], ROOT)
  if (r.ok) {
    const rev = r.out.trim()
    if (/^[0-9a-f]{40,64}$/.test(rev)) return { rev }
    return { problem: `git merge-base gave no commit for ${base} and HEAD` }
  }
  if (r.status === 1 && !r.stderr) return { problem: `${base} and HEAD have no common ancestor` }
  return { problem: r.message }
}

const LS_TREE_CHUNK = 400

/** The blobs of `files` (project-relative; top-relative with `fullTree`) at `rev`: `{ blobs: Map<file, { sha, mode, type, size }> }` —
 *  a file not in the map is not in `rev` — or `{ problem }`. Read with `git ls-tree -l` from the
 *  project root, which names paths from where it runs; pathspecs literal (core/git.mjs). */
export function baseBlobs(ROOT, rev, files, { fullTree = false } = {}) {
  const blobs = new Map()
  const wanted = new Set(files)
  for (let i = 0; i < files.length; i += LS_TREE_CHUNK) {
    // #642 — `fullTree`: `files` are named from the top of the repository (a source outside the project)
    const r = gitTry(['ls-tree', '-z', '-r', '-l', ...(fullTree ? ['--full-tree'] : []), rev, '--', ...files.slice(i, i + LS_TREE_CHUNK)], ROOT)
    if (!r.ok) return { problem: r.message }
    for (const entry of r.out.split('\0')) {
      const m = /^(\d+) (\w+) ([0-9a-f]+) +(\d+|-)\t([\s\S]+)$/.exec(entry)
      if (!m || !wanted.has(m[5])) continue
      blobs.set(m[5], { mode: m[1], type: m[2], sha: m[3], size: m[4] === '-' ? null : Number(m[4]) })
    }
  }
  return { blobs }
}

/** #557 (ADR-0006 §4) — is HEAD a branch with no commit yet (the first commit of a repository)? Only
 *  that: a HEAD that fails to resolve for any other reason (a shallow clone, a damaged object) is not
 *  "no base". */
export function unbornHead(ROOT) {
  const ref = gitTry(['symbolic-ref', '-q', 'HEAD'], ROOT)
  if (!ref.ok) return false
  const name = ref.out.trim()
  if (!name) return false
  // review: the ref itself, not `^{commit}` — a ref naming an object that is missing exists (not unborn)
  const r = gitTry(['rev-parse', '--verify', '--quiet', name], ROOT)
  return !r.ok && r.status === 1 && !r.stderr
}

/** #557 — the blobs of `files` (project-relative) as the INDEX holds them, stage 0: `{ blobs: Map<file,
 *  { sha, mode, type } | { problem }> }` — a file not in the map is not in the index — or `{ problem }`.
 *  `git ls-files -s` from the project root, which names paths from where it runs; pathspecs literal
 *  (core/git.mjs). Nothing is read from the working tree, so a link there is never followed; a link or
 *  a submodule in the index is named, and an unmerged path too. */
export function stagedBlobs(ROOT, files) {
  const blobs = new Map()
  const wanted = new Set(files)
  for (let i = 0; i < files.length; i += LS_TREE_CHUNK) {
    const r = gitTry(['ls-files', '-s', '-z', '--', ...files.slice(i, i + LS_TREE_CHUNK)], ROOT)
    if (!r.ok) return { problem: r.message }
    for (const entry of r.out.split('\0')) {
      const m = /^(\d+) ([0-9a-f]+) (\d)\t([\s\S]+)$/.exec(entry)
      if (!m || !wanted.has(m[4])) continue
      const [, mode, sha, stage, file] = m
      if (stage !== '0') blobs.set(file, { problem: 'it has unresolved merge conflicts in the index' })
      else if (mode === '120000') blobs.set(file, { problem: 'it is a link in the index' })
      else if (mode === '160000') blobs.set(file, { problem: 'it is a submodule in the index' })
      else blobs.set(file, { mode, sha, type: 'blob', size: null })
    }
  }
  // #557 review — each blob's size (`ls-files` gives none), so `blobTexts` batches the index's blobs
  // as it does the base's: without it every staged blob went into ONE `cat-file --batch`, and a
  // commit whose staged files held more than GIT_MAX_BUFFER bytes read none of them
  const shas = [...new Set([...blobs.values()].filter((b) => b.sha).map((b) => b.sha))]
  if (shas.length) {
    const r = gitTry(['cat-file', '--batch-check'], ROOT, { input: shas.join('\n') + '\n' })
    if (!r.ok) return { problem: r.message }
    const size = new Map()
    for (const line of r.out.split('\n')) { const m = /^([0-9a-f]+) blob (\d+)$/.exec(line); if (m) size.set(m[1], Number(m[2])) }
    for (const [file, b] of blobs) if (b.sha) blobs.set(file, size.has(b.sha) ? { ...b, size: size.get(b.sha) } : { problem: 'git cat-file found no such blob in the index' })
  }
  return { blobs }
}

/** Why a base entry is not a file's text (a link, mode 120000, or a submodule), or null. */
export const notText = (blob) => (blob.type !== 'blob' || blob.mode === '120000' ? `it is a ${blob.mode === '120000' ? 'link' : blob.type} at the base` : null)

// one `git cat-file --batch` reads at most this many bytes of blobs (git's output is held in memory)
const BATCH_BYTES = GIT_MAX_BUFFER / 2

/** The texts of base blobs, read with `git cat-file --batch` (one call per BATCH_BYTES, not one per
 *  file): `Map<sha, { src } | { problem }>`. A link or a submodule is a problem, named, and never read;
 *  so is a blob over the limit, or one git could not give. */
export function blobTexts(ROOT, blobList, where = 'at the base') {
  const out = new Map()
  const batches = []
  let cur = [], bytes = 0
  for (const b of blobList) {
    if (out.has(b.sha) || cur.includes(b.sha)) continue
    const why = notText(b)
    if (why) { out.set(b.sha, { problem: why }); continue }
    if (b.size > BATCH_BYTES) { out.set(b.sha, { problem: `it is over ${BATCH_BYTES} bytes ${where}` }); continue }
    if (cur.length && bytes + b.size > BATCH_BYTES) { batches.push(cur); cur = []; bytes = 0 }
    cur.push(b.sha); bytes += b.size ?? 0
  }
  if (cur.length) batches.push(cur)
  for (const shas of batches) {
    const r = gitTry(['cat-file', '--batch'], ROOT, { input: Buffer.from(shas.join('\n') + '\n'), encoding: 'buffer' })
    if (!r.ok) { for (const sha of shas) out.set(sha, { problem: r.message }); continue }
    const buf = r.out
    let at = 0
    for (const sha of shas) {
      const nl = buf.indexOf(10, at)
      const head = nl < 0 ? '' : buf.toString('utf8', at, nl)
      const m = /^([0-9a-f]+) (\w+) (\d+)$/.exec(head)
      if (!m || m[1] !== sha || m[2] !== 'blob' || nl + 1 + Number(m[3]) > buf.length) {
        // `<sha> missing` (or anything else): this one is named, and the rest of the batch cannot be
        // read past it unless the line is git's one-line `missing` answer
        if (/^[0-9a-f]+ missing$/.test(head) && head.startsWith(sha)) { out.set(sha, { problem: 'git cat-file found no such blob' }); at = nl + 1; continue }
        for (const s of shas) if (!out.has(s)) out.set(s, { problem: 'git cat-file --batch gave an answer dna could not read' })
        break
      }
      const end = nl + 1 + Number(m[3])
      out.set(sha, { src: buf.toString('utf8', nl + 1, end) })
      at = end + 1 // the newline git writes after each blob
    }
  }
  return out
}

/** #556 — in a hunk that removed lines and added lines, which added lines are real additions and
 *  which are the edit of a removed line (`removed`, `added`: the texts). Each removed line is paired
 *  with the added line most like it (shared words, at least half of all the words of the two; the
 *  earliest on a tie), each added line once. Returns the indexes of the added lines left unpaired:
 *  the ones a hunk that only added lines would have. A tie-break aid only, like `rankOf`.
 *
 *  #556 review — bounded, so a rewrite of a large generated file costs linear time, not R × A:
 *  first a removed line takes the earliest free added line with the same words (one Map lookup,
 *  wherever it moved to); then the rest are compared only with the added lines within
 *  `PAIR_WINDOW` of where the line would sit if the hunk grew evenly (a hunk smaller than the
 *  window is compared whole). A line with no word (empty, only `{`, `}` or `;`) is never paired. */
export const PAIR_WINDOW = 64
export function unpairedAdded(removed, added) {
  const words = (t) => new Set(t.split(/[\s{}:;,()]+/).filter(Boolean))
  const idOf = (w) => [...w].sort().join(SEP)
  const a = added.map(words)
  const taken = new Uint8Array(added.length)
  const exact = new Map() // the words of an added line → its indexes, earliest first
  a.forEach((aw, i) => { if (!aw.size) return; const id = idOf(aw); if (!exact.has(id)) exact.set(id, []); exact.get(id).push(i) })
  const rest = []
  removed.forEach((r, ri) => {
    const rw = words(r)
    if (!rw.size) return
    const q = exact.get(idOf(rw))
    while (q?.length && taken[q[0]]) q.shift()
    if (q?.length) { taken[q.shift()] = 1; return }
    rest.push([ri, rw])
  })
  const scale = removed.length ? added.length / removed.length : 0
  for (const [ri, rw] of rest) {
    const at = Math.round(ri * scale)
    const lo = Math.max(0, at - PAIR_WINDOW), hi = Math.min(added.length - 1, at + PAIR_WINDOW)
    let best = -1, bestScore = 0
    for (let i = lo; i <= hi; i++) {
      const aw = a[i]
      if (taken[i] || !aw.size) continue
      const [small, big] = rw.size <= aw.size ? [rw, aw] : [aw, rw]
      let both = 0
      for (const x of small) if (big.has(x)) both++
      const score = both / (rw.size + aw.size - both)
      if (score >= 0.5 && score > bestScore) { best = i; bestScore = score }
    }
    if (best >= 0) taken[best] = 1
  }
  return added.map((_, i) => i).filter((i) => !taken[i])
}

/** The tie-break rank of a finding on a changed line (lower is taken as new first): `added` the line
 *  is in a hunk that removed nothing, `inBase` its trimmed text is a line of the base file. */
export const rankOf = ({ added, inBase }) => (inBase ? 2 : 0) + (added ? 0 : 1)

/**
 * Which of the pending findings are new. `pending`: `[{ key, file, rank }]` in the order they were
 * found (`rank`: `rankOf`); `budgetOf(file, key)`: how many of that key may be new (#554: the rise
 * in that file); `keyBudgetOf(key)` (#555, optional): how many of that key may be new in all the
 * files whose budget is finite (the net rise). Returns a Set of the indexes into `pending` that are
 * new; a null key is new.
 */
export function newFindings(pending, budgetOf, keyBudgetOf) {
  const isNew = new Set()
  const groups = new Map() // file \0 key → [index]
  pending.forEach((p, i) => {
    if (p.key == null) { isNew.add(i); return }
    const g = `${p.file}${SEP}${p.key}`
    if (!groups.has(g)) groups.set(g, [])
    groups.get(g).push(i)
  })
  const byRank = (a, b) => (pending[a].rank ?? 0) - (pending[b].rank ?? 0) || a - b
  const capped = new Map() // key → [index]: chosen in their file, still to fit the key's budget
  for (const idxs of groups.values()) {
    const { file, key } = pending[idxs[0]]
    let budget = budgetOf(file, key)
    if (budget <= 0) continue
    const finite = Number.isFinite(budget)
    for (const i of [...idxs].sort(byRank)) {
      if (budget-- <= 0) break
      if (!keyBudgetOf || !finite) { isNew.add(i); continue }
      if (!capped.has(key)) capped.set(key, [])
      capped.get(key).push(i)
    }
  }
  for (const [key, idxs] of capped) {
    let budget = keyBudgetOf(key)
    for (const i of idxs.sort(byRank)) { if (budget-- <= 0) break; isNew.add(i) }
  }
  return isNew
}

/** #555 review — on a count Map (`countKeys`), the count of every use of each key, the ignored
 *  ones too; a Map without it is its own (nothing ignored). */
export const USES = Symbol('uses')
const usesOf = (m) => m[USES] ?? m

/**
 * #576 — an ignore comment added in the change is never room for a new use, in the same file or
 * across files. dna compares counts, not single uses, so for each compared file and key it reads:
 *
 *   un            how the un-ignored uses changed (head − base): what #554/#555 counted
 *   newlyIgnored  the ignored uses gained, up to the un-ignored uses at the base: as many uses as
 *                 may be existing ones that only gained an ignore (only a use that was there,
 *                 un-ignored, can have become ignored)
 *   left          the ignored uses that left the file: as many as both the ignored count and the
 *                 whole count fell
 *
 * and the rules, in plain words:
 *
 * - A file's own rise is `un + newlyIgnored` (`changeOf`, `perFileBudget`): an ignore put on an
 *   existing use, plus a new use of that value in the same file, is a rise of 1 and the new use blocks.
 * - A fall a move may net is the un-ignored fall less the uses that may only have become ignored
 *   (`fellBy`, as #555 had it): a use that only gained an ignore did not leave the file.
 * - Repo-wide (`netBudget`) each file adds `un` plus the newly ignored uses that cancel its own
 *   fall (so, with `fellBy`, a newly ignored use is neither a fall nor a rise), and a file holding a
 *   new-looking finding of the key adds the rest of its newly ignored uses too: they may hide a new
 *   use beside them. Ignored uses that left a file (a component moved with its ignore comment) may
 *   cancel only that last part, never an un-ignored rise.
 *
 * So the budget is never below what #555 gave, and with no ignore added or removed it is exactly
 * #554/#555's. An ignore removed is as before: the use is un-ignored, so it counts as added. Within
 * one file an ignore moved from one use of the key to another reads as no change (counts only).
 *
 * | in one change                                          | before #576    | now                  |
 * |--------------------------------------------------------|----------------|----------------------|
 * | ignore on an existing use + a new use, same file       | existing       | the new use blocks   |
 * | ignore on an existing use in a.css + a new use in b.css| blocks (#555)  | blocks               |
 * | ignore added, nothing else                             | nothing blocks | nothing blocks       |
 * | ignore removed, nothing else                           | the use blocks | the use blocks       |
 * | ignored uses deleted + a new use (any file)            | blocks         | blocks               |
 * | component with an ignored + an un-ignored use moved    | moved          | moved                |
 * | a use moved while another changed file gains an ignore | moved          | moved                |
 * | an existing use edited + a new ignored use, same file  | existing       | blocks (same counts  |
 * |                                                        |                | as the first row)    |
 */
function countsOf(c, k) {
  const baseUn = c.base.get(k) ?? 0
  const un = (c.head.get(k) ?? 0) - baseUn
  const ig = (usesOf(c.head).get(k) ?? 0) - (usesOf(c.base).get(k) ?? 0) - un
  const newlyIgnored = Math.min(Math.max(0, ig), baseUn)
  return {
    un,
    newlyIgnored,
    notFallen: Math.min(newlyIgnored, Math.max(0, -un)), // of those, the ones the un-ignored count fell by
    left: Math.min(Math.max(0, -ig), Math.max(0, -(un + ig))),
  }
}

/** #576 — key `k`'s rise in compared file `c` (`{ base, head }`), signed: `un + newlyIgnored`. */
export function changeOf(c, k) {
  const { un, newlyIgnored } = countsOf(c, k)
  return un + newlyIgnored
}

/** #555 — how far key `k`'s count fell in compared file `c`, as a move may net it: no more than its
 *  uses fell, so a use only newly ignored did not leave the file (an ignore added in one file is not
 *  room for a use added in another). */
export function fellBy(c, k) {
  const { un, notFallen } = countsOf(c, k)
  return Math.max(0, -(un + notFallen))
}

/** #555 — the net rise of each key over the compared changed files (`counts` as `perFileBudget`
 *  takes them; a file not compared counts for nothing), as a key budget for `newFindings`. #576:
 *  `pending` (`[{ file, key }]`, the findings on changed lines) names the files where newly ignored
 *  uses may hide a new use; see `countsOf`. */
export function netBudget(counts, pending = []) {
  const holds = new Set(pending.filter((p) => p.key != null).map((p) => `${p.file}${SEP}${p.key}`))
  const net = new Map(), hidden = new Map(), left = new Map()
  const add = (m, k, n) => { if (n) m.set(k, (m.get(k) ?? 0) + n) }
  for (const [file, c] of counts) {
    if (!c || c.notCompared) continue
    for (const k of new Set([...usesOf(c.head).keys(), ...usesOf(c.base).keys()])) {
      const n = countsOf(c, k)
      add(net, k, n.un + n.notFallen)
      if (holds.has(`${file}${SEP}${k}`)) add(hidden, k, n.newlyIgnored - n.notFallen)
      add(left, k, n.left)
    }
  }
  return (key) => Math.max(0, (net.get(key) ?? 0) + Math.max(0, (hidden.get(key) ?? 0) - (left.get(key) ?? 0)))
}

/** #555 — the moves: the findings new in their file but not repo-wide (`perFile` and `repo`: the
 *  Sets of `newFindings` without and with the key budget), per file, with the changed files their
 *  keys fell in (`counts`). `[{ file, count, from: [file] }]`, in the order the files were found. */
export function movedFindings(pending, perFile, repo, counts) {
  const out = new Map()
  pending.forEach((p, i) => {
    if (!perFile.has(i) || repo.has(i)) return
    if (!out.has(p.file)) out.set(p.file, { file: p.file, count: 0, from: new Set() })
    const m = out.get(p.file)
    m.count++
    for (const [f, c] of counts) if (f !== p.file && c && !c.notCompared && fellBy(c, p.key) > 0) m.from.add(f)
  })
  return [...out.values()].map((m) => ({ ...m, from: [...m.from] }))
}

const listed = (items) => `${items.slice(0, 8).join(', ')}${items.length > 8 ? `, … and ${items.length - 8} more` : ''}`

/** #555 — the line for the moves: findings existing because their value's count fell by as much in
 *  another changed file. */
export const movedLine = (moved) => `${moved.reduce((n, m) => n + m.count, 0)} finding(s) moved, not new — the count of each one's value fell by as much in another changed file: ${listed(moved.map((m) => `${m.from.join(' + ') || '?'} → ${m.file} (${m.count})`))}`

/** #555 — the line for the renamed files compared with their old path's base. */
export const renamedLine = (renamed) => `${renamed.length} renamed file(s) compared with their old path at the base: ${listed(renamed.map((r) => `${r.from} → ${r.to}`))}`

/** The per-file budget of #554: the rise of the key in that file (`counts`: file → `{ base, head }`,
 *  or `{ notCompared }`, where every finding is new). #576: the rise is `changeOf`, so an ignore added
 *  in the change never makes room for a new use in the same file. */
export const perFileBudget = (counts) => (file, key) => {
  const c = counts.get(file)
  if (!c || c.notCompared) return Infinity
  return Math.max(0, changeOf(c, key))
}

/** The summary line's words: `N new · M existing`. */
export const roseSummary = (fresh, existing, held = 0) => `${fresh} new · ${held ? `${held} moved in (held at warn) · ` : ''}${existing} existing` // #642: held, only when a run has some

/** The ⚠ line for the changed files whose base could not be counted (`[{ file, reason }]`): their
 *  findings count as new, as before #554. The first 8 are named. */
export function notComparedLine(list, rev) {
  const shown = list.slice(0, 8).map((n) => `${n.file} (${n.reason})`).join(', ')
  return `${list.length} changed file(s) not compared with the base${rev ? ` ${rev.slice(0, 12)}` : ''}: ${shown}${list.length > 8 ? `, … and ${list.length - 8} more` : ''} — every finding on their changed lines counts as new`
}
