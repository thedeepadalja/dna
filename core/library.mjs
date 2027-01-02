/**
 * The component library: the ONE definition of which files `dna inventory` and `dna similar`
 * read, and of what each of those files exports (issue #331).
 *
 * Before #331 the two commands each had their own walk and their own idea of a component:
 * the inventory walked `inventory.dirs` recursively and read `.js/.jsx/.ts/.tsx`, while
 * `dna similar` read the top level of each dir only, `.jsx/.tsx` only, function shapes
 * only — so a component in a folder of its own (`<dir>/Button/Button.tsx`), or a `forwardRef(...)`
 * one, was listed by the inventory and could never be matched by similar (design-law test
 * 4: two extractors disagreeing about what counts as a source). Both now call
 * `readLibrary`, and nothing else decides.
 *
 * What a file contributes. Every exported binding whose name is capitalised is either
 * LISTED as an entry or NAMED in the skip report — never dropped (design-law test 3):
 *   - `kind: 'component'` — a function declaration, an arrow or function expression, a call
 *     (`forwardRef(...)`, `memo(...)`, `styled(...)`), a class with a `render` method, and
 *     the `export default X` / `export { X }` / `export { X as Y }` forms of a local one.
 *   - `kind: 're-export'` — a binding whose value is another module's (or another
 *     expression's) component: `export const Card = MantineCard`, `export const Text =
 *     Lib.Text`, `export { Badge as Pill } from 'pkg'`. `source` is what the code names
 *     (the module specifier when the binding comes from an import, else the expression
 *     text) and `sourceName` the name inside that module. Nothing is read from a package —
 *     a re-export records only what the source says, never guessed props.
 *   - A relative re-export (`export { Button } from './Button'`) and a relative
 *     `export * from './x'` are FOLLOWED to the file in the library they point at, with
 *     cycle protection, so a barrel never produces a second `Button`: the barrel is named
 *     on the entry instead (`alsoExportedFrom`). A renamed one (`export { Button as
 *     Primary } from './Button'`) is a `re-export` entry with `resolvesTo` the component's
 *     file.
 *   - Skips (reasons): `parse-error`, `error`, `too-deep` (a file more than
 *     LIBRARY_MAX_DEPTH folders below its dir), `unrecognised-export` (exported,
 *     capitalised, not a shape above — with the node kind), `unexpanded-star-export`
 *     (`export * from 'pkg'`, or a relative one with no library file to follow),
 *     `not-a-component` (#3: a capitalised value built by a call that never returns a component:
 *     a schema, a context, a store, class variants, a theme; `NON_COMPONENT_CALLS`),
 *     `star-export-cycle` (a relative `export *` chain that leads back to itself; followed
 *     once). Types (`interface`, `type`, `export type {…}`) are not value bindings and are
 *     not counted.
 */
import { readProjectText } from './safe-read.mjs'
import fs from 'node:fs'
import path from 'node:path'
import { readdirSorted } from './path-order.mjs'
import { activeTypescript, scriptKindOf } from './ts-capability.mjs'
import { parsedSourceFile } from './parse-cache.mjs'
import { JsTsParseError } from './resolvers.mjs'

/** Folders below an `inventory.dirs` entry that are read; a file deeper is `too-deep`. */
export const LIBRARY_MAX_DEPTH = 3
const LIBRARY_FILE = /\.[jt]sx?$/
const SKIPPED_DIR = (name) => name.startsWith('.') || name === 'node_modules' || name === 'dist' || name === 'build'
const RESOLVE_EXTS = ['.tsx', '.ts', '.jsx', '.js']
/** Issue #3: the calls whose result is never a component, by the package the file imports them from.
 *  `SCHEMA_PACKAGES`: everything called on, or imported from, a schema library (`z.object(…)`,
 *  `type({…})`). `NON_COMPONENT_CALLS`: one function of the packages that are known for it. The same
 *  name from anywhere else (the project, a workspace package, a package not listed) is never assumed
 *  to be one: `createTheme('Body', 'p')` of your own may well return a component. */
const SCHEMA_PACKAGES = new Set(['zod', 'yup', 'valibot', 'arktype', 'superstruct'])
const VARIANTS = 'a class-variant function'
const NON_COMPONENT_CALLS = new Map([
  ['createContext', { what: 'a context', from: new Set(['react', 'preact', 'solid-js', 'use-context-selector']) }],
  ['createStore', { what: 'a store', from: new Set(['zustand', 'redux', '@reduxjs/toolkit', 'jotai', 'solid-js', 'effector', '@xstate/store', 'tinybase']) }],
  ['cva', { what: VARIANTS, from: new Set(['class-variance-authority', 'cva']) }],
  ['tv', { what: VARIANTS, from: new Set(['tailwind-variants']) }],
  ['createTheme', { what: 'a theme', from: new Set(['@mui/material', '@mui/system', '@mui/styles', '@mantine/core', '@vanilla-extract/css', '@shopify/restyle', '@rneui/themed']) }],
])
/** The package a module specifier names (`zod/v4` → `zod`, `@mui/material/styles` → `@mui/material`). */
const packageOf = (spec) => spec.split('/').slice(0, spec.startsWith('@') ? 2 : 1).join('/')
/** The skip reason of such an export: what it is is known, so it is no warning. */
export const NOT_A_COMPONENT = 'not-a-component'

