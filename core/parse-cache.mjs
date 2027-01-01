/**
 * Issue #521 (M2-4, ADR-0006) — parse each file once per run. Several steps of one run read the
 * same file: `dna check` reads it for the coverage pass, the rule pass and the ghost-token pass;
 * `--fix`, `dna similar` and `dna inventory` parse the same JS/TS file again. This is the cache
 * they share, for the length of one run and no longer:
 *
 *   - `cachedRead(reader, file, src, opts)` — what a reader (core/readers.mjs) made of one
 *     file: `{ facts, unread, classStrings, … }`, or the error it threw (a parse error is cached
 *     too, so a broken file is still named the same way every time it is asked for);
 *   - `cachedStylesheet(file, src, parse)` — the postcss Root of a stylesheet (read-only);
 *   - `parsedSourceFile(ts, file, src, scriptKind)` — the TypeScript `SourceFile` of one file.
 *
 * The key. Reader output: (reader id, file, size, SHA-1 of the content, the reader
 * options, the typescript in use; no mtime — a caller that does not know the absolute path would key
 * the same file differently, and the hash already tells an edit within one mtime second). A file edited within the same mtime second has another hash,
 * so it is read again; the options (`classHelpers`, `variantModules`, `fonts`) are part of the
 * key, so two readings with different options never share an entry. The source file: (typescript
 * in use, file, script kind, size, hash), and it is kept within a budget (SOURCE_FILE_BUDGET),
 * oldest first: a dropped source file is parsed again when asked for, never wrong.
 *
 * The lifetime. The cache belongs to a run: `withParseCache(fn)` opens it (the CLI around
 * `dna check`, each core entry point — `runLint`, `runSimilar`, `runInventory`, `runDoctor`,
 * `runStart`, `buildCheckDocument` — which an MCP call is), and a call already inside one keeps
 * it. It lives in an AsyncLocalStorage, never at module level, so two MCP calls in one process
 * share nothing, and outside a run (a test, a library user calling a reader directly) there is
 * no cache and every call reads as it always did. Nothing is written to disk.
 *
 * Consumers never see a shared object they could change (core/bind.mjs writes to the items it is
 * handed), and a `SourceFile` is read-only to everything that holds one (the walks only read it).
 * Reader output is kept one of two ways, chosen by the command that opens the run (#542):
 *   - by default a miss keeps a pristine copy before the caller can change what it was handed, and
 *     every hit hands out a copy of that. `dna check` (3 reads of every file) and `dna doctor` (2)
 *     read each entry again, so the copy is always used;
 *   - `withParseCache(fn, { readsOnce: true })` — `dna start`, which reads each file once — keeps
 *     nothing on a miss, so a single read pays no copy. Should an entry be read again all the same,
 *     the second read runs the reader again (deterministic in the key; the SourceFile is cached,
 *     so this is a walk, not a parse), keeps that result pristine and hands out a copy. Correct
 *     either way; only the cost differs.
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import crypto from 'node:crypto'
import path from 'node:path'
import { activeTypescript } from './ts-capability.mjs'

const runs = new AsyncLocalStorage()

/** Characters of source whose `SourceFile`s one run keeps (an AST is many times its source). */
export const SOURCE_FILE_BUDGET = 32 * 1024 * 1024

function newRun(readsOnce) {
  return { readsOnce, reads: new Map(), sources: new Map(), sheets: new Map(), sourceChars: 0, stats: { readHits: 0, readMisses: 0, sourceHits: 0, sourceParses: 0, sheetHits: 0, sheetParses: 0 } }
}

/** Run `fn` with a parse cache for the run it is. A call already inside one keeps it (and its way
 *  of keeping reader output). `readsOnce`: the command reads each file once, so a miss keeps no
 *  copy (see the header). */
export function withParseCache(fn, { readsOnce = false } = {}) {
  return runs.getStore() ? fn() : runs.run(newRun(readsOnce === true), fn)
}

/** What the cache of the running command did: `{ readHits, readMisses, sourceHits, sourceParses, sheetHits, sheetParses }`,
 *  or null outside a run. For the tests that count parses. */
export function parseCacheStats() {
  const run = runs.getStore()
  return run ? { ...run.stats } : null
}

const hashOf = (src) => crypto.createHash('sha1').update(src).digest('hex')

// one number per typescript module in use (a key must tell two apart)
const tsIds = new WeakMap()
let nextTsId = 1
function tsIdOf(ts) {
  if (!ts || (typeof ts !== 'object' && typeof ts !== 'function')) return 0
  if (!tsIds.has(ts)) tsIds.set(ts, nextTsId++)
  return tsIds.get(ts)
}

const keyed = (_k, v) => (v instanceof Map ? ['Map', [...v]] : v instanceof Set ? ['Set', [...v]] : typeof v === 'function' ? `fn:${v}` : v)
const optionsKey = (opts) => JSON.stringify(opts ?? null, keyed)

const isPlain = (v) => { const p = Object.getPrototypeOf(v); return p === Object.prototype || p === null }

/** A copy of reader output: arrays and plain objects are copied (own keys, symbols included,
 *  with their attributes: a non-enumerable key stays non-enumerable, a getter stays a getter),
 *  an object shared by two places stays shared in the copy, anything else is kept as it is.
 *  Below the top level, the plain data a reader makes (no getters) takes the fast path: a run
 *  copies every fact of every file, so a descriptor per key would cost more than the parse. */
