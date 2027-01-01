/**
 * Issue #260 — import an ESM-syntax `.js` theme config that this Node resolves as
 * CommonJS, WITHOUT writing a file.
 *
 * `importConfig` (core/source-tailwind-config.mjs) used to get past that case by copying the config to a
 * `.mjs` file beside it, importing the copy and removing it: a write outside `.dna/`, an
 * EACCES in a read-only project, a stray file if the process died mid-import, an event for
 * every file watcher. Nothing here touches the disk except to READ the config.
 *
 * How. The config's text is evaluated as an ES module from a `data:` URL. A `data:` module
 * has no location, so the three things in a module that depend on its location are
 * rewritten first, at positions a real lexer reports (`es-module-lexer` — never a regex
 * over source text, which cannot tell an `import` in a string, a comment, a template or a
 * regex literal from a real one):
 *
 *   1. Every static `import … from '<spec>'` / `export … from '<spec>'`. `<spec>` is
 *      imported FIRST, by Node's own ESM loader, with the config's real path as the
 *      importing file (`importerFor` below). Resolution is therefore exactly Node's: the
 *      relative path, `node_modules` lookup, a package's `exports` under the `import`
 *      condition, and the "Cannot find package … imported from <config>" wording. The
 *      specifier in the config's text is then replaced with a small generated module
 *      that re-exports that already-loaded namespace, name for name.
 *   2. Every dynamic `import(…)`: the `import` keyword becomes a call to that same
 *      importer, so it too resolves from the config's real location, at the time it runs.
 *   3. Every `import.meta`: an object carrying the REAL config's `url` (and `dirname` /
 *      `filename` / `resolve` on a Node whose own `import.meta` has them).
 *
 * Nothing else in the text is changed, and nothing is inserted before its last character,
 * so a line number in any error is the config's own.
 *
 * What is NOT the same as a native import of the file — the README ("How a theme config
 * is loaded") carries the full, user-facing list; the ones that shape this code:
 *   - a binding imported by the config is a snapshot taken when the import finished, not a
 *     live binding (a dependency that reassigns an export later is not followed);
 *   - the config's imports are loaded one at a time, in source order, BEFORE the config is
 *     linked: an earlier import has already run when a later one turns out to be missing;
 *   - the config has no module identity of its own, so a module that imports the config
 *     file back (a cycle) makes Node load the FILE, as CommonJS, which it is not. A native
 *     import of a cyclic config works; this does not (nor did the temp copy). It is a
 *     load error that says so (#261, `findImportBack` below). Until then only a NAMED
 *     import of the config was one; a default or side-effect import was reported as
 *     loaded, after which Node rejected a promise nobody held with `Cannot use import
 *     statement outside a module` — invisible in the one-shot CLI, fatal to `dna mcp`;
 *   - `import.meta.resolve` resolves relative and absolute specifiers; for a package or a
 *     bare builtin it throws, naming the limitation, instead of answering from the wrong place;
 *   - a dependency that exports a FUNCTION named `then` cannot be imported: `import()`
 *     resolves with the namespace, a thenable, so Node calls it. If it settles, the value is
 *     not a namespace and the load fails, named; if it never settles, the one-shot CLI
 *     names that once nothing is left that could settle it, and `dna mcp` waits (#279,
 *     `settledOrStranded` below);
 *   - `import source` / `import defer` are refused by name.
 * A dependency that is itself ESM syntax in a `.js` file Node resolves as CommonJS still
 * fails to import, as it did before: Node loads dependencies, and this does not reach them.
 *
 * Evaluations are kept per file and reused while the file's bytes are unchanged (see
 * `loaded` below): Node never frees an evaluated module, so a long-lived `dna mcp` that
 * re-evaluated on every call grew without bound.
 */
import { readRegularText } from './safe-read.mjs'
import fs from 'node:fs'
import crypto from 'node:crypto'
import path from 'node:path'
import vm from 'node:vm'
import { Module } from 'node:module'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { AsyncLocalStorage } from 'node:async_hooks'
import { isModuleSyntaxRefusal } from './module-syntax.mjs'

const SELF_URL = import.meta.url

// A generated module cannot be handed a value; it can only import one. Each takes its
// value from here, once, by a number that exists for one load.
const handoff = new Map()
let sequence = 0
export function take(id) {
  const value = handoff.get(id)
  handoff.delete(id)
  return value
}
function hand(value, ids) {
  const id = ++sequence
  handoff.set(id, value)
  ids.push(id)
  return id
}

/** A `data:` URL for module source. `nonce` makes the URL unique per evaluation, so text
 *  that is evaluated again (the file changed and changed back) is never served from Node's
 *  per-URL module cache. */
const moduleUrl = (source, nonce) => `data:text/javascript;dna=${nonce};base64,${Buffer.from(source, 'utf8').toString('base64')}`

/** `(specifier, options) => import(specifier, options)`, compiled as if it were written in
 *  the file at `filename` — so Node resolves and loads `specifier` exactly as it would for
 *  an `import()` in that file. Nothing is read from or written to `filename`.
 *  `Module.prototype._compile` is what Node's own CommonJS loader calls for every file; it
 *  is used first because it is silent on every supported Node. The documented equivalent
 *  (`vm.compileFunction` with `USE_MAIN_CONTEXT_DEFAULT_LOADER`, Node >= 20.12) prints an
 *  ExperimentalWarning, so it is only the fallback should `_compile` ever be unavailable. */
