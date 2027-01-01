/**
 * Issue #613 (first written for #638 in core/tailwind-version.mjs) — the one guarded way dna reads a
 * file of the project it checks. A repository is not trusted: a committed link to `/dev/zero` grew the
 * process until the system killed it, a FIFO hung it, and a link leading out of the repository was
 * read and linted (its path then appeared in reports). A file is read only when it is
 *   - inside the repository: its real path (links resolved, dna's own count of links,
 *     core/inside-root.mjs) is inside the guard's root, which is the repository holding the
 *     project (the nearest directory at or above the project root with a `.git`), or the project
 *     root when there is none. A link that stays inside keeps working;
 *   - a regular file: opened without blocking (`O_NONBLOCK`, so a FIFO with no writer never waits)
 *     and checked on the open descriptor (`fstat`), so a device, a FIFO or a socket is never read;
 *   - within the size cap (`MAX_SOURCE_BYTES`, the cap on what dna reads from git in one call),
 *     read at most that many bytes, whatever the file claims.
 * A directory is left to the plain read, which fails as it always did (EISDIR), so the messages of a
 * project with no such file do not change.
 *
 * `readProjectText` / `readProjectBytes` throw `UnsafeFileError` (code `EDNAUNSAFE`, `why` the
 * sentence) for such a file, so every caller's existing "could not be read" path names it; `dna
 * check` counts it under its own reason (`unsafe`) and names every one on one ℹ line and in --json
 * (`notReadUnsafe`). `readText` is the quiet form (null for anything not read). The root comes from
 * the command that runs (`withReadGuard`); outside one, a file is still checked for its kind and
 * size but not for where it leads.
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import fs from 'node:fs'
import path from 'node:path'
import { insideRoot } from './inside-root.mjs'
import { withGitFilterCache } from './git.mjs'

/** The most bytes dna reads from one file of the project (64 MiB: as GIT_MAX_BUFFER, core/git.mjs). */
export const MAX_SOURCE_BYTES = 64 * 1024 * 1024
/** The most bytes dna reads from a `package.json` (#638). */
export const MAX_PACKAGE_JSON = 4 * 1024 * 1024

/** A name as a line prints it: control, format, surrogate and line-separator characters as
 *  `\\uXXXX` (as `shownName`, core/moved-in.mjs, without importing it: the readers reach this module). */
export const escapeName = (s) => String(s).replace(/[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/gu, (c) => { const cp = c.codePointAt(0); return cp > 0xffff ? `\\u{${cp.toString(16)}}` : '\\u' + cp.toString(16).padStart(4, '0') })
/** #704 \u2014 text as dna's output streams write it (core/output.mjs): `escapeName`'s characters, but a
 *  line break and a tab kept, and each UTF-16 unit written `\uXXXX` (never `\u{\u2026}`), so JSON text
 *  stays JSON: such a character can only stand inside a JSON string, where `\uXXXX` is the same
 *  character. A terminal never receives an ESC, a BEL, a CR, a C1 control or a bidi mark from dna.
 *  Two format characters pass: ZWNJ (U+200C) and ZWJ (U+200D). They move no cursor and reorder no
 *  text, and Persian, Indic and emoji text needs them to be spelled right — a printed command
 *  (`dna allow font "…"`) must paste back as written (#322 review round 3). */
export const escapeOutput = (s) => String(s).replace(/(?![\u200c\u200d])[\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/gu, (c) => (c === '\n' || c === '\t' ? c : Array.from({ length: c.length }, (_, i) => '\\u' + c.charCodeAt(i).toString(16).padStart(4, '0')).join('')))

export class UnsafeFileError extends Error {
  constructor(file, why) {
    super(why)
    this.name = 'UnsafeFileError'
    this.code = 'EDNAUNSAFE'
    this.file = file
    this.why = why
  }
}

const guards = new AsyncLocalStorage()

/** The directory holding `.git` at or above `root`, else `root` itself. */
export function repoTop(root) {
  const start = path.resolve(root)
  for (let d = start; ; d = path.dirname(d)) {
    try { fs.lstatSync(path.join(d, '.git')); return d } catch { /* not here */ }
    if (path.dirname(d) === d) return start
  }
}

/** Run `fn` with files read for the project at `root` (contained in its repository), collecting
 *  every file not read (`unsafeFilesRead`). A run already inside one keeps it. */
export function withReadGuard(root, fn) {
  if (guards.getStore()) return fn()
  return guards.run({ top: repoTop(root ?? process.cwd()), skipped: new Map(), entries: new Map() }, () => withGitFilterCache(fn)) // #613 review: one filter list per directory per command
}

/** The files the running command did not read: `[{ file, why }]` (absolute path), in the order met. */
export function unsafeFilesRead() {
  const g = guards.getStore()
  return g ? [...g.skipped].map(([file, why]) => ({ file, why, ...(g.entries.has(file) ? { entry: g.entries.get(file) } : {}) })) : []
}

const KIND = (st) => (st.isFIFO() ? 'a FIFO' : st.isCharacterDevice() ? 'a character device' : st.isBlockDevice() ? 'a block device' : st.isSocket() ? 'a socket' : 'not a regular file')

/** Read `p` within the guard; `{ buf }` or `{ why }` (a sentence); throws the system error of a file
 *  that is absent or cannot be opened, and EISDIR for a directory (the plain read's error). */
function guardedRead(p, max, top) {
  const abs = path.resolve(p)
  if (top != null && !insideRoot(top, abs)) {
    let linked = false
    try { linked = fs.lstatSync(abs).isSymbolicLink() } catch (e) { if (e.code === 'ENOENT') throw e }
    const rel = path.relative(top, abs)
    const lexOut = rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel) // a plain `../x` is outside, not "through a link"
    return { why: lexOut ? 'outside the repository — not read' : `${linked ? 'a link' : 'reached through a link'} leading outside the repository — not read` }
  }
  const pre = fs.statSync(abs) // links followed; throws ENOENT/EACCES as the plain read would
  if (!pre.isFile() && !pre.isDirectory()) return { why: `${KIND(pre)}, not a regular file — not read` } // never opened
  const fd = fs.openSync(abs, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0))
  try {
    const st = fs.fstatSync(fd)
    if (st.isDirectory()) return { buf: fs.readFileSync(abs) } // EISDIR, as before
    if (!st.isFile()) return { why: `${KIND(st)}, not a regular file — not read` }
    if (st.size > max) return { why: `${st.size} bytes, over the ${max / (1024 * 1024)} MiB dna reads from one file — not read` }
    const buf = Buffer.alloc(st.size + 1)
    let n = 0
    for (;;) {
      const r = fs.readSync(fd, buf, n, buf.length - n, null)
      if (r === 0) break
      n += r
      if (n > max) return { why: `over the ${max / (1024 * 1024)} MiB dna reads from one file — not read` }
      if (n === buf.length) return { why: 'grew while dna read it — not read' }
    }
    return { buf: buf.subarray(0, n) }
  } finally { try { fs.closeSync(fd) } catch { /* nothing to do */ } }
}

