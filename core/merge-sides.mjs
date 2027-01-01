/**
 * #691 — the sides of a merge, for `dna similar`'s merge pass: two branches that each add a status
 * component next to Badge look fine alone; the duplicate exists only once both are merged. The
 * pass compares what each side ADDED since the merge base, so it needs, from git only:
 *
 *   - the heads: an in-progress merge is HEAD and every head merged into it. `MERGE_HEAD` lists them
 *     (several for an octopus merge) while a merge waits for its commit: the `git commit` that
 *     concludes a conflicted merge, or a `git merge --no-commit`. A merge git commits itself runs
 *     pre-merge-commit BEFORE it writes MERGE_HEAD; there, git has put a `GITHEAD_<commit>=<name as
 *     given>` variable in the environment for each head it merges (the labels of its conflict
 *     markers), and a staged run (the hook) reads them. Otherwise, in a diff run whose base is not
 *     HEAD, a HEAD that IS a merge commit (CI checking out a pull request's merge) is its parents.
 *   - the merge base of all the heads (`git merge-base --octopus`, the plain merge base for two);
 *   - the files each head changed since it (`git diff --name-only`, one call per head).
 *
 * A non-merge commit costs no git process at all when the project root holds the `.git` directory
 * (its MERGE_HEAD is read from there), else one (`git rev-parse --git-path MERGE_HEAD`).
 */
import fs from 'node:fs'
import path from 'node:path'
import { gitTry, DIFF_FLAGS } from './git.mjs'

const SHA = /^[0-9a-f]{40,64}$/

/** The heads `MERGE_HEAD` lists, `[]` when there is no merge in progress, or `{ problem }`. */
function mergeHeads(ROOT) {
  let file = path.join(ROOT, '.git', 'MERGE_HEAD')
  let gitDirHere = false
  try { gitDirHere = fs.statSync(path.join(ROOT, '.git')).isDirectory() } catch {}
  if (!gitDirHere) { // a linked worktree (.git is a file), or a project below the top of its repository
    const r = gitTry(['rev-parse', '--git-path', 'MERGE_HEAD'], ROOT)
    if (!r.ok) return { problem: r.message }
    file = path.resolve(ROOT, r.out.replace(/\r?\n$/, ''))
  }
  let text
  try { text = fs.readFileSync(file, 'utf8') } catch (e) {
    if (e.code === 'ENOENT') return []
    return { problem: `MERGE_HEAD could not be read (${e.code ?? e.message})` }
  }
  const heads = text.split('\n').map((l) => l.trim()).filter(Boolean)
  if (!heads.length || !heads.every((h) => SHA.test(h))) return { problem: 'MERGE_HEAD holds something that is not a commit id' }
  return heads
}

/**
 * The sides of the merge this run checks: `null` when it is not one, `{ problem }` when git could
 * not say, else `{ mergeBase, sides: [{ rev, label, files }] }` — `files` the project-relative paths
 * that head added or modified since the merge base (renames read as an addition). The first side
 * is the branch merged INTO (HEAD, or HEAD's first parent).
 */
export function mergeSides(ROOT, { staged = false, base = 'HEAD' } = {}) {
  const file = mergeHeads(ROOT)
  if (file.problem) return file
  // (a hook run only: git sets the variables for its own merge, and its hooks inherit them)
  const env = !file.length && staged ? Object.entries(process.env).flatMap(([k, v]) => { const m = /^GITHEAD_([0-9a-f]{40,64})$/.exec(k); return m ? [{ rev: m[1], label: v || m[1].slice(0, 7) }] : [] }) : []
  const inProgress = file.length ? file.map((rev, i) => ({ rev, label: file.length > 1 ? `MERGE_HEAD ${i + 1}` : 'MERGE_HEAD' })) : env
  let sides
  if (inProgress.length) {
    const head = gitTry(['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'], ROOT)
    if (!head.ok) return { problem: head.message }
    sides = [{ rev: head.out.trim(), label: 'HEAD' }, ...inProgress]
  } else {
    // a staged run checks the index against HEAD: a merge already committed is in its base
    if (staged || base === 'HEAD') return null
    const r = gitTry(['rev-parse', 'HEAD^{commit}', `${base}^{commit}`, 'HEAD^@'], ROOT)
    if (!r.ok) return { problem: r.message }
    const [head, baseRev, ...parents] = r.out.split('\n').map((l) => l.trim()).filter(Boolean)
    if (parents.length < 2 || head === baseRev) return null
    sides = parents.map((rev, i) => ({ rev, label: `HEAD^${i + 1}` }))
  }
  const mb = gitTry(['merge-base', ...(sides.length > 2 ? ['--octopus'] : []), ...sides.map((s) => s.rev)], ROOT)
  if (!mb.ok) return { problem: mb.status === 1 && !mb.stderr ? 'the sides of the merge have no common ancestor' : mb.message }
  const mergeBase = mb.out.trim().split('\n')[0]
  if (!SHA.test(mergeBase)) return { problem: 'git merge-base gave no commit for the sides of the merge' }
  for (const s of sides) {
    // `--relative`: names from the project root, and only the project's files
    const d = gitTry(['diff', ...DIFF_FLAGS, '--name-only', '-z', '--no-renames', '--diff-filter=AM', '--relative', mergeBase, s.rev], ROOT)
    if (!d.ok) return { problem: d.message }
    s.files = d.out.split('\0').filter(Boolean)
  }
  return { mergeBase, sides, inProgress: inProgress.length > 0 }
}

/**
 * #691 review — the texts of files as given commits hold them, in ONE `git cat-file --batch` (input
 * `<rev>:./<path>`, read from the project root, so a package of a monorepo names its own files):
 * `{ texts: Map<"<rev>:<path>", string | null> }` (null: that commit has no such file, or not as a
 * file), or `{ problem }`. A path holding a newline cannot be asked for in a line-based batch: null
 * is never invented for it — it is left out of the map, and the caller treats it as unknown.
 */
export function filesAtRevs(ROOT, wants) {
  const texts = new Map()
  const asked = [...new Map(wants.filter((w) => !/[\n\r]/.test(w.path)).map((w) => [`${w.rev}:${w.path}`, w])).values()]
  if (!asked.length) return { texts }
  const r = gitTry(['cat-file', '--batch'], ROOT, { input: Buffer.from(asked.map((w) => `${w.rev}:./${w.path}`).join('\n') + '\n'), encoding: 'buffer' })
  if (!r.ok) return { problem: r.message }
  const buf = r.out
  let at = 0
  for (const w of asked) {
    const nl = buf.indexOf(10, at)
    if (nl < 0) return { problem: 'git cat-file --batch gave an answer dna could not read' }
    const head = buf.toString('utf8', at, nl)
    const m = /^[0-9a-f]+ (\w+) (\d+)$/.exec(head)
    if (!m) { texts.set(`${w.rev}:${w.path}`, null); at = nl + 1; continue } // `<input> missing` (or ambiguous)
    const end = nl + 1 + Number(m[2])
    if (end > buf.length) return { problem: 'git cat-file --batch gave an answer dna could not read' }
    texts.set(`${w.rev}:${w.path}`, m[1] === 'blob' ? buf.toString('utf8', nl + 1, end) : null)
    at = end + 1
  }
  return { texts }
}