function importerFor(filename) {
  const body = '(specifier, options) => import(specifier, options)'
  let viaCompileError
  if (typeof Module.prototype._compile === 'function') {
    try {
      const m = new Module(filename, null)
      m.filename = filename
      m.paths = Module._nodeModulePaths(path.dirname(filename))
      m._compile(`module.exports = ${body}`, filename)
      if (typeof m.exports === 'function') return m.exports
    } catch (e) { viaCompileError = e }
  }
  const useDefaultLoader = vm.constants?.USE_MAIN_CONTEXT_DEFAULT_LOADER
  if (useDefaultLoader === undefined) throw viaCompileError ?? new Error(`this Node (${process.version}) offers no way to import on behalf of ${filename}`)
  return vm.compileFunction(`return ${body}`, [], { filename, importModuleDynamically: useDefaultLoader })()
}

/** The object every `import.meta` in the config becomes. Null-prototype, like the real one,
 *  and carrying only the keys this Node's own `import.meta` has. */
function metaFor(filename) {
  const url = pathToFileURL(filename).href
  const meta = Object.create(null)
  meta.url = url
  if ('dirname' in import.meta) meta.dirname = path.dirname(filename)
  if ('filename' in import.meta) meta.filename = filename
  if ('main' in import.meta) meta.main = false // an imported module is never the entry point
  if (typeof import.meta.resolve === 'function') {
    meta.resolve = (specifier) => {
      const spec = `${specifier}`
      if (/^\.{0,2}\//.test(spec)) return new URL(spec, url).href
      let absolute = null
      try { absolute = new URL(spec).href } catch { /* not a URL: a package specifier */ }
      if (absolute) return absolute
      throw new Error(`import.meta.resolve(${JSON.stringify(spec)}) is not supported in ${filename} on this Node (${process.version}): the file is ESM syntax in a CommonJS package, so dna evaluates it without a module location and cannot resolve a package from it. Rename it to .mjs, or set "type": "module" in its package.json`)
    }
  }
  return meta
}

/** A module that re-exports every name of an already-loaded namespace. String export names
 *  throughout, so a name that is not an identifier (`module.exports`, `a-b`) is carried too. */
function bridgeSource(id, namespace) {
  const names = Object.keys(namespace)
  return `import { take } from ${JSON.stringify(SELF_URL)}\nconst ns = take(${id})\n`
    + names.map((n, i) => `const v${i} = ns[${JSON.stringify(n)}]\n`).join('')
    + `export { ${names.map((n, i) => `v${i} as ${JSON.stringify(n)}`).join(', ')} }\n`
}

/** A name that does not occur anywhere in `source`. */
function freeName(source, base) {
  let name = base
  for (let n = 0; source.includes(name); n++) name = `${base}${n}`
  return name
}

/** An import that can never load: a `data:` URL of a type Node has no module format for. */
const UNLOADABLE = 'data:text/plain,dna-config-syntax-probe'

const stripBom = (text) => (text.charCodeAt(0) === 0xfeff ? text.slice(1) : text)

/** The import-attributes clause that may follow a static import's specifier: `with { type:
 *  'json' }`, or `assert { … }`, the spelling Node 18 takes. Read here rather than taken
 *  from the lexer, which reports only some spellings of it (not `assert`, not a quoted
 *  key). `at` is the offset just past the specifier's closing quote — a position the lexer
 *  supplied, where the grammar allows nothing but this clause, a `;` or the next
 *  statement — so this is a match on an already-located value, not a search of the text.
 *  Returns `{ keyword, attributes, end }`, `null` when there is no clause, or `false`
 *  when there is one that cannot be read exactly. The keyword is passed on to Node as
 *  written, so a Node that rejects one spelling natively still rejects it. */
const TRIVIA = String.raw`(?:\s|/\*[\s\S]*?\*/)*`
const SAME_LINE_TRIVIA = String.raw`(?:[ \t]|/\*[^\n]*?\*/)*`
const ATTRIBUTE_CLAUSE_RE = new RegExp(String.raw`^(?:${SAME_LINE_TRIVIA}(assert)|${TRIVIA}(with))${TRIVIA}\{([^{}]*)\}`)
const ATTRIBUTE_ENTRY_RE = /\s*(?:([A-Za-z_$][\w$]*)|"([^"\\\n]*)"|'([^'\\\n]*)')\s*:\s*(?:"([^"\\\n]*)"|'([^'\\\n]*)')\s*(?:,|$)/y
function attributeClause(source, at) {
  const rest = source.slice(at)
  const m = ATTRIBUTE_CLAUSE_RE.exec(rest)
  if (!m) return null
  const attributes = {}
  const inner = m[3]
  ATTRIBUTE_ENTRY_RE.lastIndex = 0
  let consumed = 0
  while (consumed < inner.length && inner.slice(consumed).trim()) {
    ATTRIBUTE_ENTRY_RE.lastIndex = consumed
    const e = ATTRIBUTE_ENTRY_RE.exec(inner)
    if (!e) return false
    attributes[e[1] ?? e[2] ?? e[3]] = e[4] ?? e[5]
    consumed = ATTRIBUTE_ENTRY_RE.lastIndex
  }
  return { keyword: m[1] || m[2], attributes, end: at + m[0].length }
}

