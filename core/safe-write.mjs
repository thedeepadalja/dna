/**
 * Issue #653 — the one guarded way dna WRITES a file. A repository is not trusted: its own
 * `ds-lint.config.json` could set `"ledger": { "allowOutside": true }` and point `logFile` at
 * `~/.zshrc`, and `dna check` then appended lines holding file names the repository chose (a file
 * named `app/$(touch PWNED).css` ran its command when a shell read the rc file). So:
 *
 *   - a write target's real path (links resolved by dna's own count, core/inside-root.mjs) must be
 *     inside the repository holding the project (`repoTop`, as for reads, core/safe-read.mjs) —
 *     whatever a repository file (the config, `.dna/`, a link) says;
 *   - #685: and inside it, no name on the way is a link and nothing is in `.git`
 *     (`projectWriteProblem`, below): a link that stays inside led the log into the git hook;
 *   - the one way out is the user's own: `--ledger-dir=<absolute directory>` or `DNA_LEDGER_DIR`
 *     (`setUserLedgerDir`, `userLedgerDir`), where dna writes only its three ledger files
 *     (`log.jsonl`, `decisions.jsonl`, `state.json`), at exactly the directory named: neither the
 *     directory nor a ledger file in it may be a link (an ancestor may: `/tmp` on macOS is one);
 *   - a path the user typed (`--config=<path>`) that is outside the repository as written is the
 *     user's, and is written as before (`userPath`);
 *   - the target is a regular file or does not exist yet (never a FIFO, a device or a socket), and
 *     is opened at its real path with `O_NOFOLLOW` (`openForWrite`), so the final name is never
 *     followed as a link at the moment of the write, and checked on the open descriptor.
 *
 * A refused write throws `UnsafeWriteError` (code `EDNAUNSAFEWRITE`); its message names the path
 * (escaped: `escapeName`) and why, and every caller's existing "could not be written" path names it.
 */
import fs from 'node:fs'
import path from 'node:path'
import { walkLinks, insideRoot, MAX_LINK_HOPS } from './inside-root.mjs'
import { repoTop, escapeName } from './safe-read.mjs'

const NOFOLLOW = fs.constants.O_NOFOLLOW ?? 0 // (absent on Windows: the walk below resolves links there too)
const NONBLOCK = fs.constants.O_NONBLOCK ?? 0

/** The files dna writes in a user-named ledger directory, and nothing else. */
export const USER_LEDGER_FILES = ['log.jsonl', 'decisions.jsonl', 'state.json']
/** How the user-side ledger is named in messages and help. */
export const USER_LEDGER_FLAG = '--ledger-dir'
export const USER_LEDGER_ENV = 'DNA_LEDGER_DIR'
/** The fix printed when a ledger path in a repository file leads outside the project. */
export const USER_LEDGER_FIX = `to keep the ledger outside the project, pass ${USER_LEDGER_FLAG}=<absolute directory> or set ${USER_LEDGER_ENV} — a repository file cannot send dna's writes outside the repository`

export class UnsafeWriteError extends Error {
  constructor(file, why) {
    super(`${escapeName(file)} ${why}`)
    this.name = 'UnsafeWriteError'
    this.code = 'EDNAUNSAFEWRITE'
    this.file = file
    this.why = why
  }
}

let flagDir // the CLI flag (process-wide); undefined: not given

/** The CLI's `--ledger-dir=<dir>` (set once by bin/dna.mjs). It outranks `DNA_LEDGER_DIR`. */
export function setUserLedgerDir(dir) { flagDir = dir }

/** `{ dir, from }` for the user-side ledger directory (`from` is the flag or the env variable as
 *  written), or null when neither is given (an empty env variable counts as not given). */
export function userLedgerDir() {
  if (typeof flagDir === 'string') return { dir: flagDir, from: USER_LEDGER_FLAG }
  const env = process.env[USER_LEDGER_ENV]
  return typeof env === 'string' && env !== '' ? { dir: env, from: USER_LEDGER_ENV } : null
}

const KIND = (st) => (st.isFIFO() ? 'a FIFO' : st.isCharacterDevice() ? 'a character device' : st.isBlockDevice() ? 'a block device' : st.isSocket() ? 'a socket' : st.isDirectory() ? 'a directory' : st.isFile() ? 'a file' : 'not a regular file')
const lstatOrNull = (p) => { try { return fs.lstatSync(p) } catch { return null } }

/** Why the user-side ledger directory cannot be used (a sentence, escaped), or null. Asked when the
 *  config is loaded, before anything is written. */
