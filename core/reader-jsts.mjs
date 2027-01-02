/**
 * Issue #586 — the JS/TS file reader (`.js .jsx .ts .tsx .mjs .cjs .mts .cts`): JS/TS syntax only.
 * It parses the file (once per run, core/parse-cache.mjs), walks its AST once, and hands the
 * style material it finds to the style dialects (core/dialects.mjs) that read it here. It knows
 * no styling system: what a class or a style key means is a dialect's.
 *
 * Material it finds (`finds`), in source order, node by node:
 *   class-string   the tokens of one class string: every `className` / `class` attribute and,
 *                  #473, every imported `cva(…)` / `tv(…)` call and `classHelpers` call
 *                  (core/class-names.mjs `classStringReader`; #5: `*ClassName`, `*Class` and
 *                  `classAttributes` props too). Styling: `unread` when no
 *                  dialect reads it. `at` is the string's own line (#470).
 *   object-entry   `{ key, text, literal }`: an object property whose name is an identifier or
 *                  a string, and whose value is a string, a template literal without
 *                  substitutions (`literal: 'template'`) or a number. Not styling by itself.
 *   import         `{ module, named: [{ name, at }] }`: an import declaration from a string
 *                  module, not type-only, with named imports; each value named import with its
 *                  imported name and line. Not styling by itself.
 *   #587 — the CSS-in-JS styling (core/css-in-js.mjs: which library, by what the identifier is
 *   imported from). Material `{ library, label, names? }` — the library and what the construct
 *   is (`styled-components template`, `MUI sx prop`, `Chakra style props` with the prop
 *   `names`); no value. Styling: `unread` when no dialect reads it, its reason naming the label.
 *   `at` is the construct's line.
 *   style-template  a tagged template of CSS (`styled.div`…``, `css`…``, `keyframes`…``)
 *   style-call      a call holding style objects (`styled(X)({…})`, Emotion / Panda `css({…})`,
 *                   vanilla-extract `style({…})` / `recipe({…})`, Panda `cva({…})`)
 *   style-prop      JSX style props (`sx`, `css`, Chakra / Mantine / Panda style props)
 * `typescript` 5 is a dependency of dna (#753). Absent OR present-but-API-incompatible, in a broken
 * install (core/ts-capability.mjs) → this reader is unavailable (`unavailable()` names why) and
 * resolution degrades to CSS-only. Issue #330 — WHICH typescript is the running
 * command's (`activeTypescript()`: the project's own first, then dna's), looked up per project
 * root, never at module load.
 */
import { activeTypescript, scriptKindOf } from './ts-capability.mjs'
import { parsedSourceFile } from './parse-cache.mjs'
import { classStringReader, forEachFileClassString } from './class-names.mjs'
// Issue #519 — the one key a fact carries its reading under (core/fact.mjs imports nothing)
import { DETAIL } from './fact.mjs'
// Issue #570 — a TS/JS theme object's definitions, read statically (the reading the TS theme system
// source declares from: one reading, so the two cannot disagree)
import { readTsThemes, onDefinitionLine, mayHoldTheme, THEME_DEFINITION, themeCallDefinitionLines, THEME_CALL_DEFINITION } from './ts-theme.mjs'
// #587 — the CSS-in-JS styling of the file, found by syntax and import source (never read)
import { cssInJsFinder } from './css-in-js.mjs'

/** Thrown by `readJsTs` when the parser itself flags the source as broken — callers
 *  (lint.mjs's coverage accounting) catch this and record a `parse-error` skip instead
 *  of letting a malformed file silently produce zero IR items (indistinguishable from a
 *  legitimately-empty file — see the comment below on why that heuristic was rejected). */
export class JsTsParseError extends Error {
  constructor(file, diagnosticCount, firstMessage) {
    super(`${file}: ${diagnosticCount} syntax error(s) — ${firstMessage}`)
    this.name = 'JsTsParseError'
    this.file = file
  }
}

/**
 * The class strings of a JS/TS source file the JS/TS resolver reads classes from, handed to
 * `onString({ node, line, tokens, merge, plus })` in the order it reads them — the one walk
 * (`forEachClassString`, core/class-names.mjs, read file-wide by `classStringReader`: every
 * `className` / `class` attribute and, #473, every imported `cva(…)` / `tv(…)` call, with the
 * `classHelpers` of `model`). The resolver's items, `dna check --fix`'s sites (core/fix.mjs,
 * #369) and `unknown-utility`'s class strings (#368) all come from it, so they can never
 * disagree about which strings hold the classes a finding is about.
 * #470 — before 0.2.28 this walk followed only the FIRST child below each node (its callback
 * returned a truthy value, which stops `forEachChild`), so `cn()` arguments, both branches of a
 * conditional, `clsx({…})` keys and the strings inside `${…}` were never read by the IR rules.
 */
