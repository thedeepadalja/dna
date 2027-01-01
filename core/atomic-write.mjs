/**
 * Issue #400 — write a file so that a reader (or a crash) sees the old file or the new one,
 * never half of the new one.
 *
 * `fs.writeFileSync(file, text)` truncates `file` and then fills it: a kill, a full disk or
 * a power cut in between leaves a truncated file, and a second `dna` run reading it at that
 * moment sees the same. Here the text goes to a temporary file in the SAME directory (a
 * rename is atomic only within one file system, so a `ledgerDir` on another device is safe),
 * is flushed to disk, and is renamed over `file`. On any failure the temporary file is
 * removed and `file` is exactly as it was.
 *
 * What is NOT replaced (written in place through the existing file, as before #400):
 *  - a symbolic link, and a file with more than one hard link: a person put it there, and a
 *    rename would swap the link for a regular file (the same line #348/#387 draw for the git
 *    hook). The write goes through the link to its target, and is not atomic.
 *  - anything that is not a regular file (a directory stands where the file should be): the
 *    write fails with the system's own error (EISDIR), which the caller names.
 *  - a file this process may not write (mode 444 or 000, a read-only attribute): a rename
 *    would replace it without a word, the new file copying the mode. The write is attempted
 *    in place and fails with the system's own error, which the caller names — as before #400.
 *  - a directory this process may not create files in (a read-only `.dna/`) holding a file it
 *    may write: the temporary file cannot be made (EACCES/EPERM/EROFS), so the file is written
 *    in place as before #400 — the same success, or the same error. ENOSPC is NOT such a case:
 *    a full disk is an error to name (the atomic write needs room for a second copy of the
 *    file; the old one is left intact).
 * A temporary file is left behind only when the process is killed between creating it and
 * renaming it (`.<name>.<pid>.<random>.tmp`); the file it was meant to replace is intact. After
 * a successful rename, leftovers of that exact name whose process is no longer running are
 * removed (nothing else is touched).
 *
 * Windows: a rename over an existing file fails with EPERM/EACCES/EBUSY while another
 * process (a virus scanner, an editor, a second `dna` run) has the target open. It is
 * retried a few times, 20 ms apart growing, before the error is thrown (and named by the
 * caller). Tests that need a real rename race skip on Windows.
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { writeTarget, openForWrite, writeAll } from './safe-write.mjs'

const RENAME_RETRIES = 5
const RETRYABLE = new Set(['EPERM', 'EACCES', 'EBUSY'])
const NO_TEMP_HERE = new Set(['EACCES', 'EPERM', 'EROFS'])
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
const escapeRe = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Removes `.<base>.<pid>.<8 hex>.tmp` files in `dir` left by a process that is no longer
 *  running (`process.kill(pid, 0)` says ESRCH). A running process's file (EPERM means it is
 *  running, as another user's) and every other name is left alone. Never throws. */
function sweepLeftovers(dir, base) {
  try {
    const re = new RegExp(`^\\.${escapeRe(base)}\\.(\\d+)\\.[0-9a-f]{8}\\.tmp$`)
    for (const name of fs.readdirSync(dir)) {
      const m = re.exec(name)
      if (!m || Number(m[1]) === process.pid) continue
      try { process.kill(Number(m[1]), 0); continue } catch (e) { if (e.code !== 'ESRCH') continue }
      try { fs.unlinkSync(path.join(dir, name)) } catch { /* gone already, or not ours to remove */ }
    }
  } catch { /* a directory that cannot be listed has nothing to sweep */ }
}

/** Writes `text` to `file`; returns `{ atomic }` (false when `file` was written in place, see
 *  above). Throws the system's error, with nothing left behind.
 *  #653 — `opts.root` (the project root): the real path must be inside its repository, or the
 *  user's ledger directory (core/safe-write.mjs `writeTarget`; `opts.userPath` as there); without
 *  it the links are resolved and the kind checked only. A link is written in place at the real
 *  path it leads to, opened there with `O_NOFOLLOW` — never followed by the system at the write. */
export function writeFileAtomic(given, text, opts = {}) {
  const linked = (() => { try { return fs.lstatSync(given).isSymbolicLink() } catch { return false } })()
  const file = writeTarget(opts.root ?? null, given, opts)
  let st = null
  try { st = fs.lstatSync(file) } catch (e) { if (e.code !== 'ENOENT') throw e }
  const inPlace = () => {
    if (st && st.isDirectory()) { fs.writeFileSync(file, text); return { atomic: false } } // EISDIR, the system's own error, as before
    const fd = openForWrite(file)
    try { writeAll(fd, Buffer.from(text, 'utf8')) } finally { fs.closeSync(fd) }
    return { atomic: false }
  }
  if (linked || (st && (!st.isFile() || st.nlink > 1))) return inPlace() // a link or a non-file: never replaced (see above)
  if (st) { try { fs.accessSync(file, fs.constants.W_OK) } catch { return inPlace() } } // not writable: the system's own error, named by the caller
  const bytes = Buffer.from(text, 'utf8')
  const dir = path.dirname(file)
  const base = path.basename(file)
  const tmp = path.join(dir, `.${base}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`)
  let fd = null
  try { fd = fs.openSync(tmp, 'wx', 0o666) } catch (e) {
    if (NO_TEMP_HERE.has(e.code)) return inPlace() // a directory no file can be made in: today's success or today's error
    throw e
  }
  try {
    if (st) { try { fs.fchmodSync(fd, st.mode & 0o7777) } catch { /* the old file's mode is kept where the system allows it */ } }
    for (let off = 0; off < bytes.length;) off += fs.writeSync(fd, bytes, off, bytes.length - off) // (a write may take part of it)
    try { fs.fsyncSync(fd) } catch (e) { if (e.code !== 'EINVAL' && e.code !== 'ENOTSUP') throw e } // a file system that cannot flush: not a failure of the write
    fs.closeSync(fd)
    fd = null
    for (let attempt = 0; ; attempt++) {
      try { fs.renameSync(tmp, file); break } catch (e) {
        if (process.platform === 'win32' && RETRYABLE.has(e.code) && attempt < RENAME_RETRIES) { pause(20 * (attempt + 1)); continue }
        throw e
      }
    }
  } catch (e) {
    if (fd !== null) { try { fs.closeSync(fd) } catch { /* the original error is the one to report */ } }
    try { fs.unlinkSync(tmp) } catch { /* never created, or already gone */ }
    throw e
  }
  sweepLeftovers(dir, base)
  return { atomic: true }
}