/** Skip reasons that concern a whole file (the rest concern one export of a file). */
export const FILE_SKIP_REASONS = new Set(['parse-error', 'error', 'too-deep', 'symlink-cycle', 'broken-symlink'])

// Issue #111 (fabrication class, bug 2) — reserved words a real identifier can never be.
// A prop name that IS one is not a legitimate destructured parameter name; it's the shape
// a parser-recovery artifact takes when the scan walks a degraded AST produced from
// broken source (e.g. a `{ ... return }` fragment misparsed as an object binding pattern
// whose element name is the keyword `return`). Independent signal from `parseDiagnostics`
// below — kept even though diagnostics should already catch the file, in case a future
// TS version's error recovery produces a still-diagnostic-free but degenerate AST.
const RESERVED_WORDS = new Set('break case catch class const continue debugger default delete do else enum export extends false finally for function if import in instanceof new null return super switch this throw true try typeof var void while with yield let static implements interface package private protected public await'.split(' '))

// Issue #167 — a hard-wrapped JSDoc block's first PHYSICAL LINE is not its first
// SENTENCE: wrapping is a formatting accident, not a sentence boundary. Join the
// docblock's lines (stripped of `*` gutters) until a real sentence terminator, a blank
// line, or the first `@tag` — whichever comes first — so the description reads as one
// complete thought regardless of where the source happened to wrap.
const SENTENCE_MAX = 160
const ABBREVIATIONS = new Set(['e.g.', 'i.e.', 'etc.'])

// Find the end of the first sentence in `text` (already gutter-stripped, single
// logical string). Returns the index just after the terminator, or -1 if none found
// before the text runs out (caller falls back to the whole text, then the length cap).
function firstSentenceEnd(text) {
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (ch !== '.' && ch !== '!' && ch !== '?') continue
    // Not a boundary unless followed by whitespace or end-of-string.
    const next = text[i + 1]
    if (next !== undefined && !/\s/.test(next)) continue
    // Not a boundary if the terminator closes a known abbreviation (e.g. "e.g.").
    const isAbbrev = [...ABBREVIATIONS].some((abbr) => text.slice(0, i + 1).endsWith(abbr))
    if (isAbbrev) continue
    return i + 1
  }
  return -1
}

// Cut `text` to at most SENTENCE_MAX chars, breaking on a word boundary (never
// mid-word) and marking the cut with an ellipsis.
function capText(text) {
  if (text.length <= SENTENCE_MAX) return text
  let cut = text.slice(0, SENTENCE_MAX)
  const lastSpace = cut.lastIndexOf(' ')
  if (lastSpace > 0) cut = cut.slice(0, lastSpace)
  return cut.replace(/[,;:.\s]+$/, '') + '…'
}

// Returns the docblock's first sentence for a `/** */` comment attached at `pos`, or
// null if there is none. Lines are joined (gutter-stripped) until a blank line or the
// first `@tag` line, then the first sentence is extracted from that joined text; a
// docblock with no sentence terminator returns the whole joined text (capped).
//
// A node's leading trivia can contain MULTIPLE contiguous `/** */` blocks — e.g. a
// file header immediately followed (across only a blank line, which doesn't break
// trivia) by the first export's own JSDoc, when nothing else sits between them. To
// tell "the file header" from "an export's own doc" apart in that case: `nearest:
// true` (the default, used when looking up an export's own doc) takes the block
// CLOSEST to `pos` — the one actually attached to the declaration; `nearest: false`
// (used only for the file header itself) takes the block FARTHEST from `pos` — the
// first one in the file.
function firstDocLine(text, pos, { nearest = true } = {}) {
  const { ts } = activeTypescript()
  const ranges = ts.getLeadingCommentRanges(text, pos) || []
  const ordered = nearest ? [...ranges].reverse() : ranges
  for (const r of ordered) {
    const raw = text.slice(r.pos, r.end)
    if (!raw.startsWith('/**')) continue
    const rawLines = raw.replace(/^\/\*\*|\*\/$/g, '').split('\n').map((l) => l.replace(/^\s*\*\s?/, '').trimEnd())
    const joined = []
    for (const l of rawLines) {
      const trimmed = l.trim()
      if (!trimmed) { if (joined.length) break; else continue }
      if (trimmed.startsWith('@')) break
      joined.push(trimmed)
    }
    if (!joined.length) continue
    const text2 = joined.join(' ')
    const end = firstSentenceEnd(text2)
    const sentence = end === -1 ? text2 : text2.slice(0, end)
    return capText(sentence)
  }
  return null
}

function propsOf(fn) {
  const { ts } = activeTypescript()
  const p = fn.parameters?.[0]
  if (!p || !ts.isObjectBindingPattern(p.name)) return []
  return p.name.elements.map((e) => e.propertyName?.getText() ?? e.name.getText()).filter((n) => n !== '...' && !n.startsWith('...'))
}

const isCapitalised = (name) => typeof name === 'string' && /^[A-Z]/.test(name)
const isRelativeSpec = (spec) => spec === '.' || spec === '..' || spec.startsWith('./') || spec.startsWith('../')

// ── which files ──────────────────────────────────────────────────────────────────────

/** Each `inventory.dirs` entry that reads nothing: not a path, missing, or not a directory.
 *  `[{ dir, problem, message }]` — the sentences `dna inventory`, `dna similar` and
 *  `dna doctor` print. */
