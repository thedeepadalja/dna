/**
 * Issue #642 (ADR-0006 §4, "Moves from outside the checked root") — learned engine, diff and hook
 * mode only, and only when dna checks a folder below the top of its git repository (a package of
 * a monorepo: `apps/web`).
 *
 * The diff that names the changed files is limited to the checked folder (its `includePaths`), so
 * git's rename detection never sees a file that left another package: a file moved INTO the
 * checked folder from outside it is a new file there, and every value it carries counts as new
 * (cal.diy `ab21c7f805` moved `packages/features/…/Event.tsx` into `apps/web/modules/…`).
 *
 * Now, when that diff adds files, one more git call asks the whole repository for renames (`git
 * diff --raw -z --find-renames --diff-filter=R`, the same similarity git uses for a rename inside
 * the folder), and an added file whose rename source lies outside the checked root is compared with
 * that source's base blob (#555 counts). Unlike a rename inside the folder, the file is judged in FULL
 * against this folder's system (its values were never judged against it before): a finding whose
 * count did not rise against the source (or, with no key, one on a line the move did not change) is
 * held at warn and named "moved in from <source>"; what the move added or edited (the rename's own
 * hunks, one `git diff` of the two paths) keeps its severity and still blocks.
 *
 * The source is a real base only when it is an ordinary source file; otherwise the file is judged
 * as a new file, as before, and named with why:
 *   - a test file by the #641 patterns (named on the #641 line, as a rename out of a test path);
 *   - a path under a library folder (`LIBRARY_DIRS`: `node_modules`, `vendor`, …), a hidden folder,
 *     `dist` or `build` (what `dna start` would leave out of a checked root);
 *   - a type no resolver reads; a mode that is not a plain file (a link, a submodule);
 *   - a generated file (#640 header) at the base, or a source not in the base, or one that cannot
 *     be read there.
 *
 * Bounded: the source path comes from git output and only ever goes back to git (as a literal
 * pathspec, `:(top,literal)`, and as an `ls-tree --full-tree` name); the filesystem is never asked
 * about it. A path with an empty, `.` or `..` segment is refused. The base text is read with the
 * run's `git cat-file --batch` (`blobTexts`, its size cap included). Every parse is one linear pass
 * over git's output.
 */
import { gitTry, gitUnquote } from './git.mjs'
import { unpairedAdded } from './count-rose.mjs'
import { LIBRARY_DIRS } from './source-style-vars.mjs'
import { escapeInvisible } from './identity.mjs'

/** Why the top-relative `from` is not an ordinary source path, or null. Path segments only. */
export function sourcePathRefusal(from) {
  if (typeof from !== 'string' || !from || from.startsWith('/')) return 'not a path in the repository'
  const segs = from.split('/')
  for (const s of segs) if (s === '' || s === '.' || s === '..') return 'not a path in the repository'
  for (const s of segs.slice(0, -1)) {
    const low = s.toLowerCase()
    if (LIBRARY_DIRS.includes(low)) return `under a library folder (${s}/)`
    if (s.startsWith('.')) return `under a hidden folder (${s}/)`
    if (low === 'dist' || low === 'build') return `under a build output folder (${s}/)`
  }
  return null
}

const RAW_HEAD = /^:(\d{6}) (\d{6}) [0-9a-f]+ [0-9a-f]+ ([A-Z])(\d*)$/s
const PLAIN_FILE = new Set(['100644', '100755'])

/** Why a rename's modes are not a plain file on both sides (a link, a submodule), or null. */
export function modeRefusal(srcMode, dstMode) {
  const m = [srcMode, dstMode].find((x) => !PLAIN_FILE.has(x))
  return m === undefined ? null : m === '120000' ? 'a link' : m === '160000' ? 'a submodule' : 'not a plain file'
}

/** The renames of a `git diff --raw -z` listing: `[{ from, to, srcMode, dstMode }]`, names from the
 *  top of the repository. One pass over the NUL-separated fields. */
export function parseRawRenames(out) {
  const fields = out.split('\0')
  const pairs = []
  for (let i = 0; i < fields.length; i++) {
    const m = RAW_HEAD.exec(fields[i])
    if (!m) continue
    if (m[3] === 'R' || m[3] === 'C') {
      const from = fields[i + 1], to = fields[i + 2]
      i += 2
      if (m[3] === 'R' && typeof from === 'string' && typeof to === 'string') pairs.push({ from, to, srcMode: m[1], dstMode: m[2] })
    } else i += 1
  }
  return pairs
}

/** The renames into `added` (project-relative files the diff adds) whose source lies outside the
 *  project (`fromTop(name) === null`). `diffBase`: `['--cached']` for a staged run, else `[base]`.
 *  `{ pairs: [{ from, to, srcMode, dstMode }] }` or `{ problem }`. */