export function fileClassStrings(ts, sf, opts, onString) {
  // #518 — `opts` is `readerOpts(model)` (core/resolvers.mjs) or the model itself: only what `classReaderOpts` names is read
  return forEachFileClassString(ts, sf, classReaderOpts(opts), onString)
}

/** What `classStringReader` is told of the reader settings: one place, so the check and `--fix` agree. */
const classReaderOpts = (opts) => ({ helpers: opts?.classHelpers, variantModules: opts?.variantModules, attributes: opts?.classAttributes, classPrefix: opts?.classPrefix })

function readJsTs(file, src, opts, dialects) {
  const { ts } = activeTypescript()
  const sf = parsedSourceFile(ts, file, src, scriptKindOf(file)) // #521: parsed once per run
  // Real parse-error signal, researched for this issue: `ts.createSourceFile()` is
  // error-tolerant BY DESIGN — it never throws on malformed input, it produces a
  // degenerate-but-valid AST node so editors/language-service callers that build a
  // SourceFile per keystroke don't crash on every incomplete edit. That tolerance is
  // exactly the problem here: a broken `.tsx` silently parses to near-nothing, yielding
  // zero IR items — byte-identical output to a file that legitimately has no
  // design-relevant code. "zero IR items" is therefore NOT usable as the parse-error
  // signal (a fabricated heuristic that would flag every clean-but-empty file too).
  //
  // The real signal: the `SourceFile` object returned by a bare `createSourceFile()`
  // call (no `ts.Program`, no binder, no type-checker) carries a `parseDiagnostics`
  // array — populated purely during parsing, before any binding/type-checking phase.
  // Verified directly against the installed `typescript` 5.9.3: empty array on valid
  // source, non-empty (with real message text) on syntactically broken source. This is
  // the ONLY working signal available without building a full `ts.Program` — the public,
  // documented API (`ts.getSyntacticDiagnostics`) requires a `Program`, which needs a
  // full `ts.LanguageService`/compiler host setup per file — expensive (real perf cost,
  // multiplied by every file in a scan) and out of proportion to what this package does
  // (a single-file, no-typecheck IR extraction).
  //
  // REAL CONSTRAINT, documented per the issue's request: `parseDiagnostics` is an
  // INTERNAL, UNDOCUMENTED property of the TypeScript compiler API — not covered by
  // semver, not guaranteed to exist in every future TS version. If a future TypeScript
  // release renames or removes it, this degrades to `undefined`/non-array, which the
  // check below treats as "no signal available" (skips detection silently rather than
  // crashing or fabricating a false positive) — never a guess. Revisit this if/when a
  // cheaper public diagnostics API without a full Program ever ships.
  const diags = sf.parseDiagnostics
  if (Array.isArray(diags) && diags.length) {
    const first = diags[0]
    const firstMessage = typeof first.messageText === 'string' ? first.messageText : first.messageText?.messageText ?? 'syntax error'
    throw new JsTsParseError(file, diags.length, firstMessage)
  }
  const facts = []
  // #586 — styling material no dialect reads (core/dialects.mjs); #587 — the CSS-in-JS styling
  const unread = []
  // #368 — the class strings of each className, for unknown-utility / contradicting-utilities
  // (core/utility-classes.mjs): beside the facts, never one of them
  const classStrings = []
  // #470 — each class at its own string's line (a `cn(` written over several lines puts
  // each argument's findings on that argument's line). #473 — the one reader of the file's
  // class strings: `className` / `class` attributes and imported `cva(…)` / `tv(…)` calls
  // anywhere, called node by node from the walk below so the items keep their source order.
  const reader = classStringReader(ts, sf, classReaderOpts(opts), ({ line, tokens, merge, mergeUnknown, guessed }) => {
    if (tokens.length) { const at = { file, line }; if (!dialects.read('class-string', tokens, at, opts, facts)) unread.push(dialects.unread('class-string', at)) }
    // #473 review — `mergeUnknown`: a `classHelpers` name not known to merge (contradicting-utilities
    // then reports only two classes setting exactly the same properties, naming no winner)
    // #5: `guessed`, a class string of a `*Class` prop: unknown-utility does not judge its names
    if (tokens.length) classStrings.push({ line, tokens, merge, ...(mergeUnknown ? { mergeUnknown } : {}), ...(guessed ? { guessed } : {}) })
  })
  const lineOf = (n) => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1
  // a node's `{ file, line }`, its line found only when a dialect reads it (most entries are no style)
  const atOf = (n) => ({ file, get line() { return lineOf(n) } })
  // the kinds no dialect reads here and that are no styling by themselves are not even collected
  const readsEntries = dialects.reads('object-entry'), readsImports = dialects.reads('import')
  // #587 — null when the file imports from no CSS-in-JS library: nothing more is asked of the walk
  const cssInJs = cssInJsFinder(ts, sf)
  const visit = (node) => {
    reader.at(node)
    const styling = cssInJs?.at(node)
    if (styling) for (const s of styling) { const at = atOf(s.node); if (!dialects.read(s.kind, s.material, at, opts, facts)) unread.push(dialects.unread(s.kind, at, s.material)) }
    if (readsEntries && ts.isPropertyAssignment(node) && node.name && (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name))) {
      const init = node.initializer
      const literal = ts.isStringLiteral(init) ? 'string' : ts.isNumericLiteral(init) ? 'number' : ts.isNoSubstitutionTemplateLiteral(init) ? 'template' : null
      if (literal) dialects.read('object-entry', { key: node.name.text, text: init.text, literal }, atOf(node), opts, facts)
    }
    if (readsImports && ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)
        && node.importClause && !node.importClause.isTypeOnly && node.importClause.namedBindings && ts.isNamedImports(node.importClause.namedBindings)) {
      const named = []
      for (const el of node.importClause.namedBindings.elements) if (!el.isTypeOnly) named.push({ name: (el.propertyName ?? el.name).text, at: atOf(el) })
      dialects.read('import', { module: node.moduleSpecifier.text, named }, atOf(node), opts, facts)
    }
    node.forEachChild(visit)
  }
  visit(sf)
  // #570 — the learned engine's reading (`opts.themes`, core/resolvers.mjs `readerOpts`): a fact on
  // a theme object's definition lines (core/ts-theme.mjs, the reading the TS theme system source
  // declares from) defines the theme, it is not usage. Marked, never dropped: core/lint.mjs counts
  // it on its own line. The old engine never asks, so its reading is unchanged.
  if (opts.themes && mayHoldTheme(file, src)) {
    // should the theme reading fail, the file's facts are usage as before; the theme source names
    // the file (core/source-ts-theme.mjs), so a theme never makes a readable file unread
    let definitionLines = []
    try { ({ definitionLines } = readTsThemes(ts, sf, file)) } catch { /* named by the theme source */ }
    if (definitionLines.length) for (const f of facts) if (f[DETAIL] && onDefinitionLine(definitionLines, f.line)) f[DETAIL].definition = THEME_DEFINITION
    // #694 — and the typography and scale sections of a theme made by a call (`createTheme({…})`)
    let callLines = []
    try { callLines = themeCallDefinitionLines(ts, sf) } catch { /* the file's facts are usage as before */ }
    if (callLines.length) for (const f of facts) if (f[DETAIL] && !f[DETAIL].definition && onDefinitionLine(callLines, f.line)) f[DETAIL].definition = THEME_CALL_DEFINITION
  }
  // #473 — `unreadClassExpressions`: the class expressions it saw and could not read (`dna
  // check`'s closing line, doctor). #518/#586 — `unread`: styling material no dialect reads.
  return { facts, unread, classStrings, unreadClassExpressions: reader.unread }
}

// The extension predicate is kept OUTSIDE the `ts ?` gate on purpose: it's the one
// piece of jsts's identity that stays true regardless of whether `ts` itself is
// usable, and callers that need to distinguish "no resolver covers this file type at
// all" (e.g. a binary asset) from "this file type IS covered, but the resolver is
// currently unavailable" (e.g. incompatible/absent `typescript`) need it even when
// `jsts` itself is absent from RESOLVERS (core/resolvers.mjs).
export const JSTS_TEST = (f) => /\.[cm]?[jt]sx?$/.test(f)

/** The file reader (core/readers.mjs). */
export const JSTS_FILE_READER = Object.freeze({
  id: 'jsts',
  test: JSTS_TEST,
  finds: Object.freeze(['class-string', 'object-entry', 'import', 'style-template', 'style-call', 'style-prop']),
  // null while the running command's typescript is usable, else why it is not
  unavailable() { const { ts, reason } = activeTypescript(); return ts ? null : reason },
  read: readJsTs,
})
