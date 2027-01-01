/**
 * Issue #497 — whether `var(--x)` renders as the colour literal it would replace, WHERE the
 * declaration being rewritten is. `holderFor` (core/fix.mjs) already proves that every
 * definition of `--x` the token sources hold is this colour. That is not enough on its own:
 *
 *   - a variable defined only under another selector (`.btn { --btn-color: #2f79da }`) is
 *     undefined on `.card`, so `.card { background: var(--btn-color) }` renders nothing
 *     (`scoped-definition`);
 *   - a variable the page sets at runtime — `el.style.setProperty('--x', …)`, a
 *     `style="--x: …"` attribute, a `style={{ '--x': … }}` object, a `<style>` block in a
 *     template — can hold another value than the one the token sources declare
 *     (`runtime-override`).
 *
 * WHERE A DEFINITION APPLIES (`coversUse`). A definition covers the use when, its `@layer`
 * segments left out (a layer changes which rule wins, not where it applies):
 *   - it is on the root element: one selector segment whose list holds `:root` or `html`
 *     (`:root`, `html`, `:root, :host`, `@layer base › :root`);
 *   - it is in a top-level Tailwind 4 `@theme` block (`@theme`, `@theme inline`, `@theme
 *     static`), which Tailwind emits on `:root` — but not `@theme reference`, which Tailwind
 *     never emits as a variable;
 *   - or it sits in exactly the scope of the declaration being rewritten (`.card { --c: … }`
 *     and `.card { background: … }`) — from another file only when neither file is a CSS
 *     Module (`*.module.css`, …), whose class names are hashed per file (#497 review).
 * A property registered with `inherits: false` (`@property`, `CSS.registerProperty`) does not
 * inherit: only a definition in the declaration's own scope covers it, else the rewrite is
 * `non-inheriting-property` (#497 review).
 * A variable is fixable when at least one of its definitions covers the use. Its other
 * definitions — a dark theme (`.dark`, `@media (prefers-color-scheme: dark)`), any other scope —
 * are then harmless only because `holderFor` has already refused every one that is another
 * colour (`other-values`) or not a colour dna reads (`value-not-read`): wherever the declaration
 * lands, `--x` is either the root value or a scoped value, and both are this colour. A variable
 * defined only in a dark theme, or only under other selectors, is `scoped-definition`.
 *
 * WHAT IS SCANNED FOR RUNTIME WRITES (`scanVarWrites`). Every file in scope (`scanFiles`,
 * core/scope.mjs: `includePaths` minus `excludePaths`), whatever its type — no extension is
 * skipped — except the token-source stylesheets (their definitions are the ones compared) and
 * two directories that hold no source: `.git` and dna's own ledger directory (`.dna`, or
 * `ledgerDir`). In an in-scope stylesheet that is not a token source, the custom-property
 * declarations are read through the parser and compared like the token sources' own (its
 * values with `holderFor`'s rule, its scopes with the one above); a stylesheet that does not
 * parse is text-scanned instead.
 *
 * THE MENTION RULE (#497 round 2, replacing a list of write forms that could never be complete).
 * In every other file — script, markup, template, any type — ANY occurrence of the name `--x`
 * (bounded: `--x-2` is another name) refuses the `var(--x)` rewrite as `runtime-override`, unless
 * it is inside a `var(--x` reference. dna does not parse that code, so it cannot tell a read
 * (`getPropertyValue('--x')`) from a write (`setProperty('--x', …)`, `$(el).css('--x', c)`,
 * `useCssVar('--x')`, `<Child --x={c}/>`): both refuse, which only ever skips a fix. A match in a
 * comment refuses too. A file with a UTF-16 byte order mark is decoded first.
 *
 * COMPUTED NAMES. Anywhere — that text, and the raw declarations of every parsed stylesheet (the
 * token sources too: `walkStyleDecls` leaves an interpolated name out) — `--<prefix>` directly
 * followed by an interpolation opener (`${`, `{{`, `{`, `<%`, `<?`, `#{`, `@{`) or by a closing
 * quote and `+` is a name dna cannot read, and counts for every variable starting with
 * `--<prefix>` (a bare `--`: every variable). That covers SCSS `--#{$k}`, LESS `--@{n}`, Blade,
 * ERB, PHP and template literals.
 *
 * A name with no literal part at all (`setProperty(name, …)`) is not seen; the README says so. A
 * file in scope that cannot be read refuses every `var()` rewrite, naming the file; a link to a
 * directory, a dangling link and a cyclic link are skipped (they hold no file).
 */
