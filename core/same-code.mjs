/**
 * Issue #752 — are two components the same code under two names? `dna similar` calls a pair an exact
 * copy only then. The answer is about their FILES: one is the other with only the names it declares
 * changed. A part of a file (the JSX, the body) is not enough: `<DataTable columns={columns} />` is
 * written the same in a users table and an orders table, and statics, `connect(…)`, decorators and
 * type annotations change a component from outside its body.
 *
 * Both files are read as one signature (`signatureOf`): every node and token of the syntax tree in
 * order, comments and formatting left out, strings and templates as written, JSX text as React
 * collapses it. A name the file declares at its top level is written as its number, wherever an
 * identifier refers to it, so a one-to-one renaming gives the same signature. Everything else keeps
 * its text: property names, object keys, `Icons.Users`, attributes, imported and destructured names,
 * globals, and a name that something further in the file declares again.
 * A name written as a string or as an inner function's own name (`X.displayName = 'X'`,
 * `X = forwardRef(function X() {…})`) may be kept or renamed with the component.
 * An import is written as what it points at: a relative path from the file's folder, anything else (a
 * package, an alias, a `baseUrl` path: the text does not say which) with the folder of the nearest
 * package.json, so the same text in two packages is not the same module.
 */
import fs from 'node:fs'
import path from 'node:path'
import { activeTypescript } from './ts-capability.mjs'

const isRelative = (spec) => /^\.\.?(?:\/|$)/.test(spec)

/** The nearest folder at or above `dir` with a package.json ('' when there is none). */
function packageDir(dir) {
  for (let d = dir; ; d = path.dirname(d)) {
    if (fs.existsSync(path.join(d, 'package.json'))) return d
    if (d === path.dirname(d)) return ''
  }
}

/** JSX text as React renders it: lines trimmed, empty ones dropped, joined with a space. */
const jsxText = (text) => {
  const lines = text.split(/\r\n|\n|\r/)
  const last = lines.length - 1
  return lines.map((l, i) => (i ? l.replace(/^[ \t]+/, '') : l)).map((l, i) => (i < last ? l.replace(/[ \t]+$/, '') : l)).filter(Boolean).join(' ')
}

/** Whether identifier `n` is where its parent declares a name (a scope's binding, an enum's member). */
function declares(ts, n) {
  const p = n.parent
  return p.name === n && (ts.isVariableDeclaration(p) || ts.isBindingElement(p) || ts.isParameter(p) || ts.isFunctionDeclaration(p) || ts.isFunctionExpression(p) || ts.isClassLike(p) ||
    ts.isInterfaceDeclaration(p) || ts.isTypeAliasDeclaration(p) || ts.isEnumDeclaration(p) || ts.isEnumMember(p) || ts.isModuleDeclaration(p) || ts.isTypeParameterDeclaration(p))
}

/** Whether identifier `n` is a label (a property, a key, an attribute, a host tag, a module's export), never a reference. */
function isLabel(ts, n) {
  const p = n.parent
  if (ts.isExportSpecifier(p)) return !!p.parent.parent.moduleSpecifier || (p.name === n && !!p.propertyName)
  if (p.name === n) return ts.isEnumMember(p) || !(declares(ts, n) || ts.isShorthandPropertyAssignment(p))
  if (p.tagName === n) return /^[a-z]/.test(n.text)
  let q = n // `import('./t').Users.Row`: its names are that module's
  while (ts.isQualifiedName(q.parent)) q = q.parent
  return p.propertyName === n || (ts.isQualifiedName(p) && p.right === n) || q.parent.qualifier === q || p.label === n || ts.isJsxNamespacedName?.(p)
}

/** Whether `call` loads a module: `import(…)`, `require(…)`, `require.resolve(…)`. */
const isLoad = (ts, call) => ts.isCallExpression(call) && (call.expression.kind === ts.SyntaxKind.ImportKeyword || /^require\b/.test(call.expression.getText()))
/** Whether string literal `n` names a module: an import or export, a load, a type `import('…')`, `declare module '…'`. */
function isModuleName(ts, n) {
  const p = n.parent
  return p.moduleSpecifier === n || ts.isExternalModuleReference(p) || ts.isModuleDeclaration(p) || (ts.isLiteralTypeNode(p) && ts.isImportTypeNode(p.parent)) || (isLoad(ts, p) && p.arguments[0] === n)
}

const signatures = new WeakMap()
/**
 * The signature of parsed file `sf` (module comment): `{ text, own, order }`. `own` holds, in order,
 * each name written as a string or as an inner function's name (`{ text, renamed }`), `order` the
 * place of each node, for "the same component of the file".
 */