export function outsideRenames(ROOT, diffBase, added, fromTop) {
  const r = gitTry(['diff', '--raw', '-z', '--no-color', '--no-ext-diff', '--no-textconv', '--ignore-submodules=dirty', '--find-renames', '--diff-filter=R', ...diffBase, '--'], ROOT)
  if (!r.ok) return { problem: r.message }
  const pairs = []
  for (const p of parseRawRenames(r.out)) {
    const to = fromTop(p.to)
    if (to === null || !added.has(to) || fromTop(p.from) !== null) continue
    pairs.push({ ...p, to })
  }
  return { pairs }
}

const HUNK = /^@@ -\d+(,\d+)? \+(\d+)(?:,\d+)? @@/s

/** The rename hunks of the pairs (top-relative `from`, project-relative `to`): one `git diff
 *  --find-renames --unified=0` of their paths only (`:(top,literal)`), so git pairs them as it
 *  paired them in the whole repository. `{ files: Map<to, { lines, addedOnly, removed }> }` — a pair
 *  git did not pair again is not in the map — or `{ problem }`. */
export function renameHunks(ROOT, diffBase, pairs, prefix, diffFlags) {
  const want = new Map(pairs.map((p) => [`${p.from}\0${prefix}${p.to}`, p.to]))
  const specs = pairs.flatMap((p) => [`:(top,literal)${p.from}`, `:(top,literal)${prefix}${p.to}`])
  // review — `cleanPathspecEnv`: a GIT_LITERAL_PATHSPECS=1 in the user's environment would make the magic a path
  const r = gitTry(['diff', ...diffFlags, '--find-renames', '--unified=0', ...diffBase, '--', ...specs], ROOT, { magicPathspecs: true, cleanPathspecEnv: true })
  if (!r.ok) return { problem: r.message }
  const files = new Map()
  let inHeader = false, from = null, cur = null, ln = 0, addedOnly = false
  let removed = [], added = []
  const flush = () => {
    if (cur && removed.length && added.length) for (const i of unpairedAdded(removed, added.map((a) => a.text))) cur.addedOnly.add(added[i].ln)
    removed = []; added = []
  }
  for (const line of r.out.split('\n')) {
    if (line.startsWith('diff --git ')) { flush(); inHeader = true; from = null; cur = null }
    else if (inHeader && line.startsWith('rename from ')) from = gitUnquote(line.slice(12).replace(/\t$/s, ''))
    else if (inHeader && line.startsWith('rename to ')) {
      const to = gitUnquote(line.slice(10).replace(/\t$/s, ''))
      const mine = from !== null && to !== null ? want.get(`${from}\0${to}`) : undefined
      if (mine !== undefined) { cur = { lines: new Set(), addedOnly: new Set(), removed: false }; files.set(mine, cur) }
    } else if (line.startsWith('@@')) {
      flush(); inHeader = false
      const m = HUNK.exec(line)
      ln = m ? Number(m[2]) : 0; addedOnly = !!m && m[1] === ',0'
    } else if (inHeader || !cur) continue
    else if (line.startsWith('+')) { cur.lines.add(ln); if (addedOnly) cur.addedOnly.add(ln); else added.push({ ln, text: line.slice(1) }); ln++ }
    else if (line.startsWith('-')) { cur.removed = true; removed.push(line.slice(1)) }
  }
  flush()
  return { files }
}

/** A name as the closing lines print it: invisible and control characters escaped (`\uXXXX`). */
export const shownName = (s) => escapeInvisible(String(s)).replace(/\p{Cc}/gu, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'))

const listed = (items, n = 8) => `${items.slice(0, n).join(', ')}${items.length > n ? `, … and ${items.length - n} more` : ''}`

/** The ℹ line: the files moved in from outside the checked root and compared with their source at
 *  the base, and those judged as new files, with why. */
export function movedInLine({ compared, asNew, held = 0, heldErrors = 0 }) {
  const parts = []
  if (compared.length) parts.push(`${compared.length} file(s) moved into the checked folder from elsewhere in the repository, judged in full against this folder's system and compared with their old path at the base: ${listed(compared.map((m) => `${shownName(m.from)} → ${shownName(m.to)}`))}; ${held} finding(s) the move carried in are held at warn${heldErrors ? ` (${heldErrors} of them an error otherwise)` : ''}, and what the move added or edited is judged as usual`)
  if (asNew.length) parts.push(`${asNew.length} file(s) moved in from outside the checked folder judged as new files: ${listed(asNew.map((m) => `${shownName(m.from)} → ${shownName(m.to)} (${shownName(m.reason)})`))}`)
  return `moved in (#642): ${parts.join('; ')}`
}