import fs from 'node:fs'
import path from 'node:path'
import postcss from 'postcss'
import { STYLESHEET_RE, parseStylesheet, customPropDefinitions, isThemeBlock } from './model.mjs'
import { CONTEXT_SEP, inDarkModeVariant } from './token-scopes.mjs'
import { scanFiles } from './scope.mjs'
import { CUSTOM_PROP_NAME_SRC, customPropName } from './custom-props.mjs'
import { readProjectBytes, readProjectText } from './safe-read.mjs'

const isLayer = (segment) => /^@layer(?: |$)/.test(segment)
const unlayered = (segments) => (segments ?? []).filter((s) => !isLayer(s))
const ROOT_SELECTOR = /^(?::root|html)$/i
const isThemeReference = (def) => isThemeBlock(def.segments) && /\breference\b/.test(def.segments[0])

/** Whether a definition (`{ segments }`, `declContextSegments`) applies on the root element:
 *  `:root` / `html` (in a selector list too), or a top-level `@theme` block that is not
 *  `@theme reference`. */
export function isGlobalDefinition(def) {
  if (isThemeBlock(def.segments)) return !isThemeReference(def)
  const u = unlayered(def.segments)
  return u.length === 1 && !u[0].startsWith('@') && postcss.list.comma(u[0]).some((s) => ROOT_SELECTOR.test(s.trim()))
}
const slash = (f) => String(f ?? '').split(path.sep).join('/')
/** A CSS Modules file: its class names are hashed per file, so `.card` there is not `.card`
 *  anywhere else. */
export const isCssModule = (file) => /\.module\.(?:css|scss|less|pcss)$/i.test(slash(file))
/** Whether a definition sits in exactly the scope of a declaration whose context is `segments`
 *  in `file`: the same context, `@layer` segments left out, and — #497 review — from another
 *  file only when neither file is a CSS Module. */
function sameScope(def, segments, file) {
  if (!Array.isArray(segments) || !sameContext(unlayered(def.segments), unlayered(segments))) return false
  return slash(def.file) === slash(file) || (!isCssModule(def.file) && !isCssModule(file))
}
/** #497 round 2 — whether a definition in context `d` applies to every element a declaration in
 *  context `u` styles: every segment but the last the same, and the last the same or — both
 *  selector lists — every selector of the use's list one of the definition's (`.a, .card` covers
 *  `.card`; `.card` does not cover `.card, .x`). */
function sameContext(d, u) {
  if (d.length !== u.length || !d.length) return d.length === u.length && d.join(CONTEXT_SEP) === u.join(CONTEXT_SEP)
  for (let i = 0; i < d.length - 1; i++) if (d[i] !== u[i]) return false
  const a = d[d.length - 1], b = u[u.length - 1]
  if (a === b) return true
  if (a.startsWith('@') || b.startsWith('@')) return false
  const list = postcss.list.comma(a).map((s) => s.trim())
  return postcss.list.comma(b).every((s) => list.includes(s.trim()))
}
/** Whether a definition covers a declaration whose context is `segments` in `file` (module
 *  comment). */
export const coversUse = (def, segments, file) => isGlobalDefinition(def) || sameScope(def, segments, file)

const listed = (items, cap = 3) => `${items.slice(0, cap).join(', ')}${items.length > cap ? ` and ${items.length - cap} more` : ''}`

/**
 * `{ reason: 'scoped-definition', detail }` when no definition of `--name` (`defs`, each `{
 * context, segments, file, line }`) covers a declaration whose context is `segments`, else
 * null. `dark` is the project's dark-mode variant (`model.darkVariant`), only for the message.
 */
