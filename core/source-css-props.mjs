/**
 * Issue #520 (M2-3, ADR-0006 §1) — CSS custom properties as a SYSTEM SOURCE: every `--name:
 * value` the token-source stylesheets declare (core/system-sources.mjs has the contract and the
 * registry). `buildModel` (core/model.mjs), `dna start`'s value scan (`cssVarValues`,
 * core/start.mjs) and `dna doctor`'s `tokenScopes` check read the stylesheets through it, each
 * as it read them before: one read and one parse per file, in the order given.
 *
 * `declContextSegments`, `declContext` and `customPropDefinitions` moved here from
 * core/model.mjs unchanged; model.mjs re-exports them.
 */
import path from 'node:path'
import { STYLESHEET_RE, parseStylesheet, walkStyleDecls, hasInterpolation } from './style-syntax.mjs'
import { customPropName, unsupportedCustomProp, UNSUPPORTED_TOKEN_NAME, declaredNamesInText } from './custom-props.mjs'
import { CONTEXT_SEP, customDarkVariants } from './token-scopes.mjs'
import { readSourceText } from './source-read.mjs'

/** Issue #262 — WHERE a declaration sits: its enclosing selectors and at-rules, outermost
 *  first, joined with ` › ` (`.dark`, `@media (prefers-color-scheme: dark) › :root`).
 *  Whitespace runs are collapsed; nothing else is rewritten. This is what tells two
 *  definitions of one custom property apart when `dna start` reports them. A declaration
 *  at the top level of a file (possible in SCSS/LESS) has the context `(top level)`.
 *  Issue #288 — `declContextSegments` is the same thing before the join, one string per
 *  enclosing node: what a `tokenScopes.prefer` entry is matched against
 *  (core/token-scopes.mjs), so the scope that is matched is the scope that is printed. */
export function declContextSegments(decl) {
  const parts = []
  for (let p = decl.parent; p && p.type !== 'root'; p = p.parent) {
    const text = p.type === 'rule' ? p.selector : p.type === 'atrule' ? `@${p.name}${p.params ? ' ' + p.params : ''}` : p.type === 'decl' ? p.prop : ''
    if (text) parts.unshift(String(text).replace(/\s+/g, ' ').trim())
  }
  return parts.length ? parts : ['(top level)']
}
export function declContext(decl) {
  return declContextSegments(decl).join(CONTEXT_SEP)
}

/** Issue #288 — every definition of a custom property dna carries in ONE parsed
 *  stylesheet, in source order: `[{ name, value, context, segments, file, line,
 *  interpolated }]` (`file` as given in `relFile`). `dna start`'s value scan and
 *  `dna doctor`'s `tokenScopes` check both read declarations through this, so the
 *  contexts doctor matches a `prefer` entry against are the ones start chooses between. */
export function customPropDefinitions(file, sheet, relFile) {
  const defs = []
  walkStyleDecls(file, sheet, (decl) => {
    const name = customPropName(decl.prop)
    if (name == null) return
    const segments = declContextSegments(decl)
    defs.push({ name, value: decl.value.trim(), context: segments.join(CONTEXT_SEP), segments, file: relFile, line: decl.source?.start?.line ?? 1, interpolated: hasInterpolation(file, decl.value) })
  })
  return defs
}

/** Issue #520 — the CSS custom properties system source (contract: core/system-sources.mjs).
 *  `opts.files`: the token sources, absolute, in read order; the stylesheets among them are
 *  read (`STYLESHEET_RE`). → `{ declared, modes, notes, outcome }`:
 *    - `declared`: every definition dna carries, in source order, file by file
 *      (`customPropDefinitions`: `{ name, value, context, segments, file, line, interpolated }`);
 *    - `modes`: the Tailwind 4 `@custom-variant dark` at-rules (`customDarkVariants`, #358) —
 *      named, never read as a selector;
 *    - `notes`: a stylesheet that could not be read (`{ reason: 'unreadable', path, file,
 *      detail, error }`) or parsed (`'parse-error'`, with the `names` that look declared in its
 *      text, #349), and a `--…` declaration whose name dna does not carry (#262: `{ prop,
 *      reason: 'unsupported-token-name', detail, declarations }`, one per property as written);
 *    - `outcome`: null (nothing beyond the three lists); with `opts.defaults` (#537, the learned
 *      engine's model only) `{ imports }`, every `@import` at-rule of the stylesheets as
 *      `{ file, line, params }`, so a source that builds on this one can tell what they import. */
export const CSS_CUSTOM_PROPERTIES = Object.freeze({
  id: 'css-custom-properties',
  detect: (root, { files = [] } = {}) => files.some((f) => STYLESHEET_RE.test(f)),
  load(root, { files = [], defaults = false } = {}) {
    const declared = [], modes = [], notes = []
    const imports = defaults ? [] : null // #537
    const unsupported = new Map() // prop as written → its note
    for (const f of files.filter((f) => STYLESHEET_RE.test(f))) {
      const file = path.relative(root, f)
      let txt
      try { txt = readSourceText(f) } // #618: the base's text when a base model is built
      catch (e) { notes.push({ reason: 'unreadable', path: f, file, detail: e.message, error: e }); continue }
      // Issue #238 — declarations only, through the checker's parser. The raw-text regex
      // this replaces read `/* --old: red; */` and `content: "--x: 1"` as declared custom
      // properties. A prop that is exactly `--name`, by the shared name rule (#262).
      let sheet
      try { sheet = parseStylesheet(f, txt) }
      catch (e) { notes.push({ reason: 'parse-error', path: f, file, detail: e.message, error: e, names: declaredNamesInText(txt) }); continue }
      declared.push(...customPropDefinitions(f, sheet, file))
      modes.push(...customDarkVariants(sheet, file))
      if (imports) sheet.walkAtRules('import', (at) => { imports.push({ file, line: at.source?.start?.line ?? 1, params: String(at.params ?? '') }) })
      walkStyleDecls(f, sheet, (decl) => {
        if (customPropName(decl.prop) != null) return
        const why = unsupportedCustomProp(decl.prop)
        if (!why) return
        let u = unsupported.get(decl.prop)
        if (!u) { u = { prop: decl.prop, reason: UNSUPPORTED_TOKEN_NAME, detail: why, declarations: [] }; unsupported.set(decl.prop, u); notes.push(u) }
        u.declarations.push({ file, line: decl.source?.start?.line ?? 1, value: String(decl.value).trim() })
      })
    }
    return { declared, modes, notes, outcome: imports ? { imports } : null }
  },
})

/** name → every definition (`declared` entries without `name`), in declaration order: the
 *  `propDefinitions` table `buildModel` keeps. */
export function definitionsByName(declared) {
  const out = new Map()
  for (const { name, ...def } of declared) { if (!out.has(name)) out.set(name, []); out.get(name).push(def) }
  return out
}