export function inventoryDirProblems(root, dirs) {
  const out = []
  for (const dir of Array.isArray(dirs) ? dirs : []) {
    if (typeof dir !== 'string' || !dir) { out.push({ dir, problem: 'is not a path', message: `inventory.dirs entry ${JSON.stringify(dir)} is not a path — nothing is read from it` }); continue }
    const st = fs.statSync(path.resolve(root, dir), { throwIfNoEntry: false })
    if (!st) out.push({ dir, problem: 'does not exist', message: `inventory.dirs entry "${dir}" does not exist — nothing is read from it` })
    else if (!st.isDirectory()) out.push({ dir, problem: 'is not a directory', message: `inventory.dirs entry "${dir}" is not a directory — nothing is read from it` })
  }
  return out
}

/**
 * The library's files: every `.js/.jsx/.ts/.tsx` under each `inventory.dirs` entry, up to
 * LIBRARY_MAX_DEPTH folders down (the depth `discoverDirs`/`discoverComponentDirs` use in
 * start.mjs), skipping hidden folders (covers `.git`), `node_modules`, `dist` and `build`.
 * A file reached by two entries is read once (by its real path); one that is too deep for
 * one entry but within the guard of another is read. A file deeper than the guard for every
 * entry is returned in `tooDeep`, never dropped unseen. A symbolic link to a folder is
 * followed (with a cycle guard on real paths); a link that leads back into a folder being
 * read, or to nothing, is returned in `linkSkips` (#331 review).
 * @returns {{ files: Array<{abs:string, rel:string, real:string}>, tooDeep: Array<{file:string, dir:string, real:string}>, linkSkips: Array<{file:string, reason:string, detail:string}>, missingDirs: ReturnType<typeof inventoryDirProblems> }}
 */
export function collectLibraryFiles(root, dirs) {
  const read = new Map() // real path → { abs, rel, real }
  const deep = new Map() // real path → { file, dir, real }, only while no entry reads it
  const linkSkips = []
  const missingDirs = inventoryDirProblems(root, dirs)
  const unreadable = new Set(missingDirs.map((p) => p.dir))
  for (const dir of Array.isArray(dirs) ? dirs : []) {
    if (unreadable.has(dir)) continue
    const walk = (absDir, relDir, depth, stack) => {
      // #405 — path order (core/path-order.mjs), not the file system's listing order: which of
      // two same-named components comes first, the order of the skipped lines, and which of two
      // spellings of one file (a link and its target) is the one read all follow this order
      for (const e of readdirSorted(absDir)) {
        const abs = path.join(absDir, e.name)
        const rel = path.join(relDir, e.name)
        let isDir = e.isDirectory()
        let isFile = e.isFile()
        if (e.isSymbolicLink()) {
          const st = fs.statSync(abs, { throwIfNoEntry: false })
          if (!st) { linkSkips.push({ file: rel, reason: 'broken-symlink', detail: 'a symbolic link whose target does not exist — not read' }); continue }
          isDir = st.isDirectory()
          isFile = st.isFile()
        }
        if (isDir) {
          if (SKIPPED_DIR(e.name)) continue
          const real = fs.realpathSync(abs)
          if (stack.includes(real)) { linkSkips.push({ file: rel, reason: 'symlink-cycle', detail: `a symbolic link back to ${path.relative(root, real) || '.'}, a folder already being read — not followed` }); continue }
          walk(abs, rel, depth + 1, [...stack, real])
          continue
        }
        if (!isFile || !LIBRARY_FILE.test(e.name)) continue
        const real = fs.realpathSync(abs)
        if (read.has(real)) continue
        if (depth > LIBRARY_MAX_DEPTH) { if (!deep.has(real)) deep.set(real, { file: rel, dir, real }); continue }
        read.set(real, { abs, rel, real })
        deep.delete(real) // too deep for an earlier entry, read by this one
      }
    }
    const absDir = path.resolve(root, dir)
    walk(absDir, dir, 0, [fs.realpathSync(absDir)])
  }
  const files = [...read.values()]
  const tooDeep = [...deep.values()]
  return { files, tooDeep, linkSkips, missingDirs }
}

// ── what one file exports ────────────────────────────────────────────────────────────

const hasModifier = (node, kind) => !!node.modifiers?.some((m) => m.kind === kind)

/** The expression under parentheses, `as`, `satisfies`, `<T>x` and `x!`. */
function unwrapExpression(expr) {
  const { ts } = activeTypescript()
  let e = expr
  for (;;) {
    if (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isNonNullExpression(e) || (ts.isTypeAssertionExpression && ts.isTypeAssertionExpression(e)) || (ts.isSatisfiesExpression && ts.isSatisfiesExpression(e))) e = e.expression
    else return e
  }
}

/** A class is a component when it has a `render` method — the one member every class
 *  component has, whatever it extends. */
function classShape(node) {
  const { ts } = activeTypescript()
  const render = node.members?.find((m) => ts.isMethodDeclaration(m) && m.name && m.name.getText() === 'render')
  return render ? { type: 'class', node, render } : null
}

/**
 * Parses `abs` and lists what it exports. Throws JsTsParseError for a file `parseDiagnostics`
 * rejects or one whose props hold a reserved word (#111). Returns:
 *   items: in source order, each `{ entry }` (listed) or `{ pending }` (a relative
 *     re-export, resolved by `readLibrary` once every file is read);
 *   table: exported name → `{ entry }` | `{ pending }` | `{ type: true }` | `{ skipped: true }`;
 *   stars: relative `export * from` specifiers to follow;
 *   skips: this file's export-level skips.
 */