const IMPORT_META_RE = new RegExp(String.raw`^import${TRIVIA}\.${TRIVIA}meta$`)

/** Find everything in `source` that depends on the module's location, and where. Throws
 *  when anything is found that cannot be placed exactly — never a guess. */
function planRewrite(source, filename, parse) {
  // A hashbang line is not something the lexer reliably steps over; it is lexed as the
  // line comment it behaves as, at the same length, so every position is unchanged.
  const lexed = source.startsWith('#!') ? `//${source.slice(2)}` : source
  let found
  try { found = parse(lexed)[0] }
  catch (lexError) { throw new Error(`could not read the import statements of ${filename} (${lexError.message})`) }
  const statics = new Map() // key → { specifier, options, uses: [{ from, to }] }
  const edits = []
  const importName = freeName(source, '__import__')
  const metaName = freeName(source, '__import_meta__')
  let needsHooks = false
  for (const im of found) {
    // The lexer's asm.js build reports some `import.meta` uses as a dynamic import whose
    // `dynamicStart` is -2 (its older encoding of the same fact); the text decides.
    if (im.type === 'import-meta' || (im.type === 'dynamic' && im.dynamicStart === -2)) {
      if (!IMPORT_META_RE.test(source.slice(im.start, im.end))) throw new Error(`could not locate an import.meta in ${filename} at offset ${im.start}`)
      edits.push({ from: im.start, to: im.end, text: metaName })
      needsHooks = true
    } else if (im.type === 'dynamic' && !im.phase && source.startsWith('import', im.importStart) && im.dynamicStart > im.importStart) {
      edits.push({ from: im.importStart, to: im.dynamicStart, text: importName })
      needsHooks = true
    } else if ((im.type === 'static' || im.type === 'reexport-star') && !im.phase) {
      const quote = source[im.start - 1]
      if ((quote !== '"' && quote !== "'") || source[im.end] !== quote) throw new Error(`could not locate the specifier of an import in ${filename} at offset ${im.importStart}`)
      const clause = attributeClause(source, im.end + 1)
      if (clause === false || (im.attributesStart >= 0 && !clause)) throw new Error(`could not read the import attributes of ${JSON.stringify(im.specifier)} in ${filename}`)
      const options = clause ? { [clause.keyword]: clause.attributes } : undefined
      const key = JSON.stringify([im.specifier, options ?? null])
      if (!statics.has(key)) statics.set(key, { specifier: im.specifier, options, uses: [] })
      statics.get(key).uses.push({ from: im.start - 1, to: clause ? clause.end : im.end + 1 })
    } else {
      throw new Error(`${filename} uses an import form dna cannot load from an ESM-syntax .js file in a CommonJS package (${im.phase ? `import ${im.phase}` : im.type}). Rename it to .mjs, or set "type": "module" in its package.json`)
    }
  }
  return { statics, edits, needsHooks, importName, metaName }
}

/** The lexer. Its default build is WebAssembly; where there is none (`node --jitless`), or
 *  it will not start, the package's asm.js build of the same lexer is used instead. */
let lexer = null
async function loadLexer() {
  if (lexer) return lexer
  if (typeof WebAssembly !== 'undefined') {
    try {
      const wasm = await import('es-module-lexer')
      await wasm.init
      return (lexer = wasm.parse)
    } catch { /* fall through to the asm.js build */ }
  }
  const js = await import('es-module-lexer/js')
  await js.init
  return (lexer = js.parse)
}

/** filename → the last evaluation of each file: `{ hash, namespace }`, or `{ hash, error }`
 *  for one that failed. A load whose bytes hash the same returns that namespace — or throws
 *  that error — without evaluating anything; changed bytes are evaluated and replace the
 *  entry.
 *
 *  Issue #261 — a FAILED load is kept too, for the life of a one-shot process. Until then
 *  it was not, and one command builds the token model several times (`dna check`: once per
 *  step; `dna start --force`: twice): a config that failed the first build could "load" on
 *  the second — a config imported back by its own dependency did, because by then Node had
 *  the dependency cached and nothing failed — so one run printed `config-load-error` and,
 *  a step later, used the theme it had just called unread. The same bytes now get the same
 *  verdict every time in a process. A long-lived process must still notice that what made
 *  a load fail has gone (a package installed): that is `importFileFresh`'s job, which asks
 *  for `keepFailure: false` and retries on its own schedule. */
const loaded = new Map()

