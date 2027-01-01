/**
 * Issue #385 — THE order dna reads the files one pattern matches in, the ONE helper every
 * walk and every list of matched files goes through.
 *
 * A directory listing (`fs.readdirSync`) comes back in whatever order the file system keeps
 * it: APFS, ext4, NTFS and network file systems differ, and so can two clones on one machine.
 * The files a `tokenSources` glob matched used to be read in that order, so when two of them
 * declared one custom property, which value was "the last one declared" (the one recorded)
 * could differ between machines for the same commit — and `dna check` printed its findings in
 * that order too.
 *
 * The order: by the file's project-relative path with forward slashes, compared code unit by
 * code unit (a plain `<`, never `localeCompare`, so the result is the same on every OS and in
 * every locale; for ASCII names that is byte order: `-` and `.` before `/`, upper case before
 * lower case). What it orders is the files of ONE pattern (one `tokenSources` entry, one
 * `includePaths` entry): the entries themselves keep the order the config lists them in, and
 * a file reached by several entries is read once, at its first.
 *
 *   `sortByProjectPath(files, root)`  a list of matched files in that order
 *   `sortedEntries(entries)`          one directory's listing ordered so that a depth-first
 *                                     walk visits the files in exactly that order: a
 *                                     directory `d` sorts as `d/`, since every path under it
 *                                     starts `d/` (so `a-b/x.css` comes before `a/x.css`, and
 *                                     `a.css` before `a/x.css`, as their paths do)
 *   `readdirSorted(dir)`              `fs.readdirSync(dir, { withFileTypes: true })` in that
 *                                     walk order
 * The walks stay lazy (no list of every file is built to sort it), and the cost is one sort
 * of each directory's own entries.
 */
import fs from 'node:fs'
import path from 'node:path'

/** Two strings in code unit order: -1, 0 or 1. */
export const comparePaths = (a, b) => (a < b ? -1 : a > b ? 1 : 0)

/** `file` as a project-relative path with forward slashes (`file` is already relative when
 *  `root` is not given). */
export const projectPath = (file, root) => (root === undefined ? String(file) : path.relative(root, file)).split(path.sep).join('/')

/** `files` (absolute, or relative to `root`'s own base when `root` is not given) in project
 *  path order — a new array; each path's key is computed once. */
export function sortByProjectPath(files, root) {
  return files.map((f) => [projectPath(f, root), f]).sort((x, y) => comparePaths(x[0], y[0])).map((x) => x[1])
}

// a directory sorts as `name/`: what every path under it starts with
const entryKey = (e) => (e.isDirectory() ? `${e.name}/` : e.name)

/** One directory's `Dirent`s ordered so a depth-first walk that enters each directory where it
 *  is met visits files in `sortByProjectPath` order (module comment) — a new array. Only an
 *  entry that `isDirectory()` is walked into as a directory, as every walk here does. */
export function sortedEntries(entries) {
  return entries.map((e) => [entryKey(e), e]).sort((x, y) => comparePaths(x[0], y[0])).map((x) => x[1])
}

/** `fs.readdirSync(dir, { withFileTypes: true })` in walk order (`sortedEntries`). Throws as
 *  `fs.readdirSync` does. */
export const readdirSorted = (dir) => sortedEntries(fs.readdirSync(dir, { withFileTypes: true }))