function copyOf(value, seen = new Map(), top = true) {
  if (value === null || typeof value !== 'object') return value
  if (seen.has(value)) return seen.get(value)
  const array = Array.isArray(value)
  if (!array && !isPlain(value)) return value
  if (array && !top) {
    const out = new Array(value.length)
    seen.set(value, out)
    for (let i = 0; i < value.length; i++) out[i] = copyOf(value[i], seen, false)
    return out
  }
  if (!top) {
    const out = Object.create(Object.getPrototypeOf(value))
    seen.set(value, out)
    const names = Object.getOwnPropertyNames(value)
    for (const key of names) {
      const d = Object.getOwnPropertyDescriptor(value, key)
      if (d.enumerable && d.writable && d.configurable && 'value' in d) out[key] = copyOf(d.value, seen, false)
      else { if ('value' in d) d.value = copyOf(d.value, seen, false); Object.defineProperty(out, key, d) }
    }
    for (const key of Object.getOwnPropertySymbols(value)) {
      const d = Object.getOwnPropertyDescriptor(value, key)
      if ('value' in d) d.value = copyOf(d.value, seen, false)
      Object.defineProperty(out, key, d)
    }
    return out
  }
  const out = array ? new Array(value.length) : Object.create(Object.getPrototypeOf(value))
  seen.set(value, out)
  for (const key of Reflect.ownKeys(value)) {
    if (array && key === 'length') continue
    const d = Object.getOwnPropertyDescriptor(value, key)
    if ('value' in d) d.value = copyOf(d.value, seen, false)
    Object.defineProperty(out, key, d)
  }
  return out
}

/**
 * `reader.read(file, src, opts)`, once per distinct (file, content, options) in the run.
 */
export function cachedRead(reader, file, src, opts) {
  const run = runs.getStore()
  if (!run) return reader.read(file, src, opts)
  const key = [reader.id, file, src.length, hashOf(src), optionsKey(opts), tsIdOf(activeTypescript().ts)].join('\0')
  const kept = run.reads.get(key)
  if (kept) {
    run.stats.readHits++
    if (kept.error) throw kept.error
    if (kept.unkept) {
      // A `readsOnce` run, read a second time. The first caller was handed the original and may
      // have changed it, so nothing of it is pristine: read again, keep that as the pristine one
      // and hand out a copy of it.
      let value
      try { value = reader.read(file, src, opts) } catch (error) { run.reads.set(key, { error }); throw error }
      run.reads.set(key, { value })
      return copyOf(value)
    }
    return copyOf(kept.value)
  }
  run.stats.readMisses++
  let value
  try { value = reader.read(file, src, opts) } catch (error) { run.reads.set(key, { error }); throw error }
  // a readsOnce run keeps nothing (the caller owns `value`; a single read pays no copy); any other
  // keeps a pristine copy before the caller can change what it was handed
  run.reads.set(key, run.readsOnce ? { unkept: true } : { value: copyOf(value) })
  return value
}

/**
 * `ts.createSourceFile(file, src, Latest, true, scriptKind)`, once per distinct (typescript, file,
 * script kind, content) in the run (within SOURCE_FILE_BUDGET). The caller reads the result and
 * never changes it.
 */
export function parsedSourceFile(ts, file, src, scriptKind) {
  const run = runs.getStore()
  const make = () => ts.createSourceFile(file, src, ts.ScriptTarget.Latest, true, scriptKind)
  if (!run) return make()
  const key = [tsIdOf(ts), file, scriptKind, src.length, hashOf(src)].join('\0')
  const kept = run.sources.get(key)
  if (kept) { run.stats.sourceHits++; return kept.sf }
  run.stats.sourceParses++
  const sf = make()
  run.sources.set(key, { sf, chars: src.length })
  run.sourceChars += src.length
  for (const [oldKey, old] of run.sources) { // oldest first, never the one just made
    if (run.sourceChars <= SOURCE_FILE_BUDGET || oldKey === key) break
    run.sources.delete(oldKey); run.sourceChars -= old.chars
  }
  return sf
}

/**
 * `parse(src)` for a stylesheet, once per distinct (syntax, content) in the run: the syntax is the
 * file extension's (`.scss`, `.less`, else CSS), so two files with the same text and the same
 * syntax share a Root. A syntax error is cached and thrown again. The Root is shared and
 * READ-ONLY: every caller walks it and none writes to it (core/style-syntax.mjs's callers).
 * With DNA_PARSE_CACHE_GUARD=1 (the tests) each Root's text is kept when it is made, and
 * `changedStylesheets()` lists the ones whose text is no longer that: a caller that wrote to one.
 */
export function cachedStylesheet(file, src, parse) {
  const run = runs.getStore()
  if (!run) return parse()
  const key = [path.extname(String(file)).toLowerCase(), src.length, hashOf(src)].join('\0')
  const kept = run.sheets.get(key)
  if (kept) {
    run.stats.sheetHits++
    if (kept.error) throw kept.error
    return kept.root
  }
  run.stats.sheetParses++
  let root
  try { root = parse() } catch (error) { run.sheets.set(key, { error }); throw error }
  run.sheets.set(key, { root, text: process.env.DNA_PARSE_CACHE_GUARD === '1' ? root.toString() : null })
  return root
}

/** The files (as first parsed) of the stylesheet Roots of this run that something wrote to. Only
 *  meaningful with DNA_PARSE_CACHE_GUARD=1; empty otherwise. */
export function changedStylesheets() {
  const run = runs.getStore()
  return run ? [...run.sheets.values()].filter((e) => e.root && e.text != null && e.root.toString() !== e.text).length : 0
}
