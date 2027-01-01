/**
 * Issue #570 (ADR-0006 §1, "later" sources) — a TypeScript / JavaScript THEME OBJECT, read
 * statically: what a theme declares, where its definitions are, and what was not read. Pure: it is
 * handed a parsed `SourceFile` (the TypeScript compiler API, the parser every JS/TS reading of dna
 * uses), walks the syntax tree and returns data. It never imports, requires or evaluates the file,
 * and it reads no other file: a name imported from elsewhere is not followed, it is named.
 *
 * Two callers, one reading (so they cannot disagree, packages/dna/CLAUDE.md test 4):
 *   - the system source (core/source-ts-theme.mjs) declares the values (learned engine only);
 *   - the JS/TS reader (core/reader-jsts.mjs) marks the facts on a theme's definition lines as
 *     definitions, which the learned engine does not lint as usage (core/lint.mjs).
 *
 * DETECTION is conservative: a file holds a theme only when an EXPORTED binding is clearly one —
 *   tailwind  an object with a `theme` key that holds an object with `extend` or a scale key (a
 *             Tailwind config's shape, whatever the binding is called), or an object whose `extend`
 *             holds a scale key and whose binding is named like a theme;
 *   named     a binding named `theme` or `…Theme` (`export const theme`, `export { x as theme }`,
 *             `exports.theme =`) holding an object with at least one scale map;
 *   default   a default export (`export default`, `export =`, `module.exports =`) holding an object
 *             with at least one scale map, in a file whose name or folder says theme (`theme.ts`,
 *             `theme/index.ts`, `themes/dark.js`) — a default export alone says nothing.
 * A scale map is one of SCALE_KEYS written as an object or array literal. The binding's value may
 * be written `{…}`, `{…} as const`, `{…} satisfies T`, `<T>{…}`, `(…)`, or be a local `const`
 * holding one. A CANDIDATE is named, never read: a binding named like a theme, or a call whose
 * object argument has a `theme` / `extend` key holding an object, that is not one of these but
 * still holds style data (a scale key, a colour, a length) — a theme made by a call
 * (`createTheme({ palette })`), an import, an object without a scale map. A function (`useTheme`,
 * `getTheme`), a plain value (`defaultTheme = 'dark'`) or an object or call with no style data in
 * it (a story, a schema, a context) is not a theme and is not named (#570 review: the corpus had
 * dozens of each).
 *
 * READING a theme: each scale map's entries, nested names joined with `-` (`DEFAULT` names its
 * parent, as Tailwind does). A value is read when it is a literal (a string, a number, a template
 * without substitutions), or a reference this file resolves without running anything: a local
 * `const` (an identifier, `x.y`, `x['y']`, `...x`) whose value is itself such a literal or object.
 * Then it must be a value of its axis (a colour form, a length `toPx` reads, a font list); a value
 * that is not is named (`unclassified-value`). Everything else is named, never guessed:
 * a function, a call, a spread of something imported, a conditional, a template with
 * substitutions, an imported name, a nested object on a length axis, a getter or method, a
 * reference cycle. Reading is bounded: a theme whose references fan out past THEME_READ_LIMIT
 * values (a few lines can name millions) stops there, and that is named.
 *
 * DEFINITIONS — the lines whose facts the learned engine does not lint as usage (#570 review: no
 * wider than the theme, so drift written beside it is still judged):
 *   - a Tailwind-shaped object: its `theme` and its `plugins` (a plugin adds utilities from the
 *     same tables, as in a Tailwind config, whose whole file is a token source); not the object's
 *     other keys;
 *   - any other theme: each scale section it reads (`colors: {…}`, `spacing: […]`), and each table
 *     a section reaches through a reference (`colors: palette`, `...base`). Its other keys
 *     (`components`, `typography`, variants) are not the theme's scales: they are linted as before;
 *   - a local `const` that a definition refers to inside an expression it does not read (a theme
 *     computed from a table: `Object.fromEntries(Object.entries(fontTokens)…)`, a plugin's table),
 *     and the consts that one refers to — but only while nothing else uses it: a const that is
 *     exported, or referred to from a line outside the definitions (component code beside the
 *     theme), is not a definition, so its lines are linted as before (the theme's values in it are
 *     declared all the same, so they are legal).
 */
import path from 'node:path'
import { toPx } from './style-syntax.mjs'
import { isColorForm } from './color-forms.mjs'
import { themeFontStack } from './fonts.mjs'

/** The scale keys a theme declares an axis under → the axis (`kind`). */
export const SCALE_KEYS = Object.freeze({
  colors: 'color', color: 'color', palette: 'color',
  spacing: 'spacing', space: 'spacing',
  fontSize: 'fontSize', fontSizes: 'fontSize',
  borderRadius: 'radius', radius: 'radius', radii: 'radius',
  fontFamily: 'fontFamily', fontFamilies: 'fontFamily', fonts: 'fontFamily',
})
const LENGTH_KINDS = new Set(['spacing', 'fontSize', 'radius'])
/** Colour keywords a theme lists beside its colours (`transparent: 'transparent'`, `current:
 *  'currentColor'`): always known (core/model.mjs `CSS_KEYWORDS` and the CSS-wide keywords), so
 *  there is nothing to declare and nothing to name. */