export function scopeProblem(name, defs, segments, dark, { file = null, nonInheriting = [] } = {}) {
  const here = Array.isArray(segments) && segments.length ? unlayered(segments).join(CONTEXT_SEP) || segments.join(CONTEXT_SEP) : null
  // #497 review — a property registered with `inherits: false` does not inherit: a definition on
  // :root (or under any other selector) does not reach this declaration, which then reads the
  // property's initial-value. Only a definition in the declaration's own scope applies.
  if (nonInheriting.length) {
    if (defs.some((def) => sameScope(def, segments, file))) return null
    return { reason: 'non-inheriting-property', detail: `--${name} is registered with inherits: false at ${listed(nonInheriting.map((r) => `${r.file}:${r.line}`))}, so its definition on :root or under another selector does not reach ${here ?? 'this declaration'}, where var(--${name}) is its initial-value; define --${name} in this declaration's own scope, or rewrite this by hand` }
  }
  if (!defs.length || defs.some((def) => coversUse(def, segments, file))) return null
  const at = listed(defs.map((def) => `${def.context} (${def.file}:${def.line})`))
  const why = defs.every((def) => inDarkModeVariant(def.segments, dark)) ? ', the dark-mode variant only, so it is undefined in the light theme'
    : defs.some(isThemeReference) ? ', which is @theme reference: Tailwind does not emit it as a variable'
      : ''
  const modules = here != null && (isCssModule(file) || defs.some((def) => isCssModule(def.file))) && defs.some((def) => sameContext(unlayered(def.segments), unlayered(segments))) ? ' (a CSS Module\'s class names are its own, so the same selector in another file is not the same scope)' : ''
  return { reason: 'scoped-definition', detail: `--${name} is defined only under ${at}${why} — not on :root, html or @theme${here ? `, nor under ${here} where this declaration is${modules}` : ''} — so var(--${name}) may be undefined where it is used; define --${name} on :root (or @theme), or rewrite this by hand` }
}

const escapeRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const lineAt = (text, offset) => { let n = 1; for (let i = text.indexOf('\n'); i >= 0 && i < offset; i = text.indexOf('\n', i + 1)) n++; return n }
const lineText = (text, offset) => {
  const s = text.lastIndexOf('\n', offset - 1) + 1
  const e = text.indexOf('\n', offset)
  const t = text.slice(s, e < 0 ? undefined : e).trim()
  return t.length > 80 ? `${t.slice(0, 77)}…` : t
}
// #497 round 2 — a name with a computed part, anywhere: `--<prefix>` (by the shared name rule,
// core/custom-props.mjs; it may be empty) directly followed by an interpolation opener — `${`,
// `{{`, `{`, `<%`, `<?`, `#{`, `@{` — or by a closing quote and `+` (`'--color-' + k`). It counts
// for every variable whose name starts with the prefix; a bare `--` for every variable. The
// boundary is `mentionsOf`'s: `--` inside a word is not a name — a BEM modifier (`'card--' + v`,
// `card--${v}`), and an HTML comment's `<!--`.
const COMPUTED_NAME = new RegExp(String.raw`(?<![\w!-])--(${CUSTOM_PROP_NAME_SRC})?(?:\$\{|\{\{|\{|<%|<\?|#\{|@\{|['"\x60]\s*\+)`, 'g')
const computedIn = (text) => [...String(text).matchAll(COMPUTED_NAME)].map((m) => ({ prefix: m[1] ?? '', index: m.index }))

/** #497 round 2 — every place in `text` that names `--name` and is not a `var(--name` reference
 *  (module comment): `[offset]`. `--name-2` is another name. */