function readGuarded(p, max) {
  const g = guards.getStore()
  const r = guardedRead(p, max, g?.top ?? null)
  if (r.why === undefined) return r.buf
  const abs = path.resolve(p)
  if (g && !g.skipped.has(abs)) g.skipped.set(abs, r.why)
  throw new UnsafeFileError(abs, r.why)
}

/** A project file's text (UTF-8), as `fs.readFileSync(p, 'utf8')` gives it, or throws (see header). */
export function readProjectText(p, max = MAX_SOURCE_BYTES) {
  return readGuarded(p, max).toString('utf8')
}

/** A file's text checked for its kind and size only, not for where it leads: for the files dna
 *  reads that may lawfully lie outside the repository (a hook in a worktree's common git directory
 *  or a global `core.hooksPath`, a configured seed file, a dna install's package.json, a theme
 *  config's imports). Throws as `readProjectText` (and records nothing). */
export function readRegularText(p, max = MAX_SOURCE_BYTES) {
  const r = guardedRead(p, max, null)
  if (r.why === undefined) return r.buf.toString('utf8')
  throw new UnsafeFileError(path.resolve(p), r.why)
}

/** A project file's bytes, as `fs.readFileSync(p)` gives them, or throws (see header). */
export function readProjectBytes(p, max = MAX_SOURCE_BYTES) {
  return Buffer.from(readGuarded(p, max))
}

/** `p`'s text when it is a regular file within `max` bytes whose real path is inside `top` (the
 *  root to contain it in, given here: no guard needed), else null. Never throws. (#638's readText.) */
export function readText(p, max, top) {
  try {
    const r = guardedRead(p, max, top)
    return r.why === undefined ? r.buf.toString('utf8') : null
  } catch { return null }
}

/** `p` parsed as JSON (a leading BOM allowed) when `readText` reads it, else null. Never throws. */
export function readJsonGuarded(p, max, top) {
  const t = readText(p, max, top)
  if (t == null) return null
  try { return JSON.parse(t.replace(/^﻿/, '')) } catch { return null }
}

/** #613 — the text of `<dir>/package.json` through `readText` (contained in the repository holding
 *  `root`), or '' when it is absent or not read: a caller's JSON.parse then fails as for a missing file. */
export function packageJsonText(dir, root = dir) {
  return readText(path.join(dir, 'package.json'), MAX_PACKAGE_JSON, repoTop(root)) ?? ''
}

/** `abs` as a report names it: relative to `root` when it lies under it (as written, links not
 *  resolved), else the absolute path. */
export function projectName(root, abs) {
  const rel = path.relative(path.resolve(root), abs)
  return rel === '' || rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel) ? abs : rel.split(path.sep).join('/')
}

