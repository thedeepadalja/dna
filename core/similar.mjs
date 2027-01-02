/**
 * dna similar — structural-similarity detection: "you just built something that
 * already exists."
 *
 * The inventory fixes ignorance at session START; this catches what slips through at
 * diff time. SCORED, not exact: an agent rebuilding a component from scratch writes
 * whatever tags come to mind (div where the original used span), so exact shape-hash
 * matching catches only copy-paste — the rare failure — and misses reinvention, the
 * real one. Instead every subtree is scored against every library component by asymmetric
 * CONTAINMENT over a feature bag (how much of the candidate the component explains),
 * with a size-comparability guard (a rebuild is roughly the component's size):
 *
 *   - STRUCTURE, role-normalized: an element is 'C' (has element children) or 'L'
 *     (leaf) — by POSITION, not tag name, so div>(div,div) ≡ div>(span,span). Tags
 *     with real semantics (button, input, img, svg, select, textarea, a) keep them.
 *     Features: root role + parent>child edges. Repeats (.map) contribute once, and JSX
 *     behind a conditional expression (`&&`/`||`/`??`, both ternary branches) counts as a
 *     child like any other — a component built from conditional sections is not small.
 *   - CLASS SHAPE: className tokens (variant prefixes stripped). For leaf components
 *     (a Pill is one span — structure is vacuous) this carries the match: a rebuild
 *     copies the visual shape, and the visual shape lives in the classes.
 *
 * Library = the inventory dirs' exported components, with known component-tag children
 * expanded one level (a hand-rolled rebuild is written in host tags). Library dirs are
 * excluded from the scan — primitives legitimately share micro-shapes with each other;
 * the check targets SCREENS rebuilding primitives. Usages of a component are skipped
 * (reuse, not duplication), and a matched subtree is not descended into.
 *
 * TWO detection classes, BOTH advisory (exit 0), sharing the one scorer above:
 *   1. REBUILD of an existing component — every scanned subtree scored against the inventory
 *      library (buildLibrary). "You rebuilt <Metric> by hand." The original behaviour.
 *   2. CLONE of a net-new shape — subtrees that match NO inventory component are clustered
 *      candidate↔candidate across the scanned files; a cluster of ≥2 near-identical copies
 *      with no backing component is reported ("repeated N×, no component — extract one").
 *      Structurally invisible to pass 1, since neither copy has anything on the library side
 *      to score against. This is the all-pairs pass added in issue #143.
 * Pass 2 is precision-first (near-identical bidirectional match, star clustering, minEvidence
 * + root-role prefilter) and reports the outermost repeated shape only. A shape that matches a
 * component is pass 1's job and is deliberately excluded from pass 2 — no double-reporting.
 * Neither pass exits non-zero by default (MAINTAINERS non-negotiable #2); #662 — the one opt-in
 * exception: `similar.block: true` makes a rebuild (never a clone) an error, exit 1, except one
 * a diff's file already had before the change.
 *
 * #662 also adds a second rule to the rebuild pass, NEAR-IDENTICAL (`nearIdentical`): the same
 * root and almost the same feature set, at any bag size of ≥ NEAR_MIN_FEATURES distinct features;
 * and a library pass: a changed library file's components (every one with --audit) compared whole
 * with the rest of the library by that rule (Tag beside Badge). The hook runs this on the staged
 * change (`DNA_HOOK_SIMILAR=1 dna check --only=lint,cn`, `staged`).
 *
 * #690 (core/similar-evidence.mjs) — every match needs shared VISUAL evidence (DOM, and classes in
 * common: structure alone matched provider trees and classless styled trees); a one-element
 * component (a cva Badge) is matched by its LOOK; a component a change adds that only renders a
 * library component is reported as a WRAPPER (advisory, never blocking); and in a diff a new file in
 * a vendored folder is compared unless it is a copy of the registry component of its name.
 *
 * #691 — on a merge, the library components each side ADDED since the merge base are compared across
 * the sides (`mergePass`, core/merge-sides.mjs), and the base is read once for every library pair it
 * judges, never with 2 git processes per pair.
 *
 * #722 — composition is never a rebuild: a component that renders another (directly, or through a
 * library component or a same-file one that does) is not compared with it, either way round; a
 * library child is measured at its place with what its user writes around and into it; and what two
 * components both render counts once on each side when they are compared (`nearScore`).
 *
 * #752 — two library components whose files are the same code with only their own names changed
 * (core/same-code.mjs) are an exact copy, however
 * little is left once shared components count once; any other pair with too little left to score is
 * named (`unscoredPairs`), never dropped in silence.
 *
 * Advisory (exit 0 with findings) and configurable:
 *   similar: { threshold: 0.8, minEvidence: 8, exclude: [names], enabled: true, block: false }
 * minEvidence = minimum feature-bag size to compare (tiny bags match everything); reused by
 * both passes. exclude removes too-generic library components — and a clone that resembles an
 * excluded component is treated as backed, so it is not clone-reported either.
 * Set enabled:false to turn the rule off without losing the config.
 */
import { readProjectText, withReadGuard } from './safe-read.mjs'
import { scanScope, scanFiles, inScanPaths } from './scope.mjs'
import { DIFF_FLAGS } from './git.mjs'
import fs from 'node:fs'
import path from 'node:path'
import { loadConfig, ConfigNotFoundError, ConfigInvalidError, baseRefProblem, gitChangeLists, fromTop, outsideProjectLine, statePathFor, readStateReport, stateUnreadableLine, writeState, lastAuditLine, createWriteGuard, ledgerLabel, ledgerOutsideNote } from './lint.mjs'
import { activeTypescript, withProjectTypescript, scriptKindOf, logTypescriptNote } from './ts-capability.mjs'
import { withParseCache } from './parse-cache.mjs'
import { parsedSourceFile } from './parse-cache.mjs'
import { JsTsParseError } from './resolvers.mjs'
import { readLibrary, shapeBodyOf, FILE_SKIP_REASONS } from './library.mjs'
import { dnaLog } from './output.mjs'
import { escapeName } from './safe-read.mjs'
import { stagedBlobs, blobTexts, baseBlobs, unbornHead } from './count-rose.mjs'
import { mergeSides, filesAtRevs } from './merge-sides.mjs'
import { findVendored, vendoredDirOf } from './vendored.mjs'
import { loadFingerprint, matchFile } from './shadcn-fingerprint.mjs'
import { classEvidence, visualFacts, visualGate, isOneElement, sameLook, wrapperOf, isHostTag, bareClass, withClassPrefix, setClassPrefix, LOOK_MIN_SHARED, MIN_SHARED_CLASSES, MIN_SHARED_VISUAL } from './similar-evidence.mjs'
import { sameCode } from './same-code.mjs'
import { expandTokenSources, classPrefixWithoutModel, themeConfigLine } from './model.mjs'

// Absent OR present-but-API-incompatible (see ts-capability.mjs) → reported below.
// Issue #330 — every reader here asks for the typescript of the running command
// (`activeTypescript()`), which `runSimilar` looks up for its root; none is loaded at
// module evaluation.

// ── feature bags ─────────────────────────────────────────────────────────────
const SEMANTIC = new Set(['button', 'input', 'select', 'textarea', 'img', 'svg', 'a', 'table', 'tr', 'td', 'th'])
// Issue #118 — same gap #105/#111 already fixed in `readJsTs` (core/reader-jsts.mjs) and
// `scanFile` (core/inventory.mjs): `ts.createSourceFile()` is error-tolerant by design and
// never throws on malformed input, it recovers and keeps parsing. Without this check, a
// syntactically broken `.tsx` silently parses to a degraded-but-still-structurally-shaped
// AST, which then gets confidently scored and reported as a real structural match (the
// exact fabrication reproduced in #118). Reuses #105's researched signal
// (`sf.parseDiagnostics`, populated purely during parsing, before any binding/type-checking
// phase) and #105's own error type, so every parse call site in this file — both the
// scanned-file path and `buildLibrary`'s library-dir parse — reports a broken file the same
// way `dna check`/`dna inventory` already do, instead of reinventing the check.
//
// `parse`, `findJsx`, `bagOf` and `bagSize` are EXPORTED FOR TESTS ONLY (issue #163) —
// `core/index.mjs` re-exports `runSimilar` by name, so they are not part of the package's
// public surface. `test/similar-conditional-children.test.mjs` asserts on FEATURE BAGS
// directly (`parse` → `findJsx` → `bagOf`) rather than only on CLI strings: the bag is what
// the traversal actually produces, so a traversal regression (a dropped ternary branch, a
// bare call collected as if it were a child, a text regex standing in for the AST) is
// visible at assertion granularity instead of being absorbed by a containment score that
// stays above `threshold` either way.
export function parse(file, src) {
  const { ts } = activeTypescript()
  const sf = parsedSourceFile(ts, file, src, scriptKindOf(file)) // #521: parsed once per run
  const diags = sf.parseDiagnostics
  if (Array.isArray(diags) && diags.length) {
    const first = diags[0]
    const firstMessage = typeof first.messageText === 'string' ? first.messageText : first.messageText?.messageText ?? 'syntax error'
    throw new JsTsParseError(file, diags.length, firstMessage)
  }
  return sf
}
const lineOf = (sf, n) => sf.getLineAndCharacterOfPosition(n.getStart(sf)).line + 1
const isEl = (n) => { const { ts } = activeTypescript(); return ts.isJsxElement(n) || ts.isJsxSelfClosingElement(n) }
const tagOf = (n) => { const { ts } = activeTypescript(); return ts.isJsxElement(n) ? n.openingElement.tagName.getText() : ts.isJsxSelfClosingElement(n) ? n.tagName.getText() : '<>' }

// Issue #163 — JSX behind a conditional expression is still JSX the component renders.
// `jsxChildren` used to keep only literal element/fragment children plus a text-regex
// `.map(` case, so a component built as `{a && <section>…}` × 4 contributed NOTHING but
// its root container: a 60-line component had a ~10-feature bag, small enough that a
// hand-rolled 6-line row cleared the `0.5 * bagSize` size-comparability guard and scored
// as a rebuild of it (the reported 82% false positive). Located on the AST, never by
// matching raw text — the package's "structured source is read through its parser" rule;
// a text regex has no idea whether `.map(` sits in a comment, a string, or another file's
// worth of nested expression. The `.map(` representative-child behaviour moved to the AST
// with it (a contained change: same one-representative semantics, now recognised as a
// real `<expr>.map(...)` call instead of any text containing `.map(`).
// Read `ts.SyntaxKind` lazily, never at module scope: `ts` is legitimately null when the
// `typescript` is absent/incompatible (ts-capability.mjs), and every guard
// that turns that into the honest no-op lives inside `runSimilar`.
const isLogicalJsxOperator = (kind) => {
  const { ts } = activeTypescript()
  return kind === ts.SyntaxKind.AmpersandAmpersandToken ||
    kind === ts.SyntaxKind.BarBarToken ||
    kind === ts.SyntaxKind.QuestionQuestionToken
}
const isMapCall = (n) => {
  const { ts } = activeTypescript()
  return ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === 'map'
}
/** JSX reachable from a `{...}` child expression, through parentheses, `&&`/`||`/`??`
 *  right-hand sides, BOTH ternary branches, and `.map(...)` (one representative — list
 *  length never matters). Anything else (a bare call, an identifier) contributes nothing,
 *  deliberately: its JSX isn't visible here, and inventing structure is worse than missing it. */