function mentionsOf(text, name) {
  const out = []
  const re = new RegExp(String.raw`(?<![\w-])--${escapeRe(name)}(?!${CUSTOM_PROP_NAME_SRC})`, 'g')
  for (const m of text.matchAll(re)) {
    if (/var\(\s*$/i.test(text.slice(Math.max(0, m.index - 40), m.index))) continue
    // Tailwind 4's shorthand for var(--name) in a class: `bg-(--name)`, `text-(--name)/50` —
    // a read. Not the arbitrary property `[--name:…]`, which writes it.
    // (an opacity modifier, `)/50`, follows the `)`: the `)` is what closes the shorthand)
    if (text.slice(m.index - 2, m.index) === '-(' && text[m.index + m[0].length] === ')') continue
    // and Tailwind 3.3's, `bg-[--name]`, `text-[--name]/50` — also a read. The arbitrary property
    // `[--name:…]` has a `:` after the name, so it is not this shape and still refuses.
    if (text.slice(m.index - 2, m.index) === '-[' && text[m.index + m[0].length] === ']') continue
    out.push(m.index)
  }
  return out
}

/** #497 round 2 — a file's text: UTF-8, or UTF-16 when it starts with a UTF-16 byte order mark. */
function decode(buf) {
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) return buf.subarray(2).toString('utf16le')
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) return Buffer.from(buf.subarray(2, 2 + ((buf.length - 2) & ~1))).swap16().toString('utf16le')
  return buf.toString('utf8')
}

/** #497 review — the `@property --name { inherits: false }` registrations of `names` in one
 *  parsed stylesheet: `[[name, line]]`. */
function nonInheritingIn(sheet, names) {
  const out = []
  sheet.walkAtRules('property', (a) => {
    const name = customPropName(String(a.params).trim())
    if (name == null || !names.has(name)) return
    if ((a.nodes ?? []).some((d) => d.type === 'decl' && String(d.prop).toLowerCase() === 'inherits' && String(d.value).trim().toLowerCase() === 'false')) out.push([name, a.source?.start?.line ?? 1])
  })
  return out
}
/** The same in text no parser read: `@property --name { … inherits: false … }` (a `<style>`
 *  block) and `CSS.registerProperty({ name: '--name', inherits: false, … })`. → `[offset]`. */