function analyseFile(abs, rel) {
  const { ts } = activeTypescript()
  const src = readProjectText(abs)
  // #331 review — the grammar of the file's own extension: a `.ts` file is not TSX (in TSX
  // `<T>(x: T) => x` and `<any>x` are JSX, and a valid file would be a false parse error)
  const sf = parsedSourceFile(ts, rel, src, scriptKindOf(rel)) // #521: parsed once per run
  // Issue #111 (fabrication class, bug 2) — same shape issue #105 fixed in
  // `readJsTs` (core/reader-jsts.mjs): `ts.createSourceFile()` is error-tolerant by
  // design and never throws on malformed input, it recovers and keeps parsing. A broken
  // `.tsx`'s recovered AST must never be harvested and published as a real inventory
  // entry. Reuses #105's researched signal (`sf.parseDiagnostics`, populated during
  // parsing alone, before any binding/type-checking phase — see reader-jsts.mjs's
  // `readJsTs` for the full research note on why this is the right, if
  // internal-and-unguaranteed, signal) and #105's own error type so a broken file is
  // reported the same way here as it already is in `dna check`.
  const diags = sf.parseDiagnostics
  if (Array.isArray(diags) && diags.length) {
    const first = diags[0]
    const firstMessage = typeof first.messageText === 'string' ? first.messageText : first.messageText?.messageText ?? 'syntax error'
    throw new JsTsParseError(rel, diags.length, firstMessage)
  }
  const header = sf.statements[0] ? firstDocLine(src, sf.statements[0].pos, { nearest: false }) : null
  // Issue #167 — an export's own JSDoc always wins over the file header; when there is
  // no own JSDoc, the file header is the fallback and the caller (runInventory) needs
  // to know which happened so it can show the header once per file instead of
  // repeating it for every export that fell back to it.
  const describe = (...ownPositions) => {
    for (const pos of ownPositions) {
      if (pos == null) continue
      const own = firstDocLine(src, pos)
      if (own) return { useWhen: own, descriptionSource: 'own' }
    }
    if (header) return { useWhen: header, descriptionSource: 'file' }
    return { useWhen: '', descriptionSource: 'none' }
  }
  const kindName = (node) => ts.SyntaxKind[node.kind]

  // Top-level declarations and imports, for `export { X }` / `export default X` /
  // `export const Y = X` to look a name up in.
  const locals = new Map() // name → { node, stmt, kind: 'fn'|'class'|'var'|'type'|'other' }
  const imports = new Map() // local name → { module, imported }
  for (const s of sf.statements) {
    if (ts.isFunctionDeclaration(s) && s.name) locals.set(s.name.text, { node: s, stmt: s, kind: 'fn' })
    else if (ts.isClassDeclaration(s) && s.name) locals.set(s.name.text, { node: s, stmt: s, kind: 'class' })
    else if (ts.isVariableStatement(s)) { for (const d of s.declarationList.declarations) if (ts.isIdentifier(d.name)) locals.set(d.name.text, { node: d, stmt: s, kind: 'var' }) }
    else if (ts.isInterfaceDeclaration(s) || ts.isTypeAliasDeclaration(s)) locals.set(s.name.text, { node: s, stmt: s, kind: 'type' })
    else if ((ts.isEnumDeclaration(s) || ts.isModuleDeclaration(s)) && s.name && ts.isIdentifier(s.name)) locals.set(s.name.text, { node: s, stmt: s, kind: 'other' })
    else if (ts.isImportDeclaration(s) && ts.isStringLiteral(s.moduleSpecifier) && s.importClause && !s.importClause.isTypeOnly) {
      const module = s.moduleSpecifier.text
      const c = s.importClause
      if (c.name) imports.set(c.name.text, { module, imported: 'default' })
      if (c.namedBindings && ts.isNamespaceImport(c.namedBindings)) imports.set(c.namedBindings.name.text, { module, imported: '*' })
      else if (c.namedBindings) for (const el of c.namedBindings.elements) if (!el.isTypeOnly) imports.set(el.name.text, { module, imported: (el.propertyName ?? el.name).text })
    }
  }

  // #3: what a call that never returns a component makes (`NON_COMPONENT_CALLS`), or null. The call is
  // followed to the name it starts from: `z.object({…}).strict()` to `z`, `createStore()(fn)` to
  // `createStore`, and `Base.extend({…})` through this file's own `const Base = z.object({…})`.
  const schemaOf = new Map() // a local name → the schema (or null) a method called on it gives
  const nonComponent = (call) => {
    const through = []
    const result = startOf(call, through)
    for (const name of through) schemaOf.set(name, result?.schema ? result : null)
    // a method of a schema gives a schema; what a store's or a context's gives is not known
    return through.length && !result?.schema ? null : result
  }
  const startOf = (call, through) => {
    for (let e = call, member = null; ;) {
      e = unwrapExpression(e)
      if (ts.isCallExpression(e)) { e = e.expression; member = null; continue }
      if (ts.isPropertyAccessExpression(e)) { member = e.name.text; e = e.expression; continue }
      if (!ts.isIdentifier(e)) return null
      const local = locals.get(e.text)
      if (local) {
        if (member && schemaOf.has(e.text)) return schemaOf.get(e.text)
        const init = local.kind === 'var' && local.node.initializer ? unwrapExpression(local.node.initializer) : null
        if (!member || !init || !ts.isCallExpression(init) || through.includes(e.text)) return null
        through.push(e.text)
        e = init
        continue
      }
      const imp = imports.get(e.text)
      if (!imp) return null
      const from = packageOf(imp.module)
      if (SCHEMA_PACKAGES.has(from)) return { schema: true, what: `a schema built with ${imp.module}` }
      const name = imp.imported === 'default' || imp.imported === '*' ? member : member ? null : imp.imported
      const known = NON_COMPONENT_CALLS.get(name)
      return known?.from.has(from) ? { what: `${known.what} made with ${name} from ${imp.module}` } : null
    }
  }

  // What an expression's value is: a component shape, a re-export, a known other thing
  // (`{ nonComponent }`, #3), or none of these (`{ unrecognised }`).
  const classify = (expr, seen = new Set()) => {
    const e = unwrapExpression(expr)
    if (ts.isArrowFunction(e) || ts.isFunctionExpression(e)) return { shape: { type: 'fn', node: e }, props: propsOf(e) }
    if (ts.isCallExpression(e)) { const other = nonComponent(e); return other ? { nonComponent: other.what } : { shape: { type: 'call', node: e }, props: [] } }
    if (ts.isClassExpression(e)) { const c = classShape(e); return c ? { shape: c, props: [] } : { unrecognised: kindName(e) } }
    if (ts.isIdentifier(e)) return lookup(e.text, seen)
    if (ts.isPropertyAccessExpression(e)) {
      let root = e
      while (ts.isPropertyAccessExpression(root)) root = root.expression
      const rest = e.getText().slice(root.getText().length + 1)
      if (ts.isIdentifier(root) && imports.has(root.text)) {
        const imp = imports.get(root.text)
        return { reexport: { source: imp.module, sourceName: imp.imported === '*' ? rest : `${imp.imported}.${rest}` } }
      }
      // a member of something declared here: the expression as written; of nothing declared
      // or imported here: not invented as a source (#331 review)
      if (ts.isIdentifier(root) && !locals.has(root.text)) return { unrecognised: `${kindName(e)} of ${root.text}, which is not declared or imported in this file` }
      return { reexport: { source: e.getText() } }
    }
    return { unrecognised: kindName(e) }
  }
  // A name used in this file: its local declaration's shape, or the import it comes from.
  const lookup = (name, seen = new Set()) => {
    if (seen.has(name)) return { unrecognised: `circular alias ${name}` }
    seen.add(name)
    const local = locals.get(name)
    if (local) {
      if (local.kind === 'fn') return { shape: { type: 'fn', node: local.node }, props: propsOf(local.node), stmt: local.stmt }
      if (local.kind === 'class') { const c = classShape(local.node); return c ? { shape: c, props: [], stmt: local.stmt } : { unrecognised: kindName(local.node) } }
      if (local.kind === 'type') return { type: true }
      if (local.kind === 'var') {
        if (!local.node.initializer) return { unrecognised: 'a declaration with no initializer' }
        const r = classify(local.node.initializer, seen)
        return r.shape ? { ...r, stmt: r.stmt ?? local.stmt } : r
      }
      return { unrecognised: kindName(local.node) }
    }
    const imp = imports.get(name)
    if (imp) return { reexport: { source: imp.module, sourceName: imp.imported } }
    // #331 review — `export { Phantom }` with nothing behind it: named, never an invented re-export
    return { unrecognised: `${name} is not declared or imported in this file` }
  }

  const items = []
  const table = new Map()
  const stars = []
  const skips = []
  const listedByShape = new Map() // shape node → Set of names already listed for it
  const skip = (name, reason, detail) => { skips.push({ file: rel, reason, detail, ...(name ? { name } : {}) }); if (name) table.set(name, { skipped: reason }) }
  const unrecognised = (name, what) => skip(name, 'unrecognised-export', `${name} — exported and capitalised, but not a component shape dna reads (${what}); not listed`)

  // One exported binding: `listName` is what the inventory calls it, `exportName` the
  // name other modules import (`default` for a default export).
  const addBinding = (exportName, listName, resolved, positions) => {
    if (resolved.type) { table.set(exportName, { type: true }); return }
    if (resolved.nonComponent) { if (table.get(listName)?.skipped !== NOT_A_COMPONENT) skip(listName, NOT_A_COMPONENT, `${listName}: ${resolved.nonComponent}, not a component; not listed`); if (exportName !== listName) table.set(exportName, { skipped: NOT_A_COMPONENT }); return }
    if (resolved.unrecognised) { unrecognised(listName, resolved.unrecognised); return }
    if (resolved.shape) {
      const node = resolved.shape.node
      const names = listedByShape.get(node) ?? new Set()
      if (names.has(listName)) { table.set(exportName, table.get(listName) ?? { skipped: true }); return } // `export function X` + `export default X`: one entry
      names.add(listName)
      listedByShape.set(node, names)
      const entry = { name: listName, props: resolved.props, ...describe(...positions), path: rel, kind: 'component' }
      Object.defineProperty(entry, 'shape', { value: resolved.shape, enumerable: false })
      items.push({ entry })
      table.set(exportName, { entry })
      return
    }
    const { source, sourceName } = resolved.reexport
    const info = { name: listName, props: [], ...describe(...positions), path: rel, kind: 're-export', source, ...(sourceName ? { sourceName } : {}) }
    // followed only by a plain export name: a namespace (`*`) or a member path (`Ns.Item`)
    // is listed with its source as written
    if (isRelativeSpec(source) && (sourceName == null || (sourceName !== '*' && !sourceName.includes('.')))) {
      const pending = { ...info, spec: source, imported: sourceName ?? 'default' }
      items.push({ pending })
      table.set(exportName, { pending })
      return
    }
    items.push({ entry: info })
    table.set(exportName, { entry: info })
  }

  for (const s of sf.statements) {
    const exported = hasModifier(s, ts.SyntaxKind.ExportKeyword)
    const isDefault = hasModifier(s, ts.SyntaxKind.DefaultKeyword)
    if (exported && ts.isFunctionDeclaration(s)) {
      if (!s.name) { if (isDefault) unrecognised('default', 'a default-exported function with no name'); continue }
      if (!isCapitalised(s.name.text)) continue
      addBinding(isDefault ? 'default' : s.name.text, s.name.text, { shape: { type: 'fn', node: s }, props: propsOf(s) }, [s.pos])
    } else if (exported && ts.isClassDeclaration(s)) {
      if (!s.name) { if (isDefault) unrecognised('default', 'a default-exported class with no name'); continue }
      if (!isCapitalised(s.name.text)) continue
      const c = classShape(s)
      addBinding(isDefault ? 'default' : s.name.text, s.name.text, c ? { shape: c, props: [] } : { unrecognised: 'ClassDeclaration with no render method' }, [s.pos])
    } else if (exported && ts.isVariableStatement(s)) {
      for (const d of s.declarationList.declarations) {
        if (!ts.isIdentifier(d.name)) {
          // #331 review — `export const { Alpha, Beta } = obj`: each capitalised name is named
          const names = []
          const walkPattern = (p) => { for (const el of p.elements) { if (ts.isOmittedExpression(el)) continue; if (ts.isIdentifier(el.name)) names.push(el.name.text); else walkPattern(el.name) } }
          walkPattern(d.name)
          for (const n of names) if (isCapitalised(n)) unrecognised(n, 'a destructured binding')
          continue
        }
        const name = d.name.text
        if (!isCapitalised(name)) continue
        if (!d.initializer) { unrecognised(name, 'a declaration with no initializer'); continue }
        addBinding(name, name, classify(d.initializer, new Set([name])), [s.pos])
      }
    } else if (exported && (ts.isInterfaceDeclaration(s) || ts.isTypeAliasDeclaration(s))) {
      table.set(s.name.text, { type: true })
    } else if (exported && (ts.isEnumDeclaration(s) || ts.isModuleDeclaration(s)) && s.name && ts.isIdentifier(s.name)) {
      if (isCapitalised(s.name.text)) unrecognised(s.name.text, kindName(s))
    } else if (ts.isExportAssignment(s) && !s.isExportEquals) {
      const e = unwrapExpression(s.expression)
      if (ts.isIdentifier(e)) {
        if (isCapitalised(e.text)) { const r = lookup(e.text); addBinding('default', e.text, r, [r.stmt?.pos, s.pos]) }
      } else {
        // #331 review — any other default export (`L.Button`, a tagged template, an object,
        // a call) has no name to list it by: named, never dropped
        unrecognised('default', `a default export with no name (${kindName(e)})`)
      }
    } else if (ts.isExportDeclaration(s) && !s.isTypeOnly) {
      const spec = s.moduleSpecifier && ts.isStringLiteral(s.moduleSpecifier) ? s.moduleSpecifier.text : null
      if (!s.exportClause) { // export * from '…'
        if (spec == null) continue
        if (isRelativeSpec(spec)) stars.push({ spec })
        else skip(null, 'unexpanded-star-export', `export * from "${spec}" — not expanded: a package's whole export list is not read; name its components with export { … } from "${spec}" to list them`)
        continue
      }
      if (ts.isNamespaceExport(s.exportClause)) { // export * as NS from '…'
        const name = s.exportClause.name.text
        if (isCapitalised(name) && spec != null) addBinding(name, name, { reexport: { source: spec, sourceName: '*' } }, [s.pos])
        continue
      }
      const els = s.exportClause.elements
      for (const el of els) {
        if (el.isTypeOnly) continue
        const exportName = el.name.text
        const localName = (el.propertyName ?? el.name).text
        const listName = exportName === 'default' ? localName : exportName
        if (!isCapitalised(listName)) continue
        const positions = [el.pos, els.length === 1 ? s.pos : null]
        if (spec != null) { addBinding(exportName, listName, { reexport: { source: spec, sourceName: localName } }, positions); continue }
        const r = lookup(localName)
        addBinding(exportName, listName, r, [r.stmt?.pos, ...positions])
      }
    }
  }
  // Second, independent signal (issue #111): a prop name that's a reserved word is not a
  // legitimate identifier — it's the shape a parser-recovery artifact takes even on a file
  // whose `parseDiagnostics` came back empty. Treat it the same as a diagnosed parse error:
  // report the whole file as skipped, don't publish a degenerate entry with one prop
  // quietly dropped.
  for (const { entry } of items) {
    const bad = entry?.props.find((p) => RESERVED_WORDS.has(p))
    if (bad) throw new JsTsParseError(rel, 1, `parser-recovery artifact: prop name "${bad}" is a reserved word, not a real identifier (in ${entry.name})`)
  }
  return { rel, items, table, stars, skips }
}

