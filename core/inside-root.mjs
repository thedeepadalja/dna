/**
 * Issue #498 — one answer to "does this path stay inside the project?", for every place dna
 * writes to a path a config file supplied (`manifestDir`, a screen name, a ledger path).
 *
 * Built on `path.relative`, not on string prefixes, so it is right for `..` segments,
 * absolute paths, `a/../../b`, a sibling that merely starts with the root's name
 * (`/proj-x` is not inside `/proj`) and Windows forms (`\` separators, another drive, whose
 * relative path comes back absolute). Links in the part of the path that exists are resolved
 * (see `canonicalPath`).
 */
import fsMod from 'node:fs'
import path from 'node:path'

/** The most links dna follows in one path (#503, #523): what macOS (and so git there) follows.
 *  Linux allows 40; dna applies its own count, so every system refuses the same chains. */
export const MAX_LINK_HOPS = 32
const NAME_SEPARATOR = process.platform === 'win32' ? /[\\/]/ : /\//

/** Issue #523 — `p` read one name at a time, the way the system opens it, with dna's own count of
 *  links (`MAX_LINK_HOPS`) instead of the system's. Result `{ path, loop, dangling, at }`:
 *   - `path`: `p` with every link of its longest EXISTING part replaced by where it leads (a `..`
 *     in a link's target is taken from the real directory reached); the part that does not exist
 *     is appended as written;
 *   - `loop`: more than `MAX_LINK_HOPS` links (a loop included); `at` is the link dna stopped at,
 *     and `path` is that link, not a place anything can be written;
 *   - `dangling`: a link in `p` leads to a place that does not exist; `at` is that link, `path`
 *     where a write through it would land. (A name that simply does not exist yet is not that.) */
export function walkLinks(p, fs = fsMod) {
  const abs = path.resolve(p)
  let cur = path.parse(abs).root
  const todo = abs.slice(cur.length).split(NAME_SEPARATOR).filter(Boolean).map((name) => ({ name, viaLink: null }))
  let hops = 0
  while (todo.length) {
    const { name, viaLink } = todo.shift()
    if (name === '.') continue
    if (name === '..') { cur = path.dirname(cur); continue }
    const next = path.join(cur, name)
    let st
    try { st = fs.lstatSync(next) } catch (e) {
      const rest = path.join(next, ...todo.map((t) => t.name))
      // ENOENT right after a link was followed: the link leads nowhere
      if (e.code === 'ENOENT' && viaLink) return { path: rest, loop: false, dangling: true, at: viaLink }
      return { path: rest, loop: false, dangling: false, at: null }
    }
    if (st.isSymbolicLink()) {
      if (++hops > MAX_LINK_HOPS) return { path: next, loop: true, dangling: false, at: next }
      let target
      try { target = fs.readlinkSync(next) } catch { return { path: path.join(next, ...todo.map((t) => t.name)), loop: false, dangling: false, at: null } }
      const absolute = path.isAbsolute(target)
      if (absolute) cur = path.parse(target).root
      todo.unshift(...target.slice(absolute ? cur.length : 0).split(NAME_SEPARATOR).filter(Boolean).map((n) => ({ name: n, viaLink: viaLink ?? next })))
      continue
    }
    cur = next
  }
  return { path: cur, loop: false, dangling: false, at: null }
}

/** `p` as an absolute path with the symbolic links of its longest EXISTING part resolved (the part
 *  that does not exist yet is appended as written). A project reached through `/var` that is really
 *  `/private/var` (macOS temp directories, any linked checkout) must agree with itself whichever way
 *  a config spells an absolute path into it; and a linked directory inside the project that leads
 *  out of it is outside. Links are counted by `walkLinks` (a chain over the cap ends at the link). */
export function canonicalPath(p) {
  return walkLinks(p).path
}

/** True when `p` (absolute, or relative to `root`) is `root` itself or somewhere below it. */
export function insideRoot(root, p) {
  if (walkLinks(path.resolve(root, p)).loop) return false // a chain over the cap leads nowhere dna may write
  const rel = path.relative(canonicalPath(root), canonicalPath(path.resolve(root, p)))
  if (rel === '') return true
  if (path.isAbsolute(rel)) return false // another drive (Windows)
  return rel !== '..' && !rel.startsWith('..' + path.sep)
}

/** `p` (absolute, or relative to `root`) as a message names it: the path as written, and, when a
 *  link in it leads somewhere else, the real location too — `/proj/lnk/m, a link to /elsewhere/m`.
 *  Without that a link leading out of the project reads as a path inside it. The project root
 *  itself being reached through a link (`/var` → `/private/var`) is not a difference. */
export function locationText(root, p) {
  const written = path.resolve(root, p)
  const lex = path.relative(path.resolve(root), written)
  const expected = lex === '..' || lex.startsWith('..' + path.sep) || path.isAbsolute(lex) ? written : path.join(canonicalPath(root), lex)
  const real = canonicalPath(written)
  return real === expected || (expected === written && real === written) ? written : `${written}, a link to ${real}`
}

/** Issue #523 — a sentence saying why dna must not read or write `p` (a path of the project), or
 *  `null` when it may. Named, never a raw system error: a chain of more than `MAX_LINK_HOPS` links
 *  or a loop, a dangling link, and a link (or a linked directory in the path) leading outside the
 *  project. `label` is how the message names the path (`.dna`, `.dna/identity.yaml`). */
export function linkProblem(root, p, givenLabel) {
  const written = path.resolve(root, p)
  const w = walkLinks(written)
  const label = shown(givenLabel) // #653: a config's path, as a line prints it
  if (w.loop) return `${label} is a chain of more than ${MAX_LINK_HOPS} links, or a loop (dna stopped at ${shown(w.at)})`
  if (w.dangling) return `${label} is a dangling link (${shown(w.at)} leads to ${shown(w.path)}, which does not exist)`
  if (insideRoot(root, written)) return null
  let linked = false
  try { linked = fsMod.lstatSync(written).isSymbolicLink() } catch { /* not there */ }
  return `${label} ${linked ? 'is a link' : 'is reached through a link'} to ${shown(w.path)}, outside the project`
}

/** #653 — a path as a line prints it: control, format, surrogate and line-separator characters as
 *  `\\uXXXX` (core/safe-read.mjs `escapeName`, repeated here: that module imports this one). */
const shown = (s) => String(s).replace(/[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/gu, (c) => { const cp = c.codePointAt(0); return cp > 0xffff ? `\\u{${cp.toString(16)}}` : '\\u' + cp.toString(16).padStart(4, '0') })