/** Issue #261 — a config that one of its own imports imports back.
 *
 *  The config has no module identity here, so that inner import makes Node load the FILE,
 *  as CommonJS, which it is not. What Node then does depends on what happened before, and
 *  none of it reaches the code that awaited the import:
 *    - `importConfig` has already tried the file directly and been refused, which leaves a
 *      failed entry for it in Node's module cache. A dependency that imports it by default
 *      or for side effects links against that entry, its own import RESOLVES — so the load
 *      was reported as loaded — and Node rejects a separate promise that nothing holds
 *      with the original SyntaxError;
 *    - on Node 18 that stray rejection happens even when the dependency's import fails.
 *  An unhandled rejection ends the process. The one-shot CLI had usually exited by then;
 *  a long-lived `dna mcp` answered the call and died.
 *
 *  So the cycle is found BEFORE anything is imported, by reading: the config's static
 *  relative imports, and theirs, are lexed (the same lexer, never a regex over source), and
 *  a static import that resolves to the config file is the cycle. Nothing is loaded, so
 *  Node is never put in that state; nothing is awaited and no process listener is
 *  installed, so a config that is not cyclic loads exactly as it did before this existed.
 *
 *  What this reads is what can practically form such a cycle, through files the lexer can
 *  read: relative and absolute paths and `file:` URLs, which Node resolves as written, and
 *  (#279) a package, resolved the way Node's ESM resolver does (`staticTarget`). Not
 *  followed: a `#import` map entry, a package's own imports of further packages, a package
 *  whose resolution depends on something this cannot know exactly (a `--conditions` flag,
 *  `module-sync`), a file that is not JavaScript (TypeScript, JSON), and a dynamic
 *  `import()` — lazy by nature, and its failure is the importing code's to handle. Issue
 *  #279 (item 3) — the issue asked for the rest to be caught at RUN time in the one-shot
 *  CLI. That cannot be done here: the only run-time sign is Node's stray rejection, and
 *  catching it needs a process listener and an event-loop turn, which would change what an
 *  UNRELATED rejection from a dependency does (test/mcp-config-cycle.test.mjs, section E,
 *  holds the loader to neither). A dependency that `require()`s the config fails on its
 *  own, loudly, and is recognised from that error (`refusedAsCommonJs`). A cycle that slips
 *  past all of this behaves as it did before: reported as loaded, then an unhandled
 *  rejection — which `dna mcp`'s last-resort guard reports without dying. */
function refusedAsCommonJs(reason, filename) {
  if (!isModuleSyntaxRefusal(reason)) return false // #279: the one definition (core/module-syntax.mjs)
  // V8 prefixes the stack of a compile error with `<file>:<line>`; that is the only place
  // the file is named, and it is what tells this config's refusal from another file's.
  return String(reason.stack).includes(`${filename}:`)
}

const IMPORT_BACK_SCAN_LIMIT = 500 // files; a config's own relative imports are a handful
const realpath = (file) => { try { return fs.realpathSync(file) } catch { return null } }
const isFile = (file) => { try { return fs.statSync(file).isFile() } catch { return false } }
const isDirectory = (dir) => { try { return fs.statSync(dir).isDirectory() } catch { return false } }
const inNodeModules = (file) => file.split(path.sep).includes('node_modules')

/** The file a specifier written in `from` names, as Node's ESM resolver would find it — or
 *  `null` when it cannot be answered exactly (then the specifier is not followed; nothing is
 *  guessed). Relative (`./`, `../`) and absolute (`/…`) paths and `file:` URLs are Node's own
 *  URL arithmetic, with no extension added. Issue #279 (item 3) — absolute paths, `file:`
 *  URLs and packages are followed too; until then only relative specifiers were, so a cycle
 *  through any of those three was reported as loaded. A package (`packageTarget`) is followed
 *  only from a file that is not itself inside `node_modules`: a cycle back into the project
 *  passes through the project's own files, and following every package's own imports would
 *  read whole dependency trees on every load. */