const KEYWORD_COLOURS = new Set(['transparent', 'currentcolor', 'current', 'inherit', 'initial', 'unset', 'revert', 'none', 'auto'])

/** The most values (and sections) one file's themes are read for. A theme's references can fan
 *  out (`const c1 = { a: c0, b: c0, … }`, nine levels deep): a dozen lines name millions of values,
 *  which would run a check out of memory. Past the limit the theme stops being read, and that is
 *  named. Real themes hold hundreds. */
export const THEME_READ_LIMIT = 10000
/** The most steps one reference is followed through (local consts and member accesses). */
const RESOLVE_HOPS = 64
/** The most syntax nodes the candidate test looks at in one expression. */
const STYLE_SCAN_LIMIT = 2000

/** A binding name that says theme: `theme`, `Theme`, `darkTheme`, `tech_theme`. */
export const THEME_NAME_RE = /(?:^|[a-z0-9_$])theme$/i
/** A file whose name or folder says theme (a default export there may be a theme). */
const themeFile = (file) => {
  const parts = String(file).split(/[\\/]/)
  const base = parts.pop().replace(/\.[^.]*$/, '')
  return /theme/i.test(base) || (base === 'index' && /theme/i.test(parts.pop() ?? ''))
}
/** Whether a file can hold a theme at all — every detection rule needs the word `theme` in the
 *  file's text (a binding name, a `theme` key) or in its path. A necessary condition only, so the
 *  callers skip parsing a file that cannot hold one; the syntax tree decides. */
export const mayHoldTheme = (file, src) => /theme/i.test(src) || /theme/i.test(String(file))

/** The `definition` a fact on a theme's definition lines carries (core/fact.mjs `DETAIL`): truthy as
 *  every definition is, and told apart from a preprocessor variable's (`true`) in the report. */
export const THEME_DEFINITION = 'theme'
/** The reasons a theme value or a candidate is named with. */
export const THEME_VALUE_NOT_READ = 'theme-value-not-read'
export const THEME_UNCLASSIFIED = 'unclassified-value'
export const THEME_NOT_READ = 'theme-not-read'

/** A length as a theme or a style object writes it (`12px`, `.5rem`, `-1em`). */
const LENGTH_TEXT_RE = /^-?(?:\d+(?:\.\d*)?|\.\d+)(?:px|rem|em)$/

/**
 * The themes of one parsed file. `ts` is the TypeScript module, `sf` its `SourceFile`, `file` the
 * file's name as the caller gives it (only its path is read). → `{ themes, candidates,
 * definitionLines }`:
 *   themes            `[{ name, line, shape, declared, notRead, keysNotRead }]`:
 *                       declared  `[{ kind, name, value, px?, line, section }]` (`kind` color |
 *                                 spacing | fontSize | radius | fontFamily; `value` as written)
 *                       notRead   `[{ line, section, reason, detail }]`
 *                       keysNotRead  the theme's other keys, which name no axis dna judges
 *   candidates        `[{ name, line, reason: 'theme-not-read', detail }]`
 *   definitionLines   `[[from, to]]`, 1-based and inclusive
 * Every walk is bounded (THEME_READ_LIMIT, RESOLVE_HOPS, no recursion over a whole file), so a
 * file the TypeScript parser reads is read here without running the stack or the heap out.
 */
