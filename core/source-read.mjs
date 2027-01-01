/**
 * Issue #618 (ADR-0006 "Declared in this change") — how the system sources read the project's
 * files, in one place, so a model can be built as the BASE of a change declared it: the same
 * sources, the same parsers, the same model, with the changed declaration files read from git.
 *
 *   - `readSourceText(abs)`   a file's text (what `fs.readFileSync(abs, 'utf8')` gives, read through the
 *                             guard of core/safe-read.mjs, #613);
 *   - `sourceFileList(kind, list)`  the files a source reads (`'tokens'`: the token sources,
 *                             absolute; `'scan'`: the files in scope, root-relative);
 *   - `preloadedSource(id)`   a system source's result given in advance (the Tailwind config,
 *                             which runs code: dna never runs a base version of it).
 *
 * Outside `withSourceOverlay` each is the plain read it replaces, so every command, the old engine
 * and an audit read exactly as before. Inside it (core/declared-in-change.mjs builds the base model
 * there) the overlay answers: a changed file is its base blob's text, a file the change added does
 * not exist, a file the change deleted is listed again. The overlay lives in an AsyncLocalStorage,
 * never at module level, so nothing outside that one call sees it.
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import { readProjectText } from './safe-read.mjs'

const overlays = new AsyncLocalStorage()

/** Run `fn` with `overlay` (`{ read(abs), files(kind, list), preloaded: Map<id, result> }`). */
export function withSourceOverlay(overlay, fn) {
  return overlays.run(overlay, fn)
}

/** A source file's text: the overlay's answer inside one, else the file on disk. */
export function readSourceText(abs) {
  const o = overlays.getStore()
  return o ? o.read(abs) : readProjectText(abs) // #613: a regular file inside the repository, within the cap
}

/** The files a source reads (`kind` `'tokens'` or `'scan'`): the overlay's list inside one. */
export function sourceFileList(kind, list) {
  const o = overlays.getStore()
  return o ? o.files(kind, list) : list
}

/** A source result given in advance (`undefined`: none, load the source as usual). */
export function preloadedSource(id) {
  const o = overlays.getStore()
  return o?.preloaded?.has(id) ? o.preloaded.get(id) : undefined
}