function nonInheritingInText(text, name) {
  const out = []
  const atRule = new RegExp(String.raw`@property\s+--${escapeRe(name)}\s*\{[^}]*\binherits\s*:\s*false\b`, 'gi')
  for (const m of text.matchAll(atRule)) out.push(m.index)
  const quoted = new RegExp(String.raw`(['"\x60])--${escapeRe(name)}\1`)
  for (const m of text.matchAll(/registerProperty\s*\(/g)) {
    // the call's argument, to its closing parenthesis (at most 600 characters)
    let depth = 1, j = m.index + m[0].length
    for (const end = Math.min(text.length, j + 600); j < end && depth; j++) { if (text[j] === '(') depth++; else if (text[j] === ')') depth-- }
    const arg = text.slice(m.index + m[0].length, j)
    if (quoted.test(arg) && /\binherits\s*:\s*false\b/.test(arg)) out.push(m.index)
  }
  return out
}

/**
 * Every write of the custom properties `names` (a Set, without `--`) outside the token-source
 * stylesheets, over the files in scope (module comment):
 * → `{ defs: Map(name → [def]), writes: Map(name → [{ file, line, text }]), computed: [{ prefix,
 * file, line, text }], unreadable: [{ file, why }] }`. `defs` are the in-scope stylesheets'
 * definitions (`customPropDefinitions`' shape), `writes` the text matches elsewhere.
 */
export function scanVarWrites(root, cfg, model, names) {
  const defs = new Map(), writes = new Map(), computed = [], unreadable = [], nonInheriting = new Map()
  const add = (map, k, v) => { if (!map.has(k)) map.set(k, []); map.get(k).push(v) }
  // #497 review — `@property` in the token-source stylesheets, wherever they sit. One that cannot
  // be read or parsed is already named by `dna check` and `dna start` as a token source not read.
  // #497 round 2 — and a custom-property declaration whose NAME is computed (`--#{$k}: …` in SCSS,
  // `--@{n}: …` in LESS): the raw declarations, which `walkStyleDecls` leaves out
  const rawComputed = (sheet, file) => sheet.walkDecls((d) => {
    if (!String(d.prop).startsWith('--')) return
    for (const c of computedIn(d.prop)) computed.push({ prefix: c.prefix, file, line: d.source?.start?.line ?? 1, text: `${d.prop}: ${String(d.value).trim()}`.slice(0, 80) })
  })
  for (const file of model.tokenSourceFiles ?? []) {
    if (!STYLESHEET_RE.test(file)) continue
    const abs = path.join(root, file)
    let sheet = null
    try { sheet = parseStylesheet(abs, readProjectText(abs)) } catch { continue }
    for (const [name, line] of nonInheritingIn(sheet, names)) add(nonInheriting, name, { file, line })
    rawComputed(sheet, file)
  }
  // `.git` and the ledger hold no source (#497 round 2: an absolute `ledgerDir` too, when it is in the project)
  const ledgerAbs = path.resolve(root, String(cfg?.ledgerDir || '.dna'))
  const ledgerRel = path.relative(path.resolve(root), ledgerAbs)
  const ledger = ledgerRel && !ledgerRel.startsWith('..') && !path.isAbsolute(ledgerRel) ? slash(ledgerRel) : null
  const own = (file) => { const f = slash(file); return f === '.git' || f.startsWith('.git/') || f.includes('/.git/') || (ledger != null && (f === ledger || f.startsWith(`${ledger}/`))) }
  for (const file of scanFiles(root, cfg)) {
    const stylesheet = STYLESHEET_RE.test(file)
    if ((stylesheet && model.tokenSourceFiles?.has(file)) || own(file)) continue
    const abs = path.join(root, file)
    // #497 review — a symbolic link to a directory is not walked (the scope walk does not walk
    // it either, and `dna check` counts it among its skipped files, no-resolver); a dangling link
    // reads nothing (`dna check` names it as unreadable). Neither is a file that could hold a write.
    let linked = null
    // #497 round 2 — and a cyclic link (ELOOP), like a dangling one
    try { if (fs.lstatSync(abs).isSymbolicLink()) linked = fs.statSync(abs) } catch (e) { if (e.code === 'ENOENT' || e.code === 'ELOOP') continue }
    if (linked?.isDirectory()) continue
    let buf
    try { buf = readProjectBytes(abs) } catch (e) { unreadable.push({ file, why: e.code ?? e.message }); continue }
    const text = decode(buf)
    if (!text.includes('--')) continue
    if (stylesheet) {
      let sheet = null
      try { sheet = parseStylesheet(abs, text) } catch { /* not parsed: text-scanned below */ }
      if (sheet) {
        for (const { name, ...def } of customPropDefinitions(abs, sheet, file)) if (names.has(name)) add(defs, name, def)
        for (const [name, line] of nonInheritingIn(sheet, names)) add(nonInheriting, name, { file, line })
        rawComputed(sheet, file)
        continue
      }
    }
    // #497 round 2 — any mention of the name outside a parsed stylesheet, a read included, except
    // a var(--name) reference: dna does not tell a read from a write in code it does not parse
    for (const name of names) {
      if (!text.includes(`--${name}`)) continue
      for (const at of mentionsOf(text, name)) add(writes, name, { file, line: lineAt(text, at), text: lineText(text, at) })
      for (const at of nonInheritingInText(text, name)) add(nonInheriting, name, { file, line: lineAt(text, at) })
    }
    for (const c of computedIn(text)) computed.push({ prefix: c.prefix, file, line: lineAt(text, c.index), text: lineText(text, c.index) })
  }
  return { defs, writes, computed, unreadable, nonInheriting }
}

/** `{ reason: 'runtime-override', detail }` when the scan (`scanVarWrites`) saw a write that may
 *  set `--name` outside the token sources, else null. `literal` is the text being replaced. */
export function runtimeProblem(name, scan, literal) {
  const seen = [
    ...(scan.writes.get(name) ?? []).map((w) => `${w.file}:${w.line} (${JSON.stringify(w.text)})`),
    ...scan.computed.filter((c) => name.startsWith(c.prefix)).map((c) => `${c.file}:${c.line}, a name "--${c.prefix}…" with a computed part (${JSON.stringify(c.text)})`),
    ...scan.unreadable.map((u) => `${u.file}, which could not be read (${u.why}), so a write there cannot be ruled out`),
  ]
  if (!seen.length) return null
  return { reason: 'runtime-override', detail: `--${name} is also named outside the stylesheets dna parses, at ${listed(seen)} — dna does not tell a read from a write there, and a write can give it another value than ${literal}, so var(--${name}) may not render as ${literal}; rewrite this by hand if that is what you want` }
}