export function readTsThemes(ts, sf, file) {
  const lineOf = (n) => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1
  const endLineOf = (n) => sf.getLineAndCharacterOfPosition(n.getEnd()).line + 1
  // only the start of a node's text is ever shown: cut it before collapsing the white space, so a
  // note about a huge expression costs what one about a small one does
  const text = (n) => n.getText(sf).slice(0, 400).replace(/\s+/g, ' ')
  const short = (n) => { const t = text(n); return t.length > 60 ? `${t.slice(0, 57)}…` : t }

  // ── the file's top-level `const` bindings, and what it exports ─────────────────────────────
  const consts = new Map() // name → initializer
  const constDecl = new Map() // name → its declaration's name node (not a reference to it)
  const exportedConsts = new Set() // consts other files can use: never only the theme's data
  const imported = new Set()
  const exported = [] // { name, expr, at }
  const exportedNames = new Map() // local name → [exported names]
  const isExport = (n) => !!n.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
  const isDefault = (n) => !!n.modifiers?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword)
  const moduleExports = (e) => ts.isPropertyAccessExpression(e) && ts.isIdentifier(e.expression) && e.expression.text === 'module' && e.name.text === 'exports'
  for (const st of sf.statements) {
    if (ts.isImportDeclaration(st) && st.importClause) {
      const c = st.importClause
      if (c.name) imported.add(c.name.text)
      const b = c.namedBindings
      if (b && ts.isNamespaceImport(b)) imported.add(b.name.text)
      if (b && ts.isNamedImports(b)) for (const el of b.elements) imported.add(el.name.text)
    } else if (ts.isVariableStatement(st)) {
      const isConst = (st.declarationList.flags & ts.NodeFlags.Const) !== 0
      for (const d of st.declarationList.declarations) {
        if (!ts.isIdentifier(d.name) || !d.initializer) continue
        if (isConst) { consts.set(d.name.text, d.initializer); constDecl.set(d.name.text, d.name) }
        if (isExport(st)) { exported.push({ name: d.name.text, expr: d.initializer, at: d }); exportedConsts.add(d.name.text) }
      }
    } else if (ts.isExportAssignment(st)) {
      exported.push({ name: 'default', expr: st.expression, at: st })
    } else if (ts.isExportDeclaration(st) && !st.moduleSpecifier && st.exportClause && ts.isNamedExports(st.exportClause)) {
      for (const el of st.exportClause.elements) {
        const local = (el.propertyName ?? el.name).text
        if (!exportedNames.has(local)) exportedNames.set(local, [])
        exportedNames.get(local).push(el.name.text)
        exportedConsts.add(local)
      }
    } else if (ts.isExpressionStatement(st) && ts.isBinaryExpression(st.expression) && st.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      const left = st.expression.left
      if (moduleExports(left)) exported.push({ name: 'default', expr: st.expression.right, at: st })
      else if (ts.isPropertyAccessExpression(left) && (moduleExports(left.expression) || (ts.isIdentifier(left.expression) && left.expression.text === 'exports'))) exported.push({ name: left.name.text, expr: st.expression.right, at: st })
    } else if ((ts.isFunctionDeclaration(st) || ts.isClassDeclaration(st)) && isExport(st) && isDefault(st)) {
      exported.push({ name: 'default', expr: st, at: st })
    }
  }
  for (const [local, names] of exportedNames) {
    if (!consts.has(local)) continue
    for (const n of names) exported.push({ name: n === 'default' ? 'default' : n, local, expr: consts.get(local), at: consts.get(local) })
  }

  // ── static resolution: wrappers, local consts, member access ───────────────────────────────
  const unwrap = (e) => {
    for (let i = 0; e && i < 16; i++) {
      if (ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isTypeAssertionExpression?.(e) || ts.isNonNullExpression(e) || (ts.isSatisfiesExpression?.(e))) e = e.expression
      else break
    }
    return e
  }
  // a reference this file resolves → `{ node, via }` (`via`: the local consts it went through), or
  // null with `why`. `hops` bounds the whole walk (identifiers and member steps alike), so neither a
  // reference cycle nor a member chain thousands deep (`a.x.x.x…`) runs the stack out
  const resolve = (e, via = [], hops = 0) => {
    e = unwrap(e)
    if (!e) return { why: 'no value' }
    if (via.length > 16 || hops > RESOLVE_HOPS) return { why: 'a reference that goes on too long' }
    if (ts.isIdentifier(e)) {
      if (consts.has(e.text)) return resolve(consts.get(e.text), [...via, e.text], hops + 1)
      return { why: imported.has(e.text) ? `the imported name ${e.text} (dna reads no other file)` : `${e.text}, which is not a constant of this file` }
    }
    if (ts.isPropertyAccessExpression(e) || (ts.isElementAccessExpression(e) && ts.isStringLiteralLike(e.argumentExpression))) {
      const key = ts.isPropertyAccessExpression(e) ? e.name.text : e.argumentExpression.text
      const base = resolve(e.expression, via, hops + 1)
      if (!base.node) return base
      const obj = unwrap(base.node)
      if (!ts.isObjectLiteralExpression(obj)) return { why: `${short(e)}: ${short(e.expression)} is not an object written in this file` }
      const prop = ownProp(obj, key)
      if (!prop) return { why: `${short(e)}: no key "${key}" written in that object` }
      return resolve(prop, base.via, hops + 1)
    }
    return { node: e, via }
  }
  // the property of key `key` written in an object literal (the last one wins, as in JS) — its
  // value (`ownProp`) or the whole `key: value` (`ownPropNode`); a spread after it could replace
  // it, which is said by the caller reading the object
  const ownPropNode = (obj, key) => {
    let out = null
    for (const p of obj.properties) {
      if (ts.isPropertyAssignment(p) && keyOf(p.name) === key) out = p
      else if (ts.isShorthandPropertyAssignment(p) && p.name.text === key) out = p
    }
    return out
  }
  const ownProp = (obj, key) => { const p = ownPropNode(obj, key); return p ? (ts.isPropertyAssignment(p) ? p.initializer : p.name) : null }
  const keyOf = (n) => {
    if (!n) return null
    if (ts.isIdentifier(n) || ts.isStringLiteralLike(n) || ts.isNumericLiteral(n) || ts.isPrivateIdentifier?.(n)) return n.text
    if (ts.isComputedPropertyName(n) && (ts.isStringLiteralLike(n.expression) || ts.isNumericLiteral(n.expression))) return n.expression.text
    return null
  }
  const objectOf = (e) => { const r = resolve(e); return r.node && ts.isObjectLiteralExpression(r.node) ? r : null }
  const isScaleMap = (e) => { const r = resolve(e); return !!r.node && (ts.isObjectLiteralExpression(r.node) || ts.isArrayLiteralExpression(r.node)) }
  const scaleKeysOf = (obj) => obj.properties.filter((p) => (ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p)) && Object.hasOwn(SCALE_KEYS, keyOf(p.name)) && isScaleMap(ts.isPropertyAssignment(p) ? p.initializer : p.name))
  const isFunctionLike = (e) => !!e && (ts.isArrowFunction(e) || ts.isFunctionExpression(e) || ts.isFunctionDeclaration(e) || ts.isClassDeclaration(e) || !!ts.isClassExpression?.(e))
  // whether an expression holds style data a theme would: a scale key or a `theme` / `extend` key,
  // or a string that is a colour or a length — looked for through local consts, within a bounded
  // number of nodes. What decides that a binding named like a theme, or a call, is a candidate
  const holdsStyleData = (start) => {
    const stack = [start]
    const seen = new Set()
    for (let visited = 0; stack.length && visited < STYLE_SCAN_LIMIT; visited++) {
      const x = stack.pop()
      if (!x || seen.has(x)) continue
      seen.add(x)
      if ((ts.isPropertyAssignment(x) || ts.isShorthandPropertyAssignment(x)) && (Object.hasOwn(SCALE_KEYS, keyOf(x.name)) || keyOf(x.name) === 'theme' || keyOf(x.name) === 'extend')) {
        const v = ts.isPropertyAssignment(x) ? unwrap(x.initializer) : x.name
        const r = resolve(v)
        if (r.node && (ts.isObjectLiteralExpression(r.node) || ts.isArrayLiteralExpression(r.node))) return true
      }
      if (ts.isStringLiteralLike(x) && (isColorForm(x.text) || LENGTH_TEXT_RE.test(x.text.trim()))) return true
      if (ts.isIdentifier(x) && consts.has(x.text)) stack.push(consts.get(x.text))
      if (isFunctionLike(x)) continue // a callback's body is code, not data
      x.forEachChild((c) => { stack.push(c) })
    }
    return false
  }

  // what an expression is, for a line that names it
  const describe = (e) => {
    e = unwrap(e)
    if (ts.isArrowFunction(e) || ts.isFunctionExpression(e) || ts.isFunctionDeclaration(e)) return 'a function (dna runs no code)'
    if (ts.isCallExpression(e) || ts.isNewExpression(e)) return `computed by a call, ${short(e.expression)}(…) (dna runs no code)`
    if (ts.isConditionalExpression(e)) return 'a conditional (dna runs no code)'
    if (ts.isTemplateExpression(e)) return 'a template with substitutions (dna runs no code)'
    if (ts.isBinaryExpression(e)) return 'computed by an expression (dna runs no code)'
    if (ts.isClassDeclaration(e) || ts.isClassExpression?.(e)) return 'a class (dna runs no code)'
    return `${short(e)}, not a literal value`
  }

  // ── definitions: the theme's own lines, and the local tables only it uses ──────────────────
  const ranges = [] // the theme's own definition lines (always definitions)
  const rangeNodes = new Set()
  const addRange = (n) => { if (n && !rangeNodes.has(n)) { rangeNodes.add(n); ranges.push([lineOf(n), endLineOf(n)]) } }
  const reached = new Set() // the consts a section's value was resolved through (`palette.blue`)
  // the local consts a definition refers to inside an expression it does not read (a computed
  // section, a plugin), and the consts those refer to: candidates, kept below only while nothing
  // else uses them. Walked with a stack, never by recursion, so a chain of thousands of consts
  // cannot run the stack out
  const sources = new Set()
  const addSourcesIn = (n) => {
    const stack = [n]
    while (stack.length) {
      const x = stack.pop()
      if (ts.isIdentifier(x) && consts.has(x.text) && !sources.has(x.text)) { sources.add(x.text); stack.push(consts.get(x.text)) }
      x.forEachChild((c) => { stack.push(c) })
    }
  }

  // ── reading one theme ──────────────────────────────────────────────────────────────────────
  let work = 0 // values and sections read in this file (THEME_READ_LIMIT)
  const readTheme = (name, at, root, shape) => {
    const declared = [], notRead = [], keysNotRead = []
    const note = (n, section, reason, detail) => notRead.push({ line: lineOf(n), section, reason, detail })
    let stopped = false
    const overLimit = (n, where) => {
      if (++work <= THEME_READ_LIMIT) return false
      if (!stopped) { stopped = true; note(n, where, THEME_VALUE_NOT_READ, `more than ${THEME_READ_LIMIT} values (its references fan out): dna stopped reading the theme here, and declares nothing past this point`) }
      return true
    }
    const active = new Set() // the objects being read on the current path: a reference cycle is read once
    const leaf = (kind, section, entry, n, raw) => {
      if (kind === 'color') {
        if (KEYWORD_COLOURS.has(String(raw).trim().toLowerCase())) return // a keyword every system knows (core/model.mjs CSS_KEYWORDS): nothing to declare
        if (isColorForm(raw)) declared.push({ kind, name: entry, value: raw, line: lineOf(n), section })
        else note(n, section, THEME_UNCLASSIFIED, `"${raw}" is not a colour dna reads`)
      } else if (LENGTH_KINDS.has(kind)) {
        const px = toPx(raw)
        if (px != null) declared.push({ kind, name: entry, value: raw, px, line: lineOf(n), section })
        else note(n, section, THEME_UNCLASSIFIED, `"${raw}" is not a length dna reads as px`)
      } else if (kind === 'fontFamily') {
        const stack = themeFontStack(String(raw))
        if (stack) declared.push({ kind, name: entry, value: raw, stack, line: lineOf(n), section })
        else note(n, section, THEME_UNCLASSIFIED, `"${raw}" is not a font list dna reads`)
      }
    }
    const literal = (n) => (ts.isStringLiteralLike(n) || ts.isNumericLiteral(n)) ? n.text
      : (ts.isPrefixUnaryExpression(n) && n.operator === ts.SyntaxKind.MinusToken && ts.isNumericLiteral(n.operand)) ? `-${n.operand.text}` : null
    // one value of a section: `entry` its name (`''` for the section itself)
    const value = (kind, section, entry, e, depth = 0) => {
      const where = entry ? `${section}.${entry}` : section
      if (overLimit(e, where)) return
      const r = resolve(e)
      if (!r.node) { note(e, where, THEME_VALUE_NOT_READ, r.why); return }
      for (const v of r.via) reached.add(v)
      const n = r.node
      const lit = literal(n)
      if (lit != null && !entry) { note(e, where, THEME_VALUE_NOT_READ, `a single value (${lit}), not a scale map: dna does not guess what it scales`); return }
      if (lit != null) { leaf(kind, section, entry, e, lit); return }
      if (kind === 'fontFamily' && entry) {
        const parts = ts.isArrayLiteralExpression(n) ? fontArray(n) : null
        const stack = parts ? themeFontStack(parts) : null
        if (stack) declared.push({ kind, name: entry, value: parts.flat().join(', '), stack, line: lineOf(e), section })
        else { note(e, where, THEME_VALUE_NOT_READ, parts ? 'not a font list dna reads' : describe(n)); addSourcesIn(n) }
        return
      }
      if (ts.isArrayLiteralExpression(n)) {
        // a Tailwind font-size tuple `['16px', { lineHeight }]` is its first element; any other
        // array is a scale by index (`space: [0, 4, 8]`) at the section itself only
        const els = n.elements
        if (kind === 'fontSize' && entry && els.length === 2 && ts.isObjectLiteralExpression(unwrap(els[1]))) { value(kind, section, entry, els[0], depth + 1); return }
        if (!entry) { addRange(n); els.forEach((el, i) => value(kind, section, String(i), el, depth + 1)); return }
        note(e, where, THEME_VALUE_NOT_READ, 'an array where one value was expected')
        return
      }
      if (ts.isObjectLiteralExpression(n)) {
        // nested names: colours only (`blue: { 500: … }`), and the section itself
        if (entry && kind !== 'color') { note(e, where, THEME_VALUE_NOT_READ, 'a nested object on a length or font axis'); addSourcesIn(n); return }
        if (depth > 8) { note(e, where, THEME_VALUE_NOT_READ, 'nested too deep'); return }
        if (active.has(n)) { note(e, where, THEME_VALUE_NOT_READ, 'a reference cycle (it refers back to itself): read once'); return }
        active.add(n)
        addRange(n) // a table the section reads, wherever it is written (`colors: palette`)
        for (const p of n.properties) {
          if (stopped) break
          if (ts.isSpreadAssignment(p)) {
            const s = objectOf(p.expression)
            if (s) { value(kind, section, entry, s.node, depth + 1); continue }
            note(p, where, THEME_VALUE_NOT_READ, `a spread of ${resolve(p.expression).why ?? describe(p.expression)}`)
            addSourcesIn(p.expression)
            continue
          }
          const k = ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p) ? keyOf(p.name) : null
          if (k == null) { note(p, where, THEME_VALUE_NOT_READ, ts.isMethodDeclaration(p) || ts.isGetAccessorDeclaration(p) || ts.isSetAccessorDeclaration(p) ? 'a method or accessor (dna runs no code)' : 'a key dna cannot name without running code'); continue }
          const child = k === 'DEFAULT' ? entry : entry ? `${entry}-${k}` : k
          value(kind, section, child, ts.isPropertyAssignment(p) ? p.initializer : p.name, depth + 1)
        }
        active.delete(n)
        return
      }
      note(e, where, THEME_VALUE_NOT_READ, describe(n))
      addSourcesIn(n)
    }
    const fontArray = (arr) => {
      const out = []
      for (const el of arr.elements) {
        const r = resolve(el)
        const lit = r.node ? literal(r.node) : null
        if (lit != null) out.push(lit)
        else if (r.node && ts.isArrayLiteralExpression(r.node) && out.length === 0) { const inner = fontArray(r.node); if (!inner) return null; out.push(inner) }
        else if (r.node && ts.isObjectLiteralExpression(unwrap(r.node)) && out.length) out.push({}) // the Tailwind `[family, { fontFeatureSettings }]` tuple
        else return null
      }
      return out
    }
    const spread = new Set() // the objects spread in so far: a spread loop is read once
    const readSections = (obj, prefix, skip) => {
      for (const p of obj.properties) {
        if (stopped) break
        if (ts.isSpreadAssignment(p)) {
          const s = objectOf(p.expression)
          if (s && !spread.has(s.node)) { spread.add(s.node); readSections(s.node, prefix, skip); continue }
          if (s) continue
          note(p, prefix || name, THEME_VALUE_NOT_READ, `a spread of ${resolve(p.expression).why ?? describe(p.expression)}`)
          addSourcesIn(p.expression)
          continue
        }
        const k = ts.isPropertyAssignment(p) || ts.isShorthandPropertyAssignment(p) ? keyOf(p.name) : null
        if (k == null) { note(p, prefix || name, THEME_VALUE_NOT_READ, ts.isMethodDeclaration(p) || ts.isGetAccessorDeclaration(p) || ts.isSetAccessorDeclaration(p) ? 'a method or accessor (dna runs no code)' : 'a key dna cannot name without running code'); continue }
        if (skip.has(k)) continue
        const v = ts.isPropertyAssignment(p) ? p.initializer : p.name
        if (Object.hasOwn(SCALE_KEYS, k)) {
          if (overLimit(p, `${prefix}${k}`)) break
          addRange(p) // a scale section is the theme's: its lines are definitions
          value(SCALE_KEYS[k], `${prefix}${k}`, '', v)
        } else keysNotRead.push(`${prefix}${k}`)
      }
    }
    if (shape === 'tailwind') {
      // the config's `theme` and `plugins` are definitions (as in a Tailwind config among the token
      // sources, core/lint.mjs): its plugins add utilities from the same tables. Only its `theme`
      // declares values; a plugin is code, so what it adds is named, not read. The object's other
      // keys are not the theme
      const themeProp = ownPropNode(root, 'theme')
      const theme = objectOf(ownProp(root, 'theme'))
      addRange(themeProp); addRange(theme.node); addSourcesIn(theme.node)
      const plugins = ownProp(root, 'plugins')
      if (plugins) { addRange(ownPropNode(root, 'plugins')); addSourcesIn(plugins) }
      if (plugins && !(ts.isArrayLiteralExpression(unwrap(plugins)) && unwrap(plugins).elements.length === 0)) note(plugins, 'plugins', THEME_VALUE_NOT_READ, 'plugins are code (dna runs no code): any value a plugin adds is not declared')
      readSections(theme.node, 'theme.', new Set(['extend']))
      const ext = ownProp(theme.node, 'extend')
      if (ext) {
        const e = objectOf(ext)
        if (e) { addRange(e.node); readSections(e.node, 'theme.extend.', new Set()) }
        else note(ext, 'theme.extend', THEME_VALUE_NOT_READ, resolve(ext).why ?? describe(resolve(ext).node))
      }
    } else if (shape === 'extend') {
      readSections(root, '', new Set(['extend']))
      addRange(ownPropNode(root, 'extend'))
      const e = objectOf(ownProp(root, 'extend'))
      addRange(e.node)
      readSections(e.node, 'extend.', new Set())
    } else {
      readSections(root, '', new Set())
    }
    notRead.sort((a, b) => a.line - b.line)
    return { name, line: lineOf(at), shape, declared, notRead, keysNotRead }
  }

  // ── detection ──────────────────────────────────────────────────────────────────────────────
  const themes = [], candidates = []
  const seenRoots = new Set()
  for (const ex of exported) {
    // the names it goes by: exported, local (`export { x as theme }`), and the local const a
    // default export names (`export default theme`)
    const bare = unwrap(ex.expr)
    const local = ex.local ?? (ts.isIdentifier(bare) && consts.has(bare.text) ? bare.text : null)
    const names = [ex.name, ...(local ? [local] : []), ...(local ? exportedNames.get(local) ?? [] : [])].filter((n) => n !== 'default')
    const named = names.some((n) => THEME_NAME_RE.test(n))
    const isDefaultExport = ex.name === 'default'
    const label = isDefaultExport ? (local ? `${local} (default export)` : 'default export') : ex.name
    const r = resolve(ex.expr)
    const obj = r.node && ts.isObjectLiteralExpression(r.node) ? r.node : null
    if (obj) {
      if (seenRoots.has(obj)) continue
      const theme = objectOf(ownProp(obj, 'theme'))
      const ext = objectOf(ownProp(obj, 'extend'))
      let shape = null
      if (theme && (ownProp(theme.node, 'extend') || scaleKeysOf(theme.node).length)) shape = 'tailwind'
      else if (ext && named && scaleKeysOf(ext.node).length) shape = 'extend'
      else if (scaleKeysOf(obj).length && (named || (isDefaultExport && themeFile(file)))) shape = 'named'
      if (shape) { seenRoots.add(obj); themes.push(readTheme(label, ex.at, obj, shape)); continue }
      // named like a theme, an object, no scale map: a candidate only when it holds style data (a
      // story's `{ args, render }` or an editor's class-name map does not)
      if (named && holdsStyleData(obj)) candidates.push({ name: label, line: lineOf(ex.at), reason: THEME_NOT_READ, detail: 'named like a theme, but it holds no scale map dna reads (colors, spacing, fontSize, borderRadius, fontFamily … written as an object or array)', obj })
      continue
    }
    // not an object this file writes: a call (`createTheme({…})`, `defineConfig({ theme })`), an
    // import — named when it says theme and could hold one, never read. A function (`useTheme`) or
    // a plain value (`defaultTheme = 'dark'`) is not a theme
    const n = r.node ? unwrap(r.node) : unwrap(ex.expr)
    if (!n || isFunctionLike(n) || ts.isStringLiteralLike(n) || ts.isNumericLiteral(n) || ts.isTemplateExpression(n) || ts.isArrayLiteralExpression(n) || ts.isRegularExpressionLiteral(n) || n.kind === ts.SyntaxKind.TrueKeyword || n.kind === ts.SyntaxKind.FalseKeyword || n.kind === ts.SyntaxKind.NullKeyword || ts.isPrefixUnaryExpression(n)) continue
    const call = ts.isCallExpression(n) || ts.isNewExpression(n)
    const callWithTheme = call && (n.arguments ?? []).some((a) => { const o = unwrap(a); return ts.isObjectLiteralExpression(o) && (ownProp(o, 'theme') || ownProp(o, 'extend')) })
    const says = named || callWithTheme || (isDefaultExport && themeFile(file) && call)
    // a call is named only when its arguments hold style data (`createTheme({ palette })`, not
    // `createContext({ theme: 'light' })` or a schema); anything else named like a theme (an
    // imported theme, a theme from another binding) is named as it is
    if (says && (!call || (n.arguments ?? []).some((a) => holdsStyleData(a)))) {
      candidates.push({ name: label, line: lineOf(ex.at), reason: THEME_NOT_READ, detail: `looks like a theme, but its value is ${r.node ? describe(n) : r.why}: dna reads a theme written as a literal object only` })
    }
  }

  // ── the local tables: a definition only while nothing but the definitions uses it ─────────
  // Every reference to each candidate const (not its declaration, not a property name), by line.
  // A const is dropped when it is exported (other files may use it) or a reference lies outside the
  // theme's lines and the other consts kept; repeated until nothing changes
  const definitionRanges = [...ranges]
  if (sources.size) {
    const refs = new Map([...sources].map((s) => [s, []]))
    const stack = [[sf, null]]
    while (stack.length) {
      const [x, parent] = stack.pop()
      if (ts.isIdentifier(x) && refs.has(x.text) && x !== constDecl.get(x.text)) {
        const isName = parent && parent.name === x && !ts.isShorthandPropertyAssignment(parent) // `a.x`, `x: …`, a parameter or a function named x
        if (!isName) refs.get(x.text).push(lineOf(x))
      }
      x.forEachChild((c) => { stack.push([c, x]) })
    }
    const fixed = new Set() // the theme's own lines
    for (const [a, b] of ranges) for (let l = a; l <= b; l++) fixed.add(l)
    const kept = new Set([...sources].filter((s) => !exportedConsts.has(s)))
    const owners = new Map() // line → the kept consts written on it
    const span = new Map([...kept].map((s) => { const init = consts.get(s); return [s, [lineOf(init), endLineOf(init)]] }))
    for (const [s, [a, b]] of span) for (let l = a; l <= b; l++) { if (!owners.has(l)) owners.set(l, []); owners.get(l).push(s) }
    const inside = (line) => fixed.has(line) || (owners.get(line) ?? []).some((k) => kept.has(k))
    // a worklist: dropping a const re-checks only the consts referred to from its lines
    const dependents = new Map() // const → the consts referred to from its lines
    for (const [t, lines] of refs) for (const l of lines) for (const o of owners.get(l) ?? []) { if (!dependents.has(o)) dependents.set(o, new Set()); dependents.get(o).add(t) }
    const queue = [...kept]
    while (queue.length) {
      const s = queue.pop()
      if (!kept.has(s) || refs.get(s).every(inside)) continue
      kept.delete(s)
      for (const t of dependents.get(s) ?? []) if (kept.has(t)) queue.push(t)
    }
    for (const s of kept) definitionRanges.push(span.get(s))
  }

  // an object named like a theme that a theme of this file reads from is that theme's data, not a
  // theme of its own (`techTheme` behind `techTailwindConfig.theme.extend.colors`)
  const dataLines = [...[...sources, ...reached].map((s) => consts.get(s)).filter(Boolean)].map((init) => [lineOf(init), endLineOf(init)])
  const covered = (line) => definitionRanges.some(([a, b]) => line >= a && line <= b) || dataLines.some(([a, b]) => line >= a && line <= b)
  const outCandidates = candidates.filter((c) => !(c.obj && covered(lineOf(c.obj)))).map(({ obj, ...c }) => c)
  definitionRanges.sort((a, b) => a[0] - b[0] || a[1] - b[1])
  return { themes, candidates: outCandidates, definitionLines: definitionRanges }
}