/** The one line `dna check` prints for the files it did not read (`[{ file, why }]`), each name
 *  escaped (`escapeName`), at most 8 named. */
export function unsafeFilesLine(list) {
  const shown = list.slice(0, 8).map(({ file, why, entry }) => `${escapeName(entry ?? file)} (${why.replace(/ — not read$/, '')})`)
  return `${list.length} file(s) or folder(s) not read — dna never reads a FIFO, a device, a file over ${MAX_SOURCE_BYTES / (1024 * 1024)} MiB or a link leading out of the repository: ${shown.join(', ')}${list.length > 8 ? `, … and ${list.length - 8} more (--json lists them all)` : ''}`
}

/** Record `abs` as not read, with `why`, in the running command's list (a no-op outside one). */
export function noteNotRead(abs, why, entry) {
  const g = guards.getStore()
  if (g && !g.skipped.has(abs)) g.skipped.set(abs, why)
  if (g && entry !== undefined) g.entries.set(abs, entry)
}

/** #613 — whether directory `abs` may be walked for the project at `root`: its real path is inside
 *  the repository holding `root`. When not, it is recorded as not read and false is returned (an
 *  include entry or a token-source directory that is a link to `/` would walk the whole disk). */
export function walkableDir(root, abs, top, entry) {
  if (!guards.getStore()) return true // outside a command (a library caller, the corpus runner's screen): as before
  const t = top ?? repoTop(root)
  if (insideRoot(t, abs)) return true
  noteNotRead(path.resolve(abs), `${lexicallyOutside(t, abs) ? 'outside the repository' : 'a directory reached through a link leading outside the repository'} — not read`, entry)
  return false
}
const lexicallyOutside = (top, abs) => { const rel = path.relative(top, path.resolve(abs)); return rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel) }

/** #613 — why Node's module resolution of `names` from directory `dir` must not run, or null. Node
 *  reads (with a blocking read of the whole file) the nearest `package.json` at or above `dir` (the
 *  package scope) and each `node_modules/<name>/package.json` on the way up: a FIFO there hung dna,
 *  a link to `/dev/zero` grew it until the system killed it. Each that exists must be a regular file
 *  (links followed, nothing opened) within `MAX_PACKAGE_JSON`. */
export function resolutionProblem(dir, names = []) {
  const bad = (p) => {
    let st
    try { st = fs.statSync(p) } catch (e) { return e.code === 'ENOENT' || e.code === 'ENOTDIR' ? undefined : `${p} could not be looked at (${e.code ?? e.message})` }
    if (!st.isFile()) return `${p} is ${KIND(st)}`
    if (st.size > MAX_PACKAGE_JSON) return `${p} is over ${MAX_PACKAGE_JSON / (1024 * 1024)} MiB`
    return null
  }
  let scopeFound = false
  for (let d = path.resolve(dir); ; d = path.dirname(d)) {
    if (!scopeFound && path.basename(d) !== 'node_modules') {
      const s = bad(path.join(d, 'package.json'))
      if (s) return s
      if (s === null) scopeFound = true
    }
    for (const n of names) { const s = bad(path.join(d, 'node_modules', n, 'package.json')); if (s) return s }
    if (path.dirname(d) === d) return null
  }
}

/** #613 — whether `abs` (a directory or file, links resolved) lies outside the repository holding `root`. */
export const leadsOutside = (root, abs) => !!guards.getStore() && !insideRoot(repoTop(root), abs) // inside a command only, as walkableDir

/** #613 — what is wrong with `p` as a file dna reads or writes, checked without opening it (links
 *  followed): `null` when it is absent, a directory (each caller names that as before) or a regular
 *  file within `max` bytes; else a phrase — `a FIFO`, `a character device`, …, or `N bytes, over the
 *  64 MiB dna reads from one file`. `max` Infinity: the kind only (a ledger is read in pieces). */
export function fileKindProblem(p, max = MAX_SOURCE_BYTES) {
  let st
  try { st = fs.statSync(p) } catch { return null }
  if (st.isDirectory()) return null
  if (!st.isFile()) return KIND(st)
  if (st.size > max) return `${st.size} bytes, over the ${MAX_SOURCE_BYTES / (1024 * 1024)} MiB dna reads from one file`
  return null
}

/** The fix for a `.dna` or config file `fileKindProblem` refuses. */
export const kindFix = (label, sized = true) => `replace ${label} with a regular file${sized ? ` under ${MAX_SOURCE_BYTES / (1024 * 1024)} MiB` : ''} (or remove it), then run the command again — dna never reads or writes a FIFO, a device or a socket`

/** #613 review — the fix printed under the ℹ line when something lies outside the repository. */
export const OUTSIDE_REPO_FIX = 'copy or vendor the file into the repository, and list it there (dna reads nothing outside the repository it checks)'