export function userLedgerProblem(u = userLedgerDir()) {
  if (!u) return null
  const shown = `${u.from} ${escapeName(u.dir)}`
  if (!path.isAbsolute(u.dir)) return `${shown} is not an absolute path`
  const st = lstatOrNull(u.dir)
  if (st?.isSymbolicLink()) return `${shown} is a link — name the directory itself: dna writes the ledger only at the path you named, never through a link`
  if (st && !st.isDirectory()) return `${shown} is ${KIND(st)}, not a directory`
  for (const name of USER_LEDGER_FILES) {
    const f = lstatOrNull(path.join(u.dir, name))
    if (f?.isSymbolicLink()) return `${shown}: ${name} there is a link — dna writes the ledger only at the path you named, never through a link; remove the link`
    if (f && !f.isFile()) return `${shown}: ${name} there is ${KIND(f)}, not a regular file — dna never writes a FIFO, a device or a socket`
  }
  return null
}

/** True when `abs` (as written) is one of the ledger files in the user-named directory. */
function inUserLedger(abs) {
  const u = userLedgerDir()
  if (!u || !path.isAbsolute(u.dir)) return false
  return path.dirname(abs) === path.resolve(u.dir) && USER_LEDGER_FILES.includes(path.basename(abs))
}

const lexicallyOutside = (top, abs) => { const rel = path.relative(top, abs); return rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel) }

/** #685 — the git directory a repository's `.git` FILE names (`gitdir: <path>`: a linked worktree, a
 *  submodule, `git init --separate-git-dir`), resolved against `top`; null when `.git` is no file. */
function gitFileDir(top) {
  const p = path.join(top, '.git')
  try {
    if (!fs.lstatSync(p).isFile()) return null
    const fd = fs.openSync(p, fs.constants.O_RDONLY | NOFOLLOW | NONBLOCK)
    try {
      const buf = Buffer.alloc(4096)
      const n = fs.readSync(fd, buf, 0, buf.length, 0)
      const m = /^gitdir:[ \t]*(.+?)[ \t]*\r?$/m.exec(buf.subarray(0, n).toString('utf8'))
      return m ? path.resolve(top, m[1]) : null
    } finally { fs.closeSync(fd) }
  } catch { return null }
}
const sameFile = (a, b) => !!(a && b) && a.ino === b.ino && a.dev === b.dev
export const IN_GIT_DIR = 'is inside the git directory (.git) — dna writes nothing there but the hooks `dna hook install` manages; not written'
export const THROUGH_LINK = 'dna writes nothing through a link inside the repository (a committed link could point a write at a source file, a script or .git); not written'

/** Issue #685 — the ONE rule for every file dna writes into a repository (the ledger, the identity,
 *  the agent files, `.mcp.json`, `.gitignore`, a config edit, a fix, a manifest): why `abs` (absolute,
 *  as written, inside `top` as written) must not be written, as `UnsafeWriteError`'s `why`, or null.
 *  A repository is not trusted, and "inside the repository" was not enough: a committed
 *  `.dna/log.jsonl -> ../.git/hooks/pre-commit` had every check append lines holding file names the
 *  repository chose into the executable hook (a file named `$(touch PWNED).tsx` ran its command at
 *  the next commit). So, below `top`:
 *   - no name on the way is a link (each one `lstat`ed, the final name included; a name that does not
 *     exist yet is created as written, and the write opens it with `O_NOFOLLOW`);
 *   - nothing is in the git directory: a name `.git` in any case (a case-insensitive disk), a
 *     directory that IS `top/.git` by its inode (any other spelling the disk folds to it), or the
 *     directory a `.git` file names when that is inside the repository.
 *  The hook files `dna hook install` writes are judged by the installer (core/hook.mjs), not here. */
export function projectWriteProblem(top, abs) {
  const rel = path.relative(top, abs)
  if (rel === '' || lexicallyOutside(top, abs)) return null
  const names = rel.split(path.sep)
  if (names.some((n) => n.toLowerCase() === '.git')) return IN_GIT_DIR
  const gitSt = lstatOrNull(path.join(top, '.git'))
  const gitDir = gitFileDir(top)
  const gitDirSt = gitDir ? lstatOrNull(gitDir) : null
  let cur = top
  for (let i = 0; i < names.length; i++) {
    cur = path.join(cur, names[i])
    const st = lstatOrNull(cur)
    if (!st) break // not there yet: made as written
    if (st.isSymbolicLink()) {
      let to = ''
      try { to = fs.readlinkSync(cur) } catch { /* named without its target */ }
      return i === names.length - 1
        ? `is a link${to ? ` (to ${escapeName(to)})` : ''} — ${THROUGH_LINK}`
        : `is reached through a link: ${escapeName(path.relative(top, cur))}${to ? ` (to ${escapeName(to)})` : ''} — ${THROUGH_LINK}`
    }
    if (sameFile(st, gitSt) || sameFile(st, gitDirSt)) return IN_GIT_DIR
  }
  return null
}