// ── the whole library ────────────────────────────────────────────────────────────────

/**
 * Reads the library under `dirs` — the one reading `dna inventory` and `dna similar` share.
 * Needs `activeTypescript()` to be usable (callers check first).
 * @returns {{ entries: object[], skips: Array<{file:string, reason:string, detail:string, name?:string}>, missingDirs: ReturnType<typeof inventoryDirProblems>, files: Array<{abs:string, rel:string}> }}
 *   `entries` in file order, then source order (the inventory sorts them by name; similar
 *   keeps this order). A `component` entry carries its AST (`shape`, not enumerable, so it
 *   never reaches JSON).
 */
export function readLibrary(root, dirs) {
  const { files, tooDeep, linkSkips, missingDirs } = collectLibraryFiles(root, dirs)
  const byAbs = new Map(files.map((f) => [f.abs, f]))
  const byReal = new Map(files.map((f) => [f.real, f]))
  const analysed = new Map() // abs → analyseFile result
  const skips = []
  for (const f of files) {
    try {
      const a = analyseFile(f.abs, f.rel)
      analysed.set(f.abs, a)
      skips.push(...a.skips)
    } catch (e) {
      skips.push({ file: f.rel, reason: e instanceof JsTsParseError ? 'parse-error' : 'error', detail: e.message })
    }
  }

  // A relative specifier → the library file it names, the way a bundler would look
  // (`./x`, `./x.tsx`…, `./x/index.tsx`…, and `./x.js` written for `./x.ts`). A file the
  // walk read through another path (a symbolic link) is found by its real path.
  const locate = (fromAbs, spec) => {
    const base = path.resolve(path.dirname(fromAbs), spec)
    const candidates = [base]
    const js = /\.(?:m?js|jsx|cjs)$/.exec(base)
    if (js) { const stem = base.slice(0, -js[0].length); candidates.push(stem + '.ts', stem + '.tsx') }
    for (const ext of RESOLVE_EXTS) candidates.push(base + ext)
    for (const ext of RESOLVE_EXTS) candidates.push(path.join(base, 'index' + ext))
    for (const c of candidates) if (byAbs.has(c)) return { file: byAbs.get(c) }
    for (const c of candidates) {
      if (!fs.statSync(c, { throwIfNoEntry: false })?.isFile()) continue
      const real = fs.realpathSync(c)
      return byReal.has(real) ? { file: byReal.get(real) } : { outside: path.relative(root, c) }
    }
    return { missing: true }
  }

  const laterSkips = []
  const cyclesNamed = new Set()
  const nameCycle = (stack, abs) => {
    const loop = stack.slice(stack.indexOf(abs))
    const key = [...loop].sort().join('\0')
    if (cyclesNamed.has(key)) return
    cyclesNamed.add(key)
    const relOf = (a) => byAbs.get(a).rel
    laterSkips.push({ file: relOf(loop[loop.length - 1]), reason: 'star-export-cycle', detail: `export * chain leads back to itself (${[...loop, abs].map(relOf).join(' → ')}) — followed once` })
  }
  const alsoExportedFrom = (entry, rel) => {
    if (entry.path === rel) return
    if (!entry.alsoExportedFrom) entry.alsoExportedFrom = []
    if (!entry.alsoExportedFrom.includes(rel)) entry.alsoExportedFrom.push(rel)
  }

  // name exported by file `abs` → the entry it ends at (null: not exported). `stack` holds
  // the files followed through `export *`, for cycle protection. A name that is itself a
  // relative re-export in that file ends at whatever that re-export settled as — its own
  // listed entry, or the entry it was folded into — so a re-export of a re-export is never
  // counted twice (#331 review).
  const resolveExport = (abs, name, stack = []) => {
    const a = analysed.get(abs)
    if (!a) return { unread: true } // the file is in the skip report (parse error)
    if (stack.includes(abs)) { nameCycle(stack, abs); return null }
    const own = a.table.get(name)
    if (own?.entry) return { entry: own.entry }
    if (own?.pending) {
      const s = settle(abs, own.pending)
      if (s.listed || s.folded) return { entry: s.listed ?? s.folded }
      const pr = own.pending.result
      if (pr?.type) return { type: true }
      if (pr?.skipped) return { skipped: a.rel, reason: pr.reason }
      if (pr === null) return { skipped: a.rel }
      return null
    }
    if (own?.type) return { type: true }
    if (own) return { skipped: a.rel, reason: own.skipped } // a binding the skip report already names
    if (name === 'default') return null // `export *` never re-exports a default
    for (const star of a.stars) {
      const at = locate(abs, star.spec)
      if (!at.file) continue
      const r = resolveExport(at.file.abs, name, [...stack, abs])
      if (r) return r
    }
    return null
  }
  const resolvePending = (abs, p) => {
    if (p.result !== undefined) return p.result
    const at = locate(abs, p.spec)
    p.result = at.file ? resolveExport(at.file.abs, p.imported, [abs]) : { notInLibrary: at }
    return p.result
  }
  // What one relative re-export of file `abs` becomes: `{ listed }` (an entry of its own),
  // `{ folded }` (a barrel: named on the entry it re-exports), or `{ dropped }` (a type, or
  // named in the skip report). Settled once; a named re-export cycle is dropped, and named.
  const settled = new Map()
  const settling = new Set()
  const settle = (abs, p) => {
    if (settled.has(p)) return settled.get(p)
    if (settling.has(p)) return { dropped: true }
    settling.add(p)
    const rel = analysed.get(abs).rel
    const r = resolvePending(abs, p)
    const { spec, imported, result, ...info } = p
    let out
    if (r?.entry && r.entry.name === p.name) { alsoExportedFrom(r.entry, rel); out = { folded: r.entry } } // listed where it lives
    else if (r?.type) out = { dropped: true } // a type re-exported without `type`: not a value binding
    else if (r?.skipped) {
      const known = r.reason === NOT_A_COMPONENT // #3
      laterSkips.push({ file: rel, reason: known ? NOT_A_COMPONENT : 'unrecognised-export', detail: `${p.name} — re-exports "${imported}" from "${spec}" (${r.skipped}), which is ${known ? 'not a component' : 'not listed either'} (see its skip); not listed`, name: p.name })
      out = { dropped: true }
    } else if (r === null) {
      laterSkips.push({ file: rel, reason: 'unrecognised-export', detail: `${p.name} — re-exports "${imported}" from "${spec}", which does not export it as a value; not listed`, name: p.name })
      out = { dropped: true }
    } else {
      const target = r?.entry
      const resolvesTo = target?.kind === 'component' ? target.path : target?.resolvesTo
      // #331 review — a re-export whose file is not read says so
      const where = r?.notInLibrary
        ? (r.notInLibrary.outside ? { target: 'outside', targetPath: r.notInLibrary.outside } : { target: 'missing' })
        : r?.unread ? { target: 'not-read' } : {}
      out = { listed: { ...info, ...(resolvesTo ? { resolvesTo } : {}), ...where } }
    }
    settling.delete(p)
    settled.set(p, out)
    return out
  }
  // every name file `abs` exports through `export *`, followed (for `alsoExportedFrom`)
  const starNames = (abs, stack = []) => {
    const out = new Map()
    const a = analysed.get(abs)
    if (!a) return out
    if (stack.includes(abs)) { nameCycle(stack, abs); return out }
    for (const star of a.stars) {
      const at = locate(abs, star.spec)
      if (!at.file) continue
      const t = analysed.get(at.file.abs)
      if (!t) continue
      for (const [n, ref] of t.table) {
        if (n === 'default' || out.has(n) || a.table.has(n)) continue
        if (ref.entry) out.set(n, ref.entry)
        else if (ref.pending) { const s = settle(at.file.abs, ref.pending); const e = s.listed ?? s.folded; if (e) out.set(n, e) }
      }
      for (const [n, e] of starNames(at.file.abs, [...stack, abs])) if (!out.has(n) && !a.table.has(n)) out.set(n, e)
    }
    return out
  }

  const entries = []
  for (const f of files) {
    const a = analysed.get(f.abs)
    if (!a) continue
    // relative `export *`: a specifier with no library file to follow is named
    for (const star of a.stars) {
      const at = locate(f.abs, star.spec)
      if (at.outside) laterSkips.push({ file: f.rel, reason: 'unexpanded-star-export', detail: `export * from "${star.spec}" — leads to ${at.outside}, outside inventory.dirs; not followed` })
      else if (at.missing) laterSkips.push({ file: f.rel, reason: 'unexpanded-star-export', detail: `export * from "${star.spec}" — no file to follow (looked for ${star.spec} with ${RESOLVE_EXTS.join('/')} and an index file)` })
    }
    for (const it of a.items) {
      if (it.entry) { entries.push(it.entry); continue }
      const s = settle(f.abs, it.pending)
      if (s.listed) entries.push(s.listed)
    }
    for (const [, entry] of starNames(f.abs)) alsoExportedFrom(entry, f.rel)
  }
  for (const t of tooDeep) laterSkips.push({ file: t.file, reason: 'too-deep', detail: `more than ${LIBRARY_MAX_DEPTH} folders below inventory.dirs entry "${t.dir}" — not read` })
  laterSkips.push(...linkSkips)
  // every file the walk found under the dirs, read or too deep, by real path — what `dna
  // similar` treats as library (never a candidate), whatever spelling a dirs entry has
  const libraryPaths = new Set([...files.map((f) => f.real), ...tooDeep.map((t) => t.real)])
  return { entries, skips: [...skips, ...laterSkips], missingDirs, files, libraryPaths }
}

/** The JSX-bearing body of a `component` entry for `dna similar`: a function's body, the
 *  function a call wraps (`forwardRef(fn)`, `memo(forwardRef(fn))` — unwrapped to the
 *  shape inside), or a class's `render`. Null when there is none to read. */
export function shapeBodyOf(entry) {
  const { ts } = activeTypescript()
  const shape = entry.shape
  if (!shape) return null
  if (shape.type === 'fn') return shape.node.body ?? null
  if (shape.type === 'class') return shape.render.body ?? null
  if (shape.type === 'call') {
    let e = shape.node
    while (e && ts.isCallExpression(e)) e = e.arguments[0] ? unwrapExpression(e.arguments[0]) : null
    return e && (ts.isArrowFunction(e) || ts.isFunctionExpression(e)) ? e.body : null
  }
  return null
}