function collectJsxFromExpression(expr, out) {
  if (!expr) return
  const { ts } = activeTypescript()
  if (ts.isParenthesizedExpression(expr)) { collectJsxFromExpression(expr.expression, out); return }
  if (isEl(expr) || ts.isJsxFragment(expr)) { out.push(expr); return }
  if (ts.isBinaryExpression(expr) && isLogicalJsxOperator(expr.operatorToken.kind)) {
    collectJsxFromExpression(expr.right, out)
    return
  }
  if (ts.isConditionalExpression(expr)) {
    collectJsxFromExpression(expr.whenTrue, out)
    collectJsxFromExpression(expr.whenFalse, out)
    return
  }
  if (isMapCall(expr)) {
    const inner = findJsx(expr)
    if (inner) out.push(inner)
  }
}
function jsxChildren(node) {
  const { ts } = activeTypescript()
  const out = []
  for (const c of node.children ?? []) {
    if (isEl(c) || ts.isJsxFragment(c)) out.push(c)
    else if (ts.isJsxExpression(c)) collectJsxFromExpression(c.expression, out)
  }
  return out
}
export function findJsx(node) {
  const { ts } = activeTypescript()
  if (isEl(node) || ts.isJsxFragment(node)) return node
  let found = null
  node.forEachChild((c) => { if (!found) found = findJsx(c) })
  return found
}
function classTokens(node) {
  const { ts } = activeTypescript()
  const attrs = (ts.isJsxElement(node) ? node.openingElement : node).attributes?.properties ?? []
  const out = []
  for (const a of attrs) {
    if (!ts.isJsxAttribute(a) || a.name.getText() !== 'className' || !a.initializer) continue
    const BARE_UTILS = new Set(['flex', 'grid', 'block', 'inline', 'hidden', 'border', 'rounded', 'uppercase', 'lowercase', 'capitalize', 'italic', 'underline', 'truncate', 'relative', 'absolute', 'sticky', 'fixed', 'container', 'shadow', 'ring', 'transition'])
    for (const m of a.initializer.getText().matchAll(/[\w[\]/.:%#-]+/g)) {
      const tok = bareClass(m[0]) // without variant prefixes and the project's class prefix (#2)
      // utility tokens only — a cn(...) expression also leaks plain identifiers (props,
      // maps) which would dilute the class bag with junk.
      if (/^[a-z]/.test(tok) && (tok.includes('-') || tok.includes('/') || BARE_UTILS.has(tok))) out.push(tok)
    }
  }
  return out
}
const roleOf = (node, kids) => {
  const tag = tagOf(node)
  if (SEMANTIC.has(tag)) return tag
  return kids.length ? 'C' : 'L'
}

// #722 — what `resolve` returns for a library child that is to count as ONE reference (`use:Name`),
// not as its expanded shape: a component both sides of a comparison render (`pairMatch`)
export const OPAQUE = Symbol('opaque library child')
/** feature multiset of a subtree. resolve(tag) → a component's bag, for library expansion (or
 *  OPAQUE: the child counts as one reference feature). */
export function bagOf(node, resolve = null, depth = 0) {
  const { ts } = activeTypescript()
  const bag = new Map()
  const add = (f) => bag.set(f, (bag.get(f) || 0) + 1)
  const walk = (n, parentRole, d) => {
    if (ts.isJsxFragment(n)) { for (const k of jsxChildren(n)) walk(k, parentRole, d); return }
    const tag = tagOf(n)
    const resolved = resolve && resolve(tag)
    if (resolved) {
      // #722 — a known component child is its own shape AT ITS PLACE, and what this component writes
      // around and into it is this component's own: its root is an edge from this element (below the
      // root), the classes given at the usage count, and the JSX passed into it as children is walked
      // (under the child's root). Merging the child's bag verbatim and stopping there made its `root:`
      // this component's root too, and dropped both the usage's classes and everything inside the
      // usage: a component made of two <Button>s had exactly Button's feature set (two copies of one
      // set are that set: 100% near-identical to Button), and a form and a success message both
      // wrapped in <Card> were each just Card's shape.
      let childRole
      if (resolved === OPAQUE) { childRole = 'use:' + tag; add(d === 0 ? 'root:' + childRole : 'edge:' + parentRole + '>' + childRole) }
      else {
        for (const [f, k] of resolved) {
          if (f.startsWith('root:')) childRole ??= f.slice(5)
          const g = d > 0 && f.startsWith('root:') ? `edge:${parentRole}>${f.slice(5)}` : f
          bag.set(g, (bag.get(g) || 0) + k)
        }
      }
      for (const t of classTokens(n)) add('cls:' + t)
      if (!ts.isJsxSelfClosingElement(n)) for (const k of jsxChildren(n)) walk(k, childRole ?? 'C', d + 1)
      return
    }
    const kids = ts.isJsxSelfClosingElement(n) ? [] : jsxChildren(n)
    // unknown capitalized tags: containers class as C; leaves are 'icon' EXCEPT at the
    // root — a component whose root is a polymorphic <Tag> (as="span"|"button") is a
    // leaf component, and classing it 'icon' would unmatch every hand-rolled clone.
    const role = /^[A-Z]/.test(tag) ? (kids.length ? 'C' : d === 0 ? 'L' : 'icon') : roleOf(n, kids)
    add(d === 0 ? 'root:' + role : 'edge:' + parentRole + '>' + role)
    for (const t of classTokens(n)) add('cls:' + t)
    for (const k of kids) walk(k, role, d + 1)
  }
  walk(node, null, depth)
  return bag
}
export const bagSize = (b) => [...b.values()].reduce((a, n) => a + n, 0)
/** ASYMMETRIC containment: how much of the CANDIDATE the component explains. A library
 *  component's bag holds every variant branch (tones, caps, selected …) while a rebuild
 *  copies exactly one rendering — symmetric Dice punishes the component for its own
 *  optionality and under-scores real clones. */
function containment(candidate, component) {
  let inter = 0
  for (const [f, n] of candidate) if (component.has(f)) inter += Math.min(n, component.get(f))
  const size = bagSize(candidate)
  return size ? inter / size : 0
}

// #662 — NEAR-IDENTICAL: the same root and nearly the same feature SET (Jaccard of the two
// bags' distinct features ≥ threshold), whatever the bag's size. Containment needs a bag of
// `minEvidence` features (a tiny bag is contained in everything); a near-identical copy does not,
// because it must match BOTH ways: a Tag that is Badge's span with Badge's classes is a rebuild
// with an 8-feature bag, and one with a class fewer (7) used to fall under minEvidence and never
// be compared. NEAR_MIN_FEATURES distinct features is the floor below which even both-ways
// equality is coincidence (an `<img className="rounded-full">` is every avatar).
export const NEAR_MIN_FEATURES = 5
const rootOf = (b) => { for (const f of b.keys()) if (f.startsWith('root:')) return f; return null }
export function nearIdentical(a, b) {
  if (a.size < NEAR_MIN_FEATURES || b.size < NEAR_MIN_FEATURES) return 0
  const ra = rootOf(a)
  if (!ra || ra !== rootOf(b)) return 0
  let inter = 0
  for (const f of a.keys()) if (b.has(f)) inter++
  return inter / (a.size + b.size - inter)
}

/** #691 — the files of `paths` (project-relative) at commit `rev`, read blob-only with ONE `ls-tree`
 *  and ONE `cat-file --batch` (per chunk/byte batch; never a checkout): `{ has: Set<path>, src:
 *  Map<path, text> }` — `has` every path `rev` holds at all (a link or an unreadable blob is there,
 *  with no text) — or `{ problem }` when `rev` cannot be read. */
function textsAt(ROOT, rev, paths) {
  const bb = baseBlobs(ROOT, rev, paths)
  if (bb.problem) return { problem: bb.problem }
  const texts = blobTexts(ROOT, [...bb.blobs.values()].filter((b) => b.type === 'blob'))
  const has = new Set(), src = new Map()
  for (const [f, b] of bb.blobs) { has.add(f); const t = texts.get(b.sha); if (t?.src !== undefined && b.mode.startsWith('100')) src.set(f, t.src) } // a link (120000) holds a path, not source
  return { has, src }
}

/** Does `src` (the file at the base) declare a top-level function, class or variable `name`? `null` when it does not parse. */
function declaresAtBase(file, src, name) {
  try {
    const sf = parse(file, src)
    const { ts } = activeTypescript()
    return sf.statements.some((st) => (ts.isFunctionDeclaration(st) || ts.isClassDeclaration(st)) ? st.name?.text === name
      : ts.isVariableStatement(st) && st.declarationList.declarations.some((d) => ts.isIdentifier(d.name) && d.name.text === name))
  } catch { return null }
}

/** #675 — what (`{ jsx, body }`) the top-level component `name` of a parsed file renders (the base version of a
 *  library component), the shapes `shapeBodyOf` reads: a function, a `const X = (…) => …` or one a
 *  call wraps (`forwardRef(fn)`), a class's `render`. `null` when there is none. */
function renderedRootAtBase(sf, name) {
  const { ts } = activeTypescript()
  let shape = null
  for (const st of sf.statements) {
    if (ts.isFunctionDeclaration(st) && st.name?.text === name) shape = { type: 'fn', node: st }
    else if (ts.isClassDeclaration(st) && st.name?.text === name) {
      const render = st.members.find((m) => ts.isMethodDeclaration(m) && m.name?.getText() === 'render')
      if (render) shape = { type: 'class', render }
    } else if (ts.isVariableStatement(st)) {
      for (const d of st.declarationList.declarations) {
        if (!ts.isIdentifier(d.name) || d.name.text !== name || !d.initializer) continue
        let init = d.initializer
        while (ts.isParenthesizedExpression(init) || ts.isAsExpression(init) || ts.isSatisfiesExpression?.(init)) init = init.expression
        if (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) shape = { type: 'fn', node: init }
        else if (ts.isCallExpression(init)) shape = { type: 'call', node: init }
      }
    }
    if (shape) break
  }
  const body = shape && shapeBodyOf({ shape })
  const jsx = body ? renderedRoot(body) : null
  return jsx ? { jsx, body } : null
}

// #675 — a native form control is not a rebuild of a component built around ANOTHER one: a
// `<label><span/><select/></label>` with an Input's classes is not Input (a label around an
// `<input>`), however many of its features Input holds — containment is asymmetric and the label,
// span and classes are shared. The guard compares the native form controls each bag holds (as its
// root or under an edge): a mismatch is a candidate with form controls, a component with form
// controls, and none in common. A component with NO form control (a Card, a div-based field) is
// not judged by this: a Card copy that holds a button is still a Card copy. One that wraps several
// (an `<input>` and a `<button>`) matches any candidate holding one of them.
const FORM_ROOTS = new Set(['select', 'textarea', 'input', 'button'])
const formControlsCache = new WeakMap()
const formControlsOf = (b) => {
  let s = formControlsCache.get(b)
  if (s) return s
  s = new Set()
  for (const f of b.keys()) { const m = /^(?:root:|edge:[^>]*>)(\w+)$/.exec(f); if (m && FORM_ROOTS.has(m[1])) s.add(m[1]) }
  formControlsCache.set(b, s)
  return s
}
const formControlMismatch = (candidate, component) => {
  const a = formControlsOf(candidate)
  if (!a.size) return false
  const b = formControlsOf(component)
  if (!b.size) return false
  for (const x of a) if (b.has(x)) return false
  return true
}

// ── #722: composition ────────────────────────────────────────────────────────
// A component that renders another (directly, or through a component that renders it) is built
// FROM it: reuse, never a rebuild of it, whichever way round the pair is asked. `similarIn` follows
// the tags a component writes through the library and through the components its own file
// declares (a same-file helper that renders the target).
/** every JSX tag name written inside `node` */
function tagsIn(node) {
  const out = new Set()
  const walk = (n) => { if (isEl(n)) out.add(tagOf(n)); n.forEachChild(walk) }
  walk(node)
  return out
}
const localsCache = new WeakMap()
/** the top-level declarations of a parsed file that a JSX tag can name: name → node */
function localsOf(sf) {
  let m = localsCache.get(sf)
  if (m) return m
  const { ts } = activeTypescript()
  m = new Map()
  for (const st of sf.statements) {
    if ((ts.isFunctionDeclaration(st) || ts.isClassDeclaration(st)) && st.name) m.set(st.name.text, st)
    else if (ts.isVariableStatement(st)) for (const d of st.declarationList.declarations) if (ts.isIdentifier(d.name) && d.initializer) m.set(d.name.text, d.initializer)
  }
  localsCache.set(sf, m)
  return m
}

// ── library ──────────────────────────────────────────────────────────────────
// #331 — the library is `readLibrary` (core/library.mjs): the SAME files and the same
// component entries `dna inventory` lists — the recursive walk, `.js/.jsx/.ts/.tsx`, and
// every component shape (a `forwardRef(...)`/`memo(...)` call is unwrapped to the function
// inside, a class to its `render`). Before, similar read the top level of each dir,
// `.jsx/.tsx` only, function shapes only, and so disagreed with the inventory it calls its
// library (design-law test 4). A broken library file is EXCLUDED from the match library
// (a file `parseDiagnostics` rejects contributes nothing, it isn't harvested in a degraded
// form) and reported as skipped via `skips`, with the other whole-file skips (`too-deep`):
// silently including it would poison the library with a corrupted signature, silently
// excluding it would be a quieter version of the omission bug #105/#107/#109/#111/#113
// already forbid. Export-level skips are `dna inventory`'s to list.
function buildLibrary(ROOT, dirs, skips = []) {
  const library = readLibrary(ROOT, dirs)
  for (const s of library.skips) if (FILE_SKIP_REASONS.has(s.reason)) skips.push(s)
  const roots = new Map()
  // #662 — every component entry is matched or NAMED here (`unmatched`, with the reason), never
  // dropped in silence: before, a component whose first JSX was a fragment (Table's early
  // `return <>{empty}</>`) left the library with no line anywhere
  const unmatched = []
  for (const entry of library.entries) {
    if (entry.kind !== 'component') continue
    const body = shapeBodyOf(entry)
    if (!body) { unmatched.push({ name: entry.name, path: entry.path, reason: 'no-function-body', detail: noBodyDetail(entry) }); continue }
    const jsx = renderedRoot(body)
    if (jsx) roots.set(entry.name, { path: entry.path, jsx, body })
    else unmatched.push({ name: entry.name, path: entry.path, reason: 'no-jsx', detail: 'renders no JSX dna can see' })
  }
  // #331 — a re-export has no body here to fingerprint (its component lives in another
  // package, or in a file that is itself a re-export): a hand-rebuild of it cannot be
  // detected. Said, never invisible; no matching is attempted for it.
  const reexportsWithoutShape = [...new Set(library.entries.filter((e) => e.kind === 're-export' && !e.resolvesTo).map((e) => e.name))].sort((a, b) => a.localeCompare(b))
  const bags = new Map(), building = new Set()
  const expandOf = (name) => {
    if (bags.has(name)) return bags.get(name)
    if (building.has(name)) return null
    building.add(name)
    const b = bagOf(roots.get(name).jsx, (tag) => (roots.has(tag) && tag !== name ? expandOf(tag) : null))
    building.delete(name)
    bags.set(name, b)
    return b
  }
  const components = [...roots.entries()].map(([name, { path: rel, jsx, body }]) => ({ name, path: rel, bag: expandOf(name), jsx, body }))
  return { components, unmatched, reexportsWithoutShape, missingDirs: library.missingDirs, libraryPaths: library.libraryPaths, componentCount: library.entries.filter((e) => e.kind === 'component').length }
}

// #662 — why a component entry has no body to fingerprint, in words: a call dna does not follow
// (`base(<path …/>)`, `createContext(null)`), or another shape
function noBodyDetail(entry) {
  const { ts } = activeTypescript()
  const n = entry.shape?.node
  if (entry.shape?.type === 'call' && n && ts.isCallExpression(n)) {
    const callee = ts.isIdentifier(n.expression) ? n.expression.text : ts.isPropertyAccessExpression(n.expression) ? n.expression.name.text : null
    return callee ? `made by calling ${escapeName(callee)}(…), which dna does not follow` : 'made by a call dna does not follow'
  }
  return 'no function body to read'
}

// #662 — the JSX a component RENDERS: what its own `return`s give (a nested function's returns are
// that function's), or a concise arrow body. The first JSX anywhere in the body was taken before,
// so an early `if (rows.length === 0) return <>{empty}</>` made a fragment Table's shape, and a
// fragment root was dropped. The largest returned element is the shape (by its feature bag); a
// fragment only when no element is returned; the first JSX in the body when no return gives any
// (`const el = <div …/>; return el`), as before.
function renderedRoot(body) {
  const { ts } = activeTypescript()
  const out = []
  if (ts.isBlock(body)) {
    const walk = (n) => {
      if (ts.isFunctionLike(n) || ts.isClassLike(n)) return
      if (ts.isReturnStatement(n)) { collectJsxFromExpression(n.expression, out); return }
      n.forEachChild(walk)
    }
    body.forEachChild(walk)
  } else collectJsxFromExpression(body, out)
  const pick = (list) => { let best = null, size = -1; for (const j of list) { const n = bagSize(bagOf(j)); if (n > size) { best = j; size = n } } return best }
  const elements = out.filter((j) => !ts.isJsxFragment(j))
  if (elements.length) return pick(elements)
  const first = out.length ? null : findJsx(body)
  if (first && !ts.isJsxFragment(first)) return first
  const fragments = out.length ? out : first ? [first] : []
  const f = pick(fragments)
  return f && bagSize(bagOf(f)) ? f : null
}

// Same `{ count, byReason, files }` / null shape #105/#107's skip reports use elsewhere
// (core/inventory.mjs's `skippedResult`, core/lint.mjs's coverageSkips, core/start.mjs's
// skippedResult) — null when nothing was skipped, so a clean run's return shape is
// unchanged from before this fix.
function skippedResult(skips) {
  if (!skips.length) return null
  const byReason = {}
  for (const s of skips) byReason[s.reason] = (byReason[s.reason] || 0) + 1
  return { count: skips.length, byReason, files: skips.map((s) => ({ file: s.file, reason: s.reason, detail: s.detail })) }
}

/** `dna similar` for `root`, with the project's typescript (issue #330: async since then). */
export async function runSimilar(opts = {}) {
  const used = { note: null }
  const result = await withParseCache(() => withProjectTypescript(opts.root ?? process.cwd(), () => withReadGuard(opts.root ?? process.cwd(), () => withClassPrefix(() => similarIn(opts, used)))))
  // #330 — the project's own typescript could not be used and dna's was: on the result too
  // #2: …and a class prefix the config sets and dna could not read
  return (used.note || used.prefixNotRead) && result && typeof result === 'object' ? { ...result, ...(used.note ? { typescriptNote: used.note } : {}), ...(used.prefixNotRead ? { classPrefixNotRead: used.prefixNotRead } : {}) } : result
}

async function similarIn({ root = process.cwd(), audit = false, base = 'HEAD', configPath, staged = false } = {}, used = {}) {
  const ROOT = root
  // #225 — an explicit `--config` path that doesn't exist fails loudly and by name, the
  // same as `dna check`/`dna doctor` (`ConfigNotFoundError`, core/lint.mjs), instead of
  // throwing uncaught out of this function.
  let cfg
  try {
    cfg = loadConfig(ROOT, configPath)
  } catch (e) {
    if (e instanceof ConfigNotFoundError) {
      const message = e.message // #399: the default path's directory has its own wording
      console.error(`✗ ${message}`)
      return { code: 1, status: 'error', message }
    }
    if (e instanceof ConfigInvalidError) { // #356
      const message = `${e.message} — nothing was checked`
      console.error(`✗ ${message}`)
      return { code: 1, status: 'error', message }
    }
    throw e
  }
  if (!cfg) { dnaLog('similar — nothing to check (no identity/config)'); return { code: 0, status: 'no-identity' } }
  if (cfg.similar?.enabled === false) { dnaLog('similar — nothing to check (disabled in config)'); return { code: 0, status: 'no-op', reason: 'disabled' } }
  // #330 — the one reason (core/ts-capability.mjs) every command gives, with what to install
  if (!activeTypescript().ts) { dnaLog(`similar — nothing to check (${activeTypescript().reason})`); return { code: 0, status: 'no-op', reason: 'typescript-unavailable' } }
  // #330 — said, never a silent switch (the same line `dna check` and `dna start` print)
  used.note = activeTypescript().note
  logTypescriptNote(activeTypescript(), dnaLog)
  const dirs = cfg.inventory?.dirs
  if (!dirs?.length) { dnaLog('similar — nothing to check (no inventory.dirs configured — the inventory is the library)'); return { code: 0, status: 'no-op', reason: 'no-inventory-dirs' } }
  // #2: the class prefix as `dna check` resolves it, with its ⚠ when it could not be read
  const classPrefix = await classPrefixWithoutModel(ROOT, expandTokenSources(cfg.tokenSources || [], ROOT))
  setClassPrefix(classPrefix.prefix)
  if (classPrefix.problem) { used.prefixNotRead = classPrefix.problem; dnaLog(`  ${themeConfigLine(classPrefix.problem)}`) }
  const threshold = cfg.similar?.threshold ?? 0.8
  const minEvidence = cfg.similar?.minEvidence ?? 8
  // per-project precision valve: library components whose shape is too generic to match
  // on (a plain icon+text link matches every icon+text row). Data, not code.
  const exclude = new Set(cfg.similar?.exclude ?? [])

  // Issue #216 — `similar.minCoverage`: an ADDITIONAL, opt-in rebuild-match gate, layered
  // on top of (never replacing) the pre-existing "size comparability" guard below (the
  // hard-coded `0.5 * bagSize(c.bag)` check, unchanged by this issue). That guard already
  // requires a candidate to be at least half the matched library component's feature-bag
  // size before its containment score is even computed; `minCoverage` lets a team raise
  // that floor higher than 50% for a specific project, without touching `exclude` (which
  // drops a component by NAME, for every match, forever) — a reported real-world case is a fragment
  // that clears the 50% floor and scores ≥80% containment, but the team wants to require
  // more of the component's shape to be present before calling it a rebuild.
  // Definition: coverage = bagSize(the matched subtree's feature bag, the SMALLER side —
  // guaranteed by the pre-existing size guard above) / bagSize(the library component's
  // expanded feature bag, the LARGER side). Both bag sizes are the multiset counts
  // `bagSize()` already computes (repeated features count more than once), the exact same
  // quantity the pre-existing size guard compares. A rebuild match is only REPORTED when
  // this coverage is ≥ `minCoverage`, in addition to the existing threshold/size checks.
  // Default 0 — "at least 0% coverage" is always true, so this is a true no-op: with no
  // config, output is byte-identical to before this issue (proven by
  // check:similar-fixtures / check:similar-clone-detection staying green unmodified).
  // Picking 0.5 here (matching the pre-existing hard-coded literal) was considered and
  // rejected: it would look like "the same value" but would actually be a SECOND,
  // independent floor sitting exactly on top of the first one, which is confusing to
  // configure (setting minCoverage: 0.5 would do nothing — the built-in guard already
  // enforces it) and does not match the issue's own default requirement ("a default that
  // changes no existing output") any more faithfully than 0 does.
  // Validation: anything other than a finite number in [0, 1] is a NAMED config warning
  // (reported through the same conditional-inclusion + printed-warning convention as
  // `ruleWarnings` in lint.mjs) — the knob is ignored and 0 (disabled) is used, never an
  // invented fallback value.
  const configWarnings = []
  const minCoverageRaw = cfg.similar?.minCoverage
  let minCoverage = 0
  if (minCoverageRaw !== undefined) {
    if (typeof minCoverageRaw === 'number' && Number.isFinite(minCoverageRaw) && minCoverageRaw >= 0 && minCoverageRaw <= 1) {
      minCoverage = minCoverageRaw
    } else {
      configWarnings.push(`similar.minCoverage must be a number in [0, 1] — got ${JSON.stringify(minCoverageRaw)}; ignored, using the default (0, disabled)`)
    }
  }
  // #662 — `similar.block: true`: a rebuild match (at or above `threshold`) is an error, exit 1 —
  // the founder's opt-in gate (MAINTAINERS non-negotiable #2). In a diff (the hook) one that the
  // file already had before the change stays a warning. Clones never block. Anything but a boolean
  // is a named warning and the default (false, advisory) is used.
  const blockRaw = cfg.similar?.block
  let block = false
  if (blockRaw !== undefined) {
    if (typeof blockRaw === 'boolean') block = blockRaw
    else configWarnings.push(`similar.block must be true or false — got ${escapeName(JSON.stringify(blockRaw))}; ignored, using the default (false: rebuilds are warnings)`)
  }
  const logConfigWarnings = () => { for (const w of configWarnings) dnaLog(`  ⚠ ${w}`) }

  // Issue #157 — `dna similar` becomes a SECOND writer of `<ledgerDir>/state.json`, under
  // its own `lastAudit.similar` key only. Allowed by the isolation rule (the tool owns
  // `.dna/` and honours `ledgerDir`/`stateFile` overrides — `statePathFor` is the same
  // resolution `dna check` uses), and safe to share with `dna check` because `writeState`
  // is a read-modify-write of distinct keys: neither command ever rewrites the file
  // wholesale, so neither can clobber the other's keys. Nothing is read or written before
  // the no-identity guard above returns, so "no identity → ZERO writes" still holds; and
  // only an `--audit` run writes at all.
  const statePath = statePathFor(ROOT, cfg)
  // #400 — read in both modes: a state.json that exists and cannot be used is named, not read as empty in silence
  const { state: prevState, problem: stateProblem } = readStateReport(ROOT, statePath)
  const stateWarningMsg = stateProblem ? stateUnreadableLine(ledgerLabel(ROOT, cfg, statePath), stateProblem) : null
  if (stateWarningMsg) dnaLog(`  ⚠ ${stateWarningMsg}`)
  if (audit) { const outsideNote = ledgerOutsideNote(ROOT, cfg); if (outsideNote) dnaLog(`  ${outsideNote}`) } // #498: only an --audit run writes the state file
  const lastAudit = audit ? null : prevState.lastAudit?.similar ?? null
  const describeSimilar = (r) => `${r.rebuilds} rebuild(s), ${r.cloneClusters} clone cluster(s)`
  const reportLastAudit = () => { if (!audit) dnaLog(`  ℹ ${lastAuditLine(lastAudit, cfg.includePaths, describeSimilar)}`) }
  const withLastAudit = (result) => (lastAudit ? { ...result, lastAudit } : result)
  // Only an `--audit` run has looked at the whole tree, so only it may record a summary.
  // Issue #334 — through `dna check`'s write guard (#279): a write that fails (a directory
  // where the file should be, a read-only `.dna/`) is one named line and exit 1 (`finish`),
  // never a stack trace after the report, and the summary is never claimed as recorded.
  const guard = createWriteGuard(ROOT)
  // #416 — changed files a diff named outside this project (below the top of a repository)
  const outsideProject = []
  const finish = (r) => {
    const result = { ...r, ...(outsideProject.length ? { outsideProject } : {}), ...(stateWarningMsg ? { stateWarning: stateWarningMsg } : {}) }
    if (!guard.failures.length) return result
    const label = ledgerLabel(ROOT, cfg, statePath)
    const messages = guard.failures.map((w) => `could not write ${label} (${w.detail}) — this audit's summary is not recorded, so a later diff-mode \`dna similar\` reports the last one that was (or none)`)
    for (const m of messages) console.error(`\n✗ dna similar: ${m}`)
    return { ...result, code: 1, status: 'error', error: messages[0], writeFailures: guard.failures.map((w) => ({ file: label, what: w.what, detail: w.detail })) }
  }
  const recordAudit = (rebuilds, cloneClusters, filesScanned, subtreesChecked) => {
    if (!audit) return
    guard.write(statePath, 'state', () => writeState(ROOT, statePath, {
      lastAudit: {
        similar: {
          at: new Date().toISOString(),
          rebuilds,
          cloneClusters,
          filesScanned,
          subtreesChecked,
          scope: { includePaths: [...(cfg.includePaths || [])] },
        },
      },
    }))
  }

  // Same `{ count, byReason, files }` / null shape #105/#107's skip reports use elsewhere
  // (core/inventory.mjs's `skippedResult`, core/lint.mjs's coverageSkips, core/start.mjs's
  // skippedResult) — populated from both call sites this file parses (library-dir files
  // below, scanned files further down), reported together on the return value.
  const skips = []
  // libraryAll = every inventory component with enough structure to match, BEFORE the
  // `exclude` name filter. `lib` (exclude-applied) drives the unchanged rebuild pass; the
  // clone pass uses `libraryAll` only to answer "is this repeated shape already backed by
  // ANY inventory component?" — so a shape that resembles an excluded-because-generic
  // component is treated as backed and never clone-reported either (that's the `exclude`
  // valve doing its job for both passes, not just the rebuild one).
  const built = buildLibrary(ROOT, dirs, skips)
  const libraryAll = built.components.filter((c) => bagSize(c.bag) >= minEvidence)
  // #331 — what the library could not read, said once, before any result: a dirs entry that
  // reads nothing (the same sentence `dna inventory` and `dna doctor` print), and the
  // inventory's re-exports, whose rebuilds this cannot detect. On every result shape below.
  for (const p of built.missingDirs) dnaLog(`  ⚠ ${p.message}`)
  const { reexportsWithoutShape } = built
  if (reexportsWithoutShape.length) dnaLog(`  ℹ ${reexportsWithoutShape.length} inventory component(s) are re-exports with no local shape — a hand-rebuild of these cannot be detected: ${reexportsWithoutShape.join(', ')}`)
  const libraryExtras = {
    ...(built.missingDirs.length ? { missingDirs: built.missingDirs.map(({ dir, problem }) => ({ dir, problem })) } : {}),
    ...(reexportsWithoutShape.length ? { reexportsWithoutShape: { count: reexportsWithoutShape.length, names: reexportsWithoutShape } } : {}),
  }
  const lib = libraryAll.filter((c) => !exclude.has(c.name))
  // #662 — the near-identical side of the library (core of the Tag/Badge case): every component
  // with NEAR_MIN_FEATURES distinct features, whatever its bag size
  const nearAll = built.components.filter((c) => c.bag.size >= NEAR_MIN_FEATURES)
  const nearLib = nearAll.filter((c) => !exclude.has(c.name))
  // #690 — the visual facts of each library component (core/similar-evidence.mjs): every class its
  // render holds (its bag's classes, which include its expanded library children, and the classes
  // its className names in its own file: a cva, a table of classes), and whether it renders DOM —
  // through a nested library component, that component's own answer
  const byName = new Map(built.components.map((c) => [c.name, c]))
  const factsCache = new Map(), factsBuilding = new Set()
  const factsOf = (c) => {
    if (factsCache.has(c.name)) return factsCache.get(c.name)
    factsBuilding.add(c.name)
    const cls = [...c.bag.keys()].filter((f) => f.startsWith('cls:')).map((f) => f.slice(4))
    const f = visualFacts(c.jsx, c.jsx.getSourceFile(), cls, (tag) => (byName.has(tag) && tag !== c.name && !factsBuilding.has(tag) ? factsOf(byName.get(tag)).host : null))
    factsBuilding.delete(c.name)
    factsCache.set(c.name, f)
    return f
  }
  // #690 — a component that renders ONE element (a Badge: its classes in a cva, its children passed
  // through) is matched by its look (`sameLook`) whatever its bag's size, when its base has
  // LOOK_MIN_SHARED classes. A wrapper (its one element is another library component) is not.
  const lookCache = new Map()
  const lookOf = (c) => {
    if (lookCache.has(c.name)) return lookCache.get(c.name)
    const l = isOneElement(c.jsx) && !byName.has(tagOf(c.jsx)) ? { tag: tagOf(c.jsx), base: classEvidence(c.jsx, c.jsx.getSourceFile()).base } : null
    lookCache.set(c.name, l)
    return l
  }
  // #722 — what each component renders: every tag it writes anywhere in its body, and, through each
  // library component and same-file component among them, what THAT renders (`reach`). Two components
  // one of which renders the other are composition (`composed`): never compared as a rebuild.
  const rendersCache = new Map(), rendersBuilding = new Set()
  const reach = (node, sf, out = new Set(), seen = new Set()) => {
    for (const t of tagsIn(node)) {
      if (seen.has(t)) continue
      seen.add(t)
      out.add(t)
      if (byName.has(t)) { for (const x of rendersOf(t)) out.add(x); continue }
      const local = localsOf(sf).get(t)
      if (local) reach(local, sf, out, seen)
    }
    return out
  }
  function rendersOf(name) {
    if (rendersCache.has(name)) return rendersCache.get(name)
    if (rendersBuilding.has(name)) return new Set() // a cycle: what is being followed already counts
    rendersBuilding.add(name)
    const c = byName.get(name)
    const out = reach(c.body ?? c.jsx, c.jsx.getSourceFile(), new Set(), new Set([name]))
    rendersBuilding.delete(name)
    rendersCache.set(name, out)
    return out
  }
  const composed = (a, b) => rendersOf(a).has(b) || rendersOf(b).has(a)
  // #722 — composition pairs a rule matched and that are not reported, named once per run (never dropped in silence)
  const droppedComposition = []
  const compositionSeen = new Set()
  const noteComposition = (d) => {
    // a library pair once, whichever of the two was the candidate; a screen's per file and component
    const key = d.component ? [d.component, d.name].sort().join('\0') : `${d.file}\0${d.name}`
    if (compositionSeen.has(key)) return
    compositionSeen.add(key)
    droppedComposition.push(d)
  }
  const compositionExtras = () => (droppedComposition.length ? { droppedComposition: { count: droppedComposition.length, matches: droppedComposition } } : {})
  const printComposition = () => {
    if (!droppedComposition.length) return
    const shown = droppedComposition.slice(0, 3).map((d) => `${d.file}:${d.line}${d.component ? ` ${escapeName(d.component)}` : ''} ~ <${escapeName(d.name)}> (${d.why})`).join('; ')
    dnaLog(`  ℹ ${droppedComposition.length} match(es) not reported — composition, not a rebuild (one renders the other): ${shown}${droppedComposition.length > 3 ? '; …' : ''}`)
  }
  const compositionWhy = (a, b) => (rendersOf(a).has(b) ? `${escapeName(a)} renders <${escapeName(b)}>` : `<${escapeName(b)}> renders ${escapeName(a)}`)
  // #752 — library pairs near-identical on their full shapes, with too few features of their own once
  // the components both render count once (`nearScore`): not reported, named once per run
  const unscored = new Map() // the two names, sorted → the pair
  const pairKey = (a, b) => [a.name, b.name].sort().join('\0')
  const noteUnscored = (e, c) => { const k = pairKey(e, c); if (!unscored.has(k)) unscored.set(k, { file: e.path, line: lineOf(e.jsx.getSourceFile(), e.jsx), component: e.name, name: c.name, path: c.path }) }
  const unscoredExtras = () => (unscored.size ? { unscoredPairs: { count: unscored.size, pairs: [...unscored.values()] } } : {})
  const unscoredNote = () => (unscored.size ? `${unscored.size} pair(s) with too few features of their own to score (below)` : '')
  const printUnscored = () => {
    if (!unscored.size) return
    const shown = [...unscored.values()].slice(0, 3).map((d) => `${d.file}:${d.line} ${escapeName(d.component)} ~ <${escapeName(d.name)}>`).join('; ')
    dnaLog(`  ℹ ${unscored.size} pair(s) of library components not scored — made of the same library components, too few features of their own to compare (${NEAR_MIN_FEATURES} needed), and not an exact copy: ${shown}${unscored.size > 3 ? '; …' : ''}`)
  }
  const lookAll = built.components.filter((c) => (lookOf(c)?.base.size ?? 0) >= LOOK_MIN_SHARED)
  const lookLib = lookAll.filter((c) => !exclude.has(c.name))
  const lookNames = new Set(lookAll.map((c) => c.name))
  // #662 — a library component nothing can match is named, with why: no JSX dna can see, or too few
  // features for either rule (under minEvidence, and under NEAR_MIN_FEATURES distinct ones; #690: and
  // not a one-element component with LOOK_MIN_SHARED base classes)
  const unmatched = [...built.unmatched, ...built.components.filter((c) => bagSize(c.bag) < minEvidence && c.bag.size < NEAR_MIN_FEATURES && !lookNames.has(c.name)).map((c) => ({ name: c.name, path: c.path, reason: 'too-few-features', detail: `${bagSize(c.bag)} feature(s), too few to compare` }))]
    .sort((a, b) => a.name.localeCompare(b.name))
  if (unmatched.length) dnaLog(`  ℹ ${built.componentCount - unmatched.length} of ${built.componentCount} library component(s) can be matched; a rebuild of these cannot be detected: ${unmatched.map((u) => `${escapeName(u.name)} (${u.detail})`).join(', ')}`)
  if (unmatched.length) libraryExtras.unmatchedComponents = { count: unmatched.length, components: unmatched }
  // An empty library used to early-return "nothing to check" here — but that gates the CLONE
  // pass (issue #143) behind having a library it does NOT need: it clusters candidate subtrees
  // against EACH OTHER, no reference side. Greenfield surfaces (empty/sparse inventory) are
  // exactly where net-new shapes are invented and cloned, so this early return skipped the
  // clone pass precisely where it matters most. Instead: run on. With `lib` empty the rebuild
  // pass loop below iterates zero times (no rebuild findings — correct, there's nothing to
  // rebuild against), an empty `libraryAll` backs nothing so every sufficiently-repeated shape
  // stays clone-eligible (correct — an empty library backs nothing), and the terminal messages
  // below emit an honest "nothing to check" no-op only when the clone pass ALSO finds nothing.
  const libNames = new Set([...lib, ...nearLib, ...lookLib].map((c) => c.name))
  // #690 — matches dropped for no shared visual evidence (`visualGate`): counted and named once per
  // run (`printNoEvidence`), never dropped in silence
  const droppedNoEvidence = []
  const noEvidenceExtras = () => (droppedNoEvidence.length ? { droppedNoEvidence: { count: droppedNoEvidence.length, matches: droppedNoEvidence } } : {})
  const printNoEvidence = () => {
    if (!droppedNoEvidence.length) return
    const shown = droppedNoEvidence.slice(0, 3).map((d) => `${d.file}:${d.line} ~ <${escapeName(d.name)}> (${d.why})`).join('; ')
    dnaLog(`  ℹ ${droppedNoEvidence.length} structural match(es) not reported — no shared visual evidence (a match needs DOM and ${MIN_SHARED_CLASSES} classes in common with the component, ${MIN_SHARED_VISUAL} of them visual): ${shown}${droppedNoEvidence.length > 3 ? '; …' : ''}`)
  }

  // Same failure class as `runLint` (see `baseRefResolves` in lint.mjs): an unanswered or failed
  // git call, including an unresolvable `base`
  // (shallow clone / bad ref), identically to a genuinely-empty diff — checked here,
  // right before the diff-mode git calls it guards, so a real failure can never fall
  // through to "no JSX files changed vs <base>".
  let baseProblem = audit ? null : baseRefProblem(ROOT, base)
  // #662 — a staged run (the pre-commit hook, as `dna check`'s lint since #557): the index against
  // HEAD, files read as their staged blobs, untracked files never read. A merge's index is checked
  // the same way (the pre-merge-commit hook runs this too). No HEAD yet: every staged file is new.
  const stagedRun = staged && !audit
  let noBase = false
  if (baseProblem && stagedRun && base === 'HEAD' && unbornHead(ROOT)) { noBase = true; baseProblem = null }
  if (baseProblem) {
    const msg = baseProblem
    console.error(`✗ ${msg}`)
    return finish({ code: 1, status: 'error', error: msg }) // (#400: `finish` also carries `stateWarning`)
  }
  let files
  if (audit) {
    // #301 — the shared scope walk: excludePaths, normalised entries, node_modules never, each file once
    files = [...scanFiles(ROOT, cfg)]
  } else {
    // the normalised scope entries, as `runLint` uses (an empty entry would make git die on the pathspec)
    const scope = scanScope(cfg, ROOT)
    const lists = stagedRun
      ? gitChangeLists(ROOT, ['diff', '--cached', ...DIFF_FLAGS, '--name-only', '-z'], scope.include, undefined, { untracked: false })
      : gitChangeLists(ROOT, ['diff', ...DIFF_FLAGS, '--name-only', '-z', base], scope.include)
    if (lists.problem) {
      console.error(`✗ ${lists.problem}`)
      return finish({ code: 1, status: 'error', error: lists.problem })
    }
    // #416 — the diff names its files from the top of the repository (`fromTop`), `ls-files` from
    // the project root; a diff name outside the project is said, never dropped
    const [diffNames, untrackedNames] = lists.outs.map((o) => o.split('\0').filter(Boolean))
    outsideProject.push(...diffNames.filter((f) => fromTop(f, lists.prefix) === null))
    if (outsideProject.length) dnaLog(`  ⚠ ${outsideProjectLine(outsideProject, lists.prefix)}`)
    files = [...diffNames.map((f) => fromTop(f, lists.prefix)).filter((f) => f !== null), ...untrackedNames].filter((f) => inScanPaths(f, cfg, scope)) // #301 — excludePaths and node_modules, as the audit walk
  }
  // #331 review — a library file is never a candidate. Decided from the library's own file
  // set (real paths: whatever spelling a dirs entry has — `./src/components/` — and through
  // symbolic links), and, for files the library walk does not enter (hidden, dist, build
  // folders inside a dirs entry), from the normalised entries, as before.
  const libDirs = dirs.filter((d) => typeof d === 'string' && d).map((d) => path.resolve(ROOT, d))
  const inLibDir = (f) => {
    const abs = path.resolve(ROOT, f)
    let real = abs
    try { real = fs.realpathSync(abs) } catch {}
    return built.libraryPaths.has(real) || libDirs.some((d) => abs === d || abs.startsWith(d + path.sep))
  }
  // #662 — the text of a file: its staged blob in a staged run (null: not in the index), else the working tree
  const stagedSrc = new Map()
  if (stagedRun) {
    const want = files.filter((f) => /\.[jt]sx$/.test(f))
    const sb = stagedBlobs(ROOT, want)
    if (sb.problem) { console.error(`✗ ${sb.problem}`); return finish({ code: 1, status: 'error', error: sb.problem }) }
    const texts = blobTexts(ROOT, [...sb.blobs.values()].filter((b) => !b.problem), 'in the index')
    for (const f of want) {
      const b = sb.blobs.get(f)
      if (!b) continue // not in the index (a deletion)
      if (b.problem) stagedSrc.set(f, { problem: b.problem })
      else { const t = texts.get(b.sha); stagedSrc.set(f, t?.src !== undefined ? { src: t.src } : { problem: t?.problem ?? 'git cat-file gave no text' }) }
    }
  }
  const present = (f) => (stagedRun ? stagedSrc.has(f) : fs.existsSync(path.join(ROOT, f)))
  const readSource = (f) => {
    if (!stagedRun) return readProjectText(path.join(ROOT, f))
    const t = stagedSrc.get(f)
    if (t.problem) throw new Error(`not read from the index: ${t.problem}`)
    return t.src
  }
  // #662 — a changed library file is not a candidate subtree by subtree (primitives share
  // micro-shapes), but each of its components is compared WHOLE with the rest of the library by the
  // near-identical rule: a Tag added next to Badge with Badge's span and classes. --audit compares
  // every pair of library components once.
  const changedLib = new Set(audit ? [] : files.filter((f) => /\.[jt]sx$/.test(f) && inLibDir(f) && present(f)).map((f) => path.normalize(f)))
  files = files.filter((f) => /\.[jt]sx$/.test(f) && !inLibDir(f) && present(f))
  // #662 review — a vendored copy (a file under a `components.json` ui directory or `vendored.dirs`,
  // core/vendored.mjs, or a copy of the bundled shadcn registry's component of its name) is never a
  // candidate: its primitives share a shape by design (DialogHeader and AlertDialogHeader are the
  // same div), and the CLI that adds them must never be blocked. Named on one ℹ line. They are still
  // the library a screen or the project's own component is compared with.
  const baseSrcOf = new Map()
  const baseHas = new Set() // paths the base has at all (a link or unreadable blob is there, with no text)
  const baseAsked = new Set()
  let baseUnknown = false
  // the base blobs of `paths` not read yet (blob-only: ls-tree + cat-file, never a checkout); false
  // when the base cannot be read
  // #691 — every caller asks for all the paths it will need at once (2 git processes per call, never per pair)
  let baseProblemText = null
  const loadBase = (paths) => {
    if (audit || noBase || baseUnknown) return false
    const want = [...new Set(paths)].filter((p) => !baseAsked.has(p))
    if (!want.length) return true
    for (const p of want) baseAsked.add(p)
    const t = textsAt(ROOT, stagedRun ? 'HEAD' : base, want)
    if (t.problem) { baseUnknown = true; baseProblemText = t.problem; return false }
    for (const f of t.has) baseHas.add(f)
    for (const [f, src] of t.src) baseSrcOf.set(f, src)
    return true
  }
  const vendored = cfg.vendored === false ? null : findVendored(ROOT, cfg)
  const fingerprint = loadFingerprint()
  const vendoredWhy = new Map() // path → why, once per file
  // #690 — the text of a library file for the registry fingerprint: its staged blob in a staged run
  const libText = (rel) => {
    const t = stagedRun ? stagedSrc.get(rel) : null
    if (t && t.src !== undefined) return t.src
    try { return readProjectText(path.join(ROOT, rel)) } catch { return null }
  }
  const isRegistryCopy = (rel) => {
    if (fingerprint.problem) return false
    const src = libText(rel)
    return src !== null && !matchFile(fingerprint, rel, src).reason
  }
  // #690 — vendoring covers the third-party copies a project already has, never an ADDITION (as
  // #694's guard for bundled files, core/generated.mjs `bundledBaseMatcher`): in a diff, a file in a
  // vendored directory that the base does not have is the project's own code — compared like any
  // library file — unless it is a copy of the registry component of its name (`npx shadcn add`
  // keeps working: that copy stays vendored). A base that cannot be read judges it as the project's
  // code too; --audit has no base, and the directory decides. Each one is named (`vendoredNew`).
  const vendoredNew = []
  const vendoredOf = (rel) => {
    if (vendoredWhy.has(rel)) return vendoredWhy.get(rel)
    let why = null
    if (vendoredDirOf(vendored, rel)) {
      const isNew = audit ? false : noBase ? true : loadBase([rel]) ? !baseHas.has(rel) : null
      if (isNew === false) why = 'vendored directory'
      else if (isRegistryCopy(rel)) why = 'a copy of the shadcn registry component'
      else vendoredNew.push({ file: rel, reason: isNew ? 'new in this change' : 'the base could not be read' })
    } else if (isRegistryCopy(rel)) why = 'a copy of the shadcn registry component'
    vendoredWhy.set(rel, why)
    return why
  }
  const vendoredSkipped = []
  // one base read for every changed file in a vendored directory (2 git processes), not one per file
  if (!audit && !noBase && vendored) loadBase([...changedLib].filter((p) => vendoredDirOf(vendored, p)))
  // #690 — every component of a changed library file is a candidate (a wrapper, a one-element
  // component whose classes are in a cva), not only the ones with NEAR_MIN_FEATURES features; with
  // --audit, the ones a rule can compare (a wrapper is reported only when a change adds it)
  const libCandidates = built.components.filter((c) => !exclude.has(c.name))
    .filter((c) => (audit ? c.bag.size >= NEAR_MIN_FEATURES || lookNames.has(c.name) : changedLib.has(path.normalize(c.path)))).filter((c) => {
      if (!vendoredOf(c.path)) return true
      vendoredSkipped.push(c)
      return false
    })
  if (vendoredSkipped.length) dnaLog(`  ℹ ${vendoredSkipped.length} vendored library component(s) not compared with the rest of the library (their primitives share shapes by design): ${vendoredSkipped.map((c) => escapeName(c.name)).join(', ')}`)
  const newFiles = [...new Set(vendoredNew.map((v) => v.file))]
  if (newFiles.length) dnaLog(`  ℹ ${newFiles.length} file(s) in a vendored directory compared as the project's own code — vendoring covers the copies already there, and ${newFiles.length === 1 ? 'this is' : 'these are'} not a copy of a registry component: ${vendoredNew.filter((v, i, a) => a.findIndex((x) => x.file === v.file) === i).map((v) => `${escapeName(v.file)} (${v.reason})`).join(', ')}`)
  if (newFiles.length) libraryExtras.vendoredNew = { count: newFiles.length, files: vendoredNew.filter((v, i, a) => a.findIndex((x) => x.file === v.file) === i) }
  // the files a diff run read: the changed screens and the changed library files compared whole
  const filesShown = () => files.length + (audit ? 0 : new Set(libCandidates.map((c) => c.path)).size)
  // ── #662: library components that duplicate another library component ─────────
  // A changed library file's components (every one with --audit), each compared WHOLE with the
  // other library components by the near-identical rule only (containment would flag primitives
  // that legitimately share a micro-shape). A component whose root is a library component (a
  // wrapper: `<Button variant="primary" …/>`) is reuse, never compared. A pair both of which are
  // candidates is reported once, on the later one (by path, then name).
  const order = (c) => `${c.path}\0${c.name}`
  const candidateNames = new Set(libCandidates.map((c) => c.name))
  // #675 — WHICH of two near-identical components is the copy: the one this change ADDED (the other
  // is the existing component to reuse). A diff run reads the changed files as they were at the base:
  // a component is "added" when its file is not at the base or does not declare it there. `null`
  // when that cannot be known (--audit, a first commit, the base unreadable): the old order decides.
  const addedInChange = (file, name) => {
    if (!loadBase(libCandidates.map((c) => c.path))) return null
    if (!baseHas.has(file)) return true
    const src = baseSrcOf.get(file)
    if (src === undefined) return null // at the base but not readable as text: unknown, the old order decides
    const declared = declaresAtBase(file, src, name)
    return declared === null ? null : !declared
  }
  // #675 review — were two components that are BOTH at the base already near-identical THERE? Only
  // then is the pair not this change's: an edit that rewrites Pill's body into Badge's classes makes
  // a new copy of Badge, whatever the base held under the name Pill. Each is read as it was at the
  // base (its file's base blob), its nested library components expanded with today's shapes.
  // `null` when either base version cannot be read or has no JSX: the old order decides.
  const bagNow = new Map(built.components.map((c) => [c.name, c.bag]))
  const baseBagCache = new Map()
  // the base version of a library component: `{ bag, jsx, body }`, or null (module comment above)
  const baseSideOf = (c) => {
    const key = `${c.path}\0${c.name}`
    if (baseBagCache.has(key)) return baseBagCache.get(key)
    let side = null
    const src = baseSrcOf.get(c.path)
    if (src !== undefined) {
      try {
        const at = renderedRootAtBase(parse(c.path, src), c.name)
        if (at) side = { name: c.name, ...at, bag: bagOf(at.jsx, (tag) => (tag !== c.name ? bagNow.get(tag) ?? null : null)) }
      } catch { side = null }
    }
    baseBagCache.set(key, side)
    return side
  }
  // #690 — whether two library components (each `{ name, jsx, body, bag }`, as they are now or at the base)
  // are copies of each other: `{ score, via }` or null. NEAR-IDENTICAL (#662; #752: `exact-copy` when
  // the two are the same code) with shared visual evidence (`visualGate`), or the SAME LOOK when both
  // render one element. `onGated(why)` hears of a near-identical pair the gate dropped, `onUnscored()`
  // of one with too little of its own to score.
  const sideFacts = (side) => {
    const now = byName.get(side.name)
    if (now && now.jsx === side.jsx) return factsOf(now)
    const cls = [...side.bag.keys()].filter((f) => f.startsWith('cls:')).map((f) => f.slice(4))
    return visualFacts(side.jsx, side.jsx.getSourceFile(), cls, (tag) => (byName.has(tag) && tag !== side.name ? factsOf(byName.get(tag)).host : null))
  }
  const sideLook = (side) => {
    const now = byName.get(side.name)
    if (now && now.jsx === side.jsx) return lookOf(now)
    return isOneElement(side.jsx) && !byName.has(tagOf(side.jsx)) ? { tag: tagOf(side.jsx), base: classEvidence(side.jsx, side.jsx.getSourceFile()).base } : null
  }
  // #722 — the library components a side renders (as it is now, or at the base), and its bag with
  // the components in `shared` counted as one reference each (`OPAQUE`), the rest expanded as before
  const sideRenders = (side) => {
    const now = byName.get(side.name)
    return now && now.jsx === side.jsx ? rendersOf(side.name) : reach(side.jsx, side.jsx.getSourceFile(), new Set(), new Set([side.name]))
  }
  const opaqueBag = (side, shared) => {
    const open = new Set([side.name])
    const resolve = (tag) => {
      if (shared.has(tag)) return OPAQUE
      if (!byName.has(tag) || open.has(tag)) return null
      open.add(tag)
      const b = bagOf(byName.get(tag).jsx, resolve)
      open.delete(tag)
      return b
    }
    return bagOf(side.jsx, resolve)
  }
  // #722 — two components that both render the same library component (a Card, a Button, a Spinner)
  // each carry that component's whole expanded shape: the shared part supplies most of both feature
  // sets, so a form and a success message made of the same primitives scored as near-identical. What
  // both REUSE is one feature of each (`use:Card`), not evidence that one copies the other: the pair
  // is scored again with those components as references, and that score is the pair's.
  // #752 — with fewer than NEAR_MIN_FEATURES features left on a side there is nothing to score: a pair
  // that is the same code (`sameCode`) is an exact copy, any other is `unscored`, not a match. A pair
  // with enough left keeps its score; `exact` only words its line.
  const nearScore = (e, c) => {
    const near = nearIdentical(e.bag, c.bag)
    if (near < threshold) return { score: near }
    const rc = sideRenders(c)
    const shared = new Set([...sideRenders(e)].filter((t) => byName.has(t) && rc.has(t)))
    let score = near
    if (shared.size) {
      const a = opaqueBag(e, shared), b = opaqueBag(c, shared)
      if (a.size < NEAR_MIN_FEATURES || b.size < NEAR_MIN_FEATURES) return sameCode(e, c, ROOT) ? { score: near, exact: true } : { score: 0, unscored: true }
      score = Math.min(near, nearIdentical(a, b))
    }
    return { score, exact: score >= threshold && sameCode(e, c, ROOT) }
  }
  const pairMatch = (e, c, onGated = null, lookOnly = false, onUnscored = null) => {
    let best = null
    const near = lookOnly || formControlMismatch(e.bag, c.bag) ? { score: 0 } : nearScore(e, c) // #675: a Select beside Input is not its copy
    if (near.unscored) onUnscored?.()
    else if (near.score >= threshold) {
      const why = visualGate(sideFacts(e), sideFacts(c))
      if (!why) best = { score: near.score, via: near.exact ? 'exact-copy' : 'near-identical' }
      else if (onGated) onGated(why)
    }
    const le = best ? null : sideLook(e), lc = best ? null : sideLook(c) // (asked only when near-identical did not match)
    if (le && lc) {
      const look = sameLook(le, lc)
      if (look >= threshold) best = { score: look, via: 'same-look' }
    }
    return best
  }
  const nearAtBase = (e, c) => {
    if (!loadBase([e.path, c.path])) return null
    const be = baseSideOf(e), bc = baseSideOf(c)
    if (!be || !bc) return null
    return pairMatch(be, bc, null, /^[A-Z]/.test(tagOf(bc.jsx))) !== null
  }
  const libraryFindings = []
  const preexistingPairs = [] // near-identical pairs that were both there before this change: not this change's
  // #690 — a component this change ADDS whose whole render is one library component (`wrapperOf`):
  // reported as a wrapper, advisory, never blocking (`similar.block` included). It reuses the
  // component, so nothing drifts from the system's look; what it costs is a second name for one
  // thing, which may be on purpose (a domain mapping: priority → tone) — the agent decides, and
  // records why by listing it in `similar.exclude`. --audit does not report the wrappers a project
  // already has: those are its API, not this change's.
  const wrapperFindings = []
  const wrappable = new Set([...byName.keys(), ...reexportsWithoutShape])
  const compareLib = [...new Map([...nearLib, ...lookLib].map((c) => [c.name, c])).values()]
  // the library components `e` may be a copy of (#675: a wrapper's shape is the component it wraps:
  // it is reuse, never what another was copied from; a capitalised root is compared only by its look, #690)
  const comparableTo = (e, c) => c.name !== e.name && !(/^[A-Z]/.test(tagOf(c.jsx)) && (byName.has(tagOf(c.jsx)) || !lookNames.has(c.name)))
  // #691 — two passes: every candidate's matches first, then ONE base read for every pair the base
  // must judge (`nearAtBase`), then the decisions. A base read per pair was 2 git processes each:
  // 1,026 git calls for a 20-file commit at 10k files (the area-F speed test).
  const libMatches = []
  for (const e of libCandidates) {
    if (/^[A-Z]/.test(tagOf(e.jsx))) { // a component rendered by a component: reuse, or a wrapper
      const w = audit ? null : wrapperOf(e.jsx, wrappable, e.name)
      if (w && addedInChange(e.path, e.name) === true) wrapperFindings.push({ kind: 'wrapper', file: e.path, line: lineOf(e.jsx.getSourceFile(), e.jsx), component: e.name, name: w.name, path: byName.get(w.name)?.path ?? null, props: w.props })
      continue
    }
    const addedE = addedInChange(e.path, e.name)
    let gated = null
    const matches = []
    for (const c of compareLib) {
      if (!comparableTo(e, c)) continue
      // #722 — one renders the other: composition, never a rebuild (named when a rule matched it)
      if (composed(e.name, c.name)) {
        if (pairMatch(e, c, null, /^[A-Z]/.test(tagOf(c.jsx)))) noteComposition({ file: e.path, line: lineOf(e.jsx.getSourceFile(), e.jsx), component: e.name, name: c.name, path: c.path, why: compositionWhy(e.name, c.name) })
        continue
      }
      const m = pairMatch(e, c, (why) => { if (!gated) gated = { name: c.name, path: c.path, why } }, /^[A-Z]/.test(tagOf(c.jsx)), () => noteUnscored(e, c))
      if (!m) continue
      const addedC = candidateNames.has(c.name) ? addedInChange(c.path, c.name) : false // an unchanged file is at the base
      matches.push({ c, m, addedC })
    }
    libMatches.push({ e, addedE, matches, gated })
  }
  loadBase(libMatches.flatMap(({ e, addedE, matches }) => (addedE === false ? matches.filter((x) => x.addedC === false).flatMap((x) => [e.path, x.c.path]) : [])))
  for (const { e, addedE, matches, gated } of libMatches) {
    let best = null
    let pre = null
    for (const { c, m, addedC } of matches) {
      const sc = m.score
      if (addedE === true && addedC !== true) { /* e is the one added: the copy */ }
      else if (addedE !== true && addedC === true) continue // c is the one added: reported on c
      else if (addedE === false && addedC === false && nearAtBase(e, c) === true) { if (!pre || sc > pre.score) pre = { ...c, score: sc }; continue }
      // both at the base and not near-identical there: this change's edit made the copy — the edited
      // one (c unchanged: e; both edited: the later of the two, once)
      else if (candidateNames.has(c.name) && order(c) > order(e)) continue // the later of the two is reported
      // #752 — at the same score, the one it is an exact copy of is the one named
      if (!best || sc > best.score || (sc === best.score && m.via === 'exact-copy' && best.via !== 'exact-copy')) best = { ...c, score: sc, via: m.via }
    }
    if (best) libraryFindings.push({ kind: 'rebuild', file: e.path, line: lineOf(e.jsx.getSourceFile(), e.jsx), name: best.name, path: best.path, score: best.score, via: best.via, component: e.name })
    else if (pre) preexistingPairs.push({ file: e.path, component: e.name, name: pre.name, path: pre.path })
    else if (gated) droppedNoEvidence.push({ file: e.path, line: lineOf(e.jsx.getSourceFile(), e.jsx), name: gated.name, path: gated.path, why: gated.why, component: e.name })
  }
  // #675 review — one entry per unordered pair: two edited components that were already twins are
  // both candidates, and each named the other
  const pairSeen = new Set()
  const prePairs = preexistingPairs.filter((p) => {
    const key = [`${p.file}\0${p.component}`, `${p.path}\0${p.name}`].sort().join('\0\0')
    if (pairSeen.has(key)) return false
    pairSeen.add(key)
    return true
  })
  if (prePairs.length) {
    libraryExtras.preexistingNearIdentical = { count: prePairs.length, pairs: prePairs }
    dnaLog(`  ℹ ${prePairs.length} pair(s) of library components were already nearly identical before this change and a component of each was edited (${prePairs.slice(0, 5).map((p) => `${escapeName(p.component)} ~ ${escapeName(p.name)}`).join(', ')}${prePairs.length > 5 ? ', …' : ''}) — not this change's; \`dna similar --audit\` lists every pair`)
  }
  // ── #691: duplicates the sides of a merge each added ─────────────────────────
  // Two branches that each add a status component next to Badge pass alone; the duplicate exists
  // once both are merged. On a merge (core/merge-sides.mjs) the library components each side ADDED
  // since the merge base (in a file the base does not have, or does not declare them in) are
  // compared across the sides, with the same rules as above (`pairMatch`, `wrapperOf`), and with the
  // library as it is at the base. A pair is a duplicate when the two are near-identical or have the
  // same look, when both are copies of the same existing component, or when both stand for one (both
  // wrap <Badge>, or one wraps it and the other copies it). The one to keep: the existing library
  // component; else the one on the first side (the branch merged into: it is there already).
  // `similar.block` applies as for a rebuild; a pair of wrappers never blocks.
  function mergePass() {
    const ms = mergeSides(ROOT, { staged: stagedRun, base })
    if (!ms) return { mergeFindings: [], mergeInfo: null }
    if (ms.problem) {
      dnaLog(`  ⚠ the components the sides of a merge added were not compared: ${ms.problem}`)
      return { mergeFindings: [], mergeInfo: { problem: ms.problem } }
    }
    const short = ms.mergeBase.slice(0, 7)
    const perSide = ms.sides.map((s) => {
      const set = new Set(s.files.filter((f) => /\.[jt]sx$/.test(f) && inLibDir(f)).map((f) => path.normalize(f)))
      return built.components.filter((c) => set.has(path.normalize(c.path)) && !exclude.has(c.name))
    })
    const want = [...new Set(perSide.flat().map((c) => c.path))]
    const at = want.length ? textsAt(ROOT, ms.mergeBase, want) : { has: new Set(), src: new Map() }
    if (at.problem) {
      const problem = `the merge base ${short} could not be read (${at.problem})`
      dnaLog(`  ⚠ the components the sides of a merge added were not compared: ${problem}`)
      return { mergeFindings: [], mergeInfo: { problem } }
    }
    // a vendored copy (core/vendored.mjs: a registry copy, or a file the vendored directory already
    // had at the merge base) is never compared, as above; a file at the base whose text cannot be read
    // cannot say what it declared. Both are named.
    const vendoredSkip = new Set(), unknown = new Set()
    const added = perSide.map((list) => list.filter((c) => {
      const atBase = at.has.has(c.path)
      if ((atBase && vendored && vendoredDirOf(vendored, c.path)) || isRegistryCopy(c.path)) { vendoredSkip.add(c.name); return false }
      if (!atBase) return true
      const src = at.src.get(c.path)
      const declared = src === undefined ? null : declaresAtBase(c.path, src, c.name)
      if (declared === null) { unknown.add(c.name); return false }
      return !declared
    }))
    const addedNames = new Set(added.flat().map((c) => c.name))
    // what an added component stands for: the existing component it wraps (`wrap`), or the existing
    // one it is a copy of (`twin`, the best match: the rules of the library pass above)
    const standsCache = new Map()
    const standsFor = (c) => {
      if (standsCache.has(c.name)) return standsCache.get(c.name)
      let s = null
      if (/^[A-Z]/.test(tagOf(c.jsx))) { // a component rendered by a component: only a wrapper of an existing one counts
        const w = wrapperOf(c.jsx, wrappable, c.name)
        if (w && !addedNames.has(w.name)) s = { wrap: w.name }
      } else {
        let twin = null
        for (const l of compareLib) {
          if (addedNames.has(l.name) || !comparableTo(c, l) || composed(c.name, l.name)) continue // #722
          const m = pairMatch(c, l, null, /^[A-Z]/.test(tagOf(l.jsx)), () => noteUnscored(c, l))
          if (m && (!twin || m.score > twin.score)) twin = { name: l.name, score: m.score }
        }
        s = { twin }
      }
      standsCache.set(c.name, s)
      return s
    }
    const libKeep = (name) => ({ name, path: byName.get(name)?.path ?? null, why: 'library' })
    const out = []
    const found = []
    for (let i = 0; i < added.length; i++) {
      for (let j = i + 1; j < added.length; j++) {
        for (const x of added[i]) {
          for (const y of added[j]) {
            if (x.name === y.name) continue // the same component, on both sides
            const sx = standsFor(x), sy = standsFor(y)
            if (!sx || !sy) continue
            let dup = null
            if (sx.wrap && sy.wrap) { if (sx.wrap === sy.wrap) dup = { via: 'wrapper', keep: libKeep(sx.wrap) } }
            else if (sx.wrap || sy.wrap) {
              const w = sx.wrap ?? sy.wrap
              const t = (sx.wrap ? sy : sx).twin
              if (t?.name === w) dup = { via: 'wrapper-and-copy', score: t.score, keep: libKeep(w) }
            } else {
              const m = composed(x.name, y.name) ? null : pairMatch(y, x, null, false, () => noteUnscored(y, x)) // the later side's against the earlier side's (#722: never one built from the other)
              if (m) {
                const t = [sx.twin, sy.twin].filter(Boolean).sort((a, b) => b.score - a.score)[0]
                dup = { via: m.via, score: m.score, keep: t ? libKeep(t.name) : { name: x.name, path: x.path, why: 'first-side' } }
              } else if (sx.twin && sy.twin && sx.twin.name === sy.twin.name) dup = { via: 'copies', score: Math.min(sx.twin.score, sy.twin.score), keep: libKeep(sx.twin.name) }
            }
            if (!dup) continue
            unscored.delete(pairKey(x, y)) // #752 — reported after all, as two copies of one component
            const one = (c, s) => ({ component: c.name, file: c.path, line: lineOf(c.jsx.getSourceFile(), c.jsx), side: ms.sides[s].label })
            found.push({ x, i, y, j, finding: { kind: 'merge-duplicate', ...dup, components: [one(x, i), one(y, j)], ...(block ? { blocking: dup.via !== 'wrapper' } : {}) } })
          }
        }
      }
    }
    // #691 review — a pair that already lived together on one side is not this merge's: y on x's side
    // already (b's commit cherry-picked onto main), or x on y's (a stacked branch after a squash
    // merge of the branch below it). Then one branch held both before the merge, and the per-commit
    // check judged them there. "On a side" is: that side's commit has the component's file, at the
    // same path, declaring it by name — the identity `addedInChange` uses. Read only for pairs found
    // (one `git cat-file --batch` for all of them); a side that cannot be read keeps the pair, named.
    const togetherOn = []
    let sideProblem = null
    if (found.length) {
      const asks = found.flatMap(({ x, i, y, j }) => [{ rev: ms.sides[i].rev, path: y.path }, { rev: ms.sides[j].rev, path: x.path }])
      const r = filesAtRevs(ROOT, asks)
      if (r.problem) sideProblem = r.problem
      const onSide = (c, s) => {
        if (r.problem) return false
        const src = r.texts.get(`${ms.sides[s].rev}:${c.path}`)
        return typeof src === 'string' && declaresAtBase(c.path, src, c.name) === true
      }
      for (const f of found) {
        if (onSide(f.y, f.i) || onSide(f.x, f.j)) togetherOn.push(f)
        else out.push(f.finding)
      }
    }
    if (sideProblem) dnaLog(`  ⚠ merge: whether a duplicate pair was already together on one side could not be read (${sideProblem}) — each pair is reported`)
    const counts = ms.sides.map((s, i) => `${escapeName(s.label)} ${added[i].length}`).join(', ')
    const notes = [
      vendoredSkip.size ? `; ${vendoredSkip.size} vendored cop${vendoredSkip.size === 1 ? 'y' : 'ies'} not compared (${[...vendoredSkip].map(escapeName).join(', ')})` : '',
      togetherOn.length ? `; ${togetherOn.length} like pair(s) already together on one side before this merge, not this merge's (${togetherOn.map((f) => `${escapeName(f.x.name)} ~ ${escapeName(f.y.name)}`).join(', ')})` : '',
      unknown.size ? `; ${unknown.size} not compared — the merge base has their file and dna could not read what it declared (${[...unknown].map(escapeName).join(', ')})` : '',
    ].join('')
    dnaLog(`  ℹ merge: library components each side added since ${short} — ${counts} — compared with each other${notes}`)
    const mergeInfo = {
      mergeBase: ms.mergeBase,
      inProgress: ms.inProgress,
      sides: ms.sides.map((s, i) => ({ label: s.label, rev: s.rev, added: added[i].map((c) => c.name) })),
      ...(vendoredSkip.size ? { vendoredSkipped: [...vendoredSkip] } : {}),
      ...(unknown.size ? { unknown: [...unknown] } : {}),
      ...(togetherOn.length ? { alreadyTogether: togetherOn.map((f) => ({ components: [f.x.name, f.y.name] })) } : {}),
      ...(sideProblem ? { sideProblem } : {}),
    }
    return { mergeFindings: out, mergeInfo }
  }
  const { mergeFindings, mergeInfo } = audit || noBase ? { mergeFindings: [], mergeInfo: null } : mergePass()
  if (mergeInfo) libraryExtras.merge = mergeInfo
  if (!files.length && !libraryFindings.length && !wrapperFindings.length && !mergeFindings.length) {
    const thin = unscoredNote() // #752
    const libNote = !libCandidates.length ? (thin && `; ${thin}`)
      : prePairs.length ? `; ${libCandidates.length} library component(s) compared whole with the rest of the library: none is a new near-identical copy (${prePairs.length} pair(s) already were before this change, above)${thin && `; ${thin}`}`
      : thin ? `; ${libCandidates.length} library component(s) compared whole with the rest of the library: no copy found, ${thin}`
      : `; ${libCandidates.length} library component(s) compared whole with the rest of the library: none is nearly identical to another`
    // #690 — a diff whose changed JSX files are all library files is not "no JSX files changed":
    // that line hid the files (and the vendored skip) behind a claim that nothing changed. It says
    // how many changed, and what became of them.
    const head = audit || !changedLib.size ? `similar — nothing to check (no JSX files ${audit ? 'in scope' : `changed vs ${base}; --audit for a full scan`})`
      : `similar — ${changedLib.size} changed JSX file(s) vs ${base}, all in the library (inventory.dirs)${libCandidates.length ? '' : vendoredSkipped.length ? ': vendored copies, not compared (above)' : ': no component in them a rule can compare'}`
    dnaLog(`${head}${libNote}`)
    printNoEvidence()
    printComposition()
    printUnscored()
    logConfigWarnings()
    // #331 — the library's own skips (a broken or too-deep library file) are said here too
    for (const s of skips) dnaLog(`  ⚠ skipped: ${s.file} — ${s.detail}`)
    reportLastAudit()
    if (audit) recordAudit(0, 0, 0, 0)
    return finish(withLastAudit({ code: 0, status: 'no-op', reason: audit ? 'no-files' : 'no-changes', ...(skips.length ? { skipped: skippedResult(skips) } : {}), ...(configWarnings.length ? { configWarnings } : {}), ...libraryExtras, ...noEvidenceExtras(), ...compositionExtras(), ...unscoredExtras() }))
  }

  const findings = []
  // Clone pass (this issue): a pool of every net-new candidate subtree — one with enough
  // structure to matter (≥minEvidence) that is NOT a usage of a library component and does
  // NOT resemble any inventory component. A subtree that DOES resemble a component is the
  // rebuild pass's job (`findings`), so it is deliberately kept OUT of this pool — that's
  // the "don't double-report" rule, enforced at collection time, not after. Position spans
  // (start/end) are kept so a repeated card's inner (also-repeated) spans can be suppressed
  // in favour of the outermost repeated shape. Reuses the SAME feature-bag/containment
  // scoring the rebuild pass uses — no second scorer.
  const clonePool = []
  // Issue #216 — rebuild matches dropped by `minCoverage`: NEVER silently dropped (design
  // law) — counted and printed once per run, plus carried on the result object / MCP
  // payload so a caller can see exactly what raising/lowering the knob would affect.
  const droppedForCoverage = []
  let subtreesChecked = 0
  // The best library match of one candidate subtree's bag: `{ best, bestDropped }`. Containment
  // (bags of ≥ minEvidence features) and, #662, the near-identical rule (any size ≥
  // NEAR_MIN_FEATURES distinct features) — the higher score wins; `via` says which rule matched.
  // #690 — `node` (in parsed file `sf`) is the candidate; every match also needs shared visual
  // evidence (`visualGate`), and a one-element library component is matched by its look
  // (`sameLook`). `gated`: the best match the gate dropped, when nothing else matched.
  // #722 — what a library component writes itself (`own`: its bag with every library component it
  // renders as a reference, those references left out) and the parts it is made of (`parts`: the
  // expanded shape of each component it uses, once per use). `null` when it renders no library
  // component: all of it is its own.
  const ownCache = new Map()
  const ownOf = (c) => {
    if (ownCache.has(c.name)) return ownCache.get(c.name)
    const kids = new Set([...rendersOf(c.name)].filter((t) => t !== c.name && byName.has(t)))
    let r = null
    if (kids.size) {
      const own = new Map(), parts = new Map()
      for (const [f, n] of opaqueBag(c, kids)) {
        const use = /(?:^root:|>)use:(.+)$/.exec(f)
        if (!use) { own.set(f, n); continue }
        for (const [g, k] of byName.get(use[1])?.bag ?? []) parts.set(g, (parts.get(g) || 0) + k * n)
      }
      r = { own, parts }
    }
    ownCache.set(c.name, r)
    return r
  }
  // how much of a composite's own markup the candidate holds once the parts are taken out of it: a
  // candidate explained by hand-built copies of those parts (an <input> with Input's classes inside a
  // form) holds the parts, not the composite (1 for a component that renders no other)
  const ownCoverage = (bag, c) => {
    const o = ownOf(c)
    if (!o) return 1
    const total = bagSize(o.own)
    if (!total) return 0
    let inter = 0
    for (const [f, n] of o.own) {
      const left = (bag.get(f) || 0) - (o.parts.get(f) || 0)
      if (left > 0) inter += Math.min(n, left)
    }
    return inter / total
  }
  const bestMatch = (bag, node, sf) => {
    let best = null
    let bestDropped = null
    let gated = null
    let candFacts = null
    // #722 — what the candidate subtree renders (through the library and its file's own components):
    // a subtree that renders <c> is composition. Asked only of a match.
    let made = null
    let composedHit = null
    const size = bagSize(bag)
    const consider = (c, sc, via) => {
      made ??= reach(node, sf)
      if (made.has(c.name)) {
        if (!composedHit || sc > composedHit.score) composedHit = { ...c, score: sc, why: `it renders <${escapeName(c.name)}>` }
        return
      }
      // #722 — a component made of library components is rebuilt only when the candidate also has what
      // it writes ITSELF: a candidate explained by the parts it shares with them (a hand-built input
      // inside a form, matching LoginForm through its <Input>s) is a rebuild of that part, found below
      if (via !== 'same-look' && ownCoverage(bag, c) < threshold) return
      if (via !== 'same-look') {
        candFacts ??= visualFacts(node, sf, [...bag.keys()].filter((f) => f.startsWith('cls:')).map((f) => f.slice(4)))
        const why = visualGate(candFacts, factsOf(c))
        if (why) { if (!gated || sc > gated.score) gated = { ...c, score: sc, why }; return }
      }
      // Issue #216 — coverage = candidate bag size / matched component bag size
      // (smaller/larger, per the size-comparability guard below). Only gates
      // REPORTING; a match below minCoverage still counts as "backed" for the clone
      // pass below (`libraryAll.some(...)`, deliberately untouched by this issue).
      const coverage = size / bagSize(c.bag)
      if (coverage < minCoverage) {
        if (!bestDropped || sc > bestDropped.score) bestDropped = { ...c, score: sc, coverage }
        return
      }
      if (!best || sc > best.score) best = { ...c, score: sc, via }
    }
    if (size >= minEvidence) {
      for (const c of lib) {
        // size comparability: containment alone lets a huge component "explain" any
        // small subtree (everything is 100% contained in AuthLayout). A rebuild is
        // roughly the component's size — require ≥ half its bag.
        if (size < 0.5 * bagSize(c.bag)) continue
        if (formControlMismatch(bag, c.bag)) continue // #675
        const sc = containment(bag, c.bag)
        if (sc >= threshold) consider(c, sc, 'containment')
      }
    }
    for (const c of nearLib) {
      const sc = formControlMismatch(bag, c.bag) ? 0 : nearIdentical(bag, c.bag) // #675
      if (sc >= threshold && !(best && best.name === c.name && best.score >= sc)) consider(c, sc, 'near-identical')
    }
    // the look is asked only when no other rule matched: a match the bag rules make keeps its score
    const look = best ? null : lookOfNode(node, sf)
    if (look) {
      for (const c of lookLib) {
        const sc = sameLook(look, lookOf(c))
        if (sc >= threshold && !(best && best.name === c.name && best.score >= sc)) consider(c, sc, 'same-look')
      }
    }
    return { best, bestDropped, gated: best ? null : gated, composed: best ? null : composedHit }
  }
  // #690 — a candidate element's look, for `sameLook`: a host element with LOOK_MIN_SHARED base
  // classes, while the library has a one-element component to compare it with; else null
  const nodeLooks = new WeakMap()
  const lookOfNode = (node, sf) => {
    if (!lookLib.length || !isHostTag(tagOf(node))) return null
    if (nodeLooks.has(node)) return nodeLooks.get(node)
    const base = classEvidence(node, sf).base
    const look = base.size >= LOOK_MIN_SHARED ? { tag: tagOf(node), base } : null
    nodeLooks.set(node, look)
    return look
  }
  let lastGated = null
  // Every rebuild in one parsed file. `sink` (the run's own files) also collects the clone pool,
  // the minCoverage drops and the count; without it (#662: the file as it was at the base, for
  // `similar.block`) only the rebuilds are returned.
  const rebuildsIn = (sf, file, sink = null) => {
    const out = []
    const visit = (node) => {
      if (isEl(node) && !libNames.has(tagOf(node))) { // a usage is reuse, not duplication
        const bag = bagOf(node)
        const size = bagSize(bag)
        if (size >= minEvidence || bag.size >= NEAR_MIN_FEATURES || lookOfNode(node, sf)) {
          if (sink) subtreesChecked++
          const { best, bestDropped, gated, composed: composedHit } = bestMatch(bag, node, sf)
          if (best) { out.push({ kind: 'rebuild', file, line: lineOf(sf, node), name: best.name, path: best.path, score: best.score, via: best.via }); return } // don't descend into a match
          if (sink && composedHit) noteComposition({ file, line: lineOf(sf, node), name: composedHit.name, path: composedHit.path, why: composedHit.why })
          if (sink && bestDropped) {
            droppedForCoverage.push({ file, line: lineOf(sf, node), name: bestDropped.name, path: bestDropped.path, coverage: bestDropped.coverage })
          }
          // #690 — a match the evidence gate dropped: named once, for the outermost subtree only (a
          // classless tree's descendants match the same way)
          if (sink && gated && !(lastGated && lastGated.file === file && node.getStart(sf) >= lastGated.start && node.getEnd() <= lastGated.end)) {
            lastGated = { file, start: node.getStart(sf), end: node.getEnd() }
            droppedNoEvidence.push({ file, line: lineOf(sf, node), name: gated.name, path: gated.path, why: gated.why })
          }
          // Not a rebuild of any (non-excluded) component. Only a clone candidate if it
          // also isn't backed by ANY inventory component (including excluded/generic ones).
          if (sink && size >= minEvidence) {
            const backed = libraryAll.some((c) => size >= 0.5 * bagSize(c.bag) && !formControlMismatch(bag, c.bag) && containment(bag, c.bag) >= threshold) || nearAll.some((c) => !formControlMismatch(bag, c.bag) && nearIdentical(bag, c.bag) >= threshold)
            if (!backed) {
              let rootRole = ''
              for (const f of bag.keys()) if (f.startsWith('root:')) { rootRole = f; break }
              clonePool.push({ file, line: lineOf(sf, node), start: node.getStart(sf), end: node.getEnd(), bag, size, rootRole })
            }
          }
        }
      }
      node.forEachChild(visit)
    }
    visit(sf)
    return out
  }
  const parsedOf = new Map() // file → its parsed source, for the base comparison below
  for (const file of files) {
    let sf
    try { sf = parse(file, readSource(file)) }
    catch (e) { skips.push({ file, reason: e instanceof JsTsParseError ? 'parse-error' : 'error', detail: e.message }); continue }
    parsedOf.set(file, sf)
    findings.push(...rebuildsIn(sf, file, true))
  }

  subtreesChecked += libCandidates.length
  findings.push(...libraryFindings)

  // ── #662: similar.block — which rebuilds are errors ───────────────────────────
  // --audit: every one. A diff (the hook): a rebuild is "already in this file before the change"
  // — a warning — when the file at the base (HEAD for a staged run) had as many rebuilds of that
  // component; a library component already declared in its file at the base likewise. A file
  // the base does not have (or no base at all: a first commit) is new: its rebuilds block.
  if (block && findings.length) {
    // #691 — through `loadBase`: a file it already read is not read again
    const baseTexts = baseSrcOf
    if (!audit && !noBase && !loadBase(findings.map((f) => f.file))) configWarnings.push(`similar.block: the base could not be read (${baseProblemText ?? 'git gave no answer'}) — every rebuild in the change is treated as new`)
    const baseCounts = new Map() // file → Map(component name → count)
    const declaredAtBase = (file, name) => {
      const src = baseTexts.get(file)
      if (src === undefined) return false
      return declaresAtBase(file, src, name) === true
    }
    const countAtBase = (file, name) => {
      if (!baseCounts.has(file)) {
        const m = new Map()
        const src = baseTexts.get(file)
        if (src !== undefined) {
          try { for (const f of rebuildsIn(parse(file, src), file)) m.set(f.name, (m.get(f.name) || 0) + 1) } catch {}
        }
        baseCounts.set(file, m)
      }
      return baseCounts.get(file).get(name) || 0
    }
    const nowCounts = new Map()
    for (const f of findings) { const k = `${f.file}\0${f.name}`; nowCounts.set(k, (nowCounts.get(k) || 0) + 1) }
    for (const f of findings) {
      if (audit) { f.blocking = true; continue }
      const already = f.component ? declaredAtBase(f.file, f.component) : countAtBase(f.file, f.name) >= nowCounts.get(`${f.file}\0${f.name}`)
      f.blocking = !already
      if (already) f.note = 'already in this file before the change'
    }
  }

  // ── clone / all-pairs pass ───────────────────────────────────────────────────
  // ADVISORY, exit 0, always — same class as the rebuild pass (MAINTAINERS non-neg #2).
  // Precision over recall (non-neg #1): one false positive disables the whole `dna similar`
  // check, so every choice below biases to UNDER-report.
  //  - bidirectional containment ≥ threshold (each subtree explains the other), not a single
  //    direction — near-identical, not merely "one contains the other". This also self-bounds
  //    the size ratio to ≤ 1/threshold, so no separate size guard is needed.
  //  - bucket by root role: a near-identical clone shares its root role, so pairwise scoring
  //    stays within small buckets instead of O(n²) across the whole pool (the prefilter the
  //    issue calls for), alongside the minEvidence prefilter already applied at collection.
  //  - greedy STAR clustering, largest bag first as the seed: every member is directly similar
  //    to the seed, so a cluster can never drift off-shape through a transitive chain
  //    (A~B, B~C, A≁C) — the classic clustering false positive.
  const biContained = (a, b) => containment(a.bag, b.bag) >= threshold && containment(b.bag, a.bag) >= threshold
  // Two subtrees that positionally overlap (same file, intersecting spans) are an ancestor
  // and its descendant, never two independent copies — a subtree is always near-identical to
  // a thin wrapper around itself, which would be a pure false positive. Only non-overlapping
  // subtrees can be clones of each other.
  const overlaps = (a, b) => a.file === b.file && a.start < b.end && b.start < a.end
  const buckets = new Map()
  for (const s of clonePool) { if (!buckets.has(s.rootRole)) buckets.set(s.rootRole, []); buckets.get(s.rootRole).push(s) }
  const rawClusters = []
  for (const bucket of buckets.values()) {
    const items = bucket.slice().sort((a, b) => b.size - a.size)
    const used = new Set()
    for (let i = 0; i < items.length; i++) {
      if (used.has(i)) continue
      used.add(i)
      const members = [items[i]]
      for (let j = i + 1; j < items.length; j++) {
        if (used.has(j)) continue
        if (members.some((m) => overlaps(items[j], m))) continue // no ancestor/descendant in one cluster
        if (biContained(items[j], items[i])) { members.push(items[j]); used.add(j) }
      }
      if (members.length >= 2) rawClusters.push(members)
    }
  }
  // Report the OUTERMOST repeated shape, not its (also-repeated) inner parts: drop a cluster
  // whose every member is positionally nested inside an already-accepted, larger cluster's
  // members. Extracting the card component subsumes extracting its repeated inner title.
  rawClusters.sort((a, b) => b[0].size - a[0].size)
  const nestedIn = (m, big) => m.file === big.file && m.start >= big.start && m.end <= big.end
  const accepted = []
  for (const cl of rawClusters) {
    const covered = cl.every((m) => accepted.some((acc) => acc.some((bm) => nestedIn(m, bm))))
    if (!covered) accepted.push(cl)
  }
  const cloneFindings = accepted.map((members) => ({
    kind: 'clone',
    size: members.length,
    evidence: Math.min(...members.map((m) => m.size)),
    occurrences: members
      .map((m) => ({ file: m.file, line: m.line }))
      .sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line)),
  }))

  const skipped = skippedResult(skips)
  const logSkips = () => { for (const s of skips) dnaLog(`  ⚠ skipped: ${s.file} — ${s.detail}`) }
  // Issue #216 — printed once per run, in every exit path that reaches this point
  // (findings or not), so a match dropped by `minCoverage` is never silently absorbed
  // into an otherwise-clean "pass" result (design law: information must never disappear
  // silently).
  const printDroppedCoverage = () => {
    if (!droppedForCoverage.length) return
    dnaLog(`\n⚠ ${droppedForCoverage.length} match(es) below similar.minCoverage (${minCoverage}) — not reported; raise or lower the knob`)
    for (const d of droppedForCoverage) dnaLog(`  ${d.file}:${d.line}  <${d.name}> (${d.path}) — coverage ${Math.round(d.coverage * 100)}%`)
  }
  // #690 — a new component that only wraps a library component: advisory, never blocking
  const printWrappers = () => {
    if (!wrapperFindings.length) return
    dnaLog(`\n⚠ similar — ${wrapperFindings.length} new component(s) only wrap an existing one:`)
    for (const w of wrapperFindings) {
      const use = `<${w.name}${w.props.length ? ' ' + w.props.join(' ') : ''}>`
      dnaLog(`  ${w.file}:${w.line}  ${escapeName(w.component)} renders only ${use}${w.path ? ` (${w.path})` : ''}; use ${use} directly, or record why it exists: add "${escapeName(w.component)}" to similar.exclude`)
    }
  }
  // #691 — duplicates the sides of a merge each added, with the one to keep
  const printMerge = () => {
    if (!mergeFindings.length) return
    const blockingN = mergeFindings.filter((f) => f.blocking).length
    dnaLog(`\n${blockingN ? '✗' : '⚠'} similar — ${mergeFindings.length} duplicate(s) across the sides of this merge (components each side added since the merge base ${mergeInfo.mergeBase.slice(0, 7)})${block ? ` — similar.block: true, ${blockingN} of them block${blockingN === 1 ? 's' : ''}` : ''}:`)
    for (const f of mergeFindings) {
      const [x, y] = f.components
      const pct = f.score !== undefined ? ` (${Math.round(f.score * 100)}%)` : ''
      const keep = `<${escapeName(f.keep.name)}>${f.keep.path ? ` (${f.keep.path})` : ''}`
      const what = f.via === 'wrapper' ? `both wrap ${keep}`
        : f.via === 'wrapper-and-copy' ? `both stand for ${keep}: one wraps it, the other is a copy of it${pct}`
        : f.via === 'copies' ? `both are copies of ${keep}${pct}`
        : `${f.via === 'exact-copy' ? 'an exact copy, the same file with only its own names changed' : 'nearly identical'}${pct}${f.keep.why === 'library' ? `, and the library has a component like them: ${keep}` : ''}`
      const todo = f.keep.why === 'library'
        ? `keep <${escapeName(f.keep.name)}>, the existing component, and use it in place of both, or record why ${f.via === 'wrapper' || f.via === 'wrapper-and-copy' ? 'one of them exists' : 'both exist'}: add its name to similar.exclude`
        : `keep ${escapeName(x.component)}, already on ${escapeName(x.side)}, and use it in place of ${escapeName(y.component)}, or record why both exist: add "${escapeName(y.component)}" to similar.exclude`
      dnaLog(`  ${x.file}:${x.line}  ${escapeName(x.component)} (${escapeName(x.side)}) and ${y.file}:${y.line}  ${escapeName(y.component)} (${escapeName(y.side)}): ${what}; ${todo}`)
    }
  }
  const printClones = () => {
    if (!cloneFindings.length) return
    dnaLog(`\n⚠ similar — ${cloneFindings.length} clone cluster(s): a shape repeated across files with NO backing component — extract one and reuse it:`)
    for (const c of cloneFindings) {
      dnaLog(`  repeated ${c.size}× (${c.evidence}-feature shape, no component):`)
      for (const o of c.occurrences) dnaLog(`    ${o.file}:${o.line}`)
    }
  }

  // Both detection classes are ADVISORY (exit 0). The clone pass NEVER adds a non-zero exit
  // path — a clone is structural/fuzzy and can be coincidental, the same reason the rebuild
  // pass is advisory (MAINTAINERS non-neg #2). `status: 'findings'` covers either/both.
  // Issue #216 — `configWarnings`/`droppedForCoverage` are attached to whichever result
  // shape a branch returns, via this spread — never invented on branches that can't have
  // them (the early no-identity/disabled/no-ts/no-dirs returns above, before any config
  // value or subtree is even read).
  const coverageExtras = { ...(configWarnings.length ? { configWarnings } : {}), ...(droppedForCoverage.length ? { droppedForCoverage: { count: droppedForCoverage.length, matches: droppedForCoverage } } : {}), ...libraryExtras, ...noEvidenceExtras(), ...compositionExtras(), ...unscoredExtras(), ...(wrapperFindings.length ? { wrapperFindings } : {}), ...(mergeFindings.length ? { mergeFindings } : {}) }
  if (findings.length || cloneFindings.length || droppedForCoverage.length || wrapperFindings.length || mergeFindings.length) {
    if (findings.length) {
      // #662 — with similar.block, the rebuilds that block are said in the headline (✗), and one
      // that stays a warning says why on the line after it (the finding line keeps its shape:
      // dna_similar reads it)
      const blockingCount = findings.filter((f) => f.blocking).length
      const blockNote = block ? ` — similar.block: true, ${blockingCount} of them block${blockingCount === 1 ? 's' : ''}` : ''
      dnaLog(`\n${blockingCount ? '✗' : '⚠'} similar — ${findings.length} subtree(s) look like a rebuild of an existing component (${subtreesChecked} checked, ${filesShown()} file(s), threshold ${Math.round(threshold * 100)}%)${blockNote}:`)
      for (const f of findings) {
        dnaLog(`  ${f.file}:${f.line}  ${Math.round(f.score * 100)}% match to <${f.name}> (${f.path}); use it instead of rebuilding it`)
        if (f.component && f.via === 'same-look') dnaLog(`      (library component ${escapeName(f.component)} looks like ${escapeName(f.name)}: one element with ${escapeName(f.name)}'s base classes)`)
        else if (f.component && f.via === 'exact-copy') dnaLog(`      (library component ${escapeName(f.component)} is an exact copy of ${escapeName(f.name)}: the same file with only its own names changed)`)
        else if (f.component) dnaLog(`      (library component ${escapeName(f.component)} is nearly identical to ${escapeName(f.name)}: the same root element and almost the same classes)`)
        else if (f.via === 'same-look') dnaLog(`      (the same look: an element with the base classes of ${escapeName(f.name)}, which renders one element)`)
        if (f.note) dnaLog(`      (${f.note} — a warning, not blocking)`)
      }
    }
    printWrappers()
    printMerge()
    printClones()
    printDroppedCoverage()
    printNoEvidence()
    printComposition()
    printUnscored()
    logConfigWarnings()
    logSkips()
    // (#334 review — recorded first: a run whose summary could not be written exits 1, so
    // its advisory line does not say "exit 0")
    recordAudit(findings.length, cloneFindings.length, files.length, subtreesChecked)
    const blocking = [...findings, ...mergeFindings].filter((f) => f.blocking)
    if (blocking.length) {
      dnaLog(`\n  blocked (similar.block: true): reuse the component named above, or extract or document the similarity and set similar.block to false to make rebuilds warnings again.`)
      // #691 review — a refused merge waits for its commit (MERGE_HEAD): say how to conclude it
      if (mergeInfo?.inProgress && mergeFindings.some((f) => f.blocking)) dnaLog(`  the merge is not committed yet: once the duplicate is removed or listed in similar.exclude, \`git add\` the change and run \`git commit\` to conclude the merge (or \`git merge --abort\` to drop it).`)
    } else if (findings.length || cloneFindings.length || wrapperFindings.length || mergeFindings.length) dnaLog(`\n  advisory${guard.failures.length ? '' : ' (exit 0)'}: if the similarity is intentional, extract or document it.`)
    return finish({ code: blocking.length ? 1 : 0, status: findings.length || cloneFindings.length || wrapperFindings.length || mergeFindings.length ? 'findings' : 'pass', skipped, findings, cloneFindings, ...(block ? { blocking: blocking.length } : {}), ...coverageExtras })
  }
  if (!subtreesChecked) {
    dnaLog(`similar — nothing to check (no JSX subtrees with ≥${minEvidence} features in ${files.length} scanned file(s))`)
    printNoEvidence()
    printComposition()
    printUnscored()
    logConfigWarnings()
    logSkips()
    reportLastAudit()
    recordAudit(0, 0, files.length, 0)
    return finish(withLastAudit({ code: 0, status: 'no-op', reason: 'no-subtrees', skipped, findings: [], cloneFindings: [], ...coverageExtras }))
  }
  // Empty library: the rebuild pass had nothing to score against, so only the clone pass could
  // have found anything — and if we're here it didn't. Report an honest "nothing to do" no-op
  // (not a "pass" that claims it scored subtrees against a 0-component library, which it can't).
  if (!lib.length && !nearLib.length && !lookLib.length) {
    dnaLog(`similar — nothing to check (inventory dirs contain no components with enough structure/classes to match, and no shape is repeated across files without a component)`)
    printNoEvidence()
    printComposition()
    printUnscored()
    logConfigWarnings()
    logSkips()
    reportLastAudit()
    recordAudit(0, 0, files.length, subtreesChecked)
    return finish(withLastAudit({ code: 0, status: 'no-op', reason: 'empty-library', skipped, findings: [], cloneFindings: [], ...coverageExtras }))
  }
  dnaLog(`✓ similar — ${subtreesChecked} subtree(s) across ${filesShown()} file(s): nothing scores ≥${Math.round(threshold * 100)}% against the ${new Set([...lib, ...nearLib, ...lookLib].map((c) => c.name)).size}-component library, and no shape is repeated across files without a component${unscored.size ? `; ${unscoredNote()}` : ''}`)
  printNoEvidence()
  printComposition()
  printUnscored()
  logConfigWarnings()
  logSkips()
  recordAudit(0, 0, files.length, subtreesChecked)
  return finish({ code: 0, status: 'pass', skipped, findings: [], cloneFindings: [], ...coverageExtras })
}