/**
 * Issue #694 — a theme MADE BY A CALL (`createTheme({ typography: {…} })`, `extendTheme(…)`,
 * `createMuiTheme(…)`: a callee named `create…Theme` or `extend…Theme`, called anywhere in the
 * file): the `typography` section and the scale sections (SCALE_KEYS) of its object arguments,
 * written as an object or array literal, define the theme — the learned engine does not lint
 * their facts as usage. They are not read as a declared source (`readTsThemes` names such a
 * call as a candidate), only no longer judged as drift. The call's other keys (`components`,
 * overrides, variants) are linted as before. → `[[from, to]]`, 1-based and inclusive. One walk
 * of the tree with an explicit stack, linear in the file.
 */
const THEME_CALL_RE = /^(?:create|extend)[A-Za-z0-9_$]*Theme$/
const THEME_CALL_KEYS = new Set(['typography', ...Object.keys(SCALE_KEYS)])
export function themeCallDefinitionLines(ts, sf) {
  const lineOf = (n) => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1
  const endLineOf = (n) => sf.getLineAndCharacterOfPosition(n.getEnd()).line + 1
  const strip = (n) => { while (n && (ts.isParenthesizedExpression(n) || ts.isAsExpression(n) || (ts.isSatisfiesExpression && ts.isSatisfiesExpression(n)))) n = n.expression; return n }
  const keyOf = (p) => (ts.isIdentifier(p.name) || ts.isStringLiteral(p.name) ? p.name.text : null)
  const out = []
  const stack = [sf]
  while (stack.length) {
    const n = stack.pop()
    if (ts.isCallExpression(n)) {
      const c = n.expression
      const name = ts.isIdentifier(c) ? c.text : ts.isPropertyAccessExpression(c) && ts.isIdentifier(c.name) ? c.name.text : null
      if (name && THEME_CALL_RE.test(name)) {
        for (const a of n.arguments) {
          const o = strip(a)
          if (!o || !ts.isObjectLiteralExpression(o)) continue
          for (const p of o.properties) {
            if (!ts.isPropertyAssignment(p) || !THEME_CALL_KEYS.has(keyOf(p))) continue
            const v = strip(p.initializer)
            if (v && (ts.isObjectLiteralExpression(v) || ts.isArrayLiteralExpression(v))) out.push([lineOf(p), endLineOf(p)])
          }
        }
      }
    }
    n.forEachChild((ch) => { stack.push(ch) })
  }
  return out.sort((a, b) => a[0] - b[0] || a[1] - b[1])
}
/** The `definition` a fact in such a call's sections carries: told apart in the report. */
export const THEME_CALL_DEFINITION = 'theme-call'

/** Whether 1-based `line` is on a definition line of `readTsThemes`'s `definitionLines`. */
export const onDefinitionLine = (ranges, line) => ranges.some(([a, b]) => line >= a && line <= b)

/** The one place a theme file's path is printed from (forward slashes). */
export const themeFileLabel = (file) => String(file).split(path.sep).join('/')