/** The path dna opens to write `file` (absolute, or relative to `root`), or throws
 *  `UnsafeWriteError`. `root` the project root (its repository, `repoTop`, is the floor); `null`
 *  checks the kind and resolves links only (the git hook: a linked worktree's hooks directory lies
 *  outside it lawfully, and the hook installer judges where it writes itself, core/hook.mjs).
 *  `userPath`: the path came from the user's command line — outside the repository as written, it
 *  is the user's choice and is not contained. A directory standing where the file should be is left
 *  to the write, which fails with the system's own error (EISDIR), named by the caller. */
export function writeTarget(root, file, { userPath = false } = {}) {
  const abs = path.resolve(root ?? '.', file)
  if (root != null && inUserLedger(abs)) {
    // the user's own directory: exactly the path named, the final name never a link
    const st = lstatOrNull(abs)
    if (st?.isSymbolicLink()) throw new UnsafeWriteError(abs, 'is a link — dna writes the ledger you named only at that path, never through a link; not written')
    if (st && !st.isFile()) throw new UnsafeWriteError(abs, `is ${KIND(st)}, not a regular file — not written`)
    return abs
  }
  const w = walkLinks(abs)
  if (w.loop) throw new UnsafeWriteError(abs, `is a chain of more than ${MAX_LINK_HOPS} links, or a loop — not written`)
  const target = w.path
  if (root != null) {
    const top = repoTop(root)
    const out = lexicallyOutside(top, abs)
    if (!(userPath && out) && !insideRoot(top, target)) {
      throw new UnsafeWriteError(abs, out
        ? 'is outside the repository — dna writes nothing outside the repository it checks; not written'
        : `leads through a link to ${escapeName(target)}, outside the repository — dna writes nothing outside the repository it checks; not written`)
    }
    // #685 — inside the repository: never through a link, never into .git
    const problem = out ? null : projectWriteProblem(top, abs)
    if (problem) throw new UnsafeWriteError(abs, problem)
  }
  const st = lstatOrNull(target)
  if (st && !st.isFile() && !st.isDirectory()) throw new UnsafeWriteError(abs, `is ${KIND(st)}, not a regular file — not written`)
  // the path as given when its final name is no link (the folders above it were judged just now, and
  // the system's messages keep naming it as before), else the real file the link leads to
  return lstatOrNull(abs)?.isSymbolicLink() ? target : abs
}

/** A descriptor open for writing on `target` (a real path, `writeTarget`'s answer): created when
 *  absent, never through a link at the final name (`O_NOFOLLOW`), never blocking on a FIFO
 *  (`O_NONBLOCK`), and only a regular file (checked on the descriptor). `append`: at the end;
 *  otherwise emptied first (after the check, so nothing else is ever truncated). */
export function openForWrite(target, { append = false, mode = 0o666 } = {}) {
  const fd = fs.openSync(target, fs.constants.O_WRONLY | fs.constants.O_CREAT | NOFOLLOW | NONBLOCK | (append ? fs.constants.O_APPEND : 0), mode)
  try {
    const st = fs.fstatSync(fd)
    if (!st.isFile()) throw new UnsafeWriteError(target, `is ${KIND(st)}, not a regular file — not written`)
    if (!append) fs.ftruncateSync(fd, 0)
    return fd
  } catch (e) { try { fs.closeSync(fd) } catch { /* the error above is the one to report */ } throw e }
}

/** Write all of `bytes` to `fd` (a write may take part of it). */
export function writeAll(fd, bytes) {
  for (let off = 0; off < bytes.length;) {
    const n = fs.writeSync(fd, bytes, off, bytes.length - off)
    if (!(n > 0)) throw Object.assign(new Error(`the system took none of a ${bytes.length - off}-byte write`), { code: 'EIO' })
    off += n
  }
}

/** `fs.writeFileSync(file, text)` (in place: an existing file keeps its mode and its hard links),
 *  through `writeTarget` and `openForWrite`. Returns the real path written. */
export function writeFileSafe(root, file, text, opts = {}) {
  const target = writeTarget(root, file, opts)
  const fd = openForWrite(target, { mode: opts.mode ?? 0o666 })
  try {
    writeAll(fd, Buffer.from(text, 'utf8'))
    if (opts.chmod !== undefined) fs.fchmodSync(fd, opts.chmod) // on the file written, never a path looked up again
  } finally { fs.closeSync(fd) }
  return target
}

/** `fs.mkdirSync(dirname, { recursive: true })` for a file about to be written, once its target is
 *  known to be allowed (`writeTarget`): no directory is made on the way to a refused place. Returns
 *  the real path of the file. */
export function makeDirFor(root, file, opts = {}) {
  const target = writeTarget(root, file, opts)
  fs.mkdirSync(path.dirname(target), { recursive: true })
  return target
}

/** A refused or failed write as one line: the refusal's own sentence (no code before it), or the
 *  system error's code and first line. */
export const writeFailureText = (e) => (e?.code === 'EDNAUNSAFEWRITE' ? e.message : `${e?.code ?? e?.message ?? e}`)