function staticTarget(specifier, from) {
  if (typeof specifier !== 'string' || !specifier) return null
  if (/^\.{0,2}\//.test(specifier)) return path.resolve(path.dirname(from), specifier.replace(/[?#].*$/, ''))
  if (specifier.startsWith('file:')) { try { return fileURLToPath(new URL(specifier)) } catch { return null } }
  if (/^[a-z][a-z\d+.-]*:/i.test(specifier) || specifier.startsWith('#')) return null // node:, data:, http:, an `imports` entry
  return inNodeModules(from) ? null : packageTarget(specifier, from)
}

// The conditions Node's ESM resolver matches an `exports` entry against for an `import`.
// `module-sync` is matched by some Node versions and not others, and a `--conditions` /
// `--no-addons` flag changes the set: either way the answer is not known exactly, so the
// package is not followed.
const IMPORT_CONDITIONS = new Set(['node', 'import', 'node-addons', 'default'])
const UNCERTAIN_CONDITIONS = new Set(['module-sync'])
const conditionsChanged = () => [...process.execArgv, ...String(process.env.NODE_OPTIONS ?? '').split(/\s+/)]
  .some((a) => /^(?:--conditions|-C|--no-addons)(?:=|$)/.test(a))
const NOT_EXACT = Symbol('not exact')

/** Node's PACKAGE_RESOLVE for a bare specifier written in `from` (the ESM resolution
 *  algorithm of the Node documentation): the package itself by its own name (self
 *  reference), else the first `node_modules/<name>` directory up the tree, then its
 *  `exports` under the conditions above, or its `main` / `index` without `exports`. Any
 *  step this does not answer exactly returns `null`. */
function packageTarget(specifier, from) {
  // a built-in's bare name (`'fs'`) is the built-in, before any `node_modules` lookup
  if (conditionsChanged() || Module.isBuiltin?.(specifier) !== false) return null
  const m = /^((?:@[^/\\%]+\/)?[^./\\%@][^/\\%]*)(\/.*)?$/.exec(specifier)
  if (!m) return null
  const [, name, rest = ''] = m
  const subpath = `.${rest}`
  // self reference: the nearest package.json above `from`, when it names this package
  for (let dir = path.dirname(from); ; dir = path.dirname(dir)) {
    const pj = path.join(dir, 'package.json')
    if (isFile(pj)) {
      const pkg = readPackageJson(dir)
      if (pkg === NOT_EXACT) return null
      if (pkg?.name === name && pkg.exports != null) return exportsTarget(dir, subpath, pkg.exports)
      break
    }
    if (path.dirname(dir) === dir) break
  }
  for (let dir = path.dirname(from); ; dir = path.dirname(dir)) {
    const pkgDir = path.join(dir, 'node_modules', name)
    if (isDirectory(pkgDir)) {
      const pkg = readPackageJson(pkgDir)
      if (pkg === NOT_EXACT) return null
      if (pkg?.exports != null) return exportsTarget(pkgDir, subpath, pkg.exports)
      if (subpath === '.') return legacyMainTarget(pkgDir, pkg?.main)
      return path.join(pkgDir, subpath)
    }
    if (path.dirname(dir) === dir) return null
  }
}
function readPackageJson(dir) {
  const file = path.join(dir, 'package.json')
  if (!isFile(file)) return null
  try { const pkg = JSON.parse(readRegularText(file)); return pkg && typeof pkg === 'object' ? pkg : NOT_EXACT } catch { return NOT_EXACT }
}
/** LEGACY_MAIN_RESOLVE: `main`, then `main` with the extensions Node tries, then `index`. */
function legacyMainTarget(pkgDir, main) {
  const tries = typeof main === 'string' && main
    ? [main, `${main}.js`, `${main}.json`, `${main}.node`, `${main}/index.js`, `${main}/index.json`, `${main}/index.node`]
    : []
  for (const t of [...tries, 'index.js', 'index.json', 'index.node']) {
    const file = path.resolve(pkgDir, t)
    if (isFile(file)) return file
  }
  return null
}
/** PACKAGE_EXPORTS_RESOLVE for `subpath` (`.` or `./x`). */
function exportsTarget(pkgDir, subpath, exports) {
  const keys = exports && typeof exports === 'object' && !Array.isArray(exports) ? Object.keys(exports) : []
  const dotted = keys.filter((k) => k.startsWith('.'))
  if (dotted.length && dotted.length !== keys.length) return null // invalid: mixed keys
  const sugar = typeof exports === 'string' || Array.isArray(exports) || (keys.length && !dotted.length)
  let resolved
  if (subpath === '.' && sugar) resolved = targetOf(pkgDir, exports, null)
  else if (sugar) return null
  else if (Object.hasOwn(exports, subpath) && !subpath.includes('*')) resolved = targetOf(pkgDir, exports[subpath], null)
  else {
    let best = '', match = null
    for (const key of dotted) {
      const star = key.indexOf('*')
      if (star < 0 || key.indexOf('*', star + 1) >= 0) continue
      const prefix = key.slice(0, star), trailer = key.slice(star + 1)
      if (!subpath.startsWith(prefix) || subpath === prefix) continue
      if (trailer && !(subpath.endsWith(trailer) && subpath.length >= key.length)) continue
      if (!best || patternKeyCompare(best, key) === 1) { best = key; match = subpath.slice(prefix.length, subpath.length - trailer.length) }
    }
    if (!best) return null
    resolved = targetOf(pkgDir, exports[best], match)
  }
  return typeof resolved === 'string' ? resolved : null
}
function patternKeyCompare(a, b) {
  const ia = a.indexOf('*'), ib = b.indexOf('*')
  const la = ia < 0 ? a.length : ia + 1, lb = ib < 0 ? b.length : ib + 1
  if (la > lb) return -1
  if (lb > la) return 1
  if (ia < 0) return 1
  if (ib < 0) return -1
  if (a.length > b.length) return -1
  if (b.length > a.length) return 1
  return 0
}
// A target, or the text a `*` stands for, with an empty, `.`, `..` or `node_modules` segment
// is invalid to Node.
const badSegments = (text) => text.split(/[\\/]/).some((s) => s === '' || s === '.' || s === '..' || s.toLowerCase() === 'node_modules')
/** PACKAGE_TARGET_RESOLVE: a path string, `null` (not exported), `undefined` (no condition
 *  matched), or NOT_EXACT. */
function targetOf(pkgDir, target, match) {
  if (typeof target === 'string') {
    if (!target.startsWith('./') || badSegments(target.slice(2))) return NOT_EXACT
    if (match != null && badSegments(match)) return NOT_EXACT
    return path.join(pkgDir, match == null ? target : target.split('*').join(match))
  }
  if (Array.isArray(target)) {
    for (const t of target) {
      const r = targetOf(pkgDir, t, match)
      if (r === NOT_EXACT || r === undefined) continue
      return r
    }
    return NOT_EXACT
  }
  if (target === null) return null
  if (target && typeof target === 'object') {
    for (const key of Object.keys(target)) {
      if (/^\d+$/.test(key)) return NOT_EXACT
      if (UNCERTAIN_CONDITIONS.has(key)) return NOT_EXACT
      if (!IMPORT_CONDITIONS.has(key)) continue
      const r = targetOf(pkgDir, target[key], match)
      if (r === undefined) continue
      return r
    }
    return undefined
  }
  return NOT_EXACT
}

/** The first file, among the config's static imports and theirs, that statically imports
 *  the config back — or `null`. Reads and lexes; imports nothing. */
function findImportBack(filename, statics, parse) {
  const self = realpath(filename)
  if (!self) return null
  const queue = []
  const seen = new Set([self])
  /** true when `specifier`, written in `from`, IS the config; otherwise queues the file. */
  const follow = (specifier, from) => {
    const target = staticTarget(specifier, from)
    const real = target && /\.[cm]?js$/.test(target) ? realpath(target) : null
    if (!real) return false
    if (real === self) return true
    if (!seen.has(real) && seen.size < IMPORT_BACK_SCAN_LIMIT) { seen.add(real); queue.push(real) }
    return false
  }
  for (const dep of statics.values()) follow(dep.specifier, filename) // (the config naming itself is not this case)
  while (queue.length) {
    const file = queue.shift()
    let found
    try {
      const text = stripBom(readRegularText(file))
      found = parse(text.startsWith('#!') ? `//${text.slice(2)}` : text)[0]
    } catch { continue } // unreadable, or not something the lexer reads: not followed
    for (const im of found) {
      if ((im.type === 'static' || im.type === 'reexport-star') && follow(im.specifier, file)) return file
    }
  }
  return null
}

/** Issue #279 (item 4) — an import that can never finish.
 *
 *  A dependency that exports a FUNCTION named `then` makes its namespace a thenable, so the
 *  `import()` that loads it calls that function instead of handing the namespace over (a
 *  native import of the config links the dependency statically and is not affected). When
 *  the function never settles, the load never finishes. The one-shot CLI then ran out of
 *  work with the load still pending and Node ended it with exit 13 and no line of dna's
 *  own; `dna mcp` never answered the call.
 *
 *  No time limit: a config may legitimately wait a long time (a top-level `await` on a
 *  slow build step), and the issue's own risk is a limit cutting that off. What is detected
 *  instead is the exact condition Node itself uses: the event loop has NOTHING left to run
 *  while the import is still pending (`beforeExit`), so nothing will ever settle it. A slow
 *  config always has something left — the timer, the socket, the child process it waits
 *  on — and is waited for, however long it takes. The load then fails, named, as a
 *  `config-load-error`, and the command carries on.
 *
 *  `dna mcp` is not covered by this, by decision: its stdio transport keeps the event loop
 *  alive for as long as the client is connected, so the loop never runs dry, and the only
 *  other bound would be a time limit. A call that hits this does not return, and every
 *  later call for the same bytes of the config shares the stuck load; the client's own
 *  request timeout ends the call, and editing the config (new bytes) or restarting the
 *  server starts afresh. The README says so.
 *
 *  A `then` that DOES settle hands over its own value instead of the namespace; that is
 *  caught by checking the value is a module namespace (`notANamespace`).
 *
 *  One `beforeExit` listener for every pending wait, installed while there is one and
 *  removed when the last settles: nothing is left on the process after a load. */
const stranded = new Set() // { reject, error } — pending waits
let onDrain = null
function settledOrStranded(promise, error) {
  return new Promise((resolve, reject) => {
    const wait = { reject, error }
    stranded.add(wait)
    if (!onDrain) {
      onDrain = () => {
        const all = [...stranded]
        stranded.clear()
        process.off('beforeExit', onDrain)
        onDrain = null
        for (const w of all) w.reject(w.error())
      }
      process.on('beforeExit', onDrain)
    }
    const done = () => {
      stranded.delete(wait)
      if (!stranded.size && onDrain) { process.off('beforeExit', onDrain); onDrain = null }
    }
    promise.then((v) => { done(); resolve(v) }, (e) => { done(); reject(e) })
  })
}
const THEN_WAY_OUT = 'Rename that export, or rename the config to .mjs or set "type": "module" in its package.json so Node imports it directly'
function strandedError(filename, specifier) {
  return new Error(specifier == null
    ? `loading ${filename} never finished: its own top-level code was still waiting when nothing was left running that could finish it (an \`await\` on a promise nothing settles, or on a module whose namespace has a function named \`then\` that never settles)`
    : `loading ${filename} never finished: its import of ${JSON.stringify(specifier)} was still waiting when nothing was left running that could finish it. The known cause is a module whose namespace has a function named \`then\` (Node calls it instead of handing the namespace over, and this one never settles) — ${JSON.stringify(specifier)} or a module it re-exports. ${THEN_WAY_OUT}`)
}
const isNamespace = (value) => Object.prototype.toString.call(value) === '[object Module]'
function notANamespace(filename, specifier) {
  return new Error(`${filename} imports ${JSON.stringify(specifier)}, whose namespace has a function named \`then\`: Node called it instead of handing the namespace over, and it settled with something that is not a module. ${THEN_WAY_OUT}`)
}

const CYCLE_CODE = 'DNA_CONFIG_IMPORT_CYCLE'
function cycleError(filename, { by = null, cause = null } = {}) {
  const e = new Error(`${filename} is imported back by ${by ?? 'one of its own imports'} (an import cycle), and Node cannot load that second copy: the file is ESM syntax in a CommonJS package${cause ? ` (${String(cause?.message ?? cause).split('\n')[0]})` : ''}. Rename it to .mjs, set "type": "module" in its package.json, or remove the import of the config from what it imports`)
  e.code = CYCLE_CODE
  return e
}

/** Issue #261 — `importConfig` for a process that outlives one command (`dna mcp`): import
 *  `filename` again whenever its bytes have changed since the last successful load, and
 *  only then.
 *
 *  Node evaluates a URL once per process, so an edited config is imported under a URL it
 *  has not seen (`?dna=<n>`). A CommonJS config is also in `require.cache`, by file name,
 *  whatever URL it was imported under — that entry is dropped first, or the new URL would
 *  wrap the old exports. A `.js` file Node refuses as CommonJS goes to `importEsmFile`
 *  below, exactly as on the one-shot path.
 *
 *  Memory: Node never frees an evaluated module, so each DISTINCT load costs one for good.
 *  A file whose bytes are unchanged since it last loaded costs nothing — no import, no
 *  growth, however many times it is asked for. A load that FAILS is not kept for good (as
 *  for `loaded` below: what made it fail — a package not installed — can change without
 *  the file changing, and Node itself caches a failed import per URL for ever), so it is
 *  tried again under a new URL — but at most once per `FAILED_RETRY_MS` while the bytes
 *  are the same: one tool call builds the model several times, and a config that keeps
 *  failing would otherwise cost a module per build. Within that interval the same error
 *  is thrown again without importing anything.
 *
 *  What is still stale, by design of Node rather than of this: everything the config
 *  IMPORTS (a helper module, a preset, a plugin, a JSON file — and the config itself when
 *  a helper imports it back) stays as first loaded until the process restarts; and a value
 *  the config reads from the environment or the file system is re-read only when the
 *  config's own bytes change. */
const fresh = new Map() // filename → { hash, namespace } | { hash, error, at } — the last load
let freshSequence = 0
export const FAILED_RETRY_MS = 1000
const RELOAD_QUERY_RE = /\?dna=\d+/g

/** Issue #278 (item 9) — filename → `{ hash, promise }` of the load in progress. Two calls
 *  that arrive together both found no kept load and both evaluated the config (its top-level
 *  code ran twice, and Node kept two modules). A load of the same bytes that is already
 *  running is now shared. */
const loading = new Map()

/** Issue #278 (item 6) — one verdict per config per tool CALL. A call builds the token model
 *  several times (`dna_check`: once per step); a failed load is retried at most once per
 *  `FAILED_RETRY_MS`, so two builds of one call more than a second apart could disagree
 *  about a config that fails only sometimes — one step naming it unread, the next using its
 *  theme. Inside `withOneConfigVerdict(fn)` the first outcome for given bytes is the answer
 *  for the rest of `fn`; outside it (the one-shot CLI never needs it) nothing changes. */
const callVerdicts = new AsyncLocalStorage()
export function withOneConfigVerdict(fn) { return callVerdicts.run(new Map(), fn) }
/** Issue #448 — the current tool call's verdicts (`undefined` outside one), for the other
 *  place a theme config is loaded from in `dna mcp` (core/theme-config-process.mjs). */
export const callVerdictStore = () => callVerdicts.getStore()

export async function importFileFresh(filename, isModuleSyntaxError) {
  const bytes = fs.readFileSync(filename)
  const hash = crypto.createHash('sha256').update(bytes).digest('hex')
  const pinned = callVerdicts.getStore()
  const kept = pinned?.get(filename)
  if (kept?.hash === hash) {
    if (kept.failed) throw kept.error
    return kept.namespace
  }
  try {
    const namespace = await loadFresh(filename, hash, isModuleSyntaxError)
    pinned?.set(filename, { hash, namespace })
    return namespace
  } catch (error) {
    pinned?.set(filename, { hash, failed: true, error })
    throw error
  }
}

function loadFresh(filename, hash, isModuleSyntaxError) {
  const previous = fresh.get(filename)
  if (previous?.hash === hash) {
    if (!previous.error) return Promise.resolve(previous.namespace)
    if (Date.now() - previous.at < FAILED_RETRY_MS) return Promise.reject(previous.error)
  }
  const running = loading.get(filename)
  if (running?.hash === hash) return running.promise
  const promise = (async () => {
    try {
      let namespace
      try {
        delete Module._cache[filename]
        namespace = await import(`${pathToFileURL(filename).href}?dna=${++freshSequence}`)
      } catch (err) {
        if (err && typeof err.message === 'string') err.message = err.message.replace(RELOAD_QUERY_RE, '')
        if (path.extname(filename) !== '.js' || !isModuleSyntaxError(err)) throw err
        namespace = await importEsmFile(filename, { keepFailure: false })
      }
      fresh.set(filename, { hash, namespace })
      return namespace
    } catch (error) {
      fresh.set(filename, { hash, error, at: Date.now() })
      throw error
    }
  })()
  loading.set(filename, { hash, promise })
  const done = () => { if (loading.get(filename)?.promise === promise) loading.delete(filename) }
  promise.then(done, done)
  return promise
}

/** Import the ESM-syntax file at `filename` (absolute) and return its namespace. Throws
 *  whatever a native import of it would throw — a missing package, a syntax error, an
 *  error the config raises — with `filename` (never a `data:` URL) in the message.
 *  Evaluated once per distinct content of the file per process: fresher than Node's own
 *  import of a file, which is evaluated once per process whatever happens to it. */
/** Issue #324 — the namespaces `importEsmFile` evaluated. core/theme-isolate.mjs imports a
 *  config again in a worker the same way dna's own thread did: in memory for one of these
 *  (so Node's native attempt, and the warning Node 18 prints for it, is not repeated),
 *  natively otherwise. */
const inMemory = new WeakSet()
export const evaluatedInMemory = (namespace) => namespace != null && typeof namespace === 'object' && inMemory.has(namespace)

export async function importEsmFile(filename, { keepFailure = true } = {}) {
  const bytes = fs.readFileSync(filename)
  const hash = crypto.createHash('sha256').update(bytes).digest('hex')
  const previous = loaded.get(filename)
  if (previous?.hash === hash) {
    if (!previous.error) return previous.namespace
    // Any failure is the same answer for the life of a one-shot process (see `loaded`).
    // Issue #278 (item 6) — in a long-lived process (`keepFailure: false`) a CYCLE is
    // looked for again too. It used to be kept for as long as the config's own bytes were
    // unchanged, so fixing the helper that imported the config back changed nothing until
    // the config file itself was touched. Looking again costs a read and a lex of the
    // config's relative imports (`findImportBack`), nothing is loaded before that, and
    // `importFileFresh` asks at most once per FAILED_RETRY_MS.
    if (keepFailure) throw previous.error
  }
  try {
    const namespace = await evaluate(filename, stripBom(bytes.toString('utf8')))
    loaded.set(filename, { hash, namespace })
    inMemory.add(namespace)
    return namespace
  } catch (error) {
    loaded.set(filename, { hash, error })
    throw error
  }
}

async function evaluate(filename, source) {
  const parse = await loadLexer()

  // First, is the text valid JavaScript on this Node at all? V8 answers, in its own words,
  // and nothing is evaluated: a module is parsed before any of its imports is resolved,
  // and this copy is given an import that cannot load, so it can fail to parse or fail to
  // link but never run. A syntax error is thrown as V8 states it — the message a native
  // import of the file gives — rather than as whatever the rewrite below would make of it.
  const probe = `import ${JSON.stringify(UNLOADABLE)};`
  const shebangEnd = source.startsWith('#!') ? (source.indexOf('\n') + 1 || source.length) : 0
  try { await import(moduleUrl(source.slice(0, shebangEnd) + probe + source.slice(shebangEnd), ++sequence)) }
  catch (e) { if (e instanceof SyntaxError) throw e }

  const plan = planRewrite(source, filename, parse)
  const { statics, edits, needsHooks, importName, metaName } = plan

  const importer = importerFor(filename)
  const ids = []
  const spellings = [] // [text Node may print, text the human should read]
  // Issue #334 — every `import.meta` in the config is evaluated as `metaName`, a name that
  // occurs nowhere in its text, so an error that names it (`__import_meta__.resolve is not a
  // function` on a Node without `import.meta.resolve`) is printed as the config wrote it.
  if (needsHooks) spellings.push([metaName, 'import.meta'])
  // #261 — a config one of its own imports imports back: found by reading, before
  // anything is loaded (see `findImportBack`).
  const importedBackBy = statics.size ? findImportBack(filename, statics, parse) : null
  if (importedBackBy) throw cycleError(filename, { by: importedBackBy })
  try {
    return await load()
  } catch (failure) {
    // ...or a dependency that `require()`s it: Node's refusal of THIS file, thrown at the
    // dependency. Nothing else loads the config file as CommonJS during this function.
    if (refusedAsCommonJs(failure, filename)) throw cycleError(filename, { cause: failure })
    throw failure
  }

  async function load() {
    try {
      // In source order, one at a time: the order a module's dependencies are evaluated in.
      for (const dep of statics.values()) {
        // #279 (item 4) — see `settledOrStranded` / `notANamespace`
        const namespace = await settledOrStranded(importer(dep.specifier, dep.options), () => strandedError(filename, dep.specifier))
        if (!isNamespace(namespace)) throw notANamespace(filename, dep.specifier)
        const url = moduleUrl(bridgeSource(hand(namespace, ids), namespace), ++sequence)
        spellings.push([url, dep.specifier])
        for (const use of dep.uses) edits.push({ ...use, text: JSON.stringify(url) })
      }
      let text = source
      for (const e of edits.sort((a, b) => b.from - a.from)) text = text.slice(0, e.from) + e.text + text.slice(e.to)
      if (needsHooks) {
        const hooks = hand({ i: importer, m: metaFor(filename) }, ids)
        const hooksUrl = moduleUrl(`import { take } from ${JSON.stringify(SELF_URL)}\nexport const { i, m } = take(${hooks})\n`, ++sequence)
        // Appended, never prepended: an import is hoisted wherever it is written, and this
        // way no line of the config's own text moves.
        text += `\nimport { i as ${importName}, m as ${metaName} } from ${JSON.stringify(hooksUrl)}\n`
      }
      const url = moduleUrl(text, ++sequence)
      spellings.push([url, pathToFileURL(filename).href])
      return await settledOrStranded(import(url), () => strandedError(filename, null))
    } catch (e) {
      if (e && typeof e.message === 'string') {
        for (const [printed, readable] of spellings) if (e.message.includes(printed)) e.message = e.message.split(printed).join(readable)
      }
      throw e
    } finally {
      for (const id of ids) handoff.delete(id)
    }
  }
}