function signatureOf(sf, root) {
  if (signatures.has(sf)) return signatures.get(sf)
  const { ts } = activeTypescript()
  const K = ts.SyntaxKind
  const dir = path.dirname(path.resolve(root, sf.fileName))
  // ── the names the file declares at its top level, each with its number
  const names = new Map(), topNodes = new Set()
  const declare = (n) => {
    if (!ts.isIdentifier(n)) { for (const e of n.elements ?? []) if (e.name) declare(e.name); return }
    topNodes.add(n)
    if (!names.has(n.text)) names.set(n.text, names.size)
  }
  for (const st of sf.statements) {
    if (ts.isVariableStatement(st)) for (const d of st.declarationList.declarations) declare(d.name)
    else if (st.name && !ts.isImportEqualsDeclaration(st)) declare(st.name)
  }
  // `X` of `X = forwardRef(function Name() {…})`, for that function
  const madeAs = (fn) => {
    let p = fn.parent
    while (ts.isCallExpression(p) || ts.isParenthesizedExpression(p) || ts.isAsExpression(p)) p = p.parent
    return ts.isVariableDeclaration(p) && topNodes.has(p.name) ? p.name.text : null
  }
  const mentions = (node, name, but) => (ts.isIdentifier(node) && node !== but && node.text === name) || !!ts.forEachChild(node, (c) => mentions(c, name, but))
  // a name declared again further in keeps its text everywhere: which of the two is meant is not decided here
  const again = new Set()
  const scan = (n) => {
    if (ts.isIdentifier(n) && names.has(n.text) && !topNodes.has(n) && declares(ts, n) &&
      !(ts.isFunctionExpression(n.parent) && madeAs(n.parent) === n.text && !mentions(n.parent, n.text, n))) again.add(n.text)
    ts.forEachChild(n, scan)
  }
  scan(sf)
  for (const n of again) names.delete(n)

  const out = [], own = [], order = new Map()
  const ownName = (text, component) => { own.push({ text, renamed: text === component && names.has(text) }); out.push('own') }
  const visit = (n) => {
    order.set(n, out.length)
    if (ts.isJsxText(n)) { const t = jsxText(n.text); if (t) out.push(`text ${JSON.stringify(t)}`); return }
    if (ts.isJsxExpression(n) && !n.expression) return // {/* a comment */}
    // the parentheses around JSX are formatting
    if (ts.isParenthesizedExpression(n) && (ts.isJsxElement(n.expression) || ts.isJsxSelfClosingElement(n.expression) || ts.isJsxFragment(n.expression))) { visit(n.expression); return }
    if (ts.isIdentifier(n)) {
      const p = n.parent
      if (ts.isFunctionExpression(p) && p.name === n && madeAs(p)) { ownName(n.text, madeAs(p)); return }
      const ref = !isLabel(ts, n) && names.has(n.text)
      // `{ X }` is a key and a reference, `const { X } = …` a key and a declaration
      const key = ts.isShorthandPropertyAssignment(p) || (ts.isBindingElement(p) && p.name === n && !p.propertyName && !p.dotDotDotToken && ts.isObjectBindingPattern(p.parent))
      out.push(ref ? `${key ? JSON.stringify(n.text) : ''}#${names.get(n.text)}` : JSON.stringify(n.text))
      return
    }
    if (ts.isStringLiteralLike(n)) {
      const p = n.parent
      if (isModuleName(ts, n)) {
        const spec = n.text
        out.push(`module ${JSON.stringify(isRelative(spec) ? path.resolve(dir, spec) : [packageDir(dir), spec])}`)
      } else if (ts.isBinaryExpression(p) && p.right === n && p.operatorToken.kind === K.EqualsToken && ts.isPropertyAccessExpression(p.left) && p.left.name.text === 'displayName' && ts.isIdentifier(p.left.expression)) ownName(n.text, p.left.expression.text)
      else out.push(`${n.kind}${JSON.stringify(n.rawText ?? n.text)}`)
      return
    }
    // read from the file's folder: import.meta.url, import.meta.glob('./…'), import(`./${name}`)
    if ((ts.isMetaProperty(n) && n.parent.name?.text !== 'env') || (isLoad(ts, n) && !(n.arguments[0] && ts.isStringLiteralLike(n.arguments[0])))) out.push(`from ${JSON.stringify(dir)}`)
    const kids = n.getChildren(sf).filter((c, i, all) => !ts.isJSDoc(c) && !(c.kind === K.SemicolonToken && !ts.isForStatement(n)) && !(c.kind === K.CommaToken && i === all.length - 1))
    if (!kids.length) { out.push(n.kind + JSON.stringify(n.getText(sf))); return }
    out.push(`${n.kind}(`)
    kids.forEach(visit)
    out.push(')')
  }
  visit(sf)
  const sig = { text: out.join('\n'), own, order }
  signatures.set(sf, sig)
  return sig
}

/** Whether two components (each with `body`, its function's body) are the same code: module comment. `root`: the project. */
export function sameCode(a, b, root) {
  const x = a.body.getSourceFile(), y = b.body.getSourceFile()
  if (x === y) return false
  const p = signatureOf(x, root), q = signatureOf(y, root)
  return p.text === q.text && p.order.get(a.body) === q.order.get(b.body) &&
    p.own.every((o, i) => o.text === q.own[i].text || (o.renamed && q.own[i].renamed))
}
